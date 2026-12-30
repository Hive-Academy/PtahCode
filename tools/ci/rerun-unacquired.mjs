// Reruns the failed jobs of a pull-request run when the only real problem is
// that no hosted runner acquired a job. See
// .github/workflows/rerun-unacquired.yml. Every string from the API is
// untrusted data: it is compared and printed, never executed.
import { pathToFileURL } from 'node:url';

const UNACQUIRED_MESSAGE = 'was not acquired by Runner';
// A person cancelled the run, or a newer push replaced it through the
// concurrency group. Such a run is never started again.
const DELIBERATE_CANCEL_MESSAGES = [
  'The run was canceled by',
  'Canceling since a higher priority waiting request',
];
const PASSING_CONCLUSIONS = new Set(['success', 'skipped', 'neutral']);
const DEFAULT_MAX_ATTEMPTS = 4;

export function decideRerun({
  runId,
  runAttempt,
  maxAttempts = DEFAULT_MAX_ATTEMPTS,
  runHeadSha,
  currentHeadShas,
  jobs,
  annotationsByJobId,
  gateJobNames,
}) {
  const refuse = (reason) => ({
    rerun: false,
    reason: `run ${runId} attempt ${runAttempt}: ${reason}`,
  });

  if (!(runAttempt < maxAttempts)) {
    return refuse(`attempt limit ${maxAttempts} reached`);
  }
  if (currentHeadShas.length === 0) return refuse('no open pull request');
  if (!currentHeadShas.includes(runHeadSha)) {
    return refuse('the pull request head moved');
  }

  const messagesOf = (job) =>
    (annotationsByJobId[job.id] ?? []).map((annotation) =>
      String(annotation.message),
    );
  for (const job of jobs) {
    if (
      messagesOf(job).some((message) =>
        DELIBERATE_CANCEL_MESSAGES.some((text) => message.includes(text)),
      )
    ) {
      return refuse(
        `job "${job.name}" was cancelled by a person or a newer run`,
      );
    }
  }

  const unacquired = [];
  for (const job of jobs) {
    if (PASSING_CONCLUSIONS.has(job.conclusion)) continue;
    // A gate job fails because a job it needs did not pass. That job is
    // judged on its own.
    if (job.conclusion === 'failure' && gateJobNames.includes(job.name)) {
      continue;
    }
    const notAcquired =
      job.conclusion === 'cancelled' &&
      !job.runner_id &&
      messagesOf(job).some((message) => message.includes(UNACQUIRED_MESSAGE));
    if (!notAcquired) {
      return refuse(`job "${job.name}" ended "${job.conclusion}"`);
    }
    unacquired.push(job.name);
  }

  if (unacquired.length === 0)
    return refuse('no job was left without a runner');
  return {
    rerun: true,
    reason: `run ${runId} attempt ${runAttempt}: no runner acquired ${unacquired.join(', ')}`,
  };
}

// A higher run id of the same workflow and head SHA is a newer run.
export function hasNewerRun(runId, runs) {
  return runs.some((run) => run.id > runId);
}

// The run still ends with the attempt that was examined.
export function isSameFinishedAttempt(run, runAttempt) {
  return run.run_attempt === runAttempt && run.status === 'completed';
}

const splitList = (value) =>
  (value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

async function main(env) {
  if (env.RUN_EVENT !== 'pull_request') {
    console.log('Not a pull_request run; nothing to do.');
    return;
  }

  const api = env.GITHUB_API_URL || 'https://api.github.com';
  const repo = `${api}/repos/${env.GITHUB_REPOSITORY}`;

  const request = async (url, method = 'GET') => {
    const response = await fetch(url, {
      method,
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${env.GITHUB_TOKEN}`,
        'x-github-api-version': '2022-11-28',
      },
    });
    if (!response.ok) {
      throw new Error(
        `${method} ${url} returned ${response.status}: ${await response.text()}`,
      );
    }
    return response;
  };

  const getAllPages = async (url, pick) => {
    const items = [];
    let next = url;
    while (next) {
      const response = await request(next);
      items.push(...pick(await response.json()));
      next = /<([^>]+)>;\s*rel="next"/.exec(
        response.headers.get('link') ?? '',
      )?.[1];
      // The token goes only to the API host. A cut list could hide a failed
      // job, so a foreign link stops the run.
      if (next && !next.startsWith(`${api}/`)) {
        throw new Error('A pagination link left the API host.');
      }
    }
    return items;
  };

  const runId = Number(env.RUN_ID);
  const runAttempt = Number(env.RUN_ATTEMPT);

  const getOpenHeadShas = async () => {
    const shas = [];
    for (const number of splitList(env.PR_NUMBERS)) {
      const pull = await (
        await request(`${repo}/pulls/${Number(number)}`)
      ).json();
      if (pull.state === 'open') shas.push(pull.head.sha);
    }
    return shas;
  };
  const currentHeadShas = await getOpenHeadShas();

  const jobs = await getAllPages(
    `${repo}/actions/runs/${runId}/attempts/${runAttempt}/jobs?per_page=100`,
    (body) => body.jobs,
  );

  const annotationsByJobId = {};
  for (const job of jobs.filter((item) => item.conclusion === 'cancelled')) {
    annotationsByJobId[job.id] = await getAllPages(
      `${repo}/check-runs/${Number(job.id)}/annotations?per_page=100`,
      (body) => body,
    );
  }

  const decision = decideRerun({
    runId,
    runAttempt,
    maxAttempts: Number(env.MAX_ATTEMPTS || DEFAULT_MAX_ATTEMPTS),
    runHeadSha: env.RUN_HEAD_SHA,
    currentHeadShas,
    jobs,
    annotationsByJobId,
    gateJobNames: splitList(env.GATE_JOBS),
  });
  // JSON.stringify keeps a job name from starting a workflow command.
  console.log(JSON.stringify(decision));

  if (!decision.rerun) return;

  const { workflow_runs: headRuns } = await (
    await request(
      `${repo}/actions/workflows/${Number(env.WORKFLOW_ID)}/runs?head_sha=${encodeURIComponent(env.RUN_HEAD_SHA)}&per_page=20`,
    )
  ).json();
  if (hasNewerRun(runId, headRuns)) {
    console.log('Skipped: a newer run of this workflow exists for this head.');
    return;
  }
  // Read the heads again: a push can arrive while the jobs are examined.
  if (!(await getOpenHeadShas()).includes(env.RUN_HEAD_SHA)) {
    console.log('Skipped: the run head is no longer a current head.');
    return;
  }
  // rerun-failed-jobs acts on the latest attempt. A person may have started
  // a newer attempt while this one was examined.
  const run = await (await request(`${repo}/actions/runs/${runId}`)).json();
  if (!isSameFinishedAttempt(run, runAttempt)) {
    console.log('Skipped: the run has a newer or unfinished attempt.');
    return;
  }
  await request(`${repo}/actions/runs/${runId}/rerun-failed-jobs`, 'POST');
  console.log('Requested a rerun of the failed jobs.');
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main(process.env).catch((error) => {
    console.error(JSON.stringify(String(error?.message ?? error)));
    process.exit(1);
  });
}
