import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { markdownOf, passing, refused, succeeded } from './api.js';
import { Failure, mistake } from './failure.js';
import { again, duration, id } from './input.js';
import { busy, note, result } from './output.js';
import { ask, refusedKey, send } from './store.js';
import { json as asJson, markdown } from './style.js';

const TRIES = 3;

/** Sends something that must happen once. Every try carries the same key, so the API does it once. */
export async function once(path, body, { 'idempotency-key': given } = {}) {
  if (given !== undefined && !/^[\x21-\x7e]{16,128}$/.test(given)) {
    throw mistake('--idempotency-key must have 16 to 128 characters, without spaces.');
  }
  const key = given ?? randomUUID();
  let unknown = false;
  for (let time = 1; ; time++) {
    const answer = await ask(path, { body, headers: { 'Idempotency-Key': key } });
    if (succeeded(answer)) return answer;
    // Stays so when a later try is refused: an earlier one may have been accepted.
    unknown ||= passing(answer) && answer.status !== 429;
    if (passing(answer) && time < TRIES) {
      await sleep(Math.min(answer.retryAfter ?? time, 30) * 1000);
      continue;
    }
    const failure = refusedKey(answer);
    if (unknown) {
      failure.message += `\nIt is not known whether this was accepted. Try again with the same idempotency key, ${key}, so that it cannot happen twice.`;
      failure.details.idempotency_key = key;
      failure.details.next_command = given ? again() : again('--idempotency-key', key);
    }
    throw failure;
  }
}

export async function submitJob(path, body, values) {
  const request = values.webhook ? { ...body, webhook_url: values.webhook } : body;
  const { body: job } = await once(`/api${path}/async`, request, values);
  result(job, job.job_id);
  note(`The job is ${job.state}. To wait for it: litescrape jobs wait ${job.job_id}`, {
    next_command: `litescrape jobs wait ${job.job_id}`,
  });
}

const LIMITS = { status: 500, results: 100 };

async function read(kind, ids) {
  const jobs = [];
  let retryAfter;
  for (let start = 0; start < ids.length; start += LIMITS[kind]) {
    const answer = await send(`/api/batch/jobs/${kind}`, { body: { job_ids: ids.slice(start, start + LIMITS[kind]) } });
    jobs.push(...answer.body.jobs);
    retryAfter = answer.retryAfter;
  }
  return { jobs, retryAfter };
}

const failed = (job) => ['failed', 'expired'].includes(job.state) || (job.error_code && !job.retryable);
const finished = (job) => job.state === 'succeeded' || failed(job);
const describe = (job) =>
  [
    job.job_id,
    job.state ?? job.error_code.replaceAll('_', ' '),
    job.state === 'failed' && `(status ${job.status_code})`,
  ]
    .filter(Boolean)
    .join('  ');
const show = (jobs) => result({ jobs }, jobs.map(describe).join('\n'));

async function get(ids) {
  const { jobs } = await read('status', ids);
  show(jobs);
  // How a job ended is an answer. An ID that names no job is not.
  if (jobs.some((job) => !job.state)) process.exitCode = 1;
}

async function wait(ids, { timeout }) {
  const until = timeout === undefined ? Infinity : Date.now() + duration(timeout, '--timeout') * 1000;
  const next_command = `litescrape jobs wait ${ids.join(' ')}`;
  const stopped = 'Stopped waiting. That does not cancel a job: it goes on, and can still use a credit.';
  const interrupt = () => {
    note(`${stopped}\nNext: ${next_command}`, { next_command });
    process.exit(1);
  };
  process.once('SIGINT', interrupt);

  const known = new Map();
  for (;;) {
    const open = ids.filter((job) => !finished(known.get(job) ?? {}));
    let pause = 15;
    try {
      const { jobs, retryAfter } = await read('status', open);
      for (const job of jobs) known.set(job.job_id, job);
      pause = retryAfter ?? pause;
    } catch (error) {
      // A poll that fails says nothing about the jobs.
      if (!error.details?.retryable) throw error;
      pause = error.details.retry_after ?? pause;
    }
    const left = ids.filter((job) => !finished(known.get(job) ?? {})).length;
    if (!left) break;
    const time = until - Date.now();
    if (time <= 0) {
      throw new Failure(`${left} of ${ids.length} not finished in time. ${stopped}`, {
        code: 'wait_timeout',
        retryable: true,
        next_command,
      });
    }
    const waiting = `Waiting for ${left} of ${ids.length}.`;
    note(`Waiting for ${left} of ${ids.length}.`, { unfinished: left });
    await busy('Checking again soon', sleep(Math.min(pause * 1000, time)));
  }
  process.off('SIGINT', interrupt);

  const jobs = ids.map((job) => known.get(job));
  show(jobs);
  if (jobs.some(failed)) process.exitCode = 1;
  if (jobs.some((job) => !failed(job))) note(`Next: litescrape jobs results ${ids.join(' ')}`);
}

async function results(ids, { json }) {
  const { jobs } = await read('results', ids);
  // A page of results has a size limit: what did not fit is read by itself.
  for (const [place, job] of jobs.entries()) {
    if (job.result_error?.error_code === 'result_page_too_large' && jobs.length > 1) {
      jobs[place] = (await send(`/api/batch/jobs/${job.job_id}`)).body;
    }
  }
  const good = (job) => job.state === 'succeeded' && !job.result_error;
  if (jobs.length === 1 && !json && !good(jobs[0])) {
    const [job] = jobs;
    if (!finished(job)) {
      throw new Failure(`The job is still ${job.state ?? 'unavailable'}.`, {
        code: 'job_not_finished',
        next_command: `litescrape jobs wait ${job.job_id}`,
      });
    }
    // A failed job is a good answer to the question how it went, so its own status and error are inside.
    const body = job.response ?? job.result_error ?? job;
    const failure = refused({ status: job.status_code ?? 0, body }, { next_command: undefined });
    failure.message = `The job failed: ${failure.message}`;
    failure.exit = 1;
    throw failure;
  }
  const text = jobs.length === 1 ? markdownOf(jobs[0].response) : undefined;
  if (text === undefined && jobs.length === 1) result({ jobs }, JSON.stringify(jobs[0].response, null, 2), asJson);
  else result({ jobs }, text, markdown);
  if (!jobs.every(good)) process.exitCode = 1;
}

export async function jobs([action, ...rest], values) {
  const actions = { get, wait, results };
  if (!Object.hasOwn(actions, action ?? '')) throw mistake('Use jobs get, jobs wait or jobs results.');
  if (values.timeout && action !== 'wait') throw mistake('--timeout is for jobs wait.');
  if (!rest.length) throw mistake('Name a job ID.');
  await actions[action]([...new Set(rest.map((job) => id(job, 'job')))], values);
}
