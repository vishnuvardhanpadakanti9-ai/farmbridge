
# FarmBridge

A farm-to-buyer produce marketplace with verified farmers, admin-reviewed listings,
order/payment/delivery tracking, role-based access and an accountable admin console.

Built from the RetailBridge starter (Node.js + Express + MySQL, vanilla JS front end).

## How it answers the problem statement

| Problem | What FarmBridge does |
|---|---|
| Farmers lack a direct, trusted online channel to list and sell produce | Farmers register, then list produce with price, stock, minimum quantity, harvest date, origin, grade and organic flag. They accept orders, pack, confirm payment and arrange delivery from their own dashboard. |
| Buyers cannot browse and order from several farmers in one place | One public catalogue (search by name or category) and one cart. A checkout containing produce from several farms is split into one order per farmer automatically. |
| Unverified listings reduce buyer trust | Two gates: an admin must **verify the farmer** and **approve each listing** before it is visible or purchasable. Editing quality-related fields (name, category, description, photo, harvest date, origin, grade, organic) sends a listing back for review. Product cards show "Verified farm" / "Listing approved" badges, harvest date and origin. |
| Order, payment and delivery status are hard to track | Each order has a status flow (placed → accepted → packed → out for delivery → delivered, or cancelled), a `payments` record (COD / UPI / online, pending / paid / failed / refunded, reference) and delivery tracking. Everything is written to one timeline (`order_events`) with who did it and when, viewable by buyer, farmer, admin and the assigned captain. COD is marked paid automatically on delivery; cancelling restores stock and settles payment state. |
| Role-based access and accountable admin actions | Roles: **farmer, buyer, captain (delivery partner), admin**. Every API route is role-checked, and suspended accounts are blocked on their next request. Admin actions (verify/reject farmer, approve/reject listing, suspend/reactivate user, cancel order) require a written reason where it matters and are saved in an **append-only `audit_logs` table** in the same database transaction as the change (MySQL triggers block UPDATE/DELETE). Admins are created only from the command line, never through public sign-up. |

## Roles

- **Farmer**: registers (starts as *pending*), lists produce, manages orders, confirms payments, schedules delivery.
- **Buyer**: browses approved produce, orders from several farms at once, saves addresses, cancels before packing, tracks order/payment/delivery.
- **Captain**: delivery partner app at `/captain` (unchanged flow from the starter).
- **Admin**: console at the normal login page (choose *Admin*). Verification queues, user suspension, order oversight, read-only audit log.

## Requirements
- Node.js 18+
- MySQL 8+ (8.0.16+ recommended)

## Setup
1. Create the database (this is a **fresh schema**; it does not migrate an existing RetailBridge database):
   ```bash
   mysql -u root -p < database/schema.sql
   ```
2. Install packages:
   ```bash
   npm install
   ```
3. Copy `.env.example` to `.env`; set your MySQL password and a long random `SESSION_SECRET`.
4. Create the first admin:
   ```bash
   ADMIN_MOBILE=9876543210 ADMIN_PASSWORD='use-a-strong-password' npm run create-admin
   ```
   (or put `ADMIN_*` values in `.env`). Log in with account type **Admin**.
5. Start: `npm run dev`, then open http://localhost:3000

## Typical flow to try
1. Register a farmer → add a product (it shows "awaiting admin review").
2. Log in as admin → **Farmer verification** → verify; **Listing review** → approve.
3. Register a buyer → the produce now appears in the catalogue → add to cart, check out.
4. Farmer accepts/packs/delivers and confirms payment; buyer opens **Order timeline**.
5. Admin → **Audit log** shows each admin decision.

## API summary
Auth: `POST /api/auth/register|login|logout|forgot-password|reset-password`, `GET /api/auth/me`
Catalogue: `GET /api/products?q=&farmer_id=` · farmer: `GET /api/products/mine`, `POST|PUT|DELETE /api/products(/:id)`
Orders: buyer `POST /api/orders`, `GET /api/orders/mine`, `POST /api/orders/:id/cancel`; farmer `GET /api/orders/incoming`, `PATCH /api/orders/:id/status`, `PATCH /api/orders/:id/payment`; all roles `GET /api/orders/:id/timeline`
Delivery: `PATCH /api/deliveries/:orderId`, `GET /api/deliveries/:orderId/history|tracking`, captain routes under `/api/captain`
Admin (admin only): `GET /api/admin/stats|users|products|orders|audit-logs`, `POST /api/admin/users/:id/verify|reject|suspend|reactivate`, `POST /api/admin/products/:id/approve|reject`, `POST /api/admin/orders/:id/cancel`

## Before going live
- **Payments:** UPI/online are *manual-confirmation placeholders* (the farmer marks them paid with a reference). Integrate a gateway such as Razorpay with server-side signature verification and webhooks before taking real online payments.
- **OTP / password reset:** no SMS gateway is connected. In development the OTP is returned in the API response; with `NODE_ENV=production` it is not, so connect an SMS provider first.
- Set `NODE_ENV=production`, serve over HTTPS, use a persistent session store (MySQL/Redis) instead of the in-memory one, restrict CORS to your own origin (`server.js` currently reflects any origin), and add CSRF protection and rate limiting.
- Verification is only as good as the admin's checks: decide what evidence you require (farm registration ID, photos, a call) and document it.
- Order quantities are whole numbers; if you need fractional kg, change `quantity` columns to `DECIMAL` and update validation.
- The logo files are simple placeholders; replace `public/logo.png` and `captain/logo.png`.

# farmbridge

