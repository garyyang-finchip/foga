import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { z } from "zod";
import { ensureDir } from "../util/fs.js";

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

export const SafetySchema = z.object({
  /** The ASF specification the cell's account is bound to; `foga cell init` publishes the owner's specification (versions 1 and 2) and fills this in when absent (version 2 since 1.0.0). */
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
  /** The runner's model (3c): the provider, the model name (required for anthropic), and the limits the runner holds it to. */
  model: z
    .object({
      provider: z.enum(["stub", "anthropic"]).default("stub"),
      model: z.string().optional(),
      /** Model calls per UTC day; a tick that would exceed it is skipped and journaled. */
      dailyCalls: z.number().int().min(0).default(20),
      /** Tool calls the runner carries out in one tick. */
      maxToolCallsPerTick: z.number().int().min(1).max(100).default(12),
      /** Acts (pre-checks not counted) the runner carries out in one tick. */
      maxActsPerTick: z.number().int().min(0).max(20).default(2),
    })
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
