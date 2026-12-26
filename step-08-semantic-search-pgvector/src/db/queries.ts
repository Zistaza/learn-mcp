import type { Client } from "pg";
import { z } from "zod";
import { forTenant } from "./tenant.ts";

export const BUSINESS_QUESTIONS = [
  "revenue_by_customer",
  "revenue_by_category",
  "revenue_by_month",
  "top_products_by_units",
  "orders_with_price_changes",
  "customers_without_orders",
  "categories_without_products",
  "orders_by_status",
  "revenue_by_city",
  "recent_orders",
] as const;

export type BusinessQuestion = (typeof BUSINESS_QUESTIONS)[number];

export const BusinessQuestionSchema = z.enum(BUSINESS_QUESTIONS);

export const COMPARE_TOPICS = [
  "customer_address_consistency",
  "historical_vs_list_price",
  "unordered_customers_and_categories",
  "cancellation_deletion_risk",
  "multi_phone_and_tag_atomicity",
] as const;

export type CompareTopic = (typeof COMPARE_TOPICS)[number];

export const CompareTopicSchema = z.enum(COMPARE_TOPICS);

export interface SchemaColumnInfo {
  columnName: string;
  dataType: string;
  isNullable: boolean;
}

export interface SchemaTableInfo {
  schemaName: string;
  tableName: string;
  orgRowCount: number;
  columns: SchemaColumnInfo[];
  constraints: Array<{
    name: string;
    type: string;
    details: string;
  }>;
}

export interface DescribeSchemaResult {
  orgId: string;
  tables: SchemaTableInfo[];
  copyOnPurposeNote: string;
}

const INSPECTED_TABLES: Array<{
  schema: "public" | "staging";
  table: string;
}> = [
  { schema: "public", table: "customers" },
  { schema: "public", table: "categories" },
  { schema: "public", table: "products" },
  { schema: "public", table: "orders" },
  { schema: "public", table: "order_items" },
  { schema: "staging", table: "flat_sales" },
];

/**
 * Describe the company's schema using an active tenant-scoped client.
 */
export async function describeCompanySchemaWithClient(
  client: Client,
  orgId: string,
  scope: "all" | "public" | "staging" = "all",
): Promise<DescribeSchemaResult> {
  const selected = INSPECTED_TABLES.filter(
    (entry) => scope === "all" || entry.schema === scope,
  );
  const tables: SchemaTableInfo[] = [];

  for (const entry of selected) {
    const colRes = await client.query<{
      column_name: string;
      data_type: string;
      is_nullable: string;
    }>(
      `
        SELECT column_name, data_type, is_nullable
        FROM information_schema.columns
        WHERE table_schema = $1 AND table_name = $2
        ORDER BY ordinal_position ASC
        `,
      [entry.schema, entry.table],
    );

    if (colRes.rows.length === 0) continue;

    const conRes = await client.query<{
      conname: string;
      contype: string;
      definition: string;
    }>(
      `
        SELECT c.conname, c.contype::text AS contype, pg_get_constraintdef(c.oid) AS definition
        FROM pg_constraint c
        JOIN pg_class rel ON rel.oid = c.conrelid
        JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
        WHERE nsp.nspname = $1 AND rel.relname = $2
        ORDER BY c.contype ASC, c.conname ASC
        `,
      [entry.schema, entry.table],
    );

    // Fixed allow-listed identifier lookup from INSPECTED_TABLES only (never user input).
    const qualified = `${entry.schema}.${entry.table}`;

    // Always use explicit org_id filter for row counts, even on RLS-enabled tables.
    // This ensures correct counts regardless of whether the connection has BYPASSRLS.
    // For public tables with RLS, this is defense-in-depth.
    // For staging.flat_sales (no RLS), explicit filtering is required.
    const countQuery = `SELECT COUNT(*)::text AS cnt FROM ${qualified} WHERE org_id = current_setting('app.tenant_id', true)`;

    const countRes = await client.query<{ cnt: string }>(countQuery);

    tables.push({
      schemaName: entry.schema,
      tableName: entry.table,
      orgRowCount: Number(countRes.rows[0]?.cnt ?? "0"),
      columns: colRes.rows.map((r) => ({
        columnName: r.column_name,
        dataType: r.data_type,
        isNullable: r.is_nullable === "YES",
      })),
      constraints: conRes.rows.map((r) => ({
        name: r.conname,
        type: r.contype,
        details: r.definition,
      })),
    });
  }

  return {
    orgId,
    tables,
    copyOnPurposeNote:
      "order_items.unit_price_pkr is intentionally copied from catalog price at order time (copy-on-purpose): historical price paid on a line depends on (org_id, order_id, product_id), whereas products.list_price_pkr holds the current catalog price.",
  };
}

