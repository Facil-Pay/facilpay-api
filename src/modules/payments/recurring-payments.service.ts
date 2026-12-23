import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { InjectRepository } from '@nestjs/typeorm';
import { LessThanOrEqual, MoreThanOrEqual, Repository } from 'typeorm';
import { CronExpression } from '@nestjs/schedule';
import {
  CancellationReason,
  RecurringPayment,
  RecurringPaymentInterval,
  RecurringPaymentStatus,
} from './recurring-payment.entity';
import { CouponsService } from '../coupons/coupons.service';
import { calculateCouponDiscount } from '../coupons/coupon-discount';
import {
  calculateRecurringPaymentProration,
  RecurringPaymentProrationPreview,
} from './recurring-payment-proration';
import { CreateRecurringPaymentDto } from './dto/create-recurring-payment.dto';
import {
  RecurringPaymentProrationBehavior,
  UpdateRecurringPaymentDto,
} from './dto/update-recurring-payment.dto';
import { PaymentsService } from './payments.service';
import { IdempotencyService } from './idempotency.service';
import { AppLogger } from '../logger/logger.service';
import { Logger } from 'pino';
import { WebhooksService } from '../webhooks/webhooks.service';
import { EmailNotificationService } from '../notifications/email-notification.service';
import { ConfigService } from '@nestjs/config';
import { PaginationDto } from '../../common/dto/pagination.dto';
import { PaginatedResult } from '../../common/interfaces/paginated-result.interface';
import {
  RecurringPaymentCharge,
  RecurringPaymentChargeStatus,
} from './recurring-payment-charge.entity';
import { Customer } from '../customers/customer.entity';
import { SingletonCron } from '../cron/singleton-cron.decorator';

interface PayerCancellationTokenPayload {
  planId: string;
  expiresAt: number;
  nonce: string;
}

export const CANCELLATION_FEEDBACK_MAX_LENGTH = 1000;

export interface CancelRecurringPaymentOptions {
  reason?: CancellationReason;
  feedback?: string;
}

@Injectable()
export class RecurringPaymentsService {
  private readonly logger: Logger;
  private readonly autoPauseFailureThreshold: number;

  constructor(
    @InjectRepository(RecurringPayment)
    private readonly recurringPaymentRepository: Repository<RecurringPayment>,
    @InjectRepository(RecurringPaymentCharge)
    private readonly recurringPaymentChargeRepository: Repository<RecurringPaymentCharge>,
    @InjectRepository(RecurringPaymentItem)
    private readonly recurringPaymentItemRepository: Repository<RecurringPaymentItem>,
    @InjectRepository(Plan)
    private readonly planRepository: Repository<Plan>,
    private readonly paymentsService: PaymentsService,
    private readonly couponsService: CouponsService,
    private readonly idempotencyService: IdempotencyService,
    private readonly webhooksService: WebhooksService,
    private readonly emailNotificationService: EmailNotificationService,
    private readonly configService: ConfigService,
    appLogger: AppLogger,
  ) {
    this.logger = appLogger.child({ module: RecurringPaymentsService.name });
    this.autoPauseFailureThreshold = Number(
      process.env.RECURRING_PAYMENT_AUTO_PAUSE_FAILURES ?? 3,
    );
  }

