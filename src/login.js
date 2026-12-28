import { spawn } from 'node:child_process';
import { hostname } from 'node:os';
import { text as readAll } from 'node:stream/consumers';
import { setTimeout as sleep } from 'node:timers/promises';
import { passing, refused, request } from './api.js';
import { Failure, mistake } from './failure.js';
import { question } from './input.js';
import { busy, hide, note, result } from './output.js';
import { credentials, FREE_CREDITS, pendingLogin } from './store.js';
import { good } from './style.js';

const OPENERS = { win32: ['rundll32', 'url.dll,FileProtocolHandler'], darwin: ['open'] };

function openBrowser(url) {
  const [command, ...args] = OPENERS[process.platform] ?? ['xdg-open'];
  const child = spawn(command, [...args, url], { stdio: 'ignore', detached: true });
  // Without a browser here, the printed link still works on any device.
  child.on('error', () => {});
  child.unref();
}

async function startLogin() {
  const answer = await request('/api/cli/logins', { body: { name: hostname().slice(0, 60) || 'a computer' } });
  if (answer.status !== 201) throw refused(answer);
  const { device_code, user_code, url, interval, expires_in } = answer.body;
  if (!/^https?:\/\//.test(url)) throw new Failure('Litescrape sent an unexpected link.');
  const login = { device_code, user_code, url, interval, expires_at: Date.now() + expires_in * 1000 };
  pendingLogin.save(login);
  return login;
}

/** Waits for approval in the browser and returns the new key, which the API hands out once. */
async function collectKey({ device_code, interval, expires_at }) {
  while (Date.now() < expires_at) {
    const answer = await request('/api/cli/logins/key', { body: { device_code } });
    if (answer.status === 201) return answer.body;
    // Not approved yet (202), or a passing problem.
    if (answer.status !== 202 && !passing(answer)) {
      pendingLogin.remove();
      throw refused(answer);
    }
    await sleep(interval * 1000);
  }
  pendingLogin.remove();
  throw new Failure('The login was not approved in time.', { code: 'login_expired', next_command: 'litescrape login' });
}

/** " as a@example.com", or nothing for a key that came without an email. */
export const as = (email) => (email ? ` as ${email}` : '');

function done(email, text) {
  if (process.env.LITESCRAPE_API_KEY)
    note('LITESCRAPE_API_KEY is set, so commands use that key and not the saved one.');
  result({ signed_in: true, email: email ?? null }, text, good);
}

async function useKey() {
  const api_key = (
    process.stdin.isTTY ? await question('API key: ', { hidden: true }) : await readAll(process.stdin)
  ).trim();
  hide(api_key);
  if (!/^[\x21-\x7e]+$/.test(api_key)) throw mistake('That is not an API key.');
  const answer = await request('/api/keys/status', { key: api_key });
  if (answer.status !== 200) throw refused(answer, { next_command: undefined });
  const { email } = answer.body;
  credentials.save({ api_key, email });
  pendingLogin.remove();
  done(email, `Saved the key. You are signed in${as(email)}.`);
}

export async function login(rest, { 'no-browser': noBrowser, new: again, 'with-key': withKey }) {
  if (withKey) return useKey();
  const saved = credentials.read();
  if (saved && !again) {
    hide(saved.api_key);
    const answer = await request('/api/keys/status', { key: saved.api_key });
    if (answer.status === 200)
      return done(saved.email, `Already signed in${as(saved.email)}. Use --new to sign in again.`);
    // A key that is revoked or unknown needs a new login. Any other answer says nothing about the key.
    const failure = refused(answer);
    if (failure.exit !== 3) throw failure;
  }

  const waiting = pendingLogin.read();
  const pending = waiting?.expires_at > Date.now() ? waiting : await startLogin();
  const { url, user_code } = pending;
  note(`Open this link, enter your email and approve the login:\n\n  ${url}\n\nCode: ${user_code}\n\n${FREE_CREDITS}`, {
    url,
    user_code,
  });
  if (!noBrowser) openBrowser(url);
  note('Waiting for approval. If this command stops first, run it again to continue.');

  const { api_key, email } = await busy('Waiting for you to approve in the browser', collectKey(pending));
  hide(api_key);
  credentials.save({ api_key, email });
  pendingLogin.remove();
  return done(email, `Signed in${as(email)}. Run "litescrape env" in your project to write the key to .env.`);
}
