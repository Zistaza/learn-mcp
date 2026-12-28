import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  DEFAULT_POLICY_SIMILARITY_THRESHOLD,
  DEFAULT_PRODUCT_SIMILARITY_THRESHOLD,
  cosineSimilarity,
  embedBatch,
  embedText,
  type EmbedderEnv,
} from "../src/ai/embed.ts";
import { normalizeDocumentId, splitPolicyDocument } from "../src/ai/policies.ts";
import { resolveCliVar } from "../src/db/client.ts";
import {
  extractSkuTokens,
  findProductsWithClient,
  searchSalesPolicyWithClient,
} from "../src/db/semantic-tools.ts";
import { forTenant } from "../src/db/tenant.ts";

export interface PolicyEvalCase {
  id: string;
  orgId: string;
  question: string;
  abstain: boolean;
  expectedDocumentId?: string;
  expectedLine?: number;
  expectedTerms?: string[];
}

export interface ProductEvalCase {
  id: string;
  orgId: string;
  query: string;
  expectedProductId: string;
  type: "exact-code" | "meaning";
}

export interface RetrievalEvalSuite {
  policyThreshold?: number;
  productThreshold?: number;
  policyQuestions: PolicyEvalCase[];
  productQuestions: ProductEvalCase[];
}

export interface PolicyEvalResultItem {
  id: string;
  orgId: string;
  expectedAbstain: boolean;
  actualAbstained: boolean;
  topSimilarity: number | null;
  topCitation: string | null;
  foundInTop3: boolean;
  passed: boolean;
  reason?: string;
}

export interface ProductEvalResultItem {
  id: string;
  type: "exact-code" | "meaning";
  semanticTopProductId: string | null;
  hybridTopProductId: string | null;
  expectedProductId: string;
  semanticHit: boolean;
  hybridHit: boolean;
}

export interface RetrievalEvalSummary {
  mode: "offline" | "live-db";
  policyThreshold: number;
  totalPolicyQuestions: number;
  answeredExpectedCount: number;
  answeredFoundInTop3Count: number;
  abstainExpectedCount: number;
  abstainCorrectCount: number;
  policyPassedCount: number;
  policyResults: PolicyEvalResultItem[];
  productSemanticHits: number;
  productHybridHits: number;
  productTotal: number;
  productResults: ProductEvalResultItem[];
  passed: boolean;
}

const DEFAULT_EVAL_PATH = path.resolve(
  import.meta.dirname,
  "../evals/retrieval.json",
);
const DEFAULT_POLICIES_DIR = path.resolve(
  import.meta.dirname,
  "../policies",
);

const OFFLINE_PRODUCTS_KARACHI = [
  {
    productId: "SKU-RICE-25KG",
    sku: "SKU-RICE-25KG",
    name: "Super Basmati Rice 25kg",
    description:
      "Long-grain aged aromatic Basmati rice packaged in a 25kg bulk wholesale sack for restaurants and grocers.",
  },
  {
    productId: "SKU-OIL-5L",
    sku: "SKU-OIL-5L",
    name: "Canola Cooking Oil 5L",
    description:
      "Refined heart-healthy canola cooking oil in a 5-liter foodservice jerrycan for deep frying and everyday sauteing.",
  },
  {
    productId: "SKU-TEA-900G",
    sku: "SKU-TEA-900G",
    name: "Tapal Danedar Tea 900g",
    description:
      "Strong granular black loose-leaf breakfast tea in a 900g family pouch for traditional milk chai.",
  },
  {
    productId: "SKU-MILK-12L",
    sku: "SKU-MILK-12L",
    name: "Olpers Full Cream Milk 12x1L",
    description:
      "Shelf-stable UHT full-cream dairy milk case containing twelve 1-liter cartons for cafes and bakeries.",
  },
  {
    productId: "SKU-FLOUR-20KG",
    sku: "SKU-FLOUR-20KG",
    name: "Chakki Whole Wheat Flour 20kg",
    description:
      "Stone-milled whole wheat chakki flour in a 20kg bakery bag for rotis, naan, and flatbreads.",
  },
  {
    productId: "SKU-SAFFRON-100G",
    sku: "SKU-SAFFRON-100G",
    name: "Iranian Saffron Tin 100g",
    description:
      "Aromatic grade-A red saffron threads sealed in a 100g tin for biryanis, desserts, and specialty catering.",
  },
];

