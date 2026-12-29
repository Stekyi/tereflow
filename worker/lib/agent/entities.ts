/** Reads a question without a model: which countries it names, which way trade flows, and what kind of question it is.
 *  Rules first because they are free, instant and predictable; the model is only asked to route what the rules cannot. */
import { ISO3_NAME } from '../../../shared/country-names';

export type Route = 'corridor' | 'country' | 'product' | 'credit' | 'app' | 'unknown';

export interface Entities {
  countries: string[];
  origin: string | null;
  dest: string | null;
  hs6: string | null;
}

export interface ConvState { countries?: string[]; origin?: string | null; dest?: string | null; hs6?: string | null; route?: Route }

const ALIASES: Record<string, string> = {
  uk: 'GBR', 'u.k.': 'GBR', britain: 'GBR', 'great britain': 'GBR', england: 'GBR', 'united kingdom': 'GBR',
  usa: 'USA', 'u.s.': 'USA', 'u.s.a.': 'USA', america: 'USA', 'united states': 'USA', 'the states': 'USA',
  'ivory coast': 'CIV', "cote d'ivoire": 'CIV', "côte d'ivoire": 'CIV', 'cote divoire': 'CIV',
  'south africa': 'ZAF', burkina: 'BFA', 'burkina faso': 'BFA', tanzania: 'TZA', holland: 'NLD', 'the netherlands': 'NLD',
  'sierra leone': 'SLE', cameroon: 'CMR', ethiopia: 'ETH', kenya: 'KEN', nigeria: 'NGA', ghana: 'GHA', togo: 'TGO', liberia: 'LBR',
  china: 'CHN', germany: 'DEU', france: 'FRA', belgium: 'BEL', denmark: 'DNK', sweden: 'SWE', finland: 'FIN', norway: 'NOR',
  estonia: 'EST', latvia: 'LVA', lithuania: 'LTU',
};

let index: { re: RegExp; iso: string }[] | null = null;

function names(): { re: RegExp; iso: string }[] {
  if (index) return index;
  const map = new Map<string, string>();
  for (const [iso, full] of Object.entries(ISO3_NAME)) {
    const n = full.toLowerCase().replace(/\(.*?\)/g, '').replace(/,.*$/, '').trim();
    if (n.length >= 4 && !['guinea', 'niger', 'congo', 'sudan', 'korea'].includes(n)) map.set(n, iso);
  }
  for (const [a, iso] of Object.entries(ALIASES)) map.set(a, iso);
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  index = [...map.entries()]
    .sort((a, b) => b[0].length - a[0].length)
    .map(([n, iso]) => ({ re: new RegExp(`(?<![a-z])${esc(n)}(?![a-z])`, 'gi'), iso }));
  return index;
}

/** Countries in order of mention, each once. Longer names win, so "South Africa" is not read as "Africa". */
export function findCountries(q: string): { iso: string; at: number; end: number }[] {
  const taken: [number, number][] = [];
  const found: { iso: string; at: number; end: number }[] = [];
  for (const { re, iso } of names()) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(q)) !== null) {
      const a = m.index;
      const b = a + m[0].length;
      if (taken.some(([x, y]) => a < y && b > x)) continue;
      taken.push([a, b]);
      found.push({ iso, at: a, end: b });
    }
  }
  found.sort((p, q2) => p.at - q2.at);
  const seen = new Set<string>();
  return found.filter((f) => (seen.has(f.iso) ? false : (seen.add(f.iso), true)));
}

/** "from A to B", "A to B", "to B from A", "between A and B". Anything else leaves the direction open (both ways are shown). */
export function direction(q: string, c: { iso: string; at: number; end: number }[]): { origin: string | null; dest: string | null } {
  if (c.length < 2) return { origin: null, dest: null };
  const [a, b] = c;
  const lower = q.toLowerCase();
  const before = (c0: { at: number }, w: string) => lower.slice(Math.max(0, c0.at - 14), c0.at).includes(w);
  const between = lower.slice(a.end, b.at);
  if (before(a, 'from') && /\bto\b|\binto\b/.test(between)) return { origin: a.iso, dest: b.iso };
  if (before(a, 'to') && /\bfrom\b/.test(between)) return { origin: b.iso, dest: a.iso };
  if (/\bto\b|\binto\b/.test(between) && !/\bbetween\b/.test(lower)) return { origin: a.iso, dest: b.iso };
  return { origin: null, dest: null };
}

const HS = /\b(?:hs\s*)?(\d{6})\b/i;

const TRADE_WORDS = /\b(trade|trading|business|venture|export|exports|exporting|import|imports|importing|sell|selling|buy|buying|opportunit|commodit|product|supply|supplier|market|worth|profit|invest|best|start|shipping|corridor|between)\b/i;
const CREDIT_WORDS = /\b(credit|bank|banks|banking|loan|loans|lending|borrow|borrowing|sector credit|financ)/i;
const APP_WORDS = /\b(how (do|does|can|to|is)|where (do|can|is)|what (is|are|does|do) (the |this |a )?(tereflow|app|sandbox|guide|canvas|network|marketplace|market place|market square|intel|finance|premium|feedback)|sandbox|marketplace|market place|market square|partner|partners|network|guide|canvas|business model|premium|upgrade|register|sign ?up|log ?in|account|feature|features|page|upload|data source|intel|what can you|what have you|what do you)\b/i;

export function classify(q: string, e: Entities): Route {
  const app = APP_WORDS.test(q);
  if (e.countries.length >= 2 && ((e.origin && e.dest) || (TRADE_WORDS.test(q) && !/\bhow (do|can) i\b/i.test(q)))) return 'corridor';
  if (e.hs6) return 'product';
  if (CREDIT_WORDS.test(q) && e.countries.length >= 1) return 'credit';
  if (e.countries.length === 1 && TRADE_WORDS.test(q) && !app) return 'country';
  if (app) return 'app';
  return 'unknown';
}

export function extract(q: string, state?: ConvState): Entities & { route: Route; inherited: boolean } {
  const found = findCountries(q);
  const dir = direction(q, found);
  const hs = HS.exec(q)?.[1] ?? null;
  let countries = found.map((f) => f.iso);
  let origin = dir.origin;
  let dest = dir.dest;
  let inherited = false;
  const e0: Entities = { countries, origin, dest, hs6: hs };
  // A short follow-up ("what about Kenya?", "and the other way?") keeps what the last answer was about.
  const followUp = q.trim().split(/\s+/).length <= 12 && /\b(what about|how about|and|also|instead|other way|reverse|same for|what of|from|to)\b/i.test(q);
  if (state && followUp && !APP_WORDS.test(q)) {
    if (countries.length === 1 && (state.countries?.length ?? 0) >= 2 && /\b(what about|how about|instead|same for)\b/i.test(q)) {
      countries = [(state.origin ?? state.countries![0]) as string, countries[0]];
      origin = null; dest = null; inherited = true;
    } else if (countries.length === 0 && state.countries?.length) {
      countries = state.countries;
      origin = state.origin ?? null; dest = state.dest ?? null; inherited = true;
      if (/\b(other way|reverse|opposite)\b/i.test(q) && origin && dest) { [origin, dest] = [dest, origin]; }
    }
    e0.hs6 = e0.hs6 ?? (state.hs6 ?? null);
  }
  const ent: Entities = { countries, origin, dest, hs6: e0.hs6 };
  const route = inherited && state?.route && state.route !== 'unknown' && !APP_WORDS.test(q) ? state.route : classify(q, ent);
  return { ...ent, route, inherited };
}

export const countryName = (iso: string) => ISO3_NAME[iso] ?? iso;
