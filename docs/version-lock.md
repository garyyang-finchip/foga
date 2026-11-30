# Version lock

FOGA locks five things separately, because they drift separately:

| Locked object | Where | What it answers |
|---|---|---|
| Specification text | `vendor/LOCK.json` → `spec` (file path inside the repository, or the ethereum/ERCs location once merged) | which version of the rules FOGA claims to follow |
| Reference implementation | `vendor/LOCK.json` → `commit` | which code FOGA compiles and deploys |
| Build | `artifacts/bundle.json` → `builtWith`, per-contract `compiler`, `settings`, `sourceKeccak`, and the bundle `hash` | whether anyone can rebuild the same contracts |
| Deployment | `deployments/<world>.json` → `worldId`, `chainId`, `bundleHash`, `batch`, per-contract tx/block/args/libraries | which world instance a run talks to |
| Evidence | doctor reports (`*.doctor.json`) and genesis evidence files (`*.genesis.json`), each naming the world they were produced against | what has actually been verified on that instance |

## Locked commits (2026-10-30)

| ERC | Repository | Commit | Upstream toolchain | Bundle profile |
|---|---|---|---|---|
| 8338 | skill-token-standard | `359ad64aa698c7c206bee9329a9a5ec05f12a685` | foundry, solc 0.8.24, optimizer (default runs) | native |
| 8414 | task-token-standard | `b3da62e761b00ef0921860f353d7eed24c6c85ae` | foundry, solc 0.8.24, runs 1 | native |
| 8419 | kya-standard | `f204f2ec2115bd8d1a96de60e0e844dee31cfe1b` | solc-js 0.8.28, runs 200, cancun (`tools/compile.js`) | staged: same settings on solc 0.8.28 |
| 8434 | aid-standard | `1ff7215505af0f4699d437744402bd1e1b4dd043` | solc-js 0.8.28, runs 200, cancun (`scripts/compile.js`) | staged: same settings on solc 0.8.28 |
| 8436 | acd-framework | `f8204fb9c38d47d619b9d8bc81441dfe9e8e7f91` | foundry, solc 0.8.24, runs 1, via-IR | native |
| 8444 | ard-onchain-framework | `26416854e489564fc32c4a69cf9c176b703dc089` | foundry, solc 0.8.24, runs 200 | native |
| 8447 | swarm-ai-framework | `de5bc291ab93bca0163bec47caa66136d1cf3f6a` | foundry, solc 0.8.24, runs 1, via-IR, external libraries | native |
| 8454 | aifi-unit-framework | `1be1da69811875bae0a6fd7b10152b4831e5538f` | foundry, solc 0.8.30, runs 200, cancun, bytecode_hash none | native |
| 8468 | agent-safety-framework | `a76071c0e0ab76c296a0eb878dee1365ce5a78bc` | foundry, solc 0.8.30, runs 200, via-IR, cancun, bytecode_hash none, external libraries | native |
| 8471 | ai-dispute-resolution | `cd5a3e076d648ff5c29d87ab023b22398e0ab17a` | foundry, solc 0.8.30, runs 200, via-IR, cancun, bytecode_hash none | native |
| 8490 (extension, 0.8.0) | agent-meditation-mechanism | `58499030e92a65e2a427c0faca98123b9947f7a7` | foundry, solc 0.8.28, runs 200, cancun, bytecode_hash none, cbor_metadata off | native |
| 8489 (extension, 0.9.0) | aif-paradigm | `594c7eec637e554b8b584d48cd34440677bee9dd` | foundry, solc 0.8.28, runs 200, cancun | native |

## Locked commits of the five covenants of 2.0 (2026-11-30, 2.0.0)

