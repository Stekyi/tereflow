/** Turns stored, calculated Tereflow data into short numbered facts. The model is only allowed to talk about these facts,
 *  and every number it writes is checked against them afterwards. */
import type { Env } from '../db';
import { countryName } from './entities';

export interface Fact { id: string; text: string }
export interface Built { facts: Fact[]; links: { label: string; url: string }[]; ok: boolean; missing?: string }

const CHUNK = 30_000;

async function payloadOf(db: Env['DB'], sql: string, keyCol: string, binds: string[], table: string): Promise<Record<string, unknown> | null> {
  const first = await db.prepare(sql).bind(...binds).first<{ payload: unknown }>();
  if (!first) return null;
  const parse = (s: unknown) => { if (typeof s !== 'string') return null; try { return JSON.parse(s) as Record<string, unknown>; } catch { return null; } };
  const direct = parse(first.payload);
  if (direct) return direct;
  const where = keyCol;
  const len = await db.prepare(`SELECT LENGTH(payload) AS n FROM ${table} WHERE ${where}`).bind(...binds).first<{ n: number }>();
  const n = Number(len?.n ?? 0);
  if (!n || n > 400_000) return null;
  const stmts = [];
  for (let at = 1; at <= n; at += CHUNK) stmts.push(db.prepare(`SELECT SUBSTR(payload, ${at}, ${CHUNK}) AS s FROM ${table} WHERE ${where}`).bind(...binds));
  const parts = await db.batch(stmts);
  return parse(parts.map((p) => ((p.results ?? [])[0] as { s?: string } | undefined)?.s ?? '').join(''));
}

const trim = (n: number, d: number) => n.toFixed(d).replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1');

export function usd(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return 'n/a';
  const a = Math.abs(v);
  if (a >= 1e9) return `USD ${trim(v / 1e9, 2)} billion`;
  if (a >= 1e6) return `USD ${trim(v / 1e6, 1)} million`;
  if (a >= 1e3) return `USD ${trim(v / 1e3, 0)} thousand`;
  return `USD ${trim(v, 0)}`;
}
export const pct = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? 'n/a' : v > 0 && v < 0.1 ? 'under 0.1%' : `${trim(v, 1)}%`);
/** Growth above 200% is shown in words: the exact figure of a jump from a tiny base misleads more than it informs. */
const jump = (v: number | null | undefined) => (v != null && Number.isFinite(v) && v > 200 ? 'a very large jump from a small base (volatile, treat with care)' : pct(v));
const short = (s: string) => (s.length > 90 ? `${s.slice(0, 87).replace(/[\s,;]+\S*$/, '')}...` : s);
const nm = (s: string | null | undefined, hs: string) => (s ? `${short(s)} (HS ${hs})` : `HS ${hs}`);
const chg = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? '' : ` Change ${jump(v)}.`);

interface Opp { hs6: string; name: string | null; fit: number; demand_usd: number; demand_growth_pct: number | null; capacity_usd: number; x_share_pct: number | null; flags: string[] }
interface Ex { hs6: string; name: string | null; value_usd: number; share_pct: number | null; growth_pct: number | null }
interface Bil { latest_usd: number | null; base_usd: number | null; growth_pct: number | null; products: number; top1_share_pct: number | null; top5_share_pct: number | null }

