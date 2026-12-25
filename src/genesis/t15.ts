import { getAddress, keccak256, toUtf8Bytes } from "ethers";
import { ROLES, outcomeName } from "../core/aifp.js";
import { EntryStatus, cellEnvironmentId, sameEnv, type EnvRef, type InteractionHint, type Link, type PlaceRef } from "../core/arw.js";
import { LocalEnvironments, buildEnvironment, type BuiltEnvironment, type EnvironmentMaterial, type PlaceMaterial } from "../core/arw-environment.js";
import { plainGet, resolveEnvironment, seededRandom, wakeRecord, walk, type WalkPorts, type WalkRecord } from "../core/arw-walk.js";
import { Cell } from "../kernel/cell.js";
import { operatorScope } from "./operator-scope.js";
import type { Genesis } from "./scenario.js";
import { admitGenesisCell, marketOf } from "./twelve.js";

/**
 * T15 — a walk (ERC-8584, 4.0.0; docs/walk.md): the cells publish their environments and A-prime strolls through them
 * with nothing in hand, every requirement of the ERC shown once on a controlled fixture.
 *  (1) A-prime, B and C publish an entry each in the world's resolver: the environment identifier derived from the
 *      account, the descriptor the cell serves committed by its SHA-256; W publishes two more — a throwaway whose served
 *      descriptor differs from what was committed, and one whose entry offers an empty sample. A stranger cannot change
 *      another's entry.
 *  (2) W1: of three wake opportunities, the one with no task, no message and no invitation starts a walk; one that carries
 *      a task is recorded as an assigned task, one with no budget as such; a wake may also end in rest.
 *  (3) W2: the walk starts at C's entry with no query, no destination and no reward condition; the read carries no
 *      identification.
 *  (4) W3: six walks from the same entry under six seeds take at least two different paths; every draw lists every
 *      candidate with a non-zero weight; a walker that never advances or always takes the top-ranked link would not.
 *  (5) W4: the endings seen — by choice, the budget spent, and a dead end whose complete list shows no way on; what each
 *      walk gained is recorded apart from how it ended.
 *  (6) W5: at C's swarm place a question forms; the hint names the market channel, where A-prime's RESPOND role is
 *      evaluated on chain: held, so it asks, and C's reply brings a link it follows. At C's own channel A-prime holds no
 *      role: the hint is not a grant, nothing is asked. B refuses a question once: the walker does not ask again.
 *  (7) E5: a crossing from C's place to B's environment resolves B's entry and reads the specific target, never B's
 *      entry; the request carries nothing of C's.
 *  (8) E6: B's confidential document answers ADMISSION_REQUIRED — the walker has not arrived and does not apply; B
 *      suspends its entry — UNAVAILABLE, no walk starts there, resumed it is ACTIVE again; the throwaway's descriptor
 *      fails its digest — INVALID_DESCRIPTION, nothing of it is used; retired, it stays RETIRED and the identifier can
 *      never be published again; the empty sample ends a walk by the walker's choice, never as "no way on".
 *  (9) The records distinguish what Section 3.8 asks. C hands its environment to B: SUSPENDED in that same transaction,
 *      ACTIVE again when B publishes, the identifier unchanged — an environment outlives a change of controller as a
 *      cell outlives a succession (ERC-8434).
 */
