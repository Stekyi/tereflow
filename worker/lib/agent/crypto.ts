/** Encrypts the assistant's API token before it is stored. The key is derived from SESSION_SECRET, so the token is useless
 *  to anyone who can read the database but not the Worker's secrets. If SESSION_SECRET is ever rotated the stored token stops
 *  decrypting and the admin pastes it again. */
import type { Env } from '../db';

const enc = new TextEncoder();
const dec = new TextDecoder();

async function aesKey(env: Env, usage: ('encrypt' | 'decrypt')[]): Promise<CryptoKey> {
  if (!env.SESSION_SECRET) throw new Error('SESSION_SECRET is not set, so an API token cannot be stored safely');
  const base = await crypto.subtle.importKey('raw', enc.encode(env.SESSION_SECRET), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: enc.encode('tereflow-agent'), info: enc.encode('agent-token-v1') },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    usage,
  );
}

const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export async function encryptSecret(env: Env, plain: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(env, ['encrypt']), enc.encode(plain)));
  return `v1.${b64(iv)}.${b64(ct)}`;
}

export async function decryptSecret(env: Env, stored: string): Promise<string | null> {
  const [v, iv, ct] = stored.split('.');
  if (v !== 'v1' || !iv || !ct) return null;
  try {
    return dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, await aesKey(env, ['decrypt']), unb64(ct)));
  } catch {
    return null;
  }
}
