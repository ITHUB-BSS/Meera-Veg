import React, { useEffect, useMemo, useState } from 'react';
import type { User } from 'firebase/auth';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import QRCode from 'qrcode';
import {
  CheckCircle2,
  Clock,
  Copy,
  CreditCard,
  QrCode,
  ShieldCheck,
  Smartphone,
  Sparkles,
  X,
} from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase';
import {
  type BillingCycle,
  type PlatformBillingDoc,
  type RestaurantDoc,
  type SubscriptionInvoiceDoc,
  type SubscriptionPlanDoc,
  type TenantSubscriptionDoc,
  formatDateIST,
  formatInr,
  getSubscriptionDaysLeft,
  PLATFORM_NAME,
  SAAS_ADMIN_PAYEE_NAME,
  SAAS_ADMIN_UPI_ID,
} from '../types';
import {
  DEFAULT_SUBSCRIPTION_PLANS,
  submitOwnerSubscriptionUpiPayment,
} from '../services/posService';

interface SubscriptionCheckoutModalProps {
  user: User;
  restaurantId: string;
  restaurant: RestaurantDoc | null;
  subscription: TenantSubscriptionDoc | null;
  plans: SubscriptionPlanDoc[];
  platformBilling?: PlatformBillingDoc | null;
  onClose: () => void;
}

