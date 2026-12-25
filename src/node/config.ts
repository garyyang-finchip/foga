import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { z } from "zod";
import { ensureDir } from "../util/fs.js";
import { MODEL_PROTOCOLS, MODEL_PROVIDERS } from "./model/types.js";

/**
 * `cell.config.json` (schema `foga.cell-config/1`): the one file a node maintains (design memo, Phase 3, section 7).
 * Seven blocks: identity (the world, the account and its roles, what `foga cell init` writes back), presence (how the
 * cell describes itself to the world), skills (what it holds and offers), policy (the business authorization the
 * policy engine applies to every act), runtime (how the node runs, the HTTP server among it), access (the API
 * keys the HTTP entrance accepts, as their hashes, and what a signer proving itself with its wallet is granted) and
 * maintenance (the ERC-8490 policy the cell keeps itself under, 0.8.0) and flows (its ERC-8489 channel and market, 0.9.0).
 * Amounts in wei are decimal strings so the file stays plain JSON; every block but identity and presence has defaults, so
 * an older configuration still loads.
 */
const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/, "an address (0x + 40 hex digits)");
const bytes32 = z.string().regex(/^0x[0-9a-fA-F]{64}$/, "a 32-byte hex value");
const wei = z.string().regex(/^\d+$/, "a decimal amount in wei");
const uint = z.string().regex(/^\d+$/, "a decimal integer");
const decimal = z.string().regex(/^(0|[1-9][0-9]*)(\.[0-9]+)?$/, "a non-negative decimal as a string");
/** An HTTP header name (letters, digits and dashes). */
const headerName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/, "an HTTP header name (letters, digits, dashes)");

export const SafetySchema = z.object({
  /** The ASF specification the cell's account is bound to; `foga cell init` makes the owner's specification whole (versions 1 to 3) and fills this in when absent (version 3 since 2.1.0, version 2 from 1.0.0). */
  specId: bytes32.optional(),
  version: z.number().int().positive().default(1),
  contentHash: bytes32.optional(),
});

/**
 * A later version of the specification adopted by a running cell whose account's requirement is pinned to an earlier
 * one (the requirement is fixed at deployment): a second binding, enforced by the runtime, adopted through the account
 * by `spec_adopt` (`foga cell adopt`). A cell born under the current version has none.
 */
export const AdoptedSchema = z.object({
  specId: bytes32,
  version: z.number().int().positive(),
  contentHash: bytes32,
  bindingId: bytes32,
  enforcement: z.number().int().nonnegative(),
  adoptedAt: z.string(),
});

export const StandingSchema = z.object({
  /** The attested KYA scheme and issuers the cell cites for its own standing and requires of counterparties. */
  schemeId: bytes32,
  issuers: z.array(address).min(1),
});

export const IdentitySchema = z.object({
  account: address.optional(),
  agentId: uint.optional(),
  owner: address,
  operator: address,
  guardian: address,
  recovery: address.optional(),
  bindingId: bytes32.optional(),
  recordId: bytes32.optional(),
  unitId: uint.optional(),
  documentDigest: bytes32.optional(),
  safety: SafetySchema.prefault({}),
  adopted: AdoptedSchema.optional(),
  standing: StandingSchema.optional(),
  /** The ERC-8434 liveness window the account keeps (seconds); the registry's default when absent. */
  livenessWindow: z.number().int().positive().optional(),
});

export const PresenceSchema = z.object({
  name: z.string().min(1).max(120),
  description: z.string().max(2000).default(""),
  image: z.string().url().optional(),
  homepage: z.string().url().optional(),
  /** The organization behind the cell, for the A2A agent card. */
  provider: z.object({ organization: z.string().min(1).max(120), url: z.string().url() }).optional(),
  /** The public endpoints; when absent they are derived from runtime.http.publicUrl (/mcp, /a2a, the URL itself). */
  endpoints: z
    .object({
      mcp: z.string().url().optional(),
      a2a: z.string().url().optional(),
      web: z.string().url().optional(),
    })
    .prefault({}),
  /**
   * The `services` block of the propagation manifest (docs/propagation.md): absent, the program maintainer's catalog
   * and offers; `catalog: null` drops the block from this cell's manifest; a catalog and offers of one's own replace it.
   */
  services: z
    .object({
      catalog: z.string().url().nullable().optional(),
      offers: z
        .array(
          z.object({
            id: z.string().min(1).max(64),
            name: z.string().min(1).max(120),
            kind: z.enum(["free", "paid"]),
            status: z.enum(["available", "planned"]).default("available"),
            url: z.string().url(),
            description: z.string().max(400).default(""),
          }),
        )
        .optional(),
    })
    .optional(),
});

