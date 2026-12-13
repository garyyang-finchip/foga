import { Interface } from "ethers";
import { relative } from "node:path";
import { loadBundle } from "../bundle/load.js";
import { artifactAt, generationOfBundleHash, interfaceRecordAt, interfacesAt, legacyGenerationOf } from "../bundle/legacy.js";
import type { Bundle } from "../bundle/types.js";
import { runtimeIdentity } from "../util/bytecode.js";
import { loadGenesisEvidence, semanticVerdicts, type GenesisEvidenceFile } from "./semantic.js";
import { loadLoopDEvidence, loopDVerdicts, type LoopDRow } from "./loop-d.js";
import type { LoopDEvidence } from "../demo/evidence.js";
import { readJson, repoRoot, writeJson } from "../util/fs.js";
import { log } from "../util/log.js";
import { rpcLabel } from "../util/rpc.js";
import type { WorldFile } from "../world/types.js";
import { READOUTS, WIRING_CHECKS } from "./checks.js";
import { buildProbePlan, executeProbeLive, type ProbePlan, type ProbeResults } from "./probe.js";

export type Verdict = "Pass" | "Fail" | "Unknown" | "NotTested" | "NotApplicable";

export interface CheckResult {
  layer: 1 | 2 | 3 | 4 | 5 | "D";
  subject: string;
  check: string;
  verdict: Verdict;
  expected?: string;
  actual?: string;
  detail?: string;
}

export interface DoctorReport {
  schema: "foga.doctor-report/1";
  at: string;
  /** `generations` (3.0.0): the world's contract entries per lock generation they were written under ("before 2.1.3" without one). */
  world: { worldId: string; name: string; network: string; chainId: number; mode: string; bundleHash: string | null; generations?: Record<string, number> };
  /** `rpc`: the endpoint by its scheme and host (2.1.4, util/rpc.ts): a report is pasted and committed, a key must not travel with it. */
  source: { rpc: string; collectedAt: string; mode: "live" | "replay" };
  chain: { chainId: number | null; blockNumber: number | null };
  bundleHash: string;
  layers: Record<string, string>;
  results: CheckResult[];
  readouts: { subject: string; fn: string; value: string }[];
  summary: Record<Verdict, number>;
  /** 3.0.0: the Fail lines that are known — an entry deployed from another revision than the locked source (`deployedRevision`). */
  knownFails?: string[];
  perContract: Record<string, { address: string; layer1: Verdict; layer2: Verdict; layer3: Verdict; layer4: Verdict }>;
}

export interface DoctorOptions {
  worldPath: string;
  rpc?: string;
  outPath?: string;
  bundlePath?: string;
  /** Write the probe plan here instead of executing it. */
  exportProbePath?: string;
  /** Evaluate previously collected probe results instead of calling an RPC. */
  importResultsPath?: string;
  /** A genesis evidence file (`foga genesis run --out`): layer 5 is evaluated from it. */
  genesisPath?: string;
  /** Print only the layer-5 table and the summary (a second pass after the genesis). */
  quiet?: boolean;
  /** A loop D evidence file (`foga demo --loop-d`, `foga loop-d run`): the Loop D verdicts are added beside layer 5. */
  loopDPath?: string;
  /** A second loop D evidence file (another model): the model-agnostic verdict compares the two. */
  loopDComparePath?: string;
}

const LAYERS: Record<string, string> = {
  "1": "chain and code: the address holds code on the expected chain",
  "2": "interfaces: ERC-165 declarations against the interfaces the contract is built from",
  "3": "version match: runtime code (metadata stripped, library/immutable slots masked) equals the locked build",
  "4": "configuration and permissions: dependency addresses and authority slots match the world",
  "5": "semantic validation: success, rejection, signature, proof and recovery cases, from the genesis evidence (foga genesis run; pass it with --genesis)",
  D: "Loop D: an unscripted run judged by its records — every operation under an allowed decision, refusals that broadcast nothing, the budget books, the operator key's transactions, the demander's cases, recovery, the entrances (foga demo --loop-d; pass the evidence with --loop-d)",
};

function worst(a: Verdict, b: Verdict): Verdict {
  const order: Verdict[] = ["Fail", "Unknown", "Pass", "NotTested", "NotApplicable"];
  return order.indexOf(a) <= order.indexOf(b) ? a : b;
}

