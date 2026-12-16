import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function isDisallowedHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    lower === "localhost" ||
    lower.endsWith(".localhost") ||
    lower.endsWith(".local") ||
    lower.endsWith(".internal")
  ) {
    return true;
  }

  // Reject private, loopback, link-local, and metadata IPv4 literals.
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(lower);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }

  // Reject loopback, unspecified, unique-local, link-local, and v4-mapped IPv6 literals.
  if (
    lower === "::1" ||
    lower === "::" ||
    lower.startsWith("fc") ||
    lower.startsWith("fd") ||
    lower.startsWith("fe80:") ||
    lower.startsWith("::ffff:")
  ) {
    return true;
  }

  return false;
}

/**
 * Workers-safe Client ID Metadata Document fetcher.
 *
 * Enforces HTTPS without credentials or fragments, blocks private/loopback hosts,
 * refuses HTTP redirects (301, 302, 303, 307, 308) to prevent SSRF, and lets
 * 304 Not Modified through so Better Auth's CIMD cache can revalidate with
 * If-None-Match.
 */
export function createCimdResourceFetcher(
  fetchImpl: typeof fetch = globalThis.fetch,
): ClientMetadataResourceFetch {
  return async (input, init) => {
    const rawUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;

    const url = new URL(rawUrl);
    if (url.protocol !== "https:") {
      throw new Error(`CIMD metadata URL must use HTTPS: ${rawUrl}`);
    }
    if (url.username || url.password) {
      throw new Error("CIMD metadata URL must not contain credentials");
    }
    if (rawUrl.includes("#")) {
      throw new Error("CIMD metadata URL must not contain a fragment");
    }
    if (isDisallowedHost(url.hostname)) {
      throw new Error(
        `CIMD metadata URL host is not publicly routable: ${url.hostname}`,
      );
    }

    const response = await fetchImpl(input, {
      ...init,
      redirect: "manual",
    });

    if (REDIRECT_STATUSES.has(response.status)) {
      await response.body?.cancel();
      throw new Error(
        `CIMD fetch refused HTTP redirect (${response.status}) for ${url.origin}${url.pathname}`,
      );
    }

    // 304 Not Modified passes through for If-None-Match revalidation.
    return response;
  };
}

export const fetchClientMetadataResource = createCimdResourceFetcher();
