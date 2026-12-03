import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import type { User } from 'firebase/auth';
import { auth, db, handleFirestoreError, OperationType } from '../firebase';
import {
  type AppEnvironment,
  type BillDoc,
  type BillingCycle,
  type BranchDoc,
  type DiningTableDoc,
  type KitchenTicketStatus,
  type OrderItemSummary,
  type OrderStatus,
  type PaymentMethod,
  type PaymentStatus,
  type RestaurantDoc,
  type SettingsDoc,
  type SubscriptionInvoiceDoc,
  type SubscriptionPlanDoc,
  type SubscriptionPlanTier,
  type SubscriptionStatus,
  type TableStatus,
  type UserRole,
  DEFAULT_BRANCH_ID,
  DEFAULT_RESTAURANT_ID,
  OFFICIAL_MENU_PDF_URL,
  PLATFORM_NAME,
  SAAS_ADMIN_PAYEE_NAME,
  SAAS_ADMIN_UPI_ID,
  SUPER_ADMIN_EMAIL,
  getTenantCustomerDocId,
  getTenantPublicBrandingDocId,
  getTenantSettingsDocId,
} from '../types';
import { getInvoicePdfBase64WithQr } from '../utils/exportUtils';

function makeId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8).toUpperCase();
  return `${prefix}-${Date.now().toString(36).toUpperCase()}-${rand}`;
}

function slugifyId(input: string, fallback = 'hotel'): string {
  const base = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 36);
  return base || fallback;
}

function addDaysIso(startDate: Date, days: number): string {
  const d = new Date(startDate.getTime());
  d.setDate(d.getDate() + days);
  return d.toISOString();
}

export const DEFAULT_SUBSCRIPTION_PLANS: Array<{
  planId: string;
  code: SubscriptionPlanTier;
  name: string;
  description: string;
  monthlyPriceInr: number;
  annualPriceInr: number;
  maxTables: number;
  maxStaff: number;
  features: string[];
}> = [
  {
    planId: 'plan-starter',
    code: 'STARTER',
    name: 'Starter Hotel',
    description: 'Ideal for cafes, boutique hotels, and single-floor restaurants.',
    monthlyPriceInr: 999,
    annualPriceInr: 9990,
    maxTables: 12,
    maxStaff: 8,
    features: [
      'Up to 12 QR Dining Tables',
      'Live Kitchen Display (KDS)',
      'Thermal Bill & Payment QR',
      'Customer Loyalty Points',
    ],
  },
  {
    planId: 'plan-growth',
    code: 'GROWTH',
    name: 'Growth Pro',
    description: 'Built for busy family restaurants, resorts, and multi-shift teams.',
    monthlyPriceInr: 2499,
    annualPriceInr: 24990,
    maxTables: 30,
    maxStaff: 25,
    features: [
      'Up to 30 QR Dining Tables',
      'WhatsApp PDF Invoice Delivery',
      'Razorpay & Direct UPI QR',
      'AI Menu PDF Import & Analytics',
    ],
  },
  {
    planId: 'plan-enterprise',
    code: 'ENTERPRISE',
    name: 'Enterprise Hospitality',
    description: 'Full-scale hotel & banquet operations with priority onboarding.',
    monthlyPriceInr: 4999,
    annualPriceInr: 49990,
    maxTables: 100,
    maxStaff: 100,
    features: [
      'Up to 100 Tables / Rooms',
      'Unlimited Menu & Promo Campaigns',
      'Full Audit & Shift Reconciliation',
      'Dedicated BSS Priority Support',
    ],
  },
];

