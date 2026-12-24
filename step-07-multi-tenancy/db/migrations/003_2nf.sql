-- Migration 003: Second Normal Form (2NF).
-- Eliminates partial key dependencies from (org_id, order_id, product_id):
-- - Order-level attributes move to `orders_2nf` keyed by (org_id, order_id).
-- - Product-level attributes move to `products_2nf` keyed by (org_id, product_id).
-- - Line-level attributes (`quantity`, `unit_price_pkr`) stay in `order_items_2nf`.
-- Transitive dependencies (order -> customer, product -> category) remain until 3NF.

CREATE TABLE IF NOT EXISTS staging.orders_2nf (
  org_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  order_date DATE NOT NULL,
  order_status TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  customer_email TEXT NOT NULL,
  customer_city TEXT NOT NULL,
  customer_address TEXT NOT NULL,
  PRIMARY KEY (org_id, order_id)
);

CREATE TABLE IF NOT EXISTS staging.products_2nf (
  org_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  product_name TEXT NOT NULL,
  category_id TEXT NOT NULL,
  category_name TEXT NOT NULL,
  category_description TEXT NOT NULL,
  list_price_pkr NUMERIC(12, 2) NOT NULL CHECK (list_price_pkr >= 0),
  PRIMARY KEY (org_id, product_id)
);

CREATE TABLE IF NOT EXISTS staging.order_items_2nf (
  org_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price_pkr NUMERIC(12, 2) NOT NULL CHECK (unit_price_pkr >= 0),
  PRIMARY KEY (org_id, order_id, product_id),
  FOREIGN KEY (org_id, order_id) REFERENCES staging.orders_2nf (org_id, order_id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, product_id) REFERENCES staging.products_2nf (org_id, product_id) ON DELETE RESTRICT
);

INSERT INTO staging.orders_2nf (
  org_id, order_id, order_date, order_status,
  customer_id, customer_name, customer_email, customer_city, customer_address
)
SELECT DISTINCT ON (org_id, order_id)
  org_id, order_id, order_date, order_status,
  customer_id, customer_name, customer_email, customer_city, customer_address
FROM staging.sales_1nf
ORDER BY org_id, order_id, order_date DESC
ON CONFLICT (org_id, order_id) DO NOTHING;

INSERT INTO staging.products_2nf (
  org_id, product_id, product_name,
  category_id, category_name, category_description, list_price_pkr
)
SELECT DISTINCT ON (org_id, product_id)
  org_id, product_id, product_name,
  category_id, category_name, category_description, list_price_pkr
FROM staging.sales_1nf
ORDER BY org_id, product_id, order_date DESC
ON CONFLICT (org_id, product_id) DO NOTHING;

INSERT INTO staging.order_items_2nf (
  org_id, order_id, product_id, quantity, unit_price_pkr
)
SELECT
  org_id, order_id, product_id, quantity, unit_price_pkr
FROM staging.sales_1nf
ON CONFLICT (org_id, order_id, product_id) DO NOTHING;
