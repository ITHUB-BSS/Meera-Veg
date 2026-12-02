import React, { useEffect, useMemo, useState } from 'react';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Download, FileSpreadsheet } from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase';
import {
  type AppEnvironment,
  type BillDoc,
  type CustomerDoc,
  type DiningTableDoc,
  type OrderDoc,
  type PaymentDoc,
  type RefundDoc,
  formatDateIST,
  formatDateTimeIST,
  formatInr,
  toDateObj,
} from '../types';
import { exportReportToExcelCsv, exportReportToPdf } from '../utils/exportUtils';

interface OwnerAnalyticsProps {
  restaurantId: string;
  restaurantName?: string;
  branchLabel?: string;
  environment: AppEnvironment;
}

type ReportKey =
  | 'DAILY_SALES'
  | 'MONTHLY_SALES'
  | 'ITEM_SALES'
  | 'CATEGORY_SALES'
  | 'CASHIER_COLLECTIONS'
  | 'PAYMENT_RECONCILIATION'
  | 'UPI_HISTORY'
  | 'REFUNDS'
  | 'DISCOUNTS'
  | 'CUSTOMER_LOYALTY'
  | 'TABLE_UTILIZATION';

const REPORT_LABELS: Record<ReportKey, string> = {
  DAILY_SALES: 'Daily Sales Report',
  MONTHLY_SALES: 'Monthly Sales Report',
  ITEM_SALES: 'Item-wise Sales Report',
  CATEGORY_SALES: 'Category-wise Sales Report',
  CASHIER_COLLECTIONS: 'Cashier-wise Collections',
  PAYMENT_RECONCILIATION: 'Payment Reconciliation',
  UPI_HISTORY: 'UPI Verification History',
  REFUNDS: 'Refund Report',
  DISCOUNTS: 'Discount Report',
  CUSTOMER_LOYALTY: 'Customer Loyalty Report',
  TABLE_UTILIZATION: 'Table Utilization Report',
};

const CHART_COLORS = ['#15803d', '#b45309', '#0369a1', '#6d28d9', '#dc2626', '#52525b'];

