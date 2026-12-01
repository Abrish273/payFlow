# Architecture

Conceptual dependency/processing sketch (not a deployed topology).

```mermaid
flowchart LR
  N0["Payment API"]
  N1["Transaction service"]
  N2["PostgreSQL ledger"]
  N3["Outbox worker"]
  N0 --> N1
  N1 --> N2
  N2 --> N3
```

## Decision record
**Risk:** Duplicate requests and concurrent refunds.

**Proposed decision:** Atomic transaction with unique idempotency key and locked balance.

**Alternative:** simpler synchronous or manual processing where applicable; evaluate operational cost against reliability requirements.

**Validation:** Replay same request; assert one posting and balanced ledger.

## Operational boundary
Use synthetic data, local dependencies, least privilege, structured logs and bounded timeouts where applicable. Capacity and availability targets require client workload discovery.
