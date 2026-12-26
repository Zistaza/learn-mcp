import fs from "node:fs";
import path from "node:path";
import { Client } from "pg";

/**
 * Create a Postgres Client for a single request or CLI run, with an error
 * listener attached immediately so socket/backend errors never crash the Worker.
 */
export function createPgClient(
  connectionString: string,
  onError?: (err: Error) => void,
): Client {
  const client = new Client({ connectionString });
  client.on("error", (err) => {
    if (onError) {
      onError(err);
    } else {
      console.error("[pg client error]", err.message);
    }
  });
  return client;
}

/**
 * Connect a per-request Postgres Client, run `fn`, and always close cleanly.
 */
export async function withPgClient<T>(
  connectionString: string,
  fn: (client: Client) => Promise<T>,
): Promise<T> {
  if (!connectionString || !connectionString.trim()) {
    throw new Error("DATABASE_URL is not configured.");
  }

  let closing = false;
  const client = createPgClient(connectionString, (err) => {
    if (
      closing &&
      (err.message === "This socket has been closed." ||
        err.message === "This socket has been closed")
    ) {
      return;
    }
    console.error("[pg client error]", err.message);
  });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    closing = true;
    await client.end().catch(() => {});
  }
}

/**
 * Resolve an env var for local CLI scripts (`db:migrate`, `db:seed`),
 * checking `process.env` first and falling back to `.dev.vars` in the step root.
 */
export function resolveCliVar(
  name: string,
  stepRootDir = path.resolve(import.meta.dirname, "../.."),
): string | undefined {
  const fromProcess = process.env[name]?.trim();
  if (fromProcess) return fromProcess;

  const devVarsPath = path.join(stepRootDir, ".dev.vars");
  if (!fs.existsSync(devVarsPath)) return undefined;

  const lines = fs.readFileSync(devVarsPath, "utf8").split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    if (key !== name) continue;
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (value) return value;
  }

  return undefined;
}
