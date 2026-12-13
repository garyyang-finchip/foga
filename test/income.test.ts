import { test } from "node:test";
import assert from "node:assert/strict";
import { AbiCoder, ZeroAddress, ZeroHash, getAddress, keccak256, toBeHex, toUtf8Bytes, zeroPadValue } from "ethers";
import {
  DATA_URI_PREFIX,
  INCOME_TAG1,
  INCOME_TAG2,
  IncomeError,
  chainOf,
  checkAnchors,
  checkEntry,
  checkWindow,
  dataURI,
  decodeStatement,
  encodeStatement,
  fileHash,
  fileOfURI,
  incomeOf,
  leafHash,
  merkleProof,
  merkleRoot,
  namedWriter,
  paymentOf,
  readAll,
  readChain,
  verifyMembership,
  writeFirst,
  writeNext,
  type FeedbackEntry,
  type IncomePayment,
  type IncomeResult,
  type IncomeStatement,
  type ReaderContext,
  type WriterChain,
  type WriterInput,
  type WriterOutput,
} from "../src/core/income.js";
import { MemoryHistory } from "./helpers/income-history.js";

// The vectors of ERC-8458's Test Cases (ethereum/ERCs ERCS/erc-8458.md, assets/erc-8458/test/Vectors.sol).
const REGISTRY = getAddress("0x8004A169FB4a3325136EB29fA0ceB6D2e539a432");
const WRITER = getAddress("0x00000000000000000000000000000000000000C1");
const CHAIN_ID = 1n;
const ASSET = getAddress("0x00000000000000000000000000000000000a55E7");
const AGENT = 9007199254740993n;
const OWNER = getAddress("0x000000000000000000000000000000000000041E");
const PAY_TO = getAddress("0x0000000000000000000000000000000000000402");
const FIRST_BLOCK = 26000000n;
const FIRST_TIME = 1790000000n;
const ROOT = "0x520ba6ddc52623d5852649d9c9237f6ad5b35794d9413bc3903741f428abf238";
const P1 = getAddress("0x00000000000000000000000000000000000000B1");
const P2 = getAddress("0x00000000000000000000000000000000000000b2");
const P3 = getAddress("0x00000000000000000000000000000000000000b3");
const P4 = getAddress("0x00000000000000000000000000000000000000B4");
const P5 = getAddress("0x00000000000000000000000000000000000000b5");
const NEW_WALLET = getAddress("0x0000000000000000000000000000000000004030");
const NEW_OWNER = getAddress("0x00000000000000000000000000000000000000e1");
const NEW_OWNER_WALLET = getAddress("0x0000000000000000000000000000000000004040");
const OTHER = getAddress("0x0000000000000000000000000000000000000bad");
const LAST = 26200000n;
const REPUTATION = getAddress("0x000000000000000000000000000000000008004b");

const FILE1 =
  '{"agentId":"9007199254740993","agentRegistry":"eip155:1:0x8004A169FB4a3325136EB29fA0ceB6D2e539a432","clientAddress":"eip155:1:0x00000000000000000000000000000000000000C1","createdAt":"2026-09-28T13:53:08Z","income":{"anchors":[{"amount":"10000","block":26000010,"log":3,"paidAt":1790000120,"payer":"0x00000000000000000000000000000000000000B1","tx":"0x00000000000000000000000000000000000000000000000000000000000000a1"},{"amount":"2500","block":26000010,"log":7,"paidAt":1790000120,"payer":"0x00000000000000000000000000000000000000b2","tx":"0x00000000000000000000000000000000000000000000000000000000000000a2"},{"amount":"1000000","block":26003001,"log":0,"paidAt":1790036012,"payer":"0x00000000000000000000000000000000000000B1","tx":"0x00000000000000000000000000000000000000000000000000000000000000a3"},{"amount":"50000","block":26020000,"log":12,"paidAt":1790240000,"payer":"0x00000000000000000000000000000000000000b3","tx":"0x00000000000000000000000000000000000000000000000000000000000000a4"},{"amount":"10000","block":26049999,"log":1,"paidAt":1790599988,"payer":"0x00000000000000000000000000000000000000B4","tx":"0x00000000000000000000000000000000000000000000000000000000000000a5"}],"asset":"eip155:1/erc20:0x00000000000000000000000000000000000a55E7","decimals":6,"owner":"0x000000000000000000000000000000000000041E","payTo":"0x0000000000000000000000000000000000000402","payers":4,"prev":null,"received":{"amount":"1072500","count":5},"root":"0x520ba6ddc52623d5852649d9c9237f6ad5b35794d9413bc3903741f428abf238","seq":1,"since":26000000,"v":"erc8004-income/v1","window":{"fromBlock":26000000,"fromLog":0,"toBlock":26049999,"toLog":null,"toTime":1790599988}},"tag1":"revenues","tag2":"x402.statement","value":"1072500","valueDecimals":6}';
const FILE1_HASH = "0xbf23a8780b9fbdf0e12b68a92d3f66556c4c6d0ce6e15c5e0df1810af6e368ee";
const FILE2 =
  '{"agentId":"9007199254740993","agentRegistry":"eip155:1:0x8004A169FB4a3325136EB29fA0ceB6D2e539a432","clientAddress":"eip155:1:0x00000000000000000000000000000000000000C1","createdAt":"2026-10-05T12:33:08Z","income":{"anchors":[],"asset":"eip155:1/erc20:0x00000000000000000000000000000000000a55E7","decimals":6,"owner":"0x000000000000000000000000000000000000041E","payTo":"0x0000000000000000000000000000000000000402","payers":0,"prev":"0xbf23a8780b9fbdf0e12b68a92d3f66556c4c6d0ce6e15c5e0df1810af6e368ee","received":{"amount":"0","count":0},"root":"0x0000000000000000000000000000000000000000000000000000000000000000","seq":2,"since":26000000,"v":"erc8004-income/v1","window":{"fromBlock":26050000,"fromLog":0,"toBlock":26099999,"toLog":null,"toTime":1791199988}},"tag1":"revenues","tag2":"x402.statement","value":"1072500","valueDecimals":6}';