export const OwnerAnalytics: React.FC<OwnerAnalyticsProps> = ({
  restaurantId,
  restaurantName,
  branchLabel,
  environment,
}) => {
  const [bills, setBills] = useState<BillDoc[]>([]);
  const [payments, setPayments] = useState<PaymentDoc[]>([]);
  const [orders, setOrders] = useState<OrderDoc[]>([]);
  const [tables, setTables] = useState<DiningTableDoc[]>([]);
  const [customers, setCustomers] = useState<CustomerDoc[]>([]);
  const [refunds, setRefunds] = useState<RefundDoc[]>([]);

  const [salesGranularity, setSalesGranularity] = useState<'DAILY' | 'WEEKLY' | 'MONTHLY' | 'HOURLY'>('DAILY');
  const [selectedReport, setSelectedReport] = useState<ReportKey>('DAILY_SALES');

  useEffect(() => {
    if (!restaurantId) return;
    const unsubBills = onSnapshot(
      query(collection(db, 'bills'), where('restaurantId', '==', restaurantId)),
      (snap) => {
        setBills(
          snap.docs
            .map((d) => ({ id: d.id, ...d.data() } as BillDoc))
            .filter((b) => b.environment === environment && b.status !== 'CANCELLED')
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'bills')
    );

    const unsubPay = onSnapshot(
      query(collection(db, 'payments'), where('restaurantId', '==', restaurantId)),
      (snap) => {
        setPayments(
          snap.docs
            .map((d) => ({ id: d.id, ...d.data() } as PaymentDoc))
            .filter((p) => p.environment === environment)
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'payments')
    );

    const unsubOrders = onSnapshot(
      query(collection(db, 'orders'), where('restaurantId', '==', restaurantId)),
      (snap) => {
        setOrders(
          snap.docs
            .map((d) => ({ id: d.id, ...d.data() } as OrderDoc))
            .filter((o) => o.environment === environment && o.status !== 'CANCELLED')
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'orders')
    );

    const unsubTables = onSnapshot(
      query(collection(db, 'tables'), where('restaurantId', '==', restaurantId)),
      (snap) => {
        setTables(snap.docs.map((d) => ({ id: d.id, ...d.data() } as DiningTableDoc)));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'tables')
    );

    const unsubCust = onSnapshot(
      query(collection(db, 'customers'), where('restaurantId', '==', restaurantId)),
      (snap) => {
        setCustomers(snap.docs.map((d) => ({ id: d.id, ...d.data() } as CustomerDoc)));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'customers')
    );

    const unsubRefunds = onSnapshot(
      query(collection(db, 'refunds'), where('restaurantId', '==', restaurantId)),
      (snap) => {
        setRefunds(
          snap.docs
            .map((d) => ({ id: d.id, ...d.data() } as RefundDoc))
            .filter((r) => r.environment === environment)
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'refunds')
    );

    return () => {
      unsubBills();
      unsubPay();
      unsubOrders();
      unsubTables();
      unsubCust();
      unsubRefunds();
    };
  }, [restaurantId, environment]);

  const todayStr = formatDateIST(new Date());

  const kpis = useMemo(() => {
    const todayBills = bills.filter((b) => formatDateIST(b.createdAt) === todayStr);
    const verifiedPayments = payments.filter((p) => p.status === 'VERIFIED');
    const todayVerified = verifiedPayments.filter((p) => formatDateIST(p.createdAt) === todayStr);

    const todaysSales = todayBills.reduce((s, b) => s + Number(b.totalPayable || 0), 0);
    const todaysCollections = todayVerified.reduce((s, p) => s + Number(p.amount || 0), 0);
    const totalOrders = orders.length;
    const avgOrderValue = totalOrders > 0 ? orders.reduce((s, o) => s + Number(o.subtotal || 0), 0) / totalOrders : 0;

    const enabledTables = tables.filter((t) => t.isEnabled);
    const occupiedTables = enabledTables.filter((t) => t.status !== 'AVAILABLE' && t.status !== 'CLOSED').length;
    const availableTables = enabledTables.filter((t) => t.status === 'AVAILABLE').length;

    const cashCollection = verifiedPayments.filter((p) => p.method === 'CASH').reduce((s, p) => s + p.amount, 0);
    const razorpayCollection = verifiedPayments.filter((p) => p.method === 'RAZORPAY').reduce((s, p) => s + p.amount, 0);
    const upiCollection = verifiedPayments.filter((p) => p.method === 'DIRECT_UPI').reduce((s, p) => s + p.amount, 0);

    const totalDiscounts = bills.reduce((s, b) => s + Number(b.discountAmount || 0), 0);
    const totalRefunds = refunds.reduce((s, r) => s + Number(r.amount || 0), 0);
    const gstCollection = bills.reduce((s, b) => s + Number(b.gstAmount || 0), 0);
    const loyaltyRedemption = bills.reduce((s, b) => s + Number(b.loyaltyDiscountAmount || 0), 0);
    const outstandingAmount = bills.reduce((s, b) => s + Number(b.outstandingBalance || 0), 0);

    return {
      todaysSales,
      todaysCollections,
      totalOrders,
      avgOrderValue,
      occupiedTables,
      availableTables,
      cashCollection,
      razorpayCollection,
      upiCollection,
      totalDiscounts,
      totalRefunds,
      gstCollection,
      loyaltyRedemption,
      outstandingAmount,
    };
  }, [bills, payments, orders, tables, refunds, todayStr]);

  const salesSeries = useMemo(() => {
    const map = new Map<string, number>();
    for (const b of bills) {
      const d = toDateObj(b.createdAt);
      let key = formatDateIST(d);
      if (salesGranularity === 'MONTHLY') {
        key = key.slice(3); // MM-YYYY
      } else if (salesGranularity === 'WEEKLY') {
        const weekNum = Math.ceil(d.getDate() / 7);
        key = `Wk${weekNum} ${formatDateIST(d).slice(3)}`;
      } else if (salesGranularity === 'HOURLY') {
        const hr = new Intl.DateTimeFormat('en-IN', {
          timeZone: 'Asia/Kolkata',
          hour: '2-digit',
          hour12: true,
        }).format(d);
        key = hr;
      }
      map.set(key, (map.get(key) || 0) + Number(b.totalPayable || 0));
    }
    return Array.from(map.entries()).map(([label, sales]) => ({ label, sales: Number(sales.toFixed(2)) }));
  }, [bills, salesGranularity]);

  const categorySalesData = useMemo(() => {
    const map = new Map<string, number>();
    for (const o of orders) {
      for (const it of o.itemsSummary || []) {
        const cat = it.categoryName || 'Menu';
        map.set(cat, (map.get(cat) || 0) + Number(it.lineTotal || 0));
      }
    }
    return Array.from(map.entries())
      .map(([name, value]) => ({ name, value: Number(value.toFixed(2)) }))
      .sort((a, b) => b.value - a.value);
  }, [orders]);

  const bestSellingItems = useMemo(() => {
    const map = new Map<string, { name: string; qty: number; revenue: number }>();
    for (const o of orders) {
      for (const it of o.itemsSummary || []) {
        const prev = map.get(it.name) || { name: it.name, qty: 0, revenue: 0 };
        prev.qty += it.quantity;
        prev.revenue += it.lineTotal;
        map.set(it.name, prev);
      }
    }
    return Array.from(map.values())
      .sort((a, b) => b.revenue - a.revenue)
      .slice(0, 8);
  }, [orders]);

  const paymentMethodData = useMemo(
    () => [
      { name: 'Cash', value: Number(kpis.cashCollection.toFixed(2)) },
      { name: 'Razorpay', value: Number(kpis.razorpayCollection.toFixed(2)) },
      { name: 'Direct UPI', value: Number(kpis.upiCollection.toFixed(2)) },
    ],
    [kpis]
  );

  const reportTable = useMemo((): { headers: string[]; rows: Array<Array<string | number>> } => {
    switch (selectedReport) {
      case 'DAILY_SALES': {
        const map = new Map<string, { count: number; sales: number; gst: number; paid: number }>();
        bills.forEach((b) => {
          const d = formatDateIST(b.createdAt);
          const cur = map.get(d) || { count: 0, sales: 0, gst: 0, paid: 0 };
          cur.count += 1;
          cur.sales += b.totalPayable;
          cur.gst += b.gstAmount;
          cur.paid += b.verifiedPaidAmount;
          map.set(d, cur);
        });
        return {
          headers: ['Date (IST)', 'Invoices', 'Gross Sales (INR)', 'GST (INR)', 'Verified Paid (INR)'],
          rows: Array.from(map.entries()).map(([d, v]) => [
            d,
            v.count,
            v.sales.toFixed(2),
            v.gst.toFixed(2),
            v.paid.toFixed(2),
          ]),
        };
      }
      case 'MONTHLY_SALES': {
        const map = new Map<string, { count: number; sales: number; gst: number }>();
        bills.forEach((b) => {
          const m = formatDateIST(b.createdAt).slice(3);
          const cur = map.get(m) || { count: 0, sales: 0, gst: 0 };
          cur.count += 1;
          cur.sales += b.totalPayable;
          cur.gst += b.gstAmount;
          map.set(m, cur);
        });
        return {
          headers: ['Month', 'Invoices', 'Total Sales (INR)', 'GST Collected (INR)'],
          rows: Array.from(map.entries()).map(([m, v]) => [m, v.count, v.sales.toFixed(2), v.gst.toFixed(2)]),
        };
      }
      case 'ITEM_SALES':
        return {
          headers: ['Dish Name', 'Qty Sold', 'Revenue (INR)'],
          rows: bestSellingItems.map((i) => [i.name, i.qty, i.revenue.toFixed(2)]),
        };
      case 'CATEGORY_SALES':
        return {
          headers: ['Category', 'Revenue (INR)'],
          rows: categorySalesData.map((c) => [c.name, c.value.toFixed(2)]),
        };
      case 'CASHIER_COLLECTIONS': {
        const map = new Map<string, { cash: number; upi: number; rzp: number; total: number }>();
        payments
          .filter((p) => p.status === 'VERIFIED')
          .forEach((p) => {
            const name = p.cashierName || p.cashierUid || 'Cashier';
            const cur = map.get(name) || { cash: 0, upi: 0, rzp: 0, total: 0 };
            if (p.method === 'CASH') cur.cash += p.amount;
            if (p.method === 'DIRECT_UPI') cur.upi += p.amount;
            if (p.method === 'RAZORPAY') cur.rzp += p.amount;
            cur.total += p.amount;
            map.set(name, cur);
          });
        return {
          headers: ['Cashier', 'Cash (INR)', 'Direct UPI (INR)', 'Razorpay (INR)', 'Total Verified (INR)'],
          rows: Array.from(map.entries()).map(([n, v]) => [
            n,
            v.cash.toFixed(2),
            v.upi.toFixed(2),
            v.rzp.toFixed(2),
            v.total.toFixed(2),
          ]),
        };
      }
      case 'PAYMENT_RECONCILIATION':
        return {
          headers: ['Invoice', 'Customer', 'Total (INR)', 'Verified Paid (INR)', 'Outstanding (INR)', 'Status'],
          rows: bills.map((b) => [
            b.invoiceNumber,
            b.customerName,
            b.totalPayable.toFixed(2),
            b.verifiedPaidAmount.toFixed(2),
            b.outstandingBalance.toFixed(2),
            b.status,
          ]),
        };
      case 'UPI_HISTORY':
        return {
          headers: ['Timestamp (IST)', 'Invoice', 'Amount (INR)', 'UTR Ref', 'Status'],
          rows: payments
            .filter((p) => p.method === 'DIRECT_UPI')
            .map((p) => [
              formatDateTimeIST(p.createdAt),
              p.invoiceNumber,
              p.amount.toFixed(2),
              p.utrNumber || '—',
              p.status,
            ]),
        };
      case 'REFUNDS':
        return {
          headers: ['Date (IST)', 'Bill ID', 'Method', 'Amount (INR)', 'Reason', 'Status'],
          rows: refunds.map((r) => [
            formatDateTimeIST(r.createdAt),
            r.billId,
            r.method,
            r.amount.toFixed(2),
            r.reason,
            r.status,
          ]),
        };
      case 'DISCOUNTS':
        return {
          headers: ['Invoice', 'Customer', 'Discount (INR)', 'Reason'],
          rows: bills
            .filter((b) => b.discountAmount > 0)
            .map((b) => [b.invoiceNumber, b.customerName, b.discountAmount.toFixed(2), b.discountReason || '—']),
        };
      case 'CUSTOMER_LOYALTY':
        return {
          headers: ['Customer', 'Mobile', 'Visits', 'Total Spend (INR)', 'Current Points'],
          rows: customers.map((c) => [c.name, c.mobile, c.totalVisits, c.totalSpend.toFixed(2), c.currentPoints]),
        };
      case 'TABLE_UTILIZATION': {
        const map = new Map<string, { orders: number; revenue: number }>();
        orders.forEach((o) => {
          const cur = map.get(o.tableNumber) || { orders: 0, revenue: 0 };
          cur.orders += 1;
          cur.revenue += o.subtotal;
          map.set(o.tableNumber, cur);
        });
        return {
          headers: ['Table', 'Orders Count', 'Gross Revenue (INR)', 'Current Status'],
          rows: tables.map((t) => {
            const st = map.get(t.tableNumber) || { orders: 0, revenue: 0 };
            return [t.label, st.orders, st.revenue.toFixed(2), t.status];
          }),
        };
      }
    }
  }, [selectedReport, bills, payments, orders, tables, customers, refunds, bestSellingItems, categorySalesData]);

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-zinc-900">
            Hotel Owner Business Analytics
          </h1>
          <p className="text-sm text-zinc-500">
            Financial performance, collections, and tax reporting ({environment} environment isolated)
          </p>
        </div>
      </div>

      {/* 14 Executive KPI Cards */}
      <section className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
        {[
          { label: "Today's Sales", value: formatInr(kpis.todaysSales) },
          { label: "Today's Collections", value: formatInr(kpis.todaysCollections) },
          { label: 'Total Orders', value: kpis.totalOrders },
          { label: 'Avg Order Value', value: formatInr(kpis.avgOrderValue) },
          { label: 'Occupied Tables', value: kpis.occupiedTables },
          { label: 'Available Tables', value: kpis.availableTables },
          { label: 'Cash Collection', value: formatInr(kpis.cashCollection) },
          { label: 'Razorpay Collection', value: formatInr(kpis.razorpayCollection) },
          { label: 'Direct UPI', value: formatInr(kpis.upiCollection) },
          { label: 'Total Discounts', value: formatInr(kpis.totalDiscounts) },
          { label: 'Total Refunds', value: formatInr(kpis.totalRefunds) },
          { label: 'GST Collection', value: formatInr(kpis.gstCollection) },
          { label: 'Loyalty Redeemed', value: formatInr(kpis.loyaltyRedemption) },
          { label: 'Outstanding', value: formatInr(kpis.outstandingAmount) },
        ].map((card) => (
          <div key={card.label} className="bg-white border border-zinc-200 rounded-xl p-4">
            <p className="text-[11px] text-zinc-500">{card.label}</p>
            <p className="font-mono text-base font-bold text-zinc-900 mt-1">{card.value}</p>
          </div>
        ))}
      </section>

      {/* Charts Grid */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-8 bg-white border border-zinc-200 rounded-xl p-6">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <h2 className="font-display text-base font-semibold text-zinc-900">Sales Trend (₹)</h2>
            <div className="inline-flex items-center gap-1 p-1 bg-zinc-100 rounded-lg">
              {(['DAILY', 'WEEKLY', 'MONTHLY', 'HOURLY'] as const).map((g) => (
                <button
                  key={g}
                  type="button"
                  onClick={() => setSalesGranularity(g)}
                  className={`px-3 py-1 text-xs font-medium rounded-md ${
                    salesGranularity === g ? 'bg-white text-zinc-900 shadow-sm' : 'text-zinc-600'
                  }`}
                >
                  {g.charAt(0) + g.slice(1).toLowerCase()}
                </button>
              ))}
            </div>
          </div>
          <div className="h-64">
            {salesSeries.length === 0 ? (
              <div className="h-full flex items-center justify-center text-xs text-zinc-500">
                No {environment} sales data recorded yet.
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={salesSeries}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e4e4e7" />
                  <XAxis dataKey="label" tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} />
                  <Tooltip />
                  <Bar dataKey="sales" fill="#15803d" radius={[6, 6, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>

        <div className="lg:col-span-4 bg-white border border-zinc-200 rounded-xl p-6">
          <h2 className="font-display text-base font-semibold text-zinc-900 mb-4">
            Payment Method Breakdown
          </h2>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie data={paymentMethodData} dataKey="value" nameKey="name" innerRadius={48} outerRadius={80}>
                  {paymentMethodData.map((_, idx) => (
                    <Cell key={idx} fill={CHART_COLORS[idx % CHART_COLORS.length]} />
                  ))}
                </Pie>
                <Tooltip />
              </PieChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="lg:col-span-6 bg-white border border-zinc-200 rounded-xl p-6">
          <h2 className="font-display text-base font-semibold text-zinc-900 mb-4">Best-Selling Dishes</h2>
          <div className="h-64">
            {bestSellingItems.length === 0 ? (
              <div className="h-full flex items-center justify-center text-xs text-zinc-500">
                No orders yet in {environment} mode.
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={bestSellingItems} layout="vertical">
                  <CartesianGrid strokeDasharray="3 3" stroke="#e4e4e7" />
                  <XAxis type="number" tick={{ fontSize: 11 }} />
                  <YAxis type="category" dataKey="name" width={120} tick={{ fontSize: 11 }} />
                  <Tooltip />
                  <Bar dataKey="revenue" fill="#b45309" radius={[0, 6, 6, 0]} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>

        <div className="lg:col-span-6 bg-white border border-zinc-200 rounded-xl p-6">
          <h2 className="font-display text-base font-semibold text-zinc-900 mb-4">Category-wise Revenue</h2>
          <div className="h-64">
            {categorySalesData.length === 0 ? (
              <div className="h-full flex items-center justify-center text-xs text-zinc-500">
                No category breakdown yet in {environment} mode.
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={categorySalesData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e4e4e7" />
                  <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} />
                  <Tooltip />
                  <Bar dataKey="value" fill="#0369a1" radius={[6, 6, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>
      </section>

      {/* Financial & Operational Reports Hub */}
      <section className="bg-white border border-zinc-200 rounded-xl p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="font-display text-lg font-semibold text-zinc-900">Reports &amp; Exports</h2>
            <select
              value={selectedReport}
              onChange={(e) => setSelectedReport(e.target.value as ReportKey)}
              className="px-3 py-2 text-xs font-medium border border-zinc-200 rounded-lg bg-zinc-50"
            >
              {(Object.keys(REPORT_LABELS) as ReportKey[]).map((key) => (
                <option key={key} value={key}>
                  {REPORT_LABELS[key]}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() =>
                exportReportToExcelCsv(
                  `${selectedReport.toLowerCase()}-${environment.toLowerCase()}`,
                  reportTable.headers,
                  reportTable.rows
                )
              }
              className="min-h-[38px] px-3.5 py-2 border border-zinc-200 rounded-lg text-xs font-medium text-zinc-800 hover:bg-zinc-50 inline-flex items-center gap-1.5"
            >
              <FileSpreadsheet className="w-4 h-4 text-emerald-700" />
              Export Excel (CSV)
            </button>
            <button
              type="button"
              onClick={() =>
                exportReportToPdf(
                  REPORT_LABELS[selectedReport],
                  reportTable.headers,
                  reportTable.rows,
                  restaurantName,
                  branchLabel
                )
              }
              className="min-h-[38px] px-3.5 py-2 bg-zinc-900 text-white rounded-lg text-xs font-medium hover:bg-zinc-800 inline-flex items-center gap-1.5"
            >
              <Download className="w-4 h-4" />
              Export PDF
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-zinc-200 text-zinc-500">
                {reportTable.headers.map((h) => (
                  <th key={h} className="py-2.5 pr-4 font-medium">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {reportTable.rows.length === 0 ? (
                <tr>
                  <td colSpan={reportTable.headers.length} className="py-8 text-center text-zinc-500">
                    No records for {REPORT_LABELS[selectedReport]} in {environment} mode.
                  </td>
                </tr>
              ) : (
                reportTable.rows.map((row, rIdx) => (
                  <tr key={rIdx}>
                    {row.map((cell, cIdx) => (
                      <td key={cIdx} className="py-2.5 pr-4 font-mono text-zinc-800">
                        {cell}
                      </td>
                    ))}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