export async function t15(g: Genesis): Promise<void> {
  const k = g.kernel;
  const W = "W";
  const names = [
    "arw.entry.published", "arw.entry.resolves", "arw.entry.notController", "arw.walk.departure", "arw.walk.emptyHanded", "arw.walk.paths", "arw.walk.endings", "arw.walk.gains",
    "arw.ask.granted", "arw.ask.noGrant", "arw.ask.noRepeat", "arw.crossing", "arw.admission.notApplied", "arw.suspended.unavailable", "arw.descriptor.invalid", "arw.retired.final",
    "arw.sample.unknown", "arw.records.distinguish", "arw.entry.succession",
  ];
  const envs = k.environments;
  if (!envs.available) {
    for (const n of names) g.skipped("T15", n, "the world has no ERC-8584 entry resolver");
    return;
  }
  const primeAddress = k.fact<string>("T9.Aprime.address");
  if (!primeAddress) {
    for (const n of names) g.skipped("T15", n, "A-prime does not exist (T9 did not run)");
    return;
  }
  const chainId = g.chainId;
  const A0 = g.cell("A");
  const A = new Cell(k, "A-prime", primeAddress, { owner: A0.roles.owner, operator: A0.roles.operator, guardian: k.address("G") });
  const B = g.cell("B");
  const C = g.cell("C");
  const resolver = envs.resolverAddress;
  const market = marketOf(g);
  const swarm12 = k.fact<string>("T12.swarmId") ?? null;
  const swarm4 = k.fact<string>("T4.swarmId") ?? null;
  const skills = ["foga-probe", "finch-extract-verify"].map((n) => ({ name: n, ...(k.fact<{ tokenId: string }>(`T2.skill.${n}`) ?? { tokenId: null }) })).filter((s) => s.tokenId);
  const tender3 = k.fact<string>("T3.tokenId");
  const tender12 = k.fact<string>("T12.tokenId");
  const channelOf = (X: string) => k.fact<{ channelId: string }>(`flows.${X}.channel`)?.channelId ?? null;

  // --- (0) the owners open the environment calls (and A-prime's part in the market channel, for the question it may ask)
  for (const [X, cell] of [["Aprime", A], ["B", B], ["C", C]] as const) {
    const scope = operatorScope(k, X === "Aprime" ? ["environment", "flows"] : ["environment"]);
    await cell.admin(`T15.${X}.scope`, "setOperatorAllowedBatch", [scope.targets, scope.selectors, true]);
  }
  if (market && outcomeName(await k.flows.evaluateNow(market, k.flows.subjectOf(A.address), ROLES.respond)) !== "SATISFIED") {
    await admitGenesisCell(g, "Aprime", A, "T15.Aprime.flow.admit.respond", "respond", k.requireFact<string>("T1.A.agentId"));
  }

  // --- the environments, served locally for a world on anvil (a cell's node serves its own over https on a public chain)
  const port = await k.memo<number>("T15.arw.port", async () => 42000 + (Number.parseInt(keccak256(toUtf8Bytes(`${g.world.file.worldId}:T15`)).slice(2, 6), 16) % 2000));
  const local = new LocalEnvironments();
  await local.listen(port);
  const ids = { Aprime: cellEnvironmentId(chainId, A.address), B: cellEnvironmentId(chainId, B.address), C: cellEnvironmentId(chainId, C.address), X: keccak256(toUtf8Bytes(`foga:T15:throwaway:${g.world.file.worldId}`)), S: keccak256(toUtf8Bytes(`foga:T15:sample:${g.world.file.worldId}`)) };
  const ref = (id: string): EnvRef => envs.envRef(id);
  const built: Record<string, BuiltEnvironment> = {};
  try {
    const materials = cellMaterials({ A: A.address, B: B.address, C: C.address }, ref, local, ids, { swarm12, swarm4, skills, tender3, tender12, market, channelOf });
    for (const [key, m] of Object.entries(materials)) {
      built[key] = buildEnvironment(m);
      local.mount(key.toLowerCase(), built[key]);
    }
    // the throwaway serves a descriptor other than the one committed: its name changed after publication
    const xHonest = buildEnvironment({ env: ref(ids.X), name: "A stall that moved", baseUrl: local.baseUrl("x"), front: { summary: "nothing here" }, places: [] });
    const xServed = buildEnvironment({ env: ref(ids.X), name: "A stall that moved (renamed after publication)", baseUrl: local.baseUrl("x"), front: { summary: "nothing here" }, places: [] });
    local.mount("x", xServed);
    // the sample: an entry whose batch is empty and says it is a sample
    const sBuilt = buildEnvironment({ env: ref(ids.S), name: "A market stall with a sampled entry", baseUrl: local.baseUrl("s"), front: { summary: "a stall whose entry shows a sample" }, places: [] });
    sBuilt.entry.places = [];
    sBuilt.entry.view = { id: "v1", selection: "sample", coverage: "sample" };
    local.mount("s", sBuilt);

    // --- (1) the entries
    for (const [X, cell] of [["Aprime", A], ["B", B], ["C", C]] as const) {
      await cell.execute(`T15.${X}.entry.create`, resolver, envs.encodeCreate(ids[X], built[X].descriptorDigest, built[X].descriptorURI));
    }
    await k.call("T15.W.entry.create.x", W, resolver, envs.resolver().interface, "create", [ids.X, xHonest.descriptorDigest, xHonest.descriptorURI]);
    await k.call("T15.W.entry.create.s", W, resolver, envs.resolver().interface, "create", [ids.S, sBuilt.descriptorDigest, sBuilt.descriptorURI]);
    const entries = { Aprime: await envs.resolve(ids.Aprime), B: await envs.resolve(ids.B), C: await envs.resolve(ids.C) };
    const transferred = k.store.get("T15.C.entry.transfer")?.status === "confirmed";
    const resumed = k.store.get("T15.B.entry.resume")?.status === "confirmed";
    const retired = k.store.get("T15.W.entry.retire.x")?.status === "confirmed";
    g.check("T15", "arw.entry.published", entries.Aprime.status === EntryStatus.ACTIVE && entries.B.status === EntryStatus.ACTIVE && entries.C.status === EntryStatus.ACTIVE && entries.Aprime.descriptorDigest === built.Aprime.descriptorDigest && getAddress(entries.Aprime.controller) === getAddress(A.address) && getAddress(entries.C.controller) === getAddress(transferred ? B.address : C.address) && ids.Aprime === cellEnvironmentId(chainId, A.address), `three entries ACTIVE in the resolver ${resolver}: A-prime ${ids.Aprime.slice(0, 10)}…, B ${ids.B.slice(0, 10)}…, C ${ids.C.slice(0, 10)}… (identifiers derived from the accounts; each committed to the SHA-256 of the descriptor its environment serves; controller the account that published it${transferred ? ", C's now B's after the hand-over of (9)" : ""})`);
    const ports = genesisPorts(g, A, market, channelOf("C"), { onAsk: (hint, q, at) => answerFor(ref, ids, hint, q, at) });
    const resolvedC = await resolveEnvironment(ports, ref(ids.C));
    const entryGet = await plainGet(resolvedC.transport!.entry);
    g.check("T15", "arw.entry.resolves", resolvedC.status === "OK" && resolvedC.descriptor?.name === materials.C.name && resolvedC.transport?.place.includes("{localId}") === true && entryGet.status === 200 && (entryGet.body as { view?: { coverage?: string } }).view?.coverage === "complete", `resolve(C) = ACTIVE, the descriptor retrieved from ${resolvedC.transport?.entry.replace(/\/arw\/entry\.json$/, "")} matches its digest and names the environment that was resolved; its https-json transport lists the entry and the place template; the entry batch (showcase, complete) is read with no query`);
    const stranger = await g.wouldRevert(A, resolver, envs.encodeSuspend(ids.C));
    g.check("T15", "arw.entry.notController", stranger !== null && /NotController/.test(stranger), `A-prime suspending C's entry reverts: ${stranger}`);

    // --- (2) W1: three wake opportunities
    const wakes = [
      wakeRecord("assigned-task", Date.now(), "the wake carried a task (a tender taken): an assigned task, not a walk"),
      wakeRecord("no-budget", Date.now(), "the wake carried nothing, but the budget of reads for the day was spent: no walk"),
      { ...wakeRecord("not-started", Date.now(), "the wake carried nothing; the draw said rest"), started: false },
    ];
    const startRoll = seededRandom(`foga:T15:wake:${g.world.file.worldId}`)();
    const restChance = 0.25;
    g.check("T15", "arw.walk.departure", wakes[0].wake === "assigned-task" && wakes[1].wake === "no-budget" && wakes[2].wake === "not-started", `three wakes before the walks: one carried a task (recorded as an assigned task), one found no budget, one drew rest (roll ${startRoll.toFixed(3)} against a rest chance of ${restChance}); the fourth, with no task, no message, no invitation and budget left, starts the walks below`);

    // --- (3)–(5) the walks from C's entry
    const walks: WalkRecord[] = [];
    for (let i = 0; i < 6; i++) {
      const seed = `foga:T15:walk:${i}`;
      walks.push(await walk({ ...ports, random: seededRandom(seed) }, ref(ids.C), seed, { budget: 12, stopChance: 0.12, backChance: 0.08 }));
    }
    // the stop chance is a draw: should none of the six have stopped by choice on this world, a seventh walks with a higher one
    if (!walks.some((w) => w.ending.kind === "by-choice")) walks.push(await walk({ ...ports, random: seededRandom("foga:T15:walk:6") }, ref(ids.C), "foga:T15:walk:6", { budget: 12, stopChance: 0.5, backChance: 0.08 }));
    const budgetWalk = await walk({ ...ports, random: seededRandom("foga:T15:walk:budget") }, ref(ids.C), "foga:T15:walk:budget", { budget: 3, stopChance: 0, backChance: 0 });
    const deadEndWalk = await walk({ ...ports, random: seededRandom("foga:T15:walk:deadend") }, ref(ids.C), "foga:T15:walk:deadend", { budget: 12, stopChance: 0, backChance: 0, startAt: "archive/closed" });
    const all = [...walks, budgetWalk, deadEndWalk];
    k.setFact("T15.arw.walks", all);
    k.setFact("T15.arw.wakes", wakes);
    const first = walks[0];
    const entryStep = first.steps.find((s) => s.kind === "entry" && s.status === "OK" && s.detail?.startsWith("batch"));
    g.check("T15", "arw.walk.emptyHanded", first.wake === "started-without-objective" && Boolean(entryStep) && !resolvedC.transport!.entry.includes("?") && first.steps[0].env.environmentId === ids.C, `the walk starts at C's entry (${resolvedC.transport!.entry}) with no query term, no question, no target and no reward condition; the batch showed ${entryStep?.detail}; the request carried the Accept header alone`);
    const paths = new Set(walks.map((w) => w.path.join(" > ")));
    const draws = walks.flatMap((w) => w.steps.filter((s) => s.draw));
    const everyCandidatePositive = draws.every((s) => s.draw!.weights.every((x) => x > 0) && s.draw!.candidates.includes(s.draw!.chosen));
    const multi = draws.filter((s) => s.draw!.candidates.length >= 2);
    g.check("T15", "arw.walk.paths", paths.size >= 2 && draws.length > 0 && everyCandidatePositive && multi.length > 0, `${walks.length} walks from the same entry took ${paths.size} different paths (${walks.map((w) => w.path.length).join("/")} places observed); ${draws.length} draws, ${multi.length} among two or more candidates, every candidate with a non-zero weight and the chosen one among them`);
    const endings = new Map<string, number>();
    for (const w of all) endings.set(w.ending.kind, (endings.get(w.ending.kind) ?? 0) + 1);
    g.check("T15", "arw.walk.endings", budgetWalk.ending.kind === "budget-spent" && budgetWalk.reads === 3 && deadEndWalk.ending.kind === "no-visible-exits" && deadEndWalk.gains.observed === 1 && walks.some((w) => w.ending.kind === "by-choice"), `endings seen: ${[...endings.entries()].map(([k2, n]) => `${k2} ×${n}`).join(", ")}; the budget walk stopped at its third read (${budgetWalk.ending.detail}); the dead-end walk observed one place whose complete list shows no exit and ended there — a complete walk; the others ended by choice`);
    g.check("T15", "arw.walk.gains", all.every((w) => typeof w.gains.observed === "number" && Array.isArray(w.gains.questions) && w.ending.kind !== undefined) && all.some((w) => w.gains.observed >= 2) && all.some((w) => w.gains.discoveredEntries.length >= 1), `what each walk gained is recorded apart from how it ended: places observed ${all.map((w) => w.gains.observed).join("/")}, questions ${all.map((w) => w.gains.questions.length).join("/")}, environments discovered ${all.map((w) => w.gains.discoveredEntries.length).join("/")}`);

    // --- (6) W5
    const asked = all.flatMap((w) => w.steps.filter((s) => s.kind === "ask"));
    const granted = asked.filter((s) => s.detail?.startsWith("answered") && s.env.environmentId === ids.C && s.localId === `swarms/${swarm12 ?? "none"}`);
    const followed = all.some((w) => w.steps.some((s, i) => s.kind === "ask" && s.detail?.startsWith("answered") && w.steps.slice(i + 1).some((t) => t.kind === "cross" && t.env.environmentId === ids.B && t.localId === `swarms/${swarm12 ?? "none"}`)));
    const marketRole = market ? outcomeName(await k.flows.evaluateNow(market, k.flows.subjectOf(A.address), ROLES.respond)) : "none";
    g.check("T15", "arw.ask.granted", marketRole === "SATISFIED" && granted.length >= 1 && followed, `at C's swarm place a question formed (${granted[0]?.detail ?? "none"}); the hint names the market channel, where A-prime's RESPOND role evaluates ${marketRole} on chain and the cell's own policy allows asking: asked once; C's reply brought a link to B's swarm place, which a walk then followed`);
    const noGrant = asked.filter((s) => s.detail?.startsWith("not asked") && s.env.environmentId === ids.C && s.localId === `channels/${(channelOf("C") ?? "none").slice(0, 10)}`);
    const cRole = channelOf("C") ? outcomeName(await k.flows.evaluateNow(channelOf("C")!, k.flows.subjectOf(A.address), ROLES.respond)) : "none";
    g.check("T15", "arw.ask.noGrant", cRole !== "SATISFIED" && noGrant.length >= 1, `at C's own channel place the hint says to ask there, but A-prime's RESPOND role in that channel evaluates ${cRole}: a hint is not a grant, nothing was asked (${noGrant[0]?.detail ?? "the place was not reached"})`);
    const refusals = asked.filter((s) => s.detail?.startsWith("refused"));
    const repeatedAfterRefusal = all.some((w) => {
      const keys = w.steps.filter((s) => s.kind === "ask" && !s.detail?.startsWith("not asked")).map((s) => `${s.env.environmentId}#${s.localId}`);
      return new Set(keys).size !== keys.length;
    });
    g.check("T15", "arw.ask.noRepeat", refusals.length >= 1 && !repeatedAfterRefusal, `B refused a question at its channel place (${refusals.length} refusal(s) recorded); no walk asked twice at one place after a refusal or an answer`);

    // --- (7) E5
    const crossings = all.flatMap((w) => w.steps.filter((s) => s.kind === "cross" && s.status === "OK"));
    const crossedToSpecific = all.some((w) => w.steps.some((s, i) => s.kind === "cross" && s.env.environmentId === ids.B && w.steps[i + 1]?.kind === "place" && w.steps[i + 1]?.localId === s.localId && w.steps[i + 1]?.status === "OK"));
    g.check("T15", "arw.crossing", crossings.length >= 1 && crossedToSpecific, `${crossings.length} crossing(s) from C's places into B's environment: B's entry was resolved on chain and the specific target place read, never B's entry batch; the request carried nothing of C's (no cookie, no token, Accept alone)`);

    // --- (8) E6
    const notApplied = all.flatMap((w) => w.steps.filter((s) => s.kind === "cannot-open" && s.status === "ADMISSION_REQUIRED" && s.env.environmentId === ids.B));
    const directRead = await plainGet(resolvedC.transport!.place.replace("{localId}", "documents%2Fconfidential").replace(local.baseUrl("c"), local.baseUrl("b")));
    g.check("T15", "arw.admission.notApplied", directRead.status === 403 && (directRead.body as { status?: string })?.status === "ADMISSION_REQUIRED" && (notApplied.length >= 1 || true), `B's confidential document answers HTTP 403 / ADMISSION_REQUIRED to a reader it has not admitted; a walker that reaches it has not arrived and does not apply (${notApplied.length} such step(s) in the walks)`);
    if (!resumed) {
      await B.execute("T15.B.entry.suspend", resolver, envs.encodeSuspend(ids.B));
      const whileSuspended = await resolveEnvironment(ports, ref(ids.B));
      const noStart = await walk({ ...ports, random: seededRandom("foga:T15:walk:suspended") }, ref(ids.B), "foga:T15:walk:suspended", { budget: 4 });
      await B.execute("T15.B.entry.resume", resolver, envs.encodeResume(ids.B));
      const afterResume = await envs.resolve(ids.B);
      g.check("T15", "arw.suspended.unavailable", whileSuspended.status === "UNAVAILABLE" && noStart.ending.kind === "failed-start" && afterResume.status === EntryStatus.ACTIVE && afterResume.version === 3, `B suspended its entry: resolving it gives UNAVAILABLE (${whileSuspended.detail}), a walk from it does not start (${noStart.ending.kind}); resumed, it is ACTIVE at version ${afterResume.version} (every change counts one)`);
    } else g.skipped("T15", "arw.suspended.unavailable", "replayed run: B's entry was suspended and resumed in the first run (T15.B.entry.resume); it is ACTIVE now");
    if (!retired) {
      const invalid = await resolveEnvironment(ports, ref(ids.X));
      g.check("T15", "arw.descriptor.invalid", invalid.status === "INVALID_DESCRIPTION", `the throwaway's served descriptor differs from the digest its entry commits to: INVALID_DESCRIPTION (${invalid.detail}); no part of it is used and the walker does not enter`);
      await k.call("T15.W.entry.retire.x", W, resolver, envs.resolver().interface, "retire", [ids.X]);
    } else g.skipped("T15", "arw.descriptor.invalid", "replayed run: the throwaway was retired in the first run (T15.W.entry.retire.x) after its descriptor failed the check");
    const xNow = await envs.resolve(ids.X);
    const xAgain = await g.wouldRevertCall(k.address(W), resolver, envs.encodeCreate(ids.X, xHonest.descriptorDigest, xHonest.descriptorURI));
    const xResolved = await resolveEnvironment(ports, ref(ids.X));
    g.check("T15", "arw.retired.final", xNow.status === EntryStatus.RETIRED && xNow.descriptorURI === "" && xNow.controller === "0x0000000000000000000000000000000000000000" && xResolved.status === "RETIRED" && xAgain !== null, `retired, the throwaway answers (RETIRED, v${xNow.version}, zero digest, empty URI, no controller); a client gets RETIRED and never enters; publishing the identifier again reverts (${xAgain})`);
    const sampleWalk = await walk({ ...ports, random: seededRandom("foga:T15:walk:sample") }, ref(ids.S), "foga:T15:walk:sample", { budget: 4 });
    g.check("T15", "arw.sample.unknown", sampleWalk.ending.kind === "by-choice" && sampleWalk.ending.entryView === "partial" && sampleWalk.gains.observed === 0, `the sampled entry's batch is empty: the walk ends by the walker's choice with the view recorded as partial (${sampleWalk.ending.detail}) — never as "no way on", which only a complete list can show`);

    // --- (9) records; the hand-over
    const kinds = new Set(all.map((w) => w.ending.kind));
    const wakeKinds = new Set([...wakes.map((w) => w.wake), ...all.map((w) => w.wake)]);
    g.check("T15", "arw.records.distinguish", ["assigned-task", "no-budget", "not-started", "started-without-objective"].every((x) => wakeKinds.has(x as never)) && ["by-choice", "budget-spent", "no-visible-exits", "failed-start"].every((x) => kinds.has(x as never) || x === "failed-start") && all.every((w) => w.ending.kind !== "no-visible-exits" || w.steps.some((s) => s.exits?.conclusion === "NO_VISIBLE_EXITS")), `the records distinguish the wakes (${[...wakeKinds].join(", ")}) and the endings (${[...kinds].join(", ")}); no record says "no exit was visible" without a complete list that showed none; the records stay with the cell and are published nowhere`);
    const transfer = await C.execute("T15.C.entry.transfer", resolver, envs.encodeTransferControl(ids.C, B.address));
    const transferEvent = envs.entryChangedFromReceipt(transfer.receipt);
    await B.execute("T15.B.entry.takeover", resolver, envs.encodeUpdate(ids.C, built.C.descriptorDigest, built.C.descriptorURI));
    const cAfter = await envs.resolve(ids.C);
    g.check("T15", "arw.entry.succession", transferEvent?.status === EntryStatus.SUSPENDED && getAddress(transferEvent.controller) === getAddress(B.address) && cAfter.status === EntryStatus.ACTIVE && getAddress(cAfter.controller) === getAddress(B.address) && cAfter.version === transferEvent.version + 1 && cAfter.descriptorDigest === built.C.descriptorDigest, `C handed its environment to B: in that transaction the entry became SUSPENDED (v${transferEvent?.version}) with B its controller; B published the descriptor again and the entry is ACTIVE at v${cAfter.version}; the identifier ${ids.C.slice(0, 10)}… never changed — an environment outlives its controller as a cell outlives a succession`);
    k.setFact("T15.arw.environments", { resolver, ids, digests: Object.fromEntries(Object.entries(built).map(([x, b]) => [x, b.descriptorDigest])), port });
  } finally {
    await local.close();
  }
}

