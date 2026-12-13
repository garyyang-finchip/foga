import type { WorldFlows } from "../core/paradigms.js";

/** Input: how to build or attach to a world. */
export interface WorldConfig {
  schema: "foga.world-config/1";
  name: string;
  network: string;
  chainId: number;
  rpc: string;
  /** "deploy": FOGA deploys the stack; "attach": the stack already exists (public chains) and only the address book is authored. */
  mode: "deploy" | "attach";
  deployer?: { privateKeyEnv: string; defaultPrivateKey?: string; note?: string };
  identity8004: { mode: "stub"; note?: string } | { mode: "address"; address: string; note?: string; implementation?: WorldContract["implementation"] };
  params: {
    skillToken: { name: string; symbol: string };
    taskToken: { name: string; symbol: string };
    aid: { defaultLivenessWindow: number; maxLivenessWindow: number };
    kya: { issuerSetRoot: string; epochLength: number; epochGrace: number };
    ard: { kindURIs: Record<string, string> };
    /**
     * ERC-8447 revision 2.5 (2.1.3): the world's ERC8004Eligibility (v0.5) — the bond a declaration posts (wei, as a
     * decimal string), the tip paid to whoever voids a lapsed one (below the bond) and the seconds a declaration stands
     * before it counts; absent, DEFAULT_SWARM_ELIGIBILITY (world/plan.ts).
     */
    swarm?: { bond: string; tip: string; maturity: number };
  };
  /** For attach mode: the address book, authored by hand from the upstream deployment records. */
  contracts?: Record<string, WorldContract>;
  /** For attach mode: the ERC-8489 flows the maintainer bootstrapped on that chain (the family, the paradigm ids, the default market channel), copied into the world file. */
  flows?: WorldFlows;
  /** For attach mode: the ERC-8523 profile the maintainer published on that chain, copied into the world file. */
  completeness?: WorldCompleteness;
  /** Layer-4 expectations that override the plan's defaults: "<stepId>.<getter>" -> expected value. */
  expectations?: Record<string, string>;
  notes?: string[];
}

export interface WorldContract {
  address: string;
  /** `<repo>:<Name>` in the bundle, when the contract is one the bundle knows. */
  bundleKey?: string;
  txHash?: string;
  block?: number;
  args?: unknown[];
  libraries?: Record<string, string>;
  /** Upstream revision the deployment was made from, when it differs from the locked source. */
  deployedRevision?: string;
  /**
   * The lock generation the entry was written under (2.1.3): `lockedAt` of the bundle that deployed or attached it.
   * An entry without one predates 2.1.3; FOGA reads it with the artifacts of artifacts/legacy.json for any contract
   * that changed since (bundle/legacy.ts). An attach config may set it to declare an older upstream deployment.
   */
  lock?: string;
  /**
   * 3.2.0: an entry that is an ERC-1967 proxy (the official ERC-8004 Reputation Registry) names the implementation it
   * delegates to, and the bundle key of that implementation: the doctor checks the proxy's implementation slot against
   * it and the implementation's code against the bundle. A local world records what it deployed; an attach config
   * records what its maintainer verified on chain (docs/income.md, "Sepolia").
   */
  implementation?: { address: string; bundleKey: string; verified?: string };
  note?: string;
}

/** Output / address book: a world instance. */
export interface WorldFile {
  schema: "foga.world/1";
  worldId: string;
  name: string;
  network: string;
  chainId: number;
  mode: "deployed" | "attached";
  bundleHash: string | null;
  batch: string;
  forkSourceBlock: number | null;
  deployer: string | null;
  identity8004: { mode: "stub" | "official" | "address"; address: string; note?: string };
  params: WorldConfig["params"];
  contracts: Record<string, WorldContract>;
  wiring: Record<string, unknown>;
  steps: { id: string; status: "deployed" | "attached" | "skipped" | "wired"; txHash?: string; note?: string }[];
  notes: string[];
  /** The ERC-8489 flows of this world (0.9.0): FOGA's paradigms as registered and the default market channel; absent until the maintainer bootstraps them. */
  flows?: WorldFlows;
  /**
   * ERC-8523 (2.0.1): the program's Completeness Profile as the world's maintainer published it, so every cell of the world
   * states itself under one profile id (a relying party's policy names one); absent, each owner publishes the same profile
   * under its own id when its first cell registers.
   */
  completeness?: WorldCompleteness;
}

export interface WorldCompleteness {
  profile?: { profileId: string; publisher: string; contentHash: string; uri: string; txHash?: string; block?: number; note?: string };
}
