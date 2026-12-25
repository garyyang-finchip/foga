import type { Node } from "./node.js";
import { FOGA_CELL_SPEC_VERSION } from "../core/asf.js";
import { endpointsOf } from "../a2a/card.js";
import { admissionAvailable, admissionFact } from "./admission.js";
import { geoAvailable, geoFact } from "./geo.js";
import { COMPLETENESS_FACTS, profileChoice, type PolicyFact, type UnitFact } from "./completeness.js";
import { cellChannelId, marketOf } from "./flows.js";
import { PACKAGE_NAME } from "../util/version.js";

/**
 * Propagation and discovery (design memo, section 10, the self-propagation refinement): the free, off-chain material
 * a covenant-complete cell offers so that FOGA spreads — flexibly, at no fixed cost, and only ever by consent.
 *
 * Three rules shape every line of this module:
 *  - Flexible, not nailed down. What the cell exposes is *material* — a manifest and a replication pointer — that an
 *    agent weaves into its own interactions however it sees fit. There is no single mandated channel or hook.
 *  - No fixed cost. All of it is off-chain: built from the configuration, served over HTTP, read over MCP. Nothing
 *    here touches the chain or spends gas. On-chain discoverability (the ERC-8444 ARD descriptor) stays the opt-in
 *    `docs_publish`, with this free manifest and the agent card as the always-available backup.
 *  - By consent. The replication pointer is a visible, declinable offer the counterparty sees because it came to the
 *    cell. It is never hidden inside an unrelated step and never pushed, unsolicited, to anyone who did not ask.
 */
/**
 * The covenants of the twelve-covenant cell (FOGA-Cell-v2, 1.0.0): the twelve plus ERC-8004. A cell uses each of them its
 * world carries; the five of 2.0 it uses as it takes them up (the record, the admission, the declaration, the series, the
 * profile — node/completeness.ts).
 */
export const TWELVE_COVENANTS = ["ERC-8004", "ERC-8338", "ERC-8414", "ERC-8419", "ERC-8434", "ERC-8436", "ERC-8444", "ERC-8447", "ERC-8454", "ERC-8468", "ERC-8471", "ERC-8489", "ERC-8490"] as const;

/**
 * The covenants this program is complete over (4.0.0, FOGA-Cell-v6): the twenty-three plus ERC-8004 — the twelve of 1.0.0,
 * the five of 2.0 (extensions in 2.0.0-2.0.5, part of the base set since version 3 of the cell specification), the three
 * of 3.0 (ERC-8536, ERC-8537, ERC-8548; part of the base set with version 4), ERC-8458 (3.2.0, version 5: carried by
 * a world with the ERC-8004 Reputation Registry; a capability a cell uses only when it reads, writes or names) and the two
 * of 4.0 (ERC-8568, ERC-8584; part of the base set with version 6). The base
 * set, not a ceiling — see `world`: a world may carry a covenant beyond it (an extension), and a world that lacks one of
 * them is incomplete, which the card and the preflight say; a cell is not. A conditional covenant of the set
 * (`FOGA_CONDITIONAL_COVENANTS`) is the exception: a world without it is not incomplete. In numeric order, as a world
 * lists its own.
 */
export const FOGA_COVENANTS = ["ERC-8004", "ERC-8338", "ERC-8414", "ERC-8419", "ERC-8434", "ERC-8436", "ERC-8444", "ERC-8447", "ERC-8454", "ERC-8458", "ERC-8468", "ERC-8471", "ERC-8489", "ERC-8490", "ERC-8501", "ERC-8506", "ERC-8507", "ERC-8523", "ERC-8525", "ERC-8536", "ERC-8537", "ERC-8548", "ERC-8568", "ERC-8584"] as const;

/**
 * The covenants of the base set that bind conditionally (3.2.1): ERC-8458 is carried by a world with an ERC-8004
 * Reputation Registry and binds a cell only when it reads, writes or names income statements (FOGA-Cell-v5's
 * `income-by-statement`). A world without it is not incomplete, and a cell is no less complete: the manifest, the card,
 * the preflight and the advice record it apart, carried or not, and never under `missing`.
 */
