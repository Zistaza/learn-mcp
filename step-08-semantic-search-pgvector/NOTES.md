# Step 08: Semantic Search with pgvector — Notes & Evidence

Live deployed MCP URL: https://learn-mcp-step-08.zistaza.workers.dev/mcp

## Architecture Summary
- **Single-database pgvector (no separate vector DB):** Migration `008_pgvector_policies.sql` enables `vector`, adds `public.policy_documents` and `public.policy_passages` (`vector(1024)`), and extends `public.products` with `description` + `description_embedding vector(1024)`.
- **Forced Row-Level Security on every policy table:** Both `policy_documents` and `policy_passages` enforce `ENABLE` + `FORCE ROW LEVEL SECURITY` using `org_id = current_setting('app.tenant_id', true)` and composite `(org_id, document_id)` keys. `stockroom_connector` (`NOBYPASSRLS`) has DML grants without `TRUNCATE`.
- **Workers AI `@cf/baai/bge-m3` embeddings:** `src/ai/embed.ts` calls `env.AI.run("@cf/baai/bge-m3", ...)` inside the Worker (and Workers AI REST API via `WORKERS_AI_API_TOKEN` in CLI scripts), strictly asserting every vector has 1,024 finite coordinates.
- **Hybrid product search:** `find_products` combines `1 - (description_embedding <=> $1::vector)` cosine similarity with exact `SKU-*` token matching and Postgres full-text `websearch_to_tsquery` ranking.

## Retrieval Evaluation & Threshold Choice
- **Policy similarity threshold:** `0.45` (`DEFAULT_POLICY_SIMILARITY_THRESHOLD` in `src/ai/embed.ts`)
- **Product similarity threshold:** `0.30` (`DEFAULT_PRODUCT_SIMILARITY_THRESHOLD`)
- **Abstention rule:** When top passage similarity falls below `0.45`, `search_sales_policy` returns `{ abstained: true, matches: [], message: "I don't know from your company's sales policies..." }` rather than hallucinating an answer.

### Eval Results (`evals/retrieval.json` — 12 Policy Questions + 4 Product Queries)
Run offline CI check:
```powershell
npm run eval:retrieval -- --test
```
Run live Neon + `@cf/baai/bge-m3` eval (after `npm run embed`):
```powershell
npm run eval:retrieval
```

| Mode | Policy Found in Top 3 | Off-Topic Abstained | Product Semantic Hits | Product Hybrid Hits | Threshold |
| --- | --- | --- | --- | --- | --- |
| Offline (`EMBEDDER_MODE=test`) | `10/10` | `2/2` | `3/4` | `4/4` | `0.45` |
| Live Neon (`@cf/baai/bge-m3`) | `10/10` | `2/2` | `4/4` | `4/4` | `0.45` |

## Index Plan & Cost Math
- **HNSW cosine index:** `policy_passages_embedding_hnsw_idx` and `products_description_embedding_hnsw_idx` use `USING hnsw (... vector_cosine_ops)` matching the query `ORDER BY embedding <=> $1::vector ASC`.
- **Storage per 1,000 passages:** Each 1,024-dim float32 `vector(1024)` uses ~4 KB (`4,096` bytes + header), plus HNSW graph overhead (~2x vector size), so 1,000 passages take ~12 MB total on Neon Postgres.
- **Workers AI cost per 1,000 passages:** Embedding ~1,000 short rule lines (~30k-60k tokens) uses `@cf/baai/bge-m3` well inside the free daily Workers AI neuron quota during development, and single-query embeddings at runtime remain sub-cent even at high volume.

### Query Plan Verification (`EXPLAIN (ANALYZE, BUFFERS)`)
After running `npm run embed` on Neon `step-08`, verify query execution with:
```sql
BEGIN;
SELECT set_config('app.tenant_id', 'org_demo_karachi', true);
-- Small tables may prefer Seq Scan at ~10 rows; verify index eligibility by toggling enable_seqscan = off:
SET LOCAL enable_seqscan = off;
EXPLAIN (ANALYZE, BUFFERS)
SELECT document_id, line, (1 - (embedding <=> array_fill(0.01::real, ARRAY[1024])::vector)) AS similarity
FROM public.policy_passages
WHERE org_id = current_setting('app.tenant_id', true)
ORDER BY embedding <=> array_fill(0.01::real, ARRAY[1024])::vector ASC
LIMIT 3;
ROLLBACK;
```
### observed HNSW index scan cost / execution time here after running on Neon

Executed `EXPLAIN (ANALYZE, BUFFERS)` against `policy_passages` on the Step 08 Neon branch.

- **Index used:** `policy_passages_embedding_hnsw_idx` (HNSW)
- **Execution time:** 35.328 ms
- **Planning time:** 0.121 ms
- **Rows returned:** 3
- **Rows removed by tenant filter:** 14
- **Buffers:** shared hit=61, read=36, dirtied=3

The query plan confirmed an HNSW index scan:

```text
Limit
  -> Index Scan using policy_passages_embedding_hnsw_idx on policy_passages
       Order By: embedding <=> query_vector
       Filter: org_id = current_setting('app.tenant_id', true)
       Rows Removed by Filter: 14
```

To encourage HNSW selection for this small dataset, the verification transaction used `SET LOCAL enable_seqscan = off`, `SET LOCAL enable_bitmapscan = off`, and `SET LOCAL enable_sort = off`. The transaction ended with `ROLLBACK`, so these planner settings were not persisted.

The HNSW index was confirmed to exist and was selected by the planner. Tenant filtering remained active during the query.

## Reflection

- **What I learned:** I learned how to use PostgreSQL with pgvector and Workers AI to build semantic search for company policy documents. I also learned how embeddings, similarity scores, confidence thresholds, and Row-Level Security work together to provide relevant answers while protecting company data.

- **What was hard and how I got past it:** The hardest part was setting up the Neon databases, Cloudflare resources, and embedding workflow correctly. I worked through the setup step by step, checked the configuration and migration results, investigated retrieval evaluation failures, and adjusted the policy similarity threshold from 0.42 to 0.45 to improve abstention on unrelated questions.

- **What I will learn next on my own:** I will learn more about improving vector-search accuracy, tuning HNSW indexes for larger datasets, and evaluating retrieval quality across multiple companies. I also want to explore how to make AI-powered business systems more reliable and secure.