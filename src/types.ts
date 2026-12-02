export const PLATFORM_NAME = 'My Hotel';
export const DEFAULT_RESTAURANT_ID = 'meera-veg-hadapsar';
export const DEFAULT_BRANCH_ID = 'hadapsar-pune';
export const RESTAURANT_ID = DEFAULT_RESTAURANT_ID;
export const BRANCH_ID = DEFAULT_BRANCH_ID;
export const SUPER_ADMIN_EMAIL = 'businesssoftsolutions@gmail.com';
export const SAAS_ADMIN_UPI_ID = 'businesssoftsolutions@sbi';
export const SAAS_ADMIN_PAYEE_NAME = 'Business Soft Solutions';
export const OFFICIAL_MENU_PDF_URL = 'https://meeraveg.in/wp-content/uploads/2026/08/Meera-Non-AC-Menu.pdf';

export type AppEnvironment = 'TEST' | 'LIVE';
export type SubscriptionPlanTier = 'STARTER' | 'GROWTH' | 'ENTERPRISE';
export type SubscriptionStatus = 'TRIAL' | 'ACTIVE' | 'PAST_DUE' | 'SUSPENDED' | 'CANCELLED';
export type BillingCycle = 'MONTHLY' | 'ANNUAL';

export function getTenantCustomerDocId(restaurantId: string, uid: string): string {
  return restaurantId === DEFAULT_RESTAURANT_ID ? uid : `${restaurantId}__${uid}`;
}

export function getTenantSettingsDocId(restaurantId: string): string {
  return restaurantId === DEFAULT_RESTAURANT_ID ? 'default' : restaurantId;
}

export function getTenantPublicBrandingDocId(restaurantId: string): string {
  return restaurantId === DEFAULT_RESTAURANT_ID ? 'default' : restaurantId;
}

export type UserRole =
  | 'OWNER'
  | 'MANAGER'
  | 'KITCHEN'
  | 'CASHIER'
  | 'CUSTOMER'
  | 'BSS_SUPER_ADMIN';

export type TableStatus =
  | 'AVAILABLE'
  | 'NEW_ORDER'
  | 'PREPARING'
  | 'READY'
  | 'SERVED'
  | 'PAYMENT_PENDING'
  | 'CLOSED';

export type OrderStatus =
  | 'NEW'
  | 'ACCEPTED'
  | 'PREPARING'
  | 'READY'
  | 'SERVED'
  | 'PAYMENT_PENDING'
  | 'PAID'
  | 'CLOSED'
  | 'CANCELLED';

export type KitchenTicketStatus = 'NEW' | 'PREPARING' | 'READY' | 'COMPLETED' | 'CANCELLED';

export type BillStatus = 'DRAFT' | 'UNPAID' | 'PARTIALLY_PAID' | 'PAID' | 'REFUNDED' | 'CANCELLED';

export type PaymentMethod = 'RAZORPAY' | 'DIRECT_UPI' | 'CASH';

export type PaymentStatus =
  | 'PENDING'
  | 'AWAITING_VERIFICATION'
  | 'VERIFIED'
  | 'FAILED'
  | 'EXPIRED'
  | 'REFUNDED';

export interface RestaurantDoc {
  id: string;
  restaurantId: string;
  name: string;
  hotelType?: string;
  tagline?: string;
  website?: string;
  officialMenuPdfUrl?: string;
  heroImageUrl?: string;
  logoUrl?: string;
  currency: 'INR';
  timezone: 'Asia/Kolkata';
  environment: AppEnvironment;
  gstin?: string;
  ownerUid: string;
  ownerEmail?: string;
  planId?: string;
  subscriptionStatus?: SubscriptionStatus;
  supportAccessGranted: boolean;
  status: 'ACTIVE' | 'INACTIVE';
  createdAt?: unknown;
  updatedAt?: unknown;
  createdBy: string;
}

