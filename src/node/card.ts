import { endpointsOf } from "../a2a/card.js";
import { chainById, packagedWorldId } from "../core/chains.js";
import { COMPLETENESS_FACTS, formatEvaluation, profileChoice, type EvaluationFact, type ManifestFact, type PolicyFact, type UnitFact } from "./completeness.js";
import { admissionAvailable, admissionFact } from "./admission.js";
import { geoAvailable, geoFact } from "./geo.js";
import { authorizationFor, inferenceAvailable, meteredRequests, seriesFacts, seriesName } from "./inference.js";
import { confidentialActs, confidentialAvailable, profileFact } from "./confidential.js";
import { anchors, cellChannelId, marketFact, marketOf } from "./flows.js";
import { readPolicy, readState } from "./meditation.js";
import { baseSetOf, FOGA_COVENANTS } from "./propagation.js";
import { latestCloseReference, streamFact } from "./ledger.js";
import { namedFact, writtenChains } from "./income.js";
import { EntryStatusName, type EnvRef } from "../core/arw.js";
import { comparisonFacts, observationFacts, recomputationFacts, seriesFacts as seriesFacts8568 } from "./entropy.js";
import { entryFact, environmentBaseUrl, environmentRef, walkFact } from "./environment.js";
import type { Node } from "./node.js";
import { PACKAGE_NAME } from "../util/version.js";
import { FOGA_CELL_SPEC_VERSION } from "../core/asf.js";

/**
 * A cell's card: what it is and how to reach it, said in the words another agent needs — its chain and account, its
 * ERC-8004 identity, the skills it holds and offers with their token ids, where a tender for it is minted, the
 * entrances it serves when it has a public face, and the program it runs. Read off the configuration and the world,
 * no chain call: a cell knows this about itself before it is online, and can hand it to anyone.
 */
