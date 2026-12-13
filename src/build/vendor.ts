import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { ensureDir, exists, readJson, repoRoot, rmrf } from "../util/fs.js";
import { log } from "../util/log.js";

/**
 * A dependency an upstream repository compiles against but does not carry in its tree (a Foundry library its
 * setup script clones into lib/): pinned by commit like the repository itself, materialized under vendor/<repo>/<path>.
 */
export interface LockLib {
  path: string;
  url: string;
  commit: string;
  /** How upstream names the version it builds with (a tag, a setup script line). */
  note?: string;
}

export interface LockSource {
  erc: number;
  title: string;
  repo: string;
  url: string;
  commit: string;
  contractsRoot: string;
  upstreamToolchain: string;
  spec: { status: string; where: string; discussion: string };
  /** Libraries the contracts import that upstream fetches at build time (2.0.0: OpenZeppelin for ERC-8506). */
  libs?: LockLib[];
  /**
   * The paths materialized when the source is a part of a larger repository (3.2.0: ERC-8458, whose reference
   * implementation lives in ethereum/ERCs under assets/erc-8458): a partial, sparse checkout of the locked commit that
   * holds these paths and nothing else. Without it the whole tree is checked out.
   */
  sparse?: string[];
}

export interface VendorLock {
  schema: "foga.vendor-lock/1";
  lockedAt: string;
  note: string;
  sources: LockSource[];
}

export function loadLock(path?: string): VendorLock {
  const p = path ?? join(repoRoot(), "vendor", "LOCK.json");
  const lock = readJson<VendorLock>(p);
  if (lock.schema !== "foga.vendor-lock/1") throw new Error(`unsupported lock schema in ${p}`);
  return lock;
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

export function headCommit(dir: string): string | null {
  try {
    return git(dir, ["rev-parse", "HEAD"]);
  } catch {
    return null;
  }
}

/**
 * One-commit shallow checkout of `url` at `commit` into `dir` (GitHub serves fetches by commit id). With `sparse`, the
 * fetch leaves blobs out and the checkout materializes those paths only, so a source that is one folder of a large
 * repository costs that folder.
 */
function checkoutAt(label: string, dir: string, url: string, commit: string, sparse?: string[]): void {
  const have = exists(dir) ? headCommit(dir) : null;
  if (have === commit && sparseMatches(dir, sparse)) {
    log.step(`${label} already at ${commit.slice(0, 7)}`);
    return;
  }
  if (exists(dir)) {
    log.step(`${label}: replacing ${have ? have.slice(0, 7) : "non-git directory"} with ${commit.slice(0, 7)}`);
    rmrf(dir);
  } else {
    log.step(`${label}: fetching ${commit.slice(0, 7)}${sparse ? ` (${sparse.join(", ")})` : ""}`);
  }
  ensureDir(dir);
  git(dir, ["init", "-q"]);
  git(dir, ["remote", "add", "origin", url]);
  if (sparse) {
    git(dir, ["sparse-checkout", "set", "--no-cone", ...sparse]);
    git(dir, ["-c", "advice.detachedHead=false", "fetch", "-q", "--depth", "1", "--filter=blob:none", "origin", commit]);
  } else {
    git(dir, ["-c", "advice.detachedHead=false", "fetch", "-q", "--depth", "1", "origin", commit]);
  }
  git(dir, ["-c", "advice.detachedHead=false", "checkout", "-q", "FETCH_HEAD"]);
  const now = headCommit(dir);
  if (now !== commit) throw new Error(`${label}: expected ${commit}, got ${now}`);
  for (const p of sparse ?? []) if (!exists(join(dir, p))) throw new Error(`${label}: ${p} does not exist at ${commit}`);
}

/** Whether a checkout's sparse paths are the lock's (a full checkout matches a source without `sparse`). */
function sparseMatches(dir: string, sparse?: string[]): boolean {
  let set: string[] = [];
  try {
    if (git(dir, ["config", "--get", "core.sparseCheckout"]) === "true") set = git(dir, ["sparse-checkout", "list"]).split("\n").filter(Boolean);
  } catch {
    set = [];
  }
  const want = [...(sparse ?? [])].sort();
  return set.length === want.length && [...set].sort().every((p, i) => p === want[i]);
}

/**
 * Materialize every locked source under vendor/<repo>/ at exactly the locked commit, and the libraries a source
 * declares under vendor/<repo>/<lib path>/ at theirs (a repository whose own tree is replaced loses its libraries
 * with it and gets them again). Existing directories already at the right commit are left untouched.
 */
export function syncVendor(opts: { lockPath?: string; vendorDir?: string; only?: string[] } = {}): void {
  const lock = loadLock(opts.lockPath);
  const vendorDir = opts.vendorDir ?? join(repoRoot(), "vendor");
  ensureDir(vendorDir);
  for (const src of lock.sources) {
    if (opts.only && !opts.only.includes(src.repo)) continue;
    const dir = join(vendorDir, src.repo);
    checkoutAt(src.repo, dir, src.url, src.commit, src.sparse);
    for (const lib of src.libs ?? []) checkoutAt(`${src.repo}/${lib.path}`, join(dir, lib.path), lib.url, lib.commit);
  }
}

/** Verify that every vendored tree (and every declared library) is present and at the locked commit; returns the problems found. */
export function verifyVendor(opts: { lockPath?: string; vendorDir?: string } = {}): string[] {
  const lock = loadLock(opts.lockPath);
  const vendorDir = opts.vendorDir ?? join(repoRoot(), "vendor");
  const problems: string[] = [];
  for (const src of lock.sources) {
    const dir = join(vendorDir, src.repo);
    if (!exists(dir)) {
      problems.push(`${src.repo}: missing (run \`foga vendor sync\`)`);
      continue;
    }
    const have = headCommit(dir);
    if (have !== src.commit) problems.push(`${src.repo}: at ${have ?? "unknown"}, lock says ${src.commit}`);
    for (const p of src.sparse ?? []) if (!exists(join(dir, p))) problems.push(`${src.repo}: ${p} missing (run \`foga vendor sync\`)`);
    for (const lib of src.libs ?? []) {
      const libDir = join(dir, lib.path);
      if (!exists(libDir)) {
        problems.push(`${src.repo}/${lib.path}: missing (run \`foga vendor sync\`)`);
        continue;
      }
      const libHave = headCommit(libDir);
      if (libHave !== lib.commit) problems.push(`${src.repo}/${lib.path}: at ${libHave ?? "unknown"}, lock says ${lib.commit}`);
    }
  }
  return problems;
}
