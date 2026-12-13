import { Interface, JsonRpcProvider } from "ethers";
import { artifactAt, interfacesAt } from "../bundle/legacy.js";
import type { Bundle } from "../bundle/types.js";
import { rpcLabel, withoutRpcs } from "../util/rpc.js";
import type { WorldFile } from "../world/types.js";
import { IMPLEMENTATION_SLOT, READOUTS, WIRING_CHECKS } from "./checks.js";

/**
 * A doctor run is split in two: a deterministic probe plan (every JSON-RPC request the doctor would make,
 * derived from the world file and the bundle alone) and its execution, which can happen live against an
 * RPC or be replayed from results collected elsewhere (a relay, a pinned-block archive, CI).
 */
export interface ProbeRequest {
  key: string;
  method: "eth_chainId" | "eth_blockNumber" | "eth_getCode" | "eth_call" | "eth_getStorageAt";
  params: unknown[];
  note?: string;
}

export interface ProbePlan {
  schema: "foga.probe/1";
  worldId: string;
  chainId: number;
  bundleHash: string;
  requests: ProbeRequest[];
}

export type ProbeOutcome = { result: string } | { error: string };

export interface ProbeResults {
  schema: "foga.probe-results/1";
  worldId: string;
  at: string;
  rpc: string;
  results: Record<string, ProbeOutcome>;
}

export function buildProbePlan(world: WorldFile, bundle: Bundle): ProbePlan {
  const requests: ProbeRequest[] = [
    { key: "chainId", method: "eth_chainId", params: [] },
    { key: "blockNumber", method: "eth_blockNumber", params: [] },
  ];
  // every artifact is the one the entry is read with: its lock generation's when the contract changed since (bundle/legacy.ts)
  const erc165 = new Interface(["function supportsInterface(bytes4) view returns (bool)"]);

  for (const [id, entry] of Object.entries(world.contracts)) {
    requests.push({ key: `code:${id}`, method: "eth_getCode", params: [entry.address, "latest"] });
    // 3.2.0: a proxy's implementation slot, and the code of the implementation the entry names
    if (entry.implementation) {
      requests.push({ key: `impl:${id}:slot`, method: "eth_getStorageAt", params: [entry.address, IMPLEMENTATION_SLOT, "latest"] });
      requests.push({ key: `impl:${id}:code`, method: "eth_getCode", params: [entry.implementation.address, "latest"] });
    }
    const art = entry.bundleKey ? artifactAt(bundle, entry.bundleKey, entry.lock) : undefined;
    if (!art && id === "identity8004") {
      // The official ERC-8004 Identity Registry is not built by FOGA; probe the ERC-721 surface it must expose.
      requests.push({ key: `iface:${id}:erc165`, method: "eth_call", params: [{ to: entry.address, data: erc165.encodeFunctionData("supportsInterface", ["0x01ffc9a7"]) }, "latest"] });
      requests.push({ key: `iface:${id}:ERC721`, method: "eth_call", params: [{ to: entry.address, data: erc165.encodeFunctionData("supportsInterface", ["0x80ac58cd"]) }, "latest"], note: "0x80ac58cd" });
      continue;
    }
    if (!art || !art.abi.some((f: any) => f.type === "function" && f.name === "supportsInterface")) continue;
    requests.push({ key: `iface:${id}:erc165`, method: "eth_call", params: [{ to: entry.address, data: erc165.encodeFunctionData("supportsInterface", ["0x01ffc9a7"]) }, "latest"] });
    for (const iface of interfacesAt(bundle, art.repo, entry.lock)) {
      requests.push({ key: `iface:${id}:${iface.name}`, method: "eth_call", params: [{ to: entry.address, data: erc165.encodeFunctionData("supportsInterface", [iface.interfaceId]) }, "latest"], note: iface.interfaceId! });
    }
  }

  // 3.2.0: whether the identity registry has isAuthorizedOrOwner (ERC-8458 applies to a world whose Reputation Registry
  // can refuse self-feedback): a bool, or ERC-721's ERC721NonexistentToken for an id no agent has, means it does
  if (world.contracts["identity8004"] && world.contracts["reputation8004"]) {
    const auth = new Interface(["function isAuthorizedOrOwner(address spender, uint256 agentId) view returns (bool)"]);
    requests.push({ key: "income:identity:isAuthorizedOrOwner", method: "eth_call", params: [{ to: world.contracts["identity8004"].address, data: auth.encodeFunctionData("isAuthorizedOrOwner", ["0x0000000000000000000000000000000000000001", 0]) }, "latest"] });
  }

  for (const check of WIRING_CHECKS) {
    const subject = world.contracts[check.subject];
    if (!subject) continue;
    const art = check.as ? bundle.contracts[check.as] : subject.bundleKey ? artifactAt(bundle, subject.bundleKey, subject.lock) : undefined;
    if (!art || !art.abi.some((f: any) => f.type === "function" && f.name === check.fn)) continue;
    const args = check.args ? check.args(world) : [];
    if (args === null) continue;
    const data = new Interface(art.abi).encodeFunctionData(check.fn, args);
    requests.push({ key: `wire:${check.subject}:${check.label ?? check.fn}`, method: "eth_call", params: [{ to: subject.address, data }, "latest"] });
  }
  for (const r of READOUTS) {
    const subject = world.contracts[r.subject];
    const art = r.as && subject ? bundle.contracts[r.as] : subject?.bundleKey ? artifactAt(bundle, subject.bundleKey, subject.lock) : undefined;
    if (!subject || !art || !art.abi.some((f: any) => f.type === "function" && f.name === r.fn)) continue;
    const data = new Interface(art.abi).encodeFunctionData(r.fn, []);
    requests.push({ key: `readout:${r.subject}:${r.fn}`, method: "eth_call", params: [{ to: subject.address, data }, "latest"] });
  }
  return { schema: "foga.probe/1", worldId: world.worldId, chainId: world.chainId, bundleHash: bundle.hash, requests };
}