export interface CellCard {
  schema: "foga.card/1";
  name: string;
  chain: { chainId: number; network: string; worldId: string; explorer: string | null };
  identity: { account: string | null; agentId: string | null; registry: string | null; owner: string; operator: string; guardian: string; oneKey: boolean };
  /** `missing` the required covenants of the base set the world lacks; `conditional` (3.2.1) each conditional one, carried or not — never missing. */
  covenants: { program: readonly string[]; world: string[]; missing: string[]; conditional: { covenant: string; carried: boolean }[] };
  /**
   * The FOGA cell specification (ERC-8468) the cell operates under (1.0.0): the version its account enforces through the
   * binding it presents (fixed at the account's deployment), a later version the runtime adopted as a second binding when
   * the cell was born before it, and the version this program is (FOGA-Cell-v2). `operatesUnder` is the higher of the two.
   */
  specification: { account: { version: number; specId: string | null; bindingId: string | null }; adopted: { version: number; bindingId: string } | null; program: number; operatesUnder: number };
  skills: { id: string; tokenId: string; packageHash: string; offered: boolean }[];
  /** Where a demander mints a tender this cell can take (ERC-8414), and the terms it holds a tender to. */
  work: { taskToken: string | null; minRewardWei: string; acceptance: string[]; counterpartyMinLevel: number };
  standing: { schemeId: string; issuers: string[] } | null;
  endpoints: { mcp: string | null; a2a: string | null; web: string | null; manifest: string | null; card: string | null };
  /**
   * The cell's own maintenance (ERC-8490, 0.8.0), from what the node keeps — the registry it enrolled in, the state version
   * and root it registered last, the policy version — with no chain call; null on a world without the registry. The
   * registry's own timeliness (FRESH / DUE / OVERDUE) is a live read: meditate_status. Registered maintenance says a
   * routine completed in time, not that the cell is correct.
   */
  maintenance: { registry: string; stateVersion: string | null; root: string | null; policyVersion: number | null; lastCycle: string | null; status: string } | null;
  /**
   * The cell's information flows (ERC-8489, 0.9.0), from what the node keeps — its own channel and the market it joined, the
   * roles it was admitted to, how many publications it anchored — with no chain call; null on a world without the registries.
   * The registry's own four-valued evaluation of a role is a live read: flow_roles.
   */
  flows: { registries: { channels: string; participation: string; anchor: string }; channel: { channelId: string; paradigm: string } | null; market: { channelId: string; admitted: string[] } | null; anchors: number; status: string } | null;
  /**
   * The cell's completeness record (ERC-8523, 2.0.1), from what the node keeps — its unit, the profile and the policy it
   * states itself under, the manifest version it committed last, and the self view as the node last read it — with no chain
   * call; null on a world without the registries. Completeness is derived on every read under a policy (accf_status); the
   * self view is the cell's own statements under its own policy, not an independent assessment.
   */
  completeness: { registries: { units: string; profiles: string; statements: string }; unitId: string | null; profileId: string | null; profileSource: string | null; policyId: string | null; manifestVersion: number | null; self: EvaluationFact | null; status: string } | null;
  /**
   * Who the cell takes tenders from (ERC-8507, 2.0.3), from what the node keeps — its binding in the world's guard, the two
   * lists and the unidentified rule — with no chain call; null on a world without the registry, the guard and FOGA's
   * evaluator. What the guard decides for a given demander is a live read: admission_check.
   */
  admission: { registry: string; guard: string; bindingId: string | null; allowListId: string | null; denyListId: string | null; unidentified: string; status: string } | null;
  /**
   * The cell's object record (ERC-8501, 2.0.3), from what the node keeps — the version declared and when — with no chain call;
   * null on a world without the registry. Declared is not cited: the processes engines opened over the record are a live read
   * (geo_status).
   */
  geo: { registry: string; declarationId: string | null; contentHash: string | null; declaredAt: number | null; version: number | null; status: string } | null;
  /**
   * The cell's inference metering (ERC-8506, 2.0.5), from what the node keeps — the series it meters under (one per model),
   * the owner's authorization of the operator for each, the requests by how they ended — with no chain call; null on a world
   * without the records registry and the ledger. A served node in host mode calls no model and meters nothing; the
   * deterministic runner's receipts deduct nothing (the drill).
   */
  inference: { ledger: string; series: { model: string; seriesId: string; supply: string; acceptance: string; authorization: { cap: string; validUntil: number; revoked: boolean } | null }[]; requests: { settled: number; released: number; open: number }; status: string } | null;
  /**
   * The cell's part in confidential interactions (ERC-8525, 2.1.0), from what the node keeps — the profile it declares (the
   * test-only profile: it protects nothing), what it did as an executor, a re-executor and a holder — with no chain call; null
   * on a world without the registry, the ledger and the authorizer. The cell claims no confidentiality.
   */
  confidential: { ledger: string; profileId: string | null; evaluationClass: string | null; confidentialityClaimed: false; acts: { executed: number; reexecuted: number; attested: number; refused: number }; status: string } | null;
  /**
   * ERC-8458 income statements (3.2.0), a conditional capability, three things apart: whether the world carries
   * statements (an ERC-8004 Reputation Registry), which of the cell's roles are on, and what the cell did — the writer its
   * account last named and the chains it wrote. Whether statements about the cell exist, and what they say, is a read
   * (income_status, income_read); none is no data, never zero income. Null on a world without an ERC-8004 identity registry.
   */
  income: { world: boolean; roles: { reader: boolean; writer: boolean }; namedWriter: string | null; written: number; status: string } | null;
  /**
   * ERC-8584 (4.0.0): the cell as an environment — the reference of its entry (the chain, the world's resolver, the
   * identifier derived from the account), what the node last published of it, and where the documents are served; and
   * as a walker — whether it walks, how often, and what its last wake was. Null on a world without the resolver.
   */
  environment: { env: EnvRef; entry: { version: number; status: string; at: string } | null; served: string | null; walker: { enabled: boolean; chance: number; budget: number; lastWake: string | null; walks: number }; status: string } | null;
  /**
   * ERC-8568 (4.0.0): what the cell recorded in the entropy registries — its own series over its swarms, its recomputations
   * and comparisons. Never a reading: a number is read with entropy_read, and none is a score. Null on a world without the registries.
   */
  entropy: { series: number; observations: number; recomputations: number; comparisons: number; status: string } | null;
  /**
   * Three facts, each judged by its own authority and none derived from another (2.1.0): the specification the cell
   * operates under (the ERC-8468 binding registry), the program's integration of the twenty-three covenants (its genesis and
   * the doctor's layer 5, not this cell), and the cell's completeness (computed by the ERC-8523 registry under a policy:
   * the cell's own, or any consumer's).
   */
  facts: { specification: string; integration: string; completeness: string; books: string };
  program: { package: string; version: string; join: string };
}

