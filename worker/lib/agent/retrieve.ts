import type { Env } from '../db';

export interface Hit { id: string; source: string; title: string | null; url: string | null; body: string; dist: number }

/** Cosine search over the stored chunks (Oracle AI Vector Search). Exact, not approximate: the table holds a few thousand rows. */
export async function searchChunks(env: Env, vec: number[], sources: string[], k: number): Promise<Hit[]> {
  const lit = `[${vec.map((v) => Number(v.toFixed(5))).join(',')}]`;
  const ph = sources.map(() => '?').join(', ');
  const sql = `SELECT id, source, title, url, body, VECTOR_DISTANCE(embedding, TO_VECTOR(?), COSINE) AS dist FROM ag_chunk WHERE source IN (${ph}) ORDER BY dist FETCH FIRST ${Math.max(1, Math.min(20, Math.floor(k)))} ROWS ONLY`;
  const { results } = await env.DB.prepare(sql).bind(lit, ...sources).all<Hit>();
  return (results ?? []).map((r) => ({ ...r, dist: Number(r.dist) }));
}

export async function chunkCounts(env: Env): Promise<Record<string, number>> {
  const { results } = await env.DB.prepare('SELECT source, COUNT(*) AS n FROM ag_chunk GROUP BY source').all<{ source: string; n: number }>();
  return Object.fromEntries((results ?? []).map((r) => [r.source, Number(r.n)]));
}
