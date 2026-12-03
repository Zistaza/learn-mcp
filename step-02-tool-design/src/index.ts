
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

type Note = {
  id: string;
  customer: string;
  content: string;
  createdAt: string;
};

function createServer(env: Env) {
  const server = new McpServer({
    name: "learn-mcp-step-02",
    version: "1.0.0",
  });

  // List all saved customer notes.
  server.registerTool(
    "list_notes",
    {
      title: "List customer notes",
      description:
        "List all notes saved in the Stockroom account notes store. Use this when the user asks what notes are saved or wants an overview of customer notes.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true },
    },
    async () => {
      try {
        const result = await env.NOTES.list();
        const notes: Note[] = [];

        for (const key of result.keys) {
          const value = await env.NOTES.get<Note>(key.name, "json");
          if (value) notes.push(value);
        }

        return {
          content: [
            {
              type: "text",
              text: `Found ${notes.length} saved note(s).`,
            },
          ],
          structuredContent: { notes, count: notes.length },
        };
      } catch {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Could not list notes due to a temporary storage error. Please try again.",
            },
          ],
        };
      }
    },
  );

  // Retrieve one note by its ID.
  server.registerTool(
    "get_note",
    {
      title: "Get a customer note",
      description:
        "Retrieve one saved customer note using its exact note ID. Use this when the user asks to read or inspect a specific note.",
      inputSchema: z.object({
        id: z.string().min(1).max(100).describe("The exact ID of the note"),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ id }) => {
      try {
        const note = await env.NOTES.get<Note>(id, "json");

        if (!note) {
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: `Note not found. Use list_notes to see valid IDs. Requested ID: "${id}".`,
              },
            ],
          };
        }

        return {
          content: [{ type: "text", text: `Retrieved note for ${note.customer}.` }],
          structuredContent: { note },
        };
      } catch {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Could not retrieve the note due to a temporary storage error. Please try again.",
            },
          ],
        };
      }
    },
  );

  // Create and save a new customer note.
  server.registerTool(
    "create_note",
    {
      title: "Create a customer note",
      description:
        "Save a new note about a Stockroom customer. Use this when the user asks to record, remember, or save customer information. Do not use for retrieving or deleting notes.",
      inputSchema: z.object({
        customer: z.string().trim().min(1).max(100).describe("Customer's name"),
        content: z.string().trim().min(1).max(2000).describe("The note text to save"),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async ({ customer, content }) => {
      try {
        const note: Note = {
          id: crypto.randomUUID(),
          customer,
          content,
          createdAt: new Date().toISOString(),
        };

        await env.NOTES.put(note.id, JSON.stringify(note));

        return {
          content: [
            {
              type: "text",
              text: `Saved a note for ${customer}. Note ID: ${note.id}`,
            },
          ],
          structuredContent: { note },
        };
      } catch {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Could not save the note due to a temporary storage error. Please try again.",
            },
          ],
        };
      }
    },
  );

  // Permanently delete one customer note.
  server.registerTool(
    "delete_note",
    {
      title: "Delete a customer note",
      description:
        "Permanently delete one saved customer note using its exact note ID. Use only when the user explicitly asks to delete a note. Confirm the exact note ID before deletion.",
      inputSchema: z.object({
        id: z.string().min(1).max(100).describe("The exact ID of the note to delete"),
      }),
      annotations: { destructiveHint: true },
    },
    async ({ id }) => {
      try {
        const existing = await env.NOTES.get(id);

        if (existing === null) {
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: `Note not found. Use list_notes to see valid IDs. Nothing was deleted. Requested ID: "${id}".`,
              },
            ],
          };
        }

        await env.NOTES.delete(id);

        return {
          content: [{ type: "text", text: `Deleted note "${id}".` }],
          structuredContent: { deleted: true, id },
        };
      } catch {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Could not delete the note due to a temporary storage error. Please verify the note and try again.",
            },
          ],
        };
      }
    },
  );

  return server;
}

export default {
  fetch(request, env, ctx) {
    const handler = createMcpHandler(() => createServer(env));
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