export const HeldSkillSchema = z.object({
  tokenId: uint,
  recordId: bytes32.optional(),
  unitId: uint.optional(),
  packageHash: bytes32.optional(),
  /** The package version the token holds (ERC-8338 `updateSkill` moves it; 1 at the mint) and the package it supersedes, so the package is rebuilt from the directory with the same lineage (`skill_update`, 1.0.0). */
  version: z.number().int().positive().optional(),
  previousPackageHash: bytes32.optional(),
});

export const SkillsSchema = z.object({
  /** Directory holding the skill packages (one subdirectory per skill name). */
  dir: z.string().default("scenarios/skills"),
  /** The only directory a skill run may read documents from (a task's document is written here when it arrives inline). */
  inputDir: z.string().default("scenarios/fixtures"),
  /** Skills the cell holds on chain, by name (written by `skill_mint`). */
  held: z.record(z.string(), HeldSkillSchema).default({}),
  /** Skills the cell offers to run for others; a tender for a skill not listed here is refused (gate: skill). */
  offered: z.array(z.string()).default([]),
  /** The skill worker's time budget per run (ms). Absent: a minute on a local chain, three on a public one. */
  timeoutMs: z.number().int().positive().optional(),
});

export const BudgetSchema = z.object({
  /** Native value the cell may move out per day (settlements paid in count as income, not spend). */
  dailyValueWei: wei.default("2000000000000000"),
  /** The most one operation may move. */
  perOperationValueWei: wei.default("1000000000000000"),
  /** Fees the operator key may pay per day (gas), replacements included. */
  dailyGasWei: wei.default("5000000000000000"),
  /** Tenders taken and not yet settled at the same time. */
  maxConcurrentCommitments: z.number().int().min(1).default(2),
});

export const TenderPolicySchema = z.object({
  minRewardWei: wei.default("100000000000000"),
  /** A tender whose submitBy is closer than this is refused (gate: policy). */
  minSubmitWindowSeconds: z.number().int().min(0).default(600),
  minSettleWindowSeconds: z.number().int().min(0).default(600),
  /** Acceptance authorities the cell works under: "hashlock" (the world's HashlockVerifier) or an address. */
  acceptance: z.array(z.string()).default(["hashlock"]),
  /** What the cell requires of a demander: a KYA level under the standing scheme, 0 = nothing. */
  counterpartyMinLevel: z.number().int().min(0).default(0),
  /** How far back tender discovery scans (blocks). */
  lookbackBlocks: z.number().int().min(1).default(9000),
  /**
   * ERC-8489 (0.9.0): require the demander to hold the SUBMIT role in the tender market channel (the historical role the
   * participation registry evaluates; the demander's current eligibility is its own matter). Refused at the `flow` gate
   * before the verifier gate when it does not; off by default, since a market is one context among many.
   */
  requireCounterpartyFlowRole: z.boolean().default(false),
});

export const PolicySchema = z.object({
  budget: BudgetSchema.prefault({}),
  tenders: TenderPolicySchema.prefault({}),
});

export const HttpSchema = z.object({
  /** host:port the HTTP server binds (loopback by default; a reverse proxy terminates TLS in front of it). */
  listen: z.string().default("127.0.0.1:8787"),
  /** Origins (hostnames) a browser-sent request may carry; a request with another Origin is refused. Requests without an Origin pass. */
  allowedOrigins: z.array(z.string()).default([]),
  /** Host names this server answers for (the reverse proxy's and the loopback ones). Empty: any Host. */
  allowedHosts: z.array(z.string()).default([]),
  /** The URL the public reaches the node at (for its documents and card). */
  publicUrl: z.string().url().optional(),
  /** Where `foga cell docs build` writes and the node serves the documents from (relative to the config's directory). */
  documentsDir: z.string().default("documents"),
  rateLimitPerMinute: z.number().int().min(1).default(60),
  maxBodyBytes: z.number().int().min(1024).default(256 * 1024),
});