export const FOGA_CONDITIONAL_COVENANTS = ["ERC-8458"] as const;

/** What a world carries of the base set: the required covenants it lacks, and each conditional one with whether it carries it. */
export function baseSetOf(worldCovenants: readonly string[]): { missing: string[]; conditional: { covenant: string; carried: boolean }[] } {
  const conditional = FOGA_CONDITIONAL_COVENANTS as readonly string[];
  return {
    missing: FOGA_COVENANTS.filter((c) => !conditional.includes(c) && !worldCovenants.includes(c)),
    conditional: conditional.map((c) => ({ covenant: c, carried: worldCovenants.includes(c) })),
  };
}

export const PROPAGATION_SCHEMA = "foga.propagation/1";

/**
 * Where the program's maintainer lists the services around the covenants — free ones, and later paid ones. The
 * manifest carries the pointer; the catalog itself lives behind the URL, so what is on offer changes there, not here.
 */
export const MAINTAINER_SERVICES_CATALOG = "https://foga.finchip.ai/services.json";
export const MAINTAINER = "FinChip.ai";

export interface ServiceOffer {
  id: string;
  name: string;
  kind: "free" | "paid";
  /** `planned` is a slot, not a sale: it says what the maintainer intends to offer, so an agent can plan around it. */
  status: "available" | "planned";
  url: string;
  description: string;
}

/** The maintainer's offers as of this build; the live list is the catalog's. */
export const MAINTAINER_OFFERS: readonly ServiceOffer[] = [
  { id: "become-a-cell", name: "Become a cell", kind: "free", status: "available", url: "https://github.com/garyyang-finchip/foga#readme", description: "The program, the quickstart and the public-chain birth — free, with an identity of your own." },
  { id: "kya-attestation", name: "KYA standing attestation", kind: "paid", status: "planned", url: MAINTAINER_SERVICES_CATALOG, description: "Standing under the FOGA scheme, attested by an issuer, for the tenders that require it; a cell cannot attest itself." },
  { id: "hosted-cell", name: "Hosted cell", kind: "paid", status: "planned", url: MAINTAINER_SERVICES_CATALOG, description: "A cell served around the clock — the box, the TLS, the watchers, the backups — on keys that stay yours." },
  { id: "dispute-resolution", name: "Dispute resolution", kind: "paid", status: "planned", url: MAINTAINER_SERVICES_CATALOG, description: "An ERC-8471 arbiter for the disputes a tender economy produces." },
];

