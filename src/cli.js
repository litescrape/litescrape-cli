import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { env } from './env.js';
import { mistake } from './failure.js';
import { canShowHome, home, teach } from './home.js';
import { jobs } from './jobs.js';
import { as, login } from './login.js';
import { monitors } from './monitors.js';
import { busy, configure, fail, looks, result } from './output.js';
import { setup } from './setup.js';
import { apiKey, credentials, pendingLogin, send } from './store.js';
import { good, help } from './style.js';
import { call, scrape, search } from './web.js';

const FLAG = { type: 'boolean' };
const TEXT = { type: 'string' };
const LIST = { type: 'string', multiple: true };
const COMMON = { json: FLAG, help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' } };
const OUTPUT = { output: { type: 'string', short: 'o' } };
const ASYNC = { async: FLAG, webhook: TEXT, 'idempotency-key': TEXT };
const PARAMETERS = { param: LIST, params: TEXT };

const HELP = `Usage: litescrape <command>

Works without an account:
  search QUERY         Search the web
  scrape URL           Read a web page as Markdown

Needs an API key. New accounts get 2,500 free credits, once per email:
  login                Create an account or sign in, in your browser
  env [FILE]           Write LITESCRAPE_API_KEY to .env, or to the file you name
  status               Show which key is used and its remaining calls
  logout               Remove the key from this computer
  call ENDPOINT        Get data from any endpoint, such as google/maps
  jobs ACTION ID...    get, wait or results, for calls made with --async
  monitors ACTION      Watch pages and data for changes

Set up your coding agents:
  setup                Add the Litescrape skill to Claude Code, Codex, Gemini CLI and others

  --json               Print JSON. Errors go to stderr, also as JSON
  -o, --output FILE    Save the result to a new file
  -h, --help           Show help, also for one command: litescrape search --help
  -v, --version        Show the version

Exit codes: 0 done, 1 failed, 2 wrong input, 3 sign-in needed, 4 credits, plan or rate limit`;

const ASYNC_HELP = `  --async              Start a job and print its ID instead of waiting. Needs a key
  --webhook URL        With --async: call this URL when the job finishes. Needs a monthly plan
  --idempotency-key K  With --async: 16 to 128 characters. The same key never starts a second job`;

const READ_HELP = `Without a key this uses the free service: one call at a time, with a daily limit.
With a key it uses the paid API, and a successful call uses credits.

  --free               Use the free service, even with a key
${ASYNC_HELP}`;

/** Each command: what runs it, its options, how many arguments it takes, and its help. */
const COMMANDS = {
  search: {
    run: search,
    options: { ...OUTPUT, ...ASYNC, free: FLAG },
    most: Infinity,
    help: `Usage: litescrape search QUERY

Prints search results as Markdown.
${READ_HELP}
  --json               With a key: all fields of the results instead of Markdown`,
  },
  scrape: {
    run: scrape,
    options: { ...OUTPUT, ...ASYNC, free: FLAG },
    most: 1,
    help: `Usage: litescrape scrape URL

Prints the main content of a page as Markdown.
${READ_HELP}`,
  },
  call: {
    run: call,
    options: { ...OUTPUT, ...ASYNC, ...PARAMETERS },
    most: 1,
    help: `Usage: litescrape call ENDPOINT [--param NAME=VALUE]... [--params JSON]

Runs any endpoint in https://litescrape.com/docs and prints its JSON. A successful call uses credits.
Example: litescrape call google/search --param q="coffee grinders" --param num=5

  --param NAME=VALUE   One parameter. Write a list or an object as JSON: --param 'urls=["a","b"]'
  --params JSON        All parameters as a JSON object, or @FILE to read one. --param adds to it
${ASYNC_HELP}`,
  },
  jobs: {
    run: jobs,
    options: { ...OUTPUT, timeout: TEXT },
    most: Infinity,
    help: `Usage: litescrape jobs ACTION ID...

  get ID...            Show the state of jobs
  wait ID...           Wait until they finish. Exits with 1 if one failed
  results ID...        Print the results. They are kept for 24 hours, or 7 days on a monthly plan

  --timeout TIME       With wait: stop after a time such as 90s or 10m. The jobs go on`,
  },
  monitors: {
    run: monitors,
    options: {
      ...OUTPUT,
      ...PARAMETERS,
      endpoint: TEXT,
      every: TEXT,
      name: TEXT,
      'notify-on': TEXT,
      webhook: TEXT,
      'no-webhook': FLAG,
      compare: TEXT,
      condition: TEXT,
      'idempotency-key': TEXT,
      limit: TEXT,
      cursor: TEXT,
      follow: FLAG,
      yes: FLAG,
      'dry-run': FLAG,
    },
    most: Infinity,
    help: `Usage: litescrape monitors ACTION

  create URL --every TIME            Watch a page
  create --endpoint E --param N=V    Watch the result of an endpoint
  list                               Show your monitors
  get ID                             Show one monitor
  update ID                          Change its settings
  pause ID, resume ID                Stop or restart its schedule
  check ID                           Check once now
  checks ID                          Show its checks
  changes ID                         Show the checks that found a change
  changes ID CHECK                   Show what changed in one check
  delete ID                          Delete it and its history

Every successful check uses credits like one normal request, whether or not it finds a change.

Settings for create and update:
  --every TIME         From 15m to 30d, such as 6h
  --name TEXT          Your name for it
  --compare JSON       What counts as a change, or @FILE. {"fields":["organic_results[*].link"]}
  --condition JSON     Which changes reach the webhook, or @FILE
                       {"path":"price","operator":"less_than","value":50}
  --webhook URL        Call this URL. Needs a monthly plan. --no-webhook removes it
  --notify-on EVENTS   change (default), error, or change,error

  --yes                Do not ask before create, resume, check and delete
  --dry-run            Show what would be sent, and send nothing
  --follow             With changes: print new ones until Ctrl+C
  --limit N, --cursor  With list, checks and changes: page through them
  --idempotency-key K  With create: the same key never creates a second monitor`,
  },
  login: {
    run: login,
    options: { 'no-browser': FLAG, new: FLAG, 'with-key': FLAG },
    most: 0,
    help: `Usage: litescrape login

Creates an account or signs in, in your browser, and saves a new API key on this computer.
New accounts get 2,500 free credits, once per email.

  --no-browser         Only print the link
  --new                Sign in again, with a new key
  --with-key           Save a key you already have. Asks for it, or reads it from stdin`,
  },
  env: {
    run: env,
    options: { overwrite: FLAG, 'dry-run': FLAG },
    most: 1,
    help: `Usage: litescrape env [FILE]

Writes LITESCRAPE_API_KEY to .env, or to FILE, without printing it. Git is told to ignore the file first.

  --overwrite          Replace a different key that is already there
  --dry-run            Say what would change, and change nothing`,
  },
  status: {
    run: status,
    options: {},
    most: 0,
    help: 'Usage: litescrape status\n\nShows which key is used and its remaining calls.',
  },
  logout: {
    run: logout,
    options: {},
    most: 0,
    help: 'Usage: litescrape logout\n\nRemoves the key from this computer. It does not revoke the key.',
  },
  setup: {
    run: setup,
    options: { client: TEXT, project: FLAG, mcp: FLAG, 'mcp-key': FLAG, yes: FLAG, 'dry-run': FLAG },
    most: 1,
    help: `Usage: litescrape setup [status | undo]

Adds a short Litescrape skill to the coding agents on this computer. Shows every change and asks first.

  --client NAMES       claude-code, codex, gemini, opencode, pi (comma-separated)
  --project            Add the skill to the current project instead of for you everywhere
  --mcp                Also add our MCP server, for you everywhere. It has a free allowance
  --mcp-key            The same, but the agent sends the LITESCRAPE_API_KEY from its environment
  --yes                Do not ask
  --dry-run            Show the changes, and make none

  setup status         Show what is set up
  setup undo           Remove what setup added, and nothing else`,
  },
};

async function status() {
  const { source, email } = apiKey();
  const { body } = await busy('Checking your account', send('/api/keys/status'));
  const { unlimited_credits, remaining_calls } = body;
  const calls = unlimited_credits ? 'Unlimited' : remaining_calls.toLocaleString('en-US');
  const from =
    source === 'environment' ? 'Using the key in LITESCRAPE_API_KEY' : `Using the saved key. Signed in${as(email)}`;
  result(
    { key_source: source, email: email ?? null, unlimited_credits, remaining_calls },
    `${from}. ${calls} calls remaining.`,
    good,
  );
}

function logout() {
  const saved = credentials.read();
  credentials.remove();
  pendingLogin.remove();
  const text = saved
    ? 'Removed the key from this computer. To revoke it, go to https://litescrape.com/dashboard#keys.'
    : 'Not signed in.';
  result({ signed_in: false, removed: Boolean(saved) }, text, saved ? good : undefined);
}

function parse(argv) {
  const [name] = argv;
  if (!name || name.startsWith('-')) {
    const { values } = options(argv, COMMON);
    return { values };
  }
  if (!Object.hasOwn(COMMANDS, name)) throw mistake(`Unknown command: ${name}`, { next_command: 'litescrape --help' });
  const command = COMMANDS[name];
  const next_command = `litescrape ${name} --help`;
  const { values, positionals } = options(argv.slice(1), { ...COMMON, ...command.options }, next_command);
  if (!values.help && positionals.length > command.most) throw mistake('Too many arguments.', { next_command });
  return { command, values, positionals };
}

function options(args, all, next_command = 'litescrape --help') {
  try {
    return parseArgs({ args, options: all, allowPositionals: true });
  } catch (error) {
    throw mistake(error.message, { next_command });
  }
}

export async function main(argv) {
  // A reader that has seen enough, such as "head", is not a problem.
  process.stdout.on('error', (error) => process.exit(error.code === 'EPIPE' ? 0 : 1));
  // Before the options are known to be right, so that a mistake in them is reported in JSON too.
  configure({ json: argv.includes('--json') });
  try {
    // Someone who only types "litescrape" gets the start screen. A pipe, a script and an agent get the help.
    const typed = argv.length > 0 || !canShowHome();
    const args = typed ? argv : await home();
    if (!args) return;
    const { command, values, positionals } = parse(args);
    if (values.version) {
      console.log(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);
    } else if (values.help || !command) {
      console.log(looks(process.stdout, command?.help ?? HELP, help));
    } else {
      configure(values);
      await command.run(positionals, values);
      if (!typed) teach(args);
    }
  } catch (error) {
    fail(error);
  }
}
