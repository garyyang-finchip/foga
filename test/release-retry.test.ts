import assert from "node:assert/strict";
import { test } from "node:test";
// @ts-expect-error a plain ES module of the repository's scripts, without declarations
import { LAST_ATTEMPT, PREPARATION, verdict } from "../scripts/release-retry.mjs";

/**
 * The release check's retry (.github/workflows/release-check-retry.yml): which red attempts get their failed legs run
 * again. The jobs are shaped as the REST API gives them; the cases are release checks #69 and #73 as they happened.
 */
type Step = { name: string; conclusion: string | null };
type Job = { name: string; conclusion: string | null; runner_name: string | null; steps: Step[] };

const NAMES = ["linux-x64", "linux-arm64", "macos-arm64", "macos-x64", "windows-pwsh", "windows-git-bash"].flatMap((p) => [22, 24, 26].map((n) => `${p}, node ${n}`));
const PREP_STEPS = ["Set up job", "Run actions/checkout@v5", "Run actions/setup-node@v5", "Install Foundry v1.7.1 (anvil) on Linux and macOS - the release's tarball, checked against its sha256, its folder on PATH", "anvil --version", "Install the published alias globally (what `npm install -g @finchtech.ai/foga` installs)"];
const PROGRAM_STEPS = ["foga --help", "foga demo --genesis T13 (anvil started by the program, the local world, the doctor, T0-T13 with the skill worker in T3; what the Windows reports ran)", "The genesis evidence (no check failed; the chain-side checks passed; the skill worker ran)"];

const passed = (name: string): Job => ({ name, conclusion: "success", runner_name: "GitHub Actions 1", steps: [...PREP_STEPS, ...PROGRAM_STEPS].map((s) => ({ name: s, conclusion: "success" })) });
const failedAt = (name: string, step: string): Job => {
  const all = [...PREP_STEPS, ...PROGRAM_STEPS];
  const i = all.indexOf(step);
  return { name, conclusion: "failure", runner_name: "GitHub Actions 2", steps: all.map((s, k) => ({ name: s, conclusion: k < i ? "success" : k === i ? "failure" : "skipped" })) };
};
const notPlaced = (name: string, conclusion = "cancelled"): Job => ({ name, conclusion, runner_name: "", steps: [] });
const gate = (conclusion = "failure"): Job => ({ name: "release gate", conclusion, runner_name: "GitHub Actions 3", steps: [{ name: "Every leg green", conclusion }] });
const pack: Job = { name: "pack", conclusion: "success", runner_name: "GitHub Actions 0", steps: [{ name: "The published version (the alias pins it; both on the registry)", conclusion: "success" }] };
const attempt = (odd: Job[]): Job[] => [pack, ...NAMES.map((n) => odd.find((o) => o.name === n) ?? passed(n)), gate(odd.length ? "failure" : "success")];

test("release check retry: the legs GitHub could not run are run again; a leg the program failed never is", () => {
  // #73 attempt 2: seventeen legs green, macos-arm64 node 24 never placed (cancelled, no runner)
  const placed = verdict(attempt([notPlaced("macos-arm64, node 24")]), 2);
  assert.equal(placed.action, "rerun");
  assert.deepEqual(placed.causes, [{ leg: "macos-arm64, node 24", kind: "machine", cause: "no machine: GitHub did not place the job" }]);
  // #69: two legs not placed, reported as failures
  assert.equal(verdict(attempt([notPlaced("macos-arm64, node 22", "failure"), notPlaced("macos-arm64, node 24", "failure")]), 1).action, "rerun");
  // #73 attempt 1: the Foundry download cut off on one runner (curl exit 56), before the program ran
  const download = verdict(attempt([failedAt("macos-arm64, node 24", PREP_STEPS[3])]), 1);
  assert.equal(download.action, "rerun");
  assert.match(download.causes[0].cause, /^failed before the program ran: Install Foundry/);

  // the program failed on a leg: never re-run, even beside a leg that was not placed
  const demo = verdict(attempt([failedAt("windows-pwsh, node 26", PROGRAM_STEPS[1]), notPlaced("macos-arm64, node 24")]), 1);
  assert.equal(demo.action, "leave");
  assert.match(demo.reason, /failed in the program/);
  assert.deepEqual(demo.causes.map((c: { leg: string; kind: string }) => `${c.leg}: ${c.kind}`), ["macos-arm64, node 24: machine", "windows-pwsh, node 26: program"]);
  // a leg cancelled on a machine it had (a timeout in the program) is the program's
  const timeout: Job = { ...failedAt("linux-x64, node 22", PROGRAM_STEPS[1]), conclusion: "cancelled" };
  assert.equal(verdict(attempt([timeout]), 1).action, "leave");
  // every leg failed at the install: the package, not the machines
  assert.equal(verdict(NAMES.map((n) => failedAt(n, PREP_STEPS[5])).concat([gate()]), 1).action, "leave");
  // the published version not on the registry: the pack job's own step, a person reads it
  const unpublished: Job = { ...pack, conclusion: "failure", steps: [{ name: "The published version (the alias pins it; both on the registry)", conclusion: "failure" }] };
  assert.equal(verdict([unpublished, ...NAMES.map((n) => ({ name: n, conclusion: "skipped", runner_name: "", steps: [] })), gate()], 1).action, "leave");
  // nothing failed; and no re-run past the last attempt
  assert.equal(verdict(attempt([]), 1).action, "leave");
  assert.equal(verdict(attempt([notPlaced("macos-arm64, node 24")]), LAST_ATTEMPT).action, "leave");
  assert.equal(verdict(attempt([notPlaced("macos-arm64, node 24")]), LAST_ATTEMPT - 1).action, "rerun");
});