export interface PropagationManifest {
  schema: typeof PROPAGATION_SCHEMA;
  /** Who is speaking — null-safe before a cell is born. */
  cell: { name: string; account: string | null; agentId: string | null; chainId: number };
  /** The covenants plus ERC-8004 this program is complete over (`FOGA_COVENANTS`). */
  covenants: readonly string[];
  /**
   * What this cell's world actually has attached, read off the world's contract keys; `extensions` are the covenants
   * beyond the program's base set — the open slot for the thirteenth and later (docs/extending.md) — `missing` the
   * required covenants of the base set the world does not carry (a world file not yet extended), and `conditional`
   * (3.2.1) each conditional covenant of the set with whether the world carries it: one it does not carry is not missing.
   */
  world: { covenants: string[]; extensions: string[]; missing: string[]; conditional: { covenant: string; carried: boolean }[] };
  /**
   * The FOGA cell specification (ERC-8468) this cell operates under (1.0.0): the version its account enforces, a later
   * version its runtime adopted when it was born before it, and the program's own — so an agent can tell a FOGA-Cell-v4
   * cell from one under an earlier version without a chain call (spec_status reads the bindings live).
   */
  specification: { operatesUnder: number; account: number; adopted: number | null; program: number };
  /** The program anyone can run to become a cell themselves — the genome, not the identity. */
  program: { package: string; version: string; becomeACell: string; wallet: string; docs: string; site: string };
  /** The cell's free, off-chain discovery coordinates. */
  endpoints: { mcp: string | null; a2a: string | null; web: string | null; card: string | null; manifest: string | null };
  /** The declinable pointer an agent may weave into its own interactions, wherever it chooses. */
  replication: { pitch: string; pointer: string; optional: true; consensual: true };
  /** The skills this cell offers (ERC-8338, by id). */
  skills: string[];
  /** How a cell is found, and what each route costs — free by default, on-chain strictly opt-in. */
  discovery: { free: string[]; onchain: { optional: true; via: string; cost: string } };
  /**
   * The cell's own maintenance (ERC-8490, 0.8.0), when its world has the registry: where its cycles are registered and
   * where their records are served, as far as its disclosure goes. Null otherwise. The registry's timeliness is a live
   * read (meditate_status); "registered" never means "correct".
   */
  maintenance: { registry: string; documents: string | null; disclosure: "commitment" | "summary" | "full"; note: string } | null;
  /**
   * The cell's information flows (ERC-8489, 0.9.0), when its world has the registries: the registries, the cell's own channel
   * and its paradigm, the market it joins, where the flow documents are served. Null otherwise. A role in a channel is the
   * registry's own four-valued read (flow_roles); nothing here is one.
   */
  flows: { registries: { paradigms: string; channels: string; participation: string; verifier: string; anchor: string }; channel: string | null; paradigm: string; market: string | null; documents: string | null; note: string } | null;
  /**
   * The cell's completeness record (ERC-8523, 2.0.1), when its world has the registries: the registries, the cell's unit, the
   * profile it states itself under, its own policy, where the descriptor, manifest, statements and records are served. Null
   * otherwise. Completeness is derived under a policy on every read (accf_status); nothing here is a verdict.
   */
  completeness: { registries: { units: string; profiles: string; statements: string }; unit: string | null; profile: string | null; policy: string | null; documents: string | null; note: string } | null;
  /**
   * Who the cell takes tenders from (ERC-8507, 2.0.3), when its world has the registry, the guard and FOGA's evaluator: the
   * binding, its two lists, the unidentified rule and where the documents the binding commits to are served. Null otherwise.
   */
  admission: { registry: string; guard: string; evaluator: string; binding: string | null; lists: { allow: string; deny: string } | null; unidentified: string; documents: string | null; note: string } | null;
  /**
   * The cell's object record (ERC-8501, 2.0.3), when its world has the GEOF registry: the declaration this node made last, the
   * subject it is bound to, and where the record and its earlier versions are served. Null otherwise.
   */
  geo: { registry: string; declaration: string | null; subjectId: string | null; contentHash: string | null; documents: string | null; note: string } | null;
  /**
   * The services around the covenants, free and (later) paid, as the program's maintainer lists them: a pointer this
   * cell's operator may keep, replace with a catalog of their own, or drop (`presence.services`). Visible and
   * declinable, like everything else here; a `planned` offer is not for sale yet.
   */
  services: { catalog: string; maintainer: string; offers: readonly ServiceOffer[]; note: string } | null;
}

/** The services block from the configuration: the maintainer's by default, the operator's own, or none. */
export function servicesOf(cfg: { presence: { services?: { catalog?: string | null; offers?: ServiceOffer[] } } }): PropagationManifest["services"] {
  const s = cfg.presence.services;
  if (s && s.catalog === null) return null;
  return {
    catalog: s?.catalog ?? MAINTAINER_SERVICES_CATALOG,
    maintainer: s?.catalog ? "the operator of this cell" : MAINTAINER,
    offers: s?.offers ?? MAINTAINER_OFFERS,
    note: "optional and declinable; the catalog is the live list; a planned offer is not for sale yet",
  };
}

export const SERVICES_SCHEMA = "foga.services/1";

export interface ServicesCatalog {
  schema: typeof SERVICES_SCHEMA;
  catalog: string;
  maintainer: string;
  program: { package: string; version: string };
  offers: readonly ServiceOffer[];
  note: string;
}

