import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../lib/api';
import { useSession } from '../lib/auth';
import type { AgentLink, AgentState, AgentStatus } from '../lib/agent-types';
import FeedbackForm from './FeedbackForm';

interface Msg { role: 'user' | 'assistant'; content: string; links?: AgentLink[]; note?: string | null }

const STARTERS = [
  'What is the best business to start trading between Ghana and Nigeria?',
  'What could Kenya sell to Tanzania?',
  'How does Market Square work?',
  'Which sectors get bank credit in Ghana?',
];

/** Renders the answer with **bold** and line breaks only. Nothing from the model is ever inserted as HTML. */
function Rich({ text }: { text: string }) {
  return (
    <>
      {text.split('\n').map((line, i) => (
        <p key={i} className="ag-line">
          {line.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1$2').split(/(\*\*[^*]+\*\*)/g).map((part, j) => (part.startsWith('**') && part.endsWith('**') ? <strong key={j}>{part.slice(2, -2)}</strong> : part))}
        </p>
      ))}
    </>
  );
}

/**
 * Floating "chat with agent" button and panel. It replaces the old feedback button; feedback still has a tab here.
 * The assistant is a Premium feature: others see what it does and how to get it.
 */
export default function AgentChat() {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<'chat' | 'feedback'>('chat');
  const [status, setStatus] = useState<AgentStatus | null>(null);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [state, setState] = useState<AgentState | undefined>();
  const end = useRef<HTMLDivElement>(null);
  const { user } = useSession();
  const nav = useNavigate();

  useEffect(() => {
    if (!open) return;
    api.agent.status().then(setStatus).catch(() => setStatus(null));
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, user?.id]);

  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [msgs, busy]);

  async function ask(q: string) {
    const message = q.trim();
    if (message.length < 2 || busy) return;
    setErr(null);
    setText('');
    const history = msgs.slice(-6).map((m) => ({ role: m.role, content: m.content }));
    setMsgs((m) => [...m, { role: 'user', content: message }]);
    setBusy(true);
    try {
      const r = await api.agent.chat(message, history, state);
      setState(r.state);
      setMsgs((m) => [...m, { role: 'assistant', content: r.answer, links: r.links, note: r.mode === 'template' ? r.note : null }]);
      setStatus((s) => (s ? { ...s, left_today: r.left_today } : s));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const allowed = !!status?.allowed;

  return (
    <>
      <button type="button" className="fab fab-agent" onClick={() => { setTab('chat'); setOpen(true); }} aria-label="Chat with the Tereflow agent" title="Chat with agent">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden>
          <path d="M21 6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3v4l5-4h6a2 2 0 0 0 2-2z" strokeLinejoin="round" />
          <path d="M8 9.5h8M8 12.5h5" strokeLinecap="round" />
        </svg>
        <span className="fab-label">Agent</span>
      </button>

      {open && (
        <div className="modal-backdrop" role="presentation" onMouseDown={() => setOpen(false)}>
          <section className="modal ag-panel" role="dialog" aria-modal="true" aria-labelledby="ag-title" onMouseDown={(e) => e.stopPropagation()}>
            <div className="row between" style={{ gap: 12 }}>
              <div>
                <p className="overline" style={{ margin: 0 }}>Premium</p>
                <h2 id="ag-title" style={{ margin: '3px 0 0', fontSize: 22 }}>Tereflow agent</h2>
              </div>
              <button className="icon-btn" type="button" onClick={() => setOpen(false)} aria-label="Close">{'\u00d7'}</button>
            </div>

            <div className="row" style={{ gap: 6, margin: '12px 0' }} role="tablist">
              <button type="button" role="tab" aria-selected={tab === 'chat'} className={`chip${tab === 'chat' ? ' on' : ''}`} onClick={() => setTab('chat')}>Ask</button>
              <button type="button" role="tab" aria-selected={tab === 'feedback'} className={`chip${tab === 'feedback' ? ' on' : ''}`} onClick={() => setTab('feedback')}>Send feedback</button>
            </div>

            {tab === 'feedback' && <FeedbackForm onSent={() => setTab('chat')} />}

            {tab === 'chat' && status && status.enabled === false && <p className="small dim">The agent is switched off for now. You can still send feedback.</p>}

            {tab === 'chat' && status && status.enabled && !allowed && (
              <div className="ag-gate">
                <p style={{ marginTop: 0 }}>
                  <strong>Ask about any trade route, product, country, credit or feature in plain words.</strong> For example: &ldquo;what is the best business to start trading between Ghana and Nigeria?&rdquo;
                </p>
                <p className="small dim">
                  Answers come from Tereflow&rsquo;s own calculated trade data. Every figure is checked against that data before you see it.
                  The agent is part of Premium.
                </p>
                {status.signed_in && status.tier === 'premium' && status.tier_expires_at && <p className="small">Your premium ended on {status.tier_expires_at.slice(0, 10)}. Renew it to use the agent.</p>}
                {status.signed_in ? (
                  <button className="btn primary block" type="button" onClick={() => { setOpen(false); nav('/upgrade'); }}>See Premium</button>
                ) : (
                  <button className="btn primary block" type="button" onClick={() => { setOpen(false); nav('/join?next=/upgrade'); }}>Sign in or join free</button>
                )}
              </div>
            )}

            {tab === 'chat' && allowed && (
              <>
                <div className="ag-log" aria-live="polite">
                  {msgs.length === 0 && (
                    <div>
                      <p className="small dim" style={{ marginTop: 0 }}>Ask in plain words. Try one of these.</p>
                      <div className="row wrap" style={{ gap: 6 }}>
                        {STARTERS.map((s) => <button key={s} type="button" className="chip" onClick={() => void ask(s)}>{s}</button>)}
                      </div>
                    </div>
                  )}
                  {msgs.map((m, i) => (
                    <div key={i} className={`ag-msg ${m.role}`}>
                      {m.role === 'assistant' ? <Rich text={m.content} /> : <p className="ag-line">{m.content}</p>}
                      {m.links && m.links.length > 0 && (
                        <p className="tiny ag-links">{m.links.map((l) => <Link key={l.url} to={l.url} onClick={() => setOpen(false)}>{l.label}</Link>)}</p>
                      )}
                    </div>
                  ))}
                  {busy && <div className="ag-msg assistant"><p className="ag-line dim">Checking the data&hellip;</p></div>}
                  <div ref={end} />
                </div>
                {err && <p className="callout bad small" role="alert">{err}</p>}
                <form className="ag-input" onSubmit={(e) => { e.preventDefault(); void ask(text); }}>
                  <input value={text} maxLength={600} onChange={(e) => setText(e.target.value)} placeholder="Ask about trade, credit, partners, the marketplace" aria-label="Your question" disabled={busy} />
                  <button className="btn primary" type="submit" disabled={busy || text.trim().length < 2}>Ask</button>
                </form>
                <p className="tiny dim" style={{ margin: '6px 0 0' }}>
                  A screen of reported trade, not advice. {status ? `${status.left_today} of ${status.daily_cap} questions left today.` : ''}
                </p>
              </>
            )}
          </section>
        </div>
      )}
    </>
  );
}
