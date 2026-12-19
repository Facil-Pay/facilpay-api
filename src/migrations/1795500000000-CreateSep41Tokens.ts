import { MigrationInterface, QueryRunner, Table } from 'typeorm';

export class CreateSep41Tokens1795500000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.createTable(
      new Table({
        name: 'sep41_tokens',
        columns: [
          {
            name: 'id',
            type: 'uuid',
            isPrimary: true,
            generationStrategy: 'uuid',
            default: 'uuid_generate_v4()',
          },
          { name: 'merchantId', type: 'uuid' },
          { name: 'contractId', type: 'varchar', length: '56' },
          { name: 'symbol', type: 'varchar', length: '12' },
          { name: 'decimals', type: 'smallint' },
          { name: 'isEnabled', type: 'boolean', default: true },
          { name: 'lastProcessedLedger', type: 'bigint', default: '0' },
          { name: 'cursor', type: 'varchar', isNullable: true },
          {
            name: 'createdAt',
            type: 'timestamp with time zone',
            default: 'now()',
          },
          {
            name: 'updatedAt',
            type: 'timestamp with time zone',
            default: 'now()',
          },
        ],
        indices: [
          {
            name: 'IDX_sep41_tokens_merchantId',
            columnNames: ['merchantId'],
          },
          {
            name: 'UQ_sep41_tokens_merchant_contract',
            columnNames: ['merchantId', 'contractId'],
            isUnique: true,
          },
        ],
      }),
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('sep41_tokens');
  }
}
