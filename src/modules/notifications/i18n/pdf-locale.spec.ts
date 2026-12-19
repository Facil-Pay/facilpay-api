import { resolvePdfLocale } from './pdf-locale';

describe('PDF locale selection', () => {
  it('uses the customer locale first', () => expect(resolvePdfLocale('fr-FR', 'pt')).toBe('fr'));
  it('falls back to merchant locale for unsupported customer preferences', () => expect(resolvePdfLocale('de', 'pt-BR')).toBe('pt'));
  it('falls back to English when no supported preference exists', () => expect(resolvePdfLocale(null, 'xx')).toBe('en'));
});
