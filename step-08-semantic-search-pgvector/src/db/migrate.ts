import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { resolveCliVar, withPgClient } from "./client.ts";

const DEFAULT_MIGRATIONS_DIR = path.resolve(
  import.meta.dirname,
  "../../db/migrations",
);

export interface SqlMigrationEntry {
  filename: string;
  sql: string;
}

export interface MigrationRunResult {
  applied: string[];
  skipped: string[];
}

export function loadMigrationsFromDir(
  migrationsDir = DEFAULT_MIGRATIONS_DIR,
): SqlMigrationEntry[] {
  return fs
    .readdirSync(migrationsDir)
    .filter((file) => file.endsWith(".sql"))
    .sort((a, b) => a.localeCompare(b))
    .map((filename) => ({
      filename,
      sql: fs.readFileSync(path.join(migrationsDir, filename), "utf8"),
    }));
}

/**
 * Apply all pending `.sql` migrations in filename order,
 * tracking applied filenames in `public.schema_migrations`.
 */
export async function runMigrations(
  databaseUrl: string,
  entriesOrDir: string | SqlMigrationEntry[] = DEFAULT_MIGRATIONS_DIR,
): Promise<MigrationRunResult> {
  const entries =
    typeof entriesOrDir === "string"
      ? loadMigrationsFromDir(entriesOrDir)
      : [...entriesOrDir].sort((a, b) => a.filename.localeCompare(b.filename));

  const applied: string[] = [];
  const skipped: string[] = [];

  await withPgClient(databaseUrl, async (client) => {
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.schema_migrations (
        filename TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    const existing = await client.query<{ filename: string }>(
      "SELECT filename FROM public.schema_migrations",
    );
    const alreadyApplied = new Set(existing.rows.map((row) => row.filename));

    for (const { filename, sql } of entries) {
      if (alreadyApplied.has(filename)) {
        skipped.push(filename);
        continue;
      }

      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query(
          "INSERT INTO public.schema_migrations (filename) VALUES ($1)",
          [filename],
        );
        await client.query("COMMIT");
        applied.push(filename);
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw new Error(
          `Migration ${filename} failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  });

  return { applied, skipped };
}

function parseTargetUrlArg(argv: string[]): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--url" && argv[i + 1]) {
      return argv[i + 1];
    }
  }
  return undefined;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  const url = parseTargetUrlArg(process.argv.slice(2)) ?? resolveCliVar("DATABASE_URL");
  if (!url) {
    console.error(
      "Missing DATABASE_URL. Set it in .dev.vars or pass DATABASE_URL / --url <postgres-url>.",
    );
    process.exit(1);
  }

  runMigrations(url)
    .then((result) => {
      console.log("Applied migrations:", result.applied.length ? result.applied : "none");
      console.log("Already applied:", result.skipped.length ? result.skipped : "none");
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
