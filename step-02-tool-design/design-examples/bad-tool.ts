
import { McpServer } from "@modelcontextprotocol/server";

export function registerBadTool(server: McpServer) {
  server.registerTool(
    "do_stuff",
    {
      title: "Do stuff",
      description:
        "Does things with customer notes. Use this for anything related to notes.",
      inputSchema: {},
    },
    async (args) => {
      const { action, id, customer, content } = args as {
        action?: string;
        id?: string;
        customer?: string;
        content?: string;
      };

      if (action === "create") {
        const note = {
          id: id || crypto.randomUUID(),
          customer: customer || "Unknown",
          content: content || "",
          createdAt: new Date().toISOString(),
        };

        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(note),
            },
          ],
        };
      }

      if (action === "get") {
        return {
          content: [
            {
              type: "text" as const,
              text: `Getting note ${id || "something"}.`,
            },
          ],
        };
      }

      if (action === "delete") {
        return {
          content: [
            {
              type: "text" as const,
              text: `Deleting note ${id || "something"}.`,
            },
          ],
        };
      }

      return {
        content: [
          {
            type: "text" as const,
            text: "Done.",
          },
        ],
      };
    },
  );
}
