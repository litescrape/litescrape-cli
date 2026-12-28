import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { Failure, mistake } from './failure.js';
import { note, result } from './output.js';
import { signedIn } from './store.js';
import { good } from './style.js';

// One setting at a time, as dotenv reads them, so that text inside a multi-line value is never taken for one.
const SETTINGS =
  /^[ \t]*(?:export[ \t]+)?([\w.-]+)[ \t]*=[ \t]*("(?:\\"|[^"])*"|'(?:\\'|[^'])*'|`(?:\\`|[^`])*`|[^\r\n]*)[^\r\n]*/gm;
const NAME = 'LITESCRAPE_API_KEY';

const readText = (path) => (existsSync(path) ? readFileSync(path, 'utf8') : '');
const valueOf = (raw) =>
  (/^["'`]/.test(raw) ? raw.replace(/^(["'`])([^]*)\1$/, '$2') : raw.replace(/(^|\s)#.*/, '')).trim();

/** The text with one more line, in the text's own line endings. */
function withLine(text, line) {
  const end = text.includes('\r\n') ? '\r\n' : '\n';
  return text + (text && !text.endsWith('\n') ? end : '') + line + end;
}

function inRepository(folder) {
  const parent = dirname(folder);
  return existsSync(join(folder, '.git')) || (parent !== folder && inRepository(parent));
}

// These would point Git at another repository than the one the file is in.
const POINTERS = new Set(['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']);
const gitEnvironment = () =>
  Object.fromEntries(Object.entries(process.env).filter(([name]) => !POINTERS.has(name.toUpperCase())));

/** Asks Git a yes-or-no question. An answer that is neither stops the command: the file may not be safe. */
function git(folder, ...args) {
  const { status, stdout, stderr, error } = spawnSync('git', ['-C', folder, ...args], {
    encoding: 'utf8',
    env: gitEnvironment(),
  });
  if (status === 0) return stdout.trim() || true;
  if (status === 1) return false;
  const why =
    error?.code === 'ENOENT'
      ? 'Git is not installed or not on your PATH. Install it, then run this again.'
      : `Git answered: ${(stderr || error?.message || `status ${status}`).trim()}\nFix that, then run this again.`;
  throw new Failure(`${folder} is in a Git repository, but Git could not check it, so no key was written. ${why}`, {
    code: 'git_check_failed',
  });
}

/** Whether Git still has to be told to ignore the file. Refuses a file that Git tracks. */
function needsIgnoring(file, name) {
  const folder = dirname(file);
  if (!inRepository(folder) || git(folder, 'rev-parse', '--is-inside-work-tree') === 'false') return false;
  if (git(folder, 'ls-files', '--error-unmatch', '--', file)) {
    throw new Failure(`Git tracks ${name}, so the key could be committed. Name another file.`, {
      code: 'file_tracked',
      next_command: 'litescrape env .env.local',
    });
  }
  return !git(folder, 'check-ignore', '-q', '--', file);
}

function ignore(file, name) {
  const list = join(dirname(file), '.gitignore');
  writeFileSync(list, withLine(readText(list), basename(file)));
  if (needsIgnoring(file, name)) {
    throw new Failure(`Git does not ignore ${name}, so the key was not written. Add it to .gitignore first.`, {
      code: 'file_not_ignored',
    });
  }
  note(`Added ${basename(file)} to ${list}`);
}

export function env([name = '.env'], { overwrite, 'dry-run': dry }) {
  const { api_key } = signedIn();
  const given = resolve(name);
  if (!existsSync(dirname(given))) throw mistake(`There is no folder ${dirname(given)}.`);
  // A link is followed, because the key ends up in the file behind it.
  const file = join(realpathSync(dirname(given)), basename(given));
  const target = existsSync(file) ? realpathSync(file) : file;

  const before = readText(target);
  const values = [...before.matchAll(SETTINGS)].filter((match) => match[1] === NAME).map((match) => valueOf(match[2]));
  const present = values.some(Boolean);
  const different = values.some((value) => value && value !== api_key);
  const upToDate = values.length > 0 && values.every((value) => value === api_key);
  const write = !upToDate && (!different || Boolean(overwrite));
  const hidden = write && needsIgnoring(target, name);
  const report = { file: given, key_present: present, key_differs: different };

  if (dry) {
    const plan = write ? `Would write ${NAME} to ${given}.` : 'Would change nothing.';
    const extra = hidden ? ` Would add ${basename(target)} to .gitignore first.` : '';
    const state = present ? 'A key is already there.' : 'There is no key yet.';
    result({ ...report, would_write: write, would_ignore: hidden }, `${state} ${plan}${extra}`);
    return;
  }
  if (!write) {
    const text = different
      ? `${given} already has a different ${NAME}, so nothing was changed. Use --overwrite to replace it.`
      : `${given} already has this ${NAME}.`;
    result({ ...report, written: false }, text);
    return;
  }

  // Before the key is written, so that it is never there to be committed.
  if (hidden) ignore(target, name);
  const isNew = !existsSync(target);
  const line = `${NAME}=${api_key}`;
  const after = before.replace(SETTINGS, (setting, key) => (key === NAME ? line : setting));
  // In place, so a file that exists keeps its owner and permissions. A new one is readable by its owner only.
  writeFileSync(target, values.length ? after : withLine(before, line), { mode: 0o600 });
  if (isNew) chmodSync(target, 0o600);
  result({ ...report, written: true }, `Wrote ${NAME} to ${given}`, good);
}