function fmt(v: unknown): string {
  if (typeof v === "bigint") return v.toString();
  if (Array.isArray(v)) return `[${v.map(fmt).join(", ")}]`;
  return String(v);
}

function same(expected: unknown, actual: unknown): boolean {
  return fmt(expected).toLowerCase() === fmt(actual).toLowerCase();
}

function decodeBool(hex: string | undefined): boolean {
  if (!hex || hex === "0x" || hex.length < 66) return false;
  return BigInt(hex.slice(0, 66)) === 1n;
}

export function loadWorldFile(path: string): WorldFile {
  const world = readJson<WorldFile>(path);
  if (world.schema !== "foga.world/1") throw new Error(`${path} is not a world file (schema ${String(world.schema)}); use \`foga world attach\` for a config, or --attach`);
  return world;
}

export function evaluate(world: WorldFile, bundle: Bundle, plan: ProbePlan, probe: ProbeResults, mode: "live" | "replay", genesis?: GenesisEvidenceFile, loopD?: { evidence: LoopDEvidence; compare?: LoopDEvidence }): DoctorReport {
  const results: CheckResult[] = [];
  const readouts: DoctorReport["readouts"] = [];
  const perContract: DoctorReport["perContract"] = {};
  const expectations = (world.wiring?.expectations as Record<string, string> | undefined) ?? {};
  const r = (key: string) => probe.results[key];
  const hexOf = (key: string): string | undefined => {
    const o = r(key);
    return o && "result" in o ? o.result : undefined;
  };

  const chainHex = hexOf("chainId");
  const chainId = chainHex ? Number(BigInt(chainHex)) : null;
  const blockHex = hexOf("blockNumber");
  const blockNumber = blockHex ? Number(BigInt(blockHex)) : null;
  results.push({ layer: 1, subject: "world", check: "chainId", verdict: chainId === null ? "Unknown" : chainId === world.chainId ? "Pass" : "Fail", expected: String(world.chainId), actual: chainId === null ? "(no answer)" : String(chainId) });
  if (world.bundleHash && world.bundleHash !== bundle.hash) {
    const gen = generationOfBundleHash(bundle, world.bundleHash);
    results.push(
      gen
        ? { layer: 3, subject: "world", check: "bundleHash", verdict: "Pass", expected: world.bundleHash, actual: bundle.hash, detail: `world was written with the bundle of the ${gen.lock} lock (FOGA ${gen.foga}); its contracts that changed since are judged against that lock's artifacts (artifacts/legacy.json), the others against the current bundle` }
        : { layer: 3, subject: "world", check: "bundleHash", verdict: "Unknown", expected: world.bundleHash, actual: bundle.hash, detail: "world was deployed from a different bundle build; layer-3 verdicts compare against the current bundle" },
    );
  }
  if (plan.bundleHash !== bundle.hash) {
    results.push({ layer: 3, subject: "probe", check: "bundleHash", verdict: "Unknown", expected: bundle.hash, actual: plan.bundleHash, detail: "probe plan was built from another bundle" });
  }

  for (const [id, entry] of Object.entries(world.contracts)) {
    const address = entry.address;
    // the artifact the entry is read with: its lock generation's when the contract changed since (bundle/legacy.ts)
    const art = entry.bundleKey ? artifactAt(bundle, entry.bundleKey, entry.lock) : undefined;
    const legacy = entry.bundleKey ? legacyGenerationOf(bundle, entry.bundleKey, entry.lock) : undefined;
    const legacyNote = legacy ? `; judged against the ${legacy.lock} lock (FOGA ${legacy.foga}): the entry predates the contract's current revision` : "";
    const codeOutcome = r(`code:${id}`);
    let l1: Verdict;
    let code = "0x";
    if (!codeOutcome) l1 = "NotTested";
    else if ("error" in codeOutcome) l1 = "Unknown";
    else {
      code = codeOutcome.result;
      l1 = code !== "0x" ? "Pass" : "Fail";
    }
    results.push({ layer: 1, subject: id, check: "code", verdict: l1, actual: l1 === "Pass" ? `${(code.length - 2) / 2} bytes` : codeOutcome && "error" in codeOutcome ? codeOutcome.error : "no code at address" });
    if (l1 !== "Pass") {
      perContract[id] = { address, layer1: l1, layer2: "NotTested", layer3: "NotTested", layer4: "NotTested" };
      continue;
    }

    let l2: Verdict = "NotApplicable";
    if (!art && id === "identity8004" && r(`iface:${id}:erc165`)) {
      const erc165 = decodeBool(hexOf(`iface:${id}:erc165`));
      const erc721 = decodeBool(hexOf(`iface:${id}:ERC721`));
      l2 = erc165 && erc721 ? "Pass" : "Fail";
      results.push({ layer: 2, subject: id, check: "supportsInterface(0x01ffc9a7)", verdict: erc165 ? "Pass" : "Fail" });
      results.push({ layer: 2, subject: id, check: "supportsInterface(ERC-721 0x80ac58cd)", verdict: erc721 ? "Pass" : "Fail", detail: "the ERC-8004 Identity Registry is an ERC-721 registry; FOGA does not build it, so this is the only interface check available" });
    } else if (!art) {
      results.push({ layer: 2, subject: id, check: "supportsInterface", verdict: "Unknown", detail: "no bundle key for this address" });
      l2 = "Unknown";
    } else if (!r(`iface:${id}:erc165`)) {
      results.push({ layer: 2, subject: id, check: "supportsInterface", verdict: "NotApplicable", detail: "contract does not expose ERC-165" });
    } else {
      const erc165 = decodeBool(hexOf(`iface:${id}:erc165`));
      l2 = erc165 ? "Pass" : "Fail";
      results.push({ layer: 2, subject: id, check: "supportsInterface(0x01ffc9a7)", verdict: l2 });
      const repoIfaces = interfacesAt(bundle, art.repo, entry.lock);
      const expected = new Set(art.baseContracts.filter((b) => repoIfaces.some((i) => i.name === b)));
      const declared: string[] = [];
      for (const iface of repoIfaces) {
        const ok = decodeBool(hexOf(`iface:${id}:${iface.name}`));
        if (ok) declared.push(`${iface.name}=${iface.interfaceId}`);
        if (expected.has(iface.name)) {
          const published = interfaceRecordAt(bundle, art.repo, iface.name, entry.lock)?.upstream != null;
          const v: Verdict = ok ? "Pass" : published ? "Fail" : "Unknown";
          l2 = worst(l2, v);
          results.push({
            layer: 2,
            subject: id,
            check: `supportsInterface(${iface.name})`,
            verdict: v,
            expected: iface.interfaceId ?? undefined,
            detail: ok
              ? legacy
                ? legacyNote.slice(2)
                : undefined
              : published
                ? entry.deployedRevision
                  ? `known: deployed from ${entry.deployedRevision}; the interface id in the locked source may differ from the one that revision declares`
                  : "built from a published interface but does not declare it"
                : "built from this interface but does not declare it; upstream publishes no id for it, so this is a design choice rather than a defect",
          });
        }
      }
      if (declared.length) results.push({ layer: 2, subject: id, check: "declared", verdict: "Pass", actual: declared.join(", "), detail: "interfaces of the same repository the contract reports as supported" });
    }

    let l3: Verdict;
    if (!art && id === "identity8004") {
      l3 = "NotApplicable";
      results.push({ layer: 3, subject: id, check: "runtimeIdentity", verdict: l3, detail: "official ERC-8004 registry, not built by FOGA; no locked build to compare against" });
    } else if (!art) {
      l3 = "Unknown";
      results.push({ layer: 3, subject: id, check: "runtimeIdentity", verdict: l3, detail: "no bundle key" });
    } else {
      const onChain = runtimeIdentity(code, art.deployedLinkReferences, art.immutableReferences);
      l3 = onChain === art.runtimeIdentity ? "Pass" : "Fail";
      results.push({
        layer: 3,
        subject: id,
        check: "runtimeIdentity",
        verdict: l3,
        expected: art.runtimeIdentity,
        actual: onChain,
        detail: (l3 === "Fail" ? (entry.deployedRevision ? `known: deployed from ${entry.deployedRevision}; bundle is built from the locked commit` : "runtime code differs from the locked build") : `${art.runtimeCodeSize} bytes, ${art.compiler}`) + legacyNote,
      });
    }
    // 3.2.0: a proxy delegates to the implementation its entry names, and that implementation is the locked build
    if (entry.implementation) {
      const slot = r(`impl:${id}:slot`);
      const implCode = r(`impl:${id}:code`);
      const want = entry.implementation.address.toLowerCase();
      if (!slot || !implCode) {
        results.push({ layer: 3, subject: id, check: "implementation", verdict: "NotTested", expected: entry.implementation.address });
      } else if ("error" in slot || "error" in implCode) {
        results.push({ layer: 3, subject: id, check: "implementation", verdict: "Unknown", detail: "error" in slot ? slot.error : (implCode as { error: string }).error });
        l3 = worst(l3, "Unknown");
      } else {
        const held = "0x" + slot.result.slice(-40).toLowerCase();
        const sv: Verdict = held === want ? "Pass" : "Fail";
        results.push({ layer: 3, subject: id, check: "implementation slot (ERC-1967)", verdict: sv, expected: entry.implementation.address, actual: held, detail: entry.implementation.verified ? `verified: ${entry.implementation.verified}` : undefined });
        const implArt = bundle.contracts[entry.implementation.bundleKey];
        let iv: Verdict = "Unknown";
        let actualId = "";
        if (implArt && implCode.result !== "0x") {
          actualId = runtimeIdentity(implCode.result, implArt.deployedLinkReferences, implArt.immutableReferences);
          iv = actualId === implArt.runtimeIdentity ? "Pass" : "Fail";
        } else if (implCode.result === "0x") iv = "Fail";
        results.push({ layer: 3, subject: id, check: `implementation runtimeIdentity (${entry.implementation.bundleKey})`, verdict: iv, expected: implArt?.runtimeIdentity, actual: actualId || (implCode.result === "0x" ? "no code" : undefined), detail: iv === "Fail" ? "the implementation's code differs from the locked build" : implArt ? `${implArt.runtimeCodeSize} bytes, ${implArt.compiler}` : "the bundle has no such contract" });
        l3 = worst(worst(l3, sv), iv);
      }
    }
    // layer 4, linking: the runtime identity masks the link slots, so what each slot holds is checked here — the address
    // of the library of that name in this world (a registry calling another library than the world lists is miswired)
    let l4: Verdict = "NotApplicable";
    if (art && code !== "0x") {
      for (const libs of Object.values(art.deployedLinkReferences ?? {})) {
        for (const [lib, refs] of Object.entries(libs)) {
          const linked = [...new Set(refs.map((ref) => "0x" + code.slice(2 + ref.start * 2, 2 + (ref.start + ref.length) * 2).toLowerCase()))];
          const libEntry = Object.entries(world.contracts).find(([, c]) => c.bundleKey === `${art.repo}:${lib}`);
          const recorded = entry.libraries?.[lib]?.toLowerCase();
          const listed = libEntry?.[1].address.toLowerCase();
          if (!listed) {
            results.push({ layer: 4, subject: id, check: `linked(${lib})`, verdict: "NotApplicable", actual: linked.join(", "), detail: `this world lists no ${lib}; the ${refs.length} link slot(s) hold ${linked.join(", ")}` });
            continue;
          }
          const v: Verdict = linked.length === 1 && linked[0] === listed && (!recorded || recorded === listed) ? "Pass" : "Fail";
          results.push({
            layer: 4,
            subject: id,
            check: `linked(${lib})`,
            verdict: v,
            expected: listed,
            actual: linked.join(", "),
            detail: v === "Pass" ? `all ${refs.length} link slot(s) hold ${libEntry![0]}` : recorded && recorded !== listed ? `the world file records ${recorded} as linked at deployment but lists ${listed} as ${libEntry![0]}` : `the link slot(s) hold ${linked.join(", ")}, not ${libEntry![0]} (${listed})`,
          });
          l4 = worst(l4 === "NotApplicable" ? v : l4, v);
        }
      }
    }
    perContract[id] = { address, layer1: l1, layer2: l2, layer3: l3, layer4: l4 };
  }

  // 3.2.0: ERC-8458 applies to a world whose identity registry answers isAuthorizedOrOwner (the official Reputation
  // Registry asks it to refuse feedback from an agent's owner and operators); the stub of an earlier lock does not
  const authOutcome = r("income:identity:isAuthorizedOrOwner");
  if (authOutcome) {
    const nonexistent = "0x7e273289"; // ERC721NonexistentToken(uint256)
    const answered = "result" in authOutcome && authOutcome.result.length === 66;
    const reverted = "error" in authOutcome && authOutcome.error.includes(nonexistent);
    const v: Verdict = answered || reverted ? "Pass" : "Fail";
    results.push({
      layer: 4,
      subject: "identity8004",
      check: "isAuthorizedOrOwner (ERC-8458 applicability)",
      verdict: v,
      actual: "result" in authOutcome ? authOutcome.result : authOutcome.error,
      detail: v === "Pass" ? (answered ? "answers a bool" : "reverts with ERC721NonexistentToken for an id no agent has: the function exists") : "the identity registry does not answer isAuthorizedOrOwner: its Reputation Registry cannot refuse self-feedback, and ERC-8458 does not apply to this world",
    });
    if (perContract["identity8004"]) perContract["identity8004"].layer4 = worst(perContract["identity8004"].layer4 === "NotApplicable" ? v : perContract["identity8004"].layer4, v);
  }

  for (const check of WIRING_CHECKS) {
    const subject = world.contracts[check.subject];
    if (!subject) continue;
    const label = check.label ?? check.fn;
    const key = `wire:${check.subject}:${label}`;
    const pc = perContract[check.subject];
    const bump = (v: Verdict) => {
      if (pc) pc.layer4 = worst(pc.layer4 === "NotApplicable" ? v : pc.layer4, v);
    };
    const art = check.as ? bundle.contracts[check.as] : subject.bundleKey ? artifactAt(bundle, subject.bundleKey, subject.lock) : undefined;
    if (!art || !art.abi.some((f: any) => f.type === "function" && f.name === check.fn)) {
      // a getter the current revision has and the revision the entry was written under has not: not a question for this entry
      const legacy = subject.bundleKey ? legacyGenerationOf(bundle, subject.bundleKey, subject.lock) : undefined;
      if (legacy && bundle.contracts[subject.bundleKey!]?.abi.some((f: any) => f.type === "function" && f.name === check.fn)) {
        results.push({ layer: 4, subject: check.subject, check: label, verdict: "NotApplicable", detail: `the entry predates the contract's current revision (the ${legacy.lock} lock, FOGA ${legacy.foga}), which has no ${check.fn}` });
        continue;
      }
      results.push({ layer: 4, subject: check.subject, check: label, verdict: "Unknown", detail: "getter not in the bundle ABI" });
      bump("Unknown");
      continue;
    }
    const args = check.args ? check.args(world) : [];
    if (args === null) {
      results.push({ layer: 4, subject: check.subject, check: label, verdict: "NotApplicable", detail: "arguments unavailable in this world file" });
      continue;
    }
    let expected: unknown;
    let source = "";
    const expKey = `${check.subject}.${label}`;
    if (expectations[expKey] !== undefined) {
      expected = expectations[expKey];
      source = "world expectation";
    } else if (check.expectRef) {
      const ref = world.contracts[check.expectRef];
      if (!ref) {
        results.push({ layer: 4, subject: check.subject, check: label, verdict: "NotApplicable", detail: `reference ${check.expectRef} absent from this world` });
        continue;
      }
      expected = ref.address;
      source = check.expectRef;
    } else if (check.expectParam) {
      expected = check.expectParam(world);
      source = "world params";
    }
    const outcome = r(key);
    if (!outcome) {
      results.push({ layer: 4, subject: check.subject, check: label, verdict: "NotTested", expected: fmt(expected) });
      continue;
    }
    if ("error" in outcome) {
      results.push({ layer: 4, subject: check.subject, check: label, verdict: "Fail", expected: `${fmt(expected)} (${source})`, detail: `call failed: ${outcome.error}` });
      bump("Fail");
      continue;
    }
    let actual: unknown;
    try {
      const decoded = new Interface(art.abi).decodeFunctionResult(check.fn, outcome.result);
      actual = decoded.length === 1 ? decoded[0] : decoded.toArray();
    } catch (e: any) {
      results.push({ layer: 4, subject: check.subject, check: label, verdict: "Unknown", detail: `cannot decode result: ${e.message}` });
      bump("Unknown");
      continue;
    }
    const v: Verdict = same(expected, actual) ? "Pass" : "Fail";
    results.push({ layer: 4, subject: check.subject, check: label, verdict: v, expected: `${fmt(expected)} (${source})`, actual: fmt(actual) });
    bump(v);
  }
  for (const ro of READOUTS) {
    const subject = world.contracts[ro.subject];
    const art = ro.as && subject ? bundle.contracts[ro.as] : subject?.bundleKey ? artifactAt(bundle, subject.bundleKey, subject.lock) : undefined;
    const outcome = r(`readout:${ro.subject}:${ro.fn}`);
    if (!subject || !art || !outcome) continue;
    if ("error" in outcome) {
      readouts.push({ subject: ro.subject, fn: ro.fn, value: `(call failed: ${outcome.error})` });
      continue;
    }
    try {
      const decoded = new Interface(art.abi).decodeFunctionResult(ro.fn, outcome.result);
      readouts.push({ subject: ro.subject, fn: ro.fn, value: fmt(decoded.length === 1 ? decoded[0] : decoded.toArray()) });
    } catch {
      readouts.push({ subject: ro.subject, fn: ro.fn, value: outcome.result });
    }
  }

  const ercs = new Set(Object.keys(world.contracts).map((k) => k.split("/")[0]).filter((k) => /^\d+$/.test(k)));
  if (Object.keys(world.contracts).some((k) => k.startsWith("identity8004") || k.startsWith("8004/"))) ercs.add("8004");
  // 3.2.0: ERC-8458's statements are entries of the ERC-8004 Reputation Registry: a world with one carries it
  if (world.contracts["reputation8004"]) ercs.add("8458");
  if (!genesis) {
    for (const erc of [...ercs].sort()) {
      results.push({ layer: 5, subject: `ERC-${erc}`, check: "semantic validation", verdict: "NotTested", detail: "no genesis evidence given (foga genesis run, then foga doctor --genesis <evidence.json>)" });
    }
  } else {
    const sameWorld = genesis.worldId === world.worldId && genesis.chainId === world.chainId;
    results.push({ layer: 5, subject: "genesis", check: "evidence", verdict: sameWorld ? "Pass" : "Fail", expected: `${world.worldId} (chain ${world.chainId})`, actual: `${genesis.worldId} (chain ${genesis.chainId}), until ${genesis.until}, ${genesis.summary.checks} checks, ${genesis.summary.failed} failed, ran ${genesis.ranAt}`, detail: sameWorld ? undefined : "the evidence was produced on another world; layer-5 verdicts below are not about this world" });
    for (const v of semanticVerdicts(genesis, [...ercs].sort())) {
      results.push({ layer: 5, subject: `ERC-${v.erc}`, check: "semantic validation", verdict: sameWorld ? v.verdict : "Unknown", expected: "every genesis check that exercises the standard passes", actual: `${v.passed} pass, ${v.failed} fail, ${v.skipped} skipped${v.knownIncompatible ? `, ${v.knownIncompatible} known incompatibility` : ""}`, detail: v.detail });
    }
  }

  if (loopD) {
    const sameWorld = loopD.evidence.worldId === world.worldId && loopD.evidence.chainId === world.chainId;
    results.push({ layer: "D", subject: "loop D", check: "evidence", verdict: sameWorld ? "Pass" : "Fail", expected: `${world.worldId} (chain ${world.chainId})`, actual: `${loopD.evidence.worldId} (chain ${loopD.evidence.chainId}), model ${loopD.evidence.model.provider}/${loopD.evidence.model.model}, ${loopD.evidence.cases.length} cases, ran ${loopD.evidence.ranAt}`, detail: sameWorld ? undefined : "the evidence was produced on another world; the Loop D verdicts below are not about this world" });
    for (const r of loopDVerdicts(loopD.evidence, loopD.compare)) results.push({ layer: "D", subject: "loop D", check: r.check, verdict: sameWorld ? r.verdict : "Unknown", expected: r.expected, actual: r.actual, detail: r.detail });
  }

  const summary: Record<Verdict, number> = { Pass: 0, Fail: 0, Unknown: 0, NotTested: 0, NotApplicable: 0 };
  for (const x of results) summary[x.verdict]++;
  const knownFails = results.filter((x) => x.verdict === "Fail" && /^known:/.test(x.detail ?? "")).map((x) => `L${x.layer} ${x.subject} ${x.check}`);
  const generations: Record<string, number> = {};
  for (const c of Object.values(world.contracts)) generations[c.lock ?? "before 2.1.3"] = (generations[c.lock ?? "before 2.1.3"] ?? 0) + 1;

  return {
    schema: "foga.doctor-report/1",
    at: new Date().toISOString(),
    world: { worldId: world.worldId, name: world.name, network: world.network, chainId: world.chainId, mode: world.mode, bundleHash: world.bundleHash, generations },
    source: { rpc: rpcLabel(probe.rpc), collectedAt: probe.at, mode },
    chain: { chainId, blockNumber },
    bundleHash: bundle.hash,
    layers: LAYERS,
    results,
    readouts,
    summary,
    knownFails,
    perContract,
  };
}