export function loadRetrievalSuite(evalPath = DEFAULT_EVAL_PATH): RetrievalEvalSuite {
  return JSON.parse(fs.readFileSync(evalPath, "utf8")) as RetrievalEvalSuite;
}

/**
 * Evaluate all retrieval cases offline using local policy markdown files
 * and deterministic EMBEDDER_MODE=test embeddings (no Neon DB or network required).
 */
export async function runOfflineRetrievalEval(options?: {
  evalPath?: string;
  policiesDir?: string;
  thresholdOverride?: number;
  suite?: RetrievalEvalSuite;
  policiesByOrg?: Record<string, Record<string, string>>;
}): Promise<RetrievalEvalSummary> {
  const suite = options?.suite ?? loadRetrievalSuite(options?.evalPath ?? DEFAULT_EVAL_PATH);
  const policiesDir = options?.policiesDir ?? DEFAULT_POLICIES_DIR;
  const threshold =
    options?.thresholdOverride ??
    suite.policyThreshold ??
    DEFAULT_POLICY_SIMILARITY_THRESHOLD;
  const env: EmbedderEnv = { EMBEDDER_MODE: "test" };

  // Pre-load & embed each company's markdown passages
  const orgPassages = new Map<
    string,
    Array<{
      documentId: string;
      title: string;
      line: number;
      content: string;
      embedding: number[];
    }>
  >();

  const orgIds = [...new Set(suite.policyQuestions.map((q) => q.orgId))];
  for (const orgId of orgIds) {
    const items: Array<{
      documentId: string;
      title: string;
      line: number;
      content: string;
      embedding: number[];
    }> = [];

    const inMemoryDocs = options?.policiesByOrg?.[orgId];
    if (inMemoryDocs) {
      for (const [file, raw] of Object.entries(inMemoryDocs).sort(([a], [b]) =>
        a.localeCompare(b),
      )) {
        const documentId = normalizeDocumentId(file);
        const parsed = splitPolicyDocument(raw, documentId);
        const vectors = await embedBatch(
          parsed.passages.map((p) => p.content),
          env,
        );
        for (let i = 0; i < parsed.passages.length; i++) {
          items.push({
            documentId,
            title: parsed.title,
            line: parsed.passages[i].line,
            content: parsed.passages[i].content,
            embedding: vectors[i],
          });
        }
      }
    } else {
      const dir = path.join(policiesDir, orgId);
      if (fs.existsSync(dir)) {
        const files = fs
          .readdirSync(dir)
          .filter((f) => f.endsWith(".md"))
          .sort((a, b) => a.localeCompare(b));
        for (const file of files) {
          const raw = fs.readFileSync(path.join(dir, file), "utf8");
          const documentId = normalizeDocumentId(file);
          const parsed = splitPolicyDocument(raw, documentId);
          const vectors = await embedBatch(
            parsed.passages.map((p) => p.content),
            env,
          );
          for (let i = 0; i < parsed.passages.length; i++) {
            items.push({
              documentId,
              title: parsed.title,
              line: parsed.passages[i].line,
              content: parsed.passages[i].content,
              embedding: vectors[i],
            });
          }
        }
      }
    }
    orgPassages.set(orgId, items);
  }

  const policyResults: PolicyEvalResultItem[] = [];
  for (const q of suite.policyQuestions) {
    const qVec = await embedText(q.question, env);
    const corpus = orgPassages.get(q.orgId) ?? [];
    const ranked = corpus
      .map((item) => ({
        ...item,
        similarity: cosineSimilarity(qVec, item.embedding),
      }))
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, 3);

    const top = ranked[0];
    const qualified = ranked.filter((r) => r.similarity >= threshold);
    const actualAbstained = qualified.length === 0;
    const topCitation = top ? `${top.documentId}:${top.line}` : null;

    let foundInTop3 = false;
    let passed = false;
    let reason: string | undefined;

    if (q.abstain) {
      passed = actualAbstained;
      if (!passed) {
        reason = `Expected abstain (<${threshold}), got ${top?.similarity.toFixed(4)} at ${topCitation}`;
      }
    } else {
      foundInTop3 = qualified.some((r) => {
        const docMatch = !q.expectedDocumentId || r.documentId === q.expectedDocumentId;
        const lineMatch = !q.expectedLine || r.line === q.expectedLine;
        const termsMatch =
          !q.expectedTerms ||
          q.expectedTerms.every((term) =>
            r.content.toLowerCase().includes(term.toLowerCase()),
          );
        return docMatch && lineMatch && termsMatch;
      });
      passed = !actualAbstained && foundInTop3;
      if (!passed) {
        reason = actualAbstained
          ? `Unexpectedly abstained (top=${top?.similarity.toFixed(4) ?? "none"})`
          : `Expected ${q.expectedDocumentId}:${q.expectedLine} in top 3, got [${qualified
              .map((r) => `${r.documentId}:${r.line}(${r.similarity.toFixed(3)})`)
              .join(", ")}]`;
      }
    }

    policyResults.push({
      id: q.id,
      orgId: q.orgId,
      expectedAbstain: q.abstain,
      actualAbstained,
      topSimilarity: top ? Number(top.similarity.toFixed(4)) : null,
      topCitation,
      foundInTop3,
      passed,
      reason,
    });
  }

  // Offline semantic vs hybrid product comparison
  const productVecs = await embedBatch(
    OFFLINE_PRODUCTS_KARACHI.map((p) => `${p.name} (${p.sku}): ${p.description}`),
    env,
  );
  const productResults: ProductEvalResultItem[] = [];
  for (const pq of suite.productQuestions) {
    const qVec = await embedText(pq.query, env);
    const skuTokens = extractSkuTokens(pq.query);
    const qWords = pq.query
      .toLowerCase()
      .split(/[^a-z0-9-]+/)
      .filter((w) => w.length >= 2);

    const semanticRanked = OFFLINE_PRODUCTS_KARACHI.map((p, idx) => ({
      ...p,
      sim: cosineSimilarity(qVec, productVecs[idx]),
    })).sort((a, b) => b.sim - a.sim);

    const hybridRanked = OFFLINE_PRODUCTS_KARACHI.map((p, idx) => {
      const sim = cosineSimilarity(qVec, productVecs[idx]);
      const exactSku = skuTokens.includes(p.sku.toUpperCase()) ? 0.85 : 0;
      const haystack = `${p.sku} ${p.name} ${p.description}`.toLowerCase();
      const hits = qWords.filter((w) => haystack.includes(w)).length;
      const ftsBonus = Math.min(0.25, hits * 0.05);
      return {
        ...p,
        score: Math.min(1.0, sim + exactSku + ftsBonus),
      };
    }).sort((a, b) => b.score - a.score);

    const semanticTop = semanticRanked[0]?.productId ?? null;
    const hybridTop = hybridRanked[0]?.productId ?? null;
    productResults.push({
      id: pq.id,
      type: pq.type,
      semanticTopProductId: semanticTop,
      hybridTopProductId: hybridTop,
      expectedProductId: pq.expectedProductId,
      semanticHit: semanticTop === pq.expectedProductId,
      hybridHit: hybridTop === pq.expectedProductId,
    });
  }

  return summarizeEval("offline", threshold, policyResults, productResults);
}

