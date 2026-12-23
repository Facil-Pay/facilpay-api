import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Agent as HttpsAgent } from 'https';
import { Repository } from 'typeorm';
import { EmailNotificationService } from '../notifications/email-notification.service';
import { UsersService } from '../users/users.service';
import { WebhookClientCertificate } from './entities/webhook-client-certificate.entity';
import { WebhookEndpoint } from './entities/webhook-endpoint.entity';
import {
  decryptClientPrivateKey,
  encryptClientPrivateKey,
  isClientCertEncryptionConfigured,
  parseClientCertificate,
} from './client-certificate-crypto';
import { UploadClientCertificateDto } from './dto/upload-client-certificate.dto';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Merchants are warned this many days before a client certificate expires. */
export const CLIENT_CERT_EXPIRY_WARNING_DAYS = 30;
const MAX_CACHED_AGENTS = 500;

/** What the API returns for a client certificate: never the private key. */
export interface WebhookClientCertificateView {
  id: string;
  endpointId: string;
  certificatePem: string;
  fingerprintSha256: string;
  subject: string;
  issuer: string;
  serialNumber: string;
  notBefore: Date;
  notAfter: Date;
  expiresInDays: number;
  expiringSoon: boolean;
  expiryWarningSentAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export function toClientCertificateView(
  cert: WebhookClientCertificate,
  now: Date = new Date(Date.now()),
): WebhookClientCertificateView {
  const expiresInDays = Math.max(
    0,
    Math.floor((cert.notAfter.getTime() - now.getTime()) / DAY_MS),
  );
  return {
    id: cert.id,
    endpointId: cert.endpointId,
    certificatePem: cert.certificatePem,
    fingerprintSha256: cert.fingerprintSha256,
    subject: cert.subject,
    issuer: cert.issuer,
    serialNumber: cert.serialNumber,
    notBefore: cert.notBefore,
    notAfter: cert.notAfter,
    expiresInDays,
    expiringSoon: expiresInDays <= CLIENT_CERT_EXPIRY_WARNING_DAYS,
    expiryWarningSentAt: cert.expiryWarningSentAt ?? null,
    createdAt: cert.createdAt,
    updatedAt: cert.updatedAt,
  };
}

@Injectable()
export class WebhookClientCertificatesService implements OnModuleDestroy {
  private readonly logger = new Logger(WebhookClientCertificatesService.name);
  /** Keyed by endpoint; `version` changes whenever the certificate is replaced. */
  private readonly agents = new Map<
    string,
    { version: string; agent: HttpsAgent }
  >();

  constructor(
    @InjectRepository(WebhookClientCertificate)
    private readonly certRepo: Repository<WebhookClientCertificate>,
    @InjectRepository(WebhookEndpoint)
    private readonly endpointRepo: Repository<WebhookEndpoint>,
    private readonly configService: ConfigService,
    @Optional()
    private readonly emailNotificationService?: EmailNotificationService,
    @Optional() private readonly usersService?: UsersService,
  ) {}

  onModuleDestroy(): void {
    for (const { agent } of this.agents.values()) agent.destroy();
    this.agents.clear();
  }

  async upload(
    endpointId: string,
    merchantId: string,
    dto: UploadClientCertificateDto,
  ): Promise<WebhookClientCertificateView> {
    const endpoint = await this.findOwnedEndpoint(endpointId, merchantId);
    if (endpoint.destinationType && endpoint.destinationType !== 'http') {
      throw new BadRequestException(
        'Client certificates apply only to HTTP webhook endpoints',
      );
    }
    if (!/^https:\/\//i.test(endpoint.url)) {
      throw new BadRequestException(
        'Client certificates require an https:// endpoint URL',
      );
    }
    if (!isClientCertEncryptionConfigured()) {
      throw new ServiceUnavailableException(
        'Webhook client certificate storage is not configured',
      );
    }

    const parsed = parseClientCertificate(
      dto.certificate,
      dto.privateKey,
      dto.passphrase,
    );
    const existing = await this.certRepo.findOne({ where: { endpointId } });
    const cert = existing ?? this.certRepo.create({ endpointId, merchantId });
    cert.merchantId = merchantId;
    cert.certificatePem = parsed.certificatePem;
    cert.encryptedPrivateKey = encryptClientPrivateKey(parsed.privateKeyPem);
    cert.fingerprintSha256 = parsed.fingerprintSha256;
    cert.subject = parsed.subject;
    cert.issuer = parsed.issuer;
    cert.serialNumber = parsed.serialNumber;
    cert.notBefore = parsed.notBefore;
    cert.notAfter = parsed.notAfter;
    // A new certificate gets its own expiry warning.
    cert.expiryWarningSentAt = null;

    const saved = await this.certRepo.save(cert);
    this.dropAgent(endpointId);
    return toClientCertificateView(saved);
  }

