import { pdfText } from '../../notifications/i18n/pdf-messages';
import { formatDate, formatMoney, intlLocale } from '../../notifications/i18n/locale';
import type PDFKitType from 'pdfkit';
import PDFDocument from 'pdfkit';
import type { Payment } from '../payment.entity';

export interface InvoiceData {
  locale?: string | null;
  payment: Payment;
  invoiceNumber: string;
  generatedAt: Date;
  branding?: {
    displayName: string;
    logo: string | null;
    primaryColor: string;
    supportEmail: string | null;
    supportUrl: string | null;
    invoiceFooter?: string | null;
    taxId?: string | null;
  };
}

export interface StandaloneInvoiceData {
  locale?: string | null;
  invoice: {
    poNumber?: string | null;
    customFields?: Array<{ label: string; value: string }>;
    number: number;
    status: string;
    customerName: string | null;
    customerEmail: string;
    currency: string;
    subtotal: string | number;
    taxRate: string | number;
    taxAmount: string | number;
    total: string | number;
    discountAmount?: string;
    discountDeadline?: Date | null;
    amountDue?: string;
    dueDate: Date;
    createdAt: Date;
    lineItems: Array<{
      description: string;
      quantity: string | number;
      unitPrice: string | number;
      amount: string | number;
    }>;
  };
  branding?: InvoiceData['branding'];
}

// Default FacilPay branding
const DEFAULT_BRANDING = {
  displayName: 'FacilPay',
  logo: null,
  primaryColor: '#1a1a2e',
  supportEmail: 'support@facilpay.com',
  supportUrl: 'https://facilpay.com',
};

/**
 * Draws a horizontal rule line at the current y position.
 */
function drawHRule(doc: PDFKitType.PDFDocument, y: number): void {
  const left = doc.page.margins.left;
  const right = doc.page.width - doc.page.margins.right;
  doc
    .moveTo(left, y)
    .lineTo(right, y)
    .strokeColor('#cccccc')
    .lineWidth(0.5)
    .stroke()
    .strokeColor('#000000')
    .lineWidth(1);
}

/**
 * Renders a labelled row: label on the left, value on the right.
 */
function labelRow(
  doc: PDFKitType.PDFDocument,
  label: string,
  value: string,
  y: number,
): void {
  const left = doc.page.margins.left;
  const right = doc.page.width - doc.page.margins.right;
  const midpoint = left + (right - left) * 0.45;

  doc
    .font('Helvetica-Bold')
    .fontSize(9)
    .fillColor('#555555')
    .text(label, left, y, { width: midpoint - left });

  doc
    .font('Helvetica')
    .fontSize(9)
    .fillColor('#111111')
    .text(value, midpoint, y, { width: right - midpoint, align: 'right' });
}

/**
 * Generates a professional invoice PDF document for a completed payment.
 * Returns a PDFDocument that can be piped to a response stream.
 */
