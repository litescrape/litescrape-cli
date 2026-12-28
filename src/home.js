import { emitKeypressEvents } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { question, quote } from './input.js';
import { note, runnable } from './output.js';
import { credentials } from './store.js';
import { fancy, paint } from './style.js';

// Our logo: the "l", the "s" and the name.
const LOGO = [
  ['█▙          ', '', ''],
  ['██          ', '', ''],
  ['██  ', '▗▄▄▄▖   ', '▀█  ▀   █'],
  ['██ ', '▐▛  ▜█   ', ' █  █  ▀█▀▀  ▄▀▀▀▄  ▄▀▀▀▀  ▄▀▀▀▀  █▄▀▀  ▀▀▀▀▄  █▀▀▀▄  ▄▀▀▀▄'],
  ['██ ', '▐█▙▖     ', ' █  █   █    █▀▀▀▀   ▀▀▀▄  █      █     ▄▀▀▀█  █   █  █▀▀▀▀'],
  ['██  ', '▝▜█▙▖   ', ' █  █   ▀▄▄  ▀▄▄▄▄  ▄▄▄▄▀  ▀▄▄▄▄  █     ▀▄▄▄█  █▄▄▄▀  ▀▄▄▄▄'],
  ['██   ▗▟', '▜█▙  ', '                                                █'],
  ['██  ▗█▘ ', '▐█  ', ''],
  ['▝▜██▛▘', '▗▄▟▛  ', 'The web, for your terminal and your agents.'],
];
const WIDE = 78;
const HEIGHT = 22;

async function showLogo({ blue, bold, gray }) {
  const { columns, rows } = process.stdout;
  if (columns < WIDE || rows < HEIGHT) {
    console.log(`\n  ${bold('lite')}${blue(bold('scrape'))}  ${gray(LOGO.at(-1)[2])}\n`);
    return;
  }
  console.log();
  for (const [l, s, name] of LOGO) {
    console.log(`  ${l}${blue(s)}  ${name.startsWith('The') ? gray(name) : name}`);
    // It is drawn from top to bottom, in a fifth of a second.
    await sleep(22);
  }
  console.log();
}

function choices() {
  const saved = credentials.read();
  const key = process.env.LITESCRAPE_API_KEY || saved;
  const price = key ? 'Uses your credits' : 'Free, no account needed';
  return [
    { name: 'Search the web', about: price, command: 'search', ask: 'Search for' },
    { name: 'Read a page', about: `${price}. Any page as Markdown`, command: 'scrape', ask: 'Address' },
    key
      ? { name: 'Your account', about: saved?.email ?? 'Credits left on your key', command: 'status' }
      : { name: 'Create an account', about: '2,500 free credits, or sign in', command: 'login' },
    { name: 'Set up your agents', about: 'Claude Code, Codex, Gemini CLI, OpenCode, Pi', command: 'setup' },
    { name: 'All commands', about: 'Data endpoints, jobs, monitors and more', command: '--help' },
  ];
}

/** Lets the person move through the choices. Gives back the chosen one, or nothing if they leave. */
function choose(all, start, { blue, bold, gray }) {
  const { stdin, stdout } = process;
  let at = start;
  const row = ({ name, about }, place) => {
    const here = place === at;
    const padded = name.padEnd(21);
    // One that wraps would take two lines, and the menu could not be drawn over itself.
    const shown = about.slice(0, Math.max(0, stdout.columns - 27));
    return `  ${here ? blue('❯') : ' '} ${here ? blue(bold(padded)) : padded}${gray(shown)}`;
  };
  const keys = gray('  ↑↓ move   enter choose   q quit');
  const height = all.length + 2;
  const draw = () => stdout.write(`${[...all.map(row), '', keys].map((line) => `\x1b[2K${line}`).join('\n')}\n`);
  const back = `\x1b[${height}A\r`;
  stdout.write('\x1b[?25l');
  draw();
  emitKeypressEvents(stdin);
  stdin.setRawMode(true);
  stdin.resume();
  return new Promise((resolve) => {
    const finish = (choice) => {
      stdin.off('keypress', press);
      stdin.setRawMode(false);
      stdin.pause();
      stdout.write(`${back}\x1b[J\x1b[?25h`);
      resolve(choice);
    };
    const press = (text, { name, ctrl }) => {
      if (name === 'q' || name === 'escape' || (ctrl && (name === 'c' || name === 'd'))) return finish();
      if (name === 'return' || name === 'enter') return finish(at);
      const number = Number(text);
      if (number >= 1 && number <= all.length) return finish(number - 1);
      if (name === 'up' || name === 'k') at = (at + all.length - 1) % all.length;
      else if (name === 'down' || name === 'j' || name === 'tab') at = (at + 1) % all.length;
      else return;
      stdout.write(back);
      draw();
    };
    stdin.on('keypress', press);
  });
}

export const canShowHome = () => fancy(process.stdout) && fancy(process.stdin) && fancy(process.stderr);

/** The start screen. Gives back the command to run, as if it had been typed, or nothing. */
export async function home() {
  const colors = paint(process.stdout);
  await showLogo(colors);
  const all = choices();
  let at = 0;
  for (;;) {
    at = await choose(all, at, colors);
    if (at === undefined) return undefined;
    const { ask, command } = all[at];
    if (!ask) return [command];
    const answer = await question(`  ${colors.blue('❯')} ${colors.bold(ask)}  `);
    if (answer) {
      console.error();
      return [command, answer];
    }
    // Nothing typed: back to the choices, over the line of the question.
    process.stdout.write('\x1b[1A\r\x1b[J');
  }
}

/** Shows how to run the same thing without the start screen. */
export const teach = (args) => note(`\nNext time: ${runnable(['litescrape', ...args].map(quote).join(' '))}`);
