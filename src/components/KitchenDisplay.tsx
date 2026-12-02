import React, { useEffect, useMemo, useState } from 'react';
import { collection, doc, onSnapshot, query, serverTimestamp, updateDoc, where } from 'firebase/firestore';
import { Check, ChefHat, Clock, Flame } from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase';
import {
  type AppEnvironment,
  type KitchenTicketDoc,
  type KitchenTicketStatus,
  type MenuItemDoc,
  formatTimeIST,
} from '../types';
import { updateKitchenTicketStatus } from '../services/posService';

interface KitchenDisplayProps {
  restaurantId: string;
  environment: AppEnvironment;
}

const STATUS_STYLE: Record<KitchenTicketStatus, { label: string; border: string; headerBg: string; badge: string }> = {
  NEW: {
    label: 'New Order',
    border: 'border-sky-300',
    headerBg: 'bg-sky-50 text-sky-900',
    badge: 'text-sky-800',
  },
  PREPARING: {
    label: 'Preparing',
    border: 'border-amber-300',
    headerBg: 'bg-amber-50 text-amber-900',
    badge: 'text-amber-800',
  },
  READY: {
    label: 'Ready to Serve',
    border: 'border-purple-300',
    headerBg: 'bg-purple-50 text-purple-900',
    badge: 'text-purple-800',
  },
  COMPLETED: {
    label: 'Served / Completed',
    border: 'border-zinc-200',
    headerBg: 'bg-zinc-50 text-zinc-700',
    badge: 'text-zinc-600',
  },
  CANCELLED: {
    label: 'Cancelled',
    border: 'border-red-200',
    headerBg: 'bg-red-50 text-red-800',
    badge: 'text-red-700',
  },
};

