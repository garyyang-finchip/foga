# Who a cell takes tenders from (ERC-8507: foga admission …)

ERC-8507, the Agent Allowlist Framework, separates three things: **lists** of subjects under declared scopes and criteria (a registry), **bindings** a consumer adopts over some of those lists (a guard), and the **assessment** of a request under a binding — a standard result that names the outcome (allow, deny, not-applicable, indeterminate), the disposition (proceed, refuse, defer), the reason, each side and each list's finding. A list does not decide anything by itself; a binding says how its lists combine and what happens when they say nothing.

2.0.3 brings ERC-8507 into the kernel as the cell's **admission**: every cell is the consumer of one binding in its world's guard, adopted by its account, and asks that guard before it takes a tender. The registry and the guard came with the world layer of 2.0.0 (docs/world.md); 2.0.3 adds FOGA's own evaluator to the world (`8507/FogaIdentityEvaluator`). They are part of the base set since FOGA-Cell-v3 (2.1.0), whose `admission-by-binding` clause a cell born under it holds: a world written before 2.0.3 gains the evaluator with `foga world deploy --resume`, and a cell born before its admission with `foga cell extend --covenants 8507`. The code: `contracts/src/FogaIdentityEvaluator.sol` (the evaluator, with its forge tests), `src/core/aaf.ts` (the registry and the guard: identifiers, encoders, reads, the standard result — held to the ERC's vectors by `test/aaf.test.ts`), `src/core/admission.ts` (FOGA's binding and its documents), `src/node/admission.ts` (the setup, the gate, the deny list), `src/tools/admission.ts` (the capabilities).

## The default admission

| Part | What it is | Who writes it |
|---|---|---|
| the criteria | "an account that holds an ERC-8004 agent identity": module FOGA's evaluator, rule `registered` — one record per world, shared by every cell | registered by the first cell that needs it |
| the scope | the account as anchor, context zero (every request of the cell's service), the scope document | declared by the account |
| the allow list | PREDICATE, under the criteria: the identified — no entries; the evaluator answers for each request | created by the account, its manager |
| the deny list | ENUMERATED: the demanders the owner barred — an entry applies from the block that adds it until it is revoked | created by the account; entries written by the owner through it |
| the binding | role ACTOR, action `aaf.action.invoke`, the two lists (threshold 1 each), the rules below, the policy document | adopted by the account, the consumer |

The rules (`onConflict`, `onNoMatch`, `onIndeterminate`, `onNotApplicable`):

| The demander | Outcome | The cell |
|---|---|---|
| on the deny list (identified or not) | deny (a conflict is a denial) | refuses |
| identified, not denied | allow | proceeds |
| presents no identity, not denied | not-applicable (`unidentified: proceed`, the default) or deny (`unidentified: refuse`) | proceeds, or refuses |
| identity undetermined (a registry that does not answer) | indeterminate | proceeds (`proceed`) or defers (`refuse`): a deferral is not taken |

The default takes tenders from anyone not denied: the identity list records who is identified without excluding the others — the owner's choice of 2.0.3. An owner who wants identified demanders only sets `admission.unidentified: refuse` in the configuration and runs `foga admission setup`: the binding is amended in place (a new version; the scope, the lists and the binding id stay).

## What "identified" means: FOGA's evaluator

`FogaIdentityEvaluator` answers one question for an `aaf.subject.account` on its chain: does this account own the ERC-8004 agent it presents, in the world's identity registry? The registries are fixed at deployment (the locked world's), never taken from the caller.

- The account presents its agent by evidence (`abi.encode(agentId)`) or, with none — as the cell's gate asks — by its ERC-8434 anchor: the agent its binding names in that registry.
- MATCH when the registry says the account owns that agent; NO_MATCH when the account presents none, or the agent is another account's or nobody's; UNDETERMINED for another kind of subject or chain, malformed evidence, a rule it does not define, or a registry that does not answer. An id is never trusted for being non-zero: **agent 0 is an agent like any other** (a registry may number from 0, as the upstream reference does), and a missing agent is nobody's — `testAgentZeroIsAnAgentLikeAnyOther` and `testAgentZeroPresentedByTheAnchor` hold it.
- Rules: `registered` (the default: the account owns the agent), `active` (and its anchor is ACTIVE), `bound` (and the anchor's binding names this very agent).
- `validUntil` is always 0: an identity can be transferred and an anchor can change at any time, so a result holds for the call that asked. `configHash()` pins the two registries, and the registry refuses to use the module if its code or configuration changes.

## The gate

`tender_precheck` and `tender_submit` pass the admission gate right after the cell's own state: `guard.assess(binding, the demander, presenter the demander, aaf.action.invoke, context 0, no evidence)` — a view. Proceed passes; refuse and defer refuse with the guard's explanation (the demander's identity, whether it is denied, the outcome, the disposition, the reason); a read that fails is a failed call, not a verdict on the demander, and the tender is not taken on it. **Nothing is recorded and nothing is sent** when the cell asks — a refusal costs nothing and leaves no trace on chain. Settling, withdrawing, and everything else the cell committed to before a denial go on as agreed: the gate is for new commitments only. A cell without a binding (a world without ERC-8507, `admission.auto: false`, a cell born before 2.0.3 and not extended) has no gate.

A demander asks the same question before it tenders: `admission_check` (public), or `foga admission check --demander <addr> --config …`.

## What the cell does

| Act | Who | What is sent |
|---|---|---|
| the setup (`admission_setup`; at birth, by `foga cell extend --covenants 8507`) | the owner, through the account | the criteria when the world has none like them, the scope, the two lists, the binding — or the binding amended; what is in place is not sent again |
| a denial (`admission_deny --demander <addr> [--until <unix>] [--note <text>]`) | the owner, through the account | one deny-list entry, by designation; the note, when given, becomes the entry's basis document |
| a lift (`admission_lift --demander <addr>`) | the owner, through the account | the entry revoked |
| the gate | the node | nothing |

Every identifier is a pure function of the chain, the world's registry, guard and evaluator, the account and the owner's choice, and every document is fixed text over the same inputs: a second setup computes the same ids and the same configuration hash and sends nothing — there is no hash that moves on its own. The setup appears on the cell's ERC-8523 manifest: the protocol section lists ERC-8507 (role: consumer and list manager) once the binding is adopted, so the act is followed by a manifest transition (at birth the admission comes before the completeness record, so the cell is born with it). A one-key cell whose account predates revision 3 gets the owner's pairs through `execute` opened in the same act.

## Documents

Under `admission.dir` (default `admission/` beside the configuration) and served at `/documents/admission/`: `scope.json`, `criteria.json`, `list-allow.json`, `list-deny.json`, `policy.json` (the current policy), and `policies/<hash>.json` — every policy the binding was adopted or amended with, by its hash, which is the locator the binding's events carry, so an amended binding's earlier versions still resolve to what they committed to. The scope's and the policy's hashes are what the binding commits to, the criteria's what the criteria record does; a reader re-derives each from what is served (the node test does). Without a public URL the documents travel as data: URIs.

## Reading it

- `foga admission status --config …` (`admission_status`, public): the binding (version, configuration hash, whether it is the configuration the cell computes now), the lists and their revisions, the rules, the documents.
- the card (`admission`) and the cell manifest at `/.well-known/foga-cell.json` (`admission`): the binding, the lists, the rule, where the documents are.
- `foga node preflight` (area `admission`): the evaluator in the world, the binding adopted and in step, the two lists in place.
- the genesis: A sets its admission up at birth (T1: `A.aaf.set`, `A.aaf.self`); in T3 A's owner bars B, A's pre-check refuses B's tender and nothing is sent (`A.aaf.denied`), the lift restores B, a denial made after A took the tender leaves the settlement as agreed (`A.aaf.unaffected`), B proceeds as identified and an account without an identity under the default rule (`B.aaf.identified`, `W.aaf.unidentified`); A-prime sets up its own at its birth (T9: `Aprime.aaf.set`). The doctor's layer 5 attributes these checks to ERC-8507.
