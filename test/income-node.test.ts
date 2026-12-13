import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Contract, ContractFactory, JsonRpcProvider, NonceManager, Wallet, ZeroAddress, getAddress } from "ethers";
import { seriesIdOf } from "../src/core/atb-resolve.js";
import { IDENTITY_AUTH_ABI } from "../src/core/income-world.js";
import { INCOME_TAG1, INCOME_TAG2, leafHash, writeFirst } from "../src/core/income.js";
import { FOGA_POLICY_ID, resolveCellJournal } from "../src/core/ledger.js";
import { anvilKeys } from "../src/genesis/roles.js";
import { Node } from "../src/node/node.js";
import { closesOf } from "../src/node/ledger.js";
import { defaultCatalog } from "../src/tools/index.js";
import { Watchers } from "../src/node/watchers.js";
import { anvilPath, bornCell, foga, ok, startAnvil } from "./helpers/anvil-cell.js";

/**
 * ERC-8458 in the node (3.2.0, docs/income.md): on a world built from this lock (the official Reputation Registry bound to
 * the identity stub, the verifier), a cell born there has an agent whose wallet is its account. The three statuses apart;
 * the writer role off until the owner enables it and opens the operator's pair; the cell writes statements about another
 * agent, checked before they are posted, and reads them light and full; the agent's owner names the cell as its writer and
 * readers then read that chain alone; a membership proof, here and by the verifier; the cell's own refusals: writing about
 * its own agent, naming its own account; the owner's wallet acts through the account (ERC-1271). Skipped without anvil.
 */
const PORT = 8691;
const RPC = `http://127.0.0.1:${PORT}`;

