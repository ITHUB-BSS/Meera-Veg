import { jsPDF } from 'jspdf';
import {
  type BillDoc,
  type BranchDoc,
  type RestaurantDoc,
  type SettingsDoc,
  formatDateTimeIST,
} from '../types';

export function buildInvoicePdfDoc(
  bill: BillDoc,
  restaurant?: RestaurantDoc | null,
  branch?: BranchDoc | null,
  _settings?: SettingsDoc | null
): jsPDF {
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const margin = 40;
  let y = 48;

  // Header
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(18);
  doc.text(restaurant?.name || 'MEERA VEG', margin, y);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  y += 16;
  doc.text(
    branch?.address || 'Survey No 11/1, Neelkamal Building, Gadital, Hadapsar, Pune, Maharashtra 411028',
    margin,
    y
  );
  y += 13;
  doc.text(`Phone: ${branch?.phone || '+91 8481813000'} | Website: https://meeraveg.in`, margin, y);
  if (restaurant?.gstin) {
    y += 13;
    doc.text(`GSTIN: ${restaurant.gstin}`, margin, y);
  }

  // Tax Invoice Banner
  y += 22;
  doc.setDrawColor(212, 212, 216);
  doc.line(margin, y, 555, y);
  y += 18;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.text(`TAX INVOICE${bill.environment === 'TEST' ? ' (TEST MODE)' : ''}`, margin, y);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.text(`Invoice No: ${bill.invoiceNumber}`, 360, y);

  y += 15;
  doc.text(`Table: ${bill.tableNumber}`, margin, y);
  doc.text(`Date (IST): ${formatDateTimeIST(bill.createdAt)}`, 360, y);

  y += 14;
  doc.text(`Customer: ${bill.customerName}`, margin, y);
  doc.text(`Mobile: ${bill.customerMobile || '—'}`, 360, y);

  y += 14;
  const orderRefs = (bill.orderIds || []).join(', ');
  if (orderRefs) {
    doc.text(`Order IDs: ${orderRefs.slice(0, 72)}`, margin, y);
    y += 14;
  }

  // Table header
  y += 6;
  doc.setFillColor(244, 244, 245);
  doc.rect(margin, y, 515, 22, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.text('Item', margin + 8, y + 14);
  doc.text('Qty', 325, y + 14, { align: 'right' });
  doc.text('Rate (INR)', 425, y + 14, { align: 'right' });
  doc.text('Amount (INR)', 545, y + 14, { align: 'right' });

  y += 34;
  doc.setFont('helvetica', 'normal');
  const items = bill.lineItems || [];
  for (const item of items) {
    if (y > 720) {
      doc.addPage();
      y = 48;
    }
    const label = item.variantName ? `${item.name} (${item.variantName})` : item.name;
    doc.text(label.slice(0, 48), margin + 8, y);
    doc.text(String(item.quantity), 325, y, { align: 'right' });
    doc.text(Number(item.unitPrice).toFixed(2), 425, y, { align: 'right' });
    doc.text(Number(item.lineTotal).toFixed(2), 545, y, { align: 'right' });
    y += 16;
  }

  y += 6;
  doc.line(margin, y, 555, y);
  y += 18;

  const summaryRows: Array<[string, string, boolean?]> = [
    ['Subtotal', `INR ${Number(bill.subtotal).toFixed(2)}`],
  ];
  if (bill.discountAmount > 0) {
    summaryRows.push([
      `Discount${bill.discountReason ? ` (${bill.discountReason})` : ''}`,
      `- INR ${Number(bill.discountAmount).toFixed(2)}`,
    ]);
  }
  if (bill.loyaltyDiscountAmount > 0) {
    summaryRows.push([
      `Loyalty Redemption (${bill.loyaltyPointsRedeemed || 0} pts)`,
      `- INR ${Number(bill.loyaltyDiscountAmount).toFixed(2)}`,
    ]);
  }
  if (bill.gstAmount > 0) {
    summaryRows.push([
      `GST (${bill.gstRate ?? 5}%)`,
      `INR ${Number(bill.gstAmount).toFixed(2)}`,
    ]);
  }
  if (bill.serviceChargeAmount > 0) {
    summaryRows.push(['Service Charge', `INR ${Number(bill.serviceChargeAmount).toFixed(2)}`]);
  }
  summaryRows.push(['Total Payable', `INR ${Number(bill.totalPayable).toFixed(2)}`, true]);
  summaryRows.push(['Verified Paid', `INR ${Number(bill.verifiedPaidAmount).toFixed(2)}`]);
  if ((bill.refundedAmount || 0) > 0) {
    summaryRows.push(['Refunded', `INR ${Number(bill.refundedAmount).toFixed(2)}`]);
  }
  summaryRows.push(['Outstanding Balance', `INR ${Number(bill.outstandingBalance).toFixed(2)}`]);

  for (const [label, value, bold] of summaryRows) {
    doc.setFont('helvetica', bold ? 'bold' : 'normal');
    doc.setFontSize(bold ? 11 : 9.5);
    doc.text(label, 330, y);
    doc.text(value, 545, y, { align: 'right' });
    y += bold ? 18 : 15;
  }

  y += 12;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.text(`Invoice Status: ${bill.status}`, margin, y);
  if ((bill.loyaltyPointsCredited || 0) > 0) {
    y += 14;
    doc.text(`Loyalty Points Earned on Settlement: ${bill.loyaltyPointsCredited} pts`, margin, y);
  }
  y += 22;
  doc.setFont('helvetica', 'italic');
  doc.text('Thank you for dining at Meera Veg, Hadapsar, Pune! Pure Vegetarian Craft.', margin, y);

  return doc;
}

export function downloadInvoicePdf(
  bill: BillDoc,
  restaurant?: RestaurantDoc | null,
  branch?: BranchDoc | null,
  settings?: SettingsDoc | null
): void {
  const doc = buildInvoicePdfDoc(bill, restaurant, branch, settings);
  doc.save(`${bill.invoiceNumber}.pdf`);
}

export function getInvoicePdfBase64(
  bill: BillDoc,
  restaurant?: RestaurantDoc | null,
  branch?: BranchDoc | null,
  settings?: SettingsDoc | null
): string {
  const doc = buildInvoicePdfDoc(bill, restaurant, branch, settings);
  const dataUri = doc.output('datauristring');
  return dataUri.split(',')[1] || '';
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
  rows: Array<Array<string | number>>
): void {
  const doc = new jsPDF({ orientation: headers.length > 5 ? 'landscape' : 'portrait', unit: 'pt', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const margin = 36;
  let y = 44;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.text(`Meera Veg — ${title}`, margin, y);
  y += 14;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.text(`Generated (IST): ${formatDateTimeIST(new Date())} | Hadapsar, Pune`, margin, y);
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
