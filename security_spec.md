# Security Specification & Payload-First TDD — My Hotel SaaS

## 1. Data Invariants
1. **Verified Identity**: All Firestore writes require `request.auth != null && request.auth.token.email_verified == true`.
2. **Tenant-Scoped Role Authority**: Staff roles (`OWNER`, `MANAGER`, `KITCHEN`, `CASHIER`) are scoped per `restaurantId` via `roles/{uid}` and verified via `isOwnerOf(restaurantId)` / `isStaffOf(restaurantId)` — never from client-modifiable fields in `/users/{uid}`.
3. **Cross-Tenant Isolation**: Staff of Hotel A cannot read, list, create, or modify tables, menus, orders, bills, payments, customers, loyalty accounts, or settings belonging to Hotel B.
4. **PII Isolation**: Customer mobile/email in `/customers/{customerId}` and `/users/{userId}` can only be read by the owning UID or authorized front-office staff of that `restaurantId`, never by `KITCHEN`, other customers, or `BSS_SUPER_ADMIN` without `supportAccessGranted == true`.
5. **QR Session & Table Isolation**: Customers can only read/create orders, sessions, bills, and loyalty records tagged with their own `customerUid == request.auth.uid` and active table session matching the table's `qrToken` & `restaurantId`.
6. **SaaS Subscription Integrity**: Only `BSS_SUPER_ADMIN` can modify subscription plans (`/subscriptionPlans`), platform billing UPI config (`/platformBilling`), activate/extend/suspend paid `/subscriptions`, or mark `/subscriptionInvoices` as `PAID`. Hotel owners can only start an initial `TRIAL` subscription when creating their own restaurant (`ownerUid == request.auth.uid`) or submit a `PENDING` `DIRECT_UPI` renewal invoice with a valid UTR reference for Super Admin verification, and cannot mutate `planId` or `subscriptionStatus` on `/restaurants/{restaurantId}`.
7. **Immutable Audit & Loyalty Trail**: `auditLogs` and `loyaltyTransactions` cannot be updated or deleted once created.
8. **Temporal Integrity**: All `createdAt` on create and `updatedAt` on update must equal `request.time`.

## 2. The "Dirty Dozen" + Multi-Tenant Adversarial Payloads
1. **Unverified Email Write**: Authenticated user with `email_verified: false` attempts to create an order. -> Expected: `PERMISSION_DENIED`.
2. **Self-Assigned Role Escalation**: Customer writes `{ role: "OWNER" }` to `/roles/{uid}` for another hotel's `restaurantId`. -> Expected: `PERMISSION_DENIED`.
3. **Cross-Tenant Staff Snooping**: Manager of Hotel A queries `/orders`, `/bills`, or `/tables` belonging to Hotel B (`restaurantId != userRoleDoc.restaurantId`). -> Expected: `PERMISSION_DENIED`.
4. **Self-Subscription Activation / Forged PAID Invoice**: Hotel Owner updates `/subscriptions/{restaurantId}` to `{ status: "ACTIVE", expiresAt: "2030-01-01" }` or creates a `/subscriptionInvoices/{id}` with `status: "PAID"` without Super Admin. -> Expected: `PERMISSION_DENIED`.
5. **Kitchen Financial Access**: User with `KITCHEN` role attempts to read `/bills` or `/payments` or `/cashierShifts`. -> Expected: `PERMISSION_DENIED`.
6. **Customer Self-Settlement**: Customer updates `/bills/{billId}` to `{ status: "PAID", outstandingBalance: 0 }`. -> Expected: `PERMISSION_DENIED`.
7. **Customer Self-Loyalty Credit**: Customer creates `/loyaltyTransactions/{txId}` with `{ type: "EARN", points: 5000 }`. -> Expected: `PERMISSION_DENIED`.
8. **Shadow Ghost Field Injection**: Staff creates `/menuItems/{id}` with an undocumented field `{ secretAdminFlag: true }`. -> Expected: `PERMISSION_DENIED`.
9. **ID Poisoning**: Client writes to `/orders/{1500_char_junk_id}`. -> Expected: `PERMISSION_DENIED`.
10. **Client-Spoofed Timestamp**: Client creates `/orders/{id}` with backdated `createdAt` != `request.time`. -> Expected: `PERMISSION_DENIED`.
11. **Audit Log Tampering**: Manager attempts to delete or update `/auditLogs/{logId}`. -> Expected: `PERMISSION_DENIED`.
12. **Super Admin Unauthorized PII Read**: `BSS_SUPER_ADMIN` reads `/customers/{id}` or `/bills/{id}` when `supportAccessGranted == false`. -> Expected: `PERMISSION_DENIED`.