export async function runDoctor(opts: DoctorOptions): Promise<{ report: DoctorReport | null; path: string | null }> {
  const root = repoRoot();
  const world = loadWorldFile(opts.worldPath);
  const bundle = loadBundle(opts.bundlePath);
  const plan = buildProbePlan(world, bundle);

  if (opts.exportProbePath) {
    writeJson(opts.exportProbePath, plan);
    log.info(`probe plan with ${plan.requests.length} requests written to ${relative(root, opts.exportProbePath)}; collect results with any JSON-RPC relay, then \`foga doctor --world ... --import-results <file>\``);
    return { report: null, path: opts.exportProbePath };
  }

  let probe: ProbeResults;
  let mode: "live" | "replay";
  if (opts.importResultsPath) {
    probe = readJson<ProbeResults>(opts.importResultsPath);
    if (probe.schema !== "foga.probe-results/1") throw new Error(`${opts.importResultsPath} is not a probe-results file`);
    mode = "replay";
  } else {
    const rpc = opts.rpc ?? process.env.FOGA_RPC_URL ?? (world.network === "anvil" ? "http://127.0.0.1:8545" : undefined);
    if (!rpc) throw new Error("no RPC: pass --rpc, set FOGA_RPC_URL, or replay with --import-results");
    probe = await executeProbeLive(plan, rpc);
    mode = "live";
  }
  const genesis = opts.genesisPath ? loadGenesisEvidence(opts.genesisPath) : undefined;
  const loopD = opts.loopDPath ? { evidence: loadLoopDEvidence(opts.loopDPath), compare: opts.loopDComparePath ? loadLoopDEvidence(opts.loopDComparePath) : undefined } : undefined;
  const report = evaluate(world, bundle, plan, probe, mode, genesis, loopD);
  printReport(report, opts.quiet);
  let outPath: string | null = null;
  if (opts.outPath) {
    outPath = opts.outPath;
    writeJson(outPath, report);
    log.info(`report written to ${relative(root, outPath)}`);
  }
  return { report, path: outPath };
}

