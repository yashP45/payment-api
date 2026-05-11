# Postman collection

## Files

- [`payment-system.postman_collection.json`](payment-system.postman_collection.json) — the request collection (System / Payments / Webhooks / Validation errors).
- [`payment-system.postman_environment.json`](payment-system.postman_environment.json) — the environment with `baseUrl`.

## Import

In Postman: **File → Import** → drag both files into the dialog → click **Import**. Then in the top-right environment selector, choose **Payment System (Local)**.

## Set the URL

The environment ships pre-configured for the live deployment:
- **Live (default)**: `https://payment-api-h6ne.onrender.com`
- **Local dev**: a `baseUrl_local` variable is included (disabled by default). To swap, open the environment, disable the live `baseUrl`, and enable `baseUrl_local` (or just edit `baseUrl` directly to `http://localhost:3000`).

## Run

You can run requests one by one (top to bottom) or use **Collection Runner** (right-click the collection → "Run collection").

The pre-request scripts auto-generate fresh idempotency keys and event IDs per run, and test scripts capture `paymentId` from the create response and reuse it in `GET /payments/:id` and the webhook calls. So a sequential run-through demonstrates:

1. **Health** → API is up.
2. **Create payment** → 201, payment id captured.
3. **Get payment by id** → status (likely PENDING or SUCCESS depending on timing).
4. **Idempotent replay** → 200, same id returned (no duplicate created).
5. **Idempotency conflict** → 409 IDEMPOTENCY_CONFLICT (same key, different body).
6. **Webhook flow**: create new payment → apply `payment.succeeded` webhook → replay duplicate → conflicting `payment.failed`.
7. **Validation**: missing `Idempotency-Key`, invalid body, 404, non-uuid path param.

## Tip — pre-warmed Render instance

Render free-tier services sleep after 15 minutes of inactivity. If your first request hangs for ~30s, that's the cold start. Subsequent calls are fast. Hit `/health` once to wake it up, then run the collection.
