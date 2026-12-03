import React, { useEffect, useMemo, useState } from 'react';
import type { User } from 'firebase/auth';
import { collection, doc, onSnapshot, query, where } from 'firebase/firestore';
import QRCode from 'qrcode';
import {
  Activity,
  ArrowRight,
  Building2,
  CheckCircle2,
  CreditCard,
  Lock,
  PauseCircle,
  PlayCircle,
  Plus,
  QrCode,
  Receipt,
  Search,
  Server,
  Sparkles,
  X,
} from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase';
import {
  type AppEnvironment,
  type AuditLogDoc,
  type BillingCycle,
  type PlatformBillingDoc,
  type RestaurantDoc,
  type SubscriptionInvoiceDoc,
  type SubscriptionPlanDoc,
  type SubscriptionStatus,
  type TenantSubscriptionDoc,
  DEFAULT_RESTAURANT_ID,
  formatDateIST,
  formatDateTimeIST,
  formatInr,
  PLATFORM_NAME,
  SAAS_ADMIN_PAYEE_NAME,
  SAAS_ADMIN_UPI_ID,
} from '../types';
import {
  approveSubscriptionPaymentInvoice,
  DEFAULT_SUBSCRIPTION_PLANS,
  ensureDefaultSubscriptionPlans,
  parseApiJson,
  recordSubscriptionPayment,
  rejectSubscriptionPaymentInvoice,
  resolveApiUrl,
  updateTenantSubscription,
  upsertPlatformBilling,
  upsertSubscriptionPlan,
} from '../services/posService';
import { HotelOnboardingModal } from './HotelOnboardingModal';

interface SuperAdminConsoleProps {
  user: User;
  environment: AppEnvironment;
  restaurant: RestaurantDoc | null;
  activeRestaurantId: string;
  onSwitchTenant: (restaurantId: string) => void;
}

type AdminSection = 'HOTELS' | 'PLANS' | 'INVOICES' | 'HEALTH';