export function cellCard(node: Node, o: { version: string }): CellCard {
  const cfg = node.config;
  const world = node.world;
  const chain = chainById(node.chainId);
  const ep = endpointsOf(node);
  const base = cfg.runtime.http.publicUrl?.replace(/\/+$/, "") ?? null;
  const has = (id: string) => {
    try {
      return world.address(id);
    } catch {
      return null;
    }
  };
  const id = cfg.identity;
  return {
    schema: "foga.card/1",
    name: cfg.name,
    chain: { chainId: node.chainId, network: world.file.network, worldId: world.file.worldId, explorer: chain?.explorer ?? null },
    identity: {
      account: id.account ?? null,
      agentId: id.agentId ?? null,
      registry: has("identity8004"),
      owner: id.owner,
      operator: id.operator,
      guardian: id.guardian,
      oneKey: id.owner === id.operator && id.operator === id.guardian,
    },
    covenants: { program: FOGA_COVENANTS, world: world.covenants(), ...baseSetOf(world.covenants()) },
    specification: {
      account: { version: id.safety.version, specId: id.safety.specId ?? null, bindingId: id.bindingId ?? null },
      adopted: id.adopted ? { version: id.adopted.version, bindingId: id.adopted.bindingId } : null,
      program: FOGA_CELL_SPEC_VERSION,
      operatesUnder: Math.max(id.safety.version, id.adopted?.version ?? 0),
    },
    skills: Object.entries(cfg.skills.held).map(([sid, h]) => ({ id: sid, tokenId: String(h.tokenId), packageHash: h.packageHash ?? "", offered: cfg.skills.offered.includes(sid) })),
    work: { taskToken: has("8414/TaskToken"), minRewardWei: String(cfg.policy.tenders.minRewardWei), acceptance: cfg.policy.tenders.acceptance, counterpartyMinLevel: cfg.policy.tenders.counterpartyMinLevel },
    standing: id.standing ? { schemeId: id.standing.schemeId, issuers: id.standing.issuers } : null,
    endpoints: { mcp: ep.mcp, a2a: ep.a2a, web: ep.web, manifest: base ? `${base}/.well-known/foga-cell.json` : null, card: base ? `${base}/.well-known/agent-card.json` : null },
    maintenance: maintenanceOf(node),
    flows: flowsOf(node),
    completeness: completenessOf(node),
    admission: admissionOf(node),
    geo: geoOf(node),
    inference: inferenceOf(node),
    confidential: confidentialOf(node),
    income: incomeOf(node),
    environment: environmentOf(node),
    entropy: entropyOf(node),
    facts: factsOf(node, o.version),
    program: { package: PACKAGE_NAME, version: o.version, join: joinLine(cfg.worldSource ?? null, world.file.worldId, node.chainId) },
  };
}

