# PayFlow Testing Guide

## Prerequisites

Use Node.js `20.19.x`, npm `>=10`, and PostgreSQL 16. The integration suite applies migrations and writes merchant/payment data, so point `TEST_DATABASE_URL` only at a disposable test database, never production.

For a local stack, start PostgreSQL and the API with Docker Compose:

```bash
docker compose up --build
```

The API listens at `http://127.0.0.1:3000`. To provision an API key and payable account for manual or Postman tests:

```bash
npm run provision -- --name "Postman Test Merchant" --env test
```

Copy the printed `apiKey` and `payableAccountId` values. Provisioning is a CLI operation, not an HTTP endpoint. The default key has `payments:write`, `payments:read`, `transactions:read`, and `accounts:read` scopes.

## Postman

Import `postman/PayFlow.postman_collection.json`. Set the collection variables `apiKey` and `payableAccountId` from the provision output; leave `baseUrl` at its default unless the server is on another host or port. Run the collection in order. It exercises every public application/API route, chains the created payment and transaction IDs, and covers successful, failed, deferred/cancelled, replayed, and conflicting payment requests, plus validation and unauthenticated responses.

The collection creates reusable idempotency keys on its first run. To start a fresh test sequence, clear the `successIdempotencyKey`, `failureIdempotencyKey`, and `deferredIdempotencyKey` collection variables before running it again.

For the scope-denial path, provision a separate restricted key and send a write request with it:

```bash
npm run provision -- --name "Postman Read Only" --env test --scopes payments:read
```

Using that key for `POST /api/v1/payments` should return `403 FORBIDDEN`. A key issued by a prior run may be revoked only through the merchant service; there is no public merchant administration endpoint.

## Automated Checks

Run static checks and unit tests:

```bash
npm ci
npm run typecheck
npm run lint
npm run openapi:lint
npm run build
npm run test:unit
```

Run integration tests against an isolated PostgreSQL database:

```bash
export TEST_DATABASE_URL="postgres://payflow_test:payflow_test_password@127.0.0.1:5432/payflow_test"
npm run test:integration
```

The integration suite verifies migration idempotency and removal of the obsolete foundation metadata table, health and docs routes, API auth/scope and tenant isolation, idempotency, payment lifecycle, and double-entry ledger constraints. `npm test` runs both unit and integration suites; it also needs the test database available.

## Manual API Checks

Set the provisioned values in your shell:

```bash
export BASE_URL="http://127.0.0.1:3000"
export API_KEY="<api-key-from-provision>"
export ACCOUNT_ID="<payable-account-id-from-provision>"
```

Check service health and the interactive API docs:

```bash
curl -i "$BASE_URL/health/live"
curl -i "$BASE_URL/health/ready"
curl -i "$BASE_URL/openapi.json"
curl -i "$BASE_URL/docs"
```

Create one payment, then inspect its payment, transaction, account balance, and ledger entries. Amounts are positive integer ETB minor units (`100000` means ETB 1,000.00):

```bash
curl -i -X POST "$BASE_URL/api/v1/payments" \
  -H "Content-Type: application/json" \
  -H "X-API-Key: $API_KEY" \
  -H "Idempotency-Key: manual-order-001" \
  -d '{"amount":100000,"currency":"ETB","reference":"manual-order-001"}'

curl -i "$BASE_URL/api/v1/payments?limit=20&offset=0" -H "X-API-Key: $API_KEY"
curl -i "$BASE_URL/api/v1/transactions?limit=20&offset=0" -H "X-API-Key: $API_KEY"
curl -i "$BASE_URL/api/v1/accounts" -H "X-API-Key: $API_KEY"
curl -i "$BASE_URL/api/v1/accounts/$ACCOUNT_ID/balance" -H "X-API-Key: $API_KEY"
curl -i "$BASE_URL/api/v1/accounts/$ACCOUNT_ID/entries?limit=20&offset=0" -H "X-API-Key: $API_KEY"
```

Use the returned payment `id` and `transactionId` with `GET /api/v1/payments/{id}` and `GET /api/v1/transactions/{id}`. Use a unique `Idempotency-Key` for each new request; replay an identical request to verify `X-Idempotent-Replayed: true`, or change its payload to verify `409 CONFLICT`.

The local simulator recognizes `FAIL_` references as failed payments (without a receipt journal) and `DEFER_` references as `CREATED`; cancel a deferred payment with `POST /api/v1/payments/{id}/cancel`. These prefixes are deterministic test behavior, not real processor outcomes.

Other useful negative checks: omit `X-API-Key` for `401`, use a key without the required scope for `403`, request another merchant's resource for `404`, pass `limit=0` or a non-UUID resource ID for `400`, and request readiness while PostgreSQL is unavailable for `503`.