export function resolveApiUrl(url: string): string {
  if (/^https?:\/\//i.test(url)) return url;
  const base = String(import.meta.env.VITE_API_BASE_URL || '').trim().replace(/\/+$/, '');
  if (!base) return url;
  return `${base}${url.startsWith('/') ? url : `/${url}`}`;
}

export class ApiResponseError extends Error {
  status: number;
  isBackendUnavailable: boolean;

  constructor(message: string, status: number, isBackendUnavailable = false) {
    super(message);
    this.name = 'ApiResponseError';
    this.status = status;
    this.isBackendUnavailable = isBackendUnavailable;
  }
}

export async function parseApiJson<T = Record<string, unknown>>(
  resp: Response,
  contextLabel = 'API request'
): Promise<T> {
  const text = await resp.text();
  const trimmed = text.trim();
  const contentType = (resp.headers.get('content-type') || '').toLowerCase();

  if (resp.status === 413) {
    throw new ApiResponseError('The uploaded file is too large (max 10 MB PDF allowed).', 413);
  }

  if (
    contentType.includes('text/html') ||
    trimmed.startsWith('<!DOCTYPE') ||
    trimmed.startsWith('<html') ||
    trimmed.startsWith('<')
  ) {
    throw new ApiResponseError(
      `${contextLabel} could not reach the backend server (received an HTML page instead of JSON). If you deployed statically (e.g. Netlify), set VITE_API_BASE_URL to your running Node server URL or open the full-stack App URL.`,
      resp.status || 404,
      true
    );
  }

  if (!trimmed) {
    if (!resp.ok) {
      throw new ApiResponseError(
        resp.status === 404
          ? `${contextLabel} endpoint was not found on this host (HTTP 404). This usually means you are on static hosting (e.g., Netlify) without the Node backend server.`
          : `${contextLabel} failed with HTTP ${resp.status}.`,
        resp.status,
        resp.status === 404
      );
    }
    return {} as T;
  }

  try {
    return JSON.parse(trimmed) as T;
  } catch {
    throw new ApiResponseError(
      resp.ok
        ? `${contextLabel} returned an unexpected non-JSON response.`
        : `${contextLabel} failed (HTTP ${resp.status}).`,
      resp.status,
      resp.status === 404
    );
  }
}

export async function authedFetch(url: string, options: RequestInit = {}): Promise<Response> {
  const currentUser = auth.currentUser;
  const token = currentUser ? await currentUser.getIdToken() : '';
  const headers = new Headers(options.headers || {});
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (!headers.has('Content-Type') && options.body && !(options.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }
  return fetch(resolveApiUrl(url), { ...options, headers });
}

export async function logAuditEvent(params: {
  restaurantId?: string;
  branchId?: string;
  environment: AppEnvironment;
  actorUid: string;
  actorEmail?: string;
  actorRole?: string;
  action: string;
  entityType: string;
  entityId: string;
  summary: string;
}): Promise<void> {
  const logId = makeId('LOG');
  const path = `auditLogs/${logId}`;
  try {
    await setDoc(doc(db, 'auditLogs', logId), {
      restaurantId: params.restaurantId || DEFAULT_RESTAURANT_ID,
      branchId: params.branchId || DEFAULT_BRANCH_ID,
      environment: params.environment,
      actorUid: params.actorUid,
      actorEmail: params.actorEmail || '',
      actorRole: params.actorRole || 'STAFF',
      action: params.action,
      entityType: params.entityType,
      entityId: params.entityId,
      summary: params.summary.slice(0, 400),
      status: 'LOGGED',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      createdBy: params.actorUid,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function ensureDefaultSubscriptionPlans(actor: User): Promise<void> {
  if (actor.email?.toLowerCase() !== SUPER_ADMIN_EMAIL.toLowerCase()) {
    return;
  }
  try {
    const existingSnap = await getDocs(collection(db, 'subscriptionPlans'));
    const existingIds = new Set(existingSnap.docs.map((d) => d.id));
    const missing = DEFAULT_SUBSCRIPTION_PLANS.filter((p) => !existingIds.has(p.planId));
    if (missing.length === 0) return;

    const batch = writeBatch(db);
    for (const plan of missing) {
      batch.set(doc(db, 'subscriptionPlans', plan.planId), {
        planId: plan.planId,
        code: plan.code,
        name: plan.name,
        description: plan.description,
        monthlyPriceInr: plan.monthlyPriceInr,
        annualPriceInr: plan.annualPriceInr,
        maxTables: plan.maxTables,
        maxStaff: plan.maxStaff,
        features: plan.features,
        isActive: true,
        status: 'ACTIVE',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        createdBy: actor.uid,
      });
    }
    await batch.commit();
  } catch {
    // Non-super-admin or already seeded
  }
}

export async function bootstrapMeeraVegIfNeeded(user: User): Promise<void> {
  const isSuper = user.email?.toLowerCase() === SUPER_ADMIN_EMAIL.toLowerCase();
  if (isSuper) {
    await ensureDefaultSubscriptionPlans(user);
  }

  const restaurantRef = doc(db, 'restaurants', DEFAULT_RESTAURANT_ID);
  try {
    const snap = await getDoc(restaurantRef);
    if (!snap.exists()) {
      await setDoc(restaurantRef, {
        restaurantId: DEFAULT_RESTAURANT_ID,
        name: 'Meera Veg',
        hotelType: 'Pure Veg Restaurant',
        tagline: 'Authentic Indian Vegetarian Dining — Gadital, Hadapsar, Pune',
        website: 'https://meeraveg.in/',
        officialMenuPdfUrl: OFFICIAL_MENU_PDF_URL,
        heroImageUrl: '/src/assets/images/meera_hero_dining_1795957103348.jpg',
        logoUrl: '',
        currency: 'INR',
        timezone: 'Asia/Kolkata',
        environment: 'TEST',
        gstin: '',
        ownerUid: user.uid,
        ownerEmail: (user.email || SUPER_ADMIN_EMAIL).toLowerCase(),
        planId: 'plan-enterprise',
        subscriptionStatus: 'ACTIVE',
        supportAccessGranted: false,
        status: 'ACTIVE',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        createdBy: user.uid,
      });

      const batch = writeBatch(db);

      batch.set(doc(db, 'branches', DEFAULT_BRANCH_ID), {
        restaurantId: DEFAULT_RESTAURANT_ID,
        branchId: DEFAULT_BRANCH_ID,
        name: 'Meera Veg — Hadapsar Branch',
        address: 'Survey No 11/1, Neelkamal Building, Gadital, Hadapsar, Pune, Maharashtra 411028',
        phone: '+91 8481813000',
        lunchHours: '7:30 AM - 3:00 PM',
        dinnerHours: '5:30 PM - 11:00 PM',
        status: 'ACTIVE',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        createdBy: user.uid,
      });

      batch.set(doc(db, 'settings', 'default'), {
        restaurantId: DEFAULT_RESTAURANT_ID,
        branchId: DEFAULT_BRANCH_ID,
        gstEnabled: true,
        defaultGstRate: 5,
        serviceChargeRate: 0,
        merchantUpiId: '',
        merchantDisplayName: 'Meera Veg Hadapsar',
        merchantBankRef: '',
        staticUpiQrUrl: '',
        loyaltyEarnPer100: 5,
        loyaltyPointValueInr: 0.5,
        loyaltyMinRedeemPoints: 20,
        loyaltyMaxRedeemPercent: 25,
        loyaltyExpiryDays: 365,
        soundNotificationsEnabled: true,
        whatsappTemplateName: 'meera_veg_invoice_receipt',
        invoicePrefix: 'MV-INV',
        printerPaperSize: '80mm',
        status: 'ACTIVE',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        createdBy: user.uid,
      });

      batch.set(doc(db, 'publicBranding', 'default'), {
        restaurantId: DEFAULT_RESTAURANT_ID,
        branchId: DEFAULT_BRANCH_ID,
        restaurantName: 'Meera Veg',
        branchLabel: 'Hadapsar, Pune',
        tagline: 'Authentic Indian Vegetarian Dining — Gadital, Hadapsar, Pune',
        address: 'Survey No 11/1, Neelkamal Building, Gadital, Hadapsar, Pune, Maharashtra 411028',
        phone: '+91 8481813000',
        lunchHours: '7:30 AM - 3:00 PM',
        dinnerHours: '5:30 PM - 11:00 PM',
        heroImageUrl: '/src/assets/images/meera_hero_dining_1795957103348.jpg',
        logoUrl: '',
        website: 'https://meeraveg.in/',
        status: 'ACTIVE',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        createdBy: user.uid,
      });

      batch.set(doc(db, 'roles', user.uid), {
        uid: user.uid,
        email: (user.email || SUPER_ADMIN_EMAIL).toLowerCase(),
        restaurantId: DEFAULT_RESTAURANT_ID,
        branchId: DEFAULT_BRANCH_ID,
        role: isSuper ? 'BSS_SUPER_ADMIN' : 'OWNER',
        isActive: true,
        status: 'ACTIVE',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        createdBy: user.uid,
      });

      const now = new Date();
      batch.set(doc(db, 'subscriptions', DEFAULT_RESTAURANT_ID), {
        restaurantId: DEFAULT_RESTAURANT_ID,
        hotelName: 'Meera Veg',
        ownerEmail: (user.email || SUPER_ADMIN_EMAIL).toLowerCase(),
        ownerUid: user.uid,
        planId: 'plan-enterprise',
        planName: 'Enterprise Hospitality',
        code: 'ENTERPRISE',
        billingCycle: 'ANNUAL',
        amountInr: 49990,
        status: 'ACTIVE',
        startsAt: now.toISOString(),
        expiresAt: addDaysIso(now, 365),
        maxTables: 100,
        maxStaff: 100,
        autoRenew: true,
        lastPaymentRef: 'FOUNDING-TENANT',
        notes: 'Founding tenant on My Hotel SaaS platform',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        createdBy: user.uid,
      });

      for (let i = 1; i <= 8; i++) {
        const padded = String(i).padStart(2, '0');
        const tableId = `table-${padded}`;
        const qrToken = `MV${padded}${Math.random().toString(36).slice(2, 10).toUpperCase()}`;
        batch.set(doc(db, 'tables', tableId), {
          restaurantId: DEFAULT_RESTAURANT_ID,
          branchId: DEFAULT_BRANCH_ID,
          tableNumber: padded,
          label: `Table ${padded}`,
          capacity: i <= 4 ? 4 : 6,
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
      }

      await batch.commit();

      await logAuditEvent({
        restaurantId: DEFAULT_RESTAURANT_ID,
        branchId: DEFAULT_BRANCH_ID,
        environment: 'TEST',
        actorUid: user.uid,
        actorEmail: user.email || '',
        actorRole: isSuper ? 'BSS_SUPER_ADMIN' : 'OWNER',
        action: 'BOOTSTRAP_RESTAURANT',
        entityType: 'restaurant',
        entityId: DEFAULT_RESTAURANT_ID,
        summary: 'Initialized Meera Veg Hadapsar restaurant, branch, default settings, subscription, and Tables 01-08.',
      });
      return;
    }

    // Backfill subscription doc for existing Meera Veg deployment if Super Admin logs in
    if (isSuper) {
      const subRef = doc(db, 'subscriptions', DEFAULT_RESTAURANT_ID);
      const subSnap = await getDoc(subRef);
      if (!subSnap.exists()) {
        const now = new Date();
        const rData = snap.data();
        await setDoc(subRef, {
          restaurantId: DEFAULT_RESTAURANT_ID,
          hotelName: String(rData.name || 'Meera Veg'),
          ownerEmail: String(rData.ownerEmail || SUPER_ADMIN_EMAIL),
          ownerUid: String(rData.ownerUid || user.uid),
          planId: 'plan-enterprise',
          planName: 'Enterprise Hospitality',
          code: 'ENTERPRISE',
          billingCycle: 'ANNUAL',
          amountInr: 49990,
          status: 'ACTIVE',
          startsAt: now.toISOString(),
          expiresAt: addDaysIso(now, 365),
          maxTables: 100,
          maxStaff: 100,
          autoRenew: true,
          lastPaymentRef: 'FOUNDING-TENANT',
          notes: 'Founding tenant on My Hotel SaaS platform',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
          createdBy: user.uid,
        });
      }
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `restaurants/${DEFAULT_RESTAURANT_ID}`);
  }
}

export async function syncPublicBranding(params: {
  restaurantId?: string;
  branchId?: string;
  actorUid: string;
  restaurantName: string;
  branchLabel: string;
  tagline?: string;
  address: string;
  phone?: string;
  lunchHours?: string;
  dinnerHours?: string;
  heroImageUrl?: string;
  logoUrl?: string;
  website?: string;
}): Promise<void> {
  const targetRestaurantId = params.restaurantId || DEFAULT_RESTAURANT_ID;
  const targetBranchId = params.branchId || DEFAULT_BRANCH_ID;
  const brandingDocId = getTenantPublicBrandingDocId(targetRestaurantId);
  const brandingRef = doc(db, 'publicBranding', brandingDocId);
  try {
    const snap = await getDoc(brandingRef);
    const payload = {
      restaurantId: targetRestaurantId,
      branchId: targetBranchId,
      restaurantName: params.restaurantName.trim().slice(0, 120) || PLATFORM_NAME,
      branchLabel: params.branchLabel.trim().slice(0, 120) || 'Main Branch',
      tagline: (params.tagline || '').trim().slice(0, 200),
      address: params.address.trim().slice(0, 300) || 'India',
      phone: (params.phone || '').trim().slice(0, 20),
      lunchHours: (params.lunchHours || '8:00 AM - 3:30 PM').trim().slice(0, 60),
      dinnerHours: (params.dinnerHours || '5:30 PM - 11:00 PM').trim().slice(0, 60),
      heroImageUrl:
        (params.heroImageUrl || '').trim().slice(0, 295) ||
        '/src/assets/images/meera_hero_dining_1795957103348.jpg',
      logoUrl: (params.logoUrl || '').trim().slice(0, 295),
      website: (params.website || '').trim().slice(0, 200),
      status: 'ACTIVE' as const,
      updatedAt: serverTimestamp(),
    };
    if (snap.exists()) {
      await updateDoc(brandingRef, payload);
    } else {
      await setDoc(brandingRef, {
        ...payload,
        createdAt: serverTimestamp(),
        createdBy: params.actorUid,
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `publicBranding/${brandingDocId}`);
  }
}

export async function ensureUserAndRole(
  user: User,
  preferredTenant?: { restaurantId?: string; branchId?: string }
): Promise<{ role: UserRole; restaurantId: string; branchId: string }> {
  const userRef = doc(db, 'users', user.uid);
  const roleRef = doc(db, 'roles', user.uid);
  const isSuperAdminEmail = user.email?.toLowerCase() === SUPER_ADMIN_EMAIL.toLowerCase();
  const fallbackRestaurantId = preferredTenant?.restaurantId || DEFAULT_RESTAURANT_ID;
  const fallbackBranchId = preferredTenant?.branchId || DEFAULT_BRANCH_ID;

  try {
    const userSnap = await getDoc(userRef);
    if (!userSnap.exists()) {
      await setDoc(userRef, {
        uid: user.uid,
        restaurantId: fallbackRestaurantId,
        branchId: fallbackBranchId,
        displayName: user.displayName || user.email?.split('@')[0] || 'Guest',
        email: user.email || '',
        phone: '',
        status: 'ACTIVE',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        createdBy: user.uid,
      });
    }

    const roleSnap = await getDoc(roleRef);

    // Check if an active email invite exists in roles collection across ANY hotel tenant
    if (user.email && !isSuperAdminEmail) {
      const inviteQuery = query(
        collection(db, 'roles'),
        where('email', '==', user.email.toLowerCase())
      );
      const inviteSnap = await getDocs(inviteQuery);
      const matched = inviteSnap.docs.find((d) => d.data().isActive && d.id !== user.uid);
      if (matched) {
        const mData = matched.data();
        const invitedRole = mData.role as UserRole;
        const invitedRestaurantId = String(mData.restaurantId || fallbackRestaurantId);
        const invitedBranchId = String(mData.branchId || fallbackBranchId);
        const existingRoleData = roleSnap.exists() ? roleSnap.data() : null;
        const alreadySynced =
          Boolean(existingRoleData?.isActive) &&
          existingRoleData?.role === invitedRole &&
          existingRoleData?.restaurantId === invitedRestaurantId &&
          existingRoleData?.branchId === invitedBranchId;

        if (!alreadySynced) {
          if (roleSnap.exists()) {
            await updateDoc(roleRef, {
              uid: user.uid,
              email: user.email.toLowerCase(),
              restaurantId: invitedRestaurantId,
              branchId: invitedBranchId,
              role: invitedRole,
              isActive: true,
              status: 'ACTIVE',
              updatedAt: serverTimestamp(),
            });
          } else {
            await setDoc(roleRef, {
              uid: user.uid,
              email: user.email.toLowerCase(),
              restaurantId: invitedRestaurantId,
              branchId: invitedBranchId,
              role: invitedRole,
              isActive: true,
              status: 'ACTIVE',
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
              createdBy: user.uid,
            });
          }
        }

        try {
          await updateDoc(userRef, {
            restaurantId: invitedRestaurantId,
            branchId: invitedBranchId,
            updatedAt: serverTimestamp(),
          });
        } catch {
          // Non-fatal profile tenant sync failure
        }

        return {
          role: invitedRole,
          restaurantId: invitedRestaurantId,
          branchId: invitedBranchId,
        };
      }
    }

    if (roleSnap.exists() && roleSnap.data().isActive) {
      const rData = roleSnap.data();
      const resolvedRestaurantId = String(rData.restaurantId || fallbackRestaurantId);
      const resolvedBranchId = String(rData.branchId || fallbackBranchId);
      const roleVal = isSuperAdminEmail ? 'BSS_SUPER_ADMIN' : (rData.role as UserRole);
      if (roleVal !== 'CUSTOMER' || !preferredTenant?.restaurantId) {
        return {
          role: roleVal,
          restaurantId: resolvedRestaurantId,
          branchId: resolvedBranchId,
        };
      }
      // Customer scanning QR at another hotel switches active workspace to scanned hotel
      return {
        role: 'CUSTOMER',
        restaurantId: fallbackRestaurantId,
        branchId: fallbackBranchId,
      };
    }

    if (isSuperAdminEmail) {
      return {
        role: 'BSS_SUPER_ADMIN',
        restaurantId: fallbackRestaurantId,
        branchId: fallbackBranchId,
      };
    }

    // Default verified customer role
    if (!roleSnap.exists()) {
      await setDoc(roleRef, {
        uid: user.uid,
        email: (user.email || '').toLowerCase(),
        restaurantId: fallbackRestaurantId,
        branchId: fallbackBranchId,
        role: 'CUSTOMER',
        isActive: true,
        status: 'ACTIVE',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        createdBy: user.uid,
      });
    }
    return {
      role: 'CUSTOMER',
      restaurantId: fallbackRestaurantId,
      branchId: fallbackBranchId,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `roles/${user.uid}`);
  }
}

export async function createHotelTenant(params: {
  actor: User;
  hotelName: string;
  hotelType: string;
  branchName: string;
  address: string;
  phone: string;
  gstin?: string;
  tagline?: string;
  website?: string;
  ownerEmail?: string;
  plan: Pick<SubscriptionPlanDoc, 'planId' | 'code' | 'name' | 'monthlyPriceInr' | 'annualPriceInr' | 'maxTables' | 'maxStaff'>;
  billingCycle: BillingCycle;
  initialTablesCount: number;
  initialStatus?: SubscriptionStatus;
  paymentMethod?: 'RAZORPAY' | 'DIRECT_UPI' | 'CASH' | 'MANUAL';
  paymentRef?: string;
  isSuperAdminOnboarding?: boolean;
}): Promise<{ restaurantId: string; branchId: string; subscriptionId: string }> {
  const isSuper = params.actor.email?.toLowerCase() === SUPER_ADMIN_EMAIL.toLowerCase();
  const baseSlug = slugifyId(params.hotelName, 'hotel');
  const suffix = Math.random().toString(36).slice(2, 6);
  const restaurantId = `${baseSlug}-${suffix}`;
  const branchId = `${restaurantId}-main`;
  const settingsDocId = getTenantSettingsDocId(restaurantId);
  const brandingDocId = getTenantPublicBrandingDocId(restaurantId);

  const normalizedOwnerEmail = (params.ownerEmail || params.actor.email || '').trim().toLowerCase();
  const isActorOwner = !params.isSuperAdminOnboarding || !params.ownerEmail || normalizedOwnerEmail === (params.actor.email || '').toLowerCase();
  const ownerUid = isActorOwner ? params.actor.uid : `pending-${suffix}`;
  const subStatus: SubscriptionStatus =
    params.isSuperAdminOnboarding && params.initialStatus
      ? params.initialStatus
      : 'TRIAL';

  const now = new Date();
  const durationDays =
    subStatus === 'TRIAL' ? 14 : params.billingCycle === 'ANNUAL' ? 365 : 30;
  const expiresAt = addDaysIso(now, durationDays);
  const amountInr =
    subStatus === 'TRIAL'
      ? 0
      : params.billingCycle === 'ANNUAL'
        ? params.plan.annualPriceInr
        : params.plan.monthlyPriceInr;

  const invoicePrefix =
    params.hotelName
      .replace(/[^a-zA-Z]/g, '')
      .slice(0, 3)
      .toUpperCase() || 'MH';

  const tableCount = Math.max(1, Math.min(Math.min(50, params.plan.maxTables), Math.floor(params.initialTablesCount || 6)));

  try {
    const batch = writeBatch(db);

    batch.set(doc(db, 'restaurants', restaurantId), {
      restaurantId,
      name: params.hotelName.trim().slice(0, 120),
      hotelType: (params.hotelType || 'Hotel & Restaurant').trim().slice(0, 60),
      tagline: (params.tagline || `${params.hotelName.trim()} — Powered by ${PLATFORM_NAME}`).trim().slice(0, 200),
      website: (params.website || '').trim().slice(0, 200),
      officialMenuPdfUrl: '',
      heroImageUrl: '/src/assets/images/meera_hero_dining_1795957103348.jpg',
      logoUrl: '',
      currency: 'INR',
      timezone: 'Asia/Kolkata',
      environment: 'TEST',
      gstin: (params.gstin || '').trim().slice(0, 20),
      ownerUid,
      ownerEmail: normalizedOwnerEmail.slice(0, 160),
      planId: params.plan.planId,
      subscriptionStatus: subStatus,
      supportAccessGranted: true,
      status: 'ACTIVE',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      createdBy: params.actor.uid,
    });

    batch.set(doc(db, 'branches', branchId), {
      restaurantId,
      branchId,
      name: (params.branchName || `${params.hotelName.trim()} — Main Branch`).trim().slice(0, 120),
      address: params.address.trim().slice(0, 300),
      phone: (params.phone || '').trim().slice(0, 20),
      lunchHours: '8:00 AM - 3:30 PM',
      dinnerHours: '5:30 PM - 11:00 PM',
      status: 'ACTIVE',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      createdBy: params.actor.uid,
    });

    batch.set(doc(db, 'settings', settingsDocId), {
      restaurantId,
      branchId,
      gstEnabled: true,
      defaultGstRate: 5,
      serviceChargeRate: 0,
      merchantUpiId: '',
      merchantDisplayName: params.hotelName.trim().slice(0, 120),
      merchantBankRef: '',
      staticUpiQrUrl: '',
      loyaltyEarnPer100: 5,
      loyaltyPointValueInr: 0.5,
      loyaltyMinRedeemPoints: 20,
      loyaltyMaxRedeemPercent: 25,
      loyaltyExpiryDays: 365,
      soundNotificationsEnabled: true,
      whatsappTemplateName: 'hotel_invoice_receipt',
      invoicePrefix: `${invoicePrefix}-INV`,
      printerPaperSize: '80mm',
      status: 'ACTIVE',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      createdBy: params.actor.uid,
    });

    batch.set(doc(db, 'publicBranding', brandingDocId), {
      restaurantId,
      branchId,
      restaurantName: params.hotelName.trim().slice(0, 120),
      branchLabel: (params.branchName || 'Main Branch').trim().slice(0, 120),
      tagline: (params.tagline || `${params.hotelName.trim()} — Smart QR Dining`).trim().slice(0, 200),
      address: params.address.trim().slice(0, 300),
      phone: (params.phone || '').trim().slice(0, 20),
      lunchHours: '8:00 AM - 3:30 PM',
      dinnerHours: '5:30 PM - 11:00 PM',
      heroImageUrl: '/src/assets/images/meera_hero_dining_1795957103348.jpg',
      logoUrl: '',
      website: (params.website || '').trim().slice(0, 200),
      status: 'ACTIVE',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      createdBy: params.actor.uid,
    });

    batch.set(doc(db, 'subscriptions', restaurantId), {
      restaurantId,
      hotelName: params.hotelName.trim().slice(0, 120),
      ownerEmail: normalizedOwnerEmail.slice(0, 160),
      ownerUid,
      planId: params.plan.planId,
      planName: params.plan.name,
      code: params.plan.code,
      billingCycle: params.billingCycle,
      amountInr,
      status: subStatus,
      startsAt: now.toISOString(),
      expiresAt,
      maxTables: params.plan.maxTables,
      maxStaff: params.plan.maxStaff,
      autoRenew: subStatus === 'ACTIVE',
      lastPaymentRef: (params.paymentRef || (subStatus === 'TRIAL' ? '14-DAY-FREE-TRIAL' : 'ONBOARDING')).slice(0, 120),
      notes: subStatus === 'TRIAL' ? '14-day trial started on My Hotel SaaS' : 'Activated during onboarding',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      createdBy: params.actor.uid,
    });

    if (params.isSuperAdminOnboarding && subStatus === 'ACTIVE' && amountInr > 0) {
      const subInvId = makeId('SUBINV');
      batch.set(doc(db, 'subscriptionInvoices', subInvId), {
        invoiceNumber: `MH-SUB-${new Date().getFullYear()}-${Math.floor(10000 + Math.random() * 90000)}`,
        restaurantId,
        hotelName: params.hotelName.trim().slice(0, 120),
        planId: params.plan.planId,
        planName: params.plan.name,
        billingCycle: params.billingCycle,
        amountInr,
        paymentMethod: params.paymentMethod || 'DIRECT_UPI',
        paymentRef: (params.paymentRef || 'ONBOARDING').slice(0, 120),
        periodStart: now.toISOString(),
        periodEnd: expiresAt,
        status: 'PAID',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        createdBy: params.actor.uid,
      });
    }

    for (let i = 1; i <= tableCount; i++) {
      const padded = String(i).padStart(2, '0');
      const tableId = `${restaurantId}-table-${padded}`;
      const qrToken = `MH${padded}${Math.random().toString(36).slice(2, 10).toUpperCase()}`;
      batch.set(doc(db, 'tables', tableId), {
        restaurantId,
        branchId,
        tableNumber: padded,
        label: `Table ${padded}`,
        capacity: i <= 4 ? 4 : 6,
        qrToken,
        status: 'AVAILABLE',
        isEnabled: true,
        itemCount: 0,
        runningBill: 0,
        serviceRequest: 'NONE',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        createdBy: params.actor.uid,
      });
    }

    if (isActorOwner && !isSuper) {
      const actorRoleSnap = await getDoc(doc(db, 'roles', params.actor.uid));
      if (actorRoleSnap.exists()) {
        batch.update(doc(db, 'roles', params.actor.uid), {
          uid: params.actor.uid,
          email: (params.actor.email || '').toLowerCase(),
          restaurantId,
          branchId,
          role: 'OWNER',
          isActive: true,
          status: 'ACTIVE',
          updatedAt: serverTimestamp(),
        });
      } else {
        batch.set(doc(db, 'roles', params.actor.uid), {
          uid: params.actor.uid,
          email: (params.actor.email || '').toLowerCase(),
          restaurantId,
          branchId,
          role: 'OWNER',
          isActive: true,
          status: 'ACTIVE',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
          createdBy: params.actor.uid,
        });
      }
      const actorUserSnap = await getDoc(doc(db, 'users', params.actor.uid));
      if (actorUserSnap.exists()) {
        batch.update(doc(db, 'users', params.actor.uid), {
          restaurantId,
          branchId,
          updatedAt: serverTimestamp(),
        });
      }
    } else if (normalizedOwnerEmail && normalizedOwnerEmail !== (params.actor.email || '').toLowerCase()) {
      const inviteDocId = `invite-${normalizedOwnerEmail.replace(/[^a-z0-9]/g, '-')}`;
      batch.set(doc(db, 'roles', inviteDocId), {
        email: normalizedOwnerEmail,
        restaurantId,
        branchId,
        role: 'OWNER',
        isActive: true,
        status: 'ACTIVE',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        createdBy: params.actor.uid,
      });
    }

    await batch.commit();

    await logAuditEvent({
      restaurantId,
      branchId,
      environment: 'TEST',
      actorUid: params.actor.uid,
      actorEmail: params.actor.email || '',
      actorRole: isSuper ? 'BSS_SUPER_ADMIN' : 'OWNER',
      action: 'CREATE_HOTEL_TENANT',
      entityType: 'restaurant',
      entityId: restaurantId,
      summary: `Onboarded hotel "${params.hotelName}" on ${params.plan.name} (${subStatus}) with ${tableCount} table(s).`,
    });

    return { restaurantId, branchId, subscriptionId: restaurantId };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `restaurants/${restaurantId}`);
  }
}

export async function updateTenantSubscription(params: {
  restaurantId: string;
  status: SubscriptionStatus;
  plan?: Pick<SubscriptionPlanDoc, 'planId' | 'code' | 'name' | 'monthlyPriceInr' | 'annualPriceInr' | 'maxTables' | 'maxStaff'>;
  billingCycle?: BillingCycle;
  expiresAt?: string;
  notes?: string;
  actor: User;
}): Promise<void> {
  const subRef = doc(db, 'subscriptions', params.restaurantId);
  const restRef = doc(db, 'restaurants', params.restaurantId);
  try {
    const batch = writeBatch(db);
    const subUpdate: Record<string, unknown> = {
      status: params.status,
      updatedAt: serverTimestamp(),
    };
    const restUpdate: Record<string, unknown> = {
      subscriptionStatus: params.status,
      status: params.status === 'SUSPENDED' || params.status === 'CANCELLED' ? 'INACTIVE' : 'ACTIVE',
      updatedAt: serverTimestamp(),
    };

    if (params.plan) {
      const cycle = params.billingCycle || 'MONTHLY';
      subUpdate.planId = params.plan.planId;
      subUpdate.planName = params.plan.name;
      subUpdate.code = params.plan.code;
      subUpdate.maxTables = params.plan.maxTables;
      subUpdate.maxStaff = params.plan.maxStaff;
      subUpdate.billingCycle = cycle;
      subUpdate.amountInr = cycle === 'ANNUAL' ? params.plan.annualPriceInr : params.plan.monthlyPriceInr;
      restUpdate.planId = params.plan.planId;
    } else if (params.billingCycle) {
      subUpdate.billingCycle = params.billingCycle;
    }

    if (params.expiresAt) {
      subUpdate.expiresAt = params.expiresAt;
    }
    if (params.notes !== undefined) {
      subUpdate.notes = params.notes.slice(0, 300);
    }

    batch.update(subRef, subUpdate);
    batch.update(restRef, restUpdate);
    await batch.commit();

    await logAuditEvent({
      restaurantId: params.restaurantId,
      environment: 'LIVE',
      actorUid: params.actor.uid,
      actorEmail: params.actor.email || '',
      actorRole: 'BSS_SUPER_ADMIN',
      action: 'UPDATE_SUBSCRIPTION',
      entityType: 'subscription',
      entityId: params.restaurantId,
      summary: `Updated subscription for ${params.restaurantId} to ${params.status}${params.plan ? ` (${params.plan.name})` : ''}.`,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `subscriptions/${params.restaurantId}`);
  }
}

export async function recordSubscriptionPayment(params: {
  restaurantId: string;
  hotelName: string;
  plan: Pick<SubscriptionPlanDoc, 'planId' | 'code' | 'name' | 'monthlyPriceInr' | 'annualPriceInr' | 'maxTables' | 'maxStaff'>;
  billingCycle: BillingCycle;
  amountInr: number;
  paymentMethod: 'RAZORPAY' | 'DIRECT_UPI' | 'CASH' | 'MANUAL';
  paymentRef: string;
  actor: User;
}): Promise<{ invoiceNumber: string; periodEnd: string }> {
  const now = new Date();
  const days = params.billingCycle === 'ANNUAL' ? 365 : 30;
  const periodStart = now.toISOString();
  const periodEnd = addDaysIso(now, days);
  const invId = makeId('SUBINV');
  const invoiceNumber = `MH-SUB-${now.getFullYear()}-${Math.floor(10000 + Math.random() * 90000)}`;

  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'subscriptionInvoices', invId), {
      invoiceNumber,
      restaurantId: params.restaurantId,
      hotelName: params.hotelName.slice(0, 120),
      planId: params.plan.planId,
      planName: params.plan.name,
      billingCycle: params.billingCycle,
      amountInr: Number(params.amountInr),
      paymentMethod: params.paymentMethod,
      paymentRef: params.paymentRef.slice(0, 120),
      periodStart,
      periodEnd,
      status: 'PAID',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      createdBy: params.actor.uid,
    });

    batch.update(doc(db, 'subscriptions', params.restaurantId), {
      planId: params.plan.planId,
      planName: params.plan.name,
      code: params.plan.code,
      billingCycle: params.billingCycle,
      amountInr: Number(params.amountInr),
      status: 'ACTIVE',
      startsAt: periodStart,
      expiresAt: periodEnd,
      maxTables: params.plan.maxTables,
      maxStaff: params.plan.maxStaff,
      lastPaymentRef: params.paymentRef.slice(0, 120),
      updatedAt: serverTimestamp(),
    });

    batch.update(doc(db, 'restaurants', params.restaurantId), {
      planId: params.plan.planId,
      subscriptionStatus: 'ACTIVE',
      status: 'ACTIVE',
      updatedAt: serverTimestamp(),
    });

    await batch.commit();

    await logAuditEvent({
      restaurantId: params.restaurantId,
      environment: 'LIVE',
      actorUid: params.actor.uid,
      actorEmail: params.actor.email || '',
      actorRole: 'BSS_SUPER_ADMIN',
      action: 'RECORD_SUBSCRIPTION_PAYMENT',
      entityType: 'subscriptionInvoice',
      entityId: invId,
      summary: `Recorded ₹${Number(params.amountInr).toFixed(2)} ${params.billingCycle} renewal for ${params.hotelName} (${invoiceNumber}).`,
    });

    return { invoiceNumber, periodEnd };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `subscriptionInvoices/${invId}`);
  }
}

export async function submitOwnerSubscriptionUpiPayment(params: {
  restaurantId: string;
  hotelName: string;
  plan: Pick<SubscriptionPlanDoc, 'planId' | 'code' | 'name' | 'monthlyPriceInr' | 'annualPriceInr' | 'maxTables' | 'maxStaff'>;
  billingCycle: BillingCycle;
  amountInr: number;
  upiId?: string;
  utrNumber: string;
  actor: User;
}): Promise<{ invoiceId: string; invoiceNumber: string }> {
  const cleanUtr = params.utrNumber.trim();
  if (cleanUtr.length < 6) {
    throw new Error('Please enter a valid 12-digit UPI UTR / Transaction Reference number.');
  }
  const now = new Date();
  const days = params.billingCycle === 'ANNUAL' ? 365 : 30;
  const periodStart = now.toISOString();
  const periodEnd = addDaysIso(now, days);
  const invId = makeId('SUBUPI');
  const invoiceNumber = `MH-UPI-${now.getFullYear()}-${Math.floor(10000 + Math.random() * 90000)}`;
  const targetUpiId = (params.upiId || SAAS_ADMIN_UPI_ID).trim().slice(0, 100);

  try {
    await setDoc(doc(db, 'subscriptionInvoices', invId), {
      invoiceNumber,
      restaurantId: params.restaurantId,
      hotelName: params.hotelName.trim().slice(0, 120),
      planId: params.plan.planId,
      planName: params.plan.name,
      billingCycle: params.billingCycle,
      amountInr: Number(params.amountInr),
      paymentMethod: 'DIRECT_UPI',
      paymentRef: cleanUtr.slice(0, 120),
      upiId: targetUpiId,
      utrNumber: cleanUtr.slice(0, 80),
      submittedByUid: params.actor.uid,
      notes: `Submitted by owner via UPI QR (${targetUpiId}) — pending verification`,
      periodStart,
      periodEnd,
      status: 'PENDING',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      createdBy: params.actor.uid,
    });

    await logAuditEvent({
      restaurantId: params.restaurantId,
      environment: 'LIVE',
      actorUid: params.actor.uid,
      actorEmail: params.actor.email || '',
      actorRole: 'OWNER',
      action: 'SUBMIT_SUBSCRIPTION_UPI',
      entityType: 'subscriptionInvoice',
      entityId: invId,
      summary: `Submitted ₹${Number(params.amountInr).toFixed(2)} UPI UTR ${cleanUtr} for ${params.plan.name} (${params.billingCycle}).`,
    });

    return { invoiceId: invId, invoiceNumber };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `subscriptionInvoices/${invId}`);
  }
}

export async function approveSubscriptionPaymentInvoice(params: {
  invoice: SubscriptionInvoiceDoc;
  plans: Array<Pick<SubscriptionPlanDoc, 'planId' | 'code' | 'name' | 'monthlyPriceInr' | 'annualPriceInr' | 'maxTables' | 'maxStaff'>>;
  actor: User;
}): Promise<{ periodEnd: string }> {
  const { invoice, plans, actor } = params;
  const fallbackPlan =
    DEFAULT_SUBSCRIPTION_PLANS.find((p) => p.planId === invoice.planId) ||
    DEFAULT_SUBSCRIPTION_PLANS[1] ||
    DEFAULT_SUBSCRIPTION_PLANS[0];
  const matchedPlan =
    plans.find((p) => p.planId === invoice.planId) || fallbackPlan;

  const now = new Date();
  const days = invoice.billingCycle === 'ANNUAL' ? 365 : 30;
  const periodStart = now.toISOString();
  const periodEnd = addDaysIso(now, days);

  try {
    const subRef = doc(db, 'subscriptions', invoice.restaurantId);
    const subSnap = await getDoc(subRef);
    const batch = writeBatch(db);

    batch.update(doc(db, 'subscriptionInvoices', invoice.id), {
      status: 'PAID',
      verifiedByUid: actor.uid,
      periodStart,
      periodEnd,
      notes: `Verified UPI payment (${invoice.utrNumber || invoice.paymentRef || 'UPI'}) — plan auto-started`,
      updatedAt: serverTimestamp(),
    });

    const subPayload = {
      restaurantId: invoice.restaurantId,
      hotelName: invoice.hotelName.slice(0, 120),
      planId: matchedPlan.planId,
      planName: matchedPlan.name,
      code: matchedPlan.code,
      billingCycle: invoice.billingCycle,
      amountInr: Number(invoice.amountInr),
      status: 'ACTIVE' as const,
      startsAt: periodStart,
      expiresAt: periodEnd,
      maxTables: matchedPlan.maxTables,
      maxStaff: matchedPlan.maxStaff,
      autoRenew: true,
      lastPaymentRef: (invoice.utrNumber || invoice.paymentRef || invoice.invoiceNumber).slice(0, 120),
      notes: `Auto-activated on verified UPI payment (${invoice.invoiceNumber})`,
      updatedAt: serverTimestamp(),
    };

    if (subSnap.exists()) {
      batch.update(subRef, subPayload);
    } else {
      batch.set(subRef, {
        ...subPayload,
        createdAt: serverTimestamp(),
        createdBy: actor.uid,
      });
    }

    batch.update(doc(db, 'restaurants', invoice.restaurantId), {
      planId: matchedPlan.planId,
      subscriptionStatus: 'ACTIVE',
      status: 'ACTIVE',
      updatedAt: serverTimestamp(),
    });

    await batch.commit();

    await logAuditEvent({
      restaurantId: invoice.restaurantId,
      environment: 'LIVE',
      actorUid: actor.uid,
      actorEmail: actor.email || '',
      actorRole: 'BSS_SUPER_ADMIN',
      action: 'ACTIVATE_SUBSCRIPTION_UPI',
      entityType: 'subscriptionInvoice',
      entityId: invoice.id,
      summary: `Verified UTR ${invoice.utrNumber || invoice.paymentRef || ''} and activated ${matchedPlan.name} (${invoice.billingCycle}) for ${invoice.hotelName}.`,
    });

    return { periodEnd };
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `subscriptionInvoices/${invoice.id}`);
  }
}

export async function rejectSubscriptionPaymentInvoice(params: {
  invoice: SubscriptionInvoiceDoc;
  reason?: string;
  actor: User;
}): Promise<void> {
  try {
    await updateDoc(doc(db, 'subscriptionInvoices', params.invoice.id), {
      status: 'FAILED',
      verifiedByUid: params.actor.uid,
      notes: (params.reason || 'UTR verification declined by SaaS Admin').slice(0, 300),
      updatedAt: serverTimestamp(),
    });

    await logAuditEvent({
      restaurantId: params.invoice.restaurantId,
      environment: 'LIVE',
      actorUid: params.actor.uid,
      actorEmail: params.actor.email || '',
      actorRole: 'BSS_SUPER_ADMIN',
      action: 'REJECT_SUBSCRIPTION_UPI',
      entityType: 'subscriptionInvoice',
      entityId: params.invoice.id,
      summary: `Declined pending UPI submission ${params.invoice.invoiceNumber} (${params.invoice.utrNumber || ''}).`,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `subscriptionInvoices/${params.invoice.id}`);
  }
}

export async function upsertPlatformBilling(params: {
  saasUpiId: string;
  saasPayeeName: string;
  supportEmail?: string;
  supportPhone?: string;
  actor: User;
}): Promise<void> {
  const ref = doc(db, 'platformBilling', 'default');
  try {
    const snap = await getDoc(ref);
    const payload = {
      saasUpiId: (params.saasUpiId || SAAS_ADMIN_UPI_ID).trim().slice(0, 100),
      saasPayeeName: (params.saasPayeeName || SAAS_ADMIN_PAYEE_NAME).trim().slice(0, 120),
      supportEmail: (params.supportEmail || SUPER_ADMIN_EMAIL).trim().slice(0, 160),
      supportPhone: (params.supportPhone || '').trim().slice(0, 20),
      status: 'ACTIVE' as const,
      updatedAt: serverTimestamp(),
    };
    if (snap.exists()) {
      await updateDoc(ref, payload);
    } else {
      await setDoc(ref, {
        ...payload,
        createdAt: serverTimestamp(),
        createdBy: params.actor.uid,
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'platformBilling/default');
  }
}

export async function upsertSubscriptionPlan(params: {
  planId: string;
  code: SubscriptionPlanTier;
  name: string;
  description: string;
  monthlyPriceInr: number;
  annualPriceInr: number;
  maxTables: number;
  maxStaff: number;
  features: string[];
  isActive: boolean;
  actor: User;
}): Promise<void> {
  const ref = doc(db, 'subscriptionPlans', params.planId);
  try {
    const snap = await getDoc(ref);
    const payload = {
      planId: params.planId,
      code: params.code,
      name: params.name.trim().slice(0, 80),
      description: params.description.trim().slice(0, 240),
      monthlyPriceInr: Number(params.monthlyPriceInr),
      annualPriceInr: Number(params.annualPriceInr),
      maxTables: Math.max(1, Math.min(500, Math.floor(params.maxTables))),
      maxStaff: Math.max(1, Math.min(500, Math.floor(params.maxStaff))),
      features: params.features.slice(0, 10),
      isActive: params.isActive,
      status: params.isActive ? 'ACTIVE' : 'INACTIVE',
      updatedAt: serverTimestamp(),
    };
    if (snap.exists()) {
      await updateDoc(ref, payload);
    } else {
      await setDoc(ref, {
        ...payload,
        createdAt: serverTimestamp(),
        createdBy: params.actor.uid,
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `subscriptionPlans/${params.planId}`);
  }
}

export async function upsertCustomerProfile(params: {
  restaurantId?: string;
  branchId?: string;
  user: User;
  name: string;
  mobile: string;
  email: string;
  whatsappConsent: boolean;
  mobileVerified?: boolean;
}): Promise<void> {
  const targetRestaurantId = params.restaurantId || DEFAULT_RESTAURANT_ID;
  const targetBranchId = params.branchId || DEFAULT_BRANCH_ID;
  const custDocId = getTenantCustomerDocId(targetRestaurantId, params.user.uid);
  const customerRef = doc(db, 'customers', custDocId);
  const loyaltyRef = doc(db, 'loyaltyAccounts', custDocId);
  try {
    const custSnap = await getDoc(customerRef);
    if (!custSnap.exists()) {
      await setDoc(customerRef, {
        uid: params.user.uid,
        restaurantId: targetRestaurantId,
        branchId: targetBranchId,
        name: params.name.trim(),
        mobile: params.mobile.trim(),
        email: params.email.trim(),
        mobileVerified: params.mobileVerified ?? true,
        whatsappConsent: params.whatsappConsent,
        totalVisits: 1,
        totalSpend: 0,
        currentPoints: 0,
        lastVisitAt: new Date().toISOString(),
        status: 'ACTIVE',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        createdBy: params.user.uid,
      });
    } else {
      await updateDoc(customerRef, {
        name: params.name.trim(),
        mobile: params.mobile.trim(),
        email: params.email.trim(),
        whatsappConsent: params.whatsappConsent,
        lastVisitAt: new Date().toISOString(),
        updatedAt: serverTimestamp(),
      });
    }

    const loyaltySnap = await getDoc(loyaltyRef);
    if (!loyaltySnap.exists()) {
      await setDoc(loyaltyRef, {
        restaurantId: targetRestaurantId,
        branchId: targetBranchId,
        customerUid: params.user.uid,
        customerName: params.name.trim(),
        customerMobile: params.mobile.trim(),
        currentPoints: 0,
        pointsEarned: 0,
        pointsRedeemed: 0,
        status: 'ACTIVE',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        createdBy: params.user.uid,
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `customers/${custDocId}`);
  }
}

export async function placeTableOrder(params: {
  restaurantId?: string;
  branchId?: string;
  user: User;
  environment: AppEnvironment;
  table: DiningTableDoc;
  customerName: string;
  customerMobile: string;
  customerEmail: string;
  whatsappConsent: boolean;
  items: OrderItemSummary[];
  specialInstructions: string;
  isManualByStaff?: boolean;
}): Promise<{ orderId: string; orderNumber: string; sessionId: string }> {
  const { table, items, user, environment } = params;
  if (items.length === 0) {
    throw new Error('Cannot submit an empty order.');
  }

  const targetRestaurantId = params.restaurantId || table.restaurantId || DEFAULT_RESTAURANT_ID;
  const targetBranchId = params.branchId || table.branchId || DEFAULT_BRANCH_ID;

  const orderId = makeId('ORD');
  const orderNumber = `ORD-${Math.floor(100000 + Math.random() * 900000)}`;
  const ticketId = makeId('KDS');
  const notifId = makeId('NTF');
  const subtotal = items.reduce((sum, i) => sum + i.lineTotal, 0);
  const itemCount = items.reduce((sum, i) => sum + i.quantity, 0);

  let sessionId = table.activeSessionId || '';
  const isAdditionalOrder = Boolean(sessionId);

  try {
    const batch = writeBatch(db);

    const cleanCustomerName = (params.customerName || 'Walk-in Guest').trim().slice(0, 120) || 'Walk-in Guest';
    const rawMobile = (params.customerMobile || '').trim().slice(0, 15);
    const cleanCustomerMobile = rawMobile.length >= 10 ? rawMobile : '9999999999';

    if (!sessionId) {
      sessionId = makeId('SES');
      batch.set(doc(db, 'tableSessions', sessionId), {
        restaurantId: targetRestaurantId,
        branchId: targetBranchId,
        environment,
        tableId: table.id,
        tableNumber: table.tableNumber,
        qrToken: table.qrToken,
        customerUid: user.uid,
        customerName: cleanCustomerName,
        customerMobile: cleanCustomerMobile,
        customerEmail: (params.customerEmail || '').trim().slice(0, 160),
        whatsappConsent: params.whatsappConsent,
        participantUids: [user.uid],
        totalAmount: subtotal,
        status: 'ACTIVE',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        createdBy: user.uid,
      });
    } else {
      const sesSnap = await getDoc(doc(db, 'tableSessions', sessionId));
      const existingParticipants: string[] = sesSnap.exists()
        ? (sesSnap.data().participantUids as string[]) || [sesSnap.data().customerUid]
        : [user.uid];
      const nextParticipants = existingParticipants.includes(user.uid)
        ? existingParticipants
        : [...existingParticipants, user.uid].slice(0, 12);
      const prevTotal = sesSnap.exists() ? Number(sesSnap.data().totalAmount || 0) : 0;

      batch.update(doc(db, 'tableSessions', sessionId), {
        participantUids: nextParticipants,
        totalAmount: prevTotal + subtotal,
        updatedAt: serverTimestamp(),
      });
    }

    batch.set(doc(db, 'orders', orderId), {
      orderNumber,
      restaurantId: targetRestaurantId,
      branchId: targetBranchId,
      environment,
      tableId: table.id,
      tableNumber: table.tableNumber,
      sessionId,
      customerUid: user.uid,
      customerName: cleanCustomerName,
      customerMobile: rawMobile,
      itemsSummary: items,
      itemCount,
      subtotal,
      specialInstructions: params.specialInstructions.slice(0, 300),
      isAdditionalOrder,
      status: params.isManualByStaff ? 'ACCEPTED' : 'NEW',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      createdBy: user.uid,
    });

    items.forEach((item, idx) => {
      const oiId = `${orderId}-${idx + 1}`;
      batch.set(doc(db, 'orderItems', oiId), {
        restaurantId: targetRestaurantId,
        branchId: targetBranchId,
        environment,
        orderId,
        sessionId,
        customerUid: user.uid,
        menuItemId: item.menuItemId,
        name: item.name,
        categoryName: item.categoryName || 'Main',
        variantName: item.variantName || '',
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        taxRate: item.taxRate,
        lineTotal: item.lineTotal,
        specialNote: item.specialNote || '',
        status: 'ACTIVE',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        createdBy: user.uid,
      });
    });

    batch.set(doc(db, 'kitchenTickets', ticketId), {
      restaurantId: targetRestaurantId,
      branchId: targetBranchId,
      environment,
      orderId,
      orderNumber,
      tableId: table.id,
      tableNumber: table.tableNumber,
      items,
      specialInstructions: params.specialInstructions.slice(0, 300),
      status: 'NEW',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      createdBy: user.uid,
    });

    batch.set(doc(db, 'notifications', notifId), {
      restaurantId: targetRestaurantId,
      branchId: targetBranchId,
      environment,
      type: 'NEW_ORDER',
      tableId: table.id,
      tableNumber: table.tableNumber,
      title: `${isAdditionalOrder ? 'Additional' : 'New'} Order · Table ${table.tableNumber}`,
      message: `${params.customerName} ordered ${itemCount} item(s) worth ₹${subtotal.toFixed(2)} (${orderNumber})`,
      isRead: false,
      status: 'UNREAD',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      createdBy: user.uid,
    });

    batch.update(doc(db, 'tables', table.id), {
      status: 'NEW_ORDER',
      activeSessionId: sessionId,
      currentCustomerName: params.customerName,
      currentOrderId: orderNumber,
      itemCount: Number(table.itemCount || 0) + itemCount,
      runningBill: Number(table.runningBill || 0) + subtotal,
      sessionStartedAt: table.sessionStartedAt || new Date().toISOString(),
      serviceRequest: 'NONE',
      updatedAt: serverTimestamp(),
    });

    await batch.commit();
    return { orderId, orderNumber, sessionId };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `orders/${orderId}`);
  }
}

export async function updateOrderStatus(params: {
  restaurantId?: string;
  branchId?: string;
  orderId: string;
  tableId: string;
  newStatus: OrderStatus;
  rejectionReason?: string;
  actor: User;
  actorRole: UserRole;
  environment: AppEnvironment;
}): Promise<void> {
  const orderRef = doc(db, 'orders', params.orderId);
  const tableRef = doc(db, 'tables', params.tableId);
  try {
    const orderSnap = await getDoc(orderRef);
    const targetRestaurantId =
      params.restaurantId ||
      (orderSnap.exists() ? String(orderSnap.data().restaurantId || '') : '') ||
      DEFAULT_RESTAURANT_ID;
    const targetBranchId =
      params.branchId ||
      (orderSnap.exists() ? String(orderSnap.data().branchId || '') : '') ||
      DEFAULT_BRANCH_ID;

    const batch = writeBatch(db);
    const updatePayload: Record<string, unknown> = {
      status: params.newStatus,
      updatedAt: serverTimestamp(),
    };
    if (params.rejectionReason) {
      updatePayload.rejectionReason = params.rejectionReason.slice(0, 200);
    }
    batch.update(orderRef, updatePayload);

    const tableStatusMap: Partial<Record<OrderStatus, TableStatus>> = {
      NEW: 'NEW_ORDER',
      ACCEPTED: 'NEW_ORDER',
      PREPARING: 'PREPARING',
      READY: 'READY',
      SERVED: 'SERVED',
      PAYMENT_PENDING: 'PAYMENT_PENDING',
    };
    const nextTableStatus = tableStatusMap[params.newStatus];
    if (nextTableStatus) {
      batch.update(tableRef, {
        status: nextTableStatus,
        updatedAt: serverTimestamp(),
      });
    }

    const ticketQuery = query(
      collection(db, 'kitchenTickets'),
      where('restaurantId', '==', targetRestaurantId),
      where('orderId', '==', params.orderId)
    );
    const ticketSnap = await getDocs(ticketQuery);
    ticketSnap.forEach((tDoc) => {
      const kStatus: KitchenTicketStatus | null =
        params.newStatus === 'PREPARING'
          ? 'PREPARING'
          : params.newStatus === 'READY'
            ? 'READY'
            : params.newStatus === 'SERVED' || params.newStatus === 'PAID' || params.newStatus === 'CLOSED'
              ? 'COMPLETED'
              : params.newStatus === 'CANCELLED'
                ? 'CANCELLED'
                : null;
      if (kStatus) {
        batch.update(tDoc.ref, { status: kStatus, updatedAt: serverTimestamp() });
      }
    });

    await batch.commit();

    await logAuditEvent({
      restaurantId: targetRestaurantId,
      branchId: targetBranchId,
      environment: params.environment,
      actorUid: params.actor.uid,
      actorEmail: params.actor.email || '',
      actorRole: params.actorRole,
      action: `ORDER_${params.newStatus}`,
      entityType: 'order',
      entityId: params.orderId,
      summary: `Updated order ${params.orderId} status to ${params.newStatus}${params.rejectionReason ? ` (${params.rejectionReason})` : ''}.`,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `orders/${params.orderId}`);
  }
}

export async function updateKitchenTicketStatus(params: {
  ticketId: string;
  orderId: string;
  tableId?: string;
  newStatus: KitchenTicketStatus;
}): Promise<void> {
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'kitchenTickets', params.ticketId), {
      status: params.newStatus,
      updatedAt: serverTimestamp(),
    });
    if (params.newStatus === 'PREPARING' || params.newStatus === 'READY') {
      batch.update(doc(db, 'orders', params.orderId), {
        status: params.newStatus,
        updatedAt: serverTimestamp(),
      });
      if (params.tableId) {
        batch.update(doc(db, 'tables', params.tableId), {
          status: params.newStatus,
          updatedAt: serverTimestamp(),
        });
      }
    }
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `kitchenTickets/${params.ticketId}`);
  }
}

export async function generateBillForSession(params: {
  restaurantId?: string;
  branchId?: string;
  sessionId: string;
  table: DiningTableDoc;
  settings: SettingsDoc;
  environment: AppEnvironment;
  actor: User;
  discountAmount?: number;
  discountReason?: string;
  loyaltyPointsToRedeem?: number;
}): Promise<BillDoc> {
  const targetRestaurantId = params.restaurantId || params.table.restaurantId || DEFAULT_RESTAURANT_ID;
  const targetBranchId = params.branchId || params.table.branchId || DEFAULT_BRANCH_ID;

  const ordersQuery = query(
    collection(db, 'orders'),
    where('restaurantId', '==', targetRestaurantId),
    where('sessionId', '==', params.sessionId)
  );
  const orderSnap = await getDocs(ordersQuery);
  const activeOrders = orderSnap.docs
    .map((d) => ({ id: d.id, ...d.data() } as { id: string; orderNumber: string; itemsSummary?: OrderItemSummary[]; subtotal: number; status: string; customerUid: string; customerName: string; customerMobile?: string }))
    .filter((o) => o.status !== 'CANCELLED');

  if (activeOrders.length === 0) {
    throw new Error('No active orders found for this table session.');
  }

  const lineItems: OrderItemSummary[] = [];
  const orderIds: string[] = [];
  let subtotal = 0;

  for (const ord of activeOrders) {
    orderIds.push(ord.orderNumber || ord.id);
    subtotal += Number(ord.subtotal || 0);
    for (const item of ord.itemsSummary || []) {
      lineItems.push(item);
    }
  }

  const discountAmount = Math.max(0, Math.min(subtotal, Number(params.discountAmount || 0)));
  const pointsRequested = Math.max(0, Math.floor(Number(params.loyaltyPointsToRedeem || 0)));
  const pointValueInr = Number(params.settings.loyaltyPointValueInr ?? 0.5);
  const maxRedeemPct = Number(params.settings.loyaltyMaxRedeemPercent ?? 25);
  const maxRedeemInr = ((subtotal - discountAmount) * maxRedeemPct) / 100;
  const loyaltyDiscountAmount = Math.min(maxRedeemInr, pointsRequested * pointValueInr);
  const effectivePointsRedeemed = pointValueInr > 0 ? Math.floor(loyaltyDiscountAmount / pointValueInr) : 0;

  const taxableAmount = Math.max(0, subtotal - discountAmount - loyaltyDiscountAmount);
  const gstRate = params.settings.gstEnabled ? Number(params.settings.defaultGstRate || 0) : 0;
  const gstAmount = Number(((taxableAmount * gstRate) / 100).toFixed(2));
  const serviceChargeRate = Number(params.settings.serviceChargeRate || 0);
  const serviceChargeAmount = Number(((taxableAmount * serviceChargeRate) / 100).toFixed(2));
  const totalPayable = Number((taxableAmount + gstAmount + serviceChargeAmount).toFixed(2));

  const sessionSnap = await getDoc(doc(db, 'tableSessions', params.sessionId));
  const sesData = sessionSnap.data();
  const existingBillId = sesData?.billId as string | undefined;

  const billId = existingBillId || makeId('BILL');
  const existingBillSnap = existingBillId ? await getDoc(doc(db, 'bills', existingBillId)) : null;
  const existingVerifiedPaid = existingBillSnap?.exists() ? Number(existingBillSnap.data().verifiedPaidAmount || 0) : 0;
  const existingRefunded = existingBillSnap?.exists() ? Number(existingBillSnap.data().refundedAmount || 0) : 0;
  const invoiceNumber =
    (existingBillSnap?.exists() && (existingBillSnap.data().invoiceNumber as string)) ||
    `${params.settings.invoicePrefix || 'MH-INV'}-${new Date().getFullYear()}-${Math.floor(10000 + Math.random() * 90000)}`;

  const outstandingBalance = Math.max(0, Number((totalPayable - existingVerifiedPaid).toFixed(2)));
  const status =
    outstandingBalance === 0 && totalPayable > 0
      ? 'PAID'
      : existingVerifiedPaid > 0
        ? 'PARTIALLY_PAID'
        : 'UNPAID';

  const billPayload = {
    invoiceNumber: String(invoiceNumber).slice(0, 40),
    restaurantId: targetRestaurantId,
    branchId: targetBranchId,
    environment: params.environment,
    sessionId: params.sessionId,
    tableId: params.table.id,
    tableNumber: params.table.tableNumber,
    customerUid: sesData?.customerUid || activeOrders[0].customerUid,
    customerName: String(sesData?.customerName || activeOrders[0].customerName || 'Guest').slice(0, 120),
    customerMobile: String(sesData?.customerMobile || activeOrders[0].customerMobile || '').slice(0, 15),
    orderIds,
    lineItems,
    subtotal: Number(subtotal.toFixed(2)),
    discountAmount: Number(discountAmount.toFixed(2)),
    discountReason: String(params.discountReason || '').slice(0, 140),
    gstAmount,
    gstRate,
    serviceChargeAmount,
    loyaltyPointsRedeemed: Math.max(0, Math.floor(effectivePointsRedeemed)),
    loyaltyDiscountAmount: Number(loyaltyDiscountAmount.toFixed(2)),
    totalPayable,
    verifiedPaidAmount: existingVerifiedPaid,
    refundedAmount: existingRefunded,
    outstandingBalance,
    loyaltyPointsCredited: existingBillSnap?.exists()
      ? Math.max(0, Math.floor(Number(existingBillSnap.data().loyaltyPointsCredited || 0)))
      : 0,
    loyaltyCredited: existingBillSnap?.exists() ? Boolean(existingBillSnap.data().loyaltyCredited) : false,
    whatsappSent: existingBillSnap?.exists() ? Boolean(existingBillSnap.data().whatsappSent) : false,
    status,
    updatedAt: serverTimestamp(),
  };

  try {
    const batch = writeBatch(db);
    if (existingBillSnap?.exists()) {
      batch.update(doc(db, 'bills', billId), billPayload);
    } else {
      batch.set(doc(db, 'bills', billId), {
        ...billPayload,
        createdAt: serverTimestamp(),
        createdBy: params.actor.uid,
      });
    }

    batch.update(doc(db, 'tableSessions', params.sessionId), {
      billId,
      totalAmount: totalPayable,
      status: status === 'PAID' ? 'SETTLED' : 'PAYMENT_PENDING',
      updatedAt: serverTimestamp(),
    });

    batch.update(doc(db, 'tables', params.table.id), {
      status: 'PAYMENT_PENDING',
      runningBill: totalPayable,
      updatedAt: serverTimestamp(),
    });

    await batch.commit();
    return { id: billId, ...billPayload, createdBy: params.actor.uid } as BillDoc;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `bills/${billId}`);
  }
}

export async function recordAndReconcilePayment(params: {
  billId: string;
  method: PaymentMethod;
  amount: number;
  amountReceived?: number;
  razorpayOrderId?: string;
  razorpayPaymentId?: string;
  upiId?: string;
  utrNumber?: string;
  status: PaymentStatus;
  settings: SettingsDoc;
  actor: User;
  actorRole: UserRole;
  environment: AppEnvironment;
}): Promise<{ paymentId: string; settled: boolean; pointsCredited: number }> {
  const paymentId = makeId('PAY');
  const billRef = doc(db, 'bills', params.billId);
  const paymentRef = doc(db, 'payments', paymentId);

  try {
    const result = await runTransaction(db, async (tx) => {
      const billSnap = await tx.get(billRef);
      if (!billSnap.exists()) {
        throw new Error('Invoice not found.');
      }
      const bill = billSnap.data() as BillDoc;
      if (bill.status === 'CANCELLED') {
        throw new Error('Cannot record payment against a cancelled invoice.');
      }

      const targetRestaurantId = bill.restaurantId || DEFAULT_RESTAURANT_ID;
      const targetBranchId = bill.branchId || DEFAULT_BRANCH_ID;
      const custDocId = getTenantCustomerDocId(targetRestaurantId, bill.customerUid);

      const loyaltyRef = doc(db, 'loyaltyAccounts', custDocId);
      const custRef = doc(db, 'customers', custDocId);
      const sessionRef = bill.sessionId ? doc(db, 'tableSessions', bill.sessionId) : null;
      const tableRef = bill.tableId ? doc(db, 'tables', bill.tableId) : null;
      const loyaltySnap = await tx.get(loyaltyRef);
      const custSnap = await tx.get(custRef);
      const sessionSnap = sessionRef ? await tx.get(sessionRef) : null;
      const tableSnap = tableRef ? await tx.get(tableRef) : null;

      const isVerified = params.status === 'VERIFIED';
      const changeReturned =
        params.method === 'CASH' && params.amountReceived
          ? Math.max(0, Number((params.amountReceived - params.amount).toFixed(2)))
          : 0;

      tx.set(paymentRef, {
        restaurantId: targetRestaurantId,
        branchId: targetBranchId,
        environment: params.environment,
        billId: params.billId,
        invoiceNumber: String(bill.invoiceNumber || 'INV').slice(0, 40),
        sessionId: bill.sessionId || '',
        customerUid: bill.customerUid || '',
        method: params.method,
        amount: Number(params.amount.toFixed(2)),
        amountReceived: Number((params.amountReceived ?? params.amount).toFixed(2)),
        changeReturned,
        razorpayOrderId: (params.razorpayOrderId || '').slice(0, 100),
        razorpayPaymentId: (params.razorpayPaymentId || '').slice(0, 100),
        upiId: (params.upiId || '').slice(0, 100),
        utrNumber: (params.utrNumber || '').slice(0, 80),
        cashierUid: params.actor.uid,
        cashierName: (params.actor.displayName || params.actor.email || 'Cashier').slice(0, 120),
        verifiedByUid: isVerified ? params.actor.uid : '',
        status: params.status,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        createdBy: params.actor.uid,
      });

      let newVerifiedPaid = Number(bill.verifiedPaidAmount || 0);
      if (isVerified) {
        newVerifiedPaid = Number((newVerifiedPaid + params.amount).toFixed(2));
      }
      const newOutstanding = Math.max(0, Number((bill.totalPayable - newVerifiedPaid).toFixed(2)));
      const settled = newOutstanding === 0 && bill.totalPayable > 0 && isVerified;
      const newBillStatus = settled
        ? 'PAID'
        : newVerifiedPaid > 0
          ? 'PARTIALLY_PAID'
          : 'UNPAID';

      let pointsCredited = 0;
      let loyaltyCreditedFlag = Boolean(bill.loyaltyCredited);

      if (settled && !loyaltyCreditedFlag) {
        const eligibleValue = Math.max(0, bill.subtotal - bill.discountAmount - bill.loyaltyDiscountAmount);
        pointsCredited = Math.max(0, Math.floor((eligibleValue / 100) * Number(params.settings.loyaltyEarnPer100 || 5)));
        const redeemedPts = Math.max(0, Math.floor(Number(bill.loyaltyPointsRedeemed || 0)));

        const prevPoints = loyaltySnap.exists() ? Math.max(0, Math.floor(Number(loyaltySnap.data().currentPoints || 0))) : 0;
        const prevEarned = loyaltySnap.exists() ? Math.max(0, Math.floor(Number(loyaltySnap.data().pointsEarned || 0))) : 0;
        const prevRedeemed = loyaltySnap.exists() ? Math.max(0, Math.floor(Number(loyaltySnap.data().pointsRedeemed || 0))) : 0;

        const nextBalance = Math.max(0, prevPoints - redeemedPts + pointsCredited);

        if (loyaltySnap.exists()) {
          tx.update(loyaltyRef, {
            currentPoints: nextBalance,
            pointsEarned: prevEarned + pointsCredited,
            pointsRedeemed: prevRedeemed + redeemedPts,
            updatedAt: serverTimestamp(),
          });
        } else {
          tx.set(loyaltyRef, {
            restaurantId: targetRestaurantId,
            branchId: targetBranchId,
            customerUid: bill.customerUid,
            customerName: String(bill.customerName || 'Guest').slice(0, 120),
            customerMobile: String(bill.customerMobile || '').slice(0, 15),
            currentPoints: nextBalance,
            pointsEarned: pointsCredited,
            pointsRedeemed: redeemedPts,
            status: 'ACTIVE',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
            createdBy: params.actor.uid,
          });
        }

        if (custSnap.exists()) {
          tx.update(custRef, {
            currentPoints: nextBalance,
            totalSpend: Number((Number(custSnap.data().totalSpend || 0) + Number(bill.totalPayable || 0)).toFixed(2)),
            totalVisits: Math.max(0, Math.floor(Number(custSnap.data().totalVisits || 0))) + 1,
            lastVisitAt: new Date().toISOString(),
            updatedAt: serverTimestamp(),
          });
        }

        if (pointsCredited > 0) {
          const earnTxId = makeId('LTX');
          tx.set(doc(db, 'loyaltyTransactions', earnTxId), {
            restaurantId: targetRestaurantId,
            branchId: targetBranchId,
            environment: params.environment,
            customerUid: bill.customerUid,
            billId: params.billId,
            type: 'EARN',
            points: pointsCredited,
            rupeeValue: Number((pointsCredited * Number(params.settings.loyaltyPointValueInr || 0.5)).toFixed(2)),
            note: `Earned on full settlement of ${bill.invoiceNumber}`.slice(0, 200),
            status: 'COMPLETED',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
            createdBy: params.actor.uid,
          });
        }

        if (redeemedPts > 0) {
          const redTxId = makeId('LTX');
          tx.set(doc(db, 'loyaltyTransactions', redTxId), {
            restaurantId: targetRestaurantId,
            branchId: targetBranchId,
            environment: params.environment,
            customerUid: bill.customerUid,
            billId: params.billId,
            type: 'REDEEM',
            points: -redeemedPts,
            rupeeValue: Number(bill.loyaltyDiscountAmount || 0),
            note: `Redeemed on ${bill.invoiceNumber}`.slice(0, 200),
            status: 'COMPLETED',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
            createdBy: params.actor.uid,
          });
        }

        loyaltyCreditedFlag = true;
      }

      tx.update(billRef, {
        verifiedPaidAmount: newVerifiedPaid,
        outstandingBalance: newOutstanding,
        status: newBillStatus,
        loyaltyPointsCredited: loyaltyCreditedFlag
          ? Math.max(0, Math.floor(Number(bill.loyaltyPointsCredited || pointsCredited)))
          : 0,
        loyaltyCredited: loyaltyCreditedFlag,
        updatedAt: serverTimestamp(),
      });

      if (settled && sessionRef && sessionSnap?.exists()) {
        tx.update(sessionRef, {
          status: 'SETTLED',
          updatedAt: serverTimestamp(),
        });
      }
      if (settled && tableRef && tableSnap?.exists()) {
        tx.update(tableRef, {
          serviceRequest: 'NONE',
          updatedAt: serverTimestamp(),
        });
      }

      return {
        paymentId,
        settled,
        pointsCredited,
        targetRestaurantId,
        targetBranchId,
      };
    });

    await logAuditEvent({
      restaurantId: result.targetRestaurantId,
      branchId: result.targetBranchId,
      environment: params.environment,
      actorUid: params.actor.uid,
      actorEmail: params.actor.email || '',
      actorRole: params.actorRole,
      action: `PAYMENT_${params.method}_${params.status}`,
      entityType: 'payment',
      entityId: paymentId,
      summary: `Recorded ${params.method} payment of ₹${params.amount.toFixed(2)} (${params.status}) for bill ${params.billId}.`,
    });

    return { paymentId: result.paymentId, settled: result.settled, pointsCredited: result.pointsCredited };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `payments/${paymentId}`);
  }
}

export async function verifyAwaitingUpiPayment(params: {
  paymentId: string;
  billId: string;
  amount: number;
  settings: SettingsDoc;
  actor: User;
  actorRole: UserRole;
  environment: AppEnvironment;
}): Promise<{ settled: boolean; pointsCredited: number }> {
  const paymentRef = doc(db, 'payments', params.paymentId);
  const billRef = doc(db, 'bills', params.billId);

  try {
    const res = await runTransaction(db, async (tx) => {
      const paySnap = await tx.get(paymentRef);
      const billSnap = await tx.get(billRef);
      if (!paySnap.exists() || !billSnap.exists()) {
        throw new Error('Payment or invoice record not found.');
      }
      if (paySnap.data().status === 'VERIFIED') {
        throw new Error('This UPI payment is already verified.');
      }

      const bill = billSnap.data() as BillDoc;
      const targetRestaurantId = bill.restaurantId || DEFAULT_RESTAURANT_ID;
      const targetBranchId = bill.branchId || DEFAULT_BRANCH_ID;
      const custDocId = getTenantCustomerDocId(targetRestaurantId, bill.customerUid);

      const loyaltyRef = doc(db, 'loyaltyAccounts', custDocId);
      const custRef = doc(db, 'customers', custDocId);
      const sessionRef = bill.sessionId ? doc(db, 'tableSessions', bill.sessionId) : null;
      const tableRef = bill.tableId ? doc(db, 'tables', bill.tableId) : null;
      const loyaltySnap = await tx.get(loyaltyRef);
      const custSnap = await tx.get(custRef);
      const sessionSnap = sessionRef ? await tx.get(sessionRef) : null;
      const tableSnap = tableRef ? await tx.get(tableRef) : null;

      tx.update(paymentRef, {
        status: 'VERIFIED',
        verifiedByUid: params.actor.uid,
        updatedAt: serverTimestamp(),
      });

      const newVerifiedPaid = Number((Number(bill.verifiedPaidAmount || 0) + params.amount).toFixed(2));
      const newOutstanding = Math.max(0, Number((bill.totalPayable - newVerifiedPaid).toFixed(2)));
      const settled = newOutstanding === 0 && bill.totalPayable > 0;

      let pointsCredited = 0;
      let loyaltyCreditedFlag = Boolean(bill.loyaltyCredited);

      if (settled && !loyaltyCreditedFlag) {
        const eligibleValue = Math.max(0, bill.subtotal - bill.discountAmount - bill.loyaltyDiscountAmount);
        pointsCredited = Math.max(0, Math.floor((eligibleValue / 100) * Number(params.settings.loyaltyEarnPer100 || 5)));
        const redeemedPts = Math.max(0, Math.floor(Number(bill.loyaltyPointsRedeemed || 0)));
        const prevPoints = loyaltySnap.exists() ? Math.max(0, Math.floor(Number(loyaltySnap.data().currentPoints || 0))) : 0;
        const prevEarned = loyaltySnap.exists() ? Math.max(0, Math.floor(Number(loyaltySnap.data().pointsEarned || 0))) : 0;
        const prevRedeemed = loyaltySnap.exists() ? Math.max(0, Math.floor(Number(loyaltySnap.data().pointsRedeemed || 0))) : 0;
        const nextBalance = Math.max(0, prevPoints - redeemedPts + pointsCredited);

        if (loyaltySnap.exists()) {
          tx.update(loyaltyRef, {
            currentPoints: nextBalance,
            pointsEarned: prevEarned + pointsCredited,
            pointsRedeemed: prevRedeemed + redeemedPts,
            updatedAt: serverTimestamp(),
          });
        } else {
          tx.set(loyaltyRef, {
            restaurantId: targetRestaurantId,
            branchId: targetBranchId,
            customerUid: bill.customerUid,
            customerName: String(bill.customerName || 'Guest').slice(0, 120),
            customerMobile: String(bill.customerMobile || '').slice(0, 15),
            currentPoints: nextBalance,
            pointsEarned: pointsCredited,
            pointsRedeemed: redeemedPts,
            status: 'ACTIVE',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
            createdBy: params.actor.uid,
          });
        }
        if (custSnap.exists()) {
          tx.update(custRef, {
            currentPoints: nextBalance,
            totalSpend: Number((Number(custSnap.data().totalSpend || 0) + Number(bill.totalPayable || 0)).toFixed(2)),
            totalVisits: Math.max(0, Math.floor(Number(custSnap.data().totalVisits || 0))) + 1,
            lastVisitAt: new Date().toISOString(),
            updatedAt: serverTimestamp(),
          });
        }
        if (pointsCredited > 0) {
          tx.set(doc(db, 'loyaltyTransactions', makeId('LTX')), {
            restaurantId: targetRestaurantId,
            branchId: targetBranchId,
            environment: params.environment,
            customerUid: bill.customerUid,
            billId: params.billId,
            type: 'EARN',
            points: pointsCredited,
            rupeeValue: Number((pointsCredited * Number(params.settings.loyaltyPointValueInr || 0.5)).toFixed(2)),
            note: `Earned on UPI verification of ${bill.invoiceNumber}`.slice(0, 200),
            status: 'COMPLETED',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
            createdBy: params.actor.uid,
          });
        }
        if (redeemedPts > 0) {
          tx.set(doc(db, 'loyaltyTransactions', makeId('LTX')), {
            restaurantId: targetRestaurantId,
            branchId: targetBranchId,
            environment: params.environment,
            customerUid: bill.customerUid,
            billId: params.billId,
            type: 'REDEEM',
            points: -redeemedPts,
            rupeeValue: Number(bill.loyaltyDiscountAmount || 0),
            note: `Redeemed on ${bill.invoiceNumber}`.slice(0, 200),
            status: 'COMPLETED',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
            createdBy: params.actor.uid,
          });
        }
        loyaltyCreditedFlag = true;
      }

      tx.update(billRef, {
        verifiedPaidAmount: newVerifiedPaid,
        outstandingBalance: newOutstanding,
        status: settled ? 'PAID' : 'PARTIALLY_PAID',
        loyaltyPointsCredited: loyaltyCreditedFlag
          ? Math.max(0, Math.floor(Number(bill.loyaltyPointsCredited || pointsCredited)))
          : 0,
        loyaltyCredited: loyaltyCreditedFlag,
        updatedAt: serverTimestamp(),
      });

      if (settled && sessionRef && sessionSnap?.exists()) {
        tx.update(sessionRef, {
          status: 'SETTLED',
          updatedAt: serverTimestamp(),
        });
      }
      if (settled && tableRef && tableSnap?.exists()) {
        tx.update(tableRef, {
          serviceRequest: 'NONE',
          updatedAt: serverTimestamp(),
        });
      }

      return { settled, pointsCredited, targetRestaurantId, targetBranchId };
    });

    await logAuditEvent({
      restaurantId: res.targetRestaurantId,
      branchId: res.targetBranchId,
      environment: params.environment,
      actorUid: params.actor.uid,
      actorEmail: params.actor.email || '',
      actorRole: params.actorRole,
      action: 'VERIFY_DIRECT_UPI',
      entityType: 'payment',
      entityId: params.paymentId,
      summary: `Confirmed bank credit for Direct UPI payment ₹${params.amount.toFixed(2)} on bill ${params.billId}.`,
    });

    return { settled: res.settled, pointsCredited: res.pointsCredited };
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `payments/${params.paymentId}`);
  }
}

export async function resolveTableServiceRequest(params: {
  restaurantId?: string;
  branchId?: string;
  tableId: string;
  tableLabel?: string;
  requestType?: string;
  notificationId?: string;
  actor: User;
  actorRole: UserRole;
  environment: AppEnvironment;
}): Promise<void> {
  try {
    const batch = writeBatch(db);
    const tableRef = doc(db, 'tables', params.tableId);
    const tableSnap = await getDoc(tableRef);
    const tData = tableSnap.exists() ? tableSnap.data() : null;
    const targetRestaurantId = params.restaurantId || String(tData?.restaurantId || DEFAULT_RESTAURANT_ID);
    const targetBranchId = params.branchId || String(tData?.branchId || DEFAULT_BRANCH_ID);

    if (tData) {
      const shouldResetEmptyPending = !tData.activeSessionId && tData.status === 'PAYMENT_PENDING';
      batch.update(tableRef, {
        serviceRequest: 'NONE',
        ...(shouldResetEmptyPending ? { status: 'AVAILABLE' } : {}),
        updatedAt: serverTimestamp(),
      });
    }

    if (params.notificationId) {
      batch.update(doc(db, 'notifications', params.notificationId), {
        isRead: true,
        status: 'ACKNOWLEDGED',
        updatedAt: serverTimestamp(),
      });
    } else {
      const notifSnap = await getDocs(
        query(
          collection(db, 'notifications'),
          where('restaurantId', '==', targetRestaurantId),
          where('tableId', '==', params.tableId)
        )
      );
      notifSnap.docs.forEach((d) => {
        const data = d.data();
        if (
          data.environment === params.environment &&
          !data.isRead &&
          (data.type === 'BILL_REQUEST' || data.type === 'WAITER_CALL' || data.type === 'WATER_REQUEST')
        ) {
          batch.update(d.ref, {
            isRead: true,
            status: 'ACKNOWLEDGED',
            updatedAt: serverTimestamp(),
          });
        }
      });
    }

    await batch.commit();

    await logAuditEvent({
      restaurantId: targetRestaurantId,
      branchId: targetBranchId,
      environment: params.environment,
      actorUid: params.actor.uid,
      actorEmail: params.actor.email || '',
      actorRole: params.actorRole,
      action: 'RESOLVE_SERVICE_REQUEST',
      entityType: 'table',
      entityId: params.tableId,
      summary: `Resolved ${params.requestType || 'service'} request on ${params.tableLabel || params.tableId}.`,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `tables/${params.tableId}`);
  }
}

export async function resetStaleTableToAvailable(params: {
  table: DiningTableDoc;
  actor: User;
  actorRole: UserRole;
  environment: AppEnvironment;
  revertToServedOnly?: boolean;
}): Promise<void> {
  const targetRestaurantId = params.table.restaurantId || DEFAULT_RESTAURANT_ID;
  const targetBranchId = params.table.branchId || DEFAULT_BRANCH_ID;
  try {
    const batch = writeBatch(db);
    const tableRef = doc(db, 'tables', params.table.id);

    if (params.revertToServedOnly && params.table.activeSessionId) {
      batch.update(tableRef, {
        status: 'SERVED',
        serviceRequest: 'NONE',
        updatedAt: serverTimestamp(),
      });
    } else {
      if (params.table.activeSessionId) {
        const sesRef = doc(db, 'tableSessions', params.table.activeSessionId);
        const sesSnap = await getDoc(sesRef);
        if (sesSnap.exists() && sesSnap.data().status !== 'CLOSED') {
          batch.update(sesRef, {
            status: 'CLOSED',
            closedAt: new Date().toISOString(),
            updatedAt: serverTimestamp(),
          });
        }
      }
      batch.update(tableRef, {
        status: 'AVAILABLE',
        activeSessionId: '',
        currentCustomerName: '',
        currentOrderId: '',
        itemCount: 0,
        runningBill: 0,
        sessionStartedAt: '',
        serviceRequest: 'NONE',
        updatedAt: serverTimestamp(),
      });
    }

    const notifSnap = await getDocs(
      query(
        collection(db, 'notifications'),
        where('restaurantId', '==', targetRestaurantId),
        where('tableId', '==', params.table.id)
      )
    );
    notifSnap.docs.forEach((d) => {
      const data = d.data();
      if (
        !data.isRead &&
        (data.type === 'BILL_REQUEST' || data.type === 'WAITER_CALL' || data.type === 'WATER_REQUEST')
      ) {
        batch.update(d.ref, {
          isRead: true,
          status: 'ACKNOWLEDGED',
          updatedAt: serverTimestamp(),
        });
      }
    });

    await batch.commit();

    await logAuditEvent({
      restaurantId: targetRestaurantId,
      branchId: targetBranchId,
      environment: params.environment,
      actorUid: params.actor.uid,
      actorEmail: params.actor.email || '',
      actorRole: params.actorRole,
      action: params.revertToServedOnly ? 'REVERT_TABLE_SERVED' : 'RESET_TABLE_AVAILABLE',
      entityType: 'table',
      entityId: params.table.id,
      summary: params.revertToServedOnly
        ? `Reverted ${params.table.label} from Payment Pending back to Served.`
        : `Cleared stale session and reset ${params.table.label} to Available.`,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `tables/${params.table.id}`);
  }
}

export async function closeTableSessionAfterSettlement(params: {
  table: DiningTableDoc;
  bill?: BillDoc | null;
  actor: User;
  actorRole: UserRole;
  environment: AppEnvironment;
}): Promise<void> {
  if (!params.table.activeSessionId) {
    throw new Error('This table has no active session.');
  }
  if (!params.bill || params.bill.status !== 'PAID' || params.bill.outstandingBalance > 0) {
    throw new Error('Table cannot be released until the full bill is settled (outstanding balance ₹0.00).');
  }

  const targetRestaurantId = params.table.restaurantId || DEFAULT_RESTAURANT_ID;
  const targetBranchId = params.table.branchId || DEFAULT_BRANCH_ID;

  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'tableSessions', params.table.activeSessionId), {
      status: 'CLOSED',
      closedAt: new Date().toISOString(),
      updatedAt: serverTimestamp(),
    });
    batch.update(doc(db, 'tables', params.table.id), {
      status: 'AVAILABLE',
      activeSessionId: '',
      currentCustomerName: '',
      currentOrderId: '',
      itemCount: 0,
      runningBill: 0,
      sessionStartedAt: '',
      serviceRequest: 'NONE',
      updatedAt: serverTimestamp(),
    });
    await batch.commit();

    await logAuditEvent({
      restaurantId: targetRestaurantId,
      branchId: targetBranchId,
      environment: params.environment,
      actorUid: params.actor.uid,
      actorEmail: params.actor.email || '',
      actorRole: params.actorRole,
      action: 'CLOSE_TABLE_SESSION',
      entityType: 'table',
      entityId: params.table.id,
      summary: `Closed session for Table ${params.table.tableNumber} after full settlement (${params.bill.invoiceNumber}).`,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `tables/${params.table.id}`);
  }
}

export async function transferTableSession(params: {
  sourceTable: DiningTableDoc;
  targetTable: DiningTableDoc;
  actor: User;
  actorRole: UserRole;
  environment: AppEnvironment;
}): Promise<void> {
  if (!params.sourceTable.activeSessionId) {
    throw new Error('Source table has no active session.');
  }
  if (params.targetTable.status !== 'AVAILABLE' || params.targetTable.activeSessionId) {
    throw new Error('Target table must be Available.');
  }

  const targetRestaurantId = params.sourceTable.restaurantId || DEFAULT_RESTAURANT_ID;
  const targetBranchId = params.sourceTable.branchId || DEFAULT_BRANCH_ID;

  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'tableSessions', params.sourceTable.activeSessionId), {
      tableId: params.targetTable.id,
      tableNumber: params.targetTable.tableNumber,
      updatedAt: serverTimestamp(),
    });
    batch.update(doc(db, 'tables', params.targetTable.id), {
      status: params.sourceTable.status,
      activeSessionId: params.sourceTable.activeSessionId,
      currentCustomerName: params.sourceTable.currentCustomerName || '',
      currentOrderId: params.sourceTable.currentOrderId || '',
      itemCount: params.sourceTable.itemCount || 0,
      runningBill: params.sourceTable.runningBill || 0,
      sessionStartedAt: params.sourceTable.sessionStartedAt || '',
      serviceRequest: 'NONE',
      updatedAt: serverTimestamp(),
    });
    batch.update(doc(db, 'tables', params.sourceTable.id), {
      status: 'AVAILABLE',
      activeSessionId: '',
      currentCustomerName: '',
      currentOrderId: '',
      itemCount: 0,
      runningBill: 0,
      sessionStartedAt: '',
      serviceRequest: 'NONE',
      updatedAt: serverTimestamp(),
    });
    await batch.commit();

    await logAuditEvent({
      restaurantId: targetRestaurantId,
      branchId: targetBranchId,
      environment: params.environment,
      actorUid: params.actor.uid,
      actorEmail: params.actor.email || '',
      actorRole: params.actorRole,
      action: 'TRANSFER_TABLE',
      entityType: 'table',
      entityId: params.sourceTable.id,
      summary: `Transferred active session from Table ${params.sourceTable.tableNumber} to Table ${params.targetTable.tableNumber}.`,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `tables/${params.sourceTable.id}`);
  }
}

export async function mergeTableSessions(params: {
  sourceTable: DiningTableDoc;
  targetTable: DiningTableDoc;
  actor: User;
  actorRole: UserRole;
  environment: AppEnvironment;
}): Promise<void> {
  if (!params.sourceTable.activeSessionId || !params.targetTable.activeSessionId) {
    throw new Error('Both tables must have active sessions to merge.');
  }
  if (params.sourceTable.id === params.targetTable.id) {
    throw new Error('Cannot merge a table with itself.');
  }

  const targetRestaurantId = params.sourceTable.restaurantId || DEFAULT_RESTAURANT_ID;
  const targetBranchId = params.sourceTable.branchId || DEFAULT_BRANCH_ID;

  try {
    const ordersSnap = await getDocs(
      query(
        collection(db, 'orders'),
        where('restaurantId', '==', targetRestaurantId),
        where('sessionId', '==', params.sourceTable.activeSessionId)
      )
    );

    const batch = writeBatch(db);
    ordersSnap.forEach((oDoc) => {
      batch.update(oDoc.ref, {
        sessionId: params.targetTable.activeSessionId,
        tableId: params.targetTable.id,
        tableNumber: params.targetTable.tableNumber,
        updatedAt: serverTimestamp(),
      });
    });

    batch.update(doc(db, 'tableSessions', params.sourceTable.activeSessionId), {
      status: 'MERGED',
      mergedIntoSessionId: params.targetTable.activeSessionId,
      closedAt: new Date().toISOString(),
      updatedAt: serverTimestamp(),
    });

    batch.update(doc(db, 'tables', params.targetTable.id), {
      itemCount: Number(params.targetTable.itemCount || 0) + Number(params.sourceTable.itemCount || 0),
      runningBill: Number(params.targetTable.runningBill || 0) + Number(params.sourceTable.runningBill || 0),
      updatedAt: serverTimestamp(),
    });

    batch.update(doc(db, 'tables', params.sourceTable.id), {
      status: 'AVAILABLE',
      activeSessionId: '',
      currentCustomerName: '',
      currentOrderId: '',
      itemCount: 0,
      runningBill: 0,
      sessionStartedAt: '',
      serviceRequest: 'NONE',
      updatedAt: serverTimestamp(),
    });

    await batch.commit();

    await logAuditEvent({
      restaurantId: targetRestaurantId,
      branchId: targetBranchId,
      environment: params.environment,
      actorUid: params.actor.uid,
      actorEmail: params.actor.email || '',
      actorRole: params.actorRole,
      action: 'MERGE_TABLES',
      entityType: 'table',
      entityId: params.targetTable.id,
      summary: `Merged Table ${params.sourceTable.tableNumber} into Table ${params.targetTable.tableNumber}.`,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `tables/${params.targetTable.id}`);
  }
}

export async function processAuthorizedRefund(params: {
  bill: BillDoc;
  paymentId: string;
  method: PaymentMethod;
  razorpayPaymentId?: string;
  amount: number;
  reason: string;
  settings: SettingsDoc;
  actor: User;
  actorRole: UserRole;
  environment: AppEnvironment;
}): Promise<void> {
  if (params.actorRole !== 'OWNER' && params.actorRole !== 'MANAGER') {
    throw new Error('Only an authorized Owner or Manager can issue refunds.');
  }
  if (params.amount <= 0 || params.amount > params.bill.verifiedPaidAmount) {
    throw new Error('Refund amount must be positive and cannot exceed verified paid amount.');
  }

  const targetRestaurantId = params.bill.restaurantId || DEFAULT_RESTAURANT_ID;
  const targetBranchId = params.bill.branchId || DEFAULT_BRANCH_ID;
  const custDocId = getTenantCustomerDocId(targetRestaurantId, params.bill.customerUid);

  let razorpayRefundId = '';
  if (params.method === 'RAZORPAY' && params.razorpayPaymentId) {
    const resp = await authedFetch('/api/payments/razorpay/refund', {
      method: 'POST',
      body: JSON.stringify({
        razorpayPaymentId: params.razorpayPaymentId,
        amountInr: params.amount,
        reason: params.reason,
        environment: params.environment,
      }),
    });
    const data = await parseApiJson<{ error?: string; refundId?: string }>(resp, 'Razorpay Refund');
    if (!resp.ok) {
      throw new Error(data.error || 'Razorpay refund API error');
    }
    razorpayRefundId = data.refundId || '';
  }

  const refundId = makeId('RFD');
  try {
    await runTransaction(db, async (tx) => {
      const billRef = doc(db, 'bills', params.bill.id);
      const loyaltyRef = doc(db, 'loyaltyAccounts', custDocId);
      const billSnap = await tx.get(billRef);
      const loyaltySnap = await tx.get(loyaltyRef);
      if (!billSnap.exists()) throw new Error('Bill not found.');

      const prevRefunded = Number(billSnap.data().refundedAmount || 0);
      const nextRefunded = Number((prevRefunded + params.amount).toFixed(2));
      const fullyRefunded = nextRefunded >= Number(billSnap.data().verifiedPaidAmount || 0);

      tx.set(doc(db, 'refunds', refundId), {
        restaurantId: targetRestaurantId,
        branchId: targetBranchId,
        environment: params.environment,
        billId: params.bill.id,
        paymentId: params.paymentId,
        amount: params.amount,
        reason: params.reason.slice(0, 240),
        method: params.method,
        razorpayRefundId,
        status: 'PROCESSED',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        createdBy: params.actor.uid,
      });

      tx.update(billRef, {
        refundedAmount: nextRefunded,
        status: fullyRefunded ? 'REFUNDED' : billSnap.data().status,
        updatedAt: serverTimestamp(),
      });

      if (billSnap.data().loyaltyCredited && loyaltySnap.exists()) {
        const earned = Number(billSnap.data().loyaltyPointsCredited || 0);
        const ratio = Math.min(1, params.amount / Math.max(1, Number(billSnap.data().totalPayable || 1)));
        const reversePts = Math.floor(earned * ratio);
        const currentPts = Number(loyaltySnap.data().currentPoints || 0);
        const actualReversed = Math.min(currentPts, reversePts);
        if (actualReversed > 0) {
          tx.update(loyaltyRef, {
            currentPoints: Math.max(0, currentPts - actualReversed),
            updatedAt: serverTimestamp(),
          });
          tx.set(doc(db, 'loyaltyTransactions', makeId('LTX')), {
            restaurantId: targetRestaurantId,
            branchId: targetBranchId,
            environment: params.environment,
            customerUid: params.bill.customerUid,
            billId: params.bill.id,
            type: 'REVERSAL',
            points: -actualReversed,
            rupeeValue: Number((actualReversed * Number(params.settings.loyaltyPointValueInr || 0.5)).toFixed(2)),
            note: `Reversed due to refund on ${params.bill.invoiceNumber}`,
            status: 'COMPLETED',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
            createdBy: params.actor.uid,
          });
        }
      }
    });

    await logAuditEvent({
      restaurantId: targetRestaurantId,
      branchId: targetBranchId,
      environment: params.environment,
      actorUid: params.actor.uid,
      actorEmail: params.actor.email || '',
      actorRole: params.actorRole,
      action: 'PROCESS_REFUND',
      entityType: 'refund',
      entityId: refundId,
      summary: `Issued ₹${params.amount.toFixed(2)} refund (${params.method}) for ${params.bill.invoiceNumber}: ${params.reason}`,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `refunds/${refundId}`);
  }
}

export async function sendWhatsAppInvoiceForBill(params: {
  bill: BillDoc;
  paymentMethodLabel: string;
  messageType: 'PAID_RECEIPT' | 'UNPAID_BILL' | 'PAYMENT_REMINDER';
  settings: SettingsDoc;
  actor: User;
  environment: AppEnvironment;
  isManualResend?: boolean;
  restaurantName?: string;
  restaurant?: RestaurantDoc | null;
  branch?: BranchDoc | null;
}): Promise<{ status: string; providerMessageId: string }> {
  if (params.messageType === 'PAID_RECEIPT' && params.bill.status !== 'PAID') {
    throw new Error('Cannot send a Paid Receipt for an unpaid invoice.');
  }
  if (!params.isManualResend && params.messageType === 'PAID_RECEIPT' && params.bill.whatsappSent) {
    throw new Error('Paid WhatsApp receipt has already been sent automatically. Use Manual Resend if needed.');
  }
  if (!params.bill.customerMobile) {
    throw new Error('Customer mobile number is missing on this invoice.');
  }

  const targetRestaurantId = params.bill.restaurantId || DEFAULT_RESTAURANT_ID;
  const targetBranchId = params.bill.branchId || DEFAULT_BRANCH_ID;
  const hotelName =
    params.restaurantName || params.restaurant?.name || params.settings.merchantDisplayName || PLATFORM_NAME;

  const pdfBase64 = await getInvoicePdfBase64WithQr(
    params.bill,
    params.restaurant || null,
    params.branch || null,
    params.settings
  );
  const resp = await authedFetch('/api/whatsapp/send-invoice', {
    method: 'POST',
    body: JSON.stringify({
      recipientPhone: params.bill.customerMobile,
      messageType: params.messageType,
      invoiceNumber: params.bill.invoiceNumber,
      tableNumber: params.bill.tableNumber,
      amountInr: params.bill.totalPayable,
      paymentMethod: params.paymentMethodLabel,
      loyaltyPointsEarned: params.bill.loyaltyPointsCredited || 0,
      whatsappConsent: true,
      environment: params.environment,
      pdfBase64,
      templateName: params.settings.whatsappTemplateName || 'hotel_invoice_receipt',
      restaurantName: hotelName,
    }),
  });
  const data = await parseApiJson<{ status?: string; providerMessageId?: string; error?: string }>(
    resp,
    'WhatsApp Invoice Delivery'
  );
  if (!resp.ok) {
    throw new Error(data.error || 'WhatsApp delivery failed');
  }

  const msgId = makeId('WA');
  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'whatsappMessages', msgId), {
      restaurantId: targetRestaurantId,
      branchId: targetBranchId,
      environment: params.environment,
      billId: params.bill.id,
      invoiceNumber: params.bill.invoiceNumber,
      customerUid: params.bill.customerUid,
      recipientPhone: params.bill.customerMobile,
      messageType: params.messageType,
      providerMessageId: data.providerMessageId || '',
      status: data.status || 'SENT',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      createdBy: params.actor.uid,
    });
    if (params.messageType === 'PAID_RECEIPT') {
      batch.update(doc(db, 'bills', params.bill.id), {
        whatsappSent: true,
        updatedAt: serverTimestamp(),
      });
    }
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `whatsappMessages/${msgId}`);
  }

  return { status: data.status || 'SENT', providerMessageId: data.providerMessageId || '' };
}
