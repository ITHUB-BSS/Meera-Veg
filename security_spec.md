# Security Specification & Payload-First TDD — Meera Veg

## 1. Data Invariants
1. **Verified Identity**: All Firestore writes require `request.auth != null && request.auth.token.email_verified == true`.
2. **Role Authority**: Staff roles (`OWNER`, `MANAGER`, `KITCHEN`, `CASHIER`, `BSS_SUPER_ADMIN`) are determined exclusively via `roles/{uid}` (or bootstrapped super admin `businesssoftsolutions@gmail.com`)—never from client-modifiable fields in `/users/{uid}`.
3. **PII Isolation**: Customer mobile/email in `/customers/{customerId}` and `/users/{userId}` can only be read by the owning UID or authorized front-office staff (`OWNER`, `MANAGER`, `CASHIER`), never by `KITCHEN`, other customers, or `BSS_SUPER_ADMIN` without `supportAccessGranted == true`.
4. **QR Session & Table Isolation**: Customers can only read/create orders, sessions, bills, and loyalty records tagged with their own `customerUid == request.auth.uid` (and active table session matching the table's `qrToken`).
5. **Financial & Settlement Integrity**: Customers cannot mark bills `PAID`, verify `DIRECT_UPI`/`CASH`/`RAZORPAY` payments, issue refunds, or award themselves loyalty points. Only `OWNER`, `MANAGER`, or `CASHIER` can verify payments, close tables, or close shifts.
6. **Kitchen Scope Isolation**: `KITCHEN` staff can only read orders/kitchenTickets/menu and update preparation statuses (`NEW` -> `PREPARING` -> `READY`), with zero access to `bills`, `payments`, `refunds`, `cashierShifts`, `customers`, or `settings`.
7. **Immutable Audit Trail**: `auditLogs` and `loyaltyTransactions` cannot be updated or deleted once created.
8. **Temporal Integrity**: All `createdAt` on create and `updatedAt` on update must equal `request.time`.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Unverified Email Write**: Authenticated user with `email_verified: false` attempts to create an order. -> Expected: `PERMISSION_DENIED`.
2. **Self-Assigned Role Escalation**: Customer writes `{ role: "OWNER" }` to `/users/{uid}` or creates `/roles/{uid}` with `role: "OWNER"`. -> Expected: `PERMISSION_DENIED`.
3. **Cross-Customer PII Scrape**: Customer A queries `/customers` (`list`) or reads `/customers/{customerB_uid}`. -> Expected: `PERMISSION_DENIED`.
4. **Cross-Table Order Snooping**: Customer A attempts `get` or `list` on `/orders` where `customerUid != request.auth.uid`. -> Expected: `PERMISSION_DENIED`.
5. **Kitchen Financial Access**: User with `KITCHEN` role attempts to read `/bills` or `/payments` or `/cashierShifts`. -> Expected: `PERMISSION_DENIED`.
6. **Customer Self-Settlement**: Customer updates `/bills/{billId}` to `{ status: "PAID", outstandingBalance: 0 }`. -> Expected: `PERMISSION_DENIED`.
7. **Customer Self-Loyalty Credit**: Customer creates `/loyaltyTransactions/{txId}` with `{ type: "EARN", points: 5000 }`. -> Expected: `PERMISSION_DENIED`.
8. **Shadow Ghost Field Injection**: Staff creates `/menuItems/{id}` with an undocumented field `{ secretAdminFlag: true }`. -> Expected: `PERMISSION_DENIED`.
9. **ID Poisoning**: Client writes to `/orders/{1500_char_junk_id}`. -> Expected: `PERMISSION_DENIED`.
10. **Client-Spoofed Timestamp**: Client creates `/orders/{id}` with backdated `createdAt` != `request.time`. -> Expected: `PERMISSION_DENIED`.
11. **Audit Log Tampering**: Manager attempts to delete or update `/auditLogs/{logId}`. -> Expected: `PERMISSION_DENIED`.
12. **Super Admin Unauthorized PII Read**: `BSS_SUPER_ADMIN` reads `/customers/{id}` or `/bills/{id}` when `supportAccessGranted == false`. -> Expected: `PERMISSION_DENIED`.
