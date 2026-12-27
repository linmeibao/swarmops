/** Compact transport, not a weaker preflight: retain every check and evidence field. */
export function compactFirstRunPayload<T extends { rendered: string }>(payload: T): Omit<T, 'rendered'> & { detail: 'summary' } {
  const { rendered: _duplicateTable, ...evidence } = payload;
  return { ...evidence, detail: 'summary' };
}