export const KitchenDisplay: React.FC<KitchenDisplayProps> = ({ restaurantId, environment }) => {
  const [tickets, setTickets] = useState<KitchenTicketDoc[]>([]);
  const [menuItems, setMenuItems] = useState<MenuItemDoc[]>([]);
  const [filter, setFilter] = useState<'ACTIVE' | 'NEW' | 'PREPARING' | 'READY' | 'COMPLETED'>('ACTIVE');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [showSoldOutDrawer, setShowSoldOutDrawer] = useState(false);

  useEffect(() => {
    if (!restaurantId) return;
    const q = query(
      collection(db, 'kitchenTickets'),
      where('restaurantId', '==', restaurantId)
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        const list = snap.docs
          .map((d) => ({ id: d.id, ...d.data() } as KitchenTicketDoc))
          .filter((t) => t.environment === environment)
          .sort((a, b) => String(b.orderNumber).localeCompare(String(a.orderNumber)));
        setTickets(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'kitchenTickets')
    );

    const menuQ = query(
      collection(db, 'menuItems'),
      where('restaurantId', '==', restaurantId)
    );
    const unsubMenu = onSnapshot(
      menuQ,
      (snap) => {
        setMenuItems(snap.docs.map((d) => ({ id: d.id, ...d.data() } as MenuItemDoc)));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'menuItems')
    );

    return () => {
      unsub();
      unsubMenu();
    };
  }, [restaurantId, environment]);

  const filteredTickets = useMemo(() => {
    if (filter === 'ACTIVE') {
      return tickets.filter((t) => t.status === 'NEW' || t.status === 'PREPARING' || t.status === 'READY');
    }
    return tickets.filter((t) => t.status === filter);
  }, [tickets, filter]);

  const counts = useMemo(
    () => ({
      newCount: tickets.filter((t) => t.status === 'NEW').length,
      prepCount: tickets.filter((t) => t.status === 'PREPARING').length,
      readyCount: tickets.filter((t) => t.status === 'READY').length,
      completedCount: tickets.filter((t) => t.status === 'COMPLETED').length,
    }),
    [tickets]
  );

  async function handleAdvanceTicket(ticket: KitchenTicketDoc, nextStatus: KitchenTicketStatus) {
    setBusyId(ticket.id);
    try {
      await updateKitchenTicketStatus({
        ticketId: ticket.id,
        orderId: ticket.orderId,
        tableId: ticket.tableId,
        newStatus: nextStatus,
      });
    } finally {
      setBusyId(null);
    }
  }

  async function toggleItemSoldOut(item: MenuItemDoc) {
    await updateDoc(doc(db, 'menuItems', item.id), {
      isSoldOut: !item.isSoldOut,
      updatedAt: serverTimestamp(),
    });
  }

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6">
      <div className="flex flex-wrap items-center justify-between gap-4 mb-6">
        <div>
          <h1 className="font-display text-2xl font-bold text-zinc-900">Kitchen Display System</h1>
          <p className="text-sm text-zinc-500">
            Live kitchen ticket queue · {counts.newCount} New · {counts.prepCount} Preparing · {counts.readyCount} Ready
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="inline-flex items-center gap-1 p-1 bg-zinc-100 rounded-lg">
            {(['ACTIVE', 'NEW', 'PREPARING', 'READY', 'COMPLETED'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setFilter(tab)}
                className={`px-3.5 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  filter === tab ? 'bg-white text-zinc-900 shadow-sm' : 'text-zinc-600 hover:text-zinc-900'
                }`}
              >
                {tab === 'ACTIVE'
                  ? `Active (${counts.newCount + counts.prepCount + counts.readyCount})`
                  : tab === 'NEW'
                    ? `New (${counts.newCount})`
                    : tab === 'PREPARING'
                      ? `Preparing (${counts.prepCount})`
                      : tab === 'READY'
                        ? `Ready (${counts.readyCount})`
                        : `Completed (${counts.completedCount})`}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setShowSoldOutDrawer(!showSoldOutDrawer)}
            className="min-h-[40px] px-4 py-2 bg-white border border-zinc-200 rounded-lg text-xs font-medium text-zinc-800 hover:bg-zinc-50 whitespace-nowrap shrink-0"
          >
            {showSoldOutDrawer ? 'Hide Stock Controls' : '86 / Sold-Out Controls'}
          </button>
        </div>
      </div>

      {showSoldOutDrawer && (
        <div className="bg-white border border-zinc-200 rounded-xl p-5 mb-6">
          <h2 className="font-display text-sm font-semibold text-zinc-900 mb-3">
            Quick Dish Availability (Kitchen 86 List)
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 max-h-64 overflow-y-auto">
            {menuItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => void toggleItemSoldOut(item)}
                className={`p-3 rounded-lg border text-left flex items-center justify-between gap-2 text-xs transition-colors ${
                  item.isSoldOut
                    ? 'bg-red-50 border-red-200 text-red-800'
                    : 'bg-zinc-50 border-zinc-200 text-zinc-800 hover:bg-zinc-100'
                }`}
              >
                <span className="font-medium truncate">{item.name}</span>
                <span className="font-mono shrink-0">{item.isSoldOut ? 'SOLD OUT' : 'IN STOCK'}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {filteredTickets.length === 0 ? (
        <div className="bg-white border border-zinc-200 rounded-2xl p-12 text-center">
          <ChefHat className="w-10 h-10 text-zinc-300 mx-auto mb-3" />
          <h3 className="font-display text-base font-semibold text-zinc-900">Kitchen Queue Clear</h3>
          <p className="text-sm text-zinc-500 mt-1">
            No {filter.toLowerCase()} tickets right now. New customer orders will appear here automatically.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {filteredTickets.map((ticket) => {
            const style = STATUS_STYLE[ticket.status];
            return (
              <div
                key={ticket.id}
                className={`bg-white border ${style.border} rounded-xl overflow-hidden flex flex-col justify-between`}
              >
                <div>
                  <div className={`px-5 py-3.5 ${style.headerBg} flex items-center justify-between gap-3`}>
                    <div>
                      <p className="font-display text-lg font-bold">Table {ticket.tableNumber}</p>
                      <p className="font-mono text-xs opacity-80">{ticket.orderNumber}</p>
                    </div>
                    <div className="text-right">
                      <span className={`text-xs font-semibold uppercase tracking-wide ${style.badge}`}>
                        {style.label}
                      </span>
                      <p className="font-mono text-xs opacity-75 flex items-center justify-end gap-1 mt-0.5">
                        <Clock className="w-3 h-3" />
                        {formatTimeIST(ticket.createdAt)}
                      </p>
                    </div>
                  </div>

                  <div className="p-5">
                    <ul className="space-y-2.5">
                      {ticket.items.map((item, idx) => (
                        <li key={idx} className="flex items-start justify-between gap-3 text-sm">
                          <div>
                            <span className="font-mono font-bold text-zinc-900 mr-2">{item.quantity}×</span>
                            <span className="font-medium text-zinc-900">{item.name}</span>
                            {item.variantName && (
                              <p className="text-xs text-zinc-500 ml-6">{item.variantName}</p>
                            )}
                            {item.specialNote && (
                              <p className="text-xs text-amber-800 ml-6 mt-0.5">Note: {item.specialNote}</p>
                            )}
                          </div>
                        </li>
                      ))}
                    </ul>

                    {ticket.specialInstructions && (
                      <div className="mt-4 p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900">
                        Kitchen Note: {ticket.specialInstructions}
                      </div>
                    )}
                  </div>
                </div>

                <div className="px-5 pb-5 pt-2 flex items-center gap-2">
                  {ticket.status === 'NEW' && (
                    <button
                      type="button"
                      disabled={busyId === ticket.id}
                      onClick={() => void handleAdvanceTicket(ticket, 'PREPARING')}
                      className="w-full min-h-[44px] py-2.5 bg-amber-600 text-white text-sm font-semibold rounded-lg hover:bg-amber-700 transition-colors flex items-center justify-center gap-2 disabled:opacity-50"
                    >
                      <Flame className="w-4 h-4" />
                      <span>Start Preparing</span>
                    </button>
                  )}
                  {ticket.status === 'PREPARING' && (
                    <button
                      type="button"
                      disabled={busyId === ticket.id}
                      onClick={() => void handleAdvanceTicket(ticket, 'READY')}
                      className="w-full min-h-[44px] py-2.5 bg-purple-700 text-white text-sm font-semibold rounded-lg hover:bg-purple-800 transition-colors flex items-center justify-center gap-2 disabled:opacity-50"
                    >
                      <Check className="w-4 h-4" />
                      <span>Mark Ready</span>
                    </button>
                  )}
                  {ticket.status === 'READY' && (
                    <button
                      type="button"
                      disabled={busyId === ticket.id}
                      onClick={() => void handleAdvanceTicket(ticket, 'COMPLETED')}
                      className="w-full min-h-[44px] py-2.5 bg-zinc-900 text-white text-sm font-medium rounded-lg hover:bg-zinc-800 transition-colors disabled:opacity-50"
                    >
                      Mark Picked Up
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
