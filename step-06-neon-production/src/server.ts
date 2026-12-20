import { env as workerEnv } from "cloudflare:workers";
import { McpServer, type AuthInfo } from "@modelcontextprotocol/server";
import type { JWTPayload } from "jose";
import { z } from "zod";
import {
  BusinessQuestionSchema,
  CompareTopicSchema,
  compareFlatVsNormalized,
  describeCompanySchema,
  runBusinessQuestion,
} from "./db/queries.ts";
import {
  ListOrdersInputSchema,
  SalesSummaryInputSchema,
  CreateOrderInputSchema,
  listOrders,
  getSalesSummary,
  createOrder,
} from "./db/production-tools.ts";

export interface LiveAuthContext {
  userId: string;
  orgId: string;
  role: string;
}

const ADMIN_ROLES = new Set(["owner", "admin"]);

export function isAdminRole(role: string): boolean {
  return role
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .some((part) => ADMIN_ROLES.has(part));
}

function pickClaimString(
  claims: JWTPayload,
  keys: readonly string[],
): string | undefined {
  for (const key of keys) {
    const value = claims[key];
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  return undefined;
}

/**
 * Resolve the signed-in user's active company (`orgId`) and live role from D1.
 * Checking D1 on every request guarantees removed members lose access immediately.
 */
export async function resolveLiveAuthContext(
  env: Cloudflare.Env,
  claims: JWTPayload,
): Promise<LiveAuthContext | null> {
  const userId = typeof claims.sub === "string" ? claims.sub.trim() : "";
  if (!userId) return null;

  let orgId = pickClaimString(claims, [
    "org_id",
    "organizationId",
    "activeOrganizationId",
  ]);

  if (!orgId) {
    const activeSession = await env.AUTH_DB.prepare(
      `SELECT activeOrganizationId
       FROM session
       WHERE userId = ? AND activeOrganizationId IS NOT NULL
       ORDER BY updatedAt DESC
       LIMIT 1`,
    )
      .bind(userId)
      .first<{ activeOrganizationId: string | null }>();

    if (activeSession?.activeOrganizationId) {
      orgId = activeSession.activeOrganizationId;
    }
  }

  if (!orgId) {
    const fallbackMember = await env.AUTH_DB.prepare(
      `SELECT organizationId, role
       FROM member
       WHERE userId = ?
       ORDER BY createdAt ASC
       LIMIT 1`,
    )
      .bind(userId)
      .first<{ organizationId: string; role: string }>();

    if (!fallbackMember) return null;
    return {
      userId,
      orgId: fallbackMember.organizationId,
      role: fallbackMember.role,
    };
  }

  const membership = await env.AUTH_DB.prepare(
    `SELECT role
     FROM member
     WHERE organizationId = ? AND userId = ?
     LIMIT 1`,
  )
    .bind(orgId, userId)
    .first<{ role: string }>();

  if (!membership) return null;

  return {
    userId,
    orgId,
    role: membership.role,
  };
}

export function extractAuthContextFromAuthInfo(
  authInfo?: AuthInfo,
): LiveAuthContext {
  const candidate = authInfo?.extra?.authContext as
    | Partial<LiveAuthContext>
    | undefined;
  if (
    !candidate ||
    typeof candidate.userId !== "string" ||
    typeof candidate.orgId !== "string" ||
    typeof candidate.role !== "string"
  ) {
    throw new Error("Missing verified company authentication context.");
  }
  return {
    userId: candidate.userId,
    orgId: candidate.orgId,
    role: candidate.role,
  };
}

function getDatabaseUrl(env: Cloudflare.Env): string {
  const url = env.HYPERDRIVE?.connectionString?.trim();

  if (!url) {
    throw new Error("HYPERDRIVE connection is not configured.");
  }

  return url;
}

function jsonToolResponse(payload: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(payload, null, 2),
      },
    ],
  };
}

/**
 * Create a per-request stateless MCP server exposing read-only, company-scoped
 * relational database tools backed by Neon Postgres, plus admin member listing on D1.
 */
