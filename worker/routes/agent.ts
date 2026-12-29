import { Hono } from 'hono';
import type { Env } from '../lib/db';
import { bad, json, uid } from '../lib/db';
import { isAdmin, requireAdmin } from '../lib/auth';
import { currentUser, isEntitled } from '../lib/session';
import { chat, embed, LlmError } from '../lib/agent/llm';
import { run, type Turn } from '../lib/agent/harness';
import { chunkCounts } from '../lib/agent/retrieve';
import { clearToken, loadSettings, saveSettings, saveToken, type SettingsPatch } from '../lib/agent/settings';
import type { ConvState } from '../lib/agent/entities';

/** Public side: who may chat, and the chat itself. Premium members and admins only; each has a daily cap, and there is a global cap too. */
export const agent = new Hono<{ Bindings: Env }>();
/** Admin side: settings, token, test call, embeddings for the pipeline, stats. */
export const agentAdmin = new Hono<{ Bindings: Env }>();

const today = () => new Date().toISOString().slice(0, 10);

async function used(env: Env, day: string, userId: string | null): Promise<number> {
  const r = userId
    ? await env.DB.prepare('SELECT n FROM ag_usage WHERE day = ? AND user_id = ?').bind(day, userId).first<{ n: number }>()
    : await env.DB.prepare('SELECT SUM(n) AS n FROM ag_usage WHERE day = ?').bind(day).first<{ n: number }>();
  return Number(r?.n ?? 0);
}

async function bump(env: Env, day: string, userId: string): Promise<void> {
  const r = await env.DB.prepare('UPDATE ag_usage SET n = n + 1 WHERE day = ? AND user_id = ?').bind(day, userId).run();
  if (!r.meta?.changes) await env.DB.prepare('INSERT INTO ag_usage (day, user_id, n) VALUES (?, ?, 1)').bind(day, userId).run();
}

agent.get('/status', async (c) => {
  const s = await loadSettings(c.env);
  const u = await currentUser(c.req.raw, c.env);
  const adminCall = isAdmin(c.req.raw, c.env);
  const allowed = isEntitled(u) || u?.role === 'admin' || adminCall;
  const left = allowed ? (adminCall ? s.daily_user_cap : Math.max(0, s.daily_user_cap - (await used(c.env, today(), u?.id ?? '')))) : 0;
  return json({ enabled: s.enabled, signed_in: !!u || adminCall, tier: u?.tier ?? null, tier_expires_at: u?.tier_expires_at ?? null, allowed: s.enabled && allowed, left_today: s.enabled ? left : 0, daily_cap: s.daily_user_cap }, 200, { 'cache-control': 'no-store' });
});

