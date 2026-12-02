import React, { useEffect, useMemo, useRef, useState } from 'react';
import { collection, doc, onSnapshot, query, serverTimestamp, updateDoc, where } from 'firebase/firestore';
import type { User } from 'firebase/auth';
import {
  AlertCircle,
  ArrowRightLeft,
  Bell,
  Check,
  GitMerge,
  Plus,
  Receipt,
  Search,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase';
import {
  type AppEnvironment,
  type BillDoc,
  type DiningTableDoc,
  type MenuItemDoc,
  type NotificationDoc,
  type OrderDoc,
  type OrderItemSummary,
  type OrderStatus,
  type SettingsDoc,
  type TableStatus,
  type UserRole,
  formatDateIST,
  formatInr,
  formatTimeIST,
} from '../types';
import {
  closeTableSessionAfterSettlement,
  mergeTableSessions,
  placeTableOrder,
  resetStaleTableToAvailable,
  resolveTableServiceRequest,
  transferTableSession,
  updateOrderStatus,
} from '../services/posService';
import { playNotificationChime } from '../utils/exportUtils';

interface ManagerDashboardProps {
  restaurantId: string;
  branchId: string;
  restaurantName?: string;
  user: User;
  userRole: UserRole;
  environment: AppEnvironment;
  settings: SettingsDoc | null;
  onOpenBillingForTable: (tableId: string) => void;
}

const TABLE_STATUS_STYLE: Record<TableStatus, { label: string; cardClass: string; badgeClass: string }> = {
  AVAILABLE: {
    label: 'Available',
    cardClass: 'bg-emerald-50/70 border-emerald-300',
    badgeClass: 'text-emerald-800',
  },
  NEW_ORDER: {
    label: 'New Order',
    cardClass: 'bg-sky-50/80 border-sky-300',
    badgeClass: 'text-sky-800',
  },
  PREPARING: {
    label: 'Preparing',
    cardClass: 'bg-orange-50/80 border-orange-300',
    badgeClass: 'text-orange-800',
  },
  READY: {
    label: 'Ready',
    cardClass: 'bg-purple-50/80 border-purple-300',
    badgeClass: 'text-purple-800',
  },
  SERVED: {
    label: 'Served',
    cardClass: 'bg-violet-50/80 border-violet-300',
    badgeClass: 'text-violet-800',
  },
  PAYMENT_PENDING: {
    label: 'Payment Pending',
    cardClass: 'bg-red-50/80 border-red-300',
    badgeClass: 'text-red-800',
  },
  CLOSED: {
    label: 'Closed',
    cardClass: 'bg-zinc-100 border-zinc-300',
    badgeClass: 'text-zinc-600',
  },
};

export const ManagerDashboard: React.FC<ManagerDashboardProps> = ({
  restaurantId,
  branchId,
  restaurantName,
  user,
  userRole,
  environment,
  settings,
  onOpenBillingForTable,
}) => {
  const [tables, setTables] = useState<DiningTableDoc[]>([]);
  const [orders, setOrders] = useState<OrderDoc[]>([]);
  const [bills, setBills] = useState<BillDoc[]>([]);
  const [notifications, setNotifications] = useState<NotificationDoc[]>([]);
  const [menuItems, setMenuItems] = useState<MenuItemDoc[]>([]);

  const [searchQuery, setSearchQuery] = useState('');
  const [soundEnabled, setSoundEnabled] = useState(true);
  const knownOrderIds = useRef<Set<string>>(new Set());
  const initialOrdersLoaded = useRef(false);

  const [selectedTable, setSelectedTable] = useState<DiningTableDoc | null>(null);
  const [transferTargetId, setTransferTargetId] = useState('');
  const [mergeTargetId, setMergeTargetId] = useState('');
  const [rejectModalOrder, setRejectModalOrder] = useState<OrderDoc | null>(null);
  const [rejectReason, setRejectReason] = useState('');

  // Manual order state inside table modal
  const [manualOpen, setManualOpen] = useState(false);
  const [manualCustomerName, setManualCustomerName] = useState('Walk-in Guest');
  const [manualCustomerMobile, setManualCustomerMobile] = useState('9999999999');
  const [manualCart, setManualCart] = useState<OrderItemSummary[]>([]);
  const [manualNote, setManualNote] = useState('');
  const [actionMessage, setActionMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    if (!restaurantId) return;
    knownOrderIds.current.clear();
    initialOrdersLoaded.current = false;

    const tQ = query(collection(db, 'tables'), where('restaurantId', '==', restaurantId));
    const unsubTables = onSnapshot(
      tQ,
      (snap) => {
        const list = snap.docs
          .map((d) => ({ id: d.id, ...d.data() } as DiningTableDoc))
          .sort((a, b) => a.tableNumber.localeCompare(b.tableNumber));
        setTables(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'tables')
    );

    const oQ = query(collection(db, 'orders'), where('restaurantId', '==', restaurantId));
    const unsubOrders = onSnapshot(
      oQ,
      (snap) => {
        const list = snap.docs
          .map((d) => ({ id: d.id, ...d.data() } as OrderDoc))
          .filter((o) => o.environment === environment)
          .sort((a, b) => String(b.orderNumber).localeCompare(String(a.orderNumber)));

        if (initialOrdersLoaded.current) {
          const brandNew = list.find((o) => o.status === 'NEW' && !knownOrderIds.current.has(o.id));
          if (brandNew && soundEnabled) {
            playNotificationChime();
          }
        }
        list.forEach((o) => knownOrderIds.current.add(o.id));
        initialOrdersLoaded.current = true;
        setOrders(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'orders')
    );

    const bQ = query(collection(db, 'bills'), where('restaurantId', '==', restaurantId));
    const unsubBills = onSnapshot(
      bQ,
      (snap) => {
        setBills(
          snap.docs
            .map((d) => ({ id: d.id, ...d.data() } as BillDoc))
            .filter((b) => b.environment === environment)
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'bills')
    );

    const nQ = query(collection(db, 'notifications'), where('restaurantId', '==', restaurantId));
    const unsubNotif = onSnapshot(
      nQ,
      (snap) => {
        const list = snap.docs
          .map((d) => ({ id: d.id, ...d.data() } as NotificationDoc))
          .filter((n) => n.environment === environment && !n.isRead);
        setNotifications(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'notifications')
    );

    const mQ = query(collection(db, 'menuItems'), where('restaurantId', '==', restaurantId));
    const unsubMenu = onSnapshot(
      mQ,
      (snap) => {
        setMenuItems(
          snap.docs
            .map((d) => ({ id: d.id, ...d.data() } as MenuItemDoc))
            .filter((m) => m.status === 'ACTIVE' && m.isAvailable && !m.isSoldOut)
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'menuItems')
    );

    return () => {
      unsubTables();
      unsubOrders();
      unsubBills();
      unsubNotif();
      unsubMenu();
    };
  }, [restaurantId, environment, soundEnabled]);

  const todayStr = formatDateIST(new Date());

  const kpis = useMemo(() => {
    const enabledTables = tables.filter((t) => t.isEnabled);
    const available = enabledTables.filter((t) => t.status === 'AVAILABLE').length;
    const occupied = enabledTables.filter((t) => t.status !== 'AVAILABLE' && t.status !== 'CLOSED').length;
    const newOrders = orders.filter((o) => o.status === 'NEW').length;
    const preparing = orders.filter((o) => o.status === 'PREPARING').length;
    const ready = orders.filter((o) => o.status === 'READY').length;
    const served = orders.filter((o) => o.status === 'SERVED').length;
    const pendingBills = bills.filter((b) => b.status === 'UNPAID' || b.status === 'PARTIALLY_PAID');
    const pendingAmount = pendingBills.reduce((s, b) => s + Number(b.outstandingBalance || 0), 0);
    const completedToday = orders.filter(
      (o) => (o.status === 'PAID' || o.status === 'CLOSED') && formatDateIST(o.createdAt) === todayStr
    ).length;

    return {
      totalTables: enabledTables.length,
      available,
      occupied,
      newOrders,
      preparing,
      ready,
      served,
      paymentPending: enabledTables.filter((t) => t.status === 'PAYMENT_PENDING').length,
      pendingAmount,
      completedToday,
    };
  }, [tables, orders, bills, todayStr]);

  const filteredOrders = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return orders.slice(0, 30);
    return orders.filter(
      (o) =>
        o.orderNumber.toLowerCase().includes(q) ||
        o.tableNumber.toLowerCase().includes(q) ||
        o.customerName.toLowerCase().includes(q) ||
        (o.customerMobile || '').toLowerCase().includes(q)
    );
  }, [orders, searchQuery]);

  const liveSelectedTable = useMemo(() => {
    if (!selectedTable) return null;
    return tables.find((t) => t.id === selectedTable.id) || selectedTable;
  }, [selectedTable, tables]);

  const tablesWithPendingRequests = useMemo(() => {
    return tables.filter((t) => t.serviceRequest && t.serviceRequest !== 'NONE');
  }, [tables]);

  const selectedTableOrders = useMemo(() => {
    if (!liveSelectedTable?.activeSessionId) return [];
    return orders.filter((o) => o.sessionId === liveSelectedTable.activeSessionId);
  }, [orders, liveSelectedTable]);

  const selectedTableBill = useMemo(() => {
    if (!liveSelectedTable?.activeSessionId) return null;
    return bills.find((b) => b.sessionId === liveSelectedTable.activeSessionId) || null;
  }, [bills, liveSelectedTable]);

  async function acknowledgeNotification(notif: NotificationDoc) {
    try {
      const isServiceReq =
        notif.type === 'BILL_REQUEST' || notif.type === 'WAITER_CALL' || notif.type === 'WATER_REQUEST';
      if (isServiceReq && notif.tableId) {
        await resolveTableServiceRequest({
          tableId: notif.tableId,
          requestType: notif.type,
          notificationId: notif.id,
          actor: user,
          actorRole: userRole,
          environment,
        });
      } else {
        await updateDoc(doc(db, 'notifications', notif.id), {
          isRead: true,
          status: 'ACKNOWLEDGED',
          updatedAt: serverTimestamp(),
        });
      }
      setActionMessage({ type: 'success', text: `Resolved alert: ${notif.title}` });
    } catch (err) {
      setActionMessage({ type: 'error', text: err instanceof Error ? err.message : 'Unable to clear alert.' });
    }
  }

  async function handleResolveTableRequest(table: DiningTableDoc) {
    setActionMessage(null);
    try {
      await resolveTableServiceRequest({
        tableId: table.id,
        tableLabel: table.label,
        requestType: table.serviceRequest,
        actor: user,
        actorRole: userRole,
        environment,
      });
      setActionMessage({ type: 'success', text: `Cleared Request: ${table.serviceRequest} on ${table.label}.` });
    } catch (err) {
      setActionMessage({ type: 'error', text: err instanceof Error ? err.message : 'Failed to clear table request.' });
    }
  }

  async function handleResetTable(table: DiningTableDoc, revertToServedOnly = false) {
    setActionMessage(null);
    try {
      await resetStaleTableToAvailable({
        table,
        actor: user,
        actorRole: userRole,
        environment,
        revertToServedOnly,
      });
      if (!revertToServedOnly) {
        setSelectedTable(null);
      }
      setActionMessage({
        type: 'success',
        text: revertToServedOnly
          ? `${table.label} returned to Served status.`
          : `${table.label} reset to Available.`,
      });
    } catch (err) {
      setActionMessage({ type: 'error', text: err instanceof Error ? err.message : 'Unable to reset table.' });
    }
  }

  async function handleOrderAction(order: OrderDoc, nextStatus: OrderStatus, reason?: string) {
    setActionMessage(null);
    try {
      await updateOrderStatus({
        orderId: order.id,
        tableId: order.tableId,
        newStatus: nextStatus,
        rejectionReason: reason,
        actor: user,
        actorRole: userRole,
        environment,
      });
      setActionMessage({ type: 'success', text: `Order ${order.orderNumber} updated to ${nextStatus}.` });
    } catch (err) {
      setActionMessage({ type: 'error', text: err instanceof Error ? err.message : 'Failed to update order.' });
    }
  }

  async function handleCloseTable(table: DiningTableDoc) {
    setActionMessage(null);
    try {
      const bill = bills.find((b) => b.sessionId === table.activeSessionId) || null;
      await closeTableSessionAfterSettlement({
        table,
        bill,
        actor: user,
        actorRole: userRole,
        environment,
      });
      setSelectedTable(null);
      setActionMessage({ type: 'success', text: `${table.label} released to Available.` });
    } catch (err) {
      setActionMessage({ type: 'error', text: err instanceof Error ? err.message : 'Cannot close table.' });
    }
  }

  async function handleTransfer() {
    if (!selectedTable || !transferTargetId) return;
    const target = tables.find((t) => t.id === transferTargetId);
    if (!target) return;
    try {
      await transferTableSession({
        sourceTable: selectedTable,
        targetTable: target,
        actor: user,
        actorRole: userRole,
        environment,
      });
      setSelectedTable(null);
      setTransferTargetId('');
      setActionMessage({ type: 'success', text: `Session moved to ${target.label}.` });
    } catch (err) {
      setActionMessage({ type: 'error', text: err instanceof Error ? err.message : 'Transfer failed.' });
    }
  }

  async function handleMerge() {
    if (!selectedTable || !mergeTargetId) return;
    const target = tables.find((t) => t.id === mergeTargetId);
    if (!target) return;
    try {
      await mergeTableSessions({
        sourceTable: selectedTable,
        targetTable: target,
        actor: user,
        actorRole: userRole,
        environment,
      });
      setSelectedTable(null);
      setMergeTargetId('');
      setActionMessage({ type: 'success', text: `Merged into ${target.label}.` });
    } catch (err) {
      setActionMessage({ type: 'error', text: err instanceof Error ? err.message : 'Merge failed.' });
    }
  }

  async function handlePlaceManualOrder() {
    if (!selectedTable || manualCart.length === 0) return;
    try {
      await placeTableOrder({
        restaurantId,
        branchId,
        user,
        environment,
        table: selectedTable,
        customerName: selectedTable.currentCustomerName || manualCustomerName,
        customerMobile: manualCustomerMobile,
        customerEmail: '',
        whatsappConsent: false,
        items: manualCart,
        specialInstructions: manualNote,
        isManualByStaff: true,
      });
      setManualCart([]);
      setManualNote('');
      setManualOpen(false);
      setActionMessage({ type: 'success', text: `Manual order added to ${selectedTable.label}.` });
    } catch (err) {
      setActionMessage({ type: 'error', text: err instanceof Error ? err.message : 'Failed to place order.' });
    }
  }

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-8">
      {/* Header & Sound Toggle */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-zinc-900">Floor &amp; Live Order Operations</h1>
          <p className="text-sm text-zinc-500">
            Real-time table floor plan, live kitchen status, and session control for {restaurantName || 'this hotel'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => setSoundEnabled(!soundEnabled)}
          className="min-h-[40px] px-4 py-2 bg-white border border-zinc-200 rounded-lg text-xs font-medium text-zinc-800 inline-flex items-center gap-2 hover:bg-zinc-50"
        >
          {soundEnabled ? <Volume2 className="w-4 h-4 text-emerald-700" /> : <VolumeX className="w-4 h-4 text-zinc-400" />}
          <span>{soundEnabled ? 'Order Chime On' : 'Order Chime Muted'}</span>
        </button>
      </div>

      {actionMessage && (
        <div
          className={`px-4 py-3 rounded-xl border text-sm flex items-center justify-between gap-4 ${
            actionMessage.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-800'
          }`}
        >
          <span>{actionMessage.text}</span>
          <button type="button" onClick={() => setActionMessage(null)}>
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* KPI Strip */}
      <section className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        {[
          { label: 'Total Tables', value: kpis.totalTables },
          { label: 'Available', value: kpis.available },
          { label: 'Occupied', value: kpis.occupied },
          { label: 'New Orders', value: kpis.newOrders },
          { label: 'Preparing', value: kpis.preparing },
          { label: 'Ready', value: kpis.ready },
          { label: 'Served', value: kpis.served },
          { label: 'Payment Pending', value: kpis.paymentPending },
          { label: 'Pending Amount', value: formatInr(kpis.pendingAmount), mono: true },
          { label: "Today's Completed", value: kpis.completedToday },
        ].map((kpi) => (
          <div key={kpi.label} className="bg-white border border-zinc-200 rounded-xl p-4">
            <p className="text-xs text-zinc-500">{kpi.label}</p>
            <p className="font-mono text-xl font-bold text-zinc-900 mt-1">{kpi.value}</p>
          </div>
        ))}
      </section>

      {/* Notification Centre */}
      {(notifications.length > 0 || tablesWithPendingRequests.length > 0) && (
        <section className="bg-amber-50/70 border border-amber-200 rounded-xl p-4 space-y-3">
          <div className="flex items-center gap-2 text-xs font-semibold text-amber-900">
            <Bell className="w-4 h-4" />
            <span>
              Active Service &amp; Order Alerts ({notifications.length + tablesWithPendingRequests.length})
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {tablesWithPendingRequests.map((t) => (
              <div key={`req-${t.id}`} className="bg-white border border-red-200 rounded-lg p-3 flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-red-800">
                    {t.label} · Request: {t.serviceRequest}
                  </p>
                  <p className="text-xs text-zinc-600 mt-0.5">
                    {t.currentCustomerName || 'Table session'} · {t.status.replace('_', ' ')}
                  </p>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {t.serviceRequest === 'BILL' && t.activeSessionId && (
                    <button
                      type="button"
                      onClick={() => onOpenBillingForTable(t.id)}
                      className="px-2.5 py-1 text-xs font-medium bg-emerald-800 text-white rounded-md hover:bg-emerald-900"
                    >
                      Bill
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleResolveTableRequest(t)}
                    className="px-2.5 py-1 text-xs font-medium bg-zinc-900 text-white rounded-md hover:bg-zinc-800"
                  >
                    Resolve
                  </button>
                </div>
              </div>
            ))}
            {notifications.slice(0, 6).map((n) => (
              <div key={n.id} className="bg-white border border-amber-200 rounded-lg p-3 flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-zinc-900">{n.title}</p>
                  <p className="text-xs text-zinc-600 mt-0.5">{n.message}</p>
                </div>
                <button
                  type="button"
                  onClick={() => void acknowledgeNotification(n)}
                  className="px-2.5 py-1 text-xs font-medium bg-zinc-900 text-white rounded-md shrink-0 hover:bg-zinc-800"
                >
                  Ack
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Visual Floor Plan */}
      <section>
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <h2 className="font-display text-lg font-semibold text-zinc-900">Visual Table Floor Plan</h2>
          <p className="text-xs text-zinc-500">
            Tables remain occupied until bill settlement and authorized closure
          </p>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {tables.map((table) => {
            const tableBill = table.activeSessionId
              ? bills.find((b) => b.sessionId === table.activeSessionId) || null
              : null;
            const isPaidReadyToClose = Boolean(
              table.status === 'PAYMENT_PENDING' &&
                tableBill &&
                tableBill.status === 'PAID' &&
                Number(tableBill.outstandingBalance || 0) <= 0
            );
            const st = isPaidReadyToClose
              ? {
                  label: 'Paid · Ready to Release',
                  cardClass: 'bg-emerald-50/80 border-emerald-400',
                  badgeClass: 'text-emerald-800',
                }
              : TABLE_STATUS_STYLE[table.status] || TABLE_STATUS_STYLE.AVAILABLE;
            return (
              <button
                key={table.id}
                type="button"
                onClick={() => {
                  setSelectedTable(table);
                  setManualOpen(false);
                }}
                className={`text-left border rounded-xl p-5 transition-colors hover:border-zinc-900 ${st.cardClass} ${
                  !table.isEnabled ? 'opacity-50' : ''
                }`}
              >
                <div className="flex items-center justify-between gap-2 mb-3">
                  <span className="font-display text-lg font-bold text-zinc-900">{table.label}</span>
                  <span className={`text-xs font-semibold uppercase tracking-wide ${st.badgeClass}`}>
                    {st.label}
                  </span>
                </div>

                {table.activeSessionId ? (
                  <div className="space-y-1 text-xs text-zinc-700">
                    <p className="font-medium text-zinc-900 truncate">{table.currentCustomerName || 'Guest'}</p>
                    <p className="font-mono text-zinc-600">
                      {table.currentOrderId || 'Session Active'} · {table.itemCount || 0} items
                    </p>
                    <div className="flex items-center justify-between pt-2 border-t border-black/10 mt-2">
                      <span className="text-zinc-500">
                        {table.sessionStartedAt ? formatTimeIST(table.sessionStartedAt) : 'Active'}
                      </span>
                      <span className="font-mono text-sm font-bold text-zinc-900">
                        {formatInr(table.runningBill || 0)}
                      </span>
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-zinc-500 mt-2">
                    Capacity {table.capacity} guests ·{' '}
                    {table.status === 'PAYMENT_PENDING'
                      ? 'Click to reset stale status'
                      : 'Ready for QR scan'}
                  </p>
                )}

                {table.serviceRequest && table.serviceRequest !== 'NONE' && (
                  <p className="mt-2 text-xs font-semibold text-red-700 flex items-center gap-1">
                    <AlertCircle className="w-3.5 h-3.5" />
                    Request: {table.serviceRequest}
                  </p>
                )}
              </button>
            );
          })}
        </div>
      </section>

      {/* Live Orders Search & Queue */}
      <section className="bg-white border border-zinc-200 rounded-xl p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-5">
          <h2 className="font-display text-lg font-semibold text-zinc-900">Live Orders Ledger</h2>
          <div className="relative w-full sm:w-80">
            <Search className="w-4 h-4 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search Order ID, Table, Name, Mobile..."
              className="w-full pl-9 pr-3.5 py-2 text-sm border border-zinc-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-700"
            />
          </div>
        </div>

        {filteredOrders.length === 0 ? (
          <p className="text-sm text-zinc-500 py-6 text-center">No matching orders found.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-zinc-200 text-xs text-zinc-500">
                  <th className="py-2.5 pr-4 font-medium">Order ID</th>
                  <th className="py-2.5 pr-4 font-medium">Table</th>
                  <th className="py-2.5 pr-4 font-medium">Customer</th>
                  <th className="py-2.5 pr-4 font-medium">Items</th>
                  <th className="py-2.5 pr-4 font-medium text-right">Amount</th>
                  <th className="py-2.5 pr-4 font-medium">Status</th>
                  <th className="py-2.5 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100">
                {filteredOrders.map((ord) => (
                  <tr key={ord.id} className="hover:bg-zinc-50">
                    <td className="py-3 pr-4 font-mono text-xs font-semibold text-zinc-900">
                      {ord.orderNumber}
                      {ord.isAdditionalOrder && (
                        <span className="block text-[11px] text-amber-700 font-sans font-normal">Additional</span>
                      )}
                    </td>
                    <td className="py-3 pr-4 font-medium text-zinc-900">Table {ord.tableNumber}</td>
                    <td className="py-3 pr-4">
                      <p className="text-zinc-900">{ord.customerName}</p>
                      <p className="font-mono text-xs text-zinc-500">{ord.customerMobile || '—'}</p>
                    </td>
                    <td className="py-3 pr-4 text-xs text-zinc-700 max-w-xs">
                      {(ord.itemsSummary || []).map((i) => `${i.quantity}× ${i.name}`).join(', ')}
                      {ord.specialInstructions && (
                        <p className="text-amber-800 mt-0.5">Note: {ord.specialInstructions}</p>
                      )}
                    </td>
                    <td className="py-3 pr-4 font-mono text-right font-medium text-zinc-900">
                      {formatInr(ord.subtotal)}
                    </td>
                    <td className="py-3 pr-4 text-xs font-semibold text-zinc-800">
                      {ord.status.replace('_', ' ')}
                    </td>
                    <td className="py-3 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        {ord.status === 'NEW' && (
                          <>
                            <button
                              type="button"
                              onClick={() => void handleOrderAction(ord, 'ACCEPTED')}
                              className="px-2.5 py-1.5 text-xs font-medium bg-emerald-800 text-white rounded-md hover:bg-emerald-900"
                            >
                              Accept
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setRejectModalOrder(ord);
                                setRejectReason('');
                              }}
                              className="px-2.5 py-1.5 text-xs font-medium border border-red-200 text-red-700 rounded-md hover:bg-red-50"
                            >
                              Reject
                            </button>
                          </>
                        )}
                        {ord.status === 'ACCEPTED' && (
                          <button
                            type="button"
                            onClick={() => void handleOrderAction(ord, 'PREPARING')}
                            className="px-2.5 py-1.5 text-xs font-medium bg-amber-600 text-white rounded-md hover:bg-amber-700"
                          >
                            Prep
                          </button>
                        )}
                        {ord.status === 'READY' && (
                          <button
                            type="button"
                            onClick={() => void handleOrderAction(ord, 'SERVED')}
                            className="px-2.5 py-1.5 text-xs font-medium bg-violet-700 text-white rounded-md hover:bg-violet-800"
                          >
                            Mark Served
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
      </section>

      {/* Reject Order Modal */}
      {rejectModalOrder && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6">
            <h3 className="font-display text-lg font-bold text-zinc-900 mb-2">
              Reject Order {rejectModalOrder.orderNumber}
            </h3>
            <p className="text-xs text-zinc-500 mb-4">Provide a reason for the customer and audit log.</p>
            <input
              type="text"
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="e.g. Dish out of stock for evening service"
              className="w-full px-3.5 py-2.5 text-sm border border-zinc-300 rounded-lg mb-4"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRejectModalOrder(null)}
                className="px-4 py-2 text-xs font-medium text-zinc-600 hover:bg-zinc-100 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  void handleOrderAction(rejectModalOrder, 'CANCELLED', rejectReason || 'Rejected by Manager');
                  setRejectModalOrder(null);
                }}
                className="px-4 py-2 text-xs font-medium bg-red-700 text-white rounded-lg hover:bg-red-800"
              >
                Confirm Rejection
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Table Session Inspector Modal */}
      {liveSelectedTable && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-2xl w-full p-6 max-h-[90vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-4 pb-4 border-b border-zinc-200">
              <div>
                <h3 className="font-display text-xl font-bold text-zinc-900">
                  {liveSelectedTable.label} · {TABLE_STATUS_STYLE[liveSelectedTable.status]?.label}
                </h3>
                <p className="text-xs text-zinc-500 mt-0.5">
                  {liveSelectedTable.activeSessionId
                    ? `Session ${liveSelectedTable.activeSessionId} · ${liveSelectedTable.currentCustomerName}`
                    : 'Table is currently available'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedTable(null)}
                className="p-2 rounded-lg text-zinc-500 hover:bg-zinc-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="py-5 space-y-5">
              {liveSelectedTable.serviceRequest && liveSelectedTable.serviceRequest !== 'NONE' && (
                <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2 text-xs font-semibold text-red-800">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>Pending Guest Request: {liveSelectedTable.serviceRequest}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    {liveSelectedTable.serviceRequest === 'BILL' && liveSelectedTable.activeSessionId && (
                      <button
                        type="button"
                        onClick={() => {
                          const id = liveSelectedTable.id;
                          setSelectedTable(null);
                          onOpenBillingForTable(id);
                        }}
                        className="px-3 py-1.5 text-xs font-semibold bg-emerald-800 text-white rounded-lg hover:bg-emerald-900"
                      >
                        Open Billing
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleResolveTableRequest(liveSelectedTable)}
                      className="px-3 py-1.5 text-xs font-semibold bg-zinc-900 text-white rounded-lg hover:bg-zinc-800"
                    >
                      Mark Request Resolved
                    </button>
                  </div>
                </div>
              )}

              {/* Session Orders */}
              {selectedTableOrders.length > 0 && (
                <div>
                  <h4 className="text-xs font-semibold text-zinc-700 uppercase tracking-wide mb-2">
                    Session Orders ({selectedTableOrders.length})
                  </h4>
                  <div className="space-y-2">
                    {selectedTableOrders.map((o) => (
                      <div key={o.id} className="p-3 rounded-lg border border-zinc-200 flex items-center justify-between gap-3 text-xs">
                        <div>
                          <span className="font-mono font-semibold text-zinc-900">{o.orderNumber}</span>
                          <span className="mx-2 text-zinc-400">·</span>
                          <span className="text-zinc-600">{o.status}</span>
                          <p className="text-zinc-500 mt-0.5">
                            {(o.itemsSummary || []).map((i) => `${i.quantity}× ${i.name}`).join(', ')}
                          </p>
                        </div>
                        <span className="font-mono font-semibold text-zinc-900">{formatInr(o.subtotal)}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Manual Order Addition */}
              <div className="border border-zinc-200 rounded-xl p-4">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-sm font-semibold text-zinc-900">Manual / Walk-in Order</span>
                  <button
                    type="button"
                    onClick={() => setManualOpen(!manualOpen)}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-800 hover:underline"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    {manualOpen ? 'Hide Menu Picker' : 'Add Items Manually'}
                  </button>
                </div>

                {manualOpen && (
                  <div className="mt-4 space-y-3">
                    {!liveSelectedTable.activeSessionId && (
                      <div className="grid grid-cols-2 gap-3">
                        <input
                          type="text"
                          value={manualCustomerName}
                          onChange={(e) => setManualCustomerName(e.target.value)}
                          placeholder="Guest Name"
                          className="px-3 py-2 text-xs border border-zinc-300 rounded-lg"
                        />
                        <input
                          type="tel"
                          value={manualCustomerMobile}
                          onChange={(e) => setManualCustomerMobile(e.target.value)}
                          placeholder="Mobile Number"
                          className="px-3 py-2 text-xs border border-zinc-300 rounded-lg font-mono"
                        />
                      </div>
                    )}
                    <div className="grid grid-cols-2 gap-2 max-h-40 overflow-y-auto">
                      {menuItems.map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() =>
                            setManualCart((prev) => {
                              const idx = prev.findIndex((p) => p.menuItemId === m.id);
                              if (idx >= 0) {
                                const c = [...prev];
                                c[idx] = {
                                  ...c[idx],
                                  quantity: c[idx].quantity + 1,
                                  lineTotal: (c[idx].quantity + 1) * c[idx].unitPrice,
                                };
                                return c;
                              }
                              return [
                                ...prev,
                                {
                                  menuItemId: m.id,
                                  name: m.name,
                                  categoryName: m.categoryName || 'Menu',
                                  quantity: 1,
                                  unitPrice: m.price,
                                  taxRate: m.taxRate ?? (settings?.defaultGstRate || 5),
                                  lineTotal: m.price,
                                },
                              ];
                            })
                          }
                          className="p-2 text-left border border-zinc-200 rounded-lg text-xs hover:bg-zinc-50 flex items-center justify-between gap-2"
                        >
                          <span className="truncate">{m.name}</span>
                          <span className="font-mono shrink-0">{formatInr(m.price)}</span>
                        </button>
                      ))}
                    </div>
                    {manualCart.length > 0 && (
                      <div className="pt-2 border-t border-zinc-100 space-y-2">
                        <p className="text-xs text-zinc-700">
                          Selected: {manualCart.map((i) => `${i.quantity}× ${i.name}`).join(', ')}
                        </p>
                        <input
                          type="text"
                          value={manualNote}
                          onChange={(e) => setManualNote(e.target.value)}
                          placeholder="Special kitchen instructions..."
                          className="w-full px-3 py-2 text-xs border border-zinc-300 rounded-lg"
                        />
                        <button
                          type="button"
                          onClick={() => void handlePlaceManualOrder()}
                          className="px-4 py-2 bg-emerald-800 text-white text-xs font-medium rounded-lg hover:bg-emerald-900"
                        >
                          Submit Manual Order ({formatInr(manualCart.reduce((s, i) => s + i.lineTotal, 0))})
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Transfer & Merge Controls */}
              {liveSelectedTable.activeSessionId && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="p-3.5 border border-zinc-200 rounded-xl space-y-2">
                    <label className="text-xs font-semibold text-zinc-700 flex items-center gap-1.5">
                      <ArrowRightLeft className="w-3.5 h-3.5" />
                      Transfer to Available Table
                    </label>
                    <div className="flex gap-2">
                      <select
                        value={transferTargetId}
                        onChange={(e) => setTransferTargetId(e.target.value)}
                        className="flex-1 px-2.5 py-1.5 text-xs border border-zinc-200 rounded-lg"
                      >
                        <option value="">Select target...</option>
                        {tables
                          .filter((t) => t.status === 'AVAILABLE' && t.id !== liveSelectedTable.id)
                          .map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.label}
                            </option>
                          ))}
                      </select>
                      <button
                        type="button"
                        disabled={!transferTargetId}
                        onClick={() => void handleTransfer()}
                        className="px-3 py-1.5 text-xs bg-zinc-900 text-white rounded-lg disabled:opacity-40"
                      >
                        Move
                      </button>
                    </div>
                  </div>

                  <div className="p-3.5 border border-zinc-200 rounded-xl space-y-2">
                    <label className="text-xs font-semibold text-zinc-700 flex items-center gap-1.5">
                      <GitMerge className="w-3.5 h-3.5" />
                      Merge into Active Table
                    </label>
                    <div className="flex gap-2">
                      <select
                        value={mergeTargetId}
                        onChange={(e) => setMergeTargetId(e.target.value)}
                        className="flex-1 px-2.5 py-1.5 text-xs border border-zinc-200 rounded-lg"
                      >
                        <option value="">Select active table...</option>
                        {tables
                          .filter((t) => t.activeSessionId && t.id !== liveSelectedTable.id)
                          .map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.label} ({t.currentCustomerName})
                            </option>
                          ))}
                      </select>
                      <button
                        type="button"
                        disabled={!mergeTargetId}
                        onClick={() => void handleMerge()}
                        className="px-3 py-1.5 text-xs bg-zinc-900 text-white rounded-lg disabled:opacity-40"
                      >
                        Merge
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* Billing & Authorized Table Closure */}
              {liveSelectedTable.activeSessionId ? (
                <div className="space-y-3 pt-4 border-t border-zinc-200">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <button
                      type="button"
                      onClick={() => {
                        const id = liveSelectedTable.id;
                        setSelectedTable(null);
                        onOpenBillingForTable(id);
                      }}
                      className="min-h-[42px] px-4 py-2 bg-zinc-900 text-white text-xs font-semibold rounded-lg inline-flex items-center gap-2 hover:bg-zinc-800"
                    >
                      <Receipt className="w-4 h-4" />
                      <span>Open Billing &amp; Settlement</span>
                    </button>

                    <button
                      type="button"
                      disabled={!selectedTableBill || selectedTableBill.status !== 'PAID' || selectedTableBill.outstandingBalance > 0}
                      onClick={() => void handleCloseTable(liveSelectedTable)}
                      className="min-h-[42px] px-4 py-2 bg-emerald-800 text-white text-xs font-semibold rounded-lg inline-flex items-center gap-2 hover:bg-emerald-900 disabled:bg-zinc-200 disabled:text-zinc-500"
                    >
                      <Check className="w-4 h-4" />
                      <span>
                        {selectedTableBill?.status === 'PAID'
                          ? 'Close Session & Release Table'
                          : 'Settle Bill Before Closing'}
                      </span>
                    </button>
                  </div>

                  {liveSelectedTable.status === 'PAYMENT_PENDING' &&
                    (!selectedTableBill || selectedTableBill.status !== 'PAID') && (
                      <div className="p-3 rounded-xl bg-amber-50/80 border border-amber-200 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="text-amber-950">
                          {selectedTableOrders.length === 0 && !selectedTableBill
                            ? 'No orders or invoice found for this session in the current mode.'
                            : 'Table is marked Payment Pending.'}
                        </span>
                        <div className="flex items-center gap-2">
                          {selectedTableOrders.length > 0 && (
                            <button
                              type="button"
                              onClick={() => void handleResetTable(liveSelectedTable, true)}
                              className="px-3 py-1.5 bg-white border border-amber-300 text-amber-900 font-semibold rounded-lg hover:bg-amber-100"
                            >
                              Back to Served
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void handleResetTable(liveSelectedTable, false)}
                            className="px-3 py-1.5 bg-red-700 text-white font-semibold rounded-lg hover:bg-red-800"
                          >
                            Force Clear to Available
                          </button>
                        </div>
                      </div>
                    )}
                </div>
              ) : (
                liveSelectedTable.status !== 'AVAILABLE' && (
                  <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 flex flex-wrap items-center justify-between gap-3 pt-4">
                    <span className="text-xs text-amber-950">
                      This table has no active session but is stuck in {TABLE_STATUS_STYLE[liveSelectedTable.status]?.label}.
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleResetTable(liveSelectedTable, false)}
                      className="min-h-[40px] px-4 py-2 bg-emerald-800 text-white text-xs font-semibold rounded-lg hover:bg-emerald-900"
                    >
                      Reset Table to Available
                    </button>
                  </div>
                )
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
