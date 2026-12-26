-- Migration 004: Third Normal Form (3NF) production sales schema.
-- Removes transitive dependencies:
-- - `customers` (org_id, customer_id) separates customer identity/address from `orders`.
-- - `categories` (org_id, category_id) separates category metadata from `products`.
-- - `order_items.unit_price_pkr` is kept deliberately as a copy-on-purpose:
--   historical price paid on that specific order line depends on (org_id, order_id, product_id),
--   whereas `products.list_price_pkr` is the current catalog price.

CREATE TABLE IF NOT EXISTS public.customers (
  org_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  email TEXT NOT NULL CHECK (position('@' in email) > 1),
  primary_phone TEXT,
  city TEXT NOT NULL CHECK (length(trim(city)) > 0),
  address TEXT NOT NULL CHECK (length(trim(address)) > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (org_id, customer_id),
  UNIQUE (org_id, email)
);

CREATE TABLE IF NOT EXISTS public.categories (
  org_id TEXT NOT NULL,
  category_id TEXT NOT NULL,
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  description TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (org_id, category_id),
  UNIQUE (org_id, name)
);

CREATE TABLE IF NOT EXISTS public.products (
  org_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  category_id TEXT NOT NULL,
  sku TEXT NOT NULL CHECK (length(trim(sku)) > 0),
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  list_price_pkr NUMERIC(12, 2) NOT NULL CHECK (list_price_pkr >= 0),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, sku),
  FOREIGN KEY (org_id, category_id)
    REFERENCES public.categories (org_id, category_id)
    ON UPDATE CASCADE ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS public.orders (
  org_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  order_date DATE NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'confirmed', 'shipped', 'delivered', 'cancelled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (org_id, order_id),
  FOREIGN KEY (org_id, customer_id)
    REFERENCES public.customers (org_id, customer_id)
    ON UPDATE CASCADE ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS public.order_items (
  org_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price_pkr NUMERIC(12, 2) NOT NULL CHECK (unit_price_pkr >= 0),
  PRIMARY KEY (org_id, order_id, product_id),
  FOREIGN KEY (org_id, order_id)
    REFERENCES public.orders (org_id, order_id)
    ON UPDATE CASCADE ON DELETE CASCADE,
  FOREIGN KEY (org_id, product_id)
    REFERENCES public.products (org_id, product_id)
    ON UPDATE CASCADE ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS orders_org_date_idx ON public.orders (org_id, order_date);
CREATE INDEX IF NOT EXISTS orders_org_customer_idx ON public.orders (org_id, customer_id);
CREATE INDEX IF NOT EXISTS products_org_category_idx ON public.products (org_id, category_id);
CREATE INDEX IF NOT EXISTS order_items_org_product_idx ON public.order_items (org_id, product_id);

-- Load canonical latest-known customer records (resolves Al-Noor Grocers' mid-year move cleanly).
INSERT INTO public.customers (org_id, customer_id, name, email, primary_phone, city, address)
SELECT DISTINCT ON (o.org_id, o.customer_id)
  o.org_id,
  o.customer_id,
  o.customer_name,
  o.customer_email,
  (
    SELECT p.phone
    FROM staging.customer_phones_1nf p
    WHERE p.org_id = o.org_id AND p.customer_id = o.customer_id
    ORDER BY p.phone ASC
    LIMIT 1
  ),
  o.customer_city,
  o.customer_address
FROM staging.orders_2nf o
ORDER BY o.org_id, o.customer_id, o.order_date DESC
ON CONFLICT (org_id, customer_id) DO NOTHING;

-- Load canonical categories.
INSERT INTO public.categories (org_id, category_id, name, description)
SELECT DISTINCT ON (org_id, category_id)
  org_id, category_id, category_name, category_description
FROM staging.products_2nf
ORDER BY org_id, category_id
ON CONFLICT (org_id, category_id) DO NOTHING;

-- Load canonical products with their latest catalog list price.
INSERT INTO public.products (org_id, product_id, category_id, sku, name, list_price_pkr)
SELECT
  org_id, product_id, category_id, product_id, product_name, list_price_pkr
FROM staging.products_2nf
ON CONFLICT (org_id, product_id) DO NOTHING;

-- Load orders.
INSERT INTO public.orders (org_id, order_id, customer_id, order_date, status)
SELECT org_id, order_id, customer_id, order_date, order_status
FROM staging.orders_2nf
ON CONFLICT (org_id, order_id) DO NOTHING;

-- Load order_items preserving historical unit_price_pkr charged at order time.
INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price_pkr)
SELECT org_id, order_id, product_id, quantity, unit_price_pkr
FROM staging.order_items_2nf
ON CONFLICT (org_id, order_id, product_id) DO NOTHING;

-- Add records impossible to represent in `staging.flat_sales` without fake orders:
-- a newly onboarded customer with 0 orders and a new category with 0 products yet.
INSERT INTO public.customers (org_id, customer_id, name, email, primary_phone, city, address)
VALUES (
  'org_demo_karachi',
  'CUST-106',
  'Quetta Fresh Mart',
  'buyer@quettafresh.pk',
  '+92-312-9001122',
  'Quetta',
  'Jinnah Road Plaza 2, Quetta'
)
ON CONFLICT (org_id, customer_id) DO NOTHING;

INSERT INTO public.categories (org_id, category_id, name, description)
VALUES (
  'org_demo_karachi',
  'CAT-FROZEN',
  'Frozen Foods',
  'Temperature-controlled frozen items (new catalog line)'
)
ON CONFLICT (org_id, category_id) DO NOTHING;
