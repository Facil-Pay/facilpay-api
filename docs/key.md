# API Keys

API keys authenticate requests to the FacilPay API.

## Creating a key

Create an API key from the FacilPay dashboard. Copy the key when it is shown and store it securely.

## Using a key

Send the key in the `Authorization` header:

```http
Authorization: Bearer YOUR_API_KEY
```

## Security

- Never expose API keys in source code or public repositories.
- Use environment variables or a secrets manager in production.
- Rotate a key immediately if it is exposed.
- Use separate keys for development and production where possible.
