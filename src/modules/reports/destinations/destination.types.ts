export enum ReportDestination {
  EMAIL = 'email',
  SFTP = 'sftp',
  S3 = 's3',
}

export const REPORT_TYPES = [
  'payments',
  'refunds',
  'invoices',
  'customers',
  'ledger',
] as const;
export type ReportType = (typeof REPORT_TYPES)[number];

export interface SftpConfig {
  host: string;
  port: number;
  username: string;
  password?: string;
  privateKey?: string;
  passphrase?: string;
  hostKeyFingerprint: string;
  directory: string;
}

export interface S3Config {
  bucket: string;
  region: string;
  prefix: string;
  accessKeyId: string;
  secretAccessKey: string;
}

export type DestinationConfig = SftpConfig | S3Config;

export interface ReportUploader<T extends DestinationConfig> {
  upload(config: T, fileName: string, data: Buffer): Promise<void>;
  /** Writes and removes a small file to prove the settings allow uploads. */
  test(config: T): Promise<void>;
}

export const CONNECTION_TEST_FILE = '.facilpay-connection-test';