| ERC | Repository | Commit | Upstream toolchain | Bundle profile |
|---|---|---|---|---|
| 8501 | geo-framework | `de76636f52154bb2df242ae5841232aff5dceca0` (v0.3.1) | foundry, solc 0.8.28, runs 200, cancun | native (`contracts/`; `assets/erc-8501/contracts/` is its byte-identical copy) |
| 8506 | ai-inference-token | `fb166345a748dbada8b2c3cea1722869332f931b` (0.5.0; contracts unchanged since the 0.2.0 Sepolia run) | foundry, solc 0.8.28, runs 200, via-IR, cancun, bytecode_hash none, cbor_metadata off; OpenZeppelin Contracts 5.3.0 | native, with the library `lib/openzeppelin-contracts` locked at `e4f70216d759d8e6a64144a9e1f7bbeed78e7079` (v5.3.0, the release `scripts/setup.sh` clones); the test helpers that import forge-std are skipped by path |
| 8507 | agent-allowlist-framework | `95179d5636f100348a1da236127e99ea5d5f8647` (0.2.2; no bytecode change since the 2026-11-22 Sepolia run) | foundry, solc 0.8.28, runs 200, via-IR, cancun, bytecode_hash none, cbor_metadata off | native |
| 8523 | ai-cell-completeness | `6bd1892dc11757c55552603502b33d56f141d7f0` (v0.1.2) | foundry, solc 0.8.28, runs 200, via-IR, cancun, bytecode_hash none, cbor_metadata off; two external libraries | native |
| 8525 | fhe-interaction-framework | `64a15b92aef00414614c9824218efc8d31495087` (0.1.5; contracts unchanged since 0.1.0) | foundry, solc 0.8.28, runs 200, via-IR, cancun, bytecode_hash none, cbor_metadata off | native |

A source's `libs` in `vendor/LOCK.json` is the one extension of the lock in 2.0.0: a library the contracts import that the upstream repository does not carry in its tree (its setup script clones it), pinned by commit and materialized under `vendor/<repo>/<path>` by `foga vendor sync`, verified by `foga vendor verify` and before every build. Nothing else about the lock changed; the twelve repositories of 1.0 rebuild byte for byte beside the five.

"Staged" means the contract tree is copied into a throw-away Foundry project whose settings mirror the upstream solc-js script (same compiler version and commit — `0.8.28+commit.7893614a`, the version recorded in the upstream Sepolia deployments — same optimizer, runs, EVM version and metadata settings). Only the orchestration changes; the compiler input does not. Source paths in the staged project equal the upstream script's source names, so even the metadata hash is expected to match.

## Deployed revision versus locked source (Sepolia)

