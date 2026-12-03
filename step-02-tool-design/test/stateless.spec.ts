
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

async function callTool(
  name: string,
  args: Record<string, unknown> = {},
): Promise<string> {
  const response = await exports.default.fetch(
    new Request("http://example.com/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    }),
  );

  return response.text();
}

describe("Stockroom notes tools", () => {
  it("creates, lists, retrieves, and deletes a note", async () => {
    const customer = "Test Customer";
    const content = "Asked about the summer collection.";

    // Create a note.
    const createReply = await callTool("create_note", {
      customer,
      content,
    });

    expect(createReply).toContain("Saved a note");
    expect(createReply).toContain(customer);

    // Extract the ID from the structured note returned by create_note.
    const idMatch = createReply.match(
      /"structuredContent":\{"note":\{"id":"([^"]+)"/,
    );

    expect(idMatch).not.toBeNull();
    const id = idMatch![1];

    // List notes. KV listing may be eventually consistent,
    // so do not require the newly created ID to appear immediately.
    const listReply = await callTool("list_notes");

    expect(listReply).toContain("Found");
    expect(listReply).toContain("saved note(s)");

    // Retrieve the newly created note directly by its ID.
    const getReply = await callTool("get_note", { id });

    expect(getReply).toContain(customer);
    expect(getReply).toContain(content);

    // Delete the note.
    const deleteReply = await callTool("delete_note", { id });

    expect(deleteReply).toContain("Deleted note");

    // Confirm that the note no longer exists.
    const missingReply = await callTool("get_note", { id });

    expect(missingReply).toContain("Note not found");
    expect(missingReply).toContain("Use list_notes to see valid IDs");

    // Confirm that deleting a missing note gives helpful guidance.
    const missingDeleteReply = await callTool("delete_note", { id });

    expect(missingDeleteReply).toContain("Note not found");
    expect(missingDeleteReply).toContain("Nothing was deleted");
  }, 20000);
});
