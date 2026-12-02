-- PayFlow v1.0.0 — Core Payment Engine
-- Establishes merchant, credential, payment, transaction, double-entry ledger,
-- idempotency, and audit tables along with database-enforced invariants.

CREATE TABLE IF NOT EXISTS merchants (
  id UUID PRIMARY KEY,
  name TEXT NOT NULL CHECK (char_length(trim(name)) > 0),
  status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'SUSPENDED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS api_keys (
  id UUID PRIMARY KEY,
  merchant_id UUID NOT NULL REFERENCES merchants(id),
  key_prefix TEXT NOT NULL UNIQUE,
  key_hash_hex TEXT NOT NULL CHECK (char_length(key_hash_hex) = 64),
  scopes TEXT[] NOT NULL,
  revoked_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_api_keys_merchant_id ON api_keys (merchant_id);

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL CHECK (role IN ('ADMIN', 'OPERATOR', 'AUDITOR')),
  scopes TEXT[] NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'DISABLED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS payments (
  id UUID PRIMARY KEY,
  merchant_id UUID NOT NULL REFERENCES merchants(id),
  amount BIGINT NOT NULL CHECK (amount > 0),
  currency TEXT NOT NULL CHECK (currency IN ('ETB')),
  reference TEXT NOT NULL CHECK (char_length(trim(reference)) > 0),
  status TEXT NOT NULL CHECK (status IN ('CREATED', 'PROCESSING', 'SUCCEEDED', 'FAILED', 'CANCELLED')),
  failure_code TEXT NULL,
  failure_message TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_payments_merchant_created ON payments (merchant_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_payments_merchant_reference ON payments (merchant_id, reference);

CREATE TABLE IF NOT EXISTS transactions (
  id UUID PRIMARY KEY,
  payment_id UUID NOT NULL REFERENCES payments(id),
  merchant_id UUID NOT NULL REFERENCES merchants(id),
  operation_type TEXT NOT NULL CHECK (operation_type IN ('PAYMENT_RECEIPT')),
  reference TEXT NOT NULL UNIQUE,
  amount BIGINT NOT NULL CHECK (amount > 0),
  currency TEXT NOT NULL CHECK (currency IN ('ETB')),
  status TEXT NOT NULL CHECK (status IN ('SUCCEEDED', 'FAILED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_transactions_payment_id ON transactions (payment_id);
CREATE INDEX IF NOT EXISTS idx_transactions_merchant_created ON transactions (merchant_id, created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS ledger_accounts (
  id UUID PRIMARY KEY,
  merchant_id UUID NULL REFERENCES merchants(id),
  owner_type TEXT NOT NULL CHECK (owner_type IN ('SYSTEM', 'MERCHANT')),
  account_type TEXT NOT NULL CHECK (account_type IN ('PROVIDER_CLEARING', 'MERCHANT_PAYABLE')),
  currency TEXT NOT NULL CHECK (currency IN ('ETB')),
  account_code TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_ledger_account_owner CHECK (
    (owner_type = 'SYSTEM' AND merchant_id IS NULL)
    OR (owner_type = 'MERCHANT' AND merchant_id IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_ledger_accounts_merchant_currency ON ledger_accounts (merchant_id, currency);

CREATE TABLE IF NOT EXISTS journal_entries (
  id UUID PRIMARY KEY,
  transaction_id UUID NOT NULL UNIQUE REFERENCES transactions(id),
  description TEXT NOT NULL,
  posted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ledger_entries (
  id UUID PRIMARY KEY,
  journal_entry_id UUID NOT NULL REFERENCES journal_entries(id),
  account_id UUID NOT NULL REFERENCES ledger_accounts(id),
  amount BIGINT NOT NULL CHECK (amount > 0),
  direction TEXT NOT NULL CHECK (direction IN ('DEBIT', 'CREDIT')),
  currency TEXT NOT NULL CHECK (currency IN ('ETB')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ledger_entries_journal_id ON ledger_entries (journal_entry_id);
CREATE INDEX IF NOT EXISTS idx_ledger_entries_account_created ON ledger_entries (account_id, created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS idempotency_keys (
  id UUID PRIMARY KEY,
  merchant_id UUID NOT NULL REFERENCES merchants(id),
  operation TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_fingerprint TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('IN_PROGRESS', 'COMPLETED')),
  response_status INTEGER NULL,
  response_body JSONB NULL,
  resource_id UUID NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_idempotency_merchant_op_key UNIQUE (merchant_id, operation, idempotency_key)
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id UUID PRIMARY KEY,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('merchant', 'admin', 'system')),
  actor_id TEXT NOT NULL,
  merchant_id UUID NULL REFERENCES merchants(id),
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_merchant_created ON audit_logs (merchant_id, created_at DESC);

-- Enforce valid payment state transitions and terminal state immutability.
CREATE OR REPLACE FUNCTION enforce_payment_state_transition()
RETURNS TRIGGER AS $$
BEGIN
  IF OLD.status = NEW.status THEN
    RETURN NEW;
  END IF;

  IF OLD.status = 'CREATED' AND NEW.status IN ('PROCESSING', 'CANCELLED') THEN
    RETURN NEW;
  END IF;

  IF OLD.status = 'PROCESSING' AND NEW.status IN ('SUCCEEDED', 'FAILED') THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'Invalid payment state transition from % to %', OLD.status, NEW.status
    USING ERRCODE = 'check_violation';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_payments_state_transition ON payments;
CREATE TRIGGER trg_payments_state_transition
  BEFORE UPDATE ON payments
  FOR EACH ROW
  EXECUTE FUNCTION enforce_payment_state_transition();

-- Prevent updates or deletes on immutable financial and audit records.
CREATE OR REPLACE FUNCTION prevent_posted_record_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'Table % is append-only; % is not permitted', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_transactions_immutable ON transactions;
CREATE TRIGGER trg_transactions_immutable
  BEFORE UPDATE OR DELETE ON transactions
  FOR EACH ROW
  EXECUTE FUNCTION prevent_posted_record_mutation();

DROP TRIGGER IF EXISTS trg_journal_entries_immutable ON journal_entries;
CREATE TRIGGER trg_journal_entries_immutable
  BEFORE UPDATE OR DELETE ON journal_entries
  FOR EACH ROW
  EXECUTE FUNCTION prevent_posted_record_mutation();

DROP TRIGGER IF EXISTS trg_ledger_entries_immutable ON ledger_entries;
CREATE TRIGGER trg_ledger_entries_immutable
  BEFORE UPDATE OR DELETE ON ledger_entries
  FOR EACH ROW
  EXECUTE FUNCTION prevent_posted_record_mutation();

DROP TRIGGER IF EXISTS trg_audit_logs_immutable ON audit_logs;
CREATE TRIGGER trg_audit_logs_immutable
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION prevent_posted_record_mutation();

-- Ensure every ledger entry matches its account currency immediately on insert.
CREATE OR REPLACE FUNCTION check_ledger_entry_currency()
RETURNS TRIGGER AS $$
DECLARE
  acct_currency TEXT;
BEGIN
  SELECT currency INTO acct_currency FROM ledger_accounts WHERE id = NEW.account_id;
  IF acct_currency IS NULL THEN
    RAISE EXCEPTION 'Ledger account % not found', NEW.account_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF acct_currency <> NEW.currency THEN
    RAISE EXCEPTION 'Ledger entry currency % does not match account currency %', NEW.currency, acct_currency
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_ledger_entries_currency ON ledger_entries;
CREATE TRIGGER trg_ledger_entries_currency
  BEFORE INSERT ON ledger_entries
  FOR EACH ROW
  EXECUTE FUNCTION check_ledger_entry_currency();

-- Deferred constraint trigger: verify journal has >= 2 postings and debits = credits per currency at commit.
CREATE OR REPLACE FUNCTION verify_journal_balance()
RETURNS TRIGGER AS $$
DECLARE
  target_journal_id UUID;
  entry_count INTEGER;
  imbalance_count INTEGER;
BEGIN
  IF TG_TABLE_NAME = 'journal_entries' THEN
    target_journal_id := NEW.id;
  ELSE
    target_journal_id := COALESCE(NEW.journal_entry_id, OLD.journal_entry_id);
  END IF;

  SELECT COUNT(*) INTO entry_count
  FROM ledger_entries
  WHERE journal_entry_id = target_journal_id;

  IF entry_count < 2 THEN
    RAISE EXCEPTION 'Journal % must contain at least 2 ledger entries (found %)', target_journal_id, entry_count
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT COUNT(*) INTO imbalance_count
  FROM (
    SELECT currency
    FROM ledger_entries
    WHERE journal_entry_id = target_journal_id
    GROUP BY currency
    HAVING SUM(CASE WHEN direction = 'DEBIT' THEN amount ELSE 0 END)
        <> SUM(CASE WHEN direction = 'CREDIT' THEN amount ELSE 0 END)
  ) unbalanced;

  IF imbalance_count > 0 THEN
    RAISE EXCEPTION 'Journal % is unbalanced across debits and credits', target_journal_id
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_journal_entries_require_postings ON journal_entries;
CREATE CONSTRAINT TRIGGER trg_journal_entries_require_postings
  AFTER INSERT ON journal_entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION verify_journal_balance();

DROP TRIGGER IF EXISTS trg_ledger_entries_balanced ON ledger_entries;
CREATE CONSTRAINT TRIGGER trg_ledger_entries_balanced
  AFTER INSERT OR UPDATE OR DELETE ON ledger_entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION verify_journal_balance();
