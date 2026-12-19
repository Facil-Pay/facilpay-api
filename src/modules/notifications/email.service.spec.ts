import { ConfigService } from '@nestjs/config';
import { EmailService } from './email.service';
import { EmailEventType, EmailLogStatus } from './email-log.entity';

const mockLogger = {
  child: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
};

describe('EmailService', () => {
  let service: EmailService;
  let mailer: { sendMail: jest.Mock };
  let emailLogRepo: { save: jest.Mock; manager: { query: jest.Mock; transaction: jest.Mock } };
  let suppressionRepo: { count: jest.Mock };

  const options = {
    to: 'Payer@Example.com',
    subject: 'Payment Confirmed',
    templateName: 'payer-payment-confirmed',
    templateData: {},
    eventType: EmailEventType.PAYMENT_CONFIRMED,
    recipientRole: 'payer',
    paymentId: 'pay-1',
  };

  beforeEach(() => {
    mailer = { sendMail: jest.fn().mockResolvedValue({ messageId: '<abc@facilpay>' }) };
    emailLogRepo = { save: jest.fn(), manager: { query: jest.fn().mockResolvedValue([]), transaction: jest.fn(async fn => fn({ query: jest.fn(), getRepository: () => emailLogRepo })) } };
    suppressionRepo = { count: jest.fn().mockResolvedValue(0) };
    const config = { get: jest.fn((_key: string, def?: unknown) => def) } as unknown as ConfigService;

    service = new EmailService(
      mailer as any,
      config,
      emailLogRepo as any,
      suppressionRepo as any,
      mockLogger as any,
    );
  });

  it('skips suppressed recipients and logs SUPPRESSED', async () => {
    suppressionRepo.count.mockResolvedValue(1);

    await service.sendEmail(options);

    expect(suppressionRepo.count).toHaveBeenCalledWith({
      where: { email: 'payer@example.com' },
    });
    expect(mailer.sendMail).not.toHaveBeenCalled();
    expect(emailLogRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({ status: EmailLogStatus.SUPPRESSED }),
    );
  });

  it('deduplicates all recipient lists and suppresses individual copies', async () => {
    suppressionRepo.count.mockImplementation(async ({ where }) => where.email === 'blocked@example.com' ? 1 : 0);
    await service.sendEmail({ ...options, cc: ['PAYER@example.com', 'ap@example.com', 'blocked@example.com'], bcc: ['AP@example.com', 'audit@example.com'] });
    expect(mailer.sendMail).toHaveBeenCalledWith(expect.objectContaining({
      to: ['payer@example.com'], cc: ['ap@example.com'], bcc: ['audit@example.com'],
    }));
    expect(emailLogRepo.save).toHaveBeenCalledTimes(4);
    expect(emailLogRepo.save).toHaveBeenCalledWith(expect.objectContaining({ recipientEmail: 'blocked@example.com', status: EmailLogStatus.SUPPRESSED }));
    for (const email of ['payer@example.com', 'ap@example.com', 'audit@example.com']) {
      expect(emailLogRepo.save).toHaveBeenCalledWith(expect.objectContaining({ recipientEmail: email, status: EmailLogStatus.SENT }));
    }
  });

  it('sends copies even if the primary address is suppressed', async () => {
    suppressionRepo.count.mockImplementation(async ({ where }) => where.email === 'payer@example.com' ? 1 : 0);
    await service.sendEmail({ ...options, cc: ['ap@example.com'], bcc: [] });
    expect(mailer.sendMail).toHaveBeenCalledWith(expect.objectContaining({ to: [], cc: ['ap@example.com'] }));
  });

  it('logs each copy when delivery fails', async () => {
    mailer.sendMail.mockRejectedValue(new Error('provider offline'));
    await expect(service.sendEmail({ ...options, bcc: ['audit@example.com'] })).rejects.toThrow('provider offline');
    expect(emailLogRepo.save).toHaveBeenCalledTimes(2);
    expect(emailLogRepo.save.mock.calls.every(([entry]) => entry.status === EmailLogStatus.FAILED)).toBe(true);
  });

  it('stores the provider message id on successful sends', async () => {
    await service.sendEmail(options);

    expect(mailer.sendMail).toHaveBeenCalled();
    expect(emailLogRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        status: EmailLogStatus.SENT,
        providerMessageId: '<abc@facilpay>',
      }),
    );
  });
});
