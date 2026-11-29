import React, { useEffect, useState } from 'react';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { Activity, Lock, Server } from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase';
import {
  type AppEnvironment,
  type AuditLogDoc,
  type RestaurantDoc,
  formatDateTimeIST,
  RESTAURANT_ID,
} from '../types';

interface SuperAdminConsoleProps {
  environment: AppEnvironment;
  restaurant: RestaurantDoc | null;
}

export const SuperAdminConsole: React.FC<SuperAdminConsoleProps> = ({ environment, restaurant }) => {
  const [health, setHealth] = useState<{
    status: string;
    timestamp: string;
    timezone: string;
    firebaseProjectId: string | null;
    razorpay: { configured: boolean; mode: string };
    whatsapp: { configured: boolean };
    geminiConfigured: boolean;
  } | null>(null);
  const [auditLogs, setAuditLogs] = useState<AuditLogDoc[]>([]);

  useEffect(() => {
    void fetch('/api/health')
      .then((r) => r.json())
      .then(setHealth)
      .catch(() => {});

    const unsub = onSnapshot(
      query(collection(db, 'auditLogs'), where('restaurantId', '==', RESTAURANT_ID)),
      (snap) => {
        const list = snap.docs
          .map((d) => ({ id: d.id, ...d.data() } as AuditLogDoc))
          .filter((l) => l.environment === environment)
          .slice(0, 50);
        setAuditLogs(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'auditLogs')
    );

    return () => unsub();
  }, [environment]);

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold text-zinc-900">BSS Super Admin Console</h1>
        <p className="text-sm text-zinc-500">
          Technical health, restaurant configuration status, and immutable system audit trail
        </p>
      </div>

      {/* Privacy Isolation Guard Notice */}
      <div className="bg-zinc-900 text-white rounded-xl p-5 flex items-start gap-3">
        <Lock className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
        <div className="text-xs leading-relaxed">
          <p className="font-semibold text-sm">Data Isolation Policy Enforced</p>
          <p className="text-zinc-300 mt-1">
            BSS Super Admin accounts cannot read restaurant customer PII or financial invoices unless the Restaurant Owner explicitly enables{' '}
            <span className="font-mono text-white">supportAccessGranted</span> in Administration. Current Support Access:{' '}
            <strong className="text-amber-300">
              {restaurant?.supportAccessGranted ? 'AUTHORIZED' : 'RESTRICTED'}
            </strong>
          </p>
        </div>
      </div>

      {/* System Health Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="bg-white border border-zinc-200 rounded-xl p-5">
          <p className="text-xs text-zinc-500 flex items-center gap-1.5">
            <Activity className="w-3.5 h-3.5 text-emerald-700" />
            Application Server Health
          </p>
          <p className="font-display text-lg font-bold text-zinc-900 mt-1">
            {health?.status === 'healthy' ? 'Operational' : 'Checking...'}
          </p>
          <p className="font-mono text-xs text-zinc-500 mt-1">
            Project: {health?.firebaseProjectId || '—'} · TZ: {health?.timezone || 'Asia/Kolkata'}
          </p>
        </div>

        <div className="bg-white border border-zinc-200 rounded-xl p-5">
          <p className="text-xs text-zinc-500 flex items-center gap-1.5">
            <Server className="w-3.5 h-3.5 text-sky-700" />
            Gateway Integrations
          </p>
          <p className="text-xs text-zinc-800 mt-2">
            Razorpay: <strong>{health?.razorpay.configured ? health.razorpay.mode : 'Sandbox Test'}</strong>
          </p>
          <p className="text-xs text-zinc-800 mt-1">
            WhatsApp Cloud API: <strong>{health?.whatsapp.configured ? 'Connected' : 'Simulated Test'}</strong>
          </p>
        </div>

        <div className="bg-white border border-zinc-200 rounded-xl p-5">
          <p className="text-xs text-zinc-500">Restaurant Tenant</p>
          <p className="font-display text-lg font-bold text-zinc-900 mt-1">
            {restaurant?.name || 'Meera Veg'}
          </p>
          <p className="font-mono text-xs text-zinc-500 mt-1">
            Mode: {restaurant?.environment || environment} · Currency: INR
          </p>
        </div>
      </div>

      {/* Audit Logs */}
      <div className="bg-white border border-zinc-200 rounded-xl p-6">
        <h2 className="font-display text-base font-semibold text-zinc-900 mb-4">
          System &amp; Operations Audit Trail ({auditLogs.length})
        </h2>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-zinc-200 text-zinc-500">
                <th className="py-2 pr-3">Time (IST)</th>
                <th className="py-2 pr-3">Actor</th>
                <th className="py-2 pr-3">Action</th>
                <th className="py-2">Summary</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {auditLogs.map((log) => (
                <tr key={log.id}>
                  <td className="py-2.5 pr-3 font-mono text-zinc-500 whitespace-nowrap">
                    {formatDateTimeIST(log.createdAt)}
                  </td>
                  <td className="py-2.5 pr-3">
                    <span className="text-zinc-900">{log.actorEmail || log.actorUid}</span>
                    <span className="ml-1.5 font-mono text-[11px] text-zinc-500">({log.actorRole})</span>
                  </td>
                  <td className="py-2.5 pr-3 font-mono font-semibold text-zinc-800">{log.action}</td>
                  <td className="py-2.5 text-zinc-600">{log.summary}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