test("release check retry: the steps before the program are those of release-check.yml", async () => {
  const { readFileSync } = await import("node:fs");
  const workflow = readFileSync(".github/workflows/release-check.yml", "utf8");
  const names = [...workflow.matchAll(/^\s+- name: (.+)$/gm)].map((m) => m[1].trim());
  for (const prep of ["Install Foundry v1.7.1 (anvil) on Linux and macOS", "Install Foundry v1.7.1 (anvil) on Windows", "anvil --version", "Install the tree's tarball globally", "Install the published alias globally"]) {
    const step = names.find((n) => n.startsWith(prep));
    assert.ok(step, `release-check.yml has the step "${prep}…"`);
    assert.ok(PREPARATION.test(step!), `"${step}" counts as before the program`);
  }
  for (const program of names.filter((n) => /^foga |^npx |^The genesis evidence|^What the quickstart wrote/.test(n))) assert.ok(!PREPARATION.test(program), `"${program}" is the program`);
  // the workflow this serves names the release check by its workflow name, and leaves its own re-runs to the invocation that asked
  const retry = readFileSync(".github/workflows/release-check-retry.yml", "utf8");
  assert.match(retry, /workflows: \["release check"\]/);
  assert.match(workflow, /^name: release check$/m);
  assert.match(retry, /triggering_actor\.login != 'github-actions\[bot\]'/);
  assert.match(retry, /node scripts\/release-retry\.mjs "\$REPO" "\$RUN"/);
});

test("release check retry: against a stand-in for the API — one re-run asked, the new attempt waited for; a program failure left alone", async () => {
  const { createServer } = await import("node:http");
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const serve = async (script: (method: string, path: string) => unknown) => {
    const calls: string[] = [];
    const server = createServer((req, res) => {
      calls.push(`${req.method} ${req.url}`);
      const body = script(req.method!, req.url!);
      res.writeHead(req.method === "POST" ? 201 : 200, { "content-type": "application/json" });
      res.end(req.method === "POST" ? "" : JSON.stringify(body));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const port = (server.address() as { port: number }).port;
    return { calls, url: `http://127.0.0.1:${port}`, close: () => new Promise((r) => server.close(r)) };
  };
  const run = (url: string) =>
    promisify(execFile)(process.execPath, ["scripts/release-retry.mjs", "owner/foga", "73"], {
      env: { ...process.env, GITHUB_TOKEN: "test", GITHUB_API_URL: url, FOGA_RETRY_POLL_S: "0.05", FOGA_RETRY_PAUSE_S: "0.05", FOGA_RETRY_ATTEMPT_POLL_S: "0.05" },
      encoding: "utf8",
    });

  // attempt 2 red: one leg never placed. The re-run is asked once; attempt 3 runs, then passes.
  let attemptNo = 2;
  let reads = 0;
  const api = await serve((method, path) => {
    if (method === "POST") {
      attemptNo = 3;
      reads = 0;
      return null;
    }
    if (path.startsWith("/repos/owner/foga/actions/runs/73/attempts/")) return { jobs: attemptNo === 2 ? attempt([notPlaced("macos-arm64, node 24")]) : attempt([]) };
    reads++;
    const done = attemptNo === 2 || reads > 2;
    return { run_number: 73, run_attempt: attemptNo, status: done ? "completed" : "in_progress", conclusion: done ? (attemptNo === 2 ? "failure" : "success") : null };
  });
  try {
    const { stdout } = await run(api.url);
    assert.match(stdout, /macos-arm64, node 24: no machine/);
    assert.match(stdout, /attempt 2: 1 leg\(s\) GitHub could not run; re-running the failed legs/);
    assert.match(stdout, /attempt 3: success; nothing to do/);
    assert.deepEqual(api.calls.filter((c) => c.startsWith("POST")), ["POST /repos/owner/foga/actions/runs/73/rerun-failed-jobs"]);
  } finally {
    await api.close();
  }

  // a leg the program failed: nothing asked
  const left = await serve((_method, path) =>
    path.includes("/attempts/") ? { jobs: attempt([failedAt("linux-x64, node 24", PROGRAM_STEPS[1])]) } : { run_number: 74, run_attempt: 1, status: "completed", conclusion: "failure" },
  );
  try {
    const { stdout } = await run(left.url);
    assert.match(stdout, /linux-x64, node 24: failed in the program: foga demo/);
    assert.match(stdout, /left as it is \(a leg failed in the program/);
    assert.equal(left.calls.filter((c) => c.startsWith("POST")).length, 0);
  } finally {
    await left.close();
  }
});
