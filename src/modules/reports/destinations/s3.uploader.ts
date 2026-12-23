import {
  DeleteObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { Injectable } from '@nestjs/common';
import {
  CONNECTION_TEST_FILE,
  ReportUploader,
  S3Config,
} from './destination.types';

@Injectable()
export class S3Uploader implements ReportUploader<S3Config> {
  upload(config: S3Config, fileName: string, data: Buffer): Promise<void> {
    return this.withClient(config, async (client) => {
      await client.send(
        new PutObjectCommand({
          Bucket: config.bucket,
          Key: objectKey(config, fileName),
          Body: data,
          ContentType: 'text/csv; charset=utf-8',
        }),
      );
    });
  }

  test(config: S3Config): Promise<void> {
    return this.withClient(config, async (client) => {
      const target = {
        Bucket: config.bucket,
        Key: objectKey(config, CONNECTION_TEST_FILE),
      };
      await client.send(new PutObjectCommand({ ...target, Body: 'ok' }));
      // Uploads only need s3:PutObject, so a missing delete permission is not a failure.
      await client.send(new DeleteObjectCommand(target)).catch(() => undefined);
    });
  }

  private async withClient(
    config: S3Config,
    work: (client: S3Client) => Promise<void>,
  ): Promise<void> {
    const client = new S3Client({
      region: config.region,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
      maxAttempts: 1, // The delivery queue owns retries.
      requestHandler: { connectionTimeout: 10_000, requestTimeout: 60_000 },
    });
    try {
      await work(client);
    } finally {
      client.destroy();
    }
  }
}

function objectKey(config: S3Config, fileName: string): string {
  const prefix = config.prefix.replace(/^\/+|\/+$/g, '');
  return prefix ? `${prefix}/${fileName}` : fileName;
}