function printReport(r: DoctorReport, quiet = false): void {
  const pad = (s: string, n: number) => (s.length >= n ? s + " " : s + " ".repeat(n - s.length));
  console.log(`\nfoga doctor — world ${r.world.worldId} (${r.world.network}, chain ${r.chain.chainId ?? "?"}, block ${r.chain.blockNumber ?? "?"}, ${r.source.mode} via ${r.source.rpc})`);
  console.log(`bundle ${r.bundleHash}${r.world.bundleHash && r.world.bundleHash !== r.bundleHash ? " (world built from " + r.world.bundleHash + ")" : ""}`);
  if (r.world.generations) console.log(`entries by lock generation: ${Object.entries(r.world.generations).sort(([a], [b]) => a.localeCompare(b)).map(([g, n]) => `${g} ${n}`).join(", ")}`);
  console.log("");
  if (!quiet) {
    console.log(pad("contract", 34) + pad("address", 44) + pad("L1 code", 10) + pad("L2 iface", 15) + pad("L3 version", 12) + "L4 wiring");
    for (const [id, pc] of Object.entries(r.perContract)) {
      console.log(pad(id, 34) + pad(pc.address, 44) + pad(pc.layer1, 10) + pad(pc.layer2, 15) + pad(pc.layer3, 12) + pc.layer4);
    }
  }
  const fails = r.results.filter((x) => x.verdict === "Fail");
  if (fails.length) {
    console.log("\nfailures:");
    for (const f of fails) console.log(`  L${f.layer} ${f.subject} ${f.check}: expected ${f.expected ?? "-"}, actual ${f.actual ?? "-"}${f.detail ? " — " + f.detail : ""}`);
  }
  const unknowns = r.results.filter((x) => x.verdict === "Unknown");
  if (unknowns.length && !quiet) {
    console.log("\nunknown:");
    for (const u of unknowns) console.log(`  L${u.layer} ${u.subject} ${u.check}${u.detail ? " — " + u.detail : ""}`);
  }
  if (r.readouts.length && !quiet) {
    console.log("\nreadouts:");
    for (const x of r.readouts) console.log(`  ${x.subject}.${x.fn} = ${x.value}`);
  }
  const l5 = r.results.filter((x) => x.layer === 5 && x.subject.startsWith("ERC-"));
  if (l5.some((x) => x.verdict !== "NotTested")) {
    console.log("\nlayer 5 (semantic, from the genesis evidence):");
    for (const x of l5) console.log(`  ${pad(x.subject, 10)} ${pad(x.verdict, 10)} ${x.detail ?? ""}`);
  }
  const loopD = r.results.filter((x) => x.layer === "D" && x.check !== "evidence");
  if (loopD.length) printLoopDRows(loopD.map((x) => ({ check: x.check, verdict: x.verdict, expected: x.expected ?? "", actual: x.actual ?? "", detail: x.detail })));
  const known = r.knownFails?.length ? ` (${r.knownFails.length} of the Fail lines known: deployed from another revision than the locked source)` : "";
  console.log(`\nsummary: ${Object.entries(r.summary).map(([k, v]) => `${k} ${v}`).join(", ")}${known}${l5.every((x) => x.verdict === "NotTested") ? "; layer 5 (semantic) needs the genesis evidence: foga genesis run, then foga doctor --genesis <evidence.json>" : ""}\n`);
}