export async function corridorFacts(env: Env, x: string, y: string, startId: number): Promise<Built> {
  const p = await payloadOf(env.DB, 'SELECT payload FROM ag_corridor WHERE origin = ? AND dest = ?', 'origin = ? AND dest = ?', [x, y], 'ag_corridor');
  if (!p) return { facts: [], links: [], ok: false, missing: `${countryName(x)} to ${countryName(y)} is not in the screened set. Only countries that report their trade in full are covered.` };
  const X = countryName(x), Y = countryName(y);
  const L = p.latest_year as number, B = p.base_year as number;
  const bil = p.bilateral as Bil;
  const facts: string[] = [];
  facts.push(`${X} to ${Y} reported trade, ${L}: ${usd(bil.latest_usd)}; in ${B}: ${usd(bil.base_usd)}; change ${pct(bil.growth_pct)}; ${bil.products} product lines.`);
  if (bil.top5_share_pct != null) facts.push(`The top 5 products are ${pct(bil.top5_share_pct)} of ${X} to ${Y} trade; the single largest is ${pct(bil.top1_share_pct)}.`);
  for (const e of ((p.existing as Ex[]) ?? []).slice(0, 4)) facts.push(`Already traded ${X} to ${Y}: ${nm(e.name, e.hs6)}, ${usd(e.value_usd)} in ${L}, ${pct(e.share_pct)} of the corridor.${chg(e.growth_pct)}`);
  for (const o of ((p.opportunities as Opp[]) ?? []).slice(0, 5)) {
    const vol = o.flags?.includes('volatile') ? ' Growth is flagged volatile (a very large jump), so treat it with care.' : '';
    facts.push(`Opening: ${nm(o.name, o.hs6)}. ${Y} imported ${usd(o.demand_usd)} in ${L} (change ${jump(o.demand_growth_pct)}); ${X} exports ${usd(o.capacity_usd)} to the world; ${X} supplies ${pct(o.x_share_pct)} of ${Y}'s imports of it.${vol}`);
  }
  const g = p.geo as { distance_km?: number; common_language?: number; contiguous?: number } | null;
  if (g?.distance_km) facts.push(`Distance between ${X} and ${Y}: ${trim(g.distance_km, 0)} km.`);
  facts.push(`Method: an opening needs ${Y} imports of at least USD 5 million, ${X} exports of at least USD 2 million as a net exporter, and ${X} below 25% of ${Y}'s imports. They are ranked on demand size, demand growth, ${X}'s capacity and headroom, equal weights. Reported trade only: tariffs, standards, logistics and buyers are not included. It is a screen, not a forecast.`);
  return { facts: facts.map((t, i) => ({ id: `F${startId + i}`, text: t })), links: [{ label: `Countries: ${X}`, url: '/countries' }, { label: 'Product intelligence', url: '/intel' }], ok: true };
}

export async function countryFacts(env: Env, iso: string, startId: number): Promise<Built> {
  const p = await payloadOf(env.DB, "SELECT payload FROM ag_corridor WHERE origin = ? AND dest = '*'", "origin = ? AND dest = '*'", [iso], 'ag_corridor');
  const C = countryName(iso);
  if (!p) return { facts: [], links: [], ok: false, missing: `${C} is not in the screened set. Only countries that report their trade in full are covered.` };
  const L = p.latest_year as number, B = p.base_year as number;
  const out: string[] = [];
  out.push(`${C} reported imports ${usd(p.imports_usd as number)} and exports ${usd(p.exports_usd as number)} in ${L} (in ${B}: imports ${usd(p.imports_base_usd as number)}, exports ${usd(p.exports_base_usd as number)}).`);
  for (const e of ((p.top_exports as Ex[]) ?? []).slice(0, 4)) out.push(`${C} export: ${nm(e.name, e.hs6)}, ${usd(e.value_usd)}, ${pct(e.share_pct)} of exports.${chg(e.growth_pct)}`);
  for (const e of ((p.top_imports as Ex[]) ?? []).slice(0, 4)) out.push(`${C} import: ${nm(e.name, e.hs6)}, ${usd(e.value_usd)}, ${pct(e.share_pct)} of imports.${chg(e.growth_pct)}`);
  const part = (k: string, label: string) => {
    const r = (p[k] as { iso3: string; value_usd: number; share_pct: number | null }[]) ?? [];
    if (r.length) out.push(`${label}: ${r.slice(0, 4).map((x) => `${countryName(x.iso3)} ${pct(x.share_pct)}`).join(', ')}.`);
  };
  part('top_export_partners', `Main buyers of ${C}'s exports`);
  part('top_import_partners', `Main suppliers to ${C}`);
  return { facts: out.map((t, i) => ({ id: `F${startId + i}`, text: t })), links: [{ label: `Countries: ${C}`, url: '/countries' }], ok: true };
}

interface Imp { iso3: string; value_usd: number; share_pct: number | null; growth_pct: number | null }
interface Sup { iso3: string; value_usd: number; share_pct: number | null; growth_pct: number | null }

