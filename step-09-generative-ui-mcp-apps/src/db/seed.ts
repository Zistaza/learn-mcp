import path from "node:path";
import { pathToFileURL } from "node:url";
import { resolveCliVar, withPgClient } from "./client.ts";
import { setTenantForTransaction } from "./tenant.ts";

export const DEFAULT_DEMO_ORG_ID = "org_demo_karachi";

export interface SeedSummary {
  targetOrgId: string;
  sourceOrgId: string;
  categories: number;
  customers: number;
  products: number;
  orders: number;
  orderItems: number;
  flatRows: number;
  policyDocuments: number;
  policyPassages: number;
}

/**
 * Copy the demo company's staging and normalized 3NF sales dataset into `targetOrgId`.
 * Safe to run repeatedly (idempotent via ON CONFLICT DO NOTHING and flat-row check).
 *
 * With row-level security enabled, this script sets app.tenant_id to targetOrgId
 * so the INSERT statements can pass the WITH CHECK policies.
 */
export async function seedOrganizationFromDemo(
  databaseUrl: string,
  targetOrgId: string,
  sourceOrgId = DEFAULT_DEMO_ORG_ID,
): Promise<SeedSummary> {
  const trimmedTarget = targetOrgId.trim();
  if (!trimmedTarget) {
    throw new Error("targetOrgId must not be empty.");
  }

  return withPgClient(databaseUrl, async (client) => {
    await client.query("BEGIN");
    try {
      // Set the tenant for this transaction so row-level security policies allow the inserts
      await setTenantForTransaction(client, trimmedTarget);
      const catRes = await client.query(
        `
        INSERT INTO public.categories (org_id, category_id, name, description)
        SELECT $1, category_id, name, description
        FROM public.categories
        WHERE org_id = $2
        ON CONFLICT (org_id, category_id) DO NOTHING
        `,
        [trimmedTarget, sourceOrgId],
      );

      const custRes = await client.query(
        `
        INSERT INTO public.customers (org_id, customer_id, name, email, primary_phone, city, address)
        SELECT $1, customer_id, name, email, primary_phone, city, address
        FROM public.customers
        WHERE org_id = $2
        ON CONFLICT (org_id, customer_id) DO NOTHING
        `,
        [trimmedTarget, sourceOrgId],
      );

      const prodRes = await client.query(
        `
        INSERT INTO public.products (
          org_id, product_id, category_id, sku, name, list_price_pkr, is_active, description, description_embedding
        )
        SELECT $1, product_id, category_id, sku, name, list_price_pkr, is_active, description, description_embedding
        FROM public.products
        WHERE org_id = $2
        ON CONFLICT (org_id, product_id) DO NOTHING
        `,
        [trimmedTarget, sourceOrgId],
      );

      const orderRes = await client.query(
        `
        INSERT INTO public.orders (org_id, order_id, customer_id, order_date, status)
        SELECT $1, order_id, customer_id, order_date, status
        FROM public.orders
        WHERE org_id = $2
        ON CONFLICT (org_id, order_id) DO NOTHING
        `,
        [trimmedTarget, sourceOrgId],
      );

      const itemRes = await client.query(
        `
        INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price_pkr)
        SELECT $1, order_id, product_id, quantity, unit_price_pkr
        FROM public.order_items
        WHERE org_id = $2
        ON CONFLICT (org_id, order_id, product_id) DO NOTHING
        `,
        [trimmedTarget, sourceOrgId],
      );

      const existingFlat = await client.query<{ count: string }>(
        "SELECT COUNT(*)::text AS count FROM staging.flat_sales WHERE org_id = $1",
        [trimmedTarget],
      );
      let flatRows = 0;
      if (Number(existingFlat.rows[0]?.count ?? "0") === 0) {
        const flatRes = await client.query(
          `
          INSERT INTO staging.flat_sales (
            org_id, order_id, order_date, order_status,
            customer_id, customer_name, customer_email, customer_phones, customer_city, customer_address,
            category_id, category_name, category_description,
            product_id, product_name, list_price_pkr, quantity, unit_price_pkr, line_tags
          )
          SELECT
            $1, order_id, order_date, order_status,
            customer_id, customer_name, customer_email, customer_phones, customer_city, customer_address,
            category_id, category_name, category_description,
            product_id, product_name, list_price_pkr, quantity, unit_price_pkr, line_tags
          FROM staging.flat_sales
          WHERE org_id = $2
          `,
          [trimmedTarget, sourceOrgId],
        );
        flatRows = flatRes.rowCount ?? 0;
      }

      const policyDocRes = await client.query(
        `
        INSERT INTO public.policy_documents (org_id, document_id, title, source_path, updated_at)
        SELECT $1, document_id, title, source_path, updated_at
        FROM public.policy_documents
        WHERE org_id = $2
        ON CONFLICT (org_id, document_id) DO NOTHING
        `,
        [trimmedTarget, sourceOrgId],
      );

      const policyPassageRes = await client.query(
        `
        INSERT INTO public.policy_passages (org_id, document_id, line, content, embedding)
        SELECT $1, document_id, line, content, embedding
        FROM public.policy_passages
        WHERE org_id = $2
        ON CONFLICT (org_id, document_id, line) DO NOTHING
        `,
        [trimmedTarget, sourceOrgId],
      );

      await client.query("COMMIT");
      return {
        targetOrgId: trimmedTarget,
        sourceOrgId,
        categories: catRes.rowCount ?? 0,
        customers: custRes.rowCount ?? 0,
        products: prodRes.rowCount ?? 0,
        orders: orderRes.rowCount ?? 0,
        orderItems: itemRes.rowCount ?? 0,
        flatRows,
        policyDocuments: policyDocRes.rowCount ?? 0,
        policyPassages: policyPassageRes.rowCount ?? 0,
      };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    }
  });
}

function parseOrgArg(argv: string[]): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--org" && argv[i + 1]) return argv[i + 1];
    if (argv[i] === "--url") {
      i++;
      continue;
    }
    if (!argv[i].startsWith("--")) return argv[i];
  }
  return undefined;
}

function parseUrlArg(argv: string[]): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--url" && argv[i + 1]) return argv[i + 1];
  }
  return undefined;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  const argv = process.argv.slice(2);
  const orgId = parseOrgArg(argv) ?? resolveCliVar("SEED_ORG_ID");
  const url = parseUrlArg(argv) ?? resolveCliVar("DATABASE_URL");

  if (!url) {
    console.error("Missing DATABASE_URL. Set it in .dev.vars or environment.");
    process.exit(1);
  }
  if (!orgId) {
    console.error(
      "Usage: npm run db:seed -- <organization-id>\nFind your Better Auth organization id in D1 (`SELECT id, name, slug FROM organization`).",
    );
    process.exit(1);
  }

  seedOrganizationFromDemo(url, orgId)
    .then((summary) => {
      console.log("Seed complete:", summary);
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