  async create(
    dto: CreateRecurringPaymentDto,
    createdBy: string,
  ): Promise<RecurringPayment> {
    if (dto.endAt && new Date(dto.endAt).getTime() <= Date.now()) {
      throw new BadRequestException('endAt must be in the future');
    }
    const merchantId = dto.merchantId ?? createdBy;
    const customerId = dto.customerId ?? null;
    if (customerId) {
      const customer = await this.recurringPaymentRepository.manager
        .getRepository(Customer)
        .findOneBy({ id: customerId });
      if (!customer || customer.merchantId !== merchantId) {
        throw new BadRequestException(
          'Customer must belong to the requesting merchant',
        );
      }
    }

    let template: Plan | null = null;
    if (dto.planId) {
      template = await this.planRepository.findOneBy({
        id: dto.planId,
        merchantId,
      });
      if (!template) {
        throw new NotFoundException(`Plan ${dto.planId} not found`);
      }
      if (template.status === PlanStatus.ARCHIVED) {
        throw new BadRequestException(
          'Archived plans cannot accept new subscribers',
        );
      }
    }

    const amount = template ? template.amount : dto.amount;
    const currency = template ? template.currency : dto.currency;
    const interval = template ? template.interval : dto.interval;
    const trialDays = template ? template.trialDays : (dto.trialDays ?? 0);
    const billingAnchorDay =
      dto.billingAnchorDay ?? template?.billingAnchorDay ?? null;
    if (
      billingAnchorDay !== null &&
      billingAnchorDay !== undefined &&
      (billingAnchorDay < 1 || billingAnchorDay > 31)
    ) {
      throw new BadRequestException('billingAnchorDay must be between 1 and 31');
    }

    const trialStartAt = dto.startAt ? new Date(dto.startAt) : new Date();
    const trialEndsAt =
      trialDays > 0
        ? new Date(trialStartAt.getTime() + trialDays * 24 * 60 * 60 * 1000)
        : null;
    const nextRunAt = trialEndsAt ?? trialStartAt;

    let couponId: string | null = null;
    let couponCode: string | null = null;
    let couponRedemptionId: string | null = null;
    if (dto.couponCode) {
      const coupon = await this.couponsService.validateForRecurringPayment(
        dto.couponCode,
        merchantId,
      );
      const redemption = await this.couponsService.redeemCoupon(
        coupon.id,
        merchantId,
        customerId ?? undefined,
      );
      couponId = coupon.id;
      couponCode = coupon.code;
      couponRedemptionId = redemption?.id ?? null;
    }

    try {
      const plan = this.recurringPaymentRepository.create({
        amount: dto.amount,
        currency: dto.currency,
        interval: dto.interval,
        description: dto.description ?? null,
        merchantId,
        customerId,
        merchantEmail: dto.merchantEmail ?? null,
        payerEmail: dto.payerEmail ?? null,
        callbackUrl: dto.callbackUrl ?? null,
        metadata: dto.metadata ?? null,
        createdBy,
        status: trialEndsAt
          ? RecurringPaymentStatus.TRIALING
          : RecurringPaymentStatus.ACTIVE,
        endAt: dto.endAt ? new Date(dto.endAt) : null,
        maxOccurrences: dto.maxOccurrences ?? null,
        notifyDaysBefore: dto.notifyDaysBefore ?? 3,
        consecutiveFailures: 0,
        occurrences: 0,
        lastNotifiedCycle: null,
        payerCancellationEnabled: dto.payerCancellationEnabled ?? true,
        cancelTokenHash: null,
        cancelTokenExpiresAt: null,
        cancelTokenUsedAt: null,
        trialDays,
        trialEndsAt,
        trialEndingNotifiedAt: null,
        nextRunAt,
        couponId,
        couponCode,
        couponCyclesApplied: 0,
        couponDiscountTotal: 0,
      });

      return await this.recurringPaymentRepository.save(plan);
    } catch (error) {
      if (couponId) {
        await this.couponsService.releaseRedemption(
          couponId,
          couponRedemptionId ?? undefined,
        );
      }
      throw error;
    }
  }

  async findAll(createdBy: string): Promise<RecurringPayment[]> {
    return this.recurringPaymentRepository.find({
      where: { createdBy },
      relations: ['templatePlan'],
      order: { createdAt: 'DESC' },
    });
  }

  async findOne(id: string, createdBy: string): Promise<RecurringPayment> {
    const plan = await this.recurringPaymentRepository.findOne({
      where: { id, createdBy },
      relations: ['templatePlan'],
    });
    if (!plan) {
      throw new NotFoundException(`Recurring payment plan ${id} not found`);
    }
    return plan;
  }

  async addItem(
    id: string,
    createdBy: string,
    dto: { productId?: string; price: number; quantity: number },
  ): Promise<RecurringPayment> {
    const plan = await this.findOne(id, createdBy);
    if (!dto.quantity || dto.quantity < 1) {
      throw new BadRequestException('quantity must be at least 1');
    }
    const currentTotal = await this.computeItemsTotal(plan.id);
    const newTotal = Number(
      (currentTotal + Number(dto.price) * dto.quantity).toFixed(2),
    );
    await this.applyItemChangeProration(plan, currentTotal, newTotal);
    await this.recurringPaymentItemRepository.save(
      this.recurringPaymentItemRepository.create({
        recurringPaymentId: plan.id,
        productId: dto.productId ?? null,
        price: dto.price,
        quantity: dto.quantity,
      }),
    );
    plan.amount = newTotal;
    return this.recurringPaymentRepository.save(plan);
  }