export interface PublicBrandingDoc {
  id: string;
  restaurantId: string;
  branchId: string;
  restaurantName: string;
  branchLabel: string;
  tagline?: string;
  address?: string;
  phone?: string;
  lunchHours?: string;
  dinnerHours?: string;
  heroImageUrl?: string;
  logoUrl?: string;
  website?: string;
  status: 'ACTIVE' | 'INACTIVE';
  createdAt?: unknown;
  updatedAt?: unknown;
  createdBy?: string;
}

export interface BranchDoc {
  id: string;
  restaurantId: string;
  branchId: string;
  name: string;
  address: string;
  phone?: string;
  lunchHours?: string;
  dinnerHours?: string;
  status: 'ACTIVE' | 'INACTIVE';
  createdAt?: unknown;
  updatedAt?: unknown;
  createdBy: string;
}

export interface RoleAssignmentDoc {
  id: string;
  uid?: string;
  email: string;
  restaurantId: string;
  branchId: string;
  role: UserRole;
  isActive: boolean;
  status: 'ACTIVE' | 'REVOKED';
  createdAt?: unknown;
  updatedAt?: unknown;
  createdBy: string;
}

export interface DiningTableDoc {
  id: string;
  restaurantId: string;
  branchId: string;
  tableNumber: string;
  label: string;
  capacity: number;
  qrToken: string;
  status: TableStatus;
  isEnabled: boolean;
  activeSessionId?: string;
  currentCustomerName?: string;
  currentOrderId?: string;
  itemCount?: number;
  runningBill?: number;
  sessionStartedAt?: string;
  serviceRequest?: 'NONE' | 'WAITER' | 'WATER' | 'BILL';
  createdAt?: unknown;
  updatedAt?: unknown;
  createdBy: string;
}

export interface TableSessionDoc {
  id: string;
  restaurantId: string;
  branchId: string;
  environment: AppEnvironment;
  tableId: string;
  tableNumber: string;
  qrToken: string;
  customerUid: string;
  customerName: string;
  customerMobile: string;
  customerEmail?: string;
  whatsappConsent: boolean;
  participantUids?: string[];
  billId?: string;
  totalAmount?: number;
  status: 'ACTIVE' | 'PAYMENT_PENDING' | 'SETTLED' | 'CLOSED' | 'MERGED';
  mergedIntoSessionId?: string;
  closedAt?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
  createdBy: string;
}

export interface CustomerDoc {
  id: string;
  uid: string;
  restaurantId: string;
  branchId: string;
  name: string;
  mobile: string;
  email?: string;
  mobileVerified: boolean;
  whatsappConsent: boolean;
  totalVisits: number;
  totalSpend: number;
  currentPoints: number;
  lastVisitAt?: string;
  feedback?: string;
  status: 'ACTIVE' | 'BLOCKED';
  createdAt?: unknown;
  updatedAt?: unknown;
  createdBy: string;
}

export interface MenuCategoryDoc {
  id: string;
  restaurantId: string;
  branchId: string;
  name: string;
  description?: string;
  displayOrder: number;
  isPublished: boolean;
  status: 'ACTIVE' | 'DRAFT' | 'DISABLED';
  createdAt?: unknown;
  updatedAt?: unknown;
  createdBy: string;
}

export interface MenuVariant {
  name: string;
  price: number;
}

export interface MenuAddon {
  name: string;
  price: number;
}

export interface MenuItemDoc {
  id: string;
  restaurantId: string;
  branchId: string;
  categoryId: string;
  categoryName?: string;
  name: string;
  description?: string;
  price: number;
  taxRate: number;
  imageUrl?: string;
  variants?: MenuVariant[];
  addons?: MenuAddon[];
  prepInstructions?: string;
  isAvailable: boolean;
  isSoldOut: boolean;
  isPublished: boolean;
  loyaltyEligible: boolean;
  source?: 'OFFICIAL_PDF' | 'MANUAL';
  status: 'ACTIVE' | 'PENDING_APPROVAL' | 'DISABLED';
  createdAt?: unknown;
  updatedAt?: unknown;
  createdBy: string;
}

