import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { Failure, mistake } from './failure.js';
import { message, paint } from './style.js';

/** Asks on the terminal. What is typed into a hidden question is not shown. */
export function question(text, { hidden = false } = {}) {
  // The terminal draws the last line again whenever something is typed, so it has to know that line.
  const prompt = hidden ? '' : text.split('\n').at(-1);
  process.stderr.write(text.slice(0, text.length - prompt.length));
  const output = hidden ? new Writable({ write: (chunk, encoding, done) => done() }) : process.stderr;
  const terminal = createInterface({ input: process.stdin, output, terminal: true });
  return new Promise((resolve) => {
    terminal.once('close', () => {
      if (hidden) process.stderr.write('\n');
      resolve('');
    });
    terminal.question(prompt, (answer) => {
      resolve(answer.trim());
      terminal.close();
    });
  });
}

/** Asks before anything that costs credits, deletes something or changes other programs. */
export async function confirm(text, { yes }) {
  if (yes) return;
  if (!process.stdin.isTTY) {
    throw mistake(`${text}\nThis needs a yes. Without a terminal, add --yes.`, {
      code: 'confirmation_needed',
      next_command: again('--yes'),
    });
  }
  const colors = paint(process.stderr);
  const asked = `${message(text, colors)}\n${colors.blue('?')} ${colors.bold('Continue?')} ${colors.gray('[y/N]')} `;
  if (!/^y(es)?$/i.test(await question(asked))) {
    throw new Failure('Nothing was changed.', { code: 'cancelled' });
  }
}

export const quote = (word) => {
  if (/^[\w./:=@,+-]+$/.test(word)) return word;
  return process.platform === 'win32' ? `"${word.replaceAll('"', '\\"')}"` : `'${word.replaceAll("'", "'\\''")}'`;
};
/** This same command, with more options. */
export const again = (...options) => ['litescrape', ...process.argv.slice(2), ...options].map(quote).join(' ');

/** JSON given on the command line, or in a file as @file. */
export function json(text, option) {
  const file = text.startsWith('@') && text.slice(1);
  try {
    // Windows tools may start a file with a byte order mark.
    return JSON.parse(file ? readFileSync(file, 'utf8').replace(/^\uFEFF/, '') : text);
  } catch (error) {
    if (error.syscall) throw mistake(`Could not read ${file}: ${error.message}`);
    throw mistake(`${option} is not valid JSON${file ? ` in ${file}` : ''}: ${error.message}`);
  }
}

/**
 * Request parameters. The API reads numbers and booleans in text, as it does in a URL, so text is always right: turning
 * "1" into a number here would break a parameter that is text. Lists and objects have no text form, and are parsed.
 */
export function parameters({ param = [], params }) {
  const all = params === undefined ? {} : json(params, '--params');
  if (all === null || typeof all !== 'object' || Array.isArray(all)) throw mistake('--params must be a JSON object.');
  const given = new Set();
  for (const pair of param) {
    const [, name, value] = /^([^=]+)=([^]*)$/.exec(pair) ?? [];
    if (!name) throw mistake(`--param needs name=value, not ${pair}`);
    if (given.has(name)) throw mistake(`--param ${name} is given twice. For a list, use --param '${name}=["a","b"]'.`);
    given.add(name);
    let parsed = value;
    if (/^\s*[[{]/.test(value)) {
      try {
        parsed = JSON.parse(value);
      } catch {
        // Text that only looks like JSON.
      }
    }
    all[name] = parsed;
  }
  return all;
}

/** "google/search" for the API. Git Bash on Windows turns a leading slash into a folder, so the slash is optional. */
export function endpoint(text) {
  if (/^[a-z]:[\\/]/i.test(text))
    throw mistake(`Your shell turned the endpoint into ${text}. Write it without the first slash: google/search`);
  const path = text.replace(/^\/?(api\/)?/, '/');
  if (!/^(\/[\w-]+){2,}$/.test(path) || /^\/(account|batch|billing|cli|feedback|keys|monitors|partner)\//.test(path)) {
    throw mistake(`${text} is not a data endpoint. See https://litescrape.com/docs for all of them.`);
  }
  if (path.endsWith('/async')) throw mistake('Leave out /async and add --async.');
  return path;
}

const UNITS = { s: 1, m: 60, h: 3600, d: 86400 };
/** "90s", "15m", "6h" or "30d", in seconds. */
export function duration(text, option) {
  const [, amount, unit] = /^(\d+(?:\.\d+)?)([smhd])$/.exec(text) ?? [];
  if (!amount) throw mistake(`${option} needs a number and a unit, such as 90s, 15m, 6h or 1d.`);
  return Number(amount) * UNITS[unit];
}

export function id(text, kind) {
  const plain = text?.replaceAll('-', '').toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(plain ?? '')) throw mistake(text ? `${text} is not a ${kind} ID.` : `Name a ${kind} ID.`);
  return plain;
}