  async removeItem(
    id: string,
    createdBy: string,
    itemId: string,
  ): Promise<RecurringPayment> {
    const plan = await this.findOne(id, createdBy);
    const items = await this.recurringPaymentItemRepository.findBy({
      recurringPaymentId: plan.id,
    });
    const item = items.find((i) => i.id === itemId);
    if (!item) {
      throw new NotFoundException(`Item ${itemId} not found`);
    }
    if (items.length <= 1) {
      throw new BadRequestException('Cannot remove the last item');
    }
    const currentTotal = items.reduce(
      (sum, i) => sum + Number(i.price) * i.quantity,
      0,
    );
    const newTotal = Number(
      (currentTotal - Number(item.price) * item.quantity).toFixed(2),
    );
    await this.applyItemChangeProration(plan, currentTotal, newTotal);
    await this.recurringPaymentItemRepository.remove(item);
    plan.amount = newTotal;
    return this.recurringPaymentRepository.save(plan);
  }

  private async computeItemsTotal(recurringPaymentId: string): Promise<number> {
    const items = await this.recurringPaymentItemRepository.findBy({
      recurringPaymentId,
    });
    return Number(
      items
        .reduce((sum, i) => sum + Number(i.price) * i.quantity, 0)
        .toFixed(2),
    );
  }

  private async applyItemChangeProration(
    plan: RecurringPayment,
    currentTotal: number,
    newTotal: number,
  ): Promise<void> {
    if (plan.lastRunAt && plan.nextRunAt) {
      plan.pendingProrationAmount = calculateRecurringPaymentProration(
        currentTotal,
        newTotal,
        plan.lastRunAt,
        plan.nextRunAt,
      ).adjustmentAmount;
      plan.prorationBaseAmount = currentTotal;
    }
  }

  async findCharges(
    id: string,
    createdBy: string,
    pagination: PaginationDto,
  ): Promise<PaginatedResult<RecurringPaymentCharge>> {
    const plan = await this.findOne(id, createdBy);
    const page = pagination.page ?? 1;
    const limit = pagination.limit ?? 20;
    const [data, total] = await this.recurringPaymentChargeRepository
      .createQueryBuilder('charge')
      .where('charge.recurringPaymentId = :recurringPaymentId', {
        recurringPaymentId: plan.id,
      })
      .orderBy('charge.attemptedAt', 'ASC')
      .addOrderBy('charge.id', 'ASC')
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();

    return { data, total, page, limit };
  }

  async update(
    id: string,
    createdBy: string,
    dto: UpdateRecurringPaymentDto,
  ): Promise<RecurringPayment> {
    const plan = await this.findOne(id, createdBy);

    if (dto.amount !== undefined) {
      const currentAmount = Number(plan.prorationBaseAmount ?? plan.amount);
      const newAmount = Number(dto.amount);
      if (
        dto.prorationBehavior ===
          RecurringPaymentProrationBehavior.CREATE_ADJUSTMENT &&
        plan.lastRunAt &&
        plan.nextRunAt
      ) {
        plan.pendingProrationAmount = calculateRecurringPaymentProration(
          currentAmount,
          newAmount,
          plan.lastRunAt,
          plan.nextRunAt,
        ).adjustmentAmount;
        plan.prorationBaseAmount = currentAmount;
      } else {
        plan.pendingProrationAmount = null;
        plan.prorationBaseAmount = null;
      }
      plan.amount = dto.amount;
    }
    if (dto.interval !== undefined) plan.interval = dto.interval;
    if (dto.description !== undefined) plan.description = dto.description;
    if (dto.payerCancellationEnabled !== undefined) {
      plan.payerCancellationEnabled = dto.payerCancellationEnabled;
      if (!dto.payerCancellationEnabled) {
        plan.cancelTokenHash = null;
        plan.cancelTokenExpiresAt = null;
        plan.cancelTokenUsedAt = null;
      }
    }

    return this.recurringPaymentRepository.save(plan);
  }

  async previewProration(
    id: string,
    createdBy: string,
    newAmount: number,
  ): Promise<RecurringPaymentProrationPreview> {
    const plan = await this.findOne(id, createdBy);
    return calculateRecurringPaymentProration(
      Number(plan.prorationBaseAmount ?? plan.amount),
      Number(newAmount),
      plan.lastRunAt ?? null,
      plan.nextRunAt ?? null,
    );
  }

