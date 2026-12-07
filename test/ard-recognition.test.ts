import assert from "node:assert/strict";
import { test } from "node:test";
import { Contract, Interface } from "ethers";
import { ARD } from "../src/core/ard.js";

/**
 * Whether a world's ERC-8444 task adapter recognizes a tender (ARD.taskAnchorRecognized), asked the way `register`
 * asks it: the adapter's own `exists(target, id)`. The adapter of this lock (ard-onchain-framework a2aa17e, 3.0.2)
 * recognizes both tender kernel interface ids, so a world built from it records its tasks; a world built by 3.0.0 or
 * 3.0.1 keeps the adapter that knows only the earlier id, and there the registration is skipped and said to be a known
 * incompatibility (docs/version-lock.md, seam 6).
 */
const REGISTRY = "0x00000000000000000000000000000000000000a1";
const ADAPTER = "0x00000000000000000000000000000000000000a2";
const TOKEN = "0x00000000000000000000000000000000000000b1";
const registryIface = new Interface(["function kindAdapter(bytes32) view returns (address)"]);
const adapterIface = new Interface(["function exists(address,uint256) view returns (bool)", "function TENDER_INTERFACE_ID() view returns (bytes4)", "function TENDER_INTERFACE_ID_ADMISSION() view returns (bytes4)"]);
const tokenIface = new Interface(["function supportsInterface(bytes4) view returns (bool)"]);
const EARLIER = "0xc319d532";
const ADMISSION = "0xeff5638b";

function ardWith(adapter: string, answers: { exists: boolean; tenderInterfaceId: string | null; admissionId?: string | null; tokenDeclares?: string[] }): ARD {
  const runner = {
    provider: null,
    async call(tx: { to: string; data: string }): Promise<string> {
      if (tx.to.toLowerCase() === REGISTRY) return registryIface.encodeFunctionResult("kindAdapter", [adapter]);
      const selector = tx.data.slice(0, 10);
      if (tx.to.toLowerCase() === TOKEN) {
        const [id] = tokenIface.decodeFunctionData("supportsInterface", tx.data);
        return tokenIface.encodeFunctionResult("supportsInterface", [(answers.tokenDeclares ?? []).includes(String(id).toLowerCase())]);
      }
      if (selector === adapterIface.getFunction("exists")!.selector) return adapterIface.encodeFunctionResult("exists", [answers.exists]);
      if (selector === adapterIface.getFunction("TENDER_INTERFACE_ID")!.selector) {
        if (answers.tenderInterfaceId === null) throw new Error("execution reverted");
        return adapterIface.encodeFunctionResult("TENDER_INTERFACE_ID", [answers.tenderInterfaceId]);
      }
      if (selector === adapterIface.getFunction("TENDER_INTERFACE_ID_ADMISSION")!.selector) {
        if (!answers.admissionId) throw new Error("execution reverted");
        return adapterIface.encodeFunctionResult("TENDER_INTERFACE_ID_ADMISSION", [answers.admissionId]);
      }
      throw new Error(`unexpected call to ${tx.to}`);
    },
  };
  const world = { address: () => REGISTRY, contract: (_id: string, r?: unknown) => new Contract(REGISTRY, registryIface, (r ?? runner) as never) };
  return new ARD(world as never);
}

test("the adapter of this lock recognizes the tender: the record is registered", async () => {
  const r = await ardWith(ADAPTER, { exists: true, tenderInterfaceId: "0xc319d532" }).taskAnchorRecognized(TOKEN, 7n);
  assert.equal(r.ok, true);
  assert.equal(r.adapter.toLowerCase(), ADAPTER);
  assert.match(r.detail, /recognizes tender 7/);
});

test("an adapter that knows only the earlier tender interface id: a known incompatibility, the registration skipped", async () => {
  const r = await ardWith(ADAPTER, { exists: false, tenderInterfaceId: "0xc319d532" }).taskAnchorRecognized(TOKEN, 7n);
  assert.equal(r.ok, false);
  assert.match(r.detail, /does not recognize tender 7/);
  assert.match(r.detail, /0xc319d532/);
  assert.match(r.detail, /ARD registration skipped$/);
});

test("an adapter that does not say which id it asks for, and a registry with no task adapter", async () => {
  const silent = await ardWith(ADAPTER, { exists: false, tenderInterfaceId: null }).taskAnchorRecognized(TOKEN, 7n);
  assert.equal(silent.ok, false);
  assert.doesNotMatch(silent.detail, /it asks for/);
  assert.match(silent.detail, /ARD registration skipped$/);
  const none = await ardWith("0x0000000000000000000000000000000000000000", { exists: true, tenderInterfaceId: null }).taskAnchorRecognized(TOKEN, 7n);
  assert.equal(none.ok, false);
  assert.match(none.detail, /names no adapter for the task kind/);
});

test("asked of the token, before its first tender: the ids the adapter names against the token's ERC-165", async () => {
  // this lock's adapter names both ids: a token of either revision is recognized
  const both = { exists: false, tenderInterfaceId: EARLIER, admissionId: ADMISSION };
  assert.equal((await ardWith(ADAPTER, { ...both, tokenDeclares: [ADMISSION] }).taskTokenRecognized(TOKEN))!.ok, true);
  assert.equal((await ardWith(ADAPTER, { ...both, tokenDeclares: [EARLIER] }).taskTokenRecognized(TOKEN))!.ok, true);
  const neither = (await ardWith(ADAPTER, { ...both, tokenDeclares: [] }).taskTokenRecognized(TOKEN))!;
  assert.equal(neither.ok, false);
  assert.match(neither.detail, /0xc319d532 or 0xeff5638b/);
  // the adapter of 3.0.0 and 3.0.1 names one: a token with the admission slot is not recognized, a known incompatibility
  const earlier = (await ardWith(ADAPTER, { exists: false, tenderInterfaceId: EARLIER, admissionId: null, tokenDeclares: [ADMISSION] }).taskTokenRecognized(TOKEN))!;
  assert.equal(earlier.ok, false);
  assert.match(earlier.detail, /it asks for the tender interface 0xc319d532,/);
  assert.match(earlier.detail, /ARD registration skipped$/);
  // ... and a token of the earlier revision (the Sepolia worlds) is
  assert.equal((await ardWith(ADAPTER, { exists: false, tenderInterfaceId: EARLIER, admissionId: null, tokenDeclares: [EARLIER] }).taskTokenRecognized(TOKEN))!.ok, true);
  // an adapter that names no id cannot be asked this way
  assert.equal(await ardWith(ADAPTER, { exists: true, tenderInterfaceId: null, admissionId: null, tokenDeclares: [ADMISSION] }).taskTokenRecognized(TOKEN), null);
  assert.equal((await ardWith("0x0000000000000000000000000000000000000000", { exists: true, tenderInterfaceId: null }).taskTokenRecognized(TOKEN))!.ok, false);
});