export async function executeProbeLive(plan: ProbePlan, rpc: string, concurrency = 8): Promise<ProbeResults> {
  const provider = new JsonRpcProvider(rpc, undefined, { staticNetwork: true, cacheTimeout: -1, batchMaxCount: 1 });
  const results: Record<string, ProbeOutcome> = {};
  const queue = [...plan.requests];
  const worker = async () => {
    for (;;) {
      const req = queue.shift();
      if (!req) return;
      try {
        const result = await provider.send(req.method, req.params);
        results[req.key] = { result: typeof result === "string" ? result : JSON.stringify(result) };
      } catch (e: any) {
        // a revert keeps its data (3.2.0: a custom error is an answer — ERC721NonexistentToken says the function exists)
        const data = typeof e?.data === "string" && e.data.startsWith("0x") ? ` data=${e.data}` : typeof e?.info?.error?.data === "string" ? ` data=${e.info.error.data}` : "";
        results[req.key] = { error: withoutRpcs((e?.shortMessage ?? e?.message ?? String(e)) + data, rpc) };
      }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  // the endpoint by its scheme and host (2.1.4): results are kept beside a report and replayed elsewhere
  return { schema: "foga.probe-results/1", worldId: plan.worldId, at: new Date().toISOString(), rpc: rpcLabel(rpc), results };
}

/** Minimal browser/relay-side executor, emitted as text so a relay without this package can run the plan. */
export const RELAY_SCRIPT = `// Runs a FOGA probe plan against a JSON-RPC endpoint and prints the results JSON.
// usage (node 18+): node relay.mjs <rpc-url> <probe.json> > results.json
import { readFileSync } from "node:fs";
const [rpc, planPath] = process.argv.slice(2);
const plan = JSON.parse(readFileSync(planPath, "utf8"));
(async () => {
  const results = {};
  for (let i = 0; i < plan.requests.length; i += 20) {
    const batch = plan.requests.slice(i, i + 20);
    const body = batch.map((r, j) => ({ jsonrpc: "2.0", id: j, method: r.method, params: r.params }));
    const res = await fetch(rpc, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const arr = await res.json();
    for (const item of Array.isArray(arr) ? arr : [arr]) {
      const req = batch[item.id];
      results[req.key] = item.error ? { error: String(item.error.message || item.error) + (typeof item.error.data === "string" ? " data=" + item.error.data : "") } : { result: item.result };
    }
  }
  // the endpoint by its scheme and host: a hosted endpoint's key stays out of the results file
  const label = (() => { try { const u = new URL(rpc); return u.protocol + "//" + u.host + ((u.pathname && u.pathname !== "/") || u.search || u.hash || u.username || u.password ? "/…" : ""); } catch { return "(rpc)"; } })();
  process.stdout.write(JSON.stringify({ schema: "foga.probe-results/1", worldId: plan.worldId, at: new Date().toISOString(), rpc: label, results }, null, 2));
})();
`;