  async pause(id: string, createdBy: string): Promise<RecurringPayment> {
    const plan = await this.findOne(id, createdBy);
    if (plan.status !== RecurringPaymentStatus.ACTIVE) {
      throw new ConflictException(
        `Cannot pause a plan with status ${plan.status}`,
      );
    }
    plan.status = RecurringPaymentStatus.PAUSED;
    const saved = await this.recurringPaymentRepository.save(plan);
    if (plan.merchantId) {
      await this.webhooksService.dispatchEventToMerchant(
        plan.merchantId,
        'recurring.paused',
        {
          planId: plan.id,
          reason: 'manual_pause',
        },
      );
    }
    return saved;
  }

  async resume(id: string, createdBy: string): Promise<RecurringPayment> {
    const plan = await this.findOne(id, createdBy);
    if (plan.status !== RecurringPaymentStatus.PAUSED) {
      throw new ConflictException(
        `Cannot resume a plan with status ${plan.status}`,
      );
    }
    plan.status = RecurringPaymentStatus.ACTIVE;
    if (plan.nextRunAt.getTime() < Date.now()) {
      plan.nextRunAt = new Date();
    }
    return this.recurringPaymentRepository.save(plan);
  }

  async cancel(
    id: string,
    createdBy: string,
    options: CancelRecurringPaymentOptions = {},
  ): Promise<RecurringPayment> {
    const { reason, feedback } = this.validateCancellationInputs(options);
    const plan = await this.findOne(id, createdBy);
    if (plan.status === RecurringPaymentStatus.CANCELLED) {
      throw new ConflictException('Plan is already cancelled');
    }
    plan.status = RecurringPaymentStatus.CANCELLED;
    plan.cancelledAt = new Date();
    plan.cancellationReason = reason ?? null;
    plan.cancellationFeedback = feedback ?? null;
    const saved = await this.recurringPaymentRepository.save(plan);
    if (plan.merchantId) {
      await this.webhooksService.dispatchEventToMerchant(
        plan.merchantId,
        'recurring.cancelled',
        {
          planId: plan.id,
          reason: plan.cancellationReason ?? undefined,
        },
      );
    }
    return saved;
  }

  private validateCancellationInputs(options: CancelRecurringPaymentOptions): {
    reason?: CancellationReason;
    feedback?: string;
  } {
    const { reason, feedback } = options ?? {};
    if (
      reason !== undefined &&
      reason !== null &&
      !Object.values(CancellationReason).includes(reason)
    ) {
      throw new BadRequestException(
        `Invalid cancellation reason. Allowed values: ${Object.values(
          CancellationReason,
        ).join(', ')}`,
      );
    }
    if (feedback !== undefined && feedback !== null) {
      if (typeof feedback !== 'string') {
        throw new BadRequestException('Cancellation feedback must be a string');
      }
      if (feedback.length > CANCELLATION_FEEDBACK_MAX_LENGTH) {
        throw new BadRequestException(
          `Cancellation feedback must be at most ${CANCELLATION_FEEDBACK_MAX_LENGTH} characters`,
        );
      }
    }
    return {
      reason: reason ?? undefined,
      feedback: feedback ?? undefined,
    };
  }

  async getPayerCancellation(token: string) {
    const { payload, plan } = await this.validatePayerCancellationToken(token);
    return {
      planId: payload.planId,
      amount: plan.amount,
      currency: plan.currency,
      description: plan.description,
      nextRunAt: plan.nextRunAt,
    };
  }

  async cancelWithToken(
    token: string,
    options: CancelRecurringPaymentOptions = {},
  ): Promise<{
    planId: string;
    status: RecurringPaymentStatus;
    cancelledAt: Date;
  }> {
    const { reason, feedback } = this.validateCancellationInputs(options);
    const { payload } = await this.validatePayerCancellationToken(token);
    const now = new Date();
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const result = await this.recurringPaymentRepository
      .createQueryBuilder()
      .update(RecurringPayment)
      .set({
        status: RecurringPaymentStatus.CANCELLED,
        cancelledAt: now,
        cancelTokenUsedAt: now,
        cancellationReason: reason ?? null,
        cancellationFeedback: feedback ?? null,
      })
      .where('"id" = :id', { id: payload.planId })
      .andWhere('"cancelTokenHash" = :tokenHash', { tokenHash })
      .andWhere('"cancelTokenExpiresAt" > :now', { now })
      .andWhere('"cancelTokenUsedAt" IS NULL')
      .andWhere('"payerCancellationEnabled" = true')
      .andWhere('"status" IN (:...statuses)', {
        statuses: [
          RecurringPaymentStatus.ACTIVE,
          RecurringPaymentStatus.TRIALING,
          RecurringPaymentStatus.PAUSED,
        ],
      })
      .execute();

    if (!result.affected) {
      throw new BadRequestException('Invalid or expired cancellation link');
    }

    const plan = await this.recurringPaymentRepository.findOneBy({
      id: payload.planId,
    });
    if (!plan) {
      throw new BadRequestException('Invalid or expired cancellation link');
    }
    if (plan.merchantId) {
      await this.webhooksService.dispatchEventToMerchant(
        plan.merchantId,
        'recurring.cancelled',
        {
          planId: plan.id,
          reason: plan.cancellationReason ?? undefined,
        },
      );
    }
    return {
      planId: plan.id,
      status: plan.status,
      cancelledAt: plan.cancelledAt,
    };
  }

