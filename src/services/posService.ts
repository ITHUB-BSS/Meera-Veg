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
  type DiningTableDoc,
  type KitchenTicketStatus,
  type OrderItemSummary,
  type OrderStatus,
  type PaymentMethod,
  type PaymentStatus,
  type SettingsDoc,
  type TableStatus,
  type UserRole,
  BRANCH_ID,
  OFFICIAL_MENU_PDF_URL,
  RESTAURANT_ID,
  SUPER_ADMIN_EMAIL,
} from '../types';
import { getInvoicePdfBase64WithQr } from '../utils/exportUtils';

function makeId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8).toUpperCase();
  return `${prefix}-${Date.now().toString(36).toUpperCase()}-${rand}`;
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
  return fetch(url, { ...options, headers });
}

export async function logAuditEvent(params: {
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
      restaurantId: RESTAURANT_ID,
      branchId: BRANCH_ID,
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

export async function bootstrapMeeraVegIfNeeded(user: User): Promise<void> {
  const restaurantRef = doc(db, 'restaurants', RESTAURANT_ID);
  try {
    const snap = await getDoc(restaurantRef);
    if (snap.exists()) {
      return;
    }

    await setDoc(restaurantRef, {
      restaurantId: RESTAURANT_ID,
      name: 'Meera Veg',
      tagline: 'Authentic Indian Vegetarian Dining — Gadital, Hadapsar, Pune',
      website: 'https://meeraveg.in/',
      officialMenuPdfUrl: OFFICIAL_MENU_PDF_URL,
      currency: 'INR',
      timezone: 'Asia/Kolkata',
      environment: 'TEST',
      gstin: '',
      ownerUid: user.uid,
      supportAccessGranted: false,
      status: 'ACTIVE',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      createdBy: user.uid,
    });

    const batch = writeBatch(db);

    batch.set(doc(db, 'branches', BRANCH_ID), {
      restaurantId: RESTAURANT_ID,
      branchId: BRANCH_ID,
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
      restaurantId: RESTAURANT_ID,
      branchId: BRANCH_ID,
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
      restaurantId: RESTAURANT_ID,
      branchId: BRANCH_ID,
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

    // Assign OWNER role to the bootstrapping owner (Super Admin can still manage via email check)
    batch.set(doc(db, 'roles', user.uid), {
      uid: user.uid,
      email: (user.email || SUPER_ADMIN_EMAIL).toLowerCase(),
      restaurantId: RESTAURANT_ID,
      branchId: BRANCH_ID,
      role: 'OWNER',
      isActive: true,
      status: 'ACTIVE',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      createdBy: user.uid,
    });

    // Create Tables 01 - 08 with unique QR tokens
    for (let i = 1; i <= 8; i++) {
      const padded = String(i).padStart(2, '0');
      const tableId = `table-${padded}`;
      const qrToken = `MV${padded}${Math.random().toString(36).slice(2, 10).toUpperCase()}`;
      batch.set(doc(db, 'tables', tableId), {
        restaurantId: RESTAURANT_ID,
        branchId: BRANCH_ID,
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
      environment: 'TEST',
      actorUid: user.uid,
      actorEmail: user.email || '',
      actorRole: 'OWNER',
      action: 'BOOTSTRAP_RESTAURANT',
      entityType: 'restaurant',
      entityId: RESTAURANT_ID,
      summary: 'Initialized Meera Veg Hadapsar restaurant, branch, default settings, and Tables 01-08.',
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `restaurants/${RESTAURANT_ID}`);
  }
}

export async function syncPublicBranding(params: {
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
  const brandingRef = doc(db, 'publicBranding', 'default');
  try {
    const snap = await getDoc(brandingRef);
    const payload = {
      restaurantId: RESTAURANT_ID,
      branchId: BRANCH_ID,
      restaurantName: params.restaurantName.trim().slice(0, 120) || 'Meera Veg',
      branchLabel: params.branchLabel.trim().slice(0, 120) || 'Hadapsar, Pune',
      tagline: (params.tagline || '').trim().slice(0, 200),
      address:
        params.address.trim().slice(0, 300) ||
        'Survey No 11/1, Neelkamal Building, Gadital, Hadapsar, Pune, Maharashtra 411028',
      phone: (params.phone || '').trim().slice(0, 20),
      lunchHours: (params.lunchHours || '7:30 AM - 3:00 PM').trim().slice(0, 60),
      dinnerHours: (params.dinnerHours || '5:30 PM - 11:00 PM').trim().slice(0, 60),
      heroImageUrl:
        (params.heroImageUrl || '').trim().slice(0, 500) ||
        '/src/assets/images/meera_hero_dining_1795957103348.jpg',
      logoUrl: (params.logoUrl || '').trim().slice(0, 500),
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
    handleFirestoreError(err, OperationType.WRITE, 'publicBranding/default');
  }
}

export async function ensureUserAndRole(user: User): Promise<UserRole> {
  const userRef = doc(db, 'users', user.uid);
  const roleRef = doc(db, 'roles', user.uid);

  try {
    const userSnap = await getDoc(userRef);
    if (!userSnap.exists()) {
      await setDoc(userRef, {
        uid: user.uid,
        restaurantId: RESTAURANT_ID,
        branchId: BRANCH_ID,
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
    if (roleSnap.exists() && roleSnap.data().isActive) {
      return roleSnap.data().role as UserRole;
    }

    // Check if an email invite exists in roles collection
    if (user.email) {
      const inviteQuery = query(
        collection(db, 'roles'),
        where('restaurantId', '==', RESTAURANT_ID),
        where('email', '==', user.email.toLowerCase())
      );
      const inviteSnap = await getDocs(inviteQuery);
      const matched = inviteSnap.docs.find((d) => d.data().isActive && d.id !== user.uid);
      if (matched) {
        const invitedRole = matched.data().role as UserRole;
        try {
          await setDoc(roleRef, {
            uid: user.uid,
            email: user.email.toLowerCase(),
            restaurantId: RESTAURANT_ID,
            branchId: BRANCH_ID,
            role: invitedRole,
            isActive: true,
            status: 'ACTIVE',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
            createdBy: user.uid,
          });
        } catch {
          // If UID-role creation is deferred, still return invited role for UI context
        }
        return invitedRole;
      }
    }

    if (user.email?.toLowerCase() === SUPER_ADMIN_EMAIL.toLowerCase()) {
      return 'BSS_SUPER_ADMIN';
    }

    // Default verified customer role
    await setDoc(roleRef, {
      uid: user.uid,
      email: (user.email || '').toLowerCase(),
      restaurantId: RESTAURANT_ID,
      branchId: BRANCH_ID,
      role: 'CUSTOMER',
      isActive: true,
      status: 'ACTIVE',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      createdBy: user.uid,
    });
    return 'CUSTOMER';
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `roles/${user.uid}`);
  }
}

export async function upsertCustomerProfile(params: {
  user: User;
  name: string;
  mobile: string;
  email: string;
  whatsappConsent: boolean;
  mobileVerified?: boolean;
}): Promise<void> {
  const customerRef = doc(db, 'customers', params.user.uid);
  const loyaltyRef = doc(db, 'loyaltyAccounts', params.user.uid);
  try {
    const custSnap = await getDoc(customerRef);
    if (!custSnap.exists()) {
      await setDoc(customerRef, {
        uid: params.user.uid,
        restaurantId: RESTAURANT_ID,
        branchId: BRANCH_ID,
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
        restaurantId: RESTAURANT_ID,
        branchId: BRANCH_ID,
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
    handleFirestoreError(err, OperationType.WRITE, `customers/${params.user.uid}`);
  }
}

export async function placeTableOrder(params: {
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

  const orderId = makeId('ORD');
  const orderNumber = `MV-${Math.floor(100000 + Math.random() * 900000)}`;
  const ticketId = makeId('KDS');
  const notifId = makeId('NTF');
  const subtotal = items.reduce((sum, i) => sum + i.lineTotal, 0);
  const itemCount = items.reduce((sum, i) => sum + i.quantity, 0);

  let sessionId = table.activeSessionId || '';
  const isAdditionalOrder = Boolean(sessionId);

  try {
    const batch = writeBatch(db);

    if (!sessionId) {
      sessionId = makeId('SES');
      batch.set(doc(db, 'tableSessions', sessionId), {
        restaurantId: RESTAURANT_ID,
        branchId: BRANCH_ID,
        environment,
        tableId: table.id,
        tableNumber: table.tableNumber,
        qrToken: table.qrToken,
        customerUid: user.uid,
        customerName: params.customerName,
        customerMobile: params.customerMobile,
        customerEmail: params.customerEmail,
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
      restaurantId: RESTAURANT_ID,
      branchId: BRANCH_ID,
      environment,
      tableId: table.id,
      tableNumber: table.tableNumber,
      sessionId,
      customerUid: user.uid,
      customerName: params.customerName,
      customerMobile: params.customerMobile,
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
        restaurantId: RESTAURANT_ID,
        branchId: BRANCH_ID,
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
      restaurantId: RESTAURANT_ID,
      branchId: BRANCH_ID,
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
      restaurantId: RESTAURANT_ID,
      branchId: BRANCH_ID,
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
    const batch = writeBatch(db);
    const updatePayload: Record<string, unknown> = {
      status: params.newStatus,
      updatedAt: serverTimestamp(),
    };
    if (params.rejectionReason) {
      updatePayload.rejectionReason = params.rejectionReason.slice(0, 200);
    }
    batch.update(orderRef, updatePayload);

    // Map OrderStatus to TableStatus (NEVER auto-release to AVAILABLE!)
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

    // Sync matching kitchen ticket if exists
    const ticketQuery = query(
      collection(db, 'kitchenTickets'),
      where('restaurantId', '==', RESTAURANT_ID),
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
  sessionId: string;
  table: DiningTableDoc;
  settings: SettingsDoc;
  environment: AppEnvironment;
  actor: User;
  discountAmount?: number;
  discountReason?: string;
  loyaltyPointsToRedeem?: number;
}): Promise<BillDoc> {
  const ordersQuery = query(
    collection(db, 'orders'),
    where('restaurantId', '==', RESTAURANT_ID),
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
    `${params.settings.invoicePrefix || 'MV-INV'}-${new Date().getFullYear()}-${Math.floor(10000 + Math.random() * 90000)}`;

  const outstandingBalance = Math.max(0, Number((totalPayable - existingVerifiedPaid).toFixed(2)));
  const status =
    outstandingBalance === 0 && totalPayable > 0
      ? 'PAID'
      : existingVerifiedPaid > 0
        ? 'PARTIALLY_PAID'
        : 'UNPAID';

  const billPayload = {
    invoiceNumber,
    restaurantId: RESTAURANT_ID,
    branchId: BRANCH_ID,
    environment: params.environment,
    sessionId: params.sessionId,
    tableId: params.table.id,
    tableNumber: params.table.tableNumber,
    customerUid: sesData?.customerUid || activeOrders[0].customerUid,
    customerName: sesData?.customerName || activeOrders[0].customerName,
    customerMobile: sesData?.customerMobile || activeOrders[0].customerMobile || '',
    orderIds,
    lineItems,
    subtotal: Number(subtotal.toFixed(2)),
    discountAmount: Number(discountAmount.toFixed(2)),
    discountReason: params.discountReason || '',
    gstAmount,
    gstRate,
    serviceChargeAmount,
    loyaltyPointsRedeemed: effectivePointsRedeemed,
    loyaltyDiscountAmount: Number(loyaltyDiscountAmount.toFixed(2)),
    totalPayable,
    verifiedPaidAmount: existingVerifiedPaid,
    refundedAmount: existingRefunded,
    outstandingBalance,
    loyaltyPointsCredited: existingBillSnap?.exists() ? Number(existingBillSnap.data().loyaltyPointsCredited || 0) : 0,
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

      const loyaltyRef = doc(db, 'loyaltyAccounts', bill.customerUid);
      const custRef = doc(db, 'customers', bill.customerUid);
      const tableRef = bill.tableId ? doc(db, 'tables', bill.tableId) : null;
      const loyaltySnap = await tx.get(loyaltyRef);
      const custSnap = await tx.get(custRef);
      const tableSnap = tableRef ? await tx.get(tableRef) : null;

      const isVerified = params.status === 'VERIFIED';
      const changeReturned =
        params.method === 'CASH' && params.amountReceived
          ? Math.max(0, Number((params.amountReceived - params.amount).toFixed(2)))
          : 0;

      tx.set(paymentRef, {
        restaurantId: RESTAURANT_ID,
        branchId: BRANCH_ID,
        environment: params.environment,
        billId: params.billId,
        invoiceNumber: bill.invoiceNumber,
        sessionId: bill.sessionId,
        customerUid: bill.customerUid,
        method: params.method,
        amount: Number(params.amount.toFixed(2)),
        amountReceived: Number((params.amountReceived ?? params.amount).toFixed(2)),
        changeReturned,
        razorpayOrderId: params.razorpayOrderId || '',
        razorpayPaymentId: params.razorpayPaymentId || '',
        upiId: params.upiId || '',
        utrNumber: params.utrNumber || '',
        cashierUid: params.actor.uid,
        cashierName: params.actor.displayName || params.actor.email || 'Cashier',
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

      // Credit loyalty points ONLY ONCE on full settlement, never per split payment!
      if (settled && !loyaltyCreditedFlag) {
        const eligibleValue = Math.max(0, bill.subtotal - bill.discountAmount - bill.loyaltyDiscountAmount);
        pointsCredited = Math.floor((eligibleValue / 100) * Number(params.settings.loyaltyEarnPer100 || 5));
        const redeemedPts = Number(bill.loyaltyPointsRedeemed || 0);

        const prevPoints = loyaltySnap.exists() ? Number(loyaltySnap.data().currentPoints || 0) : 0;
        const prevEarned = loyaltySnap.exists() ? Number(loyaltySnap.data().pointsEarned || 0) : 0;
        const prevRedeemed = loyaltySnap.exists() ? Number(loyaltySnap.data().pointsRedeemed || 0) : 0;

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
            restaurantId: RESTAURANT_ID,
            branchId: BRANCH_ID,
            customerUid: bill.customerUid,
            customerName: bill.customerName,
            customerMobile: bill.customerMobile || '',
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
            totalSpend: Number(custSnap.data().totalSpend || 0) + bill.totalPayable,
            totalVisits: Number(custSnap.data().totalVisits || 0) + 1,
            lastVisitAt: new Date().toISOString(),
            updatedAt: serverTimestamp(),
          });
        }

        if (pointsCredited > 0) {
          const earnTxId = makeId('LTX');
          tx.set(doc(db, 'loyaltyTransactions', earnTxId), {
            restaurantId: RESTAURANT_ID,
            branchId: BRANCH_ID,
            environment: params.environment,
            customerUid: bill.customerUid,
            billId: params.billId,
            type: 'EARN',
            points: pointsCredited,
            rupeeValue: Number((pointsCredited * Number(params.settings.loyaltyPointValueInr || 0.5)).toFixed(2)),
            note: `Earned on full settlement of ${bill.invoiceNumber}`,
            status: 'COMPLETED',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
            createdBy: params.actor.uid,
          });
        }

        if (redeemedPts > 0) {
          const redTxId = makeId('LTX');
          tx.set(doc(db, 'loyaltyTransactions', redTxId), {
            restaurantId: RESTAURANT_ID,
            branchId: BRANCH_ID,
            environment: params.environment,
            customerUid: bill.customerUid,
            billId: params.billId,
            type: 'REDEEM',
            points: -redeemedPts,
            rupeeValue: bill.loyaltyDiscountAmount,
            note: `Redeemed on ${bill.invoiceNumber}`,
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
        loyaltyPointsCredited: loyaltyCreditedFlag ? (bill.loyaltyPointsCredited || pointsCredited) : 0,
        loyaltyCredited: loyaltyCreditedFlag,
        updatedAt: serverTimestamp(),
      });

      if (settled && bill.sessionId) {
        tx.update(doc(db, 'tableSessions', bill.sessionId), {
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

      return { paymentId, settled, pointsCredited };
    });

    await logAuditEvent({
      environment: params.environment,
      actorUid: params.actor.uid,
      actorEmail: params.actor.email || '',
      actorRole: params.actorRole,
      action: `PAYMENT_${params.method}_${params.status}`,
      entityType: 'payment',
      entityId: paymentId,
      summary: `Recorded ${params.method} payment of ₹${params.amount.toFixed(2)} (${params.status}) for bill ${params.billId}.`,
    });

    return result;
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
      const loyaltyRef = doc(db, 'loyaltyAccounts', bill.customerUid);
      const tableRef = bill.tableId ? doc(db, 'tables', bill.tableId) : null;
      const loyaltySnap = await tx.get(loyaltyRef);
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
        pointsCredited = Math.floor((eligibleValue / 100) * Number(params.settings.loyaltyEarnPer100 || 5));
        const prevPoints = loyaltySnap.exists() ? Number(loyaltySnap.data().currentPoints || 0) : 0;
        const prevEarned = loyaltySnap.exists() ? Number(loyaltySnap.data().pointsEarned || 0) : 0;

        if (loyaltySnap.exists()) {
          tx.update(loyaltyRef, {
            currentPoints: prevPoints + pointsCredited,
            pointsEarned: prevEarned + pointsCredited,
            updatedAt: serverTimestamp(),
          });
        }
        if (pointsCredited > 0) {
          tx.set(doc(db, 'loyaltyTransactions', makeId('LTX')), {
            restaurantId: RESTAURANT_ID,
            branchId: BRANCH_ID,
            environment: params.environment,
            customerUid: bill.customerUid,
            billId: params.billId,
            type: 'EARN',
            points: pointsCredited,
            rupeeValue: Number((pointsCredited * Number(params.settings.loyaltyPointValueInr || 0.5)).toFixed(2)),
            note: `Earned on UPI verification of ${bill.invoiceNumber}`,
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
        loyaltyPointsCredited: loyaltyCreditedFlag ? (bill.loyaltyPointsCredited || pointsCredited) : 0,
        loyaltyCredited: loyaltyCreditedFlag,
        updatedAt: serverTimestamp(),
      });

      if (settled && bill.sessionId) {
        tx.update(doc(db, 'tableSessions', bill.sessionId), {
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

      return { settled, pointsCredited };
    });

    await logAuditEvent({
      environment: params.environment,
      actorUid: params.actor.uid,
      actorEmail: params.actor.email || '',
      actorRole: params.actorRole,
      action: 'VERIFY_DIRECT_UPI',
      entityType: 'payment',
      entityId: params.paymentId,
      summary: `Confirmed bank credit for Direct UPI payment ₹${params.amount.toFixed(2)} on bill ${params.billId}.`,
    });

    return res;
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `payments/${params.paymentId}`);
  }
}

export async function resolveTableServiceRequest(params: {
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
    if (tableSnap.exists()) {
      const tData = tableSnap.data();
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
          where('restaurantId', '==', RESTAURANT_ID),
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
        where('restaurantId', '==', RESTAURANT_ID),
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

  try {
    const ordersSnap = await getDocs(
      query(
        collection(db, 'orders'),
        where('restaurantId', '==', RESTAURANT_ID),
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
    const data = await resp.json();
    if (!resp.ok) {
      throw new Error(data.error || 'Razorpay refund API error');
    }
    razorpayRefundId = data.refundId || '';
  }

  const refundId = makeId('RFD');
  try {
    await runTransaction(db, async (tx) => {
      const billRef = doc(db, 'bills', params.bill.id);
      const loyaltyRef = doc(db, 'loyaltyAccounts', params.bill.customerUid);
      const billSnap = await tx.get(billRef);
      const loyaltySnap = await tx.get(loyaltyRef);
      if (!billSnap.exists()) throw new Error('Bill not found.');

      const prevRefunded = Number(billSnap.data().refundedAmount || 0);
      const nextRefunded = Number((prevRefunded + params.amount).toFixed(2));
      const fullyRefunded = nextRefunded >= Number(billSnap.data().verifiedPaidAmount || 0);

      tx.set(doc(db, 'refunds', refundId), {
        restaurantId: RESTAURANT_ID,
        branchId: BRANCH_ID,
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

      // Reverse proportional loyalty points without ever going negative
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
            restaurantId: RESTAURANT_ID,
            branchId: BRANCH_ID,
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

  const pdfBase64 = await getInvoicePdfBase64WithQr(params.bill, null, null, params.settings);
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
      templateName: params.settings.whatsappTemplateName || 'meera_veg_invoice_receipt',
    }),
  });
  const data = await resp.json();
  if (!resp.ok) {
    throw new Error(data.error || 'WhatsApp delivery failed');
  }

  const msgId = makeId('WA');
  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'whatsappMessages', msgId), {
      restaurantId: RESTAURANT_ID,
      branchId: BRANCH_ID,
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

  return { status: data.status, providerMessageId: data.providerMessageId || '' };
}
