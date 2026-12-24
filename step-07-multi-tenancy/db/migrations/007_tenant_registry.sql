-- Migration 007: Tenant Registry
-- Creates the tenant registry table that maps each company (organization)
-- to its isolation tier and database binding.

CREATE TABLE IF NOT EXISTS public.tenants (
  org_id TEXT PRIMARY KEY,
  tier TEXT NOT NULL CHECK (tier IN ('shared', 'enterprise')),
  binding_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Index for looking up tenants by tier
CREATE INDEX IF NOT EXISTS idx_tenants_tier ON public.tenants(tier);

-- Company settings table: per-company configuration cached in KV
CREATE TABLE IF NOT EXISTS public.company_settings (
  org_id TEXT PRIMARY KEY,
  currency TEXT NOT NULL DEFAULT 'PKR',
  fiscal_year_start_month INTEGER NOT NULL DEFAULT 1 CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  sales_threshold_pkr DECIMAL(15, 2) DEFAULT 0,
  feature_flags JSONB DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Row-level security on company_settings (enabled + forced on table owner too)
ALTER TABLE public.company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_settings FORCE ROW LEVEL SECURITY;

-- Grant least-privilege DML on company_settings and deny TRUNCATE
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.company_settings TO stockroom_connector;
REVOKE TRUNCATE ON TABLE public.company_settings FROM stockroom_connector;

-- Drop the policy if it exists, then create it (idempotent)
DROP POLICY IF EXISTS tenant_isolation_company_settings ON public.company_settings;

CREATE POLICY tenant_isolation_company_settings ON public.company_settings
  USING (org_id = current_setting('app.tenant_id', true)::text)
  WITH CHECK (org_id = current_setting('app.tenant_id', true)::text);

-- Tenants table does not have RLS because it's a lookup table
-- accessed by the tenant router before the company context is set.
-- Tools never query this table directly.
