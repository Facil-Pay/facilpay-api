export interface CustomerDedupeCandidate {
  id: string;
  merchantId: string;
  email: string;
  phone?: string | null;
  walletAddresses?: string[];
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function normalizePhone(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const normalized = phone.replace(/\s+/g, '').trim().toLowerCase();
  return normalized.length > 0 ? normalized : null;
}

export function normalizeWalletAddress(address: string | null | undefined): string | null {
  if (!address) return null;
  const normalized = address.trim().toLowerCase();
  return normalized.length > 0 ? normalized : null;
}

export function findPossibleDuplicateIds(
  merchantId: string,
  input: {
    email: string;
    phone?: string | null;
    walletAddress?: string | null;
  },
  existing: CustomerDedupeCandidate[],
): string[] {
  const targetEmail = normalizeEmail(input.email);
  const targetPhone = normalizePhone(input.phone);
  const targetWallet = normalizeWalletAddress(input.walletAddress);

  const matches = new Set<string>();
  for (const candidate of existing) {
    if (candidate.merchantId !== merchantId) continue;

    if (normalizeEmail(candidate.email) === targetEmail) {
      matches.add(candidate.id);
      continue;
    }
    const candPhone = normalizePhone(candidate.phone);
    if (targetPhone && candPhone && candPhone === targetPhone) {
      matches.add(candidate.id);
      continue;
    }
    if (targetWallet && candidate.walletAddresses?.length) {
      const hasWallet = candidate.walletAddresses.some(
        (w) => normalizeWalletAddress(w) === targetWallet,
      );
      if (hasWallet) {
        matches.add(candidate.id);
      }
    }
  }
  return Array.from(matches);
}