const FILE2_HASH = "0xeea2227a6c70110c0d147bbd5b8bb7a80ea6ea21a3e0dab7c1545db0f8488520";
const LEAVES = [
  "0x973838fd10839c33761186ef4e63069cb758e3ec534221eaa42705f06c46c4ec",
  "0x9e191334aadc974cad9b88b02911142857fbecfb0d4db28e6d561c880dc54e60",
  "0x04e8b3fcfeca684cb61d0f4a3d48965c91250c785218d23d20e25367df5b00e4",
  "0xe94b8baca86013e08d72e5cbf5e8c6daafba4961cdd79c441e3e444e9735c132",
  "0x46894c3239fd5fda0dbf685ec1e94b3b81dbc215f4b07d4e747e36530d0effbd",
];
const L01 = "0x04dbfb095919cbe6bf6dffbe366a9899d44bfd271495dc7b820f6e24d56e2830";
const L23 = "0x9705053cd0b8cdc5dd701db3fa3b5bc7b150cf53d42c09e1e05d1e130ae84047";
const L0123 = "0x94f6220ecbb45711f1cb5c30a80950a103742d8831136ae8db6abc2efa379fda";

const tx = (n: number) => zeroPadValue(toBeHex(n), 32);
// every Transfer of ASSET to PAY_TO in seq 1's window, in log order: [block, log, from, amount, tx]
const WINDOW: [bigint, number, string, bigint, string][] = [
  [26000010n, 3, P1, 10000n, tx(0xa1)],
  [26000010n, 7, P2, 2500n, tx(0xa2)],
  [26000500n, 2, OWNER, 500000n, tx(0xa6)],
  [26003001n, 0, P1, 1000000n, tx(0xa3)],
  [26010000n, 4, P5, 0n, tx(0xa7)],
  [26020000n, 12, P3, 50000n, tx(0xa4)],
  [26030000n, 0, ZeroAddress, 7000n, tx(0xa8)],
  [26040000n, 5, PAY_TO, 3000n, tx(0xa9)],
  [26049999n, 1, P4, 10000n, tx(0xa5)],
];
const time = (b: bigint) => FIRST_TIME + 12n * (b - FIRST_BLOCK);

function history(): MemoryHistory {
  const h = new MemoryHistory(REGISTRY, AGENT, FIRST_BLOCK, FIRST_TIME);
  h.setOwner(25990000n, 1, OWNER); // registration: the mint
  h.setWallet(25990000n, 2, OWNER); // agentWallet starts as the owner
  h.setWallet(25995000n, 0, PAY_TO);
  for (const [b, l, from, amount, t] of WINDOW) h.addTransfer(ASSET, b, l, t, from, PAY_TO, amount);
  h.setDecimals(ASSET, 6);
  return h;
}

/** After seq 2: a wallet change, a transfer of the agent that clears the wallet, the new owner's wallet. */
function transitions(h: MemoryHistory): void {
  h.addTransfer(ASSET, 26100005n, 1, tx(0xb1), P3, PAY_TO, 9000n);
  h.addTransfer(ASSET, 26100005n, 2, tx(0xb2), P1, NEW_WALLET, 7000n);
  h.setWallet(26100005n, 3, NEW_WALLET);
  h.addTransfer(ASSET, 26100005n, 4, tx(0xb3), P2, NEW_WALLET, 8000n);
  h.addTransfer(ASSET, 26100005n, 5, tx(0xb4), P4, PAY_TO, 6000n);
  h.addTransfer(ASSET, 26150000n, 5, tx(0xb5), P1, NEW_WALLET, 1111n);
  h.setWallet(26150000n, 6, ZeroAddress);
  h.addTransfer(ASSET, 26150000n, 7, tx(0xb6), P3, NEW_WALLET, 3333n);
  h.setOwner(26150000n, 8, NEW_OWNER);
  h.addTransfer(ASSET, 26150000n, 9, tx(0xb7), P2, NEW_WALLET, 2222n);
  h.setWallet(26160000n, 0, NEW_OWNER_WALLET);
  h.addTransfer(ASSET, 26160000n, 1, tx(0xb8), P5, NEW_OWNER_WALLET, 4444n);
  h.addTransfer(ASSET, 26160000n, 2, tx(0xb9), NEW_OWNER, NEW_OWNER_WALLET, 5555n);
}

const input = (h: MemoryHistory, lastBlock: bigint, anchors = 5): WriterInput => ({ chainId: CHAIN_ID, identityRegistry: REGISTRY, agentId: AGENT, writer: WRITER, asset: ASSET, decimals: 6, lastBlock, createdAt: FIRST_TIME + 12n * (lastBlock - FIRST_BLOCK) + 3600n, anchors });
const ctxOf = (h: MemoryHistory): ReaderContext => ({ chainId: CHAIN_ID, identityRegistry: REGISTRY, reputationRegistry: REPUTATION, history: h });

async function outputs(h: MemoryHistory, n: number): Promise<WriterOutput[]> {
  const o: WriterOutput[] = [await writeFirst(h, input(h, 26049999n), FIRST_BLOCK)];
  for (let i = 1; i < n; i++) o.push(await writeNext(h, input(h, i === 1 ? 26099999n : LAST), o[i - 1].statement, o[i - 1].feedbackHash));
  return o;
}

function entryOf(o: WriterOutput, index: bigint, postedIn: bigint): FeedbackEntry {
  const s = o.statement;
  return { agentId: s.agentId, client: s.writer, feedbackIndex: index, value: s.value, valueDecimals: s.decimals, tag1: INCOME_TAG1, tag2: INCOME_TAG2, feedbackURI: o.feedbackURI, feedbackHash: o.feedbackHash, blockNumber: postedIn, revoked: false };
}

function chainFrom(h: MemoryHistory, o: WriterOutput[]): WriterChain {
  const entries = o.map((x, i) => entryOf(x, BigInt(i + 1), LAST + 1n));
  h.setLastIndex(WRITER, BigInt(o.length));
  return { agentId: AGENT, writer: WRITER, entries, files: o.map((x) => x.file), statements: o.map((x) => x.statement) };
}

const clone = (s: IncomeStatement): IncomeStatement => ({ ...s, window: { ...s.window }, anchors: s.anchors.map((a) => ({ ...a })) });

/** The entry a writer would post for `s` as it is (its file re-encoded). */
function signed(s: IncomeStatement, index = 1n, postedIn = s.window.toBlock + 1n): { e: FeedbackEntry; file: Uint8Array } {
  const file = encodeStatement(s);
  return { e: { agentId: s.agentId, client: s.writer, feedbackIndex: index, value: s.value, valueDecimals: s.decimals, tag1: INCOME_TAG1, tag2: INCOME_TAG2, feedbackURI: dataURI(file), feedbackHash: fileHash(file), blockNumber: postedIn, revoked: false }, file };
}

async function rejects(p: Promise<unknown>, code: string): Promise<void> {
  await assert.rejects(p, (e: unknown) => {
    assert.ok(e instanceof IncomeError, `expected IncomeError ${code}, got ${(e as Error)?.message}`);
    assert.equal((e as IncomeError).code, code, (e as Error).message);
    return true;
  });
}

