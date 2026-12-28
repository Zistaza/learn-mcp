import { z } from "zod";
import type { Client } from "pg";
import { forTenant } from "./tenant.ts";

/**
 * Paginated list of orders with filters
 */
export const ListOrdersInputSchema = z.object({
  startDate: z.string().optional().describe("Filter orders from this date (YYYY-MM-DD)"),
  endDate: z.string().optional().describe("Filter orders to this date (YYYY-MM-DD)"),
  customerId: z.string().optional().describe("Filter by customer ID"),
  productId: z.string().optional().describe("Filter orders containing this product"),
  status: z.string().optional().describe("Filter by order status"),
  limit: z.number().int().min(1).max(50).optional().describe("Page size (1-50, defaults to 20)"),
  cursor: z.string().optional().describe("Pagination cursor from previous response"),
});

export type ListOrdersInput = z.infer<typeof ListOrdersInputSchema>;

export interface OrderRow {
  orderId: string;
  customerId: string;
  customerName: string;
  orderDate: string;
  status: string;
  itemCount: number;
  totalAmount: string;
}

export interface ListOrdersResult {
  orgId: string;
  orders: OrderRow[];
  nextCursor: string | null;
  summary: string;
}

/**
 * Sales summary aggregation
 */
export const SalesSummaryInputSchema = z.object({
  groupBy: z.enum(["month", "product", "customer"]).describe("How to group the summary"),
  startDate: z.string().optional().describe("Filter from this date (YYYY-MM-DD)"),
  endDate: z.string().optional().describe("Filter to this date (YYYY-MM-DD)"),
  limit: z.number().int().min(1).max(50).optional().describe("Maximum groups to return (defaults to 20)"),
});

export type SalesSummaryInput = z.infer<typeof SalesSummaryInputSchema>;

export interface SalesSummaryRow {
  group: string;
  orderCount: number;
  totalRevenue: string;
  unitsSold: number;
}

export interface SalesSummaryResult {
  orgId: string;
  groupBy: string;
  rows: SalesSummaryRow[];
  summary: string;
}

/**
 * Create order with validation
 */
export const CreateOrderInputSchema = z.object({
  customerId: z.string().min(1).describe("Customer ID"),
  orderDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("Order date (YYYY-MM-DD, defaults to today)"),
  status: z.enum(["pending", "confirmed", "shipped", "delivered", "cancelled"]).optional().describe("Order status (defaults to pending)"),
  items: z.array(
    z.object({
      productId: z.string().min(1).describe("Product ID"),
      quantity: z.number().int().min(1).describe("Quantity (must be positive)"),
    })
  ).min(1).describe("Order line items (at least one required)"),
});

export type CreateOrderInput = z.infer<typeof CreateOrderInputSchema>;

export interface CreateOrderResult {
  orderId: string;
  customerId: string;
  orderDate: string;
  status: string;
  itemsCreated: number;
  totalAmount: string;
}

export const OpenOrderFormInputSchema = z.object({
  customerId: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("Optional customer ID to preselect in the order entry form."),
  note: z
    .string()
    .trim()
    .max(300)
    .optional()
    .describe("Optional short instruction or context note shown inside the form."),
});

export type OpenOrderFormInput = z.infer<typeof OpenOrderFormInputSchema>;

export interface OrderFormOptionsResult {
  orgId: string;
  preselectedCustomerId?: string;
  note?: string;
  customers: Array<{
    customerId: string;
    name: string;
    city: string;
  }>;
  products: Array<{
    productId: string;
    sku: string;
    name: string;
    listPricePkr: number;
  }>;
  summary: string;
}

/**
 * List orders with pagination and filters using an active tenant-scoped client.
 */