  private createPayerCancellationToken(planId: string): {
    token: string;
    expiresAt: Date;
  } {
    const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    const payload: PayerCancellationTokenPayload = {
      planId,
      expiresAt: expiresAt.getTime(),
      nonce: randomBytes(16).toString('hex'),
    };
    const encodedPayload = Buffer.from(JSON.stringify(payload)).toString(
      'base64url',
    );
    const signature = this.signPayerCancellationPayload(encodedPayload);
    return { token: `${encodedPayload}.${signature}`, expiresAt };
  }

  private async validatePayerCancellationToken(token: string) {
    try {
      const [encodedPayload, signature, extra] = token.split('.');
      if (!encodedPayload || !signature || extra || !/^[a-f0-9]{64}$/.test(signature)) {
        throw new Error('Malformed token');
      }

      const expectedSignature = this.signPayerCancellationPayload(encodedPayload);
      if (
        !timingSafeEqual(
          Buffer.from(signature, 'hex'),
          Buffer.from(expectedSignature, 'hex'),
        )
      ) {
        throw new Error('Invalid signature');
      }

      const payload = JSON.parse(
        Buffer.from(encodedPayload, 'base64url').toString('utf8'),
      ) as PayerCancellationTokenPayload;
      if (
        typeof payload.planId !== 'string' ||
        typeof payload.expiresAt !== 'number' ||
        typeof payload.nonce !== 'string' ||
        payload.expiresAt <= Date.now()
      ) {
        throw new Error('Expired token');
      }

      const plan = await this.recurringPaymentRepository.findOneBy({
        id: payload.planId,
      });
      const tokenHash = createHash('sha256').update(token).digest('hex');
      if (
        !plan ||
        !plan.payerCancellationEnabled ||
        plan.status === RecurringPaymentStatus.CANCELLED ||
        plan.cancelTokenUsedAt ||
        !plan.cancelTokenExpiresAt ||
        plan.cancelTokenExpiresAt.getTime() <= Date.now() ||
        !plan.cancelTokenHash ||
        !timingSafeEqual(
          Buffer.from(plan.cancelTokenHash, 'hex'),
          Buffer.from(tokenHash, 'hex'),
        )
      ) {
        throw new Error('Invalid or expired token');
      }

      return { payload, plan };
    } catch {
      throw new BadRequestException('Invalid or expired cancellation link');
    }
  }

  private signPayerCancellationPayload(encodedPayload: string): string {
    const secret = this.configService.get<string>('JWT_SECRET') || 'your-secret-key';
    return createHmac('sha256', secret).update(encodedPayload).digest('hex');
  }

  private computeNextRunAt(
    interval: RecurringPaymentInterval,
    from: Date,
    billingAnchorDay?: number | null,
  ): Date {
    if (
      billingAnchorDay &&
      interval === RecurringPaymentInterval.MONTHLY
    ) {
      const next = new Date(from);
      next.setMonth(next.getMonth() + 1);
      return this.computeAnchoredDate(next, billingAnchorDay);
    }
    const next = new Date(from);
    switch (interval) {
      case RecurringPaymentInterval.DAILY:
        next.setDate(next.getDate() + 1);
        break;
      case RecurringPaymentInterval.WEEKLY:
        next.setDate(next.getDate() + 7);
        break;
      case RecurringPaymentInterval.MONTHLY:
        next.setMonth(next.getMonth() + 1);
        break;
    }
    return next;
  }

