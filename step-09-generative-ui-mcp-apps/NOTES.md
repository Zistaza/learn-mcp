# Step 09: Generative UI with MCP Apps — Notes & Evidence

Live deployed MCP URL: https://learn-mcp-step-09.zistaza.workers.dev/mcp

## Architecture Summary
- **Standard MCP Apps only (`@modelcontextprotocol/ext-apps`):** No client-specific globals (`window.openai` or Claude-only APIs). Tools are linked with `registerAppTool` (`_meta.ui.resourceUri`) and HTML widgets are served with `registerAppResource` (`mimeType: "text/html;profile=mcp-app"`).
- **Self-contained single-file React bundles (`npm run build:widgets`):** [scripts/build-widgets.mjs](scripts/build-widgets.mjs) uses Vite + `@vitejs/plugin-react` + `vite-plugin-singlefile` to inline React, CSS, and `@modelcontextprotocol/ext-apps/react` into `src/widgets/generated/*.html` with zero external `<script>` or `<link>` requests (iframe-sandbox/CSP safe), imported via `?raw` in [src/widgets/bundles.ts](src/widgets/bundles.ts).
- **Three fixed Stockroom screens (Lesson 20.10):**
  1. **OrdersTable (`ui://stockroom/orders-table.html`)** — bound to `list_orders`: sortable table, status filter (`callServerTool`), search box, `"Next page"` pagination (`callServerTool`), and `"Inspect"` message callback (`sendMessage`).
  2. **SalesChart (`ui://stockroom/sales-chart.html`)** — bound to `get_sales_summary`: accessible horizontal bar chart + numeric table toggle, live grouping tabs (`month` / `product` / `customer` via `callServerTool`), bar selection (`updateModelContext`), and `"Ask AI"` follow-up (`sendMessage`).
  3. **OrderForm (`ui://stockroom/order-form.html`)** — bound to `open_order_form`: populated with signed-in company customers and active catalog SKUs; submits orders directly back to `create_order` through `app.callServerTool`, where server-side auth, tenant RLS (`withTenantDb`), and catalog pricing run independently of the browser UI.
- **Safety, Theming & Payload Budgeting:**
  - `budgetListPayload` ([src/widgets/payload-budget.ts](src/widgets/payload-budget.ts)) caps JSON payloads under `100,000` characters before claude.ai's ~150k char limit.
  - `useHostStyles` + `useDocumentTheme` + `hostContext.safeAreaInsets` keep light/dark mode and mobile padding aligned with both Claude and ChatGPT.
  - React renders all customer/product strings safely as text (no `innerHTML` / `dangerouslySetInnerHTML`) and uses text status badges + keyboard-accessible controls (no color-only state).
  - Every UI tool returns both `structuredContent` and a `content[0].text` summary/JSON payload so non-UI hosts fall back cleanly.

## Prompts That Trigger Each Widget
- **OrdersTable (`list_orders`):** *"Show me our recent sales orders in a table so I can filter by status."*
- **SalesChart (`get_sales_summary`):** *"Show a sales chart breaking down revenue by month (or by product / customer)."*
- **OrderForm (`open_order_form` → calls `create_order`):** *"Open the order entry form so I can place a new order."*

## Generative UI Portability — Claude and ChatGPT

### Widget testing

- **OrdersTable:** Rendered successfully in both clients. Initially displayed 0 orders; after seeding, displayed 9 orders. After creating `ORD-2026-010`, displayed 10 orders. The status filter was available.
- **SalesChart:** Rendered successfully in both clients. Monthly, product, and customer views worked. Clicking chart bars responded correctly.
- **OrderForm:** Rendered successfully in both clients. Loaded company customers and active products. Server-side catalog pricing populated in PKR. Successfully created `ORD-2026-010` for PKR 2,950, with pending status.
- Verified that the newly created order appeared in OrdersTable.

### Theme compatibility

- Tested OrdersTable, SalesChart, and OrderForm in light and dark appearance in both Claude and ChatGPT.
- All three widgets adapted correctly in both clients.

### Error handling and validation

- Tested invalid status `not-a-real-status` in both clients.
- Both returned 0 orders without an error.
- Observation: Unsupported status values should be rejected with a clear validation error rather than silently returning an empty result.
- Expected supported statuses: `pending`, `confirmed`, `shipped`, `delivered`, `cancelled`.

### SalesChart data observations

- The chart includes cancelled and pending orders in its revenue totals.
- Cancelled order `ORD-2026-008` contributes PKR 29,000 to October.
- After creating `ORD-2026-010`, the chart showed PKR 895,200 total, or PKR 866,200 excluding the cancelled order.
- The total excluding cancelled orders still includes orders that have not been delivered.
- August was the strongest month in the original seeded data. June and September had no sales activity. December gained activity after `ORD-2026-010`.

### Portability conclusion

- All three widgets rendered successfully in both Claude and ChatGPT.
- Light/dark theme adaptation worked in both clients.
- Both clients showed the same invalid-status validation gap.
- The widgets demonstrated consistent behavior across both MCP hosts.

## Practice & Reflection

- **Practice questions:** 

### Reflection

- **What I learned:** I learned how to build standard MCP Apps using React and `@modelcontextprotocol/ext-apps`, connect interactive widgets to MCP tools, and make the same widgets work in both Claude and ChatGPT. I also learned how server-side authentication, tenant isolation, and catalog pricing protect order creation.

- **What was hard and how I got past it:** Testing the widgets across two different AI clients was challenging. I tested each widget in both clients, checked light and dark themes, seeded the company with demo data, and compared the results. I also identified an invalid-status validation issue that both clients handled silently.

- **What I will learn next on my own:** I will learn more about MCP Apps host capabilities, improve widget error handling and input validation, and explore how to make interactive AI interfaces more accessible and reliable.