agent.post('/chat', async (c) => {
  const s = await loadSettings(c.env);
  if (!s.enabled) return json({ error: 'The assistant is switched off for now.' }, 503);
  const u = await currentUser(c.req.raw, c.env);
  const adminCall = isAdmin(c.req.raw, c.env);
  if (!u && !adminCall) return json({ error: 'Sign in to use the assistant.', code: 'login_required' }, 401);
  if (!adminCall && !isEntitled(u) && u?.role !== 'admin') return json({ error: 'The assistant is a Premium feature.', code: 'premium_required' }, 402);
  const userId = u?.id ?? 'admin-token';

  let body: { message?: unknown; history?: unknown; state?: unknown };
  try { body = await c.req.json(); } catch { return bad('Send JSON'); }
  const message = typeof body.message === 'string' ? body.message.trim() : '';
  if (message.length < 2) return bad('Type a question');
  if (message.length > 600) return bad('Keep the question under 600 characters');

  const day = today();
  const mine = await used(c.env, day, userId);
  if (!adminCall && mine >= s.daily_user_cap) return json({ error: `You have used today's ${s.daily_user_cap} questions. They reset at midnight UTC.`, code: 'user_cap' }, 429);
  if (!adminCall && (await used(c.env, day, null)) >= s.daily_global_cap) return json({ error: "The assistant has reached today's shared limit. Please try again tomorrow.", code: 'global_cap' }, 429);

  const history: Turn[] = Array.isArray(body.history)
    ? (body.history as unknown[]).slice(-6).filter((t): t is Turn => !!t && typeof t === 'object' && ((t as Turn).role === 'user' || (t as Turn).role === 'assistant') && typeof (t as Turn).content === 'string')
    : [];
  const state = body.state && typeof body.state === 'object' ? (body.state as ConvState) : undefined;

  let reply;
  try {
    reply = await run(c.env, s, message, history, state);
  } catch (e) {
    await c.env.DB.prepare("INSERT INTO ag_log (id, at, user_id, route, status, model, ms, steps, question, note) VALUES (?, datetime('now'), ?, 'error', 'error', NULL, 0, 0, ?, ?)")
      .bind(uid(), userId, message.slice(0, 500), (e instanceof Error ? e.message : String(e)).slice(0, 500)).run().catch(() => null);
    return json({ error: 'The assistant hit a problem. Please try again in a moment.' }, 500);
  }
  if (!adminCall) await bump(c.env, day, userId).catch(() => null);
  await c.env.DB.prepare("INSERT INTO ag_log (id, at, user_id, route, status, model, ms, steps, question, note) VALUES (?, datetime('now'), ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(uid(), userId, reply.route, reply.mode, reply.model, reply.ms, reply.attempts, message.slice(0, 500), ((reply.detail ?? reply.note) ?? '').slice(0, 500)).run().catch(() => null);
  return json({ answer: reply.answer, mode: reply.mode, route: reply.route, links: reply.links, state: reply.state, facts: reply.facts, note: reply.note, detail: adminCall ? reply.detail : undefined, left_today: Math.max(0, s.daily_user_cap - mine - 1) }, 200, { 'cache-control': 'no-store' });
});

agentAdmin.use('*', async (c, next) => {
  const denied = requireAdmin(c.req.raw, c.env);
  if (denied) return denied;
  await next();
});

agentAdmin.get('/settings', async (c) => json(await loadSettings(c.env), 200, { 'cache-control': 'no-store' }));

agentAdmin.put('/settings', async (c) => {
  let b: SettingsPatch;
  try { b = await c.req.json(); } catch { return bad('Send JSON'); }
  const err = await saveSettings(c.env, b);
  if (err) return bad(err);
  return json(await loadSettings(c.env));
});

agentAdmin.put('/token', async (c) => {
  let b: { token?: unknown };
  try { b = await c.req.json(); } catch { return bad('Send JSON'); }
  const t = typeof b.token === 'string' ? b.token.trim() : '';
  if (t.length < 8 || t.length > 400 || /\s/.test(t)) return bad('That does not look like an API token');
  await saveToken(c.env, t);
  return json(await loadSettings(c.env));
});

agentAdmin.delete('/token', async (c) => { await clearToken(c.env); return json(await loadSettings(c.env)); });

/** One tiny call with the saved settings, so a rotated token or a changed model can be checked before users meet it. */
agentAdmin.post('/test', async (c) => {
  const s = await loadSettings(c.env);
  try {
    const r = await chat(c.env, s, [{ role: 'user', content: 'Reply with exactly: ready' }], { maxTokens: 400 });
    return json({ ok: true, model: r.model, reply: r.text.slice(0, 80), ms: r.ms });
  } catch (e) {
    if (e instanceof LlmError) return json({ ok: false, kind: e.kind, message: e.message }, 200);
    return json({ ok: false, kind: 'unavailable', message: e instanceof Error ? e.message.slice(0, 200) : 'Failed' }, 200);
  }
});

/** Used by the pipeline to embed knowledge chunks with the same model the assistant uses for questions. */
agentAdmin.post('/embed', async (c) => {
  let b: { texts?: unknown };
  try { b = await c.req.json(); } catch { return bad('Send JSON'); }
  const texts = Array.isArray(b.texts) ? (b.texts as unknown[]).filter((t): t is string => typeof t === 'string').map((t) => t.slice(0, 2000)) : [];
  if (texts.length === 0 || texts.length > 100) return bad('Send 1 to 100 texts');
  try {
    return json({ vectors: await embed(c.env, texts) });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : 'Embedding failed' }, 502);
  }
});

agentAdmin.get('/stats', async (c) => {
  const day = today();
  const [recent, chunks, corr, byDay] = await Promise.all([
    c.env.DB.prepare('SELECT at, route, status, model, ms, question, note FROM ag_log ORDER BY at DESC FETCH FIRST 25 ROWS ONLY').all(),
    chunkCounts(c.env).catch(() => ({})),
    c.env.DB.prepare('SELECT COUNT(*) AS n, MAX(computed_at) AS at FROM ag_corridor').first<{ n: number; at: string | null }>(),
    c.env.DB.prepare('SELECT day, SUM(n) AS n FROM ag_usage GROUP BY day ORDER BY day DESC FETCH FIRST 14 ROWS ONLY').all(),
  ]);
  return json({ today: await used(c.env, day, null), recent: recent.results ?? [], chunks, corridors: Number(corr?.n ?? 0), corridors_at: corr?.at ?? null, by_day: byDay.results ?? [] }, 200, { 'cache-control': 'no-store' });
});
