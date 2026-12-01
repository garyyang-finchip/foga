import { TypedDataEncoder, ZeroHash, decodeBytes32String, encodeBytes32String, getAddress, keccak256, type Contract, type ContractRunner, type TransactionReceipt, type TypedDataDomain } from "ethers";
import { abi, accountRef, jcs, keccakUtf8 } from "./canonical.js";
import { eventArgs, type World } from "./world.js";

/**
 * ERC-8506 AI Inference Token Onchain (AITO): series of inference units issued against a supplier's records, held as
 * ERC-1155 balances in a home ledger, consumed per logical request under an authorization, a hold, a usage claim, an
 * acceptance and a settlement or release. 2.0.0 carried the world layer (the records registry and the ledger deployed,
 * attached, checked); 2.0.5 brings the cell's metering (docs/inference.md): a series the cell issues against its own
 * supply (the self-supply drill, or its own account with an upstream supplier), the owner's authorization of the
 * operator, and one hold, claim and settlement per model request of the runner. A wrapper (ERC-20 over one series) is
 * constructed per series by whoever wraps it, so it is not a world contract.
 *
 * Everything here is pure, or a read or an encoding against the world's two contracts: the identifiers (series, records,
 * authorizations, requests, claims, receipts) are computed exactly as the reference ledger computes them, and the
 * ERC's own vectors hold them to it (test/aito.test.ts).
 */
export const AITO = {
  records: "8506/AITORecords",
  ledger: "8506/AITOLedger",
} as const;

/** As published in assets/erc-8506/vectors/interfaces.json. */
export const AITO_INTERFACE_IDS = {
  IAITORecords: "0xf4fcb5c6",
  IAITOInstrument: "0x66712ec4",
  IAITOConsumption: "0x109be9a0",
  IAITOBinding: "0x56f6d175",
  IAITOWrapper20: "0xd18ceaa3",
  IAITOPeriodic: "0xfa30b184",
} as const;

/** The ledger's EIP-712 domain (name, version), for the consumer signatures the consumption profile takes. */
export const AITO_DOMAIN = { name: "AITO", version: "1" } as const;

/** Deduction weights are scaled by 1e6: 1e6 means one denomination unit per component unit. */
export const WEIGHT_SCALE = 1_000_000n;

export const RECORD_KIND = { unit: 0, grade: 1, source: 2, terms: 3, receipt: 4, method: 5, "method-application": 6, assessment: 7 } as const;
export type RecordKindName = keyof typeof RECORD_KIND;

export const ACCEPTANCE = { cosign: 0, optimistic: 1, "provider-metered": 2 } as const;
export type AcceptanceName = keyof typeof ACCEPTANCE;
export const ACCEPTANCE_NAMES: AcceptanceName[] = ["cosign", "optimistic", "provider-metered"];

/** The outcome classes of a request, in the ledger's order; each selects which components are charged. */
export const OUTCOMES = ["completed", "partial", "refused", "timed-out", "cancelled-by-consumer", "provider-error"] as const;
export type OutcomeName = (typeof OUTCOMES)[number];
export const OUTCOME: Record<OutcomeName, number> = { completed: 0, partial: 1, refused: 2, "timed-out": 3, "cancelled-by-consumer": 4, "provider-error": 5 };

export const REQUEST_STATES = ["None", "Held", "Claimed", "Disputed", "Settled", "Released"] as const;
export type RequestStateName = (typeof REQUEST_STATES)[number];

/** The usage components of the text inference the cell meters, in the order usage vectors are reported. */
export const COMPONENTS = ["input", "output"] as const;

// ------------------------------------------------------------------------------------------------ the on-chain structs

export interface SeriesExtension {
  id: string;
  critical: boolean;
  data: string;
}

/** `SeriesTerms` as the ledger takes it; the series id is `uint256(keccak256(abi.encode(terms)))`. */
export interface SeriesTerms {
  issuer: string;
  responsibleParty: string;
  unit: string;
  grade: string;
  source: string;
  termsHash: string;
  cap: bigint;
  validFrom: number;
  validUntil: number;
  transferable: boolean;
  scheduleMutable: boolean;
  roundUp: boolean;
  acceptanceRule: number;
  objectionWindow: number;
  resolutionWindow: number;
  maxHoldDuration: number;
  resolver: string;
  components: string[];
  weights: bigint[];
  outcomeMasks: bigint[];
  extensions: SeriesExtension[];
}

export interface Authorization {
  holder: string;
  consumer: string;
  seriesId: bigint;
  cap: bigint;
  validAfter: number;
  validUntil: number;
  scope: string;
  nonce: bigint;
}

export interface ConsumptionRequest {
  authorizationId: string;
  requestId: string;
  fulfiller: string;
  maxAmount: bigint;
  holdUntil: number;
  scope: string;
}