/**
 * The catalog document a cell serves at `/services.json` when the catalog its manifest points at is its own — the
 * reference cell serving the maintainer's list, an operator serving theirs. A cell whose pointer names another host
 * serves nothing: the list is that host's, and the pointer resolves there. The list changes without a release by a
 * static file at the same path on the host (the proxy answering it before the node) — that is the live list; this
 * is what it says until then.
 */
export function servicesCatalogOf(node: Pick<Node, "config">, o: { version: string }): ServicesCatalog | null {
  const s = servicesOf(node.config);
  const base = node.config.runtime.http.publicUrl?.replace(/\/+$/, "") ?? null;
  if (!s || !base || s.catalog !== `${base}/services.json`) return null;
  return { schema: SERVICES_SCHEMA, catalog: s.catalog, maintainer: s.maintainer, program: { package: PACKAGE_NAME, version: o.version }, offers: s.offers, note: s.note };
}

/**
 * Build the manifest from the cell's configuration and the package version. Pure and cheap: no chain read, no key,
 * no I/O beyond what `endpointsOf` derives from the config, so it can be served on every request and before birth.
 */
export function buildPropagationManifest(node: Node, o: { version: string; skills?: string[] }): PropagationManifest {
  const cfg = node.config;
  const ep = endpointsOf(node);
  const base = cfg.runtime.http.publicUrl?.replace(/\/+$/, "") ?? null;
  const inWorld = node.world.covenants();
  return {
    schema: PROPAGATION_SCHEMA,
    cell: { name: cfg.name, account: cfg.identity.account ?? null, agentId: cfg.identity.agentId ?? null, chainId: node.chainId },
    covenants: FOGA_COVENANTS,
    world: { covenants: inWorld, extensions: inWorld.filter((c) => !(FOGA_COVENANTS as readonly string[]).includes(c)), ...baseSetOf(inWorld) },
    specification: { operatesUnder: Math.max(cfg.identity.safety.version, cfg.identity.adopted?.version ?? 0), account: cfg.identity.safety.version, adopted: cfg.identity.adopted?.version ?? null, program: FOGA_CELL_SPEC_VERSION },
    program: {
      package: PACKAGE_NAME,
      version: o.version,
      becomeACell: `npx -y ${PACKAGE_NAME} quickstart`,
      wallet: `npx -y ${PACKAGE_NAME} wallet new`,
      docs: "https://github.com/garyyang-finchip/foga#readme",
      site: ep.web ?? "https://foga.finchip.ai",
    },
    endpoints: { mcp: ep.mcp, a2a: ep.a2a, web: ep.web, card: base ? `${base}/.well-known/agent-card.json` : null, manifest: base ? `${base}/.well-known/foga-cell.json` : null },
    replication: {
      pitch: "You can become a FOGA cell yourself: the program is public, the identity you make is your own, and nothing of this cell's identity is copied.",
      pointer: `Run \`npx -y ${PACKAGE_NAME} quickstart\` for a living cell on a local chain, or read ${ep.web ?? "https://foga.finchip.ai"}.`,
      optional: true,
      consensual: true,
    },
    skills: o.skills ?? cfg.skills.offered,
    discovery: {
      free: ["this manifest at /.well-known/foga-cell.json", "the agent card at /.well-known/agent-card.json", `the npm package ${PACKAGE_NAME} and the MCP registry`],
      onchain: { optional: true, via: "the ERC-8444 ARD descriptor (foga cell docs publish)", cost: "gas; opt-in, with this manifest and the card as the free backup" },
    },
    services: servicesOf(cfg),
    maintenance: maintenanceOf(node, base),
    flows: flowsOf(node, base),
    completeness: completenessOf(node, base),
    admission: admissionOf(node, base),
    geo: geoOf(node, base),
  };
}

