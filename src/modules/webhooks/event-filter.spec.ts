import { BadRequestException } from '@nestjs/common';
import { matchesFilter, parseFilter } from './event-filter';

const matches = (filter: string, data: object, event = 'payment.completed') =>
  matchesFilter(parseFilter(filter), { event, data });

describe('webhook event filter', () => {
  it.each([
    [
      'amount > 1000 AND currency = "USD"',
      { amount: 1500, currency: 'USD' },
      true,
    ],
    [
      'amount > 1000 AND currency = "USD"',
      { amount: 1000, currency: 'USD' },
      false,
    ],
    [
      'amount > 1000 AND currency = "USD"',
      { amount: 1500, currency: 'EUR' },
      false,
    ],
    ['amount >= 1000', { amount: '1000.00' }, true],
    ['amount<=-1.5', { amount: -2 }, true],
    ["currency != 'USD'", { currency: 'EUR' }, true],
    ['amount != 5', { amount: 5 }, false],
  ])('%s on %j is %s', (filter, data, expected) => {
    expect(matches(filter, data)).toBe(expected);
  });

  it('binds AND tighter than OR and honours parentheses', () => {
    const data = { amount: 1, currency: 'USD', status: 'FAILED' };
    expect(
      matches('currency = "USD" OR amount > 5 AND status = "X"', data),
    ).toBe(true);
    expect(
      matches('(currency = "USD" or amount > 5) and status = "X"', data),
    ).toBe(false);
  });

  it('finds the amount and currency of refunds, invoices and disputes', () => {
    expect(
      matches('amount > 10 AND currency = "USD"', {
        refund: { amount: 20 },
        payment: { amount: 5, currency: 'USD' },
      }),
    ).toBe(true);
    expect(matches('amount > 10', { total: '20.00' })).toBe(true);
    expect(matches('amount > 10', { disputedAmount: 20 })).toBe(true);
  });

  it('can compare the event type', () => {
    const filter = 'event != "payment.completed" OR amount > 1000';
    expect(matches(filter, { amount: 5 })).toBe(false);
    expect(matches(filter, {}, 'payment.failed')).toBe(true);
  });

  it('never matches a field the event lacks, even with !=', () => {
    expect(matches('currency != "USD"', {})).toBe(false);
    expect(matches('amount < 5', { amount: null })).toBe(false);
    expect(matches('amount < 5', { amount: '' })).toBe(false);
    expect(matches('amount < 5', { amount: { valueOf: 1 } })).toBe(false);
  });

  it.each([
    ['', 'expected a field name'],
    ['amount >', 'expected a number'],
    ['amount > "5"', 'expected a number'],
    ['amount > 5abc', 'unexpected input'],
    ['currency = USD', 'expected a quoted string'],
    ['currency > "USD"', 'only supports = and !='],
    ['merchantId = "x"', 'unknown field'],
    ['constructor = "x"', 'unknown field'],
    ['data.amount > 5', 'unknown field'],
    ['amount > 5 currency = "USD"', 'expected AND, OR'],
    ['(amount > 5', 'expected ")"'],
    ['amount > 5)', 'expected AND, OR'],
    ['process.exit()', 'unknown field'],
    ['amount > 5; amount < 1', 'unexpected input'],
    ['currency = "USD', 'unexpected input'],
    [`${'('.repeat(11)}amount > 5${')'.repeat(11)}`, 'nested deeper'],
    [Array(21).fill('amount > 5').join(' AND '), 'at most 20 comparisons'],
    [`currency = "${'x'.repeat(500)}"`, 'at most 500 characters'],
  ])('rejects %s', (filter, message) => {
    expect(() => parseFilter(filter)).toThrow(BadRequestException);
    expect(() => parseFilter(filter)).toThrow(message);
  });
});