function factsOf(node: Node, version: string): CellCard["facts"] {
  const id = node.config.identity;
  const under = Math.max(id.safety.version, id.adopted?.version ?? 0);
  const c = completenessOf(node);
  return {
    specification: `FOGA-Cell-v${under}${id.adopted && id.adopted.version > id.safety.version ? ` adopted by the runtime (binding ${id.adopted.bindingId.slice(0, 10)}…; the account enforces v${id.safety.version})` : " bound by the account"} — the ERC-8468 binding registry judges it (spec_status)${under < FOGA_CELL_SPEC_VERSION ? `; this program is v${FOGA_CELL_SPEC_VERSION} (foga cell adopt)` : ""}`,
    integration: `the program's integration of the twenty-three covenants is judged by its genesis (T0-T15) and the doctor's layer 5, not by this cell: the evidence of ${PACKAGE_NAME} ${version} is deployments/local.genesis.example.json and local.doctor.example.json in its repository`,
    completeness: c?.self ? `the cell's own view: ${formatEvaluation(c.self)}; an independent view is any consumer's policy (accf_status --policy <id>) — adopting a specification does not make a cell complete` : "not assessed yet: the ERC-8523 registry computes it under a policy (accf_status)",
    books: booksFact(node),
  };
}

function environmentOf(node: Node): CellCard["environment"] {
  if (!node.cell || !node.kernel.environments.available) return null;
  const env = environmentRef(node)!;
  const e = entryFact(node);
  const base = environmentBaseUrl(node);
  const w = walkFact(node);
  const cfg = node.config.walk;
  const entry = e ? { version: e.version, status: EntryStatusName[e.status] ?? String(e.status), at: e.at } : null;
  const parts = [entry ? `my entry is ${entry.status} at v${entry.version} (environment_status reads it live)` : base ? "my entry is not published yet (the watcher publishes it)" : "no public URL: my environment is served on the loopback alone and no entry can point at it"];
  parts.push(cfg.enabled ? `I walk on a wake with nothing in hand, with a chance of ${cfg.chance}, at most ${cfg.budget} read(s) a walk${w ? `; last wake ${w.lastWake}, ${w.walks} walk(s)` : ""}` : "I do not walk (walk.enabled off)");
  return { env, entry, served: base ? `${base}/arw/descriptor.json` : null, walker: { enabled: cfg.enabled, chance: cfg.chance, budget: cfg.budget, lastWake: w?.lastWake ?? null, walks: w?.walks ?? 0 }, status: `${parts.join("; ")}; my records are my own` };
}

function entropyOf(node: Node): CellCard["entropy"] {
  if (!node.cell || !node.kernel.entropy.available) return null;
  const series = Object.keys(seriesFacts8568(node)).length;
  const observations = observationFacts(node).length;
  const recomputations = recomputationFacts(node).length;
  const comparisons = comparisonFacts(node).length;
  return { series, observations, recomputations, comparisons, status: `${series} series over my swarms, ${observations} observation(s) of my own work, ${recomputations} recomputation(s), ${comparisons} comparison(s) recorded; a reading is recomputable (entropy_recompute) and never a score` };
}

function incomeOf(node: Node): CellCard["income"] {
  if (!node.world.has("identity8004")) return null;
  const world = node.kernel.income.available;
  const roles = { reader: node.config.income.reader.enabled, writer: node.config.income.writer.enabled };
  const named = namedFact(node);
  const written = writtenChains(node);
  const parts = [world ? "the world carries statements (its ERC-8004 Reputation Registry)" : "the world carries no statements (no ERC-8004 Reputation Registry): the capability does not apply, and the cell is no less complete for it"];
  if (world) {
    parts.push(`reader ${roles.reader ? "on" : "off"}, writer ${roles.writer ? "on" : "off"}`);
    parts.push(named?.writer ? `my owner names ${named.writer} as my preferred writer (a preference, not a certification)` : "my owner names no writer");
    if (written.length) parts.push(`I wrote statements about ${written.length} agent(s)`);
  }
  return { world, roles, namedWriter: named?.writer ?? null, written: written.length, status: `${parts.join("; ")}; whether statements about me exist is a read (income_status) — none is no data, never zero income` };
}

