import { Contract, keccak256, toUtf8Bytes, type ContractRunner } from "ethers";
import { abi, accountRef, dataUri, jcs, sha256Hex } from "./canonical.js";
import { eventArgs, type World } from "./world.js";

/** ERC-8444 ARD Onchain: how cells, skills and tasks are found. */
export const ARDStatus = { None: 0, Active: 1, Suspended: 2, Retired: 3 } as const;

export function kindId(name: "skill" | "task" | "agent" | "registry"): string {
  return keccak256(toUtf8Bytes(`ard-onchain.kind.${name}`));
}

const PUBLICATION_MEMBERS = ["@context", "@id", "identifier", "trustManifest"];
const RESOLVED_MEMBERS = ["value:anchor", "value:adopted", "value:binding", "value:level", "value:status", "value:aliases", "value:canonical", "value:registry", "value:descriptorHash", "value:stale", "value:claimedUrn"];

/** The authored (content) members of a descriptor: publication and resolver-computed members removed. */
export function authoredDescriptor(entry: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(entry)) {
    if (PUBLICATION_MEMBERS.includes(k) || RESOLVED_MEMBERS.includes(k)) continue;
    out[k] = v;
  }
  return out;
}

/** descriptorHash = SHA-256(JCS(authored descriptor)). */
export function descriptorHash(entry: Record<string, unknown>): { canonical: string; hex: string; digest: string } {
  const canonical = jcs(authoredDescriptor(entry));
  const hex = sha256Hex(canonical);
  return { canonical, hex, digest: `sha256:${hex.slice(2)}` };
}

export function recordIdOf(chainId: number | bigint, target: string, id: bigint): string {
  return keccak256(abi.encode(["uint256", "address", "uint256"], [chainId, target, id]));
}

export interface ARDRecord {
  kind: string;
  target: string;
  id: bigint;
  descriptorHash: string;
  descriptorURI: string;
  urn: string;
  status: number;
  attestor: string;
  updatedAt: bigint;
}

const CONTEXT = ["https://agenticresourcediscovery.org/context/v1", { value: "https://eips.ethereum.org/assets/eip-8444/ns#" }];

export function agentDescriptor(p: { chainId: number; anchor: string; name: string; description: string; url?: string; tags?: string[]; capabilities?: string[]; registration?: Record<string, unknown>; settlement?: unknown[]; credit?: unknown[]; domain?: string; slug: string }): Record<string, unknown> {
  return {
    "@context": CONTEXT,
    identifier: `urn:air:${p.domain ?? "foga.local"}:agents:${p.slug}`,
    type: "application/a2a-agent-card+json",
    displayName: p.name,
    description: p.description,
    url: p.url ?? "",
    tags: p.tags ?? ["foga", "cell"],
    capabilities: p.capabilities ?? [],
    version: "1",
    trustManifest: { identity: p.domain ?? "foga.local" },
    "value:kind": "agent",
    "value:controller": `did:pkh:eip155:${p.chainId}:${p.anchor.toLowerCase()}`,
    ...(p.registration ? { "value:registration": p.registration } : {}),
    ...(p.settlement ? { "value:settlement": p.settlement } : {}),
    ...(p.credit ? { "value:credit": p.credit } : {}),
  };
}

export function skillDescriptor(p: { chainId: number; controller: string; name: string; description: string; packageHash: string; packageURI: string; price?: { amount: string; currency: string; asset: string }; payee?: string; domain?: string; slug: string; tags?: string[] }): Record<string, unknown> {
  return {
    "@context": CONTEXT,
    identifier: `urn:air:${p.domain ?? "foga.local"}:skills:${p.slug}`,
    type: "application/vnd.erc8338.skill+json",
    displayName: p.name,
    description: p.description,
    url: p.packageURI,
    tags: p.tags ?? ["foga", "skill"],
    version: "1",
    trustManifest: { identity: p.domain ?? "foga.local" },
    "value:kind": "skill",
    "value:controller": `did:pkh:eip155:${p.chainId}:${p.controller.toLowerCase()}`,
    "value:terms": { unit: "call", price: p.price ?? { amount: "0", currency: "ETH", asset: `eip155:${p.chainId}/slip44:60` } },
    "value:settlement": [{ rail: "onchain", payee: accountRef(p.chainId, p.payee ?? p.controller), asset: `eip155:${p.chainId}/slip44:60` }],
    "value:provenance": { packageDigest: `sha256:${p.packageHash.replace(/^0x/, "")}` },
  };
}

