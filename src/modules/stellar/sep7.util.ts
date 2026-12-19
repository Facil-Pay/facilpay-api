export interface Sep7PaymentInput {
  destination: string;
  amount?: string | number | null;
  assetCode?: string | null;
  assetIssuer?: string | null;
  memo?: string | null;
  memoType?: string | null;
  callback?: string | null;
  originDomain?: string | null;
  signature?: string | null;
  /** Optional merchant memo template, e.g. `INV-{invoiceNumber}`. */
  memoTemplate?: string | null;
  /** Values used to render `{paymentId}`, `{invoiceNumber}`, `{reference}` placeholders. */
  memoValues?: Sep7MemoValues | null;
}

export interface Sep7MemoValues {
  paymentId?: string | number | null;
  invoiceNumber?: string | number | null;
  reference?: string | null;
}

const NATIVE_ASSET_CODE = 'XLM';

/** Stellar's maximum length (in bytes) for a text memo. */
export const MAX_TEXT_MEMO_BYTES = 28;

const MEMO_PLACEHOLDER_PATTERN = /\{(paymentId|invoiceNumber|reference)\}/g;

/**
 * Render a merchant memo template by substituting `{paymentId}`, `{invoiceNumber}`
 * and `{reference}` placeholders. Unknown placeholders are left untouched.
 */
export function renderMemoTemplate(
  template: string,
  values?: Sep7MemoValues | null,
): string {
  return template.replace(MEMO_PLACEHOLDER_PATTERN, (match, key: keyof Sep7MemoValues) => {
    const value = values?.[key];
    if (value === undefined || value === null) {
      return match;
    }
    return String(value);
  });
}

/**
 * Returns true when the given memo fits within Stellar's 28-byte text memo limit.
 */
export function isValidTextMemo(memo: string): boolean {
  return Buffer.byteLength(memo, 'utf8') <= MAX_TEXT_MEMO_BYTES;
}

/**
 * Build a SEP-0007 `web+stellar:pay` URI for a payment.
 *
 * When a merchant `memoTemplate` is provided, the memo is rendered from the
 * supplied `memoValues` and validated against Stellar's 28-byte text memo limit.
 * Muxed-address destinations (`M...`) omit the memo, as required by SEP-0007.
 *
 * @see https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0007.md
 */
export function buildSep7Uri(payment: Sep7PaymentInput): string {
  const params = new URLSearchParams();

  params.set('destination', payment.destination);

  if (payment.amount !== undefined && payment.amount !== null && payment.amount !== '') {
    params.set('amount', String(payment.amount));
  }

  const assetCode = payment.assetCode?.trim();
  if (assetCode && assetCode.toUpperCase() !== NATIVE_ASSET_CODE) {
    params.set('asset_code', assetCode);
    if (payment.assetIssuer) {
      params.set('asset_issuer', payment.assetIssuer);
    }
  }

  // Muxed-address payments must not carry a memo.
  const isMuxedDestination = payment.destination.startsWith('M');

  if (!isMuxedDestination) {
    let memo: string | null | undefined = payment.memo;

    const template = payment.memoTemplate?.trim();
    if (template) {
      const rendered = renderMemoTemplate(template, payment.memoValues);
      if (!isValidTextMemo(rendered)) {
        throw new Error(
          `Rendered memo "${rendered}" exceeds Stellar's ${MAX_TEXT_MEMO_BYTES}-byte text memo limit`,
        );
      }
      memo = rendered;
    }

    if (memo) {
      params.set('memo', memo);
      params.set('memo_type', payment.memoType ?? 'text');
    }
  }

  if (payment.callback) {
    params.set('callback', payment.callback);
  }

  if (payment.originDomain) {
    params.set('origin_domain', payment.originDomain);
  }

  if (payment.signature) {
    params.set('signature', payment.signature);
  }

  return `web+stellar:pay?${params.toString()}`;
}