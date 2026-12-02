import React, { useMemo, useState } from 'react';
import type { User } from 'firebase/auth';
import { Building2, Check, Sparkles, X } from 'lucide-react';
import {
  type BillingCycle,
  type SubscriptionPlanDoc,
  type SubscriptionStatus,
  formatInr,
  PLATFORM_NAME,
} from '../types';
import { createHotelTenant, DEFAULT_SUBSCRIPTION_PLANS } from '../services/posService';

interface HotelOnboardingModalProps {
  user: User;
  plans?: SubscriptionPlanDoc[];
  isSuperAdminMode?: boolean;
  onClose: () => void;
  onSuccess: (result: { restaurantId: string; branchId: string; hotelName: string }) => void;
}

export const HotelOnboardingModal: React.FC<HotelOnboardingModalProps> = ({
  user,
  plans = [],
  isSuperAdminMode = false,
  onClose,
  onSuccess,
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

  const [hotelName, setHotelName] = useState('');
  const [hotelType, setHotelType] = useState('Hotel & Restaurant');
  const [branchName, setBranchName] = useState('Main Branch');
  const [address, setAddress] = useState('');
  const [phone, setPhone] = useState('');
  const [gstin, setGstin] = useState('');
  const [tagline, setTagline] = useState('');
  const [website, setWebsite] = useState('');
  const [ownerEmail, setOwnerEmail] = useState(isSuperAdminMode ? '' : user.email || '');

  const [selectedPlanId, setSelectedPlanId] = useState(
    effectivePlans.find((p) => p.code === 'GROWTH')?.planId || effectivePlans[0]?.planId || 'plan-growth'
  );
  const [billingCycle, setBillingCycle] = useState<BillingCycle>('MONTHLY');
  const [initialTablesCount, setInitialTablesCount] = useState(8);
  const [initialStatus, setInitialStatus] = useState<SubscriptionStatus>('TRIAL');
  const [paymentMethod, setPaymentMethod] = useState<'DIRECT_UPI' | 'RAZORPAY' | 'CASH' | 'MANUAL'>('DIRECT_UPI');
  const [paymentRef, setPaymentRef] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const selectedPlan =
    effectivePlans.find((p) => p.planId === selectedPlanId) || effectivePlans[0];

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!hotelName.trim() || hotelName.trim().length < 2) {
      setError('Please enter your hotel or restaurant name.');
      return;
    }
    if (!address.trim() || address.trim().length < 5) {
      setError('Please enter a valid street address / city.');
      return;
    }
    if (!selectedPlan) {
      setError('Please select a subscription plan.');
      return;
    }

    setSubmitting(true);
    setError('');
    try {
      const res = await createHotelTenant({
        actor: user,
        hotelName: hotelName.trim(),
        hotelType: hotelType.trim(),
        branchName: branchName.trim() || 'Main Branch',
        address: address.trim(),
        phone: phone.trim(),
        gstin: gstin.trim(),
        tagline: tagline.trim(),
        website: website.trim(),
        ownerEmail: ownerEmail.trim() || user.email || '',
        plan: selectedPlan,
        billingCycle,
        initialTablesCount,
        initialStatus: isSuperAdminMode ? initialStatus : 'TRIAL',
        paymentMethod,
        paymentRef: paymentRef.trim(),
        isSuperAdminOnboarding: isSuperAdminMode,
      });
      onSuccess({
        restaurantId: res.restaurantId,
        branchId: res.branchId,
        hotelName: hotelName.trim(),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to launch hotel tenant.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-zinc-950/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white border border-zinc-200 rounded-2xl max-w-3xl w-full shadow-2xl overflow-hidden my-8">
        <div className="px-6 py-4 border-b border-zinc-200 flex items-center justify-between bg-zinc-50">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[#1B4D3E] text-white flex items-center justify-center">
              <Building2 className="w-4 h-4" />
            </div>
            <div>
              <h2 className="font-display text-lg font-bold text-zinc-900">
                {isSuperAdminMode
                  ? `Onboard Client Hotel on ${PLATFORM_NAME}`
                  : `Launch Your Hotel on ${PLATFORM_NAME}`}
              </h2>
              <p className="text-xs text-zinc-500">
                {isSuperAdminMode
                  ? 'Provision an isolated multi-tenant workspace, subscription, and QR tables'
                  : 'Start a 14-day free trial with instant QR menus, KDS, and GST billing'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-zinc-500 hover:bg-zinc-200 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-5 max-h-[82vh] overflow-y-auto">
          {error && (
            <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
              {error}
            </div>
          )}

          {/* Plan Selection */}
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
              <label className="text-xs font-semibold uppercase tracking-wider text-zinc-600">
                1. Choose Subscription Plan
              </label>
              <div className="inline-flex rounded-lg border border-zinc-200 p-0.5 bg-zinc-50 text-xs">
                <button
                  type="button"
                  onClick={() => setBillingCycle('MONTHLY')}
                  className={`px-2.5 py-1 rounded-md font-medium cursor-pointer ${
                    billingCycle === 'MONTHLY'
                      ? 'bg-zinc-900 text-white'
                      : 'text-zinc-600 hover:text-zinc-900'
                  }`}
                >
                  Monthly
                </button>
                <button
                  type="button"
                  onClick={() => setBillingCycle('ANNUAL')}
                  className={`px-2.5 py-1 rounded-md font-medium cursor-pointer ${
                    billingCycle === 'ANNUAL'
                      ? 'bg-zinc-900 text-white'
                      : 'text-zinc-600 hover:text-zinc-900'
                  }`}
                >
                  Annual (Save 2 mo)
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {effectivePlans.map((plan) => {
                const isSelected = plan.planId === selectedPlan?.planId;
                const price =
                  billingCycle === 'ANNUAL' ? plan.annualPriceInr : plan.monthlyPriceInr;
                return (
                  <button
                    key={plan.planId}
                    type="button"
                    onClick={() => {
                      setSelectedPlanId(plan.planId);
                      setInitialTablesCount((prev) => Math.min(prev, plan.maxTables));
                    }}
                    className={`text-left p-3.5 rounded-xl border transition-all cursor-pointer ${
                      isSelected
                        ? 'border-[#1B4D3E] bg-emerald-50/60 ring-1 ring-[#1B4D3E]'
                        : 'border-zinc-200 hover:border-zinc-300 bg-white'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-semibold text-sm text-zinc-900">{plan.name}</span>
                      {isSelected && <Check className="w-4 h-4 text-[#1B4D3E]" />}
                    </div>
                    <div className="mt-1.5 font-mono text-base font-bold text-zinc-900">
                      {formatInr(price)}
                      <span className="text-[11px] font-normal text-zinc-500">
                        /{billingCycle === 'ANNUAL' ? 'yr' : 'mo'}
                      </span>
                    </div>
                    <div className="text-[11px] text-zinc-600 mt-1">
                      Up to {plan.maxTables} tables · {plan.maxStaff} staff
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Hotel Details */}
          <div className="space-y-3">
            <div className="text-xs font-semibold uppercase tracking-wider text-zinc-600">
              2. Hotel &amp; Branch Profile
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1">
                  Hotel / Restaurant Name *
                </label>
                <input
                  type="text"
                  required
                  value={hotelName}
                  onChange={(e) => setHotelName(e.target.value)}
                  placeholder="e.g. Hotel Royal Palace"
                  className="w-full px-3 py-2 text-sm border border-zinc-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-zinc-900"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1">
                  Property Type
                </label>
                <select
                  value={hotelType}
                  onChange={(e) => setHotelType(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-zinc-300 rounded-lg bg-white"
                >
                  <option value="Hotel & Restaurant">Hotel &amp; Restaurant</option>
                  <option value="Pure Veg Restaurant">Pure Veg Restaurant</option>
                  <option value="Resort & Fine Dining">Resort &amp; Fine Dining</option>
                  <option value="Cafe & Bistro">Cafe &amp; Bistro</option>
                  <option value="Banquet & Lodging">Banquet &amp; Lodging</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1">
                  Branch / City Label *
                </label>
                <input
                  type="text"
                  required
                  value={branchName}
                  onChange={(e) => setBranchName(e.target.value)}
                  placeholder="e.g. MG Road, Pune"
                  className="w-full px-3 py-2 text-sm border border-zinc-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1">
                  Contact Phone
                </label>
                <input
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="+91 98XXXXXXXX"
                  className="w-full px-3 py-2 text-sm border border-zinc-300 rounded-lg"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-zinc-700 mb-1">
                  Full Address *
                </label>
                <input
                  type="text"
                  required
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  placeholder="Street, Landmark, City, State, PIN"
                  className="w-full px-3 py-2 text-sm border border-zinc-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1">
                  Initial QR Dining Tables (1–{Math.min(50, selectedPlan?.maxTables || 30)})
                </label>
                <input
                  type="number"
                  min={1}
                  max={Math.min(50, selectedPlan?.maxTables || 30)}
                  value={initialTablesCount}
                  onChange={(e) => setInitialTablesCount(Number(e.target.value || 6))}
                  className="w-full px-3 py-2 text-sm border border-zinc-300 rounded-lg font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1">
                  GSTIN (Optional)
                </label>
                <input
                  type="text"
                  value={gstin}
                  onChange={(e) => setGstin(e.target.value.toUpperCase())}
                  placeholder="27AAAAA0000A1Z5"
                  className="w-full px-3 py-2 text-sm border border-zinc-300 rounded-lg font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1">
                  Tagline (Optional)
                </label>
                <input
                  type="text"
                  value={tagline}
                  onChange={(e) => setTagline(e.target.value)}
                  placeholder="Hospitality & Authentic Cuisine"
                  className="w-full px-3 py-2 text-sm border border-zinc-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1">
                  Website (Optional)
                </label>
                <input
                  type="url"
                  value={website}
                  onChange={(e) => setWebsite(e.target.value)}
                  placeholder="https://yourhotel.in"
                  className="w-full px-3 py-2 text-sm border border-zinc-300 rounded-lg"
                />
              </div>
            </div>
          </div>

          {/* Super Admin Owner Assignment & Initial Payment */}
          {isSuperAdminMode && (
            <div className="p-4 rounded-xl bg-zinc-50 border border-zinc-200 space-y-3">
              <div className="text-xs font-semibold uppercase tracking-wider text-zinc-700">
                3. Owner Account &amp; Subscription Billing (Super Admin)
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-zinc-700 mb-1">
                    Hotel Owner Google Email (Leave blank to own yourself)
                  </label>
                  <input
                    type="email"
                    value={ownerEmail}
                    onChange={(e) => setOwnerEmail(e.target.value)}
                    placeholder="owner@hotelname.com"
                    className="w-full px-3 py-2 text-sm border border-zinc-300 rounded-lg bg-white"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-zinc-700 mb-1">
                    Initial Subscription Status
                  </label>
                  <select
                    value={initialStatus}
                    onChange={(e) => setInitialStatus(e.target.value as SubscriptionStatus)}
                    className="w-full px-3 py-2 text-sm border border-zinc-300 rounded-lg bg-white"
                  >
                    <option value="TRIAL">14-Day Free Trial (₹0)</option>
                    <option value="ACTIVE">Paid Active Subscription</option>
                  </select>
                </div>
                {initialStatus === 'ACTIVE' && (
                  <>
                    <div>
                      <label className="block text-xs font-medium text-zinc-700 mb-1">
                        Payment Method
                      </label>
                      <select
                        value={paymentMethod}
                        onChange={(e) =>
                          setPaymentMethod(
                            e.target.value as 'DIRECT_UPI' | 'RAZORPAY' | 'CASH' | 'MANUAL'
                          )
                        }
                        className="w-full px-3 py-2 text-sm border border-zinc-300 rounded-lg bg-white"
                      >
                        <option value="DIRECT_UPI">Direct UPI</option>
                        <option value="RAZORPAY">Razorpay</option>
                        <option value="CASH">Cash</option>
                        <option value="MANUAL">Bank Transfer / Manual</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-zinc-700 mb-1">
                        Payment Reference / UTR
                      </label>
                      <input
                        type="text"
                        value={paymentRef}
                        onChange={(e) => setPaymentRef(e.target.value)}
                        placeholder="UTR / Razorpay ID"
                        className="w-full px-3 py-2 text-sm border border-zinc-300 rounded-lg bg-white font-mono"
                      />
                    </div>
                  </>
                )}
              </div>
            </div>
          )}

          <div className="pt-3 border-t border-zinc-200 flex items-center justify-between gap-3">
            <div className="text-xs text-zinc-500">
              {!isSuperAdminMode || initialStatus === 'TRIAL'
                ? 'Starts with 14-day free trial · Zero setup fees'
                : `Activates ${selectedPlan?.name} (${billingCycle}) immediately`}
            </div>
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-sm font-medium text-zinc-700 border border-zinc-300 rounded-xl hover:bg-zinc-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="inline-flex items-center gap-2 px-5 py-2.5 bg-[#1B4D3E] hover:bg-[#153e32] disabled:opacity-60 text-white text-sm font-semibold rounded-xl cursor-pointer"
              >
                <Sparkles className="w-4 h-4" />
                {submitting ? 'Provisioning Hotel...' : 'Launch Hotel Workspace'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
