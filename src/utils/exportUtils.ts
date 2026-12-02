import { jsPDF } from 'jspdf';
import QRCode from 'qrcode';
import {
  type BillDoc,
  type BranchDoc,
  type PaymentDoc,
  type RestaurantDoc,
  type SettingsDoc,
  formatDateIST,
  formatDateTimeIST,
  formatTimeIST,
} from '../types';

export interface ReceiptQrPayloadInfo {
  payload: string;
  mode: 'UPI' | 'INVOICE_QR';
  amount: number;
  upiId?: string;
  displayName: string;
}

export interface InvoicePdfOptions {
  payments?: PaymentDoc[];
  qrDataUrl?: string;
}

export function buildReceiptPaymentQrPayload(
  bill: BillDoc,
  settings?: SettingsDoc | null
): ReceiptQrPayloadInfo {
  const outstanding = Number(bill.outstandingBalance || 0);
  const amount = outstanding > 0 ? outstanding : Number(bill.totalPayable || 0);
  const upiId = settings?.merchantUpiId?.trim() || '';
  const displayName = settings?.merchantDisplayName?.trim() || 'My Hotel';

  if (upiId) {
    const payload = `upi://pay?pa=${encodeURIComponent(upiId)}&pn=${encodeURIComponent(
      displayName
    )}&am=${amount.toFixed(2)}&cu=INR&tn=${encodeURIComponent(bill.invoiceNumber)}`;
    return {
      payload,
      mode: 'UPI',
      amount,
      upiId,
      displayName,
    };
  }

  return {
    payload: `MYHOTEL|INV:${bill.invoiceNumber}|TABLE:${bill.tableNumber}|AMT:${amount.toFixed(2)}|STATUS:${bill.status}`,
    mode: 'INVOICE_QR',
    amount,
    displayName,
  };
}

export async function generateReceiptPaymentQrDataUrl(
  bill: BillDoc,
  settings?: SettingsDoc | null,
  overrideQrDataUrl?: string
): Promise<string> {
  if (overrideQrDataUrl) return overrideQrDataUrl;
  const info = buildReceiptPaymentQrPayload(bill, settings);
  try {
    return await QRCode.toDataURL(info.payload, {
      width: 240,
      margin: 1,
      errorCorrectionLevel: 'M',
      color: {
        dark: '#18181b',
        light: '#ffffff',
      },
    });
  } catch {
    return '';
  }
}

export function formatBillPaymentMethodLabel(
  bill: BillDoc,
  payments?: PaymentDoc[]
): string {
  const valid = (payments || []).filter(
    (p) => p.status === 'VERIFIED' || p.status === 'AWAITING_VERIFICATION'
  );
  if (valid.length === 0) {
    return bill.status === 'PAID' ? 'SETTLED' : 'PENDING';
  }
  const uniqueMethods = Array.from(
    new Set(
      valid.map((p) => {
        if (p.method === 'DIRECT_UPI') return 'DIRECT UPI';
        if (p.method === 'RAZORPAY') return 'RAZORPAY';
        return 'CASH';
      })
    )
  );
  return uniqueMethods.join(' + ');
}

export function formatBillPaymentReference(payments?: PaymentDoc[]): string {
  const valid = (payments || []).filter(
    (p) => p.status === 'VERIFIED' || p.status === 'AWAITING_VERIFICATION'
  );
  const refs = valid
    .map((p) => p.utrNumber || p.razorpayPaymentId || '')
    .filter(Boolean);
  if (refs.length === 0) return '';
  const lastRef = refs[refs.length - 1];
  return lastRef.length > 16 ? `...${lastRef.slice(-12)}` : lastRef;
}

