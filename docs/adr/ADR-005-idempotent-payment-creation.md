# ADR-005: Atomic Idempotency via Unique Constraint and Canonical Fingerprinting

**Status:** Accepted  
**Date:** 2026-12-02  
**Release:** v1.0.0

## Context
Clients retrying timed-out `POST /api/v1/payments` requests—or sending concurrent duplicate requests—must not create duplicate payments or double-post to the ledger. A naive check-then-insert pattern suffers from race conditions under concurrency.

## Decision
Enforce idempotency inside the same PostgreSQL transaction as payment creation using `idempotency_keys` with `UNIQUE (merchant_id, operation, idempotency_key)`:
1. Claim the key with `INSERT ... ON CONFLICT DO NOTHING RETURNING id`.
2. On conflict, `SELECT ... FOR UPDATE` on the existing row to serialize against any in-flight transaction.
3. Compare SHA-256 canonical JSON fingerprints (`computeRequestFingerprint`): mismatch returns `409 Conflict`; match returns the stored response with `X-Idempotent-Replayed: true`.

## Consequences
- **Positive:** Eliminates check-then-insert races; guarantees one financial operation per idempotency key.
- **Negative:** Concurrent identical requests block briefly on row lock until the first transaction commits or rolls back.
- **Reversibility:** Medium; can be extended with TTL cleanup in future releases.
