import { env as workerEnv } from "cloudflare:workers";
import { McpServer, type AuthInfo } from "@modelcontextprotocol/server";
import {
  RESOURCE_MIME_TYPE,
  registerAppResource,
  registerAppTool,
} from "@modelcontextprotocol/ext-apps/server";
import type { JWTPayload } from "jose";
import { z } from "zod";
import {
  BusinessQuestionSchema,
  CompareTopicSchema,
  compareFlatVsNormalizedWithClient,
  describeCompanySchemaWithClient,
  runBusinessQuestionWithClient,
} from "./db/queries.ts";
import {
  ListOrdersInputSchema,
  SalesSummaryInputSchema,
  CreateOrderInputSchema,
  OpenOrderFormInputSchema,
  listOrdersWithClient,
  getSalesSummaryWithClient,
  createOrderWithClient,
  getOrderFormOptionsWithClient,
} from "./db/production-tools.ts";
import { WIDGET_RESOURCES, WIDGET_URIS } from "./widgets/bundles.ts";
import { budgetListPayload } from "./widgets/payload-budget.ts";
import {
  SearchSalesPolicyInputSchema,
  FindProductsInputSchema,
  AddPolicyDocumentInputSchema,
  searchSalesPolicyWithClient,
  findProductsWithClient,
  addPolicyDocumentWithClient,
} from "./db/semantic-tools.ts";
import { resolveTenantContext } from "./tenant/context.ts";
import type { TenantContext } from "./tenant/helpers.ts";
import { withTenantDb } from "./tenant/router.ts";
import {
  AuthorizationError,
  isAdminRole,
  listMyCompanies,
  getCompanySettings,
  updateCompanySettings,
  UpdateCompanySettingsInputSchema,
  inviteMember,
  InviteMemberInputSchema,
  removeMember,
  RemoveMemberInputSchema,
} from "./tenant/company-tools.ts";

export { isAdminRole };
export type LiveAuthContext = TenantContext;

export async function resolveLiveAuthContext(
  env: Cloudflare.Env,
  claims: JWTPayload,
): Promise<TenantContext | null> {
  return resolveTenantContext(env.AUTH_DB, env.AUTH_DB, claims);
}

export function extractAuthContextFromAuthInfo(
  authInfo?: AuthInfo,
): TenantContext {
  const candidate = authInfo?.extra?.authContext as
    | Partial<TenantContext>
    | undefined;
  if (
    !candidate ||
    typeof candidate.userId !== "string" ||
    typeof candidate.orgId !== "string" ||
    typeof candidate.role !== "string" ||
    typeof candidate.tier !== "string"
  ) {
    throw new Error("Missing verified company tenant context.");
  }
  return {
    userId: candidate.userId,
    orgId: candidate.orgId,
    role: candidate.role,
    tier: candidate.tier,
    bindingName: candidate.bindingName ?? null,
  };
}

function getSettingsKv(env: Cloudflare.Env): KVNamespace | null {
  return env.SETTINGS_KV && typeof env.SETTINGS_KV === "object"
    ? env.SETTINGS_KV
    : null;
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

function uiToolResponse(payload: Record<string, unknown>) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(payload, null, 2),
      },
    ],
    structuredContent: payload,
  };
}

function formatToolError(err: unknown, contextLabel: string) {
  if (err instanceof AuthorizationError) {
    return {
      isError: true as const,
      content: [
        {
          type: "text" as const,
          text: JSON.stringify(
            {
              error: "Authorization failed",
              status: err.status,
              message: err.message,
              requiredRole: err.requiredRole,
              yourRole: err.yourRole,
            },
            null,
            2,
          ),
        },
      ],
    };
  }

  return {
    isError: true as const,
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(
          {
            error: contextLabel,
            message: err instanceof Error ? err.message : String(err),
          },
          null,
          2,
        ),
      },
    ],
  };
}

