
# Step 03: Resources and Prompts — The Other Two MCP Primitives

## Worker URL

**Live MCP endpoint:**

https://learn-mcp-step-03.zist.workers.dev/mcp

**Worker name:** `learn-mcp-step-03`

**Deployment version:** `2ad8721f-2b36-4bd4-ae05-068f80a6b486`

## Progress

- [x] Copied Step 02 source and configuration files into Step 03.
- [x] Renamed the Worker to `learn-mcp-step-03`.
- [x] Updated the package name to `learn-mcp-step-03`.
- [x] Installed dependencies.
- [x] Created a separate Cloudflare KV namespace for Step 03.
- [x] Configured the `NOTES` binding for remote KV access.
- [x] Preserved the four customer-note tools from Step 02.
- [x] Published notes as resources using the `note://{id}` resource template.
- [x] Implemented resource listing and reading.
- [x] Added resource-list-changed notifications after note creation and deletion.
- [x] Added the `summarize_notes` prompt with an optional `tag` argument.
- [x] Verified `resources/list` and `resources/read` locally using CMD.
- [x] Verified the resource-list-changed notification after creating a note.
- [x] Verified `prompts/list`.
- [x] Verified `prompts/get` without a tag and with a tag.
- [x] TypeScript typecheck passed.
- [x] Automated tests passed.
- [x] Deploy the Worker and verify its live `/mcp` endpoint.
- [x] Test Claude integration and document its resource and prompt limitations.
- [x] Test ChatGPT integration and document its resource and prompt limitations.
- [x] Deployed the Worker and verified its live `/mcp` endpoint.
- [x] Captured the required screenshots.
- [x] Completed the personal reflection.
- [ ] Tag the completed step and push it to the fork.

## Implementation

Step 03 extends the Stockroom customer-notes MCP server. The same customer-note data is now available through three MCP primitives: tools, resources, and prompts.

### 1. Existing tools

The four tools from Step 02 remain available:

- `list_notes`: Lists saved customer notes.
- `get_note`: Retrieves a note using its exact ID.
- `create_note`: Creates and saves a customer note.
- `delete_note`: Deletes a note using its exact ID.

These remain tools because they let the model request information or perform actions through tool calls.

### 2. Customer notes as resources

Each saved customer note is published as an MCP resource using the URI pattern:

`note://{id}`

The resource template allows the server to expose multiple notes using their individual IDs.

- `resources/list` discovers the available note resources.
- `resources/read` retrieves the contents of a specific note.
- Each resource includes the customer name, creation timestamp, and note content.
- Resources are read-only, allowing the host application or user to choose which note to attach to the conversation.

The resource listing uses Cloudflare KV to discover saved notes and retrieve their contents.

### 3. Resource-list-changed notifications

The server sends a resource-list-changed notification after a note is successfully created or deleted.

The implementation uses:

`handler?.notify.resourcesChanged()`

The MCP handler is kept outside the Worker's `fetch` function so that the same handler and its notification mechanism can be reused across requests handled by the same Worker isolate.

The notification reaches clients that have an open `subscriptions/listen` stream on that same handler and have subscribed to resource-list changes. It is not a permanent notification history or a guaranteed broadcast across separate Worker isolates.

For local testing, two CMD requests were used:

- One opened a `subscriptions/listen` stream and subscribed to `resourcesListChanged`.
- The other created a customer note.

The subscription first acknowledged the request and then received:

`notifications/resources/list_changed`

This confirmed that the create-note notification worked locally. The delete notification is implemented in the corresponding delete operation but has not been independently tested with a live subscription.

### 4. summarize_notes prompt

The server provides one reusable MCP prompt:

`summarize_notes`

It accepts an optional string argument:

`tag`

Without a tag, the prompt asks the model to summarize the saved customer notes.

With a tag, it asks the model to focus on notes related to that tag. It also instructs the model to report clearly when no matching notes are found and not to invent information.

The prompt guides the model to discover notes through resources or the `list_notes` tool and read relevant notes before summarizing.

## Which MCP Primitive and Why?

| Feature | Primitive | Reason |
|---|---|---|
| `list_notes` | Tool | The model can request a list of notes. |
| `get_note` | Tool | The model can retrieve a specific note by ID. |
| `create_note` | Tool | Creating a note changes stored data. |
| `delete_note` | Tool | Deleting a note changes stored data. |
| `note://{id}` | Resource | The user or host application can choose read-only note content to attach. |
| `summarize_notes` | Prompt | It provides a reusable message template that a user can choose to start a task. |

