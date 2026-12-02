# ADR-008: Deterministic Row Locking and Bounded Transaction Retries

**Status:** Accepted  
**Date:** 2026-12-02  
**Release:** v1.0.0

## Context
Concurrent ledger postings touching overlapping accounts (e.g., the shared `system:provider_clearing:ETB` account and merchant payable accounts) can cause deadlocks or serialization failures under load.

## Decision
- In `postJournal`, sort unique target `accountId` values ascending before executing `SELECT ... FROM ledger_accounts WHERE id = ANY($1::uuid[]) ORDER BY id ASC FOR UPDATE`.
- Wrap financial write operations in `withTransactionRetry`, which retries PostgreSQL SQLSTATE `40001` (`serialization_failure`) and `40P01` (`deadlock_detected`) up to 3 attempts with short backoff.

## Consequences
- **Positive:** Eliminates lock-order inversion deadlocks across multi-account postings and recovers cleanly from transient concurrency conflicts.
- **Negative:** Adds slight latency under heavy contention on the system clearing account.
- **Reversibility:** High; lock granularity or account sharding can be adjusted later if needed.
