import { normalizeCountryCode, resolvePayerCountry } from './country-code';

describe('normalizeCountryCode', () => {
  it.each([
    ['NG', 'NG'],
    [' br ', 'BR'],
    ['us', 'US'],
  ])('normalises %p to %p', (input, expected) => {
    expect(normalizeCountryCode(input)).toBe(expected);
  });

  it.each([null, undefined, '', 'USA', 'N', '12', 42, {}])(
    'returns null for %p',
    (input) => {
      expect(normalizeCountryCode(input)).toBeNull();
    },
  );
});

describe('resolvePayerCountry', () => {
  it('looks up the IP and normalises the result', () => {
    const lookup = { lookupCountry: jest.fn().mockReturnValue('de') };
    expect(resolvePayerCountry(lookup, '81.2.69.142')).toBe('DE');
    expect(lookup.lookupCountry).toHaveBeenCalledWith('81.2.69.142');
  });

  it('returns null without an IP or lookup service', () => {
    const lookup = { lookupCountry: jest.fn() };
    expect(resolvePayerCountry(lookup, undefined)).toBeNull();
    expect(resolvePayerCountry(undefined, '81.2.69.142')).toBeNull();
    expect(lookup.lookupCountry).not.toHaveBeenCalled();
  });

  it('never throws when the lookup fails or finds nothing', () => {
    expect(
      resolvePayerCountry(
        {
          lookupCountry: () => {
            throw new Error('db missing');
          },
        },
        '1.1.1.1',
      ),
    ).toBeNull();
    expect(
      resolvePayerCountry({ lookupCountry: () => null }, '10.0.0.1'),
    ).toBeNull();
  });
});
