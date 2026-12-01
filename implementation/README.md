# Implementation brief (not code)

Build only: Create payment; post balanced ledger entries; replay idempotent requests; refund.

Acceptance: Replay same request; assert one posting and balanced ledger.

Use local fixtures and a single command to run tests. Reuse starter only where helpful. No live credentials.
