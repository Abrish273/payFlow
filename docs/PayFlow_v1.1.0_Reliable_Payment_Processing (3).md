# PayFlow v1.1.0 — Reliable Payment Processing

Status: Proposed | Prerequisite: v1.0.0 release gate passed

## 1. Objective
Extend the core engine with asynchronous simulated provider integration, durable work, callbacks and merchant webhooks. Retain the modular monolith, PostgreSQL, Joi and Swagger. API and worker may run as separate processes from the same codebase. No Kafka, Redis, refunds, reconciliation or live banking integration.

## 2. Architecture
```mermaid
flowchart LR
  Client --> API[PayFlow API]
  API --> DB[(PostgreSQL: payments / ledger / outbox)]
  DB -->|Claim jobs| Worker[Background worker]
  Worker -->|Stable operation key| Provider[Simulated provider]
  Provider -->|Signed callback| API
  Worker -->|Signed event| Merchant[Merchant webhook receiver]
  Worker -->|Persist outcome| DB
```

## 3. Modules
| Module | Responsibilities |
|---|---|
| Providers | Adapter interface; mock success, failure, timeout and ambiguous outcomes; status lookup |
| Payment attempts | Durable provider operation identifiers, attempt status and references |
| Outbox | Atomic event persistence, job leases, retry schedule and terminal failure |
| Worker | Claim, dispatch, recover and finalize jobs; graceful shutdown |
| Provider callbacks | Signature verification, deduplication, legal state transitions |
| Webhooks | Endpoint configuration, signed delivery, retries, inspection and controlled replay |

## 4. Database additions
| Table | Requirements |
|---|---|
| payment_attempts | Payment FK, stable provider operation key, status, provider reference, attempt metadata |
| outbox_events | Event ID, type, aggregate ID, payload, status, attempts, available_at, lease token/expiry |
| provider_events | Unique provider + event ID, processing result, received timestamp |
| webhook_endpoints | Merchant FK, HTTPS URL, event subscriptions, protected signing secret, status |
| webhook_deliveries | Unique event + endpoint, status, attempts, next retry, response metadata |

Index due jobs and expired leases. Store signing secrets securely; redact payloads and headers in logs. Preserve existing ledger constraints and merchant scoping. Use backward-compatible migrations and retain v1.0.0 financial records.

## 5. Processing and atomicity
```mermaid
sequenceDiagram
  participant C as Merchant
  participant A as API
  participant D as PostgreSQL
  participant W as Worker
  participant P as Provider
  C->>A: Create payment + idempotency key
  A->>D: Atomic payment + outbox + idempotency commit
  A-->>C: Accepted payment reference
  W->>D: Claim job and persist attempt
  W->>P: Charge with stable provider operation key
  P-->>W: Confirmed result or unknown
  W->>D: Atomic confirmed outcome + ledger + notification event
  W->>D: Finalize job using lease token
```
Do not hold database locks during remote calls. Claim work in short transactions using `FOR UPDATE SKIP LOCKED` and leases. Use lease fencing when finalizing. On definitive success, post exactly one journal and enqueue notification atomically. On definitive failure, mark failed without a receipt journal. Unknown outcomes remain PROCESSING and require provider status lookup or safe retry using the same provider operation key. Never retry an ambiguous charge with a new key.

## 6. Reliability rules
- At-least-once job and webhook delivery; idempotent consumers, not a claim of exactly-once transport.
- Bounded exponential backoff with jitter, request deadlines and configurable retry limits.
- Recover expired leases after worker crashes. Persist provider operation identity before dispatch.
- Deduplicate callbacks and verify signature/timestamp over raw body before processing. Reject illegal transitions and alert on conflicting terminal outcomes.
- Merchant webhook events have stable IDs, timestamp and HMAC signature; receivers deduplicate by event ID.
- Retry transient network failures, 429 and appropriate 5xx responses; terminal failures require authorized inspection/replay.
- Validate webhook URLs, block private/link-local/loopback destinations, enforce egress policy and prevent redirect/DNS-rebinding bypasses. Local test receivers require an explicit isolated test configuration.

