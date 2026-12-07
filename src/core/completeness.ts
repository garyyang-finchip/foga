import { getAddress } from "ethers";
import {
  ADAPTER_METHODS,
  AXES,
  BASELINE,
  BASELINE_BY_KEY,
  BASELINE_VERSION,
  ENTRY_INDEX,
  MIXING,
  CONFLICT,
  SCOPES,
  STATE,
  assessEconomic,
  commit,
  dependencyClosure,
  etherDecimal,
  manifestRelations,
  maskOf,
  methodIdOf,
  namesOf,
  recordId8490,
  scopeNames,
  type AxisName,
  type EconomicFigures,
  type ManifestDocument,
  type PolicyInput,
  type ProfileDocument,
  type ResultName,
} from "./accf.js";

/**
 * What a FOGA cell states about itself under ERC-8523 (docs/completeness.md): the program's Completeness Profile (the 27
 * Baseline classes in FOGA's words), the Unit Descriptor and the Cell Manifest a cell's record commits to, the Transition
 * Records of its registration and its upgrades, its own evaluation policy, and the self-assessment — the rules that turn
 * what the node reads about the cell into a result per requirement, honestly: a result the program cannot establish is
 * undetermined, and a requirement the cell does not meet is not satisfied (the replenishment path, until the cell can
 * fund its own next period). Pure functions over plain inputs: the node (src/node/completeness.ts) and the genesis
 * (src/genesis/accf.ts) build the inputs; nothing here reads a chain.
 *
 * The documents are committed by their canonical form, so their wording is part of the commitments: the profile's text
 * changes only with a new profile version, and the manifest's entries hold nothing that moves on its own (no balance,
 * no clock, no state root that a maintenance cycle advances) — an entry changes when the cell's configuration does.
 */
export const FOGA_PROFILE_NAME = "FOGA cell profile";
export const FOGA_PROFILE_VERSION = "1.0.0";
/** What the cell's own statements are made by: `methodId` = keccak256 of the text. */
export const FOGA_SELF_METHOD = { name: "FOGA self-assessment", version: "1", text: "FOGA self-assessment, version 1" } as const;
export const FOGA_SELF_METHOD_ID = methodIdOf(FOGA_SELF_METHOD.text);
/**
 * The ERC-8523 grant the cell account holds on its unit: manifest transitions, nothing else (no state, boundary,
 * succession or claims). The owner is the unit's controller; the account is inside its boundary (its exclusive claim) and
 * the operator uses the grant only through the account, inside the account's allow-list — so the guardian's suspension and
 * the owner's rotation reach it like every other act of the operator, and a retirement, a boundary change or a succession
 * stays the owner's.
 */
export const ACCOUNT_GRANT_SCOPES = SCOPES.manifest;
/**
 * Entries whose change the cell's statements are grouped by, so that a change of one of them leaves open exactly the
 * requirements whose dependencies reach it: the model (the most frequent upgrade) and the capability (the program and the
 * skills). A statement covers requirements of one axis with one result, the same dynamic evidence and the same reach
 * into these entries.
 */
export const SIGNATURE_ENTRIES = ["intelligence", "capability"] as const;
export const DAY = 86_400;

// ------------------------------------------------------------------------------------------------ the profile

const STATEMENTS: Record<string, string> = {
  execution: "The cell's node runs on a host with a working connection to its world's chain, its operator key holds the gas the cell's acts need, and its account holds working capital; the node, its configuration and its operation store can be moved to another host.",
  intelligence: "The inference the cell's duties rely on is available as configured: a model adapter with its credential in the node's environment, or the program's deterministic runner when the duties need no model; the configuration names the capacity (calls per day) and the fallback.",
  state: "The cell's operation store (every keyed operation, fact, job and decision) is intact and writable, and its maintenance state documents (ERC-8490) are kept and committed, so a stopped node resumes without sending anything twice.",
  capability: "The program version and every held skill (ERC-8338) are present as committed: each skill's full package is on the host and matches its on-chain commitment, and the skills the cell offers have executors in the node.",
  maintenance: "The cell is enrolled in the maintenance registry (ERC-8490) and no required layer is overdue; the watchers, preflight and doctor run, and an interrupted act is resumed from the store.",
  control: "The cell account names its owner, operator, guardian and recovery; the operator key is held by the node alone; the owner controls the cell's ERC-8523 unit, the account is inside its boundary and holds the manifest grant; the owner can rotate the operator and the guardian can suspend and resume.",
  "lineage-mechanism": "Succession is feasible end to end with the program's mechanisms: a successor cell is born with its own account and record, the identity and the skills move by transfer, nothing else is inherited, and a stopped migration resumes from the store.",
  "interaction-mechanism": "The cell can be reached and can act: it discovers ERC-8414 tenders on chain, runs the skill, submits, settles and withdraws through its account, and serves MCP, A2A and HTTP when it has a public URL.",
  "maintenance-mechanism": "The cell can be suspended and resumed by its guardian (ERC-8468 intervener), changed (skill update, specification adoption, program upgrade), checked (preflight) and resumed, with every change recorded.",
  "composition-mechanism": "The cell can take a role in an ERC-8447 swarm and leave it through its account, joining as a commitment action and leaving as a de-risk action.",
  identity: "The cell is identified by its account: an ERC-8004 registration owned by the account, an ERC-8434 anchor kept alive, an ERC-8444 record controlled by the anchor; its standing, where an issuer attested it, is an ERC-8419 assertion about the account subject.",
  authority: "Every act of the cell is authorized on its execution path: the account's operator allow-list (target and selector), the daily value cap, the catalog's gates and the caller's level, and for manifest transitions the account's ERC-8523 grant; each has a stated source, scope and revocation.",
  rules: "The cell is bound to its FOGA cell specification (ERC-8468) in a stated version, the binding is Satisfied, and the covenants it uses are listed with their roles in its manifest's protocol section.",
  safety: "The safety constraints of the cell specification are in force: the binding is Satisfied, the account refuses the operator's acts outside the allow-list and while the binding is suspended, and the guardian can intervene.",
  continuity: "Every commitment of the cell (accepted tenders, service calls, maintenance cycles) is journaled with its state, and refusal, dispute (ERC-8471), suspension and succession each have a stated handling.",
  "lineage-rules": "The lineage scheme states who authorizes a succession (the owners of both cells), the identity of the result (a new account and record, the ERC-8004 identity transferred), and what happens to open commitments.",
  "interaction-rules": "The interaction scheme states the rules of each stage: tender acceptance (budget, reward, windows, acceptance authority), delivery, settlement, refusal with a recorded ground, and disputes under ERC-8471.",
  "maintenance-rules": "The maintenance scheme states who authorizes a change (the owner, the unit's controller; the operator through the account, within the account's grant), how a change is recorded (ERC-8523 transitions, ERC-8490 cycles), and which commitments hold while it lasts.",
  "composition-rules": "The composition scheme states how the cell joins an ERC-8447 swarm, which role it accepts, and how it leaves.",
  accounting: "The cell states its accounting boundary (its account, the operator's gas), its measurement method and its observation window, and these can be checked on chain.",
  surplus: "Over the observation window, the cell's income from attributable activity exceeds the full cost of its existence and work, every cost class addressed by an amount or a stated reason.",
  solvency: "The cell's disposable resources cover the obligations falling due in the stated period and the minimum replenishment.",
  replenishment: "Income can be turned into the next period's gas, inference and hosting through an authorized path that the cell or a fiduciary carries out from the cell's own funds.",
  "lineage-resources": "The lineage scheme states which resources a successor receives (the identity, the skills by transfer, the account's funds by the owner's sweep), who bears the cost and who answers for what.",
  "interaction-resources": "The cell can settle what the interaction scheme commits it to: gas for submission and settlement within the daily budget, and working capital on the account.",
  "maintenance-resources": "The cost of the cell's maintenance (cycle reports, statements, transitions) is funded from the operator's gas within the daily budget.",
  "composition-resources": "Contributions and shared resources under the composition scheme are stated, and shared resources are not counted twice.",
};

