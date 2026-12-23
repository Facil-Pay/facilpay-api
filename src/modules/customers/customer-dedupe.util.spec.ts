import {
  findPossibleDuplicateIds,
  type CustomerDedupeCandidate,
} from './customer-dedupe.util';

describe('customer-dedupe.util', () => {
  const existing: CustomerDedupeCandidate[] = [
    {
      id: 'c1',
      merchantId: 'm1',
      email: 'Jane.Doe@Example.com',
      phone: '+234 800 123 4567',
      walletAddresses: ['0xAbCdEf1234567890'],
    },
    {
      id: 'c2',
      merchantId: 'm2',
      email: 'jane.doe@example.com',
      phone: '+2348001234567',
      walletAddresses: ['0xabcdef1234567890'],
    },
  ];

  it('matches case- and whitespace-insensitively within the same merchant only', () => {
    const byEmail = findPossibleDuplicateIds(
      'm1',
      { email: '  jane.doe@example.com  ' },
      existing,
    );
    expect(byEmail).toEqual(['c1']);

    const byPhone = findPossibleDuplicateIds(
      'm1',
      { email: 'other@example.com', phone: '+2348001234567' },
      existing,
    );
    expect(byPhone).toEqual(['c1']);

    const byWallet = findPossibleDuplicateIds(
      'm1',
      { email: 'other@example.com', walletAddress: '  0xABCDEF1234567890 ' },
      existing,
    );
    expect(byWallet).toEqual(['c1']);
  });
});
