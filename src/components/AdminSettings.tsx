import React, { useEffect, useState } from 'react';
import {
  collection,
  deleteDoc,
  doc,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import type { User } from 'firebase/auth';
import QRCode from 'qrcode';
import { Download, Plus, Printer, QrCode, Shield, Sparkles, Trash2 } from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase';
import {
  type AppEnvironment,
  type BranchDoc,
  type DiningTableDoc,
  type PublicBrandingDoc,
  type RestaurantDoc,
  type RoleAssignmentDoc,
  type SettingsDoc,
  type TenantSubscriptionDoc,
  type UserRole,
  DEFAULT_RESTAURANT_ID,
  formatDateIST,
  getSubscriptionDaysLeft,
  getTenantSettingsDocId,
  PLATFORM_NAME,
} from '../types';
import { authedFetch, logAuditEvent, parseApiJson, resolveApiUrl, syncPublicBranding } from '../services/posService';

interface AdminSettingsProps {
  restaurantId: string;
  branchId: string;
  user: User;
  userRole: UserRole;
  environment: AppEnvironment;
  restaurant: RestaurantDoc | null;
  branch: BranchDoc | null;
  settings: SettingsDoc | null;
  publicBranding?: PublicBrandingDoc | null;
  subscription?: TenantSubscriptionDoc | null;
  onOpenSubscriptionCheckout?: () => void;
}

export const AdminSettings: React.FC<AdminSettingsProps> = ({
  restaurantId,
  branchId,
  user,
  userRole,
  environment,
  restaurant,
  branch,
  settings,
  publicBranding,
  subscription,
  onOpenSubscriptionCheckout,
}) => {
  const [tables, setTables] = useState<DiningTableDoc[]>([]);
  const [roles, setRoles] = useState<RoleAssignmentDoc[]>([]);
  const [qrImages, setQrImages] = useState<Record<string, string>>({});

  // Restaurant & Branch Branding forms
  const [restaurantName, setRestaurantName] = useState(
    restaurant?.name || publicBranding?.restaurantName || PLATFORM_NAME
  );
  const [branchLabel, setBranchLabel] = useState(
    branch?.name || publicBranding?.branchLabel || 'Main Branch'
  );
  const [tagline, setTagline] = useState(
    restaurant?.tagline || publicBranding?.tagline || 'Digital QR Ordering, Kitchen Display & GST Billing'
  );
  const [heroImageUrl, setHeroImageUrl] = useState(
    restaurant?.heroImageUrl || publicBranding?.heroImageUrl || '/src/assets/images/meera_hero_dining_1795957103348.jpg'
  );
  const [logoUrl, setLogoUrl] = useState(restaurant?.logoUrl || publicBranding?.logoUrl || '');
  const [officialMenuPdfUrl, setOfficialMenuPdfUrl] = useState(restaurant?.officialMenuPdfUrl || '');
  const [lunchHours, setLunchHours] = useState(branch?.lunchHours || publicBranding?.lunchHours || '8:00 AM - 3:30 PM');
  const [dinnerHours, setDinnerHours] = useState(branch?.dinnerHours || publicBranding?.dinnerHours || '5:30 PM - 11:00 PM');
  const [gstin, setGstin] = useState(restaurant?.gstin || '');
  const [branchAddress, setBranchAddress] = useState(branch?.address || '');
  const [branchPhone, setBranchPhone] = useState(branch?.phone || '');
  const [supportAccess, setSupportAccess] = useState(Boolean(restaurant?.supportAccessGranted));

  // Settings form
  const [gstEnabled, setGstEnabled] = useState(settings?.gstEnabled ?? true);
  const [gstRate, setGstRate] = useState(String(settings?.defaultGstRate ?? 5));
  const [serviceRate, setServiceRate] = useState(String(settings?.serviceChargeRate ?? 0));
  const [upiId, setUpiId] = useState(settings?.merchantUpiId || '');
  const [upiName, setUpiName] = useState(settings?.merchantDisplayName || restaurant?.name || PLATFORM_NAME);
  const [bankRef, setBankRef] = useState(settings?.merchantBankRef || '');
  const [loyaltyEarn, setLoyaltyEarn] = useState(String(settings?.loyaltyEarnPer100 ?? 5));
  const [loyaltyVal, setLoyaltyVal] = useState(String(settings?.loyaltyPointValueInr ?? 0.5));
  const [loyaltyMin, setLoyaltyMin] = useState(String(settings?.loyaltyMinRedeemPoints ?? 20));
  const [loyaltyMaxPct, setLoyaltyMaxPct] = useState(String(settings?.loyaltyMaxRedeemPercent ?? 25));
  const [waTemplate, setWaTemplate] = useState(settings?.whatsappTemplateName || 'hotel_invoice_receipt');
  const [invoicePrefix, setInvoicePrefix] = useState(settings?.invoicePrefix || 'INV');
  const [printerSize, setPrinterSize] = useState<'80mm' | '58mm' | 'A4'>(settings?.printerPaperSize || '80mm');

  // New Table & New Staff Role
  const [newTableNumber, setNewTableNumber] = useState('');
  const [newTableCapacity, setNewTableCapacity] = useState('4');
  const [staffEmail, setStaffEmail] = useState('');
  const [staffRole, setStaffRole] = useState<UserRole>('MANAGER');

  // Server Integration Status
  const [serverHealth, setServerHealth] = useState<{
    razorpayConfigured?: boolean;
    razorpayMode?: string;
    whatsappConfigured?: boolean;
  }>({});
  const [msg, setMsg] = useState<string>('');

  useEffect(() => {
    setRestaurantName(restaurant?.name || publicBranding?.restaurantName || PLATFORM_NAME);
    setBranchLabel(branch?.name || publicBranding?.branchLabel || 'Main Branch');
    setTagline(
      restaurant?.tagline || publicBranding?.tagline || 'Digital QR Ordering, Kitchen Display & GST Billing'
    );
    setHeroImageUrl(
      restaurant?.heroImageUrl ||
        publicBranding?.heroImageUrl ||
        '/src/assets/images/meera_hero_dining_1795957103348.jpg'
    );
    setLogoUrl(restaurant?.logoUrl || publicBranding?.logoUrl || '');
    setOfficialMenuPdfUrl(restaurant?.officialMenuPdfUrl || '');
    setLunchHours(branch?.lunchHours || publicBranding?.lunchHours || '8:00 AM - 3:30 PM');
    setDinnerHours(branch?.dinnerHours || publicBranding?.dinnerHours || '5:30 PM - 11:00 PM');
    setGstin(restaurant?.gstin || '');
    setSupportAccess(Boolean(restaurant?.supportAccessGranted));
    setBranchAddress(branch?.address || publicBranding?.address || '');
    setBranchPhone(branch?.phone || publicBranding?.phone || '');
    if (settings) {
      setGstEnabled(settings.gstEnabled);
      setGstRate(String(settings.defaultGstRate));
      setServiceRate(String(settings.serviceChargeRate));
      setUpiId(settings.merchantUpiId || '');
      setUpiName(settings.merchantDisplayName || restaurant?.name || PLATFORM_NAME);
      setBankRef(settings.merchantBankRef || '');
      setLoyaltyEarn(String(settings.loyaltyEarnPer100));
      setLoyaltyVal(String(settings.loyaltyPointValueInr));
      setLoyaltyMin(String(settings.loyaltyMinRedeemPoints ?? 20));
      setLoyaltyMaxPct(String(settings.loyaltyMaxRedeemPercent ?? 25));
      setWaTemplate(settings.whatsappTemplateName || 'hotel_invoice_receipt');
      setInvoicePrefix(settings.invoicePrefix || 'INV');
      setPrinterSize(settings.printerPaperSize || '80mm');
    }
  }, [restaurant, branch, settings, publicBranding]);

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

    const unsubRoles = onSnapshot(
      query(collection(db, 'roles'), where('restaurantId', '==', restaurantId)),
      (snap) => {
        setRoles(snap.docs.map((d) => ({ id: d.id, ...d.data() } as RoleAssignmentDoc)));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'roles')
    );

    void fetch(resolveApiUrl('/api/health'))
      .then((r) =>
        parseApiJson<{
          razorpay?: { configured?: boolean; mode?: string };
          whatsapp?: { configured?: boolean };
        }>(r, 'Health Check')
      )
      .then((d) =>
        setServerHealth({
          razorpayConfigured: d?.razorpay?.configured,
          razorpayMode: d?.razorpay?.mode,
          whatsappConfigured: d?.whatsapp?.configured,
        })
      )
      .catch(() => {});

    return () => {
      unsubTables();
      unsubRoles();
    };
  }, [restaurantId]);

  // Generate QR images for every table
  useEffect(() => {
    let active = true;
    async function buildQrs() {
      const next: Record<string, string> = {};
      for (const t of tables) {
        const url = `${window.location.origin}/?mode=qr&table=${encodeURIComponent(t.id)}&token=${encodeURIComponent(
          t.qrToken
        )}&restaurant=${encodeURIComponent(restaurantId)}&branch=${encodeURIComponent(branchId)}`;
        next[t.id] = await QRCode.toDataURL(url, { width: 180, margin: 1 });
      }
      if (active) setQrImages(next);
    }
    if (tables.length > 0) {
      void buildQrs();
    } else {
      setQrImages({});
    }
    return () => {
      active = false;
    };
  }, [tables, restaurantId, branchId]);

  async function saveAllConfig(e: React.FormEvent) {
    e.preventDefault();
    if (!restaurantId || !branchId) return;
    const settingsDocId = getTenantSettingsDocId(restaurantId);
    const cleanRestName = restaurantName.trim() || PLATFORM_NAME;
    const cleanBranchLabel = branchLabel.trim() || 'Main Branch';
    const cleanAddress = branchAddress.trim() || 'India';
    const cleanPhone = branchPhone.trim();
    const cleanTagline = tagline.trim();
    const cleanHero = heroImageUrl.trim().slice(0, 295) || '/src/assets/images/meera_hero_dining_1795957103348.jpg';
    const cleanLogo = logoUrl.trim().slice(0, 295);
    const cleanPdfUrl = officialMenuPdfUrl.trim().slice(0, 295);
    const cleanLunch = lunchHours.trim() || '8:00 AM - 3:30 PM';
    const cleanDinner = dinnerHours.trim() || '5:30 PM - 11:00 PM';

    await updateDoc(doc(db, 'restaurants', restaurantId), {
      name: cleanRestName,
      tagline: cleanTagline.slice(0, 200),
      heroImageUrl: cleanHero,
      logoUrl: cleanLogo,
      officialMenuPdfUrl: cleanPdfUrl,
      gstin: gstin.trim().slice(0, 20),
      supportAccessGranted: supportAccess,
      updatedAt: serverTimestamp(),
    });
    await updateDoc(doc(db, 'branches', branchId), {
      name: cleanBranchLabel,
      address: cleanAddress,
      phone: cleanPhone,
      lunchHours: cleanLunch,
      dinnerHours: cleanDinner,
      updatedAt: serverTimestamp(),
    });
    await updateDoc(doc(db, 'settings', settingsDocId), {
      gstEnabled,
      defaultGstRate: Number(gstRate || 0),
      serviceChargeRate: Number(serviceRate || 0),
      merchantUpiId: upiId.trim(),
      merchantDisplayName: upiName.trim(),
      merchantBankRef: bankRef.trim(),
      loyaltyEarnPer100: Number(loyaltyEarn || 5),
      loyaltyPointValueInr: Number(loyaltyVal || 0.5),
      loyaltyMinRedeemPoints: Number(loyaltyMin || 20),
      loyaltyMaxRedeemPercent: Number(loyaltyMaxPct || 25),
      whatsappTemplateName: waTemplate.trim(),
      invoicePrefix: invoicePrefix.trim() || 'INV',
      printerPaperSize: printerSize,
      updatedAt: serverTimestamp(),
    });
    await syncPublicBranding({
      restaurantId,
      branchId,
      actorUid: user.uid,
      restaurantName: cleanRestName,
      branchLabel: cleanBranchLabel,
      tagline: cleanTagline,
      address: cleanAddress,
      phone: cleanPhone,
      lunchHours: cleanLunch,
      dinnerHours: cleanDinner,
      heroImageUrl: cleanHero,
      logoUrl: cleanLogo,
      website: restaurant?.website || '',
    });
    await logAuditEvent({
      restaurantId,
      branchId,
      environment,
      actorUid: user.uid,
      actorEmail: user.email || '',
      actorRole: userRole,
      action: 'UPDATE_RESTAURANT_SETTINGS',
      entityType: 'settings',
      entityId: settingsDocId,
      summary: `Updated Sign-In branding (${cleanRestName}), GST, Direct UPI, Loyalty, Invoice, and Branch configuration.`,
    });
    setMsg('Hotel branding and settings saved to Firebase (Sign-In screen updated).');
  }

  async function toggleEnvironment(nextEnv: AppEnvironment) {
    if (!restaurantId || !branchId) return;
    await updateDoc(doc(db, 'restaurants', restaurantId), {
      environment: nextEnv,
      updatedAt: serverTimestamp(),
    });
    await logAuditEvent({
      restaurantId,
      branchId,
      environment: nextEnv,
      actorUid: user.uid,
      actorEmail: user.email || '',
      actorRole: userRole,
      action: 'SWITCH_ENVIRONMENT',
      entityType: 'restaurant',
      entityId: restaurantId,
      summary: `Switched operational environment to ${nextEnv} MODE.`,
    });
    setMsg(`Operational mode switched to ${nextEnv}.`);
  }

  async function handleAddTable(e: React.FormEvent) {
    e.preventDefault();
    if (!restaurantId || !branchId) return;
    if (subscription?.maxTables && tables.length >= subscription.maxTables) {
      setMsg(
        `Table limit reached (${tables.length}/${subscription.maxTables} tables allowed on ${subscription.planName}). Upgrade plan in Super Admin to add more tables.`
      );
      return;
    }
    const num = newTableNumber.trim().padStart(2, '0');
    if (!num) return;
    const cleanNum = num.replace(/[^a-zA-Z0-9_-]/g, '');
    const tableId =
      restaurantId === DEFAULT_RESTAURANT_ID
        ? `table-${cleanNum}`
        : `${restaurantId}-table-${cleanNum}`;
    const prefix = restaurantId === DEFAULT_RESTAURANT_ID ? 'MV' : restaurantId.slice(0, 3).toUpperCase();
    const qrToken = `${prefix}${cleanNum}${Math.random().toString(36).slice(2, 10).toUpperCase()}`;
    await setDoc(doc(db, 'tables', tableId), {
      restaurantId,
      branchId,
      tableNumber: num,
      label: `Table ${num}`,
      capacity: Number(newTableCapacity || 4),
      qrToken,
      status: 'AVAILABLE',
      isEnabled: true,
      itemCount: 0,
      runningBill: 0,
      serviceRequest: 'NONE',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      createdBy: user.uid,
    });
    setNewTableNumber('');
    setMsg(`Added Table ${num} with unique QR code.`);
  }

  async function handleAddStaffRole(e: React.FormEvent) {
    e.preventDefault();
    if (!restaurantId || !branchId) return;
    const cleanEmail = staffEmail.trim().toLowerCase();
    if (!cleanEmail) return;
    const roleId = `invite-${cleanEmail.replace(/[^a-z0-9]/g, '-')}`;
    await setDoc(doc(db, 'roles', roleId), {
      email: cleanEmail,
      restaurantId,
      branchId,
      role: staffRole,
      isActive: true,
      status: 'ACTIVE',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      createdBy: user.uid,
    });
    setStaffEmail('');
    setMsg(`Assigned ${staffRole} role to ${cleanEmail}.`);
  }

  async function testWhatsAppConnection() {
    try {
      const resp = await authedFetch('/api/whatsapp/test-connection', { method: 'POST' });
      const data = await parseApiJson<{
        connected?: boolean;
        phoneInfo?: { display_phone_number?: string };
        error?: string;
      }>(resp, 'WhatsApp API Check');
      setMsg(
        data.connected
          ? `WhatsApp API connected: ${data.phoneInfo?.display_phone_number}`
          : `WhatsApp check: ${data.error || 'Not connected'}`
      );
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'WhatsApp connection check failed.');
    }
  }

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-zinc-900">Restaurant Administration &amp; QR Setup</h1>
          <p className="text-sm text-zinc-500">
            Configure GST, Direct UPI, Loyalty rules, Staff RBAC, Environment mode, and Table QR codes
          </p>
        </div>

        <div className="inline-flex items-center gap-1 p-1 bg-zinc-100 rounded-lg">
          <button
            type="button"
            onClick={() => void toggleEnvironment('TEST')}
            className={`px-3.5 py-2 text-xs font-semibold rounded-md ${
              environment === 'TEST' ? 'bg-amber-600 text-white' : 'text-zinc-700'
            }`}
          >
            TEST MODE
          </button>
          <button
            type="button"
            onClick={() => void toggleEnvironment('LIVE')}
            className={`px-3.5 py-2 text-xs font-semibold rounded-md ${
              environment === 'LIVE' ? 'bg-emerald-800 text-white' : 'text-zinc-700'
            }`}
          >
            LIVE MODE
          </button>
        </div>
      </div>

      {msg && (
        <div className="px-4 py-3 rounded-xl bg-emerald-50 border border-emerald-200 text-sm text-emerald-900">
          {msg}
        </div>
      )}

      {subscription && (
        <div className="bg-white border border-zinc-200 rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <Sparkles className="w-5 h-5 text-emerald-800 shrink-0" />
            <div>
              <div className="text-sm font-semibold text-zinc-900">
                {PLATFORM_NAME} Subscription · {subscription.planName} Plan ({subscription.billingCycle})
              </div>
              <div className="text-xs text-zinc-500 mt-0.5">
                Status: <strong className="text-zinc-900">{subscription.status}</strong> · Tables Used:{' '}
                <span className="font-mono font-semibold text-zinc-900">
                  {tables.length}/{subscription.maxTables}
                </span>{' '}
                · Valid Until: <span className="font-mono">{formatDateIST(subscription.expiresAt)}</span>{' '}
                ({Math.max(0, getSubscriptionDaysLeft(subscription.expiresAt))} day(s) left)
              </div>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-xs text-zinc-500 font-mono">Tenant ID: {restaurantId}</span>
            {onOpenSubscriptionCheckout && (
              <button
                type="button"
                onClick={onOpenSubscriptionCheckout}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#1B4D3E] hover:bg-[#153e32] text-white text-xs font-semibold rounded-lg cursor-pointer"
              >
                <QrCode className="w-3.5 h-3.5" />
                Renew / Upgrade via UPI QR
              </button>
            )}
          </div>
        </div>
      )}

      {/* Main Restaurant Settings Form */}
      <form onSubmit={saveAllConfig} className="bg-white border border-zinc-200 rounded-xl p-6 space-y-6">
        <div className="space-y-4">
          <div>
            <h2 className="font-display text-base font-semibold text-zinc-900">
              Hotel &amp; Sign-In Page Branding
            </h2>
            <p className="text-xs text-zinc-500">
              Synced to Firestore (`restaurants`, `branches`, and tenant `publicBranding`) so the Sign-In portal, receipts, and QR menu reflect your hotel brand.
            </p>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
            <div>
              <label className="block text-xs font-medium text-zinc-700 mb-1">Restaurant Name</label>
              <input
                type="text"
                required
                value={restaurantName}
                onChange={(e) => setRestaurantName(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-zinc-700 mb-1">Branch / City Label</label>
              <input
                type="text"
                required
                value={branchLabel}
                onChange={(e) => setBranchLabel(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-zinc-700 mb-1">Tagline</label>
              <input
                type="text"
                value={tagline}
                onChange={(e) => setTagline(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-zinc-700 mb-1">Sign-In Hero Image URL</label>
              <input
                type="text"
                value={heroImageUrl}
                onChange={(e) => setHeroImageUrl(e.target.value)}
                placeholder="/src/assets/images/meera_hero_dining_1795957103348.jpg"
                className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-zinc-700 mb-1">Logo Image URL (Optional)</label>
              <input
                type="text"
                value={logoUrl}
                onChange={(e) => setLogoUrl(e.target.value)}
                placeholder="https://..."
                className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg font-mono"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1">Lunch Hours</label>
                <input
                  type="text"
                  value={lunchHours}
                  onChange={(e) => setLunchHours(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1">Dinner Hours</label>
                <input
                  type="text"
                  value={dinnerHours}
                  onChange={(e) => setDinnerHours(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg"
                />
              </div>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-5 pt-4 border-t border-zinc-100">
          <div>
            <label className="block text-xs font-medium text-zinc-700 mb-1">Branch Address</label>
            <input
              type="text"
              value={branchAddress}
              onChange={(e) => setBranchAddress(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-zinc-700 mb-1">Branch Phone</label>
            <input
              type="text"
              value={branchPhone}
              onChange={(e) => setBranchPhone(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg font-mono"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-zinc-700 mb-1">GSTIN (Optional)</label>
            <input
              type="text"
              value={gstin}
              onChange={(e) => setGstin(e.target.value)}
              placeholder="27AAAAA0000A1Z5"
              className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg font-mono"
            />
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-zinc-700 mb-1">
            Official Menu PDF URL (Optional — for 1-Click AI Menu Import)
          </label>
          <input
            type="url"
            value={officialMenuPdfUrl}
            onChange={(e) => setOfficialMenuPdfUrl(e.target.value)}
            placeholder="https://yourhotel.com/menu.pdf"
            className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg font-mono"
          />
        </div>

        <div className="grid grid-cols-2 md:grid-cols-5 gap-4 pt-4 border-t border-zinc-100">
          <label className="flex items-center gap-2 text-xs font-medium text-zinc-800">
            <input type="checkbox" checked={gstEnabled} onChange={(e) => setGstEnabled(e.target.checked)} />
            Enable GST
          </label>
          <div>
            <label className="block text-xs text-zinc-500 mb-1">Default GST %</label>
            <input
              type="number"
              step="0.5"
              value={gstRate}
              onChange={(e) => setGstRate(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg font-mono"
            />
          </div>
          <div>
            <label className="block text-xs text-zinc-500 mb-1">Service Charge %</label>
            <input
              type="number"
              step="0.5"
              value={serviceRate}
              onChange={(e) => setServiceRate(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg font-mono"
            />
          </div>
          <div>
            <label className="block text-xs text-zinc-500 mb-1">Invoice Prefix</label>
            <input
              type="text"
              value={invoicePrefix}
              onChange={(e) => setInvoicePrefix(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg font-mono"
            />
          </div>
          <div>
            <label className="block text-xs text-zinc-500 mb-1">Printer Paper</label>
            <select
              value={printerSize}
              onChange={(e) => setPrinterSize(e.target.value as '80mm' | '58mm' | 'A4')}
              className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg"
            >
              <option value="80mm">80mm Thermal</option>
              <option value="58mm">58mm Thermal</option>
              <option value="A4">A4 Laser</option>
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-4 border-t border-zinc-100">
          <div>
            <label className="block text-xs text-zinc-500 mb-1">Direct Merchant UPI ID</label>
            <input
              type="text"
              value={upiId}
              onChange={(e) => setUpiId(e.target.value)}
              placeholder="hotelname@okaxis"
              className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg font-mono"
            />
          </div>
          <div>
            <label className="block text-xs text-zinc-500 mb-1">Merchant Display Name</label>
            <input
              type="text"
              value={upiName}
              onChange={(e) => setUpiName(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg"
            />
          </div>
          <div>
            <label className="block text-xs text-zinc-500 mb-1">Bank Reference (Internal)</label>
            <input
              type="text"
              value={bankRef}
              onChange={(e) => setBankRef(e.target.value)}
              placeholder="Current A/C Reference"
              className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 pt-4 border-t border-zinc-100">
          <div>
            <label className="block text-xs text-zinc-500 mb-1">Pts per ₹100</label>
            <input
              type="number"
              value={loyaltyEarn}
              onChange={(e) => setLoyaltyEarn(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg font-mono"
            />
          </div>
          <div>
            <label className="block text-xs text-zinc-500 mb-1">1 Pt Value (₹)</label>
            <input
              type="number"
              step="0.1"
              value={loyaltyVal}
              onChange={(e) => setLoyaltyVal(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg font-mono"
            />
          </div>
          <div>
            <label className="block text-xs text-zinc-500 mb-1">Min Redeem Pts</label>
            <input
              type="number"
              value={loyaltyMin}
              onChange={(e) => setLoyaltyMin(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg font-mono"
            />
          </div>
          <div>
            <label className="block text-xs text-zinc-500 mb-1">Max Redeem % of Bill</label>
            <input
              type="number"
              value={loyaltyMaxPct}
              onChange={(e) => setLoyaltyMaxPct(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-zinc-200 rounded-lg font-mono"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4 pt-4 border-t border-zinc-100">
          <label className="flex items-center gap-2 text-xs text-zinc-700">
            <input type="checkbox" checked={supportAccess} onChange={(e) => setSupportAccess(e.target.checked)} />
            Grant BSS Super Admin temporary support access to restaurant records
          </label>
          <button
            type="submit"
            className="min-h-[42px] px-6 bg-emerald-800 text-white text-xs font-semibold rounded-lg hover:bg-emerald-900"
          >
            Save All Settings
          </button>
        </div>
      </form>

      {/* Server Gateway Status */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="bg-white border border-zinc-200 rounded-xl p-5 flex items-center justify-between gap-4">
          <div>
            <h3 className="font-display text-sm font-semibold text-zinc-900">Razorpay Gateway (Server Env)</h3>
            <p className="text-xs text-zinc-500 mt-1">
              {serverHealth.razorpayConfigured
                ? `Configured (${serverHealth.razorpayMode || 'TEST'} Mode)`
                : 'TEST simulation active until RAZORPAY_KEY_ID & RAZORPAY_KEY_SECRET are set in Secrets'}
            </p>
          </div>
          <span className="font-mono text-xs font-semibold text-emerald-800">
            {serverHealth.razorpayConfigured ? 'CONNECTED' : 'SANDBOX'}
          </span>
        </div>

        <div className="bg-white border border-zinc-200 rounded-xl p-5 flex items-center justify-between gap-4">
          <div>
            <h3 className="font-display text-sm font-semibold text-zinc-900">WhatsApp Cloud API (Server Env)</h3>
            <p className="text-xs text-zinc-500 mt-1">
              {serverHealth.whatsappConfigured
                ? `Configured · Template: ${waTemplate}`
                : 'Simulated TEST receipt delivery until WHATSAPP_ACCESS_TOKEN is set in Secrets'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void testWhatsAppConnection()}
            className="px-3 py-1.5 border border-zinc-200 rounded-lg text-xs font-medium hover:bg-zinc-50"
          >
            Test API
          </button>
        </div>
      </div>

      {/* Tables & Printable QR Code Matrix */}
      <section className="bg-white border border-zinc-200 rounded-xl p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-lg font-semibold text-zinc-900">
              Table Management &amp; Printable QR Codes ({tables.length})
            </h2>
            <p className="text-xs text-zinc-500">
              Each table has a unique session-validated QR code for mobile ordering
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <form onSubmit={handleAddTable} className="flex items-center gap-2">
              <input
                type="text"
                required
                value={newTableNumber}
                onChange={(e) => setNewTableNumber(e.target.value)}
                placeholder="Table # (e.g. 09)"
                className="w-28 px-3 py-2 text-xs border border-zinc-200 rounded-lg font-mono"
              />
              <input
                type="number"
                value={newTableCapacity}
                onChange={(e) => setNewTableCapacity(e.target.value)}
                className="w-16 px-2.5 py-2 text-xs border border-zinc-200 rounded-lg font-mono"
              />
              <button
                type="submit"
                className="min-h-[36px] px-3 bg-zinc-900 text-white text-xs font-medium rounded-lg inline-flex items-center gap-1"
              >
                <Plus className="w-3.5 h-3.5" />
                Add Table
              </button>
            </form>
            <button
              type="button"
              onClick={() => window.print()}
              className="min-h-[36px] px-3 border border-zinc-200 rounded-lg text-xs font-medium inline-flex items-center gap-1.5"
            >
              <Printer className="w-3.5 h-3.5" />
              Print All QRs
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {tables.map((t) => (
            <div key={t.id} className="border border-zinc-200 rounded-xl p-4 flex flex-col items-center text-center">
              <p className="font-display text-base font-bold text-zinc-900">{t.label}</p>
              <p className="text-xs text-zinc-500 mb-3">Capacity {t.capacity} · {t.isEnabled ? 'Enabled' : 'Disabled'}</p>
              {qrImages[t.id] ? (
                <img src={qrImages[t.id]} alt={`QR for ${t.label}`} className="w-36 h-36 rounded-lg border border-zinc-100" />
              ) : (
                <div className="w-36 h-36 flex items-center justify-center bg-zinc-50 rounded-lg">
                  <QrCode className="w-6 h-6 text-zinc-400" />
                </div>
              )}
              <p className="font-mono text-[11px] text-zinc-500 mt-2">{t.qrToken}</p>
              <div className="flex items-center gap-2 mt-3 no-print">
                {qrImages[t.id] && (
                    <a
                      href={qrImages[t.id]}
                      download={`${(restaurantName || PLATFORM_NAME).replace(/\s+/g, '')}-${t.label.replace(/\s+/g, '-')}-QR.png`}
                      className="px-2.5 py-1 border border-zinc-200 rounded text-xs text-zinc-700 hover:bg-zinc-50 inline-flex items-center gap-1"
                    >
                      <Download className="w-3 h-3" />
                      PNG
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      void updateDoc(doc(db, 'tables', t.id), {
                        isEnabled: !t.isEnabled,
                        updatedAt: serverTimestamp(),
                      })
                    }
                    className="px-2.5 py-1 border border-zinc-200 rounded text-xs text-zinc-700 hover:bg-zinc-50"
                  >
                    {t.isEnabled ? 'Disable' : 'Enable'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Staff Roles & RBAC */}
        <section className="bg-white border border-zinc-200 rounded-xl p-6 space-y-4">
          <div className="flex items-center gap-2">
            <Shield className="w-4 h-4 text-emerald-800" />
            <h2 className="font-display text-lg font-semibold text-zinc-900">Staff Role Access Control</h2>
          </div>

          <form onSubmit={handleAddStaffRole} className="flex flex-wrap gap-3">
            <input
              type="email"
              required
              value={staffEmail}
              onChange={(e) => setStaffEmail(e.target.value)}
              placeholder="Staff Google Email (e.g. manager@yourhotel.com)"
              className="flex-1 min-w-[240px] px-3.5 py-2 text-sm border border-zinc-200 rounded-lg"
            />
          <select
            value={staffRole}
            onChange={(e) => setStaffRole(e.target.value as UserRole)}
            className="px-3 py-2 text-sm border border-zinc-200 rounded-lg"
          >
            <option value="OWNER">OWNER</option>
            <option value="MANAGER">MANAGER</option>
            <option value="CASHIER">CASHIER</option>
            <option value="KITCHEN">KITCHEN</option>
            <option value="BSS_SUPER_ADMIN">BSS_SUPER_ADMIN</option>
          </select>
          <button
            type="submit"
            className="min-h-[40px] px-5 bg-zinc-900 text-white text-xs font-semibold rounded-lg"
          >
            Assign Staff Role
          </button>
        </form>

        <div className="divide-y divide-zinc-100">
          {roles.map((r) => (
            <div key={r.id} className="py-2.5 flex items-center justify-between text-xs">
              <div>
                <span className="font-medium text-zinc-900">{r.email}</span>
                <span className="mx-2 text-zinc-400">·</span>
                <span className="font-mono font-semibold text-emerald-800">{r.role}</span>
              </div>
              {r.uid !== user.uid && (
                <button
                  type="button"
                  onClick={() => void deleteDoc(doc(db, 'roles', r.id))}
                  className="p-1 text-zinc-400 hover:text-red-600"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
            </div>
          ))}
        </div>
      </section>
    </div>
  );
};
