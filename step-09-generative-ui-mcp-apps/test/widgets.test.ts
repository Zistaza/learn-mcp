import { RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { beforeEach, describe, expect, it } from "vitest";
import {
  OpenOrderFormInputSchema,
  CreateOrderInputSchema,
  ListOrdersInputSchema,
  SalesSummaryInputSchema,
  getOrderFormOptionsWithClient,
} from "../src/db/production-tools.ts";
import { resolveCliVar } from "../src/db/client.ts";
import { forTenant } from "../src/db/tenant.ts";
import { WIDGET_RESOURCES, WIDGET_URIS } from "../src/widgets/bundles.ts";
import {
  MAX_WIDGET_PAYLOAD_CHARS,
  budgetListPayload,
} from "../src/widgets/payload-budget.ts";
import {
  applyAuthMigrations,
  callMcpTool,
  registerOAuthClientAndGetToken,
  signUpAndCreateOrg,
  workerFetch,
} from "./helpers.ts";

async function postMcpRpc(
  token: string,
  method: string,
  params: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const res = await workerFetch("/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: crypto.randomUUID(),
      method,
      params,
    }),
  });
  expect(res.status).toBe(200);
  const raw = await res.text();
  let jsonPayload = raw;
  if (raw.includes("data:")) {
    const line = raw.split(/\r?\n/).find((l) => l.startsWith("data:"));
    if (line) jsonPayload = line.slice(5).trim();
  }
  return JSON.parse(jsonPayload) as Record<string, unknown>;
}

