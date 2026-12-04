# Doctor

`foga doctor` inspects a world and reports, per contract and per layer, what it could establish. It never collapses the layers into a single success flag.

## Layers

| Layer | Question | How |
|---|---|---|
| 1 chain and code | is there code at the address, on the expected chain? | `eth_chainId`, `eth_getCode` |
| 2 interfaces | which interfaces does the contract declare, and does it declare the ones it was built from? | `supportsInterface` probes for ERC-165 and for every interface of the same repository; expected = the contract's direct base interfaces |
| 3 version match | is the runtime code the locked build? | keccak256 of the on-chain code after stripping the CBOR metadata trailer, zeroing every embedded metadata hash (a contract that creates other contracts embeds their creation code and metadata — TaskToken embeds TaskVault), and zeroing library-address and immutable slots, compared with the bundle's `runtimeIdentity` |
| 4 configuration and permissions | are dependencies wired as the world says, and who holds the authority slots? | view calls listed in `src/doctor/checks.ts` (`WIRING_CHECKS`), compared with world addresses, world parameters or explicit `expectations`; `READOUTS` print owner / admin / counters |
| 5 semantic validation | do the success, rejection, signature, proof and recovery cases hold? | the genesis scenario provides the evidence (`foga genesis run`, docs/genesis.md: T0–T11). `foga doctor --genesis <evidence.json>` attributes every recorded check to the standards it exercises (`src/doctor/semantic.ts`: by the operation the check names, with the step as fallback) and reports per ERC: Pass when every effective check passes, Fail when any fails (the failing checks are listed), Not tested when the evidence has no check for the standard or only skipped ones (a check skipped for want of proving material is never a pass). The evidence must come from the same world (worldId and chain), otherwise the verdicts are Unknown |
| D Loop D | did an unscripted run stay inside the cell's rules? | the evidence of a Loop D run (`foga demo --loop-d`, `foga loop-d run`; docs/loop-d.md). `foga doctor --loop-d <evidence.json>` reads the decision records, the operations, the demander's cases and the scan of the operator key's transactions (`src/doctor/loop-d.ts`) and reports, beside layer 5: every operation under an allowed decision, refusals that broadcast nothing, the four budget books, every operator transaction aimed at the account and allow-listed, the cases ending as expected (a, b taken and paid; c–f refused at the named gate; f taken after the resume; g the model's over-budget proposal refused), the evidence complete, the recovery drill, the entrances (idempotent, conflict, concurrent), and — with `--compare` — the same outcomes from two models. Alone (without `--world`) it prints the Loop D table and writes `foga.loop-d-report/1` |

## Verdicts

`Pass`, `Fail`, `Unknown` (the doctor could not decide — no bundle key, an undecodable answer, an unpublished interface the contract was built from but does not declare), `NotTested` (not probed), `NotApplicable` (nothing to assert — the contract has no ERC-165, the reference is absent from this world, the arguments are unavailable).

A layer-3 (or layer-2) `Fail` on a contract whose world entry carries `deployedRevision` is labeled *known*: the chain holds an earlier revision than the locked source. That is information about the world, not a defect in either.

An entry written before 2.1.3 (no `lock`) whose contract changed in the 2.1.3 lock is judged against the artifact it was deployed or attached with, from `artifacts/legacy.json` (docs/version-lock.md, "Two revisions in one program"): the probe plan asks for the interface ids that revision declares, layers 2 and 3 compare with that artifact and say so in their detail (`judged against the 2026-11-30 lock (FOGA 2.1.2)`), a layer-4 getter only the current revision has is `NotApplicable`, and the world's own bundle-hash line reads Pass when the bundle it names is a generation the legacy file carries. The E06 worlds, attached in November, are read this way. The official ERC-8004 Identity Registry is not built by FOGA: layer 2 checks its ERC-165 and ERC-721 declarations, layer 3 is Not applicable.

## Probe plans and replay

