# Data and interface design

## Candidate entities
- `payments`
- `ledger_entries`
- `idempotency_keys`
- `outbox`

## Candidate interfaces
POST /payments; POST /payments/{id}/refunds; GET /payments/{id}.

## Integrity and failure handling
Atomic transaction with unique idempotency key and locked balance.

Before implementation, specify field types, keys, state transitions, request/response schemas and error semantics for the selected slice. These are conceptual contracts, not a complete schema.
