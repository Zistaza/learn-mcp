import type { Client } from "pg";
import { formatVectorLiteral } from "./embed.ts";

export const MAX_POLICY_DOCUMENT_CHARS = 25_000;
export const MAX_POLICY_PASSAGES_PER_DOC = 200;
export const MAX_SINGLE_PASSAGE_CHARS = 1_500;

export class PolicyValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PolicyValidationError";
  }
}

export interface ParsedPolicyPassage {
  line: number;
  content: string;
}

export interface ParsedPolicyDocument {
  title: string;
  passages: ParsedPolicyPassage[];
}

export interface EmbeddedPolicyPassage extends ParsedPolicyPassage {
  embedding: number[];
}

/**
 * Normalize a policy identifier into safe kebab-case (matching markdown filenames).
 */
export function normalizeDocumentId(rawId: string): string {
  const cleaned = rawId
    .trim()
    .toLowerCase()
    .replace(/\.md$/i, "")
    .replace(/[^a-z0-9-_]+/g, "-")
    .replace(/^-+|-+$/g, "");

  if (!cleaned) {
    throw new PolicyValidationError(
      "documentId must contain at least one letter or digit (e.g. 'sales-discount-policy').",
    );
  }
  return cleaned;
}

/**
 * Split a markdown policy document one passage per rule line while preserving
 * the exact 1-based line number from the source markdown for reliable citations.
 */
export function splitPolicyDocument(
  rawText: string,
  fallbackTitle = "Company Sales Policy",
): ParsedPolicyDocument {
  if (typeof rawText !== "string" || rawText.trim().length === 0) {
    throw new PolicyValidationError("Policy document content cannot be empty.");
  }

  if (rawText.length > MAX_POLICY_DOCUMENT_CHARS) {
    throw new PolicyValidationError(
      `Policy document exceeds the ${MAX_POLICY_DOCUMENT_CHARS.toLocaleString()} character limit ` +
        `(received ${rawText.length.toLocaleString()} characters). Split it into smaller topic documents and try again.`,
    );
  }

  const lines = rawText.split(/\r?\n/);
  let title = fallbackTitle.trim() || "Company Sales Policy";
  const passages: ParsedPolicyPassage[] = [];

  for (let idx = 0; idx < lines.length; idx++) {
    const rawLine = lines[idx].trim();
    if (!rawLine) continue;

    if (/^#\s+/.test(rawLine) && title === fallbackTitle.trim()) {
      const candidate = rawLine.replace(/^#\s+/, "").trim();
      if (candidate) title = candidate;
      continue;
    }

    // Skip markdown headings and horizontal dividers; keep rule lines
    if (/^#{1,6}\s+/.test(rawLine) || /^[-*_]{3,}$/.test(rawLine)) {
      continue;
    }

    const cleanedContent = rawLine
      .replace(/^[-*•]\s+/, "")
      .replace(/^\d+[.)]\s+/, "")
      .trim();

    if (cleanedContent.length < 10) {
      continue;
    }

    if (cleanedContent.length > MAX_SINGLE_PASSAGE_CHARS) {
      throw new PolicyValidationError(
        `Rule on line ${idx + 1} is ${cleanedContent.length} characters, exceeding the ` +
          `${MAX_SINGLE_PASSAGE_CHARS}-character passage limit. Put one rule per line.`,
      );
    }

    passages.push({
      line: idx + 1,
      content: cleanedContent,
    });
  }

  if (passages.length === 0) {
    throw new PolicyValidationError(
      "Policy document must contain at least one rule line (minimum 10 characters per rule).",
    );
  }

  if (passages.length > MAX_POLICY_PASSAGES_PER_DOC) {
    throw new PolicyValidationError(
      `Policy document contains ${passages.length} rules, exceeding the maximum of ` +
        `${MAX_POLICY_PASSAGES_PER_DOC} rules per document. Split it into separate policy files.`,
    );
  }

  return { title, passages };
}

/**
 * Atomically replace a policy document and all of its embedded passages for the active tenant.
 * Must be executed inside a transaction where `set_config('app.tenant_id', orgId, true)` is already active.
 */
export async function replacePolicyDocumentWithClient(
  client: Client,
  params: {
    documentId: string;
    title: string;
    sourcePath?: string | null;
    passages: EmbeddedPolicyPassage[];
  },
): Promise<{
  documentId: string;
  title: string;
  passageCount: number;
}> {
  const documentId = normalizeDocumentId(params.documentId);
  const title = params.title.trim();
  if (!title) {
    throw new PolicyValidationError("Policy title cannot be empty.");
  }

  await client.query(
    `
    INSERT INTO public.policy_documents (org_id, document_id, title, source_path, updated_at)
    VALUES (current_setting('app.tenant_id', true), $1, $2, $3, NOW())
    ON CONFLICT (org_id, document_id)
    DO UPDATE SET
      title = EXCLUDED.title,
      source_path = COALESCE(EXCLUDED.source_path, public.policy_documents.source_path),
      updated_at = NOW()
    `,
    [documentId, title, params.sourcePath ?? null],
  );

  await client.query(
    `
    DELETE FROM public.policy_passages
    WHERE org_id = current_setting('app.tenant_id', true)
      AND document_id = $1
    `,
    [documentId],
  );

  for (const passage of params.passages) {
    const vectorLiteral = formatVectorLiteral(passage.embedding);
    await client.query(
      `
      INSERT INTO public.policy_passages (org_id, document_id, line, content, embedding)
      VALUES (current_setting('app.tenant_id', true), $1, $2, $3, $4::vector)
      `,
      [documentId, passage.line, passage.content, vectorLiteral],
    );
  }

  return {
    documentId,
    title,
    passageCount: params.passages.length,
  };
}