## 7. REST API and Swagger changes
| Method | Path | Purpose |
|---|---|---|
| POST | `/api/v1/payments` | Persist payment and schedule processing |
| POST | `/api/v1/webhook-endpoints` | Register merchant endpoint |
| GET | `/api/v1/webhook-deliveries` | Merchant-scoped delivery history |
| POST | `/api/v1/provider-callbacks/mock` | Verified simulated provider callback |

Preserve existing `/api/v1` endpoints. The proposed v1.0 contract returns a created payment resource; v1.1 should continue returning 201 with the resource and current status rather than silently changing to 202. Clients must not assume creation means successful payment. If an existing implementation guarantees synchronous success, explicitly migrate or version that contract. Operational replay may use a restricted CLI initially.

```ts
import Joi from 'joi';
export const webhookEndpoint = Joi.object({
  url: Joi.string().uri({ scheme: ['https'] }).max(2048).required(),
  events: Joi.array().items(Joi.string().valid('payment.succeeded', 'payment.failed'))
    .min(1).unique().required()
}).unknown(false).prefs({ convert: false, abortEarly: false });
```
Joi URL syntax validation does not replace SSRF protections.

```yaml
# Merge into docs/openapi.yaml
/api/v1/webhook-endpoints:
  post:
    operationId: createWebhookEndpoint
    security: [{ MerchantKey: [] }]
    requestBody:
      required: true
      content:
        application/json:
          schema:
            type: object
            additionalProperties: false
            required: [url, events]
            properties:
              url: { type: string, format: uri, pattern: '^https://', maxLength: 2048 }
              events:
                type: array
                minItems: 1
                uniqueItems: true
                items: { type: string, enum: [payment.succeeded, payment.failed] }
    responses:
      '201': { description: Endpoint registered }
      '400': { description: Invalid input }
      '401': { description: Invalid credentials }
      '403': { description: Forbidden }
```
Expand the illustrative contract with response schemas, provider callback authentication, webhook event schemas, signature headers, examples, retry semantics and error responses. Add OpenAPI 3.1 `webhooks` definitions for outgoing notifications. Verify Joi/OpenAPI parity in CI and keep Swagger UI updated.

## 8. Worker and operational design
Configure polling interval, batch size, lease duration, concurrency, provider deadlines and retry limits via Joi-validated environment configuration. Monitor pending job age, failed jobs, ambiguous payments, delivery failure rate and pool saturation. Use structured correlation IDs. Stop claiming work on shutdown and allow bounded completion or lease recovery.

## 9. Implementation checklist
- [ ] Add provider, attempt, outbox and webhook migrations.
- [ ] Implement mock provider adapter and stable operation keys.
- [ ] Change payment orchestration to atomic outbox scheduling.
- [ ] Implement worker claim, fencing, retry and recovery.
- [ ] Implement callback verification and idempotent outcome finalization.
- [ ] Implement merchant webhook signing, safe delivery and inspection/replay.
- [ ] Update Joi schemas, OpenAPI, Swagger UI and Docker Compose worker service.
- [ ] Complete ARC-11–15 and ADR-010–012.

## 10. Release gate
- [ ] Crash after commit does not lose a job.
- [ ] Crash after provider success but before local commit does not duplicate charge or journal.
- [ ] Duplicate and concurrent callbacks produce one financial effect.
- [ ] Expired lease recovers; stale worker cannot finalize another worker's claim.
- [ ] Timeout remains recoverable without unsafe recharging.
- [ ] Webhook retry and authorized replay retain stable event identity.
- [ ] Invalid signatures and unsafe endpoint destinations are rejected.
- [ ] v1.0 financial invariants and API compatibility tests still pass.

Next: v1.2.0 (refunds, reconciliation and reporting). Actual provider contracts, throughput, SLAs and compliance remain unresolved. This release uses synthetic data only.