// ------------------------------------------------------------------ leaves, root, proofs and the verifier rule

const PAYMENTS: IncomePayment[] = WINDOW.filter(([, , from, amount]) => amount !== 0n && from !== ZeroAddress && from !== PAY_TO && from !== OWNER).map(([b, l, from, amount, t]) => ({ chainId: CHAIN_ID, asset: ASSET, agentId: AGENT, owner: OWNER, payer: from, payTo: PAY_TO, amount, paidAt: time(b), txHash: t, logIndex: l }));

test("leaf hashes, root, inner nodes and proofs are the ERC's vectors", () => {
  assert.deepEqual(PAYMENTS.map(leafHash), LEAVES);
  assert.deepEqual(PAYMENTS.map((p) => p.paidAt), [1790000120n, 1790000120n, 1790036012n, 1790240000n, 1790599988n]);
  assert.equal(merkleRoot(LEAVES), ROOT);
  assert.equal(merkleRoot([]), ZeroHash);
  assert.equal(merkleRoot(LEAVES.slice(0, 2)), L01);
  assert.equal(merkleRoot(LEAVES.slice(2, 4)), L23);
  assert.equal(merkleRoot(LEAVES.slice(0, 4)), L0123);
  assert.deepEqual(merkleProof(LEAVES, 0), [LEAVES[1], L23, LEAVES[4]]);
  assert.deepEqual(merkleProof(LEAVES, 1), [LEAVES[0], L23, LEAVES[4]]);
  assert.deepEqual(merkleProof(LEAVES, 2), [LEAVES[3], L01, LEAVES[4]]);
  assert.deepEqual(merkleProof(LEAVES, 3), [LEAVES[2], L01, LEAVES[4]]);
  assert.deepEqual(merkleProof(LEAVES, 4), [L0123]);
  // leafHash is the double keccak of the ten fields abi.encoded in order
  const p = PAYMENTS[0];
  const enc = AbiCoder.defaultAbiCoder().encode(["uint256", "address", "uint256", "address", "address", "address", "uint256", "uint64", "bytes32", "uint32"], [p.chainId, p.asset, p.agentId, p.owner, p.payer, p.payTo, p.amount, p.paidAt, p.txHash, p.logIndex]);
  assert.equal(leafHash(p), keccak256(keccak256(enc)));
});

test("membership: each leaf proves, forged leaves, wrong proofs and wrong roots fail", () => {
  PAYMENTS.forEach((p, i) => assert.ok(verifyMembership(ROOT, merkleProof(LEAVES, i), p), `leaf ${i}`));
  const p2 = PAYMENTS[2];
  assert.ok(!verifyMembership(ROOT, merkleProof(LEAVES, 2), { ...p2, amount: 10000000n }));
  const fields: (keyof IncomePayment)[] = ["chainId", "asset", "agentId", "owner", "payer", "payTo", "amount", "paidAt", "txHash", "logIndex"];
  for (const f of fields) {
    const v = p2[f];
    const changed = typeof v === "bigint" ? v + 1n : typeof v === "number" ? v + 1 : f === "txHash" ? tx(0xff) : getAddress("0x00000000000000000000000000000000000000f1");
    assert.ok(!verifyMembership(ROOT, merkleProof(LEAVES, 2), { ...p2, [f]: changed }), `leaf 2 with ${f} changed`);
  }
  assert.ok(!verifyMembership(ROOT, merkleProof(LEAVES, 0), { ...PAYMENTS[0], agentId: 9007199254740994n }));
  assert.ok(!verifyMembership(ROOT, merkleProof(LEAVES, 0), { ...PAYMENTS[0], agentId: 9007199254740992n }));
  const proof0 = merkleProof(LEAVES, 0);
  assert.ok(!verifyMembership(ROOT, [proof0[0], ZeroHash, proof0[2]], PAYMENTS[0]));
  assert.ok(!verifyMembership(ROOT, merkleProof(LEAVES, 2), PAYMENTS[0]));
  assert.ok(!verifyMembership(ROOT, proof0.slice(0, 2), PAYMENTS[0]));
  assert.ok(!verifyMembership(ROOT, [], PAYMENTS[0]));
  const flipped = "0x" + (BigInt(ROOT) ^ 1n).toString(16).padStart(64, "0");
  assert.ok(!verifyMembership(flipped, proof0, PAYMENTS[0]));
  assert.ok(!verifyMembership(ZeroHash, proof0, PAYMENTS[0]));
  assert.ok(!verifyMembership(FILE1_HASH, proof0, PAYMENTS[0]));
  // the transfer of zero, the mint, the transfer to itself and the owner's, as payments next to leaf 0
  const refused = [
    { ...PAYMENTS[0], amount: 0n },
    { ...PAYMENTS[0], payer: ZeroAddress },
    { ...PAYMENTS[0], payer: PAY_TO },
    { ...PAYMENTS[0], payer: OWNER },
  ];
  for (const r of refused) {
    const leaves = [leafHash(PAYMENTS[0]), leafHash(r)];
    const root = merkleRoot(leaves);
    assert.ok(!verifyMembership(root, merkleProof(leaves, 1), r));
    assert.ok(verifyMembership(root, merkleProof(leaves, 0), PAYMENTS[0]));
  }
  // a tree of one payment: its leaf hash is the root, an empty proof verifies
  assert.ok(verifyMembership(leafHash(PAYMENTS[3]), [], PAYMENTS[3]));
  // random trees of 1 to 40 payments
  for (let n = 1; n <= 40; n++) {
    const ps = Array.from({ length: n }, (_, i) => ({ ...PAYMENTS[i % 5], logIndex: i, amount: BigInt(1 + ((i * 7919) % 1000)) }));
    const leaves = ps.map(leafHash);
    const root = merkleRoot(leaves);
    for (let i = 0; i < n; i++) {
      assert.ok(verifyMembership(root, merkleProof(leaves, i), ps[i]));
      if (i % 9 === 0) assert.ok(!verifyMembership(root, merkleProof(leaves, i), { ...ps[i], amount: ps[i].amount + 1n }));
    }
  }
});

// ------------------------------------------------------------------ the writer

test("the writer writes seq 1 and seq 2 byte for byte, and their URIs and hashes", async () => {
  const h = history();
  const [o1, o2] = await outputs(h, 2);
  assert.equal(Buffer.from(o1.file).toString("utf8"), FILE1);
  assert.equal(o1.file.length, 1736);
  assert.equal(o1.feedbackHash, FILE1_HASH);
  assert.equal(o1.feedbackURI, DATA_URI_PREFIX + Buffer.from(FILE1, "utf8").toString("base64"));
  assert.equal(o1.statement.root, ROOT);
  assert.equal(o1.leaves.length, 5);
  assert.equal(Buffer.from(o2.file).toString("utf8"), FILE2);
  assert.equal(o2.file.length, 838);
  assert.equal(o2.feedbackHash, FILE2_HASH);
  // the files decode to the statements the writer built, and back
  assert.deepEqual(decodeStatement(o1.file), o1.statement);
  assert.deepEqual(decodeStatement(fileOfURI(o2.feedbackURI)), o2.statement);
});

