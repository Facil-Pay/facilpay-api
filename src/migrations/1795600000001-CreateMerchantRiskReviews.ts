import { MigrationInterface, QueryRunner, Table, TableIndex } from 'typeorm';

export class CreateMerchantRiskReviews1795600000001 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.createTable(
      new Table({
        name: 'merchant_risk_reviews',
        columns: [
          {
            name: 'id',
            type: 'uuid',
            isPrimary: true,
            generationStrategy: 'uuid',
            default: 'gen_random_uuid()',
          },
          { name: 'merchantId', type: 'uuid', isNullable: false },
          { name: 'rule', type: 'varchar', length: '32', isNullable: false },
          {
            name: 'status',
            type: 'varchar',
            length: '16',
            default: "'OPEN'",
            isNullable: false,
          },
          { name: 'metrics', type: 'jsonb', isNullable: false },
          { name: 'triggerCount', type: 'int', default: 1, isNullable: false },
          { name: 'lastTriggeredAt', type: 'timestamptz', isNullable: false },
          { name: 'escalatedAt', type: 'timestamptz', isNullable: true },
          { name: 'escalatedBy', type: 'uuid', isNullable: true },
          { name: 'escalationNote', type: 'text', isNullable: true },
          { name: 'resolvedAt', type: 'timestamptz', isNullable: true },
          { name: 'resolvedBy', type: 'uuid', isNullable: true },
          { name: 'resolutionNote', type: 'text', isNullable: true },
          {
            name: 'createdAt',
            type: 'timestamptz',
            default: 'now()',
            isNullable: false,
          },
          {
            name: 'updatedAt',
            type: 'timestamptz',
            default: 'now()',
            isNullable: false,
          },
        ],
      }),
      true,
    );

    await queryRunner.createIndex(
      'merchant_risk_reviews',
      new TableIndex({
        name: 'IDX_merchant_risk_reviews_status_createdAt',
        columnNames: ['status', 'createdAt'],
      }),
    );
    await queryRunner.createIndex(
      'merchant_risk_reviews',
      new TableIndex({
        name: 'IDX_merchant_risk_reviews_merchantId',
        columnNames: ['merchantId'],
      }),
    );
    // One active (OPEN or ESCALATED) review per merchant and rule.
    await queryRunner.createIndex(
      'merchant_risk_reviews',
      new TableIndex({
        name: 'UQ_merchant_risk_reviews_active_rule',
        columnNames: ['merchantId', 'rule'],
        isUnique: true,
        where: `"status" IN ('OPEN', 'ESCALATED')`,
      }),
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropIndex(
      'merchant_risk_reviews',
      'UQ_merchant_risk_reviews_active_rule',
    );
    await queryRunner.dropIndex(
      'merchant_risk_reviews',
      'IDX_merchant_risk_reviews_merchantId',
    );
    await queryRunner.dropIndex(
      'merchant_risk_reviews',
      'IDX_merchant_risk_reviews_status_createdAt',
    );
    await queryRunner.dropTable('merchant_risk_reviews');
  }
}