export interface RequestRecord {
  state: number;
  stateName: RequestStateName;
  outcome: number;
  holdUntil: number;
  claimedAt: number;
  disputedAt: number;
  seriesId: bigint;
  holder: string;
  consumer: string;
  fulfiller: string;
  authorizationId: string;
  held: bigint;
  computed: bigint;
  claimed: bigint;
  deducted: bigint;
  claimHash: string;
  evidenceRoot: string;
  receiptHash: string;
}

export const TERMS_TUPLE =
  "tuple(address issuer,address responsibleParty,bytes32 unit,bytes32 grade,bytes32 source,bytes32 termsHash,uint256 cap,uint64 validFrom,uint64 validUntil,bool transferable,bool scheduleMutable,bool roundUp,uint8 acceptanceRule,uint32 objectionWindow,uint32 resolutionWindow,uint32 maxHoldDuration,address resolver,bytes32[] components,uint256[] weights,uint256[] outcomeMasks,tuple(bytes32 id,bool critical,bytes data)[] extensions)";

/** The series id the ledger gives these terms. */
export function seriesIdOf(t: SeriesTerms): bigint {
  return BigInt(keccak256(abi.encode([TERMS_TUPLE], [termsArgs(t)])));
}

/** The terms as an ethers argument (addresses checksummed, numbers as bigints). */
export function termsArgs(t: SeriesTerms): Record<string, unknown> {
  return {
    issuer: getAddress(t.issuer),
    responsibleParty: getAddress(t.responsibleParty),
    unit: t.unit,
    grade: t.grade,
    source: t.source,
    termsHash: t.termsHash,
    cap: t.cap,
    validFrom: BigInt(t.validFrom),
    validUntil: BigInt(t.validUntil),
    transferable: t.transferable,
    scheduleMutable: t.scheduleMutable,
    roundUp: t.roundUp,
    acceptanceRule: t.acceptanceRule,
    objectionWindow: t.objectionWindow,
    resolutionWindow: t.resolutionWindow,
    maxHoldDuration: t.maxHoldDuration,
    resolver: getAddress(t.resolver),
    components: t.components,
    weights: t.weights,
    outcomeMasks: t.outcomeMasks,
    extensions: t.extensions.map((e) => ({ id: e.id, critical: e.critical, data: e.data })),
  };
}

/** The terms as the store keeps them (JSON: big numbers as strings). */
export interface SeriesTermsJson extends Omit<SeriesTerms, "cap" | "weights" | "outcomeMasks"> {
  cap: string;
  weights: string[];
  outcomeMasks: string[];
}

export function termsToJson(t: SeriesTerms): SeriesTermsJson {
  return { ...t, cap: t.cap.toString(), weights: t.weights.map(String), outcomeMasks: t.outcomeMasks.map(String) };
}

export function termsFromJson(t: SeriesTermsJson): SeriesTerms {
  return { ...t, cap: BigInt(t.cap), weights: t.weights.map((w) => BigInt(w)), outcomeMasks: t.outcomeMasks.map((m) => BigInt(m)) };
}

/** A component id (at most 31 characters of a-z, 0-9 and _) as the bytes32 the ledger keeps. */
export function componentWord(id: string): string {
  if (!/^[a-z0-9_]{1,31}$/.test(id)) throw new Error(`a component id is 1-31 characters of a-z, 0-9 and _: ${id}`);
  return encodeBytes32String(id);
}

export function componentName(word: string): string {
  try {
    return decodeBytes32String(word);
  } catch {
    return word;
  }
}

/** The deduction the series schedule gives (the ledger's `_charge`): charged components weighted, scaled, rounded as the series says. */
export function chargeOf(t: Pick<SeriesTerms, "weights" | "outcomeMasks" | "roundUp">, usage: readonly bigint[], outcome: number): bigint {
  if (usage.length !== t.weights.length) throw new Error(`usage has ${usage.length} component(s); the series has ${t.weights.length}`);
  const mask = t.outcomeMasks[outcome] ?? 0n;
  let scaled = 0n;
  usage.forEach((u, i) => {
    if ((mask >> BigInt(i)) & 1n) scaled += u * t.weights[i];
  });
  return t.roundUp ? (scaled + WEIGHT_SCALE - 1n) / WEIGHT_SCALE : scaled / WEIGHT_SCALE;
}

/** The claimed amount: the computed deduction, never above the hold. */
export function claimedOf(computed: bigint, held: bigint): bigint {
  return computed > held ? held : computed;
}

/** A decimal weight ("0.2", "1") as the ledger's 1e6-scaled integer. */
export function weightOf(text: string): bigint {
  if (!/^(0|[1-9][0-9]*)(\.[0-9]{1,6})?$/.test(text)) throw new Error(`a weight is a non-negative decimal with at most six decimals: ${text}`);
  const [whole, fraction = ""] = text.split(".");
  return BigInt(whole) * WEIGHT_SCALE + BigInt(fraction.padEnd(6, "0"));
}

