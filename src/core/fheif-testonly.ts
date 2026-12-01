import { readFileSync } from "node:fs";
import { join } from "node:path";
import { repoRoot } from "../util/fs.js";
import { keccakJcs } from "./canonical.js";
import { EVAL, TEST_ONLY_BANNER, profileIdOf } from "./fheif.js";

/**
 * TEST ONLY. NOT CONFIDENTIAL.
 *
 * FOGA's backend of the ERC-8525 test-only evaluation class: the programs of the ERC's matching case (the lower of two
 * quotes, the cap check, four views) run on plain bits, exactly as the reference backend's test-only stand-in runs them
 * (assets/erc-8525/backend/fheif/testonly.py at the locked commit). Its objects are plain values under the banner
 * `FHEIF-TEST-ONLY-NOT-CONFIDENTIAL`; it protects nothing and proves nothing about confidentiality, and the profile it is
 * registered under says so on the ledger. It exists so that a cell can exercise every flow of the framework — an
 * admitted operation, its result, a re-execution, a disclosure checked again at release — with nothing to install.
 * A homomorphic backend is an external executor, like the zk prover material (docs/confidential.md).
 */

/** The ERC's test-only profile document (scenarios/fheif/profile-test-only.json), used as it is. */
export function testOnlyProfile(): Record<string, unknown> {
  return JSON.parse(readFileSync(join(repoRoot(), "scenarios", "fheif", "profile-test-only.json"), "utf8"));
}

export function testOnlyProfileId(): { descriptorHash: string; profileId: string } {
  const descriptorHash = keccakJcs(testOnlyProfile());
  return { descriptorHash, profileId: profileIdOf(descriptorHash, EVAL["test-only"]) };
}

export const PROGRAM_NAMES = ["best-quote", "cap-check", "view-client", "view-supplier-a", "view-supplier-b", "view-public"] as const;
export type ProgramName = (typeof PROGRAM_NAMES)[number];
export const VIEW_NAMES = ["client", "supplier-a", "supplier-b", "public", "audit"] as const;
export type ViewOutputName = (typeof VIEW_NAMES)[number];

/** A program document of the matching case (scenarios/fheif/programs/<name>.json). */
export function programDocument(name: ProgramName): Record<string, unknown> {
  return JSON.parse(readFileSync(join(repoRoot(), "scenarios", "fheif", "programs", `${name}.json`), "utf8"));
}

/** A view output document of the matching case (scenarios/fheif/views/<name>.json). */
export function viewOutputDocument(name: ViewOutputName): Record<string, unknown> {
  return JSON.parse(readFileSync(join(repoRoot(), "scenarios", "fheif", "views", `${name}.json`), "utf8"));
}

export const programHashOf = (name: ProgramName): string => keccakJcs(programDocument(name));
export const viewOutputHashOf = (name: ViewOutputName): string => keccakJcs(viewOutputDocument(name));

/** The program a hash names, among those this backend runs; null for one it does not know (refused as unsupported). */
export function programByHash(hash: string): ProgramName | null {
  return PROGRAM_NAMES.find((n) => programHashOf(n).toLowerCase() === hash.toLowerCase()) ?? null;
}

// ------------------------------------------------------------------------------------------------ the gates on plain bits

type Bit = number;

class PlainGates {
  multiplications = 0;
  xor(a: Bit, b: Bit): Bit {
    return a ^ b;
  }
  negate(a: Bit): Bit {
    return a ^ 1;
  }
  conj(a: Bit, b: Bit): Bit {
    this.multiplications++;
    return a & b;
  }
  pack(bits: Bit[]): Bit[] {
    return [...bits];
  }
}

/** 1 when the number a is strictly below the number b (bits least significant first). */
function lessThan(g: PlainGates, a: Bit[], b: Bit[]): Bit {
  const n = a.length;
  const equal = a.map((_, i) => g.negate(g.xor(a[i], b[i])));
  const below = a.map((_, i) => g.conj(g.negate(a[i]), b[i]));
  let suffix = [...equal];
  for (let distance = 1; distance < n; distance *= 2) suffix = suffix.map((s, i) => (i + distance < n ? g.conj(s, suffix[i + distance]) : s));
  let result = below[n - 1];
  for (let i = 0; i < n - 1; i++) result = g.xor(result, g.conj(below[i], suffix[i + 1]));
  return result;
}