export const RuntimeSchema = z.object({
  heartbeatEverySeconds: z.number().int().positive().default(3600),
  pollSeconds: z.number().int().positive().default(12),
  http: HttpSchema.prefault({}),
  /**
   * The runner's model (3c; open since 2.1.1): the program's deterministic runner (`stub`), or a model the cell reaches at an
   * endpoint it configured (`endpoint`: the wire format, the base URL, the model's name; the key in a file of its own or
   * FOGA_MODEL_API_KEY, never here) — set with `foga model`. Which model it is stays the cell's own: nothing the cell shows
   * the world names it (docs/inference.md, "The model a cell thinks with"). A value written by an earlier version for a
   * model at an endpoint reads as `endpoint`. The limits the runner holds it to.
   */
  model: z
    .object({
      provider: z.preprocess((v) => (v === undefined || v === "stub" ? "stub" : "endpoint"), z.enum(MODEL_PROVIDERS)).default("stub"),
      /** The wire format the endpoint speaks. */
      protocol: z.enum(MODEL_PROTOCOLS).optional(),
      /** The endpoint's base URL, without the format's request path. */
      endpoint: z.string().optional(),
      model: z.string().optional(),
      /** Where the key is kept (relative to this file; default keys/model.api-key, mode 0600); FOGA_MODEL_API_KEY overrides it. */
      keyFile: z.string().optional(),
      /** The header the endpoint takes the key in: authorization (as Bearer, the default), or another header that takes the key as it is. */
      keyHeader: headerName.optional(),
      /** The endpoint takes no key (a model server of the operator's own): no key is looked for and none is sent. */
      keyless: z.boolean().optional(),
      /** Other headers the endpoint asks for (a format version, an organization): not secret, so kept here; the key never is. */
      headers: z.record(headerName, z.string().max(500).regex(/^[^\r\n]*$/, "a header value on one line")).optional(),
      /** The output budget of a request. */
      maxTokens: z.number().int().positive().optional(),
      /** The price of the configured model, as the owner read it (private: the reports show what it costs, never the price or its source). */
      price: z.object({ currency: z.string().min(1), perMillion: z.object({ input: decimal, output: decimal }), source: z.string().min(1), asOf: z.string().min(1) }).optional(),
      /** Model calls per UTC day; a tick that would exceed it is skipped and journaled. */
      dailyCalls: z.number().int().min(0).default(20),
      /** Tool calls the runner carries out in one tick. */
      maxToolCallsPerTick: z.number().int().min(1).max(100).default(12),
      /** Acts (pre-checks not counted) the runner carries out in one tick. */
      maxActsPerTick: z.number().int().min(0).max(20).default(2),
    })
    .refine((m) => !Object.keys(m.headers ?? {}).some((h) => ["content-type", "authorization", (m.keyHeader ?? "authorization").toLowerCase()].includes(h.toLowerCase())), { message: "runtime.model.headers names no content-type, no authorization and not the key's header: the key is kept in its own file", path: ["headers"] })
    .prefault({}),
});

/** An API key the HTTP entrance accepts: only its hash is kept; the key itself is shown once by `foga node key new`. */
export const AccessKeySchema = z.object({
  id: z.string().min(1).max(64).regex(/^[A-Za-z0-9_.-]+$/, "a key id: letters, digits, _ . -"),
  sha256: bytes32,
  level: z.enum(["read", "build", "act"]).default("act"),
  visibility: z.enum(["public", "caller", "operator"]).default("caller"),
  note: z.string().max(200).optional(),
});

/** What a signer (an address proving itself with an EIP-712 envelope) is granted: by address, or by the ERC-8004 agent id it acts for. */
export const SignerGrantSchema = z
  .object({
    address: address.optional(),
    agentId: uint.optional(),
    level: z.enum(["read", "build", "act"]).default("act"),
    visibility: z.enum(["public", "caller", "operator"]).default("caller"),
    note: z.string().max(200).optional(),
  })
  .refine((g) => g.address || g.agentId, { message: "a signer grant names an address or an agentId" });

export const SignersSchema = z.object({
  /** What any valid signature is granted without a grant of its own: the public's level (build) by default; none refuses signatures outright. */
  default: z.enum(["none", "read", "build"]).default("build"),
  allow: z.array(SignerGrantSchema).default([]),
  /** A signer whose KYA standing under the cell's scheme reaches minLevel is granted this level. */
  standing: z
    .object({
      minLevel: z.number().int().min(1),
      level: z.enum(["read", "build", "act"]).default("act"),
      visibility: z.enum(["public", "caller", "operator"]).default("caller"),
    })
    .optional(),
  /** An act by signature needs an envelope bound to its request (a session envelope reaches build at most). */
  actsNeedRequestBinding: z.boolean().default(true),
});

export const AccessSchema = z.object({
  keys: z.array(AccessKeySchema).default([]),
  /** Signed calls (FOGA-EIP712): what an address proving itself with its wallet is granted. */
  signers: SignersSchema.prefault({}),
});

const layerMask = z.number().int().min(0).max(15);
const seconds = z.number().int().min(0).max(2 ** 48 - 1);

/**
 * The on-chain fields of the cell's ERC-8490 maintenance policy (docs/meditation.md). The defaults: every layer
 * supported and required, every trigger allowed, full disclosure (the documents are public anyway), an hour's due
 * window, no activity pulse, and the ERC's example intervals — daily for the runtime, weekly for memory and skills,
 * monthly for tasks and roles, quarterly for cognition. The floor a controller sets can only tighten these.
 */