export function buildInvoicePdfDoc(
  bill: BillDoc,
  restaurant?: RestaurantDoc | null,
  branch?: BranchDoc | null,
  settings?: SettingsDoc | null,
  options?: InvoicePdfOptions
): jsPDF {
  const paperSize = settings?.printerPaperSize || '80mm';
  const is58mm = paperSize === '58mm';
  const isA4 = paperSize === 'A4';

  const receiptWidth = is58mm ? 164 : isA4 ? 260 : 226;
  const pageWidth = isA4 ? 595 : receiptWidth;
  const xOffset = isA4 ? (pageWidth - receiptWidth) / 2 : 0;
  const margin = is58mm ? 10 : 14;
  const leftX = xOffset + margin;
  const rightX = xOffset + receiptWidth - margin;
  const centerX = xOffset + receiptWidth / 2;
  const innerWidth = receiptWidth - margin * 2;

  const venueName = (restaurant?.name || settings?.merchantDisplayName || 'MY HOTEL').toUpperCase();
  const addressText = branch?.address || 'India';
  const phoneText = branch?.phone || '';
  const gstinText = restaurant?.gstin ? `GSTIN: ${restaurant.gstin}` : '';

  const items = bill.lineItems || [];
  const payments = options?.payments || [];
  const qrDataUrl = options?.qrDataUrl || '';
  const qrInfo = buildReceiptPaymentQrPayload(bill, settings);

  // Use a temporary measurement doc to wrap lines and compute dynamic thermal roll height
  const measureDoc = new jsPDF({ unit: 'pt', format: [pageWidth, 1200] });
  measureDoc.setFont('courier', 'normal');
  measureDoc.setFontSize(is58mm ? 7 : 8);

  const addressLines = measureDoc.splitTextToSize(addressText, innerWidth);
  const orderRefs = (bill.orderIds || []).join(', ');
  const orderLines = orderRefs ? measureDoc.splitTextToSize(`ORDERS: ${orderRefs}`, innerWidth) : [];

  const itemBlocks = items.map((item) => {
    const qtyPrefix = `${item.quantity} x `;
    const itemName = `${qtyPrefix}${item.name}${item.variantName ? ` (${item.variantName})` : ''}`.toUpperCase();
    const totalStr = `Rs. ${Number(item.lineTotal).toFixed(2)}`;
    const maxNameWidth = innerWidth - (is58mm ? 46 : 62);
    const wrappedName = measureDoc.splitTextToSize(itemName, maxNameWidth) as string[];
    const hasUnitLine = Number(item.quantity) > 1 || Boolean(item.variantName);
    return {
      wrappedName,
      totalStr,
      unitLine: hasUnitLine ? `@ Rs. ${Number(item.unitPrice).toFixed(2)}` : '',
    };
  });

  const lineH = is58mm ? 10 : 12;
  const estimatedHeight =
    95 + // icon + venue header
    addressLines.length * lineH +
    (gstinText ? lineH : 0) +
    72 + // date/time + metadata
    orderLines.length * lineH +
    itemBlocks.reduce(
      (acc, b) => acc + b.wrappedName.length * lineH + (b.unitLine ? lineH : 0) + 3,
      0
    ) +
    130 + // subtotal, tax, total, payment rows
    52 + // thank you footer
    (qrDataUrl ? 132 : 24) +
    36;

  const pageHeight = isA4 ? Math.max(842, estimatedHeight) : Math.max(360, estimatedHeight);
  const doc = new jsPDF({ unit: 'pt', format: [pageWidth, pageHeight] });

  const drawDashedRule = (yPos: number) => {
    doc.setDrawColor(161, 161, 170);
    doc.setLineWidth(0.75);
    doc.setLineDashPattern([2, 2], 0);
    doc.line(leftX, yPos, rightX, yPos);
    doc.setLineDashPattern([], 0);
  };

  let y = isA4 ? 36 : 20;

  // Optional subtle outer receipt border when rendered on A4
  if (isA4) {
    doc.setDrawColor(228, 228, 231);
    doc.setLineWidth(0.8);
    doc.roundedRect(xOffset, 18, receiptWidth, estimatedHeight - 12, 6, 6, 'S');
  }

  // Top circular emblem matching attached reference receipt
  const iconRadius = is58mm ? 12 : 14;
  const iconCenterY = y + iconRadius;
  doc.setDrawColor(24, 24, 27);
  doc.setLineWidth(1.2);
  doc.circle(centerX, iconCenterY, iconRadius, 'S');
  // Minimalist plate & cutlery emblem inside circle
  doc.setLineWidth(0.9);
  doc.circle(centerX, iconCenterY, iconRadius * 0.48, 'S');
  doc.line(centerX - 3.5, iconCenterY - 4, centerX - 3.5, iconCenterY + 4);
  doc.line(centerX + 3.5, iconCenterY - 4, centerX + 3.5, iconCenterY + 4);
  y = iconCenterY + iconRadius + 14;

  // Venue Name
  doc.setTextColor(24, 24, 27);
  doc.setFont('courier', 'bold');
  doc.setFontSize(is58mm ? 10 : 12);
  doc.text(venueName, centerX, y, { align: 'center' });
  y += is58mm ? 11 : 13;

  // Address, Phone, GSTIN
  doc.setFont('courier', 'normal');
  doc.setFontSize(is58mm ? 6.8 : 7.8);
  for (const addrLine of addressLines) {
    doc.text(addrLine, centerX, y, { align: 'center' });
    y += lineH - 1;
  }
  if (phoneText) {
    doc.text(phoneText, centerX, y, { align: 'center' });
    y += lineH - 1;
  }
  if (gstinText) {
    doc.text(gstinText, centerX, y, { align: 'center' });
    y += lineH - 1;
  }
  if (bill.environment === 'TEST') {
    doc.setFont('courier', 'bold');
    doc.text('*** TEST MODE RECEIPT ***', centerX, y, { align: 'center' });
    doc.setFont('courier', 'normal');
    y += lineH - 1;
  }

  y += 4;
  drawDashedRule(y);
  y += 12;

  // Date & Time split row + metadata
  doc.setFont('courier', 'normal');
  doc.setFontSize(is58mm ? 6.8 : 7.8);
  doc.text(`DATE: ${formatDateIST(bill.createdAt)}`, leftX, y);
  doc.text(`TIME: ${formatTimeIST(bill.createdAt).toUpperCase()}`, rightX, y, { align: 'right' });
  y += lineH;

  doc.text(`INVOICE: ${bill.invoiceNumber}`, leftX, y);
  y += lineH;
  doc.text(`GUEST: ${String(bill.customerName || 'Guest').slice(0, 28)}`, leftX, y);
  y += lineH;
  doc.text(`TABLE: ${bill.tableNumber}`, leftX, y);
  y += lineH;
  if (bill.customerMobile) {
    doc.text(`MOBILE: ${bill.customerMobile}`, leftX, y);
    y += lineH;
  }
  for (const ol of orderLines) {
    doc.text(ol, leftX, y);
    y += lineH;
  }

  y += 2;
  drawDashedRule(y);
  y += 12;

  // Line items
  for (const block of itemBlocks) {
    doc.setFont('courier', 'normal');
    doc.setFontSize(is58mm ? 6.8 : 7.8);
    block.wrappedName.forEach((line, idx) => {
      doc.text(line, leftX, y);
      if (idx === 0) {
        doc.text(block.totalStr, rightX, y, { align: 'right' });
      }
      y += lineH - 1;
    });
    if (block.unitLine) {
      doc.setTextColor(82, 82, 91);
      doc.setFontSize(is58mm ? 6.4 : 7.2);
      doc.text(block.unitLine, leftX + 8, y);
      doc.setTextColor(24, 24, 27);
      y += lineH - 1;
    }
    y += 2;
  }

  y += 2;
  drawDashedRule(y);
  y += 12;

  // Summary rows
  const writeSummaryRow = (label: string, val: string, bold = false, larger = false) => {
    doc.setFont('courier', bold ? 'bold' : 'normal');
    doc.setFontSize(larger ? (is58mm ? 8.5 : 10) : is58mm ? 7 : 8);
    doc.text(label, leftX, y);
    doc.text(val, rightX, y, { align: 'right' });
    y += larger ? lineH + 3 : lineH;
  };

  writeSummaryRow('SUBTOTAL', `Rs. ${Number(bill.subtotal).toFixed(2)}`);
  if (Number(bill.discountAmount || 0) > 0) {
    writeSummaryRow('DISCOUNT', `-Rs. ${Number(bill.discountAmount).toFixed(2)}`);
  }
  if (Number(bill.loyaltyDiscountAmount || 0) > 0) {
    writeSummaryRow(
      `LOYALTY (${bill.loyaltyPointsRedeemed || 0} PTS)`,
      `-Rs. ${Number(bill.loyaltyDiscountAmount).toFixed(2)}`
    );
  }
  if (Number(bill.gstAmount || 0) > 0) {
    writeSummaryRow(`TAX / GST (${bill.gstRate ?? 5}%)`, `Rs. ${Number(bill.gstAmount).toFixed(2)}`);
  }
  if (Number(bill.serviceChargeAmount || 0) > 0) {
    writeSummaryRow('SERVICE CHARGE', `Rs. ${Number(bill.serviceChargeAmount).toFixed(2)}`);
  }

  // Thin solid line before TOTAL (matches reference receipt)
  y -= 2;
  doc.setDrawColor(113, 113, 122);
  doc.setLineWidth(0.75);
  doc.line(leftX, y, rightX, y);
  y += 12;

  writeSummaryRow('TOTAL', `Rs. ${Number(bill.totalPayable).toFixed(2)}`, true, true);
  y += 2;

  // Payment breakdown rows (matches PAYMENT / REF / AMOUNT)
  const paymentLabel = formatBillPaymentMethodLabel(bill, payments);
  const paymentRef = formatBillPaymentReference(payments);
  writeSummaryRow('PAYMENT', paymentLabel);
  if (paymentRef) {
    writeSummaryRow('REF / UTR', paymentRef);
  }
  writeSummaryRow('STATUS', bill.status.replace('_', ' '));
  writeSummaryRow('PAID AMOUNT', `Rs. ${Number(bill.verifiedPaidAmount || 0).toFixed(2)}`);
  if (Number(bill.refundedAmount || 0) > 0) {
    writeSummaryRow('REFUNDED', `Rs. ${Number(bill.refundedAmount).toFixed(2)}`);
  }
  if (Number(bill.outstandingBalance || 0) > 0) {
    writeSummaryRow('BALANCE DUE', `Rs. ${Number(bill.outstandingBalance).toFixed(2)}`, true);
  }

  y += 6;
  doc.setFont('courier', 'normal');
  doc.setFontSize(is58mm ? 6.8 : 7.8);
  doc.text('THANK YOU FOR DINING WITH US!', centerX, y, { align: 'center' });
  y += lineH - 1;
  doc.text('WE HOPE TO SEE YOU AGAIN', centerX, y, { align: 'center' });
  y += lineH - 1;
  if ((bill.loyaltyPointsCredited || 0) > 0) {
    doc.setFont('courier', 'bold');
    doc.text(`+${bill.loyaltyPointsCredited} LOYALTY PTS CREDITED`, centerX, y, { align: 'center' });
    doc.setFont('courier', 'normal');
    y += lineH - 1;
  }

  // Bottom Scannable Payment QR Code
  if (qrDataUrl) {
    y += 8;
    const qrSize = is58mm ? 74 : 88;
    doc.addImage(qrDataUrl, 'PNG', centerX - qrSize / 2, y, qrSize, qrSize);
    y += qrSize + 10;

    doc.setFont('courier', 'bold');
    doc.setFontSize(is58mm ? 6.5 : 7.4);
    if (qrInfo.mode === 'UPI') {
      const qrHeading =
        bill.outstandingBalance > 0
          ? `SCAN TO PAY · Rs. ${qrInfo.amount.toFixed(2)}`
          : `PAID IN FULL · Rs. ${Number(bill.totalPayable).toFixed(2)}`;
      doc.text(qrHeading, centerX, y, { align: 'center' });
      y += lineH - 2;
      doc.setFont('courier', 'normal');
      doc.text(qrInfo.upiId || '', centerX, y, { align: 'center' });
    } else {
      const qrHeading =
        bill.outstandingBalance > 0
          ? `PAYMENT DUE · Rs. ${qrInfo.amount.toFixed(2)}`
          : `PAID RECEIPT · Rs. ${Number(bill.totalPayable).toFixed(2)}`;
      doc.text(qrHeading, centerX, y, { align: 'center' });
      y += lineH - 2;
      doc.setFont('courier', 'normal');
      doc.text(bill.invoiceNumber, centerX, y, { align: 'center' });
    }
  }

  return doc;
}

