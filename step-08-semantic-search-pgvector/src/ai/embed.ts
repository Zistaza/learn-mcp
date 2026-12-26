export const EMBEDDING_MODEL = "@cf/baai/bge-m3" as const;
export const EMBEDDING_DIMENSIONS = 1024;
export const DEFAULT_POLICY_SIMILARITY_THRESHOLD = 0.45;
export const DEFAULT_PRODUCT_SIMILARITY_THRESHOLD = 0.30;

const MAX_EMBED_BATCH_SIZE = 50;
const CONCEPT_DIMENSION_START = 896;
const HASH_DIMENSION_COUNT = CONCEPT_DIMENSION_START; // 0..895

export interface EmbedderEnv {
  AI?: Ai;
  EMBEDDER_MODE?: string;
  CLOUDFLARE_ACCOUNT_ID?: string;
  WORKERS_AI_API_TOKEN?: string;
}

export class EmbeddingDimensionError extends Error {
  constructor(actual: number, expected = EMBEDDING_DIMENSIONS) {
    super(
      `Expected ${expected}-dimensional embedding vector, received ${actual}.`,
    );
    this.name = "EmbeddingDimensionError";
  }
}

/**
 * Validate that a vector has exactly 1,024 finite numbers and non-zero magnitude.
 * Fails loudly so mismatched models never corrupt pgvector columns.
 */
export function assertValidEmbedding(
  vector: readonly number[],
): asserts vector is number[] {
  if (!Array.isArray(vector)) {
    throw new EmbeddingDimensionError(0);
  }
  if (vector.length !== EMBEDDING_DIMENSIONS) {
    throw new EmbeddingDimensionError(vector.length);
  }
  let sumSquares = 0;
  for (let i = 0; i < vector.length; i++) {
    const value = vector[i];
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new Error(
        `Invalid non-finite coordinate at embedding index ${i}.`,
      );
    }
    sumSquares += value * value;
  }
  if (sumSquares === 0) {
    throw new Error("Embedding vector must not be all zeros.");
  }
}

export function formatVectorLiteral(vector: readonly number[]): string {
  assertValidEmbedding(vector);
  return `[${vector.join(",")}]`;
}

