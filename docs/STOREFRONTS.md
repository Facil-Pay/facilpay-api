# Storefronts

Storefronts let one merchant account manage multiple brands. All storefronts
continue to share the merchant's balance, payment processing, and settlements.

## Endpoints

All management endpoints require the merchant's bearer token.

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/v1/storefronts` | Create a storefront |
| `GET` | `/v1/storefronts` | List storefronts |
| `GET` | `/v1/storefronts/:id` | Retrieve a storefront |
| `PATCH` | `/v1/storefronts/:id` | Update its name, branding, support details, or custom domain |
| `DELETE` | `/v1/storefronts/:id` | Remove a non-default storefront |

Storefronts support `name`, `displayName`, `logo`, `primaryColor`,
`supportEmail`, `supportUrl`, `receiptFooter`, `invoiceFooter`, and `taxId`.
`customDomain` starts DNS verification; the storefront response includes the
TXT record to publish. The custom host is used for hosted pages only after
verification.

The default storefront cannot be deleted. Deleting another storefront
reassigns its existing payments, links, invoices, and checkout sessions to the
default storefront. It does not move funds or change settlement ownership.

## Associating resources

Payment, payment-link, invoice, and checkout-session creation accepts an
optional `storefrontId`. When omitted, the merchant's default storefront is
used. A payment created from an invoice, link, or checkout session inherits
that resource's storefront. A storefront must belong to the authenticated
merchant.

Payment, refund/dispute, and source analytics accept the same optional
`storefrontId` query parameter, for example:

```http
GET /v1/analytics/payments?storefrontId=123e4567-e89b-12d3-a456-426614174000
Authorization: Bearer <token>
```

Invoice emails, invoice PDFs, payment confirmations, and hosted checkout use
the selected storefront's branding when available. Existing merchant branding
is copied to the default storefront by the migration.

## Migration and rollback

The storefront migration creates a default storefront for existing merchant
accounts, copies existing branding, associates existing records with that
default, and adds nullable storefront references. Run `npm run migrate` to
apply it. `npm run migrate:revert` reverses the schema change and removes
storefront data, so export any storefront configuration before rolling it
back.
