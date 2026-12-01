# Scope

## In scope
Create payment; post balanced ledger entries; replay idempotent requests; refund.

## Explicit exclusions
Real payment rails, card data, settlement integrations.

## Acceptance
Replay same request; assert one posting and balanced ledger.

## Stop rule
Do not expand beyond this vertical slice. Design-only work requires a reviewed scenario, not executable code.