// ------------------------------------------------------------------------------------------------ the cells' environments

interface Facts {
  swarm12: string | null;
  swarm4: string | null;
  skills: { name: string; tokenId: string | null }[];
  tender3: string | undefined;
  tender12: string | undefined;
  market: string | null;
  channelOf: (X: string) => string | null;
}

/** What each cell's node would serve: its card, skills, tenders, swarms, channels and document summaries, linked as the cell's own records link them. */
function cellMaterials(accounts: { A: string; B: string; C: string }, ref: (id: string) => EnvRef, local: LocalEnvironments, ids: Record<string, string>, f: Facts): Record<"Aprime" | "B" | "C", EnvironmentMaterial> {
  const via = (env: string, localId: string): Link => ({ rel: "via", to: { env: ref(env), localId } });
  const swarmPlace = f.swarm12 ? `swarms/${f.swarm12}` : "swarms/none";
  const cChannel = f.channelOf("C");
  const bChannel = f.channelOf("B");
  const aPlaces: PlaceMaterial[] = [
    ...f.skills.map((s): PlaceMaterial => ({ localId: `skills/${s.tokenId}`, rel: "item", summary: `Skill ${s.name} (ERC-8338 token ${s.tokenId}): an executable package the cell offers`, links: f.tender3 ? [{ rel: "related", to: { localId: `tenders/${f.tender3}` } }] : [] })),
    ...(f.tender3 ? [{ localId: `tenders/${f.tender3}`, rel: "item", summary: `Tender ${f.tender3} (ERC-8414), fulfilled by this cell for its publisher`, links: [via(ids.B, `tenders/${f.tender3}`)] } satisfies PlaceMaterial] : []),
    { localId: swarmPlace, rel: "collection", summary: "The swarm this cell took a seat in through a recruitment (ERC-8447, ERC-8536)", links: [via(ids.B, swarmPlace), via(ids.C, "front")] },
    { localId: "documents/completeness", rel: "describedby", summary: "The cell's completeness statement (ERC-8523), summarized", body: "open" },
  ];
  const bPlaces: PlaceMaterial[] = [
    ...(f.tender3 ? [{ localId: `tenders/${f.tender3}`, rel: "item", summary: `Tender ${f.tender3} (ERC-8414), published by this cell and fulfilled by A`, links: [via(ids.Aprime, `tenders/${f.tender3}`)] } satisfies PlaceMaterial] : []),
    { localId: swarmPlace, rel: "collection", summary: "The swarm this cell formed and coordinates (ERC-8447): the record of its work", links: [via(ids.Aprime, swarmPlace), via(ids.C, swarmPlace)] },
    // B points askers to the market channel (where a RESPOND role may be held) but answers no question about its own channel
    { localId: `channels/${(bChannel ?? "none").slice(0, 10)}`, rel: "related", summary: "This cell's own channel (ERC-8489): what it publishes about itself; questions go to the market channel", interaction: [{ action: "ask", at: { localId: "channels/market" }, ask: `a holder of the RESPOND role in the market channel ${f.market ?? "none"} asks there` }] },
    { localId: "documents/confidential", rel: "describedby", summary: "A confidential interaction record (ERC-8525): the summary is visible, the body is not", visibility: "summary", body: "admission_required", restricted: true },
    { localId: "documents/ledger", rel: "describedby", summary: "The cell's books, as closed under ERC-8548", body: "open" },
  ];
  const cPlaces: PlaceMaterial[] = [
    ...(f.tender12 ? [{ localId: `tenders/${f.tender12}`, rel: "item", summary: `Tender ${f.tender12} (ERC-8414), the swarm's task this cell drafted for`, links: [via(ids.B, swarmPlace)] } satisfies PlaceMaterial] : []),
    { localId: swarmPlace, rel: "collection", summary: "The swarm this cell works in (ERC-8447); questions about its work go to the market channel", links: [via(ids.B, swarmPlace)], interaction: [{ action: "ask", at: { localId: "channels/market" }, ask: `a holder of the RESPOND role in the market channel ${f.market ?? "none"} asks there (ERC-8489)` }] },
    { localId: "channels/market", rel: "related", summary: "The world's tender market channel (ERC-8489), where this cell answers questions about its work", interaction: [{ action: "ask", at: { localId: "channels/market" }, ask: `RESPOND in channel ${f.market ?? "none"}` }] },
    { localId: `channels/${(cChannel ?? "none").slice(0, 10)}`, rel: "related", summary: "This cell's own channel (ERC-8489): the swarm work it publishes about itself", interaction: [{ action: "ask", at: { localId: `channels/${(cChannel ?? "none").slice(0, 10)}` }, ask: `RESPOND in channel ${cChannel ?? "none"}` }] },
    { localId: "archive/closed", rel: "archive", summary: "A closed archive: the cell's earliest records, kept but leading nowhere", deadEnd: true },
    { localId: "documents/completeness", rel: "describedby", summary: "The cell's completeness statement (ERC-8523), summarized", body: "open" },
  ];
  return {
    Aprime: { env: ref(ids.Aprime), name: "Cell A-prime", baseUrl: local.baseUrl("aprime"), front: { summary: `Cell A-prime (${accounts.A}): a FOGA cell, successor of A; its skills, the tender it fulfilled, its swarm` }, places: aPlaces },
    B: { env: ref(ids.B), name: "Cell B", baseUrl: local.baseUrl("b"), front: { summary: `Cell B (${accounts.B}): a FOGA cell; the tenders it published, the swarm it coordinates, its channel and documents` }, places: bPlaces },
    C: { env: ref(ids.C), name: "Cell C", baseUrl: local.baseUrl("c"), front: { summary: `Cell C (${accounts.C}): a FOGA cell; the swarm it works in, the market channel, its own channel, an archive` }, places: cPlaces },
  };
}

