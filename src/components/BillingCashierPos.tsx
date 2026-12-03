import React, { useEffect, useMemo, useState } from 'react';
import {
  collection,
  doc,
  getDoc,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import type { User } from 'firebase/auth';
import QRCode from 'qrcode';
import {
  Banknote,
  CheckCircle2,
  CreditCard,
  Download,
  Eye,
  MessageSquare,
  Printer,
  QrCode,
  RotateCcw,
  ShieldCheck,
  Wallet,
  X,
} from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase';
import {
  type AppEnvironment,
  type BillDoc,
  type BranchDoc,
  type CashierShiftDoc,
  type DiningTableDoc,
  type LoyaltyAccountDoc,
  type PaymentDoc,
  type RestaurantDoc,
  type SettingsDoc,
  type UserRole,
  type WhatsAppMessageDoc,
  formatDateTimeIST,
  formatInr,
  getTenantCustomerDocId,
  PLATFORM_NAME,
} from '../types';
import {
  authedFetch,
  closeTableSessionAfterSettlement,
  generateBillForSession,
  logAuditEvent,
  parseApiJson,
  processAuthorizedRefund,
  recordAndReconcilePayment,
  resolveTableServiceRequest,
  sendWhatsAppInvoiceForBill,
  verifyAwaitingUpiPayment,
} from '../services/posService';
import { downloadInvoicePdf } from '../utils/exportUtils';
import { PrintableThermalReceipt } from './PrintableThermalReceipt';

interface BillingCashierPosProps {
  restaurantId: string;
  branchId: string;
  user: User;
  userRole: UserRole;
  environment: AppEnvironment;
  restaurant: RestaurantDoc | null;
  branch: BranchDoc | null;
  settings: SettingsDoc | null;
  initialTableId?: string;
}

export const BillingCashierPos: React.FC<BillingCashierPosProps> = ({
  restaurantId,
  branchId,
  user,
  userRole,
  environment,
  restaurant,
  branch,
  settings,
  initialTableId,
}) => {
  const [tables, setTables] = useState<DiningTableDoc[]>([]);
  const [bills, setBills] = useState<BillDoc[]>([]);
  const [payments, setPayments] = useState<PaymentDoc[]>([]);
  const [shifts, setShifts] = useState<CashierShiftDoc[]>([]);
  const [whatsappLogs, setWhatsappLogs] = useState<WhatsAppMessageDoc[]>([]);

  const [selectedTableId, setSelectedTableId] = useState(initialTableId || '');
  const [selectedBillId, setSelectedBillId] = useState('');
  const [discountAmount, setDiscountAmount] = useState('0');
  const [discountReason, setDiscountReason] = useState('');
  const [redeemPointsInput, setRedeemPointsInput] = useState('0');
  const [customerLoyalty, setCustomerLoyalty] = useState<LoyaltyAccountDoc | null>(null);

  const [payMethodTab, setPayMethodTab] = useState<'CASH' | 'DIRECT_UPI' | 'RAZORPAY'>('CASH');
  const [splitAmount, setSplitAmount] = useState('');
  const [cashTendered, setCashTendered] = useState('');
  const [upiIdInput, setUpiIdInput] = useState('');
  const [utrInput, setUtrInput] = useState('');
  const [upiQrDataUrl, setUpiQrDataUrl] = useState('');
  const [rzpQrDataUrl, setRzpQrDataUrl] = useState('');

  // Cashier Shift state
  const [openingCashInput, setOpeningCashInput] = useState('2000');
  const [actualCashInput, setActualCashInput] = useState('');
  const [closingNotes, setClosingNotes] = useState('');
  const [showShiftModal, setShowShiftModal] = useState(false);

  // Refund modal state
  const [refundOpen, setRefundOpen] = useState(false);
  const [refundPaymentId, setRefundPaymentId] = useState('');
  const [refundAmount, setRefundAmount] = useState('');
  const [refundReason, setRefundReason] = useState('');

  const [receiptPreviewOpen, setReceiptPreviewOpen] = useState(false);

  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    if (initialTableId) {
      setSelectedTableId(initialTableId);
      setSelectedBillId('');
    }
  }, [initialTableId]);

  useEffect(() => {
    if (!restaurantId) return;
    const unsubTables = onSnapshot(
      query(collection(db, 'tables'), where('restaurantId', '==', restaurantId)),
      (snap) => {
        const list = snap.docs
          .map((d) => ({ id: d.id, ...d.data() } as DiningTableDoc))
          .sort((a, b) => a.tableNumber.localeCompare(b.tableNumber));
        setTables(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'tables')
    );

    const unsubBills = onSnapshot(
      query(collection(db, 'bills'), where('restaurantId', '==', restaurantId)),
      (snap) => {
        const list = snap.docs
          .map((d) => ({ id: d.id, ...d.data() } as BillDoc))
          .filter((b) => b.environment === environment)
          .sort((a, b) => String(b.invoiceNumber).localeCompare(String(a.invoiceNumber)));
        setBills(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'bills')
    );

    const unsubPay = onSnapshot(
      query(collection(db, 'payments'), where('restaurantId', '==', restaurantId)),
      (snap) => {
        setPayments(
          snap.docs
            .map((d) => ({ id: d.id, ...d.data() } as PaymentDoc))
            .filter((p) => p.environment === environment)
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'payments')
    );

    const unsubShifts = onSnapshot(
      query(collection(db, 'cashierShifts'), where('restaurantId', '==', restaurantId)),
      (snap) => {
        setShifts(
          snap.docs
            .map((d) => ({ id: d.id, ...d.data() } as CashierShiftDoc))
            .filter((s) => s.environment === environment)
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'cashierShifts')
    );

    const unsubWa = onSnapshot(
      query(collection(db, 'whatsappMessages'), where('restaurantId', '==', restaurantId)),
      (snap) => {
        setWhatsappLogs(
          snap.docs
            .map((d) => ({ id: d.id, ...d.data() } as WhatsAppMessageDoc))
            .filter((m) => m.environment === environment)
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'whatsappMessages')
    );

    return () => {
      unsubTables();
      unsubBills();
      unsubPay();
      unsubShifts();
      unsubWa();
    };
  }, [restaurantId, environment]);

  const activeTable = useMemo(
    () => tables.find((t) => t.id === selectedTableId) || null,
    [tables, selectedTableId]
  );

  const selectedBill = useMemo(() => {
    if (selectedBillId) {
      return bills.find((b) => b.id === selectedBillId) || null;
    }
    if (activeTable?.activeSessionId) {
      return bills.find((b) => b.sessionId === activeTable.activeSessionId) || null;
    }
    return bills[0] || null;
  }, [bills, selectedBillId, activeTable]);

  const billPayments = useMemo(() => {
    if (!selectedBill) return [];
    return payments.filter((p) => p.billId === selectedBill.id);
  }, [payments, selectedBill]);

  const openShift = useMemo(
    () => shifts.find((s) => s.status === 'OPEN') || null,
    [shifts]
  );

  // Load customer loyalty balance in real time from active table session or selected bill
  useEffect(() => {
    let active = true;
    let unsubLoyalty: (() => void) | null = null;

    async function subscribeCustomerLoyalty() {
      let targetCustomerUid = selectedBill?.customerUid || '';
      if (!targetCustomerUid && activeTable?.activeSessionId) {
        try {
          const sesSnap = await getDoc(doc(db, 'tableSessions', activeTable.activeSessionId));
          if (sesSnap.exists()) {
            targetCustomerUid = String(sesSnap.data().customerUid || '');
          }
        } catch {
          // Ignore lookup error and fallback gracefully
        }
      }

      if (!active) return;
      if (!targetCustomerUid || !restaurantId) {
        setCustomerLoyalty(null);
        return;
      }

      const loyaltyDocId = getTenantCustomerDocId(restaurantId, targetCustomerUid);
      unsubLoyalty = onSnapshot(
        doc(db, 'loyaltyAccounts', loyaltyDocId),
        (snap) => {
          if (!active) return;
          if (snap.exists()) {
            setCustomerLoyalty({ id: snap.id, ...snap.data() } as LoyaltyAccountDoc);
          } else {
            setCustomerLoyalty(null);
          }
        },
        (err) => handleFirestoreError(err, OperationType.GET, `loyaltyAccounts/${loyaltyDocId}`)
      );
    }

    void subscribeCustomerLoyalty();

    return () => {
      active = false;
      if (unsubLoyalty) unsubLoyalty();
    };
  }, [restaurantId, activeTable?.activeSessionId, selectedBill?.customerUid]);

  const autoRedeemPoints = useMemo(() => {
    if (selectedBill?.status === 'PAID' && (!activeTable?.activeSessionId || selectedBill.sessionId === activeTable.activeSessionId)) {
      return Math.max(0, Math.floor(Number(selectedBill.loyaltyPointsRedeemed || 0)));
    }
    const available = Math.max(0, Math.floor(Number(customerLoyalty?.currentPoints || 0)));
    if (available <= 0) return 0;

    const pointValueInr = Number(settings?.loyaltyPointValueInr ?? 0.5);
    const maxRedeemPct = Number(settings?.loyaltyMaxRedeemPercent ?? 25);
    const estSubtotal = Number(activeTable?.runningBill || selectedBill?.subtotal || 0);
    if (estSubtotal > 0 && pointValueInr > 0) {
      const discountVal = Math.max(0, Math.min(estSubtotal, Number(discountAmount || 0)));
      const maxRedeemInr = ((estSubtotal - discountVal) * maxRedeemPct) / 100;
      const maxByBill = Math.floor(maxRedeemInr / pointValueInr);
      return Math.max(0, Math.min(available, maxByBill));
    }
    return available;
  }, [
    customerLoyalty?.currentPoints,
    selectedBill?.status,
    selectedBill?.sessionId,
    selectedBill?.loyaltyPointsRedeemed,
    selectedBill?.subtotal,
    activeTable?.activeSessionId,
    activeTable?.runningBill,
    discountAmount,
    settings?.loyaltyPointValueInr,
    settings?.loyaltyMaxRedeemPercent,
  ]);

  useEffect(() => {
    setRedeemPointsInput(String(autoRedeemPoints));
  }, [autoRedeemPoints]);

  useEffect(() => {
    setRzpQrDataUrl('');
  }, [selectedBill?.id]);

  // Pre-fill split amount with remaining balance & generate Merchant UPI QR
  useEffect(() => {
    if (!selectedBill) {
      setUpiQrDataUrl('');
      return;
    }
    const payable = Number(selectedBill.outstandingBalance || 0);
    setSplitAmount(payable > 0 ? payable.toFixed(2) : '');

    if (settings?.merchantUpiId && payable > 0) {
      const upiUri = `upi://pay?pa=${encodeURIComponent(settings.merchantUpiId)}&pn=${encodeURIComponent(
        settings.merchantDisplayName || restaurant?.name || PLATFORM_NAME
      )}&am=${payable.toFixed(2)}&cu=INR&tn=${encodeURIComponent(selectedBill.invoiceNumber)}`;
      void QRCode.toDataURL(upiUri, { width: 220, margin: 1 }).then(setUpiQrDataUrl).catch(() => setUpiQrDataUrl(''));
    } else {
      setUpiQrDataUrl('');
    }
  }, [selectedBill, settings?.merchantUpiId, settings?.merchantDisplayName, restaurant?.name]);

  const shiftSummary = useMemo(() => {
    const verified = payments.filter((p) => p.status === 'VERIFIED');
    const cashSales = verified.filter((p) => p.method === 'CASH').reduce((s, p) => s + p.amount, 0);
    const razorpaySales = verified.filter((p) => p.method === 'RAZORPAY').reduce((s, p) => s + p.amount, 0);
    const upiSales = verified.filter((p) => p.method === 'DIRECT_UPI').reduce((s, p) => s + p.amount, 0);
    const refundsTotal = bills.reduce((s, b) => s + Number(b.refundedAmount || 0), 0);
    const opening = openShift ? Number(openShift.openingCash || 0) : 0;
    const expectedCash = Math.max(0, opening + cashSales - refundsTotal);
    return { cashSales, razorpaySales, upiSales, refundsTotal, expectedCash };
  }, [payments, bills, openShift]);

  async function handleGenerateBill() {
    if (!activeTable?.activeSessionId || !settings) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      const bill = await generateBillForSession({
        restaurantId,
        branchId,
        sessionId: activeTable.activeSessionId,
        table: activeTable,
        settings,
        environment,
        actor: user,
        discountAmount: Number(discountAmount || 0),
        discountReason,
        loyaltyPointsToRedeem: autoRedeemPoints,
      });
      setSelectedBillId(bill.id);
      setStatusMsg({ type: 'success', text: `Invoice ${bill.invoiceNumber} generated (${formatInr(bill.totalPayable)}).` });
    } catch (err) {
      setStatusMsg({ type: 'error', text: err instanceof Error ? err.message : 'Unable to generate bill.' });
    } finally {
      setBusy(false);
    }
  }

  async function handleRecordCash() {
    if (!selectedBill || !settings) return;
    const amt = Number(splitAmount || selectedBill.outstandingBalance);
    const received = Number(cashTendered || amt);
    if (amt <= 0 || amt > selectedBill.outstandingBalance) {
      setStatusMsg({ type: 'error', text: 'Cash amount must be positive and not exceed outstanding balance.' });
      return;
    }
    if (received < amt) {
      setStatusMsg({ type: 'error', text: 'Cash received cannot be less than payment amount.' });
      return;
    }
    setBusy(true);
    setStatusMsg(null);
    try {
      const res = await recordAndReconcilePayment({
        billId: selectedBill.id,
        method: 'CASH',
        amount: amt,
        amountReceived: received,
        status: 'VERIFIED',
        settings,
        actor: user,
        actorRole: userRole,
        environment,
      });
      setCashTendered('');
      setStatusMsg({
        type: 'success',
        text: `Cash payment ${formatInr(amt)} recorded.${res.settled ? ` Invoice PAID! Credited ${res.pointsCredited} loyalty pts.` : ''}`,
      });
    } catch (err) {
      setStatusMsg({ type: 'error', text: err instanceof Error ? err.message : 'Cash payment failed.' });
    } finally {
      setBusy(false);
    }
  }

  async function handleSubmitDirectUpi() {
    if (!selectedBill || !settings) return;
    const amt = Number(splitAmount || selectedBill.outstandingBalance);
    if (amt <= 0 || amt > selectedBill.outstandingBalance) {
      setStatusMsg({ type: 'error', text: 'Enter a valid UPI amount within outstanding balance.' });
      return;
    }
    setBusy(true);
    setStatusMsg(null);
    try {
      await recordAndReconcilePayment({
        billId: selectedBill.id,
        method: 'DIRECT_UPI',
        amount: amt,
        upiId: upiIdInput.trim(),
        utrNumber: utrInput.trim(),
        status: 'AWAITING_VERIFICATION',
        settings,
        actor: user,
        actorRole: userRole,
        environment,
      });
      setUtrInput('');
      setStatusMsg({
        type: 'success',
        text: `Direct UPI entry (${formatInr(amt)}) saved as AWAITING_VERIFICATION. Confirm bank credit below before settling.`,
      });
    } catch (err) {
      setStatusMsg({ type: 'error', text: err instanceof Error ? err.message : 'Failed to record UPI payment.' });
    } finally {
      setBusy(false);
    }
  }

  async function handleVerifyUpi(payment: PaymentDoc) {
    if (!settings) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      const res = await verifyAwaitingUpiPayment({
        paymentId: payment.id,
        billId: payment.billId,
        amount: payment.amount,
        settings,
        actor: user,
        actorRole: userRole,
        environment,
      });
      setStatusMsg({
        type: 'success',
        text: `UPI verified (${formatInr(payment.amount)}).${res.settled ? ` Invoice settled & ${res.pointsCredited} loyalty pts credited!` : ''}`,
      });
    } catch (err) {
      setStatusMsg({ type: 'error', text: err instanceof Error ? err.message : 'Verification failed.' });
    } finally {
      setBusy(false);
    }
  }

  async function handleRazorpayFlow(simulatedOutcome?: 'SUCCESS' | 'FAILED' | 'PENDING' | 'EXPIRED') {
    if (!selectedBill || !settings) return;
    const amt = Number(splitAmount || selectedBill.outstandingBalance);
    if (amt <= 0 || amt > selectedBill.outstandingBalance) {
      setStatusMsg({ type: 'error', text: 'Invalid Razorpay payment amount.' });
      return;
    }
    setBusy(true);
    setStatusMsg(null);
    try {
      const orderResp = await authedFetch('/api/payments/razorpay/create-order', {
        method: 'POST',
        body: JSON.stringify({
          billId: selectedBill.id,
          invoiceNumber: selectedBill.invoiceNumber,
          amountInr: amt,
          environment,
          restaurantName: restaurant?.name || settings.merchantDisplayName || PLATFORM_NAME,
        }),
      });
      const orderData = await parseApiJson<{
        error?: string;
        isSimulatedTest?: boolean;
        razorpayOrderId?: string;
      }>(orderResp, 'Razorpay Order');
      if (!orderResp.ok) throw new Error(orderData.error || 'Could not create Razorpay order.');

      // Generate dynamic QR if requested or verify checkout
      if (orderData.isSimulatedTest) {
        const outcome = simulatedOutcome || 'SUCCESS';
        const verifyResp = await authedFetch('/api/payments/razorpay/verify', {
          method: 'POST',
          body: JSON.stringify({
            razorpayOrderId: orderData.razorpayOrderId,
            isSimulatedTest: true,
            simulatedOutcome: outcome,
            environment,
          }),
        });
        const verifyData = await parseApiJson<{
          status?: string;
          razorpayPaymentId?: string;
          error?: string;
        }>(verifyResp, 'Razorpay Verification');
        const mappedStatus =
          verifyData.status === 'VERIFIED'
            ? 'VERIFIED'
            : verifyData.status === 'PENDING'
              ? 'PENDING'
              : verifyData.status === 'EXPIRED'
                ? 'EXPIRED'
                : 'FAILED';

        await recordAndReconcilePayment({
          billId: selectedBill.id,
          method: 'RAZORPAY',
          amount: amt,
          razorpayOrderId: orderData.razorpayOrderId,
          razorpayPaymentId: verifyData.razorpayPaymentId,
          status: mappedStatus,
          settings,
          actor: user,
          actorRole: userRole,
          environment,
        });

        setStatusMsg({
          type: mappedStatus === 'VERIFIED' ? 'success' : 'error',
          text: `[TEST MODE] Razorpay simulation outcome: ${mappedStatus} (${verifyData.razorpayPaymentId}).`,
        });
      } else {
        // Real Razorpay Checkout script flow
        const qrResp = await authedFetch('/api/payments/razorpay/create-qr', {
          method: 'POST',
          body: JSON.stringify({
            billId: selectedBill.id,
            invoiceNumber: selectedBill.invoiceNumber,
            amountInr: amt,
            environment,
            restaurantName: restaurant?.name || settings.merchantDisplayName || PLATFORM_NAME,
          }),
        });
        const qrData = await parseApiJson<{ upiPayload?: string; imageUrl?: string; error?: string }>(
          qrResp,
          'Razorpay QR'
        );
        if (qrData.upiPayload) {
          const url = await QRCode.toDataURL(qrData.upiPayload, { width: 200 });
          setRzpQrDataUrl(url);
        } else if (qrData.imageUrl) {
          setRzpQrDataUrl(qrData.imageUrl);
        }
        setStatusMsg({
          type: 'success',
          text: `Razorpay order ${orderData.razorpayOrderId} created. Scan dynamic QR or await webhook verification.`,
        });
      }
    } catch (err) {
      setStatusMsg({ type: 'error', text: err instanceof Error ? err.message : 'Razorpay error' });
    } finally {
      setBusy(false);
    }
  }

  async function handleGenerateDynamicQr() {
    if (!selectedBill) return;
    const amt = Number(splitAmount || selectedBill.outstandingBalance);
    if (amt <= 0) return;
    setBusy(true);
    try {
      const resp = await authedFetch('/api/payments/razorpay/create-qr', {
        method: 'POST',
        body: JSON.stringify({
          billId: selectedBill.id,
          invoiceNumber: selectedBill.invoiceNumber,
          amountInr: amt,
          environment,
          restaurantName: restaurant?.name || settings?.merchantDisplayName || PLATFORM_NAME,
        }),
      });
      const data = await parseApiJson<{
        upiPayload?: string;
        imageUrl?: string;
        qrId?: string;
        error?: string;
      }>(resp, 'Razorpay QR');
      if (!resp.ok) throw new Error(data.error || 'QR generation failed');
      if (data.upiPayload) {
        setRzpQrDataUrl(await QRCode.toDataURL(data.upiPayload, { width: 200, margin: 1 }));
      } else if (data.imageUrl) {
        setRzpQrDataUrl(data.imageUrl);
      }
      setStatusMsg({ type: 'success', text: `Single-use dynamic QR ${data.qrId} ready for ${formatInr(amt)}.` });
    } catch (err) {
      setStatusMsg({ type: 'error', text: err instanceof Error ? err.message : 'QR error' });
    } finally {
      setBusy(false);
    }
  }

  async function handleSendWhatsApp(type: 'PAID_RECEIPT' | 'UNPAID_BILL' | 'PAYMENT_REMINDER', manualResend = false) {
    if (!selectedBill || !settings) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      const methodsLabel =
        Array.from(new Set(billPayments.filter((p) => p.status === 'VERIFIED').map((p) => p.method))).join(' + ') ||
        'Verified';
      const res = await sendWhatsAppInvoiceForBill({
        bill: selectedBill,
        paymentMethodLabel: methodsLabel,
        messageType: type,
        settings,
        actor: user,
        environment,
        isManualResend: manualResend,
        restaurantName: restaurant?.name || settings.merchantDisplayName || PLATFORM_NAME,
        restaurant,
        branch,
      });
      setStatusMsg({
        type: 'success',
        text: `WhatsApp ${type.replace('_', ' ')} status: ${res.status} (${res.providerMessageId}).`,
      });
    } catch (err) {
      setStatusMsg({ type: 'error', text: err instanceof Error ? err.message : 'WhatsApp delivery error.' });
    } finally {
      setBusy(false);
    }
  }

  async function handleCloseTableFromPos() {
    if (!selectedBill) return;
    const table = tables.find((t) => t.activeSessionId === selectedBill.sessionId);
    if (!table) {
      setStatusMsg({ type: 'error', text: 'Table session is already closed.' });
      return;
    }
    setBusy(true);
    try {
      await closeTableSessionAfterSettlement({
        table,
        bill: selectedBill,
        actor: user,
        actorRole: userRole,
        environment,
      });
      setStatusMsg({ type: 'success', text: `Table ${table.tableNumber} settled and released to Available.` });
    } catch (err) {
      setStatusMsg({ type: 'error', text: err instanceof Error ? err.message : 'Cannot close table.' });
    } finally {
      setBusy(false);
    }
  }

  async function handleOpenShift() {
    const shiftId = `SHF-${Date.now().toString(36).toUpperCase()}`;
    await setDoc(doc(db, 'cashierShifts', shiftId), {
      restaurantId,
      branchId,
      environment,
      cashierUid: user.uid,
      cashierName: user.displayName || user.email || 'Cashier',
      openingCash: Number(openingCashInput || 0),
      cashSales: 0,
      razorpaySales: 0,
      upiSales: 0,
      refunds: 0,
      status: 'OPEN',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      createdBy: user.uid,
    });
    await logAuditEvent({
      restaurantId,
      branchId,
      environment,
      actorUid: user.uid,
      actorEmail: user.email || '',
      actorRole: userRole,
      action: 'OPEN_CASHIER_SHIFT',
      entityType: 'cashierShift',
      entityId: shiftId,
      summary: `Opened cashier shift with opening cash ₹${Number(openingCashInput || 0).toFixed(2)}.`,
    });
  }

  async function handleCloseShift() {
    if (!openShift) return;
    const actual = Number(actualCashInput || shiftSummary.expectedCash);
    const diff = Number((actual - shiftSummary.expectedCash).toFixed(2));
    await updateDoc(doc(db, 'cashierShifts', openShift.id), {
      cashSales: shiftSummary.cashSales,
      razorpaySales: shiftSummary.razorpaySales,
      upiSales: shiftSummary.upiSales,
      refunds: shiftSummary.refundsTotal,
      expectedCash: shiftSummary.expectedCash,
      actualCash: actual,
      cashDifference: diff,
      closingNotes,
      status: 'CLOSED',
      updatedAt: serverTimestamp(),
    });
    await logAuditEvent({
      restaurantId,
      branchId,
      environment,
      actorUid: user.uid,
      actorEmail: user.email || '',
      actorRole: userRole,
      action: 'CLOSE_CASHIER_SHIFT',
      entityType: 'cashierShift',
      entityId: openShift.id,
      summary: `Closed shift. Expected ₹${shiftSummary.expectedCash.toFixed(2)}, Actual ₹${actual.toFixed(2)}, Diff ₹${diff.toFixed(2)}.`,
    });
    setShowShiftModal(false);
  }

  async function handleIssueRefund(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedBill || !settings) return;
    const payObj = billPayments.find((p) => p.id === refundPaymentId) || billPayments.find((p) => p.status === 'VERIFIED');
    if (!payObj) {
      setStatusMsg({ type: 'error', text: 'Select a verified payment to refund.' });
      return;
    }
    setBusy(true);
    try {
      await processAuthorizedRefund({
        bill: selectedBill,
        paymentId: payObj.id,
        method: payObj.method,
        razorpayPaymentId: payObj.razorpayPaymentId,
        amount: Number(refundAmount || 0),
        reason: refundReason,
        settings,
        actor: user,
        actorRole: userRole,
        environment,
      });
      setRefundOpen(false);
      setRefundAmount('');
      setRefundReason('');
      setStatusMsg({ type: 'success', text: 'Refund processed and loyalty points adjusted.' });
    } catch (err) {
      setStatusMsg({ type: 'error', text: err instanceof Error ? err.message : 'Refund failed.' });
    } finally {
      setBusy(false);
    }
  }

  const cashChange = useMemo(() => {
    const amt = Number(splitAmount || 0);
    const rec = Number(cashTendered || 0);
    return rec > amt ? rec - amt : 0;
  }, [splitAmount, cashTendered]);

  const activeReceiptQrDataUrl =
    selectedBill && selectedBill.outstandingBalance > 0 && rzpQrDataUrl
      ? rzpQrDataUrl
      : upiQrDataUrl || undefined;

  return (
    <>
      <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-6 print:hidden">
        {/* Header + Shift Action */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-zinc-900">Cashier Billing &amp; Reconciliation</h1>
          <p className="text-sm text-zinc-500">
            Unified GST invoicing across Cash, Direct UPI verification, and Razorpay with WhatsApp PDF receipts
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowShiftModal(true)}
          className="min-h-[40px] px-4 py-2 bg-white border border-zinc-200 rounded-lg text-xs font-medium text-zinc-900 hover:bg-zinc-50 inline-flex items-center gap-2"
        >
          <Wallet className="w-4 h-4 text-emerald-700" />
          <span>{openShift ? `Shift Open (Expected ${formatInr(shiftSummary.expectedCash)})` : 'Open Cashier Shift'}</span>
        </button>
      </div>

      {statusMsg && (
        <div
          className={`px-4 py-3 rounded-xl border text-sm ${
            statusMsg.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-800'
          }`}
        >
          {statusMsg.text}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left Column: Active Tables & Invoice Selector */}
        <div className="lg:col-span-4 space-y-5">
          {tables.some((t) => t.serviceRequest === 'BILL') && (
            <div className="bg-amber-50/80 border border-amber-200 rounded-xl p-4 space-y-2.5">
              <p className="text-xs font-semibold text-amber-900">
                Table Bill Requests ({tables.filter((t) => t.serviceRequest === 'BILL').length})
              </p>
              {tables
                .filter((t) => t.serviceRequest === 'BILL')
                .map((t) => (
                  <div
                    key={`bill-req-${t.id}`}
                    className="bg-white border border-amber-200 rounded-lg p-2.5 flex items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="font-semibold text-zinc-900 truncate">
                        {t.label} · {t.currentCustomerName || 'Guest'}
                      </p>
                      <p className="text-zinc-500 font-mono">{formatInr(t.runningBill || 0)}</p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {t.activeSessionId && (
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedTableId(t.id);
                            setSelectedBillId('');
                          }}
                          className="px-2.5 py-1 bg-emerald-800 text-white font-medium rounded-md hover:bg-emerald-900"
                        >
                          Select
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          void resolveTableServiceRequest({
                            tableId: t.id,
                            tableLabel: t.label,
                            requestType: t.serviceRequest,
                            actor: user,
                            actorRole: userRole,
                            environment,
                          })
                        }
                        className="px-2.5 py-1 bg-zinc-900 text-white font-medium rounded-md hover:bg-zinc-800"
                      >
                        Resolve
                      </button>
                    </div>
                  </div>
                ))}
            </div>
          )}

          <div className="bg-white border border-zinc-200 rounded-xl p-5 space-y-4">
            <h2 className="font-display text-sm font-semibold text-zinc-900">
              Generate Bill from Active Table
            </h2>
            <select
              value={selectedTableId}
              onChange={(e) => {
                setSelectedTableId(e.target.value);
                setSelectedBillId('');
              }}
              className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg"
            >
              <option value="">Select active table...</option>
              {tables
                .filter((t) => t.activeSessionId)
                .map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label} — {t.currentCustomerName} ({formatInr(t.runningBill)})
                  </option>
                ))}
            </select>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-zinc-500 mb-1">Discount (₹)</label>
                <input
                  type="number"
                  min="0"
                  value={discountAmount}
                  onChange={(e) => setDiscountAmount(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg font-mono"
                />
              </div>
              <div>
                <label className="block text-xs text-zinc-500 mb-1">
                  Redeem Pts {customerLoyalty ? `(Avail: ${customerLoyalty.currentPoints})` : ''}
                </label>
                <input
                  type="number"
                  readOnly
                  disabled
                  aria-readonly="true"
                  value={redeemPointsInput}
                  className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg font-mono bg-zinc-100 text-zinc-700 cursor-not-allowed"
                />
                {autoRedeemPoints > 0 && (
                  <p className="text-[11px] text-emerald-700 mt-1 font-medium">
                    Auto-applied ({formatInr(autoRedeemPoints * Number(settings?.loyaltyPointValueInr ?? 0.5))} off)
                  </p>
                )}
              </div>
            </div>

            <input
              type="text"
              value={discountReason}
              onChange={(e) => setDiscountReason(e.target.value)}
              placeholder="Discount authorization note (optional)"
              className="w-full px-3 py-2 text-xs border border-zinc-200 rounded-lg"
            />

            <button
              type="button"
              disabled={!activeTable?.activeSessionId || busy}
              onClick={() => void handleGenerateBill()}
              className="w-full min-h-[42px] bg-zinc-900 text-white text-xs font-semibold rounded-lg hover:bg-zinc-800 disabled:opacity-40"
            >
              Generate / Refresh GST Invoice
            </button>
          </div>

          <div className="bg-white border border-zinc-200 rounded-xl p-5">
            <h2 className="font-display text-sm font-semibold text-zinc-900 mb-3">
              Recent Invoices ({bills.length})
            </h2>
            <div className="space-y-2 max-h-80 overflow-y-auto">
              {bills.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => setSelectedBillId(b.id)}
                  className={`w-full text-left p-3 rounded-lg border text-xs transition-colors ${
                    selectedBill?.id === b.id
                      ? 'border-zinc-900 bg-zinc-50'
                      : 'border-zinc-200 hover:bg-zinc-50'
                  }`}
                >
                  <div className="flex items-center justify-between font-semibold text-zinc-900">
                    <span className="font-mono">{b.invoiceNumber}</span>
                    <span className="font-mono">{formatInr(b.totalPayable)}</span>
                  </div>
                  <div className="flex items-center justify-between text-zinc-500 mt-1">
                    <span>
                      Table {b.tableNumber} · {b.customerName}
                    </span>
                    <span className={b.status === 'PAID' ? 'text-emerald-700 font-semibold' : 'text-amber-700 font-semibold'}>
                      {b.status}
                    </span>
                  </div>
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Right Column: Invoice Summary, 3 Payment Methods & Reconciliation */}
        <div className="lg:col-span-8 space-y-6">
          {!selectedBill ? (
            <div className="bg-white border border-zinc-200 rounded-xl p-12 text-center text-sm text-zinc-500">
              Select an active table or invoice on the left to begin billing &amp; payment collection.
            </div>
          ) : (
            <>
              {/* Invoice Preview Card */}
              <div className="bg-white border border-zinc-200 rounded-xl p-6">
                <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-zinc-200">
                  <div>
                    <div className="flex items-center gap-2 text-xs text-zinc-500">
                      <span>{restaurant?.name || PLATFORM_NAME}</span>
                      <span aria-hidden="true">·</span>
                      <span>Table {selectedBill.tableNumber}</span>
                      <span aria-hidden="true">·</span>
                      <span>{formatDateTimeIST(selectedBill.createdAt)}</span>
                    </div>
                    <h2 className="font-mono text-xl font-bold text-zinc-900 mt-1">
                      {selectedBill.invoiceNumber}
                    </h2>
                    <p className="text-xs text-zinc-600 mt-0.5">
                      {selectedBill.customerName} · {selectedBill.customerMobile || 'No mobile'}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setReceiptPreviewOpen(true)}
                      className="min-h-[38px] px-3 py-1.5 border border-zinc-200 rounded-lg text-xs font-medium text-zinc-800 hover:bg-zinc-50 inline-flex items-center gap-1.5"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      Receipt Preview
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void downloadInvoicePdf(selectedBill, restaurant, branch, settings, {
                          payments: billPayments,
                          qrDataUrl: activeReceiptQrDataUrl,
                        })
                      }
                      className="min-h-[38px] px-3 py-1.5 border border-zinc-200 rounded-lg text-xs font-medium text-zinc-800 hover:bg-zinc-50 inline-flex items-center gap-1.5"
                    >
                      <Download className="w-3.5 h-3.5" />
                      PDF
                    </button>
                    <button
                      type="button"
                      onClick={() => window.print()}
                      className="min-h-[38px] px-3 py-1.5 bg-zinc-900 text-white rounded-lg text-xs font-medium hover:bg-zinc-800 inline-flex items-center gap-1.5"
                    >
                      <Printer className="w-3.5 h-3.5" />
                      Print Receipt
                    </button>
                    {(userRole === 'OWNER' || userRole === 'MANAGER') && selectedBill.verifiedPaidAmount > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setRefundOpen(true);
                          setRefundAmount(String(selectedBill.verifiedPaidAmount));
                        }}
                        className="min-h-[38px] px-3 py-1.5 border border-red-200 text-red-700 rounded-lg text-xs font-medium hover:bg-red-50 inline-flex items-center gap-1.5"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        Refund
                      </button>
                    )}
                  </div>
                </div>

                {/* Line Items */}
                <div className="py-4 border-b border-zinc-200">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="text-zinc-500 border-b border-zinc-100">
                        <th className="py-1.5 text-left font-medium">Item</th>
                        <th className="py-1.5 text-right font-medium">Qty</th>
                        <th className="py-1.5 text-right font-medium">Unit</th>
                        <th className="py-1.5 text-right font-medium">Total</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-100">
                      {(selectedBill.lineItems || []).map((it, idx) => (
                        <tr key={idx}>
                          <td className="py-2 text-zinc-900">
                            {it.name} {it.variantName ? `(${it.variantName})` : ''}
                          </td>
                          <td className="py-2 text-right font-mono">{it.quantity}</td>
                          <td className="py-2 text-right font-mono">{formatInr(it.unitPrice)}</td>
                          <td className="py-2 text-right font-mono font-medium">{formatInr(it.lineTotal)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Financial Totals & Reconciliation Ledger */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 pt-4 text-xs">
                  <div className="space-y-1.5">
                    <div className="flex justify-between text-zinc-600">
                      <span>Subtotal</span>
                      <span className="font-mono">{formatInr(selectedBill.subtotal)}</span>
                    </div>
                    {selectedBill.discountAmount > 0 && (
                      <div className="flex justify-between text-emerald-700">
                        <span>Discount</span>
                        <span className="font-mono">-{formatInr(selectedBill.discountAmount)}</span>
                      </div>
                    )}
                    {selectedBill.loyaltyDiscountAmount > 0 && (
                      <div className="flex justify-between text-emerald-700">
                        <span>Loyalty ({selectedBill.loyaltyPointsRedeemed} pts)</span>
                        <span className="font-mono">-{formatInr(selectedBill.loyaltyDiscountAmount)}</span>
                      </div>
                    )}
                    <div className="flex justify-between text-zinc-600">
                      <span>GST ({selectedBill.gstRate ?? 5}%)</span>
                      <span className="font-mono">{formatInr(selectedBill.gstAmount)}</span>
                    </div>
                    {selectedBill.serviceChargeAmount > 0 && (
                      <div className="flex justify-between text-zinc-600">
                        <span>Service Charge</span>
                        <span className="font-mono">{formatInr(selectedBill.serviceChargeAmount)}</span>
                      </div>
                    )}
                    <div className="flex justify-between text-sm font-bold text-zinc-900 pt-2 border-t border-zinc-200">
                      <span>Total Payable</span>
                      <span className="font-mono">{formatInr(selectedBill.totalPayable)}</span>
                    </div>
                  </div>

                  <div className="bg-zinc-50 border border-zinc-200 rounded-xl p-4 space-y-1.5">
                    <div className="flex justify-between">
                      <span className="text-zinc-600">Verified Paid</span>
                      <span className="font-mono font-semibold text-emerald-800">
                        {formatInr(selectedBill.verifiedPaidAmount)}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-zinc-600">Refunded</span>
                      <span className="font-mono text-zinc-900">
                        {formatInr(selectedBill.refundedAmount || 0)}
                      </span>
                    </div>
                    <div className="flex justify-between text-sm font-bold pt-2 border-t border-zinc-200">
                      <span>Outstanding Balance</span>
                      <span className={`font-mono ${selectedBill.outstandingBalance > 0 ? 'text-red-700' : 'text-emerald-800'}`}>
                        {formatInr(selectedBill.outstandingBalance)}
                      </span>
                    </div>
                    <p className="text-[11px] text-zinc-500 pt-1">
                      Invoice Status: <strong className="text-zinc-900">{selectedBill.status}</strong>
                      {selectedBill.loyaltyPointsCredited ? ` · +${selectedBill.loyaltyPointsCredited} pts credited` : ''}
                    </p>
                  </div>
                </div>
              </div>

              {/* Three Payment Methods Workbench */}
              {selectedBill.outstandingBalance > 0 && (
                <div className="bg-white border border-zinc-200 rounded-xl p-6">
                  <div className="flex flex-wrap items-center justify-between gap-4 mb-5">
                    <div className="inline-flex items-center gap-1 p-1 bg-zinc-100 rounded-lg">
                      <button
                        type="button"
                        onClick={() => setPayMethodTab('CASH')}
                        className={`px-3.5 py-2 text-xs font-medium rounded-md inline-flex items-center gap-1.5 ${
                          payMethodTab === 'CASH' ? 'bg-white text-zinc-900 shadow-sm' : 'text-zinc-600'
                        }`}
                      >
                        <Banknote className="w-3.5 h-3.5" />
                        Cash
                      </button>
                      <button
                        type="button"
                        onClick={() => setPayMethodTab('DIRECT_UPI')}
                        className={`px-3.5 py-2 text-xs font-medium rounded-md inline-flex items-center gap-1.5 ${
                          payMethodTab === 'DIRECT_UPI' ? 'bg-white text-zinc-900 shadow-sm' : 'text-zinc-600'
                        }`}
                      >
                        <QrCode className="w-3.5 h-3.5" />
                        Direct UPI
                      </button>
                      <button
                        type="button"
                        onClick={() => setPayMethodTab('RAZORPAY')}
                        className={`px-3.5 py-2 text-xs font-medium rounded-md inline-flex items-center gap-1.5 ${
                          payMethodTab === 'RAZORPAY' ? 'bg-white text-zinc-900 shadow-sm' : 'text-zinc-600'
                        }`}
                      >
                        <CreditCard className="w-3.5 h-3.5" />
                        Razorpay
                      </button>
                    </div>

                    <div className="flex items-center gap-2">
                      <label className="text-xs text-zinc-600">Split / Collect Amount (₹):</label>
                      <input
                        type="number"
                        step="0.01"
                        value={splitAmount}
                        onChange={(e) => setSplitAmount(e.target.value)}
                        className="w-32 px-3 py-1.5 text-sm border border-zinc-300 rounded-lg font-mono font-semibold"
                      />
                    </div>
                  </div>

                  {payMethodTab === 'CASH' && (
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-end">
                      <div>
                        <label className="block text-xs text-zinc-600 mb-1">Cash Tendered (₹)</label>
                        <input
                          type="number"
                          step="0.01"
                          value={cashTendered}
                          onChange={(e) => setCashTendered(e.target.value)}
                          placeholder={splitAmount}
                          className="w-full px-3.5 py-2 text-sm border border-zinc-300 rounded-lg font-mono"
                        />
                      </div>
                      <div className="p-2.5 bg-zinc-50 border border-zinc-200 rounded-lg">
                        <span className="block text-[11px] text-zinc-500">Change to Return</span>
                        <span className="font-mono text-base font-bold text-zinc-900">{formatInr(cashChange)}</span>
                      </div>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleRecordCash()}
                        className="min-h-[42px] bg-emerald-800 text-white text-xs font-semibold rounded-lg hover:bg-emerald-900 disabled:opacity-50"
                      >
                        Confirm Cash Received
                      </button>
                    </div>
                  )}

                  {payMethodTab === 'DIRECT_UPI' && (
                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-5 items-center">
                      <div className="sm:col-span-4 flex flex-col items-center p-4 bg-zinc-50 border border-zinc-200 rounded-xl">
                        {upiQrDataUrl ? (
                          <img src={upiQrDataUrl} alt="Merchant UPI QR" className="w-40 h-40 rounded-lg" />
                        ) : (
                          <div className="w-40 h-40 flex items-center justify-center text-xs text-zinc-500 text-center">
                            Configure Merchant UPI ID in Settings to display live QR
                          </div>
                        )}
                        <p className="font-mono text-xs text-zinc-700 mt-2">
                          {settings?.merchantUpiId || 'UPI ID not configured'}
                        </p>
                      </div>
                      <div className="sm:col-span-8 space-y-3">
                        <p className="text-xs text-zinc-600">
                          Customer scans via Google Pay, PhonePe, or Paytm. Enter UTR reference below; payment remains{' '}
                          <strong>AWAITING_VERIFICATION</strong> until cashier confirms actual bank credit.
                        </p>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <input
                            type="text"
                            value={upiIdInput}
                            onChange={(e) => setUpiIdInput(e.target.value)}
                            placeholder="Customer UPI ID (optional)"
                            className="px-3 py-2 text-xs border border-zinc-300 rounded-lg"
                          />
                          <input
                            type="text"
                            value={utrInput}
                            onChange={(e) => setUtrInput(e.target.value)}
                            placeholder="UTR / Reference Number"
                            className="px-3 py-2 text-xs border border-zinc-300 rounded-lg font-mono"
                          />
                        </div>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleSubmitDirectUpi()}
                          className="min-h-[40px] px-5 bg-zinc-900 text-white text-xs font-semibold rounded-lg hover:bg-zinc-800"
                        >
                          Record UPI Attempt (Awaiting Bank Check)
                        </button>
                      </div>
                    </div>
                  )}

                  {payMethodTab === 'RAZORPAY' && (
                    <div className="space-y-4">
                      <div className="flex flex-wrap items-center gap-3">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleRazorpayFlow('SUCCESS')}
                          className="min-h-[42px] px-5 bg-emerald-800 text-white text-xs font-semibold rounded-lg hover:bg-emerald-900"
                        >
                          {environment === 'TEST' ? 'Pay via Razorpay (Test Checkout)' : 'Create Razorpay Order'}
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleGenerateDynamicQr()}
                          className="min-h-[42px] px-4 border border-zinc-300 text-zinc-800 text-xs font-medium rounded-lg hover:bg-zinc-50"
                        >
                          Generate Single-Use Dynamic QR
                        </button>
                      </div>

                      {environment === 'TEST' && (
                        <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg flex flex-wrap items-center gap-2 text-xs">
                          <span className="font-semibold text-amber-900">TEST MODE Outcomes:</span>
                          <button
                            type="button"
                            onClick={() => void handleRazorpayFlow('FAILED')}
                            className="px-2.5 py-1 bg-white border border-amber-300 rounded text-red-700 hover:bg-red-50"
                          >
                            Simulate Failure
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleRazorpayFlow('PENDING')}
                            className="px-2.5 py-1 bg-white border border-amber-300 rounded text-amber-800 hover:bg-amber-100"
                          >
                            Simulate Pending
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleRazorpayFlow('EXPIRED')}
                            className="px-2.5 py-1 bg-white border border-amber-300 rounded text-zinc-700 hover:bg-zinc-100"
                          >
                            Simulate Expired
                          </button>
                        </div>
                      )}

                      {rzpQrDataUrl && (
                        <div className="p-4 border border-zinc-200 rounded-xl inline-block text-center">
                          <img src={rzpQrDataUrl} alt="Razorpay Dynamic UPI QR" className="w-40 h-40 mx-auto" />
                          <p className="text-xs text-zinc-600 mt-2">Fixed-Amount Single-Use Razorpay QR</p>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Payment Ledger & Pending Direct UPI Verification */}
              <div className="bg-white border border-zinc-200 rounded-xl p-6 space-y-4">
                <h3 className="font-display text-sm font-semibold text-zinc-900">
                  Invoice Payment Ledger ({billPayments.length} transactions)
                </h3>
                {billPayments.length === 0 ? (
                  <p className="text-xs text-zinc-500">No payments recorded against this invoice yet.</p>
                ) : (
                  <div className="space-y-2">
                    {billPayments.map((p) => (
                      <div key={p.id} className="p-3 rounded-lg border border-zinc-200 flex flex-wrap items-center justify-between gap-3 text-xs">
                        <div>
                          <span className="font-semibold text-zinc-900">{p.method}</span>
                          <span className="mx-2 text-zinc-400">·</span>
                          <span className="font-mono font-bold text-zinc-900">{formatInr(p.amount)}</span>
                          {p.utrNumber && <span className="ml-2 font-mono text-zinc-500">UTR: {p.utrNumber}</span>}
                          {p.razorpayPaymentId && (
                            <span className="ml-2 font-mono text-zinc-500">{p.razorpayPaymentId}</span>
                          )}
                        </div>

                        <div className="flex items-center gap-2">
                          <span
                            className={`font-semibold ${
                              p.status === 'VERIFIED'
                                ? 'text-emerald-700'
                                : p.status === 'AWAITING_VERIFICATION'
                                  ? 'text-amber-700'
                                  : 'text-red-700'
                            }`}
                          >
                            {p.status}
                          </span>
                          {p.method === 'DIRECT_UPI' && p.status === 'AWAITING_VERIFICATION' && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleVerifyUpi(p)}
                              className="px-3 py-1.5 bg-emerald-800 text-white rounded-md font-medium inline-flex items-center gap-1 hover:bg-emerald-900"
                            >
                              <ShieldCheck className="w-3.5 h-3.5" />
                              Confirm Bank Credit
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {/* WhatsApp Invoice Delivery & Table Closure */}
                <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-zinc-200">
                  <div className="flex flex-wrap items-center gap-2">
                    {selectedBill.status === 'PAID' ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleSendWhatsApp('PAID_RECEIPT', Boolean(selectedBill.whatsappSent))}
                        className="min-h-[40px] px-4 py-2 bg-emerald-800 text-white text-xs font-semibold rounded-lg inline-flex items-center gap-2 hover:bg-emerald-900"
                      >
                        <MessageSquare className="w-3.5 h-3.5" />
                        <span>
                          {selectedBill.whatsappSent ? 'Resend WhatsApp Receipt PDF' : 'Send Paid WhatsApp Receipt PDF'}
                        </span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleSendWhatsApp('UNPAID_BILL', true)}
                        className="min-h-[40px] px-4 py-2 border border-zinc-300 text-zinc-800 text-xs font-medium rounded-lg inline-flex items-center gap-2 hover:bg-zinc-50"
                      >
                        <MessageSquare className="w-3.5 h-3.5" />
                        <span>Send Unpaid Bill Summary</span>
                      </button>
                    )}
                  </div>

                  <button
                    type="button"
                    disabled={selectedBill.status !== 'PAID' || selectedBill.outstandingBalance > 0 || busy}
                    onClick={() => void handleCloseTableFromPos()}
                    className="min-h-[40px] px-4 py-2 bg-zinc-900 text-white text-xs font-semibold rounded-lg inline-flex items-center gap-2 hover:bg-zinc-800 disabled:bg-zinc-200 disabled:text-zinc-500"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    <span>Close Table Session</span>
                  </button>
                </div>

                {whatsappLogs.filter((w) => w.billId === selectedBill.id).length > 0 && (
                  <div className="text-xs text-zinc-500 pt-2">
                    WhatsApp Delivery Log:{' '}
                    {whatsappLogs
                      .filter((w) => w.billId === selectedBill.id)
                      .map((w) => `${w.messageType} -> ${w.status} (${w.providerMessageId})`)
                      .join(' · ')}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Cashier Shift Modal */}
      {showShiftModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-lg w-full p-6 space-y-4">
            <h3 className="font-display text-lg font-bold text-zinc-900">
              {openShift ? 'Active Cashier Shift Reconciliation' : 'Open New Cashier Shift'}
            </h3>
            {!openShift ? (
              <div className="space-y-3">
                <label className="block text-xs text-zinc-600">Opening Cash Drawer Balance (₹)</label>
                <input
                  type="number"
                  value={openingCashInput}
                  onChange={(e) => setOpeningCashInput(e.target.value)}
                  className="w-full px-3.5 py-2 text-sm border border-zinc-300 rounded-lg font-mono"
                />
                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setShowShiftModal(false)}
                    className="px-4 py-2 text-xs text-zinc-600"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleOpenShift()}
                    className="px-4 py-2 bg-emerald-800 text-white text-xs font-semibold rounded-lg"
                  >
                    Open Shift
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-3 text-xs">
                <div className="grid grid-cols-2 gap-3 p-3 bg-zinc-50 rounded-xl border border-zinc-200">
                  <div>Opening Cash: <span className="font-mono font-semibold">{formatInr(openShift.openingCash)}</span></div>
                  <div>Cash Sales: <span className="font-mono font-semibold">{formatInr(shiftSummary.cashSales)}</span></div>
                  <div>Razorpay Sales: <span className="font-mono font-semibold">{formatInr(shiftSummary.razorpaySales)}</span></div>
                  <div>Direct UPI Sales: <span className="font-mono font-semibold">{formatInr(shiftSummary.upiSales)}</span></div>
                  <div>Refunds: <span className="font-mono font-semibold">{formatInr(shiftSummary.refundsTotal)}</span></div>
                  <div>Expected Cash: <span className="font-mono font-bold text-emerald-800">{formatInr(shiftSummary.expectedCash)}</span></div>
                </div>
                <div>
                  <label className="block text-zinc-600 mb-1">Actual Cash Counted (₹)</label>
                  <input
                    type="number"
                    value={actualCashInput}
                    onChange={(e) => setActualCashInput(e.target.value)}
                    placeholder={String(shiftSummary.expectedCash)}
                    className="w-full px-3 py-2 border border-zinc-300 rounded-lg font-mono"
                  />
                </div>
                <textarea
                  rows={2}
                  value={closingNotes}
                  onChange={(e) => setClosingNotes(e.target.value)}
                  placeholder="Shift closing notes..."
                  className="w-full px-3 py-2 border border-zinc-300 rounded-lg"
                />
                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setShowShiftModal(false)}
                    className="px-4 py-2 text-zinc-600"
                  >
                    Keep Open
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleCloseShift()}
                    className="px-4 py-2 bg-zinc-900 text-white font-semibold rounded-lg"
                  >
                    Close Shift &amp; Log
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Refund Modal */}
      {refundOpen && selectedBill && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <form onSubmit={handleIssueRefund} className="bg-white rounded-2xl max-w-md w-full p-6 space-y-4">
            <h3 className="font-display text-lg font-bold text-zinc-900">
              Issue Refund · {selectedBill.invoiceNumber}
            </h3>
            <select
              value={refundPaymentId}
              onChange={(e) => setRefundPaymentId(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-zinc-300 rounded-lg"
            >
              {billPayments
                .filter((p) => p.status === 'VERIFIED')
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.method} · {formatInr(p.amount)}
                  </option>
                ))}
            </select>
            <input
              type="number"
              step="0.01"
              required
              value={refundAmount}
              onChange={(e) => setRefundAmount(e.target.value)}
              placeholder="Refund Amount (₹)"
              className="w-full px-3 py-2 text-sm border border-zinc-300 rounded-lg font-mono"
            />
            <input
              type="text"
              required
              value={refundReason}
              onChange={(e) => setRefundReason(e.target.value)}
              placeholder="Authorized refund reason"
              className="w-full px-3 py-2 text-sm border border-zinc-300 rounded-lg"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRefundOpen(false)}
                className="px-4 py-2 text-xs text-zinc-600"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="px-4 py-2 bg-red-700 text-white text-xs font-semibold rounded-lg"
              >
                Confirm Refund
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Thermal Receipt Preview Modal */}
      {receiptPreviewOpen && selectedBill && (
        <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-zinc-100 rounded-2xl max-w-md w-full p-4 sm:p-5 space-y-4 my-auto">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-display text-sm font-bold text-zinc-900">
                  Thermal Receipt Preview ({settings?.printerPaperSize || '80mm'})
                </h3>
                <p className="text-[11px] text-zinc-500 font-mono">{selectedBill.invoiceNumber}</p>
              </div>
              <button
                type="button"
                onClick={() => setReceiptPreviewOpen(false)}
                className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 hover:bg-zinc-200"
                aria-label="Close receipt preview"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="max-h-[70vh] overflow-y-auto py-2 px-1">
              <PrintableThermalReceipt
                bill={selectedBill}
                payments={billPayments}
                restaurant={restaurant}
                branch={branch}
                settings={settings}
                overrideQrDataUrl={activeReceiptQrDataUrl}
                className="shadow-md border border-zinc-200 rounded-sm"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() =>
                  void downloadInvoicePdf(selectedBill, restaurant, branch, settings, {
                    payments: billPayments,
                    qrDataUrl: activeReceiptQrDataUrl,
                  })
                }
                className="min-h-[38px] px-3.5 py-1.5 bg-white border border-zinc-300 rounded-lg text-xs font-medium text-zinc-800 hover:bg-zinc-50 inline-flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" />
                Download PDF
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="min-h-[38px] px-4 py-1.5 bg-zinc-900 text-white rounded-lg text-xs font-semibold hover:bg-zinc-800 inline-flex items-center gap-1.5"
              >
                <Printer className="w-3.5 h-3.5" />
                Print Receipt
              </button>
            </div>
          </div>
        </div>
      )}
    </div>

    {/* Dedicated Print-Only Thermal Receipt */}
    {selectedBill && (
      <div className="hidden print:flex print:justify-center print:w-full print:bg-white print:py-1">
        <PrintableThermalReceipt
          bill={selectedBill}
          payments={billPayments}
          restaurant={restaurant}
          branch={branch}
          settings={settings}
          overrideQrDataUrl={activeReceiptQrDataUrl}
        />
      </div>
    )}
    </>
  );
};
