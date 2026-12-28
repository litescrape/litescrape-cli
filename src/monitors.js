import { setTimeout as sleep } from 'node:timers/promises';
import { mistake } from './failure.js';
import { confirm, duration, endpoint, id, json, parameters } from './input.js';
import { once } from './jobs.js';
import { busy, line, note, result } from './output.js';
import { send } from './store.js';
import { difference } from './style.js';

const MONTH = 30 * 24 * 60;
const BILLING = 'Every successful check uses credits like one normal request, whether or not it finds a change.';

function minutes(text) {
  const every = duration(text, '--every') / 60;
  if (every < 15 || every > MONTH || !Number.isInteger(every))
    throw mistake('--every must be from 15m to 30d, in whole minutes.');
  return every;
}

const every = (count) =>
  [
    [1440, 'd'],
    [60, 'h'],
    [1, 'm'],
  ]
    .find(([size]) => count % size === 0)
    .map((part, place) => (place ? part : count / part))
    .join('');
const fields = (data) =>
  Object.entries(data)
    .filter(([, value]) => value !== null && value !== undefined)
    .map(([name, value]) => `${name}: ${typeof value === 'object' ? JSON.stringify(value) : value}`)
    .join('\n');

function describeMonitor({
  id: monitor,
  status,
  pause_reason,
  interval_minutes,
  name,
  endpoint: path,
  parameters: sent,
}) {
  const state = pause_reason && pause_reason !== 'user' ? `${status} (${pause_reason})` : status;
  return `${monitor}  ${state}  every ${every(interval_minutes)}  ${name ?? sent?.url ?? sent?.q ?? path}`;
}

function describeCheck({ id: check, state, changed, baseline, error_code, billed, scheduled_at, completed_at }) {
  const outcome =
    state !== 'succeeded'
      ? [state, error_code].filter(Boolean).join(': ')
      : baseline
        ? 'first result'
        : changed
          ? 'changed'
          : 'no change';
  return `${check}  ${completed_at ?? scheduled_at}  ${outcome}${billed ? '  billed' : ''}`;
}

function describeDiff(diff) {
  if (!diff) return 'No difference is recorded for this check.';
  const value = (change, side) => (side in change ? JSON.stringify(change[side]) : '(nothing)');
  const lines =
    diff.type === 'text'
      ? (diff.unified ??
        [...diff.removed.map((text) => `-${text}`), ...diff.added.map((text) => `+${text}`)].join('\n'))
      : diff.changes
          .map((change) => `${change.path}: ${value(change, 'before')} -> ${value(change, 'after')}`)
          .join('\n');
  return lines + (diff.truncated ? '\n(more changed than is shown)' : '');
}

/** The settings that create and update share. */
function settings(values) {
  if (values.webhook && values['no-webhook']) throw mistake('Use --webhook or --no-webhook, not both.');
  const all = {
    name: values.name === '' ? null : values.name,
    interval_minutes: values.every === undefined ? undefined : minutes(values.every),
    compare: values.compare === undefined ? undefined : json(values.compare, '--compare'),
    condition: values.condition === undefined ? undefined : json(values.condition, '--condition'),
    notify_on: values['notify-on']?.split(',').map((event) => event.trim()),
    webhook_url: values['no-webhook'] ? null : values.webhook,
  };
  if (all.notify_on?.some((event) => event !== 'change' && event !== 'error'))
    throw mistake('--notify-on takes change, error or change,error.');
  return Object.fromEntries(Object.entries(all).filter(([, value]) => value !== undefined));
}

/** Shows a request instead of sending it, or asks first if it costs credits or cannot be undone. */
async function change(method, path, body, values, { warning, done, text }) {
  if (values['dry-run']) {
    result(
      { dry_run: true, method, path, body },
      `Would send ${method} ${path}${body ? `\n${JSON.stringify(body, null, 2)}` : ''}`,
    );
    return;
  }
  if (warning) await confirm(warning, values);
  const answer = method === 'POST' && body ? await once(path, body, values) : await send(path, { method, body });
  result(done ?? answer.body, text(answer.body));
}

const path = (monitor) => `/api/monitors/${monitor}`;

async function create([address, ...more], values) {
  if (more.length) throw mistake('Name one page.');
  if (Boolean(address) === Boolean(values.endpoint))
    throw mistake('Name a page, or use --endpoint with its parameters.');
  if (address && (values.param || values.params)) throw mistake('--param and --params need --endpoint.');
  if (!values.every) throw mistake('Say how often to check with --every, from 15m to 30d.');
  const source = address
    ? { url: address.includes('://') ? address : `https://${address}` }
    : { endpoint: endpoint(values.endpoint), parameters: parameters(values) };
  const body = { ...source, ...settings(values) };
  const checks = Math.floor(MONTH / body.interval_minutes);
  await change('POST', '/api/monitors', body, values, {
    warning: `This checks ${source.url ?? source.endpoint} every ${values.every}, about ${checks.toLocaleString('en-US')} times in 30 days, starting now, until you pause or delete it. ${BILLING}`,
    text: (monitor) =>
      `Created ${describeMonitor(monitor)}\nTo see what changed: litescrape monitors changes ${monitor.id}`,
  });
}

