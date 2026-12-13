import { Contract, Interface, TypedDataEncoder, ZeroHash, getAddress, parseUnits } from "ethers";
import { accountRef, dataUriJcs, keccakJcs } from "../core/canonical.js";
import { ERC20_ABI, INCOME_VERIFIER_ABI, entriesOf } from "../core/income-chain.js";
import { IDENTITY_AUTH_ABI, paymentTuple } from "../core/income-world.js";
import { INCOME_TAG1, INCOME_TAG2, chainOf, dataURI, decodeStatement, encodeStatement, fileHash, fileOfURI, leafHashes, merkleProof, paymentOf, rebuild, writeFirst, writeNext, type IncomeStatement, type TransferLog } from "../core/income.js";
import { FOGA_POLICY_ID, assetCarryOverPosting, assetQuantityOf, assetTransferPosting, authorizationDocument, carryOverPosting, citationFor, gasPosting, journalOf, namedAsset, periodBounds, periodOf, resolveCellJournal, streamDescriptor, streamInput, type StreamContext, type UnitBinding } from "../core/ledger.js";
import type { JournalPosting } from "../core/atb-resolve.js";
import { Cell } from "../kernel/cell.js";
import { INCOME } from "../world/plan.js";
import { operatorScope } from "./operator-scope.js";
import type { Genesis } from "./scenario.js";

/**
 * T13 — an agent's income, stated and read (ERC-8458, 3.2.0; docs/income.md), as 3.2.0's review asked it be integrated.
 *  (0) The world carries statements: its Reputation Registry is bound to its identity registry, which answers for an
 *      agent's permissions, and its verifier answers ERC-8458's interface.
 *  (1) C's agent was registered through C's account, so its wallet is the account. The Reputation Registry refuses an
 *      entry about the agent from its owner (the account) and from an operator the owner approves.
 *  (2) C's owner opens C's books under FOGA's policy @4, naming the world's test asset: the account's balance of it is
 *      carried in.
 *  (3) C is paid in the asset by two payers; C pays one of them back. B's owner opens B's writer pair; B, which holds
 *      no permission over C's agent, writes its first statement about it through its account.
 *  (4) C's owner names B the agent's income writer (a preferred writer, not a certification); a reader reads B's chain
 *      light (the writer's claim, sampled) and full (rebuilt from the token's logs).
 *  (5) More payments and a mint; B writes the next statement, chained to the first. W proves one payment against its
 *      root through the verifier (membership only: the transaction leaves the public PaymentProven record).
 *  (6) A stranger writes a statement about C's agent that inflates what it received: the default read ignores it (the
 *      agent names B), a read of every writer finds it failing the rebuild. B's own agent has no statement: no data,
 *      never zero.
 *  (7) A-prime's agent lost its wallet when A transferred it (T9): A-prime's owner sets it to A-prime's account with the
 *      account's own ERC-1271 signature.
 *  (8) C's operator closes C's first period: every transfer of the asset is a quantity in 1400 with no amount, recorded
 *      once; a receipt B's statements count cites the statement; the quantity reconciles to the account's balance; no
 *      token posting is income. C's economic completeness, as the ERC-8523 registry computes it, is what it was before
 *      any statement existed.
 */
