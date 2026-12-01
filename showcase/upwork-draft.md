# PayFlow Payment Engine | MVP portfolio case study

I designed this portfolio concept to address merchant payment processing. The proposed scope covers create payment; post balanced ledger entries; replay idempotent requests; refund. The key engineering challenge is duplicate requests and concurrent refunds; the proposed approach uses atomic transaction with unique idempotency key and locked balance.

**Publication gate:** revise to reflect actual completed work, add architecture screenshot and verified evidence. Do not claim client work, production traffic or benchmark results without evidence.