async function update([monitor], values) {
  const body = settings(values);
  if (!Object.keys(body).length) throw mistake('Say what to change, such as --every 6h.');
  await change('PATCH', path(monitor), body, values, { text: (updated) => `Updated ${describeMonitor(updated)}` });
}

const setStatus =
  (status, warning) =>
  ([monitor], values) =>
    change('PATCH', path(monitor), { status }, values, { warning, text: describeMonitor });

const pause = setStatus('paused');
const resume = setStatus('active', `This starts a check now and goes on with the schedule. ${BILLING}`);

const check = ([monitor], values) =>
  change('POST', `${path(monitor)}/check`, undefined, values, {
    warning: 'This checks once now. A successful check uses credits like one normal request.',
    text: (started) => `Started ${describeCheck(started)}\nTo see how it went: litescrape monitors checks ${monitor}`,
  });

const remove = ([monitor], values) =>
  change('DELETE', path(monitor), undefined, values, {
    warning: `This deletes monitor ${monitor} and its whole history. It cannot be undone.`,
    done: { id: monitor, deleted: true },
    text: () => `Deleted ${monitor}`,
  });

async function page(place, list, describe, none, { limit, cursor }, more = {}) {
  const query = new URLSearchParams({ ...more, ...(limit && { limit }), ...(cursor && { cursor }) }).toString();
  const { body } = await send(place + (query && `?${query}`));
  result(body, body[list].map(describe).join('\n') || none);
  if (body.next_cursor) note(`There are more: add --cursor ${body.next_cursor}`, { next_cursor: body.next_cursor });
}

const list = (rest, values) => page('/api/monitors', 'monitors', describeMonitor, 'There are no monitors.', values);
const checks = ([monitor], values) =>
  page(`${path(monitor)}/checks`, 'checks', describeCheck, 'There are no checks yet.', values);

async function get([monitor]) {
  const { body } = await send(path(monitor));
  result(body, fields(body));
}

async function readCheck(monitor, checkId) {
  const { body } = await send(`${path(monitor)}/checks/${checkId}`);
  return [body, `${describeCheck(body)}\n${describeDiff(body.diff)}`, difference];
}

const FOLLOW_SECONDS = 60;

/** Prints each new change until the command is stopped. A problem that may pass does not end it. */
async function follow(monitor) {
  let seen;
  for (;;) {
    let wait = FOLLOW_SECONDS;
    try {
      const answer = await send(`${path(monitor)}/checks?changed=true`);
      wait = answer.retryAfter ?? wait;
      const ids = answer.body.checks.map((found) => found.id).reverse();
      if (!seen) note('Waiting for new changes. Press Ctrl+C to stop; the monitor goes on.');
      seen ??= new Set(ids);
      for (const found of ids.filter((one) => !seen.has(one))) {
        line(...(await readCheck(monitor, found)));
        seen.add(found);
      }
    } catch (error) {
      if (!error.details?.retryable) throw error;
      wait = error.details.retry_after ?? wait;
      note(`${error.message} Trying again.`);
    }
    await busy('Watching', sleep(wait * 1000));
  }
}

async function changes([monitor, checkId], values) {
  if (values.follow) {
    if (checkId || values.output) throw mistake('--follow takes only the monitor ID.');
    await follow(monitor);
  } else if (checkId) {
    result(...(await readCheck(monitor, id(checkId, 'check'))));
  } else {
    await page(`${path(monitor)}/checks`, 'checks', describeCheck, 'No check has found a change yet.', values, {
      changed: 'true',
    });
  }
}

const SHARED = ['name', 'every', 'compare', 'condition', 'notify-on', 'webhook', 'dry-run'];
const PAGE = ['limit', 'cursor'];
// What each action does, and the options it takes besides those of every command.
const ACTIONS = {
  create: [create, [...SHARED, 'endpoint', 'param', 'params', 'idempotency-key', 'yes']],
  list: [list, PAGE],
  get: [get, []],
  update: [update, [...SHARED, 'no-webhook']],
  pause: [pause, ['dry-run']],
  resume: [resume, ['dry-run', 'yes']],
  check: [check, ['dry-run', 'yes']],
  checks: [checks, PAGE],
  changes: [changes, [...PAGE, 'follow']],
  delete: [remove, ['dry-run', 'yes']],
};

export async function monitors([action, ...rest], values) {
  if (!Object.hasOwn(ACTIONS, action ?? '')) throw mistake(`Use monitors with ${Object.keys(ACTIONS).join(', ')}.`);
  const [run, options] = ACTIONS[action];
  const wrong = Object.keys(values).find((name) => !['json', 'output', ...options].includes(name));
  if (wrong) throw mistake(`monitors ${action} does not take --${wrong}.`);
  const most = { create: 1, list: 0, changes: 2 }[action] ?? 1;
  if (rest.length > most) throw mistake('Too many arguments.');
  await run(action === 'create' || action === 'list' ? rest : [id(rest[0], 'monitor'), ...rest.slice(1)], values);
}
