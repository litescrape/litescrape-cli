import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { API_URL, refused, request, succeeded } from './api.js';
import { Failure } from './failure.js';
import { hide } from './output.js';

const CONFIG =
  process.platform === 'win32'
    ? process.env.APPDATA || join(homedir(), 'AppData', 'Roaming')
    : process.env.XDG_CONFIG_HOME || join(homedir(), '.config');
const FOLDER = join(CONFIG, 'litescrape');

/** A small JSON file that only its owner can read. */
export function jsonFile(name) {
  const path = join(FOLDER, name);
  return {
    read() {
      try {
        return JSON.parse(readFileSync(path, 'utf8'));
      } catch {
        return null;
      }
    },
    save(value) {
      mkdirSync(FOLDER, { recursive: true, mode: 0o700 });
      // Renamed into place, so the file is never half written.
      const temporary = `${path}.${process.pid}.tmp`;
      writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
      renameSync(temporary, path);
    },
    remove() {
      rmSync(path, { force: true });
    },
  };
}

/** What another API saved is ignored, so a key only goes back to its own. */
function forThisApi(file) {
  return {
    ...file,
    read() {
      const saved = file.read();
      return saved?.api_url === API_URL ? saved : null;
    },
    save: (value) => file.save({ ...value, api_url: API_URL }),
  };
}

export const credentials = forThisApi(jsonFile('credentials.json'));
/** A login that waits for approval, so that a command that was cut short continues with the same code. */
export const pendingLogin = forThisApi(jsonFile('login.json'));

export const FREE_CREDITS = 'New accounts get 2,500 free credits, once per email.';

export function signedIn() {
  const saved = credentials.read();
  if (!saved?.api_key) {
    throw new Failure(`This needs an API key. ${FREE_CREDITS}`, {
      exit: 3,
      code: 'no_api_key',
      next_command: 'litescrape login',
    });
  }
  hide(saved.api_key);
  return saved;
}

const fromEnvironment = () => process.env.LITESCRAPE_API_KEY?.trim();
export const hasKey = () => Boolean(fromEnvironment() || credentials.read()?.api_key);

/** The key API commands use: LITESCRAPE_API_KEY if it is set, otherwise the saved one. */
export function apiKey() {
  const api_key = fromEnvironment();
  hide(api_key);
  return api_key ? { api_key, source: 'environment' } : { ...signedIn(), source: 'saved' };
}

export const ask = (path, options) => request(path, { ...options, key: apiKey().api_key });

/** Like `ask`, for a caller that only wants a good answer. */
export async function send(path, options) {
  const answer = await ask(path, options);
  if (!succeeded(answer)) throw refusedKey(answer);
  return answer;
}

/** `refused`, which also says where a key that was not accepted came from. */
export function refusedKey(answer, extra) {
  const failure = refused(answer, extra);
  if (failure.exit === 3 && apiKey().source === 'environment') {
    failure.message += ' The key comes from LITESCRAPE_API_KEY: correct it, or remove it to use the saved key.';
    delete failure.details.next_command;
  }
  return failure;
}