export function createSalesMcpServer(
  getEnv: () => Cloudflare.Env = () => workerEnv,
): McpServer {
  const server = new McpServer({
    name: "stockroom-sales",
    version: "1.0.0",
  });

  server.registerTool(
    "describe_schema",
    {
      title: "Describe Company Sales Schema",
      description:
        "Inspect the normalized 3NF tables and staging flat table, including columns, constraints, copy-on-purpose notes, and live row counts for your signed-in company.",
      inputSchema: z.object({
        scope: z
          .enum(["all", "public", "staging"])
          .optional()
          .describe("Which schema tables to inspect (defaults to all)."),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    async ({ scope }, ctx) => {
      const authCtx = extractAuthContextFromAuthInfo(ctx.http?.authInfo);
      const env = getEnv();
      const result = await describeCompanySchema(
        getDatabaseUrl(env),
        authCtx.orgId,
        scope ?? "all",
      );
      return jsonToolResponse(result);
    },
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer Sales Business Question",
      description:
        "Run a safe, fixed, company-scoped analytical query against the normalized 3NF sales tables in Neon Postgres.",
      inputSchema: z.object({
        question: BusinessQuestionSchema.describe(
          "Named analytical question to answer for your company.",
        ),
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .optional()
          .describe("Maximum number of rows to return (1-50, defaults to 20)."),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    async ({ question, limit }, ctx) => {
      const authCtx = extractAuthContextFromAuthInfo(ctx.http?.authInfo);
      const env = getEnv();
      const result = await runBusinessQuestion(
        getDatabaseUrl(env),
        authCtx.orgId,
        question,
        limit ?? 20,
      );
      return jsonToolResponse(result);
    },
  );

  server.registerTool(
    "compare_designs",
    {
      title: "Compare Flat vs 3NF Design",
      description:
        "Run a side-by-side comparison between staging.flat_sales and the normalized 3NF tables for your company, highlighting update, insertion, deletion, or 1NF anomalies.",
      inputSchema: z.object({
        topic: CompareTopicSchema.describe(
          "Anomaly or normalization topic to compare.",
        ),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    async ({ topic }, ctx) => {
      const authCtx = extractAuthContextFromAuthInfo(ctx.http?.authInfo);
      const env = getEnv();
      const result = await compareFlatVsNormalized(
        getDatabaseUrl(env),
        authCtx.orgId,
        topic,
      );
      return jsonToolResponse(result);
    },
  );

  server.registerTool(
    "list_company_members",
    {
      title: "List Company Members",
      description:
        "List users and roles in your current Stockroom company. Requires company owner or admin role.",
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    async (_args, ctx) => {
      const authCtx = extractAuthContextFromAuthInfo(ctx.http?.authInfo);
      if (!isAdminRole(authCtx.role)) {
        return {
          isError: true,
          content: [
            {
              type: "text" as const,
              text: "Forbidden: owner or admin role is required to list company members.",
            },
          ],
        };
      }

      const env = getEnv();
      const members = await env.AUTH_DB.prepare(
        `SELECT m.userId, u.name, u.email, m.role, m.createdAt
         FROM member m
         JOIN user u ON u.id = m.userId
         WHERE m.organizationId = ?
         ORDER BY m.createdAt ASC`,
      )
        .bind(authCtx.orgId)
        .all();

      return jsonToolResponse({
        orgId: authCtx.orgId,
        members: members.results,
      });
    },
  );

  server.registerTool(
    "list_orders",
    {
      title: "List Orders with Pagination",
      description:
        "List orders for your company with optional filters (date range, customer, product, status) and cursor-based pagination.",
      inputSchema: ListOrdersInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    async (input, ctx) => {
      const authCtx = extractAuthContextFromAuthInfo(ctx.http?.authInfo);
      const env = getEnv();
      const result = await listOrders(getDatabaseUrl(env), authCtx.orgId, input);
      return jsonToolResponse(result);
    },
  );

  server.registerTool(
    "get_sales_summary",
    {
      title: "Get Sales Summary",
      description:
        "Get aggregated sales totals grouped by month, product, or customer, with optional date filters.",
      inputSchema: SalesSummaryInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    async (input, ctx) => {
      const authCtx = extractAuthContextFromAuthInfo(ctx.http?.authInfo);
      const env = getEnv();
      const result = await getSalesSummary(getDatabaseUrl(env), authCtx.orgId, input);
      return jsonToolResponse(result);
    },
  );

  server.registerTool(
    "create_order",
    {
      title: "Create New Order",
      description:
        "Create a new order with line items in a transaction. Validates customer and products exist, copies current list prices into unit_price_pkr.",
      inputSchema: CreateOrderInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
    },
    async (input, ctx) => {
      const authCtx = extractAuthContextFromAuthInfo(ctx.http?.authInfo);
      const env = getEnv();
      const result = await createOrder(
        getDatabaseUrl(env),
        authCtx.orgId,
        authCtx.userId,
        input,
      );
      return jsonToolResponse(result);
    },
  );

  return server;
}
