import React, { useEffect, useMemo, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import { doc, getDoc, onSnapshot } from 'firebase/firestore';
import { Clock, LogOut, MapPin, Phone, ShieldCheck, Sparkles, UtensilsCrossed } from 'lucide-react';
import { auth, db, googleProvider, handleFirestoreError, OperationType } from './firebase';
import {
  type AppEnvironment,
  type BranchDoc,
  type PublicBrandingDoc,
  type RestaurantDoc,
  type SettingsDoc,
  type UserRole,
  BRANCH_ID,
  formatDateTimeIST,
  RESTAURANT_ID,
  SUPER_ADMIN_EMAIL,
  toDateObj,
} from './types';
import { bootstrapMeeraVegIfNeeded, ensureUserAndRole, syncPublicBranding } from './services/posService';
import { CustomerPortal } from './components/CustomerPortal';
import { ManagerDashboard } from './components/ManagerDashboard';
import { KitchenDisplay } from './components/KitchenDisplay';
import { BillingCashierPos } from './components/BillingCashierPos';
import { MenuManagement } from './components/MenuManagement';
import { CustomersLoyalty } from './components/CustomersLoyalty';
import { OwnerAnalytics } from './components/OwnerAnalytics';
import { AdminSettings } from './components/AdminSettings';
import { SuperAdminConsole } from './components/SuperAdminConsole';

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

const DEFAULT_BRANDING: PublicBrandingDoc = {
  id: 'default',
  restaurantId: RESTAURANT_ID,
  branchId: BRANCH_ID,
  restaurantName: 'Meera Veg',
  branchLabel: 'Hadapsar, Pune',
  tagline: 'Authentic Indian Vegetarian Dining — complete QR ordering, kitchen display, GST billing, and customer loyalty platform.',
  address: 'Survey No 11/1, Neelkamal Building, Gadital, Hadapsar, Pune, Maharashtra 411028',
  phone: '+91 8481813000',
  lunchHours: '7:30 AM – 3:00 PM',
  dinnerHours: '5:30 PM – 11:00 PM',
  heroImageUrl: '/src/assets/images/meera_hero_dining_1795957103348.jpg',
  logoUrl: '',
  website: 'https://meeraveg.in/',
  status: 'ACTIVE',
  createdBy: 'system',
};

const BRANDING_CACHE_KEY = 'mv_public_branding_v1';

export default function App() {
  const urlParams = useMemo(() => new URLSearchParams(window.location.search), []);
  const isQrEntry = urlParams.get('mode') === 'qr';
  const initialTableId = urlParams.get('table') || undefined;
  const initialQrToken = urlParams.get('token') || undefined;

  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authError, setAuthError] = useState('');
  const [signingIn, setSigningIn] = useState(false);

  const [userRole, setUserRole] = useState<UserRole>('CUSTOMER');
  const [roleLoading, setRoleLoading] = useState(false);

  const [restaurant, setRestaurant] = useState<RestaurantDoc | null>(null);
  const [branch, setBranch] = useState<BranchDoc | null>(null);
  const [settings, setSettings] = useState<SettingsDoc | null>(null);
  const [publicBranding, setPublicBranding] = useState<PublicBrandingDoc | null>(() => {
    try {
      const raw = window.localStorage.getItem(BRANDING_CACHE_KEY);
      return raw ? (JSON.parse(raw) as PublicBrandingDoc) : null;
    } catch {
      return null;
    }
  });
  const [publicBrandingChecked, setPublicBrandingChecked] = useState(false);
  const [restaurantChecked, setRestaurantChecked] = useState(false);
  const [bootstrapping, setBootstrapping] = useState(false);

  const [activeModule, setActiveModule] = useState<ActiveModule>(
    isQrEntry ? 'CUSTOMER_PORTAL' : 'MANAGER_FLOOR'
  );
  const [billingTargetTableId, setBillingTargetTableId] = useState<string | undefined>(undefined);
  const [istClock, setIstClock] = useState(() => formatDateTimeIST(new Date()));

  useEffect(() => {
    const timer = window.setInterval(() => {
      setIstClock(formatDateTimeIST(new Date()));
    }, 30000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const unsubBrand = onSnapshot(
      doc(db, 'publicBranding', 'default'),
      (snap) => {
        setPublicBrandingChecked(true);
        if (snap.exists()) {
          const data = { id: snap.id, ...snap.data() } as PublicBrandingDoc;
          setPublicBranding(data);
          try {
            window.localStorage.setItem(BRANDING_CACHE_KEY, JSON.stringify(data));
          } catch {
            // Ignore storage quota issues
          }
        }
      },
      () => {
        setPublicBrandingChecked(true);
      }
    );

    const unsub = onAuthStateChanged(auth, (firebaseUser) => {
      setUser(firebaseUser);
      setAuthReady(true);
      if (!firebaseUser) {
        setRestaurant(null);
        setBranch(null);
        setSettings(null);
        setRestaurantChecked(false);
      }
    });
    return () => {
      unsubBrand();
      unsub();
    };
  }, []);

  useEffect(() => {
    if (!authReady || !user) return;
    let active = true;

    async function initSession() {
      setRoleLoading(true);
      try {
        const current = user!;
        const restRef = doc(db, 'restaurants', RESTAURANT_ID);
        const restSnap = await getDoc(restRef);

        if (!restSnap.exists() && current.email?.toLowerCase() === SUPER_ADMIN_EMAIL.toLowerCase()) {
          await bootstrapMeeraVegIfNeeded(current);
        }

        const resolvedRole = await ensureUserAndRole(current);
        if (!active) return;

        setUserRole(resolvedRole);
        setRestaurantChecked(true);

        if (isQrEntry) {
          setActiveModule('CUSTOMER_PORTAL');
        } else if (resolvedRole === 'CUSTOMER') {
          setActiveModule('CUSTOMER_PORTAL');
        } else if (resolvedRole === 'KITCHEN') {
          setActiveModule('KITCHEN');
        } else if (resolvedRole === 'CASHIER') {
          setActiveModule('BILLING_POS');
        } else if (resolvedRole === 'BSS_SUPER_ADMIN') {
          setActiveModule(
            restSnap.exists() && restSnap.data()?.ownerUid === current.uid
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

    const unsubRest = onSnapshot(
      doc(db, 'restaurants', RESTAURANT_ID),
      (snap) => {
        setRestaurant(snap.exists() ? ({ id: snap.id, ...snap.data() } as RestaurantDoc) : null);
        setRestaurantChecked(true);
      },
      (err) => handleFirestoreError(err, OperationType.GET, `restaurants/${RESTAURANT_ID}`)
    );

    const unsubBranch = onSnapshot(
      doc(db, 'branches', BRANCH_ID),
      (snap) => {
        setBranch(snap.exists() ? ({ id: snap.id, ...snap.data() } as BranchDoc) : null);
      },
      (err) => handleFirestoreError(err, OperationType.GET, `branches/${BRANCH_ID}`)
    );

    const unsubSettings = onSnapshot(
      doc(db, 'settings', 'default'),
      (snap) => {
        setSettings(snap.exists() ? ({ id: snap.id, ...snap.data() } as SettingsDoc) : null);
      },
      (err) => handleFirestoreError(err, OperationType.GET, 'settings/default')
    );

    return () => {
      active = false;
      unsubRest();
      unsubBranch();
      unsubSettings();
    };
  }, [authReady, user, isQrEntry]);

  const environment: AppEnvironment = restaurant?.environment === 'LIVE' ? 'LIVE' : 'TEST';
  const isSuperAdminUser =
    user?.email?.toLowerCase() === SUPER_ADMIN_EMAIL.toLowerCase() || userRole === 'BSS_SUPER_ADMIN';
  const isOwnerUser = userRole === 'OWNER' || (restaurant?.ownerUid === user?.uid && Boolean(user?.uid));

  // Sync restaurant/branch branding to publicBranding/default if edited directly in Firebase Console
  useEffect(() => {
    if (!user || !restaurant || !branch || !publicBrandingChecked) return;
    if (!(isOwnerUser || userRole === 'MANAGER' || isSuperAdminUser)) return;

    const restUpdatedMs = restaurant.updatedAt ? toDateObj(restaurant.updatedAt).getTime() : 0;
    const branchUpdatedMs = branch.updatedAt ? toDateObj(branch.updatedAt).getTime() : 0;
    const pubUpdatedMs = publicBranding?.updatedAt ? toDateObj(publicBranding.updatedAt).getTime() : 0;

    if (!publicBranding || restUpdatedMs > pubUpdatedMs + 2000 || branchUpdatedMs > pubUpdatedMs + 2000) {
      void syncPublicBranding({
        actorUid: user.uid,
        restaurantName: restaurant.name,
        branchLabel: branch.name || 'Hadapsar, Pune',
        tagline: restaurant.tagline || DEFAULT_BRANDING.tagline,
        address: branch.address || DEFAULT_BRANDING.address,
        phone: branch.phone || DEFAULT_BRANDING.phone,
        lunchHours: branch.lunchHours || DEFAULT_BRANDING.lunchHours,
        dinnerHours: branch.dinnerHours || DEFAULT_BRANDING.dinnerHours,
        heroImageUrl: restaurant.heroImageUrl || publicBranding?.heroImageUrl || DEFAULT_BRANDING.heroImageUrl,
        logoUrl: restaurant.logoUrl || publicBranding?.logoUrl || '',
        website: restaurant.website || DEFAULT_BRANDING.website,
      });
    }
  }, [user, restaurant, branch, publicBranding, publicBrandingChecked, isOwnerUser, userRole, isSuperAdminUser]);

  const effectiveBranding = useMemo<PublicBrandingDoc>(() => {
    const pubUpdatedMs = publicBranding?.updatedAt ? toDateObj(publicBranding.updatedAt).getTime() : 0;
    const restUpdatedMs = restaurant?.updatedAt ? toDateObj(restaurant.updatedAt).getTime() : 0;
    const branchUpdatedMs = branch?.updatedAt ? toDateObj(branch.updatedAt).getTime() : 0;
    const preferPublic = pubUpdatedMs >= Math.max(restUpdatedMs, branchUpdatedMs) && Boolean(publicBranding);

    return {
      ...DEFAULT_BRANDING,
      ...publicBranding,
      restaurantName:
        (preferPublic ? publicBranding?.restaurantName : restaurant?.name) ||
        publicBranding?.restaurantName ||
        restaurant?.name ||
        DEFAULT_BRANDING.restaurantName,
      branchLabel:
        (preferPublic ? publicBranding?.branchLabel : branch?.name) ||
        publicBranding?.branchLabel ||
        branch?.name ||
        DEFAULT_BRANDING.branchLabel,
      tagline:
        (preferPublic ? publicBranding?.tagline : restaurant?.tagline) ||
        publicBranding?.tagline ||
        restaurant?.tagline ||
        DEFAULT_BRANDING.tagline,
      address:
        (preferPublic ? publicBranding?.address : branch?.address) ||
        publicBranding?.address ||
        branch?.address ||
        DEFAULT_BRANDING.address,
      phone:
        (preferPublic ? publicBranding?.phone : branch?.phone) ||
        publicBranding?.phone ||
        branch?.phone ||
        DEFAULT_BRANDING.phone,
      lunchHours:
        (preferPublic ? publicBranding?.lunchHours : branch?.lunchHours) ||
        publicBranding?.lunchHours ||
        branch?.lunchHours ||
        DEFAULT_BRANDING.lunchHours,
      dinnerHours:
        (preferPublic ? publicBranding?.dinnerHours : branch?.dinnerHours) ||
        publicBranding?.dinnerHours ||
        branch?.dinnerHours ||
        DEFAULT_BRANDING.dinnerHours,
      heroImageUrl:
        (preferPublic ? publicBranding?.heroImageUrl : restaurant?.heroImageUrl) ||
        publicBranding?.heroImageUrl ||
        restaurant?.heroImageUrl ||
        DEFAULT_BRANDING.heroImageUrl,
      logoUrl:
        (preferPublic ? publicBranding?.logoUrl : restaurant?.logoUrl) ||
        publicBranding?.logoUrl ||
        restaurant?.logoUrl ||
        '',
    };
  }, [publicBranding, restaurant, branch]);

  useEffect(() => {
    document.title = `${effectiveBranding.restaurantName} — Smart Restaurant Management & QR Ordering`;
  }, [effectiveBranding.restaurantName]);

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

    // OWNER (or Super Admin acting as initial branch Owner)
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

  async function handleGoogleSignIn() {
    setSigningIn(true);
    setAuthError('');
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to sign in with Google.';
      if (!message.includes('popup-closed-by-user')) {
        setAuthError(message);
      }
    } finally {
      setSigningIn(false);
    }
  }

  async function handleSignOut() {
    await signOut(auth);
  }

  async function handleManualBootstrap() {
    if (!user) return;
    setBootstrapping(true);
    try {
      await bootstrapMeeraVegIfNeeded(user);
      const role = await ensureUserAndRole(user);
      setUserRole(role);
      setActiveModule('MANAGER_FLOOR');
    } finally {
      setBootstrapping(false);
    }
  }

  if (!authReady) {
    return (
      <div className="min-h-screen bg-[#F8F9FA] flex items-center justify-center p-6">
        <div className="text-center space-y-2">
          <div className="font-display text-xl font-bold text-zinc-900">{effectiveBranding.restaurantName}</div>
          <p className="text-sm text-zinc-500">Connecting to restaurant system...</p>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="min-h-screen bg-[#F8F9FA] flex flex-col justify-center py-10 px-4 sm:px-6">
        <div className="max-w-5xl w-full mx-auto bg-white border border-zinc-200 rounded-2xl overflow-hidden grid grid-cols-1 lg:grid-cols-12">
          <div className="lg:col-span-6 relative min-h-[260px] lg:min-h-[540px] bg-zinc-900">
            <img
              src={effectiveBranding.heroImageUrl || DEFAULT_BRANDING.heroImageUrl}
              alt={`${effectiveBranding.restaurantName} — ${effectiveBranding.branchLabel}`}
              referrerPolicy="no-referrer"
              className="absolute inset-0 w-full h-full object-cover opacity-85"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-zinc-950/90 via-zinc-950/35 to-transparent" />
            <div className="relative h-full flex flex-col justify-end p-8 text-white">
              {effectiveBranding.logoUrl && (
                <img
                  src={effectiveBranding.logoUrl}
                  alt={effectiveBranding.restaurantName}
                  referrerPolicy="no-referrer"
                  className="w-12 h-12 rounded-xl object-cover border border-white/25 mb-3 bg-white"
                />
              )}
              <p className="text-xs font-semibold uppercase tracking-[0.2em] text-amber-300 mb-2">
                {isQrEntry ? 'Table QR Ordering' : effectiveBranding.branchLabel}
              </p>
              <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight">
                {effectiveBranding.restaurantName}
              </h1>
              <p className="text-sm text-zinc-200 mt-2 max-w-md leading-relaxed">
                {effectiveBranding.tagline || DEFAULT_BRANDING.tagline}
              </p>
            </div>
          </div>

          <div className="lg:col-span-6 p-8 sm:p-10 flex flex-col justify-between">
            <div className="space-y-6">
              <div>
                <h2 className="font-display text-2xl font-bold text-zinc-900">
                  {isQrEntry ? 'Continue to Digital Menu' : `Sign in to ${effectiveBranding.restaurantName}`}
                </h2>
                <p className="text-sm text-zinc-500 mt-1">
                  {isQrEntry
                    ? 'Verify your account in one tap to browse the menu, place orders for your table, and track live kitchen status.'
                    : 'Access your role workspace — Owner, Manager, Cashier, Kitchen Display, or Guest QR Ordering.'}
                </p>
              </div>

              {isQrEntry && initialTableId && (
                <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-sm text-emerald-900">
                  <div className="font-semibold">QR Table Session Detected</div>
                  <div className="text-xs text-emerald-700 mt-0.5 font-mono">
                    Table ID: {initialTableId.toUpperCase()}
                  </div>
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

              <div className="pt-4 border-t border-zinc-100 space-y-3 text-xs text-zinc-600">
                <div className="flex items-start gap-2.5">
                  <MapPin className="w-4 h-4 text-zinc-400 shrink-0 mt-0.5" />
                  <span>{effectiveBranding.address}</span>
                </div>
                {effectiveBranding.phone && (
                  <div className="flex items-center gap-2.5">
                    <Phone className="w-4 h-4 text-zinc-400 shrink-0" />
                    <span className="font-mono">{effectiveBranding.phone}</span>
                  </div>
                )}
                <div className="flex items-center gap-2.5">
                  <Clock className="w-4 h-4 text-zinc-400 shrink-0" />
                  <span>
                    Lunch {effectiveBranding.lunchHours || DEFAULT_BRANDING.lunchHours} · Dinner{' '}
                    {effectiveBranding.dinnerHours || DEFAULT_BRANDING.dinnerHours} (IST)
                  </span>
                </div>
              </div>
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
            Loading {effectiveBranding.restaurantName} Workspace
          </div>
          <p className="text-sm text-zinc-500">Verifying branch profile and role permissions...</p>
        </div>
      </div>
    );
  }

  if (!restaurant && !isQrEntry) {
    return (
      <div className="min-h-screen bg-[#F8F9FA] flex items-center justify-center p-6">
        <div className="max-w-lg w-full bg-white border border-zinc-200 rounded-2xl p-8 space-y-5">
          <div>
            <h1 className="font-display text-2xl font-bold text-zinc-900">
              Initialize {effectiveBranding.restaurantName} Branch
            </h1>
            <p className="text-sm text-zinc-600 mt-1">
              Set up the branch configuration, GST defaults, loyalty rules, and Tables 01–08 with unique QR codes.
            </p>
          </div>
          <div className="p-4 rounded-xl bg-zinc-50 border border-zinc-200 text-xs text-zinc-600 space-y-1">
            <div>Signed in as: <span className="font-semibold text-zinc-900">{user.email}</span></div>
            <div>Branch: {effectiveBranding.address}</div>
            <div>Initial Mode: TEST MODE (Safe staging before Live switch)</div>
          </div>
          <div className="flex items-center gap-3">
            <button
              type="button"
              disabled={bootstrapping}
              onClick={handleManualBootstrap}
              className="flex-1 inline-flex items-center justify-center gap-2 px-5 py-3 bg-[#1B4D3E] hover:bg-[#153e32] disabled:opacity-60 text-white text-sm font-semibold rounded-xl transition-colors cursor-pointer"
            >
              <Sparkles className="w-4 h-4" />
              {bootstrapping ? 'Initializing...' : 'Initialize Restaurant & Tables'}
            </button>
            <button
              type="button"
              onClick={handleSignOut}
              className="px-4 py-3 border border-zinc-300 text-zinc-700 text-sm font-medium rounded-xl hover:bg-zinc-50"
            >
              Sign Out
            </button>
          </div>
        </div>
      </div>
    );
  }

  const primaryTabs = availableTabs.filter((t) => t.primary);
  const secondaryTabs = availableTabs.filter((t) => !t.primary);
  const showStaffShell = !(userRole === 'CUSTOMER' && !isOwnerUser && !isSuperAdminUser);

  return (
    <div className="min-h-screen bg-[#F8F9FA] text-zinc-900 flex flex-col">
      {/* Strict 3-Zone Top Bar */}
      <header className="sticky top-0 z-40 h-16 bg-white border-b border-zinc-200 print:hidden">
        <div className="max-w-7xl mx-auto h-full px-4 sm:px-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 shrink-0">
            {effectiveBranding.logoUrl && (
              <img
                src={effectiveBranding.logoUrl}
                alt={effectiveBranding.restaurantName}
                referrerPolicy="no-referrer"
                className="w-7 h-7 rounded-md object-cover border border-zinc-200"
              />
            )}
            <span className="font-display text-lg font-bold tracking-tight text-zinc-900 whitespace-nowrap">
              {effectiveBranding.restaurantName}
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

          <div className="flex items-center gap-3 shrink-0">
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
              <span>{effectiveBranding.branchLabel}</span>
              <span className="text-zinc-300">·</span>
              <span className="font-mono">{istClock} IST</span>
              <span className="text-zinc-300">·</span>
              <span className="font-medium text-zinc-800">
                {user.email} ({userRole})
              </span>
            </div>

            <div className="flex items-center gap-2 overflow-x-auto">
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

      {/* Active Workspace Module */}
      <main className="flex-1">
        {activeModule === 'CUSTOMER_PORTAL' && (
          <CustomerPortal
            user={user}
            environment={environment}
            settings={settings}
            branding={effectiveBranding}
            initialTableId={initialTableId}
            initialQrToken={initialQrToken}
          />
        )}

        {activeModule === 'MANAGER_FLOOR' && (
          <ManagerDashboard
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

        {activeModule === 'KITCHEN' && <KitchenDisplay environment={environment} />}

        {activeModule === 'BILLING_POS' && (
          <BillingCashierPos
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
          <MenuManagement user={user} userRole={userRole} environment={environment} />
        )}

        {activeModule === 'CUSTOMERS' && <CustomersLoyalty environment={environment} />}

        {activeModule === 'ANALYTICS' && <OwnerAnalytics environment={environment} />}

        {activeModule === 'SETTINGS' && (
          <AdminSettings
            user={user}
            userRole={userRole}
            environment={environment}
            restaurant={restaurant}
            branch={branch}
            settings={settings}
            publicBranding={effectiveBranding}
          />
        )}

        {activeModule === 'SUPER_ADMIN' && (
          <SuperAdminConsole environment={environment} restaurant={restaurant} />
        )}
      </main>
    </div>
  );
}