export function weightText(w: bigint): string {
  const whole = w / WEIGHT_SCALE;
  const fraction = String(w % WEIGHT_SCALE).padStart(6, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : String(whole);
}

// ------------------------------------------------------------------------------------------------ EIP-712 and the request identifiers

export const AITO_TYPES = {
  Authorization: [
    { name: "holder", type: "address" },
    { name: "consumer", type: "address" },
    { name: "seriesId", type: "uint256" },
    { name: "cap", type: "uint256" },
    { name: "validAfter", type: "uint64" },
    { name: "validUntil", type: "uint64" },
    { name: "scope", type: "bytes32" },
    { name: "nonce", type: "uint256" },
  ],
  ConsumptionRequest: [
    { name: "authorizationId", type: "bytes32" },
    { name: "requestId", type: "bytes32" },
    { name: "fulfiller", type: "address" },
    { name: "maxAmount", type: "uint256" },
    { name: "holdUntil", type: "uint64" },
    { name: "scope", type: "bytes32" },
  ],
  UsageAcceptance: [
    { name: "requestKey", type: "bytes32" },
    { name: "claimHash", type: "bytes32" },
    { name: "amount", type: "uint256" },
  ],
} as const;

export function aitoDomain(chainId: number | bigint, ledger: string): TypedDataDomain {
  return { name: AITO_DOMAIN.name, version: AITO_DOMAIN.version, chainId: BigInt(chainId), verifyingContract: getAddress(ledger) };
}

const typesOf = (name: keyof typeof AITO_TYPES) => ({ [name]: AITO_TYPES[name].map((f) => ({ name: f.name, type: f.type })) });

export function authorizationValue(a: Authorization): Record<string, unknown> {
  return { holder: getAddress(a.holder), consumer: getAddress(a.consumer), seriesId: a.seriesId, cap: a.cap, validAfter: BigInt(a.validAfter), validUntil: BigInt(a.validUntil), scope: a.scope, nonce: a.nonce };
}

export function requestValue(r: ConsumptionRequest): Record<string, unknown> {
  return { authorizationId: r.authorizationId, requestId: r.requestId, fulfiller: getAddress(r.fulfiller), maxAmount: r.maxAmount, holdUntil: BigInt(r.holdUntil), scope: r.scope };
}

/** The identifier of an authorization: its EIP-712 digest under the ledger's domain. */
export function authorizationIdOf(domain: TypedDataDomain, a: Authorization): string {
  return TypedDataEncoder.hash(domain, typesOf("Authorization"), authorizationValue(a));
}

/** The digest a consumer signs to ask for a hold. */
export function requestDigestOf(domain: TypedDataDomain, r: ConsumptionRequest): string {
  return TypedDataEncoder.hash(domain, typesOf("ConsumptionRequest"), requestValue(r));
}

/** The digest a consumer signs to accept a claim. */
export function acceptanceDigestOf(domain: TypedDataDomain, requestKey: string, claimHash: string, amount: bigint): string {
  return TypedDataEncoder.hash(domain, typesOf("UsageAcceptance"), { requestKey, claimHash, amount });
}

export function typedData(domain: TypedDataDomain, name: keyof typeof AITO_TYPES, value: Record<string, unknown>): { domain: TypedDataDomain; types: Record<string, { name: string; type: string }[]>; value: Record<string, unknown> } {
  return { domain, types: typesOf(name), value };
}

/** The key one logical request has on a home ledger: `keccak256(abi.encode(consumer, requestId))`. */
export function requestKeyOf(consumer: string, requestId: string): string {
  return keccak256(abi.encode(["address", "bytes32"], [getAddress(consumer), requestId]));
}

/** `keccak256(abi.encode(requestKey, usage, outcome, evidenceRoot))`. */
export function claimHashOf(requestKey: string, usage: readonly bigint[], outcome: number, evidenceRoot: string): string {
  return keccak256(abi.encode(["bytes32", "uint256[]", "uint8", "bytes32"], [requestKey, usage, outcome, evidenceRoot]));
}

/** The receipt hash the ledger records on settlement. */
export function receiptHashOf(p: { chainId: number | bigint; ledger: string; requestKey: string; seriesId: bigint; holder: string; consumer: string; fulfiller: string; authorizationId: string; claimHash: string; deducted: bigint; released: bigint }): string {
  return keccak256(
    abi.encode(
      ["uint256", "address", "bytes32", "uint256", "address", "address", "address", "bytes32", "bytes32", "uint256", "uint256"],
      [BigInt(p.chainId), getAddress(p.ledger), p.requestKey, p.seriesId, getAddress(p.holder), getAddress(p.consumer), getAddress(p.fulfiller), p.authorizationId, p.claimHash, p.deducted, p.released],
    ),
  );
}

/**
 * A request id for one logical request of a cell: a function of the account, the tick that made the request and its
 * round, so a retry of the same request carries the same id (the ERC: retries and mirrors reuse it) and another request
 * never does.
 */
export function cellRequestIdOf(account: string, label: string): string {
  return keccakUtf8(`foga.aito.request:${getAddress(account).toLowerCase()}:${label}`);
}

// ------------------------------------------------------------------------------------------------ records

/** A record's identifier: keccak256 of the UTF-8 bytes of its canonical form (RFC 8785). */
export function recordIdOf(record: unknown): string {
  return keccakUtf8(jcs(record));
}

const iso = (seconds: number) => new Date(seconds * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");

/**
 * Where the cell's inference comes from, as its series states it: `self` — the cell's own node supplies it (the program's
 * deterministic runner, or a model on the cell's own host); `relay` — an upstream supplier serves it under the cell's own
 * account with that supplier, the node relays each request and the supplier's usage report. Either way the cell's account
 * issues the units to itself, owes the supply, holds the units and is the fulfiller of record (its operator places the holds
 * and the claims through it, inside its allow-list); the operator's key signs as the consumer, an off-chain signature of
 * an externally owned account (the account's own ERC-1271 is not involved); who confirms the usage and whose evidence it is
 * is said in the Grade and the Terms, and in every Receipt.
 */
export type SupplyMode = "self" | "relay";

export interface SeriesDesign {
  chainId: number;
  account: string;
  /** The fulfiller of record: the account itself (its operator acts through it). */
  fulfiller: string;
  provider: string;
  model: string;
  supply: SupplyMode;
  acceptance: AcceptanceName;
  objectionWindow: number;
  maxHoldDuration: number;
  validFrom: number;
  validUntil: number;
  cap: bigint;
  weights: { input: bigint; output: bigint };
  /** The program and its version: the execution object of a self-supplied series is the program's runner. */
  program: string;
  /**
   * A relayed series (2.1.1): the commitment to the model the cell reaches (its wire format, endpoint and name under the
   * cell's private salt). The records name no supplier and no model — which model a cell thinks with is its own — and
   * carry this commitment as the execution object's identity, which the cell can open to prove what it relayed.
   */
  identity?: string;
}

export interface SeriesRecords {
  unit: Record<string, unknown>;
  grade: Record<string, unknown>;
  source: Record<string, unknown>;
  terms: Record<string, unknown>;
  ids: { unit: string; grade: string; source: string; terms: string };
  /** The issuance basis the units are issued against (its id is keccak256 of its entry's canonical form). */
  basisRef: string;
}

/** The charging masks: bit 0 input, bit 1 output; one mask per outcome class. A relayed supplier bills a refusal's tokens as well. */
export function outcomeMasksOf(supply: SupplyMode): bigint[] {
  return supply === "relay" ? [3n, 3n, 3n, 0n, 3n, 0n] : [3n, 3n, 1n, 0n, 3n, 0n];
}

/**
 * The Unit, Grade, Source and Terms of a cell's series (ERC-8506 section 3), each a canonical record with its id. A
 * self-supplied series (the program's deterministic runner) is described by name; a relayed one names no supplier and
 * no model (2.1.1): the cell's own intelligence, reached at an endpoint it configured, identified by a commitment.
 */
export function seriesRecords(d: SeriesDesign): SeriesRecords {
  const account = accountRef(d.chainId, d.account);
  const fulfiller = accountRef(d.chainId, d.fulfiller);
  const self = d.supply === "self";
  const stub = d.provider === "stub";
  const unit = {
    aito: "1",
    kind: "unit",
    name: `Text inference tokens of ${self ? "the cell's own runner" : "the cell's own intelligence"}`,
    description: self ? "Tokens of the requests the FOGA runner makes to its model, as the model adapter counts them." : "Tokens of the requests the FOGA runner makes to the model the cell reaches at its endpoint, as the endpoint reports them in each response.",
    quantityKind: "inference-usage",
    modality: "text",
    basis: self ? "Tokens as counted per request by the counter named in counterRef." : "Tokens as the endpoint's usage report states them per request (input and output tokens).",
    denomination: "One denomination unit equals one unit of the component output; an input token is scheduled at the weight the series states.",
    components: [
      { id: "input", description: "Tokens read: the system prompt, the tool definitions and the conversation so far." },
      { id: "output", description: "Tokens generated." },
    ],
    relations: [{ a: "input", b: "output", relation: "additive" }],
    boundary: { scope: "request", counted: ["system-prompt", "tool-definitions", "tool-results"], notCounted: ["provider-retries"] },
    precision: "1",
    rounding: "up",
    counterRef: self ? { name: stub ? "foga-stub counter (counts nothing: the stub runs no model)" : `${d.provider} adapter counter`, version: "1" } : { name: "the endpoint's usage report", version: "1" },
  };
  const unitId = recordIdOf(unit);
  const acceptanceText = d.acceptance === "cosign" ? "the consumer's signature over the claim" : d.acceptance === "optimistic" ? `the consumer's signature, or no objection within ${d.objectionWindow} seconds` : "the claim as made, bounded by the hold";
  const grade = {
    aito: "1",
    kind: "grade",
    name: self ? `${stub ? "The FOGA deterministic runner" : `${d.provider} ${d.model}`} run by the cell itself` : "The cell's own intelligence, relayed by its node",
    description: self
      ? stub
        ? "A drill of the metering: the deterministic runner runs no model, so every request is metered at zero usage. Every proposition is self-attested."
        : "Every proposition is self-attested. Nothing is promised beyond the execution object."
      : "The model is reached at an endpoint the cell configured; which model it is stays the cell's own, committed to by the execution object's identity. The cell relays each request and the endpoint's usage report. Nothing is promised beyond the execution object.",
    unit: unitId,
    ordering: "none",
    executionObject: self
      ? { kind: "fixed-model", identity: { model: d.model, provider: d.provider, program: d.program }, config: { sampling: "the adapter's", systemPromptPolicy: "the FOGA runner's", tools: "the cell's capability catalog" } }
      : { kind: "service-version", identity: { commitment: d.identity ?? "undisclosed", scheme: "keccak256 of the canonical {kind: foga.model-identity/1, protocol, endpoint, model, salt}; the salt is the cell's own" }, config: { systemPromptPolicy: "the FOGA runner's", tools: "the cell's capability catalog", reasoningBudget: "undeclared" } },
    requirements: [],
    obligations: [],
    verificationPolicy: {
      origin: { evidence: "self-attested" },
      metering: self ? { evidence: "self-attested", acceptance: acceptanceText } : { evidence: "endpoint-reported, relayed by the fulfiller", acceptance: acceptanceText },
      execution: { evidence: "self-attested" },
      quality: { evidence: "self-attested" },
      deliverySettlement: { evidence: "onchain" },
    },
    attributes: { capability: "undeclared", efficiency: "undeclared", robustness: "undeclared", speciality: "undeclared", energy: "undeclared" },
  };
  const gradeId = recordIdOf(grade);
  const basis = {
    id: self ? "cell-own-supply" : "cell-account-at-its-model-endpoint",
    origin: self ? "own-capacity" : "upstream-service-account",
    description: self ? "The cell's own node; the cell's account is the fulfiller of record." : "The cell's own account at the endpoint it configured: whoever serves the endpoint serves and bills the cell's requests, the cell's account relays them as the fulfiller of record; the units are issued to the cell itself and consumed by it.",
    issuanceRight: "issuer",
    supplyObligation: "responsible-party",
    authorization: "not-applicable",
    quantityBound: d.cap.toString(),
    timeBound: { notBefore: iso(d.validFrom), notAfter: iso(d.validUntil) },
    doubleIssuanceControl: "This basis is cited by one series only; the series is not transferable and its issuer is its only holder.",
    backing: "none",
  };
  const source = {
    aito: "1",
    kind: "source",
    name: self ? "The cell's own supply" : "The cell's own account at its model endpoint",
    issuer: account,
    responsibleParty: account,
    fulfillers: [fulfiller],
    issuanceBases: [basis],
    ...(self ? {} : { upstream: { supplier: "undisclosed", model: "undisclosed", relation: "the cell's own account; no resale takes place" } }),
    capacity: { mode: "best-effort", total: d.cap.toString() },
    exclusivity: "undeclared",
    collateral: "none",
  };
  const sourceId = recordIdOf(source);
  const charging = (mask: bigint) => (mask === 3n ? "all components" : mask === 1n ? "input only" : mask === 2n ? "output only" : "nothing");
  const masks = outcomeMasksOf(d.supply);
  const terms = {
    aito: "1",
    kind: "terms",
    name: `Inference quota of the cell ${getAddress(d.account)}: ${self ? `${d.provider} ${d.model}` : "its own intelligence"}`,
    description: "Stock quota of text inference the cell issues to itself and consumes, one hold and one settlement per logical request of its runner; not transferable.",
    profile: "stock-quota",
    denomination: "One unit entitles its holder to the supply of one output token, or the scheduled equivalent, under the named Grade.",
    quantity: { form: "stock", cap: d.cap.toString() },
    time: { validFrom: iso(d.validFrom), validUntil: iso(d.validUntil), period: "none", reservation: "none" },
    transferRule: { transferable: false, restrictions: "the units serve the issuer's own consumption" },
    issuanceRule: { mechanisms: ["issuance against own supply"], issuer: "issuer" },
    consumptionRule: {
      authorizedBy: "holder",
      heldBy: "registered-fulfiller",
      maxHoldSeconds: String(d.maxHoldDuration),
      metering: { by: "fulfiller", source: self ? "the fulfiller's own count" : "the endpoint's usage report, relayed by the fulfiller", tolerance: "none" },
      acceptance: d.acceptance === "optimistic" ? { rule: "optimistic", objectionWindowSeconds: String(d.objectionWindow), resolver: "none", onObjection: "release" } : { rule: d.acceptance, resolver: "none" },
      executionTrigger: "The fulfiller starts execution after the hold is included in a block.",
      riskOfReorganization: "holder",
    },
    outcomeCharging: { completed: charging(masks[0]), partial: charging(masks[1]), refused: charging(masks[2]), timedOut: charging(masks[3]), cancelledByConsumer: charging(masks[4]), providerError: charging(masks[5]) },
    substitutionPolicy: { allowed: false },
    remedies: { onExpiry: "lapse", onSupplyFailure: "none: the issuer and the holder are the same account", disputes: "none beyond the acceptance rule" },
    extensions: [],
  };
  const termsId = recordIdOf(terms);
  return { unit, grade, source, terms, ids: { unit: unitId, grade: gradeId, source: sourceId, terms: termsId }, basisRef: recordIdOf(basis) };
}

/** The on-chain terms of a cell's series, from its design and its records. */
export function seriesTermsOf(d: SeriesDesign, r: SeriesRecords): SeriesTerms {
  return {
    issuer: getAddress(d.account),
    responsibleParty: getAddress(d.account),
    unit: r.ids.unit,
    grade: r.ids.grade,
    source: r.ids.source,
    termsHash: r.ids.terms,
    cap: d.cap,
    validFrom: d.validFrom,
    validUntil: d.validUntil,
    transferable: false,
    scheduleMutable: false,
    roundUp: true,
    acceptanceRule: ACCEPTANCE[d.acceptance],
    objectionWindow: d.acceptance === "optimistic" ? d.objectionWindow : 0,
    resolutionWindow: 0,
    maxHoldDuration: d.maxHoldDuration,
    resolver: "0x0000000000000000000000000000000000000000",
    components: COMPONENTS.map(componentWord),
    weights: [d.weights.input, d.weights.output],
    outcomeMasks: outcomeMasksOf(d.supply),
    extensions: [],
  };
}

/** What a cell's receipt says about one settled request: the four things the ERC keeps apart (claim, evidence, acceptance, effect). */
export interface ReceiptInput {
  chainId: number;
  ledger: string;
  requestId: string;
  requestKey: string;
  seriesId: bigint;
  holder: string;
  consumer: string;
  fulfiller: string;
  authorizationId: string;
  unit: string;
  usage: readonly bigint[];
  outcome: number;
  executionObject: unknown;
  claimHash: string;
  evidenceRoot: string;
  supply: SupplyMode;
  provider: string;
  /** null: the usage was not reported, the request was released and nothing deducted. */
  reported: boolean;
  acceptance: { rule: string; by: string; amount: bigint };
  effect: { deducted: bigint; released: bigint; receiptHash: string; transaction: string };
}

export function receiptRecord(p: ReceiptInput): Record<string, unknown> {
  const self = p.supply === "self";
  return {
    aito: "1",
    kind: "receipt",
    name: `Receipt of request ${p.requestId.slice(0, 10)}…`,
    request: { requestId: p.requestId, requestKey: p.requestKey, ledger: accountRef(p.chainId, p.ledger), seriesId: p.seriesId.toString(), holder: accountRef(p.chainId, p.holder), consumer: accountRef(p.chainId, p.consumer), fulfiller: accountRef(p.chainId, p.fulfiller), authorizationId: p.authorizationId, unit: p.unit },
    claim: { by: accountRef(p.chainId, p.fulfiller), usage: p.usage.map(String), outcome: OUTCOMES[p.outcome], executionObject: p.executionObject, claimHash: p.claimHash },
    evidence: [
      self
        ? { proposition: "metering", mechanism: p.provider === "stub" ? "the deterministic runner's own count (it runs no model and counts nothing)" : "the model adapter's own count, kept by the fulfiller", reliesOn: "the fulfiller's own count", doesNotShow: "that the declared model produced the output, or that no undisclosed computation took place", ref: p.evidenceRoot }
        : { proposition: "metering", mechanism: "the usage report in the model endpoint's response, relayed by the fulfiller", reliesOn: "the endpoint's report as the fulfiller received it", doesNotShow: "that the fulfiller relayed the report unaltered, beyond the evidence document it committed to; the endpoint's bill is its own", ref: p.evidenceRoot },
    ],
    acceptance: { rule: p.acceptance.rule, by: p.acceptance.by, amount: p.acceptance.amount.toString() },
    effect: { deducted: p.effect.deducted.toString(), released: p.effect.released.toString(), receiptHash: p.effect.receiptHash, transaction: p.effect.transaction },
  };
}

// ------------------------------------------------------------------------------------------------ the world's contracts

/** The world's AITO records registry and home ledger. */
export class Aito {
  constructor(readonly world: World) {}

  get available(): boolean {
    return this.world.has(AITO.records) && this.world.has(AITO.ledger);
  }

  records(runner?: ContractRunner): Contract {
    return this.world.contract(AITO.records, runner);
  }

  ledger(runner?: ContractRunner): Contract {
    return this.world.contract(AITO.ledger, runner);
  }

  get recordsAddress(): string {
    return this.world.address(AITO.records);
  }

  get ledgerAddress(): string {
    return this.world.address(AITO.ledger);
  }

  domain(): TypedDataDomain {
    return aitoDomain(this.world.chainId, this.ledgerAddress);
  }

  // --- encodings (the account's acts go through `execute`; the fulfiller's are its own transactions)

  encodeAnchor(id: string, kind: RecordKindName, uri: string, supersedes: string = ZeroHash): string {
    return this.records().interface.encodeFunctionData("anchor", [id, RECORD_KIND[kind], supersedes, uri]);
  }

  encodeCreateSeries(t: SeriesTerms, termsURI: string): string {
    return this.ledger().interface.encodeFunctionData("createSeries", [termsArgs(t), termsURI]);
  }

  encodeSetFulfiller(seriesId: bigint, fulfiller: string, allowed: boolean): string {
    return this.ledger().interface.encodeFunctionData("setFulfiller", [seriesId, getAddress(fulfiller), allowed]);
  }

  encodeIssue(seriesId: bigint, to: string, amount: bigint, basisRef: string): string {
    return this.ledger().interface.encodeFunctionData("issue", [seriesId, getAddress(to), amount, basisRef]);
  }

  encodeAuthorize(a: Authorization): string {
    return this.ledger().interface.encodeFunctionData("authorize", [authorizationValue(a)]);
  }

  encodeRevoke(a: Authorization): string {
    return this.ledger().interface.encodeFunctionData("revoke", [authorizationValue(a)]);
  }

  encodeHold(a: Authorization, holderSig: string, r: ConsumptionRequest, consumerSig: string): string {
    return this.ledger().interface.encodeFunctionData("hold", [authorizationValue(a), holderSig, requestValue(r), consumerSig]);
  }

  encodeClaimUsage(requestKey: string, usage: readonly bigint[], outcome: number, evidenceRoot: string): string {
    return this.ledger().interface.encodeFunctionData("claimUsage", [requestKey, [...usage], outcome, evidenceRoot]);
  }

  encodeAccept(requestKey: string, consumerSig: string): string {
    return this.ledger().interface.encodeFunctionData("accept", [requestKey, consumerSig]);
  }

  encodeFinalize(requestKey: string): string {
    return this.ledger().interface.encodeFunctionData("finalize", [requestKey]);
  }

  encodeRelease(requestKey: string): string {
    return this.ledger().interface.encodeFunctionData("release", [requestKey]);
  }

  // --- reads

  /** The terms of a series, or null when the ledger has none under that id. */
  async seriesOf(seriesId: bigint): Promise<SeriesTerms | null> {
    try {
      const t = await this.ledger().seriesOf(seriesId);
      return {
        issuer: getAddress(String(t.issuer)),
        responsibleParty: getAddress(String(t.responsibleParty)),
        unit: String(t.unit),
        grade: String(t.grade),
        source: String(t.source),
        termsHash: String(t.termsHash),
        cap: BigInt(t.cap),
        validFrom: Number(t.validFrom),
        validUntil: Number(t.validUntil),
        transferable: Boolean(t.transferable),
        scheduleMutable: Boolean(t.scheduleMutable),
        roundUp: Boolean(t.roundUp),
        acceptanceRule: Number(t.acceptanceRule),
        objectionWindow: Number(t.objectionWindow),
        resolutionWindow: Number(t.resolutionWindow),
        maxHoldDuration: Number(t.maxHoldDuration),
        resolver: getAddress(String(t.resolver)),
        components: [...t.components].map(String),
        weights: [...t.weights].map((w: bigint) => BigInt(w)),
        outcomeMasks: [...t.outcomeMasks].map((m: bigint) => BigInt(m)),
        extensions: [...t.extensions].map((e: { id: string; critical: boolean; data: string }) => ({ id: String(e.id), critical: Boolean(e.critical), data: String(e.data) })),
      };
    } catch {
      return null;
    }
  }

  async responsibilityAccepted(seriesId: bigint): Promise<boolean> {
    return Boolean(await this.ledger().responsibilityAccepted(seriesId));
  }

  async isFulfiller(seriesId: bigint, account: string): Promise<boolean> {
    return Boolean(await this.ledger().isFulfiller(seriesId, getAddress(account)));
  }

  async issuedOf(seriesId: bigint): Promise<bigint> {
    return BigInt(await this.ledger().issuedOf(seriesId));
  }

  async consumedOf(seriesId: bigint): Promise<bigint> {
    return BigInt(await this.ledger().consumedOf(seriesId));
  }

  async availableOf(seriesId: bigint, holder: string): Promise<bigint> {
    return BigInt(await this.ledger().availableOf(seriesId, getAddress(holder)));
  }

  async consumableOf(seriesId: bigint, holder: string): Promise<bigint> {
    return BigInt(await this.ledger().consumableOf(seriesId, getAddress(holder)));
  }

  async heldBy(seriesId: bigint, holder: string): Promise<bigint> {
    return BigInt(await this.ledger().heldBy(seriesId, getAddress(holder)));
  }

  async usedOf(authorizationId: string): Promise<bigint> {
    return BigInt(await this.ledger().usedOf(authorizationId));
  }

  async isRevoked(authorizationId: string): Promise<boolean> {
    return Boolean(await this.ledger().isRevoked(authorizationId));
  }

  async isReceipt(hash: string): Promise<boolean> {
    return Boolean(await this.ledger().isReceipt(hash));
  }

  async quoteCharge(seriesId: bigint, usage: readonly bigint[], outcome: number): Promise<bigint> {
    return BigInt(await this.ledger().quoteCharge(seriesId, [...usage], outcome));
  }

  async requestOf(requestKey: string): Promise<RequestRecord> {
    const q = await this.ledger().requestOf(requestKey);
    const state = Number(q.state);
    return {
      state,
      stateName: REQUEST_STATES[state] ?? "None",
      outcome: Number(q.outcome),
      holdUntil: Number(q.holdUntil),
      claimedAt: Number(q.claimedAt),
      disputedAt: Number(q.disputedAt),
      seriesId: BigInt(q.seriesId),
      holder: getAddress(String(q.holder)),
      consumer: getAddress(String(q.consumer)),
      fulfiller: getAddress(String(q.fulfiller)),
      authorizationId: String(q.authorizationId),
      held: BigInt(q.held),
      computed: BigInt(q.computed),
      claimed: BigInt(q.claimed),
      deducted: BigInt(q.deducted),
      claimHash: String(q.claimHash),
      evidenceRoot: String(q.evidenceRoot),
      receiptHash: String(q.receiptHash),
    };
  }

  /** The record a publisher anchored under an id: `anchoredAt` 0 when there is none. */
  async recordOf(publisher: string, id: string): Promise<{ kind: number; anchoredAt: number; supersedes: string; uri: string }> {
    const r = await this.records().recordOf(getAddress(publisher), id);
    return { kind: Number(r[0]), anchoredAt: Number(r[1]), supersedes: String(r[2]), uri: String(r[3]) };
  }

  // --- events

  seriesIdFromReceipt(receipt: TransactionReceipt): bigint {
    return BigInt(eventArgs(this.ledger().interface, receipt, "SeriesCreated", this.ledgerAddress).seriesId);
  }

  authorizationIdFromReceipt(receipt: TransactionReceipt): string {
    return String(eventArgs(this.ledger().interface, receipt, "Authorized", this.ledgerAddress).authorizationId);
  }

  /** The usage vector the ledger published with a claim (UsageClaimed), as anyone reads it before anything is deducted. */
  claimFromReceipt(receipt: TransactionReceipt): { requestKey: string; outcome: number; usage: bigint[]; computed: bigint; claimed: bigint; claimHash: string; evidenceRoot: string } {
    const a = eventArgs(this.ledger().interface, receipt, "UsageClaimed", this.ledgerAddress);
    return { requestKey: String(a.requestKey), outcome: Number(a.outcome), usage: [...a.usage].map((u: bigint) => BigInt(u)), computed: BigInt(a.computed), claimed: BigInt(a.claimed), claimHash: String(a.claimHash), evidenceRoot: String(a.evidenceRoot) };
  }

  /** The settlement in a receipt (Settled), or null when the transaction settled nothing. */
  settlementFromReceipt(receipt: TransactionReceipt): { requestKey: string; seriesId: bigint; holder: string; deducted: bigint; released: bigint; receiptHash: string } | null {
    try {
      const a = eventArgs(this.ledger().interface, receipt, "Settled", this.ledgerAddress);
      return { requestKey: String(a.requestKey), seriesId: BigInt(a.seriesId), holder: getAddress(String(a.holder)), deducted: BigInt(a.deducted), released: BigInt(a.released), receiptHash: String(a.receiptHash) };
    } catch {
      return null;
    }
  }
}
