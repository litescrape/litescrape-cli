import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before, beforeEach } from 'node:test';
import { fileURLToPath } from 'node:url';

// TEST_BIN runs the same tests against an installed package.
export const BIN = process.env.TEST_BIN ?? fileURLToPath(new URL('../bin/litescrape.js', import.meta.url));

export const KEY = 'ls_test.$&-key';
export const LOGIN = {
  device_code: 'device-secret',
  user_code: 'BCDF-GHJK',
  url: 'https://litescrape.com/cli?code=BCDF-GHJK',
  expires_in: 900,
  interval: 0.01,
};
export const APPROVED = [201, { api_key: KEY, key_id: 'id', email: 'a@example.com' }];

/** A stand-in API: each path gives its answers in turn, and keeps giving the last one. */
export const api = { url: '', calls: [], answers: {} };
/** New for every test. */
export const folders = { root: '', home: '', project: '' };

/** Everything this computer knows about its own agents and key stays out of the tests. */
const clean = Object.fromEntries(
  Object.entries(process.env).filter(
    ([name]) => !/^(LITESCRAPE_|CLAUDE|CODEX|GEMINI|OPENCODE|PI_|XDG_|GIT_)/i.test(name),
  ),
);
const at = (home) => ({ HOME: home, USERPROFILE: home, APPDATA: home, XDG_CONFIG_HOME: home });

const listen = (server) => new Promise((done) => server.listen(0, '127.0.0.1', done));
const address = (server) => `http://127.0.0.1:${server.address().port}`;

const server = createServer(async (request, response) => {
  let text = '';
  for await (const chunk of request) text += chunk;
  const { method, url, headers } = request;
  const body = text ? JSON.parse(text) : undefined;
  api.calls.push({
    method,
    path: url,
    authorization: headers.authorization,
    idempotency: headers['idempotency-key'],
    body,
  });
  const queue = api.answers[url] ??
    api.answers[url.split('?')[0]] ?? [[404, { error: 'Unknown endpoint', error_code: 'not_found' }]];
  const [status, answer, extra] = queue.length > 1 ? queue.shift() : queue[0];
  if (!status) return request.socket.destroy();
  response.writeHead(status, extra).end(typeof answer === 'string' ? answer : JSON.stringify(answer));
});

before(async () => {
  await listen(server);
  server.unref();
  api.url = address(server);
});
after(() => server.close());

beforeEach(() => {
  folders.root = mkdtempSync(join(tmpdir(), 'litescrape cli '));
  folders.home = join(folders.root, 'home');
  folders.project = join(folders.root, 'my project');
  mkdirSync(folders.home);
  mkdirSync(folders.project);
  api.calls = [];
  api.answers = {
    '/api/cli/logins': [[201, LOGIN]],
    '/api/cli/logins/key': [[202, { status: 'pending' }], [503, {}], APPROVED],
    '/api/keys/status': [[200, { remaining_calls: 2500, unlimited_credits: false }]],
  };
});
afterEach(() => rmSync(folders.root, { recursive: true, force: true, maxRetries: 5 }));

const urls = () => ({
  LITESCRAPE_API_URL: api.url,
  LITESCRAPE_SEARCH_URL: `${api.url}/free-search`,
  LITESCRAPE_SCRAPE_URL: `${api.url}/free-scrape`,
});

/** An address where nothing listens. */
export async function closedApi() {
  const closed = createServer();
  await listen(closed);
  const url = address(closed);
  await new Promise((done) => closed.close(done));
  return url;
}

export const environment = () => ({ ...clean, ...at(folders.home), ...urls() });

export function run(args, { env, input = '', signal, timeout = 20_000 } = {}) {
  const options = {
    cwd: folders.project,
    env: { ...environment(), ...env },
    timeout,
  };
  return new Promise((done) => {
    const child = execFile(process.execPath, [BIN, ...args], options, (error, stdout, stderr) =>
      done({ code: error ? error.code : 0, out: stdout + stderr, stdout, stderr }),
    );
    child.stdin.end(input);
    if (signal) child.stderr.once('data', () => child.kill(signal));
  });
}

export const signIn = () => run(['login', '--no-browser']);
export const started = () => api.calls.filter((call) => call.path === '/api/cli/logins').length;
export const git = (...args) => execFileSync('git', ['-C', folders.project, ...args], { stdio: 'pipe' }).toString();
export const inProject = (name) => join(folders.project, name);
export const read = (name) => readFileSync(inProject(name), 'utf8');
export const lastCall = () => api.calls.at(-1);
export const keyed = { env: { LITESCRAPE_API_KEY: KEY } };
/** Runs a command that must work, and gives back its JSON. */
export async function answer(args, options = keyed) {
  const { code, out, stdout } = await run([...args, '--json'], options);
  assert.equal(code, 0, out);
  assert.ok(!out.includes(KEY));
  return JSON.parse(stdout);
}
/** Runs a command that must fail, and gives back its exit code and JSON error. */
export async function problem(args, options = keyed) {
  const { code, stdout, stderr } = await run([...args, '--json'], options);
  assert.equal(stdout, '');
  assert.ok(!stderr.includes(KEY));
  return { exit: code, ...JSON.parse(stderr.trim().split('\n').at(-1)).error };
}
