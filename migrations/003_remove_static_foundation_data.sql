-- PayFlow v1.0.0 — Remove unnecessary static foundation metadata table and seed row.
-- Migration history remains tracked in schema_migrations.

DROP TABLE IF EXISTS foundation_metadata;