/**
 * Evaluate live against Neon Postgres (using Workers AI REST or EMBEDDER_MODE=test).
 */
export async function runLiveDbRetrievalEval(options: {
  databaseUrl: string;
  evalPath?: string;
  thresholdOverride?: number;
  forceTestEmbedder?: boolean;
  suite?: RetrievalEvalSuite;
}): Promise<RetrievalEvalSummary> {
  const suite = options.suite ?? loadRetrievalSuite(options.evalPath ?? DEFAULT_EVAL_PATH);
  const threshold =
    options.thresholdOverride ??
    suite.policyThreshold ??
    DEFAULT_POLICY_SIMILARITY_THRESHOLD;
  const productThreshold =
    suite.productThreshold ?? DEFAULT_PRODUCT_SIMILARITY_THRESHOLD;
  const embedEnv: EmbedderEnv = {
    EMBEDDER_MODE: options.forceTestEmbedder
      ? "test"
      : resolveCliVar("EMBEDDER_MODE"),
    CLOUDFLARE_ACCOUNT_ID: resolveCliVar("CLOUDFLARE_ACCOUNT_ID"),
    WORKERS_AI_API_TOKEN: resolveCliVar("WORKERS_AI_API_TOKEN"),
  };

  const policyResultMap = new Map<string, PolicyEvalResultItem>();
  const policyByOrg = new Map<string, PolicyEvalCase[]>();
  for (const q of suite.policyQuestions) {
    const group = policyByOrg.get(q.orgId) ?? [];
    group.push(q);
    policyByOrg.set(q.orgId, group);
  }

  for (const [orgId, questions] of policyByOrg.entries()) {
    await forTenant(options.databaseUrl, orgId, async (client) => {
      for (const q of questions) {
        const res = await searchSalesPolicyWithClient(
          client,
          { query: q.question },
          embedEnv,
          threshold,
        );

        const topCitation = res.matches[0]?.citation ?? null;
        let foundInTop3 = false;
        let passed = false;
        let reason: string | undefined;

        if (q.abstain) {
          passed = res.abstained;
          if (!passed) {
            reason = `Expected abstain (<${threshold}), got ${res.topSimilarity} at ${topCitation}`;
          }
        } else {
          foundInTop3 = res.matches.some((m) => {
            const docMatch = !q.expectedDocumentId || m.documentId === q.expectedDocumentId;
            const lineMatch = !q.expectedLine || m.line === q.expectedLine;
            const termsMatch =
              !q.expectedTerms ||
              q.expectedTerms.every((t) =>
                m.content.toLowerCase().includes(t.toLowerCase()),
              );
            return docMatch && lineMatch && termsMatch;
          });
          passed = !res.abstained && foundInTop3;
          if (!passed) {
            reason = res.abstained
              ? `Unexpectedly abstained (topSimilarity=${res.topSimilarity})`
              : `Expected ${q.expectedDocumentId}:${q.expectedLine} in top 3, got [${res.matches
                  .map((m) => `${m.citation}(${m.similarity})`)
                  .join(", ")}]`;
          }
        }

        policyResultMap.set(q.id, {
          id: q.id,
          orgId: q.orgId,
          expectedAbstain: q.abstain,
          actualAbstained: res.abstained,
          topSimilarity: res.topSimilarity,
          topCitation,
          foundInTop3,
          passed,
          reason,
        });
      }
    });
  }

  const policyResults = suite.policyQuestions.map(
    (q) => policyResultMap.get(q.id)!,
  );

  const productResultMap = new Map<string, ProductEvalResultItem>();
  const productByOrg = new Map<string, ProductEvalCase[]>();
  for (const pq of suite.productQuestions) {
    const group = productByOrg.get(pq.orgId) ?? [];
    group.push(pq);
    productByOrg.set(pq.orgId, group);
  }

  for (const [orgId, pQuestions] of productByOrg.entries()) {
    await forTenant(options.databaseUrl, orgId, async (client) => {
      for (const pq of pQuestions) {
        const semantic = await findProductsWithClient(
          client,
          { query: pq.query, mode: "semantic", limit: 3 },
          embedEnv,
          productThreshold,
        );
        const hybrid = await findProductsWithClient(
          client,
          { query: pq.query, mode: "hybrid", limit: 3 },
          embedEnv,
          productThreshold,
        );

        const semanticTop = semantic.matches[0]?.productId ?? null;
        const hybridTop = hybrid.matches[0]?.productId ?? null;
        productResultMap.set(pq.id, {
          id: pq.id,
          type: pq.type,
          semanticTopProductId: semanticTop,
          hybridTopProductId: hybridTop,
          expectedProductId: pq.expectedProductId,
          semanticHit: semanticTop === pq.expectedProductId,
          hybridHit: hybridTop === pq.expectedProductId,
        });
      }
    });
  }

  const productResults = suite.productQuestions.map(
    (pq) => productResultMap.get(pq.id)!,
  );

  return summarizeEval("live-db", threshold, policyResults, productResults);
}