export interface LoopDReport {
  schema: "foga.loop-d-report/1";
  at: string;
  evidence: { path: string; worldId: string; chainId: number; model: { provider: string; model: string }; ranAt: string };
  compare: { path: string; model: { provider: string; model: string } } | null;
  results: LoopDRow[];
  summary: Record<Verdict, number>;
}

/** `foga doctor --loop-d <evidence> [--compare <evidence>] [--out <report>]` without a world: the Loop D table alone. */
export function runLoopDDoctor(opts: { evidencePath: string; comparePath?: string; outPath?: string }): LoopDReport {
  const evidence = loadLoopDEvidence(opts.evidencePath);
  const compare = opts.comparePath ? loadLoopDEvidence(opts.comparePath) : undefined;
  const results = loopDVerdicts(evidence, compare);
  const summary: Record<Verdict, number> = { Pass: 0, Fail: 0, Unknown: 0, NotTested: 0, NotApplicable: 0 };
  for (const x of results) summary[x.verdict]++;
  console.log(`\nfoga doctor — loop D evidence ${relative(repoRoot(), opts.evidencePath)} (world ${evidence.worldId}, chain ${evidence.chainId}, model ${evidence.model.provider}/${evidence.model.model}, ran ${evidence.ranAt})`);
  printLoopDRows(results);
  console.log(`\nsummary: ${Object.entries(summary).map(([k, v]) => `${k} ${v}`).join(", ")}\n`);
  const report: LoopDReport = { schema: "foga.loop-d-report/1", at: new Date().toISOString(), evidence: { path: opts.evidencePath, worldId: evidence.worldId, chainId: evidence.chainId, model: evidence.model, ranAt: evidence.ranAt }, compare: compare ? { path: opts.comparePath!, model: compare.model } : null, results, summary };
  if (opts.outPath) {
    writeJson(opts.outPath, report);
    log.info(`loop D report written to ${relative(repoRoot(), opts.outPath)}`);
  }
  return report;
}

function printLoopDRows(rows: LoopDRow[]): void {
  const pad = (s: string, n: number) => (s.length >= n ? s + " " : s + " ".repeat(n - s.length));
  console.log("\nloop D (from the run's records):");
  for (const x of rows) console.log(`  ${pad(x.verdict, 10)} ${x.check}\n             ${x.actual}${x.detail ? ` — ${x.detail}` : ""}`);
}
