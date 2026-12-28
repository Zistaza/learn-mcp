import type { ReactNode } from "react";
import type { McpUiHostContext } from "@modelcontextprotocol/ext-apps";
import { useDocumentTheme, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import type { App } from "@modelcontextprotocol/ext-apps";

export function parseToolResultPayload<T>(result: {
  isError?: boolean;
  structuredContent?: unknown;
  content?: Array<{ type: string; text?: string }>;
}): { ok: true; data: T } | { ok: false; error: string } {
  if (result.structuredContent && typeof result.structuredContent === "object") {
    const candidate = result.structuredContent as Record<string, unknown>;
    if (result.isError) {
      const msg =
        typeof candidate.message === "string"
          ? candidate.message
          : "Tool returned an error.";
      return { ok: false, error: msg };
    }
    return { ok: true, data: candidate as T };
  }

  const textPart = result.content?.find((item) => item.type === "text" && item.text);
  if (!textPart?.text) {
    return { ok: false, error: "Empty tool result received." };
  }

  try {
    const parsed = JSON.parse(textPart.text) as Record<string, unknown>;
    if (result.isError) {
      const msg =
        typeof parsed.message === "string"
          ? parsed.message
          : textPart.text;
      return { ok: false, error: msg };
    }
    return { ok: true, data: parsed as T };
  } catch {
    return {
      ok: false,
      error: result.isError ? textPart.text : "Tool returned non-JSON content.",
    };
  }
}

export function formatPkr(amount: string | number): string {
  const num = typeof amount === "number" ? amount : Number.parseFloat(amount);
  if (!Number.isFinite(num)) return `PKR ${amount}`;
  return `PKR ${num.toLocaleString("en-PK", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  })}`;
}

export function WidgetShell({
  app,
  hostContext,
  title,
  subtitle,
  actions,
  children,
}: {
  app: App | null;
  hostContext?: McpUiHostContext;
  title: string;
  subtitle?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  useHostStyles(app, hostContext ?? app?.getHostContext());
  const theme = useDocumentTheme();

  const insets = hostContext?.safeAreaInsets;
  const paddingStyle = insets
    ? {
        paddingTop: Math.max(14, insets.top),
        paddingRight: Math.max(14, insets.right),
        paddingBottom: Math.max(14, insets.bottom),
        paddingLeft: Math.max(14, insets.left),
      }
    : undefined;

  return (
    <main
      className="sr-shell"
      data-theme={theme}
      style={paddingStyle}
      aria-label={title}
    >
      <header className="sr-header">
        <div>
          <h1 className="sr-title">{title}</h1>
          {subtitle ? <p className="sr-subtitle">{subtitle}</p> : null}
        </div>
        {actions ? <div className="sr-controls">{actions}</div> : null}
      </header>
      {children}
    </main>
  );
}