/**
 * The program's Completeness Profile, claiming the Baseline Requirements: one unconditional requirement per Baseline
 * class, in the table's order (requirement i is class i + 1), each with the class's minimum dependencies and FOGA's
 * statement of what a cell shows. Built in, canonical, the same for every cell; its id is the publisher's
 * (keccak256(chainid, registry, publisher, contentHash)), so a reader verifies it by content, array, order and dependencies.
 */
export function fogaProfile(): ProfileDocument {
  return {
    accf: "profile/1",
    name: FOGA_PROFILE_NAME,
    version: FOGA_PROFILE_VERSION,
    baseline: { version: BASELINE_VERSION, claimed: true },
    applicability: "Every requirement applies to every FOGA cell. The duties in the cell's Unit Descriptor decide the content of a requirement, never whether it applies.",
    requirements: BASELINE.map((c, index) => ({
      index,
      axis: AXES[c.axis],
      baselineClass: c.key,
      conditional: false,
      title: c.title,
      statement: STATEMENTS[c.key],
      dependencies: [...c.deps],
      maxValidity: 30 * DAY,
    })),
  };
}

export function fogaProfileCommitment(): string {
  return commit(fogaProfile());
}

// ------------------------------------------------------------------------------------------------ what the documents are built from

/** A cell as its documents describe it: read off the configuration and the world by the node, or off the scenario by the genesis. */
export interface CellPicture {
  name: string;
  chainId: number;
  network: string;
  account: string;
  accountRevision: number;
  owner: string;
  operator: string;
  guardian: string;
  recovery: string;
  program: { package: string; version: string };
  model: { provider: string; model: string | null; dailyCalls: number; maxToolCallsPerTick: number; maxActsPerTick: number };
  skills: { name: string; tokenId: string; version: number; packageHash: string }[];
  offered: string[];
  maintenance: { registry: string | null; policyHash: string | null; requiredLayers: number | null; controller: "guardian" | "none" };
  /** The covenants the cell uses ("ERC-8004", …, "ERC-8523"), as the world carries them. */
  covenants: string[];
  specification: { specId: string | null; version: number; contentHash: string | null; bindingId: string | null; adopted: { version: number; bindingId: string } | null };
  budget: { dailyValueWei: string; perOperationValueWei: string; dailyGasWei: string };
  scopeGroups: string[];
  grant: { scopes: bigint; days: number };
  identity: { agentId: string | null; identityRegistry: string | null; anchorRegistry: string; recordId: string | null; economicUnit: string | null };
  /** ERC-8506 (2.0.5): the series the cell meters its inference under, one per model; absent or empty when it meters nothing. */
  inference?: { ledger: string; consumer: string; series: { model: string; seriesId: string; supply: string; acceptance: string }[] } | null;
  /** The economics the owner declares (2.0.5): the report's window and the replenishment path, when one is declared. */
  economics?: { windowDays: number; replenishment: { gas: { floorWei: string; targetWei: string; maxPerDayWei: string } | null; inference: boolean; hosting: boolean } | null };
  /** ERC-8548 (3.0.0): the cell's books — the Self stream its account issues — when it keeps them; absent or null otherwise. */
  books?: { registry: string; streamId: string; policyId: string; periodSeconds: number; journal: string | null } | null;
  /** Not committed (the descriptor's and the manifest's metadata). */
  endpoints?: { mcp: string | null; a2a: string | null; web: string | null };
  /** For a successor: the identity it took over, said in its descriptor's boundary. */
  inherited?: { from: string; agentId: string | null } | null;
}

export interface UnitDescriptorDocument {
  accf: "unit-descriptor/1";
  subject: { type: string; data: string };
  kind: string;
  duties: string[];
  environment?: string;
  boundary: { accounts: string[]; resources: (string | Record<string, unknown>)[]; obligations: string[]; members?: string[] };
  control: { mechanism: string; controller?: string; intervention: { restrict: string; resume: string; exit: string } };
  lineage?: { parent: string | null; disclosure: "public" | "commitment" | "controlled" | "proof" };
  metadata?: Record<string, unknown>;
}

const caip10 = (chainId: number, a: string) => `eip155:${chainId}:${getAddress(a).toLowerCase()}`;

/** The duties every FOGA cell commits to: stable across configuration changes, so a running cell's boundary moves only by an owner's act. */
export const FOGA_DUTIES = [
  "Fulfil the ERC-8414 task tenders it accepts with the ERC-8338 skills it holds, within the budget and acceptance rules of its configuration",
  "Keep its identity, anchor and records current (ERC-8004, ERC-8434, ERC-8444, ERC-8454)",
  "Maintain itself under its ERC-8490 policy and report each cycle",
  "Answer requests through its MCP, A2A and HTTP entrances when it publishes them",
] as const;

/** The cell's Unit Descriptor: subject (its account), duties, boundary, control. The metadata member is not committed. */
export function cellDescriptor(p: CellPicture): UnitDescriptorDocument {
  const resources: (string | Record<string, unknown>)[] = [];
  if (p.identity.agentId && p.identity.identityRegistry) resources.push({ kind: "ERC-8004 agent", registry: caip10(p.chainId, p.identity.identityRegistry), agentId: p.identity.agentId, ...(p.inherited ? { from: p.inherited.from } : {}) });
  resources.push({ kind: "ERC-8434 anchor", registry: caip10(p.chainId, p.identity.anchorRegistry), anchor: caip10(p.chainId, p.account) });
  if (p.identity.recordId) resources.push({ kind: "ERC-8444 agent record", recordId: p.identity.recordId });
  if (p.identity.economicUnit) resources.push({ kind: "ERC-8454 unit", unitId: p.identity.economicUnit });
  return {
    accf: "unit-descriptor/1",
    subject: { type: "account", data: caip10(p.chainId, p.account) },
    kind: "agent",
    duties: [...FOGA_DUTIES],
    environment: `FOGA node, EVM chain ${p.chainId} (${p.network})`,
    boundary: {
      accounts: [getAddress(p.account)],
      resources,
      obligations: ["accepted ERC-8414 tasks until settlement or reclaim", "ERC-8471 service calls until settlement or ruling", "maintenance cycles under its ERC-8490 policy"],
      members: [],
    },
    control: {
      mechanism: "FogaCellAccount: the owner administers, the operator acts within an on-chain allow-list (target and selector) and a daily value cap, the guardian suspends and resumes as the ERC-8468 binding's intervener",
      controller: getAddress(p.owner),
      intervention: {
        restrict: "The guardian suspends the cell's binding; the account then refuses the operator's commitments and the node takes no new obligation. The owner can rotate the operator, which revokes its allow-list (the ERC-8523 grant is the account's and reaches the operator only through it).",
        resume: "The guardian resumes the binding once the conditions named in the suspension are met; the node resumes every interrupted act from its store.",
        exit: "Open tasks are settled or reclaimed; the owners carry out a succession (the identity and the skills move to a successor cell, nothing else is inherited) or retire the unit.",
      },
    },
    lineage: { parent: null, disclosure: "public" },
    metadata: { name: p.name, program: `${p.program.package} ${p.program.version}`, ...(p.endpoints ? { endpoints: p.endpoints } : {}) },
  };
}

