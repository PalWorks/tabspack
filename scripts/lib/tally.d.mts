export const TALLY_PREFIXES: string[];
export function tally(names: Iterable<string>, since?: string | null): { counts: Record<string, number>; skipped: number };
