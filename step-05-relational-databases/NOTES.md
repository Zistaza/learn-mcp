# Step 05 — Relational Databases & Neon Postgres

## Live Server & Environments

- **Live MCP URL:** `https://learn-mcp-step-05.zistaza.workers.dev/mcp`
- **Cloudflare Worker:** `learn-mcp-step-05` (`cloudflare.config.ts`)
- **Cloudflare D1 (Auth Only):** `learn-mcp-step-05-auth`
- **Neon Postgres Branches:**
  - `step-05` — production branch (`DATABASE_URL` Worker secret)
  - `dev` — local development branch (`DATABASE_URL` in `.dev.vars`)
  - `test` — automated Vitest branch (`TEST_DATABASE_URL` in `.dev.vars`)
- **Client Screenshots:** `claude.png`, `chatgpt.png` *(capture after testing in both clients)*

---

## Normalization Walkthrough (0NF -> 1NF -> 2NF -> 3NF)

### 0NF: `staging.flat_sales` (`001_staging_flat_sales.sql`)

All customer, category, product, order, and line-item fields live in one flat spreadsheet-style table. That produces four concrete bugs in our 2026 Stockroom demo sales year (`org_demo_karachi`):

1. **1NF atomicity violations:** `customer_phones` (`'+92-300-1112233, +92-21-35830011'`) and `line_tags` (`'staple,bulk'`) pack multiple comma-separated values into single text cells.
2. **Update anomalies:**
   - **Customer move:** `CUST-101` (`Al-Noor Grocers`) moved from `14 Clifton Block 5, Karachi` to `88 DHA Phase 6 Bukhari Commercial, Karachi` mid-year, leaving two conflicting addresses across rows in `staging.flat_sales`.
   - **Price change:** `SKU-OIL-5L` (`Canola Cooking Oil 5L`) changed `list_price_pkr` from `2750.00` to `2950.00`, causing contradictory list prices across flat rows.
3. **Insertion anomaly:** We cannot register a new customer (`CUST-106`, `Quetta Fresh Mart`) or a new category (`CAT-FROZEN`, `Frozen Foods`) in `staging.flat_sales` without inventing a fake order.
4. **Deletion anomaly:** Deleting cancelled order `ORD-2026-008` in `staging.flat_sales` would erase the only record of `CAT-SPICES` (`Spices & Herbs`) and `SKU-SAFFRON-100G` (`Iranian Saffron Tin 100g`).

### 1NF (`002_1nf.sql`)

Eliminates repeating/comma-separated groups so every column holds a single atomic value and every row has a composite primary key `(org_id, order_id, product_id)`:
- `staging.sales_1nf`
- `staging.customer_phones_1nf` `(org_id, customer_id, phone)`
- `staging.order_item_tags_1nf` `(org_id, order_id, product_id, tag)`

**Why 1NF is not enough:** Non-key attributes still depend on only *part* of the `(org_id, order_id, product_id)` key.

### 2NF (`003_2nf.sql`)

Eliminates partial key dependencies by splitting attributes according to which part of the composite key determines them:
- `staging.orders_2nf` `(org_id, order_id)` -> `order_date`, `order_status`, customer columns
- `staging.products_2nf` `(org_id, product_id)` -> `product_name`, category columns, `list_price_pkr`
- `staging.order_items_2nf` `(org_id, order_id, product_id)` -> `quantity`, `unit_price_pkr`

**Why 2NF is not enough:** Transitive dependencies still remain: `orders_2nf` determines customer fields through `customer_id`, and `products_2nf` determines category fields through `category_id`.

### 3NF (`004_3nf_sales_schema.sql`)

Eliminates transitive dependencies into five company-scoped tables under `public`:

- `public.customers` — `PK (org_id, customer_id)`, `UNIQUE (org_id, email)`, `CHECK` on non-empty name/city/address/email
- `public.categories` — `PK (org_id, category_id)`, `UNIQUE (org_id, name)`
- `public.products` — `PK (org_id, product_id)`, `UNIQUE (org_id, sku)`, `FK (org_id, category_id) -> categories`, `CHECK (list_price_pkr >= 0)`
- `public.orders` — `PK (org_id, order_id)`, `FK (org_id, customer_id) -> customers`, `CHECK (status IN (...))`
- `public.order_items` — `PK (org_id, order_id, product_id)`, `FK (org_id, order_id) -> orders`, `FK (org_id, product_id) -> products`, `CHECK (quantity > 0 AND unit_price_pkr >= 0)`

### Intentional Copy-on-Purpose (`order_items.unit_price_pkr`)

`order_items.unit_price_pkr` is **not** a normalization error: the price paid at checkout on a specific historical order line functionally depends on `(org_id, order_id, product_id)`, whereas `products.list_price_pkr` is the current catalog price (`(org_id, product_id)`). Raising `SKU-OIL-5L` from `2750.00` to `2950.00` updates `products.list_price_pkr` without rewriting Q1 invoice history (`ORD-2026-001`, `ORD-2026-002`).

### Composite `(org_id, ...)` Keys & Tenant Isolation

- Every table carries `org_id TEXT NOT NULL` as the leading column of its primary key and every foreign key (`(org_id, customer_id)`, `(org_id, category_id)`, etc.).
- Postgres rejects any cross-company join or insert at the database constraint layer.
- MCP tools (`describe_schema`, `answer_business_question`, `compare_designs`) never accept SQL or `org_id` from the model; `org_id` is resolved on every request from the verified OAuth JWT and live D1 `member` table.

---

## Entity-Relationship Diagram

```mermaid
erDiagram
    CATEGORIES ||--o{ PRODUCTS : "has (org_id, category_id)"
    CUSTOMERS ||--o{ ORDERS : "places (org_id, customer_id)"
    ORDERS ||--|{ ORDER_ITEMS : "contains (org_id, order_id)"
    PRODUCTS ||--o{ ORDER_ITEMS : "sold as (org_id, product_id)"

    CUSTOMERS {
        text org_id PK
        text customer_id PK
        text name
        text email UK
        text primary_phone
        text city
        text address
    }

    CATEGORIES {
        text org_id PK
        text category_id PK
        text name UK
        text description
    }

    PRODUCTS {
        text org_id PK
        text product_id PK
        text category_id FK
        text sku UK
        text name
        numeric list_price_pkr
        boolean is_active
    }

    ORDERS {
        text org_id PK
        text order_id PK
        text customer_id FK
        date order_date
        text status
    }

    ORDER_ITEMS {
        text org_id PK
        text order_id PK,FK
        text product_id PK,FK
        integer quantity
        numeric unit_price_pkr
    }
```

---
## Reflection

- **What I learned:** I learned how relational databases work and how to organize business data using normalization (1NF, 2NF, and 3NF). I also learned how primary keys, foreign keys, constraints, and multi-tenant organization IDs help maintain data integrity and separate company data. I understood why historical order prices should be preserved even when product prices change.

- **What was hard and how I got past it:** Connecting Neon PostgreSQL with Cloudflare, configuring authentication, and making sure each company accessed only its own data were challenging. I overcame these difficulties by checking the configuration step by step, fixing authentication and database issues, running migrations and seed scripts, and testing all four MCP tools in both ChatGPT and Claude.

- **What I will learn next on my own:** I will learn more about advanced PostgreSQL queries, database indexing and performance optimization, transaction management, and how to build more secure and scalable multi-tenant applications.
