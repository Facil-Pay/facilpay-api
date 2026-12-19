import PDFDocument from 'pdfkit';
import { generateStandaloneInvoicePdf } from '../payments/export/invoice.generator';

jest.mock('pdfkit', () => jest.fn());

describe('invoice PDF discount', () => {
  it('prints the discount as a separate line and the amount due as the total', () => {
    const doc: any = { page: { margins: { left: 50, right: 50, top: 50, bottom: 50 }, width: 595, height: 842 } };
    for (const method of ['font', 'fontSize', 'fillColor', 'text', 'moveTo', 'lineTo', 'strokeColor', 'lineWidth', 'stroke', 'end']) doc[method] = jest.fn(() => doc);
    (PDFDocument as unknown as jest.Mock).mockImplementation(() => doc);
    generateStandaloneInvoicePdf({ invoice: {
      number: 1, status: 'OPEN', customerName: null, customerEmail: 'buyer@example.com', currency: 'USD',
      subtotal: '100.00', taxRate: '0.00', taxAmount: '0.00', total: '100.00', amountDue: '98.00', discountAmount: '2.00',
      discountDeadline: new Date('2030-01-11T00:00:00Z'), dueDate: new Date('2030-01-31'), createdAt: new Date('2030-01-01'), lineItems: [],
    } });
    const texts = doc.text.mock.calls.map(([text]) => text);
    expect(texts).toContain('Early payment discount (before 2030-01-11T00:00:00.000Z)');
    expect(texts).toContain('-2.00 USD');
    expect(texts).toContain('Total: 98.00 USD');
  });
});