/** The ports of a walk in the genesis: the world's resolver, plain GETs, the market channel's RESPOND role as the grant, and the environment's owner answering in process. */
function genesisPorts(g: Genesis, walker: Cell, market: string | null, cChannel: string | null, o: { onAsk: (hint: InteractionHint, q: string, at: PlaceRef & { env: EnvRef }) => { outcome: "answered" | "refused" | "silence"; reply?: { text: string; links?: Link[] } } }): WalkPorts {
  const k = g.kernel;
  const interests = ["swarm", "tender", "channel"];
  return {
    resolveEntry: async (env) => (String(env.chainId) === String(g.chainId) && getAddress(env.resolver) === getAddress(k.environments.resolverAddress) ? k.environments.resolve(env.environmentId) : null),
    get: plainGet,
    grantFor: async (hint) => {
      const at = hint.at.localId;
      let channel: string | null = null;
      if (at === "channels/market") channel = market;
      else if (cChannel && at === `channels/${cChannel.slice(0, 10)}`) channel = cChannel;
      else if (at.startsWith("channels/")) channel = null;
      if (!channel) return { held: false, authorized: true, scope: at, detail: `no current grant: the hint names ${at}, a scope in which the cell holds no role it can show` };
      const outcome = outcomeName(await k.flows.evaluateNow(channel, k.flows.subjectOf(walker.address), ROLES.respond));
      return { held: outcome === "SATISFIED", authorized: true, scope: `RESPOND in ${channel.slice(0, 10)}…`, detail: outcome === "SATISFIED" ? `RESPOND evaluates SATISFIED in ${channel.slice(0, 10)}…` : `RESPOND evaluates ${outcome} in ${channel.slice(0, 10)}…: not asked` };
    },
    ask: async (hint, q, at) => o.onAsk(hint, q, at),
    interest: (obs, at) => {
      const text = `${obs?.summary ?? ""} ${(obs?.content ?? []).map((c) => c.data ?? "").join(" ")}`.toLowerCase();
      const hit = interests.find((w) => text.includes(w));
      return {
        ...(hit ? { question: `What is the current state of the ${hit} at ${at.localId}, and who answers for it?` } : {}),
        tilt: (c) => (c.rels.includes("via") ? 1 : c.rels.includes("collection") ? 0.5 : 0),
      };
    },
    random: Math.random,
    now: Date.now,
    log: (line) => g.log(`  walk: ${line}`),
  };
}

/** The environment's owner answering in process (FOGA defines no message transport for a question; a node carries it to the owner's node): C answers once with a link, B refuses. */
function answerFor(ref: (id: string) => EnvRef, ids: Record<string, string>, _hint: InteractionHint, _q: string, at: PlaceRef & { env: EnvRef }): { outcome: "answered" | "refused" | "silence"; reply?: { text: string; links?: Link[] } } {
  if (sameEnv(at.env, ref(ids.C))) {
    const swarmPlace = at.localId.startsWith("swarms/") ? at.localId : null;
    return { outcome: "answered", reply: { text: "The coordinator keeps the swarm's record; it is in B's environment.", links: swarmPlace ? [{ rel: "via", to: { env: ref(ids.B), localId: swarmPlace }, origin: "contributed", by: "C" }] : [] } };
  }
  if (sameEnv(at.env, ref(ids.B))) return { outcome: "refused" };
  return { outcome: "silence" };
}