test("windows are cut at the agent's change logs (seq 3 to 6)", async () => {
  const h = history();
  transitions(h);
  const o = await outputs(h, 6);
  const [s3, s4, s5, s6] = o.slice(2).map((x) => x.statement);
  assert.deepEqual([s3.window.fromBlock, s3.window.fromLog, s3.window.toBlock, s3.window.toLog], [26100000n, 0, 26100005n, 2]);
  assert.equal(s3.payTo, PAY_TO);
  assert.deepEqual([s3.count, s3.amount, s3.value], [1n, 9000n, 1081500n]);
  assert.deepEqual([s4.window.fromBlock, s4.window.fromLog, s4.window.toBlock, s4.window.toLog], [26100005n, 3, 26150000n, 5]);
  assert.equal(s4.owner, OWNER);
  assert.equal(s4.payTo, NEW_WALLET);
  assert.deepEqual([s4.count, s4.amount, s4.value], [2n, 9111n, 1090611n]);
  assert.deepEqual(s4.anchors.map((a) => a.tx), [tx(0xb3), tx(0xb5)]);
  assert.deepEqual([s5.window.fromBlock, s5.window.fromLog, s5.window.toBlock, s5.window.toLog], [26150000n, 8, 26159999n, null]);
  assert.equal(s5.owner, NEW_OWNER);
  assert.equal(s5.payTo, ZeroAddress);
  assert.deepEqual([s5.count, s5.value], [0n, 1090611n]);
  assert.deepEqual([s6.window.fromBlock, s6.window.fromLog, s6.window.toBlock, s6.window.toLog], [26160000n, 0, LAST, null]);
  assert.equal(s6.payTo, NEW_OWNER_WALLET);
  assert.deepEqual([s6.count, s6.amount, s6.value], [1n, 4444n, 1095055n]);
  // a seq 1 started in block 26100005 runs to just before the change and counts the old wallet's 9000
  const alt = await writeFirst(h, input(h, LAST), 26100005n);
  assert.deepEqual([alt.statement.window.fromBlock, alt.statement.window.fromLog, alt.statement.window.toBlock, alt.statement.window.toLog], [26100005n, 0, 26100005n, 2]);
  assert.equal(alt.statement.payTo, PAY_TO);
  assert.equal(alt.statement.amount, 9000n);
});

test("the writer's anchors are the latest leaves, its refusals are the reference's", async () => {
  const h = history();
  const two = await writeFirst(h, input(h, 26049999n, 2), FIRST_BLOCK);
  assert.deepEqual(two.statement.anchors.map((a) => a.tx), [tx(0xa4), tx(0xa5)]);
  assert.equal(two.statement.root, ROOT);
  await rejects(writeFirst(h, input(h, 25980010n), 25980000n), "NoOwner");
  const [o1] = await outputs(h, 1);
  await rejects(writeNext(h, input(h, 26049999n), o1.statement, o1.feedbackHash), "NothingToWrite");
  for (const bad of [{ chainId: 8453n }, { identityRegistry: OTHER }, { agentId: AGENT + 1n }, { writer: OTHER }, { asset: OTHER }, { decimals: 18 }]) {
    await rejects(writeNext(h, { ...input(h, 26099999n), ...bad }, o1.statement, o1.feedbackHash), "ChainMismatch");
  }
  await rejects(writeFirst(h, { ...input(h, 26049999n), decimals: 19 }, FIRST_BLOCK), "DecimalsTooLarge");
  await rejects(writeFirst(h, input(h, 26049999n, 17), FIRST_BLOCK), "TooManyAnchors");
  await rejects(writeFirst(h, { ...input(h, 26049999n), decimals: 18 }, FIRST_BLOCK), "WrongDecimals");
  await rejects(writeFirst(h, input(h, 2n ** 53n + 10n), 2n ** 53n), "NumberTooLarge");
  const none = history();
  none.setDecimals(ASSET, null);
  await rejects(writeFirst(none, input(none, 26049999n), FIRST_BLOCK), "WrongDecimals");
  // a value past 2^127 - 1
  const t = history();
  transitions(t);
  const [, o2] = await outputs(t, 2);
  await rejects(writeNext(t, input(t, LAST), { ...o2.statement, value: 2n ** 127n - 5000n }, o2.feedbackHash), "ValueTooLarge");
  // a wallet unset without a log inside the window
  const quiet = history();
  quiet.setWallet(26030000n, 5, ZeroAddress, false);
  await rejects(writeFirst(quiet, input(quiet, 26049999n), FIRST_BLOCK), "ChangeWithoutLog");
});

test("sixteen anchors over large payments: the file fits 4 KB, keeps the latest leaf, and reads as rebuilt", async () => {
  const h = history();
  for (let i = 0; i < 15; i++) h.addTransfer(ASSET, 26049999n, 10 + i, keccak256(AbiCoder.defaultAbiCoder().encode(["uint32"], [i])), OTHER, PAY_TO, 10n ** 37n + BigInt(i));
  const o = await writeFirst(h, input(h, 26049999n, 16), FIRST_BLOCK);
  assert.ok(o.file.length <= 4096);
  assert.equal(o.statement.count, 20n);
  assert.ok(o.statement.anchors.length < 16);
  assert.equal(o.statement.anchors[o.statement.anchors.length - 1].log, 24);
  const r = await readChain(ctxOf(h), chainFrom(h, [o]), true);
  assert.equal(r.status, "Rebuilt");
});

// ------------------------------------------------------------------ the reader

test("light and full reads accept the writer's chains; the income is the latest value, not a sum or a mean", async () => {
  const h = history();
  const two = chainFrom(h, await outputs(h, 2));
  assert.equal((await readChain(ctxOf(h), two, false)).status, "Sampled");
  const full = await readChain(ctxOf(h), two, true);
  assert.deepEqual([full.status, full.writer, full.asset, full.value, full.throughBlock, full.throughLog, full.throughTime], ["Rebuilt", WRITER, ASSET, 1072500n, 26099999n, null, time(26099999n)]);
  transitions(h);
  const o = await outputs(h, 6);
  const six = chainFrom(h, o);
  assert.equal((await readChain(ctxOf(h), six, false)).status, "Sampled");
  const r = await readChain(ctxOf(h), six, true);
  assert.equal(r.status, "Rebuilt");
  assert.equal(r.value, 1095055n);
  assert.equal(r.throughBlock, LAST);
  const sum = o.reduce((t, x) => t + x.statement.value, 0n);
  assert.ok(r.value !== sum && r.value !== sum / 6n);
  // no statement: no data
  assert.equal((await readChain(ctxOf(h), { agentId: AGENT, writer: OTHER, entries: [], files: [], statements: [] }, true)).status, "NoData");
  await rejects(readChain(ctxOf(h), { ...two, files: [two.files[0]] }, false), "LengthMismatch");
});

