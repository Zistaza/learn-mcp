import { McpServer, ResourceTemplate } from "@modelcontextprotocol/server";
import type { AuthInfo } from "@modelcontextprotocol/server";
import type { JWTPayload } from "jose";
import { z } from "zod";

export type Note = {
  id: string;
  orgId: string;
  userId: string;
  customer: string;
  content: string;
  createdAt: string;
};

export type LiveAuthContext = {
  userId: string;
  orgId: string;
  role: string;
};

const NoteIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[a-zA-Z0-9_-]+$/, "Note ID must contain only letters, numbers, underscores, or hyphens")
  .describe("The exact ID of the note");

export function userNotesPrefix(orgId: string, userId: string): string {
  return `org:${orgId}:user:${userId}:note:`;
}

export function noteKey(orgId: string, userId: string, noteId: string): string {
  return `${userNotesPrefix(orgId, userId)}${noteId}`;
}

export function isAdminRole(role: string): boolean {
  return role
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .some((part) => part === "admin" || part === "owner");
}

/**
 * Resolves the caller's identity from the verified JWT payload (`sub` and `org_id`)
 * and checks their CURRENT role in D1's `member` table on every request.
 * Never reads userId, orgId, or role from tool arguments.
 */
export async function resolveLiveAuthContext(
  env: Env,
  claims: JWTPayload,
): Promise<LiveAuthContext | null> {
  const userId = typeof claims.sub === "string" ? claims.sub.trim() : "";
  const orgId = typeof claims.org_id === "string" ? claims.org_id.trim() : "";

  if (!userId || !orgId) {
    return null;
  }

  const membership = await env.AUTH_DB.prepare(
    "SELECT role FROM member WHERE userId = ? AND organizationId = ? LIMIT 1",
  )
    .bind(userId, orgId)
    .first<{ role: string }>();

  if (!membership?.role) {
    return null;
  }

  return {
    userId,
    orgId,
    role: membership.role,
  };
}

export function extractAuthContextFromAuthInfo(
  authInfo?: AuthInfo,
): LiveAuthContext {
  const ctx = authInfo?.extra?.authCtx as LiveAuthContext | undefined;
  if (!ctx?.userId || !ctx?.orgId || !ctx?.role) {
    throw new Error("Missing verified authentication context");
  }
  return ctx;
}