/** A static rehearsal plan the schemes' feasibility commits to (the checks the program's genesis makes for each capability). */
export function rehearsalPlan(capability: "lineage" | "interaction" | "maintenance" | "composition"): { program: string; rehearsal: string; checks: string[] } {
  const plans = {
    lineage: { rehearsal: "genesis T9 (succession) and T10 (the successor's own record)", checks: ["a successor cell is born with its own account", "the ERC-8004 identity and the anchor move to the successor", "a skill moves by transfer", "nothing else is inherited", "the successor registers its own ERC-8523 record with no statement of the predecessor", "the predecessor's unit is retired by the succession"] },
    interaction: { rehearsal: "genesis T3 (a tender worked end to end) and Loop D", checks: ["a tender is discovered on chain", "the skill runs in the worker", "the fulfilment is submitted through the account", "the settlement is made and the credit withdrawn", "a refusal is recorded with its gate"] },
    maintenance: { rehearsal: "genesis T7 (suspension and resumption) and T10 (an upgrade, a rollback and the reassessment)", checks: ["the guardian suspends the binding and the account refuses commitments", "the guardian resumes it", "an upgrade is recorded as an ERC-8523 transition", "the statements that depend on the change stop applying", "a rollback revives no earlier statement", "the reassessment restores the view"] },
    composition: { rehearsal: "genesis T4 (a swarm formed, joined and left)", checks: ["the cell joins a swarm through its account", "it takes part in a decision", "it leaves the swarm as a de-risk action"] },
  } as const;
  const p = plans[capability];
  return { program: "@finchip.ai/foga", rehearsal: p.rehearsal, checks: [...p.checks] };
}

/**
 * The cell's Cell Manifest: twelve entries (eight configuration sections, four lifecycle schemes), each committed
 * separately. Declared relations: the lineage scheme depends on the control section and the protocol bindings, the
 * interaction and composition schemes on the protocol bindings — so a change of the covenants the cell uses reopens what
 * those schemes' requirements concluded. Nothing in an entry moves on its own.
 */
export function cellManifest(p: CellPicture): ManifestDocument {
  const budget = p.budget;
  return {
    accf: "manifest/1",
    entries: {
      execution: {
        configuration: { runtime: "FOGA node (Node.js) with an SQLite operation store", chain: `eip155:${p.chainId}`, network: p.network },
        supply: { provider: "the operator's host", substitute: "any host with Node.js and the cell's configuration and store", exit: "the configuration and the store move with the cell; the account, identity and records stay on chain" },
      },
      intelligence: {
        configuration: { provider: p.model.provider, model: p.model.model, interface: "the FOGA runner's tool loop over the capability catalog" },
        supply: {
          capacity: `${p.model.dailyCalls} model calls per UTC day, ${p.model.maxToolCallsPerTick} tool calls and ${p.model.maxActsPerTick} acts per tick`,
          entitlement: p.model.provider === "stub" ? "none: the deterministic runner calls no model" : "the provider account whose key the node's environment holds",
          substitute: "the deterministic runner (the node keeps serving and its watchers keep working without a model)",
          degraded: "the deterministic runner",
        },
        // 2.0.5: each model request held, claimed and settled on the home ledger under the cell's own series (present only when it meters)
        ...(p.inference && p.inference.series.length
          ? {
              metering: {
                standard: "ERC-8506",
                ledger: getAddress(p.inference.ledger),
                holder: getAddress(p.account),
                consumer: getAddress(p.inference.consumer),
                series: [...p.inference.series].sort((a, b) => (a.model < b.model ? -1 : a.model > b.model ? 1 : 0)),
                rule: "one request per model call: held before the call, the reported usage claimed and settled under the series' rule; an unreported usage released, never claimed as zero",
              },
            }
          : {}),
      },
      state: {
        mode: "persistent operation store: every keyed operation, fact, job and decision, journaled",
        materials: [
          { kind: "operation store", access: "the node's host" },
          { kind: "cell configuration", access: "the node's host" },
          { kind: "ERC-8490 layer documents", access: "served as the maintenance policy discloses" },
        ],
        continuity: "a stopped node resumes every operation from its store and sends nothing twice; the account, identity and records are on chain",
      },
      capability: {
        runtime: { package: p.program.package, version: p.program.version },
        skills: [...p.skills].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)).map((s) => ({ name: s.name, tokenId: s.tokenId, version: s.version, packageHash: s.packageHash })),
        offered: [...p.offered].sort(),
        executors: ["foga-probe", "finch-extract-verify"],
        entrances: ["mcp", "a2a", "http", "cli"],
      },
      maintenance: {
        monitoring: "the node's watchers on every tick; foga node preflight; foga doctor",
        recovery: { resume: "the operation store's journal", rollback: "a rollback is a new revision and revives no earlier conclusion", succession: "the lineage scheme" },
        meditation: p.maintenance.registry ? { standard: "ERC-8490", registry: getAddress(p.maintenance.registry), policyHash: p.maintenance.policyHash, requiredLayers: p.maintenance.requiredLayers, controller: p.maintenance.controller } : null,
        termination: "open tasks settled or reclaimed, the unit retired or succeeded",
      },
      protocol: {
        bindings: protocolBindings(p.covenants),
        specification: p.specification.specId ? { standard: "ERC-8468", specId: p.specification.specId, version: p.specification.version, contentHash: p.specification.contentHash, bindingId: p.specification.bindingId, adopted: p.specification.adopted } : null,
      },
      economic: {
        denomination: "ETH",
        accounts: [getAddress(p.account)],
        gasPayer: getAddress(p.operator),
        method: "cash basis: ERC-8414 rewards settled to the account (paid at settlement, or credited and withdrawn, each counted once) are income; the gas the operator pays for the cell's operations, the inference its ERC-8506 receipts record at the declared prices, and the costs the owner declares are costs; a cost not declared is unknown, never zero",
        window: `${p.economics?.windowDays ?? 30} days`,
        activityClasses: ["service-revenue", "work-reward"],
        costClasses: ["inference", "compute-and-hosting", "network-fees", "maintenance", "labor", "depreciation", "obligations"],
        budget: { dailyValueWei: budget.dailyValueWei, perOperationValueWei: budget.perOperationValueWei, dailyGasWei: budget.dailyGasWei },
        selfSustenance: "not established",
        paymentAutonomy: "budgeted: the operator acts within the daily value cap and the gas budget",
        supplyControl: "the owner funds the operator, the host and any model account",
        // 3.0.0: the books the account keeps under ERC-8548 (present only when its stream is open)
        ...(p.books
          ? {
              books: {
                standard: "ERC-8548",
                registry: getAddress(p.books.registry),
                issuer: getAddress(p.account),
                stream: p.books.streamId,
                policy: p.books.policyId,
                periodSeconds: p.books.periodSeconds,
                journal: p.books.journal,
                rule: "each ended period closed by the operator through the account from the cell's own records; the cash account reconciled to the account's balance on chain, what the records do not explain disclosed as a measurement gap; the journal published so that anyone can recompute the close",
              },
            }
          : {}),
        replenishment: p.economics?.replenishment
          ? {
              executor: "fiduciary",
              authorization: "the owner, as the cell's fiduciary, carries out the declared rules alone, from the cell's own income in the window",
              rules: { gas: p.economics.replenishment.gas, inference: p.economics.replenishment.inference ? "the supplier's bill reimbursed up to the priced receipts" : "not covered", hosting: p.economics.replenishment.hosting ? "the declared hosting cost reimbursed" : "not covered" },
              path: "foga economics replenish: the operator paid from the account, or the owner reimbursed by the account's sweep; every execution kept in the economics report",
            }
          : { executor: "controller-discretion", authorization: "the owner tops up the operator and pays the host at its discretion", path: "settlements accrue to the account; the owner withdraws them and funds the operator" },
      },
      control: {
        account: { address: getAddress(p.account), revision: p.accountRevision },
        credentials: [
          { purpose: "administration (operator, allow-list, classes, bindings)", holder: "owner", address: getAddress(p.owner) },
          { purpose: "transaction signing within the allow-list", holder: "the node's keystore (operator)", address: getAddress(p.operator) },
          { purpose: "intervention (suspend, resume)", holder: "guardian", address: getAddress(p.guardian) },
          { purpose: "key recovery of the account", holder: "recovery", address: getAddress(p.recovery) },
        ],
        grants: [{ registry: "ERC-8523 unit registry", holder: getAddress(p.account), scopes: scopeNames(p.grant.scopes), validity: `${p.grant.days} days, renewed by the owner`, use: "by the operator, through the account and inside its allow-list" }],
        operatorScope: [...p.scopeGroups].sort(),
        revocation: "the owner rotates the operator, which revokes its allow-list; the owner, the unit's controller, revokes the account's ERC-8523 grant; every grant ends with a control change",
      },
    },
    schemes: {
      lineage: {
        capability: "succession and migration",
        preconditions: ["the owner's key is available", "the successor cell is born"],
        authorization: { source: "the owners", rule: "the predecessor's owner, its unit's controller, proposes the succession; the successor's owner accepts on the successor's unit" },
        resources: { allocation: "the ERC-8004 identity and the anchor move to the successor; skills move by ERC-8338 transfer; the account's funds move by the owner's sweep", cost: "borne by the owners" },
        mechanism: { migration: "foga cell migrate: a revision-2 account takes the identity over", succession: "identity transfer, skill transfer, the predecessor retired; nothing else is inherited" },
        target: "a registered unit with its own descriptor, manifest and record, carrying no statement of its predecessor",
        dependsOn: ["control", "protocol"],
        postChecks: ["the successor's record exists, its account inside its boundary", "the predecessor's unit is retired", "no statement of the predecessor is about the successor"],
        feasibility: [{ kind: "genesis rehearsal", commitment: commit(rehearsalPlan("lineage")) }],
      },
      interaction: {
        capability: "communication, exchange and transaction",
        stages: ["discovery (ERC-8414 tenders on chain)", "negotiation (A2A quotes)", "authorization and acceptance (the catalog's gates)", "performance (the skill in the worker)", "delivery and settlement (through the account)", "exceptions and disputes (ERC-8471)"],
        authorization: { source: "the account's operator allow-list and the catalog's gates", check: "the account on every call; the catalog before every act" },
        resources: { settlement: "the operator's gas within the daily budget; the account's working capital" },
        refusal: "a step that cannot go ahead is refused with a recorded gate and reason",
        dependsOn: ["protocol"],
        postChecks: ["the decision record exists", "open commitments are listed"],
        feasibility: [{ kind: "genesis rehearsal", commitment: commit(rehearsalPlan("interaction")) }],
      },
      maintenance: {
        capability: "repair, upgrade and maintenance cycles",
        preconditions: ["the change is described", "the node can resume from its store"],
        authorization: { source: "the owner, the unit's controller; the operator through the account, within the account's ERC-8523 grant (manifest)" },
        resources: { funding: "the operator's gas within the daily budget" },
        mechanism: "the change is applied, the manifest's changed entries are committed as an upgrade, the affected requirements are assessed again; maintenance cycles under ERC-8490",
        duringChange: "accepted tasks keep their deadlines; the guardian may suspend the binding for the duration",
        postChecks: ["preflight passes", "the affected requirements are assessed again"],
        feasibility: [{ kind: "genesis rehearsal", commitment: commit(rehearsalPlan("maintenance")) }],
      },
      composition: {
        capability: "joining a swarm, taking a role, leaving",
        preconditions: ["the swarm's charter is read", "the role is compatible with the cell's duties"],
        authorization: { source: "the operator through the account (organization scope groups)" },
        resources: { contribution: "none of the cell's own resources is pooled; the swarm has its own account" },
        mechanism: "ERC-8447 join or application, decisions under ERC-8436, leave as a de-risk action",
        dependsOn: ["protocol"],
        postChecks: ["the membership is recorded by the swarm registry"],
        feasibility: [{ kind: "genesis rehearsal", commitment: commit(rehearsalPlan("composition")) }],
      },
    },
    metadata: { cell: p.name, program: `${p.program.package} ${p.program.version}`, note: "The metadata member is not committed." },
  };
}

