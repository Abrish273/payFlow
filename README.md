# PayFlow Payment Engine

**Release:** `v0.1.0` (Application Foundation) | **Status:** Implemented & verified (foundation skeleton; payment business logic arrives in `v1.0.0`).

## Overview
PayFlow v0.1.0 establishes a secure, testable Node.js 20 + TypeScript + native `node:http` + PostgreSQL (`pg`) API foundation with:
- **Fail-fast Joi configuration** (`src/config/env.ts`) with explicit allowlist and secret-safe startup errors.
- **Native HTTP pipeline** (`src/infrastructure/http/`) with `X-Request-Id` propagation, bounded JSON body parsing (`413` / `415`), request deadlines (`408`), in-memory rate limiting (`429`), route-level Joi validation, and graceful connection draining.
- **Structured JSON logging** (`src/infrastructure/logging/logger.ts`) with automatic credential/payload redaction.
- **Consistent error envelope** (`src/shared/errors.ts`) hiding stack traces and internal details from client responses.
- **PostgreSQL infrastructure** (`src/infrastructure/database/`) with connection pool limits/timeouts, transactional helper (`withTransaction`), SQL migration runner (`schema_migrations`), and least-privilege role separation (`payflow_migrator` vs `payflow_app`).
- **Auth primitives** (`src/modules/auth/`) for HS256 admin JWT verification, constant-time merchant API-key verification, tenant context, and scope enforcement.
- **OpenAPI 3.1 & Swagger UI** (`docs/openapi.yaml`, `/openapi.json`, `/docs`), disabled in `production`.

## Endpoints (v0.1.0)
| Method | Path | Purpose |
|---|---|---|
| `GET` | `/health/live` | Process liveness (independent of PostgreSQL) |
| `GET` | `/health/ready` | Database readiness (`200` when up, `503` when unavailable) |
| `GET` | `/openapi.json` | OpenAPI 3.1.0 specification (when docs enabled) |
| `GET` | `/docs` | Swagger UI (when docs enabled) |

## Quick Start
1. Copy `.env.example` to `.env` and set required values.
2. Start PostgreSQL and run migrations, or use Docker Compose:
   ```bash
   docker compose up --build
   ```
3. Local development scripts:
   ```bash
   npm install
   npm run typecheck
   npm run lint
   npm run openapi:lint
   npm run build
   npm test
   ```

## Limitations
- This is the `v0.1.0` application foundation. No payment, ledger, or merchant provisioning routes are exposed yet (planned for `v1.0.0`).
- Not a deployable real-money payment product.
