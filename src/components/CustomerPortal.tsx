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
import {
  Award,
  Bell,
  CheckCircle2,
  Droplets,
  Gift,
  Minus,
  Plus,
  QrCode,
  Receipt,
  Search,
  ShoppingBag,
  Trash2,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase';
import {
  type AppEnvironment,
  type BillDoc,
  type BranchDoc,
  type CustomerDoc,
  type DiningTableDoc,
  type DiscountDoc,
  type LoyaltyAccountDoc,
  type MenuCategoryDoc,
  type MenuItemDoc,
  type OrderDoc,
  type OrderItemSummary,
  type PublicBrandingDoc,
  type RestaurantDoc,
  type SettingsDoc,
  type UserRole,
  DEFAULT_BRANCH_ID,
  DEFAULT_RESTAURANT_ID,
  formatDateTimeIST,
  formatInr,
  getTenantCustomerDocId,
  PLATFORM_NAME,
} from '../types';
import { placeTableOrder, upsertCustomerProfile } from '../services/posService';
import { QrScannerModal } from './QrScannerModal';

interface CustomerPortalProps {
  restaurantId: string;
  branchId: string;
  restaurant?: RestaurantDoc | null;
  branch?: BranchDoc | null;
  publicBranding?: PublicBrandingDoc | null;
  onTenantDetected?: (restaurantId: string, branchId: string) => void;
  user: User;
  userRole: UserRole;
  environment: AppEnvironment;
  settings: SettingsDoc | null;
  initialTableId?: string;
  initialQrToken?: string;
}

const DISH_IMAGE_BY_KEYWORD: Array<{ match: RegExp; src: string }> = [
  { match: /paneer|tikka|kadai|masala|kofta/i, src: '/src/assets/images/dish_paneer_tikka_1795957103552.jpg' },
  { match: /thali|maharashtrian|pune|bhaji|vadi/i, src: '/src/assets/images/dish_maharashtrian_thali_1795957103816.jpg' },
  { match: /dosa|idli|uttapam|vada|south/i, src: '/src/assets/images/dish_masala_dosa_1795957103667.jpg' },
  { match: /biryani|pulao|rice|handi/i, src: '/src/assets/images/dish_veg_biryani_1795957104659.jpg' },
  { match: /gulab|jamun|sweet|dessert|halwa|rasmalai/i, src: '/src/assets/images/dish_gulab_jamun_1795957104712.jpg' },
];

function resolveDishImage(item: MenuItemDoc): string | null {
  if (item.imageUrl && item.imageUrl.trim().length > 0) return item.imageUrl;
  const hay = `${item.name} ${item.categoryName || ''}`;
  const found = DISH_IMAGE_BY_KEYWORD.find((r) => r.match.test(hay));
  return found ? found.src : null;
}

function toTimestampMs(val: unknown): number {
  if (!val) return 0;
  if (
    typeof val === 'object' &&
    val !== null &&
    'toMillis' in val &&
    typeof (val as { toMillis: () => number }).toMillis === 'function'
  ) {
    return (val as { toMillis: () => number }).toMillis();
  }
  if (typeof val === 'string' || typeof val === 'number') {
    const t = new Date(val).getTime();
    return Number.isNaN(t) ? 0 : t;
  }
  return 0;
}

export const CustomerPortal: React.FC<CustomerPortalProps> = ({
  restaurantId,
  branchId,
  restaurant,
  branch,
  publicBranding,
  onTenantDetected,
  user,
  userRole,
  environment,
  settings,
  initialTableId,
  initialQrToken,
}) => {
  const isStaffPreview = userRole !== 'CUSTOMER';
  const hotelName = restaurant?.name || publicBranding?.restaurantName || PLATFORM_NAME;
  const branchLabel = branch?.name || publicBranding?.branchLabel || 'Dining Hall';
  const heroTagline =
    publicBranding?.tagline ||
    restaurant?.tagline ||
    'Browse our live menu, customize your preferences, and send orders directly to your table.';
  const heroImageSrc =
    publicBranding?.heroImageUrl ||
    restaurant?.heroImageUrl ||
    '/src/assets/images/meera_hero_dining_1795957103348.jpg';

  const [tenantTables, setTenantTables] = useState<DiningTableDoc[]>([]);
  const [tableId, setTableId] = useState(
    initialTableId || (isStaffPreview && restaurantId === DEFAULT_RESTAURANT_ID ? 'table-01' : '')
  );
  const [qrTokenInput, setQrTokenInput] = useState(initialQrToken || '');
  const [qrScannerOpen, setQrScannerOpen] = useState(false);
  const [activeTable, setActiveTable] = useState<DiningTableDoc | null>(null);
  const [tableError, setTableError] = useState<string>('');

  const [customerProfile, setCustomerProfile] = useState<CustomerDoc | null>(null);
  const [loyaltyAccount, setLoyaltyAccount] = useState<LoyaltyAccountDoc | null>(null);
  const [guestName, setGuestName] = useState(user.displayName || '');
  const [guestMobile, setGuestMobile] = useState('');
  const [guestEmail, setGuestEmail] = useState(user.email || '');
  const [whatsappConsent, setWhatsappConsent] = useState(true);
  const [profileConfirmed, setProfileConfirmed] = useState(false);
  const [profileSaving, setProfileSaving] = useState(false);

  const [categories, setCategories] = useState<MenuCategoryDoc[]>([]);
  const [menuItems, setMenuItems] = useState<MenuItemDoc[]>([]);
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>('ALL');
  const [searchTerm, setSearchTerm] = useState('');

  const [cart, setCart] = useState<OrderItemSummary[]>([]);
  const [specialInstructions, setSpecialInstructions] = useState('');
  const [cartOpen, setCartOpen] = useState(false);
  const [selectedVariantItem, setSelectedVariantItem] = useState<MenuItemDoc | null>(null);
  const [chosenVariantIdx, setChosenVariantIdx] = useState<number>(0);
  const [chosenAddons, setChosenAddons] = useState<number[]>([]);
  const [itemNote, setItemNote] = useState('');

  const [sessionOrders, setSessionOrders] = useState<OrderDoc[]>([]);
  const [sessionBill, setSessionBill] = useState<BillDoc | null>(null);
  const [activeOffers, setActiveOffers] = useState<DiscountDoc[]>([]);
  const [activeTab, setActiveTab] = useState<'MENU' | 'ORDERS' | 'LOYALTY'>('MENU');
  const [submitting, setSubmitting] = useState(false);
  const [feedbackMsg, setFeedbackMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    if (initialTableId && initialQrToken) {
      setTableId(initialTableId);
      setQrTokenInput(initialQrToken);
    }
  }, [initialTableId, initialQrToken]);

  // For staff preview mode, load live tables of the active tenant so they can preview any hotel
  useEffect(() => {
    if (!isStaffPreview || !restaurantId) {
      setTenantTables([]);
      return;
    }
    const unsub = onSnapshot(
      query(collection(db, 'tables'), where('restaurantId', '==', restaurantId)),
      (snap) => {
        const list = snap.docs
          .map((d) => ({ id: d.id, ...d.data() } as DiningTableDoc))
          .sort((a, b) => a.tableNumber.localeCompare(b.tableNumber));
        setTenantTables(list);
        setTableId((prev) => {
          if (prev && list.some((t) => t.id === prev)) return prev;
          return list[0]?.id || '';
        });
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'tables')
    );
    return () => unsub();
  }, [isStaffPreview, restaurantId]);

  const qrVerified = isStaffPreview
    ? Boolean(activeTable)
    : Boolean(activeTable && qrTokenInput && activeTable.qrToken === qrTokenInput);

  // Listen to selected table via real-time QR validation
  useEffect(() => {
    setTableError('');
    if (!tableId) {
      setActiveTable(null);
      return;
    }
    const unsubTable = onSnapshot(
      doc(db, 'tables', tableId),
      (snap) => {
        if (!snap.exists()) {
          setTableError(`Table "${tableId}" was not found. Please scan a valid dining table QR code.`);
          setActiveTable(null);
          return;
        }
        const data = { id: snap.id, ...snap.data() } as DiningTableDoc;
        if (!data.isEnabled) {
          setTableError(`${data.label} is currently disabled. Please ask our staff for assistance.`);
          setActiveTable(null);
          return;
        }
        if (!isStaffPreview && (!qrTokenInput || data.qrToken !== qrTokenInput)) {
          setTableError('Invalid or expired table QR session token. Please rescan the QR code on your table.');
          setActiveTable(null);
          return;
        }
        setActiveTable(data);
        if (isStaffPreview && !qrTokenInput) {
          setQrTokenInput(data.qrToken);
        }
      },
      (err) => {
        setTableError(err instanceof Error ? err.message : 'Unable to validate table QR code.');
      }
    );
    return () => {
      unsubTable();
    };
  }, [tableId, qrTokenInput, isStaffPreview]);

  function handleVerifiedQrTable(table: DiningTableDoc) {
    setTableError('');
    setTableId(table.id);
    setQrTokenInput(table.qrToken);
    setActiveTable(table);
    const resolvedRestId = table.restaurantId || restaurantId;
    const resolvedBranchId =
      table.branchId ||
      (resolvedRestId === DEFAULT_RESTAURANT_ID ? DEFAULT_BRANCH_ID : `${resolvedRestId}-main`);
    try {
      sessionStorage.setItem('myhotel_qr_table', table.id);
      sessionStorage.setItem('myhotel_qr_token', table.qrToken);
      sessionStorage.setItem('myhotel_qr_restaurant', resolvedRestId);
      sessionStorage.setItem('myhotel_qr_branch', resolvedBranchId);
      sessionStorage.setItem('meera_qr_table', table.id);
      sessionStorage.setItem('meera_qr_token', table.qrToken);
      const nextUrl = new URL(window.location.href);
      nextUrl.searchParams.set('mode', 'qr');
      nextUrl.searchParams.set('table', table.id);
      nextUrl.searchParams.set('token', table.qrToken);
      nextUrl.searchParams.set('restaurant', resolvedRestId);
      nextUrl.searchParams.set('branch', resolvedBranchId);
      window.history.replaceState({}, '', nextUrl.toString());
    } catch {
      // Ignore history/storage errors
    }
    if (resolvedRestId && resolvedRestId !== restaurantId) {
      onTenantDetected?.(resolvedRestId, resolvedBranchId);
    }
    setFeedbackMsg({
      type: 'success',
      text: `${table.label} verified via QR code. You can now submit your order.`,
    });
  }

  // Listen to customer's own profile & loyalty account (tenant-scoped doc ID)
  useEffect(() => {
    if (!restaurantId) return;
    const custDocId = getTenantCustomerDocId(restaurantId, user.uid);
    const custRef = doc(db, 'customers', custDocId);
    const unsubCust = onSnapshot(
      custRef,
      (snap) => {
        if (snap.exists()) {
          const data = { id: snap.id, ...snap.data() } as CustomerDoc;
          setCustomerProfile(data);
          setGuestName(data.name);
          setGuestMobile(data.mobile);
          setGuestEmail(data.email || user.email || '');
          setWhatsappConsent(data.whatsappConsent);
          if (data.mobile && data.mobile.length >= 10) {
            setProfileConfirmed(true);
          }
        } else {
          setCustomerProfile(null);
          setProfileConfirmed(false);
        }
      },
      (err) => handleFirestoreError(err, OperationType.GET, `customers/${custDocId}`)
    );

    const loyRef = doc(db, 'loyaltyAccounts', custDocId);
    const unsubLoy = onSnapshot(
      loyRef,
      (snap) => {
        if (snap.exists()) {
          setLoyaltyAccount({ id: snap.id, ...snap.data() } as LoyaltyAccountDoc);
        } else {
          setLoyaltyAccount(null);
        }
      },
      (err) => handleFirestoreError(err, OperationType.GET, `loyaltyAccounts/${custDocId}`)
    );

    return () => {
      unsubCust();
      unsubLoy();
    };
  }, [restaurantId, user.uid, user.email]);

  // Listen to published menu categories and items for the active hotel
  useEffect(() => {
    if (!restaurantId) return;
    const catQ = query(
      collection(db, 'menuCategories'),
      where('restaurantId', '==', restaurantId),
      where('isPublished', '==', true)
    );
    const unsubCat = onSnapshot(
      catQ,
      (snap) => {
        const list = snap.docs
          .map((d) => ({ id: d.id, ...d.data() } as MenuCategoryDoc))
          .filter((c) => c.status === 'ACTIVE')
          .sort((a, b) => a.displayOrder - b.displayOrder);
        setCategories(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'menuCategories')
    );

    const itemQ = query(
      collection(db, 'menuItems'),
      where('restaurantId', '==', restaurantId),
      where('isPublished', '==', true)
    );
    const unsubItems = onSnapshot(
      itemQ,
      (snap) => {
        const list = snap.docs
          .map((d) => ({ id: d.id, ...d.data() } as MenuItemDoc))
          .filter((i) => i.status === 'ACTIVE' && i.isAvailable);
        setMenuItems(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'menuItems')
    );

    const offersQ = query(
      collection(db, 'discounts'),
      where('restaurantId', '==', restaurantId),
      where('status', '==', 'ACTIVE')
    );
    const unsubOffers = onSnapshot(
      offersQ,
      (snap) => {
        setActiveOffers(snap.docs.map((d) => ({ id: d.id, ...d.data() } as DiscountDoc)));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'discounts')
    );

    return () => {
      unsubCat();
      unsubItems();
      unsubOffers();
    };
  }, [restaurantId]);

  // Listen to customer's own orders in current environment & active hotel
  useEffect(() => {
    if (!restaurantId) return;
    const ordQ = query(
      collection(db, 'orders'),
      where('restaurantId', '==', restaurantId),
      where('customerUid', '==', user.uid)
    );
    const unsubOrd = onSnapshot(
      ordQ,
      (snap) => {
        const list = snap.docs
          .map((d) => ({ id: d.id, ...d.data() } as OrderDoc))
          .filter((o) => o.environment === environment)
          .sort((a, b) => String(b.orderNumber).localeCompare(String(a.orderNumber)));
        setSessionOrders(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'orders')
    );

    const billQ = query(
      collection(db, 'bills'),
      where('restaurantId', '==', restaurantId),
      where('customerUid', '==', user.uid)
    );
    const unsubBill = onSnapshot(
      billQ,
      (snap) => {
        const matching = snap.docs
          .map((d) => ({ id: d.id, ...d.data() } as BillDoc))
          .filter(
            (b) =>
              b.environment === environment &&
              (!activeTable?.activeSessionId || b.sessionId === activeTable.activeSessionId)
          )
          .sort((a, b) => {
            const timeDiff =
              Math.max(toTimestampMs(b.updatedAt), toTimestampMs(b.createdAt)) -
              Math.max(toTimestampMs(a.updatedAt), toTimestampMs(a.createdAt));
            if (timeDiff !== 0) return timeDiff;
            return String(b.invoiceNumber).localeCompare(String(a.invoiceNumber));
          });
        setSessionBill(matching[0] || null);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'bills')
    );

    return () => {
      unsubOrd();
      unsubBill();
    };
  }, [restaurantId, user.uid, environment, activeTable?.activeSessionId]);

  const isCurrentTableSessionBill = Boolean(
    sessionBill && activeTable?.activeSessionId && sessionBill.sessionId === activeTable.activeSessionId
  );

  const hasUnbilledSessionOrders = useMemo(() => {
    if (!sessionBill || !activeTable?.activeSessionId) return false;
    if (sessionBill.sessionId !== activeTable.activeSessionId) return false;
    const billedOrderIds = new Set(sessionBill.orderIds || []);
    return sessionOrders.some(
      (o) =>
        o.sessionId === activeTable.activeSessionId &&
        o.status !== 'CANCELLED' &&
        !billedOrderIds.has(o.orderNumber) &&
        !billedOrderIds.has(o.id)
    );
  }, [sessionBill, activeTable?.activeSessionId, sessionOrders]);

  const isSessionBillPaid = Boolean(
    sessionBill &&
      sessionBill.status === 'PAID' &&
      Number(sessionBill.outstandingBalance || 0) <= 0 &&
      !hasUnbilledSessionOrders
  );

  const isSessionBillRefunded = Boolean(
    sessionBill && sessionBill.status === 'REFUNDED' && !hasUnbilledSessionOrders
  );

  const isSessionBillSettled = isSessionBillPaid || isSessionBillRefunded;

  const filteredItems = useMemo(() => {
    const term = searchTerm.trim().toLowerCase();
    return menuItems.filter((item) => {
      const catMatch = selectedCategoryId === 'ALL' || item.categoryId === selectedCategoryId;
      const textMatch =
        !term ||
        item.name.toLowerCase().includes(term) ||
        (item.description || '').toLowerCase().includes(term) ||
        (item.categoryName || '').toLowerCase().includes(term);
      return catMatch && textMatch;
    });
  }, [menuItems, selectedCategoryId, searchTerm]);

  const cartTotal = useMemo(() => cart.reduce((sum, i) => sum + i.lineTotal, 0), [cart]);
  const cartCount = useMemo(() => cart.reduce((sum, i) => sum + i.quantity, 0), [cart]);

  async function handleConfirmProfile(e: React.FormEvent) {
    e.preventDefault();
    const digits = guestMobile.replace(/[^0-9]/g, '');
    if (guestName.trim().length < 2) {
      setFeedbackMsg({ type: 'error', text: 'Please enter your full name.' });
      return;
    }
    if (digits.length < 10 || digits.length > 15) {
      setFeedbackMsg({ type: 'error', text: 'Please enter a valid 10-digit mobile number.' });
      return;
    }
    setProfileSaving(true);
    setFeedbackMsg(null);
    try {
      await upsertCustomerProfile({
        restaurantId,
        branchId,
        user,
        name: guestName,
        mobile: digits,
        email: guestEmail,
        whatsappConsent,
        mobileVerified: true,
      });
      setProfileConfirmed(true);
      setFeedbackMsg({
        type: 'success',
        text: customerProfile ? 'Welcome back! Profile & loyalty points synced.' : 'Guest check-in complete. Browse the menu below.',
      });
    } catch (err) {
      setFeedbackMsg({ type: 'error', text: err instanceof Error ? err.message : 'Unable to save details.' });
    } finally {
      setProfileSaving(false);
    }
  }

  function addItemQuick(item: MenuItemDoc) {
    if (item.isSoldOut) return;
    if ((item.variants && item.variants.length > 0) || (item.addons && item.addons.length > 0)) {
      setSelectedVariantItem(item);
      setChosenVariantIdx(0);
      setChosenAddons([]);
      setItemNote('');
      return;
    }
    setCart((prev) => {
      const idx = prev.findIndex((p) => p.menuItemId === item.id && !p.variantName && !p.specialNote);
      if (idx >= 0) {
        const copy = [...prev];
        const qty = copy[idx].quantity + 1;
        copy[idx] = { ...copy[idx], quantity: qty, lineTotal: qty * copy[idx].unitPrice };
        return copy;
      }
      return [
        ...prev,
        {
          menuItemId: item.id,
          name: item.name,
          categoryName: item.categoryName || 'Menu',
          variantName: '',
          quantity: 1,
          unitPrice: item.price,
          taxRate: item.taxRate ?? (settings?.defaultGstRate || 5),
          lineTotal: item.price,
          specialNote: '',
        },
      ];
    });
  }

  function confirmCustomizedItem() {
    if (!selectedVariantItem) return;
    const item = selectedVariantItem;
    const chosenVar = item.variants?.[chosenVariantIdx];
    const basePrice = chosenVar ? chosenVar.price : item.price;
    const addonObjs = chosenAddons.map((i) => item.addons?.[i]).filter(Boolean) as Array<{ name: string; price: number }>;
    const addonTotal = addonObjs.reduce((s, a) => s + a.price, 0);
    const unitPrice = basePrice + addonTotal;
    const variantLabel = [chosenVar?.name, ...addonObjs.map((a) => `+${a.name}`)].filter(Boolean).join(' · ');

    setCart((prev) => [
      ...prev,
      {
        menuItemId: item.id,
        name: item.name,
        categoryName: item.categoryName || 'Menu',
        variantName: variantLabel,
        quantity: 1,
        unitPrice,
        taxRate: item.taxRate ?? (settings?.defaultGstRate || 5),
        lineTotal: unitPrice,
        specialNote: itemNote.trim(),
      },
    ]);
    setSelectedVariantItem(null);
  }

  function updateCartQuantity(index: number, delta: number) {
    setCart((prev) =>
      prev
        .map((c, idx) => {
          if (idx !== index) return c;
          const nextQty = c.quantity + delta;
          if (nextQty <= 0) return null;
          return { ...c, quantity: nextQty, lineTotal: nextQty * c.unitPrice };
        })
        .filter((x): x is OrderItemSummary => x !== null)
    );
  }

  async function handleSubmitOrder() {
    if (cart.length === 0) return;
    if (!qrVerified || !activeTable) {
      setQrScannerOpen(true);
      setFeedbackMsg({
        type: 'error',
        text: 'Please scan your dining table QR code first to submit this order.',
      });
      return;
    }
    setSubmitting(true);
    setFeedbackMsg(null);
    try {
      const targetRestaurantId = activeTable.restaurantId || restaurantId;
      const targetBranchId = activeTable.branchId || branchId;
      const res = await placeTableOrder({
        restaurantId: targetRestaurantId,
        branchId: targetBranchId,
        user,
        environment,
        table: activeTable,
        customerName: guestName || user.displayName || 'Guest',
        customerMobile: guestMobile.replace(/[^0-9]/g, ''),
        customerEmail: guestEmail,
        whatsappConsent,
        items: cart,
        specialInstructions,
      });
      setCart([]);
      setSpecialInstructions('');
      setCartOpen(false);
      setActiveTab('ORDERS');
      // Refresh local table snapshot
      const refreshed = await getDoc(doc(db, 'tables', activeTable.id));
      if (refreshed.exists()) {
        setActiveTable({ id: refreshed.id, ...refreshed.data() } as DiningTableDoc);
      }
      setFeedbackMsg({
        type: 'success',
        text: `Order ${res.orderNumber} sent to ${hotelName} kitchen for Table ${activeTable.tableNumber}.`,
      });
    } catch (err) {
      setFeedbackMsg({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to submit order.',
      });
    } finally {
      setSubmitting(false);
    }
  }

  async function sendServiceRequest(reqType: 'WAITER' | 'WATER' | 'BILL') {
    if (!activeTable) return;
    if (reqType === 'BILL' && !activeTable.activeSessionId) {
      setFeedbackMsg({
        type: 'error',
        text: 'No active order on this table yet. Please submit an order before requesting the bill.',
      });
      return;
    }
    if (reqType === 'BILL' && isCurrentTableSessionBill && isSessionBillSettled) {
      setFeedbackMsg({
        type: 'success',
        text: `Invoice ${sessionBill?.invoiceNumber || ''} is already paid and settled.`,
      });
      return;
    }
    const targetRestaurantId = activeTable.restaurantId || restaurantId;
    const targetBranchId = activeTable.branchId || branchId;
    const notifId = `NTF-${Date.now().toString(36).toUpperCase()}`;
    const labelMap = {
      WAITER: 'Waiter Assistance Requested',
      WATER: 'Drinking Water Requested',
      BILL: 'Bill Settlement Requested',
    };
    try {
      await setDoc(doc(db, 'notifications', notifId), {
        restaurantId: targetRestaurantId,
        branchId: targetBranchId,
        environment,
        type: reqType === 'WAITER' ? 'WAITER_CALL' : reqType === 'WATER' ? 'WATER_REQUEST' : 'BILL_REQUEST',
        tableId: activeTable.id,
        tableNumber: activeTable.tableNumber,
        title: `${labelMap[reqType]} · Table ${activeTable.tableNumber}`,
        message: `${guestName || 'Guest'} at Table ${activeTable.tableNumber} requested ${reqType.toLowerCase()}.`,
        isRead: false,
        status: 'UNREAD',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        createdBy: user.uid,
      });
      await updateDoc(doc(db, 'tables', activeTable.id), {
        serviceRequest: reqType,
        ...(reqType === 'BILL' ? { status: 'PAYMENT_PENDING' } : {}),
        updatedAt: serverTimestamp(),
      });
      setFeedbackMsg({ type: 'success', text: `${labelMap[reqType]} — our staff has been notified.` });
    } catch (err) {
      setFeedbackMsg({ type: 'error', text: err instanceof Error ? err.message : 'Unable to send request.' });
    }
  }

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 pb-28 pt-5">
      {/* Hero Banner & Table Session Strip */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 mb-8 items-stretch">
        <div className="lg:col-span-7 relative overflow-hidden rounded-2xl border border-zinc-200 bg-zinc-900 min-h-[220px] flex items-end">
          <img
            src={heroImageSrc}
            alt={`${hotelName} Dining`}
            referrerPolicy="no-referrer"
            className="absolute inset-0 w-full h-full object-cover opacity-80"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/40 to-transparent" />
          <div className="relative z-10 p-6 text-white w-full">
            <p className="text-xs font-medium tracking-wide text-amber-300 mb-1">
              {restaurant?.hotelType || 'QR Dining & Hospitality'} · {branchLabel}
            </p>
            <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-balance">
              Welcome to {hotelName}
            </h1>
            <p className="text-sm text-zinc-200 mt-1.5 max-w-xl">{heroTagline}</p>
          </div>
        </div>

        <div className="lg:col-span-5 bg-white border border-zinc-200 rounded-2xl p-6 flex flex-col justify-between">
          <div>
            <div className="flex items-start justify-between gap-3 mb-4">
              <div>
                <p className="text-xs text-zinc-500">
                  {qrVerified ? 'QR Verified Dining Table' : 'Table QR Verification Required'}
                </p>
                <h2 className="font-display text-xl font-bold text-zinc-900">
                  {activeTable ? activeTable.label : 'Scan Table QR Code'}
                </h2>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {isStaffPreview && tenantTables.length > 0 && (
                  <select
                    aria-label="Switch dining table"
                    value={tableId}
                    onChange={(e) => {
                      setTableId(e.target.value);
                      setQrTokenInput('');
                    }}
                    className="px-2.5 py-2 text-xs border border-zinc-200 rounded-lg bg-zinc-50 text-zinc-900"
                  >
                    {tenantTables.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                )}
                <button
                  type="button"
                  onClick={() => setQrScannerOpen(true)}
                  className={`min-h-[38px] px-3 py-2 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                    qrVerified
                      ? 'border border-zinc-200 bg-zinc-50 text-zinc-800 hover:bg-zinc-100'
                      : 'bg-emerald-800 text-white hover:bg-emerald-900'
                  }`}
                >
                  <QrCode className="w-3.5 h-3.5" />
                  <span>{qrVerified ? 'Scan New QR' : 'Scan Table QR'}</span>
                </button>
              </div>
            </div>

            {tableError ? (
              <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 mb-4">
                {tableError}
              </div>
            ) : !qrVerified ? (
              <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-950 mb-4 space-y-2">
                <p className="font-semibold">Scan your table QR code to place an order</p>
                <p className="text-amber-800 leading-relaxed">
                  You can browse the menu, offers, past orders, and loyalty points below. Tap <strong>Scan Table QR</strong> to verify your current dining table before ordering.
                </p>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-600 mb-4">
                <span className="inline-flex items-center gap-1 font-medium text-emerald-800">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  QR Verified
                </span>
                <span aria-hidden="true">·</span>
                <span>Status: {activeTable?.status.replace('_', ' ')}</span>
                <span aria-hidden="true">·</span>
                <span>Capacity: {activeTable?.capacity || 4} Guests</span>
                {activeTable?.activeSessionId && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono text-emerald-700 font-medium">
                      Session Total: {formatInr(activeTable.runningBill)}
                    </span>
                  </>
                )}
              </div>
            )}
          </div>

          <div className="grid grid-cols-3 gap-2 pt-3 border-t border-zinc-100">
            <button
              type="button"
              onClick={() => void sendServiceRequest('WAITER')}
              disabled={!qrVerified || !activeTable}
              className="min-h-[44px] flex flex-col items-center justify-center gap-1 px-2 py-2 rounded-lg border border-zinc-200 text-xs font-medium text-zinc-700 hover:bg-zinc-50 transition-colors disabled:opacity-50"
            >
              <Bell className="w-4 h-4 text-amber-700" />
              <span>Waiter</span>
            </button>
            <button
              type="button"
              onClick={() => void sendServiceRequest('WATER')}
              disabled={!qrVerified || !activeTable}
              className="min-h-[44px] flex flex-col items-center justify-center gap-1 px-2 py-2 rounded-lg border border-zinc-200 text-xs font-medium text-zinc-700 hover:bg-zinc-50 transition-colors disabled:opacity-50"
            >
              <Droplets className="w-4 h-4 text-sky-700" />
              <span>Water</span>
            </button>
            <button
              type="button"
              onClick={() => void sendServiceRequest('BILL')}
              disabled={!qrVerified || !activeTable || (isCurrentTableSessionBill && isSessionBillSettled)}
              className={`min-h-[44px] flex flex-col items-center justify-center gap-1 px-2 py-2 rounded-lg border text-xs font-medium transition-colors disabled:opacity-60 ${
                isCurrentTableSessionBill && isSessionBillSettled
                  ? 'border-emerald-200 bg-emerald-50/70 text-emerald-800'
                  : 'border-zinc-200 text-zinc-700 hover:bg-zinc-50'
              }`}
            >
              {isCurrentTableSessionBill && isSessionBillSettled ? (
                <>
                  <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                  <span>Bill Settled</span>
                </>
              ) : (
                <>
                  <Receipt className="w-4 h-4 text-emerald-700" />
                  <span>Bill</span>
                </>
              )}
            </button>
          </div>
        </div>
      </section>

      {feedbackMsg && (
        <div
          className={`mb-6 px-4 py-3 rounded-xl border text-sm flex items-center justify-between gap-4 ${
            feedbackMsg.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-800'
          }`}
        >
          <span>{feedbackMsg.text}</span>
          <button type="button" onClick={() => setFeedbackMsg(null)} className="p-1 text-current opacity-70 hover:opacity-100">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Guest Verification & WhatsApp Consent Card */}
      {!profileConfirmed ? (
        <section className="bg-white border border-zinc-200 rounded-2xl p-6 mb-8 max-w-2xl">
          <h2 className="font-display text-lg font-semibold text-zinc-900 mb-1">
            Confirm Guest Details to Order
          </h2>
          <p className="text-sm text-zinc-500 mb-5">
            Returning guests are recognized by mobile number so your loyalty points apply automatically.
          </p>
          <form onSubmit={handleConfirmProfile} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1.5">Full Name</label>
                <input
                  type="text"
                  required
                  value={guestName}
                  onChange={(e) => setGuestName(e.target.value)}
                  placeholder="Enter your name"
                  className="w-full px-3.5 py-2.5 text-sm border border-zinc-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-zinc-700 mb-1.5">Mobile Number (10 digits)</label>
                <input
                  type="tel"
                  required
                  value={guestMobile}
                  onChange={(e) => setGuestMobile(e.target.value)}
                  placeholder="9876543210"
                  className="w-full px-3.5 py-2.5 text-sm border border-zinc-300 rounded-lg font-mono focus:outline-none focus:ring-2 focus:ring-emerald-700"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-zinc-700 mb-1.5">Email Address</label>
              <input
                type="email"
                value={guestEmail}
                onChange={(e) => setGuestEmail(e.target.value)}
                placeholder="you@example.com"
                className="w-full px-3.5 py-2.5 text-sm border border-zinc-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
              />
            </div>
            <label className="flex items-start gap-3 p-3.5 rounded-xl bg-zinc-50 border border-zinc-200 cursor-pointer">
              <input
                type="checkbox"
                checked={whatsappConsent}
                onChange={(e) => setWhatsappConsent(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-zinc-300 text-emerald-700 focus:ring-emerald-700"
              />
              <span className="text-xs text-zinc-700 leading-relaxed">
                I consent to receive my digital GST invoice PDF and {hotelName} dining updates via WhatsApp.
              </span>
            </label>
            <button
              type="submit"
              disabled={profileSaving}
              className="min-h-[44px] px-6 py-2.5 bg-emerald-800 text-white text-sm font-medium rounded-lg hover:bg-emerald-900 transition-colors disabled:opacity-50"
            >
              {profileSaving ? 'Saving Profile...' : 'Continue to Digital Menu'}
            </button>
          </form>
        </section>
      ) : (
        <>
          {/* Section Switcher */}
          <div className="flex flex-wrap items-center justify-between gap-4 mb-6">
            <div className="inline-flex items-center gap-1 p-1 bg-zinc-100 rounded-lg">
              <button
                type="button"
                onClick={() => setActiveTab('MENU')}
                className={`px-4 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  activeTab === 'MENU' ? 'bg-white text-zinc-900 shadow-sm' : 'text-zinc-600 hover:text-zinc-900'
                }`}
              >
                Digital Menu
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('ORDERS')}
                className={`px-4 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  activeTab === 'ORDERS' ? 'bg-white text-zinc-900 shadow-sm' : 'text-zinc-600 hover:text-zinc-900'
                }`}
              >
                My Orders ({sessionOrders.length})
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('LOYALTY')}
                className={`px-4 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  activeTab === 'LOYALTY' ? 'bg-white text-zinc-900 shadow-sm' : 'text-zinc-600 hover:text-zinc-900'
                }`}
              >
                Loyalty ({loyaltyAccount?.currentPoints ?? 0} pts)
              </button>
            </div>

            <div className="flex items-center gap-3 text-xs text-zinc-600">
              <span>{guestName}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono">{guestMobile}</span>
              <button
                type="button"
                onClick={() => setProfileConfirmed(false)}
                className="text-emerald-800 font-medium hover:underline"
              >
                Edit
              </button>
            </div>
          </div>

          {activeTab === 'MENU' && (
            <>
              {activeOffers.length > 0 && (
                <div className="mb-5 grid grid-cols-1 md:grid-cols-2 gap-3">
                  {activeOffers.map((offer) => (
                    <div
                      key={offer.id}
                      className="p-3.5 rounded-xl border border-emerald-200 bg-emerald-50/70 flex items-center gap-3"
                    >
                      <Gift className="w-5 h-5 text-emerald-800 shrink-0" />
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-zinc-900">
                          {offer.name} ·{' '}
                          <span className="font-mono text-emerald-800">
                            {offer.type === 'PERCENTAGE' ? `${offer.value}% OFF` : `${formatInr(offer.value)} OFF`}
                          </span>
                        </div>
                        <div className="text-[11px] text-zinc-600 truncate">
                          {offer.promoCode ? `Code: ${offer.promoCode} · ` : ''}
                          {offer.description || 'Ask cashier or mention code during billing'}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Search & Category Bar */}
              <div className="flex flex-col sm:flex-row gap-3 mb-6">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    placeholder="Search dishes, paneer, dosa, thali..."
                    className="w-full pl-10 pr-4 py-2.5 text-sm bg-white border border-zinc-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
                  />
                </div>
                <div className="flex items-center gap-2 overflow-x-auto pb-1">
                  <button
                    type="button"
                    onClick={() => setSelectedCategoryId('ALL')}
                    className={`min-h-[40px] px-3.5 py-2 text-xs font-medium rounded-lg border whitespace-nowrap shrink-0 transition-colors ${
                      selectedCategoryId === 'ALL'
                        ? 'bg-zinc-900 text-white border-zinc-900'
                        : 'bg-white text-zinc-700 border-zinc-200 hover:bg-zinc-50'
                    }`}
                  >
                    All Categories
                  </button>
                  {categories.map((cat) => (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => setSelectedCategoryId(cat.id)}
                      className={`min-h-[40px] px-3.5 py-2 text-xs font-medium rounded-lg border whitespace-nowrap shrink-0 transition-colors ${
                        selectedCategoryId === cat.id
                          ? 'bg-zinc-900 text-white border-zinc-900'
                          : 'bg-white text-zinc-700 border-zinc-200 hover:bg-zinc-50'
                      }`}
                    >
                      {cat.name}
                    </button>
                  ))}
                </div>
              </div>

              {menuItems.length === 0 ? (
                <div className="bg-white border border-zinc-200 rounded-2xl p-10 text-center">
                  <UtensilsCrossed className="w-8 h-8 text-zinc-400 mx-auto mb-3" />
                  <h3 className="font-display text-base font-semibold text-zinc-900">
                    Digital Menu Pending Publication
                  </h3>
                  <p className="text-sm text-zinc-500 mt-1 max-w-md mx-auto">
                    The hotel owner or manager needs to import or publish the {hotelName} menu in Menu Management before items appear here.
                  </p>
                </div>
              ) : filteredItems.length === 0 ? (
                <div className="bg-white border border-zinc-200 rounded-2xl p-8 text-center text-sm text-zinc-500">
                  No matching dishes found for "{searchTerm}".
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                  {filteredItems.map((item) => {
                    const imgSrc = resolveDishImage(item);
                    return (
                      <div
                        key={item.id}
                        className="bg-white border border-zinc-200 rounded-xl overflow-hidden flex flex-col justify-between"
                      >
                        <div>
                          {imgSrc ? (
                            <div className="aspect-[4/3] w-full bg-zinc-100 overflow-hidden">
                              <img
                                src={imgSrc}
                                alt={item.name}
                                referrerPolicy="no-referrer"
                                className="w-full h-full object-cover"
                              />
                            </div>
                          ) : (
                            <div className="px-5 pt-5 pb-1 flex items-center justify-between text-xs text-zinc-500">
                              <span>{item.categoryName || 'Chef Special'}</span>
                              <span>Freshly Prepared</span>
                            </div>
                          )}
                          <div className="p-5">
                            <div className="flex items-start justify-between gap-3">
                              <div>
                                <div className="flex items-center gap-2 text-xs text-emerald-800 font-medium mb-1">
                                  <span>{item.categoryName || 'Menu'}</span>
                                  {item.variants && item.variants.length > 0 && (
                                    <>
                                      <span aria-hidden="true">·</span>
                                      <span>{item.variants.length} Variants</span>
                                    </>
                                  )}
                                </div>
                                <h3 className="font-display text-base font-semibold text-zinc-900">
                                  {item.name}
                                </h3>
                              </div>
                              <span className="font-mono text-base font-semibold text-zinc-900 whitespace-nowrap">
                                {formatInr(item.price)}
                              </span>
                            </div>
                            {item.description && (
                              <p className="text-xs text-zinc-500 mt-2 line-clamp-2 leading-relaxed">
                                {item.description}
                              </p>
                            )}
                          </div>
                        </div>

                        <div className="px-5 pb-5 pt-2 flex items-center justify-between gap-3">
                          {item.isSoldOut ? (
                            <span className="text-xs font-medium text-red-700">Currently Sold Out</span>
                          ) : (
                            <span className="text-xs text-zinc-500">
                              GST {item.taxRate ?? settings?.defaultGstRate ?? 5}%
                            </span>
                          )}
                          <button
                            type="button"
                            disabled={item.isSoldOut}
                            onClick={() => addItemQuick(item)}
                            className="min-h-[40px] px-4 py-2 bg-emerald-800 text-white text-xs font-medium rounded-lg hover:bg-emerald-900 transition-colors disabled:bg-zinc-200 disabled:text-zinc-500 whitespace-nowrap shrink-0"
                          >
                            {item.isSoldOut ? 'Sold Out' : 'Add to Cart'}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}

          {activeTab === 'ORDERS' && (
            <div className="space-y-4">
              {sessionBill && (
                <div
                  className={`rounded-xl p-5 flex flex-wrap items-center justify-between gap-4 border ${
                    isSessionBillSettled
                      ? 'bg-emerald-50/70 border-emerald-200'
                      : 'bg-white border-zinc-200'
                  }`}
                >
                  <div>
                    <p className="text-xs text-zinc-600">
                      {isCurrentTableSessionBill ? 'Current Table Invoice' : 'Latest Table Invoice'} ·{' '}
                      <span className="font-mono">{sessionBill.invoiceNumber}</span>
                    </p>
                    <p className="font-display text-lg font-bold text-zinc-900 mt-0.5">
                      {isSessionBillPaid ? (
                        <>
                          Paid in Full:{' '}
                          <span className="font-mono text-emerald-800">
                            {formatInr(sessionBill.verifiedPaidAmount || sessionBill.totalPayable)}
                          </span>
                        </>
                      ) : isSessionBillRefunded ? (
                        <>
                          Refunded:{' '}
                          <span className="font-mono text-zinc-900">
                            {formatInr(sessionBill.refundedAmount || sessionBill.totalPayable)}
                          </span>
                        </>
                      ) : (
                        <>
                          Total Payable: <span className="font-mono">{formatInr(sessionBill.totalPayable)}</span>
                        </>
                      )}
                    </p>
                    <p className="text-xs text-zinc-600 mt-0.5">
                      Status: <span className="font-semibold">{sessionBill.status.replace('_', ' ')}</span> · Outstanding:{' '}
                      <span className="font-mono">{formatInr(sessionBill.outstandingBalance)}</span>
                      {Number(sessionBill.loyaltyPointsCredited || 0) > 0 && (
                        <span className="text-emerald-800 font-medium">
                          {' '}
                          · +{sessionBill.loyaltyPointsCredited} loyalty pts credited
                        </span>
                      )}
                    </p>
                    {hasUnbilledSessionOrders && (
                      <p className="text-xs text-amber-800 mt-1">
                        New items have been added after this invoice. Request settlement for the updated bill.
                      </p>
                    )}
                  </div>
                  {isSessionBillSettled ? (
                    <div className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-emerald-800 text-white text-xs font-semibold">
                      <CheckCircle2 className="w-4 h-4" />
                      <span>{isSessionBillRefunded ? 'Invoice Refunded' : 'Invoice Paid · Settled'}</span>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void sendServiceRequest('BILL')}
                      className="min-h-[44px] px-4 py-2 bg-zinc-900 text-white text-xs font-medium rounded-lg hover:bg-zinc-800 transition-colors"
                    >
                      Request Cashier for Settlement
                    </button>
                  )}
                </div>
              )}

              {sessionOrders.length === 0 ? (
                <div className="bg-white border border-zinc-200 rounded-xl p-8 text-center text-sm text-zinc-500">
                  You have not placed any orders yet in this session.
                </div>
              ) : (
                sessionOrders.map((ord) => (
                  <div key={ord.id} className="bg-white border border-zinc-200 rounded-xl p-5">
                    <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-zinc-100">
                      <div>
                        <p className="font-mono text-sm font-semibold text-zinc-900">{ord.orderNumber}</p>
                        <p className="text-xs text-zinc-500 mt-0.5">
                          Table {ord.tableNumber} · {formatDateTimeIST(ord.createdAt)}
                        </p>
                      </div>
                      <div className="text-right">
                        <span className="text-xs font-semibold text-emerald-800 uppercase tracking-wide">
                          {ord.status.replace('_', ' ')}
                        </span>
                        <p className="font-mono text-sm font-semibold text-zinc-900 mt-0.5">
                          {formatInr(ord.subtotal)}
                        </p>
                      </div>
                    </div>
                    <ul className="mt-3 space-y-1.5 text-sm text-zinc-700">
                      {(ord.itemsSummary || []).map((it, idx) => (
                        <li key={idx} className="flex items-center justify-between gap-4">
                          <span>
                            {it.quantity} × {it.name}
                            {it.variantName ? ` (${it.variantName})` : ''}
                          </span>
                          <span className="font-mono text-zinc-900">{formatInr(it.lineTotal)}</span>
                        </li>
                      ))}
                    </ul>
                    {ord.specialInstructions && (
                      <p className="mt-3 text-xs text-amber-800">Note: {ord.specialInstructions}</p>
                    )}
                    {ord.rejectionReason && (
                      <p className="mt-2 text-xs text-red-700">Reason: {ord.rejectionReason}</p>
                    )}
                  </div>
                ))
              )}

              <div className="pt-2">
                <button
                  type="button"
                  onClick={() => setActiveTab('MENU')}
                  className="min-h-[44px] px-5 py-2.5 bg-emerald-800 text-white text-sm font-medium rounded-lg hover:bg-emerald-900 transition-colors"
                >
                  Add Additional Items
                </button>
              </div>
            </div>
          )}

          {activeTab === 'LOYALTY' && (
            <div className="bg-white border border-zinc-200 rounded-xl p-6 max-w-xl">
              <div className="flex items-center gap-3 mb-4">
                <Award className="w-6 h-6 text-amber-600" />
                <div>
                  <h3 className="font-display text-lg font-bold text-zinc-900">{hotelName} Loyalty Points</h3>
                  <p className="text-xs text-zinc-500">
                    Earn {settings?.loyaltyEarnPer100 ?? 5} pts per ₹100 · 1 pt = {formatInr(settings?.loyaltyPointValueInr ?? 0.5)}
                  </p>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-4 py-4 border-y border-zinc-100">
                <div>
                  <p className="text-xs text-zinc-500">Available</p>
                  <p className="font-mono text-2xl font-bold text-emerald-800 mt-1">
                    {loyaltyAccount?.currentPoints ?? 0}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-zinc-500">Earned</p>
                  <p className="font-mono text-xl font-semibold text-zinc-900 mt-1">
                    {loyaltyAccount?.pointsEarned ?? 0}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-zinc-500">Redeemed</p>
                  <p className="font-mono text-xl font-semibold text-zinc-900 mt-1">
                    {loyaltyAccount?.pointsRedeemed ?? 0}
                  </p>
                </div>
              </div>
              <p className="text-xs text-zinc-600 mt-4">
                Points are credited automatically after complete bill settlement and can be redeemed on your next visit at {hotelName}.
              </p>
            </div>
          )}
        </>
      )}

      {/* Sticky Bottom Cart Bar (compact <= 72px height, well under 15% mobile cap) */}
      {cartCount > 0 && (
        <div className="fixed bottom-4 left-4 right-4 z-40 max-w-3xl mx-auto">
          <button
            type="button"
            onClick={() => setCartOpen(true)}
            className="w-full min-h-[52px] px-5 py-3 bg-zinc-900 text-white rounded-xl shadow-lg flex items-center justify-between gap-4 hover:bg-zinc-800 transition-colors"
          >
            <span className="flex items-center gap-2.5 text-sm font-medium">
              <ShoppingBag className="w-4 h-4 text-emerald-400" />
              <span>{cartCount} item(s) in cart</span>
            </span>
            <span className="font-mono text-sm font-semibold">
              {formatInr(cartTotal)} · Review Order
            </span>
          </button>
        </div>
      )}

      {/* Variant & Addon Selector Modal */}
      {selectedVariantItem && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="bg-white w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl p-6 max-h-[85vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-3 mb-4">
              <div>
                <h3 className="font-display text-lg font-bold text-zinc-900">{selectedVariantItem.name}</h3>
                <p className="text-xs text-zinc-500">Select portion & preparation preference</p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedVariantItem(null)}
                className="p-2 rounded-lg text-zinc-500 hover:bg-zinc-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {selectedVariantItem.variants && selectedVariantItem.variants.length > 0 && (
              <div className="mb-4">
                <p className="text-xs font-medium text-zinc-700 mb-2">Portion / Variant</p>
                <div className="space-y-2">
                  {selectedVariantItem.variants.map((v, idx) => (
                    <label
                      key={v.name}
                      className="flex items-center justify-between p-3 border border-zinc-200 rounded-lg cursor-pointer"
                    >
                      <span className="flex items-center gap-2.5 text-sm text-zinc-900">
                        <input
                          type="radio"
                          name="variant"
                          checked={chosenVariantIdx === idx}
                          onChange={() => setChosenVariantIdx(idx)}
                        />
                        {v.name}
                      </span>
                      <span className="font-mono text-sm font-medium text-zinc-900">{formatInr(v.price)}</span>
                    </label>
                  ))}
                </div>
              </div>
            )}

            {selectedVariantItem.addons && selectedVariantItem.addons.length > 0 && (
              <div className="mb-4">
                <p className="text-xs font-medium text-zinc-700 mb-2">Extras & Add-ons</p>
                <div className="space-y-2">
                  {selectedVariantItem.addons.map((a, idx) => {
                    const checked = chosenAddons.includes(idx);
                    return (
                      <label
                        key={a.name}
                        className="flex items-center justify-between p-3 border border-zinc-200 rounded-lg cursor-pointer"
                      >
                        <span className="flex items-center gap-2.5 text-sm text-zinc-900">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setChosenAddons((prev) =>
                                checked ? prev.filter((x) => x !== idx) : [...prev, idx]
                              )
                            }
                          />
                          {a.name}
                        </span>
                        <span className="font-mono text-sm text-zinc-700">+{formatInr(a.price)}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="mb-5">
              <label className="block text-xs font-medium text-zinc-700 mb-1.5">Item Instructions</label>
              <input
                type="text"
                value={itemNote}
                onChange={(e) => setItemNote(e.target.value)}
                placeholder="e.g. Less spicy, Jain (no onion/garlic)"
                className="w-full px-3.5 py-2 text-sm border border-zinc-300 rounded-lg"
              />
            </div>

            <button
              type="button"
              onClick={confirmCustomizedItem}
              className="w-full min-h-[44px] py-2.5 bg-emerald-800 text-white text-sm font-medium rounded-lg hover:bg-emerald-900 transition-colors"
            >
              Add to Cart
            </button>
          </div>
        </div>
      )}

      {/* Cart Review Drawer */}
      {cartOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="bg-white w-full sm:max-w-lg rounded-t-2xl sm:rounded-2xl p-6 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between gap-4 pb-4 border-b border-zinc-200">
              <div>
                <h3 className="font-display text-lg font-bold text-zinc-900">
                  Your Order · {activeTable?.label}
                </h3>
                <p className="text-xs text-zinc-500">Prices exclude applicable GST until bill generation</p>
              </div>
              <button
                type="button"
                onClick={() => setCartOpen(false)}
                className="p-2 rounded-lg text-zinc-500 hover:bg-zinc-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="divide-y divide-zinc-100 my-4">
              {cart.map((item, idx) => (
                <div key={`${item.menuItemId}-${idx}`} className="py-3 flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-zinc-900 truncate">{item.name}</p>
                    {item.variantName && <p className="text-xs text-zinc-500">{item.variantName}</p>}
                    {item.specialNote && <p className="text-xs text-amber-800">Note: {item.specialNote}</p>}
                    <p className="font-mono text-xs text-zinc-600 mt-0.5">{formatInr(item.unitPrice)} each</p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => updateCartQuantity(idx, -1)}
                      className="w-8 h-8 rounded-lg border border-zinc-200 flex items-center justify-center text-zinc-700 hover:bg-zinc-50"
                    >
                      <Minus className="w-3.5 h-3.5" />
                    </button>
                    <span className="font-mono text-sm w-6 text-center">{item.quantity}</span>
                    <button
                      type="button"
                      onClick={() => updateCartQuantity(idx, 1)}
                      className="w-8 h-8 rounded-lg border border-zinc-200 flex items-center justify-center text-zinc-700 hover:bg-zinc-50"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => updateCartQuantity(idx, -item.quantity)}
                      className="w-8 h-8 rounded-lg text-zinc-400 hover:text-red-600 flex items-center justify-center"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>

            <div className="mb-4">
              <label className="block text-xs font-medium text-zinc-700 mb-1.5">
                Kitchen Special Instructions
              </label>
              <textarea
                rows={2}
                value={specialInstructions}
                onChange={(e) => setSpecialInstructions(e.target.value)}
                placeholder="Any allergy notes, spice level, or serving order..."
                className="w-full px-3.5 py-2 text-sm border border-zinc-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
              />
            </div>

            <div className="flex items-center justify-between text-sm font-semibold text-zinc-900 py-3 border-t border-zinc-200 mb-4">
              <span>Order Subtotal</span>
              <span className="font-mono text-base">{formatInr(cartTotal)}</span>
            </div>

            {!qrVerified || !activeTable ? (
              <div className="space-y-3">
                <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-950">
                  Scan your dining table&apos;s QR code before sending this order to the kitchen.
                </div>
                <button
                  type="button"
                  onClick={() => setQrScannerOpen(true)}
                  className="w-full min-h-[48px] py-3 bg-emerald-800 text-white text-sm font-semibold rounded-xl hover:bg-emerald-900 transition-colors flex items-center justify-center gap-2"
                >
                  <QrCode className="w-4 h-4" />
                  <span>Scan Table QR Code to Order</span>
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleSubmitOrder()}
                className="w-full min-h-[48px] py-3 bg-emerald-800 text-white text-sm font-semibold rounded-xl hover:bg-emerald-900 transition-colors flex items-center justify-center gap-2 disabled:opacity-50"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>{submitting ? 'Sending to Kitchen...' : `Submit Order to ${activeTable.label}`}</span>
              </button>
            )}
          </div>
        </div>
      )}

      <QrScannerModal
        open={qrScannerOpen}
        onClose={() => setQrScannerOpen(false)}
        onVerifiedTable={handleVerifiedQrTable}
      />
    </div>
  );
};