const COVENANT_ROLES: Record<string, { function: string; role: string; scope: string }> = {
  "ERC-8004": { function: "identity", role: "registered agent (owned by the account)", scope: "all duties" },
  "ERC-8338": { function: "capability", role: "skill holder", scope: "the skills it holds" },
  "ERC-8414": { function: "supply and demand", role: "fulfiller (and demander when it mints)", scope: "task tenders" },
  "ERC-8419": { function: "verifiable claims", role: "subject", scope: "its standing" },
  "ERC-8434": { function: "identity and liveness", role: "anchor", scope: "all duties" },
  "ERC-8436": { function: "collective decisions", role: "voter", scope: "swarm decisions" },
  "ERC-8444": { function: "discovery", role: "record controller", scope: "its agent and skill records" },
  "ERC-8447": { function: "organization", role: "member", scope: "swarms it joins" },
  "ERC-8454": { function: "economic units", role: "unit controller", scope: "its unit" },
  "ERC-8468": { function: "order and safety", role: "adopter", scope: "all duties" },
  "ERC-8471": { function: "disputes", role: "party", scope: "service calls and tasks" },
  "ERC-8489": { function: "information flows", role: "channel authority and participant", scope: "its publications and the market" },
  "ERC-8490": { function: "self-maintenance", role: "subject", scope: "runtime, memory and skills, tasks and roles, cognition" },
  "ERC-8501": { function: "discovery", role: "declarant", scope: "its object record" },
  "ERC-8506": { function: "inference metering", role: "issuer, holder and fulfiller of record; its operator the consumer", scope: "its model requests" },
  "ERC-8507": { function: "admission", role: "consumer and list manager", scope: "the demanders of its tenders" },
  "ERC-8523": { function: "completeness", role: "unit and self-assessor", scope: "the three completenesses" },
  "ERC-8525": { function: "confidential interaction", role: "executor, re-executor and holder through its account, under the test-only profile", scope: "the operations and releases it is admitted to; no confidentiality claimed" },
  "ERC-8536": { function: "recruitment", role: "candidate and placed member, assenting through its account (no signature stands for it)", scope: "the rounds it assents to and the seats it holds; each act under a seat asked of its placement" },
  "ERC-8537": { function: "coevolution", role: "participant through its account", scope: "the sessions it takes part in: its versions, feedback, answers and blind-round commitments" },
  "ERC-8548": { function: "books", role: "issuer through its account, as its unit's Definition Controller; its operator closes", scope: "its Self stream under FOGA's accounting policy" },
};

function protocolBindings(covenants: readonly string[]): Record<string, string>[] {
  return [...covenants]
    .filter((c) => COVENANT_ROLES[c])
    .sort((a, b) => Number(a.slice(4)) - Number(b.slice(4)))
    .map((c) => ({ standard: c, ...COVENANT_ROLES[c] }));
}

/** The relations the manifest declares, as the registry records them ([index, mask], ascending). */
export function cellRelations(p: CellPicture): [number, bigint][] {
  return manifestRelations(cellManifest(p));
}

// ------------------------------------------------------------------------------------------------ transition records and policies

