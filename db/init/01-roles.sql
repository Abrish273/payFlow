-- Least-privilege role separation for PayFlow
-- Migrator role owns schema and runs DDL migrations.
-- App role has DML-only privileges (SELECT, INSERT, UPDATE, DELETE) on tables.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'payflow_migrator') THEN
    CREATE ROLE payflow_migrator LOGIN PASSWORD 'payflow_migrator_dev';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'payflow_app') THEN
    CREATE ROLE payflow_app LOGIN PASSWORD 'payflow_app_dev';
  END IF;
END
$$;

GRANT CONNECT ON DATABASE payflow TO payflow_migrator, payflow_app;
GRANT USAGE, CREATE ON SCHEMA public TO payflow_migrator;
GRANT USAGE ON SCHEMA public TO payflow_app;

ALTER DEFAULT PRIVILEGES FOR ROLE payflow_migrator IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO payflow_app;

ALTER DEFAULT PRIVILEGES FOR ROLE payflow_migrator IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO payflow_app;
