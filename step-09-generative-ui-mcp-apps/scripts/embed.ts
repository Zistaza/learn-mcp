import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { embedBatch, formatVectorLiteral, type EmbedderEnv } from "../src/ai/embed.ts";
import {
  normalizeDocumentId,
  replacePolicyDocumentWithClient,
  splitPolicyDocument,
} from "../src/ai/policies.ts";
import { resolveCliVar, withPgClient } from "../src/db/client.ts";
import { forTenant } from "../src/db/tenant.ts";

const DEFAULT_POLICIES_DIR = path.resolve(
  import.meta.dirname,
  "../policies",
);

export interface EmbedRunSummary {
  mode: "test" | "workers-ai-rest";
  policyDocuments: number;
  policyPassages: number;
  productsEmbedded: number;
}

function buildCliEmbedEnv(forceTest: boolean): EmbedderEnv {
  return {
    EMBEDDER_MODE: forceTest
      ? "test"
      : resolveCliVar("EMBEDDER_MODE"),
    CLOUDFLARE_ACCOUNT_ID: resolveCliVar("CLOUDFLARE_ACCOUNT_ID"),
    WORKERS_AI_API_TOKEN: resolveCliVar("WORKERS_AI_API_TOKEN"),
  };
}

export async function loadPoliciesAndProductsEmbeddings(options: {
  databaseUrl: string;
  policiesDir?: string;
  forceTest?: boolean;
  reembedAllProducts?: boolean;
}): Promise<EmbedRunSummary> {
  const policiesDir = options.policiesDir ?? DEFAULT_POLICIES_DIR;
  const embedEnv = buildCliEmbedEnv(Boolean(options.forceTest));
  const mode: "test" | "workers-ai-rest" =
    embedEnv.EMBEDDER_MODE?.toLowerCase() === "test"
      ? "test"
      : "workers-ai-rest";

  let policyDocuments = 0;
  let policyPassages = 0;

  if (fs.existsSync(policiesDir)) {
    const orgDirs = fs
      .readdirSync(policiesDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b));

    for (const orgId of orgDirs) {
      const orgDir = path.join(policiesDir, orgId);
      const mdFiles = fs
        .readdirSync(orgDir)
        .filter((f) => f.endsWith(".md"))
        .sort((a, b) => a.localeCompare(b));

      for (const file of mdFiles) {
        const fullPath = path.join(orgDir, file);
        const raw = fs.readFileSync(fullPath, "utf8");
        const documentId = normalizeDocumentId(file);
        const parsed = splitPolicyDocument(raw, documentId);
        const vectors = await embedBatch(
          parsed.passages.map((p) => p.content),
          embedEnv,
        );

        await forTenant(options.databaseUrl, orgId, async (client) => {
          await replacePolicyDocumentWithClient(client, {
            documentId,
            title: parsed.title,
            sourcePath: path.relative(path.resolve(policiesDir, ".."), fullPath),
            passages: parsed.passages.map((p, idx) => ({
              ...p,
              embedding: vectors[idx],
            })),
          });
        });

        policyDocuments += 1;
        policyPassages += parsed.passages.length;
      }
    }
  }

  // Discover all org_ids with products using the owner/migration connection,
  // then embed product descriptions per tenant inside forTenant().
  const orgRows = await withPgClient(options.databaseUrl, async (client) => {
    const res = await client.query<{ org_id: string }>(
      "SELECT DISTINCT org_id FROM public.products ORDER BY org_id ASC",
    );
    return res.rows.map((r) => r.org_id);
  });

  let productsEmbedded = 0;
  for (const orgId of orgRows) {
    const count = await forTenant(options.databaseUrl, orgId, async (client) => {
      const rowsRes = await client.query<{
        product_id: string;
        sku: string;
        name: string;
        description: string;
      }>(
        options.reembedAllProducts
          ? `
            SELECT product_id, sku, name, description
            FROM public.products
            WHERE org_id = current_setting('app.tenant_id', true)
            ORDER BY product_id ASC
          `
          : `
            SELECT product_id, sku, name, description
            FROM public.products
            WHERE org_id = current_setting('app.tenant_id', true)
              AND description_embedding IS NULL
            ORDER BY product_id ASC
          `,
      );

      if (rowsRes.rows.length === 0) return 0;

      const texts = rowsRes.rows.map((row) =>
        row.description.trim()
          ? `${row.name} (${row.sku}): ${row.description}`
          : `${row.name} (${row.sku})`,
      );
      const vectors = await embedBatch(texts, embedEnv);

      for (let i = 0; i < rowsRes.rows.length; i++) {
        const vectorLiteral = formatVectorLiteral(vectors[i]);
        await client.query(
          `
          UPDATE public.products
          SET description_embedding = $2::vector
          WHERE org_id = current_setting('app.tenant_id', true)
            AND product_id = $1
          `,
          [rowsRes.rows[i].product_id, vectorLiteral],
        );
      }

      return rowsRes.rows.length;
    });

    productsEmbedded += count;
  }

  return {
    mode,
    policyDocuments,
    policyPassages,
    productsEmbedded,
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  const args = new Set(process.argv.slice(2));
  const forceTest = args.has("--test");
  const reembedAllProducts = args.has("--force");
  const url = resolveCliVar("DATABASE_URL");

  if (!url) {
    console.error("Missing DATABASE_URL. Set it in .dev.vars or environment.");
    process.exit(1);
  }

  loadPoliciesAndProductsEmbeddings({
    databaseUrl: url,
    forceTest,
    reembedAllProducts,
  })
    .then((summary) => {
      console.log("Embedding load complete:", summary);
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
