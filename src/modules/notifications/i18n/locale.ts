export const SUPPORTED_LOCALES = ['en', 'fr', 'es', 'pt'] as const;
export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];
export const DEFAULT_LOCALE: SupportedLocale = 'en';

/** BCP 47 tags used for Intl formatting of each supported language. */
const INTL_LOCALES: Record<SupportedLocale, string> = {
  en: 'en-US',
  fr: 'fr-FR',
  es: 'es-ES',
  pt: 'pt-BR',
};

export function isSupportedLocale(value: unknown): value is SupportedLocale {
  return typeof value === 'string' && (SUPPORTED_LOCALES as readonly string[]).includes(value);
}

/** Maps inputs like "pt-BR", "FR", "es_MX" to a supported locale, or the default. */
export function normalizeLocale(value: string | null | undefined): SupportedLocale {
  if (!value) return DEFAULT_LOCALE;
  const primary = value.trim().toLowerCase().split(/[-_]/)[0];
  return isSupportedLocale(primary) ? primary : DEFAULT_LOCALE;
}

/**
 * Picks the best supported locale from an Accept-Language header, honouring
 * q-values. Returns null when nothing in the header is supported.
 */
export function resolveLocaleFromAcceptLanguage(
  header: string | string[] | null | undefined,
): SupportedLocale | null {
  const value = Array.isArray(header) ? header.join(',') : header;
  if (!value) return null;

  const candidates = value
    .split(',')
    .map((part, index) => {
      const [tag, ...params] = part.trim().split(';');
      const qParam = params.find((p) => p.trim().startsWith('q='));
      const q = qParam ? Number(qParam.trim().slice(2)) : 1;
      return { tag: tag.trim(), q: Number.isFinite(q) ? q : 0, index };
    })
    .filter((c) => c.tag && c.tag !== '*' && c.q > 0)
    .sort((a, b) => b.q - a.q || a.index - b.index);

  for (const candidate of candidates) {
    const primary = candidate.tag.toLowerCase().split(/[-_]/)[0];
    if (isSupportedLocale(primary)) return primary;
  }
  return null;
}

export function intlLocale(locale: string | null | undefined): string {
  return INTL_LOCALES[normalizeLocale(locale)];
}

/**
 * Formats an amount for display. ISO 4217 currencies use the locale's currency
 * format; asset codes Intl does not know (e.g. USDC) fall back to a localised
 * number followed by the code.
 */
export function formatMoney(
  amount: string | number,
  currency: string,
  locale: string | null | undefined,
): string {
  const value = typeof amount === 'number' ? amount : Number(amount);
  if (!Number.isFinite(value)) return `${amount} ${currency}`;

  const tag = intlLocale(locale);
  const code = currency.toUpperCase();
  if (/^[A-Z]{3}$/.test(code)) {
    try {
      return new Intl.NumberFormat(tag, {
        style: 'currency',
        currency: code,
        currencyDisplay: 'symbol',
      }).format(value);
    } catch {
      // fall through to the plain number format
    }
  }
  const number = new Intl.NumberFormat(tag, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 7,
  }).format(value);
  return `${number} ${code}`;
}

export function formatDate(
  date: Date,
  locale: string | null | undefined,
  options: Intl.DateTimeFormatOptions = { year: 'numeric', month: 'long', day: 'numeric' },
): string {
  return new Intl.DateTimeFormat(intlLocale(locale), { timeZone: 'UTC', ...options }).format(date);
}

/** UI strings rendered on the hosted checkout page. */
export interface HostedCheckoutStrings {
  pageTitle: string;
  payWith: string;
  amountDue: string;
  payNow: string;
  processing: string;
  paymentSuccessful: string;
  paymentFailed: string;
  expired: string;
  expiresAt: string;
  orderSummary: string;
  subtotal: string;
  total: string;
  poweredBy: string;
  languageLabel: string;
}

const HOSTED_CHECKOUT_STRINGS: Record<SupportedLocale, HostedCheckoutStrings> = {
  en: {
    pageTitle: 'Checkout',
    payWith: 'Pay with',
    amountDue: 'Amount due',
    payNow: 'Pay now',
    processing: 'Processing your payment…',
    paymentSuccessful: 'Payment successful',
    paymentFailed: 'Payment failed',
    expired: 'This checkout session has expired',
    expiresAt: 'Expires at',
    orderSummary: 'Order summary',
    subtotal: 'Subtotal',
    total: 'Total',
    poweredBy: 'Powered by',
    languageLabel: 'Language',
  },
  fr: {
    pageTitle: 'Paiement',
    payWith: 'Payer avec',
    amountDue: 'Montant dû',
    payNow: 'Payer maintenant',
    processing: 'Traitement de votre paiement…',
    paymentSuccessful: 'Paiement réussi',
    paymentFailed: 'Échec du paiement',
    expired: 'Cette session de paiement a expiré',
    expiresAt: 'Expire le',
    orderSummary: 'Récapitulatif de la commande',
    subtotal: 'Sous-total',
    total: 'Total',
    poweredBy: 'Propulsé par',
    languageLabel: 'Langue',
  },
  es: {
    pageTitle: 'Pago',
    payWith: 'Pagar con',
    amountDue: 'Importe a pagar',
    payNow: 'Pagar ahora',
    processing: 'Procesando tu pago…',
    paymentSuccessful: 'Pago completado',
    paymentFailed: 'Pago fallido',
    expired: 'Esta sesión de pago ha caducado',
    expiresAt: 'Caduca el',
    orderSummary: 'Resumen del pedido',
    subtotal: 'Subtotal',
    total: 'Total',
    poweredBy: 'Con la tecnología de',
    languageLabel: 'Idioma',
  },
  pt: {
    pageTitle: 'Pagamento',
    payWith: 'Pagar com',
    amountDue: 'Valor a pagar',
    payNow: 'Pagar agora',
    processing: 'Processando seu pagamento…',
    paymentSuccessful: 'Pagamento concluído',
    paymentFailed: 'Falha no pagamento',
    expired: 'Esta sessão de pagamento expirou',
    expiresAt: 'Expira em',
    orderSummary: 'Resumo do pedido',
    subtotal: 'Subtotal',
    total: 'Total',
    poweredBy: 'Desenvolvido por',
    languageLabel: 'Idioma',
  },
};

/**
 * Returns the hosted checkout UI strings for a locale. Unsupported locales
 * fall back to English.
 */
export function getHostedCheckoutStrings(locale: string | null | undefined): HostedCheckoutStrings {
  return HOSTED_CHECKOUT_STRINGS[normalizeLocale(locale)];
}

/**
 * Resolves the effective locale for a checkout session. `auto` (or an empty
 * value) uses the Accept-Language header; unsupported values fall back to the
 * default locale.
 */
export function resolveCheckoutLocale(
  locale: string | null | undefined,
  acceptLanguage?: string | string[] | null,
): SupportedLocale {
  if (!locale || locale.trim().toLowerCase() === 'auto') {
    return resolveLocaleFromAcceptLanguage(acceptLanguage) ?? DEFAULT_LOCALE;
  }
  return normalizeLocale(locale);
}
