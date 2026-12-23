import {
  isValidIsoCountryCode,
  removeAddressFromBook,
  setDefaultAddressForType,
  type AddressBookItem,
} from './customer-addresses.util';

describe('customer-addresses.util', () => {
  it('validates ISO 3166-1 alpha-2 country codes', () => {
    expect(isValidIsoCountryCode('NG')).toBe(true);
    expect(isValidIsoCountryCode('US')).toBe(true);
    expect(isValidIsoCountryCode('NGA')).toBe(false);
    expect(isValidIsoCountryCode('12')).toBe(false);
  });

  it('enforces only one default per type and unsets cleanly on delete', () => {
    const initial: AddressBookItem[] = [
      { id: 'a1', type: 'billing', isDefault: true, country: 'NG' },
      { id: 'a2', type: 'billing', isDefault: false, country: 'US' },
      { id: 'a3', type: 'shipping', isDefault: true, country: 'GB' },
    ];

    const updated = setDefaultAddressForType(initial, 'a2', 'billing');
    expect(updated.find((a) => a.id === 'a1')?.isDefault).toBe(false);
    expect(updated.find((a) => a.id === 'a2')?.isDefault).toBe(true);
    expect(updated.find((a) => a.id === 'a3')?.isDefault).toBe(true);

    const afterDelete = removeAddressFromBook(updated, 'a2');
    expect(afterDelete.some((a) => a.id === 'a2')).toBe(false);
    expect(afterDelete.filter((a) => a.type === 'billing' && a.isDefault)).toHaveLength(0);
  });
});