export const SubscriptionCheckoutModal: React.FC<SubscriptionCheckoutModalProps> = ({
  user,
  restaurantId,
  restaurant,
  subscription,
  plans,
  platformBilling,
  onClose,
}) => {
  const effectivePlans = useMemo(() => {
    const active = plans.filter((p) => p.isActive);
    if (active.length > 0) return active;
    return DEFAULT_SUBSCRIPTION_PLANS.map((p) => ({
      id: p.planId,
      ...p,
      isActive: true,
      status: 'ACTIVE' as const,
      createdBy: 'system',
    }));
  }, [plans]);

  const [selectedPlanId, setSelectedPlanId] = useState<string>(
    subscription?.planId || restaurant?.planId || effectivePlans[1]?.planId || effectivePlans[0]?.planId || 'plan-growth'
  );
  const [billingCycle, setBillingCycle] = useState<BillingCycle>(
    subscription?.billingCycle || 'MONTHLY'
  );
  const [utrNumber, setUtrNumber] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [copiedUpi, setCopiedUpi] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [statusFeedback, setStatusFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [tenantInvoices, setTenantInvoices] = useState<SubscriptionInvoiceDoc[]>([]);

  const selectedPlan = useMemo(
    () => effectivePlans.find((p) => p.planId === selectedPlanId) || effectivePlans[0],
    [effectivePlans, selectedPlanId]
  );

  const payableInr = useMemo(() => {
    if (!selectedPlan) return 0;
    return billingCycle === 'ANNUAL'
      ? Number(selectedPlan.annualPriceInr || 0)
      : Number(selectedPlan.monthlyPriceInr || 0);
  }, [selectedPlan, billingCycle]);

  const saasUpiId = (platformBilling?.saasUpiId || SAAS_ADMIN_UPI_ID).trim();
  const saasPayeeName = (platformBilling?.saasPayeeName || SAAS_ADMIN_PAYEE_NAME).trim();
  const hotelName = restaurant?.name || subscription?.hotelName || PLATFORM_NAME;
  const daysLeft = getSubscriptionDaysLeft(subscription?.expiresAt);

  const upiUri = useMemo(() => {
    const refTag = `${restaurantId.slice(0, 12)}-${selectedPlan?.code || 'PLAN'}`;
    const note = `${PLATFORM_NAME} ${selectedPlan?.name || 'Plan'} ${billingCycle} - ${hotelName}`.slice(0, 80);
    return `upi://pay?pa=${encodeURIComponent(saasUpiId)}&pn=${encodeURIComponent(saasPayeeName)}&am=${payableInr.toFixed(2)}&cu=INR&tr=${encodeURIComponent(refTag)}&tn=${encodeURIComponent(note)}`;
  }, [saasUpiId, saasPayeeName, payableInr, restaurantId, selectedPlan, billingCycle, hotelName]);

  useEffect(() => {
    let active = true;
    QRCode.toDataURL(upiUri, { width: 260, margin: 2 })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setQrDataUrl('');
      });
    return () => {
      active = false;
    };
  }, [upiUri]);

  useEffect(() => {
    if (!restaurantId) return;
    const unsub = onSnapshot(
      query(collection(db, 'subscriptionInvoices'), where('restaurantId', '==', restaurantId)),
      (snap) => {
        const list = snap.docs
          .map((d) => ({ id: d.id, ...d.data() } as SubscriptionInvoiceDoc))
          .sort((a, b) => String(b.periodStart).localeCompare(String(a.periodStart)));
        setTenantInvoices(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'subscriptionInvoices')
    );
    return () => unsub();
  }, [restaurantId]);

  const pendingInvoice = useMemo(
    () => tenantInvoices.find((i) => i.status === 'PENDING'),
    [tenantInvoices]
  );

  async function handleCopyUpi() {
    try {
      await navigator.clipboard.writeText(saasUpiId);
      setCopiedUpi(true);
      window.setTimeout(() => setCopiedUpi(false), 2000);
    } catch {
      // Clipboard blocked in some embedded contexts
    }
  }

  async function handleSubmitUtr(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedPlan) return;
    setStatusFeedback(null);
    setSubmitting(true);
    try {
      const res = await submitOwnerSubscriptionUpiPayment({
        restaurantId,
        hotelName,
        plan: selectedPlan,
        billingCycle,
        amountInr: payableInr,
        upiId: saasUpiId,
        utrNumber,
        actor: user,
      });
      setUtrNumber('');
      setStatusFeedback({
        type: 'success',
        text: `Payment reference ${res.invoiceNumber} submitted! Your ${selectedPlan.name} (${billingCycle}) plan will auto-start here as soon as the SaaS Admin confirms your UPI receipt on ${saasUpiId}.`,
      });
    } catch (err) {
      setStatusFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to submit UPI payment reference.',
      });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-zinc-950/65 flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white border border-zinc-200 rounded-2xl max-w-4xl w-full my-6 overflow-hidden shadow-2xl">
        {/* Header */}
        <div className="px-6 py-4 border-b border-zinc-200 flex items-center justify-between gap-4 bg-[#F8F9FA]">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[#1B4D3E] text-white flex items-center justify-center shrink-0">
              <QrCode className="w-4 h-4" />
            </div>
            <div>
              <h2 className="font-display text-lg font-bold text-zinc-900">
                Activate or Renew {PLATFORM_NAME} Subscription
              </h2>
              <p className="text-xs text-zinc-500">
                {hotelName} · Status:{' '}
                <strong className="text-zinc-900">{subscription?.status || 'TRIAL'}</strong>
                {subscription?.expiresAt && (
                  <>
                    {' '}
                    · Valid Until <span className="font-mono">{formatDateIST(subscription.expiresAt)}</span>{' '}
                    ({daysLeft > 0 ? `${daysLeft} day(s) left` : 'Expired'})
                  </>
                )}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-zinc-500 hover:bg-zinc-200/70 cursor-pointer"
            aria-label="Close subscription checkout"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Left: Select Plan & Billing Cycle */}
          <div className="lg:col-span-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-sm font-bold text-zinc-900 uppercase tracking-wide">
                1. Choose Your Plan
              </h3>
              <div className="inline-flex p-0.5 bg-zinc-100 rounded-lg text-xs">
                <button
                  type="button"
                  onClick={() => setBillingCycle('MONTHLY')}
                  className={`px-3 py-1 rounded-md font-semibold cursor-pointer ${
                    billingCycle === 'MONTHLY'
                      ? 'bg-zinc-900 text-white'
                      : 'text-zinc-600'
                  }`}
                >
                  Monthly
                </button>
                <button
                  type="button"
                  onClick={() => setBillingCycle('ANNUAL')}
                  className={`px-3 py-1 rounded-md font-semibold cursor-pointer ${
                    billingCycle === 'ANNUAL'
                      ? 'bg-zinc-900 text-white'
                      : 'text-zinc-600'
                  }`}
                >
                  Annual (Save ~17%)
                </button>
              </div>
            </div>

            <div className="space-y-2.5">
              {effectivePlans.map((plan) => {
                const isSelected = plan.planId === selectedPlan?.planId;
                const price =
                  billingCycle === 'ANNUAL' ? plan.annualPriceInr : plan.monthlyPriceInr;
                return (
                  <button
                    key={plan.planId}
                    type="button"
                    onClick={() => setSelectedPlanId(plan.planId)}
                    className={`w-full text-left p-4 rounded-xl border transition-colors cursor-pointer ${
                      isSelected
                        ? 'border-[#1B4D3E] bg-emerald-50/60 ring-1 ring-[#1B4D3E]'
                        : 'border-zinc-200 hover:border-zinc-300 bg-white'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <div className="font-display text-sm font-bold text-zinc-900 flex items-center gap-2">
                          {plan.name}
                          {subscription?.planId === plan.planId && (
                            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-zinc-200 text-zinc-700">
                              CURRENT
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-zinc-500 mt-0.5">
                          Up to {plan.maxTables} Tables · {plan.maxStaff} Staff Accounts
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="font-mono text-base font-bold text-zinc-900">
                          {formatInr(price)}
                        </div>
                        <div className="text-[11px] text-zinc-500">
                          /{billingCycle === 'ANNUAL' ? 'year' : 'month'}
                        </div>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>

            {subscription?.status === 'ACTIVE' && daysLeft > 0 && (
              <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 flex items-start gap-2.5">
                <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                <div>
                  <div className="font-semibold">
                    Active Plan: {subscription.planName} ({subscription.billingCycle})
                  </div>
                  <div className="text-emerald-800 mt-0.5">
                    Valid until {formatDateIST(subscription.expiresAt)}. Paying now extends or upgrades your plan immediately upon confirmation.
                  </div>
                </div>
              </div>
            )}

            {pendingInvoice && (
              <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-950 flex items-start gap-2.5">
                <Clock className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <div>
                  <div className="font-semibold">
                    Payment Pending Verification ({pendingInvoice.invoiceNumber})
                  </div>
                  <div className="mt-0.5">
                    Submitted <span className="font-mono font-semibold">{formatInr(pendingInvoice.amountInr)}</span>{' '}
                    for <strong>{pendingInvoice.planName}</strong> (UTR:{' '}
                    <span className="font-mono">{pendingInvoice.utrNumber || pendingInvoice.paymentRef}</span>).
                    Your selected plan auto-starts as soon as SaaS Admin approves!
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Right: Scan UPI QR (businesssoftsolutions@sbi) & Submit UTR */}
          <div className="lg:col-span-6 bg-[#F8F9FA] border border-zinc-200 rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-sm font-bold text-zinc-900 uppercase tracking-wide">
                2. Pay via UPI QR Code
              </h3>
              <span className="font-mono text-xs font-bold text-[#1B4D3E]">
                {formatInr(payableInr)}
              </span>
            </div>

            <div className="bg-white border border-zinc-200 rounded-xl p-4 flex flex-col sm:flex-row items-center gap-4">
              <div className="w-40 h-40 rounded-lg border border-zinc-200 bg-white flex items-center justify-center shrink-0 overflow-hidden">
                {qrDataUrl ? (
                  <img
                    src={qrDataUrl}
                    alt={`UPI QR for ${saasUpiId}`}
                    className="w-full h-full object-contain"
                  />
                ) : (
                  <QrCode className="w-10 h-10 text-zinc-300" />
                )}
              </div>
              <div className="space-y-2.5 text-xs flex-1 w-full">
                <div>
                  <div className="text-[11px] uppercase tracking-wider text-zinc-500">
                    Payee
                  </div>
                  <div className="font-semibold text-zinc-900 text-sm">{saasPayeeName}</div>
                </div>
                <div>
                  <div className="text-[11px] uppercase tracking-wider text-zinc-500">
                    Official SaaS UPI ID
                  </div>
                  <div className="flex items-center gap-1.5 mt-0.5">
                    <span className="font-mono font-bold text-zinc-900 bg-zinc-100 px-2 py-1 rounded border border-zinc-200">
                      {saasUpiId}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleCopyUpi()}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-zinc-300 bg-white hover:bg-zinc-50 text-zinc-700 font-medium cursor-pointer"
                    >
                      <Copy className="w-3 h-3" />
                      {copiedUpi ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                </div>
                <a
                  href={upiUri}
                  className="inline-flex items-center justify-center gap-1.5 w-full px-3 py-2 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white font-semibold text-xs transition-colors"
                >
                  <Smartphone className="w-3.5 h-3.5 text-amber-300" />
                  Pay {formatInr(payableInr)} via UPI App
                </a>
              </div>
            </div>

            {statusFeedback && (
              <div
                className={`p-3 rounded-lg text-xs border ${
                  statusFeedback.type === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : 'bg-red-50 border-red-200 text-red-700'
                }`}
              >
                {statusFeedback.text}
              </div>
            )}

            <form onSubmit={handleSubmitUtr} className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-zinc-800 mb-1">
                  3. Enter 12-Digit UPI UTR / Transaction Reference
                </label>
                <input
                  type="text"
                  required
                  minLength={6}
                  maxLength={80}
                  value={utrNumber}
                  onChange={(e) => setUtrNumber(e.target.value)}
                  placeholder="e.g. 433612345678 (from GPay / PhonePe / SBI)"
                  className="w-full px-3 py-2.5 bg-white border border-zinc-300 rounded-lg font-mono text-sm focus:outline-none focus:ring-2 focus:ring-[#1B4D3E]/25"
                />
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 bg-[#1B4D3E] hover:bg-[#153e32] disabled:opacity-60 text-white font-semibold text-sm rounded-xl transition-colors cursor-pointer"
              >
                <Sparkles className="w-4 h-4 text-amber-300" />
                {submitting
                  ? 'Submitting Payment...'
                  : `Submit Payment & Activate ${selectedPlan?.name || 'Plan'}`}
              </button>
            </form>

            <div className="pt-2 border-t border-zinc-200 flex items-start gap-2 text-[11px] text-zinc-500">
              <ShieldCheck className="w-4 h-4 text-[#1B4D3E] shrink-0 mt-0.5" />
              <span>
                Once verified by {saasPayeeName}, your <strong>{selectedPlan?.name}</strong> plan auto-starts immediately in real time (no page reload needed).
              </span>
            </div>
          </div>
        </div>

        {/* Recent Invoices Footer */}
        {tenantInvoices.length > 0 && (
          <div className="px-6 py-4 border-t border-zinc-200 bg-white">
            <div className="text-xs font-semibold text-zinc-700 mb-2 flex items-center gap-1.5">
              <CreditCard className="w-3.5 h-3.5 text-zinc-500" />
              Recent Subscription Payments ({tenantInvoices.length})
            </div>
            <div className="overflow-x-auto max-h-36 overflow-y-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-zinc-100 text-zinc-500">
                    <th className="py-1.5 pr-3">Invoice</th>
                    <th className="py-1.5 pr-3">Plan</th>
                    <th className="py-1.5 pr-3">UTR / Ref</th>
                    <th className="py-1.5 pr-3">Status</th>
                    <th className="py-1.5 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100">
                  {tenantInvoices.slice(0, 5).map((inv) => (
                    <tr key={inv.id}>
                      <td className="py-1.5 pr-3 font-mono font-semibold text-zinc-900">
                        {inv.invoiceNumber}
                      </td>
                      <td className="py-1.5 pr-3 text-zinc-700">
                        {inv.planName} ({inv.billingCycle})
                      </td>
                      <td className="py-1.5 pr-3 font-mono text-zinc-600">
                        {inv.utrNumber || inv.paymentRef || '—'}
                      </td>
                      <td className="py-1.5 pr-3">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded font-mono text-[10px] font-semibold ${
                            inv.status === 'PAID'
                              ? 'bg-emerald-50 text-emerald-800'
                              : inv.status === 'PENDING'
                                ? 'bg-amber-50 text-amber-800'
                                : 'bg-red-50 text-red-700'
                          }`}
                        >
                          {inv.status}
                        </span>
                      </td>
                      <td className="py-1.5 text-right font-mono font-semibold text-zinc-900">
                        {formatInr(inv.amountInr)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
