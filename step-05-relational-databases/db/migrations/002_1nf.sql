-- Migration 002: First Normal Form (1NF).
-- Fixes non-atomic multi-valued attributes (`customer_phones`, `line_tags`) by extracting them
-- into dedicated child tables and giving the main relation a composite primary key (org_id, order_id, product_id).
-- Partial dependencies (order_date -> order_id, product_name -> product_id) still remain until 2NF.

CREATE TABLE IF NOT EXISTS staging.sales_1nf (
  org_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  order_date DATE NOT NULL,
  order_status TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  customer_email TEXT NOT NULL,
  customer_city TEXT NOT NULL,
  customer_address TEXT NOT NULL,
  category_id TEXT NOT NULL,
  category_name TEXT NOT NULL,
  category_description TEXT NOT NULL,
  product_id TEXT NOT NULL,
  product_name TEXT NOT NULL,
  list_price_pkr NUMERIC(12, 2) NOT NULL CHECK (list_price_pkr >= 0),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price_pkr NUMERIC(12, 2) NOT NULL CHECK (unit_price_pkr >= 0),
  PRIMARY KEY (org_id, order_id, product_id)
);

CREATE TABLE IF NOT EXISTS staging.customer_phones_1nf (
  org_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  phone TEXT NOT NULL,
  PRIMARY KEY (org_id, customer_id, phone)
);

CREATE TABLE IF NOT EXISTS staging.order_item_tags_1nf (
  org_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  tag TEXT NOT NULL,
  PRIMARY KEY (org_id, order_id, product_id, tag)
);

INSERT INTO staging.sales_1nf (
  org_id, order_id, order_date, order_status,
  customer_id, customer_name, customer_email, customer_city, customer_address,
  category_id, category_name, category_description,
  product_id, product_name, list_price_pkr, quantity, unit_price_pkr
)
SELECT
  org_id, order_id, order_date, order_status,
  customer_id, customer_name, customer_email, customer_city, customer_address,
  category_id, category_name, category_description,
  product_id, product_name, list_price_pkr, quantity, unit_price_pkr
FROM staging.flat_sales
ON CONFLICT (org_id, order_id, product_id) DO NOTHING;

INSERT INTO staging.customer_phones_1nf (org_id, customer_id, phone)
SELECT DISTINCT
  fs.org_id,
  fs.customer_id,
  trim(p.phone) AS phone
FROM staging.flat_sales fs
CROSS JOIN LATERAL unnest(string_to_array(fs.customer_phones, ',')) AS p(phone)
WHERE trim(p.phone) <> ''
ON CONFLICT DO NOTHING;

INSERT INTO staging.order_item_tags_1nf (org_id, order_id, product_id, tag)
SELECT DISTINCT
  fs.org_id,
  fs.order_id,
  fs.product_id,
  trim(t.tag) AS tag
FROM staging.flat_sales fs
CROSS JOIN LATERAL unnest(string_to_array(fs.line_tags, ',')) AS t(tag)
WHERE trim(t.tag) <> ''
ON CONFLICT DO NOTHING;
