# PayFlow Payment Engine

**Release:** `v1.0.0` (Core Payment Engine) | **Status:** Implemented & verified against PostgreSQL.

## Overview

PayFlow is a merchant-scoped, locally simulated payment engine built with Node.js 20, TypeScript, native `node:http`, PostgreSQL (`pg`), Joi, and OpenAPI 3.1 / Swagger UI.

Core capabilities in `v1.0.0`:

- **Merchant Provisioning, Lifecycle & Tenant Isolation** (`src/modules/merchants/`, `src/modules/auth/`): Controlled CLI provisioning (`npm run provision` with `--env` and `--scopes`), merchant status transitions (`ACTIVE` / `SUSPENDED`), API key revocation, SHA-256 hashed `X-API-Key` credentials (`pf_<env>_<prefix>_<secret>`), granular scopes, and strict merchant-scoped queries.
- **Layered Service & Repository Architecture**: Services own ACID transaction boundaries and domain invariants (`payment.service.ts`, `ledger.service.ts`, `merchant.service.ts`), while transaction-scoped repositories (`*.repository.ts`) share a single `PoolClient` without issuing independent commits.
- **Payment Lifecycle & Deterministic Simulation** (`src/modules/payments/`): `CREATED -> PROCESSING -> SUCCEEDED | FAILED` and `CREATED -> CANCELLED`, enforced in both application services and PostgreSQL triggers.
- **Atomic Idempotency** (`src/modules/idempotency/`): Database-enforced `UNIQUE (merchant_id, operation, idempotency_key)` with canonical SHA-256 payload fingerprinting (`201` replay with `X-Idempotent-Replayed: true`, or `409 Conflict` on payload mismatch).
- **Double-Entry Ledger Accounting** (`src/modules/ledger/`, `src/modules/transactions/`): `ETB` integer minor units (`BIGINT`), `PROVIDER_CLEARING` (debit) and `MERCHANT_PAYABLE` (credit) postings, deferred balance constraint triggers, deterministic row locking, and append-only immutability triggers.
- **Transaction-Scoped Audit Trail** (`src/modules/audit/`): Append-only `audit_logs` correlated with `X-Request-Id` inside the same ACID transaction.
- **HTTP Pipeline & Config** (`src/infrastructure/`, `src/config/`): Fail-fast Joi config, dynamic `package.json` service metadata (`metadata.ts`), bounded JSON parsing (`413`/`415`), request deadlines (`408`), rate limiting (`429`), structured JSON logging with redaction, and Swagger UI (`/docs`).

## Endpoints (`v1.0.0`)

| Method | Path                            | Auth / Scope                      | Purpose                                                    |
| ------ | ------------------------------- | --------------------------------- | ---------------------------------------------------------- |
| `GET`  | `/health/live`                  | Public                            | Process liveness (independent of PostgreSQL)               |
| `GET`  | `/health/ready`                 | Public                            | Database readiness (`200` when up, `503` when unavailable) |
| `GET`  | `/openapi.json`                 | Public (non-prod)                 | OpenAPI 3.1.0 specification                                |
| `GET`  | `/docs`                         | Public (non-prod)                 | Swagger UI                                                 |
| `GET`  | `/docs/assets/{file}`           | Public (non-prod)                 | Allowlisted Swagger UI assets                              |
| `POST` | `/api/v1/payments`              | `X-API-Key` (`payments:write`)    | Create & process a payment (requires `Idempotency-Key`)    |
| `GET`  | `/api/v1/payments`              | `X-API-Key` (`payments:read`)     | List merchant payments (paginated)                         |
| `GET`  | `/api/v1/payments/{id}`         | `X-API-Key` (`payments:read`)     | Get a merchant payment by ID                               |
| `POST` | `/api/v1/payments/{id}/cancel`  | `X-API-Key` (`payments:write`)    | Cancel a payment in `CREATED` state                        |
| `GET`  | `/api/v1/transactions`          | `X-API-Key` (`transactions:read`) | List merchant financial transactions (paginated)           |
| `GET`  | `/api/v1/transactions/{id}`     | `X-API-Key` (`transactions:read`) | Get a merchant transaction by ID                           |
| `GET`  | `/api/v1/accounts`              | `X-API-Key` (`accounts:read`)     | List merchant ledger accounts (paginated)                  |
| `GET`  | `/api/v1/accounts/{id}/balance` | `X-API-Key` (`accounts:read`)     | Derive account balance from posted ledger entries          |
| `GET`  | `/api/v1/accounts/{id}/entries` | `X-API-Key` (`accounts:read`)     | List posted ledger entries for an account                  |

