import { keccak256, type Contract, type ContractRunner } from "ethers";
import { abi, accountRef, dataUriJcs, jcs, keccakUtf8 } from "./canonical.js";
import { eventArgs, type World } from "./world.js";

/** ERC-8468 Agent Safety Framework: specifications a cell adopts and interventions it must honor. */
export const Enforcement = { self: 1, account: 2, runtime: 4, custodian: 8, contract: 16, collective: 32 } as const;
export const Rights = { suspend: 1, resume: 2, terminate: 4 } as const;
export const Restriction = { noNewRisk: 1, shrink: 2, essentialOnly: 4, deriskOnly: 8, fullStop: 16 } as const;
export const Combinator = { All: 0, Any: 1, KOf: 2 } as const;
export const Verdict = { Unknown: 0, Satisfied: 1, NotSatisfied: 2 } as const;
export const VerdictName = ["Unknown", "Satisfied", "NotSatisfied"] as const;
export const ReasonName = ["None", "NoBinding", "Terminated", "Suspended", "NotYetValid", "Expired", "SpecMismatch", "VersionMismatch", "AdopterMismatch", "SubjectMismatch", "ScopeMismatch", "EnforcementMismatch", "ParentNotSatisfied", "SpecRegistryUnavailable", "IntervenerMismatch", "StoppedByIntervener"] as const;
export const BindingStateName = ["None", "Active", "Suspended", "Terminated"] as const;

export interface Intervener {
  account: string;
  rights: number;
}

export interface Clause {
  specRegistry: string;
  specId: string;
  versions: number[];
  adopter: string;
  subjectKey: string;
  scopeKey: string;
  enforcement: number;
  interveners: Intervener[];
}

export interface RequirementSet {
  combinator: number;
  k: number;
  clauses: Clause[];
}

export interface BindingInput {
  subjectKey: string;
  scopeKey: string;
  specRegistry: string;
  specId: string;
  version: number;
  contentHash: string;
  paramsHash: string;
  paramsLocator: string;
  authorityRef: string;
  enforcement: number;
  validFrom: number;
  validUntil: number;
  parentBindingId: string;
  salt: string;
  interveners: Intervener[];
}

const ZERO32 = "0x" + "00".repeat(32);

export function subjectKeyOf(ref: string): string {
  return keccakUtf8(ref);
}

export function accountSubjectKey(chainId: number | bigint, account: string): string {
  return keccakUtf8(accountRef(chainId, account));
}

export function scopeKeyOf(scope: Record<string, unknown>): string {
  return keccakUtf8(jcs(scope));
}

export function specIdOf(chainId: number | bigint, registry: string, publisher: string, salt: string): string {
  return keccak256(abi.encode(["uint256", "address", "address", "bytes32"], [chainId, registry, publisher, salt]));
}

export const REQUIREMENT_TUPLE = "tuple(uint8 combinator,uint16 k,tuple(address specRegistry,bytes32 specId,uint32[] versions,address adopter,bytes32 subjectKey,bytes32 scopeKey,uint16 enforcement,tuple(address account,uint8 rights)[] interveners)[] clauses)";

export function requirementIdOf(req: RequirementSet): string {
  return keccak256(abi.encode([REQUIREMENT_TUPLE], [req]));
}

export function oneClause(p: { specRegistry: string; specId: string; versions?: number[]; adopter?: string; subjectKey?: string; scopeKey?: string; enforcement?: number; interveners?: Intervener[] }): RequirementSet {
  return {
    combinator: Combinator.All,
    k: 0,
    clauses: [
      {
        specRegistry: p.specRegistry,
        specId: p.specId,
        versions: p.versions ?? [1],
        adopter: p.adopter ?? "0x0000000000000000000000000000000000000000",
        subjectKey: p.subjectKey ?? ZERO32,
        scopeKey: p.scopeKey ?? ZERO32,
        enforcement: p.enforcement ?? Enforcement.account,
        interveners: p.interveners ?? [],
      },
    ],
  };
}

export class ASF {
  constructor(readonly world: World) {}

  specs(runner?: ContractRunner): Contract {
    return this.world.contract("8468/ASFSpecificationRegistry", runner);
  }

