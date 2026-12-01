# PayFlow v0.1.0 — Application Foundation

Status: Proposed implementation specification | Prerequisites: None

## 1. Objective and scope
Build a secure, testable API skeleton using Node.js LTS, TypeScript, native HTTP, PostgreSQL and `pg`. Use Joi for runtime validation and OpenAPI 3.1 with Swagger UI for API documentation. No payment business logic, external broker, Redis or Kubernetes.

## 2. Architecture
```mermaid
flowchart TB
  Client --> HTTP[Native HTTP server]
  HTTP --> Middleware[Request ID / limits / authentication]
  Middleware --> Router[Router and authorization]
  Router --> Joi[Joi validation]
  Joi --> Handler[Controller / service]
  Handler --> Pool[pg connection pool]
  Pool --> DB[(PostgreSQL)]
  Router --> Docs[Swagger UI / OpenAPI]
  HTTP -.-> Logs[Structured JSON logs]
```

## 3. Functional and engineering requirements
| Module | Requirements |
|---|---|
| Configuration | Joi environment schema; fail fast; no hardcoded secrets; document `.env.example` |
| HTTP | Routing, bounded request body, deadlines, content-type checks, graceful shutdown |
| Database | Connection pool, startup connectivity check, migrations, transaction helper, readiness query |
| Security | Merchant API-key and admin JWT verification primitives, scoped permissions, tenant context, rate limiting |
| Validation | Joi schemas for environment, headers, body, query and route parameters; reject unknown fields where appropriate |
| Errors | Consistent JSON error envelope; no stack traces or secrets in client responses |
| Logging | Request ID, duration, status, redaction of credentials and sensitive payloads |
| Documentation | OpenAPI 3.1, Swagger UI, README, ADRs |
| Delivery | Docker, Docker Compose, GitHub Actions, typecheck, lint, tests |

## 4. Repository structure
```text
src/
  bootstrap/
  config/
  infrastructure/
    database/
    http/
    logging/
  modules/auth/
  shared/
  app.ts
  server.ts
migrations/
tests/
docs/openapi.yaml
docs/adr/
.env.example
Dockerfile
docker-compose.yml
package.json
README.md
```

## 5. Configuration and Joi
```ts
import Joi from 'joi';
const schema = Joi.object({
  NODE_ENV: Joi.string().valid('development', 'test', 'production').required(),
  PORT: Joi.number().integer().min(1).max(65535).required(),
  HOST: Joi.string().required(),
  DATABASE_URL: Joi.string().uri({ scheme: ['postgres', 'postgresql'] }).required(),
  JWT_SECRET: Joi.string().min(32).required(),
  REQUEST_TIMEOUT_MS: Joi.number().integer().positive().required()
}).unknown(true);
const { error, value } = schema.validate(process.env, { abortEarly: false });
if (error) throw new Error('Invalid application configuration');
```
Use an explicit allowlist when constructing the application config from `value`. Do not log environment values. Use high-entropy secrets and verify JWT algorithm, issuer, audience and expiration. Credential persistence and merchant provisioning arrive in v1.0.0; do not expose protected business routes before then.

## 6. API and Swagger
| Method | Path | Purpose |
|---|---|---|
| GET | `/health/live` | Process liveness |
| GET | `/health/ready` | Database readiness; 503 when unavailable |
| GET | `/docs` | Swagger UI |
| GET | `/openapi.json` | OpenAPI specification |

```yaml
openapi: 3.1.0
info:
  title: PayFlow API
  version: 0.1.0
paths:
  /health/live:
    get:
      operationId: liveness
      responses:
        '200': { description: Process alive }
  /health/ready:
    get:
      operationId: readiness
      responses:
        '200': { description: Ready }
        '503': { description: Not ready }
components:
  securitySchemes:
    MerchantKey: { type: apiKey, in: header, name: X-API-Key }
    AdminBearer: { type: http, scheme: bearer, bearerFormat: JWT }
```
This is a starter contract. Add response schemas and examples, lint in CI, and test implementation parity. Protect or disable interactive docs in production. Product release versions are independent of `/api/v1`.

## 7. Database and operations
Use a dedicated application role with least privilege and a separate migration role. Establish migration history; no financial tables required yet. Configure pool limits and connection/query timeouts. On shutdown, stop accepting traffic, drain requests within a deadline, then close the pool. Readiness must fail when the database is unavailable; liveness should not depend on it.

## 8. Implementation checklist
- [ ] Bootstrap TypeScript and scripts; pin dependencies and supported runtime.
- [ ] Implement configuration, logger, error envelope and HTTP pipeline.
- [ ] Implement database pool, migrations and transaction helper.
- [ ] Implement health endpoints and authentication/authorization primitives.
- [ ] Integrate Joi, OpenAPI and Swagger UI.
- [ ] Add Docker Compose, CI, unit and PostgreSQL integration tests.
- [ ] Record ADR-001–003 and ADR-016–017 (modular monolith, PostgreSQL, feature-first, Joi, OpenAPI).

## 9. Release gate
- [ ] Invalid configuration prevents startup without exposing secrets.
- [ ] Database readiness reflects connectivity; shutdown drains resources.
- [ ] Invalid inputs and oversized bodies are rejected consistently.
- [ ] Authentication primitives reject invalid/expired credentials.
- [ ] Swagger loads and contract tests pass.
- [ ] Clean checkout builds, migrates and passes CI.

Next: v1.0.0. This is a foundation release, not a deployable real-money payment product.
