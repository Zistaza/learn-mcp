import { describe, test, expect } from "vitest";
import {
  tenantKey,
  tenantObjectName,
  createTenantEnvelope,
  type TenantContext,
} from "../../src/tenant/helpers.ts";

describe("Tenant Helpers", () => {
  const mockContext: TenantContext = {
    orgId: "acme-corp",
    userId: "alice-123",
    role: "admin",
    tier: "shared",
  };

  describe("tenantKey", () => {
    test("generates basic key with single part", () => {
      const key = tenantKey(mockContext, "settings");
      expect(key).toBe("org:acme-corp:settings");
    });

    test("generates key with multiple parts", () => {
      const key = tenantKey(mockContext, "cache", "order", "12345");
      expect(key).toBe("org:acme-corp:cache:order:12345");
    });

    test("generates key with no additional parts", () => {
      const key = tenantKey(mockContext);
      expect(key).toBe("org:acme-corp");
    });

    test("preserves special characters in orgId", () => {
      const ctx: TenantContext = {
        ...mockContext,
        orgId: "acme:corp",
      };
      const key = tenantKey(ctx, "settings");
      expect(key).toBe("org:acme:corp:settings");
    });

    test("different orgIds produce different keys", () => {
      const ctx1: TenantContext = { ...mockContext, orgId: "org-a" };
      const ctx2: TenantContext = { ...mockContext, orgId: "org-b" };

      const key1 = tenantKey(ctx1, "settings");
      const key2 = tenantKey(ctx2, "settings");

      expect(key1).not.toBe(key2);
      expect(key1).toBe("org:org-a:settings");
      expect(key2).toBe("org:org-b:settings");
    });
  });

  describe("tenantObjectName", () => {
    test("generates user-scoped object name without suffix", () => {
      const name = tenantObjectName(mockContext);
      expect(name).toBe("org:acme-corp:user:alice-123");
    });

    test("generates company-scoped object name with suffix", () => {
      const name = tenantObjectName(mockContext, "rate-limit");
      expect(name).toBe("org:acme-corp:rate-limit");
    });

    test("different users produce different names without suffix", () => {
      const ctx1: TenantContext = { ...mockContext, userId: "user-a" };
      const ctx2: TenantContext = { ...mockContext, userId: "user-b" };

      const name1 = tenantObjectName(ctx1);
      const name2 = tenantObjectName(ctx2);

      expect(name1).not.toBe(name2);
      expect(name1).toBe("org:acme-corp:user:user-a");
      expect(name2).toBe("org:acme-corp:user:user-b");
    });

    test("different companies produce different names with same suffix", () => {
      const ctx1: TenantContext = { ...mockContext, orgId: "org-a" };
      const ctx2: TenantContext = { ...mockContext, orgId: "org-b" };

      const name1 = tenantObjectName(ctx1, "rate-limit");
      const name2 = tenantObjectName(ctx2, "rate-limit");

      expect(name1).not.toBe(name2);
      expect(name1).toBe("org:org-a:rate-limit");
      expect(name2).toBe("org:org-b:rate-limit");
    });
  });

  describe("createTenantEnvelope", () => {
    test("creates valid envelope with all required fields", () => {
      const requestId = crypto.randomUUID();
      const envelope = createTenantEnvelope(mockContext, requestId);

      expect(envelope).toEqual({
        orgId: "acme-corp",
        userId: "alice-123",
        requestId,
      });
    });

    test("envelope can be spread into object", () => {
      const requestId = crypto.randomUUID();
      const envelope = createTenantEnvelope(mockContext, requestId);
      const message = { ...envelope, payload: "data" };

      expect(message).toEqual({
        orgId: "acme-corp",
        userId: "alice-123",
        requestId,
        payload: "data",
      });
    });

    test("envelope extraction preserves only envelope fields", () => {
      const requestId = crypto.randomUUID();
      const envelope = createTenantEnvelope(mockContext, requestId);
      const message = { ...envelope, extraField: "ignored" };

      const extracted = {
        orgId: message.orgId,
        userId: message.userId,
        requestId: message.requestId,
      };

      expect(extracted).toEqual(envelope);
      expect(extracted).not.toHaveProperty("extraField");
    });
  });
});