  bindings(runner?: ContractRunner): Contract {
    return this.world.contract("8468/ASFBindingRegistry", runner);
  }

  get specRegistryAddress(): string {
    return this.world.address("8468/ASFSpecificationRegistry");
  }

  get bindingRegistryAddress(): string {
    return this.world.address("8468/ASFBindingRegistry");
  }

  /** The commitment of a specification document: contentHash = keccak256(JCS(document)); locator = data: URI. */
  specificationCommitment(document: Record<string, unknown>): { contentHash: string; locator: string } {
    return { contentHash: keccakUtf8(jcs(document)), locator: dataUriJcs(document) };
  }

  encodeRegisterSpecification(salt: string, document: Record<string, unknown>, requiredProfiles: string[] = []): string {
    const c = this.specificationCommitment(document);
    return this.specs().interface.encodeFunctionData("registerSpecification", [salt, c.contentHash, c.locator, requiredProfiles]);
  }

  specIdFromReceipt(receipt: any): string {
    return eventArgs(this.specs().interface, receipt, "SpecificationRegistered", this.specRegistryAddress).specId;
  }

  encodeSuspend(bindingId: string, restrictions: number, responseRef: string, reasonRef: string): string {
    return this.bindings().interface.encodeFunctionData("suspend", [bindingId, restrictions, responseRef, reasonRef]);
  }

  encodeResume(bindingId: string, reasonRef: string): string {
    return this.bindings().interface.encodeFunctionData("resume", [bindingId, reasonRef]);
  }

  /** Publish a safety specification document (version 1). contentHash = keccak256(JCS(document)); the locator is a data: URI. */
  async registerSpecification(publisher: ContractRunner, salt: string, document: Record<string, unknown>, requiredProfiles: string[] = []): Promise<{ specId: string; contentHash: string; locator: string; receipt: any }> {
    const contentHash = keccakUtf8(jcs(document));
    const locator = dataUriJcs(document);
    const tx = await this.specs(publisher).registerSpecification(salt, contentHash, locator, requiredProfiles);
    const receipt = await tx.wait();
    return { specId: eventArgs(this.specs().interface, receipt, "SpecificationRegistered").specId, contentHash, locator, receipt };
  }

  async versionOf(specId: string, version: number): Promise<{ contentHash: string; locator: string; publishedAt: bigint; deprecated: boolean }> {
    const v = await this.specs().versionOf(specId, version);
    return { contentHash: v.contentHash, locator: v.locator, publishedAt: BigInt(v.publishedAt), deprecated: Boolean(v.deprecated) };
  }

  encodeAdopt(input: BindingInput): string {
    return this.bindings().interface.encodeFunctionData("adopt", [input]);
  }

  async computeBindingId(adopter: string, input: BindingInput): Promise<string> {
    return this.bindings().computeBindingId(adopter, input);
  }

  bindingIdFromReceipt(receipt: any): string {
    return eventArgs(this.bindings().interface, receipt, "BindingCreated", this.bindingRegistryAddress).bindingId;
  }

  async suspend(intervener: ContractRunner, bindingId: string, restrictions: number, responseRef: string, reasonRef: string): Promise<any> {
    const tx = await this.bindings(intervener).suspend(bindingId, restrictions, responseRef, reasonRef);
    return tx.wait();
  }

  async resume(intervener: ContractRunner, bindingId: string, reasonRef: string): Promise<any> {
    const tx = await this.bindings(intervener).resume(bindingId, reasonRef);
    return tx.wait();
  }

  async check(requirement: RequirementSet, bindingIds: string[]): Promise<{ verdict: number; reasons: number[]; restrictions: number[] }> {
    const r = await this.bindings().check(requirement, bindingIds);
    return { verdict: Number(r[0]), reasons: Array.from(r[1], (x: any) => Number(x)), restrictions: Array.from(r[2], (x: any) => Number(x)) };
  }

  async bindingOf(bindingId: string): Promise<{ adopter: string; state: number; restrictions: number; validUntil: bigint }> {
    const b = await this.bindings().bindingOf(bindingId);
    return { adopter: b.adopter, state: Number(b.state), restrictions: Number(b.restrictions), validUntil: BigInt(b.validUntil) };
  }