The three primitives have different control models:

- **Tools:** The model decides when to call them.
- **Resources:** The application or user decides which data to read or attach.
- **Prompts:** The user chooses a prepared message template.

Keeping these roles separate gives the application more predictable control over how information and instructions enter a conversation.

## Why MCP Prompts Are Rarely Used Today

MCP prompts are still part of the specification and are not deprecated, but they have seen relatively limited use.

A prompt is a message template that a person explicitly chooses, often from a prompt menu. It is useful for a repeated request, but the user must select it to start the task.

Skills served over MCP provide a more flexible way to share reusable procedures.

A skill can contain instructions and supporting knowledge that the model loads when relevant, rather than requiring the user to select a particular prompt every time.

In the later Step 10 work, skills are served as MCP resources using `skill://` URIs and can be read through `resources/read`.

The distinction is:

- **Prompt:** The user selects a prepared message to start a task.
- **Skill:** The model can load reusable instructions when it needs them to perform a task.

This makes skills better suited to reusable procedures that should be available across different tasks and clients.

## Testing Results

### TypeScript and automated tests

- `npm run typecheck` — Passed.
- `npm test` — Passed.
- One test file passed, with one test.
- The automated test verified creating, listing, retrieving, and deleting a customer note.
- Tests used the remote Cloudflare KV namespace because `wrangler.jsonc` has `remote: true`.

The test output included a Node.js `punycode` deprecation warning and a notice that `@cloudflare/vitest-pool-workers` has been renamed to `@cloudflare/vitest-plugin`. These warnings did not cause the test to fail.

### Local resource testing using CMD

- `resources/list` — Passed.
- `resources/read` — Passed.
- A saved note was successfully retrieved with its customer name, timestamp, and content.

### Resource notification testing

- `subscriptions/listen` — Passed.
- Subscription acknowledgement — Passed.
- Resource-list-changed notification after note creation — Passed.

### Local prompt testing using CMD

- `prompts/list` — Passed.
- `prompts/get` without a tag — Passed.
- `prompts/get` with the tag `follow-up` — Passed.
- The returned prompt included the supplied tag and the relevant instructions.

### Cloudflare deployment and client integration

- Worker deployed successfully as `learn-mcp-step-03`.
- Live MCP endpoint: `https://learn-mcp-step-03.zist.workers.dev/mcp`
- Live `tools/list` — Passed; all four tools were returned.
- Live `resources/list` — Passed.
- Live `resources/read` — Passed.
- Live `prompts/list` — Passed.
- Live `prompts/get` without a tag and with the tag `follow-up` — Passed.

#### Claude integration

- Connected successfully using `Stockroom Step 03`.
- `list_notes` — Passed.
- Claude reported two saved notes.
- Resource discovery and reading were not exposed through the connected interface.
- Prompt discovery and execution were not exposed through the connected interface.

#### ChatGPT integration

- Connected successfully using `Stockroom Step 03`.
- `list_notes` — Passed; both saved notes were returned with their IDs and contents.
- Resource discovery and reading were not exposed through the connected interface.
- Prompt discovery and execution were not exposed through the connected interface.

Both clients exposed the four tools but did not provide access to MCP resource or prompt operations through their current connector interfaces. This is a client integration limitation, not evidence that the server implementation is missing these primitives.

No notes were created, edited, or deleted during the Claude or ChatGPT integration checks.

## Known Limits

- The resource-list notification is tied to the active handler and its open subscription stream. It is not a distributed notification system across all Worker isolates.
- The resource listing retrieves notes individually from KV, which may become slower as the number of notes increases.
- Cloudflare KV is eventually consistent, so changes may take time to become visible everywhere.
- The implementation is designed for this learning exercise rather than a large-scale customer-note system.
- Client support and presentation of MCP resources and prompts can vary.

## Reflection

I learned: MCP provides three different primitives. Tools allow the model to perform actions, resources provide read-only data that the application can attach to a conversation, and prompts provide reusable message templates that users can select.

What was hard and how I got past it: The hardest part was implementing and testing MCP resource notifications and understanding how the Worker handler manages subscriptions. I inspected the SDK behavior, tested the requests locally using CMD, and resolved the issues step by step. I also learned that Claude and ChatGPT may not expose every MCP primitive through their connector interfaces, even when the server supports them.

What I will learn next on my own: I will explore how MCP clients discover and use resources and prompts, how resource subscriptions work across different connections, and how MCP skills can provide reusable instructions to AI models.
