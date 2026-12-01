# PayFlow v1.0.0 — Core Payment Engine

Status: Proposed | Prerequisite: v0.1.0 release gate passed

## 1. Objective
Implement a merchant-scoped, locally simulated payment engine with atomic double-entry accounting. Initial currency: ETB, integer minor units. Retain Node.js, TypeScript, native HTTP, PostgreSQL, pg, Joi and Swagger UI. No external provider calls, refunds, settlement, webhooks or distributed infrastructure yet.

## 2. Architecture
```mermaid
flowchart LR
  Client[Merchant client] --> API[HTTP / Auth / Joi]
  Admin[Admin client] --> API
  API --> Payment[Payment service]
  API --> Query[Read services]
  Payment --> Idem[Idempotency]
  Payment --> Ledger[Ledger service]
  Payment --> Audit[Audit module]
  Payment --> Tx[Transaction-scoped repositories]
  Idem --> Tx
  Ledger --> Tx
  Audit --> Tx
  Query --> DB[(PostgreSQL)]
  Tx --> DB
```
Services own transaction boundaries. Ledger owns posting invariants. Repositories share a transaction-scoped client; do not issue independent commits inside financial operations.

## 3. Modules
| Module | Responsibility |
|---|---|
| Merchants/auth | Merchant status, credential lifecycle, admin scopes, tenant isolation |
| Payments | Create, retrieve, list, cancel before processing |
| Transactions | Immutable financial operation references and queries |
| Ledger/accounts | Account definitions, journal headers, postings, balances |
| Idempotency | Merchant/operation/key uniqueness and canonical payload fingerprint |
| Audit | Actor, action, target, timestamp and correlation ID |

## 4. Payment lifecycle
```mermaid
stateDiagram-v2
  [*] --> CREATED
  CREATED --> PROCESSING
  CREATED --> CANCELLED
  PROCESSING --> SUCCEEDED
  PROCESSING --> FAILED
```
Use deterministic local simulation. Only definitive success posts the receipt journal. Failure and cancellation do not create a successful receipt. Cancellation is permitted only in CREATED; if creation processes immediately, cancellation may not be available. Do not overwrite terminal state.

## 5. Database requirements
| Table | Key constraints / purpose |
|---|---|
| merchants | Primary key, status |
| api_keys | Merchant FK, unique key identifier, hashed secret, revocation |
| users | Admin identity and authorization metadata |
| payments | Merchant FK, positive amount, currency, status, reference |
| transactions | Payment FK, unique financial operation reference |
| ledger_accounts | Owner, account type, currency, unique account identity |
| journal_entries | Unique financial operation FK, posting timestamp |
| ledger_entries | Journal/account FK, positive amount, debit/credit direction |
| idempotency_keys | Unique merchant + operation + key, fingerprint, stored result/reference |
| audit_logs | Actor, target, action, timestamp, request ID |

Use BIGINT minor units or exact numeric storage; handle driver-returned integers safely. Limit JSON numeric input to safe integers. Ensure currency consistency and balanced journals at commit using a controlled posting path and database enforcement (e.g. deferred constraint trigger). Prevent updates/deletes of posted records by privileges and database controls. Index merchant-scoped queries and foreign keys.

```mermaid
erDiagram
  MERCHANTS ||--o{ PAYMENTS : owns
  MERCHANTS ||--o{ API_KEYS : authenticates
  PAYMENTS ||--o{ TRANSACTIONS : records
  TRANSACTIONS ||--o| JOURNAL_ENTRIES : posts
  JOURNAL_ENTRIES ||--|{ LEDGER_ENTRIES : contains
  LEDGER_ACCOUNTS ||--o{ LEDGER_ENTRIES : receives
  MERCHANTS ||--o{ IDEMPOTENCY_KEYS : scopes
```

## 6. Financial rules and concurrency
Example receipt of ETB 1,000 (100000 minor units): debit provider clearing asset 100000; credit merchant payable liability 100000. This is a simulated accounting model, not proof of funds movement.

