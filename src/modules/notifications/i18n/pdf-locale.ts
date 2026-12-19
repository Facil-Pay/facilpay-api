import { resolveLocaleFromAcceptLanguage } from './locale';

export function resolvePdfLocale(...locales: Array<unknown>): string {
  for (const locale of locales) {
    if (typeof locale !== 'string') continue;
    const supported = resolveLocaleFromAcceptLanguage(locale);
    if (supported) return supported;
  }
  return 'en';
}
