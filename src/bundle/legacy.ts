import { dirname, join } from "node:path";
import { exists, readJson } from "../util/fs.js";
import type { Bundle, BundleContract, InterfaceIdRecord } from "./types.js";

/**
 * Two revisions in one program (2.1.3). A world keeps the contracts it was deployed or attached with while the lock
 * moves on: the E06 worlds were attached in November to upstream deployments that newer revisions have since changed
 * (a twelfth field on the ERC-8490 head, ERC-8523 window limits, ERC-8489 event shapes), and they keep running
 * without a migration. Each world contract entry carries the `lock` of the generation it was written under (the
 * bundle's `lockedAt`); an entry without one predates 2.1.3 and belongs to the oldest generation in
 * artifacts/legacy.json. A legacy generation holds, for every contract that changed after it, the artifact it had
 * then, minus the bytecode (scripts/legacy-artifacts.mjs). FOGA reads an entry with the artifact of the first
 * generation, from the entry's own onwards, that carries its bundle key, and with the bundle's when none does.
 */

/** A contract as an earlier lock generation built it: everything but the code, which FOGA reads against and never deploys. */
export type LegacyContract = Omit<BundleContract, "bytecode" | "deployedBytecode">;

export interface LegacyGeneration {
  /** `lockedAt` of the vendor/LOCK.json this generation was built from. */
  lock: string;
  /** The FOGA release that shipped it. */
  foga: string;
  bundleHash: string;
  /** Hash of the next generation's bundle, the one this generation's changes were measured against. */
  nextBundleHash: string;
  /** Upstream commits of the repositories whose contracts are carried. */
  commits: Record<string, string>;
  /** Why each carried contract is carried (the fields that differ in the next generation, or `removed`). */
  changed: Record<string, string[]>;
  /** Bundle keys the next generation added: they did not exist under this one. */
  added: string[];
  /** This generation's interface id records that differ in the next one. */
  interfaceIds: Record<string, Record<string, InterfaceIdRecord>>;
  contracts: Record<string, LegacyContract>;
}

export interface LegacyArtifacts {
  schema: "foga.bundle-legacy/1";
  note: string;
  /** Oldest first. */
  generations: LegacyGeneration[];
}

export type ArtifactOf = BundleContract | LegacyContract;

/** artifacts/legacy.json beside a bundle file, when there is one. */
export function loadLegacy(bundlePath: string): LegacyArtifacts | undefined {
  const p = join(dirname(bundlePath), "legacy.json");
  if (!exists(p)) return undefined;
  const legacy = readJson<LegacyArtifacts>(p);
  if (legacy.schema !== "foga.bundle-legacy/1") throw new Error(`unsupported legacy artifact schema ${String(legacy.schema)} in ${p}`);
  return legacy;
}

/**
 * The index of the generation an entry was written under: its lock's; the oldest for an entry without a lock; -1
 * (the bundle's own generation) for the bundle's lock, for a lock newer than every legacy generation, and when the
 * bundle carries no legacy artifacts at all.
 */
export function generationIndex(bundle: Bundle, lock: string | undefined): number {
  const gens = bundle.legacy?.generations ?? [];
  if (!gens.length) return -1;
  if (lock === undefined || lock === null || lock === "") return 0;
  if (bundle.lockedAt && lock >= bundle.lockedAt) return -1;
  const exact = gens.findIndex((g) => g.lock === lock);
  if (exact >= 0) return exact;
  // a lock between two generations (a world written by a build of an unreleased lock) reads as the next generation after it
  const next = gens.findIndex((g) => g.lock > lock);
  return next;
}

/** The generation (if any) an entry's artifact for `bundleKey` comes from. */
export function legacyGenerationOf(bundle: Bundle, bundleKey: string, lock: string | undefined): LegacyGeneration | undefined {
  const gens = bundle.legacy?.generations ?? [];
  const i = generationIndex(bundle, lock);
  if (i < 0) return undefined;
  for (let j = i; j < gens.length; j++) {
    // a key added after the entry's generation did not exist when it was written: whoever wrote it used the bundle's
    if (gens[j].added.includes(bundleKey)) return undefined;
    if (gens[j].contracts[bundleKey]) return gens[j];
  }
  return undefined;
}

/** The artifact a contract entry is read with: its generation's when the contract changed since, the bundle's otherwise. */
export function artifactAt(bundle: Bundle, bundleKey: string, lock: string | undefined): ArtifactOf | undefined {
  const g = legacyGenerationOf(bundle, bundleKey, lock);
  return g ? g.contracts[bundleKey] : bundle.contracts[bundleKey];
}

/** The interfaces (with ids) a repository had under an entry's generation, for the doctor's ERC-165 probes. */
export function interfacesAt(bundle: Bundle, repo: string, lock: string | undefined): ArtifactOf[] {
  const gens = bundle.legacy?.generations ?? [];
  const i = generationIndex(bundle, lock);
  const out = new Map<string, ArtifactOf>();
  for (const c of Object.values(bundle.contracts)) {
    if (c.repo !== repo || c.kind !== "interface" || !c.interfaceId) continue;
    const a = i < 0 ? c : artifactAt(bundle, c.key, lock);
    if (a && !(i >= 0 && gens.slice(i).some((g) => g.added.includes(c.key)))) out.set(c.key, a);
  }
  if (i >= 0) {
    // interfaces the bundle no longer has
    for (let j = gens.length - 1; j >= i; j--) {
      for (const [key, c] of Object.entries(gens[j].contracts)) {
        if (c.repo === repo && c.kind === "interface" && c.interfaceId && !bundle.contracts[key]) out.set(key, c);
      }
    }
  }
  return [...out.values()];
}

/** An interface's id record under an entry's generation. */
export function interfaceRecordAt(bundle: Bundle, repo: string, name: string, lock: string | undefined): InterfaceIdRecord | undefined {
  const gens = bundle.legacy?.generations ?? [];
  const i = generationIndex(bundle, lock);
  if (i >= 0) {
    for (let j = i; j < gens.length; j++) {
      const r = gens[j].interfaceIds[repo]?.[name];
      if (r) return r;
    }
  }
  return bundle.interfaceIds[repo]?.[name];
}

/** The legacy generation whose bundle a world file names (`bundleHash`), if any. */
export function generationOfBundleHash(bundle: Bundle, hash: string | null | undefined): LegacyGeneration | undefined {
  if (!hash) return undefined;
  return bundle.legacy?.generations.find((g) => g.bundleHash === hash);
}

/**
 * The ERC-165 id an interface had under an entry's generation, by its current id: an interface whose functions changed
 * has another id in an earlier generation (IAgentMeditation 0xe5b77145 now, 0x9c81b550 under the 2026-11-30 lock). An id
 * no interface of the repository has now is returned as it is.
 */
export function interfaceIdAt(bundle: Bundle, repo: string, currentId: string, lock: string | undefined): string {
  const cur = Object.values(bundle.contracts).find((c) => c.repo === repo && c.kind === "interface" && c.interfaceId === currentId);
  if (!cur) return currentId;
  return artifactAt(bundle, cur.key, lock)?.interfaceId ?? currentId;
}
