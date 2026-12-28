import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { resolveCliVar, withPgClient } from "../src/db/client.ts";
import { runMigrations, type SqlMigrationEntry } from "../src/db/migrate.ts";
import { seedOrganizationFromDemo } from "../src/db/seed.ts";
import {
  applyAuthMigrations,
  callMcpTool,
  registerOAuthClientAndGetToken,
  signUpAndCreateOrg,
} from "./helpers.ts";

function requireTestDatabaseUrl(): string {
  const url = resolveCliVar("TEST_DATABASE_URL")?.trim();
  if (!url) {
    throw new Error(
      "TEST_DATABASE_URL is required for migration tests (no fallback to DATABASE_URL because beforeAll drops and recreates tables). Set TEST_DATABASE_URL in .dev.vars pointing to your disposable Neon test branch.",
    );
  }
  return url;
}

describe("Step 06: Row-Level Security and Production Tools - migrations, constraints, and multi-tenant MCP tools", () => {
  beforeAll(async () => {
    const dbUrl = requireTestDatabaseUrl();
    const typedEnv = env as Cloudflare.Env & {
      TEST_PG_MIGRATIONS: SqlMigrationEntry[];
    };

    await withPgClient(dbUrl, async (client) => {
      await client.query("DROP SCHEMA IF EXISTS staging CASCADE;");
      await client.query(`
        DROP TABLE IF EXISTS
          public.policy_passages,
          public.policy_documents,
          public.order_items,
          public.orders,
          public.products,
          public.categories,
          public.customers,
          public.company_settings,
          public.schema_migrations
        CASCADE;
      `);
    });

    const first = await runMigrations(dbUrl, typedEnv.TEST_PG_MIGRATIONS);
    expect(first.applied).toEqual([
      "001_staging_flat_sales.sql",
      "002_1nf.sql",
      "003_2nf.sql",
      "004_3nf_sales_schema.sql",
      "005_connector_role.sql",
      "006_row_level_security.sql",
      "007_tenant_registry.sql",
      "008_pgvector_policies.sql",
    ]);

    const second = await runMigrations(dbUrl, typedEnv.TEST_PG_MIGRATIONS);
    expect(second.applied).toEqual([]);
    expect(second.skipped).toEqual(first.applied);
  }, 30_000);

  it("enforces CHECK, UNIQUE, NOT NULL, and composite (org_id, ...) foreign keys", async () => {
    const dbUrl = requireTestDatabaseUrl();

    await withPgClient(dbUrl, async (client) => {
      // Negative/zero quantity must fail CHECK (quantity > 0).
      await expect(
        client.query(
          `INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price_pkr)
           VALUES ('org_demo_karachi', 'ORD-2026-001', 'SKU-TEA-900G', 0, 1650.00)`,
        ),
      ).rejects.toThrow();

      // Invalid order status must fail CHECK constraint.
      await expect(
        client.query(
          `INSERT INTO public.orders (org_id, order_id, customer_id, order_date, status)
           VALUES ('org_demo_karachi', 'ORD-BAD-STATUS', 'CUST-101', '2026-12-01', 'unknown')`,
        ),
      ).rejects.toThrow();

      // Cross-tenant foreign key link (org_demo_karachi order pointing to org_demo_lahore customer) must fail.
      await expect(
        client.query(
          `INSERT INTO public.orders (org_id, order_id, customer_id, order_date, status)
           VALUES ('org_demo_karachi', 'ORD-CROSS-ORG', 'CUST-201', '2026-12-01', 'confirmed')`,
        ),
      ).rejects.toThrow();

      // Duplicate customer email within the same org fails UNIQUE (org_id, email).
      await expect(
        client.query(
          `INSERT INTO public.customers (org_id, customer_id, name, email, city, address)
           VALUES ('org_demo_karachi', 'CUST-DUP', 'Dup', 'orders@alnoorgrocers.pk', 'Karachi', 'Street 1')`,
        ),
      ).rejects.toThrow();
    });
  });

  it(
    "scopes describe_schema, answer_business_question, and compare_designs strictly by signed-in org_id",
    { timeout: 60000 },
    async () => {
    const dbUrl = requireTestDatabaseUrl();
    await applyAuthMigrations();

    const companyA = await signUpAndCreateOrg({
      name: "Amina Tariq",
      email: `amina-${crypto.randomUUID()}@companya.pk`,
      password: "Password123!",
      orgName: "Company A",
      orgSlug: `company-a-${crypto.randomUUID().slice(0, 8)}`,
    });
    const companyB = await signUpAndCreateOrg({
      name: "Usman Gill",
      email: `usman-${crypto.randomUUID()}@companyb.pk`,
      password: "Password123!",
      orgName: "Company B",
      orgSlug: `company-b-${crypto.randomUUID().slice(0, 8)}`,
    });

    const seeded = await seedOrganizationFromDemo(dbUrl, companyA.orgId);
    expect(seeded.orders).toBeGreaterThan(0);
    expect(seeded.customers).toBeGreaterThan(0);

    const tokenA = await registerOAuthClientAndGetToken({
      cookie: companyA.cookie,
      clientId: `client-a-${crypto.randomUUID()}`,
    });
    const tokenB = await registerOAuthClientAndGetToken({
      cookie: companyB.cookie,
      clientId: `client-b-${crypto.randomUUID()}`,
    });

    // 1. describe_schema sees Company A rows for A, 0 rows for B.
    const schemaA = await callMcpTool(tokenA, "describe_schema", {});
    expect(schemaA.status).toBe(200);
    const parsedSchemaA = schemaA.parsed as {
      orgId: string;
      tables: Array<{ tableName: string; orgRowCount: number }>;
    };
    expect(parsedSchemaA.orgId).toBe(companyA.orgId);
    expect(
      parsedSchemaA.tables.find((t) => t.tableName === "customers")?.orgRowCount,
    ).toBeGreaterThan(0);

    const schemaB = await callMcpTool(tokenB, "describe_schema", {});
    expect(schemaB.status).toBe(200);
    const parsedSchemaB = schemaB.parsed as {
      orgId: string;
      tables: Array<{ tableName: string; orgRowCount: number }>;
    };
    expect(parsedSchemaB.orgId).toBe(companyB.orgId);

    // Debug: Show which tables have non-zero counts for Company B
    const nonZeroTables = parsedSchemaB.tables.filter(t => t.orgRowCount > 0);
    if (nonZeroTables.length > 0) {
      console.log("Company B sees non-zero row counts:", nonZeroTables);
    }

    expect(
      parsedSchemaB.tables.every((t) => t.orgRowCount === 0),
    ).toBe(true);

    // 2. answer_business_question returns real answers for A and empty rows for B.
    const priceChangesA = await callMcpTool(tokenA, "answer_business_question", {
      question: "orders_with_price_changes",
    });
    expect(priceChangesA.status).toBe(200);
    const priceData = priceChangesA.parsed as {
      rows: Array<{ product_id: string; historical_unit_price_pkr: string }>;
    };
    expect(priceData.rows.some((r) => r.product_id === "SKU-OIL-5L")).toBe(true);

    const unorderedA = await callMcpTool(tokenA, "answer_business_question", {
      question: "customers_without_orders",
    });
    expect(
      (unorderedA.parsed as { rows: Array<{ customer_id: string }> }).rows.map(
        (r) => r.customer_id,
      ),
    ).toContain("CUST-106");

    const revB = await callMcpTool(tokenB, "answer_business_question", {
      question: "revenue_by_customer",
    });
    expect((revB.parsed as { rows: unknown[] }).rows).toEqual([]);

    // 3. compare_designs highlights anomalies in flat_sales vs 3NF clean state.
    const compareAddr = await callMcpTool(tokenA, "compare_designs", {
      topic: "customer_address_consistency",
    });
    const compareParsed = compareAddr.parsed as {
      flatDesignResult: Array<{ customer_id: string; distinct_addresses: number }>;
      normalized3nfResult: Array<{ customer_id: string; distinct_addresses: number }>;
    };
    expect(
      compareParsed.flatDesignResult.some(
        (r) => r.customer_id === "CUST-101" && r.distinct_addresses > 1,
      ),
    ).toBe(true);
    expect(
      compareParsed.normalized3nfResult.every(
        (r) => r.distinct_addresses === 1,
      ),
    ).toBe(true);
  });
});
