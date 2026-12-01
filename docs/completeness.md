# The cell's completeness (ERC-8523: foga accf …)

ERC-8523, the AI Cell Completeness Framework, is the programmatic covenant of this program: it says what it means for a cell to be complete — **infrastructure**, **protocol** and **economic** completeness, all three, under a named profile — and it makes that a *computed* result. No registry stores "complete". A unit's record commits to its **Unit Descriptor** (who it is, what it answers for, how it is controlled) and its **Cell Manifest** (twelve separately committed entries: eight configuration sections and the schemes of four lifecycle capabilities); assessors issue **Completeness Statements** about requirements of a **Completeness Profile**, each bound to the exact state it was made for; and `evaluate(unit, policy)` derives the view on every read from the statements, the unit's current record and the consumer's **policy** (which assessors it accepts, how they combine, which operating states, whether dynamic evidence is read again). Every change is a **Transition Record**.

2.0.1 brings ERC-8523 into the kernel: a cell registers its unit at birth, keeps its manifest in step with its configuration, assesses itself against the program's profile and keeps that assessment current, and says on its card what its own view is. The registries are part of the base set since FOGA-Cell-v3 (2.1.0), whose `completeness-record` clause a cell born under it holds: a world written before 2.0.0 gains them with `foga world deploy --resume` (docs/world.md) and a cell born before with `foga cell extend --covenants 8523`. The code: `src/core/accf.ts` (the registries, the hashing, the Baseline, the economic rules — held to the upstream vectors by `test/accf.test.ts`), `src/core/completeness.ts` (FOGA's profile, documents and self-assessment rules), `src/node/completeness.ts` (registration, reconciliation, assessment), `src/node/completeness-watch.ts` (the watcher), `src/tools/completeness.ts` (the capabilities).

## What is on chain, and what it means

| On chain | What it is | What it is not |
|---|---|---|
| the unit (`unitOf`) | the cell's record: subject (the account, as the ERC-8419 `account` subject its KYA assertions are about), controller (the owner's key), operating state, descriptor hash, manifest root, entry bitmap, the boundary, control, authorization and manifest versions | a verdict; registration states nothing about completeness |
| a claim (`isAccountOf`, `claimantOf`) | the account's own, exclusive claim: the account is inside the unit's boundary, which is what the reference adapters ask of a binding's adopter or a maintenance subject that is not the controller | a second unit can hold it: a key has one claimant |
| a grant (`operatorOf`) | what the account may do on the unit without being its controller: the manifest scope, until a date | anything the operator key holds: the operator reaches the grant only through the account |
| an entry (`entryOf`, `revisionOf`, `relationOf`) | one manifest entry's commitment, its revision (advanced by every transition that names it, also when the commitment is restored), the entries it declares it depends on | the entry's content (the manifest document, served at `/documents/completeness/manifest.json`) |
| a statement (`statementOf`) | an assessor's result for some requirements of one axis, with the dependency mask and the dependency digest of the state it was made on, its method, window, validity, evidence commitment and references | true forever: it stops applying the moment anything its dependencies reach changes, when it expires, is revoked or a referenced record lapses |
| a policy (`policyOf`) | a consumer's immutable rule for reading statements | owned by the unit: anyone registers one; a relying party fixes the id it relies on |
| `evaluate(unit, policy)` | the three axes, overall, `cellComplete`, the open requirements, flags, a receipt committing to everything read | stored anywhere |

## The profile

The program carries one profile, **FOGA cell profile 1.0.0** (`fogaProfile()`): it claims the Baseline Requirements — one unconditional requirement per Baseline class, in the table's order (requirement *i* is class *i* + 1), each with the class's minimum dependencies and a statement of what a FOGA cell shows for it. It is built in and canonical; its content hash is the same everywhere. Its *id* is the publisher's (`keccak256(chainid, registry, publisher, contentHash)`), so:

- when the world's maintainer published it, the world file says so (`completeness.profile`), and every cell of the world states itself under that one id — a relying party's policy names one profile;
- otherwise the owner publishes it when its first cell registers (one transaction, ~1.9 M gas with a data: URI), and the owner's cells share it.