export interface TransitionDocument {
  accf: "transition/1";
  kind: string;
  unit: string;
  counterpart?: string;
  authorization: { source: string; actor?: string; rule: string };
  reason: string;
  source: Record<string, unknown>;
  target: Record<string, unknown>;
  changed?: string[];
  retained?: string[];
  invalidated?: string[];
  obligations: string;
  recovery?: Record<string, unknown>;
  postConditions: string[];
}

/** The Transition Record of the registration (committed as the registration's `detailsHash`). */
export function registrationRecord(p: CellPicture, o: { root: string; actor: string; birth: boolean }): TransitionDocument {
  return {
    accf: "transition/1",
    kind: "registration",
    unit: caip10(p.chainId, p.account),
    authorization: { source: "controller: the cell's owner", actor: getAddress(o.actor), rule: o.birth ? "the FOGA birth (cell init)" : "foga cell extend --covenants 8523 (a running cell)" },
    reason: o.birth ? "A FOGA cell registers its unit at birth: its descriptor and its manifest, before any statement about it." : "A FOGA cell born before ERC-8523 entered the program registers its unit: its descriptor and its manifest, before any statement about it.",
    source: {},
    target: { manifestVersion: 1, root: o.root, state: "active" },
    changed: ["execution", "intelligence", "state", "capability", "maintenance", "protocol", "economic", "control", "scheme:lineage", "scheme:interaction", "scheme:maintenance", "scheme:composition", "boundary", "relation:control"],
    obligations: "Registration creates no obligation; the cell's commitments are journaled by its node and listed in its descriptor's boundary.",
    postConditions: ["the record is controlled by the cell's owner", "the cell account is inside the unit's boundary by its own claim", "the account holds the manifest scope", "the manifest root equals the root of the published manifest", "no statement exists about the unit until it is assessed"],
  };
}

/** The Transition Record of an upgrade: what changed, which requirements' conclusions it reopens and which it leaves standing. */
export function upgradeRecord(p: CellPicture, o: { kind: "upgrade" | "repair" | "migration"; actor: string; reason: string; from: { manifestVersion: number; root: string }; to: { root: string }; changed: string[]; relations: readonly (readonly [number, bigint])[] }): TransitionDocument {
  const changedMask = maskOf(o.changed);
  const reached = BASELINE.filter((c) => dependencyClosure(maskOf(c.deps), o.relations) & changedMask).map((c) => c.title);
  return {
    accf: "transition/1",
    kind: o.kind,
    unit: caip10(p.chainId, p.account),
    authorization: { source: "the cell account, under its ERC-8523 grant (manifest scope), by its operator", actor: getAddress(o.actor), rule: "the maintenance scheme" },
    reason: o.reason,
    source: { manifestVersion: o.from.manifestVersion, root: o.from.root, state: "active" },
    target: { manifestVersion: o.from.manifestVersion + 1, root: o.to.root, state: "active" },
    changed: o.changed,
    retained: [`statements whose dependencies, closed under the declared relations, reach none of: ${o.changed.join(", ")}`],
    invalidated: reached,
    obligations: "Accepted tasks keep their deadlines; the change does not move any commitment.",
    recovery: { rollback: "a rollback commits the earlier entry again as a new revision and revives no earlier conclusion" },
    postConditions: [`the ${reached.length} affected requirement(s) are assessed again before the cell is presented as complete`],
  };
}

export interface PolicyDocument {
  accf: "policy/1";
  profile: { name: string; version: string; commitment: string };
  assessors: { assessor: string; axes: AxisName[] }[];
  methods: string[];
  maxAge: number;
  /** ERC-8523 0.1.3 onwards: per requirement (by index in the profile), bounds on a statement's observation window — the longest time since it ended, the shortest duration, or both. */
  windowLimits?: { requirements: number[]; maxAge?: number; minDuration?: number }[];
  mixing: keyof typeof MIXING;
  conflictRule: keyof typeof CONFLICT;
  acceptedStates: ("active" | "degraded" | "suspended" | "maintenance")[];
  liveEvidence: boolean;
  note?: string;
}

/** The requirement of class 21 (surplus) in FOGA's profile: requirement i is class i + 1. */
export const SURPLUS_REQUIREMENT = BASELINE.findIndex((c) => c.key === "surplus");

/**
 * The window limit of the cell's self view (ERC-8523 0.1.3 onwards, 2.1.3): the surplus it states about itself (class 21)
 * must be about a window that ended within the economics report's thirty days. No minimum duration: a cell younger than
 * the window states its surplus over its whole life, which the statement's window shows; a relying party that relies on a
 * sustained surplus sets a minimum duration in a policy of its own (the upstream's policy-sustained example).
 */
export const SELF_WINDOW_LIMITS: NonNullable<PolicyDocument["windowLimits"]> = [{ requirements: [SURPLUS_REQUIREMENT], maxAge: 30 * DAY }];

/**
 * The cell's own view: its own statements alone, every dynamic reference read at evaluation, the active state only; on
 * a statements registry with window limits (0.1.3 onwards) the surplus window bounded as well. `windowLimits: false` is
 * the view as a 0.1.2 registry (a world attached before 2.1.3) takes it, the document such a cell registered.
 */
export function selfPolicyDocument(account: string, opts: { windowLimits?: boolean } = {}): PolicyDocument {
  const limits = opts.windowLimits ?? true;
  return {
    accf: "policy/1",
    profile: { name: FOGA_PROFILE_NAME, version: FOGA_PROFILE_VERSION, commitment: fogaProfileCommitment() },
    assessors: [{ assessor: getAddress(account), axes: ["infrastructure", "protocol", "economic"] }],
    methods: [FOGA_SELF_METHOD_ID],
    maxAge: 0,
    ...(limits ? { windowLimits: SELF_WINDOW_LIMITS } : {}),
    mixing: "single-assessor",
    conflictRule: "undetermined",
    acceptedStates: ["active"],
    liveEvidence: true,
    note: limits
      ? "The cell's own view of itself: its own statements alone, made by the FOGA self-assessment, every dynamic reference read at evaluation; for the surplus requirement, Class 21, the observation window has to have ended within 30 days. A self view is not an independent assessment; a relying party fixes a policy of its own."
      : "The cell's own view of itself: its own statements alone, made by the FOGA self-assessment, every dynamic reference read at evaluation. A self view is not an independent assessment; a relying party fixes a policy of its own.",
  };
}

/** A window limit of a policy document in its on-chain form: the requirement indices as a bitmap, an absent bound as 0. */
export function windowLimitStructs(doc: PolicyDocument): { requirements: bigint; maxAge: number; minDuration: number }[] {
  return (doc.windowLimits ?? []).map((w) => ({ requirements: w.requirements.reduce((m, i) => m | (1n << BigInt(i)), 0n), maxAge: w.maxAge ?? 0, minDuration: w.minDuration ?? 0 }));
}

/** The on-chain form of a policy document. */
export function policyInputOf(doc: PolicyDocument, profileId: string, uri: string): PolicyInput {
  return {
    profileId,
    assessors: doc.assessors.map((a) => ({ assessor: getAddress(a.assessor), axes: a.axes.reduce((m, x) => m | (1 << AXES.indexOf(x)), 0) })),
    methods: [...doc.methods],
    maxAge: doc.maxAge,
    windowLimits: windowLimitStructs(doc),
    mixing: MIXING[doc.mixing],
    conflictRule: CONFLICT[doc.conflictRule],
    acceptedStates: doc.acceptedStates.reduce((m, st) => m | (1 << STATE[st]), 0),
    liveEvidence: doc.liveEvidence,
    contentHash: commit(doc),
    uri,
  };
}

