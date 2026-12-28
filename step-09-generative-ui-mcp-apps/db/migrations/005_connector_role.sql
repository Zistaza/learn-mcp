-- Migration 005: Create least-privilege connector role for the Worker
-- This role can read and write business rows but cannot change the schema,
-- and has NOBYPASSRLS so row-level security always applies.

-- Create the connector role if it doesn't exist
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_connector') THEN
    CREATE ROLE stockroom_connector
      LOGIN
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOINHERIT
      NOBYPASSRLS;
  END IF;
END
$$;

-- Grant CONNECT on whichever database is being migrated (works for both shared `neondb` and dedicated `stockroom_enterprise`)
DO $$
BEGIN
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO stockroom_connector', current_database());
END
$$;

-- Grant USAGE on schemas
GRANT USAGE ON SCHEMA public, staging TO stockroom_connector;

-- Grant SELECT, INSERT, UPDATE, DELETE on business tables
-- (but NOT TRUNCATE, which bypasses row-level security)
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.customers,
  public.categories,
  public.products,
  public.orders,
  public.order_items
TO stockroom_connector;

-- Grant SELECT on staging tables (read-only for comparison)
GRANT SELECT ON TABLE staging.flat_sales TO stockroom_connector;

-- Grant USAGE and SELECT on sequences for INSERTs
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO stockroom_connector;

-- Revoke TRUNCATE explicitly (defensive, but clear)
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA public FROM stockroom_connector;
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA staging FROM stockroom_connector;

-- Set default privileges for future tables
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO stockroom_connector;

ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO stockroom_connector;

-- Confirm the role has NOBYPASSRLS
COMMENT ON ROLE stockroom_connector IS 'Least-privilege Worker connector: can read/write business rows, cannot change schema, has NOBYPASSRLS';