  /**
   * Returns the date in the same month as `from` on `anchorDay`, clamped to
   * the last day of the month for short months (e.g. Feb 28/29, 30-day months).
   */
  private computeAnchoredDate(from: Date, anchorDay: number): Date {
    const year = from.getFullYear();
    const month = from.getMonth();
    const lastDayOfMonth = new Date(year, month + 1, 0).getDate();
    const day = Math.min(anchorDay, lastDayOfMonth);
    return new Date(
      year,
      month,
      day,
      from.getHours(),
      from.getMinutes(),
      from.getSeconds(),
      from.getMilliseconds(),
    );
  }

  /**
   * Executes due recurring plans, creating a normal payment for each one via
   * the existing PaymentsService (reusing its fee/split/webhook lifecycle).
   * Guarded by an idempotency key per scheduled run to avoid double-charging
   * if the sweep overlaps or is retried.
   */
  @SingletonCron(CronExpression.EVERY_MINUTE)
  async processDuePlans(): Promise<void> {
    const duePlans = await this.recurringPaymentRepository.find({
      where: [
        {
          status: RecurringPaymentStatus.ACTIVE,
          nextRunAt: LessThanOrEqual(new Date()),
        },
        {
          status: RecurringPaymentStatus.TRIALING,
          nextRunAt: LessThanOrEqual(new Date()),
        },
      ],
    });

    for (const plan of duePlans) {
      await this.executePlan(plan);
    }
  }

  private async executePlan(plan: RecurringPayment): Promise<void> {
    const scheduledFor = plan.nextRunAt;
    const idempotencyKey = `recurring-payment:${plan.id}:${scheduledFor.toISOString()}`;
    const prorationAmount = Number(plan.pendingProrationAmount ?? 0);
    const grossAmount = Number((Number(plan.amount) + prorationAmount).toFixed(2));
    const cycleNumber = (plan.occurrences ?? 0) + 1;
    let chargeAttempt: RecurringPaymentCharge | null = null;

    try {
      if (plan.status === RecurringPaymentStatus.TRIALING) {
        plan.status = RecurringPaymentStatus.ACTIVE;
      }

      const couponDiscount = await this.computeCycleCouponDiscount(
        plan,
        grossAmount,
        cycleNumber,
      );
      const discountAmount = couponDiscount.discountAmount;
      const chargeAmount = couponDiscount.chargedAmount;

      chargeAttempt = await this.recurringPaymentChargeRepository.save(
        this.recurringPaymentChargeRepository.create({
          recurringPaymentId: plan.id,
          cycleNumber,
          paymentId: null,
          amount: chargeAmount,
          prorationAmount,
          couponId: couponDiscount.applied ? plan.couponId ?? null : null,
          couponCode: couponDiscount.applied ? plan.couponCode ?? null : null,
          discountAmount,
          chargedAmount: chargeAmount,
          status: RecurringPaymentChargeStatus.PENDING,
          failureReason: null,
        }),
      );

      const requestBody = {
        planId: plan.id,
        scheduledFor: scheduledFor.toISOString(),
        amount: chargeAmount,
        prorationAmount,
        discountAmount,
      };
      const existing = await this.idempotencyService.checkKey(
        idempotencyKey,
        requestBody,
      );

      let paymentId: string;
      if (!existing) {
        const payment = await this.paymentsService.create(
          {
            amount: chargeAmount,
            currency: plan.currency,
            description: plan.description ?? undefined,
            merchantId: plan.merchantId ?? undefined,
            customerId: plan.customerId ?? undefined,
            merchantEmail: plan.merchantEmail ?? undefined,
            payerEmail: plan.payerEmail ?? undefined,
            callbackUrl: plan.callbackUrl ?? undefined,
            metadata: plan.metadata ?? undefined,
          },
          plan.id,
        );
        paymentId = payment.id;
      } else {
        paymentId = existing.paymentId;
      }

      chargeAttempt.paymentId = paymentId;
      chargeAttempt.status = RecurringPaymentChargeStatus.SUCCEEDED;
      await this.recurringPaymentChargeRepository.save(chargeAttempt);

      if (!existing) {
        await this.idempotencyService.storeKey(idempotencyKey, requestBody, {
          paymentId,
        });
        this.logger.info(
          { planId: plan.id, paymentId },
          'Recurring payment charge created',
        );
      }

      if (plan.merchantId) {
        await this.webhooksService.dispatchEventToMerchant(
          plan.merchantId,
          'recurring.charge_succeeded',
          {
            planId: plan.id,
            cycleNumber: chargeAttempt.cycleNumber,
            paymentId,
            amount: plan.amount,
            currency: plan.currency,
          },
        );
      }

      plan.lastRunAt = scheduledFor;
      plan.occurrences = (plan.occurrences ?? 0) + 1;
      if (couponDiscount.applied) {
        plan.couponCyclesApplied = (plan.couponCyclesApplied ?? 0) + 1;
        plan.couponDiscountTotal = Number(
          (Number(plan.couponDiscountTotal ?? 0) + discountAmount).toFixed(2),
        );
      }
      plan.pendingProrationAmount = null;
      plan.prorationBaseAmount = null;
      const nextRunAt = this.computeNextRunAt(
        plan.interval,
        scheduledFor,
        plan.billingAnchorDay,
      );

      if (plan.maxOccurrences !== null && plan.occurrences >= plan.maxOccurrences) {
        plan.status = RecurringPaymentStatus.CANCELLED;
        plan.cancelledAt = new Date();
        plan.nextRunAt = nextRunAt;
        await this.recurringPaymentRepository.save(plan);
        return;
      }

      if (plan.endAt && nextRunAt.getTime() > plan.endAt.getTime()) {
        plan.status = RecurringPaymentStatus.CANCELLED;
        plan.cancelledAt = new Date();
        plan.nextRunAt = nextRunAt;
        await this.recurringPaymentRepository.save(plan);
        return;
      }

      plan.nextRunAt = nextRunAt;
      plan.consecutiveFailures = 0;
      await this.recurringPaymentRepository.save(plan);
    } catch (error) {
      const consecutiveFailures = (plan.consecutiveFailures ?? 0) + 1;
      plan.consecutiveFailures = consecutiveFailures;

      if (
        chargeAttempt &&
        chargeAttempt.status === RecurringPaymentChargeStatus.PENDING
      ) {
        chargeAttempt.status = RecurringPaymentChargeStatus.FAILED;
        chargeAttempt.failureReason = (
          error instanceof Error ? error.message : String(error)
        ).slice(0, 4000);
        await this.recurringPaymentChargeRepository.save(chargeAttempt);
      }

      this.logger.error(
        {
          planId: plan.id,
          consecutiveFailures,
          error: error instanceof Error ? error.message : error,
        },
        'Recurring payment charge failed',
      );

      if (consecutiveFailures >= this.autoPauseFailureThreshold) {
        plan.status = RecurringPaymentStatus.PAUSED;
        this.logger.warn(
          {
            planId: plan.id,
            consecutiveFailures,
            threshold: this.autoPauseFailureThreshold,
          },
          'Recurring payment plan auto-paused after repeated failures',
        );
        await this.notifyPlanPaused(plan);
      }

      await this.recurringPaymentRepository.save(plan);

      if (plan.merchantId) {
        await this.webhooksService.dispatchEventToMerchant(
          plan.merchantId,
          'recurring.charge_failed',
          {
            planId: plan.id,
            cycleNumber:
              chargeAttempt?.cycleNumber ?? (plan.occurrences ?? 0) + 1,
            attemptNumber: consecutiveFailures,
            amount: plan.amount,
            currency: plan.currency,
            reason: error instanceof Error ? error.message : String(error),
          },
        );
      }
    }
  }

