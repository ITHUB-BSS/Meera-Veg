import React, { useEffect, useMemo, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import { collection, doc, getDoc, onSnapshot } from 'firebase/firestore';
import {
  AlertTriangle,
  Bell,
  Building2,
  Clock,
  LogOut,
  MapPin,
  Phone,
  Plus,
  QrCode,
  ShieldCheck,
  Sparkles,
  UtensilsCrossed,
} from 'lucide-react';
import { auth, db, googleProvider, handleFirestoreError, OperationType } from './firebase';
import {
  type AppEnvironment,
  type BranchDoc,
  type PlatformBillingDoc,
  type PublicBrandingDoc,
  type RestaurantDoc,
  type SettingsDoc,
  type SubscriptionPlanDoc,
  type TenantSubscriptionDoc,
  type UserRole,
  DEFAULT_BRANCH_ID,
  DEFAULT_RESTAURANT_ID,
  formatDateTimeIST,
  getSubscriptionDaysLeft,
  getTenantPublicBrandingDocId,
  getTenantSettingsDocId,
  PLATFORM_NAME,
  SAAS_ADMIN_UPI_ID,
  SUPER_ADMIN_EMAIL,
} from './types';
import { bootstrapMeeraVegIfNeeded, ensureUserAndRole } from './services/posService';
import { CustomerPortal } from './components/CustomerPortal';
import { ManagerDashboard } from './components/ManagerDashboard';
import { KitchenDisplay } from './components/KitchenDisplay';
import { BillingCashierPos } from './components/BillingCashierPos';
import { MenuManagement } from './components/MenuManagement';
import { CustomersLoyalty } from './components/CustomersLoyalty';
import { OwnerAnalytics } from './components/OwnerAnalytics';
import { AdminSettings } from './components/AdminSettings';
import { SuperAdminConsole } from './components/SuperAdminConsole';
import { RoleAutoPopupCenter } from './components/RoleAutoPopupCenter';
import { HotelOnboardingModal } from './components/HotelOnboardingModal';
import { SubscriptionCheckoutModal } from './components/SubscriptionCheckoutModal';

type ActiveModule =
  | 'MANAGER_FLOOR'
  | 'KITCHEN'
  | 'BILLING_POS'
  | 'MENU'
  | 'CUSTOMERS'
  | 'ANALYTICS'
  | 'SETTINGS'
  | 'CUSTOMER_PORTAL'
  | 'SUPER_ADMIN';

interface NavTab {
  id: ActiveModule;
  label: string;
  primary?: boolean;
}

function readSessionQrValue(primaryKey: string, legacyKey?: string): string | undefined {
  try {
    return (
      sessionStorage.getItem(primaryKey) ||
      (legacyKey ? sessionStorage.getItem(legacyKey) : null) ||
      undefined
    );
  } catch {
    return undefined;
  }
}

function resolveDefaultBranchForRestaurant(restaurantId: string): string {
  return restaurantId === DEFAULT_RESTAURANT_ID ? DEFAULT_BRANCH_ID : `${restaurantId}-main`;
}

export default function App() {
  const urlParams = useMemo(() => new URLSearchParams(window.location.search), []);
  const urlTableId = urlParams.get('table') || undefined;
  const urlQrToken = urlParams.get('token') || undefined;
  const urlRestaurantId = urlParams.get('restaurant') || undefined;
  const urlBranchId = urlParams.get('branch') || undefined;
  const isQrEntry = urlParams.get('mode') === 'qr' || Boolean(urlTableId && urlQrToken);

  if (urlTableId && urlQrToken) {
    try {
      sessionStorage.setItem('myhotel_qr_table', urlTableId);
      sessionStorage.setItem('myhotel_qr_token', urlQrToken);
      sessionStorage.setItem('meera_qr_table', urlTableId);
      sessionStorage.setItem('meera_qr_token', urlQrToken);
      if (urlRestaurantId) {
        sessionStorage.setItem('myhotel_qr_restaurant', urlRestaurantId);
      }
      if (urlBranchId) {
        sessionStorage.setItem('myhotel_qr_branch', urlBranchId);
      }
    } catch {
      // Ignore storage failures in restricted contexts
    }
  }

  const initialTableId = useMemo(
    () => urlTableId || readSessionQrValue('myhotel_qr_table', 'meera_qr_table'),
    [urlTableId]
  );

  const initialQrToken = useMemo(
    () => urlQrToken || readSessionQrValue('myhotel_qr_token', 'meera_qr_token'),
    [urlQrToken]
  );

  const initialRestaurantId = useMemo(
    () =>
      urlRestaurantId ||
      readSessionQrValue('myhotel_qr_restaurant') ||
      DEFAULT_RESTAURANT_ID,
    [urlRestaurantId]
  );

  const initialBranchId = useMemo(() => {
    if (urlBranchId) return urlBranchId;
    const storedBranch = readSessionQrValue('myhotel_qr_branch');
    if (storedBranch) return storedBranch;
    return resolveDefaultBranchForRestaurant(initialRestaurantId);
  }, [urlBranchId, initialRestaurantId]);

  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authError, setAuthError] = useState('');
  const [signingIn, setSigningIn] = useState(false);

  const [userRole, setUserRole] = useState<UserRole>('CUSTOMER');
  const [roleLoading, setRoleLoading] = useState(false);

  const [activeRestaurantId, setActiveRestaurantId] = useState<string>(initialRestaurantId);
  const [activeBranchId, setActiveBranchId] = useState<string>(initialBranchId);

  const [restaurant, setRestaurant] = useState<RestaurantDoc | null>(null);
  const [branch, setBranch] = useState<BranchDoc | null>(null);
  const [settings, setSettings] = useState<SettingsDoc | null>(null);
  const [publicBranding, setPublicBranding] = useState<PublicBrandingDoc | null>(null);
  const [subscription, setSubscription] = useState<TenantSubscriptionDoc | null>(null);
  const [subscriptionPlans, setSubscriptionPlans] = useState<SubscriptionPlanDoc[]>([]);
  const [platformBilling, setPlatformBilling] = useState<PlatformBillingDoc | null>(null);
  const [availableRestaurants, setAvailableRestaurants] = useState<RestaurantDoc[]>([]);
  const [restaurantChecked, setRestaurantChecked] = useState(false);
  const [bootstrapping, setBootstrapping] = useState(false);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [subscriptionCheckoutOpen, setSubscriptionCheckoutOpen] = useState(false);

  const [activeModule, setActiveModule] = useState<ActiveModule>(
    isQrEntry ? 'CUSTOMER_PORTAL' : 'MANAGER_FLOOR'
  );
  const [billingTargetTableId, setBillingTargetTableId] = useState<string | undefined>(undefined);
  const [briefingOpenSignal, setBriefingOpenSignal] = useState(0);
  const [istClock, setIstClock] = useState(() => formatDateTimeIST(new Date()));

  useEffect(() => {
    const timer = window.setInterval(() => {
      setIstClock(formatDateTimeIST(new Date()));
    }, 30000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const brandName = restaurant?.name || publicBranding?.restaurantName;
    document.title = brandName
      ? `${brandName} — ${PLATFORM_NAME}`
      : `${PLATFORM_NAME} — Smart Hotel & Restaurant POS SaaS`;
  }, [restaurant?.name, publicBranding?.restaurantName]);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (firebaseUser) => {
      setUser(firebaseUser);
      setAuthReady(true);
      if (!firebaseUser) {
        setRestaurant(null);
        setBranch(null);
        setSettings(null);
        setSubscription(null);
        setSubscriptionPlans([]);
        setAvailableRestaurants([]);
        setRestaurantChecked(false);
      }
    });
    return () => unsub();
  }, []);

  // Pre-login & active tenant public branding listener (allowed for unauthenticated guests)
  useEffect(() => {
    if (!authReady || !activeRestaurantId) return;
    const brandingDocId = getTenantPublicBrandingDocId(activeRestaurantId);
    const unsubBranding = onSnapshot(
      doc(db, 'publicBranding', brandingDocId),
      (snap) => {
        setPublicBranding(
          snap.exists() ? ({ id: snap.id, ...snap.data() } as PublicBrandingDoc) : null
        );
      },
      () => {
        setPublicBranding(null);
      }
    );
    return () => unsubBranding();
  }, [authReady, activeRestaurantId]);

  // Session & user role resolution on sign-in
  useEffect(() => {
    if (!authReady || !user) return;
    let active = true;

    async function initSession() {
      setRoleLoading(true);
      try {
        const current = user!;
        const isSuperAdminEmail =
          current.email?.toLowerCase() === SUPER_ADMIN_EMAIL.toLowerCase();

        const defaultRestSnap = await getDoc(doc(db, 'restaurants', DEFAULT_RESTAURANT_ID));
        if (!defaultRestSnap.exists() && isSuperAdminEmail) {
          await bootstrapMeeraVegIfNeeded(current);
        }

        const preferredTenant = isQrEntry
          ? { restaurantId: initialRestaurantId, branchId: initialBranchId }
          : undefined;
        const resolved = await ensureUserAndRole(current, preferredTenant);
        if (!active) return;

        setUserRole(resolved.role);

        const nextRestaurantId =
          isQrEntry && urlRestaurantId ? urlRestaurantId : resolved.restaurantId;
        const nextBranchId =
          isQrEntry && urlRestaurantId
            ? urlBranchId || resolveDefaultBranchForRestaurant(urlRestaurantId)
            : resolved.branchId;

        setActiveRestaurantId(nextRestaurantId);
        setActiveBranchId(nextBranchId);
        setRestaurantChecked(true);

        if (isQrEntry || resolved.role === 'CUSTOMER') {
          setActiveModule('CUSTOMER_PORTAL');
        } else if (resolved.role === 'KITCHEN') {
          setActiveModule('KITCHEN');
        } else if (resolved.role === 'CASHIER') {
          setActiveModule('BILLING_POS');
        } else if (resolved.role === 'BSS_SUPER_ADMIN') {
          const targetRestSnap = await getDoc(doc(db, 'restaurants', nextRestaurantId));
          if (!active) return;
          setActiveModule(
            targetRestSnap.exists() && targetRestSnap.data()?.ownerUid === current.uid
              ? 'MANAGER_FLOOR'
              : 'SUPER_ADMIN'
          );
        } else {
          setActiveModule('MANAGER_FLOOR');
        }
      } catch (err) {
        console.error('Session init failed:', err);
      } finally {
        if (active) setRoleLoading(false);
      }
    }

    void initSession();

    return () => {
      active = false;
    };
  }, [authReady, user, isQrEntry, initialRestaurantId, initialBranchId, urlRestaurantId, urlBranchId]);

  const isSuperAdminUser =
    user?.email?.toLowerCase() === SUPER_ADMIN_EMAIL.toLowerCase() || userRole === 'BSS_SUPER_ADMIN';
  const isOwnerUser = userRole === 'OWNER' || (restaurant?.ownerUid === user?.uid && Boolean(user?.uid));

  // Tenant-scoped live listeners for active hotel workspace
  useEffect(() => {
    if (!authReady || !user || !activeRestaurantId || !activeBranchId) return;

    const unsubRest = onSnapshot(
      doc(db, 'restaurants', activeRestaurantId),
      (snap) => {
        setRestaurant(snap.exists() ? ({ id: snap.id, ...snap.data() } as RestaurantDoc) : null);
        setRestaurantChecked(true);
      },
      (err) => handleFirestoreError(err, OperationType.GET, `restaurants/${activeRestaurantId}`)
    );

    const unsubBranch = onSnapshot(
      doc(db, 'branches', activeBranchId),
      (snap) => {
        setBranch(snap.exists() ? ({ id: snap.id, ...snap.data() } as BranchDoc) : null);
      },
      (err) => handleFirestoreError(err, OperationType.GET, `branches/${activeBranchId}`)
    );

    const settingsDocId = getTenantSettingsDocId(activeRestaurantId);
    const unsubSettings = onSnapshot(
      doc(db, 'settings', settingsDocId),
      (snap) => {
        setSettings(snap.exists() ? ({ id: snap.id, ...snap.data() } as SettingsDoc) : null);
      },
      (err) => handleFirestoreError(err, OperationType.GET, `settings/${settingsDocId}`)
    );

    const unsubPlans = onSnapshot(
      collection(db, 'subscriptionPlans'),
      (snap) => {
        const list = snap.docs
          .map((d) => ({ id: d.id, ...d.data() } as SubscriptionPlanDoc))
          .sort((a, b) => a.monthlyPriceInr - b.monthlyPriceInr);
        setSubscriptionPlans(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'subscriptionPlans')
    );

    const unsubPlatformBilling = onSnapshot(
      doc(db, 'platformBilling', 'default'),
      (snap) => {
        setPlatformBilling(
          snap.exists() ? ({ id: snap.id, ...snap.data() } as PlatformBillingDoc) : null
        );
      },
      () => {
        setPlatformBilling(null);
      }
    );

    return () => {
      unsubRest();
      unsubBranch();
      unsubSettings();
      unsubPlans();
      unsubPlatformBilling();
    };
  }, [authReady, user, activeRestaurantId, activeBranchId]);

  // Conditional subscription listener (only permitted for Super Admin, Owner, or Manager)
  const canReadSubscription = Boolean(
    user &&
      activeRestaurantId &&
      (isSuperAdminUser || userRole === 'OWNER' || userRole === 'MANAGER' || isOwnerUser)
  );

  useEffect(() => {
    if (!canReadSubscription) {
      setSubscription(null);
      return;
    }
    const unsubSub = onSnapshot(
      doc(db, 'subscriptions', activeRestaurantId),
      (snap) => {
        setSubscription(
          snap.exists() ? ({ id: snap.id, ...snap.data() } as TenantSubscriptionDoc) : null
        );
      },
      (err) => handleFirestoreError(err, OperationType.GET, `subscriptions/${activeRestaurantId}`)
    );
    return () => unsubSub();
  }, [canReadSubscription, activeRestaurantId]);

  // Super Admin global hotel list for quick tenant switcher
  useEffect(() => {
    if (!authReady || !user || !isSuperAdminUser) {
      setAvailableRestaurants([]);
      return;
    }
    const unsubList = onSnapshot(
      collection(db, 'restaurants'),
      (snap) => {
        const list = snap.docs
          .map((d) => ({ id: d.id, ...d.data() } as RestaurantDoc))
          .sort((a, b) => a.name.localeCompare(b.name));
        setAvailableRestaurants(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'restaurants')
    );
    return () => unsubList();
  }, [authReady, user, isSuperAdminUser]);

  const environment: AppEnvironment = restaurant?.environment === 'LIVE' ? 'LIVE' : 'TEST';

  const availableTabs = useMemo<NavTab[]>(() => {
    if (!user) return [];

    if (userRole === 'CUSTOMER' && !isOwnerUser && !isSuperAdminUser) {
      return [{ id: 'CUSTOMER_PORTAL', label: 'Order Menu', primary: true }];
    }

    if (userRole === 'KITCHEN') {
      return [{ id: 'KITCHEN', label: 'Kitchen Display', primary: true }];
    }

    if (userRole === 'CASHIER') {
      return [
        { id: 'BILLING_POS', label: 'Billing POS', primary: true },
        { id: 'CUSTOMERS', label: 'Customers & Loyalty', primary: true },
      ];
    }

    if (userRole === 'MANAGER') {
      return [
        { id: 'MANAGER_FLOOR', label: 'Floor & Orders', primary: true },
        { id: 'KITCHEN', label: 'Kitchen', primary: true },
        { id: 'BILLING_POS', label: 'Billing POS', primary: true },
        { id: 'MENU', label: 'Menu', primary: true },
        { id: 'CUSTOMERS', label: 'Customers', primary: true },
      ];
    }

    if (userRole === 'BSS_SUPER_ADMIN' && !isOwnerUser) {
      const superTabs: NavTab[] = [
        { id: 'SUPER_ADMIN', label: 'Super Admin', primary: true },
        { id: 'SETTINGS', label: 'Configuration', primary: true },
      ];
      if (restaurant?.supportAccessGranted) {
        superTabs.push(
          { id: 'MANAGER_FLOOR', label: 'Floor & Orders', primary: true },
          { id: 'BILLING_POS', label: 'Billing POS', primary: true },
          { id: 'ANALYTICS', label: 'Reports', primary: true }
        );
      }
      return superTabs;
    }

    const ownerTabs: NavTab[] = [
      { id: 'MANAGER_FLOOR', label: 'Floor & Orders', primary: true },
      { id: 'KITCHEN', label: 'Kitchen', primary: true },
      { id: 'BILLING_POS', label: 'Billing POS', primary: true },
      { id: 'MENU', label: 'Menu', primary: true },
      { id: 'ANALYTICS', label: 'Analytics', primary: true },
      { id: 'SETTINGS', label: 'Admin', primary: true },
      { id: 'CUSTOMERS', label: 'Customers & Loyalty', primary: false },
      { id: 'CUSTOMER_PORTAL', label: 'Customer QR Portal', primary: false },
    ];
    if (isSuperAdminUser) {
      ownerTabs.push({ id: 'SUPER_ADMIN', label: 'BSS Super Admin', primary: false });
    }
    return ownerTabs;
  }, [user, userRole, isOwnerUser, isSuperAdminUser, restaurant?.supportAccessGranted]);

  useEffect(() => {
    if (availableTabs.length > 0 && !availableTabs.some((t) => t.id === activeModule)) {
      setActiveModule(availableTabs[0].id);
    }
  }, [availableTabs, activeModule]);

  function handleSwitchTenant(nextRestaurantId: string) {
    const nextBranchId = resolveDefaultBranchForRestaurant(nextRestaurantId);
    setActiveRestaurantId(nextRestaurantId);
    setActiveBranchId(nextBranchId);
    setBillingTargetTableId(undefined);
  }

  async function handleGoogleSignIn() {
    setSigningIn(true);
    setAuthError('');
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      const code = typeof err === 'object' && err !== null && 'code' in err ? String((err as { code?: unknown }).code) : '';
      const message = err instanceof Error ? err.message : 'Unable to sign in with Google.';
      if (code === 'auth/unauthorized-domain' || message.includes('auth/unauthorized-domain')) {
        const host = window.location.hostname || 'this domain';
        setAuthError(
          `Domain "${host}" is not authorized for Google Sign-In yet. Add "${host}" in Firebase Console -> Authentication -> Settings -> Authorized domains.`
        );
      } else if (!message.includes('popup-closed-by-user')) {
        setAuthError(message);
      }
    } finally {
      setSigningIn(false);
    }
  }

  async function handleSignOut() {
    try {
      sessionStorage.removeItem('myhotel_qr_table');
      sessionStorage.removeItem('myhotel_qr_token');
      sessionStorage.removeItem('myhotel_qr_restaurant');
      sessionStorage.removeItem('myhotel_qr_branch');
      sessionStorage.removeItem('meera_qr_table');
      sessionStorage.removeItem('meera_qr_token');
    } catch {
      // Ignore storage errors
    }
    await signOut(auth);
  }

  async function handleManualBootstrap() {
    if (!user) return;
    setBootstrapping(true);
    try {
      await bootstrapMeeraVegIfNeeded(user);
      const resolved = await ensureUserAndRole(user);
      setUserRole(resolved.role);
      setActiveRestaurantId(resolved.restaurantId);
      setActiveBranchId(resolved.branchId);
      setActiveModule('MANAGER_FLOOR');
    } finally {
      setBootstrapping(false);
    }
  }

  if (!authReady) {
    return (
      <div className="min-h-screen bg-[#F8F9FA] flex items-center justify-center p-6">
        <div className="text-center space-y-2">
          <div className="font-display text-xl font-bold text-zinc-900">{PLATFORM_NAME}</div>
          <p className="text-sm text-zinc-500">Connecting to cloud POS workspace...</p>
        </div>
      </div>
    );
  }

  if (!user) {
    const heroImage =
      publicBranding?.heroImageUrl || '/src/assets/images/meera_hero_dining_1795957103348.jpg';
    const displayHotelName =
      publicBranding?.restaurantName || (isQrEntry ? PLATFORM_NAME : PLATFORM_NAME);
    const displayBranchLabel =
      publicBranding?.branchLabel ||
      (isQrEntry ? 'Table QR Ordering' : 'Multi-Hotel Cloud POS & QR Ordering');
    const displayTagline =
      publicBranding?.tagline ||
      'Complete Hotel & Restaurant SaaS — table QR ordering, kitchen display, GST billing, Razorpay/UPI checkout, and loyalty rewards.';

    return (
      <div className="min-h-screen bg-[#F8F9FA] flex flex-col justify-center py-10 px-4 sm:px-6">
        <div className="max-w-5xl w-full mx-auto bg-white border border-zinc-200 rounded-2xl overflow-hidden grid grid-cols-1 lg:grid-cols-12">
          <div className="lg:col-span-6 relative min-h-[260px] lg:min-h-[540px] bg-zinc-900">
            <img
              src={heroImage}
              alt={displayHotelName}
              referrerPolicy="no-referrer"
              className="absolute inset-0 w-full h-full object-cover opacity-85"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-zinc-950/90 via-zinc-950/35 to-transparent" />
            <div className="relative h-full flex flex-col justify-between p-8 text-white">
              <div>
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md bg-white/15 backdrop-blur-sm border border-white/20 text-xs font-semibold tracking-wide text-amber-200">
                  <Building2 className="w-3.5 h-3.5" />
                  {PLATFORM_NAME} SaaS
                </span>
              </div>
              <div>
                <p className="text-xs font-semibold uppercase tracking-[0.2em] text-amber-300 mb-2">
                  {displayBranchLabel}
                </p>
                <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight">
                  {displayHotelName}
                </h1>
                <p className="text-sm text-zinc-200 mt-2 max-w-md leading-relaxed">
                  {displayTagline}
                </p>
              </div>
            </div>
          </div>

          <div className="lg:col-span-6 p-8 sm:p-10 flex flex-col justify-between">
            <div className="space-y-6">
              <div>
                <div className="text-xs font-semibold uppercase tracking-wider text-[#1B4D3E] mb-1">
                  {PLATFORM_NAME} Platform
                </div>
                <h2 className="font-display text-2xl font-bold text-zinc-900">
                  {isQrEntry ? 'Continue to Digital Menu' : `Sign in to ${PLATFORM_NAME}`}
                </h2>
                <p className="text-sm text-zinc-500 mt-1">
                  {isQrEntry
                    ? 'Verify your account in one tap to browse the menu, place orders for your table, and track live kitchen status.'
                    : 'Access your hotel workspace — Owner, Manager, Cashier, Kitchen Display, or launch a new hotel subscription.'}
                </p>
              </div>

              {isQrEntry && initialTableId && (
                <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-sm text-emerald-900">
                  <div className="font-semibold">QR Table Session Detected</div>
                  <div className="text-xs text-emerald-700 mt-0.5 font-mono">
                    Table ID: {initialTableId.toUpperCase()}
                    {publicBranding?.restaurantName ? ` · ${publicBranding.restaurantName}` : ''}
                  </div>
                </div>
              )}

              {!isQrEntry && (
                <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 leading-relaxed">
                  <span className="font-semibold">Own a Hotel?</span> Sign in with Google to launch your 14-day free trial on{' '}
                  <span className="font-semibold">{PLATFORM_NAME}</span> with instant table QR codes, kitchen display, and GST billing.
                </div>
              )}

              {authError && (
                <div className="p-3.5 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700">
                  {authError}
                </div>
              )}

              <button
                type="button"
                disabled={signingIn}
                onClick={handleGoogleSignIn}
                className="w-full flex items-center justify-center gap-3 px-5 py-3.5 bg-zinc-900 hover:bg-zinc-800 disabled:opacity-60 text-white font-semibold text-sm rounded-xl transition-colors cursor-pointer"
              >
                <UtensilsCrossed className="w-4 h-4 text-amber-300" />
                {signingIn ? 'Signing in...' : 'Continue with Google'}
              </button>

              {publicBranding && (
                <div className="pt-4 border-t border-zinc-100 space-y-3 text-xs text-zinc-600">
                  {publicBranding.address && (
                    <div className="flex items-start gap-2.5">
                      <MapPin className="w-4 h-4 text-zinc-400 shrink-0 mt-0.5" />
                      <span>{publicBranding.address}</span>
                    </div>
                  )}
                  {publicBranding.phone && (
                    <div className="flex items-center gap-2.5">
                      <Phone className="w-4 h-4 text-zinc-400 shrink-0" />
                      <span className="font-mono">{publicBranding.phone}</span>
                    </div>
                  )}
                  {(publicBranding.lunchHours || publicBranding.dinnerHours) && (
                    <div className="flex items-center gap-2.5">
                      <Clock className="w-4 h-4 text-zinc-400 shrink-0" />
                      <span>
                        {[
                          publicBranding.lunchHours ? `Lunch ${publicBranding.lunchHours}` : '',
                          publicBranding.dinnerHours ? `Dinner ${publicBranding.dinnerHours}` : '',
                        ]
                          .filter(Boolean)
                          .join(' · ')}{' '}
                        (IST)
                      </span>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="mt-8 pt-4 border-t border-zinc-100 flex items-center justify-between text-xs text-zinc-400">
              <span>Currency: INR (₹) · Timezone: Asia/Kolkata</span>
              <span className="inline-flex items-center gap-1">
                <ShieldCheck className="w-3.5 h-3.5" />
                Verified Access
              </span>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (roleLoading || !restaurantChecked) {
    return (
      <div className="min-h-screen bg-[#F8F9FA] flex items-center justify-center p-6">
        <div className="bg-white border border-zinc-200 rounded-xl px-8 py-6 text-center space-y-2">
          <div className="font-display text-lg font-semibold text-zinc-900">
            Loading {PLATFORM_NAME} Workspace
          </div>
          <p className="text-sm text-zinc-500">Verifying hotel profile, subscription, and role permissions...</p>
        </div>
      </div>
    );
  }

  const effectiveSubStatus = subscription?.status || restaurant?.subscriptionStatus;
  const trialDaysLeft = getSubscriptionDaysLeft(subscription?.expiresAt);
  const isTrialExpired = subscription?.status === 'TRIAL' && trialDaysLeft <= 0;
  const isSuspendedForUser =
    (effectiveSubStatus === 'SUSPENDED' || effectiveSubStatus === 'CANCELLED' || isTrialExpired) &&
    !isSuperAdminUser;

  if (isSuspendedForUser) {
    return (
      <div className="min-h-screen bg-[#F8F9FA] flex items-center justify-center p-6">
        <div className="max-w-lg w-full bg-white border border-red-200 rounded-2xl p-8 space-y-5">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-red-50 border border-red-200 flex items-center justify-center shrink-0">
              <AlertTriangle className="w-5 h-5 text-red-600" />
            </div>
            <div>
              <div className="text-xs font-semibold uppercase tracking-wider text-red-600">
                {isTrialExpired ? '14-Day Trial Expired' : `Subscription ${effectiveSubStatus}`}
              </div>
              <h1 className="font-display text-xl font-bold text-zinc-900 mt-0.5">
                {restaurant?.name || PLATFORM_NAME} Workspace Paused
              </h1>
              <p className="text-sm text-zinc-600 mt-1.5">
                {isQrEntry
                  ? 'Digital QR ordering for this hotel is temporarily unavailable. Please contact hotel staff for assistance.'
                  : isOwnerUser
                    ? `Your hotel trial or subscription on ${PLATFORM_NAME} needs renewal. Scan the official UPI QR (${platformBilling?.saasUpiId || SAAS_ADMIN_UPI_ID}) and submit your UTR to auto-start your selected plan immediately.`
                    : `This hotel subscription on ${PLATFORM_NAME} is currently ${isTrialExpired ? 'expired' : effectiveSubStatus?.toLowerCase()}. Please ask the hotel owner to renew the subscription.`}
              </p>
            </div>
          </div>

          <div className="p-4 rounded-xl bg-zinc-50 border border-zinc-200 text-xs text-zinc-600 space-y-1">
            <div>
              Signed in as: <span className="font-semibold text-zinc-900">{user.email}</span>
            </div>
            {subscription?.planName && (
              <div>
                Selected Plan: <span className="font-semibold text-zinc-900">{subscription.planName} ({subscription.billingCycle})</span>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2.5">
            {isOwnerUser && !isQrEntry && (
              <button
                type="button"
                onClick={() => setSubscriptionCheckoutOpen(true)}
                className="inline-flex items-center gap-2 px-4 py-2.5 bg-[#1B4D3E] hover:bg-[#153e32] text-white text-sm font-semibold rounded-xl cursor-pointer"
              >
                <QrCode className="w-4 h-4" />
                Pay via UPI QR &amp; Activate
              </button>
            )}
            <button
              type="button"
              onClick={handleSignOut}
              className="inline-flex items-center gap-2 px-4 py-2.5 border border-zinc-300 text-zinc-700 text-sm font-medium rounded-xl hover:bg-zinc-50 cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
              Sign Out
            </button>
          </div>
        </div>

        {subscriptionCheckoutOpen && (
          <SubscriptionCheckoutModal
            user={user}
            restaurantId={activeRestaurantId}
            restaurant={restaurant}
            subscription={subscription}
            plans={subscriptionPlans}
            platformBilling={platformBilling}
            onClose={() => setSubscriptionCheckoutOpen(false)}
          />
        )}
      </div>
    );
  }

  if (!restaurant && !isQrEntry) {
    return (
      <div className="min-h-screen bg-[#F8F9FA] flex items-center justify-center p-6">
        <div className="max-w-lg w-full bg-white border border-zinc-200 rounded-2xl p-8 space-y-5">
          {isSuperAdminUser ? (
            <>
              <div>
                <div className="text-xs font-semibold uppercase tracking-wider text-[#1B4D3E] mb-1">
                  {PLATFORM_NAME} Platform Setup
                </div>
                <h1 className="font-display text-2xl font-bold text-zinc-900">
                  Initialize Founding Branch or Launch a Hotel
                </h1>
                <p className="text-sm text-zinc-600 mt-1">
                  Set up the founding Meera Veg Hadapsar branch with default GST, loyalty, and Tables 01–08, or onboard a new hotel subscriber on {PLATFORM_NAME}.
                </p>
              </div>
              <div className="p-4 rounded-xl bg-zinc-50 border border-zinc-200 text-xs text-zinc-600 space-y-1">
                <div>
                  Signed in as: <span className="font-semibold text-zinc-900">{user.email}</span>
                </div>
                <div>Default Mode: TEST MODE (Safe staging before Live switch)</div>
              </div>
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
                <button
                  type="button"
                  disabled={bootstrapping}
                  onClick={handleManualBootstrap}
                  className="flex-1 inline-flex items-center justify-center gap-2 px-5 py-3 bg-[#1B4D3E] hover:bg-[#153e32] disabled:opacity-60 text-white text-sm font-semibold rounded-xl transition-colors cursor-pointer"
                >
                  <Sparkles className="w-4 h-4" />
                  {bootstrapping ? 'Initializing...' : 'Initialize Founding Meera Veg Branch'}
                </button>
                <button
                  type="button"
                  onClick={() => setOnboardingOpen(true)}
                  className="inline-flex items-center justify-center gap-2 px-4 py-3 bg-zinc-900 hover:bg-zinc-800 text-white text-sm font-semibold rounded-xl transition-colors cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  Launch New Hotel
                </button>
              </div>
              <div className="pt-2 flex justify-end">
                <button
                  type="button"
                  onClick={handleSignOut}
                  className="px-4 py-2 border border-zinc-300 text-zinc-700 text-xs font-medium rounded-lg hover:bg-zinc-50 cursor-pointer"
                >
                  Sign Out
                </button>
              </div>
            </>
          ) : (
            <>
              <div>
                <div className="text-xs font-semibold uppercase tracking-wider text-[#1B4D3E] mb-1">
                  {PLATFORM_NAME} Cloud POS
                </div>
                <h1 className="font-display text-2xl font-bold text-zinc-900">
                  Welcome to {PLATFORM_NAME}
                </h1>
                <p className="text-sm text-zinc-600 mt-1">
                  Launch your hotel or restaurant on {PLATFORM_NAME} with a 14-day free trial — includes table QR ordering, kitchen display, GST billing, and customer loyalty.
                </p>
              </div>
              <div className="p-4 rounded-xl bg-zinc-50 border border-zinc-200 text-xs text-zinc-600 space-y-1">
                <div>
                  Signed in as: <span className="font-semibold text-zinc-900">{user.email}</span>
                </div>
                <div>Includes: Instant Tables 01–08 QR Codes · GST Receipts · Kitchen KDS</div>
              </div>
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
                <button
                  type="button"
                  onClick={() => setOnboardingOpen(true)}
                  className="flex-1 inline-flex items-center justify-center gap-2 px-5 py-3 bg-[#1B4D3E] hover:bg-[#153e32] text-white text-sm font-semibold rounded-xl transition-colors cursor-pointer"
                >
                  <Building2 className="w-4 h-4" />
                  Launch Your Hotel (14-Day Free Trial)
                </button>
                <button
                  type="button"
                  onClick={handleSignOut}
                  className="px-4 py-3 border border-zinc-300 text-zinc-700 text-sm font-medium rounded-xl hover:bg-zinc-50 cursor-pointer"
                >
                  Sign Out
                </button>
              </div>
            </>
          )}
        </div>

        {onboardingOpen && (
          <HotelOnboardingModal
            user={user}
            plans={subscriptionPlans}
            isSuperAdminMode={isSuperAdminUser}
            onClose={() => setOnboardingOpen(false)}
            onSuccess={({ restaurantId: newRestId, branchId: newBranchId }) => {
              setOnboardingOpen(false);
              setActiveRestaurantId(newRestId);
              setActiveBranchId(newBranchId);
              if (!isSuperAdminUser) {
                setUserRole('OWNER');
              }
              setActiveModule('MANAGER_FLOOR');
            }}
          />
        )}
      </div>
    );
  }

  const primaryTabs = availableTabs.filter((t) => t.primary);
  const secondaryTabs = availableTabs.filter((t) => !t.primary);
  const showStaffShell = !(userRole === 'CUSTOMER' && !isOwnerUser && !isSuperAdminUser);
  const canLaunchHotel =
    !isQrEntry && (isSuperAdminUser || isOwnerUser || userRole === 'CUSTOMER');

  return (
    <div className="min-h-screen bg-[#F8F9FA] text-zinc-900 flex flex-col">
      {/* Strict 3-Zone Top Bar */}
      <header className="sticky top-0 z-40 h-16 bg-white border-b border-zinc-200 print:hidden">
        <div className="max-w-7xl mx-auto h-full px-4 sm:px-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 shrink-0">
            <Building2 className="w-5 h-5 text-[#1B4D3E]" />
            <span className="font-display text-lg font-bold tracking-tight text-zinc-900 whitespace-nowrap">
              {PLATFORM_NAME}
            </span>
          </div>

          {showStaffShell && (
            <nav className="hidden md:flex items-center gap-1 overflow-x-auto">
              {primaryTabs.map((tab) => {
                const isActive = activeModule === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveModule(tab.id)}
                    className={`px-3 py-2 text-sm font-medium whitespace-nowrap rounded-lg transition-colors cursor-pointer ${
                      isActive
                        ? 'bg-zinc-900 text-white'
                        : 'text-zinc-600 hover:text-zinc-900 hover:bg-zinc-100'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </nav>
          )}

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => setBriefingOpenSignal((s) => s + 1)}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-[#1B4D3E] bg-emerald-50 border border-emerald-200 rounded-lg hover:bg-emerald-100 whitespace-nowrap cursor-pointer"
            >
              <Bell className="w-3.5 h-3.5" />
              <span>
                {showStaffShell && activeModule !== 'CUSTOMER_PORTAL'
                  ? 'Work Briefing'
                  : 'Orders & Offers'}
              </span>
            </button>
            <button
              type="button"
              onClick={handleSignOut}
              className="inline-flex items-center gap-2 px-3.5 py-2 text-sm font-medium text-zinc-700 border border-zinc-200 rounded-lg hover:bg-zinc-50 whitespace-nowrap cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
              <span>Sign Out</span>
            </button>
          </div>
        </div>
      </header>

      {/* Operational Context Sub-Bar */}
      {showStaffShell && (
        <div className="bg-white border-b border-zinc-200 print:hidden">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-2 text-zinc-600">
              <span
                className={`font-semibold ${
                  environment === 'LIVE' ? 'text-emerald-700' : 'text-amber-700'
                }`}
              >
                {environment} MODE
              </span>
              <span className="text-zinc-300">·</span>
              <span className="font-semibold text-zinc-900">
                {restaurant?.name || publicBranding?.restaurantName || PLATFORM_NAME}
              </span>
              {branch?.name && (
                <>
                  <span className="text-zinc-300">·</span>
                  <span>{branch.name}</span>
                </>
              )}
              <span className="text-zinc-300">·</span>
              <span className="font-mono">{istClock} IST</span>
              <span className="text-zinc-300">·</span>
              <span className="font-medium text-zinc-800">
                {user.email} ({userRole})
              </span>
            </div>

            <div className="flex items-center gap-2 overflow-x-auto">
              {isSuperAdminUser && availableRestaurants.length > 0 && (
                <select
                  aria-label="Switch Active Hotel"
                  value={activeRestaurantId}
                  onChange={(e) => handleSwitchTenant(e.target.value)}
                  className="px-2.5 py-1 text-xs font-medium bg-zinc-50 border border-zinc-300 rounded-md text-zinc-800 focus:outline-none focus:ring-2 focus:ring-[#1B4D3E]/25"
                >
                  {availableRestaurants.map((r) => (
                    <option key={r.restaurantId} value={r.restaurantId}>
                      {r.name} ({r.subscriptionStatus || 'TRIAL'})
                    </option>
                  ))}
                </select>
              )}

              {canLaunchHotel && (
                <button
                  type="button"
                  onClick={() => setOnboardingOpen(true)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md font-semibold bg-[#1B4D3E] text-white hover:bg-[#153e32] whitespace-nowrap cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Launch Hotel</span>
                </button>
              )}

              {/* Mobile primary nav fallback */}
              <div className="flex md:hidden items-center gap-1.5">
                {primaryTabs.map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveModule(tab.id)}
                    className={`px-2.5 py-1 rounded-md font-medium whitespace-nowrap ${
                      activeModule === tab.id
                        ? 'bg-zinc-900 text-white'
                        : 'bg-zinc-100 text-zinc-700'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {secondaryTabs.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveModule(tab.id)}
                  className={`px-2.5 py-1 rounded-md font-medium whitespace-nowrap transition-colors cursor-pointer ${
                    activeModule === tab.id
                      ? 'bg-[#1B4D3E] text-white'
                      : 'text-zinc-600 hover:text-zinc-900 hover:bg-zinc-100'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Owner Trial / Renewal Countdown Banner */}
      {showStaffShell &&
        isOwnerUser &&
        !isSuperAdminUser &&
        subscription &&
        (subscription.status === 'TRIAL' || subscription.status === 'PAST_DUE') &&
        trialDaysLeft <= 7 && (
          <div className="bg-amber-50 border-b border-amber-200 print:hidden">
            <div className="max-w-7xl mx-auto px-4 sm:px-6 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-950">
              <div>
                <span className="font-semibold">
                  {subscription.status === 'TRIAL'
                    ? `Trial expires in ${Math.max(0, trialDaysLeft)} day(s)`
                    : 'Subscription renewal due'}
                </span>{' '}
                · Scan UPI QR (<span className="font-mono font-semibold">{platformBilling?.saasUpiId || SAAS_ADMIN_UPI_ID}</span>) to auto-start your{' '}
                <strong>{subscription.planName}</strong> plan without interruption.
              </div>
              <button
                type="button"
                onClick={() => setSubscriptionCheckoutOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md bg-[#1B4D3E] hover:bg-[#153e32] text-white font-semibold whitespace-nowrap cursor-pointer"
              >
                <QrCode className="w-3.5 h-3.5" />
                Pay via UPI QR &amp; Activate
              </button>
            </div>
          </div>
        )}

      {/* Active Workspace Module */}
      <main className="flex-1">
        {activeModule === 'CUSTOMER_PORTAL' && (
          <CustomerPortal
            restaurantId={activeRestaurantId}
            branchId={activeBranchId}
            restaurant={restaurant}
            branch={branch}
            publicBranding={publicBranding}
            onTenantDetected={(detectedRestId, detectedBranchId) => {
              setActiveRestaurantId(detectedRestId);
              setActiveBranchId(detectedBranchId);
            }}
            user={user}
            userRole={userRole}
            environment={environment}
            settings={settings}
            initialTableId={initialTableId}
            initialQrToken={initialQrToken}
          />
        )}

        {activeModule === 'MANAGER_FLOOR' && (
          <ManagerDashboard
            restaurantId={activeRestaurantId}
            branchId={activeBranchId}
            restaurantName={restaurant?.name}
            user={user}
            userRole={userRole}
            environment={environment}
            settings={settings}
            onOpenBillingForTable={(tableId) => {
              setBillingTargetTableId(tableId);
              setActiveModule('BILLING_POS');
            }}
          />
        )}

        {activeModule === 'KITCHEN' && (
          <KitchenDisplay restaurantId={activeRestaurantId} environment={environment} />
        )}

        {activeModule === 'BILLING_POS' && (
          <BillingCashierPos
            restaurantId={activeRestaurantId}
            branchId={activeBranchId}
            user={user}
            userRole={userRole}
            environment={environment}
            restaurant={restaurant}
            branch={branch}
            settings={settings}
            initialTableId={billingTargetTableId}
          />
        )}

        {activeModule === 'MENU' && (
          <MenuManagement
            restaurantId={activeRestaurantId}
            branchId={activeBranchId}
            restaurant={restaurant}
            user={user}
            userRole={userRole}
            environment={environment}
          />
        )}

        {activeModule === 'CUSTOMERS' && (
          <CustomersLoyalty restaurantId={activeRestaurantId} environment={environment} />
        )}

        {activeModule === 'ANALYTICS' && (
          <OwnerAnalytics
            restaurantId={activeRestaurantId}
            restaurantName={restaurant?.name}
            branchLabel={branch?.name}
            environment={environment}
          />
        )}

        {activeModule === 'SETTINGS' && (
          <AdminSettings
            restaurantId={activeRestaurantId}
            branchId={activeBranchId}
            user={user}
            userRole={userRole}
            environment={environment}
            restaurant={restaurant}
            branch={branch}
            settings={settings}
            publicBranding={publicBranding}
            subscription={subscription}
            onOpenSubscriptionCheckout={() => setSubscriptionCheckoutOpen(true)}
          />
        )}

        {activeModule === 'SUPER_ADMIN' && (
          <SuperAdminConsole
            user={user}
            environment={environment}
            restaurant={restaurant}
            activeRestaurantId={activeRestaurantId}
            onSwitchTenant={handleSwitchTenant}
          />
        )}
      </main>

      <RoleAutoPopupCenter
        restaurantId={activeRestaurantId}
        user={user}
        userRole={userRole}
        isOwnerUser={isOwnerUser}
        isSuperAdminUser={isSuperAdminUser}
        activeModule={activeModule}
        environment={environment}
        restaurant={restaurant}
        settings={settings}
        subscription={subscription}
        plans={subscriptionPlans}
        briefingOpenSignal={briefingOpenSignal}
        onNavigateModule={(mod, targetTableId) => {
          if (targetTableId) setBillingTargetTableId(targetTableId);
          setActiveModule(mod as ActiveModule);
        }}
        onOpenSubscriptionCheckout={() => setSubscriptionCheckoutOpen(true)}
      />

      {onboardingOpen && (
        <HotelOnboardingModal
          user={user}
          plans={subscriptionPlans}
          isSuperAdminMode={isSuperAdminUser}
          onClose={() => setOnboardingOpen(false)}
          onSuccess={({ restaurantId: newRestId, branchId: newBranchId }) => {
            setOnboardingOpen(false);
            setActiveRestaurantId(newRestId);
            setActiveBranchId(newBranchId);
            if (!isSuperAdminUser) {
              setUserRole('OWNER');
            }
            setActiveModule('MANAGER_FLOOR');
          }}
        />
      )}

      {subscriptionCheckoutOpen && (
        <SubscriptionCheckoutModal
          user={user}
          restaurantId={activeRestaurantId}
          restaurant={restaurant}
          subscription={subscription}
          plans={subscriptionPlans}
          platformBilling={platformBilling}
          onClose={() => setSubscriptionCheckoutOpen(false)}
        />
      )}
    </div>
  );
}
