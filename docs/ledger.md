# A cell's books (ERC-8548: foga ledger …)

ERC-8548, Agent Trial Balance, gives an agent books that others can check: a **stream** bound to one version of an ERC-8454 unit, opened by an issuer under a content-addressed accounting policy, and a **close** per period — the roots of its journal and trial balance, the totals, the hash of the close document — kept by the registry; a **review** of a close by anyone who recomputed or checked it. The registry keeps commitments, never the journal itself (Tier A, commit-only): the journal is a document of the issuer, published so that anyone can rebuild the close hash from it.

3.0.0 brings the books into the kernel and the node. The registry came with the world layer of 3.0.0 (docs/world.md); it is part of the base set since FOGA-Cell-v4, whose `books-by-close` clause a cell born under it holds. A cell born before is brought onto it with `foga cell extend --covenants 8548`. The code: `src/core/atb-resolve.ts` (the reference resolver of revision 1 since 3.1.0, of revision 2 since 3.2.0: the identifiers, the posting hash, the journal and trial-balance roots, the lot tables, the statements, the close hash, the close statuses), `src/core/atb-resolve-r0.ts` (the resolver of revision 0, which 3.0.x shipped, for the streams opened under its policy), `src/core/ledger.ts` (FOGA's policy, the postings a cell's records give, the stream and the close inputs, the reviews), `src/node/ledger.ts` (the books in the node), `src/tools/ledger.ts` (the capabilities).

## The stream

| | What FOGA does |
|---|---|
| issuer | the cell **account** (D1): it opens the stream as the **Definition Controller** of the cell's ERC-8454 unit — the account registered the unit at the cell's birth — so the registry verifies the reporting authorization on chain |
| who opens it | the **owner**, through the account (`execute`): at birth on a world that has the registry, or by `foga cell extend --covenants 8548` (`ledger_open`). A one-key cell on an account before revision 3 is scope-checked as its operator even for that call, so the opening is among the owner's pairs its allow-list carries, opened in the same job (3.0.1); an opening that failed before it was broadcast is retried as a new job |
| the unit | the latest version of the cell's unit when the stream opens (its id, version and boundary hash) |
| basis, measurement | Self, Financial |
| policy | FOGA's accounting policy, content-addressed (`x:foga:policy:native-accrual@5` since 4.0.0, `@4` since 3.2.0, `FOGA_POLICY_ID` = keccak256 of its RFC 8785 form, the same on every chain): accrual recognition, the native currency of the stream's chain in its smallest unit (wei, no price is ever read), Base Chart v1, the cash scope limited to the account's native balance; and what revision 1 of the ERC asks a policy to state — the flags it applies (cash scope, restricted, custody, capacity), its lot-measured accounts (none: the unit of account is the native currency at its amount, anything else a quantity), its profile (custom: no base profile counts in a native currency) and a grace of 30 days to re-issue a close that carried from a superseded one; the document in the form of the ERC's accounting-policy schema (the id in the extension namespace `x:foga`, the reconciliation among the measurement statements); and, from `@4`, the ERC-20 assets a stream names when it opens, kept as quantities and cited against the ERC-8458 statements about the cell's agent (below, "Named assets and income statements"). A stream opened before keeps its policy: 3.1.1's `x:foga:policy:native-accrual@3`, 3.1.0's `foga:policy:native-accrual@2`, 3.0.x's `foga:policy:native-accrual@1` (below, "Two revisions of the ERC") |
| periods | consecutive and non-overlapping, `[start, end)` in UTC, from the moment the stream opens: 30 days (`ledger.periodSeconds`, fixed when the stream opens; shorter only on a local chain) |
| tier | A: commit-only. The journal is published by the cell with every close (`/documents/ledger/journal.json`) |

The descriptor and the reporting authorization the stream commits to are kept under `ledger.dir` and served at `/documents/ledger/descriptor.json` and `authorization.json` (a data: URI when the node serves nothing).

## A close

The **operator** closes each period through the account once it has ended (`ledger_close`; the `ledger` scope group, `ATBRegistry.closePeriod`), in order, and the watcher does it on its own when the node holds the operator's key (`ledger.auto`). The postings come from what the cell's own records say happened in the period:

| Record | Posting |
|---|---|
| the stream opened in the period | the account's balance at the opening block, carried in (`carry-over`) |
| a reward that reached the account — a settlement that paid it, a credit it withdrew | task income (4000), recognized when it reached the account |
| a deposit into a tender's vault (`tender_mint`, `tender_fund`), the bond of an ERC-8447 declaration (`str_assent`) | still the cell's asset where it went (1500) |
| a sweep to the owner, the operator's gas paid from the account (the replenishment path) | a distribution to the owner's side (3100); under `@5` a replenishment for inference settles the payable for the metered receipts first (2000 against 1000) and what exceeds it is the distribution |
| any other value the account sent | an expense the policy does not classify (5900), disclosed as a measurement gap |
| the gas of every transaction the cell's keys sent for it, per paying key | an expense (5030) settled by the owner without a repayment obligation: a non-cash contribution (3000) |
| under `@5`: every ERC-8506 request settled with a reported usage, under the price and the ETH rate the owner declared | metered inference: an expense (5000) owed to the model's supplier (2000), its amount the tokens times the declared rate in wei, rounded half to even, with the `metered` entries (one per token class, over the request's interval, attested by the settlement transaction) a reader recomputes it from; a request without a usage report, a price or a rate is not posted (its cost is unknown, never zero) |
| under `@4` and `@5`: the account's balance of each named ERC-20 asset when the stream opened; every `Transfer` of one into or out of the account | quantities in 1400 with no amount, carried in or moved in or out, each a measurement gap; a receipt that a statement of the agent's named writer counts cites it (3.2.0) |

Then the **reconciliation**: the cash account (1000) — and under `@4` the quantity of each named asset — is compared with the account's native balance (its `balanceOf` of the asset) on chain at the period's end (the last block before it; an RPC that keeps no state for that block gives the current balance, and the posting says so). A difference the records do not explain — an inflow the node never saw (a swarm's distribution, an acceptance paid by a demander's transaction, a transfer from the owner) — is posted as an **unattributed movement** and disclosed as a measurement gap. It is never hidden, and never spread over other postings.

The postings of the period and the reconciliation are fixed the first time they are computed, so a retried close sends the same close. The close is resolved under FOGA's policy by `src/core/atb-resolve.ts`, and before anything is sent the registry is asked to compute the close hash of the same input (`computeCloseHash`): a disagreement refuses the close. A posting that would break the ERC's rules refuses it too. Once the registry has the close, the period's postings join the ones already closed — exactly as they were closed — and the journal is published again: every close the cell made is recomputable from the one journal the node serves.

## Recomputation by another cell

`ledger_review` (`foga ledger review --journal <url|file> --period <n>`, the operator) replays another cell's published journal under FOGA's policy **in that stream's own context** — the posting hashes include the stream id, so the same postings in another stream give another close (D2) — rebuilds the close of the period named and compares it with the close the registry keeps. The conclusion, `consistent` or `inconsistent`, is recorded through the account as a **Recomputation** review, the report kept under `ledger/reviews/` and served. Refused when the stream is not kept under one of FOGA's policies or the journal names another policy than the stream, when the period has no close, when the journal breaks the ERC's rules, and when the stream is the cell's own: a review is a third party's.

## How a close is cited

A report that states the cell's economics cites the close it rests on with what makes it unambiguous (D5): the chain, the registry, the unit and its version, the stream, the period and its version, the policy and the revision of the ERC (`closeReference`). The economics report carries it (`books.reference`); so do the card (`facts.books`), `ledger_status` and `/healthz` (the stream and the number of periods closed).

## Two revisions of the ERC (3.1.0)

ERC-8548's revision 1 (agent-trial-balance `de0c4d1`) keeps the contracts and the close hash formula and changes the documents: lot tables and disposals (FIFO, average or specific identification, their root committed through the close document), the restricted and custody flags beside the cash scope, three base policy profiles, a policy's grace for re-issuing a close, the reporting authorization stated with its kind, whether it was verified and on what basis, the disclosure gaps listed, and the status of a close over time (final, provisional, overdue, superseded). A policy names everything that changes a close, so a stream keeps the policy it was opened under:

