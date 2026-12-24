/**
 * Tenant helper functions for building tenant-scoped keys, object names,
 * and envelopes that carry tenant context through the system.
 *
 * These helpers are security boundaries: every KV key, Durable Object name,
 * queue message, Workflow run, task, and event must use them.
 */

export interface TenantContext {
  orgId: string;
  userId: string;
  role: string;
  tier: string;
  bindingName?: string | null;
}

export interface TenantEnvelope {
  orgId: string;
  userId: string;
  requestId: string;
}

/**
 * Build a Workers KV key scoped to the company.
 *
 * @example
 * tenantKey(ctx, "settings") → "org:acme-corp:settings"
 * tenantKey(ctx, "cache", "order", "12345") → "org:acme-corp:cache:order:12345"
 */
export function tenantKey(ctx: TenantContext, ...parts: string[]): string {
  return ["org", ctx.orgId, ...parts].filter(Boolean).join(":");
}

/**
 * Build a Durable Object name scoped to the company and optionally the user.
 *
 * @example
 * tenantObjectName(ctx) → "org:acme-corp:user:alice-123"
 * tenantObjectName(ctx, "rate-limit") → "org:acme-corp:rate-limit"
 */
export function tenantObjectName(ctx: TenantContext, suffix?: string): string {
  if (suffix) {
    return `org:${ctx.orgId}:${suffix}`;
  }
  return `org:${ctx.orgId}:user:${ctx.userId}`;
}

/**
 * Create a tenant envelope for queue messages, Workflow params, tasks, and events.
 * The envelope carries the company, user, and request ID, so background work
 * can re-check rights before each consequential action.
 */
export function createTenantEnvelope(
  ctx: TenantContext,
  requestId: string,
): TenantEnvelope {
  return {
    orgId: ctx.orgId,
    userId: ctx.userId,
    requestId,
  };
}
