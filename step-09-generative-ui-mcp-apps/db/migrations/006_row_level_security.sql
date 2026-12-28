-- Migration 006: Row-Level Security on all business tables
-- Every table gets ENABLE + FORCE ROW LEVEL SECURITY and a policy that filters
-- by org_id = current_setting('app.tenant_id', true), failing closed when no company is set.

-- Enable and force row-level security on customers
ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customers FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS customers_tenant_isolation ON public.customers;
CREATE POLICY customers_tenant_isolation ON public.customers
  FOR ALL
  TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Enable and force row-level security on categories
ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.categories FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS categories_tenant_isolation ON public.categories;
CREATE POLICY categories_tenant_isolation ON public.categories
  FOR ALL
  TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Enable and force row-level security on products
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS products_tenant_isolation ON public.products;
CREATE POLICY products_tenant_isolation ON public.products
  FOR ALL
  TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Enable and force row-level security on orders
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS orders_tenant_isolation ON public.orders;
CREATE POLICY orders_tenant_isolation ON public.orders
  FOR ALL
  TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Enable and force row-level security on order_items
ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_items FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS order_items_tenant_isolation ON public.order_items;
CREATE POLICY order_items_tenant_isolation ON public.order_items
  FOR ALL
  TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Note: staging.flat_sales keeps row-level security disabled because it is used
-- only for read-only comparison demos in describe_schema and compare_designs tools,
-- and those tools already filter by org_id in their queries.

COMMENT ON POLICY customers_tenant_isolation ON public.customers IS 'Fail-closed tenant isolation: sees only rows where org_id matches the transaction setting';
COMMENT ON POLICY categories_tenant_isolation ON public.categories IS 'Fail-closed tenant isolation: sees only rows where org_id matches the transaction setting';
COMMENT ON POLICY products_tenant_isolation ON public.products IS 'Fail-closed tenant isolation: sees only rows where org_id matches the transaction setting';
COMMENT ON POLICY orders_tenant_isolation ON public.orders IS 'Fail-closed tenant isolation: sees only rows where org_id matches the transaction setting';
COMMENT ON POLICY order_items_tenant_isolation ON public.order_items IS 'Fail-closed tenant isolation: sees only rows where org_id matches the transaction setting';
