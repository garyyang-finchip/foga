#!/usr/bin/env node
// Re-run the legs of a red release check that GitHub could not run, and wait for each attempt
// (.github/workflows/release-check-retry.yml).
//
//   GITHUB_TOKEN=<token with actions: write> node scripts/release-retry.mjs <owner/repo> <run id>
//
// GITHUB_API_URL (set on every Actions runner) names the API; FOGA_RETRY_POLL_S (60), FOGA_RETRY_PAUSE_S (180) and
// FOGA_RETRY_ATTEMPT_POLL_S (15) the waits: between reads of a running attempt, before a re-run, and for the new attempt.
//
// A red release check is a verdict on the program only where the program ran. Some legs never get that far: GitHub
// cannot place a macOS arm64 job ("The job was not acquired by Runner of type hosted even after multiple attempts",
// release checks #69 and #73), or a runner loses the network while the install step downloads Foundry (curl exit 56
// after two minutes of retries, #73). `verdict()` decides from one attempt's jobs: it asks for a re-run of the failed legs
// only when at least one leg passed and every leg that did not either never got a machine or failed before the program
// ran. A leg the program failed is never re-run, so the gate stays red for a person to read. At most three re-runs per
// invocation, and none past the tenth attempt of a run.

import { pathToFileURL } from "node:url";

/** The steps that run before the program does: a failure there is the machine's or the network's, not the program's. */
export const PREPARATION = /^(Set up job|Run actions\/(checkout|setup-node|download-artifact)@|Install Foundry |anvil --version$|Install the tree's tarball globally|Install the published alias globally)/;
/** Re-runs one invocation asks for, and the attempt past which nothing is re-run. */
export const RERUNS_PER_INVOCATION = 3;
export const LAST_ATTEMPT = 10;

/**
 * What to do with one attempt of a release check: `rerun` its failed legs, or `leave` it as it is, with the reason and
 * each failed leg's cause. `jobs` is the attempt's job list as the REST API gives it.
 */
export function verdict(jobs, attempt) {
  const legs = jobs.filter((j) => j.name !== "release gate");
  const passed = legs.filter((j) => j.conclusion === "success");
  const failed = legs.filter((j) => j.conclusion !== "success" && j.conclusion !== "skipped");
  const causes = failed.map((j) => {
    if (!j.runner_name) return { leg: j.name, kind: "machine", cause: "no machine: GitHub did not place the job" };
    const step = (j.steps ?? []).find((s) => s.conclusion === "failure");
    if (j.conclusion === "failure" && step && PREPARATION.test(step.name)) return { leg: j.name, kind: "machine", cause: `failed before the program ran: ${step.name}` };
    return { leg: j.name, kind: "program", cause: step ? `failed in the program: ${step.name}` : `ended ${j.conclusion}` };
  });
  if (!failed.length) return { action: "leave", reason: "no leg failed", causes };
  if (causes.some((c) => c.kind === "program")) return { action: "leave", reason: "a leg failed in the program: the gate stays red for a person to read", causes };
  if (!passed.length) return { action: "leave", reason: "no leg passed: not a matter of a machine or two", causes };
  if (attempt >= LAST_ATTEMPT) return { action: "leave", reason: `attempt ${attempt}: no re-run past attempt ${LAST_ATTEMPT}`, causes };
  return { action: "rerun", reason: `${failed.length} leg(s) GitHub could not run`, causes };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const [repo, run] = process.argv.slice(2);
  const token = process.env.GITHUB_TOKEN;
  if (!repo || !run || !token) throw new Error("usage: GITHUB_TOKEN=… node scripts/release-retry.mjs <owner/repo> <run id>");
  const base = (process.env.GITHUB_API_URL ?? "https://api.github.com").replace(/\/+$/, "");
  const seconds = (name, fallback) => Number(process.env[name] ?? fallback) * 1000;
  const [poll, pause, attemptPoll] = [seconds("FOGA_RETRY_POLL_S", 60), seconds("FOGA_RETRY_PAUSE_S", 180), seconds("FOGA_RETRY_ATTEMPT_POLL_S", 15)];
  const api = async (path, method = "GET") => {
    const r = await fetch(`${base}/repos/${repo}/${path}`, { method, headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" } });
    if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${await r.text()}`);
    return r.status === 201 || r.status === 204 ? null : r.json();
  };
  const settled = async () => {
    let w = await api(`actions/runs/${run}`);
    while (w.status !== "completed") {
      await sleep(poll);
      w = await api(`actions/runs/${run}`);
    }
    return w;
  };
  for (let reruns = 0; ; reruns++) {
    const w = await settled();
    const at = `release check #${w.run_number} (run ${run}), attempt ${w.run_attempt}`;
    if (w.conclusion !== "failure") return console.log(`${at}: ${w.conclusion}; nothing to do`);
    const { jobs } = await api(`actions/runs/${run}/attempts/${w.run_attempt}/jobs?per_page=100`);
    const v = verdict(jobs, w.run_attempt);
    for (const c of v.causes) console.log(`  ${c.leg}: ${c.cause}`);
    if (v.action !== "rerun") return console.log(`${at}: left as it is (${v.reason})`);
    if (reruns >= RERUNS_PER_INVOCATION) return console.log(`${at}: left as it is (${RERUNS_PER_INVOCATION} re-runs asked already)`);
    console.log(`${at}: ${v.reason}; re-running the failed legs in ${pause / 1000} s`);
    await sleep(pause);
    await api(`actions/runs/${run}/rerun-failed-jobs`, "POST");
    // the run shows the new attempt only a moment after the request
    for (let i = 0; i < 40; i++) {
      await sleep(attemptPoll);
      if ((await api(`actions/runs/${run}`)).run_attempt > w.run_attempt) break;
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(`release-retry: ${e?.message ?? e}`);
    process.exit(1);
  });
}
