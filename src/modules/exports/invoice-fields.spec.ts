import { DatabaseExportsSource, sanitizeCsvCell } from './exports.service';

describe('Invoice export fields', () => {
  it('selects PO and custom fields and applies a bound merchant-scoped filter', async () => {
    const query = jest.fn().mockResolvedValue([]);
    const source = new DatabaseExportsSource({ query } as any);
    for await (const _batch of source.streamRows('invoices', { merchantId: 'merchant', poNumber: 'PO-42' }, 100)) { /* consume */ }
    expect(query).toHaveBeenCalledWith(expect.stringContaining('i."poNumber", i."customFields"'), ['merchant', 'PO-42', 100, 0]);
    expect(query.mock.calls[0][0]).toContain('i."poNumber" = $2');
  });
  it('preserves custom field arrays as JSON in CSV', () => {
    expect(sanitizeCsvCell([{ label: 'Project', value: 'Orion' }])).toBe('"[{""label"":""Project"",""value"":""Orion""}]"');
  });
});