The upstream reference deployments on Sepolia were made at various revisions. `worlds/sepolia.json` records the deployed revision per contract so the doctor can label a layer-3 mismatch as *known* rather than as a defect. Two Sepolia doctor runs on 2026-10-30 (blocks 12023355 and 12023430, publicnode RPC, run from the project's EC2 box) established the table below against the address book alone (Pass 210, Fail 6 — all known —, Unknown 2, Not tested 10, Not applicable 23). The committed report, `deployments/sepolia.doctor.example.json`, is the run of 2026-11-01 (block 12040269) against the completed world `deployments/sepolia.example.json` — the address book plus the 15 contracts `foga world deploy` added from the bundle — with the genesis evidence for layer 5: **Pass 234, Fail 1 (known), Unknown 2, Not applicable 25**; layer 1 Pass (the chain id, and code at all 51 addresses), layer 2 Pass 85 with the two Unknown below, layer 3 Pass 49 and the one known Fail, layer 4 Pass for all 36 wiring checks, layer 5 Pass for the ten standards and ERC-8004.

| ERC | Deployed on Sepolia | Locked source | Doctor layer 3 (2026-10-30 on the address book; 2026-11-01 on the completed world) |
|---|---|---|---|
| 8338 | KERNEL v4.3 (frozen) | same | Pass |
| 8414 | TASK-KERNEL v3.2.1 (2026-09-05) | kernel sources unchanged since 2026-08-23; later commits add companions and tests | Pass (second run). The first run had reported Fail for `TaskToken` at identical code size (23,766 bytes): the TaskVault creation code embedded in TaskToken carries its own metadata hash, which depends on build paths; since v0.1.1 the identity rule masks nested metadata hashes |
| 8419 | registries rev 5, bridge rev 6, verifier and adapter rev 4 | rev 6 sources | Pass for all seven |
| 8434 | 2026-10-15 (solc-js 0.8.28) | R2.10 (documentation and vectors revised since) | Pass — the staged solc 0.8.28 build matches the solc-js deployment |
| 8434 (ARD fixture) | ard-onchain-framework fixture from aid-standard commit 32ce5f7b, 30 d / 365 d | R2.10 | Fail (known: older source) |
| 8436 | revision 3 (2026-10-15) | revision 3 | Pass |
| 8444 | v1.1 adoption (2026-10-16); adapters from v1.0 | v1.1 | Pass for all five |
| 8447 | revision 2.1 + revision 2.2 decision adapter | v0.3.2 | Pass for all eight |
| 8454 | 2026-10-21 | same contracts | Pass |
| 8468 | revision 7 (2026-10-27) | v0.8.2 = revision 7 | Pass for all five |
| 8471 | upstream: **revision 3** (2026-10-29), kept under `upstreamNotAttached`; in the completed world: FOGA's **revision-4** instance, 13 contracts deployed from the bundle on 2026-11-01 | **revision 4** | 2026-10-30, on the upstream instance: Fail (known) for ADRFBindingModule, ADRFFilingModule, DuplicateSettlementVerifier and ADRFServiceEscrow, exactly the four units revision 4 changed; the escrow also declared revision 3's `IADRFObligationSource` id, not the revision-4 id `0xa52f2870` (revision 4 added `recognizesBreach` to that interface). 2026-11-01, on FOGA's instance: Pass for all 13; the escrow declares `0xa52f2870`; its `IADRFExecutor` and `ISettlementLedger` ids are Unknown on layer 2 (built from both, declares neither, upstream publishes no id for them) |

Layer 4 on Sepolia (2026-11-01, completed world): all 36 wiring checks passed, including `AgentAdapter.identityRegistry` against the recorded fixture registry (seam 1 below) and the ERC-8471 modules against FOGA's registry and escrow. Authority readouts: ARD registry owner `0xCcFDEE360c9CDc79005e4ddA9845f3A24EE37A25` (session-held upstream key), KYA bridge owner `0x0690119CF9C484cf1700122e6b2075Ba6b7A1492`, Allowlist owner `0x91E946F5633306f173D6E5d93aD3a040c4211da1`, ADRF escrow admin `0x3D177ecaa56402335fC7C6449d35bC1Fa68Bc1b8` (W, the deployer of FOGA's instance; the upstream revision-3 escrow's admin was `0x2cF07458835437ce44C06f92BbfD30CCd3794dCF`), escrow binding `0x0eab5b7a…` (FOGA-Service-v1, bound in T0), AUF unit count 14 (7 before the genesis; the genesis registered units 8–10 for the cells, 11–12 for A's skills, 13 for the swarm, 14 for A-prime).

## Seams found while locking

1. **ERC-8444 agent kind on Sepolia is anchored to ARD's own fixture AIDRegistry** (`0x36E4a7BDe8a9D7d445042495180b64C7AF77Fd7E`, 30 d / 365 d liveness), not to aid-standard's reference instance (`0x01C05738eebD20DC80bBb9Fa1Ceb1165af8dA00F`). The registry owner is a session-held upstream key, so `registerKind` cannot be called again. Consequence, implemented in Phase 2c: `worlds/sepolia.json` names the fixture instance as the **backing registry** (`8434/AIDRegistry(ard-fixture)`) and the cells bind, heartbeat, take over and retire there as well as in the reference instance their accounts gate on (docs/genesis.md, "Running on a public chain"); the config carries a layer-4 expectation for the adapter. Suggested upstream change: let the agent adapter's identity registry be configured, or allow more than one adapter per kind.
2. **ERC-8447 eligibility modules other than Allowlist were never deployed** (and upstream tests them only against in-file mocks). `foga world deploy` adds ERC8004Eligibility and IdentityStateEligibility from the bundle (they are plan steps the Sepolia config does not list); the genesis deploys AssertionLevelEligibility and CompositeEligibility once a scheme exists (T4); there is no owner restriction on doing so.
3. **ERC-8471 revision 3 is deployed while revision 4 is the locked source** — and the two cannot be combined: the binding module admits only sources that declare its own revision's `IADRFObligationSource` id, so a revision-4 escrow cannot be bound to the revision-3 registry, nor the revision-3 escrow driven by revision-4 code. The Sepolia config therefore lists no ERC-8471 contract (the upstream addresses are kept under `upstreamNotAttached` for traceability) and `foga world deploy` deploys the whole revision-4 stack from the bundle with W as deployer, so the doctor checks FOGA's instance against the locked source and the genesis binds an escrow W administers. When the upstream revision-4 run lands, the addresses move back into `contracts` and the config attaches again.

