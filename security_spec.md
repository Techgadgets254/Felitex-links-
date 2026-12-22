# Security Specification — fleitexLink ISP & Wi-Fi Billing

## 1. Data Invariants
1. **Identity Separation**: Only verified administrators (`techgadgetsk@gmail.com` with `email_verified == true` or users with a document in `/admins/{uid}`) may read or write global ISP records (`customers`, `subscriptions`, `payments`, `routerConfigs`, `staff`, `activityLogs`, `bandwidthLogs`).
2. **Customer PII Isolation**: A customer authenticated via Firebase Auth may only `get` or `list` their own customer document (`resource.data.authUid == request.auth.uid`), payments, tickets, subscriptions, and notifications. Blanket reads are denied.
3. **Zero Client-Side Router Secrets**: MikroTik RouterOS API passwords are NEVER stored in Firestore or returned to browser clients. `/routerConfigs` stores only non-secret connection metadata.
4. **Immutable Ownership & Timestamps**: `ownerId` and `createdAt` cannot be modified after creation.
5. **Action-Based Updates & Strict Keys**: Every `create` checks `hasAll` and `hasOnly` to block shadow fields; every `update` validates the full entity schema and restricts changed keys via `affectedKeys().hasOnly(...)`.
6. **Public Package Catalog**: Internet packages marked `available == true` may be viewed by authenticated users so customers can request upgrades in `/client/dashboard`; only admins may mutate packages.

## 2. Adversarial Test Payloads ("Dirty Dozen")
1. **Shadow Admin Self-Assignment**: `POST /admins/{uid}` by non-admin setting `role: "super_admin"` -> DENIED.
2. **Unverified Admin Email Spoof**: Request with `email: "techgadgetsk@gmail.com"` and `email_verified: false` -> DENIED.
3. **Blanket Customer Scrape**: Non-admin `list /customers` without `where("authUid", "==", uid)` -> DENIED.
4. **Cross-Tenant Payment Read**: Customer A reading Customer B's `/payments/{id}` -> DENIED.
5. **Shadow Field Injection on Ticket**: Creating a support ticket with extra field `isAdminApproved: true` -> DENIED.
6. **ID Poisoning**: Creating a document with a 256-char or special-character document ID -> DENIED.
7. **Owner Reassignment**: Updating a customer or ticket to change `ownerId` -> DENIED.
8. **Negative Package Price**: Creating an internet package with `priceKes: -500` -> DENIED.
9. **Oversized Message**: Creating a support ticket with a 5000-character message -> DENIED.
10. **Invalid Status Transition**: Customer modifying their own customer `balanceKes` or `status` -> DENIED.
11. **Malformed Phone Number**: Saving a customer phone not matching Kenyan `07/01/+254/254` format -> DENIED.
12. **Unbounded Permissions Array**: Creating a staff record with 50 permission strings -> DENIED.
