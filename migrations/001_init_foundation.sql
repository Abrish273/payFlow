-- PayFlow v0.1.0 Foundation
-- Establishes migration history and foundation metadata.
-- Financial/merchant tables arrive in v1.0.0.

CREATE TABLE IF NOT EXISTS foundation_metadata (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  service_name TEXT NOT NULL,
  foundation_version TEXT NOT NULL,
  initialized_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO foundation_metadata (id, service_name, foundation_version)
VALUES (1, 'payflow-payment-engine', '0.1.0')
ON CONFLICT (id) DO NOTHING;
