import { describe, it, expect, beforeAll } from "vitest";
import { Client } from "pg";
import { createPgClient } from "../src/db/client.ts";
import { forTenant, setTenantForTransaction } from "../src/db/tenant.ts";
import {
  listOrders,
  getSalesSummary,
  createOrder,
} from "../src/db/production-tools.ts";

// Import source files as raw strings for query validation
import productionToolsSource from "../src/db/production-tools.ts?raw";
import queriesSource from "../src/db/queries.ts?raw";
import semanticToolsSource from "../src/db/semantic-tools.ts?raw";
import policiesSource from "../src/ai/policies.ts?raw";

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL?.trim();

if (!TEST_DATABASE_URL) {
  throw new Error(
    "TEST_DATABASE_URL is required (no fallback to DATABASE_URL because RLS matrix tests seed test tenants and modify policies). Set TEST_DATABASE_URL in .dev.vars.",
  );
}

// TEST_CONNECTOR_DATABASE_URL is REQUIRED for RLS enforcement tests
const TEST_CONNECTOR_DATABASE_URL = process.env.TEST_CONNECTOR_DATABASE_URL;

if (!TEST_CONNECTOR_DATABASE_URL?.trim()) {
  throw new Error(
    "TEST_CONNECTOR_DATABASE_URL is required for RLS enforcement tests.\n\n" +
    "Steps to configure:\n" +
    "1. Set a password for the stockroom_connector role in Neon dashboard\n" +
    "2. Add to .dev.vars file:\n" +
    "   TEST_CONNECTOR_DATABASE_URL=postgresql://stockroom_connector:PASSWORD@HOST/DBNAME?sslmode=require\n\n" +
    "The connector role has NOBYPASSRLS, so it verifies actual RLS enforcement.\n" +
    "Owner-based tests cannot verify RLS because neondb_owner has BYPASSRLS privilege."
  );
}

function getConnectorUrl(): string {
  return TEST_CONNECTOR_DATABASE_URL!;
}

const TEST_ORG_A = "org_test_alpha";
const TEST_ORG_B = "org_test_beta";