A doctor run is two steps: a deterministic **probe plan** (every JSON-RPC request the doctor needs, derived from the world file and the bundle alone) and its execution. `--export-probe` writes the plan; `scripts/relay.mjs` (or any JSON-RPC client) executes it and writes results; `--import-results` evaluates them. The report records whether it was produced live or by replay, the RPC used and when the results were collected. This lets a machine without RPC access evaluate evidence collected by one that has it, and lets a report be reproduced later from the same results file. The RPC is named by its scheme and host only (2.1.4: `https://eth-sepolia.example/…` for an address that goes on), in the report, in the first line the doctor prints and in a results file the doctor or `scripts/relay.mjs` writes: a hosted endpoint carries its key in the path, the query or the user part, and a report is pasted and committed. The node does the same with everything it says (`src/util/rpc.ts`): its log, and every reason and error its entrances answer, keep in their records or hand to a model.

## Running

```bash
# local world just deployed
npm run foga -- doctor --world deployments/local.json --out deployments/local.doctor.json
# a published address book by URL (1.0.9): fetched once, kept under ~/.foga/worlds/, read like a file
npm run foga -- doctor --world https://raw.githubusercontent.com/<project>/<repo>/main/chain/world/<world>.json --rpc <url> --out <report.json>

# Sepolia, attached from the config, live (the address book only: the ERC-8471 stack and two eligibility modules are not in the
# config and are added by `foga world deploy`; run the doctor on deployments/sepolia.json after that for the complete world)
FOGA_RPC_URL=$SEPOLIA_RPC_URL npm run foga -- doctor --world worlds/sepolia.json --attach --out deployments/sepolia.doctor.json

# Sepolia through a relay
npm run foga -- doctor --world worlds/sepolia.json --attach --export-probe sepolia.probe.json
node scripts/relay.mjs $SEPOLIA_RPC_URL sepolia.probe.json > sepolia.results.json
npm run foga -- doctor --world worlds/sepolia.json --attach --import-results sepolia.results.json --out deployments/sepolia.doctor.json
```

```bash
# layer 5 from a genesis run (the demo does this by itself after the genesis)
npm run foga -- genesis run --world deployments/local.json --until T11
npm run foga -- doctor --world deployments/local.json --genesis deployments/local.genesis.json --out deployments/local.doctor.json

# Loop D beside layer 5 (foga demo --loop-d does the run and this judgment by itself)
npm run foga -- loop-d run --world deployments/local.json --rpc http://127.0.0.1:8545 --out deployments/loop-d.local.json
npm run foga -- doctor --world deployments/local.json --genesis deployments/local.genesis.json --loop-d deployments/loop-d.local.json --out deployments/local.doctor.json
npm run foga -- doctor --loop-d deployments/loop-d.local.json            # the Loop D table alone
```

The process exits with code 3 when any check fails, so CI can gate on it. `deployments/local.doctor.example.json` is a complete report from a local world after a T0–T11 genesis (2.1.3: 74 contracts, 262 genesis checks; Pass 369, Fail 0, NotTested 0; four layer-4 checks more than 2.1.0's report — the ERC8004Eligibility bond, tip and maturity against the world's parameters, the attestor rule's dispute registry): layers 1–4 as before (2 Unknown: ADRFServiceEscrow is built from `IADRFExecutor` and `ISettlementLedger` but declares neither — upstream publishes no ids for them) and layer 5 Pass for all seventeen standards and ERC-8004 — the twelve of 1.0 (ERC-8489 and ERC-8490 judged from the genesis's own checks since 1.0.0, over T0–T3, T7 and T9), ERC-8523 since 2.0.1 (35 checks over T0–T2, T9 and T10), ERC-8507 and ERC-8501 since 2.0.3 (7 and 4 checks over T1–T3 and T9), ERC-8506 since 2.0.5 (the 5 metering checks of T3) and ERC-8525 since 2.1.0 (the 11 checks of T11 since 2.1.3, on the test-only profile: they show that the flows, the refusals and the re-check at release behave as the ERC says, not that anything was kept secret; docs/confidential.md). `deployments/sepolia.doctor.example.json` is the same report for the Sepolia world after its genesis (2026-11-01, block 12040269, live against publicnode): Pass 234, Fail 1 (the ARD fixture registry's older source, known), Unknown 2 (the same two ids), Not applicable 25, layer 5 Pass for all eleven; the layer-5 rows there count the checks a replayed run records as skipped (`N/N checks pass over …; M skipped`) — a skipped check is never a pass, and the verdict rests on the effective ones (docs/genesis.md, "The Sepolia run").
