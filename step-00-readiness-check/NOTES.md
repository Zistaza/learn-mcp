# Step 00 — Readiness Check

**Repository:** Zistaza/learn-mcp  
**Branch:** main  
**Date:** 1 December 2026

## 1. Purpose

This document records my readiness checks before starting the Learn MCP hackathon steps.

I completed the terminal, TypeScript, HTTP/JSON, SQL, and secrets-safety checks. I also verified my Git setup and Claude Project capabilities.

## 2. Environment and Tool Versions

| Tool | Installed Version | Result |
|---|---|---|
| Node.js | v24.13.1 | Passed |
| npm | 10.7.0 | Passed |
| Git | 2.43.0.windows.1 | Passed |
| Wrangler | 4.169.1 | Passed |

All required tool versions were successfully displayed in Windows CMD.

Wrangler initially encountered a network connection error (ECONNRESET). Retrying the command completed successfully.

## 3. Readiness Checks

### Check 1 — Git and GitHub

**Status: Partially completed**

- Forked the official Panaversity repository into my GitHub account.
- Cloned my fork to my Windows computer.
- Local project location:

  `C:\Users\Tesla Laptops\Documents\hackathonFDE\learn-mcp`

- Verified the Git remote using `git remote -v`.
- Confirmed that `origin` points to:

  `https://github.com/Zistaza/learn-mcp.git`

- Git is installed and working.
- Successfully used Git commands through Windows CMD.

**Remaining work:** Complete the review of changes, commit, create the `step-00-done` tag, and push the commit and tag to GitHub. The official GitHub Desktop workflow has not been performed; I am using Git through Windows CMD instead.

### Check 2 — Terminal

**Status: Passed**

Used Windows CMD to run commands and understand their output.

Verified:

- Node.js version: `v24.13.1`
- npm version: `10.7.0`
- Git version: `2.43.0.windows.1`
- Wrangler version: `4.169.1`

Also tested a temporary environment variable.

Commands used:

```cmd
set STOCKROOM_ENV=dev
echo %STOCKROOM_ENV%
```

The original CMD window displayed `dev`.

A newly opened CMD window displayed `%STOCKROOM_ENV%`, confirming that the variable was only set in the original session.

### Check 3 — Reading TypeScript

**Status: Passed**

Demonstrated understanding of the TypeScript validation and HTTP handling concepts.

1. Zod validation:

   `quantity: z.number().int().positive()`

   - `2.5` is rejected because it is not a whole number.
   - `5` is accepted because it is a positive whole number.

2. Asynchronous operations:

   `await fetch(url)` waits for the fetch Promise to settle before using its result.

3. HTTP error handling:

   An HTTP 404 response indicates that the requested resource was not found. When `res.ok` is false, the example function returns an error result.

### Check 4 — HTTP and JSON APIs

**Status: Passed**

Executed:

```cmd
curl -i https://api.github.com/repos/panaversity/learn-mcp
```

Observed:

- HTTP status: `200 OK`
- Content-Type: `application/json; charset=utf-8`
- Repository name: `learn-mcp`
- Default branch: `main`

Confirmed that the GitHub API returned a successful response containing JSON repository information.

Also understood the meanings of HTTP 200, 404, and 403.

### Check 5 — SQL Basics

**Status: Passed**

Practised SQL concepts using the customers and orders tables.

Understood:

- `WHERE` filters rows according to a condition.
- `JOIN` connects related tables.
- `GROUP BY` groups rows by a column.
- `SUM()` calculates the total of numeric values.
- A foreign key connects related records between tables.

For the supplied query:

```sql
SELECT c.name, SUM(o.total) AS sales
FROM customers c
JOIN orders o ON o.customer_id = c.id
WHERE o.total > 100
GROUP BY c.name;
```

The result was:

| Customer | Sales |
|---|---:|
| Karachi Foods | 500 |

The order with a total of 50 was excluded by the WHERE condition.

`orders.customer_id` is the foreign key referencing `customers.id`.

### Check 6 — Keeping Secrets Safe

**Status: Passed**

Checked the `.gitignore` file using:

```cmd
findstr /c:".dev.vars" .gitignore
```

Verified these entries:

```text
.dev.vars
.dev.vars.*
!.dev.vars.example
```

Understood that:

- `.dev.vars` is used for local development secrets.
- Real credentials must not be committed or pushed to GitHub.
- `.dev.vars.example` can be shared as an example without real secrets.
- Production secrets should be stored securely using Cloudflare's secret management.

Also understood that an exposed credential must be rotated or revoked immediately. Deleting the file alone does not make an exposed credential safe.

### Check 7 — Working with Claude Projects

**Status: Partially completed — Free-plan workflow limitation**

Created a Claude Project named:

`FDE Hackathon – Learn MCP`

Connected my GitHub fork:

`Zistaza/learn-mcp`

Repository files selected:

- 59 files selected.
- 26% of project capacity used.
- The `assets` folder was excluded.

Verified that Claude can read the connected repository documents and explain the `build-mcp-server` skill located at:

`.claude/skills/build-mcp-server/SKILL.md`

Claude explained the skill's purpose, use cases, development phases, and important bootcamp-specific guidance.

**Limitations identified:**

- Claude does not have direct access to my local Windows project folder.
- Claude cannot directly execute commands in my Windows CMD or VS Code.
- The connected GitHub files are a snapshot and do not automatically provide live access to local changes.
- Reading a skill file does not mean Claude can automatically load and execute that skill.

**My working approach:**

I will use Claude Project files as reference material and apply code changes manually in VS Code. I will run commands in Windows CMD, review changes, and verify results myself.

I will not treat this check as a full pass under the official local-folder access and execution requirements.

## 4. Skills and Learning Notes

The `build-mcp-server` skill explains the process of designing and building MCP servers.

Important concepts identified:

- Discover the use case before writing code.
- Choose an appropriate deployment model.
- Design MCP tools according to the use case.
- Select a suitable framework.
- Build, test, and review the server before publishing.
- Follow the bootcamp step instructions when they differ from older skill references.

The bootcamp uses Cloudflare's stateless `createMcpHandler` approach rather than the deprecated `McpAgent` approach shown in an older skill reference.

Vendored skill files must not be edited.

## 5. Overall Readiness Summary

| Check | Result |
|---|---|
| 1. Git and GitHub | Partially completed |
| 2. Terminal | Passed |
| 3. Reading TypeScript | Passed |
| 4. HTTP and JSON APIs | Passed |
| 5. SQL Basics | Passed |
| 6. Keeping Secrets Safe | Passed |
| 7. Claude Projects | Partially completed |

I have verified the required development tools and completed the technical knowledge checks.

The remaining limitations concern the GitHub Desktop workflow and Claude's direct local-folder access and execution capabilities.

## 6. Remaining Actions

- Complete the Git review, commit, tag, and push for Step 00.
- Continue using VS Code and Windows CMD for the manual development workflow.
- Follow the official instructions in `AGENTS.md`, `CLAUDE.md`, and the relevant step README files.
- Review and test changes before accepting them.
- Keep secrets out of Git commits and public repositories.

**End of Step 00 readiness notes.**
