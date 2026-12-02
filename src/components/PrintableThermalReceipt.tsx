import React, { useEffect, useMemo, useState } from 'react';
import { UtensilsCrossed } from 'lucide-react';
import {
  type BillDoc,
  type BranchDoc,
  type PaymentDoc,
  type RestaurantDoc,
  type SettingsDoc,
  formatDateIST,
  formatTimeIST,
} from '../types';
import {
  buildReceiptPaymentQrPayload,
  formatBillPaymentMethodLabel,
  formatBillPaymentReference,
  generateReceiptPaymentQrDataUrl,
} from '../utils/exportUtils';

interface PrintableThermalReceiptProps {
  bill: BillDoc;
  payments?: PaymentDoc[];
  restaurant?: RestaurantDoc | null;
  branch?: BranchDoc | null;
  settings?: SettingsDoc | null;
  overrideQrDataUrl?: string;
  className?: string;
}

export const PrintableThermalReceipt: React.FC<PrintableThermalReceiptProps> = ({
  bill,
  payments = [],
  restaurant,
  branch,
  settings,
  overrideQrDataUrl,
  className = '',
}) => {
  const [qrDataUrl, setQrDataUrl] = useState(overrideQrDataUrl || '');

  const qrInfo = useMemo(
    () => buildReceiptPaymentQrPayload(bill, settings),
    [bill, settings]
  );

  useEffect(() => {
    let active = true;
    if (overrideQrDataUrl) {
      setQrDataUrl(overrideQrDataUrl);
      return;
    }
    void generateReceiptPaymentQrDataUrl(bill, settings).then((url) => {
      if (active) setQrDataUrl(url);
    });
    return () => {
      active = false;
    };
  }, [bill, settings, overrideQrDataUrl]);

  const paperSize = settings?.printerPaperSize || '80mm';
  const widthClass =
    paperSize === '58mm'
      ? 'w-[58mm] max-w-[240px] px-3 py-4 text-[10px]'
      : paperSize === 'A4'
        ? 'w-full max-w-[340px] px-6 py-6 text-[11.5px]'
        : 'w-[80mm] max-w-[310px] px-4 py-5 text-[11px]';

  const venueName = (restaurant?.name || settings?.merchantDisplayName || 'MEERA VEG').toUpperCase();
  const addressText =
    branch?.address ||
    'Survey No 11/1, Neelkamal Building, Gadital, Hadapsar, Pune, Maharashtra 411028';
  const phoneText = branch?.phone || '+91 8481813000';
  const paymentMethodLabel = formatBillPaymentMethodLabel(bill, payments);
  const paymentRef = formatBillPaymentReference(payments);
  const orderRefs = (bill.orderIds || []).join(', ');

  return (
    <div
      className={`bg-white text-zinc-900 font-mono leading-[1.45] mx-auto select-text ${widthClass} ${className}`}
    >
      {/* Top Circular Venue Emblem */}
      <div className="flex flex-col items-center text-center">
        <div className="w-12 h-12 rounded-full border-2 border-zinc-800 flex items-center justify-center mb-2.5">
          <UtensilsCrossed className="w-5 h-5 text-zinc-900" strokeWidth={1.8} />
        </div>
        <h2 className="text-[14px] font-bold tracking-[0.08em] uppercase text-zinc-950">
          {venueName}
        </h2>
        <p className="text-[10px] text-zinc-700 mt-1 leading-snug">{addressText}</p>
        <p className="text-[10px] text-zinc-700 mt-0.5">{phoneText}</p>
        {restaurant?.gstin && (
          <p className="text-[10px] text-zinc-700 mt-0.5">GSTIN: {restaurant.gstin}</p>
        )}
        {bill.environment === 'TEST' && (
          <p className="text-[10px] font-bold text-zinc-900 mt-1 tracking-wider">
            *** TEST MODE RECEIPT ***
          </p>
        )}
      </div>

      {/* Dashed Divider */}
      <div className="border-t border-dashed border-zinc-400 my-3" />

      {/* Date / Time Split & Guest Metadata */}
      <div className="space-y-0.5 text-[10.5px] text-zinc-800">
        <div className="flex items-center justify-between gap-2">
          <span>DATE: {formatDateIST(bill.createdAt)}</span>
          <span className="text-right">TIME: {formatTimeIST(bill.createdAt).toUpperCase()}</span>
        </div>
        <p>INVOICE: {bill.invoiceNumber}</p>
        <p>GUEST: {bill.customerName || 'Guest'}</p>
        <p>TABLE: {bill.tableNumber}</p>
        {bill.customerMobile && <p>MOBILE: {bill.customerMobile}</p>}
        {orderRefs && <p className="break-words">ORDERS: {orderRefs}</p>}
      </div>

      {/* Dashed Divider */}
      <div className="border-t border-dashed border-zinc-400 my-3" />

      {/* Line Items */}
      <div className="space-y-1.5">
        {(bill.lineItems || []).map((item, idx) => {
          const showUnitSubline = Number(item.quantity) > 1 || Boolean(item.variantName);
          return (
            <div key={`${item.menuItemId || item.name}-${idx}`}>
              <div className="flex items-start justify-between gap-2">
                <span className="uppercase break-words flex-1">
                  {item.quantity} x {item.name}
                  {item.variantName ? ` (${item.variantName})` : ''}
                </span>
                <span className="shrink-0 tabular-nums font-medium">
                  ₹{Number(item.lineTotal).toFixed(2)}
                </span>
              </div>
              {showUnitSubline && (
                <p className="text-[9.5px] text-zinc-600 pl-3 tabular-nums">
                  @ ₹{Number(item.unitPrice).toFixed(2)}
                </p>
              )}
            </div>
          );
        })}
      </div>

      {/* Dashed Divider */}
      <div className="border-t border-dashed border-zinc-400 my-3" />

      {/* Financial Totals */}
      <div className="space-y-1">
        <div className="flex justify-between gap-2">
          <span>SUBTOTAL</span>
          <span className="tabular-nums">₹{Number(bill.subtotal).toFixed(2)}</span>
        </div>
        {Number(bill.discountAmount || 0) > 0 && (
          <div className="flex justify-between gap-2">
            <span>DISCOUNT</span>
            <span className="tabular-nums">-₹{Number(bill.discountAmount).toFixed(2)}</span>
          </div>
        )}
        {Number(bill.loyaltyDiscountAmount || 0) > 0 && (
          <div className="flex justify-between gap-2">
            <span>LOYALTY ({bill.loyaltyPointsRedeemed || 0} PTS)</span>
            <span className="tabular-nums">-₹{Number(bill.loyaltyDiscountAmount).toFixed(2)}</span>
          </div>
        )}
        {Number(bill.gstAmount || 0) > 0 && (
          <div className="flex justify-between gap-2">
            <span>TAX / GST ({bill.gstRate ?? 5}%)</span>
            <span className="tabular-nums">₹{Number(bill.gstAmount).toFixed(2)}</span>
          </div>
        )}
        {Number(bill.serviceChargeAmount || 0) > 0 && (
          <div className="flex justify-between gap-2">
            <span>SERVICE CHARGE</span>
            <span className="tabular-nums">₹{Number(bill.serviceChargeAmount).toFixed(2)}</span>
          </div>
        )}

        {/* Solid Thin Rule before TOTAL */}
        <div className="border-t border-zinc-500 my-1.5" />

        <div className="flex justify-between gap-2 text-[13px] font-bold text-zinc-950">
          <span>TOTAL</span>
          <span className="tabular-nums">₹{Number(bill.totalPayable).toFixed(2)}</span>
        </div>
      </div>

      {/* Payment Summary Block */}
      <div className="space-y-1 mt-3 text-[10.5px]">
        <div className="flex justify-between gap-2">
          <span>PAYMENT</span>
          <span className="text-right font-medium">{paymentMethodLabel}</span>
        </div>
        {paymentRef && (
          <div className="flex justify-between gap-2">
            <span>REF / UTR</span>
            <span className="text-right">{paymentRef}</span>
          </div>
        )}
        <div className="flex justify-between gap-2">
          <span>STATUS</span>
          <span className="text-right font-semibold">{bill.status.replace('_', ' ')}</span>
        </div>
        <div className="flex justify-between gap-2">
          <span>PAID AMOUNT</span>
          <span className="text-right tabular-nums">₹{Number(bill.verifiedPaidAmount || 0).toFixed(2)}</span>
        </div>
        {Number(bill.refundedAmount || 0) > 0 && (
          <div className="flex justify-between gap-2">
            <span>REFUNDED</span>
            <span className="text-right tabular-nums">₹{Number(bill.refundedAmount).toFixed(2)}</span>
          </div>
        )}
        {Number(bill.outstandingBalance || 0) > 0 && (
          <div className="flex justify-between gap-2 font-bold">
            <span>BALANCE DUE</span>
            <span className="text-right tabular-nums">₹{Number(bill.outstandingBalance).toFixed(2)}</span>
          </div>
        )}
      </div>

      {/* Thank You Footer */}
      <div className="text-center mt-4 space-y-0.5 text-[10.5px]">
        <p className="font-semibold tracking-wide">THANK YOU FOR DINING WITH US!</p>
        <p className="tracking-wide">WE HOPE TO SEE YOU AGAIN</p>
        {(bill.loyaltyPointsCredited || 0) > 0 && (
          <p className="text-[10px] font-bold pt-0.5">
            +{bill.loyaltyPointsCredited} LOYALTY PTS CREDITED
          </p>
        )}
      </div>

      {/* Bottom Payment QR Code */}
      {qrDataUrl && (
        <div className="mt-4 flex flex-col items-center text-center">
          <div className="p-1.5 border border-zinc-200 bg-white">
            <img src={qrDataUrl} alt="Payment QR Code" className="w-28 h-28 object-contain" />
          </div>
          {qrInfo.mode === 'UPI' ? (
            <>
              <p className="text-[10px] font-bold mt-1.5 tracking-wide">
                {bill.outstandingBalance > 0
                  ? `SCAN TO PAY · ₹${qrInfo.amount.toFixed(2)}`
                  : `PAID IN FULL · ₹${Number(bill.totalPayable).toFixed(2)}`}
              </p>
              <p className="text-[9.5px] text-zinc-700 break-all">{qrInfo.upiId}</p>
            </>
          ) : (
            <>
              <p className="text-[10px] font-bold mt-1.5 tracking-wide">
                {bill.outstandingBalance > 0
                  ? `PAYMENT DUE · ₹${qrInfo.amount.toFixed(2)}`
                  : `PAID RECEIPT · ₹${Number(bill.totalPayable).toFixed(2)}`}
              </p>
              <p className="text-[9.5px] text-zinc-700">{bill.invoiceNumber}</p>
              <p className="text-[8.5px] text-zinc-500 mt-0.5">
                Set Merchant UPI ID in Settings for direct Scan-to-Pay
              </p>
            </>
          )}
        </div>
      )}
    </div>
  );
};
