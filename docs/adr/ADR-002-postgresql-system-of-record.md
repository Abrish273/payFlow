# ADR-002: PostgreSQL as the System of Record

**Status:** Accepted  
**Date:** 2026-12-01  
**Release:** v0.1.0

## Context
Payment processing and double-entry ledgering require strict ACID semantics, row-level locking, unique constraints for idempotency, and durable auditability.

## Decision
Use PostgreSQL as the sole primary data store accessed through `pg` with explicit connection pool limits, statement timeouts, SQL migrations (`schema_migrations`), and separate least-privilege roles (`payflow_migrator` for DDL, `payflow_app` for DML).

## Consequences
- **Positive:** Strong consistency, mature transactional isolation, and zero external cache/broker dependencies in v0.1.0.
- **Negative:** Application readiness depends on PostgreSQL availability (`/health/ready` returns `503` when unreachable).