export const SuperAdminConsole: React.FC<SuperAdminConsoleProps> = ({
  user,
  environment,
  restaurant,
  activeRestaurantId,
  onSwitchTenant,
}) => {
  const [section, setSection] = useState<AdminSection>('HOTELS');
  const [searchQuery, setSearchQuery] = useState('');
  const [showOnboarding, setShowOnboarding] = useState(false);

  const [restaurants, setRestaurants] = useState<RestaurantDoc[]>([]);
  const [subscriptions, setSubscriptions] = useState<TenantSubscriptionDoc[]>([]);
  const [plans, setPlans] = useState<SubscriptionPlanDoc[]>([]);
  const [invoices, setInvoices] = useState<SubscriptionInvoiceDoc[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogDoc[]>([]);

  const [health, setHealth] = useState<{
    status: string;
    timestamp: string;
    timezone: string;
    firebaseProjectId: string | null;
    razorpay: { configured: boolean; mode: string };
    whatsapp: { configured: boolean };
    geminiConfigured: boolean;
  } | null>(null);

  const [paymentModalSub, setPaymentModalSub] = useState<TenantSubscriptionDoc | null>(null);
  const [payPlanId, setPayPlanId] = useState('plan-growth');
  const [payCycle, setPayCycle] = useState<BillingCycle>('MONTHLY');
  const [payAmount, setPayAmount] = useState(2499);
  const [payMethod, setPayMethod] = useState<'DIRECT_UPI' | 'RAZORPAY' | 'CASH' | 'MANUAL'>('DIRECT_UPI');
  const [payRef, setPayRef] = useState('');
  const [savingAction, setSavingAction] = useState(false);
  const [toastMsg, setToastMsg] = useState('');

  // Platform SaaS UPI QR collection settings (default: businesssoftsolutions@sbi)
  const [saasUpiId, setSaasUpiId] = useState(SAAS_ADMIN_UPI_ID);
  const [saasPayeeName, setSaasPayeeName] = useState(SAAS_ADMIN_PAYEE_NAME);
  const [saasQrDataUrl, setSaasQrDataUrl] = useState('');

  // Plan editor state
  const [editingPlan, setEditingPlan] = useState<SubscriptionPlanDoc | null>(null);

  useEffect(() => {
    void fetch(resolveApiUrl('/api/health'))
      .then((r) => parseApiJson<typeof health>(r, 'Health Check'))
      .then(setHealth)
      .catch(() => {});

    const unsubRests = onSnapshot(
      collection(db, 'restaurants'),
      (snap) => {
        setRestaurants(snap.docs.map((d) => ({ id: d.id, ...d.data() } as RestaurantDoc)));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'restaurants')
    );

    const unsubSubs = onSnapshot(
      collection(db, 'subscriptions'),
      (snap) => {
        setSubscriptions(snap.docs.map((d) => ({ id: d.id, ...d.data() } as TenantSubscriptionDoc)));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'subscriptions')
    );

    const unsubPlans = onSnapshot(
      collection(db, 'subscriptionPlans'),
      (snap) => {
        setPlans(snap.docs.map((d) => ({ id: d.id, ...d.data() } as SubscriptionPlanDoc)));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'subscriptionPlans')
    );

    const unsubInvoices = onSnapshot(
      collection(db, 'subscriptionInvoices'),
      (snap) => {
        const list = snap.docs
          .map((d) => ({ id: d.id, ...d.data() } as SubscriptionInvoiceDoc))
          .sort((a, b) => String(b.periodStart).localeCompare(String(a.periodStart)));
        setInvoices(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'subscriptionInvoices')
    );

    const unsubPlatformBilling = onSnapshot(
      doc(db, 'platformBilling', 'default'),
      (snap) => {
        if (snap.exists()) {
          const data = snap.data() as PlatformBillingDoc;
          if (data.saasUpiId) setSaasUpiId(data.saasUpiId);
          if (data.saasPayeeName) setSaasPayeeName(data.saasPayeeName);
        }
      },
      () => {}
    );

    return () => {
      unsubRests();
      unsubSubs();
      unsubPlans();
      unsubInvoices();
      unsubPlatformBilling();
    };
  }, []);

  useEffect(() => {
    const uri = `upi://pay?pa=${encodeURIComponent(saasUpiId.trim() || SAAS_ADMIN_UPI_ID)}&pn=${encodeURIComponent(saasPayeeName.trim() || SAAS_ADMIN_PAYEE_NAME)}&cu=INR`;
    QRCode.toDataURL(uri, { width: 200, margin: 2 })
      .then(setSaasQrDataUrl)
      .catch(() => setSaasQrDataUrl(''));
  }, [saasUpiId, saasPayeeName]);

  useEffect(() => {
    const targetRestId = activeRestaurantId || DEFAULT_RESTAURANT_ID;
    const unsubLogs = onSnapshot(
      query(collection(db, 'auditLogs'), where('restaurantId', '==', targetRestId)),
      (snap) => {
        const list = snap.docs
          .map((d) => ({ id: d.id, ...d.data() } as AuditLogDoc))
          .filter((l) => l.environment === environment)
          .slice(0, 50);
        setAuditLogs(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'auditLogs')
    );
    return () => unsubLogs();
  }, [activeRestaurantId, environment]);

  const effectivePlans = useMemo(() => {
    if (plans.length > 0) return plans;
    return DEFAULT_SUBSCRIPTION_PLANS.map((p) => ({
      id: p.planId,
      ...p,
      isActive: true,
      status: 'ACTIVE' as const,
      createdBy: 'system',
    }));
  }, [plans]);

  const subscriptionMap = useMemo(() => {
    const map = new Map<string, TenantSubscriptionDoc>();
    subscriptions.forEach((s) => map.set(s.restaurantId, s));
    return map;
  }, [subscriptions]);

  const filteredHotels = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return restaurants.filter((r) => {
      if (!q) return true;
      return (
        r.name.toLowerCase().includes(q) ||
        r.restaurantId.toLowerCase().includes(q) ||
        (r.ownerEmail || '').toLowerCase().includes(q)
      );
    });
  }, [restaurants, searchQuery]);

  const kpis = useMemo(() => {
    const totalHotels = restaurants.length;
    let activePaid = 0;
    let trials = 0;
    let suspended = 0;
    restaurants.forEach((r) => {
      const sub = subscriptionMap.get(r.restaurantId);
      const st = sub?.status || r.subscriptionStatus || 'ACTIVE';
      if (st === 'ACTIVE') activePaid += 1;
      else if (st === 'TRIAL') trials += 1;
      else if (st === 'SUSPENDED' || st === 'CANCELLED' || st === 'PAST_DUE') suspended += 1;
    });
    const totalRevenue = invoices
      .filter((i) => i.status === 'PAID')
      .reduce((sum, i) => sum + Number(i.amountInr || 0), 0);
    return { totalHotels, activePaid, trials, suspended, totalRevenue };
  }, [restaurants, subscriptionMap, invoices]);

  function openPaymentModal(rest: RestaurantDoc) {
    const sub = subscriptionMap.get(rest.restaurantId);
    const planId = sub?.planId || rest.planId || effectivePlans[0]?.planId || 'plan-growth';
    const cycle: BillingCycle = sub?.billingCycle || 'MONTHLY';
    const plan = effectivePlans.find((p) => p.planId === planId) || effectivePlans[0];
    setPayPlanId(plan.planId);
    setPayCycle(cycle);
    setPayAmount(cycle === 'ANNUAL' ? plan.annualPriceInr : plan.monthlyPriceInr);
    setPayMethod('DIRECT_UPI');
    setPayRef('');
    setPaymentModalSub(
      sub || {
        id: rest.restaurantId,
        restaurantId: rest.restaurantId,
        hotelName: rest.name,
        ownerEmail: rest.ownerEmail,
        ownerUid: rest.ownerUid,
        planId: plan.planId,
        planName: plan.name,
        code: plan.code,
        billingCycle: cycle,
        amountInr: cycle === 'ANNUAL' ? plan.annualPriceInr : plan.monthlyPriceInr,
        status: rest.subscriptionStatus || 'ACTIVE',
        startsAt: new Date().toISOString(),
        expiresAt: new Date().toISOString(),
        maxTables: plan.maxTables,
        maxStaff: plan.maxStaff,
        createdBy: user.uid,
      }
    );
  }

  async function handleConfirmSubscriptionPayment(e: React.FormEvent) {
    e.preventDefault();
    if (!paymentModalSub) return;
    const plan = effectivePlans.find((p) => p.planId === payPlanId) || effectivePlans[0];
    setSavingAction(true);
    try {
      const res = await recordSubscriptionPayment({
        restaurantId: paymentModalSub.restaurantId,
        hotelName: paymentModalSub.hotelName,
        plan,
        billingCycle: payCycle,
        amountInr: payAmount,
        paymentMethod: payMethod,
        paymentRef: payRef.trim() || 'MANUAL-CONFIRMED',
        actor: user,
      });
      setToastMsg(
        `Recorded ${res.invoiceNumber} for ${paymentModalSub.hotelName}. Active until ${formatDateIST(res.periodEnd)}.`
      );
      setPaymentModalSub(null);
    } catch (err) {
      setToastMsg(err instanceof Error ? err.message : 'Unable to record subscription payment.');
    } finally {
      setSavingAction(false);
    }
  }

  async function handleToggleStatus(rest: RestaurantDoc, targetStatus: SubscriptionStatus) {
    setSavingAction(true);
    try {
      await updateTenantSubscription({
        restaurantId: rest.restaurantId,
        status: targetStatus,
        actor: user,
      });
      setToastMsg(`Updated ${rest.name} subscription status to ${targetStatus}.`);
    } catch (err) {
      setToastMsg(err instanceof Error ? err.message : 'Unable to update subscription status.');
    } finally {
      setSavingAction(false);
    }
  }

  async function handleSavePlan(e: React.FormEvent) {
    e.preventDefault();
    if (!editingPlan) return;
    setSavingAction(true);
    try {
      await upsertSubscriptionPlan({
        planId: editingPlan.planId,
        code: editingPlan.code,
        name: editingPlan.name,
        description: editingPlan.description || '',
        monthlyPriceInr: Number(editingPlan.monthlyPriceInr),
        annualPriceInr: Number(editingPlan.annualPriceInr),
        maxTables: Number(editingPlan.maxTables),
        maxStaff: Number(editingPlan.maxStaff),
        features: editingPlan.features || [],
        isActive: editingPlan.isActive,
        actor: user,
      });
      setToastMsg(`Saved subscription plan "${editingPlan.name}".`);
      setEditingPlan(null);
    } catch (err) {
      setToastMsg(err instanceof Error ? err.message : 'Unable to save subscription plan.');
    } finally {
      setSavingAction(false);
    }
  }

  async function handleApprovePendingInvoice(inv: SubscriptionInvoiceDoc) {
    setSavingAction(true);
    try {
      const res = await approveSubscriptionPaymentInvoice({
        invoice: inv,
        plans: effectivePlans,
        actor: user,
      });
      setToastMsg(
        `Verified UTR ${inv.utrNumber || inv.paymentRef || ''} for ${inv.hotelName}. Selected ${inv.planName} plan activated until ${formatDateIST(res.periodEnd)}.`
      );
    } catch (err) {
      setToastMsg(err instanceof Error ? err.message : 'Unable to approve UPI payment.');
    } finally {
      setSavingAction(false);
    }
  }

  async function handleRejectPendingInvoice(inv: SubscriptionInvoiceDoc) {
    setSavingAction(true);
    try {
      await rejectSubscriptionPaymentInvoice({ invoice: inv, actor: user });
      setToastMsg(`Declined pending UPI submission ${inv.invoiceNumber}.`);
    } catch (err) {
      setToastMsg(err instanceof Error ? err.message : 'Unable to reject pending submission.');
    } finally {
      setSavingAction(false);
    }
  }

  async function handleSavePlatformBilling(e: React.FormEvent) {
    e.preventDefault();
    setSavingAction(true);
    try {
      await upsertPlatformBilling({
        saasUpiId,
        saasPayeeName,
        supportEmail: user.email || '',
        actor: user,
      });
      setToastMsg(`Saved SaaS UPI collection ID: ${saasUpiId.trim()}`);
    } catch (err) {
      setToastMsg(err instanceof Error ? err.message : 'Unable to save SaaS UPI settings.');
    } finally {
      setSavingAction(false);
    }
  }

  const pendingUpiInvoices = useMemo(
    () => invoices.filter((i) => i.status === 'PENDING'),
    [invoices]
  );

  const statusBadge = (status?: SubscriptionStatus) => {
    switch (status) {
      case 'ACTIVE':
        return 'bg-emerald-50 text-emerald-800 border-emerald-200';
      case 'TRIAL':
        return 'bg-sky-50 text-sky-800 border-sky-200';
      case 'PAST_DUE':
        return 'bg-amber-50 text-amber-800 border-amber-200';
      case 'SUSPENDED':
      case 'CANCELLED':
        return 'bg-red-50 text-red-700 border-red-200';
      default:
        return 'bg-zinc-100 text-zinc-700 border-zinc-200';
    }
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-zinc-900">
            {PLATFORM_NAME} — SaaS Platform &amp; Subscriptions
          </h1>
          <p className="text-sm text-zinc-500">
            Onboard subscriber hotels, manage subscription plans &amp; renewals, and monitor platform health
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => void ensureDefaultSubscriptionPlans(user)}
            className="px-3.5 py-2 text-xs font-medium text-zinc-700 bg-white border border-zinc-200 rounded-xl hover:bg-zinc-50 cursor-pointer"
          >
            Sync Default Plans
          </button>
          <button
            type="button"
            onClick={() => setShowOnboarding(true)}
            className="inline-flex items-center gap-2 px-4 py-2.5 bg-[#1B4D3E] hover:bg-[#153e32] text-white text-sm font-semibold rounded-xl cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            Onboard New Hotel
          </button>
        </div>
      </div>

      {toastMsg && (
        <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 flex items-center justify-between gap-2">
          <span>{toastMsg}</span>
          <button type="button" onClick={() => setToastMsg('')} className="text-emerald-700 font-semibold cursor-pointer">
            Dismiss
          </button>
        </div>
      )}

      {/* SaaS KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
        <div className="bg-white border border-zinc-200 rounded-xl p-4">
          <p className="text-xs text-zinc-500">Total Subscribed Hotels</p>
          <p className="font-display text-2xl font-bold text-zinc-900 mt-1">{kpis.totalHotels}</p>
        </div>
        <div className="bg-white border border-zinc-200 rounded-xl p-4">
          <p className="text-xs text-zinc-500">Active Paid</p>
          <p className="font-display text-2xl font-bold text-emerald-700 mt-1">{kpis.activePaid}</p>
        </div>
        <div className="bg-white border border-zinc-200 rounded-xl p-4">
          <p className="text-xs text-zinc-500">14-Day Trials</p>
          <p className="font-display text-2xl font-bold text-sky-700 mt-1">{kpis.trials}</p>
        </div>
        <div className="bg-white border border-zinc-200 rounded-xl p-4">
          <p className="text-xs text-zinc-500">Suspended / Past Due</p>
          <p className="font-display text-2xl font-bold text-red-600 mt-1">{kpis.suspended}</p>
        </div>
        <div className="bg-white border border-zinc-200 rounded-xl p-4 col-span-2 lg:col-span-1">
          <p className="text-xs text-zinc-500">Subscription Revenue</p>
          <p className="font-display text-2xl font-bold text-zinc-900 mt-1 font-mono">
            {formatInr(kpis.totalRevenue)}
          </p>
        </div>
      </div>

      {/* Pending UPI Payment Verifications Alert */}
      {pendingUpiInvoices.length > 0 && (
        <div className="bg-amber-50 border border-amber-300 rounded-xl p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <QrCode className="w-5 h-5 text-amber-800" />
              <div>
                <h2 className="font-display text-base font-bold text-zinc-900">
                  Pending Hotel UPI Payments on {saasUpiId} ({pendingUpiInvoices.length})
                </h2>
                <p className="text-xs text-amber-900">
                  Verify the UTR reference in your SBI / UPI app and click Approve to auto-start the hotel&apos;s selected plan immediately.
                </p>
              </div>
            </div>
          </div>
          <div className="space-y-2">
            {pendingUpiInvoices.map((inv) => (
              <div
                key={inv.id}
                className="bg-white border border-amber-200 rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs"
              >
                <div>
                  <div className="font-semibold text-zinc-900 text-sm">
                    {inv.hotelName} ·{' '}
                    <span className="font-mono text-[#1B4D3E]">{formatInr(inv.amountInr)}</span>
                  </div>
                  <div className="text-zinc-600 mt-0.5">
                    Selected Plan: <strong>{inv.planName} ({inv.billingCycle})</strong> · UTR:{' '}
                    <span className="font-mono font-bold text-zinc-900">
                      {inv.utrNumber || inv.paymentRef || '—'}
                    </span>{' '}
                    · Invoice: <span className="font-mono">{inv.invoiceNumber}</span>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={savingAction}
                    onClick={() => void handleApprovePendingInvoice(inv)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#1B4D3E] hover:bg-[#153e32] text-white font-semibold rounded-lg cursor-pointer"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    Verify UTR &amp; Auto-Start Plan
                  </button>
                  <button
                    type="button"
                    disabled={savingAction}
                    onClick={() => void handleRejectPendingInvoice(inv)}
                    className="px-3 py-2 border border-red-200 text-red-700 hover:bg-red-50 font-medium rounded-lg cursor-pointer"
                  >
                    Decline
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Sub-navigation */}
      <div className="flex flex-wrap items-center gap-2 border-b border-zinc-200 pb-3">
        {(
          [
            { id: 'HOTELS', label: `Hotels & Subscriptions (${restaurants.length})`, icon: Building2 },
            { id: 'PLANS', label: `Subscription Plans (${effectivePlans.length})`, icon: Sparkles },
            { id: 'INVOICES', label: `Billing Ledger (${invoices.length})`, icon: Receipt },
            { id: 'HEALTH', label: 'System Health & Audit', icon: Server },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = section === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSection(tab.id)}
              className={`inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
                active
                  ? 'bg-zinc-900 text-white'
                  : 'bg-white border border-zinc-200 text-zinc-700 hover:bg-zinc-50'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* SECTION 1: HOTELS & SUBSCRIPTIONS */}
      {section === 'HOTELS' && (
        <div className="bg-white border border-zinc-200 rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-display text-base font-semibold text-zinc-900">
              Subscriber Hotels Directory
            </h2>
            <div className="relative w-full sm:w-72">
              <Search className="w-4 h-4 text-zinc-400 absolute left-3 top-2.5" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search hotel name, ID, owner..."
                className="w-full pl-9 pr-3 py-1.5 text-xs border border-zinc-300 rounded-lg"
              />
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-zinc-200 text-zinc-500">
                  <th className="py-2.5 pr-3">Hotel &amp; Tenant ID</th>
                  <th className="py-2.5 pr-3">Owner</th>
                  <th className="py-2.5 pr-3">Plan</th>
                  <th className="py-2.5 pr-3">Status</th>
                  <th className="py-2.5 pr-3">Valid Until</th>
                  <th className="py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100">
                {filteredHotels.map((rest) => {
                  const sub = subscriptionMap.get(rest.restaurantId);
                  const status: SubscriptionStatus =
                    sub?.status || rest.subscriptionStatus || 'ACTIVE';
                  const isCurrent = rest.restaurantId === activeRestaurantId;
                  return (
                    <tr key={rest.restaurantId} className={isCurrent ? 'bg-emerald-50/40' : ''}>
                      <td className="py-3 pr-3">
                        <div className="font-semibold text-zinc-900 flex items-center gap-1.5">
                          {rest.name}
                          {isCurrent && (
                            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800">
                              ACTIVE WORKSPACE
                            </span>
                          )}
                        </div>
                        <div className="font-mono text-[11px] text-zinc-500">
                          {rest.restaurantId} · {rest.hotelType || 'Hotel & Restaurant'}
                        </div>
                      </td>
                      <td className="py-3 pr-3">
                        <div className="text-zinc-800">{rest.ownerEmail || '—'}</div>
                        <div className="text-[11px] text-zinc-500">
                          Support: {rest.supportAccessGranted ? 'Authorized' : 'Restricted'}
                        </div>
                      </td>
                      <td className="py-3 pr-3">
                        <div className="font-medium text-zinc-900">
                          {sub?.planName || rest.planId || 'Enterprise'}
                        </div>
                        <div className="text-[11px] text-zinc-500">
                          {sub ? `${sub.maxTables} tables · ${sub.billingCycle}` : 'Legacy Plan'}
                        </div>
                      </td>
                      <td className="py-3 pr-3">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded-md border font-mono text-[11px] font-semibold ${statusBadge(
                            status
                          )}`}
                        >
                          {status}
                        </span>
                      </td>
                      <td className="py-3 pr-3 font-mono text-zinc-600">
                        {sub?.expiresAt ? formatDateIST(sub.expiresAt) : 'Founding'}
                      </td>
                      <td className="py-3 text-right">
                        <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => onSwitchTenant(rest.restaurantId)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-zinc-900 text-white font-medium hover:bg-zinc-800 cursor-pointer"
                          >
                            Open
                            <ArrowRight className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => openPaymentModal(rest)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200 font-medium hover:bg-emerald-100 cursor-pointer"
                          >
                            <CreditCard className="w-3 h-3" />
                            Renew / Pay
                          </button>
                          {sub &&
                            (status === 'SUSPENDED' || status === 'CANCELLED' ? (
                              <button
                                type="button"
                                disabled={savingAction}
                                onClick={() => void handleToggleStatus(rest, 'ACTIVE')}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-zinc-200 text-zinc-700 hover:bg-zinc-50 cursor-pointer"
                              >
                                <PlayCircle className="w-3 h-3 text-emerald-700" />
                                Activate
                              </button>
                            ) : (
                              rest.restaurantId !== DEFAULT_RESTAURANT_ID && (
                                <button
                                  type="button"
                                  disabled={savingAction}
                                  onClick={() => void handleToggleStatus(rest, 'SUSPENDED')}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-red-200 text-red-700 hover:bg-red-50 cursor-pointer"
                                >
                                  <PauseCircle className="w-3 h-3" />
                                  Suspend
                                </button>
                              )
                            ))}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SECTION 2: SUBSCRIPTION PLANS & SAAS UPI COLLECTION */}
      {section === 'PLANS' && (
        <div className="space-y-6">
          <form
            onSubmit={handleSavePlatformBilling}
            className="bg-white border border-zinc-200 rounded-xl p-5 flex flex-col md:flex-row items-center gap-6"
          >
            <div className="w-28 h-28 rounded-xl border border-zinc-200 bg-white flex items-center justify-center shrink-0 overflow-hidden">
              {saasQrDataUrl ? (
                <img src={saasQrDataUrl} alt={`SaaS UPI QR ${saasUpiId}`} className="w-full h-full object-contain" />
              ) : (
                <QrCode className="w-8 h-8 text-zinc-300" />
              )}
            </div>
            <div className="flex-1 w-full space-y-3">
              <div>
                <h3 className="font-display text-base font-bold text-zinc-900">
                  SaaS Admin Subscription Collection UPI QR
                </h3>
                <p className="text-xs text-zinc-500">
                  Shown automatically to all hotel owners when their 14-day trial is expiring or when renewing a plan.
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs items-end">
                <div>
                  <label className="block font-medium text-zinc-700 mb-1">SaaS UPI ID</label>
                  <input
                    type="text"
                    required
                    value={saasUpiId}
                    onChange={(e) => setSaasUpiId(e.target.value)}
                    className="w-full px-3 py-2 border border-zinc-300 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium text-zinc-700 mb-1">Payee Display Name</label>
                  <input
                    type="text"
                    required
                    value={saasPayeeName}
                    onChange={(e) => setSaasPayeeName(e.target.value)}
                    className="w-full px-3 py-2 border border-zinc-300 rounded-lg"
                  />
                </div>
                <div>
                  <button
                    type="submit"
                    disabled={savingAction}
                    className="w-full px-4 py-2 bg-[#1B4D3E] hover:bg-[#153e32] text-white font-semibold rounded-lg cursor-pointer"
                  >
                    Save SaaS UPI Config
                  </button>
                </div>
              </div>
            </div>
          </form>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
            {effectivePlans.map((plan) => (
              <div
                key={plan.planId}
                className="bg-white border border-zinc-200 rounded-xl p-5 flex flex-col justify-between space-y-4"
              >
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-[11px] font-semibold px-2 py-0.5 rounded bg-zinc-100 text-zinc-700">
                      {plan.code}
                    </span>
                    <span className="text-[11px] font-semibold text-emerald-700">
                      {plan.isActive ? 'ACTIVE' : 'INACTIVE'}
                    </span>
                  </div>
                  <h3 className="font-display text-lg font-bold text-zinc-900">{plan.name}</h3>
                  <p className="text-xs text-zinc-500">{plan.description}</p>
                  <div className="pt-2 flex items-baseline gap-3">
                    <span className="font-mono text-2xl font-bold text-zinc-900">
                      {formatInr(plan.monthlyPriceInr)}
                      <span className="text-xs font-normal text-zinc-500">/mo</span>
                    </span>
                    <span className="font-mono text-xs text-zinc-500">
                      or {formatInr(plan.annualPriceInr)}/yr
                    </span>
                  </div>
                  <div className="text-xs font-medium text-zinc-700 pt-1">
                    Limits: {plan.maxTables} Tables · {plan.maxStaff} Staff
                  </div>
                  <ul className="space-y-1.5 pt-2 border-t border-zinc-100 text-xs text-zinc-600">
                    {(plan.features || []).map((f, idx) => (
                      <li key={idx} className="flex items-center gap-1.5">
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                        <span>{f}</span>
                      </li>
                    ))}
                  </ul>
                </div>
                <button
                  type="button"
                  onClick={() => setEditingPlan(plan)}
                  className="w-full py-2 text-xs font-semibold text-zinc-800 border border-zinc-300 rounded-lg hover:bg-zinc-50 cursor-pointer"
                >
                  Edit Pricing &amp; Limits
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* SECTION 3: SUBSCRIPTION INVOICES */}
      {section === 'INVOICES' && (
        <div className="bg-white border border-zinc-200 rounded-xl p-5">
          <h2 className="font-display text-base font-semibold text-zinc-900 mb-4">
            SaaS Subscription Payment Ledger
          </h2>
          {invoices.length === 0 ? (
            <p className="text-xs text-zinc-500 py-6 text-center">
              No subscription payments recorded yet. Click &quot;Renew / Pay&quot; on any hotel to record a subscription invoice.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-zinc-200 text-zinc-500">
                    <th className="py-2 pr-3">Invoice #</th>
                    <th className="py-2 pr-3">Hotel</th>
                    <th className="py-2 pr-3">Plan / Cycle</th>
                    <th className="py-2 pr-3">Method / UTR</th>
                    <th className="py-2 pr-3">Period</th>
                    <th className="py-2 pr-3">Status</th>
                    <th className="py-2 text-right">Amount / Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100">
                  {invoices.map((inv) => (
                    <tr key={inv.id}>
                      <td className="py-2.5 pr-3 font-mono font-semibold text-zinc-900">
                        {inv.invoiceNumber}
                      </td>
                      <td className="py-2.5 pr-3 text-zinc-800">{inv.hotelName}</td>
                      <td className="py-2.5 pr-3">
                        {inv.planName} ({inv.billingCycle})
                      </td>
                      <td className="py-2.5 pr-3 font-mono text-zinc-600">
                        {inv.paymentMethod} {inv.utrNumber || inv.paymentRef ? `· ${inv.utrNumber || inv.paymentRef}` : ''}
                      </td>
                      <td className="py-2.5 pr-3 font-mono text-zinc-500">
                        {formatDateIST(inv.periodStart)} → {formatDateIST(inv.periodEnd)}
                      </td>
                      <td className="py-2.5 pr-3">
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
                      <td className="py-2.5 text-right font-mono font-bold text-zinc-900">
                        <div className="inline-flex items-center gap-2">
                          <span>{formatInr(inv.amountInr)}</span>
                          {inv.status === 'PENDING' && (
                            <button
                              type="button"
                              disabled={savingAction}
                              onClick={() => void handleApprovePendingInvoice(inv)}
                              className="px-2 py-1 bg-[#1B4D3E] text-white text-[11px] font-sans font-semibold rounded cursor-pointer"
                            >
                              Verify &amp; Start
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* SECTION 4: HEALTH & AUDIT */}
      {section === 'HEALTH' && (
        <div className="space-y-6">
          <div className="bg-zinc-900 text-white rounded-xl p-5 flex items-start gap-3">
            <Lock className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
            <div className="text-xs leading-relaxed">
              <p className="font-semibold text-sm">Multi-Tenant Data Isolation Policy Enforced</p>
              <p className="text-zinc-300 mt-1">
                Each subscriber hotel operates in an isolated tenant partition. Support access for active workspace{' '}
                <strong className="text-white">{restaurant?.name || activeRestaurantId}</strong>:{' '}
                <strong className="text-amber-300">
                  {restaurant?.supportAccessGranted ? 'AUTHORIZED' : 'RESTRICTED'}
                </strong>
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="bg-white border border-zinc-200 rounded-xl p-5">
              <p className="text-xs text-zinc-500 flex items-center gap-1.5">
                <Activity className="w-3.5 h-3.5 text-emerald-700" />
                Application Server Health
              </p>
              <p className="font-display text-lg font-bold text-zinc-900 mt-1">
                {health?.status === 'healthy' ? 'Operational' : 'Checking...'}
              </p>
              <p className="font-mono text-xs text-zinc-500 mt-1">
                Project: {health?.firebaseProjectId || '—'} · TZ: {health?.timezone || 'Asia/Kolkata'}
              </p>
            </div>

            <div className="bg-white border border-zinc-200 rounded-xl p-5">
              <p className="text-xs text-zinc-500 flex items-center gap-1.5">
                <Server className="w-3.5 h-3.5 text-sky-700" />
                Gateway Integrations
              </p>
              <p className="text-xs text-zinc-800 mt-2">
                Razorpay: <strong>{health?.razorpay.configured ? health.razorpay.mode : 'Sandbox Test'}</strong>
              </p>
              <p className="text-xs text-zinc-800 mt-1">
                WhatsApp Cloud API: <strong>{health?.whatsapp.configured ? 'Connected' : 'Simulated Test'}</strong>
              </p>
            </div>

            <div className="bg-white border border-zinc-200 rounded-xl p-5">
              <p className="text-xs text-zinc-500">Selected Hotel Workspace</p>
              <p className="font-display text-lg font-bold text-zinc-900 mt-1">
                {restaurant?.name || activeRestaurantId}
              </p>
              <p className="font-mono text-xs text-zinc-500 mt-1">
                Mode: {restaurant?.environment || environment} · Currency: INR
              </p>
            </div>
          </div>

          <div className="bg-white border border-zinc-200 rounded-xl p-6">
            <h2 className="font-display text-base font-semibold text-zinc-900 mb-4">
              Audit Trail — {restaurant?.name || activeRestaurantId} ({auditLogs.length})
            </h2>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-zinc-200 text-zinc-500">
                    <th className="py-2 pr-3">Time (IST)</th>
                    <th className="py-2 pr-3">Actor</th>
                    <th className="py-2 pr-3">Action</th>
                    <th className="py-2">Summary</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100">
                  {auditLogs.map((log) => (
                    <tr key={log.id}>
                      <td className="py-2.5 pr-3 font-mono text-zinc-500 whitespace-nowrap">
                        {formatDateTimeIST(log.createdAt)}
                      </td>
                      <td className="py-2.5 pr-3">
                        <span className="text-zinc-900">{log.actorEmail || log.actorUid}</span>
                        <span className="ml-1.5 font-mono text-[11px] text-zinc-500">({log.actorRole})</span>
                      </td>
                      <td className="py-2.5 pr-3 font-mono font-semibold text-zinc-800">{log.action}</td>
                      <td className="py-2.5 text-zinc-600">{log.summary}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ONBOARDING MODAL */}
      {showOnboarding && (
        <HotelOnboardingModal
          user={user}
          plans={effectivePlans}
          isSuperAdminMode={true}
          onClose={() => setShowOnboarding(false)}
          onSuccess={({ restaurantId, hotelName }) => {
            setShowOnboarding(false);
            setToastMsg(`Onboarded "${hotelName}" (${restaurantId}) and switched workspace.`);
            onSwitchTenant(restaurantId);
          }}
        />
      )}

      {/* RECORD SUBSCRIPTION PAYMENT MODAL */}
      {paymentModalSub && (
        <div className="fixed inset-0 z-50 bg-zinc-950/60 flex items-center justify-center p-4">
          <div className="bg-white border border-zinc-200 rounded-2xl max-w-md w-full p-6 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-display text-base font-bold text-zinc-900">
                  Renew / Record Payment
                </h3>
                <p className="text-xs text-zinc-500">{paymentModalSub.hotelName}</p>
              </div>
              <button
                type="button"
                onClick={() => setPaymentModalSub(null)}
                className="p-1 rounded-lg text-zinc-500 hover:bg-zinc-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleConfirmSubscriptionPayment} className="space-y-3 text-xs">
              <div>
                <label className="block font-medium text-zinc-700 mb-1">Subscription Plan</label>
                <select
                  value={payPlanId}
                  onChange={(e) => {
                    const nextPlan = effectivePlans.find((p) => p.planId === e.target.value);
                    setPayPlanId(e.target.value);
                    if (nextPlan) {
                      setPayAmount(
                        payCycle === 'ANNUAL' ? nextPlan.annualPriceInr : nextPlan.monthlyPriceInr
                      );
                    }
                  }}
                  className="w-full px-3 py-2 border border-zinc-300 rounded-lg bg-white"
                >
                  {effectivePlans.map((p) => (
                    <option key={p.planId} value={p.planId}>
                      {p.name} ({p.maxTables} tables)
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-zinc-700 mb-1">Billing Cycle</label>
                  <select
                    value={payCycle}
                    onChange={(e) => {
                      const c = e.target.value as BillingCycle;
                      const p = effectivePlans.find((pl) => pl.planId === payPlanId);
                      setPayCycle(c);
                      if (p) setPayAmount(c === 'ANNUAL' ? p.annualPriceInr : p.monthlyPriceInr);
                    }}
                    className="w-full px-3 py-2 border border-zinc-300 rounded-lg bg-white"
                  >
                    <option value="MONTHLY">Monthly (30 days)</option>
                    <option value="ANNUAL">Annual (365 days)</option>
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-zinc-700 mb-1">Amount (INR)</label>
                  <input
                    type="number"
                    min={0}
                    required
                    value={payAmount}
                    onChange={(e) => setPayAmount(Number(e.target.value || 0))}
                    className="w-full px-3 py-2 border border-zinc-300 rounded-lg font-mono"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-zinc-700 mb-1">Payment Method</label>
                  <select
                    value={payMethod}
                    onChange={(e) =>
                      setPayMethod(e.target.value as 'DIRECT_UPI' | 'RAZORPAY' | 'CASH' | 'MANUAL')
                    }
                    className="w-full px-3 py-2 border border-zinc-300 rounded-lg bg-white"
                  >
                    <option value="DIRECT_UPI">Direct UPI</option>
                    <option value="RAZORPAY">Razorpay</option>
                    <option value="CASH">Cash</option>
                    <option value="MANUAL">Manual / NEFT</option>
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-zinc-700 mb-1">UTR / Payment Ref</label>
                  <input
                    type="text"
                    value={payRef}
                    onChange={(e) => setPayRef(e.target.value)}
                    placeholder="UTR123456"
                    className="w-full px-3 py-2 border border-zinc-300 rounded-lg font-mono"
                  />
                </div>
              </div>
              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setPaymentModalSub(null)}
                  className="px-3.5 py-2 border border-zinc-300 rounded-lg text-zinc-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingAction}
                  className="px-4 py-2 bg-[#1B4D3E] text-white font-semibold rounded-lg cursor-pointer"
                >
                  {savingAction ? 'Recording...' : 'Confirm & Activate'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* EDIT SUBSCRIPTION PLAN MODAL */}
      {editingPlan && (
        <div className="fixed inset-0 z-50 bg-zinc-950/60 flex items-center justify-center p-4">
          <div className="bg-white border border-zinc-200 rounded-2xl max-w-md w-full p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-zinc-900">
                Edit Plan: {editingPlan.name}
              </h3>
              <button
                type="button"
                onClick={() => setEditingPlan(null)}
                className="p-1 rounded-lg text-zinc-500 hover:bg-zinc-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSavePlan} className="space-y-3 text-xs">
              <div>
                <label className="block font-medium text-zinc-700 mb-1">Plan Display Name</label>
                <input
                  type="text"
                  required
                  value={editingPlan.name}
                  onChange={(e) => setEditingPlan({ ...editingPlan, name: e.target.value })}
                  className="w-full px-3 py-2 border border-zinc-300 rounded-lg"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-zinc-700 mb-1">Monthly (INR)</label>
                  <input
                    type="number"
                    min={0}
                    required
                    value={editingPlan.monthlyPriceInr}
                    onChange={(e) =>
                      setEditingPlan({ ...editingPlan, monthlyPriceInr: Number(e.target.value || 0) })
                    }
                    className="w-full px-3 py-2 border border-zinc-300 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium text-zinc-700 mb-1">Annual (INR)</label>
                  <input
                    type="number"
                    min={0}
                    required
                    value={editingPlan.annualPriceInr}
                    onChange={(e) =>
                      setEditingPlan({ ...editingPlan, annualPriceInr: Number(e.target.value || 0) })
                    }
                    className="w-full px-3 py-2 border border-zinc-300 rounded-lg font-mono"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-zinc-700 mb-1">Max Tables</label>
                  <input
                    type="number"
                    min={1}
                    max={500}
                    required
                    value={editingPlan.maxTables}
                    onChange={(e) =>
                      setEditingPlan({ ...editingPlan, maxTables: Number(e.target.value || 1) })
                    }
                    className="w-full px-3 py-2 border border-zinc-300 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium text-zinc-700 mb-1">Max Staff</label>
                  <input
                    type="number"
                    min={1}
                    max={500}
                    required
                    value={editingPlan.maxStaff}
                    onChange={(e) =>
                      setEditingPlan({ ...editingPlan, maxStaff: Number(e.target.value || 1) })
                    }
                    className="w-full px-3 py-2 border border-zinc-300 rounded-lg font-mono"
                  />
                </div>
              </div>
              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditingPlan(null)}
                  className="px-3.5 py-2 border border-zinc-300 rounded-lg text-zinc-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingAction}
                  className="px-4 py-2 bg-zinc-900 text-white font-semibold rounded-lg cursor-pointer"
                >
                  {savingAction ? 'Saving...' : 'Save Plan'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