export function cosineSimilarity(
  a: readonly number[],
  b: readonly number[],
): number {
  assertValidEmbedding(a);
  assertValidEmbedding(b);
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < EMBEDDING_DIMENSIONS; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

export function l2Normalize(vector: number[]): number[] {
  let sumSquares = 0;
  for (let i = 0; i < vector.length; i++) {
    sumSquares += vector[i] * vector[i];
  }
  const norm = Math.sqrt(sumSquares);
  if (norm === 0) {
    throw new Error("Cannot L2-normalize a zero vector.");
  }
  return vector.map((v) => Number((v / norm).toFixed(8)));
}

const CONCEPT_GROUPS: ReadonlyArray<readonly RegExp[]> = [
  [/\b(discount|rebate|markdown|concession|reduction|price[- ]?off|max(?:imum)?)\b/i], // 0: discount limits
  [/\b(return|refund|damaged?|expired?|spoil(?:ed|age)?|credit[- ]?note|reject(?:ed)?|broken|leak)\b/i], // 1: returns & credit notes
  [/\b(payment|credit|terms?|net[- ]?\d+|overdue|invoice|receivable|settlement|due|days?)\b/i], // 2: payment/credit terms
  [/\b(deliver(?:y|ies)?|shipping|dispatch|transit|freight|surcharge|same[- ]?day|cutoff|ring road)\b/i], // 3: delivery & freight
  [/\b(minimum|moq|bulk|tier|sacks?|threshold|carton|volume)\b/i], // 4: minimum order / bulk
  [/\b(approv(?:al|e)|director|manager|supervisor|escalat(?:e|ion)|sign[- ]?off|authoriz)\b/i], // 5: approval hierarchy
  [/\b(cancel(?:lation|led)?|restock(?:ing)?|penalty|handling|forfeit)\b/i], // 6: cancellation penalty
  [/\b(cold[- ]?chain|chilled|temperature|refrigerat|frozen|sealed|batch)\b/i], // 7: storage & packaging
  [/\b(audit|compliance|privacy|confidential|vat|tax|gst|receipt)\b/i], // 8: compliance & billing
  [/\b(karachi|sindh|gwadar|sukkur|hyderabad)\b/i], // 9: Karachi region
  [/\b(lahore|punjab|ravi)\b/i], // 10: Lahore region
  [/\b(rice|basmati|sella|kainat|grain|biryani|parboiled|staple)\b/i], // 11: rice & grains
  [/\b(oil|canola|cooking|frying|fry|saut[eé]|jerrycan|5l)\b/i], // 12: cooking oil
  [/\b(tea|chai|danedar|tapal|loose[- ]?leaf|beverage|breakfast)\b/i], // 13: tea
  [/\b(milk|dairy|olpers|uht|full[- ]?cream|carton|cafe|bakery)\b/i], // 14: dairy/milk
  [/\b(flour|chakki|wheat|atta|roti|naan|flatbread|20kg)\b/i], // 15: flour
  [/\b(saffron|spice|herb|thread|dessert|iranian|100g)\b/i], // 16: saffron/spices
  [/\b(sku-[a-z0-9-]+|sku|code|catalog|product)\b/i], // 17: SKU/product search
  [/\b(foodservice|restaurant|catering|grocer|wholesale|hospitality)\b/i], // 18: customer segments
  [/\b(25kg|5l|900g|12x1l|12l|20kg|100g)\b/i], // 19: pack sizes
];

function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Deterministic 1,024-dimensional test embedder for CI and offline `remoteBindings: false` tests.
 * Uses semantic concept dimensions (896..1023) plus character 3-gram hashing (0..895).
 * Off-topic queries without stockroom/commercial concepts receive weak sparse hash norms only,
 * producing low cosine similarity (< threshold) against policy passages so abstention holds cleanly.
 */
export function testEmbedText(text: string): number[] {
  const trimmed = text.trim();
  if (!trimmed) {
    throw new Error("Cannot embed empty text.");
  }

  const vector = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  const normalized = trimmed.toLowerCase().replace(/[^a-z0-9\s-]/g, " ");
  const words = normalized.split(/\s+/).filter((w) => w.length >= 2);

  for (const word of words) {
    const bucket = fnv1a32(`w:${word}`) % HASH_DIMENSION_COUNT;
    vector[bucket] += 0.22;
    if (word.length >= 3) {
      for (let i = 0; i <= word.length - 3; i++) {
        const gram = word.slice(i, i + 3);
        const gramBucket = fnv1a32(`g:${gram}`) % HASH_DIMENSION_COUNT;
        vector[gramBucket] += 0.08;
      }
    }
  }

  for (let i = 0; i < CONCEPT_GROUPS.length; i++) {
    const patterns = CONCEPT_GROUPS[i];
    let matched = false;
    for (const pattern of patterns) {
      if (pattern.test(trimmed)) {
        matched = true;
        break;
      }
    }
    if (matched) {
      // Weight core commercial policy topics (0..8) higher than region/item modifiers (9..19)
      // so a multi-attribute policy rule isn't overly diluted against concise topic queries.
      const isCorePolicyConcept = i <= 8;
      const wA = isCorePolicyConcept ? 2.0 : 0.75;
      const wB = isCorePolicyConcept ? 1.4 : 0.55;
      const dimA = CONCEPT_DIMENSION_START + (i * 2);
      const dimB = CONCEPT_DIMENSION_START + (i * 2) + 1;
      vector[dimA] += wA;
      vector[dimB] += wB;
    }
  }

  // Fallback if input had punctuation-only or single-char tokens
  const hasNonZero = vector.some((v) => v !== 0);
  if (!hasNonZero) {
    vector[fnv1a32(trimmed) % HASH_DIMENSION_COUNT] = 1;
  }

  const normalizedVec = l2Normalize(vector);
  assertValidEmbedding(normalizedVec);
  return normalizedVec;
}

function getRuntimeProcessEnv(key: string): string | undefined {
  if (typeof process === "undefined" || !process.env) return undefined;
  return process.env[key];
}

export function isTestEmbedderMode(env?: EmbedderEnv): boolean {
  const flag =
    env?.EMBEDDER_MODE ?? getRuntimeProcessEnv("EMBEDDER_MODE") ?? "";
  return flag.trim().toLowerCase() === "test";
}

async function embedViaRestApi(
  texts: string[],
  accountId: string,
  apiToken: string,
): Promise<number[][]> {
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/${EMBEDDING_MODEL}`;
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ text: texts }),
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(
      `Workers AI REST embedding request failed (${response.status}): ${body}`,
    );
  }

  const payload = (await response.json()) as {
    success?: boolean;
    result?: { data?: number[][] };
    errors?: Array<{ message?: string }>;
  };

  if (!payload.success || !Array.isArray(payload.result?.data)) {
    const details =
      payload.errors?.map((e) => e.message).filter(Boolean).join("; ") ??
      "Malformed Workers AI response";
    throw new Error(`Workers AI REST embedding error: ${details}`);
  }

  const vectors = payload.result.data;
  if (vectors.length !== texts.length) {
    throw new Error(
      `Workers AI returned ${vectors.length} embeddings for ${texts.length} inputs.`,
    );
  }

  for (const vec of vectors) {
    assertValidEmbedding(vec);
  }
  return vectors;
}

/**
 * Embed one or more strings using @cf/baai/bge-m3 (1,024 dimensions).
 * Order of precedence:
 * 1. EMBEDDER_MODE=test -> deterministic offline 1,024-dim embedder
 * 2. env.AI binding -> native Workers AI binding
 * 3. WORKERS_AI_API_TOKEN + CLOUDFLARE_ACCOUNT_ID -> Workers AI REST API (for local Node scripts)
 */
export async function embedBatch(
  inputs: readonly string[],
  env?: EmbedderEnv,
): Promise<number[][]> {
  if (inputs.length === 0) {
    return [];
  }

  const cleaned = inputs.map((text, idx) => {
    const trimmed = text.trim();
    if (!trimmed) {
      throw new Error(`Cannot embed blank text at batch index ${idx}.`);
    }
    return trimmed;
  });

  if (isTestEmbedderMode(env)) {
    return cleaned.map((text) => testEmbedText(text));
  }

  const results: number[][] = [];
  for (let offset = 0; offset < cleaned.length; offset += MAX_EMBED_BATCH_SIZE) {
    const chunk = cleaned.slice(offset, offset + MAX_EMBED_BATCH_SIZE);

    if (env?.AI) {
      const output = await env.AI.run(EMBEDDING_MODEL, {
        text: chunk,
      });
      const vectors =
        output && "data" in output && Array.isArray(output.data)
          ? output.data
          : undefined;
      if (!vectors || vectors.length !== chunk.length) {
        throw new Error(
          `Workers AI returned ${vectors?.length ?? 0} vectors for ${chunk.length} inputs.`,
        );
      }
      for (const vector of vectors) {
        assertValidEmbedding(vector);
      }
      results.push(...vectors);
      continue;
    }

    const accountId =
      env?.CLOUDFLARE_ACCOUNT_ID ??
      getRuntimeProcessEnv("CLOUDFLARE_ACCOUNT_ID");
    const apiToken =
      env?.WORKERS_AI_API_TOKEN ??
      getRuntimeProcessEnv("WORKERS_AI_API_TOKEN");

    if (accountId && apiToken) {
      const restVectors = await embedViaRestApi(chunk, accountId, apiToken);
      results.push(...restVectors);
      continue;
    }

    throw new Error(
      "Missing Workers AI embedder credentials. Inside the Worker, bind env.AI. " +
        "In local scripts, set CLOUDFLARE_ACCOUNT_ID and WORKERS_AI_API_TOKEN (in .dev.vars), " +
        "or pass --test (EMBEDDER_MODE=test) for deterministic offline testing.",
    );
  }

  return results;
}

export async function embedText(
  text: string,
  env?: EmbedderEnv,
): Promise<number[]> {
  const [vector] = await embedBatch([text], env);
  assertValidEmbedding(vector);
  return vector;
}
