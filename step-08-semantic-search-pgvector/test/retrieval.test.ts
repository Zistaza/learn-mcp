import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_POLICY_SIMILARITY_THRESHOLD,
  EMBEDDING_DIMENSIONS,
  EmbeddingDimensionError,
  assertValidEmbedding,
  cosineSimilarity,
  embedBatch,
  embedText,
  formatVectorLiteral,
} from "../src/ai/embed.ts";
import {
  MAX_POLICY_DOCUMENT_CHARS,
  PolicyValidationError,
  normalizeDocumentId,
  replacePolicyDocumentWithClient,
  splitPolicyDocument,
} from "../src/ai/policies.ts";
import type { Client } from "pg";
import { resolveCliVar } from "../src/db/client.ts";
import { forTenant } from "../src/db/tenant.ts";
import {
  AddPolicyDocumentInputSchema,
  FindProductsInputSchema,
  SearchSalesPolicyInputSchema,
  addPolicyDocumentWithClient,
  extractSkuTokens,
  findProductsWithClient,
  searchSalesPolicyWithClient,
} from "../src/db/semantic-tools.ts";
import { AuthorizationError } from "../src/tenant/company-tools.ts";
import {
  runLiveDbRetrievalEval,
  runOfflineRetrievalEval,
  type RetrievalEvalSuite,
} from "../scripts/eval-retrieval.ts";
import retrievalSuiteJson from "../evals/retrieval.json";
import karachiSalesPolicyMd from "../policies/org_demo_karachi/sales-discount-policy.md?raw";
import karachiReturnsPolicyMd from "../policies/org_demo_karachi/returns-and-sla-policy.md?raw";
import lahoreSalesPolicyMd from "../policies/org_demo_lahore/sales-discount-policy.md?raw";