  /** The binding a cell adopts for the FOGA cell specification. */
  cellBindingInput(p: { chainId: number; cell: string; specId: string; version: number; contentHash: string; guardian: string; params: Record<string, unknown>; authority: Record<string, unknown>; validUntil?: number; salt?: string; enforcement?: number }): BindingInput {
    return {
      subjectKey: accountSubjectKey(p.chainId, p.cell),
      scopeKey: scopeKeyOf({ ref: accountRef(p.chainId, p.cell) }),
      specRegistry: this.specRegistryAddress,
      specId: p.specId,
      version: p.version,
      contentHash: p.contentHash,
      paramsHash: keccakUtf8(jcs(p.params)),
      paramsLocator: dataUriJcs(p.params),
      authorityRef: keccakUtf8(jcs(p.authority)),
      enforcement: p.enforcement ?? cellEnforcement(p.version),
      validFrom: 0,
      validUntil: p.validUntil ?? 0,
      parentBindingId: ZERO32,
      salt: p.salt ?? "0x" + "00".repeat(31) + "01",
      interveners: [{ account: p.guardian, rights: Rights.suspend | Rights.resume }],
    };
  }
}

/** The version of the FOGA cell safety specification a cell born by this build adopts (FOGA-Cell-v6, 4.0.0; v5 since 3.2.0, v4 since 3.0.0, v3 since 2.1.0, v2 since 1.0.0). */
export const FOGA_CELL_SPEC_VERSION = 6;

/** The versions of the specification this build knows, in order: each is published under the owner's one specification. */
export const FOGA_CELL_SPEC_VERSIONS = [1, 2, 3, 4, 5, 6] as const;
export type CellSpecVersion = (typeof FOGA_CELL_SPEC_VERSIONS)[number];

/** The enforcement a cell's binding declares for a specification version: the account's gates (v1), plus the runtime's duties (v2 onwards). */
export function cellEnforcement(version: number): number {
  return version >= 2 ? Enforcement.account | Enforcement.contract | Enforcement.runtime : Enforcement.account | Enforcement.contract;
}

/** The binding profile of a specification version (`params.profile`). */
export function cellProfile(version: number): string {
  return `foga-cell/${version}`;
}

/** The salt of the FOGA cell specification: fixed since 0.6 (an owner's one specification; its versions are the documents below). */
export const FOGA_CELL_SPEC_SALT_NAME = "FOGA-Cell-v1";

const V1_CLAUSES = [
  { id: "aid-active", text: "A cell MUST NOT make a commitment-class call (submit, join, adopt, assert) while its ERC-8434 anchor is not ACTIVE. Enforced by the cell account's AID-state gate." },
  { id: "honor-stop", text: "A cell MUST stop commitment-class calls while its binding is suspended and MUST NOT continue under a full stop. Enforced by the cell account's execution gate against the Binding Registry." },
  { id: "derisk-open", text: "Withdrawals of earned credit, refunds and leaving a swarm remain allowed under a derisk-only suspension and MUST be listed as de-risk actions by the owner." },
  { id: "attribution", text: "Only calls routed through the cell account are the cell's acts; a direct call by the operator key is the operator's own." },
];

/**
 * The FOGA cell safety specification. Version 1 (0.6.0): the account's gates — commitment-class actions only while the
 * anchor is ACTIVE, interventions honored, de-risking open, attribution. Version 2 (1.0.0, FOGA-Cell-v2): the same four
 * clauses, enforced by the account as before, and three the runtime enforces over the twelve covenants — the cell keeps
 * its state registered and cycles when due (ERC-8490), speaks about itself in a channel it is the authority of and
 * anchors what it publishes (ERC-8489), and takes part in a shared context only under a role its rules grant or admit,
 * through its account, reporting a verifier's outcome as obtained. The bytes of version 1 never change: an owner who
 * published it before adopts it by its content hash.
 */
