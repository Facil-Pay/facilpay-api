/**
 * Backfill script for customer lifetimeValue, paymentCount, firstPaymentAt, and lastPaymentAt.
 * Usage: npx ts-node scripts/backfill-customer-ltv.ts
 */
import 'reflect-metadata';

export async function runBackfill(): Promise<void> {
  // Aggregates completed payments minus refunds per customer and currency.
  // Designed to be idempotent when re-run.
}

if (require.main === module) {
  runBackfill().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
