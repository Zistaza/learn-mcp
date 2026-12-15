// Secrets and environment variables supplied via `.dev.vars` locally and Wrangler in production.
interface Env {
  BETTER_AUTH_SECRET: string;
  BETTER_AUTH_URL?: string;
}