- Balance debits and credits per currency for every posted journal.
- Commit payment outcome, transaction, journal, postings and idempotency result atomically.
- Derive balances from postings initially; any future projection must be transactionally consistent.
- Lock relevant rows in deterministic order; retry deadlocks/serialization failures within bounds.
- Same idempotency key and same canonical request returns stored result or operation reference; different payload returns 409.
- Corrections require compensating journals; never mutate posted entries.

```mermaid
sequenceDiagram
  participant C as Client
  participant P as Payment service
  participant D as PostgreSQL
  C->>P: POST payment + idempotency key
  P->>D: BEGIN / claim unique key
  P->>D: Create payment and simulate outcome
  P->>D: Record transaction and balanced journal on success
  P->>D: Persist result and COMMIT
  P-->>C: Payment result
```
Concurrent duplicate claims must resolve through database uniqueness, not a check-then-insert race. Roll back all writes on failure.

## 7. REST API and Swagger
| Method | Path |
|---|---|
| POST | `/api/v1/payments` |
| GET | `/api/v1/payments` |
| GET | `/api/v1/payments/{id}` |
| POST | `/api/v1/payments/{id}/cancel` |
| GET | `/api/v1/transactions` |
| GET | `/api/v1/transactions/{id}` |
| GET | `/api/v1/accounts` |
| GET | `/api/v1/accounts/{id}/balance` |
| GET | `/api/v1/accounts/{id}/entries` |

Use merchant API keys and resource-level authorization. Admin credential provisioning may initially use a controlled CLI rather than public endpoints. Paginate collections with bounded limits and stable ordering.

```ts
import Joi from 'joi';
export const createPayment = Joi.object({
  amount: Joi.number().integer().min(1).max(Number.MAX_SAFE_INTEGER).required(),
  currency: Joi.string().valid('ETB').required(),
  reference: Joi.string().trim().min(1).max(100).required()
}).unknown(false).prefs({ convert: false, abortEarly: false });
```

```yaml
# Merge into docs/openapi.yaml
/api/v1/payments:
  post:
    operationId: createPayment
    security: [{ MerchantKey: [] }]
    parameters:
      - name: Idempotency-Key
        in: header
        required: true
        schema: { type: string, minLength: 1, maxLength: 128 }
    requestBody:
      required: true
      content:
        application/json:
          schema:
            type: object
            additionalProperties: false
            required: [amount, currency, reference]
            properties:
              amount: { type: integer, minimum: 1, maximum: 9007199254740991 }
              currency: { type: string, enum: [ETB] }
              reference: { type: string, minLength: 1, maxLength: 100 }
          example: { amount: 10000, currency: ETB, reference: order-001 }
    responses:
      '201': { description: Payment created }
      '400': { description: Invalid input }
      '401': { description: Invalid credentials }
      '403': { description: Forbidden }
      '409': { description: Conflict }
```
Illustrative excerpt: define response schemas, replay behavior, pagination, errors and whitespace constraints; test Joi/OpenAPI parity. Keep Swagger UI current.

## 8. Implementation checklist
- [ ] Migrate merchant, payment, transaction, ledger, idempotency and audit tables.
- [ ] Implement credential provisioning and tenant-scoped queries.
- [ ] Implement ledger posting service and database invariants.
- [ ] Implement payment state machine, local simulation and idempotent creation.
- [ ] Implement read endpoints, cancellation and audit.
- [ ] Update Joi schemas, Swagger and integration tests.
- [ ] Complete ARC-01–10 and ADR-004–009.

## 9. Release gate
- [ ] Parallel identical requests produce one financial operation and one balanced journal.
- [ ] Different payload with same key returns 409.
- [ ] Failed transaction leaves no partial financial records.
- [ ] Unbalanced or cross-currency journal is rejected.
- [ ] Posted entries cannot be mutated.
- [ ] Invalid state transitions and cross-merchant access are denied.
- [ ] API contract and validation tests pass against PostgreSQL.

Next: v1.1.0. Synthetic data only; no live payment processing or regulatory readiness claim.