export async function downloadInvoicePdf(
  bill: BillDoc,
  restaurant?: RestaurantDoc | null,
  branch?: BranchDoc | null,
  settings?: SettingsDoc | null,
  options?: InvoicePdfOptions
): Promise<void> {
  const qrDataUrl = await generateReceiptPaymentQrDataUrl(bill, settings, options?.qrDataUrl);
  const doc = buildInvoicePdfDoc(bill, restaurant, branch, settings, {
    ...options,
    qrDataUrl,
  });
  doc.save(`${bill.invoiceNumber}.pdf`);
}

export function getInvoicePdfBase64(
  bill: BillDoc,
  restaurant?: RestaurantDoc | null,
  branch?: BranchDoc | null,
  settings?: SettingsDoc | null,
  options?: InvoicePdfOptions
): string {
  const doc = buildInvoicePdfDoc(bill, restaurant, branch, settings, options);
  const dataUri = doc.output('datauristring');
  return dataUri.split(',')[1] || '';
}

export async function getInvoicePdfBase64WithQr(
  bill: BillDoc,
  restaurant?: RestaurantDoc | null,
  branch?: BranchDoc | null,
  settings?: SettingsDoc | null,
  options?: InvoicePdfOptions
): Promise<string> {
  const qrDataUrl = await generateReceiptPaymentQrDataUrl(bill, settings, options?.qrDataUrl);
  return getInvoicePdfBase64(bill, restaurant, branch, settings, {
    ...options,
    qrDataUrl,
  });
}