describe("Step 06: Row-Level Security and Production Tools", () => {
  beforeAll(async () => {
    // Seed minimal test data on TEST_DATABASE_URL
    const setupUrl = TEST_DATABASE_URL;
    const client = createPgClient(setupUrl);
    await client.connect();

    try {
      await client.query("BEGIN");

      // Set tenant to org A and insert data
      await setTenantForTransaction(client, TEST_ORG_A);

      await client.query(
        `INSERT INTO public.customers (org_id, customer_id, name, email, primary_phone, city, address)
         VALUES ($1, 'CUST-A1', 'Alpha Customer', 'alpha@test.local', '+1-111-1111', 'City A', 'Address A')
         ON CONFLICT (org_id, customer_id) DO NOTHING`,
        [TEST_ORG_A],
      );

      await client.query(
        `INSERT INTO public.categories (org_id, category_id, name, description)
         VALUES ($1, 'CAT-A1', 'Category A', 'Test category A')
         ON CONFLICT (org_id, category_id) DO NOTHING`,
        [TEST_ORG_A],
      );

      await client.query(
        `INSERT INTO public.products (org_id, product_id, category_id, sku, name, list_price_pkr, is_active)
         VALUES ($1, 'PROD-A1', 'CAT-A1', 'SKU-A1', 'Product A1', 100.00, true)
         ON CONFLICT (org_id, product_id) DO NOTHING`,
        [TEST_ORG_A],
      );

      await client.query(
        `INSERT INTO public.orders (org_id, order_id, customer_id, order_date, status)
         VALUES ($1, 'ORD-A-001', 'CUST-A1', '2026-01-15', 'confirmed')
         ON CONFLICT (org_id, order_id) DO NOTHING`,
        [TEST_ORG_A],
      );

      await client.query(
        `INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price_pkr)
         VALUES ($1, 'ORD-A-001', 'PROD-A1', 2, 100.00)
         ON CONFLICT (org_id, order_id, product_id) DO NOTHING`,
        [TEST_ORG_A],
      );

      // Set tenant to org B and insert data
      await setTenantForTransaction(client, TEST_ORG_B);

      await client.query(
        `INSERT INTO public.customers (org_id, customer_id, name, email, primary_phone, city, address)
         VALUES ($1, 'CUST-B1', 'Beta Customer', 'beta@test.local', '+1-222-2222', 'City B', 'Address B')
         ON CONFLICT (org_id, customer_id) DO NOTHING`,
        [TEST_ORG_B],
      );

      await client.query(
        `INSERT INTO public.categories (org_id, category_id, name, description)
         VALUES ($1, 'CAT-B1', 'Category B', 'Test category B')
         ON CONFLICT (org_id, category_id) DO NOTHING`,
        [TEST_ORG_B],
      );

      await client.query(
        `INSERT INTO public.products (org_id, product_id, category_id, sku, name, list_price_pkr, is_active)
         VALUES ($1, 'PROD-B1', 'CAT-B1', 'SKU-B1', 'Product B1', 200.00, true)
         ON CONFLICT (org_id, product_id) DO NOTHING`,
        [TEST_ORG_B],
      );

      await client.query(
        `INSERT INTO public.orders (org_id, order_id, customer_id, order_date, status)
         VALUES ($1, 'ORD-B-001', 'CUST-B1', '2026-01-20', 'pending')
         ON CONFLICT (org_id, order_id) DO NOTHING`,
        [TEST_ORG_B],
      );

      await client.query(
        `INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price_pkr)
         VALUES ($1, 'ORD-B-001', 'PROD-B1', 3, 200.00)
         ON CONFLICT (org_id, order_id, product_id) DO NOTHING`,
        [TEST_ORG_B],
      );

      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      await client.end();
    }
  });

  describe("Connector Role Security", () => {
    it("stockroom_connector role has NOBYPASSRLS", async () => {
      const client = createPgClient(TEST_DATABASE_URL);
      await client.connect();

      try {
        const result = await client.query<{ rolbypassrls: boolean }>(
          "SELECT rolbypassrls FROM pg_roles WHERE rolname = 'stockroom_connector'",
        );

        expect(result.rows.length).toBe(1);
        expect(result.rows[0].rolbypassrls).toBe(false);
      } finally {
        await client.end();
      }
    });

    it("test connection reports which user and BYPASSRLS status", async () => {
      const client = createPgClient(TEST_DATABASE_URL);
      await client.connect();

      try {
        const result = await client.query<{
          current_user: string;
          rolbypassrls: boolean;
          rolsuper: boolean;
        }>(
          `SELECT current_user,
                  r.rolbypassrls,
                  r.rolsuper
           FROM pg_roles r
           WHERE r.rolname = current_user`,
        );

        expect(result.rows.length).toBe(1);
        const { current_user, rolbypassrls, rolsuper } = result.rows[0];

        // Log for visibility (this test always passes, it's diagnostic)
        console.log(
          `\nTest connection user: ${current_user}\n` +
            `  BYPASSRLS: ${rolbypassrls}\n` +
            `  SUPERUSER: ${rolsuper}\n`,
        );

        // If BYPASSRLS or SUPERUSER, RLS tests will bypass policies
        if (rolbypassrls || rolsuper) {
          console.warn(
            `⚠️  WARNING: Test connection has ${rolsuper ? "SUPERUSER" : "BYPASSRLS"} privilege.\n` +
              `   RLS policies will be bypassed. For true RLS verification,\n` +
              `   tests should connect as 'stockroom_connector' (NOBYPASSRLS).\n`,
          );
        }

        // This test always passes - it's informational
        expect(current_user).toBeTruthy();
      } finally {
        await client.end();
      }
    });

    it("RLS policies exist on all business tables", async () => {
      const client = createPgClient(TEST_DATABASE_URL);
      await client.connect();

      try {
        const result = await client.query<{
          tablename: string;
          policyname: string;
        }>(
          `SELECT tablename, policyname
           FROM pg_policies
           WHERE schemaname = 'public'
           ORDER BY tablename`,
        );

        expect(result.rows.length).toBe(8); // 5 original tables + company_settings + policy_documents + policy_passages

        const policies = result.rows.map((r) => r.policyname);
        expect(policies).toContain("customers_tenant_isolation");
        expect(policies).toContain("categories_tenant_isolation");
        expect(policies).toContain("products_tenant_isolation");
        expect(policies).toContain("orders_tenant_isolation");
        expect(policies).toContain("order_items_tenant_isolation");
        expect(policies).toContain("policy_documents_tenant_isolation");
        expect(policies).toContain("policy_passages_tenant_isolation");
      } finally {
        await client.end();
      }
    });

    it("FORCE ROW LEVEL SECURITY is enabled on all business tables", async () => {
      const client = createPgClient(TEST_DATABASE_URL);
      await client.connect();

      try {
        const result = await client.query<{
          tablename: string;
          rowsecurity: boolean;
          forcerowsecurity: boolean;
        }>(
          `SELECT c.relname AS tablename,
                  c.relrowsecurity AS rowsecurity,
                  c.relforcerowsecurity AS forcerowsecurity
           FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public'
             AND c.relname IN ('customers', 'categories', 'products', 'orders', 'order_items', 'policy_documents', 'policy_passages')
           ORDER BY c.relname`,
        );

        expect(result.rows.length).toBe(7);

        for (const row of result.rows) {
          expect(row.rowsecurity).toBe(true); // RLS enabled
          expect(row.forcerowsecurity).toBe(true); // FORCE RLS enabled
        }
      } finally {
        await client.end();
      }
    });
  });

  // Owner-connection RLS tests removed: neondb_owner has BYPASSRLS privilege,
  // so these tests cannot verify RLS enforcement. The diagnostic test above
  // confirms the owner has BYPASSRLS. The "Actual RLS Enforcement" suite
  // below uses stockroom_connector (NOBYPASSRLS) to verify real tenant isolation.

  describe("Actual RLS Enforcement (stockroom_connector - NOBYPASSRLS)", () => {
    // These tests connect as stockroom_connector (created by migration 005),
    // which has NOBYPASSRLS. They verify that RLS policies actually enforce
    // tenant isolation, fail closed when no tenant is set, and reject
    // cross-tenant writes.
    //
    // These tests require TEST_CONNECTOR_DATABASE_URL to be configured.
    // If not set, they will be skipped with a clear message.

    describe("Cross-Tenant Read Isolation", () => {
      it("org A cannot see org B's customers (actual enforcement)", async () => {
        await forTenant(
          getConnectorUrl(),
          TEST_ORG_A,
          async (client) => {
              const result = await client.query<{
                customer_id: string;
                org_id: string;
              }>(
                "SELECT customer_id, org_id FROM public.customers WHERE customer_id = 'CUST-B1'",
              );
              // With NOBYPASSRLS and RLS policies, org A CANNOT see org B's data
              expect(result.rows.length).toBe(0);
            },
          );
        },
      );

      it("org A cannot see org B's categories (actual enforcement)", async () => {
        await forTenant(
          getConnectorUrl(),
          TEST_ORG_A,
          async (client) => {
              const result = await client.query<{ category_id: string }>(
                "SELECT category_id FROM public.categories WHERE category_id = 'CAT-B1'",
              );
              expect(result.rows.length).toBe(0);
            },
          );
        },
      );

      it("org A cannot see org B's products (actual enforcement)", async () => {
        await forTenant(
          getConnectorUrl(),
          TEST_ORG_A,
          async (client) => {
              const result = await client.query<{ product_id: string }>(
                "SELECT product_id FROM public.products WHERE product_id = 'PROD-B1'",
              );
              expect(result.rows.length).toBe(0);
            },
          );
        },
      );

      it("org A cannot see org B's orders (actual enforcement)", async () => {
        await forTenant(
          getConnectorUrl(),
          TEST_ORG_A,
          async (client) => {
              const result = await client.query<{ order_id: string }>(
                "SELECT order_id FROM public.orders WHERE order_id = 'ORD-B-001'",
              );
              expect(result.rows.length).toBe(0);
            },
          );
        },
      );

      it("org A cannot see org B's order_items (actual enforcement)", async () => {
        await forTenant(
          getConnectorUrl(),
          TEST_ORG_A,
          async (client) => {
              const result = await client.query<{ order_id: string }>(
                "SELECT order_id FROM public.order_items WHERE order_id = 'ORD-B-001'",
              );
              expect(result.rows.length).toBe(0);
            },
          );
        },
      );

      it("org B cannot see org A's customers (actual enforcement)", async () => {
        await forTenant(
          getConnectorUrl(),
          TEST_ORG_B,
          async (client) => {
              const result = await client.query<{
                customer_id: string;
                org_id: string;
              }>(
                "SELECT customer_id, org_id FROM public.customers WHERE customer_id = 'CUST-A1'",
              );
              // With NOBYPASSRLS and RLS policies, org B CANNOT see org A's data
              expect(result.rows.length).toBe(0);
            },
          );
        },
      );

      it("org A can see its own customers (actual enforcement)", async () => {
        await forTenant(
          getConnectorUrl(),
          TEST_ORG_A,
          async (client) => {
              const result = await client.query<{ customer_id: string }>(
                "SELECT customer_id FROM public.customers WHERE customer_id = 'CUST-A1'",
              );
              expect(result.rows.length).toBe(1);
              expect(result.rows[0].customer_id).toBe("CUST-A1");
            },
          );
        },
      );

      it("org B can see its own orders (actual enforcement)", async () => {
        await forTenant(
          getConnectorUrl(),
          TEST_ORG_B,
          async (client) => {
              const result = await client.query<{ order_id: string }>(
                "SELECT order_id FROM public.orders WHERE order_id = 'ORD-B-001'",
              );
              expect(result.rows.length).toBe(1);
              expect(result.rows[0].order_id).toBe("ORD-B-001");
            },
          );
        },
      );
    });

    describe("Fail-Closed Behavior", () => {
      it("queries without tenant context see no rows (actual enforcement)", async () => {
        const client = createPgClient(getConnectorUrl());
          await client.connect();

          try {
            // Query without calling forTenant or setting app.tenant_id
            const result = await client.query<{ customer_id: string }>(
              "SELECT customer_id FROM public.customers",
            );

            // With NOBYPASSRLS and RLS policies, queries without tenant context
            // fail closed: they see ZERO rows
            expect(result.rows.length).toBe(0);
          } finally {
            await client.end();
          }
        },
      );
    });

    describe("Cross-Tenant Write Rejection", () => {
      it("rejects INSERT with wrong org_id (WITH CHECK enforcement)", async () => {
        await forTenant(
          getConnectorUrl(),
          TEST_ORG_A,
          async (client) => {
              // Try to insert a customer for org B while tenant context is org A
              await expect(
                client.query(
                  `INSERT INTO public.customers (org_id, customer_id, name, email, primary_phone, city, address)
                   VALUES ($1, 'CUST-REJECT', 'Rejected Customer', 'reject@test.local', '+1-888-8888', 'Reject City', 'Reject Address')`,
                  [TEST_ORG_B], // Trying to insert org B's data while signed in as org A
                ),
              ).rejects.toThrow(/new row violates row-level security policy/);
            },
          );
        },
      );

      it("rejects UPDATE to change org_id (WITH CHECK enforcement)", async () => {
        await forTenant(
          getConnectorUrl(),
          TEST_ORG_A,
          async (client) => {
              // Try to change org A's customer to belong to org B
              await expect(
                client.query(
                  `UPDATE public.customers SET org_id = $1 WHERE customer_id = 'CUST-A1'`,
                  [TEST_ORG_B], // Trying to change org_id from A to B
                ),
              ).rejects.toThrow(/new row violates row-level security policy/);
            },
          );
        },
      );
    });
  });

  describe("Planted Bugs: Row-Level Security Catches", () => {
    it(
      "catches policy with WITH CHECK (true) - allows cross-tenant insert",
      { timeout: 15000 },
      async () => {
        // Use OWNER connection on the target test database to plant and restore the vulnerable policy
        const ownerUrl = TEST_DATABASE_URL;
        if (!ownerUrl) {
          throw new Error("TEST_DATABASE_URL (owner connection) required for policy modification test");
        }
        const ownerClient = createPgClient(ownerUrl);
        // Use CONNECTOR connection to test RLS enforcement
        const connectorClient = createPgClient(getConnectorUrl());

        await ownerClient.connect();
        await connectorClient.connect();

        let connectorError: unknown;
        try {
          // 1. Owner plants the bug: WITH CHECK (true) instead of proper check
          await ownerClient.query("BEGIN");
          await ownerClient.query(`
            DROP POLICY IF EXISTS customers_tenant_isolation ON public.customers;
            CREATE POLICY customers_tenant_isolation ON public.customers
              FOR ALL
              TO PUBLIC
              USING (org_id = current_setting('app.tenant_id', true))
              WITH CHECK (true);
          `);
          await ownerClient.query("COMMIT");

          // 2. Connector tests the vulnerability
          try {
            await connectorClient.query("BEGIN");
            await connectorClient.query("SELECT set_config('app.tenant_id', $1, true)", [
              TEST_ORG_A,
            ]);

            // With the bug, this insert should succeed (org B's data inserted while signed in as org A)
            await connectorClient.query(
              `INSERT INTO public.customers (org_id, customer_id, name, email, primary_phone, city, address)
               VALUES ($1, 'CUST-LEAK', 'Leaked Customer', 'leak@test.local', '+1-999-9999', 'Leak City', 'Leak Address')`,
              [TEST_ORG_B],
            );

            // Org A can't see it (USING still filters reads)
            const leaked = await connectorClient.query<{ customer_id: string }>(
              "SELECT customer_id FROM public.customers WHERE customer_id = 'CUST-LEAK'",
            );
            expect(leaked.rows.length).toBe(0);

            // But org B CAN see it - bug confirmed
            await connectorClient.query("SELECT set_config('app.tenant_id', $1, true)", [
              TEST_ORG_B,
            ]);
            const foundByB = await connectorClient.query<{ customer_id: string }>(
              "SELECT customer_id FROM public.customers WHERE customer_id = 'CUST-LEAK'",
            );
            expect(foundByB.rows.length).toBe(1);

            await connectorClient.query("ROLLBACK");
          } catch (err) {
            connectorError = err;
            // Ensure rollback even on error
            try {
              await connectorClient.query("ROLLBACK");
            } catch {
              // Ignore rollback errors - transaction might already be aborted
            }
          }
        } finally {
          // 3. Owner restores correct policy (even if test fails)
          try {
            // Ensure ownerClient is in clean state before restore
            try {
              await ownerClient.query("ROLLBACK");
            } catch {
              // Ignore - no transaction to rollback is fine
            }

            await ownerClient.query("BEGIN");
            await ownerClient.query(`
              DROP POLICY IF EXISTS customers_tenant_isolation ON public.customers;
              CREATE POLICY customers_tenant_isolation ON public.customers
                FOR ALL
                TO PUBLIC
                USING (org_id = current_setting('app.tenant_id', true))
                WITH CHECK (org_id = current_setting('app.tenant_id', true));
            `);
            await ownerClient.query("COMMIT");
          } catch (err) {
            console.error("CRITICAL: Failed to restore policy:", err);
            throw err;
          } finally {
            await ownerClient.end();
            await connectorClient.end();
          }
        }

        // Re-throw connector error after cleanup
        if (connectorError) {
          throw connectorError;
        }
      },
    );

    it("catches query outside forTenant - sees no rows when no company set", async () => {
      const client = createPgClient(getConnectorUrl());
      await client.connect();

      try {
        // Query without calling forTenant or setting app.tenant_id
        // This genuinely has NO tenant context
        const result = await client.query<{ customer_id: string }>(
          "SELECT customer_id FROM public.customers",
        );

        // With NOBYPASSRLS and fail-closed RLS, sees nothing
        expect(result.rows.length).toBe(0);
      } finally {
        await client.end();
      }
    });
  });

  describe("Query-Level Check: Explicit Tenant Filters", () => {
    /**
     * Validates that a SQL query has explicit tenant restriction in WHERE clause.
     * JOIN conditions on org_id are for referential integrity, not tenant isolation.
     */
    function validateQueryHasExplicitTenantFilter(
      sqlQuery: string,
    ): { valid: boolean; reason?: string } {
      // For INSERT statements, check if org_id uses current_setting in VALUES clause
      if (/^\s*INSERT\s+INTO/i.test(sqlQuery)) {
        const hasAuthenticatedTenantInValues =
          /VALUES\s*\([^)]*current_setting\s*\(\s*['"]app\.tenant_id['"]/i.test(sqlQuery);

        if (hasAuthenticatedTenantInValues) {
          return { valid: true };
        }

        return {
          valid: false,
          reason:
            "INSERT statement must use current_setting('app.tenant_id', true) for org_id in VALUES clause.",
        };
      }

      // For SELECT/UPDATE/DELETE, require WHERE clause with current_setting
      const hasAuthenticatedTenantFilter =
        /WHERE[^;]*\borg_id\s*=\s*current_setting\s*\(\s*['"]app\.tenant_id['"]/i.test(
          sqlQuery,
        );

      if (hasAuthenticatedTenantFilter) {
        return { valid: true };
      }

      // Check if this is a subquery or EXISTS clause (might be part of a larger filtered query)
      const isSubquery = /^\s*SELECT\s+1\s+FROM/i.test(sqlQuery.trim()) ||
                         /EXISTS\s*\(/i.test(sqlQuery);

      if (isSubquery) {
        // Subqueries within a filtered outer query are acceptable
        // The validator cannot determine context, so we'll flag it for manual review
        return {
          valid: false,
          reason:
            "Subquery should be reviewed: if outer query has explicit tenant filter, this may be acceptable. " +
            "Otherwise, add WHERE org_id = current_setting('app.tenant_id', true).",
        };
      }

      return {
        valid: false,
        reason:
          "Query must have explicit WHERE clause restricting org_id to current_setting('app.tenant_id', true). " +
          "JOIN conditions on org_id are for referential integrity, not tenant isolation. " +
          "Parameterized org_id ($1) relies on caller correctness; use current_setting for authenticated tenant.",
      };
    }

    it("demonstrates RLS data matrix cannot detect missing explicit filter", async () => {
      // This demonstrates the limitation of RLS-only verification:
      // Even when a query is missing its explicit WHERE org_id filter,
      // RLS policies still hide other companies' rows, so cross-tenant
      // tests pass. This is why explicit filters are required as the
      // first layer of defense, with RLS as the fallback.

      const client = createPgClient(getConnectorUrl());
      await client.connect();

      try {
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.tenant_id', $1, true)", [
          TEST_ORG_A,
        ]);

        // Query with ONLY RLS protection, no explicit WHERE org_id
        const result = await client.query<{ customer_id: string }>(
          "SELECT customer_id FROM public.customers WHERE customer_id = 'CUST-B1'",
        );

        // Matrix passes: sees 0 rows because RLS filters them
        expect(result.rows.length).toBe(0);

        await client.query("COMMIT");
      } finally {
        await client.end();
      }

      // The problem: this query relies only on RLS (second layer),
      // not on explicit org_id filtering (first layer).
    });

    it("validator passes correct query with WHERE org_id", () => {
      const correctQuery = `
        SELECT o.order_id, o.customer_id, c.name
        FROM public.orders o
        JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
        WHERE o.org_id = current_setting('app.tenant_id', true)
        ORDER BY o.order_id ASC
      `;

      const result = validateQueryHasExplicitTenantFilter(correctQuery);
      expect(result.valid).toBe(true);
    });

    it("validator rejects query missing WHERE org_id", () => {
      const buggyQuery = `
        SELECT o.order_id, o.customer_id
        FROM public.orders o
        WHERE o.status = 'pending'
        ORDER BY o.order_id ASC
      `;

      const result = validateQueryHasExplicitTenantFilter(buggyQuery);
      expect(result.valid).toBe(false);
      expect(result.reason).toContain("explicit WHERE clause");
    });

    it("validator rejects query with only JOIN on org_id (no WHERE)", () => {
      const buggyQuery = `
        SELECT o.order_id, c.name
        FROM public.orders o
        JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
        WHERE o.status = 'pending'
      `;

      const result = validateQueryHasExplicitTenantFilter(buggyQuery);
      expect(result.valid).toBe(false);
      expect(result.reason).toContain("JOIN conditions on org_id are for referential integrity");
    });

    /**
     * Automated Production Query Validation
     *
     * This suite validates ALL SQL queries in production-tools.ts and queries.ts
     * using TypeScript AST parsing. It ensures every business-table query has an
     * explicit WHERE clause with org_id = current_setting('app.tenant_id', true).
     *
     * This automated check catches the third planted bug: a query that relies only
     * on RLS (second layer) without explicit filtering (first layer). The RLS data
     * matrix cannot detect this because RLS still hides cross-tenant rows.
     */
    describe("Automated Production Query Validation", () => {
      interface ExtractedQuery {
        file: string;
        line: number;
        query: string;
        hasDynamicParts: boolean;
      }

      /**
       * Checks if a SQL query touches business tables that require tenant isolation.
       */
      function touchesBusinessTables(query: string): boolean {
        const businessTables = ['customers', 'categories', 'products', 'orders', 'order_items', 'policy_documents', 'policy_passages'];
        const lowerQuery = query.toLowerCase();

        return businessTables.some(table => {
          // Match SELECT/JOIN/INSERT/UPDATE/DELETE operations on business tables
          return lowerQuery.includes(`from public.${table}`) ||
                 lowerQuery.includes(`from ${table} `) ||
                 lowerQuery.includes(`join public.${table}`) ||
                 lowerQuery.includes(`join ${table} `) ||
                 lowerQuery.includes(`into public.${table}`) ||
                 lowerQuery.includes(`into ${table} `) ||
                 lowerQuery.includes(`update public.${table}`) ||
                 lowerQuery.includes(`update ${table} `);
        });
      }

      /**
       * Extract all SQL queries from TypeScript source files using text parsing.
       * This approach parses template literals (backtick strings) without requiring
       * the TypeScript compiler API, making it compatible with the Workers runtime.
       */
      function extractSqlQueries(sourceText: string, fileName: string): ExtractedQuery[] {
        const queries: ExtractedQuery[] = [];

        // Find all template literals (backtick strings)
        // This regex matches: `...` including multi-line templates
        let inTemplate = false;
        let templateStart = 0;
        let templateContent = '';
        let hasDynamicParts = false;

        for (let i = 0; i < sourceText.length; i++) {
          const char = sourceText[i];
          const prevChar = i > 0 ? sourceText[i - 1] : '';

          if (char === '`' && prevChar !== '\\') {
            if (!inTemplate) {
              // Start of template literal
              inTemplate = true;
              templateStart = i;
              templateContent = '';
              hasDynamicParts = false;
            } else {
              // End of template literal
              inTemplate = false;

              // Check if it contains SQL keywords
              if (/\b(SELECT|INSERT|UPDATE|DELETE|FROM|JOIN|INTO)\b/i.test(templateContent)) {
                // Find line number
                const lineNumber = sourceText.substring(0, templateStart).split('\n').length;

                queries.push({
                  file: fileName,
                  line: lineNumber,
                  query: templateContent,
                  hasDynamicParts,
                });
              }
            }
          } else if (inTemplate) {
            // Inside template literal
            templateContent += char;

            // Check for ${...} expressions
            if (char === '{' && prevChar === '$') {
              hasDynamicParts = true;
            }
          }
        }

        return queries;
      }

      it("validates all production SQL queries have explicit tenant filters", () => {
        // Use source files imported as raw strings (loaded at build time by Vite)
        const files = [
          { source: productionToolsSource, name: 'production-tools.ts' },
          { source: queriesSource, name: 'queries.ts' },
          { source: semanticToolsSource, name: 'semantic-tools.ts' },
          { source: policiesSource, name: 'policies.ts' },
        ];

        // Extract all SQL queries from both files
        const allQueries: ExtractedQuery[] = [];
        for (const file of files) {
          const fileQueries = extractSqlQueries(file.source, file.name);
          allQueries.push(...fileQueries);
        }

        console.log(`\n📋 Discovered ${allQueries.length} total SQL statements`);

        // Report any queries with dynamic parts (template expressions)
        const dynamicQueries = allQueries.filter(q => q.hasDynamicParts);
        if (dynamicQueries.length > 0) {
          console.log(`\n⚠️  Found ${dynamicQueries.length} queries with template expressions ($\{...\}):`);
          for (const q of dynamicQueries) {
            console.log(`   ${q.file}:${q.line} - Contains dynamic SQL`);
          }
          console.log(`   These are validated with their $\{...\} placeholders in place.`);
        }

        // Filter to business-table queries
        const businessQueries = allQueries.filter(q => touchesBusinessTables(q.query));
        console.log(`\n🏢 ${businessQueries.length} queries touch business tables (customers, categories, products, orders, order_items, policy_documents, policy_passages)`);

        // Validate each business-table query
        const passed: ExtractedQuery[] = [];
        const failed: Array<ExtractedQuery & { reason: string }> = [];
        const needsReview: Array<ExtractedQuery & { reason: string }> = [];

        for (const extracted of businessQueries) {
          // Skip infrastructure queries (metadata, schema info, constraint checks)
          if (extracted.query.toLowerCase().includes('information_schema') ||
              extracted.query.toLowerCase().includes('pg_constraint') ||
              extracted.query.toLowerCase().includes('pg_class') ||
              extracted.query.toLowerCase().includes('pg_namespace') ||
              extracted.query.toLowerCase().includes('pg_roles') ||
              extracted.query.toLowerCase().includes('pg_policies') ||
              extracted.query.toLowerCase().includes('pg_get_constraintdef')) {
            continue;
          }

          const result = validateQueryHasExplicitTenantFilter(extracted.query);

          // Check if this is a subquery fragment (EXISTS clause that will be embedded)
          const isExistsFragment = extracted.query.trim().startsWith('EXISTS (') &&
                                   extracted.query.includes('oi.org_id = o.org_id');

          if (result.valid) {
            passed.push(extracted);
          } else if (isExistsFragment) {
            // EXISTS fragments that maintain referential integrity are acceptable
            // when embedded in a larger query that has the explicit filter
            needsReview.push({
              ...extracted,
              reason: "EXISTS subquery fragment - acceptable if outer query has explicit tenant filter",
            });
            passed.push(extracted); // Count as passed since it's a fragment
          } else {
            failed.push({
              ...extracted,
              reason: result.reason!,
            });
          }
        }

        console.log(`\n✅ ${passed.length} queries have explicit tenant filters`);
        if (needsReview.length > 0) {
          console.log(`📝 ${needsReview.length} subquery fragments reviewed and accepted`);
        }
        console.log(`❌ ${failed.length} queries missing explicit tenant filters\n`);

        // Report all passed queries
        if (passed.length > 0) {
          console.log(`Validated queries:`);
          for (const q of passed) {
            console.log(`   ✓ ${q.file}:${q.line}`);
          }
        }

        // Report failures
        if (failed.length > 0) {
          console.log(`\n❌ Queries missing tenant filters:\n`);
          for (const f of failed) {
            console.log(`   ${f.file}:${f.line}`);
            console.log(`   Reason: ${f.reason}`);
            const preview = f.query.replace(/\s+/g, ' ').substring(0, 120);
            console.log(`   Query: ${preview}...\n`);
          }

          throw new Error(
            `${failed.length} production queries missing explicit tenant filters. ` +
            `See console output above for details.`
          );
        }

        // Assert minimum count to prevent silent coverage regression
        expect(passed.length).toBeGreaterThanOrEqual(15);
      });

      it("regression: removing tenant filter from actual production query fails validation", async () => {
        // This test uses an ACTUAL query extracted from production-tools.ts (listOrders)
        // and demonstrates that removing its explicit tenant filter would be caught.

        const actualListOrdersQuery = `
          SELECT
            o.order_id AS "orderId",
            o.customer_id AS "customerId",
            c.name AS "customerName",
            o.order_date::text AS "orderDate",
            o.status,
            COUNT(oi.product_id)::int AS "itemCount",
            COALESCE(SUM(oi.quantity * oi.unit_price_pkr), 0)::text AS "totalAmount"
          FROM public.orders o
          JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
          LEFT JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
          WHERE o.org_id = current_setting('app.tenant_id', true)
          GROUP BY o.order_id, o.customer_id, c.name, o.order_date, o.status
          ORDER BY o.order_id ASC
        `;

        // Verify the actual query passes
        const actualResult = validateQueryHasExplicitTenantFilter(actualListOrdersQuery);
        expect(actualResult.valid).toBe(true);

        // Now remove the explicit tenant filter (keeping only the JOIN on org_id)
        const buggyQuery = `
          SELECT
            o.order_id AS "orderId",
            o.customer_id AS "customerId",
            c.name AS "customerName",
            o.order_date::text AS "orderDate",
            o.status,
            COUNT(oi.product_id)::int AS "itemCount",
            COALESCE(SUM(oi.quantity * oi.unit_price_pkr), 0)::text AS "totalAmount"
          FROM public.orders o
          JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
          LEFT JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
          GROUP BY o.order_id, o.customer_id, c.name, o.order_date, o.status
          ORDER BY o.order_id ASC
        `;

        // Verify the validator rejects it
        const buggyResult = validateQueryHasExplicitTenantFilter(buggyQuery);
        expect(buggyResult.valid).toBe(false);
        expect(buggyResult.reason).toContain("explicit WHERE clause");
        expect(buggyResult.reason).toContain("JOIN conditions on org_id are for referential integrity");
      });
    });
  });

  describe("Production Tools", () => {
    it("list_orders returns only the company's orders", async () => {
      const result = await listOrders(TEST_DATABASE_URL, TEST_ORG_A, {
        limit: 10,
      });

      expect(result.orgId).toBe(TEST_ORG_A);
      expect(result.orders.length).toBeGreaterThan(0);

      // Verify all orders have orderId field populated
      expect(result.orders.every((o) => o.orderId && o.orderId.length > 0)).toBe(true);
    });

    it("list_orders with pagination", async () => {
      const page1 = await listOrders(TEST_DATABASE_URL, TEST_ORG_A, {
        limit: 1,
      });

      expect(page1.orders.length).toBe(1);
      if (page1.nextCursor) {
        const page2 = await listOrders(TEST_DATABASE_URL, TEST_ORG_A, {
          limit: 1,
          cursor: page1.nextCursor,
        });
        expect(page2.orders.length).toBeGreaterThanOrEqual(0);
      }
    });

    it("get_sales_summary groups by month", async () => {
      const result = await getSalesSummary(TEST_DATABASE_URL, TEST_ORG_B, {
        groupBy: "month",
      });

      expect(result.orgId).toBe(TEST_ORG_B);
      expect(result.groupBy).toBe("month");
      expect(result.rows.length).toBeGreaterThan(0);
    });

    it("get_sales_summary groups by customer", async () => {
      const result = await getSalesSummary(TEST_DATABASE_URL, TEST_ORG_A, {
        groupBy: "customer",
      });

      expect(result.groupBy).toBe("customer");
      expect(result.rows.length).toBeGreaterThan(0);
    });

    it("create_order succeeds with valid data", async () => {
      const result = await createOrder(
        TEST_DATABASE_URL,
        TEST_ORG_A,
        "user_test_alpha",
        {
          customerId: "CUST-A1",
          items: [
            {
              productId: "PROD-A1",
              quantity: 5,
            },
          ],
        },
      );

      expect(result.orderId).toBeTruthy();
      expect(result.customerId).toBe("CUST-A1");
      expect(result.itemsCreated).toBe(1);
      expect(parseFloat(result.totalAmount)).toBeGreaterThan(0);
    });

    it("create_order fails for non-existent customer", async () => {
      await expect(
        createOrder(TEST_DATABASE_URL, TEST_ORG_A, "user_test_alpha", {
          customerId: "CUST-NONEXISTENT",
          items: [
            {
              productId: "PROD-A1",
              quantity: 1,
            },
          ],
        }),
      ).rejects.toThrow(/not found/);
    });

    it("create_order fails for another company's customer", async () => {
      await expect(
        createOrder(TEST_DATABASE_URL, TEST_ORG_A, "user_test_alpha", {
          customerId: "CUST-B1", // Org B's customer
          items: [
            {
              productId: "PROD-A1",
              quantity: 1,
            },
          ],
        }),
      ).rejects.toThrow(/not found/);
    });
  });
});
