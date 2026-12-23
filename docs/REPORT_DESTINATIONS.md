# Report Subscriptions and Destinations

A report subscription sends a daily, weekly or monthly report by email, or uploads it as a CSV to your SFTP server or S3 bucket.

All routes are under `/v1/reports/subscriptions` and require a merchant JWT.

## Destinations

| `destination` | Settings | What is delivered |
| --- | --- | --- |
| `email` (default) | `recipients` | Payment summary by email |
| `sftp` | `sftp` | CSV of the period's records |
| `s3` | `s3` | CSV of the period's records |

For SFTP and S3, `reportType` selects the records in the file (default `payments`), and `recipients` is optional: those addresses are also alerted when a delivery fails.

### SFTP

```json
{
  "frequency": "DAILY",
  "timezone": "Africa/Lagos",
  "destination": "sftp",
  "reportType": "payments",
  "sftp": {
    "host": "sftp.merchant.example",
    "port": 22,
    "username": "facilpay",
    "privateKey": "-----BEGIN OPENSSH PRIVATE KEY-----\n...",
    "hostKeyFingerprint": "SHA256:nThbg6kXUpJWGl7E1IGOCspRomTxdCARLviKw6E5SY8",
    "directory": "/reports"
  }
}
```

Give a `password` or a `privateKey` (with `passphrase` if it has one). The directory must already exist, and the host must resolve to a public IP address.

`hostKeyFingerprint` pins the server's identity. Get it from the server's administrator, or run this on the server:

```bash
ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub
```

If the server presents a different key, no credentials or data are sent. The delivery fails at once, without retries, and you are alerted. After a planned key change, update the fingerprint.

### S3

```json
{
  "frequency": "MONTHLY",
  "destination": "s3",
  "s3": {
    "bucket": "merchant-finance-reports",
    "region": "eu-west-1",
    "prefix": "facilpay/reports",
    "accessKeyId": "AKIAXXXXXXXXXXXXXXXX",
    "secretAccessKey": "..."
  }
}
```

Use an IAM user that only has `s3:PutObject` on that prefix. With `s3:DeleteObject` as well, the connection test can remove its test file.

## File names

`<reportType>-<frequency>_<first day>_<last day>.csv`, for example `payments-weekly_2026-01-01_2026-01-07.csv`. Both days are inclusive and in the subscription's timezone.

## Testing a connection

```
POST /v1/reports/subscriptions/:id/test-connection
```

Connects with the stored settings, writes a small file and removes it. The result is always `200 OK`:

```json
{ "success": false, "error": "All configured authentication methods failed" }
```

Email subscriptions return `400`.

## Failures and retries

A failed upload is tried 6 times in total, waiting 1, 2, 4, 8 and 16 minutes between attempts. After the last one, the merchant and any `recipients` are emailed. `lastDeliveryStatus` (`pending`, `retrying`, `delivered` or `failed`) and `lastDeliveryError` on the subscription show the latest result.

## Credential storage

Settings are encrypted with AES-256-GCM using `REPORT_DESTINATION_ENCRYPTION_KEY` and are never returned by the API. Without that variable, creating an SFTP or S3 subscription returns `503`. See [Environment](./ENVIRONMENT.md#report-destinations).
