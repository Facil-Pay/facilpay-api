import { generateInvoicePdf, generateStandaloneInvoicePdf } from './invoice.generator';
import { pdfText, PDF_MESSAGES } from '../../notifications/i18n/pdf-messages';

const mockTexts: string[] = [];
jest.mock('pdfkit', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => {
    const doc: any = { page: { margins: { left: 50, right: 50, bottom: 50 }, width: 595, height: 842 }, y: 100 };
    for (const method of ['font', 'fontSize', 'fillColor', 'moveTo', 'lineTo', 'strokeColor', 'lineWidth', 'stroke', 'rect', 'fill', 'end']) doc[method] = jest.fn(() => doc);
    doc.text = jest.fn(value => { mockTexts.push(String(value)); doc.y += 12; return doc; });
    return doc;
  }),
}));

describe('PDF localisation', () => {
  beforeEach(() => { mockTexts.length = 0; });
  const invoice: any = { number: 1, status: 'PAID', customerName: 'Buyer', customerEmail: 'a@example.com', currency: 'USD', subtotal: '100', taxRate: '0', taxAmount: '0', total: '100', dueDate: new Date('2030-01-02T00:00:00Z'), createdAt: new Date('2030-01-01T00:00:00Z'), lineItems: [], poNumber: 'PO-42', customFields: [{ label: 'Project', value: 'Orion' }] };
  it('renders English invoice text', () => {
    generateStandaloneInvoicePdf({ invoice, locale: 'en' });
    expect(mockTexts.filter(t => /^(Invoice|Status:|Due:|Total:|Purchase order|Project)/.test(t))).toMatchInlineSnapshot(`
[
  "Invoice",
  "Status: Paid",
  "Due: January 2, 2030",
  "Purchase order: PO-42",
  "Project: Orion",
  "Total: $100.00",
]
`);
  });
  it('renders French invoice text', () => {
    generateStandaloneInvoicePdf({ invoice, locale: 'fr' });
    expect(mockTexts.filter(t => /^(Facture|Statut:|Échéance:|Total:|Bon de commande|Project)/.test(t))).toMatchInlineSnapshot(`
[
  "Facture",
  "Statut: Payée",
  "Échéance: 2 janvier 2030",
  "Bon de commande: PO-42",
  "Project: Orion",
  "Total: 100,00 $US",
]
`);
  });
  it('localises payment receipts too', () => {
    generateInvoicePdf({ locale: 'es', invoiceNumber: '1', generatedAt: invoice.createdAt, payment: { id: 'payment', status: 'COMPLETED', createdAt: invoice.createdAt, amount: 100, currency: 'USD', feeAmount: 0 } as any });
    expect(mockTexts).toContain('Factura de pago');
    expect(mockTexts).toContain('Completado');
  });
  it('falls back to English for missing translation keys', () => {
    PDF_MESSAGES.en.testFallback = 'English fallback';
    expect(pdfText('fr', 'testFallback')).toBe('English fallback');
    delete PDF_MESSAGES.en.testFallback;
    expect(pdfText('unsupported', 'Invoice')).toBe('Invoice');
  });
});