/**
 * Create a per-request stateless MCP server exposing company-scoped
 * relational database tools backed by the tenant router (shared RLS or
 * dedicated enterprise Neon Postgres), plus company management tools.
 */
export function createSalesMcpServer(
  getEnv: () => Cloudflare.Env = () => workerEnv,
): McpServer {
  const server = new McpServer({
    name: "stockroom-sales",
    version: "1.0.0",
  });

  // Register self-contained React UI resources served via ui:// for MCP Apps hosts.
  for (const widget of WIDGET_RESOURCES) {
    registerAppResource(
      server,
      widget.name,
      widget.uri,
      {
        description: widget.description,
        _meta: {
          ui: {
            prefersBorder: true,
          },
        },
      },
      async () => ({
        contents: [
          {
            uri: widget.uri,
            mimeType: RESOURCE_MIME_TYPE,
            text: widget.html,
            _meta: {
              ui: {
                prefersBorder: true,
              },
            },
          },
        ],
      }),
    );
  }

  // Company management tools

  server.registerTool(
    "list_my_companies",
    {
      title: "List My Companies",
      description:
        "List all companies the authenticated user belongs to, with their roles and tiers. To switch to another company, disconnect and reconnect your MCP client.",
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    async (_args, ctx) => {
      const tenantCtx = extractAuthContextFromAuthInfo(ctx.http?.authInfo);
      const env = getEnv();
      const companies = await listMyCompanies(env.AUTH_DB, tenantCtx.userId);
      return jsonToolResponse({
        activeOrgId: tenantCtx.orgId,
        companies,
        howToSwitch:
          "No tool can switch a token's company. Disconnect and reconnect your MCP client and pick the target company during sign-in consent.",
      });
    },
  );

  server.registerTool(
    "get_company_settings",
    {
      title: "Get Company Settings",
      description:
        "Retrieve the current company's settings (currency, fiscal year start, sales threshold, feature flags).",
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    async (_args, ctx) => {
      const tenantCtx = extractAuthContextFromAuthInfo(ctx.http?.authInfo);
      const env = getEnv();
      const settings = await getCompanySettings(
        tenantCtx,
        env,
        getSettingsKv(env),
      );
      return jsonToolResponse(settings);
    },
  );

  server.registerTool(
    "update_company_settings",
    {
      title: "Update Company Settings",
      description:
        "Update the current company's settings. Requires admin or owner role.",
      inputSchema: UpdateCompanySettingsInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
    },
    async (input, ctx) => {
      const tenantCtx = extractAuthContextFromAuthInfo(ctx.http?.authInfo);
      const env = getEnv();
      try {
        const settings = await updateCompanySettings(
          tenantCtx,
          env,
          getSettingsKv(env),
          input,
        );
        return jsonToolResponse(settings);
      } catch (err) {
        return formatToolError(err, "Failed to update company settings");
      }
    },
  );

  server.registerTool(
    "invite_member",
    {
      title: "Invite Member",
      description:
        "Invite a new member to the current company by email. Requires admin or owner role. Note: This server does not send email; the invited user must sign in with a verified email and accept on /accept-invitation.",
      inputSchema: InviteMemberInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
    },
    async (input, ctx) => {
      const tenantCtx = extractAuthContextFromAuthInfo(ctx.http?.authInfo);
      const env = getEnv();
      try {
        const result = await inviteMember(tenantCtx, env.AUTH_DB, input);
        return jsonToolResponse(result);
      } catch (err) {
        return formatToolError(err, "Failed to invite member");
      }
    },
  );

  server.registerTool(
    "remove_member",
    {
      title: "Remove Member",
      description:
        "Remove a member from the current company by email. Requires admin or owner role. The removed member loses access on their next request.",
      inputSchema: RemoveMemberInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
      },
    },
    async (input, ctx) => {
      const tenantCtx = extractAuthContextFromAuthInfo(ctx.http?.authInfo);
      const env = getEnv();
      try {
        const result = await removeMember(tenantCtx, env.AUTH_DB, input);
        return jsonToolResponse(result);
      } catch (err) {
        return formatToolError(err, "Failed to remove member");
      }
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
      const tenantCtx = extractAuthContextFromAuthInfo(ctx.http?.authInfo);
      if (!isAdminRole(tenantCtx.role)) {
        return formatToolError(
          new AuthorizationError(
            "Forbidden: owner or admin role is required to list company members.",
            tenantCtx.role,
          ),
          "Authorization failed",
        );
      }

      const env = getEnv();
      const members = await env.AUTH_DB.prepare(
        `SELECT m.userId, u.name, u.email, m.role, m.createdAt
         FROM member m
         JOIN user u ON u.id = m.userId
         WHERE m.organizationId = ?
         ORDER BY m.createdAt ASC`,
      )
        .bind(tenantCtx.orgId)
        .all();

      return jsonToolResponse({
        orgId: tenantCtx.orgId,
        members: members.results,
      });
    },
  );

  // Business data tools (tier-agnostic: routed through withTenantDb)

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
      const tenantCtx = extractAuthContextFromAuthInfo(ctx.http?.authInfo);
      const env = getEnv();
      const result = await withTenantDb(tenantCtx, env, (client) =>
        describeCompanySchemaWithClient(client, tenantCtx.orgId, scope ?? "all"),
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
      const tenantCtx = extractAuthContextFromAuthInfo(ctx.http?.authInfo);
      const env = getEnv();
      const result = await withTenantDb(tenantCtx, env, (client) =>
        runBusinessQuestionWithClient(
          client,
          tenantCtx.orgId,
          question,
          limit ?? 20,
        ),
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
      const tenantCtx = extractAuthContextFromAuthInfo(ctx.http?.authInfo);
      const env = getEnv();
      const result = await withTenantDb(tenantCtx, env, (client) =>
        compareFlatVsNormalizedWithClient(client, tenantCtx.orgId, topic),
      );
      return jsonToolResponse(result);
    },
  );

  registerAppTool(
    server,
    "list_orders",
    {
      title: "List Orders (Orders Table Widget)",
      description:
        "Show the interactive Orders Table widget: lists individual sales orders for the signed-in company with filters (date range, customer, product, status) and cursor pagination. Pick this tool when the user wants to view, browse, search, or inspect individual order rows.",
      inputSchema: ListOrdersInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
      _meta: {
        ui: {
          resourceUri: WIDGET_URIS.ordersTable,
        },
      },
    },
    async (input, ctx) => {
      const tenantCtx = extractAuthContextFromAuthInfo(ctx.http?.authInfo);
      const env = getEnv();
      const result = await withTenantDb(tenantCtx, env, (client) =>
        listOrdersWithClient(client, tenantCtx.orgId, input),
      );
      const budgeted = budgetListPayload(
        result as unknown as Record<string, unknown>,
        "orders",
      );
      return uiToolResponse(budgeted);
    },
  );

  registerAppTool(
    server,
    "get_sales_summary",
    {
      title: "Get Sales Summary (Sales Chart Widget)",
      description:
        "Show the interactive Sales Chart widget: visualizes aggregated revenue, order counts, and units sold grouped by month, product, or customer. Pick this tool when the user asks for revenue totals, trends, comparisons, charts, or top products/customers.",
      inputSchema: SalesSummaryInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
      _meta: {
        ui: {
          resourceUri: WIDGET_URIS.salesChart,
        },
      },
    },
    async (input, ctx) => {
      const tenantCtx = extractAuthContextFromAuthInfo(ctx.http?.authInfo);
      const env = getEnv();
      const result = await withTenantDb(tenantCtx, env, (client) =>
        getSalesSummaryWithClient(client, tenantCtx.orgId, input),
      );
      const budgeted = budgetListPayload(
        result as unknown as Record<string, unknown>,
        "rows",
      );
      return uiToolResponse(budgeted);
    },
  );

  registerAppTool(
    server,
    "open_order_form",
    {
      title: "Open Order Entry Form (Order Form Widget)",
      description:
        "Show the interactive Order Entry Form widget pre-populated with the signed-in company's customers and active products. Pick this tool when the user asks to create, enter, or draft a new order without giving all exact customer IDs and item quantities upfront; submitting the form calls create_order through the host.",
      inputSchema: OpenOrderFormInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
      _meta: {
        ui: {
          resourceUri: WIDGET_URIS.orderForm,
        },
      },
    },
    async (input, ctx) => {
      const tenantCtx = extractAuthContextFromAuthInfo(ctx.http?.authInfo);
      const env = getEnv();
      const result = await withTenantDb(tenantCtx, env, (client) =>
        getOrderFormOptionsWithClient(client, tenantCtx.orgId, input),
      );
      const budgeted = budgetListPayload(
        result as unknown as Record<string, unknown>,
        "products",
      );
      return uiToolResponse(budgeted);
    },
  );

  server.registerTool(
    "create_order",
    {
      title: "Create New Order",
      description:
        "Submit a complete new order directly in a database transaction (also invoked by the Order Entry Form widget via host callback). Validates the customer and active products belong to the signed-in company and copies authoritative catalog list prices.",
      inputSchema: CreateOrderInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
    },
    async (input, ctx) => {
      const tenantCtx = extractAuthContextFromAuthInfo(ctx.http?.authInfo);
      const env = getEnv();
      try {
        const result = await withTenantDb(tenantCtx, env, (client) =>
          createOrderWithClient(client, tenantCtx.orgId, tenantCtx.userId, input),
        );
        return jsonToolResponse(result);
      } catch (err) {
        return formatToolError(err, "Order creation failed");
      }
    },
  );

  server.registerTool(
    "search_sales_policy",
    {
      title: "Search Sales Policy",
      description:
        "Search the signed-in company's sales policy passages by meaning and return top cited rules, or abstain when no passage clears the confidence threshold.",
      inputSchema: SearchSalesPolicyInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    async (input, ctx) => {
      const tenantCtx = extractAuthContextFromAuthInfo(ctx.http?.authInfo);
      const env = getEnv();
      const result = await withTenantDb(tenantCtx, env, (client) =>
        searchSalesPolicyWithClient(client, input, env),
      );
      return jsonToolResponse(result);
    },
  );

  server.registerTool(
    "find_products",
    {
      title: "Find Products",
      description:
        "Search the signed-in company's active product catalog by meaning (pgvector descriptions) and exact SKU/keyword hybrid matching.",
      inputSchema: FindProductsInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    async (input, ctx) => {
      const tenantCtx = extractAuthContextFromAuthInfo(ctx.http?.authInfo);
      const env = getEnv();
      const result = await withTenantDb(tenantCtx, env, (client) =>
        findProductsWithClient(client, input, env),
      );
      return jsonToolResponse(result);
    },
  );

  server.registerTool(
    "add_policy_document",
    {
      title: "Add or Replace Policy Document",
      description:
        "Admin-only tool to split a sales policy document into one passage per rule, generate 1,024-dim @cf/baai/bge-m3 embeddings, and replace that document for the signed-in company.",
      inputSchema: AddPolicyDocumentInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    async (input, ctx) => {
      const tenantCtx = extractAuthContextFromAuthInfo(ctx.http?.authInfo);
      const env = getEnv();
      try {
        const result = await withTenantDb(tenantCtx, env, (client) =>
          addPolicyDocumentWithClient(client, tenantCtx.role, input, env),
        );
        return jsonToolResponse(result);
      } catch (err) {
        return formatToolError(err, "Policy upload failed");
      }
    },
  );

  return server;
}
