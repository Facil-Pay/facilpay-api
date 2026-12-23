export interface RecurringPaymentProrationPreview {
  currentAmount: number;
  newAmount: number;
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
  unusedFraction: number;
  adjustmentAmount: number;
  nextChargeAmount: number;
}

export function calculateRecurringPaymentProration(
  currentAmount: number,
  newAmount: number,
  periodStart: Date | null,
  periodEnd: Date | null,
  asOf = new Date(),
): RecurringPaymentProrationPreview {
  const periodDuration =
    periodStart && periodEnd
      ? periodEnd.getTime() - periodStart.getTime()
      : 0;
  const unusedFraction =
    periodDuration > 0 && periodEnd
      ? Math.max(
          0,
          Math.min(1, (periodEnd.getTime() - asOf.getTime()) / periodDuration),
        )
      : 0;
  const rawAdjustment = Number(
    ((newAmount - currentAmount) * unusedFraction).toFixed(2),
  );
  const adjustmentAmount = Math.max(rawAdjustment, 0.01 - newAmount);

  return {
    currentAmount,
    newAmount,
    currentPeriodStart: periodStart,
    currentPeriodEnd: periodEnd,
    unusedFraction,
    adjustmentAmount: Number(adjustmentAmount.toFixed(2)),
    nextChargeAmount: Number((newAmount + adjustmentAmount).toFixed(2)),
  };
}

export const MIN_BILLING_ANCHOR_DAY = 1;
export const MAX_BILLING_ANCHOR_DAY = 31;

export function isValidBillingAnchorDay(day: number | null | undefined): boolean {
  return (
    typeof day === 'number' &&
    Number.isInteger(day) &&
    day >= MIN_BILLING_ANCHOR_DAY &&
    day <= MAX_BILLING_ANCHOR_DAY
  );
}

export function daysInMonth(year: number, monthIndex: number): number {
  // monthIndex is 0-based (0 = January, 1 = February, ...)
  return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
}

/**
 * Clamp an anchor day (1-31) to the last day of the given month so that
 * short months (February, 30-day months) bill on their final day.
 */
export function clampAnchorDayToMonth(
  year: number,
  monthIndex: number,
  anchorDay: number,
): number {
  const maxDay = daysInMonth(year, monthIndex);
  return Math.min(Math.max(anchorDay, MIN_BILLING_ANCHOR_DAY), maxDay);
}

/**
 * Build the anchor date within the given year/month, clamped to the last day
 * of that month. Time of day is preserved from the reference date.
 */
export function anchorDateInMonth(
  year: number,
  monthIndex: number,
  anchorDay: number,
  reference: Date,
): Date {
  const day = clampAnchorDayToMonth(year, monthIndex, anchorDay);
  return new Date(
    Date.UTC(
      year,
      monthIndex,
      day,
      reference.getUTCHours(),
      reference.getUTCMinutes(),
      reference.getUTCSeconds(),
      reference.getUTCMilliseconds(),
    ),
  );
}

/**
 * Compute the next anchor date strictly after `from` for the given anchor day.
 * Short months are clamped to their last day (e.g. anchor 31 -> Feb 28/29,
 * Apr 30, etc.).
 */
export function nextAnchorDate(from: Date, anchorDay: number): Date {
  const year = from.getUTCFullYear();
  const monthIndex = from.getUTCMonth();

  const candidateThisMonth = anchorDateInMonth(year, monthIndex, anchorDay, from);
  if (candidateThisMonth.getTime() > from.getTime()) {
    return candidateThisMonth;
  }

  const nextMonthIndex = monthIndex + 1;
  const nextYear = nextMonthIndex > 11 ? year + 1 : year;
  const normalizedMonth = nextMonthIndex % 12;
  return anchorDateInMonth(nextYear, normalizedMonth, anchorDay, from);
}

export interface BillingAnchorFirstCycle {
  periodStart: Date;
  periodEnd: Date;
  fullCycleAmount: number;
  proration: RecurringPaymentProrationPreview;
  initialChargeAmount: number;
}

/**
 * Compute the first billing cycle for a plan with a billing anchor day.
 *
 * The first cycle runs from `startDate` up to the next anchor date. The
 * initial charge is prorated for the shortened cycle using the existing
 * proration helper: the full cycle amount is treated as the "current" amount
 * and the prorated amount for the partial cycle as the "new" amount, with the
 * unused fraction derived from the remaining time in the cycle.
 */
export function calculateFirstCycleWithAnchor(
  startDate: Date,
  anchorDay: number,
  fullCycleAmount: number,
): BillingAnchorFirstCycle {
  const periodStart = new Date(startDate.getTime());
  const periodEnd = nextAnchorDate(periodStart, anchorDay);

  const fullCycleDuration = periodEnd.getTime() - periodStart.getTime();
  const elapsed = 0; // first cycle starts now, so the whole partial cycle is billed
  const unusedFraction =
    fullCycleDuration > 0
      ? Math.max(0, Math.min(1, (fullCycleDuration - elapsed) / fullCycleDuration))
      : 0;

  // Prorate the full cycle amount down to the partial first cycle.
  const proratedAmount = Number((fullCycleAmount * unusedFraction).toFixed(2));

  // Reuse the existing proration helper to derive the adjustment and next
  // charge amounts. We treat the full cycle as the current amount and the
  // prorated partial-cycle amount as the new amount.
  const proration = calculateRecurringPaymentProration(
    fullCycleAmount,
    proratedAmount,
    periodStart,
    periodEnd,
    periodStart,
  );

  const initialChargeAmount = Number(
    Math.max(proratedAmount, 0).toFixed(2),
  );

  return {
    periodStart,
    periodEnd,
    fullCycleAmount,
    proration,
    initialChargeAmount,
  };
}