/**
 * Describe the company's schema. Uses forTenant to set the company context,
 * so row-level security applies to the row counts.
 */
export async function describeCompanySchema(
  databaseUrl: string,
  orgId: string,
  scope: "all" | "public" | "staging" = "all",
): Promise<DescribeSchemaResult> {
  return forTenant(databaseUrl, orgId, (client) =>
    describeCompanySchemaWithClient(client, orgId, scope),
  );
}

/**
 * Run a fixed analytical query using an active tenant-scoped client.
 */
export async function runBusinessQuestionWithClient(
  client: Client,
  orgId: string,
  question: BusinessQuestion,
  limit = 20,
): Promise<{
  orgId: string;
  question: BusinessQuestion;
  description: string;
  rows: Record<string, unknown>[];
}> {
  const safeLimit = Math.max(1, Math.min(limit, 50));

  switch (question) {
      case "revenue_by_customer": {
        const res = await client.query(
          `
          SELECT
            c.customer_id,
            c.name AS customer_name,
            c.city,
            COUNT(DISTINCT o.order_id)::int AS order_count,
            COALESCE(SUM(oi.quantity), 0)::int AS total_units,
            COALESCE(SUM(oi.quantity * oi.unit_price_pkr), 0)::numeric(14, 2)::text AS revenue_pkr
          FROM public.customers c
          LEFT JOIN public.orders o
            ON o.org_id = c.org_id AND o.customer_id = c.customer_id AND o.status <> 'cancelled'
          LEFT JOIN public.order_items oi
            ON oi.org_id = o.org_id AND oi.order_id = o.order_id
          WHERE c.org_id = current_setting('app.tenant_id', true)
          GROUP BY c.customer_id, c.name, c.city
          ORDER BY COALESCE(SUM(oi.quantity * oi.unit_price_pkr), 0) DESC, c.customer_id ASC
          LIMIT $1
          `,
          [safeLimit],
        );
        return {
          orgId,
          question,
          description: "Non-cancelled order revenue and order counts per customer.",
          rows: res.rows,
        };
      }

      case "revenue_by_category": {
        const res = await client.query(
          `
          SELECT
            cat.category_id,
            cat.name AS category_name,
            COUNT(DISTINCT oi.order_id)::int AS order_count,
            COALESCE(SUM(oi.quantity), 0)::int AS total_units,
            COALESCE(SUM(oi.quantity * oi.unit_price_pkr), 0)::numeric(14, 2)::text AS revenue_pkr
          FROM public.categories cat
          LEFT JOIN public.products p
            ON p.org_id = cat.org_id AND p.category_id = cat.category_id
          LEFT JOIN public.order_items oi
            ON oi.org_id = p.org_id AND oi.product_id = p.product_id
          LEFT JOIN public.orders o
            ON o.org_id = oi.org_id AND o.order_id = oi.order_id AND o.status <> 'cancelled'
          WHERE cat.org_id = current_setting('app.tenant_id', true)
          GROUP BY cat.category_id, cat.name
          ORDER BY COALESCE(SUM(CASE WHEN o.order_id IS NOT NULL THEN oi.quantity * oi.unit_price_pkr ELSE 0 END), 0) DESC, cat.category_id ASC
          LIMIT $1
          `,
          [safeLimit],
        );
        return {
          orgId,
          question,
          description: "Non-cancelled revenue aggregated across product categories.",
          rows: res.rows,
        };
      }

      case "revenue_by_month": {
        const res = await client.query(
          `
          SELECT
            to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS month,
            COUNT(DISTINCT o.order_id)::int AS order_count,
            COALESCE(SUM(oi.quantity), 0)::int AS total_units,
            COALESCE(SUM(oi.quantity * oi.unit_price_pkr), 0)::numeric(14, 2)::text AS revenue_pkr
          FROM public.orders o
          JOIN public.order_items oi
            ON oi.org_id = o.org_id AND oi.order_id = o.order_id
          WHERE o.org_id = current_setting('app.tenant_id', true) AND o.status <> 'cancelled'
          GROUP BY date_trunc('month', o.order_date)
          ORDER BY month ASC
          LIMIT $1
          `,
          [safeLimit],
        );
        return {
          orgId,
          question,
          description: "Monthly non-cancelled revenue trend.",
          rows: res.rows,
        };
      }

      case "top_products_by_units": {
        const res = await client.query(
          `
          SELECT
            p.product_id,
            p.sku,
            p.name AS product_name,
            cat.name AS category_name,
            p.list_price_pkr::text AS current_list_price_pkr,
            COALESCE(SUM(oi.quantity), 0)::int AS units_sold,
            COALESCE(SUM(oi.quantity * oi.unit_price_pkr), 0)::numeric(14, 2)::text AS revenue_pkr
          FROM public.products p
          JOIN public.categories cat
            ON cat.org_id = p.org_id AND cat.category_id = p.category_id
          LEFT JOIN public.order_items oi
            ON oi.org_id = p.org_id AND oi.product_id = p.product_id
          LEFT JOIN public.orders o
            ON o.org_id = oi.org_id AND o.order_id = oi.order_id AND o.status <> 'cancelled'
          WHERE p.org_id = current_setting('app.tenant_id', true)
          GROUP BY p.product_id, p.sku, p.name, cat.name, p.list_price_pkr
          ORDER BY COALESCE(SUM(CASE WHEN o.order_id IS NOT NULL THEN oi.quantity ELSE 0 END), 0) DESC, p.product_id ASC
          LIMIT $1
          `,
          [safeLimit],
        );
        return {
          orgId,
          question,
          description: "Products ranked by non-cancelled units sold.",
          rows: res.rows,
        };
      }

      case "orders_with_price_changes": {
        const res = await client.query(
          `
          SELECT
            o.order_id,
            o.order_date::text AS order_date,
            p.product_id,
            p.name AS product_name,
            oi.unit_price_pkr::text AS historical_unit_price_pkr,
            p.list_price_pkr::text AS current_list_price_pkr,
            (p.list_price_pkr - oi.unit_price_pkr)::numeric(12, 2)::text AS delta_pkr
          FROM public.order_items oi
          JOIN public.orders o
            ON o.org_id = oi.org_id AND o.order_id = oi.order_id
          JOIN public.products p
            ON p.org_id = oi.org_id AND p.product_id = oi.product_id
          WHERE oi.org_id = current_setting('app.tenant_id', true) AND oi.unit_price_pkr <> p.list_price_pkr
          ORDER BY o.order_date ASC, o.order_id ASC
          LIMIT $1
          `,
          [safeLimit],
        );
        return {
          orgId,
          question,
          description:
            "Order lines where historical unit_price_pkr differs from current catalog list_price_pkr.",
          rows: res.rows,
        };
      }

      case "customers_without_orders": {
        const res = await client.query(
          `
          SELECT c.customer_id, c.name, c.email, c.city, c.address
          FROM public.customers c
          LEFT JOIN public.orders o
            ON o.org_id = c.org_id AND o.customer_id = c.customer_id
          WHERE c.org_id = current_setting('app.tenant_id', true) AND o.order_id IS NULL
          ORDER BY c.customer_id ASC
          LIMIT $1
          `,
          [safeLimit],
        );
        return {
          orgId,
          question,
          description: "Registered customers with zero orders so far.",
          rows: res.rows,
        };
      }

      case "categories_without_products": {
        const res = await client.query(
          `
          SELECT cat.category_id, cat.name, cat.description
          FROM public.categories cat
          LEFT JOIN public.products p
            ON p.org_id = cat.org_id AND p.category_id = cat.category_id
          WHERE cat.org_id = current_setting('app.tenant_id', true) AND p.product_id IS NULL
          ORDER BY cat.category_id ASC
          LIMIT $1
          `,
          [safeLimit],
        );
        return {
          orgId,
          question,
          description: "Catalog categories that currently have zero products.",
          rows: res.rows,
        };
      }

      case "orders_by_status": {
        const res = await client.query(
          `
          SELECT
            o.status,
            COUNT(DISTINCT o.order_id)::int AS order_count,
            COALESCE(SUM(oi.quantity * oi.unit_price_pkr), 0)::numeric(14, 2)::text AS total_pkr
          FROM public.orders o
          LEFT JOIN public.order_items oi
            ON oi.org_id = o.org_id AND oi.order_id = o.order_id
          WHERE o.org_id = current_setting('app.tenant_id', true)
          GROUP BY o.status
          ORDER BY order_count DESC, o.status ASC
          LIMIT $1
          `,
          [safeLimit],
        );
        return {
          orgId,
          question,
          description: "Order counts and gross value grouped by order status.",
          rows: res.rows,
        };
      }

      case "revenue_by_city": {
        const res = await client.query(
          `
          SELECT
            c.city,
            COUNT(DISTINCT c.customer_id)::int AS customer_count,
            COUNT(DISTINCT o.order_id)::int AS order_count,
            COALESCE(SUM(oi.quantity * oi.unit_price_pkr), 0)::numeric(14, 2)::text AS revenue_pkr
          FROM public.customers c
          LEFT JOIN public.orders o
            ON o.org_id = c.org_id AND o.customer_id = c.customer_id AND o.status <> 'cancelled'
          LEFT JOIN public.order_items oi
            ON oi.org_id = o.org_id AND oi.order_id = o.order_id
          WHERE c.org_id = current_setting('app.tenant_id', true)
          GROUP BY c.city
          ORDER BY COALESCE(SUM(oi.quantity * oi.unit_price_pkr), 0) DESC, c.city ASC
          LIMIT $1
          `,
          [safeLimit],
        );
        return {
          orgId,
          question,
          description: "Non-cancelled sales revenue and customer counts by city.",
          rows: res.rows,
        };
      }

      case "recent_orders": {
        const res = await client.query(
          `
          SELECT
            o.order_id,
            o.order_date::text AS order_date,
            o.status,
            c.customer_id,
            c.name AS customer_name,
            COUNT(oi.product_id)::int AS line_count,
            COALESCE(SUM(oi.quantity * oi.unit_price_pkr), 0)::numeric(14, 2)::text AS order_total_pkr
          FROM public.orders o
          JOIN public.customers c
            ON c.org_id = o.org_id AND c.customer_id = o.customer_id
          LEFT JOIN public.order_items oi
            ON oi.org_id = o.org_id AND oi.order_id = o.order_id
          WHERE o.org_id = current_setting('app.tenant_id', true)
          GROUP BY o.order_id, o.order_date, o.status, c.customer_id, c.name
          ORDER BY o.order_date DESC, o.order_id DESC
          LIMIT $1
          `,
          [safeLimit],
        );
        return {
          orgId,
          question,
          description: "Most recent company orders with customer name and total.",
          rows: res.rows,
        };
      }
    }
}

