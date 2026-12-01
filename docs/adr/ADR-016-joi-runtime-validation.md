# ADR-016: Joi for Runtime Configuration and Request Validation

**Status:** Accepted  
**Date:** 2026-12-01  
**Release:** v0.1.0

## Context
TypeScript types are erased at runtime. Both process environment variables and untrusted HTTP inputs (headers, params, query, JSON bodies) must be validated before reaching business logic.

## Decision
Use `joi` for fail-fast environment configuration validation at startup and route-level request validation in the HTTP router, rejecting unknown fields on request payloads and returning a consistent `VALIDATION_ERROR` envelope.

## Consequences
- **Positive:** Explicit runtime guarantees, detailed field-level error reporting, and zero secret leakage in config startup failures.
- **Negative:** Requires keeping Joi schemas synchronized with OpenAPI contracts via contract tests.
