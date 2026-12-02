# ADR-007: Tenant Isolation and Merchant API Key Lifecycle

**Status:** Accepted  
**Date:** 2026-12-02  
**Release:** v1.0.0

## Context
PayFlow is a multi-tenant payment engine where merchants must never read or mutate another merchant's payments, transactions, or ledger accounts.

## Decision
- Authenticate merchant requests using `X-API-Key` (`pf_<env>_<prefix>_<secret>`), storing only the `key_prefix` and SHA-256 `key_hash_hex` in `api_keys`, verified via constant-time comparison (`crypto.timingSafeEqual`) and active merchant status check.
- Scope every repository query and mutation by `merchant_id = ctx.auth.merchantId` and return `404 Not Found` when a resource does not exist for that merchant.
- Provision merchants, API keys, and initial `ETB` payable accounts atomically via a controlled CLI (`npm run provision`) rather than unauthenticated public endpoints.

## Consequences
- **Positive:** Prevents cross-tenant data leakage and avoids exposing unauthenticated onboarding endpoints.
- **Negative:** Requires CLI or future admin API for merchant onboarding.
- **Reversibility:** High; admin HTTP endpoints can wrap `provisionMerchant` later.