4. **ERC-8507's relation source on Sepolia is bound to AAF's own fixture anchor registry** (`AAFBoundAnchorRelation` `0x65B8755d22bDcDC6A96EaE5FE46B433E208949D9` over `0x7D9dC571C3B9Ab12B58b7Fc1556a3142E5073Ae7`), the same shape as seam 1. The Sepolia config attaches the registry and the guard and leaves the relation source to `foga world deploy`, which constructs FOGA's own over aid-standard's AIDRegistry — and, since 2.0.3, FOGA's identity evaluator (`8507/FogaIdentityEvaluator`, over the official ERC-8004 registry and aid-standard's AIDRegistry), which no upstream run provides; the upstream `AAFCredentialHistoryEvaluator` (bound to AAF's fixtures, and in any case not FOGA's default admission) and the ACCF interaction gate (bound to the upstream run's policy) are not attached either. The upstream `ACCFUnitRegistry` links the libraries of the upstream runs, whose addresses the evidence does not record; FOGA deploys no library for a registry it attaches (the two library steps are skipped where the unit registry is attached), and the doctor's layer-3 identity masks the link slots as for every linked contract.
5. **ERC-8523's ERC-8490 adapter reads a newer maintenance head than the locked ERC-8490 registry returns** (2.0.1). `ACCFAdapter8490` at ai-cell-completeness `6bd1892` declares `headOf` with twelve members (`lastCycleEndedAt` last), while agent-meditation-mechanism `58499030` — the registry FOGA deploys and attaches — returns eleven; the adapter's decoding reverts, so a statement carrying a live reference to a cell's maintenance state would never apply (adapter error). FOGA probes every reference the way the statement registry will before attaching it (`Completeness.probe`), so the maintenance requirement's self statement carries no live reference in 2.0.1 and says why; its facts document commits to the head the node read. The ERC-8468 and ERC-8419 adapters read the locked registries correctly and their references are attached. Moving the ERC-8490 lock to a revision with the twelve-member head (a new registry, an in-place extension of each world) closes the seam; it is not part of 2.0.1.

The general rule these seams share: an attach-mode config lists what the upstream records provide at the locked revision; the plan steps it does not list are deployed from the same bundle by `foga world deploy`, recorded as such in the world file (`deployed by FOGA from the bundle`), and the doctor treats them like any other contract. `scripts/attach-rehearsal.mjs` rehearses that path on anvil in CI.

Known and non-blocking: the rev 1–5 deployer key of kya-standard is lost upstream (FOGA registers its own schemes); the ARD registry owner key is session-held (the four kinds are already registered); the vendored TaskToken fixtures in four repositories are byte-identical to task-token-standard HEAD although their READMEs cite three different commits (a documentation issue); the three `SignatureChecker.sol` copies differ (no runtime effect); schema `$id` conventions differ across repositories (the SDK will carry a schema map).

## ERC-8004 anchors

| Chain | Identity Registry | Reputation Registry | Validation Registry |
|---|---|---|---|
| Sepolia | `0x8004A818BFB912233c491871b3d84c89A494BD9e` (used by all upstream runs) | `0x8004B663056A597Dffe9eCcC1965A193B7388713` | to be re-checked; upstream bound kya-standard's companion `ValidationRegistry8004` |
| Ethereum mainnet, Base and 23 other mainnets (CREATE2, same addresses) | `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432` | `0x8004BAa17C55a88189AE136b182e5fdA19dE9b63` | `0x8004Cc8439f36fd5F9F049D9fF86523Df6dAAB58` |

Local worlds deploy `Identity8004Stub` instead; it is labeled as a stub in every world file and must never be presented as the reference registry.