export function exportReportToExcelCsv(
  filename: string,
  headers: string[],
  rows: Array<Array<string | number>>
): void {
  const escapeCell = (cell: string | number) => {
    const str = String(cell ?? '');
    if (str.includes(',') || str.includes('"') || str.includes('\n')) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };
  const csvContent =
    '\uFEFF' +
    [headers.map(escapeCell).join(','), ...rows.map((r) => r.map(escapeCell).join(','))].join('\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', filename.endsWith('.csv') ? filename : `${filename}.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function exportReportToPdf(
  title: string,
  headers: string[],
  rows: Array<Array<string | number>>,
  hotelName = 'My Hotel',
  branchLabel = ''
): void {
  const doc = new jsPDF({ orientation: headers.length > 5 ? 'landscape' : 'portrait', unit: 'pt', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const margin = 36;
  let y = 44;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.text(`${hotelName} — ${title}`, margin, y);
  y += 14;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.text(
    `Generated (IST): ${formatDateTimeIST(new Date())}${branchLabel ? ` | ${branchLabel}` : ''}`,
    margin,
    y
  );
  y += 20;

  const colWidth = (pageWidth - margin * 2) / Math.max(1, headers.length);
  doc.setFillColor(244, 244, 245);
  doc.rect(margin, y - 12, pageWidth - margin * 2, 20, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  headers.forEach((h, idx) => {
    doc.text(String(h).slice(0, 22), margin + idx * colWidth + 4, y + 2);
  });
  y += 18;

  doc.setFont('helvetica', 'normal');
  for (const row of rows) {
    if (y > doc.internal.pageSize.getHeight() - 40) {
      doc.addPage();
      y = 44;
    }
    row.forEach((cell, idx) => {
      doc.text(String(cell ?? '').slice(0, 24), margin + idx * colWidth + 4, y);
    });
    y += 15;
  }

  doc.save(`${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.pdf`);
}

export function playNotificationChime(): void {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(660, ctx.currentTime);
    osc.frequency.setValueAtTime(880, ctx.currentTime + 0.12);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.4);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.4);
  } catch {
    // Ignore autoplay restriction errors
  }
}