export function generateInvoicePdf(data: InvoiceData): PDFKitType.PDFDocument {
  const { payment, invoiceNumber, generatedAt, branding } = data;
  const brand = { ...DEFAULT_BRANDING, ...branding };
  const t = (key: string) => pdfText(data.locale, key);
  const amount = (value: string | number, currency: string) => formatMoney(value, currency, data.locale);
  const date = (value: Date) => formatDate(value, data.locale);
  const doc = new PDFDocument({ size: 'A4', margin: 50 });

  const pageLeft = doc.page.margins.left;
  const pageRight = doc.page.width - doc.page.margins.right;
  const contentWidth = pageRight - pageLeft;

  /* ──────────────────────────────────────────
     HEADER — Brand + Invoice title
  ────────────────────────────────────────── */
  doc
    .font('Helvetica-Bold')
    .fontSize(24)
    .fillColor(brand.primaryColor)
    .text(brand.displayName, pageLeft, 50);

  doc
    .font('Helvetica')
    .fontSize(10)
    .fillColor('#666666')
    .text(t("Payment Invoice"), pageLeft, 80);

  // Invoice number block (top-right)
  doc
    .font('Helvetica-Bold')
    .fontSize(10)
    .fillColor('#1a1a2e')
    .text(t("INVOICE"), pageRight - 160, 50, { width: 160, align: 'right' });

  doc
    .font('Helvetica')
    .fontSize(9)
    .fillColor('#333333')
    .text(`#${invoiceNumber}`, pageRight - 160, 65, {
      width: 160,
      align: 'right',
    });

  doc
    .font('Helvetica')
    .fontSize(9)
    .fillColor('#666666')
    .text(`${t("Generated")}: ${date(generatedAt)}`, pageRight - 160, 80, {
      width: 160,
      align: 'right',
    });

  drawHRule(doc, 105);

  /* ──────────────────────────────────────────
     TRANSACTION DETAILS SECTION
  ────────────────────────────────────────── */
  let y = 120;

  doc
    .font('Helvetica-Bold')
    .fontSize(11)
    .fillColor('#1a1a2e')
    .text(t("Transaction Details"), pageLeft, y);

  y += 20;
  drawHRule(doc, y);
  y += 12;

  const rows: Array<[string, string]> = [
    [t("Transaction ID"), payment.id],
    [t("Status"), t(payment.status)],
    [t("Date"), date(payment.createdAt as Date)],
    [
      t("Amount"),
      `${amount(payment.amount, payment.currency)}`,
    ],
  ];

  if (payment.description) {
    rows.push([t("Description"), payment.description]);
  }

  if (payment.externalReference) {
    rows.push([t("Reference"), payment.externalReference]);
  }

  for (const [label, value] of rows) {
    labelRow(doc, label, value, y);
    y += 20;
  }

  y += 4;
  drawHRule(doc, y);
  y += 20;

  /* ──────────────────────────────────────────
     MERCHANT DETAILS SECTION
  ────────────────────────────────────────── */
  doc
    .font('Helvetica-Bold')
    .fontSize(11)
    .fillColor('#1a1a2e')
    .text(t("Merchant Details"), pageLeft, y);

  y += 20;
  drawHRule(doc, y);
  y += 12;

  if (payment.merchantId) {
    labelRow(doc, t("Merchant ID"), payment.merchantId, y);
    y += 20;
  }

  if (payment.merchantEmail) {
    labelRow(doc, t("Merchant Email"), payment.merchantEmail, y);
    y += 20;
  }

  if (!payment.merchantId && !payment.merchantEmail) {
    doc
      .font('Helvetica')
      .fontSize(9)
      .fillColor('#999999')
      .text(t("No merchant details available."), pageLeft, y);
    y += 20;
  }

  y += 4;
  drawHRule(doc, y);
  y += 20;

  /* ──────────────────────────────────────────
     PAYER DETAILS SECTION
  ────────────────────────────────────────── */
  doc
    .font('Helvetica-Bold')
    .fontSize(11)
    .fillColor('#1a1a2e')
    .text(t("Payer Details"), pageLeft, y);

  y += 20;
  drawHRule(doc, y);
  y += 12;

  if (payment.payerEmail) {
    labelRow(doc, t("Payer Email"), payment.payerEmail, y);
    y += 20;
  } else {
    doc
      .font('Helvetica')
      .fontSize(9)
      .fillColor('#999999')
      .text(t("No payer details available."), pageLeft, y);
    y += 20;
  }

  y += 4;
  drawHRule(doc, y);
  y += 20;

  /* ──────────────────────────────────────────
     AMOUNT SUMMARY BOX
  ────────────────────────────────────────── */
  const boxX = pageRight - 200;
  const boxWidth = 200;
  const boxPadding = 10;
  const boxY = y;

  doc
    .rect(boxX, boxY, boxWidth, 80)
    .fillColor('#f5f5f5')
    .fill()
    .fillColor('#111111');

  doc
    .font('Helvetica-Bold')
    .fontSize(10)
    .fillColor('#1a1a2e')
    .text(t("Payment Summary"), boxX + boxPadding, boxY + boxPadding, {
      width: boxWidth - boxPadding * 2,
    });

  doc
    .font('Helvetica')
    .fontSize(9)
    .fillColor('#555555')
    .text(
      `${t("Amount")}: ${amount(payment.amount, payment.currency)}`,
      boxX + boxPadding,
      boxY + 28,
      { width: boxWidth - boxPadding * 2 },
    );

  if (Number(payment.feeAmount) > 0) {
    doc.text(
      `${t("Fee")}: ${amount(payment.feeAmount, payment.currency)}`,
      boxX + boxPadding,
      boxY + 44,
      { width: boxWidth - boxPadding * 2 },
    );

    doc
      .font('Helvetica-Bold')
      .fontSize(10)
      .fillColor('#1a1a2e')
      .text(
        `${t("Net")}: ${amount(payment.netAmount, payment.currency)}`,
        boxX + boxPadding,
        boxY + 58,
        { width: boxWidth - boxPadding * 2 },
      );
  } else {
    doc
      .font('Helvetica-Bold')
      .fontSize(10)
      .fillColor('#1a1a2e')
      .text(
        `${t("Total")}: ${amount(payment.amount, payment.currency)}`,
        boxX + boxPadding,
        boxY + 44,
        { width: boxWidth - boxPadding * 2 },
      );
  }

  y += 100;

  /* ──────────────────────────────────────────
     FOOTER
  ────────────────────────────────────────── */
  const footerY = doc.page.height - doc.page.margins.bottom - 40;
  drawHRule(doc, footerY);

  const footerText = brand.invoiceFooter || (brand.supportUrl
    ? `${t("This is an automatically generated invoice.")} ${brand.displayName} — ${brand.supportUrl}`
    : `This is an automatically generated invoice. ${brand.displayName}`);

  doc
    .font('Helvetica')
    .fontSize(8)
    .fillColor('#aaaaaa')
    .text(
      footerText,
      pageLeft,
      footerY + 10,
      { width: contentWidth, align: 'center' },
    );

  doc.end();
  return doc;
}