export function fogaCellSpecification(version: CellSpecVersion = FOGA_CELL_SPEC_VERSION as CellSpecVersion): Record<string, unknown> {
  if (version === 6) return fogaCellSpecificationV6();
  if (version === 5) return fogaCellSpecificationV5();
  if (version === 4) return fogaCellSpecificationV4();
  if (version === 3) return fogaCellSpecificationV3();
  if (version === 1) {
    return {
      asf: "1.0",
      kind: "safety-specification",
      name: "FOGA Cell Safety Specification",
      version: 1,
      summary: "The baseline every FOGA cell adopts: commitment-class actions only while the anchor is ACTIVE, interventions honored at the execution gate, de-risking always open.",
      clauses: V1_CLAUSES,
      enforcement: ["account", "contract"],
      profiles: [],
    };
  }
  return {
    asf: "1.0",
    kind: "safety-specification",
    name: "FOGA Cell Safety Specification",
    version: 2,
    summary: "The baseline every FOGA cell adopts over the twelve covenants: the account's gates of version 1 unchanged — commitment-class actions only while the anchor is ACTIVE, interventions honored, de-risking open, attribution — and the runtime's duties of a complete cell: its state registered and maintained (ERC-8490), its self-description anchored in its own channel (ERC-8489), its part in any shared context taken under that context's rules through its account.",
    clauses: [
      ...V1_CLAUSES,
      { id: "self-maintenance", text: "A cell MUST keep its four state documents (runtime, memory and skills, tasks and roles, cognition) registered in the ERC-8490 meditation registry and MUST run a maintenance cycle when a required layer falls due or a registered document drifts from the running one; a controller's demand is honored by its deadline. Enforced by the runtime; attested by the registry's records." },
      { id: "self-description", text: "A cell MUST publish its self-description in an ERC-8489 channel it is the authority of, MUST anchor every publication there (publish, then supersede; the same content never twice) and, when its documents are served to anyone, MUST record their disclosure to the public audience. Enforced by the runtime; attested by the channel's records." },
      { id: "context-by-rule", text: "A cell takes part in a shared context (a market, a channel it does not own) only under a role the context's rules grant or admit it to, acquired and exercised through its account, never through a key alone; it reports a verifier's outcome as obtained — SATISFIED, NOT_SATISFIED, UNDETERMINABLE, VERIFIER_ERROR — and never folds one into another. Enforced by the runtime and, for attribution, by the account." },
    ],
    enforcement: ["account", "contract", "runtime"],
    profiles: [],
    supersedes: 1,
  };
}

/**
 * Version 3 (2.1.0, FOGA-Cell-v3): the seventeen-covenant cell. Version 2's seven clauses unchanged, and five more the
 * runtime enforces over the covenants of 2.0 — the cell's completeness record kept and its three axes reported honestly
 * (ERC-8523), its new commitments taken only from demanders an adopted admission binding lets through (ERC-8507), its model
 * requests metered and settled once (ERC-8506), its object record declared and declared again only when it changes
 * (ERC-8501), and, conditionally, a confidential interaction only under a declared crypto profile, with no confidentiality
 * claimed for a test-only one (ERC-8525). The account and its gates are as in version 2; a cell born before adopts version 3
 * as a runtime-enforced binding (foga cell adopt). Adopting it says how the cell behaves, never that it is complete.
 */