test("ERC-8458 in the node: statuses, the writer, the reader, the named writer, proofs, the owner's acts", { timeout: 1_200_000 }, async (t) => {
  const bin = anvilPath();
  if (!bin) {
    t.skip("anvil is not installed");
    return;
  }
  const anvil = await startAnvil(bin, PORT);
  const dir = mkdtempSync(join(tmpdir(), "foga-income-"));
  try {
    const base = await bornCell(RPC, dir, "D");
    const k = base.kernel;
    const keys = anvilKeys();
    const provider = k.world.provider;
    const W = new NonceManager(new Wallet(keys.W, provider));
    const ownerX = new NonceManager(new Wallet(keys["owner.B"], provider));
    const payer = new NonceManager(new Wallet(keys["owner.C"], provider));
    const opEnv = { FOGA_OPERATOR_KEY: base.keys.operator.privateKey };
    const ownerEnv = { FOGA_OWNER_KEY: base.keys.owner.privateKey };

    // --- the three statuses
    const s0 = ok(foga(RPC, ["income", "status", "--config", base.configPath]), "income status").output;
    assert.equal(s0.capability.supported, true);
    assert.equal(s0.capability.roles.writer.enabled, false, "the writer role is off by default");
    assert.equal(s0.capability.roles.writer.allowListed, false);
    assert.equal(s0.capability.roles.reader.enabled, true);
    assert.equal(s0.world.applicable, true, JSON.stringify(s0.world.reasons));
    assert.deepEqual([s0.world.reputation, s0.world.bound, s0.world.permissions, s0.world.verifier], [true, true, true, true]);
    assert.equal(s0.world.history.readable, true);
    assert.equal(getAddress(s0.agent.wallet), getAddress(base.account), "an agent registered through its account has the account as its wallet");
    assert.equal(s0.agent.namedWriter, null);
    assert.equal(s0.statements.about, null, "no statement: no data");

    // another agent X, registered by its owner's key (its wallet is that key), paid in a local test asset
    const identity = new Contract(k.income.identityAddress, IDENTITY_AUTH_ABI, ownerX);
    const reg = await (await identity["register(string)"]("ipfs://x")).wait();
    const agentX = BigInt(identity.interface.parseLog(reg!.logs[0])!.args.tokenId);
    const art = k.world.bundle.contracts["foga:FogaTestAsset"];
    const assetC = await (await new ContractFactory(art.abi, art.bytecode, W).deploy("FOGA Local Test Asset", "FTA", 6)).waitForDeployment();
    const asset = await assetC.getAddress();
    const A = new Contract(asset, art.abi, W);
    const since = BigInt(await provider.getBlockNumber()) + 1n;
    await (await A.mint(await payer.getAddress(), 10_000_000n)).wait();
    const payX = async (amount: bigint) => (await (await (A.connect(payer) as Contract).transfer(await ownerX.getAddress(), amount)).wait())!;
    const paid1 = await payX(1_500_000n);
    await payX(250_000n);

    // --- the writer role: off, then enabled but without its pair, then enabled
    const off = foga(RPC, ["income", "write", "--agent", agentX.toString(), "--asset", asset, "--since", since.toString(), "--config", base.configPath], opEnv);
    assert.notEqual(off.code, 0);
    assert.match(off.stdout, /writer role is off/);
    const cfg = JSON.parse(readFileSync(base.configPath, "utf8"));
    cfg.income = { writer: { enabled: true } };
    writeFileSync(base.configPath, JSON.stringify(cfg, null, 2));
    const unlisted = foga(RPC, ["income", "write", "--agent", agentX.toString(), "--asset", asset, "--since", since.toString(), "--config", base.configPath], opEnv);
    assert.match(unlisted.stdout, /allow-list lacks reputation8004\.giveFeedback/);
    ok(foga(RPC, ["cell", "scope_complete", "--json", JSON.stringify({ groups: ["income-writer"] }), "--config", base.configPath], ownerEnv), "scope_complete income-writer");
    // about its own agent: the account owns it, the registry would refuse the entry
    const own = foga(RPC, ["income", "write", "--agent", String(base.agentId), "--asset", asset, "--since", since.toString(), "--config", base.configPath], opEnv);
    assert.notEqual(own.code, 0);
    assert.match(own.stdout, /owner, an operator of its owner or its approved address/);
    const w1 = ok(foga(RPC, ["income", "write", "--agent", agentX.toString(), "--asset", asset, "--since", since.toString(), "--config", base.configPath], opEnv), "income write seq 1").output;
    assert.equal(w1.seq, "1");
    assert.equal(w1.feedbackIndex, "1");
    assert.deepEqual(w1.received, { count: "2", amount: "1750000" });
    await payX(7n);
    const w2 = ok(foga(RPC, ["income", "write", "--agent", agentX.toString(), "--asset", asset, "--config", base.configPath], opEnv), "income write seq 2").output;
    assert.equal(w2.seq, "2");
    assert.equal(w2.value, "1750007");
    // one asset per chain: the cell's chain about X counts the first asset; another asset takes another writer address
    const other = await (await new ContractFactory(art.abi, art.bytecode, W).deploy("FOGA Local Test Asset 2", "FTB", 6)).waitForDeployment();
    const second = foga(RPC, ["income", "write", "--agent", agentX.toString(), "--asset", await other.getAddress(), "--config", base.configPath], opEnv);
    assert.notEqual(second.code, 0);
    assert.match(second.stdout, /one asset per agent/);

    // --- the reader: no named writer, the cell's chain read because it is named in the call; light and full
    const light = ok(foga(RPC, ["income", "read", "--agent", agentX.toString(), "--asset", asset, "--writers", base.account, "--config", base.configPath]), "income read light").output;
    assert.equal(light.namedWriter, null);
    assert.equal(light.income.status, "Sampled");
    assert.equal(light.income.value, "1750007");
    assert.match(light.meaning, /writer's claim/);
    const full = ok(foga(RPC, ["income", "read", "--agent", agentX.toString(), "--asset", asset, "--full", "--writers", base.account, "--config", base.configPath]), "income read full").output;
    assert.equal(full.income.status, "Rebuilt");
    const none = ok(foga(RPC, ["income", "read", "--agent", agentX.toString(), "--asset", asset, "--config", base.configPath]), "income read, no writer").output;
    assert.equal(none.income.status, "NoData", "no writer read: no data, not no income");
    // X's owner names the cell's account: readers read that chain, and no other by default
    await (await ownerX.sendTransaction({ to: k.income.identityAddress, data: k.income.encodeNameWriter(agentX, base.account) })).wait();
    const named = ok(foga(RPC, ["income", "read", "--agent", agentX.toString(), "--asset", asset, "--full", "--config", base.configPath]), "income read, named").output;
    assert.equal(getAddress(named.namedWriter), getAddress(base.account));
    assert.equal(named.income.status, "Rebuilt");
    assert.equal(named.income.value, "1750007");

    // --- a membership proof of the first payment, here and by the verifier; the payment's leaf is the verifier's
    const log1 = paid1.logs.find((l) => getAddress(l.address) === getAddress(asset))!;
    const proof = ok(foga(RPC, ["income", "prove", "--agent", agentX.toString(), "--writer", base.account, "--index", "1", "--tx", paid1.hash, "--log", String(log1.index), "--config", base.configPath]), "income prove").output;
    assert.deepEqual(proof.membership, { here: true, verifier: true });
    assert.equal(proof.statementRebuilt, true);
    const p = proof.payment;
    const payment = { chainId: BigInt(p.chainId), asset: p.asset, agentId: BigInt(p.agentId), owner: p.owner, payer: p.payer, payTo: p.payTo, amount: BigInt(p.amount), paidAt: BigInt(p.paidAt), txHash: p.txHash, logIndex: Number(p.logIndex) };
    assert.equal(leafHash(payment), await k.income.leafHashOnChain(payment));

    // --- the owner's acts on the cell's own agent
    const self = foga(RPC, ["income", "name-writer", "--writer", base.account, "--config", base.configPath], ownerEnv);
    assert.notEqual(self.code, 0);
    assert.match(self.stdout, /refuses its entries/);
    const operatorNamed = foga(RPC, ["income", "name-writer", "--writer", base.keys.operator.address, "--config", base.configPath], ownerEnv);
    assert.equal(operatorNamed.code, 0, "the operator key holds no permission over the agent itself: it may be named");
    const wAddress = await W.getAddress();
    ok(foga(RPC, ["income", "name-writer", "--writer", wAddress, "--config", base.configPath], ownerEnv), "name W");
    const s1 = ok(foga(RPC, ["income", "status", "--config", base.configPath]), "income status after naming").output;
    assert.equal(getAddress(s1.agent.namedWriter), getAddress(wAddress));
    assert.equal(s1.statements.written.length, 1);
    assert.equal(s1.statements.written[0].lastSeq, "2");
    ok(foga(RPC, ["income", "name-writer", "--writer", ZeroAddress, "--config", base.configPath], ownerEnv), "unset the named writer");
    const already = foga(RPC, ["income", "wallet", "--config", base.configPath], ownerEnv);
    assert.match(already.stdout, /wallet is the account already/);
    // the test's own reads are pinned to the last block its provider saw (kernel/provider.ts): moved to the head first
    const walletNow = async () => (await provider.getBlockNumber(), await k.income.identity().getAgentWallet(BigInt(base.agentId)));
    ok(foga(RPC, ["income", "wallet", "--unset", "--config", base.configPath], ownerEnv), "unset the wallet");
    assert.equal(await walletNow(), ZeroAddress);
    ok(foga(RPC, ["income", "wallet", "--config", base.configPath], ownerEnv), "set the wallet to the account (ERC-1271)");
    assert.equal(getAddress(await walletNow()), getAddress(base.account));
    k.close();
  } finally {
    anvil.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * The books of a cell that names an asset (3.2.0, policy @4; docs/ledger.md, docs/income.md): born with `ledger.assets`
 * naming the local world's test token, its stream is opened under @4 and its descriptor names the asset. Paid in it by a
 * payer and by a mint; a writer that holds no permission over the cell's agent states the receipts, and the cell's owner
 * names that writer. The watcher closes the first period: every transfer a quantity in 1400 with no amount, the two
 * payments citing the writer's statement and the mint none, the quantity reconciled to the account's balance, no income;
 * the journal it publishes rebuilds the close. Skipped without anvil.
 */
test("ERC-8458 in the books: a stream under @4 names the world's test asset; receipts are quantities, cited, reconciled, never income", { timeout: 900_000 }, async (t) => {
  const bin = anvilPath();
  if (!bin) {
    t.skip("anvil is not installed");
    return;
  }
  const port = 8693;
  const rpc = `http://127.0.0.1:${port}`;
  const anvil = await startAnvil(bin, port);
  const dir = mkdtempSync(join(tmpdir(), "foga-income-books-"));
  const plain = new JsonRpcProvider(rpc, undefined, { staticNetwork: true, cacheTimeout: -1 });
  try {
    const base = await bornCell(rpc, dir, "N", (cfg) => {
      const world = JSON.parse(readFileSync(join(dir, "world.json"), "utf8"));
      cfg.ledger = { periodSeconds: 600, assets: [world.contracts["foga/FogaTestAsset"].address] };
    });
    const k = base.kernel;
    const keys = anvilKeys();
    const provider = k.world.provider;
    const asset = getAddress(k.world.address("foga/FogaTestAsset"));
    const W = new NonceManager(new Wallet(keys.W, provider));
    const payer = new NonceManager(new Wallet(keys["owner.C"], provider));
    const art = k.world.bundle.contracts["foga:FogaTestAsset"];
    const token = new Contract(asset, art.abi, W);

    const status0 = ok(foga(rpc, ["ledger", "status", "--config", base.configPath]), "ledger status").output;
    assert.equal(status0.stream.policyId, FOGA_POLICY_ID, "a stream opened by 3.2.0 is under @4");
    assert.deepEqual(status0.stream.assets, [{ asset: `eip155:${base.chainId}/erc20:${asset.toLowerCase()}`, decimals: 6, carriedIn: "0" }], "the asset named at the opening");

    // paid: two payments and a mint; a writer states them and the owner names it
    const since = BigInt(await plain.getBlockNumber()) + 1n;
    await (await token.mint(await payer.getAddress(), 1_000_000n)).wait();
    await (await (token.connect(payer) as Contract).transfer(base.account, 300_000n)).wait();
    await (await (token.connect(payer) as Contract).transfer(base.account, 200_000n)).wait();
    await (await token.mint(base.account, 1_000n)).wait();
    const head = BigInt(await plain.getBlockNumber());
    const wAddress = await W.getAddress();
    const createdAt = BigInt((await plain.getBlock(Number(head)))!.timestamp);
    const out = await writeFirst(k.income.history(head), { chainId: BigInt(base.chainId), identityRegistry: k.income.identityAddress, agentId: BigInt(base.agentId), writer: wAddress, asset, decimals: 6, lastBlock: head, createdAt, anchors: 5 }, since);
    assert.deepEqual([out.statement.count, out.statement.amount], [2n, 500_000n], "the mint is no payment");
    const rep = new Contract(k.income.reputationAddress, ["function giveFeedback(uint256,int128,uint8,string,string,string,string,bytes32)"], W);
    await (await rep.giveFeedback(BigInt(base.agentId), out.statement.value, 6, INCOME_TAG1, INCOME_TAG2, "", out.feedbackURI, out.feedbackHash)).wait();
    ok(foga(rpc, ["income", "name-writer", "--writer", wAddress, "--config", base.configPath], { FOGA_OWNER_KEY: base.keys.owner.privateKey }), "name W");

    // the period ends; the watcher closes it
    await plain.send("evm_increaseTime", [700]);
    await plain.send("evm_mine", []);
    const node = await Node.open({ configPath: base.configPath, rpc, keys: { operator: base.keys.operator.privateKey }, log: () => {} });
    try {
      const tick = await new Watchers(node, defaultCatalog()).tick();
      assert.equal(tick.ledger.action, "closed", `the watcher closed period 1: ${tick.ledger.reason}`);
      const closes = closesOf(node);
      assert.equal(closes[0].gapWei, "0");
    } finally {
      node.close();
    }
    const journal = JSON.parse(readFileSync(join(base.dir, "ledger", "journal.json"), "utf8"));
    const alias = `erc20:${asset.toLowerCase()}`;
    assert.equal(journal.series[alias], `eip155:${base.chainId}/erc20:${asset.toLowerCase()}`);
    const tokenPostings = journal.postings.filter((p: { quantities?: { account: string }[] }) => (p.quantities ?? []).some((q) => q.account === "1400"));
    assert.equal(tokenPostings.length, 3, "two payments and a mint, each recorded once; nothing to adjust");
    for (const p of tokenPostings) assert.equal((p.amounts ?? []).length, 0, `${p.ref}: no amount`);
    const cites = tokenPostings.map((p: { evidence: { ref: string }[] }) => p.evidence.some((e) => /ERC-8458 statement of agent/.test(e.ref)));
    assert.deepEqual(cites, [true, true, false], "the payments cite the named writer's statement; the mint, no payment of it, cites nothing");
    const res = resolveCellJournal(journal);
    assert.deepEqual(res.violations, []);
    const row = res.closes[0].tables.qrows.find((r) => r.seriesId === seriesIdOf(journal.series[alias]))!;
    assert.equal(row.closing, 501_000n, "the quantity is the account's balance of the asset");
    assert.equal((res.closes[0].document.statements as any).result.totals.income, "0", "no income");
    k.close();
  } finally {
    plain.destroy();
    anvil.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});