export async function productFacts(env: Env, hs6: string, startId: number): Promise<Built> {
  const p = await payloadOf(env.DB, 'SELECT payload FROM pi_product WHERE hs6 = ?', 'hs6 = ?', [hs6], 'pi_product');
  if (!p) return { facts: [], links: [], ok: false, missing: `HS ${hs6} has no calculated intelligence yet.` };
  const d = p.demand as { value_usd: number | null; growth_pct: number | null; unit_value: number | null; importers: Imp[] };
  const s = p.supply as { suppliers: Sup[]; hhi: number | null; top_share_pct: number | null };
  const per = p.period as { base: number; latest: number };
  const name = (p.description as string | null) ?? null;
  const out: string[] = [];
  out.push(`${nm(name, hs6)}: reported imports by the countries in the data were ${usd(d.value_usd)} in ${per.latest}, change ${pct(d.growth_pct)} since ${per.base}.`);
  if (d.importers?.length) out.push(`Largest importers: ${d.importers.slice(0, 4).map((x) => `${countryName(x.iso3)} ${usd(x.value_usd)} (${pct(x.share_pct)})`).join('; ')}.`);
  if (s.suppliers?.length) out.push(`Largest suppliers: ${s.suppliers.slice(0, 4).map((x) => `${countryName(x.iso3)} ${pct(x.share_pct)}`).join('; ')}. Top supplier share ${pct(s.top_share_pct)}.`);
  return { facts: out.map((t, i) => ({ id: `F${startId + i}`, text: t })), links: [{ label: `Intel: HS ${hs6}`, url: `/intel/${hs6}` }], ok: true };
}


interface CrSector { sector_name: string; stock: number | null; share_pct: number | null; pct_change: number | null; rank_stock: number | null; role: string }

export async function creditFacts(env: Env, iso: string, startId: number): Promise<Built> {
  const C = countryName(iso);
  const links = [{ label: `Finance: ${C}`, url: `/finance/${iso}` }, { label: 'Finance', url: '/finance' }];
  const src = await env.DB.prepare('SELECT in_use FROM cr_country_sources WHERE country_iso3 = ? AND is_active = 1').bind(iso).first<{ in_use: string | null }>().catch(() => null);
  if (!src?.in_use) return { facts: [], links, ok: false, missing: `There is no sectoral credit data for ${C} yet.` };
  const row = await env.DB.prepare('SELECT payload FROM cr_summary WHERE country_iso3 = ? AND source_key = ?').bind(iso, src.in_use).first<{ payload: unknown }>().catch(() => null);
  let p: Record<string, unknown> | null = null;
  try { p = row && typeof row.payload === 'string' ? (JSON.parse(row.payload) as Record<string, unknown>) : null; } catch { p = null; }
  if (!p) return { facts: [], links, ok: false, missing: `There is no sectoral credit summary for ${C} yet.` };
  const unit = String(p.unit ?? '');
  const per = String(p.common_period ?? '');
  const step = p.frequency === 'M' ? 'month' : p.frequency === 'Q' ? 'quarter' : 'period';
  const total = p.total as { valid?: boolean; stock?: number; pct_change?: number } | null;
  const out: string[] = [`Source: ${String(p.source_name ?? p.source_key)}; amounts are in ${unit}, latest period ${per}.`];
  if (total?.valid && total.stock != null) out.push(`${C} total credit across the sectors: ${trim(total.stock, 0)} ${unit} in ${per}, change over the last ${step} ${pct(total.pct_change)}.`);
  const sectors = ((p.sectors as CrSector[]) ?? []).filter((s) => s.role === 'sector' && s.stock != null).sort((a, b) => (a.rank_stock ?? 99) - (b.rank_stock ?? 99));
  for (const s of sectors.slice(0, 6)) out.push(`${C} credit to ${s.sector_name}: ${trim(s.stock as number, 0)} ${unit}, ${pct(s.share_pct)} of the total, change over the last ${step} ${pct(s.pct_change)}.`);
  if (out.length < 2) return { facts: [], links, ok: false, missing: `The credit summary for ${C} has no usable figures.` };
  return { facts: out.map((t, i) => ({ id: `F${startId + i}`, text: t })), links, ok: true };
}