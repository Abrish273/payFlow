# Test plan

- Happy path: Create payment; post balanced ledger entries; replay idempotent requests; refund
- Failure path: Duplicate requests and concurrent refunds
- Acceptance: Replay same request; assert one posting and balanced ledger

Record actual command, output, environment and date after execution.