  /**
   * Determines whether the plan's coupon applies to the given cycle and, if so,
   * computes the discount for that cycle. Supports `once`, `repeating`
   * (limited to `durationInCycles`) and `forever` coupon durations.
   */
  private async computeCycleCouponDiscount(
    plan: RecurringPayment,
    grossAmount: number,
    cycleNumber: number,
  ): Promise<{
    applied: boolean;
    discountAmount: number;
    chargedAmount: number;
  }> {
    const noDiscount = {
      applied: false,
      discountAmount: 0,
      chargedAmount: grossAmount,
    };
    if (!plan.couponId) {
      return noDiscount;
    }

    const coupon = await this.couponsService.findById(plan.couponId);
    if (!coupon) {
      return noDiscount;
    }

    const cyclesApplied = plan.couponCyclesApplied ?? 0;
    const duration = coupon.duration ?? 'once';
    let applies = false;
    if (duration === 'forever') {
      applies = true;
    } else if (duration === 'once') {
      applies = cyclesApplied < 1;
    } else if (duration === 'repeating') {
      const limit = coupon.durationInCycles ?? 0;
      applies = cyclesApplied < limit;
    }

    if (!applies) {
      return noDiscount;
    }

    const discountAmount = Number(
      calculateCouponDiscount(grossAmount, coupon).toFixed(2),
    );
    const chargedAmount = Number(
      Math.max(0, grossAmount - discountAmount).toFixed(2),
    );
    return {
      applied: discountAmount > 0,
      discountAmount,
      chargedAmount,
    };
  }