export async function t13(g: Genesis): Promise<void> {
  const k = g.kernel;
  const W = "W";
  const names = [
    "income.applicable", "income.wallet.registered", "income.self.refused", "income.operator.refused", "atb.assets.opened", "income.written", "income.named",
    "income.light", "income.chained", "income.full", "income.proven", "income.planted.ignored", "income.planted.failed", "income.noData", "income.wallet.set",
    "atb.assets.cited", "atb.assets.reconciled", "atb.assets.notIncome", "atb.assets.close", "income.economic.unchanged",
  ];
  const income = k.income;
  if (!income.available) {
    for (const n of names) g.skipped("T13", n, "the world has no ERC-8004 Reputation Registry: ERC-8458 does not apply to it");
    return;
  }
  if (!g.world.has(INCOME.testAsset) || !k.books.available) {
    for (const n of names) g.skipped("T13", n, "the world has no test asset (a local world's: a public world pays agents in no token of FOGA's) or no ERC-8548 registry");
    return;
  }
  const chainId = g.chainId;
  const B = g.cell("B");
  const C = g.cell("C");
  const books = k.books;
  const t = g.timing.t12;
  const agentB = BigInt(k.requireFact<string>("T1.B.agentId"));
  const agentC = BigInt(k.requireFact<string>("T1.C.agentId"));
  const assetAddress = getAddress(g.world.address(INCOME.testAsset));
  const tokenIface = new Interface([...ERC20_ABI, "function mint(address to, uint256 value)"]);
  const token = new Contract(assetAddress, tokenIface, g.world.provider);
  const decimals = Number(await token.decimals());
  const units = (n: string) => parseUnits(n, decimals);
  const asset = namedAsset(chainId, assetAddress, decimals);
  const reputation = income.reputationAddress;
  const identityIface = new Interface(IDENTITY_AUTH_ABI);
  const fromBlock = BigInt(g.world.file.contracts["reputation8004"]?.block ?? 0);
  // C's economic completeness before any statement exists (ERC-8523), to hold the one after it against
  const accfC = k.fact<{ unitId: string; policyId: string }>("accf.C.unit");
  const economicBefore = accfC && k.completeness.available ? await k.memo("T13.accf.C.before", async () => { const e = await k.completeness.evaluate(accfC.unitId, accfC.policyId); return { economic: e.axisNames[2], complete: e.cellComplete }; }) : null;

  // --- (0) the world carries statements
  const appl = await income.applicability();
  g.check("T13", "income.applicable", appl.applicable && appl.verifier === true, `the Reputation Registry ${reputation} is bound to the identity registry (${appl.bound}), which answers isAuthorizedOrOwner (${appl.permissions}); the verifier answers ${"0xcc3df75f"} (${appl.verifier})`);

  // --- (1) C's agent: its wallet is the account; its owner and an operator of its owner are refused
  const walletC = getAddress(await income.identity().getAgentWallet(agentC));
  g.check("T13", "income.wallet.registered", walletC === getAddress(C.address), `getAgentWallet(agent ${agentC}) = ${walletC}: an agent registered through its account starts with the account as its wallet (the official registry's register)`);
  const probe = income.reputation().interface.encodeFunctionData("giveFeedback", [agentC, 1n, 0, INCOME_TAG1, INCOME_TAG2, "", "data:,", ZeroHash]);
  const bySelf = await g.wouldRevertCall(C.address, reputation, probe);
  g.check("T13", "income.self.refused", bySelf !== null && /Self-feedback/.test(bySelf), `an entry about agent ${agentC} from its owner, C's account, reverts: ${bySelf}`);
  const opC = C.operatorAddress;
  // a replayed run finds the approval granted and withdrawn already: the refusal under it cannot be remade without sending
  const withdrawn = k.store.get("T13.C.revokeOperator")?.status === "confirmed";
  await C.execute("T13.C.approveOperator", income.identityAddress, identityIface.encodeFunctionData("setApprovalForAll", [opC, true]), { by: "owner" });
  const byOperator = withdrawn ? null : await g.wouldRevertCall(opC, reputation, probe);
  await C.execute("T13.C.revokeOperator", income.identityAddress, identityIface.encodeFunctionData("setApprovalForAll", [opC, false]), { by: "owner" });
  const restored = !(await income.identity().isApprovedForAll(C.address, opC));
  if (withdrawn) g.skipped("T13", "income.operator.refused", "replayed run: the state was changed later by T13.C.revokeOperator (the operator's approval was granted and withdrawn when the run was made)");
  else g.check("T13", "income.operator.refused", byOperator !== null && /Self-feedback/.test(byOperator) && restored, `with C's operator ${opC} approved for all of the account's agents, its entry reverts too: ${byOperator}; the approval withdrawn again`);

  // --- (2) C's books under @4, naming the test asset; the account holds some of it already
  await k.call("T13.asset.mint.W", W, assetAddress, tokenIface, "mint", [k.address(W), units("20000")]);
  await k.call("T13.asset.mint.J1", W, assetAddress, tokenIface, "mint", [k.address("J1"), units("5000")]);
  await k.call("T13.asset.mint.C", W, assetAddress, tokenIface, "mint", [C.address, units("1000")]);
  const unitId = BigInt(k.requireFact<string>("T1.C.unitId"));
  const unitVersion = await k.units.latestVersion(unitId);
  const boundaryHash = (await k.units.versionOf(unitId, unitVersion)).boundaryHash;
  const unit: UnitBinding = { unitRegistry: k.units.registryAddress, unitId, unitVersion, boundaryHash };
  const openedFrom = await k.memo<number>("T13.atb.openedFrom", async () => await k.blockTimestamp());
  const periodSeconds = t.ledgerPeriod;
  const descriptor = streamDescriptor({ chainId, issuer: C.address, unit, openedFrom, periodSeconds, policyId: FOGA_POLICY_ID, assets: [asset] });
  const authDoc = authorizationDocument({ chainId, issuer: C.address, unit, validFrom: openedFrom });
  const opened = await C.execute("T13.C.atb.open", books.registryAddress, books.encodeOpenStream(streamInput({ chainId, issuer: C.address, unit, openedFrom, periodSeconds, authorizationURI: dataUriJcs(authDoc), descriptorURI: dataUriJcs(descriptor), policyId: FOGA_POLICY_ID })), { by: "owner" });
  const streamId = books.streamIdFromReceipt(opened.receipt);
  const openBlock = opened.receipt.blockNumber as number;
  const openAt = Number((await g.world.provider.getBlock(openBlock))!.timestamp);
  const carried = BigInt(await token.balanceOf(C.address, { blockTag: openBlock }));
  const stream = await books.stream(streamId);
  g.check("T13", "atb.assets.opened", stream.policyId === FOGA_POLICY_ID && getAddress(stream.issuer) === getAddress(C.address) && JSON.stringify((descriptor as { assets: unknown[] }).assets) === JSON.stringify([{ asset: asset.identifier, series: asset.alias, decimals }]) && carried === units("1000"), `stream ${streamId}: C's account the issuer, FOGA's policy @4 ${FOGA_POLICY_ID.slice(0, 10)}…; the descriptor names ${asset.identifier}; the account held ${carried} of it at the opening block, carried in`);
  const ctx: StreamContext = { chainId, issuer: C.address, streamId, unit, openedFrom, periodSeconds, authorizationHash: keccakJcs(authDoc), policyId: FOGA_POLICY_ID, assets: [asset] };

  // --- (3) payments; B's writer pair; B's first statement about C's agent
  await k.call("T13.pay.W.1", W, assetAddress, tokenIface, "transfer", [C.address, units("250")]);
  await k.call("T13.pay.J1.1", "J1", assetAddress, tokenIface, "transfer", [C.address, units("400")]);
  await k.call("T13.pay.W.2", W, assetAddress, tokenIface, "transfer", [C.address, units("100")]);
  await C.execute("T13.C.payBack", assetAddress, tokenIface.encodeFunctionData("transfer", [k.address(W), units("50")]), { by: "owner" });
  const writerScope = operatorScope(k, ["income-writer"]);
  await B.admin("T13.B.scope", "setOperatorAllowedBatch", [writerScope.targets, writerScope.selectors, true]);
  const since = BigInt(openBlock + 1);
  const writerInput = async (writer: string) => {
    const head = BigInt(await g.world.provider.getBlockNumber());
    const createdAt = BigInt((await g.world.provider.getBlock(Number(head)))!.timestamp);
    return { h: income.history(head), input: { chainId: BigInt(chainId), identityRegistry: income.identityAddress, agentId: agentC, writer: getAddress(writer), asset: assetAddress, decimals, lastBlock: head, createdAt, anchors: 5 } };
  };
  const first = await k.memo<{ uri: string; hash: string }>("T13.B.seq1.plan", async () => {
    const { h, input } = await writerInput(B.address);
    const out = await writeFirst(h, input, since);
    return { uri: out.feedbackURI, hash: out.feedbackHash };
  });
  const s1 = statementOf(first.uri);
  await B.execute("T13.B.income.seq1", reputation, income.reputation().interface.encodeFunctionData("giveFeedback", [agentC, s1.value, s1.decimals, INCOME_TAG1, INCOME_TAG2, "", first.uri, first.hash]));
  g.check("T13", "income.written", s1.seq === 1n && s1.count === 3n && s1.amount === units("750") && s1.payers === 2n && getAddress(s1.payTo) === getAddress(C.address), `B's account wrote seq 1 about agent ${agentC}: blocks ${s1.window.fromBlock}-${s1.window.toBlock}, ${s1.count} payments from ${s1.payers} payers, ${s1.amount} received at the account (C's payment back is no payment), value ${s1.value}`);

  // --- (4) C's owner names B; light and full reads
  const naming = await C.execute("T13.C.income.name", income.identityAddress, income.encodeNameWriter(agentC, B.address), { by: "owner" });
  // the light read is pinned to the block of the naming, when seq 1 was the writer's last statement: a replayed run remakes it
  const namedAt = BigInt(naming.receipt.blockNumber);
  const named = await income.namedWriter(agentC, BigInt(await g.world.provider.getBlockNumber()));
  g.check("T13", "income.named", getAddress(named) === getAddress(B.address), `getMetadata(agent ${agentC}, incomeWriter) names ${named}: the writer a reader reads first — a preference of the agent's owner, not a certification`);
  const light = await income.read({ agentId: agentC, asset: assetAddress, full: false, fromBlock, pin: namedAt });
  g.check("T13", "income.light", light.income.status === "Sampled" && light.income.value === units("750") && light.writersRead.length === 1 && getAddress(light.writersRead[0]) === getAddress(B.address), `a light read of agent ${agentC} at block ${namedAt}: ${light.income.status}, ${light.income.value} through block ${light.income.throughBlock} — the named writer's claim, its anchors sampled against the token's logs`);

  // --- (5) the next statement, chained; a payment proven through the verifier
  await k.call("T13.pay.J1.2", "J1", assetAddress, tokenIface, "transfer", [C.address, units("300")]);
  await k.call("T13.asset.mint.C2", W, assetAddress, tokenIface, "mint", [C.address, units("500")]);
  const second = await k.memo<{ uri: string; hash: string }>("T13.B.seq2.plan", async () => {
    const { h, input } = await writerInput(B.address);
    const out = await writeNext(h, input, s1, first.hash);
    return { uri: out.feedbackURI, hash: out.feedbackHash };
  });
  const s2 = statementOf(second.uri);
  await B.execute("T13.B.income.seq2", reputation, income.reputation().interface.encodeFunctionData("giveFeedback", [agentC, s2.value, s2.decimals, INCOME_TAG1, INCOME_TAG2, "", second.uri, second.hash]));
  g.check("T13", "income.chained", s2.seq === 2n && s2.prev.toLowerCase() === first.hash.toLowerCase() && s2.count === 1n && s2.value === units("1050"), `seq 2 chained to seq 1 (prev ${s2.prev.slice(0, 10)}…): 1 payment of ${s2.amount} (the mint is no payment), cumulative value ${s2.value}`);
  const full = await income.read({ agentId: agentC, asset: assetAddress, full: true, fromBlock });
  g.check("T13", "income.full", full.income.status === "Rebuilt" && full.income.value === units("1050") && full.income.statements === 2, `a full read of agent ${agentC}: ${full.income.status}, ${full.income.value} — both windows rebuilt from the token's and the identity registry's logs`);
  const head2 = BigInt(await g.world.provider.getBlockNumber());
  const leaves = await rebuild(income.readerContext(head2), s2);
  const proof = merkleProof(leafHashes(s2, leaves), 0);
  const payment = paymentOf(s2, leaves[0]);
  const proven = await k.call("T13.W.income.prove", W, income.verifierAddress, new Interface(INCOME_VERIFIER_ABI), "verifyPayment", [s2.root, proof, paymentTuple(payment)]);
  const verifierIface = new Interface(INCOME_VERIFIER_ABI);
  const provenLog = (proven.receipt.logs as readonly { address: string; topics: readonly string[]; data: string }[]).map((l) => (getAddress(l.address) === getAddress(income.verifierAddress) ? verifierIface.parseLog({ topics: [...l.topics], data: l.data }) : null)).find((x) => x !== null) ?? null;
  g.check("T13", "income.proven", Boolean(provenLog) && provenLog!.name === "PaymentProven" && BigInt(provenLog!.args.agentId) === agentC && String(provenLog!.args.root).toLowerCase() === s2.root.toLowerCase(), `W proved J1's payment ${payment.txHash.slice(0, 10)}… (log ${payment.logIndex}) a leaf of seq 2's root ${s2.root.slice(0, 10)}…: PaymentProven recorded — membership only, nothing about the root`);

  // --- (6) a planted statement; no data
  const planted = await k.memo<{ uri: string; hash: string; value: string }>("T13.E.planted.plan", async () => {
    const { h, input } = await writerInput(k.address("E"));
    const honest = await writeFirst(h, input, since);
    const inflated: IncomeStatement = { ...honest.statement, amount: honest.statement.amount * 10n, value: honest.statement.value * 10n };
    const file = encodeStatement(inflated);
    return { uri: dataURI(file), hash: fileHash(file), value: inflated.value.toString() };
  });
  const fake = statementOf(planted.uri);
  await k.call("T13.E.income.planted", "E", reputation, income.reputation().interface, "giveFeedback", [agentC, fake.value, fake.decimals, INCOME_TAG1, INCOME_TAG2, "", planted.uri, planted.hash]);
  const byDefault = await income.read({ agentId: agentC, asset: assetAddress, full: false, fromBlock });
  g.check("T13", "income.planted.ignored", byDefault.writersRead.length === 1 && getAddress(byDefault.writersRead[0]) === getAddress(B.address) && byDefault.income.value === units("1050"), `E's account wrote a statement about agent ${agentC} claiming ${planted.value}: the default read reads the named writer alone and reports ${byDefault.income.value}`);
  const every = await income.read({ agentId: agentC, asset: assetAddress, full: true, everyWriter: true, fromBlock });
  const eResult = every.results.find((r) => getAddress(r.writer) === getAddress(k.address("E")));
  g.check("T13", "income.planted.failed", eResult?.status === "Failed" && every.income.value === units("1050"), `read with every writer, E's chain is ${eResult?.status} (${eResult?.error}): its totals are not what the token's logs give; the agent's income stays the named writer's ${every.income.value}`);
  const none = await income.read({ agentId: agentB, asset: assetAddress, full: false, fromBlock });
  g.check("T13", "income.noData", none.income.status === "NoData" && none.writersRead.length === 0, `agent ${agentB} (B's) names no writer and no writer was asked: ${none.income.status} — no data, never zero income`);

  // --- (7) A-prime's wallet, set with the account's own signature
  const primeAddress = k.fact<string>("T9.Aprime.address");
  if (primeAddress) {
    const A0 = g.cell("A");
    const A = new Cell(k, "A-prime", primeAddress, { owner: A0.roles.owner, operator: A0.roles.operator, guardian: k.address("G") });
    const agentA = BigInt(k.requireFact<string>("T1.A.agentId"));
    const before = getAddress(await income.identity().getAgentWallet(agentA));
    if (before !== getAddress(A.address)) {
      const d = await income.identity().eip712Domain();
      const deadline = BigInt(await k.blockTimestamp()) + 240n;
      const digest = TypedDataEncoder.hash({ name: d.name, version: d.version, chainId, verifyingContract: income.identityAddress }, { AgentWalletSet: [{ name: "agentId", type: "uint256" }, { name: "newWallet", type: "address" }, { name: "owner", type: "address" }, { name: "deadline", type: "uint256" }] }, { agentId: agentA, newWallet: A.address, owner: A.address, deadline });
      const signature = k.signer(A0.roles.owner).signingKey.sign(digest).serialized;
      await A.execute("T13.Aprime.income.wallet", income.identityAddress, identityIface.encodeFunctionData("setAgentWallet", [agentA, A.address, deadline, signature]), { by: "owner" });
    }
    const after = getAddress(await income.identity().getAgentWallet(agentA));
    g.check("T13", "income.wallet.set", after === getAddress(A.address), `agent ${agentA}'s wallet, cleared when A transferred it (T9: was ${before}), is A-prime's account ${after}: set by its owner through the account, the account signing for itself (ERC-1271)`);
  } else g.skipped("T13", "income.wallet.set", "A-prime does not exist (T9 did not run)");

  // --- (8) C's first period: the asset's transfers as quantities, cited, reconciled, never income
  const p1 = periodBounds(1, openedFrom, periodSeconds);
  const nowP = await k.blockTimestamp();
  if (nowP < p1.end) await k.advanceTime(p1.end - nowP, `the end of C's first ledger period (${periodSeconds} s from ${openedFrom})`);
  const closing = await k.memo<{ wei: string; block: number; quantity: string }>("T13.atb.closing.1", async () => {
    const block = await g.world.provider.getBlockNumber();
    return { wei: (await g.world.provider.getBalance(C.address, block)).toString(), block, quantity: BigInt(await token.balanceOf(C.address, { blockTag: block })).toString() };
  });
  const timeOf = async (b: number) => Number((await g.world.provider.getBlock(b))!.timestamp);
  const openingWei = await g.world.provider.getBalance(C.address, openBlock);
  const postings: JournalPosting[] = [carryOverPosting({ chainId, at: openAt, period: 1, amountWei: openingWei, block: openBlock, account: C.address })];
  const carry = assetCarryOverPosting({ chainId, asset, at: openAt, period: 1, quantity: carried, block: openBlock, account: C.address });
  if (carry) postings.push(carry);
  const h = income.history(BigInt(closing.block));
  const moves: { t: TransferLog; direction: "in" | "out" }[] = [
    ...(await h.transferLogs(assetAddress, C.address, BigInt(openBlock + 1), BigInt(closing.block))).map((x) => ({ t: x, direction: "in" as const })),
    ...(await h.transferLogsFrom(assetAddress, C.address, BigInt(openBlock + 1), BigInt(closing.block))).map((x) => ({ t: x, direction: "out" as const })),
  ].sort((a, b) => (a.t.block === b.t.block ? a.t.log - b.t.log : a.t.block < b.t.block ? -1 : 1));
  const entries = await entriesOf(h, reputation, agentC, B.address, fromBlock, BigInt(closing.block));
  const chain = chainOf(agentC, B.address, entries);
  const namedStatements = { reputation, agentId: agentC, writer: getAddress(B.address), statements: chain.statements.map((st, i) => (st ? { s: st, feedbackIndex: chain.entries[i].feedbackIndex } : null)).filter((x): x is { s: IncomeStatement; feedbackIndex: bigint } => x !== null) };
  for (const { t: x, direction } of moves) {
    const at = await timeOf(Number(x.block));
    postings.push(assetTransferPosting({ chainId, asset, at, period: periodOf(at, openedFrom, periodSeconds), direction, quantity: x.value, tx: x.tx, log: x.log, counterparty: accountRef(chainId, direction === "in" ? x.from : x.to), statement: direction === "in" ? citationFor(namedStatements, asset, C.address, x) : undefined }));
  }
  // gas, once per transaction, paid by C's keys and settled by its owner
  const txs: { tx: string; wei: bigint }[] = [];
  for (const op of k.store.all().filter((o) => o.key.startsWith("T13.C.") && o.status === "confirmed" && o.gasCostWei !== null && o.block !== null)) {
    const at = await timeOf(op.block!);
    if (at >= p1.start && at < p1.end) txs.push({ tx: op.txHash!, wei: op.gasCostWei! });
  }
  const gp = gasPosting({ chainId, ref: "gas-1", at: p1.end - 1, period: 1, txs, payer: accountRef(chainId, C.ownerAddress) });
  if (gp) postings.push(gp);
  const bookCash = postings.reduce((a, p) => a + (p.amounts ?? []).filter((l) => l.account === "1000").reduce((x, l) => x + BigInt(l.amount.slice(1)), 0n), 0n);
  const bookQty = assetQuantityOf(postings, asset);
  const journal = journalOf(ctx, postings, [{ period: 1, periodEnd: p1.end, activity: "active" }]);
  const resolved = resolveCellJournal(journal);
  if (resolved.violations.length) throw new Error(`T13: C's journal breaks ATB's rules: ${JSON.stringify(resolved.violations)}`);
  const close1 = resolved.closes[0];
  const receipts = postings.filter((p) => p.ref.startsWith("receipt-"));
  const cites = (p: JournalPosting) => ((p.evidence ?? []) as { ref: string }[]).find((e) => /ERC-8458 statement/.test(e.ref))?.ref ?? null;
  const citedSeq = receipts.map((p) => { const m = /feedback (\d+), seq (\d+)/.exec(cites(p) ?? ""); return m ? Number(m[2]) : 0; });
  g.check("T13", "atb.assets.cited", receipts.length === 5 && JSON.stringify(citedSeq) === JSON.stringify([1, 1, 1, 2, 0]) && postings.filter((p) => p.ref.startsWith("payment-")).every((p) => cites(p) === null), `C's five receipts of the asset each a quantity in 1400; the four B's statements count cite them (seq ${citedSeq.join(", ")}), the mint none; C's payment back cites nothing`);
  g.check("T13", "atb.assets.reconciled", bookQty === BigInt(closing.quantity) && BigInt(closing.wei) === bookCash, `the asset's quantity in the books (${bookQty}: ${carried} carried in, the receipts, the payment back) is the account's balanceOf at block ${closing.block} (${closing.quantity}); the cash account reconciles too (${bookCash} wei)`);
  const tokenPostings = postings.filter((p) => (p.quantities ?? []).some((q) => q.account === "1400"));
  g.check("T13", "atb.assets.notIncome", tokenPostings.length === 7 && tokenPostings.every((p) => !(p.amounts ?? []).length && (p.measurement as { status?: string } | undefined)?.status === "gap") && !postings.some((p) => (p.amounts ?? []).some((a) => a.account === "4000")), `${tokenPostings.length} postings of the asset, none with an amount (each discloses its measurement gap: no price is read); nothing credits task income (4000): a receipt, and a statement of it, is evidence of receipts, not income`);
  const confirmed = await C.execute("T13.C.atb.close.1", books.registryAddress, books.encodeClosePeriod(close1, dataUriJcs(close1.document)));
  const onchain = books.closeHashFromReceipt(confirmed.receipt);
  const computed = await books.computeCloseHash(close1, dataUriJcs(close1.document));
  g.check("T13", "atb.assets.close", onchain === close1.closeHash && computed === close1.closeHash, `C's operator closed period 1 through the account: close hash ${onchain.slice(0, 10)}… = the journal's (${close1.tables.postingCount} postings, the quantity register holding ${asset.identifier})`);
  if (economicBefore && accfC) {
    const e = await k.completeness.evaluate(accfC.unitId, accfC.policyId);
    g.check("T13", "income.economic.unchanged", e.axisNames[2] === economicBefore.economic && e.cellComplete === economicBefore.complete, `C's economic axis under its own policy is ${e.axisNames[2]} as before any statement (${economicBefore.economic}); cell-complete ${e.cellComplete}: statements about an agent do not make its economic completeness hold`);
  } else g.skipped("T13", "income.economic.unchanged", "C has no ERC-8523 unit in this store (T1 ran without the completeness registry)");
  k.setFact("T13.income", { agentC: agentC.toString(), asset: assetAddress, streamId: streamId.toString(), seq1: first.hash, seq2: second.hash, planted: planted.hash, close: onchain });
}

/** The statement an entry's data: URI carries (a file this step wrote: canonical, within the ERC's limits). */
function statementOf(uri: string): IncomeStatement {
  return decodeStatement(fileOfURI(uri));
}