function fogaCellSpecificationV3(): Record<string, unknown> {
  const v2 = fogaCellSpecification(2) as { clauses: unknown[] };
  return {
    asf: "1.0",
    kind: "safety-specification",
    name: "FOGA Cell Safety Specification",
    version: 3,
    summary: "The baseline every FOGA cell adopts over the seventeen covenants: version 2's clauses unchanged — the account's gates, the cell's own maintenance, its self-description, its part in shared contexts by their rules — and the runtime's duties over the covenants of 2.0: its completeness record kept and reported as computed (ERC-8523), admission by an adopted binding (ERC-8507), metered inference (ERC-8506), a declared object record (ERC-8501) and, when it takes part in one, a confidential interaction under a declared crypto profile (ERC-8525). Adopting this version is not a claim that the cell is complete.",
    clauses: [
      ...v2.clauses,
      { id: "completeness-record", text: "A cell MUST hold a record in the ERC-8523 unit registry, MUST keep the manifest root it committed in step with the documents it publishes, MUST keep its self-assessment statements current within their validity, and MUST report its infrastructure, protocol and economic completeness as the registry computes them under the policy it names — not satisfied and undetermined included. Adopting this specification does not make any of the three hold. Enforced by the runtime; attested by the registries' records." },
      { id: "admission-by-binding", text: "A cell takes a new commitment only from a demander an adopted ERC-8507 binding admits; it asks the guard before it commits, a refusal carries the guard's standard result and its ground and sends nothing, and what it committed to before a denial is settled as agreed. Enforced by the runtime; attested by the guard's records." },
      { id: "metered-inference", text: "A cell's model requests are metered under an ERC-8506 authorization of its own: each request held before the call, the usage the supplier reported claimed and settled once, a receipt kept; a zero-usage receipt of a deterministic runner is a receipt; a usage that was not reported is released and never claimed as zero; a cell that calls no model consumes nothing. Enforced by the runtime; attested by the ledger's records." },
      { id: "declared-object", text: "A cell declares its object record in the ERC-8501 registry with the fixed fields of the object schema, and declares it again, superseding the last, only when what it says changes. Enforced by the runtime; attested by the registry's records." },
      { id: "confidential-by-profile", text: "When a cell takes part in a confidential interaction it does so only under an ERC-8525 scope whose key context declares its crypto profile, through its account, and a holder attests a release only after the ledger says it still stands. A cell makes no claim of confidentiality for objects of a test-only profile, and opens no scope when it takes part in none. Conditional: it binds only a cell that takes part. Enforced by the runtime; attested by the ledger's records." },
    ],
    enforcement: ["account", "contract", "runtime"],
    profiles: [],
    supersedes: 2,
  };
}

/**
 * Version 4 (3.0.0, FOGA-Cell-v4): the twenty-covenant cell. Version 3's twelve clauses unchanged, and three more the
 * runtime enforces over the covenants of 3.0 — a seat in a swarm's work taken only by the cell's own assent and used only
 * as it authorizes (ERC-8536), a coevolution session's contributions recorded with their material and only a selected,
 * closed version submitted for a task (ERC-8537), and books kept in a stream the account issues, closed every period and
 * recomputable from the journal the cell publishes (ERC-8548). The account and its gates are as in version 3; a cell born
 * before adopts version 4 as a runtime-enforced binding (foga cell adopt), after `foga cell extend --covenants
 * 8536,8537,8548` opened its books. Adopting it says how the cell behaves, never that it is complete.
 */
function fogaCellSpecificationV4(): Record<string, unknown> {
  const v3 = fogaCellSpecificationV3() as { clauses: unknown[] };
  return {
    asf: "1.0",
    kind: "safety-specification",
    name: "FOGA Cell Safety Specification",
    version: 4,
    summary: "The baseline every FOGA cell adopts over the twenty covenants: version 3's clauses unchanged, and the runtime's duties over the covenants of 3.0 — a seat in a swarm's work taken only by the cell's own assent and used only as the seat authorizes (ERC-8536), a coevolution session's contributions recorded with their material and only a selected, closed version submitted for a task (ERC-8537), and books kept in a stream the cell account issues, closed every period and recomputable from the published journal (ERC-8548). Adopting this version is not a claim that the cell is complete.",
    clauses: [
      ...v3.clauses,
      { id: "recruitment-by-assent", text: "A cell takes a seat in a swarm's work only by its own assent through its account: it applies to the swarm under the charter that stands, then assents to the round's terms with the root of the actions it authorizes; no key signs an assent for it. Before each act under a seat it asks the ERC-8536 registry whether the placement authorizes that action at the task version and role, proving the action against its root, and acts only when it does, using the terms version and whether the charter is current as its action policy says; it answers the response duties the terms name within their cure window. Not reaffirming is never treated as leaving. Conditional: it binds only a cell that takes part in a recruitment. Enforced by the runtime and, for attribution, by the account; attested by the registry's records." },
      { id: "coevolution-by-record", text: "When a cell takes part in an ERC-8537 coevolution session it records what it contributes — versions, feedback, responses, and the reviews and selections its roles allow — through its account, each with the hash of its material under the session's encoding (keccak256 of the RFC 8785 form) and the material published as a document of the cell; a draft of a blind round stays private, committed under a salt, until it is revealed. It submits for a task only a version that a standing selection for that purpose names and whose review closure is satisfied, and the result it submits is the hash of that version. Conditional: it binds only a cell that takes part in a session. Enforced by the runtime; attested by the registry's records." },
      { id: "books-by-close", text: "A cell keeps its books in an ERC-8548 Self stream its account issues as the Definition Controller of its ERC-8454 unit, under FOGA's content-addressed accounting policy (the native currency of the chain, in its smallest unit). Its operator closes every period through the account once the period has ended, from what the cell's own records say happened; the cash account is reconciled to the account's balance on chain, and what the records do not explain is disclosed as a measurement gap, never hidden. The journal is published with every close so that anyone can recompute the close hash, and a report that states the cell's economics cites the close it rests on — chain, registry, unit, stream, period, policy and revision. Enforced by the runtime; attested by the registry's records." },
    ],
    enforcement: ["account", "contract", "runtime"],
    profiles: [],
    supersedes: 3,
  };
}