function summarizeEval(
  mode: "offline" | "live-db",
  policyThreshold: number,
  policyResults: PolicyEvalResultItem[],
  productResults: ProductEvalResultItem[],
): RetrievalEvalSummary {
  const answered = policyResults.filter((r) => !r.expectedAbstain);
  const abstains = policyResults.filter((r) => r.expectedAbstain);
  const answeredFoundInTop3Count = answered.filter((r) => r.foundInTop3).length;
  const abstainCorrectCount = abstains.filter((r) => r.actualAbstained).length;
  const policyPassedCount = policyResults.filter((r) => r.passed).length;

  const productSemanticHits = productResults.filter((p) => p.semanticHit).length;
  const productHybridHits = productResults.filter((p) => p.hybridHit).length;

  const passed =
    policyPassedCount === policyResults.length &&
    productHybridHits === productResults.length;

  return {
    mode,
    policyThreshold,
    totalPolicyQuestions: policyResults.length,
    answeredExpectedCount: answered.length,
    answeredFoundInTop3Count,
    abstainExpectedCount: abstains.length,
    abstainCorrectCount,
    policyPassedCount,
    policyResults,
    productSemanticHits,
    productHybridHits,
    productTotal: productResults.length,
    productResults,
    passed,
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  const args = process.argv.slice(2);
  const isOfflineTest = args.includes("--test");
  const thresholdIdx = args.indexOf("--threshold");
  const thresholdOverride =
    thresholdIdx >= 0 && args[thresholdIdx + 1]
      ? Number(args[thresholdIdx + 1])
      : undefined;

  const run = async () => {
    if (isOfflineTest) {
      return runOfflineRetrievalEval({ thresholdOverride });
    }
    const dbUrl = resolveCliVar("DATABASE_URL") ?? resolveCliVar("TEST_DATABASE_URL");
    if (!dbUrl) {
      throw new Error(
        "Missing DATABASE_URL or TEST_DATABASE_URL in .dev.vars/env. Pass --test to run the deterministic offline eval.",
      );
    }
    return runLiveDbRetrievalEval({ databaseUrl: dbUrl, thresholdOverride });
  };

  run()
    .then((summary) => {
      console.log(
        `Retrieval Eval (${summary.mode}) @ threshold=${summary.policyThreshold}:`,
      );
      console.log(
        `  Answered found in top 3: ${summary.answeredFoundInTop3Count}/${summary.answeredExpectedCount}`,
      );
      console.log(
        `  Off-topic abstained:     ${summary.abstainCorrectCount}/${summary.abstainExpectedCount}`,
      );
      console.log(
        `  Product search semantic vs hybrid: semantic=${summary.productSemanticHits}/${summary.productTotal}, hybrid=${summary.productHybridHits}/${summary.productTotal}`,
      );

      for (const item of summary.policyResults) {
        const icon = item.passed ? "PASS" : "FAIL";
        console.log(
          `  [${icon}] ${item.id} (${item.orgId}) sim=${item.topSimilarity ?? "n/a"} citation=${item.topCitation ?? "abstained"}${item.reason ? ` -> ${item.reason}` : ""}`,
        );
      }

      if (!summary.passed) {
        process.exit(1);
      }
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
