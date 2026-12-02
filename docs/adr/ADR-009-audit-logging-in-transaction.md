# ADR-009: Transaction-Scoped Append-Only Audit Logging

**Status:** Accepted  
**Date:** 2026-12-02  
**Release:** v1.0.0

## Context
Every state-changing financial or administrative action (merchant provisioning, payment creation, success, failure, cancellation) requires a tamper-evident audit trail correlated to the originating HTTP request.

## Decision
Write `audit_logs` records inside the same database transaction as the business operation (`recordAuditLog(client, ...)`), capturing `actor_type`, `actor_id`, `merchant_id`, `action`, `target_type`, `target_id`, `request_id` (from `X-Request-Id`), and structured `metadata`. Protect `audit_logs` with the `prevent_posted_record_mutation` trigger.

## Consequences
- **Positive:** Audit records are atomically consistent with state changes—rolled-back operations leave no phantom audit entries, and committed operations are always audited.
- **Negative:** Increases write volume per transaction by one `INSERT`.
- **Reversibility:** Medium; can be complemented by log shipping in future releases.
