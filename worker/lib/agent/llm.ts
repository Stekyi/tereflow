import type { Env } from '../db';
import { EMBEDDING_MODEL, type AgentSettings, readToken } from './settings';

export interface ChatMsg { role: 'system' | 'user' | 'assistant'; content: string }
export interface LlmResult { text: string; model: string; prompt_tokens: number | null; completion_tokens: number | null; ms: number }

export type LlmFailure = 'quota' | 'auth' | 'unavailable' | 'empty' | 'not_configured';
export class LlmError extends Error {
  constructor(public kind: LlmFailure, message: string, public status?: number) { super(message); }
}

/** Models sometimes emit thin spaces or no-break spaces inside numbers ("USD 412 million"); the answer check and the reader both want plain spaces. */
export function cleanText(s: string): string {
  return s
    .replace(/[\u00a0\u2007\u2009\u202f]/g, ' ')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/\u2011/g, '-')
    .trim();
}

const QUOTA = /daily free allocation|neurons|4006|quota|rate limit|too many requests/i;

function classify(status: number | undefined, text: string): LlmFailure {
  if (status === 401 || status === 403) return 'auth';
  if (status === 402 || status === 429 || QUOTA.test(text)) return 'quota';
  return 'unavailable';
}

interface ChatCompletion { choices?: { message?: { content?: string | null }; finish_reason?: string }[]; response?: string; usage?: { prompt_tokens?: number; completion_tokens?: number } }

function readCompletion(o: unknown): { text: string; p: number | null; c: number | null } {
  const r = (o ?? {}) as ChatCompletion;
  const text = r.choices?.[0]?.message?.content ?? r.response ?? '';
  return { text: typeof text === 'string' ? text : '', p: r.usage?.prompt_tokens ?? null, c: r.usage?.completion_tokens ?? null };
}

export interface ChatOpts { maxTokens: number; temperature?: number; json?: boolean; reasoning?: 'low' | 'medium' }

export async function chat(env: Env, s: AgentSettings, messages: ChatMsg[], o: ChatOpts): Promise<LlmResult> {
  const t0 = Date.now();
  if (s.provider === 'workers_ai') {
    if (!env.AI) throw new LlmError('not_configured', 'The Workers AI binding is missing');
    try {
      const input: Record<string, unknown> = { messages, max_tokens: o.maxTokens + (/gpt-oss/.test(s.model) ? 1000 : 0), temperature: o.temperature ?? 0.2 };
      if (/gpt-oss/.test(s.model)) { input.reasoning = { effort: o.reasoning ?? 'low' }; input.reasoning_effort = o.reasoning ?? 'low'; }
      if (o.json) input.response_format = { type: 'json_object' };
      const out = await (env.AI as unknown as { run(m: string, i: unknown): Promise<unknown> }).run(s.model, input);
      const r = readCompletion(out);
      const text = cleanText(r.text);
      if (!text) throw new LlmError('empty', `The model returned no text: ${JSON.stringify(out).slice(0, 400)}`);
      return { text, model: s.model, prompt_tokens: r.p, completion_tokens: r.c, ms: Date.now() - t0 };
    } catch (e) {
      if (e instanceof LlmError) throw e;
      const msg = e instanceof Error ? e.message : String(e);
      throw new LlmError(classify(undefined, msg), msg.slice(0, 300));
    }
  }
  const token = await readToken(env);
  if (!token) throw new LlmError('not_configured', 'No API token is saved for the OpenAI-compatible provider');
  if (!s.base_url) throw new LlmError('not_configured', 'No base URL is set for the OpenAI-compatible provider');
  let res: Response;
  try {
    res = await fetch(`${s.base_url.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: s.model, messages, max_tokens: o.maxTokens, temperature: o.temperature ?? 0.2, ...(o.json ? { response_format: { type: 'json_object' } } : {}) }),
      signal: AbortSignal.timeout(50_000),
    });
  } catch (e) {
    throw new LlmError('unavailable', e instanceof Error ? e.message.slice(0, 200) : 'The model server did not answer');
  }
  const raw = await res.text();
  if (!res.ok) throw new LlmError(classify(res.status, raw), `HTTP ${res.status}: ${raw.slice(0, 200)}`, res.status);
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new LlmError('unavailable', 'The model server returned something that is not JSON'); }
  const r = readCompletion(parsed);
  const text = cleanText(r.text);
  if (!text) throw new LlmError('empty', 'The model returned no text');
  return { text, model: s.model, prompt_tokens: r.p, completion_tokens: r.c, ms: Date.now() - t0 };
}

/** Embeddings always come from Workers AI, whatever chat provider is chosen, so the stored vectors and the question vectors match. */
export async function embed(env: Env, texts: string[]): Promise<number[][]> {
  if (!env.AI) throw new LlmError('not_configured', 'The Workers AI binding is missing');
  if (texts.length === 0) return [];
  if (texts.length > 100) throw new LlmError('unavailable', 'At most 100 texts per call');
  try {
    const out = (await (env.AI as unknown as { run(m: string, i: unknown): Promise<unknown> }).run(EMBEDDING_MODEL, { text: texts })) as { data?: number[][] };
    if (!out?.data || out.data.length !== texts.length) throw new LlmError('unavailable', 'The embedding model returned the wrong number of vectors');
    return out.data;
  } catch (e) {
    if (e instanceof LlmError) throw e;
    const msg = e instanceof Error ? e.message : String(e);
    throw new LlmError(classify(undefined, msg), msg.slice(0, 300));
  }
}