test("entry and file: every rule fails with its own error", async () => {
  const h = history();
  const [o] = await outputs(h, 1);
  const ctx = ctxOf(h);
  const e = entryOf(o, 1n, 26050000n);
  await checkEntry(ctx, e, o.file, o.statement);
  await rejects(checkEntry(ctx, e, new Uint8Array(8193), o.statement), "FileTooLarge");
  await rejects(checkEntry(ctx, e, o.file, { ...o.statement, anchors: Array.from({ length: 17 }, (_, i) => o.statement.anchors[i % 5]) }), "TooManyAnchors");
  await rejects(checkEntry(ctx, e, o.file, { ...o.statement, since: 2n ** 53n }), "NumberTooLarge");
  await rejects(checkEntry(ctx, e, o.file, { ...o.statement, anchors: [{ ...o.statement.anchors[0], paidAt: 2n ** 53n }, ...o.statement.anchors.slice(1)] }), "NumberTooLarge");
  await rejects(checkEntry(ctx, e, o.file, { ...o.statement, decimals: 19 }), "DecimalsTooLarge");
  await rejects(checkEntry(ctx, e, o.file, { ...o.statement, value: 2n ** 127n }), "ValueTooLarge");
  const b64 = Buffer.from(o.file).toString("base64");
  for (const uri of ["data:application/json;charset=utf-8;base64," + b64, DATA_URI_PREFIX + b64.replace(/=+$/, ""), DATA_URI_PREFIX + b64 + "\n"]) {
    await rejects(checkEntry(ctx, { ...e, feedbackURI: uri }, o.file, o.statement), "NotDataURI");
    assert.throws(() => fileOfURI(uri), (x: unknown) => (x as IncomeError).code === "NotDataURI");
  }
  await rejects(checkEntry(ctx, { ...e, feedbackHash: FILE2_HASH }, o.file, o.statement), "HashMismatch");
  // whitespace, carried in the URI and the hash
  const spaced = new Uint8Array([0x20, ...o.file]);
  await rejects(checkEntry(ctx, { ...e, feedbackURI: dataURI(spaced), feedbackHash: fileHash(spaced) }, spaced, o.statement), "NotCanonical");
  assert.throws(() => decodeStatement(spaced), (x: unknown) => (x as IncomeError).code === "NotCanonical");
  // a decoded field that is not what the bytes say
  await rejects(checkEntry(ctx, e, o.file, { ...o.statement, amount: o.statement.amount + 1n }), "NotCanonical");
  // the registry or the chain of the reader
  await rejects(checkEntry({ ...ctx, identityRegistry: OTHER }, e, o.file, o.statement), "RegistryMismatch");
  await rejects(checkEntry({ ...ctx, chainId: 8453n }, e, o.file, o.statement), "RegistryMismatch");
  const other = clone(o.statement);
  other.chainId = 8453n;
  assert.throws(() => decodeStatement(Buffer.from(FILE1.replace("eip155:1/erc20:", "eip155:8453/erc20:"))), (x: unknown) => (x as IncomeError).code === "RegistryMismatch");
  // the entry against the file
  for (const bad of [{ agentId: AGENT + 1n }, { client: OTHER }, { value: 1n }, { valueDecimals: 18 }, { tag1: "starred" }, { tag2: "x402" }]) {
    await rejects(checkEntry(ctx, { ...e, ...bad }, o.file, o.statement), "EntryMismatch");
  }
  await rejects(checkEntry(ctx, { ...e, revoked: true }, o.file, o.statement), "Revoked");
  const d18 = history().setDecimals(ASSET, 18);
  await rejects(checkEntry(ctxOf(d18), e, o.file, o.statement), "WrongDecimals");
  const d0 = history().setDecimals(ASSET, null);
  await rejects(checkEntry(ctxOf(d0), e, o.file, o.statement), "WrongDecimals");
  // a file whose v is any other value, a duplicate key, another spelling of a number, a number of 2^53
  assert.throws(() => decodeStatement(Buffer.from(FILE1.replace('"v":"erc8004-income/v1"', '"v":"erc8004-income/v2"'))), (x: unknown) => (x as IncomeError).code === "Malformed");
  assert.throws(() => decodeStatement(Buffer.from(FILE1.replace('"payers":4,', '"payers":4,"payers":4,'))), (x: unknown) => ["NotCanonical", "Malformed"].includes((x as IncomeError).code));
  assert.throws(() => decodeStatement(Buffer.from(FILE1.replace('"payers":4', '"payers":4.0'))), (x: unknown) => (x as IncomeError).code === "NotCanonical");
  assert.throws(() => decodeStatement(Buffer.from(FILE1.replace('"since":26000000', '"since":9007199254740992'))), (x: unknown) => (x as IncomeError).code === "NumberTooLarge");
  assert.throws(() => decodeStatement(new Uint8Array([0xff, 0xfe])), (x: unknown) => (x as IncomeError).code === "NotUtf8");
});