export interface OrderItemSummary {
  menuItemId: string;
  name: string;
  categoryName?: string;
  variantName?: string;
  quantity: number;
  unitPrice: number;
  taxRate: number;
  lineTotal: number;
  specialNote?: string;
}

export interface OrderDoc {
  id: string;
  orderNumber: string;
  restaurantId: string;
  branchId: string;
  environment: AppEnvironment;
  tableId: string;
  tableNumber: string;
  sessionId: string;
  customerUid: string;
  customerName: string;
  customerMobile?: string;
  itemsSummary?: OrderItemSummary[];
  itemCount: number;
  subtotal: number;
  specialInstructions?: string;
  rejectionReason?: string;
  isAdditionalOrder?: boolean;
  status: OrderStatus;
  createdAt?: unknown;
  updatedAt?: unknown;
  createdBy: string;
}

export interface KitchenTicketDoc {
  id: string;
  restaurantId: string;
  branchId: string;
  environment: AppEnvironment;
  orderId: string;
  orderNumber: string;
  tableId?: string;
  tableNumber: string;
  items: OrderItemSummary[];
  specialInstructions?: string;
  status: KitchenTicketStatus;
  createdAt?: unknown;
  updatedAt?: unknown;
  createdBy: string;
}

export interface BillDoc {
  id: string;
  invoiceNumber: string;
  restaurantId: string;
  branchId: string;
  environment: AppEnvironment;
  sessionId: string;
  tableId?: string;
  tableNumber: string;
  customerUid: string;
  customerName: string;
  customerMobile?: string;
  orderIds?: string[];
  lineItems?: OrderItemSummary[];
  subtotal: number;
  discountAmount: number;
  discountReason?: string;
  gstAmount: number;
  gstRate?: number;
  serviceChargeAmount: number;
  loyaltyPointsRedeemed?: number;
  loyaltyDiscountAmount: number;
  totalPayable: number;
  verifiedPaidAmount: number;
  refundedAmount?: number;
  outstandingBalance: number;
  loyaltyPointsCredited?: number;
  loyaltyCredited?: boolean;
  whatsappSent?: boolean;
  status: BillStatus;
  createdAt?: unknown;
  updatedAt?: unknown;
  createdBy: string;
}

export interface PaymentDoc {
  id: string;
  restaurantId: string;
  branchId: string;
  environment: AppEnvironment;
  billId: string;
  invoiceNumber: string;
  sessionId?: string;
  customerUid?: string;
  method: PaymentMethod;
  amount: number;
  amountReceived?: number;
  changeReturned?: number;
  razorpayOrderId?: string;
  razorpayPaymentId?: string;
  upiId?: string;
  utrNumber?: string;
  cashierUid?: string;
  cashierName?: string;
  verifiedByUid?: string;
  status: PaymentStatus;
  createdAt?: unknown;
  updatedAt?: unknown;
  createdBy: string;
}

export interface PaymentEventDoc {
  id: string;
  restaurantId: string;
  branchId: string;
  environment: AppEnvironment;
  eventKey: string;
  eventType: string;
  billId?: string;
  razorpayPaymentId?: string;
  status: 'PROCESSED' | 'DUPLICATE' | 'FAILED';
  createdAt?: unknown;
  updatedAt?: unknown;
  createdBy: string;
}

export interface LoyaltyAccountDoc {
  id: string;
  restaurantId: string;
  branchId: string;
  customerUid: string;
  customerName?: string;
  customerMobile?: string;
  currentPoints: number;
  pointsEarned: number;
  pointsRedeemed: number;
  status: 'ACTIVE' | 'FROZEN';
  createdAt?: unknown;
  updatedAt?: unknown;
  createdBy: string;
}