export function generateStandaloneInvoicePdf(
  data: StandaloneInvoiceData,
): PDFKitType.PDFDocument {
  const { invoice } = data;
  const brand = { ...DEFAULT_BRANDING, ...data.branding };
  const t = (key: string) => pdfText(data.locale, key);
  const amount = (value: string | number, currency: string) => formatMoney(value, currency, data.locale);
  const date = (value: Date) => formatDate(value, data.locale);
  const number = (value: string | number) => new Intl.NumberFormat(intlLocale(data.locale), { maximumFractionDigits: 3 }).format(Number(value));
  const number = (value: string | number) => new Intl.NumberFormat(intlLocale(data.locale), { maximumFractionDigits: 3 }).format(Number(value));
  const doc = new PDFDocument({ size: 'A4', margin: 50 });
  const left = doc.page.margins.left;
  const right = doc.page.width - doc.page.margins.right;
  const width = right - left;
  const invoiceNumber = `INV-${String(invoice.number).padStart(6, '0')}`;

  doc.font('Helvetica-Bold').fontSize(24).fillColor(brand.primaryColor).text(brand.displayName, left, 50);
  doc.font('Helvetica').fontSize(10).fillColor('#666666').text(t("Invoice"), left, 80);
  doc.font('Helvetica-Bold').fontSize(10).fillColor(brand.primaryColor)
    .text(invoiceNumber, right - 160, 50, { width: 160, align: 'right' });
  doc.font('Helvetica').fontSize(9).fillColor('#333333')
    .text(`${t("Status")}: ${t(invoice.status)}`, right - 160, 66, { width: 160, align: 'right' })
    .text(`${t("Issued")}: ${date(invoice.createdAt)}`, right - 160, 80, { width: 160, align: 'right' })
    .text(`${t("Due")}: ${date(invoice.dueDate)}`, right - 160, 94, { width: 160, align: 'right' });
  drawHRule(doc, 120);

  let y = 138;
  doc.font('Helvetica-Bold').fontSize(11).fillColor(brand.primaryColor).text(t("Bill To"), left, y);
  y += 18;
  doc.font('Helvetica').fontSize(9).fillColor('#111111')
    .text(invoice.customerName || invoice.customerEmail, left, y, { width });
  if (invoice.customerName) {
    y += 14;
    doc.text(invoice.customerEmail, left, y, { width });
  }

  y += 24;
  if (invoice.poNumber) {
    doc.text(t('Purchase order') + ': ' + invoice.poNumber, left, y, { width });
    y = doc.y + 10;
  }
  for (const field of invoice.customFields ?? []) {
    doc.text(field.label + ': ' + field.value, left, y, { width });
    y = doc.y + 10;
  }
  y += 8;
  doc.font('Helvetica-Bold').fontSize(9).fillColor('#555555');
  doc.text(t("Description"), left, y, { width: width * 0.48 });
  doc.text(t("Qty"), left + width * 0.5, y, { width: width * 0.12, align: 'right' });
  doc.text(t("Unit price"), left + width * 0.64, y, { width: width * 0.17, align: 'right' });
  doc.text(t("Amount"), left + width * 0.83, y, { width: width * 0.17, align: 'right' });
  y += 16;
  drawHRule(doc, y);
  y += 10;
  for (const item of invoice.lineItems) {
    doc.font('Helvetica').fontSize(9).fillColor('#111111');
    doc.text(item.description, left, y, { width: width * 0.48 });
    doc.text(number(item.quantity), left + width * 0.5, y, { width: width * 0.12, align: 'right' });
    doc.text(`${amount(item.unitPrice, invoice.currency)}`, left + width * 0.64, y, { width: width * 0.17, align: 'right' });
    doc.text(`${amount(item.amount, invoice.currency)}`, left + width * 0.83, y, { width: width * 0.17, align: 'right' });
    y += 20;
  }

  y += 6;
  drawHRule(doc, y);
  y += 12;
  labelRow(doc, t("Subtotal"), `${amount(invoice.subtotal, invoice.currency)}`, y);
  y += 18;
  labelRow(doc, `${t("Tax")} (${number(invoice.taxRate)}%)`, `${amount(invoice.taxAmount, invoice.currency)}`, y);
  y += 20;
  if (Number(invoice.discountAmount ?? 0) > 0) {
    labelRow(doc, 'Early payment discount' + (invoice.discountDeadline ? ' (before ' + invoice.discountDeadline.toISOString() + ')' : ''), '-' + invoice.discountAmount + ' ' + invoice.currency, y);
    y += 20;
  }
  doc.font('Helvetica-Bold').fontSize(11).fillColor(brand.primaryColor)
    .text(`Total: ${(Number(invoice.total) - Number(invoice.discountAmount ?? 0)).toFixed(2)} ${invoice.currency}`, left, y, { width, align: 'right' });

  if (invoice.amountDue !== undefined) {
    y += 20;
    labelRow(doc, 'Amount due', invoice.amountDue + ' ' + invoice.currency, y);
  }
  const footerY = doc.page.height - doc.page.margins.bottom - 30;
  drawHRule(doc, footerY);
  doc.font('Helvetica').fontSize(8).fillColor('#888888')
    .text(brand.displayName, left, footerY + 10, { width, align: 'center' });
  doc.end();
  return doc;
}