export async function listOrdersWithClient(
  client: Client,
  orgId: string,
  input: ListOrdersInput,
): Promise<ListOrdersResult> {
  const limit = input.limit ?? 20;
    const conditions: string[] = [];
    const params: unknown[] = [];
    let paramIndex = 1;

    if (input.startDate) {
      conditions.push(`o.order_date >= $${paramIndex++}`);
      params.push(input.startDate);
    }
    if (input.endDate) {
      conditions.push(`o.order_date <= $${paramIndex++}`);
      params.push(input.endDate);
    }
    if (input.customerId) {
      conditions.push(`o.customer_id = $${paramIndex++}`);
      params.push(input.customerId);
    }
    if (input.status) {
      conditions.push(`o.status = $${paramIndex++}`);
      params.push(input.status);
    }
    if (input.productId) {
      conditions.push(`EXISTS (
        SELECT 1 FROM public.order_items oi
        WHERE oi.org_id = o.org_id AND oi.order_id = o.order_id AND oi.product_id = $${paramIndex++}
      )`);
      params.push(input.productId);
    }
    if (input.cursor) {
      conditions.push(`o.order_id > $${paramIndex++}`);
      params.push(input.cursor);
    }

    const whereClause = conditions.length > 0 ? `AND ${conditions.join(" AND ")}` : "";

    const query = `
      SELECT
        o.order_id AS "orderId",
        o.customer_id AS "customerId",
        c.name AS "customerName",
        o.order_date::text AS "orderDate",
        o.status,
        COUNT(oi.product_id)::int AS "itemCount",
        COALESCE(SUM(oi.quantity * oi.unit_price_pkr), 0)::text AS "totalAmount"
      FROM public.orders o
      JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
      LEFT JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
      WHERE o.org_id = current_setting('app.tenant_id', true)
      ${whereClause}
      GROUP BY o.order_id, o.customer_id, c.name, o.order_date, o.status
      ORDER BY o.order_id ASC
      LIMIT $${paramIndex}
    `;
    params.push(limit + 1);

    const result = await client.query<OrderRow>(query, params);
    const hasMore = result.rows.length > limit;
    const orders = hasMore ? result.rows.slice(0, limit) : result.rows;
    const nextCursor = hasMore ? orders[orders.length - 1].orderId : null;

    const summary = `Found ${orders.length} order${orders.length !== 1 ? "s" : ""}${hasMore ? " (more available)" : ""}.`;

    return {
      orgId,
      orders,
      nextCursor,
      summary,
    };
}

/**
 * List orders with pagination and filters
 */
export async function listOrders(
  databaseUrl: string,
  orgId: string,
  input: ListOrdersInput,
): Promise<ListOrdersResult> {
  return forTenant(databaseUrl, orgId, (client) =>
    listOrdersWithClient(client, orgId, input),
  );
}

/**
 * Get sales summary grouped by month, product or customer using an active tenant-scoped client.
 */
export async function getSalesSummaryWithClient(
  client: Client,
  orgId: string,
  input: SalesSummaryInput,
): Promise<SalesSummaryResult> {
  const limit = input.limit ?? 20;
    const conditions: string[] = [];
    const params: unknown[] = [];
    let paramIndex = 1;

    if (input.startDate) {
      conditions.push(`o.order_date >= $${paramIndex++}`);
      params.push(input.startDate);
    }
    if (input.endDate) {
      conditions.push(`o.order_date <= $${paramIndex++}`);
      params.push(input.endDate);
    }

    const whereClause = conditions.length > 0 ? `AND ${conditions.join(" AND ")}` : "";

    let groupColumn: string;
    let groupLabel: string;
    switch (input.groupBy) {
      case "month":
        groupColumn = "TO_CHAR(o.order_date, 'YYYY-MM')";
        groupLabel = "month";
        break;
      case "product":
        groupColumn = "p.name";
        groupLabel = "product_name";
        break;
      case "customer":
        groupColumn = "c.name";
        groupLabel = "customer_name";
        break;
    }

    const query = `
      SELECT
        ${groupColumn} AS group,
        COUNT(DISTINCT o.order_id)::int AS order_count,
        COALESCE(SUM(oi.quantity * oi.unit_price_pkr), 0)::text AS total_revenue,
        COALESCE(SUM(oi.quantity), 0)::int AS units_sold
      FROM public.orders o
      JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
      LEFT JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
      LEFT JOIN public.products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
      WHERE o.org_id = current_setting('app.tenant_id', true)
      ${whereClause}
      GROUP BY ${groupColumn}
      ORDER BY total_revenue DESC
      LIMIT $${paramIndex}
    `;
    params.push(limit);

    const result = await client.query<SalesSummaryRow>(query, params);

    const summary = `${result.rows.length} ${groupLabel}${result.rows.length !== 1 ? "s" : ""} with sales activity.`;

    return {
      orgId,
      groupBy: input.groupBy,
      rows: result.rows,
      summary,
    };
}

/**
 * Get sales summary grouped by month, product or customer
 */
export async function getSalesSummary(
  databaseUrl: string,
  orgId: string,
  input: SalesSummaryInput,
): Promise<SalesSummaryResult> {
  return forTenant(databaseUrl, orgId, (client) =>
    getSalesSummaryWithClient(client, orgId, input),
  );
}

/**
 * Create a new order with line items inside an active tenant-scoped transaction.
 */