describe("Step 08 embeddings, rule chunking, and offline retrieval CI gate", () => {
  it("validates 1,024-dimensional embeddings and rejects mismatched lengths or bad numbers", async () => {
    const valid = await embedText("Maximum discount for bulk wholesale rice", {
      EMBEDDER_MODE: "test",
    });
    expect(valid).toHaveLength(EMBEDDING_DIMENSIONS);
    expect(() => assertValidEmbedding(valid)).not.toThrow();

    expect(() => assertValidEmbedding(new Array(512).fill(0.1))).toThrow(
      EmbeddingDimensionError,
    );
    expect(() => assertValidEmbedding(new Array(1025).fill(0.1))).toThrow(
      EmbeddingDimensionError,
    );
    expect(() => assertValidEmbedding([])).toThrow(EmbeddingDimensionError);
    expect(() => assertValidEmbedding(new Array(1024).fill(0))).toThrow(
      "must not be all zeros",
    );

    const broken = [...valid];
    broken[42] = Number.NaN;
    expect(() => assertValidEmbedding(broken)).toThrow("non-finite");
  });

  it("splits markdown rules one passage per line with exact line numbers and rejects oversized docs", () => {
    const md = [
      "# Acme Commercial Policy",
      "",
      "- Maximum standard discount is 12% on wholesale invoices.",
      "2. Orders above 200,000 PKR require finance clearance.",
    ].join("\n");

    const parsed = splitPolicyDocument(md);
    expect(parsed.title).toBe("Acme Commercial Policy");
    expect(parsed.passages).toEqual([
      {
        line: 3,
        content: "Maximum standard discount is 12% on wholesale invoices.",
      },
      {
        line: 4,
        content: "Orders above 200,000 PKR require finance clearance.",
      },
    ]);

    expect(normalizeDocumentId("Sales & Discount Policy.md")).toBe(
      "sales-discount-policy",
    );

    const oversized = "A wholesale discount rule per line.\n".repeat(
      Math.ceil((MAX_POLICY_DOCUMENT_CHARS + 500) / 37),
    );
    expect(() => splitPolicyDocument(oversized)).toThrow(PolicyValidationError);
  });

  it("never exposes org_id or user_id on Step 08 MCP tool schemas", () => {
    for (const schema of [
      SearchSalesPolicyInputSchema,
      FindProductsInputSchema,
      AddPolicyDocumentInputSchema,
    ]) {
      const keys = Object.keys(schema.shape);
      expect(keys).not.toContain("org_id");
      expect(keys).not.toContain("orgId");
      expect(keys).not.toContain("user_id");
      expect(keys).not.toContain("userId");
    }

    expect(extractSkuTokens("Check price for sku-oil-5l and SKU-RICE-25KG")).toEqual([
      "SKU-OIL-5L",
      "SKU-RICE-25KG",
    ]);
  });

  it("passes all 12 policy retrieval questions (including abstentions) and 4 product queries in offline CI mode", async () => {
    const summary = await runOfflineRetrievalEval({
      suite: retrievalSuiteJson as RetrievalEvalSuite,
      policiesByOrg: {
        org_demo_karachi: {
          "sales-discount-policy.md": karachiSalesPolicyMd,
          "returns-and-sla-policy.md": karachiReturnsPolicyMd,
        },
        org_demo_lahore: {
          "sales-discount-policy.md": lahoreSalesPolicyMd,
        },
      },
    });
    expect(summary.answeredFoundInTop3Count).toBe(10);
    expect(summary.answeredExpectedCount).toBe(10);
    expect(summary.abstainCorrectCount).toBe(2);
    expect(summary.abstainExpectedCount).toBe(2);
    expect(summary.productHybridHits).toBe(summary.productTotal);
    expect(summary.passed).toBe(true);
  });

  it("enforces admin role and tenant-isolated search behavior in tool helpers", async () => {
    const passages = [
      {
        org_id: "org_demo_karachi",
        document_id: "sales-discount-policy",
        title: "Karachi Sales Policy",
        line: 3,
        content:
          "Account managers may grant up to a 10% maximum wholesale discount per order.",
      },
      {
        org_id: "org_demo_lahore",
        document_id: "sales-discount-policy",
        title: "Lahore Sales Policy",
        line: 3,
        content:
          "Regional sales representatives in Lahore may approve up to an 18% maximum discount on bulk grain orders.",
      },
    ];

    const vectors = await embedBatch(
      passages.map((p) => p.content),
      { EMBEDDER_MODE: "test" },
    );

    const makeMockClientForOrg = (activeOrgId: string): Client =>
      ({
        query: vi.fn(async (_sql: string, params: unknown[] = []) => {
          const queryVector = JSON.parse(String(params[0])) as number[];
          const rows = passages
            .map((p, idx) => ({ ...p, vec: vectors[idx] }))
            .filter((p) => p.org_id === activeOrgId)
            .map((p) => ({
              document_id: p.document_id,
              title: p.title,
              line: p.line,
              content: p.content,
              similarity: cosineSimilarity(queryVector, p.vec),
            }))
            .sort((a, b) => b.similarity - a.similarity);

          return { rows, rowCount: rows.length };
        }),
      }) as unknown as Client;

    const karachiRes = await searchSalesPolicyWithClient(
      makeMockClientForOrg("org_demo_karachi"),
      { query: "What is our maximum discount?" },
      { EMBEDDER_MODE: "test" },
         0.42,
    );
    expect(karachiRes.abstained).toBe(false);
    expect(karachiRes.matches[0]?.content).toContain("10%");
    expect(karachiRes.matches[0]?.content).not.toContain("18%");

    const lahoreRes = await searchSalesPolicyWithClient(
      makeMockClientForOrg("org_demo_lahore"),
      { query: "What is our maximum discount?" },
      { EMBEDDER_MODE: "test" },
         0.42,
    );
    expect(lahoreRes.abstained).toBe(false);
    expect(lahoreRes.matches[0]?.content).toContain("18%");
    expect(lahoreRes.matches[0]?.content).not.toContain("10%");

    const offTopicRes = await searchSalesPolicyWithClient(
      makeMockClientForOrg("org_demo_karachi"),
      { query: "What is the weather forecast for Tokyo next Tuesday?" },
      { EMBEDDER_MODE: "test" },
          0.42,
    );
    expect(offTopicRes.abstained).toBe(true);
    expect(offTopicRes.matches).toEqual([]);

    const noopClient = {
      query: vi.fn(async () => ({ rows: [], rowCount: 0 })),
    } as unknown as Client;
    await expect(
      addPolicyDocumentWithClient(
        noopClient,
        "member",
        {
          documentId: "test-doc",
          content: "- Members cannot upload policy documents.",
        },
        { EMBEDDER_MODE: "test" },
      ),
    ).rejects.toThrow(AuthorizationError);
  });
});

const testDbUrl = resolveCliVar("TEST_DATABASE_URL");
const ownerDbUrl = resolveCliVar("DATABASE_URL");
const liveDbUrl = testDbUrl ?? ownerDbUrl;
const isDistinctTestDb = Boolean(testDbUrl && testDbUrl !== ownerDbUrl);