/**
 * Run a fixed analytical query with the company context set via forTenant.
 */
export async function runBusinessQuestion(
  databaseUrl: string,
  orgId: string,
  question: BusinessQuestion,
  limit = 20,
): Promise<{
  orgId: string;
  question: BusinessQuestion;
  description: string;
  rows: Record<string, unknown>[];
}> {
  return forTenant(databaseUrl, orgId, (client) =>
    runBusinessQuestionWithClient(client, orgId, question, limit),
  );
}

/**
 * Compare flat vs normalized designs for specific anomaly topics using an active client.
 */
export async function compareFlatVsNormalizedWithClient(
  client: Client,
  orgId: string,
  topic: CompareTopic,
): Promise<{
  orgId: string;
  topic: CompareTopic;
  anomalyType: string;
  flatDesignResult: Record<string, unknown>[];
  normalized3nfResult: Record<string, unknown>[];
  explanation: string;
}> {
  switch (topic) {
      case "customer_address_consistency": {
        const flat = await client.query(
          `
          SELECT
            customer_id,
            customer_name,
            COUNT(DISTINCT customer_address)::int AS distinct_addresses,
            array_agg(DISTINCT customer_address ORDER BY customer_address) AS addresses
          FROM staging.flat_sales
          WHERE org_id = current_setting('app.tenant_id', true)
          GROUP BY customer_id, customer_name
          HAVING COUNT(DISTINCT customer_address) > 1
          ORDER BY customer_id ASC
          `,
        );
        const norm = await client.query(
          `
          SELECT customer_id, name AS customer_name, 1::int AS distinct_addresses, address
          FROM public.customers
          WHERE org_id = current_setting('app.tenant_id', true)
          ORDER BY customer_id ASC
          `,
        );
        return {
          orgId,
          topic,
          anomalyType: "Update anomaly (2NF/3NF fix)",
          flatDesignResult: flat.rows,
          normalized3nfResult: norm.rows,
          explanation:
            "In staging.flat_sales, updating a customer address on new rows leaves old orders pointing to stale addresses (two addresses for CUST-101). In 3NF public.customers, each customer's address lives in one row.",
        };
      }

      case "historical_vs_list_price": {
        const flat = await client.query(
          `
          SELECT
            product_id,
            product_name,
            COUNT(DISTINCT list_price_pkr)::int AS distinct_list_prices_seen,
            array_agg(DISTINCT list_price_pkr ORDER BY list_price_pkr)::text[] AS list_prices_in_flat_rows
          FROM staging.flat_sales
          WHERE org_id = current_setting('app.tenant_id', true)
          GROUP BY product_id, product_name
          HAVING COUNT(DISTINCT list_price_pkr) > 1
          ORDER BY product_id ASC
          `,
        );
        const norm = await client.query(
          `
          SELECT
            p.product_id,
            p.name AS product_name,
            p.list_price_pkr::text AS single_catalog_list_price_pkr,
            array_agg(DISTINCT oi.unit_price_pkr ORDER BY oi.unit_price_pkr)::text[] AS historical_line_prices_pkr
          FROM public.products p
          JOIN public.order_items oi
            ON oi.org_id = p.org_id AND oi.product_id = p.product_id
          WHERE p.org_id = current_setting('app.tenant_id', true)
          GROUP BY p.product_id, p.name, p.list_price_pkr
          HAVING COUNT(DISTINCT oi.unit_price_pkr) > 1 OR MIN(oi.unit_price_pkr) <> p.list_price_pkr
          ORDER BY p.product_id ASC
          `,
        );
        return {
          orgId,
          topic,
          anomalyType: "Update anomaly + intentional copy-on-purpose",
          flatDesignResult: flat.rows,
          normalized3nfResult: norm.rows,
          explanation:
            "In staging.flat_sales, list_price_pkr contradicts itself across rows after a mid-year price hike. In 3NF, public.products holds one current list_price_pkr while public.order_items.unit_price_pkr deliberately preserves historical prices paid.",
        };
      }

      case "unordered_customers_and_categories": {
        const flat = await client.query(
          `
          SELECT
            COUNT(DISTINCT customer_id)::int AS customers_represented,
            COUNT(DISTINCT category_id)::int AS categories_represented
          FROM staging.flat_sales
          WHERE org_id = current_setting('app.tenant_id', true)
          `,
        );
        const norm = await client.query(
          `
          SELECT
            (SELECT COUNT(*)::int FROM public.customers WHERE org_id = current_setting('app.tenant_id', true)) AS total_customers,
            (SELECT COUNT(*)::int FROM public.customers c
              LEFT JOIN public.orders o ON o.org_id = c.org_id AND o.customer_id = c.customer_id
              WHERE c.org_id = current_setting('app.tenant_id', true) AND o.order_id IS NULL) AS customers_with_zero_orders,
            (SELECT COUNT(*)::int FROM public.categories WHERE org_id = current_setting('app.tenant_id', true)) AS total_categories,
            (SELECT COUNT(*)::int FROM public.categories cat
              LEFT JOIN public.products p ON p.org_id = cat.org_id AND p.category_id = cat.category_id
              WHERE cat.org_id = current_setting('app.tenant_id', true) AND p.product_id IS NULL) AS categories_with_zero_products
          `,
        );
        return {
          orgId,
          topic,
          anomalyType: "Insertion anomaly (3NF fix)",
          flatDesignResult: flat.rows,
          normalized3nfResult: norm.rows,
          explanation:
            "staging.flat_sales cannot store a customer without an order or a category without a product. In 3NF, public.customers and public.categories exist independently.",
        };
      }

      case "cancellation_deletion_risk": {
        const flat = await client.query(
          `
          SELECT
            f.category_id,
            f.category_name,
            f.product_id,
            f.product_name,
            COUNT(*) FILTER (WHERE f.order_status <> 'cancelled')::int AS active_rows,
            COUNT(*) FILTER (WHERE f.order_status = 'cancelled')::int AS cancelled_rows
          FROM staging.flat_sales f
          WHERE f.org_id = current_setting('app.tenant_id', true)
          GROUP BY f.category_id, f.category_name, f.product_id, f.product_name
          HAVING COUNT(*) FILTER (WHERE f.order_status <> 'cancelled') = 0
          ORDER BY f.product_id ASC
          `,
        );
        const norm = await client.query(
          `
          SELECT
            cat.category_id,
            cat.name AS category_name,
            p.product_id,
            p.name AS product_name,
            COUNT(o.order_id) FILTER (WHERE o.status <> 'cancelled')::int AS active_orders,
            COUNT(o.order_id) FILTER (WHERE o.status = 'cancelled')::int AS cancelled_orders
          FROM public.products p
          JOIN public.categories cat
            ON cat.org_id = p.org_id AND cat.category_id = p.category_id
          LEFT JOIN public.order_items oi
            ON oi.org_id = p.org_id AND oi.product_id = p.product_id
          LEFT JOIN public.orders o
            ON o.org_id = oi.org_id AND o.order_id = oi.order_id
          WHERE p.org_id = current_setting('app.tenant_id', true)
          GROUP BY cat.category_id, cat.name, p.product_id, p.name
          HAVING COUNT(o.order_id) FILTER (WHERE o.status <> 'cancelled') = 0
          ORDER BY p.product_id ASC
          `,
        );
        return {
          orgId,
          topic,
          anomalyType: "Deletion anomaly (3NF fix)",
          flatDesignResult: flat.rows,
          normalized3nfResult: norm.rows,
          explanation:
            "In staging.flat_sales, purging cancelled order ORD-2026-008 deletes the only trace of category Spices & Herbs and Iranian Saffron. In 3NF, categories and products survive independently of orders.",
        };
      }

      case "multi_phone_and_tag_atomicity": {
        const flat = await client.query(
          `
          SELECT DISTINCT
            customer_id,
            customer_phones,
            line_tags
          FROM staging.flat_sales
          WHERE org_id = current_setting('app.tenant_id', true) AND (customer_phones LIKE '%,%' OR line_tags LIKE '%,%')
          ORDER BY customer_id ASC
          `,
        );
        const norm = await client.query(
          `
          SELECT customer_id, name, primary_phone
          FROM public.customers
          WHERE org_id = current_setting('app.tenant_id', true)
          ORDER BY customer_id ASC
          `,
        );
        return {
          orgId,
          topic,
          anomalyType: "1NF atomicity violation",
          flatDesignResult: flat.rows,
          normalized3nfResult: norm.rows,
          explanation:
            "staging.flat_sales packs comma-separated phone numbers and tags into single text cells (breaking 1NF). Migration 002 splits repeating lists into atomic columns/rows before 2NF and 3NF.",
        };
      }
    }
}

/**
 * Compare flat vs normalized designs for specific anomaly topics.
 * Uses forTenant to set the company context.
 */
export async function compareFlatVsNormalized(
  databaseUrl: string,
  orgId: string,
  topic: CompareTopic,
): Promise<{
  orgId: string;
  topic: CompareTopic;
  anomalyType: string;
  flatDesignResult: Record<string, unknown>[];
  normalized3nfResult: Record<string, unknown>[];
  explanation: string;
}> {
  return forTenant(databaseUrl, orgId, (client) =>
    compareFlatVsNormalizedWithClient(client, orgId, topic),
  );
}