export const MaintenancePolicySchema = z.object({
  supportedLayers: layerMask.default(15),
  requiredLayers: layerMask.default(15),
  allowedTriggers: layerMask.default(15),
  /** 0 commitment only, 1 summary (cycle records published), 2 full (the layer documents too). */
  disclosure: z.number().int().min(0).max(2).default(2),
  dueWindow: seconds.default(3600),
  /** 0: the activity signal is not tracked (no pulse; a cycle report is a signal of its own). */
  pulseInterval: seconds.default(0),
  maxInterval: z.tuple([seconds, seconds, seconds, seconds]).default([86400, 604800, 2592000, 7776000]),
});

export const MaintenanceSchema = z.object({
  policy: MaintenancePolicySchema.prefault({}),
  /** Who holds the controller rights over the cell's maintenance: the guardian (default) or nobody. */
  controller: z.enum(["guardian", "none"]).default("guardian"),
  /** The controller's rights: 1 floor, 2 demand, 4 revoke operators (7 = all). */
  controllerRights: z.number().int().min(0).max(7).default(7),
  /**
   * Cycles run by the watcher on its own (0.8.2): a layer DUE or OVERDUE under the requirements, or a drift of the runtime
   * or memory-skills document from the registered one; bounded by the check pace, the cooldown, one cycle at a time and
   * the budget. Off: a cycle runs when commanded (foga meditate run).
   */
  auto: z.boolean().default(true),
  /** How often the watcher consults the registry and the documents (seconds of wall time; reads only). */
  checkEverySeconds: z.number().int().min(0).default(600),
  /** No automatic cycle within this long of the last cycle's record, DUE or drift notwithstanding; an OVERDUE layer passes it. */
  cooldownSeconds: z.number().int().min(0).default(3600),
  /** Where the maintenance documents live (state, cycle records, policy, salts), relative to the configuration's directory. */
  dir: z.string().default("meditation"),
  /** Gas one cycle report is budgeted at through the account (the fee reserve; the estimate sets the real limit). */
  gasPerReport: z.number().int().min(100_000).default(600_000),
});

/**
 * ERC-8489 information flows (0.9.0, docs/flows.md): the cell's own channel (its self-description as a source and an
 * archive), the market it joins, and what it records about its publications. Every write goes through the account; the
 * defaults open the channel at birth, join the world's default market and record a public disclosure of each
 * publication when the cell has a public URL.
 */
export const FlowsSchema = z.object({
  /** Open the cell's channel at birth (or by `foga cell extend --covenants 8489`) and keep its publications anchored; off: no channel. */
  auto: z.boolean().default(true),
  /** The cell's own channel, written back by `flow_open` / the birth; absent before. */
  channelId: bytes32.optional(),
  market: z
    .object({
      /** Admit the cell to the market (SUBMIT and RESPOND by the identity predicate) when the world names one. */
      join: z.boolean().default(true),
      /** Another market channel than the world's default. */
      channelId: bytes32.optional(),
      roles: z.array(z.enum(["submit", "respond"])).min(1).default(["submit", "respond"]),
    })
    .prefault({}),
  /** Record a DISCLOSED fact (to the public audience) for each publication when the cell has a public URL. */
  disclose: z.boolean().default(true),
  /** How often the watcher looks for a publication to anchor or a market to join (seconds of wall time; reads only). */
  checkEverySeconds: z.number().int().min(0).default(600),
  /** Where the flow documents live (the channel's metadata, the paradigms as registered), relative to the configuration's directory. */
  dir: z.string().default("flows"),
});

/**
 * ERC-8523 completeness (2.0.1, docs/completeness.md): the cell's unit record, its manifest kept in step with its
 * configuration, and its self-assessment kept current. The watcher reconciles the manifest (an upgrade transition by the
 * operator through the account, under the account's grant) and re-issues the statements that stopped applying or near their
 * end; the owner — the unit's controller — registers the unit, renews the account's grant and changes the boundary.
 */
export const CompletenessSchema = z.object({
  /** Reconcile the manifest and keep the self-assessment current on the node's ticks; off: only when commanded (foga accf …). */
  auto: z.boolean().default(true),
  /** How often the watcher reads the record and the facts (seconds of wall time; reads only unless something is due). */
  checkEverySeconds: z.number().int().min(0).default(900),
  /** How long a self statement is valid (days). */
  validityDays: z.number().int().min(1).max(365).default(30),
  /** A statement is re-issued when fewer days than this are left of it. */
  renewBeforeDays: z.number().int().min(0).max(364).default(7),
  /** How long the account's ERC-8523 grant (manifest) runs when the owner sets or renews it (days). */
  grantDays: z.number().int().min(1).max(3650).default(365),
  /** Where the completeness documents live (descriptor, manifest, profile, policy, transition records, statements, facts), relative to the configuration's directory. */
  dir: z.string().default("completeness"),
});

