import { useState } from 'react';
import { useLocation } from 'react-router-dom';
import { api } from '../lib/api';
import { useSession } from '../lib/auth';
import { useToast } from './ui';
import { FEEDBACK_KIND_LABEL, type FeedbackKind } from '../../shared/types';

const KINDS: FeedbackKind[] = ['problem', 'request', 'other'];

/**
 * Feedback form. Reachable without an account on purpose: asking somebody to register before they can say a page is broken is
 * how you stop being told. The route they were on is sent with the message so nobody has to reconstruct where they were.
 */
export default function FeedbackForm({ onSent }: { onSent: () => void }) {
  const [kind, setKind] = useState<FeedbackKind>('problem');
  const [message, setMessage] = useState('');
  const [contact, setContact] = useState('');
  const [sending, setSending] = useState(false);
  const { pathname } = useLocation();
  const { user } = useSession();
  const t = useToast();

  async function send() {
    const text = message.trim();
    if (text.length < 4) {
      t.err('Tell us a little more than that');
      return;
    }
    setSending(true);
    try {
      await api.sendFeedback({ kind, message: text, path: pathname, contact: user ? undefined : contact.trim() || undefined });
      t.ok('Thanks. That went through.');
      setMessage('');
      setContact('');
      onSent();
    } catch (e) {
      t.err((e as Error).message);
    } finally {
      setSending(false);
    }
  }

  return (
    <>
      <div className="row wrap" style={{ gap: 6, margin: '4px 0 12px' }}>
        {KINDS.map((k) => (
          <button key={k} type="button" className={`chip${kind === k ? ' on' : ''}`} aria-pressed={kind === k} onClick={() => setKind(k)}>
            {FEEDBACK_KIND_LABEL[k]}
          </button>
        ))}
      </div>
      <div className="field">
        <label htmlFor="feedback-message">Your message</label>
        <textarea
          id="feedback-message"
          rows={5}
          value={message}
          maxLength={2000}
          placeholder={kind === 'request' ? 'What would you want the app to do?' : kind === 'problem' ? 'What went wrong, and what were you trying to do?' : 'Anything you want to say.'}
          onChange={(e) => setMessage(e.target.value)}
        />
        <span className="help">We record the page you are on ({pathname}) so nobody has to ask.</span>
      </div>
      {!user && (
        <div className="field">
          <label htmlFor="feedback-contact">Email, if you want a reply</label>
          <input id="feedback-contact" type="email" value={contact} onChange={(e) => setContact(e.target.value)} placeholder="Optional" />
        </div>
      )}
      <button className="btn primary block" type="button" onClick={send} disabled={sending || message.trim().length < 4}>
        {sending ? 'Sending' : 'Send'}
      </button>
    </>
  );
}