  private async notifyPlanPaused(plan: RecurringPayment): Promise<void> {
    if (!plan.merchantId) return;
    await this.webhooksService.dispatchEventToMerchant(
      plan.merchantId,
      'recurring.paused',
      {
        planId: plan.id,
        reason: 'auto_pause_after_failures',
        consecutiveFailures: plan.consecutiveFailures,
      },
    );
  }

  @SingletonCron(CronExpression.EVERY_MINUTE)
  async notifyTrialEnding(): Promise<void> {
    const plans = await this.recurringPaymentRepository.find({
      where: { status: RecurringPaymentStatus.TRIALING },
    });
    const now = new Date();
    const notificationDeadline = new Date(now.getTime() + 3 * 24 * 60 * 60 * 1000);

    for (const plan of plans) {
      if (
        !plan.merchantId ||
        !plan.trialEndsAt ||
        plan.trialEndingNotifiedAt ||
        plan.trialEndsAt.getTime() <= now.getTime() ||
        plan.trialEndsAt.getTime() > notificationDeadline.getTime()
      ) {
        continue;
      }

      await this.webhooksService.dispatchEventToMerchant(
        plan.merchantId,
        'recurring.trial_ending',
        {
          planId: plan.id,
          trialEndsAt: plan.trialEndsAt,
        },
      );
      plan.trialEndingNotifiedAt = now;
      await this.recurringPaymentRepository.save(plan);
    }
  }

  private async notifyPayer(plan: RecurringPayment): Promise<void> {
    if (!plan.payerEmail || plan.notifyDaysBefore === 0 || !plan.merchantEmail) {
      return;
    }

    const appUrl = this.configService.get<string>('APP_URL', 'http://localhost:3000');
    const manageUrl = `${appUrl}/recurring/${plan.id}`;
    let cancelUrl = '';
    if (plan.payerCancellationEnabled !== false) {
      const { token, expiresAt } = this.createPayerCancellationToken(plan.id);
      plan.cancelTokenHash = createHash('sha256').update(token).digest('hex');
      plan.cancelTokenExpiresAt = expiresAt;
      plan.cancelTokenUsedAt = null;
      await this.recurringPaymentRepository.save(plan);
      cancelUrl = `${appUrl}/v1/recurring-payments/public/cancel?token=${encodeURIComponent(token)}`;
    }

    await this.emailNotificationService.sendPayerRecurringPaymentReminder(
      plan.payerEmail,
      null,
      plan.id,
      String(plan.amount),
      plan.currency,
      plan.nextRunAt,
      plan.merchantEmail,
      manageUrl,
      cancelUrl,
      plan.description,
    );
  }

  /**
   * Cron job to notify payers before upcoming recurring charges.
   * Runs daily to find plans whose next charge is within the notification window.
   * Sends at most one notification per cycle (tracked by lastNotifiedCycle).
   */
  @SingletonCron(CronExpression.EVERY_DAY_AT_8AM)
  async notifyUpcomingCharges(): Promise<void> {
    const plans = await this.recurringPaymentRepository.find({
      where: {
        status: RecurringPaymentStatus.ACTIVE,
        notifyDaysBefore: MoreThanOrEqual(1),
      },
    });

    const now = new Date();
    const notifiedCycleNumbers = new Set<string>(); // track already-notified plans

    for (const plan of plans) {
      const cycleNumber = this.getCycleNumber(plan);
      const key = `${plan.id}:${cycleNumber}`;

      // Skip if already notified for this cycle
      if (
        plan.lastNotifiedCycle === cycleNumber ||
        notifiedCycleNumbers.has(key)
      ) {
        continue;
      }

      const daysUntilCharge = this.getDaysUntilCharge(plan.nextRunAt, now);

      if (daysUntilCharge <= plan.notifyDaysBefore && daysUntilCharge >= 0) {
        await this.notifyPayer(plan);
        plan.lastNotifiedCycle = cycleNumber;
        await this.recurringPaymentRepository.save(plan);
        notifiedCycleNumbers.add(key);
      }
    }
  }

  private getCycleNumber(plan: RecurringPayment): number {
    return plan.occurrences + 1;
  }

  private getDaysUntilCharge(nextRunAt: Date, from: Date): number {
    const diff = nextRunAt.getTime() - from.getTime();
    return Math.ceil(diff / (1000 * 60 * 60 * 24));
  }
}
