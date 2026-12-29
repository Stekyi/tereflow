import { useCallback, useEffect, useState } from 'react';
import { api } from '../lib/api';
import type { AgentSettings, AgentStats } from '../lib/agent-types';

interface Props { t: { ok: (m: string) => void; err: (m: string) => void }; onError: (e: unknown) => void }

export function AgentAdmin({ t, onError }: Props) {
  const [s, setS] = useState<AgentSettings | null>(null);
  const [st, setSt] = useState<AgentStats | null>(null);
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [probe, setProbe] = useState<string | null>(null);

  const load = useCallback(() => {
    api.agentAdmin.settings().then(setS).catch(onError);
    api.agentAdmin.stats().then(setSt).catch(onError);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { load(); }, [load]);

  if (!s) return <div className="card"><p className="small dim">Loading&hellip;</p></div>;

  const patch = (p: Partial<AgentSettings>) => setS({ ...s, ...p });

  async function save() {
    if (!s) return;
    setBusy(true);
    try {
      setS(await api.agentAdmin.save({
        enabled: s.enabled, provider: s.provider, model: s.model, base_url: s.base_url,
        daily_user_cap: s.daily_user_cap, daily_global_cap: s.daily_global_cap, max_output_tokens: s.max_output_tokens,
      }));
      t.ok('Saved');
    } catch (e) { onError(e); }
    setBusy(false);
  }

  async function saveToken() {
    setBusy(true);
    try { setS(await api.agentAdmin.setToken(token)); setToken(''); t.ok('Token saved (encrypted)'); } catch (e) { onError(e); }
    setBusy(false);
  }

  async function test() {
    setBusy(true);
    setProbe('Testing...');
    try {
      const r = await api.agentAdmin.test();
      setProbe(r.ok ? `Working: ${r.model} answered "${r.reply}" in ${r.ms} ms` : `Failed (${r.kind}): ${r.message}`);
    } catch (e) { setProbe(null); onError(e); }
    setBusy(false);
  }

  const num = (v: string) => Number(v) || 0;

  return (
    <div className="card">
      <p className="card-title">Assistant (premium chat)</p>
      <p className="small dim" style={{ marginTop: 0 }}>
        The assistant answers from Tereflow's calculated data only and checks every number it writes against that data. It is shown to Premium members and admins.
        When the language model cannot answer (quota used up, token rotated, provider down), it falls back to a plain data answer, so the feature never goes blank.
      </p>

      <label className="row" style={{ gap: 8, alignItems: 'center', marginBottom: 10 }}>
        <input type="checkbox" checked={s.enabled} onChange={(e) => patch({ enabled: e.target.checked })} /> Assistant is on
      </label>

      <div className="field">
        <label htmlFor="ag-provider">Language model provider</label>
        <select id="ag-provider" value={s.provider} onChange={(e) => patch({ provider: e.target.value as AgentSettings['provider'] })}>
          <option value="workers_ai">Cloudflare Workers AI (free daily allowance, no token needed)</option>
          <option value="openai_compatible">OpenAI-compatible server (Hugging Face router, your own host)</option>
        </select>
      </div>
      <div className="field">
        <label htmlFor="ag-model">Model name</label>
        <input id="ag-model" value={s.model} onChange={(e) => patch({ model: e.target.value })} />
        <span className="help">Workers AI example: @cf/openai/gpt-oss-20b. For an OpenAI-compatible server use that server's model id.</span>
      </div>
      {s.provider === 'openai_compatible' && (
        <>
          <div className="field">
            <label htmlFor="ag-base">Base URL</label>
            <input id="ag-base" value={s.base_url} onChange={(e) => patch({ base_url: e.target.value })} />
            <span className="help">The server must answer POST {'{base URL}'}/chat/completions. Hugging Face: https://router.huggingface.co/v1</span>
          </div>
        </>
      )}

      <div className="row wrap" style={{ gap: 12 }}>
        <div className="field" style={{ flex: 1, minWidth: 140 }}>
          <label htmlFor="ag-ucap">Questions per member per day</label>
          <input id="ag-ucap" type="number" min={1} max={500} value={s.daily_user_cap} onChange={(e) => patch({ daily_user_cap: num(e.target.value) })} />
        </div>
        <div className="field" style={{ flex: 1, minWidth: 140 }}>
          <label htmlFor="ag-gcap">Questions in total per day</label>
          <input id="ag-gcap" type="number" min={1} max={5000} value={s.daily_global_cap} onChange={(e) => patch({ daily_global_cap: num(e.target.value) })} />
        </div>
        <div className="field" style={{ flex: 1, minWidth: 140 }}>
          <label htmlFor="ag-tok">Answer length (tokens)</label>
          <input id="ag-tok" type="number" min={200} max={2000} value={s.max_output_tokens} onChange={(e) => patch({ max_output_tokens: num(e.target.value) })} />
        </div>
      </div>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <button className="btn primary" disabled={busy} onClick={() => void save()}>Save settings</button>
        <button className="btn" disabled={busy} onClick={() => void test()}>Test the model</button>
        {probe && <span className="small">{probe}</span>}
      </div>

      <hr style={{ margin: '16px 0' }} />
      <p className="card-title">API token</p>
      <p className="small dim" style={{ marginTop: 0 }}>
        Needed only for an OpenAI-compatible provider such as Hugging Face. It is stored encrypted, never shown again, and used only by the server.
        To rotate it, paste the new token here and save. {s.has_token ? <strong>A token is saved (ends in {s.token_hint}).</strong> : 'No token is saved.'}
      </p>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <input type="password" autoComplete="off" placeholder="Paste a new token" value={token} onChange={(e) => setToken(e.target.value)} style={{ flex: 1, minWidth: 220 }} aria-label="New API token" />
        <button className="btn primary" disabled={busy || token.trim().length < 8} onClick={() => void saveToken()}>Save token</button>
        {s.has_token && <button className="btn" disabled={busy} onClick={() => void api.agentAdmin.clearToken().then((r) => { setS(r); t.ok('Token removed'); }).catch(onError)}>Remove token</button>}
      </div>

      <hr style={{ margin: '16px 0' }} />
      <p className="card-title">Knowledge and usage</p>
      {st && (
        <>
          <p className="small">
            Questions today: <strong>{st.today}</strong>. Corridor and country briefs: <strong>{st.corridors}</strong>{st.corridors_at ? ` (computed ${st.corridors_at})` : ''}.
            Indexed passages: {Object.entries(st.chunks).map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}.
          </p>
          <p className="tiny dim">The briefs and passages are rebuilt by the nightly run (<code>pipeline.cmd agent</code>). Embedding model: {s.embedding_model}.</p>
          {st.recent.length > 0 && (
            <div style={{ overflowX: 'auto' }}>
              <table className="table small">
                <thead><tr><th>When</th><th>Route</th><th>Answer</th><th>ms</th><th>Question</th></tr></thead>
                <tbody>
                  {st.recent.map((r, i) => (
                    <tr key={i} title={r.note ?? ''}><td>{r.at}</td><td>{r.route}</td><td>{r.status}</td><td>{r.ms}</td><td>{r.question}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}