  async get(
    endpointId: string,
    merchantId: string,
  ): Promise<WebhookClientCertificateView> {
    await this.findOwnedEndpoint(endpointId, merchantId);
    const cert = await this.certRepo.findOne({ where: { endpointId } });
    if (!cert)
      throw new NotFoundException(
        'No client certificate is configured for this endpoint',
      );
    return toClientCertificateView(cert);
  }

  async remove(endpointId: string, merchantId: string): Promise<void> {
    await this.findOwnedEndpoint(endpointId, merchantId);
    const result = await this.certRepo.delete({ endpointId });
    this.dropAgent(endpointId);
    if (!result.affected) {
      throw new NotFoundException(
        'No client certificate is configured for this endpoint',
      );
    }
  }

  /**
   * HTTPS agent that presents the endpoint's client certificate, or undefined
   * when none is configured. Throws if a stored key cannot be decrypted so the
   * delivery fails loudly instead of silently going out without mTLS.
   */
  async getHttpsAgent(endpointId: string): Promise<HttpsAgent | undefined> {
    const cert = await this.certRepo
      .createQueryBuilder('cert')
      .addSelect('cert.encryptedPrivateKey')
      .where('cert.endpointId = :endpointId', { endpointId })
      .getOne();
    if (!cert) {
      this.dropAgent(endpointId);
      return undefined;
    }

    const version = `${cert.id}:${new Date(cert.updatedAt).getTime()}:${cert.fingerprintSha256}`;
    const cached = this.agents.get(endpointId);
    if (cached?.version === version) return cached.agent;

    const agent = new HttpsAgent({
      cert: cert.certificatePem,
      key: decryptClientPrivateKey(cert.encryptedPrivateKey),
      keepAlive: true,
      minVersion: 'TLSv1.2',
    });
    this.dropAgent(endpointId);
    if (this.agents.size >= MAX_CACHED_AGENTS) {
      // Maps iterate in insertion order: drop the oldest agent.
      const [oldest] = this.agents.keys();
      if (oldest !== undefined) this.dropAgent(oldest);
    }
    this.agents.set(endpointId, { version, agent });
    return agent;
  }

  /**
   * Queues one warning per certificate that expires within 30 days. The
   * warning is claimed atomically so concurrent workers never send twice.
   */
  @Cron(CronExpression.EVERY_DAY_AT_3AM)
  async sendExpiryWarnings(now: Date = new Date(Date.now())): Promise<number> {
    if (!this.emailNotificationService || !this.usersService) return 0;
    const horizon = new Date(
      now.getTime() + CLIENT_CERT_EXPIRY_WARNING_DAYS * DAY_MS,
    );
    const candidates = await this.certRepo
      .createQueryBuilder('cert')
      .where('cert.notAfter > :now', { now })
      .andWhere('cert.notAfter <= :horizon', { horizon })
      .andWhere('cert.expiryWarningSentAt IS NULL')
      .orderBy('cert.notAfter', 'ASC')
      .getMany();

    let sent = 0;
    for (const cert of candidates) {
      const claim = await this.certRepo
        .createQueryBuilder()
        .update(WebhookClientCertificate)
        .set({ expiryWarningSentAt: now })
        .where('id = :id', { id: cert.id })
        .andWhere('"expiryWarningSentAt" IS NULL')
        .execute();
      if (!claim.affected) continue;

      try {
        const [merchant, endpoint] = await Promise.all([
          this.usersService.findOne(cert.merchantId),
          this.endpointRepo.findOne({ where: { id: cert.endpointId } }),
        ]);
        if (!merchant?.email || !endpoint) continue;
        const appUrl = this.configService.get<string>(
          'APP_URL',
          'http://localhost:3000',
        );
        await this.emailNotificationService.sendWebhookClientCertificateExpiring(
          {
            to: merchant.email,
            certificateId: cert.id,
            endpointUrl: endpoint.url,
            subject: cert.subject,
            fingerprintSha256: cert.fingerprintSha256,
            expiresAt: cert.notAfter,
            daysUntilExpiry: Math.max(
              1,
              Math.ceil((cert.notAfter.getTime() - now.getTime()) / DAY_MS),
            ),
            manageUrl: `${appUrl}/v1/webhooks/${cert.endpointId}/client-certificate`,
          },
        );
        sent += 1;
      } catch (error) {
        // Release the claim so the next run retries.
        await this.certRepo.update(
          { id: cert.id },
          { expiryWarningSentAt: null },
        );
        this.logger.error(
          `Could not queue expiry warning for webhook client certificate ${cert.id}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    return sent;
  }

  private async findOwnedEndpoint(
    id: string,
    merchantId: string,
  ): Promise<WebhookEndpoint> {
    const endpoint = await this.endpointRepo.findOne({ where: { id } });
    if (!endpoint)
      throw new NotFoundException(`Webhook endpoint ${id} not found`);
    if (endpoint.merchantId !== merchantId) throw new ForbiddenException();
    return endpoint;
  }

  private dropAgent(endpointId: string): void {
    const cached = this.agents.get(endpointId);
    if (!cached) return;
    cached.agent.destroy();
    this.agents.delete(endpointId);
  }
}