export async function createOrderWithClient(
  client: Client,
  orgId: string,
  userId: string,
  input: CreateOrderInput,
): Promise<CreateOrderResult> {
    // Validate customer exists
    const customerCheck = await client.query<{ customer_id: string }>(
      "SELECT customer_id FROM public.customers WHERE org_id = current_setting('app.tenant_id', true) AND customer_id = $1",
      [input.customerId],
    );
    if (customerCheck.rows.length === 0) {
      throw new Error(`Customer ${input.customerId} not found in your company.`);
    }

    // Validate all products exist and fetch their current list prices
    const productIds = input.items.map((item) => item.productId);
    const productCheck = await client.query<{ product_id: string; list_price_pkr: string }>(
      `SELECT product_id, list_price_pkr::text
       FROM public.products
       WHERE org_id = current_setting('app.tenant_id', true) AND product_id = ANY($1::text[]) AND is_active = true`,
      [productIds],
    );

    if (productCheck.rows.length !== productIds.length) {
      const found = new Set(productCheck.rows.map((r) => r.product_id));
      const missing = productIds.filter((id) => !found.has(id));
      throw new Error(`Products not found or inactive: ${missing.join(", ")}`);
    }

    const priceMap = new Map(
      productCheck.rows.map((r) => [r.product_id, r.list_price_pkr]),
    );

    // Generate order ID
    const orderIdRes = await client.query<{ next_id: string }>(
      `SELECT 'ORD-' || TO_CHAR(NOW(), 'YYYY') || '-' || LPAD((
        SELECT COALESCE(MAX(SUBSTRING(order_id FROM 10)::int), 0) + 1
        FROM public.orders
        WHERE org_id = current_setting('app.tenant_id', true)
          AND order_id LIKE 'ORD-' || TO_CHAR(NOW(), 'YYYY') || '-%'
      )::text, 3, '0') AS next_id`,
    );
    const orderId = orderIdRes.rows[0].next_id;

    const orderDate = input.orderDate ?? new Date().toISOString().split("T")[0];
    const status = input.status ?? "pending";

    // Insert order header
    await client.query(
      `INSERT INTO public.orders (org_id, order_id, customer_id, order_date, status)
       VALUES (current_setting('app.tenant_id', true), $1, $2, $3, $4)`,
      [orderId, input.customerId, orderDate, status],
    );

    // Insert order items, copying the current list price into unit_price_pkr
    let totalAmount = 0;
    for (const item of input.items) {
      const unitPrice = parseFloat(priceMap.get(item.productId)!);
      await client.query(
        `INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price_pkr)
         VALUES (current_setting('app.tenant_id', true), $1, $2, $3, $4)`,
        [orderId, item.productId, item.quantity, unitPrice],
      );
      totalAmount += item.quantity * unitPrice;
    }

    return {
      orderId,
      customerId: input.customerId,
      orderDate,
      status,
      itemsCreated: input.items.length,
      totalAmount: totalAmount.toFixed(2),
    };
}

/**
 * Create a new order with line items in a transaction
 */
export async function createOrder(
  databaseUrl: string,
  orgId: string,
  userId: string,
  input: CreateOrderInput,
): Promise<CreateOrderResult> {
  return forTenant(databaseUrl, orgId, (client) =>
    createOrderWithClient(client, orgId, userId, input),
  );
}

/**
 * Load company-scoped customers and active products to populate the OrderForm widget.
 */
export async function getOrderFormOptionsWithClient(
  client: Client,
  orgId: string,
  input: OpenOrderFormInput = {},
): Promise<OrderFormOptionsResult> {
  const customersRes = await client.query<{
    customer_id: string;
    name: string;
    city: string;
  }>(
    `SELECT customer_id, name, city
     FROM public.customers
     WHERE org_id = current_setting('app.tenant_id', true)
     ORDER BY name ASC
     LIMIT 100`,
  );

  const productsRes = await client.query<{
    product_id: string;
    sku: string;
    name: string;
    list_price_pkr: string;
  }>(
    `SELECT product_id, sku, name, list_price_pkr::text
     FROM public.products
     WHERE org_id = current_setting('app.tenant_id', true)
       AND is_active = TRUE
     ORDER BY name ASC
     LIMIT 100`,
  );

  const customers = customersRes.rows.map((row) => ({
    customerId: row.customer_id,
    name: row.name,
    city: row.city,
  }));

  const products = productsRes.rows.map((row) => ({
    productId: row.product_id,
    sku: row.sku,
    name: row.name,
    listPricePkr: Number.parseFloat(row.list_price_pkr),
  }));

  return {
    orgId,
    ...(input.customerId ? { preselectedCustomerId: input.customerId } : {}),
    ...(input.note ? { note: input.note } : {}),
    customers,
    products,
    summary: `Loaded order entry form for ${orgId} with ${customers.length} customers and ${products.length} active products.`,
  };
}
