import { MigrationInterface, QueryRunner, TableColumn } from 'typeorm';

export class AddStellarAssetVerification1795600000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.addColumns('stellar_assets', [
      new TableColumn({
        name: 'isVerified',
        type: 'boolean',
        default: false,
      }),
      new TableColumn({
        name: 'issuerHomeDomain',
        type: 'varchar',
        isNullable: true,
      }),
      new TableColumn({
        name: 'verificationCheckedAt',
        type: 'timestamp with time zone',
        isNullable: true,
      }),
    ]);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropColumn('stellar_assets', 'verificationCheckedAt');
    await queryRunner.dropColumn('stellar_assets', 'issuerHomeDomain');
    await queryRunner.dropColumn('stellar_assets', 'isVerified');
  }
}
