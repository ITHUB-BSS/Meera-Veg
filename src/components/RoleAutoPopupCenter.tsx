import React, { useEffect, useMemo, useRef, useState } from 'react';
import { collection, doc, onSnapshot, query, serverTimestamp, updateDoc, where } from 'firebase/firestore';
import type { User } from 'firebase/auth';
import {
  Award,
  Bell,
  ChefHat,
  Check,
  CreditCard,
  Gift,
  Receipt,
  ShieldCheck,
  Sparkles,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase';
import {
  type AppEnvironment,
  type BillDoc,
  type CashierShiftDoc,
  type CustomerDoc,
  type DiningTableDoc,
  type DiscountDoc,
  type KitchenTicketDoc,
  type LoyaltyAccountDoc,
  type LoyaltyTransactionDoc,
  type MenuItemDoc,
  type NotificationDoc,
  type OrderDoc,
  type PaymentDoc,
  type RestaurantDoc,
  type SettingsDoc,
  type SubscriptionInvoiceDoc,
  type SubscriptionPlanDoc,
  type TenantSubscriptionDoc,
  type UserRole,
  formatDateIST,
  formatInr,
  formatTimeIST,
  getSubscriptionDaysLeft,
  getTenantCustomerDocId,
  PLATFORM_NAME,
  SAAS_ADMIN_UPI_ID,
} from '../types';
import {
  approveSubscriptionPaymentInvoice,
  parseApiJson,
  resolveApiUrl,
  updateKitchenTicketStatus,
  updateOrderStatus,
} from '../services/posService';
import { playNotificationChime } from '../utils/exportUtils';

export interface RoleAutoPopupCenterProps {
  restaurantId: string;
  user: User;
  userRole: UserRole;
  isOwnerUser: boolean;
  isSuperAdminUser: boolean;
  activeModule: string;
  environment: AppEnvironment;
  restaurant: RestaurantDoc | null;
  settings: SettingsDoc | null;
  subscription?: TenantSubscriptionDoc | null;
  plans?: SubscriptionPlanDoc[];
  briefingOpenSignal: number;
  onNavigateModule: (moduleId: string, targetTableId?: string) => void;
  onOpenSubscriptionCheckout?: () => void;
}

interface LivePopupAlert {
  id: string;
  category: 'ORDER' | 'LOYALTY' | 'OFFER' | 'KITCHEN' | 'BILLING' | 'MANAGER' | 'BILL';
  title: string;
  subtitle: string;
  details?: string;
  accentClass: string;
  createdAtMs: number;
  actionLabel?: string;
  onAction?: () => Promise<void> | void;
  secondaryLabel?: string;
  onSecondary?: () => void;
}

function formatOfferLabel(offer: DiscountDoc): string {
  return offer.type === 'PERCENTAGE' ? `${offer.value}% OFF` : `${formatInr(offer.value)} OFF`;
}

export const RoleAutoPopupCenter: React.FC<RoleAutoPopupCenterProps> = ({
  restaurantId,
  user,
  userRole,
  isOwnerUser,
  isSuperAdminUser,
  activeModule,
  environment,
  restaurant,
  settings,
  subscription,
  plans = [],
  briefingOpenSignal,
  onNavigateModule,
  onOpenSubscriptionCheckout,
}) => {
  const hotelName = restaurant?.name || PLATFORM_NAME;
  // Determine effective persona for popups
  const effectivePersona = useMemo<'CUSTOMER' | 'KITCHEN' | 'CASHIER' | 'MANAGER' | 'OWNER' | 'BSS_SUPER_ADMIN'>(() => {
    if (activeModule === 'CUSTOMER_PORTAL' || (userRole === 'CUSTOMER' && !isOwnerUser && !isSuperAdminUser)) {
      return 'CUSTOMER';
    }
    if (userRole === 'KITCHEN') return 'KITCHEN';
    if (userRole === 'CASHIER') return 'CASHIER';
    if (userRole === 'MANAGER') return 'MANAGER';
    if (userRole === 'BSS_SUPER_ADMIN' && !isOwnerUser) return 'BSS_SUPER_ADMIN';
    if (isOwnerUser) return 'OWNER';
    return 'CUSTOMER';
  }, [activeModule, userRole, isOwnerUser, isSuperAdminUser]);

  const [showBriefingModal, setShowBriefingModal] = useState(false);
  const autoOpenedForKeyRef = useRef<string>('');
  const [liveAlerts, setLiveAlerts] = useState<LivePopupAlert[]>([]);
  const [busyAlertId, setBusyAlertId] = useState<string | null>(null);

  // Customer data
  const [customerProfile, setCustomerProfile] = useState<CustomerDoc | null>(null);
  const [loyaltyAccount, setLoyaltyAccount] = useState<LoyaltyAccountDoc | null>(null);
  const [loyaltyTx, setLoyaltyTx] = useState<LoyaltyTransactionDoc[]>([]);
  const [customerOrders, setCustomerOrders] = useState<OrderDoc[]>([]);
  const [customerBills, setCustomerBills] = useState<BillDoc[]>([]);
  const [activeOffers, setActiveOffers] = useState<DiscountDoc[]>([]);

  // Staff operational data
  const [tables, setTables] = useState<DiningTableDoc[]>([]);
  const [staffOrders, setStaffOrders] = useState<OrderDoc[]>([]);
  const [kitchenTickets, setKitchenTickets] = useState<KitchenTicketDoc[]>([]);
  const [staffBills, setStaffBills] = useState<BillDoc[]>([]);
  const [staffPayments, setStaffPayments] = useState<PaymentDoc[]>([]);
  const [staffShifts, setStaffShifts] = useState<CashierShiftDoc[]>([]);
  const [notifications, setNotifications] = useState<NotificationDoc[]>([]);
  const [menuItems, setMenuItems] = useState<MenuItemDoc[]>([]);
  const [serverHealth, setServerHealth] = useState<{
    razorpayConfigured: boolean;
    whatsappConfigured: boolean;
    geminiConfigured: boolean;
  } | null>(null);
  const [pendingSubInvoices, setPendingSubInvoices] = useState<SubscriptionInvoiceDoc[]>([]);
  const pendingSubInvInit = useRef(false);
  const pendingSubInvIds = useRef<Set<string>>(new Set());

  const [dataPrimed, setDataPrimed] = useState(false);

  // Baseline tracking refs for real-time diff alerts
  const custOrdersInit = useRef(false);
  const custOrderStatuses = useRef<Map<string, string>>(new Map());
  const custOffersInit = useRef(false);
  const custOfferIds = useRef<Set<string>>(new Set());
  const custLoyaltyInit = useRef(false);
  const custLoyaltyTxIds = useRef<Set<string>>(new Set());
  const custBillsInit = useRef(false);
  const custBillStatusMap = useRef<Map<string, string>>(new Map());

  const kitchenInit = useRef(false);
  const kitchenTicketStatusMap = useRef<Map<string, string>>(new Map());

  const staffOrdersInit = useRef(false);
  const staffOrderStatusMap = useRef<Map<string, string>>(new Map());

  const notifInit = useRef(false);
  const notifSeenIds = useRef<Set<string>>(new Set());

  const paymentsInit = useRef(false);
  const paymentStatusMap = useRef<Map<string, string>>(new Map());

  function pushAlert(alert: Omit<LivePopupAlert, 'createdAtMs'>, playSound = false) {
    setLiveAlerts((prev) => {
      if (prev.some((a) => a.id === alert.id)) return prev;
      return [{ ...alert, createdAtMs: Date.now() }, ...prev].slice(0, 5);
    });
    if (playSound && settings?.soundNotificationsEnabled !== false) {
      playNotificationChime();
    }
  }

  function dismissAlert(id: string) {
    setLiveAlerts((prev) => prev.filter((a) => a.id !== id));
  }

  // Re-open briefing modal on manual trigger from toolbar
  useEffect(() => {
    if (briefingOpenSignal > 0) {
      setShowBriefingModal(true);
    }
  }, [briefingOpenSignal]);

  // Reset baselines when persona, tenant, or environment changes
  useEffect(() => {
    setLiveAlerts([]);
    setDataPrimed(false);
    custOrdersInit.current = false;
    custOrderStatuses.current.clear();
    custOffersInit.current = false;
    custOfferIds.current.clear();
    custLoyaltyInit.current = false;
    custLoyaltyTxIds.current.clear();
    custBillsInit.current = false;
    custBillStatusMap.current.clear();

    kitchenInit.current = false;
    kitchenTicketStatusMap.current.clear();
    staffOrdersInit.current = false;
    staffOrderStatusMap.current.clear();
    notifInit.current = false;
    notifSeenIds.current.clear();
    paymentsInit.current = false;
    paymentStatusMap.current.clear();
    pendingSubInvInit.current = false;
    pendingSubInvIds.current.clear();
  }, [restaurantId, effectivePersona, environment, user.uid]);

  // Auto-open login briefing popup once per login/persona/tenant once initial snapshot arrives
  useEffect(() => {
    if (!dataPrimed) return;
    const sessionKey = `${user.uid}:${effectivePersona}:${environment}:${restaurantId}`;
    if (autoOpenedForKeyRef.current !== sessionKey) {
      autoOpenedForKeyRef.current = sessionKey;
      setShowBriefingModal(true);
    }
  }, [dataPrimed, user.uid, effectivePersona, environment, restaurantId]);

  // Auto-expire informational alerts after 18s (keep critical actionable alerts until handled or dismissed)
  useEffect(() => {
    if (liveAlerts.length === 0) return;
    const timer = window.setInterval(() => {
      const now = Date.now();
      setLiveAlerts((prev) =>
        prev.filter((a) => {
          if (a.category === 'KITCHEN' || a.category === 'MANAGER' || a.category === 'BILLING') {
            return now - a.createdAtMs < 45_000;
          }
          return now - a.createdAtMs < 18_000;
        })
      );
    }, 3000);
    return () => window.clearInterval(timer);
  }, [liveAlerts.length]);

  // Role-isolated Firestore real-time subscriptions
  useEffect(() => {
    if (!restaurantId) return;
    const unsubs: Array<() => void> = [];
    const custDocId = getTenantCustomerDocId(restaurantId, user.uid);

    if (effectivePersona === 'CUSTOMER') {
      unsubs.push(
        onSnapshot(
          doc(db, 'customers', custDocId),
          (snap) => {
            setCustomerProfile(snap.exists() ? ({ id: snap.id, ...snap.data() } as CustomerDoc) : null);
          },
          (err) => handleFirestoreError(err, OperationType.GET, `customers/${custDocId}`)
        )
      );

      unsubs.push(
        onSnapshot(
          doc(db, 'loyaltyAccounts', custDocId),
          (snap) => {
            setLoyaltyAccount(snap.exists() ? ({ id: snap.id, ...snap.data() } as LoyaltyAccountDoc) : null);
          },
          (err) => handleFirestoreError(err, OperationType.GET, `loyaltyAccounts/${custDocId}`)
        )
      );

      unsubs.push(
        onSnapshot(
          query(
            collection(db, 'loyaltyTransactions'),
            where('restaurantId', '==', restaurantId),
            where('customerUid', '==', user.uid)
          ),
          (snap) => {
            const list = snap.docs
              .map((d) => ({ id: d.id, ...d.data() } as LoyaltyTransactionDoc))
              .filter((t) => t.environment === environment);

            if (custLoyaltyInit.current) {
              list.forEach((tx) => {
                if (!custLoyaltyTxIds.current.has(tx.id)) {
                  const sign = tx.type === 'EARN' ? '+' : tx.type === 'REDEEM' ? '-' : '';
                  pushAlert({
                    id: `loy-${tx.id}`,
                    category: 'LOYALTY',
                    title:
                      tx.type === 'EARN'
                        ? `Earned ${sign}${tx.points} Loyalty Points!`
                        : `Loyalty Points ${tx.type}: ${sign}${tx.points} pts`,
                    subtitle: tx.note || `${hotelName} Loyalty Rewards`,
                    accentClass: 'border-amber-300 bg-amber-50/95',
                    actionLabel: 'View Points',
                    onAction: () => {
                      setShowBriefingModal(true);
                      dismissAlert(`loy-${tx.id}`);
                    },
                  });
                }
              });
            }
            list.forEach((tx) => custLoyaltyTxIds.current.add(tx.id));
            custLoyaltyInit.current = true;
            setLoyaltyTx(list);
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'loyaltyTransactions')
        )
      );

      unsubs.push(
        onSnapshot(
          query(
            collection(db, 'orders'),
            where('restaurantId', '==', restaurantId),
            where('customerUid', '==', user.uid)
          ),
          (snap) => {
            const list = snap.docs
              .map((d) => ({ id: d.id, ...d.data() } as OrderDoc))
              .filter((o) => o.environment === environment)
              .sort((a, b) => String(b.orderNumber).localeCompare(String(a.orderNumber)));

            if (custOrdersInit.current) {
              list.forEach((ord) => {
                const prevStatus = custOrderStatuses.current.get(ord.id);
                if (prevStatus && prevStatus !== ord.status) {
                  const statusReadable: Record<string, string> = {
                    ACCEPTED: 'Order Accepted by Manager',
                    PREPARING: 'Chef Started Preparing Your Order',
                    READY: 'Your Food is Ready to Serve!',
                    SERVED: 'Order Served to Your Table',
                    PAYMENT_PENDING: 'Bill Ready for Payment',
                    PAID: 'Order Paid — Thank You!',
                    CANCELLED: `Order Cancelled${ord.rejectionReason ? `: ${ord.rejectionReason}` : ''}`,
                  };
                  pushAlert({
                    id: `cust-ord-${ord.id}-${ord.status}`,
                    category: 'ORDER',
                    title: statusReadable[ord.status] || `Order Status: ${ord.status}`,
                    subtitle: `${ord.orderNumber} · Table ${ord.tableNumber} · ${ord.itemCount} items`,
                    details: formatInr(ord.subtotal),
                    accentClass:
                      ord.status === 'READY'
                        ? 'border-purple-300 bg-purple-50/95'
                        : ord.status === 'CANCELLED'
                          ? 'border-red-300 bg-red-50/95'
                          : 'border-emerald-300 bg-emerald-50/95',
                    actionLabel: 'View Order',
                    onAction: () => {
                      onNavigateModule('CUSTOMER_PORTAL');
                      dismissAlert(`cust-ord-${ord.id}-${ord.status}`);
                    },
                  });
                }
              });
            }
            list.forEach((o) => custOrderStatuses.current.set(o.id, o.status));
            custOrdersInit.current = true;
            setCustomerOrders(list);
            setDataPrimed(true);
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'orders')
        )
      );

      unsubs.push(
        onSnapshot(
          query(
            collection(db, 'bills'),
            where('restaurantId', '==', restaurantId),
            where('customerUid', '==', user.uid)
          ),
          (snap) => {
            const list = snap.docs
              .map((d) => ({ id: d.id, ...d.data() } as BillDoc))
              .filter((b) => b.environment === environment);

            if (custBillsInit.current) {
              list.forEach((bill) => {
                const prev = custBillStatusMap.current.get(bill.id);
                if (!prev || prev !== bill.status) {
                  if (bill.status === 'UNPAID' || bill.status === 'PAID') {
                    pushAlert({
                      id: `cust-bill-${bill.id}-${bill.status}`,
                      category: 'BILL',
                      title:
                        bill.status === 'PAID'
                          ? `Bill ${bill.invoiceNumber} Paid!`
                          : `Your Bill ${bill.invoiceNumber} is Ready`,
                      subtitle: `Table ${bill.tableNumber} · Total ${formatInr(bill.totalPayable)}`,
                      accentClass: 'border-sky-300 bg-sky-50/95',
                      actionLabel: 'View Bill',
                      onAction: () => {
                        onNavigateModule('CUSTOMER_PORTAL');
                        dismissAlert(`cust-bill-${bill.id}-${bill.status}`);
                      },
                    });
                  }
                }
              });
            }
            list.forEach((b) => custBillStatusMap.current.set(b.id, b.status));
            custBillsInit.current = true;
            setCustomerBills(list);
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'bills')
        )
      );

      unsubs.push(
        onSnapshot(
          query(
            collection(db, 'discounts'),
            where('restaurantId', '==', restaurantId),
            where('status', '==', 'ACTIVE')
          ),
          (snap) => {
            const list = snap.docs.map((d) => ({ id: d.id, ...d.data() } as DiscountDoc));
            if (custOffersInit.current) {
              list.forEach((offer) => {
                if (!custOfferIds.current.has(offer.id)) {
                  pushAlert({
                    id: `offer-${offer.id}`,
                    category: 'OFFER',
                    title: `New Offer: ${offer.name} (${formatOfferLabel(offer)})`,
                    subtitle: offer.promoCode ? `Code: ${offer.promoCode}` : 'Available now for your table',
                    details: offer.description,
                    accentClass: 'border-emerald-300 bg-emerald-50/95',
                    actionLabel: 'See Offers',
                    onAction: () => {
                      setShowBriefingModal(true);
                      dismissAlert(`offer-${offer.id}`);
                    },
                  });
                }
              });
            }
            list.forEach((o) => custOfferIds.current.add(o.id));
            custOffersInit.current = true;
            setActiveOffers(list);
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'discounts')
        )
      );
    }

    if (effectivePersona === 'KITCHEN') {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'kitchenTickets'), where('restaurantId', '==', restaurantId)),
          (snap) => {
            const list = snap.docs
              .map((d) => ({ id: d.id, ...d.data() } as KitchenTicketDoc))
              .filter((t) => t.environment === environment)
              .sort((a, b) => String(b.orderNumber).localeCompare(String(a.orderNumber)));

            if (kitchenInit.current) {
              list.forEach((ticket) => {
                const prev = kitchenTicketStatusMap.current.get(ticket.id);
                if (!prev && ticket.status === 'NEW') {
                  const summary = ticket.items.map((i) => `${i.quantity}x ${i.name}`).join(', ');
                  pushAlert(
                    {
                      id: `kot-new-${ticket.id}`,
                      category: 'KITCHEN',
                      title: `New Kitchen Ticket · Table ${ticket.tableNumber}`,
                      subtitle: `${ticket.orderNumber} · ${ticket.items.length} items`,
                      details: summary,
                      accentClass: 'border-sky-400 bg-sky-50/95',
                      actionLabel: 'Start Preparing',
                      onAction: async () => {
                        await updateKitchenTicketStatus({
                          ticketId: ticket.id,
                          orderId: ticket.orderId,
                          tableId: ticket.tableId,
                          newStatus: 'PREPARING',
                        });
                        dismissAlert(`kot-new-${ticket.id}`);
                      },
                      secondaryLabel: 'Open KDS',
                      onSecondary: () => onNavigateModule('KITCHEN'),
                    },
                    true
                  );
                } else if (prev && prev !== 'CANCELLED' && ticket.status === 'CANCELLED') {
                  pushAlert(
                    {
                      id: `kot-cancel-${ticket.id}`,
                      category: 'KITCHEN',
                      title: `Ticket Cancelled · Table ${ticket.tableNumber}`,
                      subtitle: `${ticket.orderNumber} cancelled by front office`,
                      accentClass: 'border-red-300 bg-red-50/95',
                    },
                    true
                  );
                }
              });
            }
            list.forEach((t) => kitchenTicketStatusMap.current.set(t.id, t.status));
            kitchenInit.current = true;
            setKitchenTickets(list);
            setDataPrimed(true);
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'kitchenTickets')
        )
      );

      unsubs.push(
        onSnapshot(
          query(collection(db, 'menuItems'), where('restaurantId', '==', restaurantId)),
          (snap) => {
            setMenuItems(snap.docs.map((d) => ({ id: d.id, ...d.data() } as MenuItemDoc)));
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'menuItems')
        )
      );
    }

    if (effectivePersona === 'CASHIER' || effectivePersona === 'MANAGER' || effectivePersona === 'OWNER') {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'tables'), where('restaurantId', '==', restaurantId)),
          (snap) => {
            setTables(
              snap.docs
                .map((d) => ({ id: d.id, ...d.data() } as DiningTableDoc))
                .sort((a, b) => a.tableNumber.localeCompare(b.tableNumber))
            );
            setDataPrimed(true);
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'tables')
        )
      );

      unsubs.push(
        onSnapshot(
          query(collection(db, 'bills'), where('restaurantId', '==', restaurantId)),
          (snap) => {
            setStaffBills(
              snap.docs
                .map((d) => ({ id: d.id, ...d.data() } as BillDoc))
                .filter((b) => b.environment === environment)
            );
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'bills')
        )
      );

      unsubs.push(
        onSnapshot(
          query(collection(db, 'payments'), where('restaurantId', '==', restaurantId)),
          (snap) => {
            const list = snap.docs
              .map((d) => ({ id: d.id, ...d.data() } as PaymentDoc))
              .filter((p) => p.environment === environment);

            if (paymentsInit.current) {
              list.forEach((pay) => {
                const prev = paymentStatusMap.current.get(pay.id);
                if ((!prev || prev !== 'AWAITING_VERIFICATION') && pay.status === 'AWAITING_VERIFICATION') {
                  pushAlert(
                    {
                      id: `pay-upi-${pay.id}`,
                      category: 'BILLING',
                      title: `Direct UPI Submitted · ${formatInr(pay.amount)}`,
                      subtitle: `Invoice ${pay.invoiceNumber} · UTR: ${pay.utrNumber || 'Pending Check'}`,
                      accentClass: 'border-amber-400 bg-amber-50/95',
                      actionLabel: 'Verify in Billing POS',
                      onAction: () => {
                        onNavigateModule('BILLING_POS');
                        dismissAlert(`pay-upi-${pay.id}`);
                      },
                    },
                    true
                  );
                } else if (prev && prev !== 'VERIFIED' && pay.status === 'VERIFIED') {
                  pushAlert({
                    id: `pay-ok-${pay.id}`,
                    category: 'BILLING',
                    title: `Payment Verified · ${formatInr(pay.amount)}`,
                    subtitle: `${pay.method} · Invoice ${pay.invoiceNumber}`,
                    accentClass: 'border-emerald-300 bg-emerald-50/95',
                    actionLabel: 'Open Billing POS',
                    onAction: () => {
                      onNavigateModule('BILLING_POS');
                      dismissAlert(`pay-ok-${pay.id}`);
                    },
                  });
                }
              });
            }
            list.forEach((p) => paymentStatusMap.current.set(p.id, p.status));
            paymentsInit.current = true;
            setStaffPayments(list);
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'payments')
        )
      );

      unsubs.push(
        onSnapshot(
          query(collection(db, 'notifications'), where('restaurantId', '==', restaurantId)),
          (snap) => {
            const list = snap.docs
              .map((d) => ({ id: d.id, ...d.data() } as NotificationDoc))
              .filter((n) => n.environment === environment && !n.isRead);

            if (notifInit.current) {
              list.forEach((n) => {
                if (!notifSeenIds.current.has(n.id)) {
                  const isBillReq = n.type === 'BILL_REQUEST';
                  if (effectivePersona === 'CASHIER' && !isBillReq && n.type !== 'PAYMENT_ALERT') {
                    return;
                  }
                  if (isBillReq || n.type === 'WAITER_CALL' || n.type === 'WATER_REQUEST') {
                    pushAlert(
                      {
                        id: `notif-${n.id}`,
                        category: isBillReq ? 'BILLING' : 'MANAGER',
                        title: n.title,
                        subtitle: n.message,
                        accentClass: isBillReq
                          ? 'border-red-300 bg-red-50/95'
                          : 'border-amber-300 bg-amber-50/95',
                        actionLabel: isBillReq ? 'Open Billing' : 'Acknowledge',
                        onAction: async () => {
                          await updateDoc(doc(db, 'notifications', n.id), {
                            isRead: true,
                            status: 'ACKNOWLEDGED',
                            updatedAt: serverTimestamp(),
                          });
                          if (n.tableId) {
                            await updateDoc(doc(db, 'tables', n.tableId), {
                              serviceRequest: 'NONE',
                              updatedAt: serverTimestamp(),
                            }).catch(() => {});
                          }
                          if (isBillReq) {
                            onNavigateModule('BILLING_POS', n.tableId);
                          }
                          dismissAlert(`notif-${n.id}`);
                        },
                      },
                      true
                    );
                  }
                }
              });
            }
            list.forEach((n) => notifSeenIds.current.add(n.id));
            notifInit.current = true;
            setNotifications(list);
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'notifications')
        )
      );
    }

    if (effectivePersona === 'CASHIER') {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'cashierShifts'), where('restaurantId', '==', restaurantId)),
          (snap) => {
            setStaffShifts(
              snap.docs
                .map((d) => ({ id: d.id, ...d.data() } as CashierShiftDoc))
                .filter((s) => s.environment === environment)
            );
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'cashierShifts')
        )
      );
    }

    if (effectivePersona === 'MANAGER' || effectivePersona === 'OWNER') {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'orders'), where('restaurantId', '==', restaurantId)),
          (snap) => {
            const list = snap.docs
              .map((d) => ({ id: d.id, ...d.data() } as OrderDoc))
              .filter((o) => o.environment === environment);

            if (staffOrdersInit.current) {
              list.forEach((ord) => {
                const prev = staffOrderStatusMap.current.get(ord.id);
                if (!prev && ord.status === 'NEW') {
                  const itemsDesc = (ord.itemsSummary || []).map((i) => `${i.quantity}x ${i.name}`).join(', ');
                  pushAlert(
                    {
                      id: `mgr-new-${ord.id}`,
                      category: 'MANAGER',
                      title: `New Customer Order · Table ${ord.tableNumber}`,
                      subtitle: `${ord.orderNumber} · ${ord.customerName} · ${formatInr(ord.subtotal)}`,
                      details: itemsDesc,
                      accentClass: 'border-sky-400 bg-sky-50/95',
                      actionLabel: 'Accept & Send to Kitchen',
                      onAction: async () => {
                        await updateOrderStatus({
                          orderId: ord.id,
                          tableId: ord.tableId,
                          newStatus: 'ACCEPTED',
                          actor: user,
                          actorRole: userRole,
                          environment,
                        });
                        dismissAlert(`mgr-new-${ord.id}`);
                      },
                      secondaryLabel: 'Floor View',
                      onSecondary: () => onNavigateModule('MANAGER_FLOOR'),
                    },
                    true
                  );
                } else if (prev && prev !== 'READY' && ord.status === 'READY') {
                  pushAlert(
                    {
                      id: `mgr-ready-${ord.id}`,
                      category: 'MANAGER',
                      title: `Food Ready to Serve · Table ${ord.tableNumber}`,
                      subtitle: `${ord.orderNumber} (${ord.itemCount} items) ready at kitchen pass`,
                      accentClass: 'border-purple-300 bg-purple-50/95',
                      actionLabel: 'Mark Served',
                      onAction: async () => {
                        await updateOrderStatus({
                          orderId: ord.id,
                          tableId: ord.tableId,
                          newStatus: 'SERVED',
                          actor: user,
                          actorRole: userRole,
                          environment,
                        });
                        dismissAlert(`mgr-ready-${ord.id}`);
                      },
                    },
                    true
                  );
                }
              });
            }
            list.forEach((o) => staffOrderStatusMap.current.set(o.id, o.status));
            staffOrdersInit.current = true;
            setStaffOrders(list);
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'orders')
        )
      );
    }

    if (effectivePersona === 'OWNER') {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'menuItems'), where('restaurantId', '==', restaurantId)),
          (snap) => {
            setMenuItems(snap.docs.map((d) => ({ id: d.id, ...d.data() } as MenuItemDoc)));
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'menuItems')
        )
      );
    }

    if (effectivePersona === 'BSS_SUPER_ADMIN') {
      void fetch(resolveApiUrl('/api/health'))
        .then((r) =>
          parseApiJson<{
            razorpay?: { configured?: boolean };
            whatsapp?: { configured?: boolean };
            geminiConfigured?: boolean;
          }>(r, 'Health Check')
        )
        .then((d) => {
          setServerHealth({
            razorpayConfigured: Boolean(d?.razorpay?.configured),
            whatsappConfigured: Boolean(d?.whatsapp?.configured),
            geminiConfigured: Boolean(d?.geminiConfigured),
          });
          setDataPrimed(true);
        })
        .catch(() => setDataPrimed(true));

      unsubs.push(
        onSnapshot(
          query(collection(db, 'subscriptionInvoices'), where('status', '==', 'PENDING')),
          (snap) => {
            const list = snap.docs
              .map((d) => ({ id: d.id, ...d.data() } as SubscriptionInvoiceDoc))
              .sort((a, b) => String(b.periodStart).localeCompare(String(a.periodStart)));

            if (pendingSubInvInit.current) {
              list.forEach((inv) => {
                if (!pendingSubInvIds.current.has(inv.id)) {
                  pushAlert(
                    {
                      id: `sub-upi-${inv.id}`,
                      category: 'BILLING',
                      title: `Hotel Subscription UPI · ${formatInr(inv.amountInr)}`,
                      subtitle: `${inv.hotelName} · ${inv.planName} (${inv.billingCycle})`,
                      details: `UTR: ${inv.utrNumber || inv.paymentRef || 'Pending'} on ${inv.upiId || SAAS_ADMIN_UPI_ID}`,
                      accentClass: 'border-amber-400 bg-amber-50/95',
                      actionLabel: 'Verify & Auto-Start Plan',
                      onAction: async () => {
                        await approveSubscriptionPaymentInvoice({
                          invoice: inv,
                          plans,
                          actor: user,
                        });
                        dismissAlert(`sub-upi-${inv.id}`);
                      },
                      secondaryLabel: 'Super Admin',
                      onSecondary: () => onNavigateModule('SUPER_ADMIN'),
                    },
                    true
                  );
                }
              });
            }
            list.forEach((i) => pendingSubInvIds.current.add(i.id));
            pendingSubInvInit.current = true;
            setPendingSubInvoices(list);
          },
          () => {}
        )
      );
    }

    return () => {
      unsubs.forEach((fn) => fn());
    };
  }, [restaurantId, effectivePersona, environment, user.uid, userRole, settings?.soundNotificationsEnabled, hotelName]);

  // Derived Role Metrics for Briefing Modal
  const todayStr = formatDateIST(new Date());
  const customerLatestOrder = customerOrders[0] || null;
  const customerActiveOrders = customerOrders.filter((o) =>
    ['NEW', 'ACCEPTED', 'PREPARING', 'READY', 'SERVED', 'PAYMENT_PENDING'].includes(o.status)
  );
  const pointValueInr = Number(settings?.loyaltyPointValueInr ?? 0.5);
  const pointsWorthInr = Number(((loyaltyAccount?.currentPoints || 0) * pointValueInr).toFixed(2));

  const kitchenCounts = {
    newCount: kitchenTickets.filter((t) => t.status === 'NEW').length,
    prepCount: kitchenTickets.filter((t) => t.status === 'PREPARING').length,
    readyCount: kitchenTickets.filter((t) => t.status === 'READY').length,
    soldOutCount: menuItems.filter((m) => m.isSoldOut).length,
  };

  const cashierStats = {
    openShift: staffShifts.find((s) => s.status === 'OPEN') || null,
    awaitingUpiCount: staffPayments.filter((p) => p.status === 'AWAITING_VERIFICATION').length,
    pendingTablesCount: tables.filter((t) => t.status === 'PAYMENT_PENDING').length,
    unpaidBillsCount: staffBills.filter((b) => b.outstandingBalance > 0 && b.status !== 'CANCELLED').length,
    outstandingTotal: staffBills
      .filter((b) => b.outstandingBalance > 0 && b.status !== 'CANCELLED')
      .reduce((s, b) => s + b.outstandingBalance, 0),
  };

  const managerStats = {
    occupiedTables: tables.filter((t) => t.isEnabled && t.status !== 'AVAILABLE' && t.status !== 'CLOSED').length,
    enabledTables: tables.filter((t) => t.isEnabled).length,
    newOrders: staffOrders.filter((o) => o.status === 'NEW').length,
    readyOrders: staffOrders.filter((o) => o.status === 'READY').length,
    serviceCalls: notifications.length,
    paymentPendingTables: tables.filter((t) => t.status === 'PAYMENT_PENDING').length,
  };

  const ownerTodaySales = staffPayments
    .filter((p) => p.status === 'VERIFIED' && formatDateIST(p.createdAt) === todayStr)
    .reduce((sum, p) => sum + p.amount, 0);

  return (
    <>
      {/* 1. Login Role / Guest Auto-Briefing Modal */}
      {showBriefingModal && (
        <div className="fixed inset-0 z-50 bg-zinc-950/55 flex items-center justify-center p-4 print:hidden">
          <div className="bg-white border border-zinc-200 rounded-2xl max-w-xl w-full max-h-[88vh] overflow-y-auto shadow-2xl">
            <div className="px-6 py-4 border-b border-zinc-100 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                {effectivePersona === 'CUSTOMER' && <Sparkles className="w-5 h-5 text-[#1B4D3E]" />}
                {effectivePersona === 'KITCHEN' && <ChefHat className="w-5 h-5 text-amber-700" />}
                {effectivePersona === 'CASHIER' && <CreditCard className="w-5 h-5 text-emerald-700" />}
                {(effectivePersona === 'MANAGER' || effectivePersona === 'OWNER') && (
                  <Bell className="w-5 h-5 text-sky-700" />
                )}
                {effectivePersona === 'BSS_SUPER_ADMIN' && <ShieldCheck className="w-5 h-5 text-zinc-800" />}
                <div>
                  <h2 className="font-display text-lg font-bold text-zinc-900">
                    {effectivePersona === 'CUSTOMER' &&
                      `Welcome${customerProfile?.name ? `, ${customerProfile.name.split(' ')[0]}` : ` to ${hotelName}`}!`}
                    {effectivePersona === 'KITCHEN' && 'Kitchen Shift Work Briefing'}
                    {effectivePersona === 'CASHIER' && 'Cashier & Billing Work Briefing'}
                    {effectivePersona === 'MANAGER' && 'Manager Floor & Service Briefing'}
                    {effectivePersona === 'OWNER' && `Owner Operations Summary (${environment} MODE)`}
                    {effectivePersona === 'BSS_SUPER_ADMIN' && 'BSS Super Admin System Briefing'}
                  </h2>
                  <p className="text-xs text-zinc-500">
                    {effectivePersona === 'CUSTOMER'
                      ? `Your orders, loyalty points & active ${hotelName} dining offers`
                      : `Live operational summary as of ${formatTimeIST(new Date())} IST`}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowBriefingModal(false)}
                className="p-1.5 text-zinc-400 hover:text-zinc-700 rounded-lg hover:bg-zinc-100 cursor-pointer"
                aria-label="Close briefing"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* CUSTOMER BRIEFING CONTENT */}
            {effectivePersona === 'CUSTOMER' && (
              <div className="p-6 space-y-5">
                {/* Orders + Loyalty Points Grid */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="p-4 rounded-xl border border-zinc-200 bg-zinc-50/70 space-y-1.5">
                    <div className="flex items-center gap-2 text-xs font-semibold text-zinc-600 uppercase tracking-wide">
                      <UtensilsCrossed className="w-4 h-4 text-sky-700" />
                      <span>Your Orders</span>
                    </div>
                    {customerLatestOrder ? (
                      <>
                        <div className="font-display text-lg font-bold text-zinc-900">
                          {customerActiveOrders.length > 0
                            ? `${customerActiveOrders.length} Active Order${customerActiveOrders.length > 1 ? 's' : ''}`
                            : `${customerOrders.length} Past Order${customerOrders.length > 1 ? 's' : ''}`}
                        </div>
                        <div className="text-xs text-zinc-600">
                          Latest: <span className="font-mono font-semibold">{customerLatestOrder.orderNumber}</span> ·{' '}
                          <span className="font-semibold text-emerald-800">{customerLatestOrder.status}</span>
                        </div>
                        <div className="text-xs font-mono text-zinc-500">
                          Table {customerLatestOrder.tableNumber} · {formatInr(customerLatestOrder.subtotal)}
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="font-display text-base font-bold text-zinc-900">No Active Orders</div>
                        <p className="text-xs text-zinc-600">
                          Browse our pure veg menu and place your table order in seconds.
                        </p>
                      </>
                    )}
                  </div>

                  <div className="p-4 rounded-xl border border-amber-200 bg-amber-50/70 space-y-1.5">
                    <div className="flex items-center gap-2 text-xs font-semibold text-amber-800 uppercase tracking-wide">
                      <Award className="w-4 h-4 text-amber-700" />
                      <span>Loyalty Points</span>
                    </div>
                    <div className="font-mono text-2xl font-bold text-zinc-900">
                      {loyaltyAccount?.currentPoints || 0} pts
                    </div>
                    <div className="text-xs text-amber-900">
                      Redeemable Value: <span className="font-mono font-semibold">{formatInr(pointsWorthInr)}</span>
                    </div>
                    <div className="text-[11px] text-zinc-600">
                      Earn {settings?.loyaltyEarnPer100 ?? 5} pts per ₹100 spent ·{' '}
                      {loyaltyTx.length > 0 ? `${loyaltyTx.length} transactions` : 'Auto-credited on paid bills'}
                    </div>
                  </div>
                </div>

                {/* Unpaid/Ready Bill Notice if any */}
                {customerBills.some(
                  (b) => (b.status === 'UNPAID' || b.status === 'PARTIALLY_PAID') && Number(b.outstandingBalance || 0) > 0
                ) && (
                  <div className="p-3.5 rounded-xl bg-sky-50 border border-sky-200 flex items-center justify-between gap-3">
                    <div className="text-xs text-sky-950">
                      <span className="font-semibold">Bill Ready for Settlement:</span>{' '}
                      {formatInr(
                        customerBills.find(
                          (b) =>
                            (b.status === 'UNPAID' || b.status === 'PARTIALLY_PAID') &&
                            Number(b.outstandingBalance || 0) > 0
                        )?.outstandingBalance
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setShowBriefingModal(false);
                        onNavigateModule('CUSTOMER_PORTAL');
                      }}
                      className="px-3 py-1.5 bg-sky-700 text-white text-xs font-semibold rounded-lg"
                    >
                      Pay Bill
                    </button>
                  </div>
                )}

                {/* Active Offers Section */}
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 text-xs font-semibold text-zinc-700 uppercase tracking-wide">
                      <Gift className="w-4 h-4 text-emerald-700" />
                      <span>New &amp; Active Offers ({activeOffers.length})</span>
                    </div>
                  </div>
                  {activeOffers.length === 0 ? (
                    <div className="p-4 rounded-xl border border-zinc-200 text-xs text-zinc-500">
                      No promotional offers currently active. Loyalty points ({settings?.loyaltyEarnPer100 ?? 5} pts / ₹100) apply automatically on every bill!
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {activeOffers.map((offer) => (
                        <div
                          key={offer.id}
                          className="p-3.5 rounded-xl border border-emerald-200 bg-emerald-50/60 flex items-center justify-between gap-3"
                        >
                          <div>
                            <div className="text-sm font-semibold text-zinc-900">
                              {offer.name}{' '}
                              <span className="font-mono text-emerald-800">({formatOfferLabel(offer)})</span>
                            </div>
                            {offer.description && <p className="text-xs text-zinc-600 mt-0.5">{offer.description}</p>}
                            <div className="text-[11px] text-zinc-500 mt-1 flex flex-wrap items-center gap-2">
                              {offer.promoCode && (
                                <span className="font-mono font-semibold text-zinc-800">Code: {offer.promoCode}</span>
                              )}
                              {Number(offer.minOrderAmount || 0) > 0 && (
                                <span>Min Order: {formatInr(offer.minOrderAmount)}</span>
                              )}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="pt-2 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setShowBriefingModal(false);
                      onNavigateModule('CUSTOMER_PORTAL');
                    }}
                    className="px-5 py-2.5 bg-[#1B4D3E] hover:bg-[#153e32] text-white text-xs font-semibold rounded-xl cursor-pointer"
                  >
                    Continue to Digital Menu
                  </button>
                </div>
              </div>
            )}

            {/* KITCHEN BRIEFING CONTENT */}
            {effectivePersona === 'KITCHEN' && (
              <div className="p-6 space-y-5">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div className="p-3.5 rounded-xl bg-sky-50 border border-sky-200">
                    <div className="text-xs text-sky-800">New Tickets</div>
                    <div className="font-mono text-2xl font-bold text-zinc-900 mt-1">{kitchenCounts.newCount}</div>
                  </div>
                  <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200">
                    <div className="text-xs text-amber-800">Preparing</div>
                    <div className="font-mono text-2xl font-bold text-zinc-900 mt-1">{kitchenCounts.prepCount}</div>
                  </div>
                  <div className="p-3.5 rounded-xl bg-purple-50 border border-purple-200">
                    <div className="text-xs text-purple-800">Ready Pass</div>
                    <div className="font-mono text-2xl font-bold text-zinc-900 mt-1">{kitchenCounts.readyCount}</div>
                  </div>
                  <div className="p-3.5 rounded-xl bg-zinc-50 border border-zinc-200">
                    <div className="text-xs text-zinc-600">Sold Out</div>
                    <div className="font-mono text-2xl font-bold text-zinc-900 mt-1">{kitchenCounts.soldOutCount}</div>
                  </div>
                </div>
                <p className="text-xs text-zinc-600">
                  Live popups will automatically alert you whenever new table orders arrive or tickets are cancelled.
                </p>
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => {
                      setShowBriefingModal(false);
                      onNavigateModule('KITCHEN');
                    }}
                    className="px-5 py-2.5 bg-zinc-900 text-white text-xs font-semibold rounded-xl cursor-pointer"
                  >
                    Open Kitchen Queue
                  </button>
                </div>
              </div>
            )}

            {/* CASHIER / BILLING BRIEFING CONTENT */}
            {effectivePersona === 'CASHIER' && (
              <div className="p-6 space-y-5">
                <div className="grid grid-cols-2 gap-3">
                  <div className="p-4 rounded-xl border border-zinc-200 bg-zinc-50">
                    <div className="text-xs text-zinc-500">Cashier Shift Status</div>
                    <div className="font-display text-base font-bold text-zinc-900 mt-1">
                      {cashierStats.openShift ? 'Shift Open' : 'No Open Shift'}
                    </div>
                    <div className="text-xs text-zinc-600 mt-0.5 font-mono">
                      {cashierStats.openShift
                        ? `Opening Float: ${formatInr(cashierStats.openShift.openingCash)}`
                        : 'Open drawer shift in Billing POS'}
                    </div>
                  </div>
                  <div className="p-4 rounded-xl border border-amber-200 bg-amber-50">
                    <div className="text-xs text-amber-800">Direct UPI Awaiting UTR Check</div>
                    <div className="font-mono text-2xl font-bold text-zinc-900 mt-1">
                      {cashierStats.awaitingUpiCount}
                    </div>
                    <div className="text-xs text-amber-900 mt-0.5">Verify UTR before releasing table</div>
                  </div>
                  <div className="p-4 rounded-xl border border-red-200 bg-red-50">
                    <div className="text-xs text-red-800">Tables Requesting Bill</div>
                    <div className="font-mono text-2xl font-bold text-zinc-900 mt-1">
                      {cashierStats.pendingTablesCount}
                    </div>
                  </div>
                  <div className="p-4 rounded-xl border border-zinc-200 bg-white">
                    <div className="text-xs text-zinc-500">Outstanding Unpaid Bills ({cashierStats.unpaidBillsCount})</div>
                    <div className="font-mono text-xl font-bold text-zinc-900 mt-1">
                      {formatInr(cashierStats.outstandingTotal)}
                    </div>
                  </div>
                </div>
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => {
                      setShowBriefingModal(false);
                      onNavigateModule('BILLING_POS');
                    }}
                    className="px-5 py-2.5 bg-[#1B4D3E] text-white text-xs font-semibold rounded-xl cursor-pointer"
                  >
                    Open Billing POS
                  </button>
                </div>
              </div>
            )}

            {/* MANAGER BRIEFING CONTENT */}
            {effectivePersona === 'MANAGER' && (
              <div className="p-6 space-y-5">
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  <div className="p-3.5 rounded-xl bg-zinc-50 border border-zinc-200">
                    <div className="text-xs text-zinc-500">Occupied Tables</div>
                    <div className="font-mono text-2xl font-bold text-zinc-900 mt-1">
                      {managerStats.occupiedTables}/{managerStats.enabledTables}
                    </div>
                  </div>
                  <div className="p-3.5 rounded-xl bg-sky-50 border border-sky-200">
                    <div className="text-xs text-sky-800">New Orders</div>
                    <div className="font-mono text-2xl font-bold text-zinc-900 mt-1">{managerStats.newOrders}</div>
                  </div>
                  <div className="p-3.5 rounded-xl bg-purple-50 border border-purple-200">
                    <div className="text-xs text-purple-800">Ready to Serve</div>
                    <div className="font-mono text-2xl font-bold text-zinc-900 mt-1">{managerStats.readyOrders}</div>
                  </div>
                  <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200">
                    <div className="text-xs text-amber-800">Waiter / Water / Bill Calls</div>
                    <div className="font-mono text-2xl font-bold text-zinc-900 mt-1">{managerStats.serviceCalls}</div>
                  </div>
                  <div className="p-3.5 rounded-xl bg-red-50 border border-red-200">
                    <div className="text-xs text-red-800">Payment Pending Tables</div>
                    <div className="font-mono text-2xl font-bold text-zinc-900 mt-1">
                      {managerStats.paymentPendingTables}
                    </div>
                  </div>
                  <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200">
                    <div className="text-xs text-emerald-800">UPI Awaiting Verification</div>
                    <div className="font-mono text-2xl font-bold text-zinc-900 mt-1">
                      {cashierStats.awaitingUpiCount}
                    </div>
                  </div>
                </div>
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => {
                      setShowBriefingModal(false);
                      onNavigateModule('MANAGER_FLOOR');
                    }}
                    className="px-5 py-2.5 bg-zinc-900 text-white text-xs font-semibold rounded-xl cursor-pointer"
                  >
                    Go to Floor &amp; Orders
                  </button>
                </div>
              </div>
            )}

            {/* OWNER BRIEFING CONTENT */}
            {effectivePersona === 'OWNER' && (
              <div className="p-6 space-y-5">
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200">
                    <div className="text-xs text-emerald-800">Today&apos;s Verified Sales</div>
                    <div className="font-mono text-xl font-bold text-zinc-900 mt-1">
                      {formatInr(ownerTodaySales)}
                    </div>
                  </div>
                  <div className="p-3.5 rounded-xl bg-zinc-50 border border-zinc-200">
                    <div className="text-xs text-zinc-500">Active Tables</div>
                    <div className="font-mono text-xl font-bold text-zinc-900 mt-1">
                      {managerStats.occupiedTables}/{managerStats.enabledTables}
                    </div>
                  </div>
                  <div className="p-3.5 rounded-xl bg-sky-50 border border-sky-200">
                    <div className="text-xs text-sky-800">New / Ready Orders</div>
                    <div className="font-mono text-xl font-bold text-zinc-900 mt-1">
                      {managerStats.newOrders} / {managerStats.readyOrders}
                    </div>
                  </div>
                  <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200">
                    <div className="text-xs text-amber-800">Pending Service Calls</div>
                    <div className="font-mono text-xl font-bold text-zinc-900 mt-1">{managerStats.serviceCalls}</div>
                  </div>
                  <div className="p-3.5 rounded-xl bg-red-50 border border-red-200">
                    <div className="text-xs text-red-800">UPI / Unpaid Bills</div>
                    <div className="font-mono text-xl font-bold text-zinc-900 mt-1">
                      {cashierStats.awaitingUpiCount} / {cashierStats.unpaidBillsCount}
                    </div>
                  </div>
                  <div className="p-3.5 rounded-xl bg-zinc-50 border border-zinc-200">
                    <div className="text-xs text-zinc-500">Sold-Out Dishes</div>
                    <div className="font-mono text-xl font-bold text-zinc-900 mt-1">
                      {menuItems.filter((m) => m.isSoldOut).length}
                    </div>
                  </div>
                </div>
                {subscription &&
                  (subscription.status === 'TRIAL' || subscription.status === 'PAST_DUE') &&
                  getSubscriptionDaysLeft(subscription.expiresAt) <= 7 && (
                    <div className="p-4 rounded-xl bg-amber-50 border border-amber-300 flex flex-wrap items-center justify-between gap-3">
                      <div className="text-xs text-amber-950">
                        <div className="font-bold">
                          {subscription.status === 'TRIAL'
                            ? `14-Day Trial Ends in ${Math.max(0, getSubscriptionDaysLeft(subscription.expiresAt))} Day(s)`
                            : 'Subscription Renewal Due'}
                        </div>
                        <div className="mt-0.5">
                          Scan UPI QR ({SAAS_ADMIN_UPI_ID}) to activate your {subscription.planName} plan automatically.
                        </div>
                      </div>
                      {onOpenSubscriptionCheckout && (
                        <button
                          type="button"
                          onClick={() => {
                            setShowBriefingModal(false);
                            onOpenSubscriptionCheckout();
                          }}
                          className="px-3.5 py-2 bg-[#1B4D3E] text-white text-xs font-semibold rounded-lg cursor-pointer"
                        >
                          Pay via UPI QR
                        </button>
                      )}
                    </div>
                  )}
                <div className="flex flex-wrap justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setShowBriefingModal(false);
                      onNavigateModule('ANALYTICS');
                    }}
                    className="px-4 py-2.5 border border-zinc-200 text-zinc-800 text-xs font-semibold rounded-xl hover:bg-zinc-50 cursor-pointer"
                  >
                    Open Owner Analytics
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowBriefingModal(false);
                      onNavigateModule('MANAGER_FLOOR');
                    }}
                    className="px-5 py-2.5 bg-[#1B4D3E] text-white text-xs font-semibold rounded-xl cursor-pointer"
                  >
                    Open Live Floor
                  </button>
                </div>
              </div>
            )}

            {/* BSS SUPER ADMIN BRIEFING CONTENT */}
            {effectivePersona === 'BSS_SUPER_ADMIN' && (
              <div className="p-6 space-y-5">
                <div className="grid grid-cols-2 gap-3">
                  <div className="p-4 rounded-xl border border-zinc-200 bg-zinc-50">
                    <div className="text-xs text-zinc-500">Operational Mode</div>
                    <div className="font-mono text-lg font-bold text-zinc-900 mt-1">{environment} MODE</div>
                  </div>
                  <div className="p-4 rounded-xl border border-zinc-200 bg-zinc-50">
                    <div className="text-xs text-zinc-500">Pending UPI Approvals</div>
                    <div className="font-mono text-lg font-bold text-amber-700 mt-1">
                      {pendingSubInvoices.length}
                    </div>
                  </div>
                </div>
                {pendingSubInvoices.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-xs font-semibold text-amber-900 uppercase tracking-wide">
                      Pending Subscription UPI Receipts ({SAAS_ADMIN_UPI_ID})
                    </div>
                    {pendingSubInvoices.slice(0, 3).map((inv) => (
                      <div
                        key={inv.id}
                        className="p-3 rounded-xl bg-amber-50 border border-amber-200 flex items-center justify-between gap-2 text-xs"
                      >
                        <div>
                          <div className="font-semibold text-zinc-900">
                            {inv.hotelName} · {formatInr(inv.amountInr)}
                          </div>
                          <div className="text-zinc-600 font-mono">
                            {inv.planName} · UTR: {inv.utrNumber || inv.paymentRef}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={async () => {
                            await approveSubscriptionPaymentInvoice({
                              invoice: inv,
                              plans,
                              actor: user,
                            });
                          }}
                          className="px-3 py-1.5 bg-[#1B4D3E] text-white font-semibold rounded-lg cursor-pointer shrink-0"
                        >
                          Verify &amp; Start
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                {serverHealth && (
                  <div className="p-3.5 rounded-xl border border-zinc-200 text-xs text-zinc-600 flex flex-wrap gap-4">
                    <span>Razorpay: {serverHealth.razorpayConfigured ? 'Configured' : 'Sandbox'}</span>
                    <span>WhatsApp: {serverHealth.whatsappConfigured ? 'Connected' : 'Simulated'}</span>
                    <span>Gemini AI: {serverHealth.geminiConfigured ? 'Ready' : 'Missing Key'}</span>
                  </div>
                )}
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => {
                      setShowBriefingModal(false);
                      onNavigateModule('SUPER_ADMIN');
                    }}
                    className="px-5 py-2.5 bg-zinc-900 text-white text-xs font-semibold rounded-xl cursor-pointer"
                  >
                    Open Super Admin Console
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* 2. Real-Time Live Auto-Popup Stack (Bottom Right) */}
      {liveAlerts.length > 0 && (
        <div className="fixed bottom-4 right-4 z-50 w-full max-w-sm space-y-2.5 pointer-events-none px-4 sm:px-0 print:hidden">
          {liveAlerts.map((alert) => (
            <div
              key={alert.id}
              className={`pointer-events-auto rounded-xl border p-4 shadow-lg backdrop-blur-sm ${alert.accentClass}`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-start gap-2.5">
                  <div className="mt-0.5 shrink-0 text-zinc-900">
                    {alert.category === 'LOYALTY' && <Award className="w-4 h-4 text-amber-700" />}
                    {alert.category === 'OFFER' && <Gift className="w-4 h-4 text-emerald-700" />}
                    {alert.category === 'ORDER' && <UtensilsCrossed className="w-4 h-4 text-emerald-800" />}
                    {alert.category === 'KITCHEN' && <ChefHat className="w-4 h-4 text-sky-800" />}
                    {alert.category === 'BILLING' && <Receipt className="w-4 h-4 text-amber-800" />}
                    {alert.category === 'BILL' && <CreditCard className="w-4 h-4 text-sky-800" />}
                    {alert.category === 'MANAGER' && <Bell className="w-4 h-4 text-sky-800" />}
                  </div>
                  <div>
                    <p className="font-display text-sm font-bold text-zinc-900">{alert.title}</p>
                    <p className="text-xs text-zinc-700 mt-0.5">{alert.subtitle}</p>
                    {alert.details && <p className="text-xs text-zinc-600 mt-1 line-clamp-2">{alert.details}</p>}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => dismissAlert(alert.id)}
                  className="p-1 text-zinc-500 hover:text-zinc-900 rounded cursor-pointer"
                  aria-label="Dismiss popup"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {(alert.actionLabel || alert.secondaryLabel) && (
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {alert.actionLabel && alert.onAction && (
                    <button
                      type="button"
                      disabled={busyAlertId === alert.id}
                      onClick={async () => {
                        setBusyAlertId(alert.id);
                        try {
                          await alert.onAction?.();
                        } finally {
                          setBusyAlertId(null);
                        }
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-zinc-900 hover:bg-zinc-800 disabled:opacity-50 text-white text-xs font-semibold rounded-lg cursor-pointer"
                    >
                      <Check className="w-3.5 h-3.5" />
                      {busyAlertId === alert.id ? 'Processing...' : alert.actionLabel}
                    </button>
                  )}
                  {alert.secondaryLabel && alert.onSecondary && (
                    <button
                      type="button"
                      onClick={() => {
                        alert.onSecondary?.();
                        dismissAlert(alert.id);
                      }}
                      className="px-3 py-1.5 border border-zinc-300 bg-white hover:bg-zinc-50 text-zinc-800 text-xs font-medium rounded-lg cursor-pointer"
                    >
                      {alert.secondaryLabel}
                    </button>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </>
  );
};