// ------------------------------------------------------------------------------------------------ the self-assessment

/** What the node read about the cell when it assessed it (the evidence document every self statement commits to). */
export interface SelfFacts {
  schema: "foga.assessment-facts/1";
  asOf: number;
  chainId: number;
  account: string;
  rpc: { ok: boolean; detail: string };
  operator: { address: string; balanceWei: string; gasFloorWei: string };
  accountBalanceWei: string;
  model: { provider: string; model: string | null; credential: boolean | null };
  store: { ok: boolean; detail: string };
  skills: { held: { name: string; tokenId: string; packageHash: string }[]; packagesOk: boolean; problem: string | null; offered: string[]; notHeld: string[]; noExecutor: string[] };
  maintenance: { available: boolean; enrolled: boolean; stateVersion: string | null; root: string | null; overdue: string[]; registry: string | null };
  binding: { verdict: string; reasons: string[]; bindingId: string | null; registry: string; subjectKey: string; guardian: string };
  identity: { agentId: string | null; identityOwner: string | null; anchor: string; recordId: string | null; economicUnit: string | null };
  standing: { registry: string; assertionId: string; schemeId: string; level: number; active: boolean } | null;
  scope: { groups: string[]; missing: string[]; dailyCapWei: string | null };
  /** The unit's control relation as the registry holds it: its controller (the owner's key), whether the account is inside its boundary (its exclusive claim). */
  control: { owner: string; controller: string | null; claimed: boolean };
  /** The account's ERC-8523 grant on the unit (what the operator uses through the account). */
  grant: { scopes: string[]; validUntil: number } | null;
  world: { tenders: boolean; disputes: boolean; swarms: boolean };
  adapters: { 8419: string | null; 8468: string | null; 8490: string | null };
  /** What each adapter answered for the cell's record, read as the statement registry reads it; a reference is attached only when supported. */
  probes: { 8419: string | null; 8468: string | null; 8490: string | null };
  economic: { windowFrom: number; windowTo: number; withdrawnWei: string; withdrawals: number; gasWei: string; figures?: EconomicFigures; inference?: { metered: boolean; series: string[]; receipts: number; unreported: number } };
  commitments: { open: number };
}

export interface RefSpec {
  erc: 8419 | 8468 | 8490;
  adapter: string;
  source: string;
  recordId: string;
  commitment: string;
  record: string;
  scope: string;
  premises: string[];
}

export interface Finding {
  index: number;
  key: string;
  axis: AxisName;
  result: ResultName;
  basis: string;
  refs: RefSpec[];
}

const gte = (a: string, b: string) => BigInt(a) >= BigInt(b);

/** Why a finding carries no live reference to a record the node did read (the adapter of this world cannot read it, or answers otherwise). */
function refNote(f: SelfFacts, erc: 8419 | 8468 | 8490): string {
  const p = f.probes[erc];
  if (p === null || p === "supported") return "";
  if (!f.adapters[erc]) return `; this world has no ERC-8523 adapter for ERC-${erc} records, so the statement carries no live reference (the facts document commits to what the node read)`;
  return `; the world's ERC-8523 adapter for ERC-${erc} records answers ${p} for the cell's record, so the statement carries no live reference (the facts document commits to what the node read)`;
}
const eth = (wei: string) => `${etherDecimal(BigInt(wei))} ETH`;

/**
 * The economic figures of the cell's economic statements: income withdrawn and gas paid in the window as this node's store
 * recorded them, the classes the program can say nothing about left unaddressed (so the surplus stays undetermined: an
 * unknown cost is never read as zero), no due obligations stated (the solvency stays undetermined), the replenishment at
 * the owner's discretion (not satisfied), no shared resource.
 */
export function economicFigures(f: SelfFacts): EconomicFigures {
  // 2.0.5: the node computes the figures from its economics report (src/core/economics.ts): every revenue branch, the priced
  // inference, the declared costs and the replenishment path; facts written before carry the cash figures below alone
  if (f.economic.figures) return f.economic.figures;
  const noCost: Record<string, string> = {
    labor: "no human work is billed to the cell; the owner's own time is not costed",
    depreciation: "no owned equipment; the host is the operator's",
    obligations: "no interest-bearing or contractual obligation outside the tasks themselves",
    maintenance: "maintenance cycles run on the node; their gas is counted under network-fees",
  };
  if (f.model.provider === "stub") noCost.inference = "the deterministic runner calls no model";
  const figures: EconomicFigures = {
    denomination: "ETH",
    inflows: f.economic.withdrawals > 0 ? [{ class: "service-revenue", amount: etherDecimal(BigInt(f.economic.withdrawnWei)), basis: `${f.economic.withdrawals} ERC-8414 settlement(s) withdrawn to the account in the window` }] : [],
    costs: [{ class: "network-fees", amount: etherDecimal(BigInt(f.economic.gasWei)), basis: "gas the operator paid for the cell's operations in the window, as this node's store recorded it" }],
    noCost,
    disposable: etherDecimal(BigInt(f.accountBalanceWei) + BigInt(f.operator.balanceWei)),
    replenishment: { executor: "controller-discretion", authorization: "the owner tops up the operator and pays the host at its discretion", fundedFrom: "external" },
    sharedResources: [],
  };
  const computed = assessEconomic(figures);
  return { ...figures, activityInflow: computed.activityInflow, fullCost: computed.fullCost, surplus: computed.surplus };
}

/**
 * The 27 findings, in the profile's order. Each rule reads only the facts; a rule that cannot establish its class says
 * undetermined, with the reason. The evidence references are the records an evaluation with live evidence reads again
 * (ERC-8490 maintenance, ERC-8468 binding, ERC-8419 standing), attached only where the world has the adapter.
 */