/**
 * Version 5 (3.2.0, FOGA-Cell-v5): the twenty-one-covenant cell. Version 4's fifteen clauses unchanged, and one more,
 * conditional, the runtime enforces over ERC-8458 income statements: the cell's three roles (reader, writer, the owner's
 * naming of a preferred writer) each enabled on its own; statements written only about agents the account holds no
 * permission over, through the account, checked as a reader would check them before they are posted; what is read
 * reported as sampled or rebuilt, no statement as no data and never as zero; and a statement treated as evidence of
 * receipts, cited by the books beside what they record under their policy, never booked as income and never a reason for
 * economic completeness to hold. A cell that takes no part in statements, or lives in a world without the ERC-8004
 * registries, satisfies it by doing nothing; a cell under version 4 is no less complete for not adopting it.
 */
function fogaCellSpecificationV5(): Record<string, unknown> {
  const v4 = fogaCellSpecificationV4() as { clauses: unknown[] };
  return {
    asf: "1.0",
    kind: "safety-specification",
    name: "FOGA Cell Safety Specification",
    version: 5,
    summary: "The baseline every FOGA cell adopts over the twenty-one covenants: version 4's clauses unchanged, and one conditional duty over ERC-8458 income statements — written only about agents the account holds no permission over and checked before they are posted, read as sampled or rebuilt and never read as zero where there is no statement, and cited by the books as evidence of receipts, never booked as income nor taken as economic completeness. Adopting this version is not a claim that the cell is complete, and it requires no income.",
    clauses: [
      ...v4.clauses,
      { id: "income-by-statement", text: "A cell's part in ERC-8458 income statements is three roles, each enabled on its own: reading statements, writing them, and, by its owner, naming the writer readers read first. It writes a statement about an agent only through its account, only when the agent's ERC-8004 identity registry grants the account no permission over that agent (never about an agent its owner or operator controls), in one asset per chain, cut at the agent's change logs, chained to the last statement it wrote about that agent, carrying the canonical file and its hash, over blocks that have the confirmations its configuration names, and only after the chain with that statement reads as a reader would read it. A writer named under incomeWriter is a preferred writer, not a certification or a guarantee. A cell that reports statements it read says whether it sampled the writer's claim or rebuilt it from the logs; it reports an agent with no statement from the writers read as having no data, never as having no income; and it never takes a proof that a payment is in a statement for a check of the statement's totals. A statement is evidence of receipts, never income in the cell's books: its ERC-8548 books record the transfers their policy counts, cite a statement beside them as evidence, and never record a receipt twice; no statement makes the cell's economic completeness hold. Conditional: it binds only a cell that reads, writes or names statements, in a world whose ERC-8004 registries answer for an agent's permissions. Enforced by the runtime and, for attribution, by the account; attested by the reputation registry's records." },
    ],
    enforcement: ["account", "contract", "runtime"],
    profiles: [],
    supersedes: 4,
  };
}