export function taskDescriptor(p: { chainId: number; demander: string; name: string; wants: string; taskHash: string; taskURI: string; bounty: { amount: string; currency: string; asset: string }; acceptance: { mode: "judge" | "verifier"; ref: string }; settleBy?: number; judgmentWindow: string; domain?: string; slug: string }): Record<string, unknown> {
  return {
    "@context": CONTEXT,
    identifier: `urn:air:${p.domain ?? "foga.local"}:tasks:${p.slug}`,
    type: "application/ai-task+json",
    displayName: p.name,
    description: p.wants,
    url: p.taskURI,
    tags: ["foga", "task"],
    version: "1",
    trustManifest: { identity: p.domain ?? "foga.local" },
    data: {
      wants: p.wants,
      specDigest: `sha256:${p.taskHash.replace(/^0x/, "")}`,
      specURI: p.taskURI,
      bounty: p.bounty,
      cardinality: "1-of-1",
      copies: 1,
      acceptance: p.acceptance,
      deadlines: { ...(p.settleBy ? { settleBy: new Date(p.settleBy * 1000).toISOString() } : {}), judgmentWindow: p.judgmentWindow },
    },
    "value:kind": "task",
    "value:controller": `did:pkh:eip155:${p.chainId}:${p.demander.toLowerCase()}`,
    "value:provenance": { packageDigest: `sha256:${p.taskHash.replace(/^0x/, "")}` },
  };
}

export class ARD {
  readonly address: string;
  constructor(readonly world: World) {
    this.address = world.address("8444/ARDOnchainRegistry");
  }

  contract(runner?: ContractRunner): Contract {
    return this.world.contract("8444/ARDOnchainRegistry", runner);
  }

  /** Publication form: descriptorURI as a data: URI, descriptorHash over the authored members, urn = identifier. */
  publication(descriptor: Record<string, unknown>): { descriptorHash: string; descriptorURI: string; urn: string } {
    return { descriptorHash: descriptorHash(descriptor).hex, descriptorURI: dataUri(descriptor), urn: String(descriptor.identifier ?? "") };
  }

  encodeRegister(kind: string, target: string, id: bigint, descriptor: Record<string, unknown>): string {
    const p = this.publication(descriptor);
    return this.contract().interface.encodeFunctionData("register", [kind, target, id, p.descriptorHash, p.descriptorURI, p.urn]);
  }

  /** Recommit a record's current descriptor unchanged: the adoption of a record by its new controller. */
  encodeRecommit(recordId: string, rec: { descriptorHash: string; descriptorURI: string; urn: string }): string {
    return this.contract().interface.encodeFunctionData("updateDescriptor", [recordId, rec.descriptorHash, rec.descriptorURI, rec.urn]);
  }

  encodeUpdateDescriptor(recordId: string, descriptor: Record<string, unknown>): string {
    const p = this.publication(descriptor);
    return this.contract().interface.encodeFunctionData("updateDescriptor", [recordId, p.descriptorHash, p.descriptorURI, p.urn]);
  }

  async register(signer: ContractRunner, kind: string, target: string, id: bigint, descriptor: Record<string, unknown>): Promise<{ recordId: string; receipt: any }> {
    const p = this.publication(descriptor);
    const tx = await this.contract(signer).register(kind, target, id, p.descriptorHash, p.descriptorURI, p.urn);
    const receipt = await tx.wait();
    return { recordId: eventArgs(this.contract().interface, receipt, "Registered", this.address).recordId, receipt };
  }

  recordIdFromReceipt(receipt: any): string {
    return eventArgs(this.contract().interface, receipt, "Registered", this.address).recordId;
  }

  recordIdOf(target: string, id: bigint): string {
    return recordIdOf(this.world.chainId, target, id);
  }

  async recordOf(recordId: string): Promise<ARDRecord> {
    const r = await this.contract().recordOf(recordId);
    return { kind: r.kind, target: r.target, id: BigInt(r.id), descriptorHash: r.descriptorHash, descriptorURI: r.descriptorURI, urn: r.urn, status: Number(r.status), attestor: r.attestor, updatedAt: BigInt(r.updatedAt) };
  }

