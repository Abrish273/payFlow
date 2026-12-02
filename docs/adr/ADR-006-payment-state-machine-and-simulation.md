# ADR-006: Payment Lifecycle State Machine and Deterministic Local Simulation

**Status:** Accepted  
**Date:** 2026-12-02  
**Release:** v1.0.0

## Context
PayFlow v1.0.0 operates without external payment service providers while still needing realistic, deterministic lifecycle transitions (`CREATED`, `PROCESSING`, `SUCCEEDED`, `FAILED`, `CANCELLED`) and strict protection against invalid state transitions.

## Decision
Enforce valid transitions both in `PaymentService` and via a PostgreSQL `BEFORE UPDATE` trigger (`enforce_payment_state_transition`) on `payments`:
- `CREATED` -> `PROCESSING` | `CANCELLED`
- `PROCESSING` -> `SUCCEEDED` | `FAILED`
- Terminal states (`SUCCEEDED`, `FAILED`, `CANCELLED`) cannot transition further.
Use a deterministic local simulator (`simulatePaymentProcessing`) driven by the payment `reference` (`DEFER_` stays `CREATED` for cancellation flows, `FAIL_` transitions to `FAILED` without a receipt journal, all others transition to `SUCCEEDED` and post the receipt journal).

## Consequences
- **Positive:** Deterministic, reproducible tests and demos with zero external network dependencies.
- **Negative:** Real asynchronous PSP callbacks are deferred to v1.1.0+.
- **Reversibility:** High; `PaymentSimulator` can be swapped for an async provider adapter later.
