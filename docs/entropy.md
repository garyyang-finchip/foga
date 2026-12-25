# A swarm's entropy (ERC-8568: foga entropy …)

ERC-8568, the Swarm Entropy Framework, lets anyone measure how a swarm's work was spread — over tasks, roles, members, methods — and lets anyone else recompute the number. A **measure** declares the axes, the tables and the metrics (Shannon entropies, mutual information, uncertainty coefficients, a mismatch), content-addressed in a measure registry. A **series** fixes one subject (a swarm of the world's ERC-8447 registry, verified at opening, or an external subject kept as given), one measure, one scope rule and one plan. An **observation** records, for one window, the commitments to the integer tables and to the evidence set, the values (micro-bits or parts per million, rounded half to even), the issuer's role as the registry verifies it, and the block it was read at; the tables themselves are a manifest the issuer publishes. Anyone **recomputes** an observation from its manifest and attests MATCH or DIVERGENT; anyone **compares** two observations under a declared policy, DIRECT only under one scope rule and with VALID readings on both sides, the difference formed before rounding. Corrections supersede, comparisons over a superseded reading go stale, a sealed series takes no new window.

4.0.0 integrates it with two registries in the world (`8568/SEFMeasureRegistry`, `8568/SwarmEntropyRegistry`, the second bound to the first at deployment and verifying native subjects at the world's ERC-8447 registry), FOGA's own recomputation client, one measure of FOGA's, a genesis step (T14) and the node's capabilities. The code: `src/core/sef.ts` (the registries' client, identifiers, encodings and commitments as Sections 5 and 6 write them), `src/core/sef-recompute.ts` (the arithmetic of Section 7, manifests, recomputation and comparison — written from the ERC, held to its math and encoding vectors in `test/fixtures/sef`), `src/core/sef-work.ts` (FOGA's measure, scope rules and plans), `src/node/entropy.ts` and `src/tools/entropy.ts` (the node).

## A reading is never a score

An entropy reading says how work was spread, in bits, recomputable from integer tables. It does not say whether the swarm did well, and the ERC itself allows no inference of improvement from a change in entropy. FOGA keeps that boundary everywhere: no reading enters the cell's completeness, its choice of tenders, its seats or anything else it decides; the doctor's layer 5 checks that observations recompute and that the registry's rules held, never whether a number is high or low; a restricted scope compared with its parent is INCOMPARABLE, never an improvement.

## FOGA's measure

`x:foga:measure:swarm-work@1` (`sef-work.ts`, served by every node at `/documents/entropy/measure.json`) counts one confirmed operation a seated member sent through its account in the swarm's work, once, at the covenant of the first world contract whose event the operation emitted (an `allocation` table, covenant × role) and one candidate of the swarm's ERC-8537 session at its derivation (a `methods` histogram). Six v1 standard metrics: `sef:allocation/h-task/v1`, `h-role`, `h-role-given-task`, `mi-task-role`, `u-task-from-role` (PPM) and `sef:diversity/h-method/v1`. Its id is keccak256 of the descriptor's digest and its metric, algorithm and unit ids, and nothing else: whoever registers it, under whatever URI, gets the same id. A swarm that kept no session reports the method metric as NOT_REPORTED — a zero value with validity 0, never a zero reading.

Two scope rules, each a document whose SHA-256 is the series' `scopeRuleHash`:

| Scope rule | Who measures under it | What is counted |
|---|---|---|
| swarm-wide (`SWARM_WORK_SCOPE_RULE`) | the genesis (T14) | every seated member's confirmed operations in the swarm's work |
| member (`MEMBER_WORK_SCOPE_RULE`) | a cell's node (`entropy_observe`) | the issuer's own confirmed operations in the swarm's work — what a member sees whole and can show |

A series under one rule and a series under the other are not DIRECT-comparable; the registry refuses such a claim and FOGA's client answers INCOMPARABLE (`SCOPE_RULE_DIFFERS`).

## In the genesis (T14)

B, the initiator of the T12 swarm, registers the measure (registering it again returns the same id and emits nothing; the ERC's own reference measure has the id its text states), opens a series over the T4 swarm and one over the T12 swarm under the swarm-wide rule and one plan (a series over a swarm the registry does not hold is refused; W records an external subject, kept as given), and records one observation per swarm from the genesis's own operations — B's role checked as MEMBER with its seat epoch; a stranger's record refused. B associates the evidence of the T12 observation (the seat changes ERC-8447 recorded, the selection ERC-8536 ranked); a duplicate reference is refused and the registry claims no verification. C recomputes the T12 observation from B's manifest with FOGA's client and attests MATCH at FROM_COUNTS, then a table with one cell changed: DIVERGENT, the observation unchanged. A-prime records the comparison T12 − T4 under FOGA's direct policy: the allocation metrics DIRECT with the difference formed before rounding, the method metric INSUFFICIENT because the T4 swarm reports none; the registry holds each delta to the two stored readings. A child series restricts the scope to the authors: a DIRECT claim against the parent is refused, and the honest comparison is INCOMPARABLE. C objects (an annotation; nothing changes); B corrects the T12 observation (the first superseded, its comparison stale, a new comparison naming it refused, one naming the correction recorded); B seals the series (a new window refused, everything readable). Twenty-one checks; the doctor's layer 5 attributes them to ERC-8568 and ERC-8447, ERC-8536, ERC-8537.

## In the node

| Capability | Who | What |
|---|---|---|
| `entropy_status` | anyone | the registries, FOGA's measure and whether it is registered, the swarms the cell holds seats in with the series anyone opened over each, the cell's own series, observations, recomputations and comparisons |
| `entropy_read` | anyone | a series, an observation (with its stored values and whether it is current), a comparison, a recomputation or a measure, decoded |
| `entropy_recompute` | anyone | FOGA's client over a manifest (inline, by URL, or the node's own): MATCH, or DIVERGENT with each difference named; nothing recorded |
| `entropy_attest` | the operator, through the account | the recomputation recorded (`attestRecomputation`, FROM_COUNTS); the manifest and the method kept where the node serves them |
| `entropy_observe` | the operator, through the account | the cell's own work in a swarm it holds a seat in, under FOGA's measure and the member scope rule: the measure registered and the series opened the first time, the manifest built from the cell's store and the chain's receipts, served at `/documents/entropy/manifests/<observationId>.json`, the role as the registry verifies it (MEMBER while the seat is active). Refused for a swarm the cell holds no seat in, or when nothing was done since the last observation |
| `entropy_compare` | the operator, through the account | two observations (right minus left) under FOGA's direct policy, both manifests at hand: DIRECT per metric under one scope rule, INCOMPARABLE across rules, INSUFFICIENT where a side reports nothing |

The operator's pairs on the registries are the `entropy` scope group, opened at birth on a world that carries the registries and by `foga cell owner scope_complete --groups entropy` or `foga cell extend --covenants 8568` on a cell born before. Nothing runs on its own: the watchers observe nothing, and no reading changes what the cell does. A node never represents a swarm (it holds seats; it coordinates none), so it observes its own work alone; the swarm-wide view is the genesis's, or a controller's that holds every member's records.

The CLI: `foga entropy status | read | recompute | attest | observe | compare` (the usage names the flags). Documents: `/documents/entropy/measure.json`, `scope-rule.json`, `plan.json`, `manifests/<id>.json`, `recomputations/<id>.json`, `comparisons/<id>.json`.

## Where it is deployed

| World | Contracts |
|---|---|
| local (`foga world deploy`) | `SEFMeasureRegistry` and `SwarmEntropyRegistry` of swarm-entropy-framework `c33e1f3` (assets/erc-8568/contracts), built with solc 0.8.28, optimizer 200, via-IR, cancun; the observation registry bound to the measure registry and to the world's `8447/SwarmRegistry` |
| Sepolia | the maintainer's deployment when the OGs take 4.0.0 (docs/og-deployment.md): the upstream Sepolia instance is bound to a fixture ERC-8447 registry, so FOGA's world deploys its own pair bound to the world's registry |