A reader verifies a profile by content, the whole requirements array, its order and dependencies, the Baseline flag and the id — not by the content hash alone, which says nothing about what the registry checks statements against (`verifyProfile`; the preflight and `accf_status` do it, and the genesis's T0 check).

## The descriptor and the manifest

The **descriptor** (`cellDescriptor`) names the subject (the account), the kind (`agent`), four duties every FOGA cell commits to (stable across configuration changes, so a running cell's boundary moves only by an owner's act), the boundary (the account; the ERC-8004 agent, the ERC-8434 anchor, the ERC-8444 record and the ERC-8454 unit as resources; its kinds of obligation), the control mechanism and how it is restricted, resumed and exited. Its metadata (the cell's name, the program, the endpoints) is not committed.

The **manifest** (`cellManifest`) commits twelve entries, none of which moves on its own — no balance, no clock, no state root a maintenance cycle advances; an entry changes when the cell's configuration does:

| Entry | Holds | Changes when |
|---|---|---|
| execution | the runtime kind, the chain and network, the host's supply and exit | the cell moves to another chain (never by itself) |
| intelligence | the model provider and name, the capacity (calls a day, tool calls and acts a tick), the substitute and the degraded mode; since 2.0.5 the metering once the cell holds a series (ERC-8506: the ledger, the holder, the consumer, the series by model) | the model configuration changes; a series is issued or bound |
| state | the operation store, the configuration, the ERC-8490 documents, continuity | the program's state model changes |
| capability | the program and version, the skills held (token, version, package hash), offered, executors, entrances | a skill is minted, updated or offered; the program is upgraded |
| maintenance | monitoring, recovery, the ERC-8490 registry, policy hash, required layers and controller | the maintenance policy changes |
| protocol | the covenants used with their roles (since 2.0.3 also ERC-8507 once the admission is adopted, ERC-8501 once the record is declared; since 2.0.5 ERC-8506 once the cell holds a series — its role listed since 2.1.0; since 2.1.0 ERC-8525 once the cell declares the profile its backend runs); the ERC-8468 specification and binding (and an adopted one) | a covenant enters the cell's world or the cell takes one up; the cell adopts a specification |
| economic | the accounting boundary (the account; the operator as gas payer), the method (since 2.0.5: every settlement branch once, the inference priced from its receipts, the declared costs, an undeclared cost unknown), the window, the classes, the budget caps, the replenishment arrangement (the declared path, or the owner's discretion) | the budget, the operator, the window or the declared path changes |
| control | the account and revision, the four credentials, the account's ERC-8523 grant (used by the operator through the account), the operator scope groups, revocation | a role rotates; the scope changes |
| scheme: lineage / interaction / maintenance / composition | the capability's preconditions, authorization, resources, mechanism, target, checks afterwards and feasibility (a commitment to the program's genesis rehearsal plan for it) | the program's mechanism changes |

Declared relations (`dependsOn`, part of the entries): the lineage scheme depends on the control section and the protocol bindings, the interaction and composition schemes on the protocol bindings. A statement depends on the closure of its mask under these relations.

## Registration (the owner's act)

At birth (step 12 of `foga cell init`, docs/node.md), or by `foga cell extend --covenants 8523` / `foga accf register` for a running cell, the owner sends what is missing of:

1. the profile (the owner's, when the world names none and it does not exist yet), by the owner's own transaction;
2. the unit, registered **by the owner** — the owner is the controller — with the descriptor, the twelve entries, the three relations and the registration's Transition Record;
3. the **account's** grant on the unit — the **manifest** scope, nothing else (no state, boundary, succession, derivation, composition or claims), for `completeness.grantDays` (365) — by the owner;
4. the account inside the unit's boundary: the owner approves it, and the account claims itself (`claimAccount`, its own call, made by the owner through `execute`);
5. the cell's own policy (the self view: the account alone as assessor for all three axes, the FOGA self-assessment method, the active state, live evidence), by the owner's transaction;
6. on a running cell, the operator's allow-list entries of the `completeness` scope group: `transition` on the unit registry; `issue`, `issueBatch`, `revoke` and `registerPolicy` on the statement registry.

Only the claim goes through the account, so only it can meet the allow-list: on a one-key cell (owner = operator) the `claimAccount` pair is one of the owner's pairs opened for such a cell alone (`OWNER_EXECUTE_SCOPE`, `src/genesis/operator-scope.ts`; docs/meditation.md, "A one-key cell"). Each is a keyed operation; what is done already is not planned again; the plan is frozen so a resumed run sends the same calldata. A unit id comes from the registry, not from the cell, so a run that stopped after the registration was mined but before the node kept it (a crash, a failure of a later step, an endpoint that showed the receipt late) would otherwise leave a cell that registers again: since 2.0.4 `accf_register` first reads such a unit back from the store's own `accf.register` operation and the plan frozen under its job — live, controlled by the owner, about this account — keeps it as the cell's unit with what the same job established, and goes on from there (`accf-unit-recovered`): a cell never gets a second unit. `accf_register` also renews the account's grant when less than a fifth of its term is left (the preflight warns before), and refuses with the state found when nothing is to be done.

**Why the owner controls the unit and the account holds the grant.** The operator key sends nothing anywhere but to the account — every one of its transactions is the account's `execute` with an allow-listed target and selector (the doctor's Loop D verdict) — so the guardian's suspension and the owner's rotation reach all it does. The allow-list, though, is by target and selector: were the account the unit's controller, one `transition` pair would hand the operator every kind of transition, a retirement among them. With the owner as controller and a manifest-only grant to the account, the registry itself refuses the account a retirement, a boundary change, a suspension or a succession, whatever its allow-list says (the genesis checks it: `accf.scoped`); those stay the owner's, and the operator, through the account, can commit what the cell has become and nothing more.

## Transitions

- **The manifest kept in step** (`accf_reconcile`, the operator through the account, under the account's grant): the node compares the entries it would commit now with the registry's and records an **upgrade** for the ones that changed (and any relation that changed). Every statement whose dependencies reach a changed entry stops applying at once — the registry's digest of its dependencies no longer matches; every other statement stands. After an act that changes what the manifest describes (`skill_mint`, `skill_update`, `spec_adopt`, `meditate_enroll`, `meditate_policy`, `scope_complete`, `flow_open`) the catalog commits the manifest again in the same run when the node holds the operator's key; a configuration edit (the model, the budget) is committed by the watcher.
- **A rollback** is an upgrade back to an earlier commitment: the root returns, the entry's revision does not, and no statement made before revives.
- **An operator rotation** (`operator_rotate`) sends nothing to the unit registry: the grant is the account's, and the new operator reaches it through the account; it then commits the control section (the credentials changed).
- **Succession** (the lineage scheme, genesis T9): the owner, controller of both units, releases the predecessor's account from its boundary (a unit retires only with nothing left without a bearer), proposes the succession on the predecessor and accepts it on the successor with the successor's new descriptor; the predecessor's unit is retired, and nothing it held — no statement — is the successor's.
- Boundary changes and retirement are the owner's own acts as the controller; 2.0.1 sends none of its own.

## The self-assessment

`accf_assess` (an act of the cell through its account; the account is the assessor) reads the cell as it is — the RPC, balances and the gas floor, the model and its credential, the store, the skills' packages, the ERC-8490 head and overdue layers, the binding's verdict, the identity's owner and the anchor, the standing, the allow-list, the unit's controller, the account's claim and grant, the window's figures (the economics report's since 2.0.5) — into one facts document (`foga.assessment-facts/1`, committed by every statement and served under `facts/`), and applies the program's rules to the 27 requirements (`assessSelf`):

- **infrastructure**: execution (the RPC answers, the operator holds its gas floor, the account its working capital), intelligence (the deterministic runner needs nothing; a model adapter needs its credential), state (the store; enrolled in ERC-8490 where the world has it), capability (every held package matches its token; every offered skill is held and executable), maintenance (enrolled, nothing overdue; **undetermined** on a world without the registry), control (the owner controls the unit, the account is inside its boundary and its grant is in force), the four mechanisms (the program's, rehearsed by its genesis, with the cell's materials at hand);
- **protocol**: identity (the ERC-8004 agent owned by the account, the anchor kept alive; the standing where attested), authority (the allow-list complete, the account's grant in force), rules and safety (the binding Satisfied), continuity and the four schemes' rules;
- **economic**, by the Baseline's economic rules over the figures of the cell's economics report (since 2.0.5, docs/economics.md: every settlement branch counted once, the gas measured, the inference priced from its ERC-8506 receipts, the costs the owner declares): accounting satisfied (stated); **surplus** satisfied or not only on a complete cost basis, **undetermined** while a class is unknown (a cost not declared — the host, say — is never read as zero); **solvency** decided only on a complete cost basis (the next window's obligations are this window's full cost, projected), undetermined otherwise; **replenishment** satisfied when the declared path (`economics.replenishment`) covers the gas, the inference and the hosting from the cell's own income, not satisfied while any of them stays at the owner's discretion; the schemes' resources by the gas the cell holds.

So a healthy cell's own view without a declared cost basis or path is *I satisfied · P satisfied · E not satisfied* — not cell-complete — and its card says so. That is the design of ERC-8523: completeness is computed, not written.

**Statements.** The findings are grouped into statements: requirements of one axis with one result, the same dynamic evidence and the same reach (under the relations) into the intelligence and capability sections share one statement (`groupFindings`; a dozen statements for a healthy cell). A change of the model then leaves exactly the requirements whose dependencies reach the intelligence section open — classes 2, 4, 14, 21, 23 — and a program or skill change exactly the capability-bound ones; the statements that do not reach the change stand. Each statement is issued with the dependency digest the node read; the registry refuses it (`StateChanged`) if that state moved before it is mined, so a snapshot never stands for a later state. Statements are valid `completeness.validityDays` (30) and re-issued `renewBeforeDays` (7) before they end.

**Dynamic evidence.** Where the world has the reference adapters, a statement carries live references to the records it rests on — the ERC-8468 binding (safety), the ERC-8419 assertion (identity, when attested) and the ERC-8490 maintenance state (maintenance) — and an evaluation with live evidence reads them again: a lapsed record makes the statement stop applying. A reference is attached only when the adapter supports it *now* (the node probes it the way the statement registry will); otherwise the finding stands on what the node read and says why. In 2.0.1 the ERC-8490 adapter of ERC-8523 v0.1.2 reads a maintenance head with a field the locked ERC-8490 registry does not return, so the maintenance requirement carries no live reference (seam 5, docs/version-lock.md).

## Views

- **The self view** — the cell's own statements under its own policy — is what the card shows (`completeness` block, `complete` line), kept by the node from its last read. It is not an independent assessment.
- **Any other view** is a policy away: `foga accf policy --assessors <addr>[:axes],…` registers one (single assessor, per axis or per requirement; a conflict rule; the states accepted; live evidence), and `foga accf status --policy <id>` (or `accf_status` over MCP and HTTP, a public read) evaluates the cell under it. The genesis's T10 shows both side by side: the cell's own view not complete, an independent one (the cell for infrastructure and protocol, an auditor for the economic axis with simulated figures, said to be simulated) complete — from the same registry, on the same read.

## What the node does on its own

The completeness watcher (`completeness.auto`, every `checkEverySeconds` = 900 s, one act a tick, as the caller `watcher`): it commits the manifest when an entry changed (and the account's grant allows), else issues again the statements that no longer stand, else reads the self view for the card. A missing or ending grant is said in the tick line and the preflight (the owner renews it with `accf_register`).

## Costs

On anvil with data: URIs: the registration ~2.2 M gas, all the owner's (the unit ~1.5 M, the grant, the approval and the claim ~0.4 M, the policy ~0.25 M) and, once per owner without a world profile, the profile ~1.9 M; a full self-assessment ~5–6 M in three transactions (one per axis), the operator's through the account; a reconciliation 0.6–0.8 M. With a public URL the documents are locators, not data, and the calldata shrinks to a fraction. The operator's day's gas budget (`policy.budget.dailyGasWei`; `foga join` sets 0.02 ETH) must hold a full assessment; the catalog's budget gate refuses it otherwise, and the watcher says so.

## Commands

| Command | Capability | Key | What it does |
|---|---|---|---|
| `foga accf status --config … [--policy <id>] [--as-json]` | `accf_status` | none | the record, whether the manifest is in step, the profile verified, the account's claim and grant, the statements and whether each applies, the self view, the view under a policy, the history |
| `foga accf register --config …` | `accf_register` | owner | the profile, the unit, the account's grant (or its renewal) and claim, the self policy, the `completeness` scope |
| `foga accf reconcile [--reason …] --config …` | `accf_reconcile` | operator | commit the manifest as the cell is now, through the account |
| `foga accf assess [--force] --config …` | `accf_assess` | operator | issue again, through the account, the statements that no longer stand (all with `--force`) |
| `foga accf policy --assessors … --config …` | `accf_policy` | operator | register an evaluation policy, through the account |
| `foga cell extend --covenants 8523 --config …` | the above | owner | the world file's entries, the registration, and for a one-key cell the first assessment |

## Not in this batch

The economic axis is measurable since 2.0.5 (ERC-8506 metering for inference costs, a declared cost basis, a declared replenishment path: docs/inference.md, docs/economics.md); whether it holds is a matter of the cell's real work and income. The AAF admission and the GEOF declaration enter the manifest's protocol section when the cell uses them (since 2.0.3: docs/admission.md, docs/geo.md), FHE-IF when the cell declares its profile (since 2.1.0: docs/confidential.md); FOGA-Cell-v3 (2.1.0) makes ERC-8523 part of the base set with a clause of its own — the record kept, the manifest in step, the three axes reported as the registry computes them, not satisfied and undetermined included — and says that adopting it is not a claim of completeness (docs/specification.md). The cell uses no derivation or composition (ERC-8523 membership) and claims nothing but its account; a boundary change is an owner's act the program does not send on its own. `foga cell migrate` does not yet carry a unit across (the genesis's T9 shows the succession): a migrated cell's owner registers the successor's unit with `foga accf register`.
