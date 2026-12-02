import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

// The handler calls this factory on EVERY request, so each request gets its own
// fresh server. Nothing about a request is kept between calls.
function createServer() {
  const server = new McpServer({ name: "learn-mcp-step-01", version: "1.0.0" });

  server.registerTool(
    "greet",
    {
      title: "Greet someone",
      description:
        "Return a friendly greeting for a person. Use this when the user asks to greet or welcome someone by name.",
      inputSchema: z.object({
        name: z.string().min(1).max(100).describe("The person's name"),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ name }) => {
      const greeting = `Hello, ${name}! Welcome to Stockroom.`;
      return {
        content: [{ type: "text", text: greeting }],
        structuredContent: { greeting },
      };
    },
  );

  server.registerTool(
    "get_time",
    {
      title: "Get the current time",
      description:
        "Return the current date and time. Optionally pass an IANA timezone such as Asia/Karachi. Defaults to UTC.",
      inputSchema: z.object({
        timezone: z
          .string()
          .max(64)
          .optional()
          .describe("IANA timezone name, for example Asia/Karachi. Defaults to UTC."),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ timezone }) => {
      const zone = timezone ?? "UTC";
      try {
        const time = new Intl.DateTimeFormat("en-GB", {
          dateStyle: "full",
          timeStyle: "long",
          timeZone: zone,
        }).format(new Date());
        return {
          content: [{ type: "text", text: `${time} (${zone})` }],
          structuredContent: { timezone: zone, time },
        };
      } catch {
        // A clear, recoverable error the model can act on.
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Unknown timezone "${zone}". Use an IANA name such as Asia/Karachi or America/New_York.`,
            },
          ],
        };
      }
    },
  );

  return server;
}

// Created once, when the Worker starts. It is only the router; the server
// itself is rebuilt per request by createServer.
const handler = createMcpHandler(createServer);

// Do not write `export default handler`: Wrangler would treat a function
// default export as a class. Wrap it in fetch instead.
export default {
  fetch(request, env, ctx) {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler;