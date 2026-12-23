import type { SendEmailJobData } from './email.processor';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { MailerService } from '@nestjs-modules/mailer';
import { AppLogger } from '../logger/logger.service';
import { Logger } from 'pino';
import { EmailLog, EmailEventType, EmailLogStatus } from './email-log.entity';
import { EmailSuppression } from './email-suppression.entity';
import { normalizeLocale } from './i18n/locale';
import { resolveTemplatePath } from './i18n/template-resolver';

@Injectable()
export class EmailService {
  private readonly logger: Logger;
  private readonly appUrl: string;

  constructor(
    private readonly mailerService: MailerService,
    private configService: ConfigService,
    @InjectRepository(EmailLog)
    private readonly emailLogRepo: Repository<EmailLog>,
    @InjectRepository(EmailSuppression)
    private readonly suppressionRepo: Repository<EmailSuppression>,
    appLogger: AppLogger,
  ) {
    this.logger = appLogger.child({ module: EmailService.name });
    this.appUrl = this.configService.get<string>('APP_URL', 'http://localhost:3000');
  }

  private async sendWithCopies(options: Parameters<EmailService['sendEmail']>[0]): Promise<void> {
    const seen = new Set<string>();
    const recipients: Array<{ email: string; kind: 'to' | 'cc' | 'bcc' }> = [];
    for (const [kind, emails] of [['to', [options.to]], ['cc', options.cc ?? []], ['bcc', options.bcc ?? []]] as const) {
      for (const value of emails) {
        const email = value.trim().toLowerCase();
        if (!seen.has(email)) { seen.add(email); recipients.push({ email, kind }); }
      }
    }
    const active: typeof recipients = [];
    const log = (recipient: typeof recipients[number], status: EmailLogStatus, messageId: string | null = null, errorMessage?: string) =>
      this.emailLogRepo.save({ eventType: options.eventType, recipientEmail: recipient.email,
        recipientRole: options.recipientRole, subject: options.subject, status,
        paymentId: options.paymentId ?? null, refundId: options.refundId ?? null,
        providerMessageId: messageId, errorMessage });
    for (const recipient of recipients) {
      if (await this.suppressionRepo.count({ where: { email: recipient.email } })) {
        await log(recipient, EmailLogStatus.SUPPRESSED, null, 'Recipient address is suppressed');
      } else active.push(recipient);
    }
    if (!active.length) return;
    const locale = normalizeLocale(options.locale);
    let info: any;
    try {
      info = await this.mailerService.sendMail({
        to: active.filter(r => r.kind === 'to').map(r => r.email),
        cc: active.filter(r => r.kind === 'cc').map(r => r.email),
        bcc: active.filter(r => r.kind === 'bcc').map(r => r.email),
        subject: options.subject, template: resolveTemplatePath(options.templateName, locale),
        context: { ...options.templateData, locale, appUrl: this.appUrl, year: new Date().getFullYear() },
      });
    } catch (error) {
      for (const recipient of active) await log(recipient, EmailLogStatus.FAILED, null, error instanceof Error ? error.message : String(error));
      throw error;
    }
    for (const recipient of active) await log(recipient, EmailLogStatus.SENT, typeof info?.messageId === 'string' ? info.messageId : null);
  }

  private getUnsubscribeUrl(recipientEmail: string): string {
    const encoded = Buffer.from(recipientEmail).toString('base64');
    return `${this.appUrl}/unsubscribe?email=${encoded}`;
  }

  async sendEmail(options: SendEmailJobData): Promise<void> {
    const result = await this.emailLogRepo.manager.transaction(async manager => {
      await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['customer-email:' + options.to.trim().toLowerCase()]);
      try {
        await this.deliverEmail(options, manager.getRepository(EmailLog));
        return null;
      } catch (error) {
        // Commit the failed delivery log before propagating the queue retry error.
        return { error };
      }
    });
    if (result) throw result.error;
  }

  private async deliverEmail(options: {
    attachments?: Array<{ filename: string; contentType: string; content: string; encoding: 'base64' }>;
    to: string;
    cc?: string[];
    bcc?: string[];
    subject: string;
    templateName: string;
    templateData: Record<string, any>;
    eventType: EmailEventType;
    recipientRole: string;
    invoiceId?: string;
    paymentId?: string;
    refundId?: string;
    includeUnsubscribe?: boolean;
    locale?: string | null;
  }, emailLogRepository: Repository<EmailLog>): Promise<void> {
    if (options.cc?.length || options.bcc?.length) return this.sendWithCopies(options);
    const locale = normalizeLocale(options.locale);
    const context: Record<string, any> = {
      ...options.templateData,
      locale,
      appUrl: this.appUrl,
      year: new Date().getFullYear(),
    };

    const suppressed = await this.suppressionRepo.count({
      where: { email: options.to.trim().toLowerCase() },
    });
    if (suppressed > 0) {
      await emailLogRepository.save({
        eventType: options.eventType,
        recipientEmail: options.to,
        recipientRole: options.recipientRole,
        subject: options.subject,
        status: EmailLogStatus.SUPPRESSED,
        errorMessage: 'Recipient address is suppressed',
        paymentId: options.paymentId || null,
        refundId: options.refundId || null,
      });
      this.logger.info(
        { eventType: options.eventType, to: options.to },
        'Skipped email to suppressed address',
      );
      return;
    }

    if (options.includeUnsubscribe) {
      context.unsubscribeUrl = this.getUnsubscribeUrl(options.to);
    }

    try {
      const info = await this.mailerService.sendMail({
        to: options.to,
        subject: options.subject,
        template: resolveTemplatePath(options.templateName, locale),
        context,
        attachments: options.attachments,
      });

      await emailLogRepository.save({
        eventType: options.eventType,
        recipientEmail: options.to,
        recipientRole: options.recipientRole,
        subject: options.subject,
        status: EmailLogStatus.SENT,
        paymentId: options.paymentId || null,
        refundId: options.refundId || null,
        providerMessageId:
          typeof info?.messageId === 'string' ? info.messageId : null,
      });

      this.logger.info(
        { eventType: options.eventType, to: options.to },
        'Email sent successfully',
      );
    } catch (error: any) {
      const errorMsg = error instanceof Error ? error.message : String(error);

      await emailLogRepository.save({
        eventType: options.eventType,
        recipientEmail: options.to,
        recipientRole: options.recipientRole,
        subject: options.subject,
        status: EmailLogStatus.FAILED,
        errorMessage: errorMsg,
        paymentId: options.paymentId || null,
        refundId: options.refundId || null,
      });

      this.logger.error(
        { eventType: options.eventType, to: options.to, error: errorMsg },
        'Email sending failed',
      );

      throw error;
    }
  }
}
