import { z } from "zod";
import {
  DEFAULT_POLICY_SIMILARITY_THRESHOLD,
  DEFAULT_PRODUCT_SIMILARITY_THRESHOLD,
  embedBatch,
  embedText,
  formatVectorLiteral,
  type EmbedderEnv,
} from "../ai/embed.ts";
import {
  normalizeDocumentId,
  replacePolicyDocumentWithClient,
  splitPolicyDocument,
} from "../ai/policies.ts";
import type { Client } from "pg";
import { AuthorizationError, isAdminRole } from "../tenant/company-tools.ts";

export const SearchSalesPolicyInputSchema = z.object({
  query: z
    .string()
    .trim()
    .min(2, "Provide at least 2 characters for the policy question.")
    .max(500, "Policy query must be 500 characters or fewer.")
    .describe("Natural-language question about the signed-in company's sales policies."),
});

export type SearchSalesPolicyInput = z.infer<typeof SearchSalesPolicyInputSchema>;

export const FindProductsInputSchema = z.object({
  query: z
    .string()
    .trim()
    .min(2, "Provide at least 2 characters to search products.")
    .max(300, "Product query must be 300 characters or fewer.")
    .describe("Meaning-based description or exact SKU/product code (e.g. 'deep frying oil' or 'SKU-OIL-5L')."),
  mode: z
    .enum(["hybrid", "semantic"])
    .optional()
    .default("hybrid")
    .describe("Retrieval mode: 'hybrid' (meaning + exact SKU/full-text, default) or 'semantic' (vector only)."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(20)
    .optional()
    .default(5)
    .describe("Maximum number of matching products to return (1-20, default 5)."),
});

export type FindProductsInput = z.infer<typeof FindProductsInputSchema>;

export const AddPolicyDocumentInputSchema = z.object({
  documentId: z
    .string()
    .trim()
    .min(2, "Provide a short document identifier (e.g. 'sales-discount-policy').")
    .max(120)
    .describe("Stable document slug; replacing an existing documentId updates its passages atomically."),
  title: z
    .string()
    .trim()
    .min(2)
    .max(200)
    .optional()
    .describe("Optional display title; falls back to the first '# Heading' in the content."),
  content: z
    .string()
    .min(10, "Policy content must be at least 10 characters.")
    .max(35_000)
    .describe("Markdown or plain-text policy with one rule per line (max 25,000 characters)."),
});

export type AddPolicyDocumentInput = z.infer<typeof AddPolicyDocumentInputSchema>;

export interface PolicySearchMatch {
  documentId: string;
  title: string;
  line: number;
  content: string;
  similarity: number;
  citation: string;
}

export interface SearchSalesPolicyResult {
  query: string;
  threshold: number;
  abstained: boolean;
  topSimilarity: number | null;
  matches: PolicySearchMatch[];
  message?: string;
}

export interface ProductSearchMatch {
  productId: string;
  sku: string;
  name: string;
  categoryName: string;
  description: string;
  listPricePkr: number;
  similarity: number;
  score: number;
  exactSkuMatch: boolean;
}

export interface FindProductsResult {
  query: string;
  mode: "hybrid" | "semantic";
  abstained: boolean;
  matches: ProductSearchMatch[];
  message?: string;
}

export interface AddPolicyDocumentResult {
  documentId: string;
  title: string;
  passageCount: number;
  replaced: true;
}

export function extractSkuTokens(query: string): string[] {
  const matches = query.match(/\bSKU-[A-Z0-9-]+\b/gi) ?? [];
  return [...new Set(matches.map((token) => token.toUpperCase()))];
}

export async function searchSalesPolicyWithClient(
  client: Client,
  input: SearchSalesPolicyInput,
  env: EmbedderEnv,
  threshold = DEFAULT_POLICY_SIMILARITY_THRESHOLD,
): Promise<SearchSalesPolicyResult> {
  const queryEmbedding = await embedText(input.query, env);
  const vectorLiteral = formatVectorLiteral(queryEmbedding);

  const result = await client.query<{
    document_id: string;
    title: string;
    line: number;
    content: string;
    similarity: number;
  }>(
    `
    SELECT
      p.document_id,
      d.title,
      p.line,
      p.content,
      (1 - (p.embedding <=> $1::vector))::float8 AS similarity
    FROM public.policy_passages p
    JOIN public.policy_documents d
      ON d.org_id = p.org_id
     AND d.document_id = p.document_id
    WHERE p.org_id = current_setting('app.tenant_id', true)
      AND d.org_id = current_setting('app.tenant_id', true)
    ORDER BY p.embedding <=> $1::vector ASC
    LIMIT 3
    `,
    [vectorLiteral],
  );

  const topSimilarity =
    result.rows.length > 0 ? Number(result.rows[0].similarity.toFixed(4)) : null;

  const qualified = result.rows
    .filter((row) => row.similarity >= threshold)
    .map((row) => ({
      documentId: row.document_id,
      title: row.title,
      line: row.line,
      content: row.content,
      similarity: Number(row.similarity.toFixed(4)),
      citation: `${row.document_id}:${row.line}`,
    }));

  if (qualified.length === 0) {
    return {
      query: input.query,
      threshold,
      abstained: true,
      topSimilarity,
      matches: [],
      message:
        "I don't know from your company's sales policies. No policy passage met the confidence threshold.",
    };
  }

  return {
    query: input.query,
    threshold,
    abstained: false,
    topSimilarity,
    matches: qualified,
  };
}

export async function findProductsWithClient(
  client: Client,
  input: FindProductsInput,
  env: EmbedderEnv,
  threshold = DEFAULT_PRODUCT_SIMILARITY_THRESHOLD,
): Promise<FindProductsResult> {
  const mode = input.mode ?? "hybrid";
  const limit = input.limit ?? 5;
  const queryEmbedding = await embedText(input.query, env);
  const vectorLiteral = formatVectorLiteral(queryEmbedding);
  const skuTokens = mode === "hybrid" ? extractSkuTokens(input.query) : [];

  const result = await client.query<{
    product_id: string;
    sku: string;
    name: string;
    category_name: string;
    description: string;
    list_price_pkr: string;
    semantic_similarity: number;
    exact_sku_match: boolean;
    score: number;
  }>(
    `
    WITH scored AS (
      SELECT
        p.product_id,
        p.sku,
        p.name,
        c.name AS category_name,
        p.description,
        p.list_price_pkr,
        CASE
          WHEN p.description_embedding IS NOT NULL
            THEN (1 - (p.description_embedding <=> $1::vector))::float8
          ELSE 0.0
        END AS semantic_similarity,
        (
          $3::text = 'hybrid'
          AND (
            upper(p.sku) = ANY($4::text[])
            OR upper(p.product_id) = ANY($4::text[])
          )
        ) AS exact_sku_match,
        CASE
          WHEN $3::text = 'hybrid' THEN
            LEAST(
              1.0,
              (
                CASE
                  WHEN p.description_embedding IS NOT NULL
                    THEN (1 - (p.description_embedding <=> $1::vector))::float8
                  ELSE 0.0
                END
              )
              + CASE
                  WHEN upper(p.sku) = ANY($4::text[]) OR upper(p.product_id) = ANY($4::text[])
                    THEN 0.85
                  ELSE 0.0
                END
              + LEAST(
                  0.25,
                  ts_rank_cd(
                    to_tsvector('english', coalesce(p.sku, '') || ' ' || coalesce(p.name, '') || ' ' || coalesce(p.description, '')),
                    websearch_to_tsquery('english', $2)
                  )::float8 * 0.25
                )
            )
          ELSE
            CASE
              WHEN p.description_embedding IS NOT NULL
                THEN (1 - (p.description_embedding <=> $1::vector))::float8
              ELSE 0.0
            END
        END AS score
      FROM public.products p
      JOIN public.categories c
        ON c.org_id = p.org_id
       AND c.category_id = p.category_id
      WHERE p.org_id = current_setting('app.tenant_id', true)
        AND c.org_id = current_setting('app.tenant_id', true)
        AND p.is_active = TRUE
    )
    SELECT
      product_id,
      sku,
      name,
      category_name,
      description,
      list_price_pkr::text,
      semantic_similarity,
      exact_sku_match,
      score
    FROM scored
    ORDER BY exact_sku_match DESC, score DESC, product_id ASC
    LIMIT $5
    `,
    [vectorLiteral, input.query, mode, skuTokens, limit],
  );

  const qualified = result.rows.filter(
    (row) => row.exact_sku_match || row.score >= threshold,
  );

  if (qualified.length === 0) {
    return {
      query: input.query,
      mode,
      abstained: true,
      matches: [],
      message: "No active products in your company's catalog matched that request.",
    };
  }

  return {
    query: input.query,
    mode,
    abstained: false,
    matches: qualified.map((row) => ({
      productId: row.product_id,
      sku: row.sku,
      name: row.name,
      categoryName: row.category_name,
      description: row.description,
      listPricePkr: Number(row.list_price_pkr),
      similarity: Number(row.semantic_similarity.toFixed(4)),
      score: Number(row.score.toFixed(4)),
      exactSkuMatch: row.exact_sku_match,
    })),
  };
}

export async function addPolicyDocumentWithClient(
  client: Client,
  role: string,
  input: AddPolicyDocumentInput,
  env: EmbedderEnv,
): Promise<AddPolicyDocumentResult> {
  if (!isAdminRole(role)) {
    throw new AuthorizationError(
      "Only company owners or admins may add or replace sales policy documents.",
      role,
    );
  }

  const documentId = normalizeDocumentId(input.documentId);
  const parsed = splitPolicyDocument(input.content, input.title ?? documentId);
  const vectors = await embedBatch(
    parsed.passages.map((p) => p.content),
    env,
  );

  const embeddedPassages = parsed.passages.map((passage, index) => ({
    ...passage,
    embedding: vectors[index],
  }));

  const saved = await replacePolicyDocumentWithClient(client, {
    documentId,
    title: parsed.title,
    passages: embeddedPassages,
  });

  return {
    ...saved,
    replaced: true,
  };
}
