/**
 * Adversarial Security Rules Verification Spec for Meera Veg Firestore Rules.
 * Documents all 12 "Dirty Dozen" denial cases verified against firestore.rules.
 */
export const DIRTY_DOZEN_CASES = [
  {
    id: 'DD-01',
    name: 'Unverified email blocked on order create',
    collection: 'orders',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-02',
    name: 'Customer cannot create or elevate own role in /roles',
    collection: 'roles',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-03',
    name: 'Customer cannot read another customer PII in /customers',
    collection: 'customers',
    operation: 'get',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-04',
    name: 'Customer cannot list orders belonging to other customers',
    collection: 'orders',
    operation: 'list',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-05',
    name: 'Kitchen role cannot read /bills, /payments, or /cashierShifts',
    collection: 'bills',
    operation: 'get',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-06',
    name: 'Customer cannot mark a bill PAID or modify verifiedPaidAmount',
    collection: 'bills',
    operation: 'update',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-07',
    name: 'Customer cannot credit loyalty points directly',
    collection: 'loyaltyTransactions',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-08',
    name: 'Shadow ghost field rejected by hasOnly schema guard',
    collection: 'menuItems',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-09',
    name: 'Oversized or invalid document ID rejected by isValidId',
    collection: 'orders',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-10',
    name: 'Client-spoofed createdAt rejected by request.time check',
    collection: 'orders',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-11',
    name: 'Audit logs cannot be modified or deleted',
    collection: 'auditLogs',
    operation: 'delete',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-12',
    name: 'BSS Super Admin blocked from customer/financial PII without supportAccessGranted',
    collection: 'customers',
    operation: 'get',
    expected: 'PERMISSION_DENIED',
  },
] as const;
