import React, { useEffect, useMemo, useState } from 'react';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { Award, Search, Users } from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase';
import {
  type AppEnvironment,
  type CustomerDoc,
  type LoyaltyTransactionDoc,
  formatDateTimeIST,
  formatInr,
} from '../types';

interface CustomersLoyaltyProps {
  restaurantId: string;
  environment: AppEnvironment;
}

export const CustomersLoyalty: React.FC<CustomersLoyaltyProps> = ({ restaurantId, environment }) => {
  const [customers, setCustomers] = useState<CustomerDoc[]>([]);
  const [loyaltyTx, setLoyaltyTx] = useState<LoyaltyTransactionDoc[]>([]);
  const [search, setSearch] = useState('');
  const [repeatOnly, setRepeatOnly] = useState(false);

  useEffect(() => {
    if (!restaurantId) return;
    const unsubCust = onSnapshot(
      query(collection(db, 'customers'), where('restaurantId', '==', restaurantId)),
      (snap) => {
        setCustomers(snap.docs.map((d) => ({ id: d.id, ...d.data() } as CustomerDoc)));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'customers')
    );

    const unsubTx = onSnapshot(
      query(collection(db, 'loyaltyTransactions'), where('restaurantId', '==', restaurantId)),
      (snap) => {
        setLoyaltyTx(
          snap.docs
            .map((d) => ({ id: d.id, ...d.data() } as LoyaltyTransactionDoc))
            .filter((t) => t.environment === environment)
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'loyaltyTransactions')
    );

    return () => {
      unsubCust();
      unsubTx();
    };
  }, [restaurantId, environment]);

  const filteredCustomers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return customers.filter((c) => {
      if (repeatOnly && c.totalVisits < 2) return false;
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        c.mobile.toLowerCase().includes(q) ||
        (c.email || '').toLowerCase().includes(q)
      );
    });
  }, [customers, search, repeatOnly]);

  const repeatCount = useMemo(() => customers.filter((c) => c.totalVisits >= 2).length, [customers]);
  const totalPoints = useMemo(() => customers.reduce((s, c) => s + Number(c.currentPoints || 0), 0), [customers]);

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-zinc-900">Customer Database &amp; Loyalty</h1>
          <p className="text-sm text-zinc-500">
            Verified guest directory, repeat visitor insights, WhatsApp consent, and loyalty point ledger
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-white border border-zinc-200 rounded-xl p-5">
          <p className="text-xs text-zinc-500 flex items-center gap-1.5">
            <Users className="w-3.5 h-3.5" />
            Total Registered Guests
          </p>
          <p className="font-mono text-2xl font-bold text-zinc-900 mt-1">{customers.length}</p>
        </div>
        <div className="bg-white border border-zinc-200 rounded-xl p-5">
          <p className="text-xs text-zinc-500">Repeat Guests (2+ Visits)</p>
          <p className="font-mono text-2xl font-bold text-emerald-800 mt-1">{repeatCount}</p>
        </div>
        <div className="bg-white border border-zinc-200 rounded-xl p-5">
          <p className="text-xs text-zinc-500 flex items-center gap-1.5">
            <Award className="w-3.5 h-3.5 text-amber-600" />
            Outstanding Loyalty Points
          </p>
          <p className="font-mono text-2xl font-bold text-zinc-900 mt-1">{totalPoints}</p>
        </div>
      </div>

      <div className="bg-white border border-zinc-200 rounded-xl p-6">
        <div className="flex flex-wrap items-center justify-between gap-4 mb-5">
          <div className="relative w-full sm:w-80">
            <Search className="w-4 h-4 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name, mobile, or email..."
              className="w-full pl-9 pr-3.5 py-2 text-sm border border-zinc-200 rounded-lg"
            />
          </div>

          <button
            type="button"
            onClick={() => setRepeatOnly(!repeatOnly)}
            className={`min-h-[38px] px-4 py-2 rounded-lg text-xs font-medium border ${
              repeatOnly ? 'bg-zinc-900 text-white border-zinc-900' : 'bg-white text-zinc-700 border-zinc-200'
            }`}
          >
            {repeatOnly ? 'Showing Repeat Customers' : 'Filter Repeat Customers'}
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-zinc-200 text-zinc-500">
                <th className="py-2 pr-3">Customer</th>
                <th className="py-2 pr-3">Mobile</th>
                <th className="py-2 pr-3">WhatsApp Consent</th>
                <th className="py-2 pr-3 text-right">Visits</th>
                <th className="py-2 pr-3 text-right">Total Spend</th>
                <th className="py-2 pr-3 text-right">Loyalty Points</th>
                <th className="py-2 text-right">Last Visit</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {filteredCustomers.map((c) => (
                <tr key={c.id}>
                  <td className="py-3 pr-3">
                    <p className="font-medium text-zinc-900">{c.name}</p>
                    <p className="text-zinc-500">{c.email || '—'}</p>
                  </td>
                  <td className="py-3 pr-3 font-mono text-zinc-800">{c.mobile}</td>
                  <td className="py-3 pr-3">{c.whatsappConsent ? 'Opted In' : 'Opted Out'}</td>
                  <td className="py-3 pr-3 text-right font-mono">{c.totalVisits}</td>
                  <td className="py-3 pr-3 text-right font-mono font-semibold">{formatInr(c.totalSpend)}</td>
                  <td className="py-3 pr-3 text-right font-mono font-semibold text-emerald-800">{c.currentPoints} pts</td>
                  <td className="py-3 text-right font-mono text-zinc-500">
                    {c.lastVisitAt ? formatDateTimeIST(c.lastVisitAt) : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="bg-white border border-zinc-200 rounded-xl p-6">
        <h2 className="font-display text-base font-semibold text-zinc-900 mb-4">
          Loyalty Points Ledger ({loyaltyTx.length})
        </h2>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-zinc-200 text-zinc-500">
                <th className="py-2 pr-3">Date (IST)</th>
                <th className="py-2 pr-3">Type</th>
                <th className="py-2 pr-3 text-right">Points</th>
                <th className="py-2 pr-3 text-right">Value</th>
                <th className="py-2">Note</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {loyaltyTx.slice(0, 30).map((tx) => (
                <tr key={tx.id}>
                  <td className="py-2.5 pr-3 font-mono text-zinc-500">{formatDateTimeIST(tx.createdAt)}</td>
                  <td className="py-2.5 pr-3 font-semibold text-zinc-900">{tx.type}</td>
                  <td className={`py-2.5 pr-3 text-right font-mono font-semibold ${tx.points >= 0 ? 'text-emerald-700' : 'text-red-700'}`}>
                    {tx.points >= 0 ? `+${tx.points}` : tx.points}
                  </td>
                  <td className="py-2.5 pr-3 text-right font-mono">{formatInr(tx.rupeeValue || 0)}</td>
                  <td className="py-2.5 text-zinc-600">{tx.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
