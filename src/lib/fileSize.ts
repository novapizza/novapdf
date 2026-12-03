/** File sizes as people read them: "840 KB", "12.4 MB". Decimal units, as file managers show. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "?";
  if (bytes < 1000) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1000;
  let unit = 0;
  while (value >= 999.5 && unit < units.length - 1) {
    value /= 1000;
    unit++;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

/** How a compressed save compares with its source files: "12.4 MB → 3.1 MB (75% smaller)". */
export function sizeChange(before: number | undefined, after: number): string {
  if (before === undefined || before <= 0) return formatBytes(after);
  const saved = Math.round((1 - after / before) * 100);
  const change = saved >= 1 ? `${saved}% smaller` : "no smaller than the original";
  return `${formatBytes(before)} → ${formatBytes(after)} (${change})`;
}