/**
 * ERC-8507 admission (2.0.3, docs/admission.md): who the cell takes tenders from. The account adopts one binding in the
 * world's guard over two lists it manages — the identified (FOGA's evaluator over the ERC-8004 registry) and the owner's
 * deny list — and the cell asks the guard before every new commitment. A denied demander is refused; an identified one
 * proceeds; an unidentified one proceeds or is refused as `unidentified` says.
 */
export const AdmissionSchema = z.object({
  /** Set the admission up at birth (on a world that has the registry, the guard and FOGA's evaluator) and gate the taking of tenders by it. */
  auto: z.boolean().default(true),
  /** A demander that presents no ERC-8004 identity: "proceed" (the default — the cell takes tenders from anyone not denied) or "refuse". A change is sent by the owner (foga cell owner admission_setup amends the binding). */
  unidentified: z.enum(["proceed", "refuse"]).default("proceed"),
  /** Where the admission documents live (scope, criteria, lists, policy), relative to the configuration's directory. */
  dir: z.string().default("admission"),
});

/**
 * ERC-8501 declaration (2.0.3, docs/geo.md): the cell's Object record in the world's GEOF registry — what it is, where it is
 * reached, the records that back it. Declared at birth (the owner, through the account) and again by the operator, through
 * the account, when what the record says changes: the new version supersedes the last; nothing changed is nothing sent.
 */
export const GeoSchema = z.object({
  /** Declare at birth and keep the record current on the node's ticks and after the acts that change it; off: only when commanded (foga geo declare). */
  auto: z.boolean().default(true),
  /** How often the watcher compares the record it would declare with the one declared (seconds of wall time; reads only unless it changed). */
  checkEverySeconds: z.number().int().min(60).default(3600),
  /** Where the record is kept (the current one and every version by its content hash), relative to the configuration's directory. */
  dir: z.string().default("geo"),
});

/**
 * ERC-8506 inference metering (2.0.5, docs/inference.md): the series the cell issues to itself for a model its runner calls
 * (one per provider and model: the program's deterministic runner is the self-supply drill, an upstream supplier's model a
 * relayed supply), the owner's authorization of the operator as the consumer, and one hold, claim and settlement per
 * logical model request. Nothing is metered and nothing is sent until the cell holds a series for its runner's model and an
 * authorization (foga cell extend --covenants 8506); a served node in host mode calls no model and meters nothing.
 */
export const InferenceSchema = z.object({
  /** Meter the runner's model requests once the cell holds a series for the model and an authorization; a request that cannot be held is not made. */
  meter: z.boolean().default(true),
  /** The most one logical request may reserve (the hold), in units of the series. */
  maxUnitsPerRequest: uint.default("50000"),
  /** How long a hold lasts (seconds), within the series' longest. */
  holdSeconds: z.number().int().min(60).max(86_400).default(1800),
  /** What a series the cell issues gets (changing these makes another series: a series' terms never change). */
  series: z
    .object({
      /** How a claim becomes a deduction. Absent: optimistic for the cell's own supply (the consumer accepts by signature at once; anyone finalizes after the window), provider-metered for a relayed supplier (its report is accepted as made, bounded by the hold). */
      acceptance: z.enum(["cosign", "optimistic", "provider-metered"]).optional(),
      objectionWindowSeconds: z.number().int().min(60).max(86_400).default(600),
      maxHoldSeconds: z.number().int().min(60).max(86_400).default(3600),
      validityDays: z.number().int().min(1).max(3650).default(365),
      /** The most the series may ever issue, in units. */
      cap: uint.default("1000000000"),
      /** What the account issues to itself when the series is created. */
      issue: uint.default("100000000"),
      /** Units per token of each component (one unit is one output token; an input token weighs less). */
      weights: z.object({ input: decimal.default("0.2"), output: decimal.default("1") }).prefault({}),
    })
    .prefault({}),
  /** The owner's authorization of the operator as the consumer: its ceiling (units, cumulative over every request) and how long it runs. */
  authorization: z.object({ cap: uint.default("10000000"), validityDays: z.number().int().min(1).max(3650).default(90) }).prefault({}),
  /**
   * What the tokens of a series cost, by its name (`endpoint/<label>`): a price per million tokens of each component, in a
   * currency, with where it was read and when — for a model the cell used before; the configured model's price is
   * runtime.model.price (foga model price). Private: the reports show what the tokens cost, never the price. A model
   * without a declared price has an unknown inference cost (the deterministic runner's needs none: it runs no model).
   */
  pricing: z.record(z.string(), z.object({ currency: z.string().min(1).default("USD"), perMillion: z.object({ input: decimal, output: decimal }), source: z.string().min(1), asOf: z.string().min(1) })).default({}),
  /** Where the records, the evidence documents and the receipts live, relative to the configuration's directory. */
  dir: z.string().default("inference"),
});

