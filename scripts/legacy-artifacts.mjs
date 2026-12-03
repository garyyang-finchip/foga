// Carry an earlier lock generation's artifacts forward into artifacts/legacy.json, so worlds written under that
// generation keep reading their contracts with the ABIs and runtime identities they were deployed or attached with.
//
//   node scripts/legacy-artifacts.mjs --from <earlier bundle.json> --lock <its lockedAt> --foga <its version> [--to <bundle.json>] [--out <legacy.json>]
//   node scripts/legacy-artifacts.mjs --from <earlier bundle.json> --lock <its lockedAt> --foga <its version> --check
//
// A generation keeps only what changed after it: every contract whose ABI, runtime identity, interface id, base
// contracts or link and immutable layout differs in the next generation's bundle (`--to`, by default the current
// artifacts/bundle.json), and every contract that bundle no longer has. Bytecode is left out: a legacy artifact is
// read against, never deployed. The output is deterministic, so anyone can rebuild a generation from the released
// bundle it names (`npm pack @finchip.ai/foga@<version>`, then its package/artifacts/bundle.json) and compare;
// `--check` does exactly that and exits 1 on any difference.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const from = flag("from");
const lock = flag("lock");
const foga = flag("foga");
const to = flag("to") ?? join(root, "artifacts", "bundle.json");
const out = flag("out") ?? join(root, "artifacts", "legacy.json");
const check = args.includes("--check");
if (!from || !lock || !foga) {
  console.error("usage: node scripts/legacy-artifacts.mjs --from <earlier bundle.json> --lock <its lockedAt> --foga <its version> [--to <bundle.json>] [--out <legacy.json>] [--check]");
  process.exit(2);
}

const NOTE =
  "Artifacts of earlier lock generations, for the contracts that changed after each one (scripts/legacy-artifacts.mjs). A world contract entry carries the `lock` of the generation it was deployed or attached under; an entry without one predates 2.1.3 and belongs to the oldest generation here. FOGA reads such an entry with the artifact of the first generation, from its own onwards, that carries the contract, and with the bundle's when none does: the same ABI, runtime identity and interface ids its deployment had. Bytecode is left out; legacy artifacts are never deployed.";

const readBundle = (p) => {
  const b = JSON.parse(readFileSync(p, "utf8"));
  if (b.schema !== "foga.bundle/1") throw new Error(`${p} is not a foga bundle`);
  return b;
};

// canonical JSON: sorted keys, no whitespace
const canon = (v) => {
  if (Array.isArray(v)) return `[${v.map(canon).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(",")}}`;
  return JSON.stringify(v);
};
// immutable references are keyed by AST node ids, which shift whenever any source of the compilation unit changes;
// what the doctor masks is the set of (start, length) slots
const slots = (refs) =>
  Object.values(refs ?? {})
    .flat()
    .map((s) => `${s.start}:${s.length}`)
    .sort()
    .join(",");
const links = (refs) =>
  Object.entries(refs ?? {})
    .flatMap(([file, libs]) => Object.entries(libs).map(([lib, at]) => `${file}:${lib}@${at.map((s) => `${s.start}:${s.length}`).sort().join("|")}`))
    .sort()
    .join(",");

function changedFields(a, b) {
  const why = [];
  if (canon(a.abi) !== canon(b.abi)) why.push("abi");
  if (a.runtimeIdentity !== b.runtimeIdentity) why.push("runtimeIdentity");
  if (a.interfaceId !== b.interfaceId) why.push("interfaceId");
  if (canon(a.baseContracts) !== canon(b.baseContracts)) why.push("baseContracts");
  if (links(a.deployedLinkReferences) !== links(b.deployedLinkReferences) || links(a.linkReferences) !== links(b.linkReferences)) why.push("linkReferences");
  if (slots(a.immutableReferences) !== slots(b.immutableReferences)) why.push("immutableReferences");
  return why;
}

function generation(earlier, next) {
  const contracts = {};
  const changed = {};
  for (const key of Object.keys(earlier.contracts).sort()) {
    const a = earlier.contracts[key];
    const b = next.contracts[key];
    const why = b ? changedFields(a, b) : ["removed"];
    if (!why.length) continue;
    const { bytecode: _c, deployedBytecode: _d, ...lean } = a;
    contracts[key] = lean;
    changed[key] = why;
  }
  const added = Object.keys(next.contracts).filter((k) => !earlier.contracts[k]).sort();
  const interfaceIds = {};
  for (const repo of Object.keys(earlier.interfaceIds).sort()) {
    for (const name of Object.keys(earlier.interfaceIds[repo]).sort()) {
      const a = earlier.interfaceIds[repo][name];
      const b = next.interfaceIds[repo]?.[name];
      if (b && a.computed === b.computed && a.upstream === b.upstream) continue;
      (interfaceIds[repo] ??= {})[name] = a;
    }
  }
  const repos = new Set(Object.values(contracts).map((c) => c.repo));
  const commits = {};
  for (const s of earlier.sources) if (repos.has(s.repo)) commits[s.repo] = s.commit;
  return { lock, foga, bundleHash: earlier.hash, nextBundleHash: next.hash, commits, changed, added, interfaceIds, contracts };
}

const gen = generation(readBundle(from), readBundle(to));
const existing = existsSync(out) ? JSON.parse(readFileSync(out, "utf8")) : { schema: "foga.bundle-legacy/1", note: NOTE, generations: [] };
if (existing.schema !== "foga.bundle-legacy/1") throw new Error(`${out} is not a legacy artifact file`);

if (check) {
  const have = existing.generations.find((g) => g.lock === lock);
  if (!have) {
    console.error(`${out} has no generation ${lock}`);
    process.exit(1);
  }
  if (canon(have) !== canon(gen)) {
    console.error(`generation ${lock} in ${out} differs from the one rebuilt from ${from} against ${to}`);
    process.exit(1);
  }
  console.log(`generation ${lock} (FOGA ${foga}): ${Object.keys(gen.contracts).length} contracts, identical to the one rebuilt from ${from}`);
  process.exit(0);
}

const generations = [...existing.generations.filter((g) => g.lock !== lock), gen].sort((a, b) => (a.lock < b.lock ? -1 : a.lock > b.lock ? 1 : 0));
writeFileSync(out, JSON.stringify({ schema: "foga.bundle-legacy/1", note: NOTE, generations }, null, 2) + "\n");
console.log(`wrote ${out}: generation ${lock} (FOGA ${foga}) carries ${Object.keys(gen.contracts).length} contracts; ${gen.added.length} contracts were added after it`);
