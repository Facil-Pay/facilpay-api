import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Second line of defence for merchant isolation.
 *
 * Each merchant-scoped table gets row-level security. A session sees a row only when
 * `merchantId` equals `current_setting('app.merchant_id')` (set per transaction with
 * set_config(..., true)), or when the session is a member of the bypass role used by
 * admin and background jobs (`SET LOCAL ROLE facilpay_rls_bypass`).
 *
 * RLS is enabled without FORCE, so the table owner keeps its current behaviour.
 */
const BYPASS_ROLE = 'facilpay_rls_bypass';
const POLICY_NAME = 'merchant_isolation';

const MERCHANT_SCOPED_TABLES = [
  'anchor_configs',
  'anchor_withdrawals',
  'sep31_customers',
  'sep31_transactions',
  'merchant_saml_configs',
  'saml_states',
  'oauth_clients',
  'checkout_sessions',
  'coupons',
  'customers',
  'events',
  'invoice_sequences',
  'invoices',
  'ledger_entries',
  'merchant_branding',
  'merchant_domains',
  'merchant_geo_restrictions',
  'merchant_ip_allowlists',
  'merchant_limits',
  'merchant_settings',
  'merchant_onboardings',
  'payment_links',
  'merchant_fee_configs',
  'payments',
  'recurring_payments',
  'merchant_payout_limits',
  'payouts',
  'products',
  'report_subscriptions',
  'request_logs',
  'payout_destinations',
  'settlement_adjustments',
  'settlements',
  'sep41_tokens',
  'stellar_assets',
  'merchant_invitations',
  'merchant_members',
  'webhook_endpoints',
  'webhook_replays',
];

export class AddMerchantRowLevelSecurity1795600000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${BYPASS_ROLE}') THEN
          CREATE ROLE ${BYPASS_ROLE} NOLOGIN;
        END IF;
      END
      $$;
    `);

    for (const table of MERCHANT_SCOPED_TABLES) {
      await queryRunner.query(
        `ALTER TABLE "${table}" ENABLE ROW LEVEL SECURITY`,
      );
      await queryRunner.query(
        `GRANT SELECT, INSERT, UPDATE, DELETE ON "${table}" TO ${BYPASS_ROLE}`,
      );
      await queryRunner.query(
        `DROP POLICY IF EXISTS ${POLICY_NAME} ON "${table}"`,
      );
      await queryRunner.query(`
        CREATE POLICY ${POLICY_NAME} ON "${table}"
          USING (
            "merchantId"::text = current_setting('app.merchant_id', true)
            OR current_user = '${BYPASS_ROLE}'
          )
          WITH CHECK (
            "merchantId"::text = current_setting('app.merchant_id', true)
            OR current_user = '${BYPASS_ROLE}'
          )
      `);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const table of MERCHANT_SCOPED_TABLES) {
      await queryRunner.query(
        `DROP POLICY IF EXISTS ${POLICY_NAME} ON "${table}"`,
      );
      await queryRunner.query(
        `ALTER TABLE "${table}" DISABLE ROW LEVEL SECURITY`,
      );
      await queryRunner.query(
        `REVOKE SELECT, INSERT, UPDATE, DELETE ON "${table}" FROM ${BYPASS_ROLE}`,
      );
    }

    await queryRunner.query(`
      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${BYPASS_ROLE}') THEN
          DROP ROLE ${BYPASS_ROLE};
        END IF;
      END
      $$;
    `);
  }
}
