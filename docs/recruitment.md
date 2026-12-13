# A cell's part in a recruitment (ERC-8536: foga recruitment …)

ERC-8536, Swarm Task Recruitment, puts the recruitment of a swarm's members for a task on the record: the task's publisher names a **recruiter** for one version of the task (a mandate); the recruiter opens a **call** into a swarm (the sink: here the ERC-8447 swarm placement adapter, the swarm's ADMIT authority) and **rounds** in it — terms every assent accepts, the intake, the selection (an address, or a module such as ascending bid), the windows, an observer for response duties, role quotas; a candidate **assents** to a round's terms with the root of the actions it authorizes; the selection ranks the pool; the recruiter **delivers** a placement, and the sink seats the candidate. A delivered placement is a receipt: what the seat authorizes is asked of it, action by action (`authorizedFor`). The observer records a **lapse** of a response duty and its **cure**; a standing lapse is the one precondition of a substitution.

3.0.0 brings the member's side into the kernel and the node; the recruiter's acts are the genesis's (T12) and not part of the node's catalog in 3.0.0. The registry came with the world layer of 3.0.0; it is part of the base set since FOGA-Cell-v4, whose `recruitment-by-assent` clause binds a cell that takes part. The code: `src/core/str.ts` (the identifiers, the action root and proofs, the registry), `src/node/coevolution.ts` (the facts, the seat gate), `src/tools/recruitment.ts` (the capabilities).

## The assent (D8)

`str_assent` (`foga recruitment assent --round <id> --role <name|id> --bid <n> --terms <json|url|file>`) is the operator's act through the account — no signature stands for the cell, and the operator may not sign one for it:

1. the **declaration** the role's eligibility asks for, when it does and the cell has none: the world's ERC8004Eligibility (directly, or inside a composite module) — `declareAgent(swarm, the cell's agent id)` with the module's bond, which stays the cell's asset in its books;
2. the **application** to the swarm under the charter that stands (`applyToJoin`), unless the cell is a candidate or a member already;
3. the **assent** to the round's terms, with the root of FOGA's four actions — `foga:coev/candidate`, `foga:coev/feedback`, `foga:swarm/vote`, `foga:task/submit` (the leaves are keccak256 of each action's reference, sorted-pair Merkle) — the bid given, an expiry a day after the round's delivery window.

The terms document is required, and must hash (keccak256 of its RFC 8785 form) to the round's `termsHash`: the cell assents only to terms it holds; a copy is kept under `coevolution/terms/` and served. Refused when the round is not open for assents, the call does not seat into the world's swarm adapter, the cell assented already, or the cell is suspended in the swarm. The application is a commitment-class call: the anchor must be ACTIVE.

`str_withdraw` (`foga recruitment withdraw --placement <id>`) withdraws an assent that is not delivered. A delivered seat is left by leaving the swarm.

## What a seat authorizes (D9)

Before each act under a seat — a version, feedback or its answer in the swarm's coevolution session (docs/coevolution.md) — the node asks the registry whether the placement authorizes that action at its terms version, proving the action against the assented root. Whether the swarm's charter is still the one assented to decides by action: a contribution (a version, feedback and its answer) continues under the assented terms; a vote or a submission for the swarm waits for the cell to reaffirm. Not reaffirming is never leaving: a new action simply needs an authorization that covers it.

## Reading it

- `foga recruitment status --config …` (`str_status`, public): every placement — the round and its state, the swarm and the task version, the role, the terms accepted, the placement's state and receipt, what the seat authorizes for each of the four actions, the response duty (an open lapse, a standing one).
- the genesis: T12 — the publisher's mandate, the call, the adapter's authorization, a batch round selected by bid; A-prime and C apply and assent through their accounts, the pool is ranked and delivered, the swarm reports them ACTIVE; what a seat authorizes is read for each action, and an action outside the root is not authorized; a lapse reported and cured within the window. The doctor's layer 5 attributes these checks to ERC-8536.

## Revision 2 (3.1.0)

3.1.0 locks ERC-8536 at revision 2 (swarm-task-recruitment `5cdf36d`, v0.2.0). Its two changes are on paths a FOGA cell does not take: `NativeBondModule.deposit(roundId)` returns the placement its bond belongs to, so a deposit is bound to the candidate's own placement, and the EIP-712 assent a relayer submits for a candidate signs the charter's deadline and the hash of the charter signature as well (`test/recruitment.test.ts` holds the digest to the vectors of revision 2). A FOGA cell assents through its account, with no signature standing for it, and the rounds of the genesis take no bond module. The interface ids are unchanged. A world written by 3.0.x keeps its registry and bond module, read with the artifacts of its generation (artifacts/legacy.json, generation 2026-12-08), the packaged Ethereum Sepolia world among them; `worlds/sepolia.json` attaches the revision-2 deployment (registry `0x51592Eba5fdb535B50DaBd59Ff9FD957c9FF8292`, bound to the same swarm registry and task token), so a world attached from it at 3.1.0 has the current revision.