export interface LoyaltyTransactionDoc {
  id: string;
  restaurantId: string;
  branchId: string;
  environment: AppEnvironment;
  customerUid: string;
  billId: string;
  type: 'EARN' | 'REDEEM' | 'REVERSAL';
  points: number;
  rupeeValue?: number;
  note?: string;
  status: 'COMPLETED';
  createdAt?: unknown;
  updatedAt?: unknown;
  createdBy: string;
}

export interface DiscountDoc {
  id: string;
  restaurantId: string;
  branchId: string;
  name: string;
  description?: string;
  promoCode?: string;
  minOrderAmount?: number;
  type: 'PERCENTAGE' | 'FLAT';
  value: number;
  status: 'ACTIVE' | 'INACTIVE';
  createdAt?: unknown;
  updatedAt?: unknown;
  createdBy: string;
}

export interface RefundDoc {
  id: string;
  restaurantId: string;
  branchId: string;
  environment: AppEnvironment;
  billId: string;
  paymentId: string;
  amount: number;
  reason: string;
  method: PaymentMethod;
  razorpayRefundId?: string;
  status: 'PROCESSED' | 'FAILED';
  createdAt?: unknown;
  updatedAt?: unknown;
  createdBy: string;
}

export interface CashierShiftDoc {
  id: string;
  restaurantId: string;
  branchId: string;
  environment: AppEnvironment;
  cashierUid: string;
  cashierName: string;
  openingCash: number;
  cashSales?: number;
  razorpaySales?: number;
  upiSales?: number;
  refunds?: number;
  expectedCash?: number;
  actualCash?: number;
  cashDifference?: number;
  closingNotes?: string;
  status: 'OPEN' | 'CLOSED';
  createdAt?: unknown;
  updatedAt?: unknown;
  createdBy: string;
}

export interface WhatsAppMessageDoc {
  id: string;
  restaurantId: string;
  branchId: string;
  environment: AppEnvironment;
  billId?: string;
  invoiceNumber?: string;
  customerUid?: string;
  recipientPhone: string;
  messageType: 'PAID_RECEIPT' | 'UNPAID_BILL' | 'PAYMENT_REMINDER' | 'PROMOTIONAL';
  providerMessageId?: string;
  status: 'QUEUED' | 'SENT' | 'DELIVERED' | 'SIMULATED_TEST' | 'FAILED';
  createdAt?: unknown;
  updatedAt?: unknown;
  createdBy: string;
}

export interface NotificationDoc {
  id: string;
  restaurantId: string;
  branchId: string;
  environment: AppEnvironment;
  type: 'NEW_ORDER' | 'WAITER_CALL' | 'WATER_REQUEST' | 'BILL_REQUEST' | 'PAYMENT_ALERT';
  tableId?: string;
  tableNumber?: string;
  title: string;
  message: string;
  isRead: boolean;
  status: 'UNREAD' | 'ACKNOWLEDGED';
  createdAt?: unknown;
  updatedAt?: unknown;
  createdBy: string;
}

export interface AuditLogDoc {
  id: string;
  restaurantId: string;
  branchId: string;
  environment: AppEnvironment;
  actorUid: string;
  actorEmail?: string;
  actorRole?: string;
  action: string;
  entityType: string;
  entityId: string;
  summary: string;
  status: 'LOGGED';
  createdAt?: unknown;
  updatedAt?: unknown;
  createdBy: string;
}

export interface SettingsDoc {
  id: string;
  restaurantId: string;
  branchId: string;
  gstEnabled: boolean;
  defaultGstRate: number;
  serviceChargeRate: number;
  merchantUpiId?: string;
  merchantDisplayName?: string;
  merchantBankRef?: string;
  staticUpiQrUrl?: string;
  loyaltyEarnPer100: number;
  loyaltyPointValueInr: number;
  loyaltyMinRedeemPoints?: number;
  loyaltyMaxRedeemPercent?: number;
  loyaltyExpiryDays?: number;
  soundNotificationsEnabled?: boolean;
  whatsappTemplateName?: string;
  invoicePrefix?: string;
  printerPaperSize?: '80mm' | '58mm' | 'A4';
  status: 'ACTIVE';
  createdAt?: unknown;
  updatedAt?: unknown;
  createdBy: string;
}

