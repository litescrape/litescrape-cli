import { closeSync, existsSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { Failure, mistake } from './failure.js';
import { fancy, harmless, json as asJson, message, paint } from './style.js';

const settings = { json: false, file: undefined };
const secrets = new Set();

/** Keeps a key out of everything printed or saved, even if an answer repeats it. */
export function hide(secret) {
  if (secret) secrets.add(secret);
}
const clean = (text) => [...secrets].reduce((all, secret) => all.replaceAll(secret, '[hidden]'), text);

/** The text as a person sees it in a terminal. Anywhere else it is not changed. */
export function looks(stream, text, look) {
  return fancy(stream) ? look(harmless(text), paint(stream), stream.columns) : text;
}

/** Someone who runs this with npx has no "litescrape" command. */
export const runnable = (command) => (process.env.npm_command === 'exec' ? `npx ${command}` : command);

const FRAMES = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏';
/** Shows a person that something is going on until `work` is done. */
export async function busy(text, work) {
  const { stderr } = process;
  if (settings.json || !fancy(stderr)) return work;
  const { blue, gray } = paint(stderr);
  const start = Date.now();
  let frame = 0;
  const timer = setInterval(() => {
    const seconds = Math.floor((Date.now() - start) / 1000);
    const shown = text.slice(0, stderr.columns - 10);
    stderr.write(`\r\x1b[K${blue(FRAMES[frame++ % FRAMES.length])} ${shown} ${gray(seconds ? `${seconds}s` : '')}`);
  }, 80);
  try {
    return await work;
  } finally {
    clearInterval(timer);
    stderr.write('\r\x1b[K');
  }
}

/** Before any paid call: a result that cannot be saved must not be bought. */
export function configure({ json = false, output }) {
  Object.assign(settings, { json, file: output });
  if (!output) return;
  if (existsSync(output)) throw mistake(`${output} already exists. Name another file.`);
  try {
    closeSync(openSync(output, 'wx'));
    rmSync(output);
  } catch (error) {
    throw mistake(`Cannot write ${output}: ${error.message}`);
  }
}

/** Progress, for people. With --json, one JSON object per line. */
export function note(text, data) {
  if (settings.json) console.error(clean(JSON.stringify({ progress: text, ...data })));
  else console.error(looks(process.stderr, clean(text), message));
}

/** What the command was run for: `text` for people, `data` for --json. `look` is how a terminal shows the text. */
export function result(data, text, look = message) {
  const plain = settings.json || text === undefined;
  const shown = clean(plain ? JSON.stringify(data, null, 2) : text).replace(/\n*$/, '\n');
  if (!settings.file) {
    process.stdout.write(looks(process.stdout, shown, plain ? asJson : look));
    return;
  }
  try {
    writeFileSync(settings.file, shown, { flag: 'wx' });
  } catch (error) {
    process.stdout.write(shown);
    throw new Failure(`Could not write ${settings.file}, so the result was printed: ${error.message}`, {
      code: 'file_not_written',
    });
  }
  note(`Saved to ${settings.file}`);
}

/** One line of JSON at a time, for a command that keeps running. */
export function line(data, text, look = message) {
  if (settings.json) process.stdout.write(clean(JSON.stringify(data)) + '\n');
  else process.stdout.write(looks(process.stdout, clean(text), look) + '\n');
}

export function fail(error) {
  // A file that cannot be read or written names itself in the message; anything else unexpected keeps its stack.
  const expected = error instanceof Failure || error.syscall;
  const { code = error.code ?? 'internal_error', ...details } = error.details ?? {};
  if (details.next_command) details.next_command = runnable(details.next_command);
  if (settings.json) {
    console.error(clean(JSON.stringify({ error: { code, message: error.message, ...details } })));
  } else {
    const next = details.next_command && `Next: ${details.next_command}`;
    const text = expected ? [error.message, next].filter(Boolean).join('\n') : String(error.stack);
    const cross = (said, colors) => `${colors.red('✗')} ${message(said, colors)}`;
    console.error(looks(process.stderr, clean(text), cross));
  }
  process.exitCode = error.exit ?? 1;
}
