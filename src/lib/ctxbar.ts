/** Filled blocks of the 24-cell context bar; nothing at 0%, at least one above it. */
export function ctxBlocks(pct: number): number {
  return pct > 0 ? Math.max(1, Math.round((pct / 100) * 24)) : 0;
}