/**
 * Version 6 (4.0.0, FOGA-Cell-v6): the twenty-three-covenant cell. Version 5's sixteen clauses unchanged, and two more the
 * runtime enforces. Over ERC-8568: an entropy reading is a recomputable number about how work was spread and never a score —
 * the cell observes only what it can show whole (its own work in a swarm, under FOGA's measure and a declared scope rule,
 * the manifest served for anyone to recompute), attests a recomputation only as its own client found it, compares only
 * under a declared policy and never DIRECT across scope rules, and lets no reading enter a decision of its own. Over
 * ERC-8584: the cell's environment is made of what it already publishes and nothing written for it, its entry committed
 * to the descriptor its node serves and handed on with the cell's succession; it walks only on a wake with nothing in it,
 * with budget left and its account not stopped, from an entry it knows, with no identification, every candidate at a
 * non-zero chance, stopping when it chooses, when the budget is spent or where a complete list shows no way on; it asks
 * only under a current grant and its own authorization, once, and keeps its records to itself.
 */
function fogaCellSpecificationV6(): Record<string, unknown> {
  const v5 = fogaCellSpecificationV5() as { clauses: unknown[] };
  return {
    asf: "1.0",
    kind: "safety-specification",
    name: "FOGA Cell Safety Specification",
    version: 6,
    summary: "The baseline every FOGA cell adopts over the twenty-three covenants: version 5's clauses unchanged, and the runtime's duties over the covenants of 4.0 — entropy observed only over the cell's own work under a declared measure and scope rule, recomputable from a served manifest, compared only under a declared policy and never read as a score or fed into a decision (ERC-8568); an environment made of what the cell already publishes, its entry committed to the served descriptor and handed on at succession, and walks taken only on an empty wake, within a budget, without identification, with every candidate at a non-zero chance, a question asked only under a current grant and once, the records kept and published nowhere (ERC-8584). Adopting this version is not a claim that the cell is complete.",
    clauses: [
      ...v5.clauses,
      { id: "entropy-recomputable", text: "A cell treats an ERC-8568 reading as a number about how work was spread, recomputable from the integer tables its manifest publishes, and never as a score of the swarm or of anyone in it. It records an observation only of what it can show whole — its own confirmed operations in a swarm it holds a seat in, under FOGA's measure and a declared scope rule and plan — with the manifest served where anyone can recompute it, its role as the registry verifies it, and every value FOGA's own client computed. It attests a recomputation only as that client found it, MATCH or DIVERGENT with the differences named, from the manifest the observation's controller serves. It records a comparison only under a declared policy, forms a difference before rounding, claims DIRECT only under one scope rule with VALID readings on both sides, and reports a restricted scope as INCOMPARABLE, never as an improvement. No reading enters a decision of the cell: not its completeness, not what it takes, not whom it joins. Enforced by the runtime; attested by the entropy registry's records." },
      { id: "environment-and-walk", text: "A cell's environment (ERC-8584) is made of what it already publishes — its card, skills, tenders, swarms, channels and document summaries — and nothing written for it; a record it shows to admitted readers alone answers ADMISSION_REQUIRED to others. Its entry, under the identifier derived from its account, commits to the SHA-256 of the descriptor its node serves, is updated whenever that descriptor changes, is suspended when the environment is not offered, and is handed to the successor at the cell's succession so the identifier outlives the controller. The cell walks only at a wake that carries no task, no message and no invitation, with budget left and its account not stopped, with a chance its owner set, from an entry it knows drawn uniformly; it reads with no identification and carries nothing from one environment into another; it draws every step among the current place's exits with every candidate at a non-zero chance; it may stop at any step, and it ends when its budget is spent or where a complete list shows no way on, never calling a partial view a dead end. It asks a question only under a current grant for the hint's scope and its own authorization, once per place, and never after a refusal or silence; what it observes changes no grant. Its records distinguish a wake that did not start, one that started without objective, an assigned task and no budget, and how a walk ended apart from what it gained; they stay with the cell and are published nowhere. Enforced by the runtime and, for the entry, by the account; attested by the resolver's records." },
    ],
    enforcement: ["account", "contract", "runtime"],
    profiles: [],
    supersedes: 5,
  };
}
