import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { test } from 'node:test';
import { stripVTControlCharacters } from 'node:util';
import { harmless, markdown, paint } from '../src/style.js';
import { api, BIN, environment, folders, KEY, run } from './helpers.js';

// "script" gives a command a real terminal. Windows has nothing like it, and on macOS it takes other options.
const only = { skip: process.platform !== 'linux' && 'needs the "script" command of Linux' };

/** Runs the CLI in a terminal. Each of `keys` is typed once the text before it is on the screen. */
function inTerminal(args, keys, env) {
  const command = [process.execPath, BIN, ...args].map((word) => `'${word}'`).join(' ');
  const child = spawn('script', ['-qec', `stty cols 100 rows 40; ${command}`, '/dev/null'], {
    cwd: folders.project,
    env: { ...environment(), TERM: 'xterm-256color', ...env },
    timeout: 15_000,
  });
  let screen = '';
  let seen = 0;
  const left = [...keys];
  child.stdout.on('data', (data) => {
    screen += data;
    const at = left.length ? stripVTControlCharacters(screen).indexOf(left[0][0], seen) : -1;
    if (at < 0) return;
    seen = at + left[0][0].length;
    child.stdin.write(left.shift()[1]);
  });
  return new Promise((done) =>
    child.on('close', (code) => done({ code, screen, text: stripVTControlCharacters(screen).replaceAll('\r', '') })),
  );
}

test('the start screen runs what is chosen, and says how to do it without it', only, async () => {
  api.answers['/free-search/'] = [[200, '# tea\n\n1. [Green \\[tea\\]](https://tea.example/) · All about it\n']];
  const { code, screen, text } = await inTerminal(
    [],
    [
      ['q quit', '\r'],
      ['Search for', 'green tea\r'],
    ],
  );
  assert.equal(code, 0, text);
  assert.match(text, /Create an account[^]*1\. Green \[tea\]\n {3}https:\/\/tea\.example\/\n {3}All about it/);
  assert.match(text, /Next time: litescrape search .green tea./);
  assert.match(screen, /\x1b\[38;(5;27|2;47;107;246)m/);
  // The cursor is back.
  assert.ok(screen.lastIndexOf('\x1b[?25h') > screen.lastIndexOf('\x1b[?25l'));
});

test('the arrows move, nothing typed goes back, and q leaves', only, async () => {
  const { code, text } = await inTerminal(
    [],
    [
      ['q quit', '\x1b[B'],
      ['❯ Read a page', '\r'],
      ['Address', '\r'],
      ['q quit', 'q'],
    ],
  );
  assert.equal(code, 0, text);
  assert.deepEqual(api.calls, []);
});

test('a question stays on the screen, and NO_COLOR is followed', only, async () => {
  const { code, screen, text } = await inTerminal(['setup', '--client', 'codex'], [['[y/N]', 'n\r']], {
    NO_COLOR: '1',
  });
  assert.equal(code, 1, text);
  // After the last time the line was cleared.
  assert.match(screen.slice(screen.lastIndexOf('\x1b[0J')), /Continue\? \[y\/N\]/);
  assert.ok(!/\x1b\[[\d;]*m/.test(screen));
});

test('without a terminal there are no colors, no codes and no start screen', async () => {
  const text = '# tea\n**strong** [a](https://a.example)\n';
  api.answers['/free-search/'] = [[200, text]];
  assert.equal((await run(['search', 'tea'])).stdout, text);
  assert.match((await run([])).stdout, /^Usage: litescrape <command>/);
  assert.ok(!(await run(['nonsense'], { env: { LITESCRAPE_API_KEY: KEY } })).out.includes('\x1b'));
});

test('text from a page cannot control the terminal', () => {
  assert.equal(harmless('a\x1b[2Jb\x1b]0;title\x07c\u009b1md\r\n\te\b'), 'abcd\n\te');
});

test('Markdown is shown without its marks, and code and tables stay as they are', () => {
  const plain = paint({ isTTY: false });
  const shown = markdown('# A\n**b** <https://c.example>\n```\n**code**\n```\n| **t** |\n- one two three', plain, 13);
  assert.equal(shown, 'A\nb\nhttps://c.example\n```\n**code**\n```\n| **t** |\n• one two\n  three');
});
