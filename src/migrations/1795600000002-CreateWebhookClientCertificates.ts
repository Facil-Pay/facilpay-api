import {
  MigrationInterface,
  QueryRunner,
  Table,
  TableForeignKey,
  TableIndex,
} from 'typeorm';

export class CreateWebhookClientCertificates1795600000002 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.createTable(
      new Table({
        name: 'webhook_client_certificates',
        columns: [
          {
            name: 'id',
            type: 'uuid',
            isPrimary: true,
            generationStrategy: 'uuid',
            default: 'gen_random_uuid()',
          },
          { name: 'endpointId', type: 'uuid', isNullable: false },
          { name: 'merchantId', type: 'uuid', isNullable: false },
          { name: 'certificatePem', type: 'text', isNullable: false },
          // AES-256-GCM envelope; the plaintext key is never stored.
          { name: 'encryptedPrivateKey', type: 'text', isNullable: false },
          {
            name: 'fingerprintSha256',
            type: 'varchar',
            length: '128',
            isNullable: false,
          },
          { name: 'subject', type: 'text', isNullable: false },
          { name: 'issuer', type: 'text', isNullable: false },
          {
            name: 'serialNumber',
            type: 'varchar',
            length: '128',
            isNullable: false,
          },
          { name: 'notBefore', type: 'timestamptz', isNullable: false },
          { name: 'notAfter', type: 'timestamptz', isNullable: false },
          {
            name: 'expiryWarningSentAt',
            type: 'timestamptz',
            isNullable: true,
          },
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
      'webhook_client_certificates',
      new TableIndex({
        name: 'UQ_webhook_client_certificates_endpointId',
        columnNames: ['endpointId'],
        isUnique: true,
      }),
    );
    await queryRunner.createIndex(
      'webhook_client_certificates',
      new TableIndex({
        name: 'IDX_webhook_client_certificates_notAfter',
        columnNames: ['notAfter'],
      }),
    );
    await queryRunner.createForeignKey(
      'webhook_client_certificates',
      new TableForeignKey({
        name: 'FK_webhook_client_certificates_endpointId',
        columnNames: ['endpointId'],
        referencedTableName: 'webhook_endpoints',
        referencedColumnNames: ['id'],
        onDelete: 'CASCADE',
      }),
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropForeignKey(
      'webhook_client_certificates',
      'FK_webhook_client_certificates_endpointId',
    );
    await queryRunner.dropIndex(
      'webhook_client_certificates',
      'IDX_webhook_client_certificates_notAfter',
    );
    await queryRunner.dropIndex(
      'webhook_client_certificates',
      'UQ_webhook_client_certificates_endpointId',
    );
    await queryRunner.dropTable('webhook_client_certificates');
  }
}