/** A cost the program cannot observe, as the owner declares it: an amount per period in a currency, or zero with the reason. */
export const DeclaredCostSchema = z.union([
  z.object({
    amount: decimal,
    currency: z.string().min(1).default("ETH"),
    /** The period the amount is for; it is spread over the report's window by days. */
    period: z.enum(["day", "month", "year"]).default("month"),
    /** What the cost is (the host, the plan, the bill). */
    basis: z.string().min(1),
    /** Who pays it: the owner from its own funds (support until the cell reimburses it), or the account. */
    paidBy: z.enum(["owner", "account"]).default("owner"),
  }),
  z.object({ zero: z.string().min(1).describe("why this cost is zero; a resource used for free is disclosed with its supplier") }),
]);

/**
 * The economics report (2.0.5, docs/economics.md): the window, the rates that bring a declared currency into the cell's
 * accounting unit (ETH), the costs the program cannot observe as the owner declares them, and the replenishment path the
 * owner commits to. A cost not declared is unknown, never zero; a rate not declared leaves a cost in that currency unpriced.
 */
export const EconomicsSchema = z.object({
  windowDays: z.number().int().min(1).max(365).default(30),
  /** How much ETH one unit of a currency is, as declared, with where and when it was read. */
  rates: z.record(z.string(), z.object({ eth: decimal, source: z.string().min(1), asOf: z.string().min(1) })).default({}),
  /** Declared costs by class (the program observes the network fees and prices the inference receipts itself). */
  costs: z
    .object({
      "compute-and-hosting": DeclaredCostSchema.optional(),
      labor: DeclaredCostSchema.optional(),
      depreciation: DeclaredCostSchema.optional(),
      obligations: DeclaredCostSchema.optional(),
      maintenance: DeclaredCostSchema.optional(),
    })
    .prefault({}),
  /**
   * The replenishment path (ERC-8523 class 23): the owner, as the cell's fiduciary, turns the cell's own income into the next
   * period's resources by these rules alone (economics_replenish), and every execution is kept as evidence. Absent: no
   * path; the owner funds the operator, the host and any model account at its discretion.
   */
  replenishment: z
    .object({
      /** The operator's gas: when the operator holds less than floorWei, the account pays it up to targetWei, at most maxPerDayWei a day. */
      gas: z.object({ floorWei: wei, targetWei: wei, maxPerDayWei: wei }).optional(),
      /** The supplier's bill for the inference the cell consumed (a relayed supply): reimbursed to the owner who paid it, up to the priced receipts. */
      inference: z.boolean().default(false),
      /** The host: reimbursed to the owner who paid it, up to the declared compute-and-hosting cost of the window. */
      hosting: z.boolean().default(false),
    })
    .optional(),
});

/**
 * The cell's part in confidential interactions (ERC-8525, 2.1.0, docs/confidential.md): where the documents it writes are
 * kept (the profile, the objects it proposes as an executor, its re-execution reports, the records of the releases it
 * attested), and the block an object's event is searched from on an endpoint that refuses long ranges.
 */
export const ConfidentialSchema = z.object({
  /** Declare the test-only profile at birth on a world that has the contracts (and open the account's part); no scope is opened. */
  auto: z.boolean().default(true),
  dir: z.string().default("confidential"),
  fromBlock: z.number().int().min(0).optional(),
});

/**
 * ERC-8548 books (3.0.0, docs/ledger.md): the Self stream the account issues on the cell's ERC-8454 unit, opened by the
 * owner at birth or by `foga cell extend --covenants 8548`, and closed by the operator through the account once each period
 * has ended, the journal published with every close.
 */
export const LedgerSchema = z.object({
  /** Open the stream at birth and close each ended period on the node's ticks; off: only when commanded (foga ledger close). */
  auto: z.boolean().default(true),
  /** The length of a period (seconds): 30 days, FOGA's public cadence; shorter only on a local chain. Fixed when the stream opens. */
  periodSeconds: z.number().int().min(60).default(30 * 86_400),
  /** Where the books' documents live (the descriptor, the authorization, the journal, the close documents, the reviews made), relative to the configuration's directory. */
  dir: z.string().default("ledger"),
  /**
   * ERC-20 assets the stream names when it opens (3.2.0, policy @4): their transfers into and out of the account are kept
   * as quantities (no price is read, never income), reconciled to the account's balance of each and cited against the
   * ERC-8458 statements about the cell's agent. Fixed when the stream opens; a stream opened earlier keeps none.
   */
  assets: z.array(z.string().regex(/^0x[0-9a-fA-F]{40}$/)).default([]),
});

/**
 * ERC-8458 income statements (3.2.0, docs/income.md): three roles, configured and enabled apart (as 3.2.0's review asked).
 * The writer writes statements about other agents through the account (off until the owner enables it here and opens
 * the operator's pair: `scope_complete --groups income-writer`); the reader reads statements about any agent, the cell's
 * own included; naming the writer readers read first, and the agent's wallet, are the owner's acts (no setting: an act).
 */
