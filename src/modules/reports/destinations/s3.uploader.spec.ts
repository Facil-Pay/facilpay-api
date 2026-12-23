import {
  DeleteObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { S3Uploader } from './s3.uploader';

describe('S3Uploader', () => {
  const config = {
    bucket: 'finance',
    region: 'eu-west-1',
    prefix: '/facilpay/',
    accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
    secretAccessKey: 's',
  };
  const send = jest.spyOn(S3Client.prototype, 'send') as unknown as jest.Mock;
  beforeEach(() => send.mockReset().mockResolvedValue({}));
  afterAll(() => send.mockRestore());

  it('puts the report under the prefix', async () => {
    await new S3Uploader().upload(config, 'a.csv', Buffer.from('x'));
    expect(send.mock.calls[0][0]).toBeInstanceOf(PutObjectCommand);
    expect(send.mock.calls[0][0].input).toMatchObject({
      Bucket: 'finance',
      Key: 'facilpay/a.csv',
    });
  });

  it('passes a connection test without delete permission but not without put', async () => {
    send.mockImplementation((command) =>
      command instanceof DeleteObjectCommand
        ? Promise.reject(new Error('AccessDenied'))
        : Promise.resolve({}),
    );
    await expect(new S3Uploader().test(config)).resolves.toBeUndefined();
    send.mockRejectedValue(new Error('AccessDenied'));
    await expect(new S3Uploader().test(config)).rejects.toThrow('AccessDenied');
  });
});