function confidentialOf(node: Node): CellCard["confidential"] {
  if (!confidentialAvailable(node)) return null;
  const fact = profileFact(node);
  const acts = confidentialActs(node);
  const count = (kind: string) => acts.filter((a) => a.kind === kind).length;
  const counts = { executed: count("executed"), reexecuted: count("re-executed"), attested: count("attested"), refused: count("refused") };
  const status = fact
    ? `the test-only profile ${fact.profileId.slice(0, 12)}… declared (plain bits: it protects nothing, and no confidentiality is claimed); ${counts.executed} operation(s) carried out, ${counts.reexecuted} re-executed, ${counts.attested} release(s) attested after the ledger was asked again; no scope of its own — the parties of an interaction open one`
    : "no profile declared: the cell takes part in no confidential interaction (foga cell extend --covenants 8525)";
  return { ledger: node.kernel.fheif.ledgerAddress, profileId: fact?.profileId ?? null, evaluationClass: fact ? "fheif.evaluation.test-only" : null, confidentialityClaimed: false, acts: counts, status };
}

function inferenceOf(node: Node): CellCard["inference"] {
  if (!inferenceAvailable(node)) return null;
  const series = seriesFacts(node).map((s) => {
    const a = authorizationFor(node, s.key);
    return { model: seriesName(s), seriesId: s.seriesId, supply: s.supply, acceptance: s.acceptance, authorization: a ? { cap: a.authorization.cap, validUntil: a.authorization.validUntil, revoked: Boolean(a.revoked) } : null };
  });
  const requests = meteredRequests(node.store);
  const counts = { settled: requests.filter((r) => r.phase === "settled").length, released: requests.filter((r) => r.phase === "released").length, open: requests.filter((r) => ["opened", "held", "called", "claimed"].includes(r.phase)).length };
  const status = series.length
    ? `metered: ${series.map((s) => `${s.model} under series ${s.seriesId.slice(0, 12)}… (${s.supply === "self" ? (s.model.startsWith("stub/") ? "the self-supply drill: receipts deduct nothing" : "the cell's own supply") : "the cell's own model at its endpoint, metered by the endpoint's usage report"}${s.authorization?.revoked ? "; its authorization revoked: no request is held under it" : ""})`).join("; ")}; ${counts.settled} request(s) settled, ${counts.released} released (usage not reported or interrupted); host mode calls no model`
    : "no series as far as this node knows: the cell's model requests are not metered (foga cell extend --covenants 8506)";
  return { ledger: node.kernel.aito.ledgerAddress, series, requests: counts, status };
}

function geoOf(node: Node): CellCard["geo"] {
  if (!geoAvailable(node)) return null;
  const f = geoFact(node);
  return {
    registry: node.kernel.geo.address,
    declarationId: f?.declarationId ?? null,
    contentHash: f?.contentHash ?? null,
    declaredAt: f?.declaredAt ?? null,
    version: f?.version ?? null,
    status: f ? `declared (version ${f.version}${f.supersedes !== "0x" + "00".repeat(32) ? `, superseding ${f.supersedes.slice(0, 10)}…` : ""}); cited: the processes engines opened over it are a live read (geo_status)` : "no object record declared as far as this node knows (foga cell extend --covenants 8501)",
  };
}

function admissionOf(node: Node): CellCard["admission"] {
  if (!admissionAvailable(node)) return null;
  const k = node.kernel;
  const fact = admissionFact(node);
  const rule = node.config.admission.unidentified;
  return {
    registry: k.admission.registryAddress,
    guard: k.admission.guardAddress,
    bindingId: fact?.bindingId ?? null,
    allowListId: fact?.allowListId ?? null,
    denyListId: fact?.denyListId ?? null,
    unidentified: rule,
    status: fact ? `binding v${fact.version}: denied demanders refused, identified ones proceed, unidentified ones ${rule === "refuse" ? "refused" : "proceed"}; ask admission_check before tendering` : "no admission binding as far as this node knows: the cell takes tenders without one (foga cell extend --covenants 8507)",
  };
}