const PROGRAMS: Record<ProgramName, { arity: number; run: (g: PlainGates, inputs: Bit[][]) => Bit[] }> = {
  // state 1: [aIsLower, lower quote bits]; a wins only when strictly lower, a tie goes to b
  "best-quote": { arity: 2, run: (g, [a, b]) => {
    const aIsLower = lessThan(g, a, b);
    return [aIsLower, ...a.map((_, i) => g.xor(b[i], g.conj(aIsLower, g.xor(a[i], b[i]))))];
  } },
  // state 2: [deal, aIsLower, lower quote bits]; a deal when the lower quote does not exceed the cap
  "cap-check": { arity: 2, run: (g, [state, cap]) => {
    const [aIsLower, ...lower] = state;
    return [g.negate(lessThan(g, cap, lower)), aIsLower, ...lower];
  } },
  // [deal, deal and a won, price bits if deal]: nothing about the losing quote
  "view-client": { arity: 1, run: (g, [state]) => {
    const [deal, aIsLower, ...lower] = state;
    return g.pack([deal, g.conj(deal, aIsLower), ...lower.map((bit) => g.conj(deal, bit))]);
  } },
  "view-supplier-a": { arity: 1, run: (g, [state]) => g.pack([g.conj(state[0], state[1])]) },
  "view-supplier-b": { arity: 1, run: (g, [state]) => g.pack([g.xor(state[0], g.conj(state[0], state[1]))]) },
  "view-public": { arity: 1, run: (g, [state]) => g.pack([state[0]]) },
};

// ------------------------------------------------------------------------------------------------ objects

/** An object of the test-only profile: plain bits of one key epoch, under the banner. */
export interface TestOnlyObject {
  warning: typeof TEST_ONLY_BANNER;
  values: { epoch: number; bits: Bit[] };
}

export function isTestOnlyObject(doc: unknown): doc is TestOnlyObject {
  const d = doc as TestOnlyObject;
  return Boolean(d && d.warning === TEST_ONLY_BANNER && d.values && Number.isInteger(d.values.epoch) && Array.isArray(d.values.bits) && d.values.bits.every((b) => b === 0 || b === 1));
}

/** The commitment the ledger holds for an object: keccak256 of its canonical form (re-execution compares these bytes). */
export const objectCommitmentOf = (o: TestOnlyObject): string => keccakJcs(o);

/** "Encrypt" a value: its bits, least significant first, under the banner. Out of range is refused, as the profile says. */
export function testOnlyEncrypt(value: number, epoch: number, bits = 16): TestOnlyObject {
  if (!Number.isInteger(value) || value < 0 || value >= 2 ** bits) throw new Error(`value ${value} is outside the declared range of ${bits} bits`);
  return { warning: TEST_ONLY_BANNER, values: { epoch, bits: Array.from({ length: bits }, (_, i) => (value >> i) & 1) } };
}

/** Run a program on input objects of one epoch: the output object, and how many conjunctions it took. */
export function testOnlyExecute(program: ProgramName, inputs: TestOnlyObject[], epoch: number): { output: TestOnlyObject; multiplications: number } {
  const p = PROGRAMS[program];
  if (inputs.length !== p.arity) throw new Error(`${program} takes ${p.arity} input object(s), not ${inputs.length}`);
  for (const i of inputs) {
    if (!isTestOnlyObject(i)) throw new Error("not an object of the test-only profile");
    if (i.values.epoch !== epoch) throw new Error("an input belongs to another key epoch");
  }
  const g = new PlainGates();
  const bits = p.run(g, inputs.map((i) => i.values.bits));
  return { output: { warning: TEST_ONLY_BANNER, values: { epoch, bits } }, multiplications: g.multiplications };
}

/** What a release of a test-only object makes available: its plain bits (nothing was protected, so nothing is decrypted). */
export function testOnlyRelease(o: TestOnlyObject): Bit[] {
  if (!isTestOnlyObject(o)) throw new Error("not an object of the test-only profile");
  return [...o.values.bits];
}

/** A number from bits, least significant first. */
export const bitsToNumber = (bits: Bit[]): number => bits.reduce((acc, b, i) => acc + (b ? 2 ** i : 0), 0);

/** The client view read back: whether a deal was made, whether supplier a won it, and the price (zero without a deal). */
export function readClientView(bits: Bit[]): { deal: boolean; aWon: boolean; price: number } {
  return { deal: bits[0] === 1, aWon: bits[1] === 1, price: bitsToNumber(bits.slice(2)) };
}

/** The relation the results are checked against: the same programs over plain integers. */
export function matchingReference(quoteA: number, quoteB: number, cap: number): { aIsLower: boolean; lower: number; deal: boolean } {
  const aIsLower = quoteA < quoteB;
  const lower = aIsLower ? quoteA : quoteB;
  return { aIsLower, lower, deal: lower <= cap };
}
