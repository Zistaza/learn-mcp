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

interface SalesSummaryRow {
  group: string;
  orderCount: number;
  totalRevenue: string;
  unitsSold: number;
}

interface SalesSummaryPayload {
  orgId: string;
  groupBy: "month" | "product" | "customer";
  rows: SalesSummaryRow[];
  summary: string;
  truncated?: boolean;
  omittedCount?: number;
}

const GROUPS: Array<{ key: "month" | "product" | "customer"; label: string }> = [
  { key: "month", label: "By Month" },
  { key: "product", label: "By Product" },
  { key: "customer", label: "By Customer" },
];

function SalesChartApp() {
  const [payload, setPayload] = useState<SalesSummaryPayload | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [hostContext, setHostContext] = useState<McpUiHostContext | undefined>();
  const [selectedGroup, setSelectedGroup] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<"chart" | "table">("chart");
  const [loading, setLoading] = useState<boolean>(false);
  const [baseArgs, setBaseArgs] = useState<Record<string, unknown>>({});

  const { app, error } = useApp({
    appInfo: { name: "StockroomSalesChart", version: "1.0.0" },
    capabilities: {},
    onAppCreated: (createdApp) => {
      createdApp.ontoolinput = (input) => {
        setBaseArgs((input.arguments ?? {}) as Record<string, unknown>);
      };

      createdApp.ontoolresult = (result) => {
        const parsed = parseToolResultPayload<SalesSummaryPayload>(result);
        if (parsed.ok) {
          setPayload(parsed.data);
          setSelectedGroup(null);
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

  const stats = useMemo(() => {
    const rows = payload?.rows ?? [];
    let maxRev = 0;
    let totalRev = 0;
    let totalUnits = 0;
    for (const row of rows) {
      const rev = Number.parseFloat(row.totalRevenue);
      if (Number.isFinite(rev)) {
        maxRev = Math.max(maxRev, rev);
        totalRev += rev;
      }
      totalUnits += row.unitsSold;
    }
    return { maxRev: maxRev || 1, totalRev, totalUnits };
  }, [payload]);

  async function switchGrouping(nextGroup: "month" | "product" | "customer") {
    if (!app) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const result = await app.callServerTool({
        name: "get_sales_summary",
        arguments: {
          ...baseArgs,
          groupBy: nextGroup,
        },
      });
      const parsed = parseToolResultPayload<SalesSummaryPayload>(
        result as Parameters<typeof parseToolResultPayload>[0],
      );
      if (parsed.ok) {
        setPayload(parsed.data);
        setSelectedGroup(null);
      } else {
        setErrorMsg(parsed.error);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to load summary.");
    } finally {
      setLoading(false);
    }
  }

  function handleSelectBar(row: SalesSummaryRow) {
    setSelectedGroup(row.group);
    void app?.updateModelContext({
      content: [
        {
          type: "text",
          text: `User focused sales bar "${row.group}" (${formatPkr(row.totalRevenue)}, ${row.orderCount} orders, ${row.unitsSold} units) in ${payload?.groupBy ?? "summary"} view.`,
        },
      ],
    });
  }

  const activeError = error?.message ?? errorMsg;

  return (
    <WidgetShell
      app={app}
      hostContext={hostContext}
      title="Sales Revenue Breakdown"
      subtitle={
        payload
          ? `Tenant: ${payload.orgId} · Total: ${formatPkr(stats.totalRev)} (${stats.totalUnits} units)`
          : "Waiting for sales summary..."
      }
      actions={
        <>
          {GROUPS.map((g) => (
            <button
              key={g.key}
              type="button"
              className={`sr-btn ${payload?.groupBy === g.key ? "sr-btn-primary" : ""}`}
              disabled={loading || !app}
              onClick={() => void switchGrouping(g.key)}
            >
              {g.label}
            </button>
          ))}
          <button
            type="button"
            className="sr-btn"
            onClick={() => setViewMode((v) => (v === "chart" ? "table" : "chart"))}
          >
            {viewMode === "chart" ? "Table view" : "Chart view"}
          </button>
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
          Showing top groups within payload budget ({payload.omittedCount ?? 0} omitted).
        </div>
      ) : null}

      {!payload ? (
        <div className="sr-card">Loading chart data...</div>
      ) : payload.rows.length === 0 ? (
        <div className="sr-card">No delivered or active sales found for those filters.</div>
      ) : viewMode === "chart" ? (
        <div className="sr-bar-list" role="list" aria-label="Sales revenue bars">
          {payload.rows.map((row) => {
            const rev = Number.parseFloat(row.totalRevenue);
            const pct = Math.max(2, Math.round(((Number.isFinite(rev) ? rev : 0) / stats.maxRev) * 100));
            const isSelected = selectedGroup === row.group;
            return (
              <button
                key={row.group}
                type="button"
                className="sr-bar-row"
                aria-pressed={isSelected}
                onClick={() => handleSelectBar(row)}
              >
                <div className="sr-bar-meta">
                  <strong>{row.group}</strong>
                  <span>
                    {formatPkr(row.totalRevenue)} · {row.orderCount} orders · {row.unitsSold} units
                  </span>
                </div>
                <div className="sr-bar-track" aria-hidden="true">
                  <div className="sr-bar-fill" style={{ width: `${pct}%` }} />
                </div>
              </button>
            );
          })}
        </div>
      ) : (
        <div className="sr-table-wrap">
          <table className="sr-table">
            <thead>
              <tr>
                <th scope="col">Group</th>
                <th scope="col" className="sr-num">Orders</th>
                <th scope="col" className="sr-num">Units</th>
                <th scope="col" className="sr-num">Revenue</th>
              </tr>
            </thead>
            <tbody>
              {payload.rows.map((row) => (
                <tr key={row.group}>
                  <td>{row.group}</td>
                  <td className="sr-num">{row.orderCount}</td>
                  <td className="sr-num">{row.unitsSold}</td>
                  <td className="sr-num">{formatPkr(row.totalRevenue)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <footer className="sr-footer">
        <span>{payload?.summary ?? ""}</span>
        {selectedGroup ? (
          <button
            type="button"
            className="sr-btn sr-btn-primary"
            disabled={!app}
            onClick={() => {
              void app?.sendMessage({
                role: "user",
                content: [
                  {
                    type: "text",
                    text: `Give me insights and recent orders for ${payload?.groupBy ?? "sales group"} "${selectedGroup}".`,
                  },
                ],
              });
            }}
          >
            Ask AI about “{selectedGroup}”
          </button>
        ) : null}
      </footer>
    </WidgetShell>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <SalesChartApp />
  </StrictMode>,
);
