# ADR-017: OpenAPI 3.1 Contract-First Documentation and Swagger UI

**Status:** Accepted  
**Date:** 2026-12-01  
**Release:** v0.1.0

## Context
API consumers and reviewers need an accurate, machine-readable contract alongside interactive documentation that stays aligned with the running HTTP server.

## Decision
Maintain the API specification in `docs/openapi.yaml` (OpenAPI 3.1.0), lint it in CI with `@redocly/cli`, serve it at `/openapi.json`, and expose Swagger UI at `/docs` (disabled in `production` by default). Verify contract parity in integration tests.

## Consequences
- **Positive:** Single source of truth for endpoints, schemas, security schemes, and error envelopes.
- **Negative:** Endpoint additions require updating `docs/openapi.yaml` alongside route handlers.