export interface SubscriptionPlanDoc {
  id: string;
  planId: string;
  code: SubscriptionPlanTier;
  name: string;
  description?: string;
  monthlyPriceInr: number;
  annualPriceInr: number;
  maxTables: number;
  maxStaff: number;
  features?: string[];
  isActive: boolean;
  status: 'ACTIVE' | 'INACTIVE';
  createdAt?: unknown;
  updatedAt?: unknown;
  createdBy: string;
}

export interface TenantSubscriptionDoc {
  id: string;
  restaurantId: string;
  hotelName: string;
  ownerEmail?: string;
  ownerUid?: string;
  planId: string;
  planName: string;
  code?: SubscriptionPlanTier;
  billingCycle: BillingCycle;
  amountInr: number;
  status: SubscriptionStatus;
  startsAt: string;
  expiresAt: string;
  maxTables: number;
  maxStaff: number;
  autoRenew?: boolean;
  lastPaymentRef?: string;
  notes?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
  createdBy: string;
}

export interface PlatformBillingDoc {
  id: string;
  saasUpiId: string;
  saasPayeeName: string;
  supportEmail?: string;
  supportPhone?: string;
  status: 'ACTIVE';
  createdAt?: unknown;
  updatedAt?: unknown;
  createdBy: string;
}

export interface SubscriptionInvoiceDoc {
  id: string;
  invoiceNumber: string;
  restaurantId: string;
  hotelName: string;
  planId?: string;
  planName: string;
  billingCycle: BillingCycle;
  amountInr: number;
  paymentMethod: 'RAZORPAY' | 'DIRECT_UPI' | 'CASH' | 'MANUAL';
  paymentRef?: string;
  upiId?: string;
  utrNumber?: string;
  submittedByUid?: string;
  verifiedByUid?: string;
  notes?: string;
  periodStart: string;
  periodEnd: string;
  status: 'PAID' | 'PENDING' | 'FAILED';
  createdAt?: unknown;
  updatedAt?: unknown;
  createdBy: string;
}

export function getSubscriptionDaysLeft(expiresAt?: string): number {
  if (!expiresAt) return 0;
  const expMs = new Date(expiresAt).getTime();
  if (!Number.isFinite(expMs)) return 0;
  return Math.ceil((expMs - Date.now()) / (24 * 60 * 60 * 1000));
}

export function formatInr(amount: number | undefined | null): string {
  const val = Number(amount || 0);
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(val);
}

export function toDateObj(ts: unknown): Date {
  if (!ts) return new Date();
  if (ts instanceof Date) return ts;
  if (typeof ts === 'string' || typeof ts === 'number') return new Date(ts);
  if (typeof ts === 'object' && ts !== null && 'toDate' in ts && typeof (ts as { toDate: () => Date }).toDate === 'function') {
    return (ts as { toDate: () => Date }).toDate();
  }
  return new Date();
}

export function formatDateIST(ts: unknown): string {
  const d = toDateObj(ts);
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).formatToParts(d);
  const day = parts.find((p) => p.type === 'day')?.value || '01';
  const month = parts.find((p) => p.type === 'month')?.value || '01';
  const year = parts.find((p) => p.type === 'year')?.value || '2026';
  return `${day}-${month}-${year}`;
}

export function formatTimeIST(ts: unknown): string {
  const d = toDateObj(ts);
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(d);
}

export function formatDateTimeIST(ts: unknown): string {
  return `${formatDateIST(ts)} ${formatTimeIST(ts)}`;
}