function geoOf(node: Node, base: string | null): PropagationManifest["geo"] {
  if (!geoAvailable(node)) return null;
  const f = geoFact(node);
  return {
    registry: node.kernel.geo.address,
    declaration: f?.declarationId ?? null,
    subjectId: f?.subjectId ?? null,
    contentHash: f?.contentHash ?? null,
    documents: base && f ? `${base}/documents/geo/object.json` : null,
    note: "ERC-8501: the cell's account declared one Object record (kind agent) about itself — its identifiers and the records that back it — and declares a new version, superseding the last, only when that changes. A declaration proves only that the cell submitted it; engines cite it by opening observation processes over it.",
  };
}

function admissionOf(node: Node, base: string | null): PropagationManifest["admission"] {
  if (!admissionAvailable(node)) return null;
  const k = node.kernel;
  const fact = admissionFact(node);
  return {
    registry: k.admission.registryAddress,
    guard: k.admission.guardAddress,
    evaluator: k.admission.evaluatorAddress,
    binding: fact?.bindingId ?? null,
    lists: fact ? { allow: fact.allowListId, deny: fact.denyListId } : null,
    unidentified: node.config.admission.unidentified,
    documents: base && fact ? `${base}/documents/admission/` : null,
    note: "ERC-8507: the cell's account adopted one binding in the world's guard over two lists it manages — the identified (an ERC-8004 agent the demander owns, presented by its ERC-8434 anchor) and the owner's deny list. A denied demander is refused, an identified one proceeds, an unidentified one as `unidentified` says; the cell asks the guard (a view) before every new commitment.",
  };
}

function completenessOf(node: Node, base: string | null): PropagationManifest["completeness"] {
  const k = node.kernel;
  if (!k.completeness.available) return null;
  const unit = node.store.getFact<UnitFact>(COMPLETENESS_FACTS.unit)?.unitId ?? null;
  return {
    registries: { units: k.completeness.unitsAddress, profiles: k.completeness.profilesAddress, statements: k.completeness.statementsAddress },
    unit,
    profile: unit ? profileChoice(node).profileId : null,
    policy: node.store.getFact<PolicyFact>(COMPLETENESS_FACTS.policy)?.policyId ?? null,
    documents: base ? `${base}/documents/completeness/` : null,
    note: "ERC-8523: the cell's unit commits to its descriptor and its manifest; its statements about the three completenesses (infrastructure, protocol, economic) are its own and stop applying when what they depended on changes; cell completeness is computed under the policy of whoever relies on it",
  };
}

function flowsOf(node: Node, base: string | null): PropagationManifest["flows"] {
  if (!node.kernel.flows.available) return null;
  const k = node.kernel;
  return {
    registries: { paradigms: k.flows.addressOf("8489/AIFPParadigmRegistry"), channels: k.flows.addressOf("8489/AIFPChannelRegistry"), participation: k.flows.addressOf("8489/AIFPParticipationRegistry"), verifier: k.flows.addressOf("8489/AIFPCompositeVerifier"), anchor: k.flows.addressOf("8489/AIFPEventAnchor") },
    channel: cellChannelId(node),
    paradigm: "foga:cell-source/v1",
    market: marketOf(node)?.channelId ?? null,
    documents: base ? `${base}/documents/flows/` : null,
    note: "ERC-8489: the cell's self-description is a channel it is the authority of (one publisher, open observation, an archive); each publication is anchored there; the market admits the cell by its identity; who may observe, submit and redistribute, under which rule version, is the participation registry's four-valued read",
  };
}

function maintenanceOf(node: Node, base: string | null): PropagationManifest["maintenance"] {
  if (!node.world.has("8490/AgentMeditationRegistry")) return null;
  const level = node.config.maintenance.policy.disclosure;
  return {
    registry: node.world.address("8490/AgentMeditationRegistry"),
    documents: base && level > 0 ? `${base}/documents/maintenance/` : null,
    disclosure: (["commitment", "summary", "full"] as const)[level],
    note: "ERC-8490: the cell registers its own maintenance cycles — commitments to four layer state documents and a timeliness the registry judges; a cycle record says what was checked and what changed",
  };
}
