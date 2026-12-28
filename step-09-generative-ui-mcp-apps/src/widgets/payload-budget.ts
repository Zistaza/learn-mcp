export const MAX_WIDGET_PAYLOAD_CHARS = 100_000;

/**
 * Keep widget tool responses comfortably below claude.ai / Claude Desktop's ~150k char limit
 * by trimming trailing array rows when serialized JSON exceeds `maxChars`.
 */
export function budgetListPayload<
  T extends Record<string, unknown>,
  K extends keyof T,
>(
  payload: T,
  listKey: K,
  maxChars = MAX_WIDGET_PAYLOAD_CHARS,
): T & { truncated?: boolean; omittedCount?: number } {
  const raw = JSON.stringify(payload);
  if (raw.length <= maxChars) {
    return payload;
  }

  const listValue = payload[listKey];
  if (!Array.isArray(listValue) || listValue.length === 0) {
    return payload;
  }

  const originalLength = listValue.length;
  let low = 0;
  let high = originalLength;
  let bestCount = 0;

  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const candidate = {
      ...payload,
      [listKey]: listValue.slice(0, mid),
      truncated: true,
      omittedCount: originalLength - mid,
    };
    if (JSON.stringify(candidate).length <= maxChars) {
      bestCount = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }

  return {
    ...payload,
    [listKey]: listValue.slice(0, bestCount),
    truncated: true,
    omittedCount: originalLength - bestCount,
  };
}