describe.skipIf(!liveDbUrl)("Step 08 live Postgres pgvector + RLS integration", () => {
  it("runs live retrieval eval and keeps Karachi vs Lahore policies strictly isolated in Neon", async () => {
    const dbUrl = liveDbUrl!;
    const useTestEmbedder = isDistinctTestDb;

    if (isDistinctTestDb) {
      const demoPolicies: Array<[string, Record<string, string>]> = [
        [
          "org_demo_karachi",
          {
            "sales-discount-policy.md": karachiSalesPolicyMd,
            "returns-and-sla-policy.md": karachiReturnsPolicyMd,
          },
        ],
        [
          "org_demo_lahore",
          {
            "sales-discount-policy.md": lahoreSalesPolicyMd,
          },
        ],
      ];

      for (const [orgId, docs] of demoPolicies) {
        const preparedDocs: Array<{
          documentId: string;
          title: string;
          passages: Array<{ line: number; content: string; embedding: number[] }>;
        }> = [];
        for (const [file, raw] of Object.entries(docs)) {
          const documentId = normalizeDocumentId(file);
          const parsed = splitPolicyDocument(raw, documentId);
          const vectors = await embedBatch(
            parsed.passages.map((p) => p.content),
            { EMBEDDER_MODE: "test" },
          );
          preparedDocs.push({
            documentId,
            title: parsed.title,
            passages: parsed.passages.map((p, idx) => ({
              ...p,
              embedding: vectors[idx],
            })),
          });
        }

        await forTenant(dbUrl, orgId, async (client) => {
          for (const doc of preparedDocs) {
            await replacePolicyDocumentWithClient(client, doc);
          }

          const productsRes = await client.query<{
            product_id: string;
            sku: string;
            name: string;
            description: string;
          }>(
            `
            SELECT product_id, sku, name, description
            FROM public.products
            WHERE org_id = current_setting('app.tenant_id', true)
            ORDER BY product_id ASC
            `,
          );
          if (productsRes.rows.length > 0) {
            const vectors = await embedBatch(
              productsRes.rows.map((row) =>
                row.description.trim()
                  ? `${row.name} (${row.sku}): ${row.description}`
                  : `${row.name} (${row.sku})`,
              ),
              { EMBEDDER_MODE: "test" },
            );
            for (let i = 0; i < productsRes.rows.length; i++) {
              await client.query(
                `
                UPDATE public.products
                SET description_embedding = $2::vector
                WHERE org_id = current_setting('app.tenant_id', true)
                  AND product_id = $1
                `,
                [productsRes.rows[i].product_id, formatVectorLiteral(vectors[i])],
              );
            }
          }
        });
      }
    }

    const summary = await runLiveDbRetrievalEval({
      databaseUrl: dbUrl,
      suite: retrievalSuiteJson as RetrievalEvalSuite,
      forceTestEmbedder: useTestEmbedder,
    });
    expect(summary.answeredFoundInTop3Count).toBe(summary.answeredExpectedCount);
    expect(summary.abstainCorrectCount).toBe(summary.abstainExpectedCount);
    expect(summary.productHybridHits).toBe(summary.productTotal);

    // Cross-company isolation check directly through forTenant
    const karachiDiscount = await forTenant(dbUrl, "org_demo_karachi", (client) =>
      searchSalesPolicyWithClient(
        client,
        { query: "What is our maximum discount?" },
        { EMBEDDER_MODE: "test" },
      ),
    );
    expect(karachiDiscount.matches.some((m) => m.content.includes("10%"))).toBe(true);
    expect(karachiDiscount.matches.some((m) => m.content.includes("18%"))).toBe(false);

    const lahoreDiscount = await forTenant(dbUrl, "org_demo_lahore", (client) =>
      searchSalesPolicyWithClient(
        client,
        { query: "What is our maximum discount?" },
        { EMBEDDER_MODE: "test" },
      ),
    );
    expect(lahoreDiscount.matches.some((m) => m.content.includes("18%"))).toBe(true);
    expect(lahoreDiscount.matches.some((m) => m.content.includes("10%"))).toBe(false);

    const hybridSku = await forTenant(dbUrl, "org_demo_karachi", (client) =>
      findProductsWithClient(
        client,
        { query: "SKU-OIL-5L", mode: "hybrid", limit: 3 },
        { EMBEDDER_MODE: "test" },
      ),
    );
    expect(hybridSku.abstained).toBe(false);
    expect(hybridSku.matches[0]?.sku).toBe("SKU-OIL-5L");
    expect(hybridSku.matches[0]?.exactSkuMatch).toBe(true);
   }, 90_000);
});