test("the writer's entries: every index from 1 to getLastIndex once; a rating between statements is accepted", async () => {
  const h = history();
  const o = await outputs(h, 2);
  const c = chainFrom(h, o);
  h.setLastIndex(WRITER, 3n);
  await rejects(readChain(ctxOf(h), c, false), "IndexGap");
  h.setLastIndex(WRITER, 2n);
  await rejects(readChain(ctxOf(h), { ...c, entries: [c.entries[0], { ...c.entries[1], feedbackIndex: 3n }] }, false), "IndexGap");
  await rejects(readChain(ctxOf(h), { ...c, entries: [c.entries[0], { ...c.entries[1], feedbackIndex: 1n }] }, false), "IndexGap");
  await rejects(readChain(ctxOf(h), { ...c, entries: [c.entries[0], { ...c.entries[1], client: OTHER }] }, false), "EntryMismatch");
  // a second seq 1 at index 2
  const dup = { ...c, entries: [c.entries[0], { ...c.entries[0], feedbackIndex: 2n }], files: [c.files[0], c.files[0]], statements: [c.statements[0], c.statements[0]] };
  await rejects(readChain(ctxOf(h), dup, false), "SeqGap");
  // a rating at index 2, between seq 1 and seq 2
  const rating: FeedbackEntry = { agentId: AGENT, client: WRITER, feedbackIndex: 2n, value: 87n, valueDecimals: 0, tag1: "starred", tag2: "", feedbackURI: "", feedbackHash: ZeroHash, blockNumber: 26000001n, revoked: false };
  const withRating = { ...c, entries: [c.entries[0], rating, { ...c.entries[1], feedbackIndex: 3n }], files: [c.files[0], null, c.files[1]], statements: [c.statements[0], null, c.statements[1]] };
  h.setLastIndex(WRITER, 3n);
  assert.equal((await readChain(ctxOf(h), withRating, true)).status, "Rebuilt");
  // a statement at index 2 whose URI is not its file: the entry decodes to nothing
  const garbled = chainOf(AGENT, WRITER, [c.entries[0], { ...c.entries[1], feedbackURI: DATA_URI_PREFIX + "e30=" }]);
  h.setLastIndex(WRITER, 2n);
  await assert.rejects(readChain(ctxOf(h), garbled, false), (e: unknown) => e instanceof IncomeError);
});

test("the chain of statements: seq, prev, back to back, constants, cumulative value", async () => {
  const h = history();
  transitions(h);
  const o = await outputs(h, 6);
  const ctx = ctxOf(h);
  const replace = (i: number, s: IncomeStatement): WriterChain => {
    const c = chainFrom(h, o);
    const { e, file } = signed(s, BigInt(i + 1), LAST + 1n);
    c.entries[i] = e;
    c.files[i] = file;
    c.statements[i] = s;
    return c;
  };
  const s1 = o[0].statement;
  await rejects(readChain(ctx, replace(0, { ...clone(s1), seq: 2n, prev: FILE2_HASH }), false), "SeqGap");
  await rejects(readChain(ctx, replace(0, { ...clone(s1), since: FIRST_BLOCK - 1n }), false), "NotBackToBack");
  await rejects(readChain(ctx, replace(0, { ...clone(s1), value: s1.amount + 1n }), false), "ValueNotCumulative");
  const s2 = o[1].statement;
  await rejects(readChain(ctx, replace(1, { ...clone(s2), seq: 3n }), false), "SeqGap");
  await rejects(readChain(ctx, replace(1, { ...clone(s2), prev: FILE2_HASH }), false), "PrevMismatch");
  await rejects(readChain(ctx, replace(1, { ...clone(s2), value: s2.value + 1n }), false), "ValueNotCumulative");
  await rejects(readChain(ctx, replace(1, { ...clone(s2), since: FIRST_BLOCK + 1n }), false), "ConstantChanged");
  await rejects(readChain(ctx, replace(1, { ...clone(s2), window: { ...s2.window, fromBlock: 26050001n } }), false), "NotBackToBack");
  await rejects(readChain(ctx, replace(1, { ...clone(s2), window: { ...s2.window, fromBlock: 26049999n } }), false), "NotBackToBack");
});

test("windows: start, end, change logs, state, posting block and toTime", async () => {
  const h = history();
  transitions(h);
  const o = await outputs(h, 6);
  const ctx = ctxOf(h);
  const [s1, , s3, s4, s5] = o.map((x) => x.statement);
  await checkWindow(ctx, s1, 26050000n);
  await rejects(checkWindow(ctx, s1, 26049999n), "PostedTooEarly");
  await rejects(checkWindow(ctx, { ...s1, window: { ...s1.window, toTime: s1.window.toTime + 1n } }, 26050000n), "WrongToTime");
  await rejects(checkWindow(ctx, { ...s5, window: { ...s5.window, fromLog: 6 } }, LAST + 1n), "BadWindowStart");
  await rejects(checkWindow(ctx, { ...s3, window: { ...s3.window, fromLog: 2 } }, LAST + 1n), "BadWindowStart");
  await rejects(checkWindow(ctx, { ...s3, window: { ...s3.window, toLog: 1 } }, LAST + 1n), "BadWindowEnd");
  await rejects(checkWindow(ctx, { ...s3, window: { ...s3.window, toBlock: 26099999n, toLog: null, toTime: time(26099999n) } }, LAST + 1n), "BadWindowEnd");
  await rejects(checkWindow(ctx, { ...s3, window: { ...s3.window, toLog: null } }, LAST + 1n), "ChangeInsideWindow");
  // seq 4 starting at log 0 of block 26100005, which would count the 7000 under W2
  await rejects(checkWindow(ctx, { ...s4, window: { ...s4.window, fromLog: 0 } }, LAST + 1n), "ChangeInsideWindow");
  await rejects(checkWindow(ctx, { ...s1, owner: OTHER }, 26050000n), "OwnerMismatch");
  await rejects(checkWindow(ctx, { ...s1, payTo: OTHER }, 26050000n), "PayToMismatch");
  await rejects(checkWindow(ctx, { ...s4, payTo: PAY_TO }, LAST + 1n), "PayToMismatch");
  await rejects(checkWindow(ctx, { ...s3, payTo: NEW_WALLET }, LAST + 1n), "PayToMismatch");
  await rejects(checkWindow(ctx, { ...s5, count: 1n, root: LEAVES[0] }, LAST + 1n), "PaymentsWithoutPayTo");
  await rejects(checkWindow(ctx, { ...s1, root: ZeroHash }, 26050000n), "RootCountMismatch");
  await rejects(checkWindow(ctx, { ...o[1].statement, root: ROOT }, LAST + 1n), "RootCountMismatch");
  // before the agent was registered
  await rejects(checkWindow(ctx, { ...s1, window: { fromBlock: 25980000n, fromLog: 0, toBlock: 25980010n, toLog: null, toTime: time(25980010n) } }, 26050000n), "NoOwner");
  // the registry unset the wallet without a log
  const quiet = history();
  quiet.setWallet(26030000n, 5, ZeroAddress, false);
  await rejects(checkWindow(ctxOf(quiet), s1, 26050000n), "StateChangedInWindow");
});