| The stream | Its policy | Its journal | Its closes resolved by | Cited as |
|---|---|---|---|---|
| opened by 4.0.0 or later | `x:foga:policy:native-accrual@5` | the journal schema's form, the named assets among its series, the metered inference with its `metered` entries | revisions 1 to 4 (`src/core/atb-resolve.ts`) | `agent-trial-balance b26011b (revision 4)` on a revision-4 registry, `c405da8 (revision 2)` on a revision-2 one, `de0c4d1 (revision 1)` otherwise |
| opened by 3.2.x | `x:foga:policy:native-accrual@4` | the journal schema's form, the named assets among its series | revisions 1 and 2 (`src/core/atb-resolve.ts`) | `agent-trial-balance c405da8 (revision 2)` on a revision-2 registry, `agent-trial-balance de0c4d1 (revision 1)` otherwise |
| opened by 3.1.1 | `x:foga:policy:native-accrual@3` (3.1.1's document, byte for byte) | the journal schema's form: `atb`, `kind`, the stream id an integer, the policy named (`stream.policy`) | revision 1 (`src/core/atb-resolve.ts`) | as above |
| opened by 3.1.0 | `foga:policy:native-accrual@2` (3.1.0's document, byte for byte) | as 3.1.0 published it: the policy named, the stream id a string | revision 1 | as above (its registry is of revision 1) |
| opened by 3.0.x | `foga:policy:native-accrual@1` | as 3.0.x published it: no policy named | revision 0 (`src/core/atb-resolve-r0.ts`, the resolver 3.0.2 shipped, byte for byte) | `agent-trial-balance 1c21fca`, whatever the registry: the rules that recompute its closes |

The node reads the policy a stream names on chain and follows it: the closes of a 3.0.x cell continue under `@1`, their hashes those 3.0.x would compute, and its published journal stays replayable by any reader of revision 0; a stream 3.1.0 opened keeps `@2` and the journal 3.1.0 published; a recomputation of another cell's close (`ledger_review`) takes the policy that stream names. A stream is never moved from one policy to another: a cell that wants the current policy for its books opens a new stream. 3.1.0's `@2` is not changed in place because it is content-addressed: a stream that names it names those bytes. It is superseded because its id lies outside the namespace the ERC's accounting-policy schema allows (`atb:` or `x:<namespace>:`) and it carries a top-level statement that schema does not allow, and 3.1.0's journal lacked the schema's `atb` and `kind` and wrote the stream id as a string: FOGA computed its own documents correctly, but a reader that holds documents to the ERC's schemas would refuse them.

`test/atb.test.ts` holds the resolver to the eighteen acceptance cases of revision 4 and its three base policies; `test/ledger.test.ts` holds each policy to the close hash its release computes for the same postings (the published 3.0.2 for `@1`, the published 3.1.0 for `@2`) and FOGA's documents under `@3` — the policy, the journal, the close, the reporting authorization and the recomputation review — to the ERC's schemas; a cell born by the published 3.0.2 had its first period closed under `@1` (rehearsed on anvil).

## Named assets and income statements (3.2.0)

A stream opened by 3.2.0 or later is kept under `x:foga:policy:native-accrual@4`: `@3`'s statements, and the ERC-20 assets the stream names when it opens. The configuration lists them (`ledger.assets`, each answering `decimals()` on the chain, or the opening is refused); the stream descriptor names each by its CAIP-19 identifier (`eip155:<chainId>/erc20:<address>`) and the journal by a series alias (`erc20:<address>`); the list is fixed when the stream opens.

| What happened | Posting under `@4` |
|---|---|
| the stream opened while the account held some of a named asset | its `balanceOf` at the opening block carried in: a quantity in 1400, no amount |
| a `Transfer` of a named asset into the account | a receipt: a quantity in 1400 (`in`), no amount — never income: what it was paid for is not known from the transfer, and no price is read. It names the task settlement of the same transaction when the books record one, and it cites the ERC-8458 statement of the agent's named writer that counts it (its writer, feedback index, seq and root) |
| a `Transfer` of a named asset out of the account | a disposal: a quantity in 1400 (`out`), no amount |
| the account's `balanceOf` at the period's end differs from the books' quantity | an adjustment of the quantity (`adjust`), disclosed as a measurement gap |

Every such posting discloses its measurement gap (no amount in the unit of account is established) and is recorded once, by the transfer's transaction and log index. A statement is evidence beside the transfer's own log, never the books: it changes no amount, no classification, no total and no completeness (docs/income.md). The statements cited are those of the writer the cell's agent names (`incomeWriter`), read once when the period's postings are first computed; nothing is cited where the world has no Reputation Registry, the agent names no writer, or the read fails — a citation is evidence, never a condition of the close. A stream opened under `@3` or earlier names no asset, and its journal and closes are what they were.

`test/ledger.test.ts` holds `@3` to the close hash 3.1.1 computes for the same postings, and `@4`'s named-asset postings to the ERC's rules and schemas: the quantity register, no amount, no income, the citation rule; `test/income-node.test.ts` closes a cell's first period with receipts of the world's test asset, the payments citing the named writer's statement and the mint citing none; the genesis's T13 closes C's first period under `@4`.

## Metered inference in the books (4.0.0, policy @5)

FOGA's policy has said since 3.0 that the reported usage of a metered request is an expense at the price the cell's configuration declares, owed to the provider until paid; the node posted none of it until 4.0.0, when revision 4 of the ERC gave a leg that follows from metered usage its form: `measurement.metered`, one entry per class with the unit, the interval, the quantity, the rate, the rounding and the attestation, from which a reader recomputes the leg's amount (`checkMetered`, `MeteredAmountMismatch` when it does not follow). A stream opened by 4.0.0 or later is kept under `x:foga:policy:native-accrual@5`: `@4`'s statements and the metered inference.

| What happened | Posting under `@5` |
|---|---|
| an ERC-8506 request settled on the ledger with a usage its supplier (or the self-supply drill) reported, under a model whose price the owner declared (`foga model price`, or `inference.pricing`) and whose currency has a declared rate into ETH (`economics.rates`) | an expense (5000) and a payable to the model's supplier (2000): two metered entries on 5000 — `unit: token`, `class: input` and `output`, the interval from the request's opening to its close, the tokens as quantity, the rate the declared price per million tokens converted at the declared rate and divided by a million (wei per token, a decimal string), `rounding: half-even`, the settlement transaction as attestation —, the amount their sum. The supplier is not named: the model is the cell's own |
| a request whose usage was not reported, or under no declared price or rate, or the deterministic runner's (it buys nothing) | nothing: no amount can be established, and an unknown cost is never zero |
| the owner's replenishment of the operator for inference by the declared path (`economics_replenish`) | the payable settled (2000 against 1000) up to what was posted and not yet settled, carried across periods; what the path pays beyond it a distribution (3100) |

The economics report prices the same usage the same way (`modelCost`); the books now carry it with the entries that make it recomputable. `test/ledger.test.ts` holds the metered posting to revision 4's rules — the amounts recomputed from the entries, half-even rounding, a tampered quantity refused — and `@5` to the ERC's schemas.

## Revision 2 of the ERC (3.2.0)

ERC-8548's revision 2 (agent-trial-balance `c405da8`) re-checks a Definition Controller's (or a delegate's) authorization at every close, not only at the opening, and records the result in the close (`authorizationVerified`): a close the account makes while it is no longer the unit's controller is recorded as not verified, its document's basis `lapsed`. FOGA's node asks the unit's controller before each close and writes the authorization the registry will record into the close document; where the account stopped or started again holding it between two closes, the journal carries the event (`controller-changed`, `controller-restored`) before the close it affects, so a reader that replays the journal rebuilds the same documents. A Recomputation review compares the authorization the registry records for the close with the basis its document states, and finds an exception where they differ. A registry of an earlier revision checks the authorization at the opening only: its closes are read as held, and cited with the revision they follow. The resolver is held to revision 2's fifteen acceptance cases (`test/atb.test.ts`).

## An opening resumed across releases (3.1.1)

The opening of the books is fixed in the store the first time it is planned (`init.atb.plan` at birth, `ledger.opening` for `ledger_open`), so a resumed opening sends what the first plan said. The plan keeps its policy with it: an opening a release before this one fixed is sent under the policy that release planned it with — as its descriptor, which every release wrote with the policy in it, says — never under the current one, which would open a stream its own descriptor contradicts. The stream is recorded with the policy it names on chain, read from the registry once it is open, so an opening an earlier release sent and this one only records is recorded as it was opened. 3.1.0 recorded its own policy in that case (an opening 3.0.x confirmed on chain, the node stopped before recording it, 3.1.0 resumed it); before every close the node compares the policy it recorded with the one the stream names on chain, and a record that differs follows the chain, journaled as `ledger-policy-corrected`, so the close is resolved by the rules the stream was opened under. `test/ledger-resume.test.ts` runs both interruptions on anvil — the opening confirmed and not recorded, the opening fixed and never broadcast — and the correction.


## What the node does not do yet

- The derecognition of a deposit: a reward the cell posted as a demander stays an asset (1500) until a posting moves it. When the tender pays it out or refunds it, the reconciliation discloses the inflow of a refund as a gap. A demander cell's 1500 balance is reviewed by hand in 3.0.0.
- The receivable of a credited reward: a reward credited at settlement is recognized when the cell withdraws it.
- Tier B (the journal on chain) and the revision of a closed period.

## Reading it

- `foga ledger status --config …` (`ledger_status`, public): the stream, every close, the period the next close waits for, where the journal is served, the latest close as a report cites it.
- `foga ledger open | close [--period <n>] | review --journal … --period <n>` (`ledger_open` the owner's, the others the operator's).
- `foga node preflight` (area `books`): the stream open.
- the genesis: T12 — A-prime's account opens its stream on its unit, its operator closes the first period through the account (reconciled to the account's balance), C recomputes the close from the published journal and records a Recomputation review, the owner rotates the operator (the old key's close is refused, the new key closes the next period) and hands the cell back to its own key; T13 — C's account opens its stream under `@4` naming the world's test asset, and its operator closes the first period with every receipt a quantity, the ones B's statements count citing them, reconciled to the balance, no income. The doctor's layer 5 attributes these checks to ERC-8548.