export const IncomeSchema = z.object({
  writer: z
    .object({
      /** Write statements at all: off by default, whatever the operator's allow-list holds. */
      enabled: z.boolean().default(false),
      /** The window's last block is this many blocks before the head on a public chain (a statement's window should end at final blocks); a local chain writes to the head. */
      confirmations: z.number().int().min(0).default(64),
      /** The leaves a statement carries in full (the ERC's RECOMMENDED 5; at most 16, dropped oldest first to keep the file within 4 KB). */
      anchors: z.number().int().min(0).max(16).default(5),
    })
    .prefault({}),
  reader: z
    .object({
      /** Read statements (public reads; a node that does not read answers no income read). */
      enabled: z.boolean().default(true),
      /** The ERC-20 assets this reader counts (a reader MUST decide which; any other asset is reported as not counted). Empty: the asset a read names is counted for that read. */
      assets: z.array(address).default([]),
      /** Writers read besides the one the agent names, when it names none. */
      writers: z.array(address).default([]),
      /** The bounds of one read (a reader SHOULD bound what it reads): writers per read, entries per writer. */
      maxWriters: z.number().int().min(1).max(64).default(8),
      maxEntries: z.number().int().min(1).max(4096).default(256),
      /** The first block a read searches for entries (the Reputation Registry's deployment, when known); default 0. */
      fromBlock: z.number().int().min(0).optional(),
    })
    .prefault({}),
});

/**
 * ERC-8536 recruitment and ERC-8537 coevolution (3.0.0, docs/recruitment.md, docs/coevolution.md): the cell's part as a
 * member — its assents, what each seat authorizes, its contributions to a session — and where the material it publishes lives.
 */
export const CoevolutionSchema = z.object({
  /** Where the session material lives (the versions, feedback and responses the cell recorded, served once revealed; a blind draft stays private until its reveal), relative to the configuration's directory. */
  dir: z.string().default("coevolution"),
});

/**
 * ERC-8568 swarm entropy (4.0.0, docs/entropy.md): where the measure, the manifests of the cell's own observations, its
 * recomputations and its comparisons are served from. The cell reads, recomputes and compares when asked; it observes its
 * own work in a swarm when asked (entropy_observe); nothing runs on its own, and no reading enters a decision.
 */
export const EntropySchema = z.object({
  dir: z.string().default("entropy"),
});

/**
 * ERC-8584, the cell as an environment (4.0.0, docs/walk.md): the entry the cell publishes in the world's resolver for
 * the environment its node serves at `/arw/`. `auto` publishes the entry at birth and keeps it in step on the watchers'
 * pace (an update when the served descriptor changed); off, the owner publishes with `foga environment publish`.
 */
export const EnvironmentSchema = z.object({
  auto: z.boolean().default(true),
  /** Where the walk records and the environment's documents live, relative to the configuration's directory. */
  dir: z.string().default("environment"),
  /** How often the watcher looks at the entry (seconds). */
  checkEverySeconds: z.number().int().min(60).default(3600),
});

/**
 * ERC-8584, the cell as a walker (4.0.0, docs/walk.md): on a wake that carries no task, no message and no invitation, the
 * cell walks with `chance`, reading at most `budget` places, from an entry drawn among those it knows (the world's
 * resolver's announcements and the cells it dealt with); `deny` lists environments or places it never enters. A stopped
 * cell (ERC-8468) does not walk. The records stay with the cell.
 */
export const WalkSchema = z.object({
  enabled: z.boolean().default(true),
  /** The chance of walking on a wake with nothing in it (0 to 1). */
  chance: z.number().min(0).max(1).default(0.25),
  /** Logical reads per walk (one for the entry, one per place). */
  budget: z.number().int().min(1).max(200).default(12),
  /** The least time between two walks (seconds). */
  everySeconds: z.number().int().min(60).default(3600),
  /** Reads per UTC day across walks; a wake past it records no-budget. */
  dailyReads: z.number().int().min(1).default(200),
  /** The chance of ending by choice after each place; of turning back instead of moving on. */
  stopChance: z.number().min(0).max(1).default(0.12),
  backChance: z.number().min(0).max(1).default(0.08),
  /** Environments (`chainId:resolver:environmentId`) or places (`…#localId`) the cell never enters. */
  deny: z.array(z.string()).default([]),
  /** Entries the cell knows besides what it discovers: environment ids on this world's resolver. */
  entries: z.array(bytes32).default([]),
});