test("anchors are sampled against the token's logs (light); only a full read finds invented totals", async () => {
  const h = history();
  const [o] = await outputs(h, 1);
  const ctx = ctxOf(h);
  const s = o.statement;
  const withAnchor = (i: number, a: Partial<IncomeStatement["anchors"][number]>) => ({ ...clone(s), anchors: s.anchors.map((x, j) => (j === i ? { ...x, ...a } : x)) });
  await checkAnchors(ctx, s);
  await rejects(checkAnchors(ctx, withAnchor(0, { amount: 10001n })), "BadAnchor");
  await rejects(checkAnchors(ctx, withAnchor(0, { payer: P2 })), "BadAnchor");
  await rejects(checkAnchors(ctx, withAnchor(0, { tx: tx(0xff) })), "BadAnchor");
  await rejects(checkAnchors(ctx, withAnchor(0, { paidAt: s.anchors[0].paidAt + 1n })), "BadAnchor");
  await rejects(checkAnchors(ctx, { ...clone(s), anchors: [s.anchors[1], s.anchors[0], ...s.anchors.slice(2)] }), "BadAnchor");
  await rejects(checkAnchors(ctx, { ...clone(s), count: 4n }), "BadAnchor");
  await rejects(checkAnchors(ctx, withAnchor(0, { block: 26000500n, log: 2, payer: OWNER, amount: 500000n, tx: tx(0xa6), paidAt: time(26000500n) })), "BadAnchor");
  await rejects(checkAnchors(ctx, withAnchor(4, { log: 99 })), "BadAnchor");

  // seq 1 rewritten without P2's 2500: every light check passes, the full read fails
  const keep = (idx: number[], extra?: IncomeStatement["anchors"][number]) => {
    const leaves = idx.map((i) => o.leaves[i]);
    if (extra) leaves.splice(2, 0, extra);
    const t = clone(s);
    // anchors that pass every light check: all the leaves, or with the owner's top-up among them the latest two
    t.anchors = extra ? leaves.slice(-2) : leaves;
    t.count = BigInt(leaves.length);
    t.amount = leaves.reduce((x, l) => x + l.amount, 0n);
    t.value = t.amount;
    t.payers = BigInt(new Set(leaves.map((l) => l.payer)).size);
    t.root = merkleRoot(leaves.map((l) => leafHash(paymentOf(t, l))));
    return t;
  };
  const without = keep([0, 2, 3, 4]);
  const c1 = chainFrom(h, [o]);
  const { e, file } = signed(without, 1n, LAST + 1n);
  c1.entries[0] = e;
  c1.files[0] = file;
  c1.statements[0] = without;
  assert.equal((await readChain(ctx, c1, false)).status, "Sampled");
  await rejects(readChain(ctx, c1, true), "RebuildMismatch");
  // seq 1 with the owner's 500000 as a sixth leaf: light passes; full fails; the verifier refuses the owner's transfer
  const owners = { payer: OWNER, amount: 500000n, paidAt: time(26000500n), block: 26000500n, tx: tx(0xa6), log: 2 };
  const six = keep([0, 1, 2, 3, 4], owners);
  const c2 = chainFrom(h, [o]);
  const s6 = signed(six, 1n, LAST + 1n);
  c2.entries[0] = s6.e;
  c2.files[0] = s6.file;
  c2.statements[0] = six;
  assert.equal((await readChain(ctx, c2, false)).status, "Sampled");
  await rejects(readChain(ctx, c2, true), "RebuildMismatch");
  const sixLeaves = [0, 1].map((i) => o.leaves[i]).concat([owners], [2, 3, 4].map((i) => o.leaves[i])).map((l) => leafHash(paymentOf(six, l)));
  assert.ok(!verifyMembership(six.root, merkleProof(sixLeaves, 2), paymentOf(six, owners)));
  for (const i of [0, 1, 3, 4, 5]) assert.ok(verifyMembership(six.root, merkleProof(sixLeaves, i), paymentOf(six, i < 2 ? o.leaves[i] : o.leaves[i - 1])));
  // five payers, an amount one higher, another root, a count of six: full fails
  for (const bad of [{ payers: 5n }, { amount: s.amount + 1n, value: s.value + 1n }, { root: L01 }, { count: 6n }]) {
    const t = { ...clone(s), ...bad };
    const c = chainFrom(h, [o]);
    const x = signed(t, 1n, LAST + 1n);
    c.entries[0] = x.e;
    c.files[0] = x.file;
    c.statements[0] = t;
    await assert.rejects(readChain(ctx, c, true), (err: unknown) => err instanceof IncomeError);
  }
  // anchors that are the first four leaves instead of the latest
  const first4 = { ...clone(s), anchors: o.leaves.slice(0, 4) };
  const c3 = chainFrom(h, [o]);
  const f4 = signed(first4, 1n, LAST + 1n);
  c3.entries[0] = f4.e;
  c3.files[0] = f4.file;
  c3.statements[0] = first4;
  assert.equal((await readChain(ctx, c3, false)).status, "Sampled");
  await rejects(readChain(ctx, c3, true), "RebuildMismatch");
});

test("readAll fails a writer alone; incomeOf takes one chain, never a sum; the named writer", async () => {
  const h = history();
  const o = await outputs(h, 2);
  const good = chainFrom(h, o);
  const revoked = { ...good, entries: [good.entries[0], { ...good.entries[1], revoked: true }] };
  const [ok, failed] = await readAll(ctxOf(h), [good, revoked], true);
  assert.equal(ok.status, "Rebuilt");
  assert.equal(failed.status, "Failed");
  assert.match(failed.error ?? "", /^Revoked/);

  const r = (writer: string, status: IncomeResult["status"], throughBlock: bigint, value = 1072500n): IncomeResult => ({ status, writer, asset: ASSET, value, throughBlock, throughLog: null, throughTime: 0n });
  const W2 = getAddress("0x00000000000000000000000000000000000000C2");
  assert.equal(incomeOf([r(WRITER, "Rebuilt", 1n), r(W2, "Rebuilt", 1n)], ASSET, [ASSET]).value, 1072500n);
  assert.equal(incomeOf([r(WRITER, "Sampled", 9n, 1n), r(W2, "Rebuilt", 1n, 2n)], ASSET, [ASSET]).writer, W2);
  assert.equal(incomeOf([r(WRITER, "Rebuilt", 5n, 1n), r(W2, "Rebuilt", 9n, 2n)], ASSET, [ASSET]).writer, W2);
  assert.equal(incomeOf([r(WRITER, "Sampled", 5n)], ASSET, [ASSET]).status, "Sampled");
  assert.equal(incomeOf([], ASSET, [ASSET]).status, "NoData");
  assert.equal(incomeOf([r(WRITER, "Failed", 5n)], ASSET, [ASSET]).status, "NoData");
  assert.equal(incomeOf([r(WRITER, "Rebuilt", 5n)], ASSET, [OTHER]).status, "AssetNotCounted");
  // with a named writer, its chain (even sampled) over another that is rebuilt and reaches further; no data without one
  assert.equal(incomeOf([r(WRITER, "Sampled", 5n, 1n), r(W2, "Rebuilt", 9n, 2n)], ASSET, [ASSET], WRITER).writer, WRITER);
  assert.equal(incomeOf([r(W2, "Rebuilt", 9n)], ASSET, [ASSET], WRITER).status, "NoData");

  // incomeWriter: unset, empty, 20 bytes, past 160 bits, the zero address, the owner; set; changed; the owner later
  const named = history();
  const ctx = ctxOf(named);
  const enc = (a: string) => AbiCoder.defaultAbiCoder().encode(["address"], [a]);
  assert.equal(await namedWriter(ctx, AGENT, 26000000n), ZeroAddress);
  named.setMetadata(26000001n, "incomeWriter", "0x");
  assert.equal(await namedWriter(ctx, AGENT, 26000001n), ZeroAddress);
  named.setMetadata(26000002n, "incomeWriter", WRITER.toLowerCase());
  assert.equal(await namedWriter(ctx, AGENT, 26000002n), ZeroAddress);
  named.setMetadata(26000003n, "incomeWriter", "0x01" + enc(WRITER).slice(4));
  assert.equal(await namedWriter(ctx, AGENT, 26000003n), ZeroAddress);
  named.setMetadata(26000004n, "incomeWriter", enc(ZeroAddress));
  assert.equal(await namedWriter(ctx, AGENT, 26000004n), ZeroAddress);
  named.setMetadata(26000005n, "incomeWriter", enc(OWNER));
  assert.equal(await namedWriter(ctx, AGENT, 26000005n), ZeroAddress);
  named.setMetadata(26000006n, "incomeWriter", enc(WRITER));
  assert.equal(await namedWriter(ctx, AGENT, 26000005n), ZeroAddress);
  assert.equal(await namedWriter(ctx, AGENT, 26000006n), WRITER);
  named.setMetadata(26000007n, "incomeWriter", enc(W2));
  assert.equal(await namedWriter(ctx, AGENT, 26000007n), W2);
  named.setOwner(26000008n, 0, W2);
  assert.equal(await namedWriter(ctx, AGENT, 26000008n), ZeroAddress);
});