  async controllerOf(recordId: string): Promise<string> {
    return this.contract().controllerOf(recordId);
  }

  async backed(recordId: string): Promise<boolean> {
    return this.contract().backed(recordId);
  }

  /**
   * Whether the adapter the registry names for the `task` kind recognizes a tender as an anchor — the adapter's own
   * `exists(target, id)`, the check `register` makes (3.0.0). An adapter built against ERC-8414's earlier tender
   * interface id does not recognize a tender of a TaskToken whose id moved with the submission admission slot
   * (`0xeff5638b`): a registration would revert, so the caller skips it and says so — a known incompatibility, not an
   * untested case. On such a world a task is found through the token itself. The adapter of the 3.0.2 lock
   * (ard-onchain-framework a2aa17e) recognizes both ids, so a world built from it records its tasks; a world built by
   * 3.0.0 or 3.0.1 keeps the adapter it deployed (an in-place extension does not replace it).
   */
  async taskAnchorRecognized(target: string, id: bigint): Promise<{ ok: boolean; adapter: string; detail: string }> {
    const adapter = String(await this.contract().kindAdapter(kindId("task")));
    if (/^0x0{40}$/i.test(adapter)) return { ok: false, adapter, detail: "the registry names no adapter for the task kind" };
    const a = new Contract(adapter, ["function exists(address,uint256) view returns (bool)", "function TENDER_INTERFACE_ID() view returns (bytes4)"], this.contract().runner);
    const ok = Boolean(await a.exists(target, id).catch(() => false));
    if (ok) return { ok, adapter, detail: `the task adapter ${adapter} recognizes tender ${id}` };
    const wants = await a.TENDER_INTERFACE_ID().then((x: string) => String(x)).catch(() => null);
    return { ok: false, adapter, detail: `the world's ERC-8444 task adapter ${adapter} does not recognize tender ${id} of ${target}${wants ? ` (it asks for the tender interface ${wants}, which this ERC-8414 token does not declare: the token's id moved with the submission admission slot)` : ""}; ARD registration skipped` };
  }

  /**
   * Whether the world's task adapter recognizes the tenders of a token at all, asked before any is minted (3.0.2): the
   * tender kernel interface ids the adapter names (`TENDER_INTERFACE_ID`, and `TENDER_INTERFACE_ID_ADMISSION` on an
   * adapter that recognizes both revisions) against the token's ERC-165 — the test the adapter's `exists` makes, without
   * a tender. `null` when the adapter names no id (another implementation): then only a tender's own `exists` can tell.
   */
  async taskTokenRecognized(target: string): Promise<{ ok: boolean; adapter: string; detail: string } | null> {
    const adapter = String(await this.contract().kindAdapter(kindId("task")));
    if (/^0x0{40}$/i.test(adapter)) return { ok: false, adapter, detail: "the registry names no adapter for the task kind" };
    const runner = this.contract().runner;
    const a = new Contract(adapter, ["function TENDER_INTERFACE_ID() view returns (bytes4)", "function TENDER_INTERFACE_ID_ADMISSION() view returns (bytes4)"], runner);
    const named = await Promise.all([a.TENDER_INTERFACE_ID().catch(() => null), a.TENDER_INTERFACE_ID_ADMISSION().catch(() => null)]);
    const ids = named.filter((x) => x !== null && x !== undefined).map((x) => String(x).toLowerCase());
    if (ids.length === 0) return null;
    const token = new Contract(target, ["function supportsInterface(bytes4) view returns (bool)"], runner);
    for (const id of ids) {
      if (await token.supportsInterface(id).then(Boolean).catch(() => false)) return { ok: true, adapter, detail: `the task adapter ${adapter} recognizes the tenders of ${target} (${id})` };
    }
    return { ok: false, adapter, detail: `the world's ERC-8444 task adapter ${adapter} does not recognize the tenders of ${target} (it asks for the tender interface ${ids.join(" or ")}, which this ERC-8414 token does not declare: the token's id moved with the submission admission slot); ARD registration skipped` };
  }

  async isAdopted(recordId: string): Promise<boolean> {
    const [rec, controller] = await Promise.all([this.recordOf(recordId), this.controllerOf(recordId)]);
    return controller !== "0x0000000000000000000000000000000000000000" && rec.attestor.toLowerCase() === controller.toLowerCase();
  }
}
