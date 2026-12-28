-- Migration 008: pgvector extension, tenant-scoped policy passages, and semantic product search.
-- Uses 1,024-dimensional embeddings (@cf/baai/bge-m3) in the same Neon Postgres tables
-- under forced Row-Level Security (no separate vector database).

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS public.policy_documents (
  org_id TEXT NOT NULL,
  document_id TEXT NOT NULL,
  title TEXT NOT NULL CHECK (length(trim(title)) > 0),
  source_path TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (org_id, document_id)
);

CREATE TABLE IF NOT EXISTS public.policy_passages (
  org_id TEXT NOT NULL,
  document_id TEXT NOT NULL,
  line INTEGER NOT NULL CHECK (line > 0),
  content TEXT NOT NULL CHECK (length(trim(content)) > 0),
  embedding vector(1024) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (org_id, document_id, line),
  FOREIGN KEY (org_id, document_id)
    REFERENCES public.policy_documents (org_id, document_id)
    ON UPDATE CASCADE ON DELETE CASCADE
);

-- Add semantic search description + embedding columns to existing products table.
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT '';

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS description_embedding vector(1024);

-- Populate concise one-sentence descriptions for seeded catalog products if empty.
UPDATE public.products
SET description = CASE product_id
  WHEN 'SKU-RICE-25KG' THEN 'Long-grain aged aromatic Basmati rice packaged in a 25kg bulk wholesale sack for restaurants and grocers.'
  WHEN 'SKU-OIL-5L' THEN 'Refined heart-healthy canola cooking oil in a 5-liter foodservice jerrycan for deep frying and everyday sauteing.'
  WHEN 'SKU-TEA-900G' THEN 'Strong granular black loose-leaf breakfast tea in a 900g family pouch for traditional milk chai.'
  WHEN 'SKU-MILK-12L' THEN 'Shelf-stable UHT full-cream dairy milk case containing twelve 1-liter cartons for cafes and bakeries.'
  WHEN 'SKU-FLOUR-20KG' THEN 'Stone-milled whole wheat chakki flour in a 20kg bakery bag for rotis, naan, and flatbreads.'
  WHEN 'SKU-SAFFRON-100G' THEN 'Aromatic grade-A red saffron threads sealed in a 100g tin for biryanis, desserts, and specialty catering.'
  WHEN 'SKU-LHR-RICE' THEN 'Parboiled extra-long Kainat sella rice in a 25kg catering bag engineered to hold grain firmness in bulk cooking.'
  ELSE name || ' (' || sku || ') — stocked wholesale grocery item.'
END
WHERE trim(description) = '';

CREATE INDEX IF NOT EXISTS policy_documents_org_idx
  ON public.policy_documents (org_id);

CREATE INDEX IF NOT EXISTS policy_passages_org_doc_idx
  ON public.policy_passages (org_id, document_id);

-- HNSW cosine indexes for approximate nearest-neighbor search (<=> is cosine distance).
CREATE INDEX IF NOT EXISTS policy_passages_embedding_hnsw_idx
  ON public.policy_passages
  USING hnsw (embedding vector_cosine_ops);

CREATE INDEX IF NOT EXISTS products_description_embedding_hnsw_idx
  ON public.products
  USING hnsw (description_embedding vector_cosine_ops);

-- GIN full-text index to support hybrid semantic + exact-code/keyword product matching.
CREATE INDEX IF NOT EXISTS products_search_text_idx
  ON public.products
  USING gin (to_tsvector('english', coalesce(sku, '') || ' ' || coalesce(name, '') || ' ' || coalesce(description, '')));

-- Forced Row-Level Security on both policy tables (fail-closed when app.tenant_id is unset).
ALTER TABLE public.policy_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.policy_documents FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS policy_documents_tenant_isolation ON public.policy_documents;
CREATE POLICY policy_documents_tenant_isolation ON public.policy_documents
  FOR ALL
  TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE public.policy_passages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.policy_passages FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS policy_passages_tenant_isolation ON public.policy_passages;
CREATE POLICY policy_passages_tenant_isolation ON public.policy_passages
  FOR ALL
  TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Least-privilege Worker DML grants (never TRUNCATE, which bypasses RLS).
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.policy_documents,
  public.policy_passages
TO stockroom_connector;

REVOKE TRUNCATE ON TABLE
  public.policy_documents,
  public.policy_passages
FROM stockroom_connector;

COMMENT ON POLICY policy_documents_tenant_isolation ON public.policy_documents
  IS 'Fail-closed tenant isolation: sees only rows where org_id matches app.tenant_id';
COMMENT ON POLICY policy_passages_tenant_isolation ON public.policy_passages
  IS 'Fail-closed tenant isolation: sees only rows where org_id matches app.tenant_id';
