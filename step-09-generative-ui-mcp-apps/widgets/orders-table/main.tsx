import { StrictMode, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import type { McpUiHostContext } from "@modelcontextprotocol/ext-apps";
import { useApp } from "@modelcontextprotocol/ext-apps/react";
import "../shared/styles.css";
import {
  WidgetShell,
  formatPkr,
  parseToolResultPayload,
} from "../shared/widgetUtils.tsx";

interface OrderRow {
  orderId: string;
  customerId: string;
  customerName: string;
  orderDate: string;
  status: string;
  itemCount: number;
  totalAmount: string;
}

interface ListOrdersPayload {
  orgId: string;
  orders: OrderRow[];
  nextCursor: string | null;
  summary: string;
  truncated?: boolean;
  omittedCount?: number;
}

type SortKey = "orderDate" | "totalAmount" | "status";

const STATUS_OPTIONS = [
  "",
  "pending",
  "confirmed",
  "shipped",
  "delivered",
  "cancelled",
] as const;

function OrdersTableApp() {
  const [payload, setPayload] = useState<ListOrdersPayload | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [hostContext, setHostContext] = useState<McpUiHostContext | undefined>();
  const [statusFilter, setStatusFilter] = useState<string>("");
  const [searchText, setSearchText] = useState<string>("");
  const [sortKey, setSortKey] = useState<SortKey>("orderDate");
  const [sortAsc, setSortAsc] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(false);
  const [activeToolInputs, setActiveToolInputs] = useState<Record<string, unknown>>({});

  const { app, error } = useApp({
    appInfo: { name: "StockroomOrdersTable", version: "1.0.0" },
    capabilities: {},
    onAppCreated: (createdApp) => {
      createdApp.ontoolinput = (input) => {
        const args = (input.arguments ?? {}) as Record<string, unknown>;
        setActiveToolInputs(args);
        if (typeof args.status === "string") {
          setStatusFilter(args.status);
        }
      };

      createdApp.ontoolresult = (result) => {
        const parsed = parseToolResultPayload<ListOrdersPayload>(result);
        if (parsed.ok) {
          setPayload(parsed.data);
          setErrorMsg(null);
        } else {
          setErrorMsg(parsed.error);
        }
      };

      createdApp.onhostcontextchanged = (ctx) => {
        setHostContext((prev) => ({ ...prev, ...ctx }));
      };
    },
  });

  const visibleOrders = useMemo(() => {
    const base = payload?.orders ?? [];
    const term = searchText.trim().toLowerCase();
    const filtered = term
      ? base.filter(
          (row) =>
            row.orderId.toLowerCase().includes(term) ||
            row.customerName.toLowerCase().includes(term) ||
            row.customerId.toLowerCase().includes(term),
        )
      : base;

    const sorted = [...filtered].sort((a, b) => {
      let cmp = 0;
      if (sortKey === "totalAmount") {
        cmp = Number.parseFloat(a.totalAmount) - Number.parseFloat(b.totalAmount);
      } else if (sortKey === "status") {
        cmp = a.status.localeCompare(b.status);
      } else {
        cmp = a.orderDate.localeCompare(b.orderDate);
      }
      return sortAsc ? cmp : -cmp;
    });

    return sorted;
  }, [payload, searchText, sortKey, sortAsc]);

  async function fetchOrders(args: { status?: string; cursor?: string }) {
    if (!app) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const nextArgs: Record<string, unknown> = {
        ...activeToolInputs,
        limit: typeof activeToolInputs.limit === "number" ? activeToolInputs.limit : 15,
      };
      if (args.status !== undefined) {
        if (args.status) nextArgs.status = args.status;
        else delete nextArgs.status;
      }
      if (args.cursor) nextArgs.cursor = args.cursor;
      else delete nextArgs.cursor;

      const result = await app.callServerTool({
        name: "list_orders",
        arguments: nextArgs,
      });
      const parsed = parseToolResultPayload<ListOrdersPayload>(
        result as Parameters<typeof parseToolResultPayload>[0],
      );
      if (parsed.ok) {
        setPayload(parsed.data);
      } else {
        setErrorMsg(parsed.error);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to load orders.");
    } finally {
      setLoading(false);
    }
  }

  function handleSort(nextKey: SortKey) {
    if (sortKey === nextKey) {
      setSortAsc((prev) => !prev);
    } else {
      setSortKey(nextKey);
      setSortAsc(nextKey === "status");
    }
  }

  const connectionError = error ? error.message : null;
  const activeError = connectionError ?? errorMsg;

  return (
    <WidgetShell
      app={app}
      hostContext={hostContext}
      title="Company Orders"
      subtitle={
        payload
          ? `Tenant: ${payload.orgId} · Showing ${visibleOrders.length} of ${payload.orders.length} loaded orders`
          : "Waiting for company order data..."
      }
      actions={
        <>
          <input
            type="search"
            className="sr-input"
            aria-label="Filter loaded orders by customer or order ID"
            placeholder="Filter customer or ORD..."
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
          />
          <select
            className="sr-select"
            aria-label="Filter orders by status"
            value={statusFilter}
            disabled={loading || !app}
            onChange={(e) => {
              const nextStatus = e.target.value;
              setStatusFilter(nextStatus);
              void fetchOrders({ status: nextStatus });
            }}
          >
            {STATUS_OPTIONS.map((status) => (
              <option key={status || "all"} value={status}>
                {status ? `Status: ${status}` : "All statuses"}
              </option>
            ))}
          </select>
        </>
      }
    >
      {activeError ? (
        <div className="sr-banner sr-banner-error" role="alert">
          {activeError}
        </div>
      ) : null}

      {payload?.truncated ? (
        <div className="sr-banner sr-banner-warn" role="status">
          Result trimmed to stay within payload limits ({payload.omittedCount ?? 0} extra rows omitted). Filter by status or date to narrow down.
        </div>
      ) : null}

      <div className="sr-table-wrap">
        <table className="sr-table">
          <thead>
            <tr>
              <th scope="col">Order ID</th>
              <th scope="col">Customer</th>
              <th scope="col">
                <button
                  type="button"
                  className="sr-btn"
                  onClick={() => handleSort("orderDate")}
                >
                  Date {sortKey === "orderDate" ? (sortAsc ? "↑" : "↓") : ""}
                </button>
              </th>
              <th scope="col">
                <button
                  type="button"
                  className="sr-btn"
                  onClick={() => handleSort("status")}
                >
                  Status {sortKey === "status" ? (sortAsc ? "↑" : "↓") : ""}
                </button>
              </th>
              <th scope="col" className="sr-num">Items</th>
              <th scope="col" className="sr-num">
                <button
                  type="button"
                  className="sr-btn"
                  onClick={() => handleSort("totalAmount")}
                >
                  Total {sortKey === "totalAmount" ? (sortAsc ? "↑" : "↓") : ""}
                </button>
              </th>
              <th scope="col">Action</th>
            </tr>
          </thead>
          <tbody>
            {visibleOrders.length === 0 ? (
              <tr>
                <td colSpan={7}>
                  {payload ? "No matching orders for the current filters." : "Loading orders..."}
                </td>
              </tr>
            ) : (
              visibleOrders.map((row) => (
                <tr key={row.orderId}>
                  <td><code>{row.orderId}</code></td>
                  <td>{row.customerName}</td>
                  <td>{row.orderDate}</td>
                  <td>
                    <span className={`sr-badge sr-badge-${row.status}`}>
                      {row.status}
                    </span>
                  </td>
                  <td className="sr-num">{row.itemCount}</td>
                  <td className="sr-num">{formatPkr(row.totalAmount)}</td>
                  <td>
                    <button
                      type="button"
                      className="sr-btn"
                      disabled={!app}
                      onClick={() => {
                        void app?.sendMessage({
                          role: "user",
                          content: [
                            {
                              type: "text",
                              text: `Review order ${row.orderId} for ${row.customerName} (${formatPkr(row.totalAmount)}, status: ${row.status}).`,
                            },
                          ],
                        });
                      }}
                    >
                      Inspect
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <footer className="sr-footer">
        <span>{payload?.summary ?? ""}</span>
        <div className="sr-controls">
          {statusFilter ? (
            <button
              type="button"
              className="sr-btn"
              disabled={loading || !app}
              onClick={() => {
                setStatusFilter("");
                void fetchOrders({ status: "" });
              }}
            >
              Reset filter
            </button>
          ) : null}
          {payload?.nextCursor ? (
            <button
              type="button"
              className="sr-btn sr-btn-primary"
              disabled={loading || !app}
              onClick={() => void fetchOrders({ status: statusFilter, cursor: payload.nextCursor ?? undefined })}
            >
              {loading ? "Loading..." : "Next page →"}
            </button>
          ) : null}
        </div>
      </footer>
    </WidgetShell>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <OrdersTableApp />
  </StrictMode>,
);
