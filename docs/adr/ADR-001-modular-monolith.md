# ADR-001: Modular Monolith Architecture

**Status:** Accepted  
**Date:** 2026-12-01  
**Release:** v0.1.0

## Context
PayFlow requires strong transactional guarantees across payment authorization, capture, ledger posting, and idempotency. Splitting the system into microservices before domain boundaries stabilize introduces distributed transactions, network latency, and operational complexity without immediate scaling benefits.

## Decision
Build PayFlow as a single deployable Node.js/TypeScript modular monolith with explicit internal module boundaries (`src/modules/*`) and shared infrastructure (`src/infrastructure/*`).

## Consequences
- **Positive:** Single-database ACID transactions, simpler local development, deterministic testing, and low operational overhead.
- **Negative:** Requires discipline to prevent cross-module coupling and maintain clean module interfaces.
- **Reversibility:** High; well-isolated modules can be extracted into separate services later if throughput demands it.
