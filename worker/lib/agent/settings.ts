import type { Env } from '../db';
import { decryptSecret, encryptSecret } from './crypto';

export const EMBEDDING_MODEL = '@cf/baai/bge-base-en-v1.5';
export const EMBED_DIMS = 768;

export type Provider = 'workers_ai' | 'openai_compatible';

export interface AgentSettings {
  enabled: boolean;
  provider: Provider;
  model: string;
  base_url: string;
  daily_user_cap: number;
  daily_global_cap: number;
  max_output_tokens: number;
  has_token: boolean;
  token_hint: string | null;
  embedding_model: string;
}

export const DEFAULTS = {
  enabled: '1',
  provider: 'workers_ai',
  model: '@cf/openai/gpt-oss-20b',
  base_url: 'https://router.huggingface.co/v1',
  daily_user_cap: '25',
  daily_global_cap: '300',
  max_output_tokens: '700',
};

async function rows(env: Env): Promise<Record<string, string>> {
  const { results } = await env.DB.prepare('SELECT k, v FROM ag_settings').all<{ k: string; v: string | null }>();
  const out: Record<string, string> = {};
  for (const r of results ?? []) if (r.v != null) out[r.k] = r.v;
  return out;
}

const num = (v: string | undefined, d: number, lo: number, hi: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : d;
};

export async function loadSettings(env: Env): Promise<AgentSettings> {
  const r = await rows(env);
  const get = (k: keyof typeof DEFAULTS) => r[k] ?? DEFAULTS[k];
  return {
    enabled: get('enabled') !== '0',
    provider: get('provider') === 'openai_compatible' ? 'openai_compatible' : 'workers_ai',
    model: get('model').slice(0, 120),
    base_url: get('base_url').slice(0, 200),
    daily_user_cap: num(get('daily_user_cap'), 25, 1, 500),
    daily_global_cap: num(get('daily_global_cap'), 300, 1, 5000),
    max_output_tokens: num(get('max_output_tokens'), 700, 200, 2000),
    has_token: !!r.token_enc,
    token_hint: r.token_hint ?? null,
    embedding_model: EMBEDDING_MODEL,
  };
}

async function put(env: Env, k: string, v: string): Promise<void> {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM ag_settings WHERE k = ?').bind(k),
    env.DB.prepare("INSERT INTO ag_settings (k, v, updated_at) VALUES (?, ?, datetime('now'))").bind(k, v),
  ]);
}

export interface SettingsPatch {
  enabled?: boolean;
  provider?: string;
  model?: string;
  base_url?: string;
  daily_user_cap?: number;
  daily_global_cap?: number;
  max_output_tokens?: number;
}

/** Returns an error message for a bad value, or null once everything is saved. */
export async function saveSettings(env: Env, p: SettingsPatch): Promise<string | null> {
  if (p.provider !== undefined && p.provider !== 'workers_ai' && p.provider !== 'openai_compatible') return 'Provider must be workers_ai or openai_compatible';
  if (p.model !== undefined && !/^[A-Za-z0-9@._:/\-]{2,120}$/.test(p.model)) return 'The model name has characters that are not allowed';
  if (p.base_url !== undefined && p.base_url !== '' && !/^https:\/\/[A-Za-z0-9.\-]+(:\d+)?(\/[A-Za-z0-9._~\-/]*)?$/.test(p.base_url)) return 'The base URL must start with https:// and contain no query or spaces';
  for (const [k, lo, hi] of [['daily_user_cap', 1, 500], ['daily_global_cap', 1, 5000], ['max_output_tokens', 200, 2000]] as const) {
    const v = p[k];
    if (v !== undefined && !(Number.isFinite(v) && v >= lo && v <= hi)) return `${k.replace(/_/g, ' ')} must be between ${lo} and ${hi}`;
  }
  if (p.enabled !== undefined) await put(env, 'enabled', p.enabled ? '1' : '0');
  if (p.provider !== undefined) await put(env, 'provider', p.provider);
  if (p.model !== undefined) await put(env, 'model', p.model);
  if (p.base_url !== undefined) await put(env, 'base_url', p.base_url);
  for (const k of ['daily_user_cap', 'daily_global_cap', 'max_output_tokens'] as const) if (p[k] !== undefined) await put(env, k, String(Math.round(p[k] as number)));
  return null;
}

export async function saveToken(env: Env, token: string): Promise<void> {
  const t = token.trim();
  await put(env, 'token_enc', await encryptSecret(env, t));
  await put(env, 'token_hint', t.slice(-4));
}

export async function clearToken(env: Env): Promise<void> {
  await env.DB.batch([env.DB.prepare("DELETE FROM ag_settings WHERE k IN ('token_enc', 'token_hint')")]);
}

export async function readToken(env: Env): Promise<string | null> {
  const row = await env.DB.prepare("SELECT v FROM ag_settings WHERE k = 'token_enc'").first<{ v: string }>();
  return row?.v ? decryptSecret(env, row.v) : null;
}
