Live MCP URL: https://learn-mcp-step-04.zist.workers.dev/mcp
Project defence video: <pending>

# Step 04 Notes: Authorization with Better Auth and D1

## Done when

Only signed-in users can call `/mcp`, every user belongs to a company with a role (`member` or `admin`), notes are isolated per company and user in Workers KV (`org:<orgId>:user:<userId>:note:<noteId>`), and `list_company_members` checks live company admin roles in D1.

## Progress

- [x] Copied Step 03 source and configuration into `step-04-auth/` as `learn-mcp-step-04` (`compatibility_date: 2026-12-14`).
- [x] Created Step 04 KV namespace (`NOTES`, ID `acb02108126f4dd790a1a9cf541e84cd`) and D1 database (`learn-mcp-step-04-auth`, ID `ee7eb4f2-c613-4337-a0ad-157daf4ff626`).
- [x] Generated Better Auth D1 migration (`migrations/0001_better_auth.sql`) and applied it locally and remotely (38 commands).
- [x] Configured Better Auth with D1, `jwt()`, `organization()`, `mcp()` (with `resourceSeedScope: "process"` and `customAccessTokenClaims`), and `cimd()` (`metadataProfile: "mcp-2026-07-28"`) plus DCR fallback.
- [x] Added `/login` and `/consent` OAuth UI pages and protected `/mcp` with `requireMcpAuth`.
- [x] Scoped all notes tools (`list_notes`, `get_note`, `create_note`, `delete_note`) and `note://{id}` resources to `org:<orgId>:user:<userId>:note:<noteId>`.
- [x] Added admin-only `list_company_members` tool with live D1 `member` role verification on every request.
- [x] Added Workers-safe `fetchClientMetadataResource` refusing redirects (`301`, `302`, `303`, `307`, `308`) and allowing `304 Not Modified`.
- [x] Passed `npm run typecheck` and all `11/11` Vitest tests (`test/auth.test.ts`).
- [x] Deployed Worker and verified live `/.well-known/oauth-protected-resource/mcp` (`200 OK`) and unauthenticated `/mcp` (`401 Unauthorized` + `WWW-Authenticate`).
- [x] Tested OAuth sign-in, company creation, per-user note isolation, and tool calls in both Claude and ChatGPT.
- [x] Added Claude and ChatGPT screenshots, including additional screenshots at the Step 04 root.
- [ ] Record 5-minute Project Defence video and add link above.
- [x] Write personal 3-line Reflection below in my own words.
- [x] Commit in GitHub Desktop, tag `step-04-done`, push, and update the submission form.

## What was built

- **Better Auth + Cloudflare D1 (`src/auth.ts`, `migrations/0001_better_auth.sql`):**
  - Uses Better Auth's native D1 support (`database: env.AUTH_DB`) for auth data only (users, sessions, organizations, members, JWKS keys, OAuth clients/consents/tokens).
  - Configures `@better-auth/mcp` (`mcp()`) as the single OAuth 2.1 authorization server (without a separate `oauthProvider()`), `jwt()` for asymmetric signing keys and `/api/auth/jwks`, and `organization()` for companies and roles.
  - Creates a personal company (`"<name>'s Company"`) with `admin` role on user sign-up (`databaseHooks.user.create.after`) and binds `activeOrganizationId` on session creation (`databaseHooks.session.create.before`).
  - Sets `resourceSeedScope: "process"` on `mcp()` for per-request Worker instantiation, binds `org_id` into access tokens via `customAccessTokenClaims`, and does **not** freeze roles inside the JWT.
- **Client registration (CIMD primary + DCR fallback):**
  - Uses `@better-auth/cimd` with `metadataProfile: "mcp-2026-07-28"` and a Workers-safe `fetchClientMetadataResource` (`src/cimd-fetch.ts`) that enforces public HTTPS URLs, refuses HTTP redirects (`301`, `302`, `303`, `307`, `308`), and lets `304 Not Modified` pass through for `If-None-Match` cache revalidation.
  - Keeps Dynamic Client Registration (`/api/auth/oauth2/register`) enabled as a backward-compatible fallback for clients that do not use CIMD yet.
  - Confirmed in live testing that both ChatGPT (`https://chatgpt.com/oauth/client.json`) and Claude (`https://claude.ai/oauth/mcp-oauth-client-metadata`) connect using **Client ID Metadata Documents (CIMD)**.
- **Protected `/mcp` & live role checks (`src/index.ts`, `src/server.ts`):**
  - Wraps `/mcp` with `requireMcpAuth` (RFC 9728 `401` + `WWW-Authenticate` discovery challenge, token signature/issuer/audience/expiry validation against `https://<host>/mcp`).
  - Resolves `userId` (`sub`) and `orgId` (`org_id`) strictly from the verified JWT—never from tool arguments—and queries `member` in `AUTH_DB` on every request for the user's current role.
  - Scopes all notes tools (`list_notes`, `get_note`, `create_note`, `delete_note`) and `note://{id}` resources to `org:<orgId>:user:<userId>:note:<noteId>`.
  - Adds admin-only `list_company_members`, returning a recoverable 403 error for non-admins.
- **Sign-in & consent UI (`src/pages.ts`):**
  - Serves `/login` (email/password sign-in and account creation) and `/consent` (company selector + scope approval) for browser OAuth flows in Claude and ChatGPT.