export function assessSelf(f: SelfFacts): Finding[] {
  const out: Finding[] = [];
  const add = (key: string, result: ResultName, basis: string, refs: RefSpec[] = []) => {
    const c = BASELINE_BY_KEY[key];
    out.push({ index: c.id - 1, key, axis: AXES[c.axis], result, basis, refs });
  };
  const gasOk = gte(f.operator.balanceWei, f.operator.gasFloorWei);
  const capitalOk = BigInt(f.accountBalanceWei) > 0n;
  const gas = `operator ${f.operator.address} holds ${eth(f.operator.balanceWei)} (floor ${eth(f.operator.gasFloorWei)})`;
  const capital = `the account holds ${eth(f.accountBalanceWei)}`;
  const bindingOk = f.binding.verdict === "Satisfied";
  const grantOk = Boolean(f.grant && f.grant.scopes.includes("manifest") && f.grant.validUntil > f.asOf);
  const grantText = f.grant ? `the account's ERC-8523 grant: ${f.grant.scopes.join(", ") || "no scope"} until ${f.grant.validUntil}` : "the account holds no ERC-8523 grant";
  const controllerOk = f.control.controller !== null && f.control.controller.toLowerCase() === f.control.owner.toLowerCase();
  const controlText = `the unit's controller is ${f.control.controller ? (controllerOk ? `the owner ${getAddress(f.control.owner)}` : `${getAddress(f.control.controller)}, not the owner ${getAddress(f.control.owner)}`) : "unknown"}; the account is ${f.control.claimed ? "inside its boundary (its own claim)" : "not claimed by the unit"}`;

  // --- infrastructure
  add("execution", f.rpc.ok && gasOk && capitalOk ? "satisfied" : "not-satisfied", `${f.rpc.detail}; ${gas}; ${capital}`);
  if (f.model.provider === "stub") add("intelligence", "satisfied", "the runner is the program's deterministic one: no model is relied on, the duties are carried out by the skills; nothing to supply");
  else add("intelligence", f.model.credential && f.model.model ? "satisfied" : "not-satisfied", `model adapter ${f.model.provider}${f.model.model ? ` (${f.model.model})` : " without a model name"}; credential ${f.model.credential ? "present" : "absent"} in the node's environment`);
  const stateOk = f.store.ok && (!f.maintenance.available || f.maintenance.enrolled);
  add("state", stateOk ? "satisfied" : "not-satisfied", `${f.store.detail}; ${f.maintenance.available ? (f.maintenance.enrolled ? `the maintenance state is committed (state version ${f.maintenance.stateVersion})` : "not enrolled in the maintenance registry") : "no maintenance registry in this world: the store alone"}`);
  const capOk = f.skills.packagesOk && !f.skills.notHeld.length && !f.skills.noExecutor.length;
  add("capability", capOk ? "satisfied" : "not-satisfied", f.skills.problem ? f.skills.problem : `${f.skills.held.length ? f.skills.held.map((s) => `${s.name} (token ${s.tokenId})`).join(", ") + " held, packages present and matching" : "no skills held; the runtime is the program version committed"}${f.skills.notHeld.length ? `; offered but not held: ${f.skills.notHeld.join(", ")}` : ""}${f.skills.noExecutor.length ? `; no executor for ${f.skills.noExecutor.join(", ")}` : ""}`);
  if (!f.maintenance.available) add("maintenance", "undetermined", "no maintenance registry in this world: the cell's maintenance is not registered anywhere it could be checked");
  else if (!f.maintenance.enrolled) add("maintenance", "not-satisfied", `not enrolled in ${f.maintenance.registry}`);
  else {
    const refs: RefSpec[] = f.adapters[8490] && f.probes[8490] === "supported" && f.maintenance.registry && f.maintenance.stateVersion && f.maintenance.root ? [{ erc: 8490, adapter: f.adapters[8490], source: f.maintenance.registry, recordId: recordId8490(f.account, BigInt(f.maintenance.stateVersion)), commitment: f.maintenance.root, record: `maintenance state version ${f.maintenance.stateVersion} of ${getAddress(f.account)}`, scope: "maintenance", premises: ["the record says routines completed in time, not that they were correct"] }] : [];
    add("maintenance", f.maintenance.overdue.length ? "not-satisfied" : "satisfied", `${f.maintenance.overdue.length ? `layer(s) overdue: ${f.maintenance.overdue.join(", ")}` : `enrolled, state version ${f.maintenance.stateVersion}, no required layer overdue; resumable acts from the store`}${refNote(f, 8490)}`, refs);
  }
  add("control", grantOk && controllerOk && f.control.claimed ? "satisfied" : "not-satisfied", `the account names owner ${getAddress(f.control.owner)}, operator ${f.operator.address} and guardian ${f.binding.guardian}; the operator key signs this statement through the account; ${controlText}; ${grantText}`);
  add("lineage-mechanism", f.store.ok ? "satisfied" : "not-satisfied", "the program carries succession end to end (a successor born with its own account and record, identity and skill transfer, nothing else inherited) and the cell's configuration and store are here; the owner's key, kept off the node, is needed to carry it out");
  add("interaction-mechanism", f.rpc.ok && gasOk && f.world.tenders ? "satisfied" : "not-satisfied", `${f.world.tenders ? "the world's ERC-8414 tender market is reachable" : "no ERC-8414 tender market in this world"}; ${gas}`);
  add("maintenance-mechanism", f.binding.guardian ? "satisfied" : "not-satisfied", `the guardian ${f.binding.guardian} is the binding's intervener (suspend, resume); upgrades are recorded as ERC-8523 transitions; preflight and resume from the store`);
  add("composition-mechanism", f.world.swarms ? "satisfied" : "undetermined", f.world.swarms ? "the world's ERC-8447 swarm registry is reachable; joining is a commitment class and leaving a de-risk action of the account" : "no ERC-8447 swarm registry in this world");

  // --- protocol
  const identityOk = Boolean(f.identity.agentId) && f.identity.identityOwner !== null && f.identity.identityOwner.toLowerCase() === f.account.toLowerCase() && (f.identity.anchor === "ACTIVE" || f.identity.anchor === "STALE");
  const identityRefs: RefSpec[] = f.standing && f.standing.active && f.adapters[8419] && f.probes[8419] === "supported" ? [{ erc: 8419, adapter: f.adapters[8419], source: f.standing.registry, recordId: f.standing.assertionId, commitment: f.standing.schemeId, record: `the ERC-8419 assertion ${f.standing.assertionId} (level ${f.standing.level}) about the account subject`, scope: "identity", premises: ["the assertion's scheme and issuer are the configuration's; their fitness for a relying party's purpose is that party's judgment"] }] : [];
  add("identity", identityOk ? "satisfied" : "not-satisfied", `ERC-8004 agent ${f.identity.agentId ?? "(none)"} owned by ${f.identity.identityOwner ?? "(nobody)"}; anchor ${f.identity.anchor}${f.identity.anchor === "STALE" ? " (the next heartbeat restores ACTIVE)" : ""}; record ${f.identity.recordId ?? "(none)"}; ${f.standing ? (f.standing.active ? `standing level ${f.standing.level} attested` : "standing not current") : "no standing configured"}${f.standing?.active ? refNote(f, 8419) : ""}`, identityRefs);
  const authorityOk = !f.scope.missing.length && grantOk;
  add("authority", authorityOk ? "satisfied" : "not-satisfied", `the operator allow-list ${f.scope.missing.length ? `lacks ${f.scope.missing.length} pair(s): ${f.scope.missing.slice(0, 5).join(", ")}` : `covers the groups ${f.scope.groups.join(", ")}`}${f.scope.dailyCapWei ? `; daily value cap ${eth(f.scope.dailyCapWei)}` : ""}; ${grantText}; the catalog's gates decide every act`);
  add("rules", bindingOk ? "satisfied" : "not-satisfied", `the ERC-8468 binding ${f.binding.bindingId ?? "(none)"} is ${f.binding.verdict}${f.binding.reasons.length ? ` [${f.binding.reasons.join(", ")}]` : ""}; the covenants it uses are listed in the manifest`);
  const safetyRefs: RefSpec[] = bindingOk && f.binding.bindingId && f.adapters[8468] && f.probes[8468] === "supported" ? [{ erc: 8468, adapter: f.adapters[8468], source: f.binding.registry, recordId: f.binding.bindingId, commitment: f.binding.subjectKey, record: `the ERC-8468 binding ${f.binding.bindingId} adopted by the account`, scope: "safety", premises: ["the binding's verdict is the registry's; what the specification requires is the specification's"] }] : [];
  add("safety", bindingOk ? "satisfied" : "not-satisfied", `the binding is ${f.binding.verdict}; the account refuses the operator's acts outside the allow-list and while the binding is suspended; the guardian ${f.binding.guardian} intervenes${bindingOk ? refNote(f, 8468) : ""}`, safetyRefs);
  add("continuity", f.store.ok ? "satisfied" : "not-satisfied", `${f.commitments.open} open commitment(s) journaled in the store; refusal, dispute (ERC-8471), suspension and succession are handled as the schemes state`);
  add("lineage-rules", "satisfied", "the lineage scheme states the authorization (both owners), the identity of the result and the fate of open commitments");
  add("interaction-rules", f.world.tenders ? "satisfied" : "not-satisfied", `the interaction scheme states each stage's rules; tender acceptance follows the configuration's policy${f.world.disputes ? "; disputes go to ERC-8471" : "; no ERC-8471 registry in this world"}`);
  add("maintenance-rules", "satisfied", "the maintenance scheme states who authorizes a change (the owner, the unit's controller; the operator through the account, within the account's grant), how it is recorded and which commitments hold meanwhile");
  add("composition-rules", f.world.swarms ? "satisfied" : "undetermined", f.world.swarms ? "the composition scheme states how the cell joins an ERC-8447 swarm, its role and how it leaves" : "no ERC-8447 swarm registry in this world");

  // --- economic: the classes the figures decide follow the economic rules of the Baseline, the others what is stated
  const e = assessEconomic(economicFigures(f));
  const figures = economicFigures(f);
  const windowDays = Math.max(1, Math.round((f.economic.windowTo - f.economic.windowFrom) / DAY));
  add("accounting", "satisfied", `the boundary (the account; the operator's gas), the method (cash basis, every settlement branch counted once, the inference priced from its receipts) and the window (${windowDays} day(s)) are stated in the manifest and the figures`);
  add("surplus", e.surplusResult, `${e.surplusLabel}: activity income ${e.activityInflow} ETH, known costs ${e.fullCost} ETH; ${e.notes.filter((x) => x.startsWith("cost classes")).join("; ") || "every cost class addressed"}`);
  add("solvency", e.solvencyResult, e.solvencyResult === "undetermined" ? `disposable ${etherDecimal(BigInt(f.accountBalanceWei) + BigInt(f.operator.balanceWei))} ETH; the obligations falling due and the minimum replenishment are known only with a complete cost basis, so solvency cannot be determined` : `disposable ${figures.disposable} ETH against the next window's projected costs ${figures.due} ETH and the minimum replenishment ${figures.minimumReplenishment} ETH`);
  add("replenishment", e.replenishmentResult, figures.replenishment ? `${figures.replenishment.executor}: ${figures.replenishment.authorization}` : "no replenishment arrangement stated");
  add("lineage-resources", "satisfied", "the lineage scheme states what a successor receives, who bears the cost and who answers for what");
  add("interaction-resources", gasOk && capitalOk ? "satisfied" : "not-satisfied", `${gas}; ${capital}; the budget gate holds every act within the daily caps`);
  add("maintenance-resources", gasOk ? "satisfied" : "not-satisfied", `${gas}; maintenance runs within the daily gas budget`);
  add("composition-resources", e.sharingResult, "no resource of the cell is shared with a swarm (the swarm has its own account): the shared resources are stated as none");
  out.sort((a, b) => a.index - b.index);
  return out;
}

