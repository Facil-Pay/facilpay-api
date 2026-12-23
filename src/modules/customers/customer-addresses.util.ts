import type { CustomerAddressType } from './entities/customer-address.entity';

export interface AddressBookItem {
  id: string;
  type: CustomerAddressType;
  isDefault: boolean;
  country: string;
}

export function isValidIsoCountryCode(code: string): boolean {
  return /^[A-Z]{2}$/.test(code.trim().toUpperCase());
}

/**
 * Enforces at most one default address per type (`billing` / `shipping`).
 */
export function setDefaultAddressForType<T extends AddressBookItem>(
  addresses: T[],
  targetId: string,
  type: CustomerAddressType,
): T[] {
  return addresses.map((addr) => {
    if (addr.type !== type) return addr;
    return { ...addr, isDefault: addr.id === targetId };
  });
}

/**
 * Deleting a default address unsets `isDefault` cleanly without throwing.
 */
export function removeAddressFromBook<T extends AddressBookItem>(
  addresses: T[],
  targetId: string,
): T[] {
  return addresses
    .filter((addr) => addr.id !== targetId)
    .map((addr) => (addr.id === targetId ? { ...addr, isDefault: false } : addr));
}
