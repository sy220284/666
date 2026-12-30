// Only the search hint is shortened. The prompt keeps the full instruction.
export function retrievalHint(value: string): string {
  const normalized = value.trim().replace(/\s+/gu, ' ');
  return normalized
    .slice(0, 500)
    .replace(/[\uD800-\uDBFF]$/u, '')
    .trimEnd();
}

export function outputLimit(tokens: number): number {
  return Math.min(1_000_000, Math.max(512, Math.ceil(tokens)));
}