// ------------------------------------------------------------------------------------------------ statements

export interface StatementGroup {
  /** axis | result | reach into the signature entries | evidence: what makes two requirements one statement. */
  key: string;
  axis: AxisName;
  result: ResultName;
  indices: number[];
  dependencies: string[];
  refs: RefSpec[];
}

/**
 * The findings as statements: requirements of one axis with one result, the same dynamic evidence and the same reach (under
 * the declared relations) into the signature entries share one statement, so a change of one of those entries leaves
 * exactly its requirements open; a statement depends on the union of its requirements' minimum dependencies.
 */
export function groupFindings(findings: Finding[], profile: ProfileDocument, relations: readonly (readonly [number, bigint])[], signature: readonly string[] = SIGNATURE_ENTRIES): StatementGroup[] {
  const groups = new Map<string, StatementGroup>();
  for (const f of findings) {
    const req = profile.requirements[f.index];
    const closed = dependencyClosure(maskOf(req.dependencies), relations);
    const reach = signature.filter((e) => (closed >> BigInt(ENTRY_INDEX[e])) & 1n).join("+") || "-";
    const refsKey = f.refs.map((r) => `${r.erc}:${r.recordId || r.commitment}`).join(",") || "-";
    const key = `${f.axis}|${f.result}|${reach}|${refsKey}`;
    const g = groups.get(key) ?? { key, axis: f.axis, result: f.result, indices: [], dependencies: [], refs: f.refs };
    g.indices.push(f.index);
    for (const d of req.dependencies) if (!g.dependencies.includes(d)) g.dependencies.push(d);
    groups.set(key, g);
  }
  // dependencies in the canonical order of the mask (stable documents), indices ascending
  return [...groups.values()].map((g) => ({ ...g, indices: g.indices.sort((a, b) => a - b), dependencies: namesOf(maskOf(g.dependencies)) })).sort((a, b) => a.indices[0] - b.indices[0]);
}

export interface StatementDocument {
  accf: "statement/1";
  unit: { registry: string; id: string };
  profile: { name: string; version: string; commitment: string };
  axis: AxisName;
  result: ResultName;
  coverage: number[];
  dependencies: string[];
  dependencyDigest: string;
  boundaryVersion: number;
  manifest: { version: number; root: string };
  method: { id: string; name: string; version: string };
  window: { from: number; to: number };
  validUntil: number;
  findings: { baselineClass: string; requirement: number; result: ResultName; basis: string }[];
  evidence: Record<string, unknown>[];
  premises: string[];
  supersedes: string | null;
  economic?: EconomicFigures;
}

/** The Completeness Statement document of one group (committed as the statement's `evidenceHash`). */
export function statementDocument(o: {
  chainId: number;
  unitsRegistry: string;
  unitId: string;
  profile: { name: string; version: string; commitment: string };
  group: StatementGroup;
  findings: Finding[];
  digest: string;
  boundaryVersion: number;
  manifest: { version: number; root: string };
  method: { id: string; name: string; version: string };
  window: { from: number; to: number };
  validUntil: number;
  facts: { commitment: string; scope: string } | null;
  premises: string[];
  supersedes: string | null;
  economic?: EconomicFigures;
  asOf: number;
}): StatementDocument {
  const byIndex = new Map(o.findings.map((f) => [f.index, f]));
  const evidence: Record<string, unknown>[] = [];
  if (o.facts) evidence.push({ type: "document", commitment: o.facts.commitment, scope: o.facts.scope, premises: ["what the node read at the time of the assessment; the figures are this node's records"] });
  for (const r of o.group.refs) evidence.push({ type: "record", standard: `ERC-${r.erc}`, namespace: `eip155:${o.chainId}`, registry: getAddress(r.source), record: r.record, method: ADAPTER_METHODS[r.erc], asOf: o.asOf, dynamic: true, scope: r.scope, premises: r.premises });
  return {
    accf: "statement/1",
    unit: { registry: caip10(o.chainId, o.unitsRegistry), id: o.unitId },
    profile: o.profile,
    axis: o.group.axis,
    result: o.group.result,
    coverage: o.group.indices,
    dependencies: o.group.dependencies,
    dependencyDigest: o.digest,
    boundaryVersion: o.boundaryVersion,
    manifest: o.manifest,
    method: o.method,
    window: o.window,
    validUntil: o.validUntil,
    findings: o.group.indices.map((i) => {
      const f = byIndex.get(i)!;
      return { baselineClass: f.key, requirement: i, result: f.result, basis: f.basis };
    }),
    evidence,
    premises: o.premises,
    supersedes: o.supersedes,
    ...(o.economic && o.group.axis === "economic" ? { economic: o.economic } : {}),
  };
}

/** The premises every self statement carries. */
export const SELF_PREMISES = [
  "a self-assessment: the cell judges itself with the program's rules; an independent assessor may conclude otherwise",
  "the findings are about the cell's configuration, records and balances at the time of the assessment",
] as const;

/** The requirement titles of the indices, for the record and the card. */
export function requirementTitles(indices: readonly number[]): string[] {
  return indices.map((i) => BASELINE[i]?.title ?? `requirement ${i}`);
}

export { STATE };