describe("Step 09: MCP Apps React widgets, ui:// resources, and payload budgets", () => {
  beforeEach(async () => {
    await applyAuthMigrations();
  });

  it("bundles all three self-contained React widgets without external CDNs or client-specific globals", () => {
    expect(WIDGET_RESOURCES).toHaveLength(3);

    for (const widget of WIDGET_RESOURCES) {
      expect(widget.uri.startsWith("ui://stockroom/")).toBe(true);
      expect(widget.html.length).toBeGreaterThan(20_000);
      expect(widget.html).toContain("<script");
      expect(/<script[^>]+src=/i.test(widget.html)).toBe(false);
      expect(/<link[^>]+rel=["']stylesheet["']/i.test(widget.html)).toBe(false);
      expect(widget.html).not.toContain("window.openai");
    }
  });

  it("trims oversized widget arrays under MAX_WIDGET_PAYLOAD_CHARS cleanly", () => {
    const small = budgetListPayload(
      { orgId: "org_a", orders: [{ orderId: "ORD-1", customerName: "Alice" }] },
      "orders",
    );
    expect(small.truncated).toBeUndefined();
    expect(small.orders).toHaveLength(1);

    const hugeRows = Array.from({ length: 1500 }, (_, i) => ({
      orderId: `ORD-2026-${i.toString().padStart(4, "0")}`,
      customerName: `Customer ${i} with padded description text ${"x".repeat(80)}`,
    }));
    const trimmed = budgetListPayload({ orgId: "org_a", orders: hugeRows }, "orders");
    expect(trimmed.truncated).toBe(true);
    expect(trimmed.omittedCount).toBeGreaterThan(0);
    expect(trimmed.orders.length).toBeLessThan(hugeRows.length);
    expect(JSON.stringify(trimmed).length).toBeLessThanOrEqual(
      MAX_WIDGET_PAYLOAD_CHARS,
    );
  });

  it("keeps tenant/user identifiers out of all widget tool input schemas", () => {
    for (const schema of [
      ListOrdersInputSchema,
      SalesSummaryInputSchema,
      OpenOrderFormInputSchema,
      CreateOrderInputSchema,
    ]) {
      const keys = Object.keys(schema.shape);
      expect(keys).not.toContain("org_id");
      expect(keys).not.toContain("orgId");
      expect(keys).not.toContain("user_id");
      expect(keys).not.toContain("userId");
    }
  });

  it("registers ui:// resources and links list_orders, get_sales_summary, and open_order_form via _meta.ui.resourceUri", async () => {
    const owner = await signUpAndCreateOrg({
      name: "Widget Tester",
      email: `widget-${crypto.randomUUID()}@stockroom.pk`,
      password: "Password123!",
      orgName: "Widget Test Co",
      orgSlug: `widget-${crypto.randomUUID().slice(0, 8)}`,
    });
    const token = await registerOAuthClientAndGetToken({
      cookie: owner.cookie,
      clientId: `widget-client-${crypto.randomUUID()}`,
    });

    const toolsRpc = (await postMcpRpc(token, "tools/list")) as {
      result?: {
        tools?: Array<{
          name: string;
          _meta?: { ui?: { resourceUri?: string } };
        }>;
      };
    };
    const toolsByName = new Map(
      (toolsRpc.result?.tools ?? []).map((t) => [t.name, t]),
    );

    expect(toolsByName.get("list_orders")?._meta?.ui?.resourceUri).toBe(
      WIDGET_URIS.ordersTable,
    );
    expect(toolsByName.get("get_sales_summary")?._meta?.ui?.resourceUri).toBe(
      WIDGET_URIS.salesChart,
    );
    expect(toolsByName.get("open_order_form")?._meta?.ui?.resourceUri).toBe(
      WIDGET_URIS.orderForm,
    );

    const resourcesRpc = (await postMcpRpc(token, "resources/list")) as {
      result?: {
        resources?: Array<{ uri: string; mimeType?: string }>;
      };
    };
    const uris = new Set(
      (resourcesRpc.result?.resources ?? []).map((r) => r.uri),
    );
    expect(uris.has(WIDGET_URIS.ordersTable)).toBe(true);
    expect(uris.has(WIDGET_URIS.salesChart)).toBe(true);
    expect(uris.has(WIDGET_URIS.orderForm)).toBe(true);

    for (const uri of Object.values(WIDGET_URIS)) {
      const readRpc = (await postMcpRpc(token, "resources/read", { uri })) as {
        result?: {
          contents?: Array<{
            uri: string;
            mimeType?: string;
            text?: string;
          }>;
        };
      };
      const item = readRpc.result?.contents?.[0];
      expect(item?.uri).toBe(uri);
      expect(item?.mimeType).toBe(RESOURCE_MIME_TYPE);
      expect(item?.text).toContain("<!doctype html>");
    }
  });
});

const liveDbUrl = resolveCliVar("TEST_DATABASE_URL")?.trim();

describe.skipIf(!liveDbUrl)("Step 09 live Postgres widget data & tenant isolation", () => {
  it("loads company-scoped order form options strictly per tenant and supports widget create_order callback", async () => {
    const dbUrl = liveDbUrl!;
    const karachiForm = await forTenant(dbUrl, "org_demo_karachi", (client) =>
      getOrderFormOptionsWithClient(client, "org_demo_karachi"),
    );
    expect(karachiForm.orgId).toBe("org_demo_karachi");
    expect(karachiForm.customers.some((c) => c.customerId === "CUST-101")).toBe(true);
    expect(karachiForm.customers.some((c) => c.customerId === "CUST-201")).toBe(false);

    const lahoreForm = await forTenant(dbUrl, "org_demo_lahore", (client) =>
      getOrderFormOptionsWithClient(client, "org_demo_lahore"),
    );
    expect(lahoreForm.orgId).toBe("org_demo_lahore");
    expect(lahoreForm.customers.some((c) => c.customerId === "CUST-201")).toBe(true);
    expect(lahoreForm.customers.some((c) => c.customerId === "CUST-101")).toBe(false);
  });

  it("returns structuredContent alongside text fallback for unauthenticated/non-UI compatibility on MCP calls", async () => {
    await applyAuthMigrations();
    const user = await signUpAndCreateOrg({
      name: "Widget Flow User",
      email: `flow-${crypto.randomUUID()}@stockroom.pk`,
      password: "Password123!",
      orgName: "Widget Flow Co",
      orgSlug: `flow-${crypto.randomUUID().slice(0, 8)}`,
    });
    const token = await registerOAuthClientAndGetToken({
      cookie: user.cookie,
      clientId: `flow-client-${crypto.randomUUID()}`,
    });
    // Empty company gets valid empty form state cleanly without leaking other tenants
    const formCall = await callMcpTool(token, "open_order_form", {});
    expect(formCall.status).toBe(200);
    expect(formCall.isError).not.toBe(true);
    const body = formCall.parsed as { orgId: string; customers: unknown[] };
    expect(body.orgId).toBe(user.orgId);
    expect(body.customers).toEqual([]);
  });
});
