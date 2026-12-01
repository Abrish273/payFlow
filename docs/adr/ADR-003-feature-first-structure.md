# ADR-003: Feature-First Module Structure

**Status:** Accepted  
**Date:** 2026-12-01  
**Release:** v0.1.0

## Context
Layer-based folder structures (`controllers/`, `services/`, `repositories/`) scatter a single domain capability across the codebase as features grow.

## Decision
Organize domain capabilities under `src/modules/<feature>/` (e.g., `auth/`, `health/`, and future `payments/`, `ledger/`), while keeping cross-cutting concerns in `src/infrastructure/` (`http/`, `database/`, `logging/`), `src/config/`, `src/bootstrap/`, and `src/shared/`.

## Consequences
- **Positive:** High cohesion per domain feature and clear ownership boundaries.
- **Negative:** Cross-cutting infrastructure must remain strictly domain-agnostic.
