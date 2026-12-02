import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// Sends one tools/call request to the Worker's /mcp endpoint.
async function callGreet(name: string): Promise<string> {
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
        params: { name: "greet", arguments: { name } },
      }),
    }),
  );
  // The reply may be plain JSON or a server-sent event ("data: {...}").
  return await response.text();
}

describe("stateless server", () => {
  it("answers 20 concurrent greet calls, each with its own name", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `Person${i}`);
    const replies = await Promise.all(names.map(callGreet));

    replies.forEach((reply, i) => {
      expect(reply).toContain(`Hello, Person${i}!`);
      // No reply may contain another request's name.
      const others = names.filter((_, j) => j !== i);
      for (const other of others) {
        expect(reply).not.toContain(`Hello, ${other}!`);
      }
    });
  });
});