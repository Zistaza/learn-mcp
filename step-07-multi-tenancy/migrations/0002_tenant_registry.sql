-- Migration 0002: Tenant Registry for D1
-- Creates the tenant registry table in D1 that maps each company (organization)
-- to its isolation tier and database binding.

CREATE TABLE IF NOT EXISTS tenants (
  org_id TEXT PRIMARY KEY,
  tier TEXT NOT NULL CHECK (tier IN ('shared', 'enterprise')),
  binding_name TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Index for looking up tenants by tier
CREATE INDEX IF NOT EXISTS idx_tenants_tier ON tenants(tier);