export function createNotesMcpServer(
  env: Env,
  authCtx: LiveAuthContext,
  onResourcesChanged?: () => void,
): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-04",
    version: "1.0.0",
  });

  const prefix = userNotesPrefix(authCtx.orgId, authCtx.userId);

  server.registerTool(
    "list_notes",
    {
      title: "List customer notes",
      description:
        "List all notes saved by the signed-in user in their current Stockroom company. Use this when the user asks what notes are saved or wants an overview of their customer notes.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true },
    },
    async () => {
      try {
        const result = await env.NOTES.list({ prefix });
        const notes: Note[] = [];

        for (const key of result.keys) {
          const value = await env.NOTES.get<Note>(key.name, "json");
          if (
            value &&
            value.orgId === authCtx.orgId &&
            value.userId === authCtx.userId
          ) {
            notes.push(value);
          }
        }

        return {
          content: [
            {
              type: "text",
              text: `Found ${notes.length} saved note(s) for your account.`,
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

  server.registerTool(
    "get_note",
    {
      title: "Get a customer note",
      description:
        "Retrieve one saved customer note belonging to the signed-in user using its exact note ID.",
      inputSchema: z.object({
        id: NoteIdSchema,
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ id }) => {
      try {
        const note = await env.NOTES.get<Note>(
          noteKey(authCtx.orgId, authCtx.userId, id),
          "json",
        );

        if (
          !note ||
          note.orgId !== authCtx.orgId ||
          note.userId !== authCtx.userId
        ) {
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: `Note not found. Use list_notes to see your valid IDs. Requested ID: "${id}".`,
              },
            ],
          };
        }

        return {
          content: [
            { type: "text", text: `Retrieved note for ${note.customer}.` },
          ],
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

  server.registerTool(
    "create_note",
    {
      title: "Create a customer note",
      description:
        "Save a new note about a Stockroom customer for the signed-in user inside their current company. Do not use for retrieving or deleting notes.",
      inputSchema: z.object({
        customer: z.string().trim().min(1).max(100).describe("Customer's name"),
        content: z
          .string()
          .trim()
          .min(1)
          .max(2000)
          .describe("The note text to save"),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async ({ customer, content }) => {
      try {
        const note: Note = {
          id: crypto.randomUUID(),
          orgId: authCtx.orgId,
          userId: authCtx.userId,
          customer,
          content,
          createdAt: new Date().toISOString(),
        };

        await env.NOTES.put(
          noteKey(authCtx.orgId, authCtx.userId, note.id),
          JSON.stringify(note),
        );
        onResourcesChanged?.();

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

  server.registerTool(
    "delete_note",
    {
      title: "Delete a customer note",
      description:
        "Permanently delete one saved customer note owned by the signed-in user using its exact note ID. Confirm the exact note ID before deletion.",
      inputSchema: z.object({
        id: NoteIdSchema,
      }),
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    async ({ id }) => {
      try {
        const key = noteKey(authCtx.orgId, authCtx.userId, id);
        const existing = await env.NOTES.get<Note>(key, "json");

        if (
          !existing ||
          existing.orgId !== authCtx.orgId ||
          existing.userId !== authCtx.userId
        ) {
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: `Note not found. Use list_notes to see your valid IDs. Nothing was deleted. Requested ID: "${id}".`,
              },
            ],
          };
        }

        await env.NOTES.delete(key);
        onResourcesChanged?.();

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

  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "List all members and their roles in your current Stockroom company. Restricted to company admins.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true },
    },
    async () => {
      if (!isAdminRole(authCtx.role)) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Forbidden (403): Only company admins can list company members. Your current role is "${authCtx.role}".`,
            },
          ],
          structuredContent: {
            error: "forbidden",
            status: 403,
            role: authCtx.role,
          },
        };
      }

      try {
        const { results } = await env.AUTH_DB.prepare(
          `SELECT m.userId, u.name, u.email, m.role, m.createdAt
           FROM member m
           JOIN user u ON u.id = m.userId
           WHERE m.organizationId = ?
           ORDER BY m.createdAt ASC`,
        )
          .bind(authCtx.orgId)
          .all<{
            userId: string;
            name: string;
            email: string;
            role: string;
            createdAt: string;
          }>();

        const members = results ?? [];
        return {
          content: [
            {
              type: "text",
              text: `Found ${members.length} member(s) in your company.`,
            },
          ],
          structuredContent: {
            organizationId: authCtx.orgId,
            members,
            count: members.length,
          },
        };
      } catch {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Could not load company members due to a temporary database error. Please try again.",
            },
          ],
        };
      }
    },
  );

  server.registerResource(
    "customer-note",
    new ResourceTemplate("note://{id}", {
      list: async () => {
        const result = await env.NOTES.list({ prefix });
        const resources = [];

        for (const key of result.keys) {
          const note = await env.NOTES.get<Note>(key.name, "json");
          if (
            note &&
            note.orgId === authCtx.orgId &&
            note.userId === authCtx.userId
          ) {
            resources.push({
              uri: `note://${note.id}`,
              name: `Note for ${note.customer}`,
              description: `Saved customer note for ${note.customer}`,
              mimeType: "text/plain",
            });
          }
        }

        return { resources };
      },
    }),
    {
      title: "Stockroom customer note",
      description: "Read a saved customer note using its exact note ID.",
      mimeType: "text/plain",
    },
    async (uri, variables) => {
      const parsedId = NoteIdSchema.safeParse(String(variables.id));
      if (!parsedId.success) {
        throw new Error("Note not found");
      }

      const note = await env.NOTES.get<Note>(
        noteKey(authCtx.orgId, authCtx.userId, parsedId.data),
        "json",
      );

      if (
        !note ||
        note.orgId !== authCtx.orgId ||
        note.userId !== authCtx.userId
      ) {
        throw new Error(`Note not found: ${parsedId.data}`);
      }

      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "text/plain",
            text: `Customer: ${note.customer}\nCreated: ${note.createdAt}\n\n${note.content}`,
          },
        ],
      };
    },
  );

  server.registerPrompt(
    "summarize_notes",
    {
      title: "Summarize customer notes",
      description:
        "Create a clear summary of your saved Stockroom customer notes, optionally focused on a specific tag.",
      argsSchema: {
        tag: z
          .string()
          .optional()
          .describe("Optional tag or topic to focus the summary on"),
      },
    },
    ({ tag }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: tag
              ? `Summarize my saved Stockroom customer notes, focusing on notes related to "${tag}". First discover available notes using the note resources or list_notes tool. Read relevant notes before summarizing. If no matching notes are found, say so clearly. Do not invent information.`
              : "Summarize my saved Stockroom customer notes. First discover available notes using the note resources or list_notes tool. Read the relevant notes before summarizing. Organize the summary clearly and do not invent information.",
          },
        },
      ],
    }),
  );

  return server;
}