## Quick Start

### Option 1: Docker Compose (Recommended)

Starts PostgreSQL 16 (with `payflow_migrator` and `payflow_app` roles initialized via `db/init/01-roles.sql`), runs SQL migrations, and starts the API on port `3000`:

```bash
docker compose up --build
```

### Option 2: Local Node.js 20 + PostgreSQL

**Prerequisites:** Node.js `20.19.x` (`< 21`), npm `>= 10`, and a running PostgreSQL instance.

1. Install dependencies and configure `.env`:

   ```bash
   npm install
   cp .env.example .env
   ```

   Update `DATABASE_URL`, `MIGRATION_DATABASE_URL`, and `JWT_SECRET` (32+ characters) in `.env`.

2. Run database migrations:

   ```bash
   npm run migrate
   ```

3. Provision a merchant, API key, and `ETB` payable ledger account:

   ```bash
   npm run provision -- --name "Acme Ethiopia" --env test
   # Optional custom scopes: --scopes payments:write,payments:read,transactions:read,accounts:read
   ```

   Save the printed `apiKey` and `payableAccountId`.

4. Start the server:
   ```bash
   npm run build && npm start
   # or for watch mode: npm run dev
   ```

## Quick Guide (`v1.0.0` API Walkthrough)

Export your provisioned credentials:

```bash
export API_KEY="<printed-api-key>"
export ACCOUNT_ID="<printed-payable-account-id>"
```

1. **Create a payment** (ETB `1000.00` = `100000` minor units):

   ```bash
   curl -s -X POST http://127.0.0.1:3000/api/v1/payments \
     -H "Content-Type: application/json" \
     -H "X-API-Key: $API_KEY" \
     -H "Idempotency-Key: idem-order-001" \
     -d '{"amount": 100000, "currency": "ETB", "reference": "order-001"}'
   ```

   - Re-sending the exact same request returns `201` with `X-Idempotent-Replayed: true` and no duplicate ledger posting.
   - Re-sending `idem-order-001` with a different `amount` or `reference` returns `409 Conflict`.

2. **Check account balance and ledger entries**:

   ```bash
   curl -s http://127.0.0.1:3000/api/v1/accounts/$ACCOUNT_ID/balance -H "X-API-Key: $API_KEY"
   curl -s http://127.0.0.1:3000/api/v1/accounts/$ACCOUNT_ID/entries -H "X-API-Key: $API_KEY"
   ```

3. **Deterministic simulation prefixes** (for testing lifecycle paths):
   - Default `reference` (e.g. `order-001`) -> `SUCCEEDED` + balanced receipt journal.
   - `FAIL_*` (e.g. `FAIL_order-002`) -> `FAILED` (no receipt journal posted).
   - `DEFER_*` (e.g. `DEFER_order-003`) -> remains `CREATED`, allowing cancellation via:
     ```bash
     curl -s -X POST http://127.0.0.1:3000/api/v1/payments/<payment-id>/cancel \
       -H "X-API-Key: $API_KEY"
     ```

4. **Swagger UI & Verification**:
   - Open `http://127.0.0.1:3000/docs` (or `http://127.0.0.1:3000/openapi.json`).
   - Run all checks:
     ```bash
     npm run typecheck
     npm run lint
     npm run openapi:lint
     npm test
     ```
     _(Set `TEST_DATABASE_URL` to target a specific PostgreSQL database for integration tests.)_

## Documentation

- Core Engine Spec: [PayFlow_v1.0.0_Core_Payment_Engine.md](docs/PayFlow_v1.0.0_Core_Payment_Engine.md)
- Foundation Spec: [PayFlow_v0.1.0_Foundation.md](docs/PayFlow_v0.1.0_Foundation.md)
- OpenAPI Specification: [openapi.yaml](docs/openapi.yaml)
- Local and automated testing: [testing.md](docs/testing.md)
- Postman collection: [PayFlow.postman_collection.json](postman/PayFlow.postman_collection.json)
- SQL migrations: `migrations/001_init_foundation.sql` through `migrations/003_remove_static_foundation_data.sql`

## Limitations

- Synthetic data and deterministic local simulation only; no live payment processing, external PSPs, refunds, settlement, webhooks, or regulatory readiness claims.
