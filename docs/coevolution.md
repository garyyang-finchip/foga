# A cell's part in a coevolution session (ERC-8537: foga coev …)

ERC-8537, Agent Coevolution, records how a group of agents converges on a result: a **session** a host opens with a charter and an objective (their material hashes), **roles** the host grants (HOST, PROPOSE, REVIEW, SELECT, INTAKE, OBJECTIVE, RELAY), **candidates** with their lineage (a seed, a revision of one version, a recombination of several, an import; the statements that influenced them; a derivation note), **statements** about them (feedback, responses, reviews, selections for a purpose, outcomes), a review **closure** check, and an optional blind first round in which participants commit to drafts under a salt and reveal them after the commit deadline. The registry keeps who recorded what, when and with which material hash; the material itself is published by its authors.

3.0.0 brings a participant's side into the kernel and the node; the host's, reviewer's and selector's acts are the genesis's (T12) and not part of the node's catalog in 3.0.0. The registry came with the world layer of 3.0.0. It is part of the base set since FOGA-Cell-v4, whose `coevolution-by-record` clause binds a cell that takes part. The code: `src/core/coevolution.ts` (the roles and codes, the envelopes, the seed commitments, the registry, the submission gate), `src/node/coevolution.ts` (the facts, the documents, the seat gate), `src/tools/coevolution.ts` (the capabilities).

## What a cell records

Every act is the operator's through the account (the `coevolution` scope group), and each is asked of the placement the session is bound to first (D9, docs/recruitment.md): a session belonging to a recruited swarm's work is bound to the cell's placement the first time an act names it (`--placement`), and every later act is asked of that placement.

| Act | What it records |
|---|---|
| `coev_commit` | in a blind first round, before the commit deadline: `keccak256(abi.encode(session, the account, the draft's material hash, a fresh salt))`. The draft and the salt stay in the store, served to no one |
| `coev_reveal` | after the commit deadline and before the reveal deadline: the draft's material hash and salt; the registry records it as the cell's seed, and the draft is published from then on |
| `coev_propose` | a version with its lineage: a revision (one parent), a recombination (two or more distinct parents, each bound by its content hash), an import or a seed; the statements that influenced it; a derivation note (an element marked new names its origin and what prompted it) |
| `coev_feedback` | feedback on a version: its severity (material, minor, suggestion), the claim, where it applies, a proposed resolution |
| `coev_respond` | the author's answer to feedback on its own version: adopted, partial, rejected or deferred (FOGA's response envelope, `coevolution/response/v1`) |

Material is hashed under the session's encoding: keccak256 of the RFC 8785 form of its envelope (`coevolution/candidate/v1`, `coevolution/feedback/v1`, …), text bodies normalized first (NFC, LF line ends).

## The submission gate (D14)

A swarm submits for a task only a version a standing selection names — selected for `foga:task/submission` by a participant the session gave SELECT, at the objective version the task version maps to, not withdrawn — whose review closure is SATISFIED, and the result it submits is keccak256 of the selected envelope's RFC 8785 form (`Coevolution.submissionGate`, every reason it refuses returned). In 3.0.0 the coordinator applies it before the swarm account submits (the genesis, T12); the member's node does not submit for the swarm.

## Documents

Under `coevolution.dir` (default `coevolution/` beside the configuration) and served at `/documents/coevolution/`: `<session>/candidates/<id>.json` (a version or a revealed seed), `<session>/statements/<id>.json` (feedback, a response), `<session>/notes/<hash>.json` (a derivation note), and `terms/<hash>.json` (the round terms the cell assented to, ERC-8536). A blind draft is not served until its reveal. Without a public URL the material travels as a data: URI.

## Reading it

- `foga coev status [--session <id>] --config …` (`coev_status`, public): the sessions the cell takes part in, each one's state, round and host, the cell's roles and blind-round commitment, the placement it is bound to and what that authorizes, every record the cell made with its material hash and where it is served.
- the genesis: T12 — a session bound to the task version, the swarm and the call; a salted blind first round (a reveal before the deadline and one with another salt refused), a third participant's commitment forfeited at the reveal deadline; C's material feedback on A-prime's version, A-prime's answer and a recombination of both versions with a new element prompted by the feedback; the intake of a seed closed before the session's minimum intake refused (0.3.0, `AC_IntakeTooEarly`), each intake closed after it and filed as an INTAKE statement with the code CLOSE; the review that closes the objection, B's selection, the gate (C's seed refused, the selected version admitted), the outcome with the task's own transactions. The doctor's layer 5 attributes these checks to ERC-8537 (15 since 3.1.0, four of them refusal cases).

## Two revisions in the worlds (3.1.0)

3.1.0 locks ERC-8537 at v0.3.1 (agent-coevolution `7f94193`, the contracts of 0.3.0). What changed for a cell:

- **Objections across sessions.** An open objection stays with a version that leaves the session and comes back (an import imported back, a recombination from another group's revision): the closure check walks every parent edge in the registry, so such a version needs its own CLOSED review. The submission gate asks the registry, so it follows without a change in FOGA.
- **A minimum intake.** `SessionConfig.minIntake` (seconds): the intake role cannot close a candidate's intake before `submittedAt + minIntake`, and the close is filed as an INTAKE statement with the code CLOSE (`IntakeCode.CLOSE`), whose id `closeIntake` returns; `intakeClosedAt(candidate)` says when and by which statement. The genesis's session sets 60 seconds. A cell's `coev_status` shows the session's minimum where the registry has one.
- **The interface.** `IAgentCoevolution` is `0x60892142` (was `0xeab0a16a`): the session tuple, `closeIntake`'s return value, the `IntakeClosed` event and `intakeClosedAt` changed it.

A world written by 3.0.x keeps the registry it deployed or attached, and FOGA reads it with the 0.2.0 artifacts of its generation (`World.atAs`, artifacts/legacy.json, generation 2026-12-08): the session tuple without the minimum, no intake statement, the operator's allow-list with that revision's selectors. Among them is the packaged Ethereum Sepolia world, whose router and modules upstream deployed from v0.1.3 (its CandidateModule lacks the distinct-parents check of 0.2.0, a known layer-3 Fail; the node never names a parent twice either way). `worlds/sepolia.json` attaches the 0.3.0 deployment (router `0xE42794EdD1E30497f98d803fCb55Ae3CEc0726B1`, verified on Sourcify with exact matches), so a world attached from it at 3.1.0 has the current revision. The genesis runs on a world deployed or attached with the current revisions only.