## Enterprise-Managed Authorization vs. SSO (Reference Note)

- **Company SSO (`@better-auth/sso`):** Authenticates staff via their company's OIDC or SAML identity provider through a browser redirect during sign-in; Better Auth still runs user consent and enforces per-company roles locally.
- **Enterprise-Managed Authorization (ID-JAG):** Lets a company's IdP (e.g., Okta) authorize an AI app once for all employees by issuing an ID-JAG assertion that our auth server validates against the IdP's published JWKS, issuer, audience, and expiry, maps to an existing user and company, and exchanges for our own access token without per-user consent screens. Better Auth's `@better-auth/mcp` currently implements core OAuth 2.1 + CIMD + DCR; ID-JAG token exchange is not built out-of-the-box yet.

## How to run, test and deploy

1. Bindings in `wrangler.jsonc`:
   - `NOTES` KV namespace (`acb02108126f4dd790a1a9cf541e84cd`)
   - `AUTH_DB` D1 database (`learn-mcp-step-04-auth`, `ee7eb4f2-c613-4337-a0ad-157daf4ff626`)
   - `BETTER_AUTH_URL` (`https://learn-mcp-step-04.zist.workers.dev` in `vars`; overridden by `http://127.0.0.1:8787` in local `.dev.vars`)
2. Secrets:
   - `BETTER_AUTH_SECRET` stored locally in `.dev.vars` (gitignored) and in production via `npx wrangler secret put BETTER_AUTH_SECRET`.
3. Commands:
   - `npm run typecheck`
   - `npm test`
   - `npm run dev`
   - `npm run deploy`

## Testing & Deployment Results

### Automated tests & typecheck

- `npm run typecheck` (`wrangler types && tsc`): Passed.
- `npm test` (`vitest run` in Workers runtime): `11/11` tests passed in `test/auth.test.ts`:
  - `401` + `WWW-Authenticate` `resource_metadata` on unauthenticated `/mcp`.
  - `401 invalid_token` on invalid bearer token.
  - `/.well-known/oauth-protected-resource/mcp` and `/.well-known/oauth-authorization-server/api/auth` metadata checks (`client_id_metadata_document_supported: true` + DCR fallback).
  - `fetchClientMetadataResource` refuses `301`, `302`, `303`, `307`, `308` redirects, passes `304 Not Modified`, and blocks non-HTTPS/private hosts.
  - End-to-end PKCE OAuth flow, KV key prefix isolation across users/companies (`list_notes`, `get_note`, `delete_note`, `resources/read`), admin-only `list_company_members`, and immediate `403` enforcement when an admin is demoted in D1.

### Live Cloudflare verification

- Deployed Worker `learn-mcp-step-04` at `https://learn-mcp-step-04.zist.workers.dev` (Version ID: `0cf9a19d-3025-4628-bad1-87115b1a04b7`).
- `GET https://learn-mcp-step-04.zist.workers.dev/.well-known/oauth-protected-resource/mcp`: returned `200 OK` with `authorization_servers: ["https://learn-mcp-step-04.zist.workers.dev/api/auth"]`.
- Unauthenticated `https://learn-mcp-step-04.zist.workers.dev/mcp`: returned `401 Unauthorized` with `WWW-Authenticate: Bearer resource_metadata="https://learn-mcp-step-04.zist.workers.dev/.well-known/oauth-protected-resource/mcp"`.

## Client integration & screenshots

- **Claude (`claude/claude1.png`–`claude4.png`):**
  - Connected `stockroom-04-auth` (`https://learn-mcp-step-04.zist.workers.dev/mcp`) and authorized via CIMD (`https://claude.ai/oauth/mcp-oauth-client-metadata`) for `yamin's Company` with `notes:read`, `notes:write`, `company:admin`, and `offline_access`.
  - Confirmed `list_notes` initially returned 0 notes (isolated from the ChatGPT user's notes), `create_note` saved `"Step 04 Test"` (`044e4dcb-fe7a-4267-a12b-db1f975209da`), `get_note` retrieved it, and `list_company_members` succeeded as company admin (1 member).
- **ChatGPT (`chatgpt/chatgpt.png`–`chatgpt3.png`):**
  - Connected `stockroom-step-04-auth` (`https://learn-mcp-step-04.zist.workers.dev/mcp`), created an account on `/login`, and authorized via CIMD (`https://chatgpt.com/oauth/client.json`) for `zist's Company`.
  - Confirmed `list_notes` initially returned 0 notes and `create_note` saved `"Step 04 Test"` (`c54e7c6f-0247-4645-994d-5acd13151565`).
 
## Practice Quiz

Practice: 1 B, 2 C, 3 D, 4 A, 5 B,
6 C, 7 A, 8 D, 9 C, 10 A, 11 B,
12 D, 13 C, 14 B, 15 A

## Reflection

**Learned:** I learned how OAuth authentication works with an MCP server and how Better Auth, D1, and organization memberships work together to identify users and control access to company data.

**Hard:** The hardest part was configuring authentication and debugging issues involving D1 migrations and MCP client responses. I worked through these challenges by checking the implementation, running tests, and testing the deployed server with both ChatGPT and Claude.

**Next on my own:** I want to learn more about OAuth security, especially Client ID Metadata Documents (CIMD), dynamic client registration, and how MCP clients handle structured tool responses. I will use the official Better Auth documentation and MCP authorization specification to continue learning.