test("the payment on chain: Robinhood Chain agent 8811, a USDG transfer settled with transferWithAuthorization", async () => {
  const CHAIN = 4663n;
  const REG = getAddress("0x8004A169FB4a3325136EB29fA0ceB6D2e539a432");
  const USDG = getAddress("0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168");
  const OWN = getAddress("0xF5858D7Ea59b4fB176925Df77D332a43e786Bb65");
  const PAYER = getAddress("0x33d6112f2F3BCD2a476bD9C13208E4C632bE2d0a");
  const TX = "0x1921a861077692f32b64812f811c7afc3c400822d11fb7ae4883a1ade48ea601";
  const BLOCK = 94630540n;
  const TIME = 1792621780n;
  const LEAF = "0xf87837f67578cc0593869d5409d2310e50e12de8c3da89b92a5e6cd45805b12f";
  const p: IncomePayment = { chainId: CHAIN, asset: USDG, agentId: 8811n, owner: OWN, payer: PAYER, payTo: OWN, amount: 1000000n, paidAt: TIME, txHash: TX, logIndex: 2 };
  assert.equal(leafHash(p), LEAF);
  assert.ok(verifyMembership(LEAF, [], p));
  assert.ok(!verifyMembership(leafHash({ ...p, payer: OWN }), [], { ...p, payer: OWN }));
  // the recorded chain: the mint at (89385625, 1), the wallet set to the owner at (89385625, 4), and USDG into it
  const h = new MemoryHistory(REG, 8811n, BLOCK, TIME);
  h.setOwner(89385625n, 1, OWN).setWallet(89385625n, 4, OWN).setDecimals(USDG, 6);
  const ins: [bigint, number, string, string, bigint][] = [
    [89378384n, 2, "0xe75c96886834149d0368178c2135cc987076b8c2d94638128c8c0fb7d7ffc386", "0x0552337817d59C06637E3171C0eeCbf8a0822ce3", 5000000n],
    [89386907n, 11, "0xc3fcc071fb377a33da84e670fa8368a5f5aebcbd79b3fded3d8ce39185a02ddb", "0x52e65B17fB6E5BA00Ed806f37Afcd2DaA50271Ca", 50247n],
    [91905615n, 36, "0x40ccb26debacf2e71e295df2490986d10d984be27d6e8175c0db350825459c8b", PAYER, 2000000n],
    [BLOCK, 2, TX, PAYER, 1000000n],
    [95400812n, 5, "0x6dfa2cc966161e19aacc9c5c22f8d926209b0d63cbb9905cbc064713762b4d93", "0x281210097f0de7A8FB6F87310AF0f089c9C8DE21", 5000000n],
  ];
  for (const [b, l, t, from, v] of ins) h.addTransfer(USDG, b, l, t, getAddress(from), OWN, v);
  const out = await writeFirst(h, { chainId: CHAIN, identityRegistry: REG, agentId: 8811n, writer: WRITER, asset: USDG, decimals: 6, lastBlock: BLOCK, createdAt: TIME + 3600n, anchors: 5 }, BLOCK);
  const s = out.statement;
  assert.deepEqual([s.window.fromBlock, s.window.fromLog, s.window.toBlock, s.window.toLog, s.window.toTime], [BLOCK, 0, BLOCK, null, TIME]);
  assert.deepEqual([s.owner, s.payTo, s.count, s.amount, s.payers, s.value, s.root], [OWN, OWN, 1n, 1000000n, 1n, 1000000n, LEAF]);
  assert.deepEqual([s.anchors[0].payer, s.anchors[0].tx, s.anchors[0].log, s.anchors[0].paidAt], [PAYER, TX, 2, TIME]);
  // no window starts before the mint
  await rejects(writeFirst(h, { chainId: CHAIN, identityRegistry: REG, agentId: 8811n, writer: WRITER, asset: USDG, decimals: 6, lastBlock: 89378384n, createdAt: TIME, anchors: 5 }, 89378384n), "NoOwner");
});

test("a file round-trips; a statement entry the URI of which is not its file is reported with the rule that failed", async () => {
  const h = history();
  const [o] = await outputs(h, 1);
  const c = chainOf(AGENT, WRITER, [entryOf(o, 1n, 26050000n)]);
  assert.equal(c.statements[0]?.root, ROOT);
  const bad = chainOf(AGENT, WRITER, [{ ...entryOf(o, 1n, 26050000n), feedbackURI: "data:text/plain," + FILE1 }]);
  h.setLastIndex(WRITER, 1n);
  await rejects(readChain(ctxOf(h), bad, false), "NotDataURI");
  assert.equal(keccak256(toUtf8Bytes(FILE1)), FILE1_HASH);
});
