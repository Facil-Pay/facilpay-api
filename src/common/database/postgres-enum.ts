import { QueryRunner } from 'typeorm';

/** Enum type names differ between migrated and synchronized databases, so look them up. */
async function enumTypeOf(
  queryRunner: QueryRunner,
  table: string,
  column: string,
): Promise<string> {
  const rows = (await queryRunner.query(
    `SELECT t.typname AS name
       FROM pg_attribute a JOIN pg_type t ON t.oid = a.atttypid
      WHERE a.attrelid = to_regclass($1) AND a.attname = $2 AND t.typtype = 'e'`,
    [`"${table}"`, column],
  )) as { name: string }[];
  if (!rows[0]) throw new Error(`${table}.${column} is not an enum column`);
  return rows[0].name;
}

export async function addEnumValues(
  queryRunner: QueryRunner,
  table: string,
  column: string,
  values: string[],
): Promise<void> {
  const type = await enumTypeOf(queryRunner, table, column);
  for (const value of values) {
    await queryRunner.query(
      `ALTER TYPE "${type}" ADD VALUE IF NOT EXISTS '${value}'`,
    );
  }
}

/**
 * Postgres cannot drop enum values, so the type is rebuilt without them.
 * Rows that use a removed value must be deleted or updated first.
 */
export async function removeEnumValues(
  queryRunner: QueryRunner,
  table: string,
  column: string,
  values: string[],
): Promise<void> {
  const type = await enumTypeOf(queryRunner, table, column);
  const labels = (await queryRunner.query(
    `SELECT e.enumlabel AS label FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
      WHERE t.typname = $1 ORDER BY e.enumsortorder`,
    [type],
  )) as { label: string }[];
  const kept = labels
    .map(({ label }) => label)
    .filter((label) => !values.includes(label));
  const defaults = (await queryRunner.query(
    `SELECT column_default AS value FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = $1 AND column_name = $2`,
    [table, column],
  )) as { value: string | null }[];
  const defaultLabel = /^'([^']*)'/.exec(defaults[0]?.value ?? '')?.[1];

  await queryRunner.query(`ALTER TYPE "${type}" RENAME TO "${type}_old"`);
  await queryRunner.query(
    `CREATE TYPE "${type}" AS ENUM (${kept.map((label) => `'${label}'`).join(', ')})`,
  );
  await queryRunner.query(
    `ALTER TABLE "${table}" ALTER COLUMN "${column}" DROP DEFAULT`,
  );
  await queryRunner.query(
    `ALTER TABLE "${table}" ALTER COLUMN "${column}" TYPE "${type}" USING "${column}"::text::"${type}"`,
  );
  if (defaultLabel !== undefined) {
    await queryRunner.query(
      `ALTER TABLE "${table}" ALTER COLUMN "${column}" SET DEFAULT '${defaultLabel}'`,
    );
  }
  await queryRunner.query(`DROP TYPE "${type}_old"`);
}
