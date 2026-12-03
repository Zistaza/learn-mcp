# Step 02: Designing Good Tools

## Worker URL

**Live MCP endpoint:**

https://learn-mcp-step-02.zist.workers.dev/mcp

**Worker name:** `learn-mcp-step-02`

**Deployment version:** `0fc38059-0af8-407e-a28c-c3a09515cd32`

## Progress

- [x] Copied Step 01 source and configuration files into Step 02.
- [x] Renamed the Worker to `learn-mcp-step-02`.
- [x] Updated the package name to `learn-mcp-step-02`.
- [x] Installed dependencies.
- [x] Created the Cloudflare KV namespace binding named `NOTES`.
- [x] Configured remote KV access for development.
- [x] Implemented four customer-note tools.
- [x] Added structured outputs and helpful text summaries.
- [x] Added safety annotations to read and destructive tools.
- [x] Added recoverable error handling.
- [x] Created a badly designed tool example.
- [x] Documented the comparison between bad and good tool design.
- [x] TypeScript typecheck passed.
- [x] Automated tests passed.
- [x] Tested all four tools using MCP Inspector locally.
- [x] Deployed the Worker to Cloudflare.
- [x] Verified the deployed MCP endpoint.
- [x] Verified the deployed tools list.
- [x] Verified deployed `list_notes` using CMD and MCP Inspector.
- [x] Added explicit non-destructive annotations to `create_note`.
- [x] Verified all four deployed tools and their safety annotations using MCP Inspector.

## Implementation

The Step 02 MCP server manages customer notes for the Stockroom account using Cloudflare Workers KV.

Four separate tools were implemented:

### 1. list_notes

Lists all saved customer notes.

- Uses Cloudflare KV to retrieve notes.
- Returns structured content containing the notes and count.
- Uses the `readOnlyHint` annotation.

### 2. get_note

Retrieves one customer note using its exact ID.

- Validates the note ID using Zod.
- Returns the requested note as structured content.
- Returns a helpful recoverable error if the note does not exist.
- Uses the `readOnlyHint` annotation.

### 3. create_note

Creates and saves a new customer note.

- Validates the customer name and note content using Zod.
- Generates a unique ID.
- Records the creation timestamp.
- Saves the note in Cloudflare KV.
- Returns the created note as structured content.
- Uses `readOnlyHint: false` and `destructiveHint: false` to explicitly identify this as a non-read-only but non-destructive operation.

### 4. delete_note

Deletes one customer note using its exact ID.

- Checks whether the note exists before deletion.
- Returns a helpful error if the note is missing.
- Uses the `destructiveHint` annotation.

### Request Handling

The MCP handler is created inside the `fetch` function so it can use the current request's Worker environment, including the `NOTES` KV binding. The handler creates a fresh MCP server for each request, keeping request-specific server state isolated.

## Testing Results

### TypeScript and automated tests

- `npm run typecheck` — Passed.
- `npm test` — Passed.
- Automated test verified creating, listing, retrieving, and deleting a note.
- Missing-note error handling was also tested.
- The automated test used the remote Cloudflare KV namespace because `wrangler.jsonc` has `remote: true`.
- The test created and deleted a synthetic test note in the live KV namespace. Existing notes were preserved.
- Test data was synthetic and did not contain real customer information.

### MCP Inspector local testing

- `tools/list` — Passed.
- `create_note` — Passed.
- `get_note` — Passed.
- `list_notes` — Passed.
- `delete_note` — Passed.
- Missing-note error handling — Passed.

### Cloudflare deployment testing

The Worker was successfully deployed.

- The latest deployment version was `0fc38059-0af8-407e-a28c-c3a09515cd32`.
- MCP Inspector confirmed that `create_note` has `readOnlyHint: false` and `destructiveHint: false`.
- MCP initialization returned HTTP 200 OK.
- `tools/list` returned all four tools.
- Tool schemas and safety annotations were verified.
- Direct `list_notes` request returned HTTP 200 OK.
- MCP Inspector successfully retrieved three saved test notes.

An intermittent `fetch failed` occurred during one Inspector request. Direct endpoint testing and a subsequent Inspector retry succeeded.

### Claude Integration Testing

Connected the deployed Step 02 MCP server to Claude using a custom connector with no authentication.

Successfully tested all four tools:

- `create_note`: Created a test note for customer "Test Co" with the content "Wants a price list on Friday".
- `list_notes`: Returned a count of four saved notes, including the newly created test note.
- `delete_note`: Deleted only the test note using its exact ID.
- `get_note`: Returned "Note not found" when the deleted note ID was checked again, confirming that deletion was successful.

**Test note ID:** `23919119-966e-40a2-9d84-3f6ac8b006d6`

The three pre-existing notes were preserved and were not modified or deleted.

Screenshot: `claude.png`

All four Claude tool tests passed. The `list_notes` response displayed the total count but did not display individual note contents or IDs in Claude's summary.

### ChatGPT Integration Testing

Connected the deployed Step 02 MCP server to ChatGPT using a custom app with no authentication.

Successfully tested all four tools:

- `list_notes`: Retrieved three existing customer notes.
- `create_note`: Created a test note for Hackathon Test Customer and returned its generated ID.
- `get_note`: Retrieved the complete test note using its exact ID.
- `delete_note`: Deleted only the test note using its exact ID.
- Missing-note verification: Confirmed that the deleted note could no longer be retrieved.

All ChatGPT tests passed. The three pre-existing test notes were preserved and were not modified or deleted.

Screenshot: `chatgpt.png`

## Bad-versus-Good Tool Design Comparison

### Bad Design

The example in `design-examples/bad-tool.ts` uses one vague tool named `do_stuff` to handle multiple customer-note actions.

Problems with this design:

- The tool name does not clearly explain its purpose.
- The description is vague and does not guide the AI on when to use it.
- One tool combines create, retrieve, and delete actions.
- Inputs are optional and are not validated with a clear Zod schema.
- It does not return structured output.
- It does not provide meaningful error handling.
- It has no safety annotations for read or destructive operations.

### Good Design

The Step 02 implementation uses four separate tools:

- `list_notes`: Lists saved customer notes.
- `get_note`: Retrieves one note using its exact ID.
- `create_note`: Creates a note with validated customer and content fields.
- `delete_note`: Deletes one note using its exact ID.

Advantages of the good design:

- Each tool has a clear, specific name and description.
- Each tool has an appropriate input schema using Zod.
- Read operations use `readOnlyHint`.
- The delete operation uses `destructiveHint`.
- Successful operations return structured content and short text summaries.
- Errors explain the problem and suggest a useful next step.

### Conclusion

Good MCP tool design makes tools easier for AI models to understand, select, and use correctly. Specific names, clear descriptions, validated inputs, structured outputs, and helpful errors make tools more reliable and safer.

## Known Limits

- `list_notes` currently retrieves only one page of Cloudflare KV keys. KV returns up to 1,000 keys per listing request, and the current implementation does not paginate through additional pages.
- Notes are retrieved individually in a loop, which may become slow when the number of saved notes increases.
- Cloudflare KV is eventually consistent, so changes may take up to approximately one minute to become visible everywhere.
- The current implementation is designed for this learning exercise and is not optimized for very large customer-note collections.

## Reflection

I learned how to design clear and specific MCP tools using names, descriptions, and Zod schemas.

I learned how to use Cloudflare KV, structured outputs, safety annotations, and recoverable errors.

I also learned how to test and deploy an MCP server using MCP Inspector and Cloudflare Workers.