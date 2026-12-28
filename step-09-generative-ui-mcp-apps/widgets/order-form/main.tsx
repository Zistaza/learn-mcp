import { StrictMode, useMemo, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import type { McpUiHostContext } from "@modelcontextprotocol/ext-apps";
import { useApp } from "@modelcontextprotocol/ext-apps/react";
import "../shared/styles.css";
import {
  WidgetShell,
  formatPkr,
  parseToolResultPayload,
} from "../shared/widgetUtils.tsx";

interface CustomerOption {
  customerId: string;
  name: string;
  city: string;
}

interface ProductOption {
  productId: string;
  sku: string;
  name: string;
  listPricePkr: number;
}

interface OrderFormOptionsPayload {
  orgId: string;
  preselectedCustomerId?: string;
  note?: string;
  customers: CustomerOption[];
  products: ProductOption[];
  summary: string;
}

interface CreateOrderResultPayload {
  orderId: string;
  customerId: string;
  orderDate: string;
  status: string;
  itemsCreated: number;
  totalAmount: string;
}

interface LineItemDraft {
  key: number;
  productId: string;
  quantity: number;
}

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

function OrderFormApp() {
  const [catalog, setCatalog] = useState<OrderFormOptionsPayload | null>(null);
  const [hostContext, setHostContext] = useState<McpUiHostContext | undefined>();
  const [customerId, setCustomerId] = useState<string>("");
  const [orderDate, setOrderDate] = useState<string>(todayUtc());
  const [status, setStatus] = useState<"pending" | "confirmed">("pending");
  const [lines, setLines] = useState<LineItemDraft[]>([
    { key: 1, productId: "", quantity: 1 },
  ]);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [createdOrder, setCreatedOrder] =
    useState<CreateOrderResultPayload | null>(null);

  const { app, error } = useApp({
    appInfo: { name: "StockroomOrderForm", version: "1.0.0" },
    capabilities: {},
    onAppCreated: (createdApp) => {
      createdApp.ontoolresult = (result) => {
        const parsed = parseToolResultPayload<OrderFormOptionsPayload>(result);
        if (!parsed.ok) {
          setErrorMsg(parsed.error);
          return;
        }
        const data = parsed.data;
        setCatalog(data);
        setErrorMsg(null);
        setCreatedOrder(null);

        const defaultCustomer =
          data.preselectedCustomerId &&
          data.customers.some((c) => c.customerId === data.preselectedCustomerId)
            ? data.preselectedCustomerId
            : (data.customers[0]?.customerId ?? "");
        setCustomerId(defaultCustomer);

        const firstProductId = data.products[0]?.productId ?? "";
        setLines((prev) =>
          prev.map((line, index) =>
            index === 0 && !line.productId
              ? { ...line, productId: firstProductId }
              : line,
          ),
        );
      };

      createdApp.onhostcontextchanged = (ctx) => {
        setHostContext((prev) => ({ ...prev, ...ctx }));
      };
    },
  });

  const productMap = useMemo(() => {
    const map = new Map<string, ProductOption>();
    for (const p of catalog?.products ?? []) {
      map.set(p.productId, p);
    }
    return map;
  }, [catalog]);

  const estimatedTotal = useMemo(() => {
    let total = 0;
    for (const line of lines) {
      const prod = productMap.get(line.productId);
      if (prod && line.quantity > 0) {
        total += prod.listPricePkr * line.quantity;
      }
    }
    return total;
  }, [lines, productMap]);

  function addLine() {
    const defaultProduct = catalog?.products[0]?.productId ?? "";
    setLines((prev) => [
      ...prev,
      { key: Date.now() + prev.length, productId: defaultProduct, quantity: 1 },
    ]);
  }

  function updateLine(index: number, patch: Partial<LineItemDraft>) {
    setLines((prev) =>
      prev.map((item, idx) => (idx === index ? { ...item, ...patch } : item)),
    );
  }

  function removeLine(index: number) {
    setLines((prev) =>
      prev.length > 1 ? prev.filter((_, idx) => idx !== index) : prev,
    );
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!app) return;

    const mergedItems = new Map<string, number>();
    for (const line of lines) {
      if (!line.productId || line.quantity < 1) continue;
      mergedItems.set(
        line.productId,
        (mergedItems.get(line.productId) ?? 0) + line.quantity,
      );
    }

    if (!customerId) {
      setErrorMsg("Please select a customer before submitting.");
      return;
    }
    if (mergedItems.size === 0) {
      setErrorMsg("Add at least one product with a positive quantity.");
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);
    setCreatedOrder(null);

    try {
      const items = [...mergedItems.entries()].map(([productId, quantity]) => ({
        productId,
        quantity,
      }));

      // Calls the server's create_order tool back through the host (as the signed-in caller)
      const result = await app.callServerTool({
        name: "create_order",
        arguments: {
          customerId,
          orderDate,
          status,
          items,
        },
      });

      const parsed = parseToolResultPayload<CreateOrderResultPayload>(
        result as Parameters<typeof parseToolResultPayload>[0],
      );
      if (!parsed.ok) {
        setErrorMsg(parsed.error);
        return;
      }

      setCreatedOrder(parsed.data);
      await app.updateModelContext({
        content: [
          {
            type: "text",
            text: `User submitted order ${parsed.data.orderId} for customer ${parsed.data.customerId} totaling ${formatPkr(parsed.data.totalAmount)}.`,
          },
        ],
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Order submission failed.");
    } finally {
      setSubmitting(false);
    }
  }

  const activeError = error?.message ?? errorMsg;

  return (
    <WidgetShell
      app={app}
      hostContext={hostContext}
      title="Create Sales Order"
      subtitle={
        catalog
          ? `Tenant: ${catalog.orgId} · Prices verified server-side from catalog`
          : "Loading company customers and product catalog..."
      }
    >
      {catalog?.note ? (
        <div className="sr-banner" role="note">
          {catalog.note}
        </div>
      ) : null}

      {activeError ? (
        <div className="sr-banner sr-banner-error" role="alert">
          {activeError}
        </div>
      ) : null}

      {createdOrder ? (
        <div className="sr-banner sr-banner-ok" role="status">
          <strong>Order {createdOrder.orderId} created!</strong> Status:{" "}
          {createdOrder.status} · Total: {formatPkr(createdOrder.totalAmount)} (
          {createdOrder.itemsCreated} line items).
          <div className="sr-controls" style={{ marginTop: 8 }}>
            <button
              type="button"
              className="sr-btn sr-btn-primary"
              onClick={() => {
                void app?.sendMessage({
                  role: "user",
                  content: [
                    {
                      type: "text",
                      text: `Show recent orders including ${createdOrder.orderId}.`,
                    },
                  ],
                });
              }}
            >
              Show in Orders Table
            </button>
          </div>
        </div>
      ) : null}

      {!catalog ? (
        <div className="sr-card">Loading form options...</div>
      ) : catalog.customers.length === 0 || catalog.products.length === 0 ? (
        <div className="sr-banner sr-banner-warn">
          Your company needs at least one customer and one active product before creating orders.
        </div>
      ) : (
        <form onSubmit={(e) => void handleSubmit(e)} className="sr-card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div className="sr-row">
            <label className="sr-field">
              <span className="sr-label">Customer</span>
              <select
                className="sr-select"
                value={customerId}
                onChange={(e) => setCustomerId(e.target.value)}
                required
              >
                {catalog.customers.map((c) => (
                  <option key={c.customerId} value={c.customerId}>
                    {c.name} ({c.city})
                  </option>
                ))}
              </select>
            </label>

            <label className="sr-field">
              <span className="sr-label">Order Date</span>
              <input
                type="date"
                className="sr-input"
                value={orderDate}
                onChange={(e) => setOrderDate(e.target.value)}
                required
              />
            </label>

            <label className="sr-field">
              <span className="sr-label">Initial Status</span>
              <select
                className="sr-select"
                value={status}
                onChange={(e) =>
                  setStatus(e.target.value === "confirmed" ? "confirmed" : "pending")
                }
              >
                <option value="pending">pending</option>
                <option value="confirmed">confirmed</option>
              </select>
            </label>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <span className="sr-label">Order Line Items</span>
            {lines.map((line, index) => {
              const selectedProd = productMap.get(line.productId);
              const lineTotal = selectedProd
                ? selectedProd.listPricePkr * line.quantity
                : 0;
              return (
                <div
                  key={line.key}
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    gap: 8,
                    alignItems: "center",
                  }}
                >
                  <select
                    className="sr-select"
                    style={{ flex: "1 1 220px" }}
                    aria-label={`Product for line ${index + 1}`}
                    value={line.productId}
                    onChange={(e) =>
                      updateLine(index, { productId: e.target.value })
                    }
                  >
                    {catalog.products.map((p) => (
                      <option key={p.productId} value={p.productId}>
                        {p.name} ({p.sku}) — {formatPkr(p.listPricePkr)}
                      </option>
                    ))}
                  </select>

                  <input
                    type="number"
                    className="sr-input"
                    style={{ width: 86 }}
                    aria-label={`Quantity for line ${index + 1}`}
                    min={1}
                    max={10000}
                    value={line.quantity}
                    onChange={(e) =>
                      updateLine(index, {
                        quantity: Math.max(1, Number.parseInt(e.target.value || "1", 10)),
                      })
                    }
                  />

                  <span style={{ minWidth: 96, textAlign: "right", fontWeight: 600 }}>
                    {formatPkr(lineTotal)}
                  </span>

                  <button
                    type="button"
                    className="sr-btn"
                    disabled={lines.length <= 1}
                    onClick={() => removeLine(index)}
                  >
                    Remove
                  </button>
                </div>
              );
            })}
            <div>
              <button type="button" className="sr-btn" onClick={addLine}>
                + Add line item
              </button>
            </div>
          </div>

          <footer className="sr-footer">
            <strong>Estimated Total: {formatPkr(estimatedTotal)}</strong>
            <button
              type="submit"
              className="sr-btn sr-btn-primary"
              disabled={submitting || !app}
            >
              {submitting ? "Creating order..." : "Submit Order"}
            </button>
          </footer>
        </form>
      )}
    </WidgetShell>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <OrderFormApp />
  </StrictMode>,
);