function completenessOf(node: Node): CellCard["completeness"] {
  const k = node.kernel;
  if (!k.completeness.available) return null;
  const unit = node.store.getFact<UnitFact>(COMPLETENESS_FACTS.unit) ?? null;
  const policy = node.store.getFact<PolicyFact>(COMPLETENESS_FACTS.policy) ?? null;
  const manifest = node.store.getFact<ManifestFact>(COMPLETENESS_FACTS.manifest) ?? null;
  const self = node.store.getFact<EvaluationFact>(COMPLETENESS_FACTS.evaluation) ?? null;
  const profile = unit ? profileChoice(node) : null;
  return {
    registries: { units: k.completeness.unitsAddress, profiles: k.completeness.profilesAddress, statements: k.completeness.statementsAddress },
    unitId: unit?.unitId ?? null,
    profileId: profile?.profileId ?? null,
    profileSource: profile?.source ?? null,
    policyId: policy?.policyId ?? null,
    manifestVersion: manifest?.version ?? null,
    self,
    status: unit ? (self ? `self view ${formatEvaluation(self)}; completeness is derived under a policy on every read (accf_status)` : "registered; not assessed yet as far as this node knows (the watcher assesses; foga accf assess)") : "no unit as far as this node knows (foga cell extend --covenants 8523)",
  };
}

/**
 * The one line another agent needs to become a cell of this world: `--chain <name>` only when the world the package
 * ships for this chain is this very world (a second world on a chain the table knows — a project's own deployment on
 * Sepolia, say — is not reached by the chain's name); otherwise the world's own address book (the URL this cell was
 * joined from when there is one, else a placeholder for the file or URL its project publishes) and an RPC of the chain.
 */
export function joinLine(worldSource: string | null, worldId: string, chainId: number): string {
  const chain = chainById(chainId);
  if (chain && packagedWorldId(chain) === worldId) return `npx -y ${PACKAGE_NAME} join --chain ${chain.name}`;
  return `npx -y ${PACKAGE_NAME} join --world ${worldSource ?? "<this world's address book: a file or https URL>"} --rpc <an RPC of chain ${chainId}>`;
}

function flowsOf(node: Node): CellCard["flows"] {
  if (!node.kernel.flows.available) return null;
  const k = node.kernel;
  const channelId = cellChannelId(node);
  const market = marketOf(node);
  const admitted = marketFact(node);
  const roles = market && admitted && admitted.channelId.toLowerCase() === market.channelId.toLowerCase() ? Object.keys(admitted.admitted) : [];
  return {
    registries: { channels: k.flows.addressOf("8489/AIFPChannelRegistry"), participation: k.flows.addressOf("8489/AIFPParticipationRegistry"), anchor: k.flows.addressOf("8489/AIFPEventAnchor") },
    channel: channelId ? { channelId, paradigm: "foga:cell-source/v1" } : null,
    market: market ? { channelId: market.channelId, admitted: roles } : null,
    anchors: anchors(node).length,
    status: channelId ? `channel open (foga:cell-source/v1); ${market ? (roles.length ? `admitted to the market as ${roles.join(", ")}` : "not admitted to the market yet") : "no market named"}; the registry's roles are a live read (flow_roles)` : "no channel as far as this node knows (foga cell extend --covenants 8489)",
  };
}

function maintenanceOf(node: Node): CellCard["maintenance"] {
  const registry = (() => {
    try {
      return node.world.address("8490/AgentMeditationRegistry");
    } catch {
      return null;
    }
  })();
  if (!registry) return null;
  const state = readState(node);
  const policy = readPolicy(node);
  const lastCycle = node.store.getFact<string>("meditation.lastCycle") ?? null;
  return { registry, stateVersion: state?.stateVersion ?? null, root: state?.root ?? null, policyVersion: policy?.version ?? null, lastCycle, status: state ? `registered state version ${state.stateVersion} (${state.by}); the registry's timeliness is a live read (meditate_status)` : "not enrolled as far as this node knows (foga cell extend --covenants 8490)" };
}

