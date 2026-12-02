# PayFlow v1.0.0 — Architecture Reference (ARC-01 to ARC-10)

## ARC-01: System Context and Scope Boundary
PayFlow v1.0.0 is a single-node, merchant-scoped Core Payment Engine operating in `ETB` integer minor units. It simulates payment processing locally without external PSP calls, refunds, settlement, webhooks, or distributed message brokers.

## ARC-02: Modular Monolith and Transaction Ownership
- **Services** (`PaymentService`, `MerchantService`) own database transaction boundaries via `withTransaction` / `withTransactionRetry`.
- **Domain & Repositories** (`idempotency`, `ledger.service`, `transaction.repository`, `audit.repository`) accept a transaction-scoped `PoolClient` and never issue independent `BEGIN`/`COMMIT` calls inside financial operations.

## ARC-03: Domain Data Model
Ten core tables in PostgreSQL (`migrations/002_v1_core_payment_engine.sql`):
`merchants`, `api_keys`, `users`, `payments`, `transactions`, `ledger_accounts`, `journal_entries`, `ledger_entries`, `idempotency_keys`, `audit_logs`.
All merchant-scoped tables index `(merchant_id, created_at DESC, id DESC)` for bounded, deterministic pagination.

## ARC-04: Double-Entry Ledger and Derived Balances
- Each `PAYMENT_RECEIPT` for a `SUCCEEDED` payment posts one balanced `journal_entries` row with two `ledger_entries`:
  - `DEBIT` `system:provider_clearing:ETB` (`PROVIDER_CLEARING`, asset)
  - `CREDIT` `merchant:<id>:payable:ETB` (`MERCHANT_PAYABLE`, liability)
- Account balances are derived directly from `ledger_entries` (`creditsTotal - debitsTotal` for liability accounts; `debitsTotal - creditsTotal` for asset accounts).

## ARC-05: Payment Lifecycle State Machine
States: `CREATED` -> `PROCESSING` -> `SUCCEEDED` | `FAILED`, and `CREATED` -> `CANCELLED`.
Terminal states (`SUCCEEDED`, `FAILED`, `CANCELLED`) are immutable. Deterministic local simulation (`payment.simulator.ts`) routes `DEFER_` references to `CREATED`, `FAIL_` references to `FAILED`, and all other valid references to `SUCCEEDED`.

## ARC-06: Idempotency and Concurrency Control
`POST /api/v1/payments` requires `Idempotency-Key` (1–128 non-blank characters). Claims are resolved via `UNIQUE (merchant_id, operation, idempotency_key)` + `SELECT ... FOR UPDATE` + SHA-256 canonical payload fingerprinting. Identical replays return `201` with `X-Idempotent-Replayed: true`; payload mismatches return `409 Conflict`.

## ARC-07: Database-Enforced Financial Invariants
- `trg_payments_state_transition`: blocks invalid state transitions and terminal overwrites.
- `trg_ledger_entries_currency`: ensures entry currency matches account currency.
- `trg_journal_entries_require_postings` & `trg_ledger_entries_balanced`: deferred constraint triggers enforcing >= 2 postings and `SUM(DEBIT) = SUM(CREDIT)` per currency at `COMMIT`.
- `trg_*_immutable`: blocks `UPDATE` and `DELETE` on `transactions`, `journal_entries`, `ledger_entries`, and `audit_logs`.

## ARC-08: Authentication, Authorization, and Tenant Isolation
Merchant API keys (`X-API-Key`) are verified in constant time against SHA-256 hashes in `api_keys` joined with `merchants.status = 'ACTIVE'`. Endpoints enforce granular scopes (`payments:write`, `payments:read`, `transactions:read`, `accounts:read`) and filter every query by `ctx.auth.merchantId`.

## ARC-09: REST API Contract, Joi Strictness, and OpenAPI Parity
All 9 `/api/v1/*` endpoints are documented in `docs/openapi.yaml` (OpenAPI 3.1.0) and served via Swagger UI (`/docs`). Request bodies enforce `convert: false`, `unknown(false)`, `Number.MAX_SAFE_INTEGER` upper bounds, and whitespace rejection on `reference`, verified by automated parity tests (`tests/unit/openapi-parity.test.ts`).

## ARC-10: Audit Trail and Atomic Rollback Guarantees
Every business state change records an append-only `audit_logs` row with `request_id` correlation inside the same ACID transaction. Any validation, invariant, or database failure rolls back all writes, leaving zero partial financial or audit records.
