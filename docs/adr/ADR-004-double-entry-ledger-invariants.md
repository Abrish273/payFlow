# ADR-004: Double-Entry Ledger and Database-Enforced Invariants

**Status:** Accepted  
**Date:** 2026-12-02  
**Release:** v1.0.0

## Context
Financial systems cannot rely solely on application-level checks to guarantee balanced accounting or immutability of posted records. A bug or ad-hoc SQL write could otherwise create unbalanced journals, cross-currency postings, or mutated historical entries.

## Decision
Model all financial movements using double-entry accounting (`journal_entries` + `ledger_entries`) with `BIGINT` minor units (`ETB`), and enforce invariants in PostgreSQL:
- `CHECK (amount > 0)` on postings.
- `BEFORE INSERT` trigger verifying `ledger_entries.currency = ledger_accounts.currency`.
- `DEFERRABLE INITIALLY DEFERRED` constraint triggers verifying every committed journal has at least 2 postings and `SUM(DEBIT) = SUM(CREDIT)` per currency.
- `BEFORE UPDATE OR DELETE` triggers blocking mutation of `transactions`, `journal_entries`, `ledger_entries`, and `audit_logs`.

## Consequences
- **Positive:** Accounting integrity and immutability are guaranteed at the storage engine boundary regardless of caller.
- **Negative:** Corrections require compensating journals rather than in-place updates; `BIGINT` values returned as strings by `pg` must be parsed safely via `parsePgBigInt`.
- **Reversibility:** Low; foundational to ledger correctness.