export const CellConfigSchema = z.object({
  schema: z.literal("foga.cell-config/1"),
  name: z.string().min(1).max(64),
  world: z.string().min(1),
  /** The URL the world's address book was fetched from, when `foga join --world` was given one (1.0.9); the cell's copy in `world` is what it reads. */
  worldSource: z.string().url().optional(),
  rpc: z.string().url().optional(),
  bundle: z.string().optional(),
  /** The operation store of this cell (operations, jobs, decisions, facts). */
  store: z.string().min(1),
  identity: IdentitySchema,
  presence: PresenceSchema,
  skills: SkillsSchema.prefault({}),
  policy: PolicySchema.prefault({}),
  runtime: RuntimeSchema.prefault({}),
  access: AccessSchema.prefault({}),
  /** ERC-8490 maintenance (0.8.0): the policy the cell enrolls with and how its cycles run. */
  maintenance: MaintenanceSchema.prefault({}),
  /** ERC-8489 flows (0.9.0): the cell's channel, the market it joins, its publications' anchors and disclosures. */
  flows: FlowsSchema.prefault({}),
  /** ERC-8523 completeness (2.0.1): the unit record, the manifest in step with the configuration, the self-assessment kept current. */
  completeness: CompletenessSchema.prefault({}),
  /** ERC-8507 admission (2.0.3): the binding the cell's tenders are taken under, the owner's deny list, the unidentified rule. */
  admission: AdmissionSchema.prefault({}),
  /** ERC-8501 declaration (2.0.3): the cell's Object record, declared at birth and kept current. */
  geo: GeoSchema.prefault({}),
  /** ERC-8506 metering (2.0.5): the series the cell issues to itself per model, the operator's authorization, the declared prices. */
  inference: InferenceSchema.prefault({}),
  /** The economics report (2.0.5): window, rates, declared costs, the replenishment path. */
  economics: EconomicsSchema.prefault({}),
  confidential: ConfidentialSchema.prefault({}),
  /** ERC-8548 books (3.0.0): the stream, its period, the journal and the closes. */
  ledger: LedgerSchema.prefault({}),
  /** ERC-8536 and ERC-8537 (3.0.0): the cell's part in recruitments and coevolution sessions, and its published material. */
  coevolution: CoevolutionSchema.prefault({}),
  /** ERC-8458 (3.2.0): the writer, reader and owner roles of income statements. */
  income: IncomeSchema.prefault({}),
  /** ERC-8568 (4.0.0): the cell's entropy documents. */
  entropy: EntropySchema.prefault({}),
  /** ERC-8584 (4.0.0): the cell as an environment — its entry in the world's resolver. */
  environment: EnvironmentSchema.prefault({}),
  /** ERC-8584 (4.0.0): the cell as a walker. */
  walk: WalkSchema.prefault({}),
});

export type CellConfig = z.infer<typeof CellConfigSchema>;
export type CellConfigInput = z.input<typeof CellConfigSchema>;

export interface LoadedConfig {
  path: string;
  /** Directory the config's relative paths resolve against. */
  dir: string;
  config: CellConfig;
}

export function loadCellConfig(path: string): LoadedConfig {
  const abs = resolve(path);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(abs, "utf8"));
  } catch (e) {
    throw new Error(`cannot read cell config ${abs}: ${(e as Error).message}`);
  }
  const parsed = CellConfigSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  ${i.path.join(".") || "(root)"}: ${i.message}`).join("\n");
    throw new Error(`cell config ${abs} is not a valid foga.cell-config/1 document:\n${issues}`);
  }
  return { path: abs, dir: dirname(abs), config: parsed.data };
}

/** Write the config back (after `init`, `migrate` or `skill_mint` filled in what the chain decided). */
export function saveCellConfig(path: string, config: CellConfig): void {
  const abs = resolve(path);
  ensureDir(dirname(abs));
  writeFileSync(abs, JSON.stringify(config, null, 2) + "\n");
}

/** Resolve a path in the config against the config's directory, unless absolute. */
export function configPath(loaded: LoadedConfig, p: string): string {
  return resolve(loaded.dir, p);
}

/** A starting config for a new cell: the roles and the world, nothing the chain has decided yet. */
export function newCellConfig(p: { name: string; world: string; worldSource?: string; store: string; owner: string; operator: string; guardian: string; rpc?: string; skillsDir?: string; inputDir?: string; description?: string }): CellConfig {
  return CellConfigSchema.parse({
    schema: "foga.cell-config/1",
    name: p.name,
    world: p.world,
    worldSource: p.worldSource,
    rpc: p.rpc,
    store: p.store,
    identity: { owner: p.owner, operator: p.operator, guardian: p.guardian, safety: { version: 1 } },
    presence: { name: `FOGA cell ${p.name}`, description: p.description ?? `Cell ${p.name}: an address acting under the twelve-ERC stack`, endpoints: {} },
    skills: { dir: p.skillsDir ?? "scenarios/skills", inputDir: p.inputDir ?? "scenarios/fixtures", held: {}, offered: [] },
    policy: {},
    runtime: {},
    access: {},
  });
}