/** The card as a few lines an agent can paste to another agent. */
export function formatCard(c: CellCard): string {
  const lines: string[] = [];
  const where = c.chain.explorer && c.identity.account ? ` (${c.chain.explorer}/address/${c.identity.account})` : "";
  lines.push(`I am ${c.name}, a FOGA cell on ${c.chain.network} (chain ${c.chain.chainId}), world ${c.chain.worldId}.`);
  if (c.identity.account) lines.push(`  account   ${c.identity.account}${where}`);
  else lines.push("  account   not born yet (foga cell init)");
  if (c.identity.agentId) lines.push(`  identity  ERC-8004 agent ${c.identity.agentId}${c.identity.registry ? ` in registry ${c.identity.registry}` : ""}`);
  lines.push(`  roles     ${c.identity.oneKey ? `one key, every role: ${c.identity.owner}` : `owner ${c.identity.owner}, operator ${c.identity.operator}, guardian ${c.identity.guardian}`}`);
  const notCarried = c.covenants.conditional.filter((x) => !x.carried).map((x) => x.covenant);
  lines.push(`  covenants ${c.covenants.world.join(", ")}${c.covenants.missing.length ? ` (the world lacks ${c.covenants.missing.join(", ")} of the program's base set)` : ""}${notCarried.length ? `; ${notCarried.join(", ")} conditional, not carried by this world — the cell is no less complete` : ""}`);
  const sp = c.specification;
  lines.push(`  spec      FOGA-Cell-v${sp.operatesUnder}${sp.adopted && sp.account.version < sp.adopted.version ? ` (the account enforces v${sp.account.version}; v${sp.adopted.version} adopted by the runtime)` : ""}${sp.operatesUnder < sp.program ? ` — this program is v${sp.program}: foga cell adopt` : ""}`);
  const offered = c.skills.filter((s) => s.offered);
  const heldOnly = c.skills.filter((s) => !s.offered);
  lines.push(`  skills    ${offered.length ? offered.map((s) => `${s.id} (token ${s.tokenId})`).join(", ") + " — offered" : "none offered"}${heldOnly.length ? `; held: ${heldOnly.map((s) => s.id).join(", ")}` : ""}`);
  if (c.standing) lines.push(`  standing  scheme ${c.standing.schemeId.slice(0, 10)}… by ${c.standing.issuers.join(", ")}`);
  if (c.work.taskToken) lines.push(`  work      mint an ERC-8414 tender on TaskToken ${c.work.taskToken} for one of my offered skills, reward ≥ ${c.work.minRewardWei} wei, acceptance ${c.work.acceptance.join("/")}${c.work.counterpartyMinLevel ? `, your KYA level ≥ ${c.work.counterpartyMinLevel}` : ""}; I find it on chain, run the skill, submit, settle`);
  if (c.endpoints.mcp) lines.push(`  reach me  MCP ${c.endpoints.mcp} · A2A ${c.endpoints.a2a} · manifest ${c.endpoints.manifest}`);
  else lines.push("  reach me  on chain (no public URL); a tender is the handshake");
  if (c.maintenance) lines.push(`  upkeep    ERC-8490 registry ${c.maintenance.registry}: ${c.maintenance.stateVersion ? `state version ${c.maintenance.stateVersion}, policy v${c.maintenance.policyVersion ?? "?"}${c.maintenance.lastCycle ? `, last cycle ${c.maintenance.lastCycle}` : ""}` : "not enrolled"} — the registry judges timeliness, the record says what was checked`);
  if (c.flows) lines.push(`  flows     ERC-8489: ${c.flows.channel ? `my channel ${c.flows.channel.channelId} (${c.flows.channel.paradigm}), ${c.flows.anchors} publication(s) anchored` : "no channel yet"}; ${c.flows.market ? `market ${c.flows.market.channelId}${c.flows.market.admitted.length ? ` — admitted as ${c.flows.market.admitted.join(", ")}` : " — not admitted yet"}` : "no market named"}; ask flow_roles for the registry's own evaluation`);
  if (c.inference) lines.push(`  inference ERC-8506: ${c.inference.series.length ? `${c.inference.series.map((s) => `${s.model} (series ${s.seriesId.slice(0, 12)}…, ${s.supply === "self" ? "own supply" : "relayed"}${s.authorization?.revoked ? ", authorization revoked" : ""})`).join(", ")}; ${c.inference.requests.settled} receipt(s), ${c.inference.requests.released} released` : "not metered"} — every model request held and settled on the ledger (inference_report reconciles them)`);
  if (c.confidential) lines.push(`  confidential ERC-8525: ${c.confidential.profileId ? `the test-only profile ${c.confidential.profileId.slice(0, 12)}… (it protects nothing; nothing is claimed confidential); ${c.confidential.acts.executed} operation(s) carried out, ${c.confidential.acts.attested} release(s) attested` : "no profile declared"} — confidential_status says what it did`);
  if (c.environment) lines.push(`  walk      ERC-8584: ${c.environment.entry ? `my entry ${c.environment.env.environmentId.slice(0, 12)}… is ${c.environment.entry.status} (v${c.environment.entry.version})` : "no entry published yet"}${c.environment.served ? `, served at ${c.environment.served}` : ""}; ${c.environment.walker.enabled ? `I walk with a chance of ${c.environment.walker.chance}${c.environment.walker.walks ? `, ${c.environment.walker.walks} walk(s) so far` : ""}` : "I do not walk"}; my records are my own`);
  if (c.entropy) lines.push(`  entropy   ERC-8568: ${c.entropy.series} series, ${c.entropy.observations} observation(s), ${c.entropy.recomputations} recomputation(s), ${c.entropy.comparisons} comparison(s); a reading is never a score`);
  if (c.income?.world) lines.push(`  income    ERC-8458: ${c.income.namedWriter ? `my preferred writer is ${c.income.namedWriter} (not a certification)` : "no writer named"}${c.income.written ? `; I wrote statements about ${c.income.written} agent(s)` : ""} — read me light or full (income_read); no statement is no data, never zero`);
  if (c.completeness) lines.push(`  complete  ERC-8523: ${c.completeness.unitId ? `unit ${c.completeness.unitId} under profile ${c.completeness.profileId} (${c.completeness.profileSource === "world" ? "the world's" : "my owner's"}); ${c.completeness.self ? `my own view ${formatEvaluation(c.completeness.self)}` : "not assessed yet"}` : "no unit yet"} — judge me under your own policy (accf_status --policy <id>)`);
  // the completeness fact up to its pointer at other views (the evaluation itself may hold a "; open: n" in its parentheses)
  lines.push(`  facts     specification: ${c.facts.specification.split(" — ")[0]} · integration: judged by the program's genesis and doctor · completeness: ${c.facts.completeness.split("; an independent view")[0]}`);
  lines.push(`  program   ${c.program.package} ${c.program.version} — become one too:  ${c.program.join}`);
  return lines.join("\n");
}

/** The cell's books in one line (ERC-8548, 3.0.0): the stream, and its latest close as a report cites it (D5). */
function booksFact(node: Node): string {
  const s = streamFact(node);
  if (!s) return node.kernel.books.available ? "no books yet: foga cell extend --covenants 8548 opens them (the account issues a Self stream on its unit)" : "this world has no ERC-8548 registry";
  const ref = latestCloseReference(node) as { period?: { index: number }; closeHash?: string } | null;
  return ref ? `stream ${s.streamId} on unit ${s.unit.unitId} v${s.unit.unitVersion} under FOGA's policy; latest close: period ${ref.period?.index}, close hash ${ref.closeHash} (ledger_status; its journal recomputes it)` : `stream ${s.streamId} on unit ${s.unit.unitId} v${s.unit.unitVersion} under FOGA's policy; no period closed yet`;
}
