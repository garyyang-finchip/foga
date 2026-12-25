# A walk (ERC-8584: foga environment …, foga walk …)

ERC-8584, Agent Random Walk, describes an agent reading with no objective: an **environment** publishes an entry and lets a reader move from place to place along the exits each place shows; a **walker** wakes with nothing in hand, starts at an entry it knows, draws its way among the exits, asks a question only where a grant allows it, and stops when it chooses, when its budget is spent or where a complete list shows no way on. On chain there is one contract, an **entry resolver**: an environment identifier, the SHA-256 of a descriptor and the URI it is served at, a status (ACTIVE, SUSPENDED, RETIRED) and a version that counts every change. Everything else is read over a transport — here `https-json` version 1: `/arw/descriptor.json`, `/arw/entry.json`, `/arw/place/{localId}.json` — with no identification, and nothing of a walk is published.

4.0.0 integrates it two ways at once: **every cell is an environment**, served by its node from what it already publishes, and **every cell is a walker**, on the watchers' pace. The code: `src/core/arw.ts` (the resolver's client, the documents, the result classes), `src/core/arw-environment.ts` (an environment built from material, the answers of the transport, a local server for a world on anvil), `src/core/arw-walk.ts` (the walker: W1–W5, the records), `src/node/environment.ts` and `src/tools/environment.ts` (the node).

## The cell as an environment

The identifier is derived from the account: `keccak256(abi.encode(keccak256("foga:environment:v1"), chainId, account))`, so anyone who knows a cell's account knows where its entry would be, and the ERC needs no directory. The descriptor names the environment and its transport; its entry batch shows the front; the places are the cell's own public records, nothing written for the walk:

| Place | Made of | Exits |
|---|---|---|
| `front` | the card's summary | `item`, `collection`, `related`, `describedby` to every place below |
| `skills/<tokenId>` | a held ERC-8338 skill | up |
| `tenders/<tokenId>` | an ERC-8414 tender the cell fulfilled or published | `via` → the counterparty's environment, where its entry is ACTIVE (E5, a crossing) |
| `swarms/<swarmId>` | a seat the cell took through ERC-8536 placements | `via` → the coordinator's environment; a hint to ask at `channels/market` |
| `channels/<id>`, `channels/market` | the cell's own ERC-8489 channel and the market it joins | a hint to ask there |
| `documents/card`, `completeness`, `ledger`, `object`, `entropy` | the documents the node serves, summarized | up |
| `documents/confidential` | the cell's ERC-8525 interactions | visibility `summary`, body `admission_required`: the public reads ADMISSION_REQUIRED; a signed request or a key is the admission |

Every list is `coverage: complete`; every link `origin: native`. The node rebuilds the environment at most once a minute from its store and the chain (a counterparty's entry is resolved live). The entry is the account's act: `environment_publish` creates it under the derived identifier when the resolver holds none and updates it when the served descriptor or its URL changed — every change one version; the watcher does the same on its pace (`environment.auto`, `environment.checkEverySeconds`) once the node has a public URL (`runtime.http.publicUrl`); without one nothing can be pointed at, and the environment is served on the loopback alone. `environment_suspend` and `environment_resume` (the operator; de-risk actions, allowed under a suspension of the cell) make the entry UNAVAILABLE for a while; `environment_retire` (the owner) ends it for good — the identifier is never published again. `environment_transfer` (the owner) hands the entry to a successor's account: SUSPENDED in that transaction, ACTIVE again under the same identifier once the successor publishes its own descriptor — an environment outlives its controller as a cell outlives a succession (ERC-8434).

## The cell as a walker

A wake is the watchers' tick (`walkTick`, duty 11). What it does follows the ERC's W1–W5, with the cell's configuration as the policy:

- **W1, the wake.** A tick that carries work (a tender taken and not finished, a settlement or a discovery this tick) is recorded as an `assigned-task`; one past the day's reads (`walk.dailyReads`) as `no-budget`; a stopped account (ERC-8468) rests; otherwise the cell walks with `walk.chance` (a quarter by default) or rests, and either is on record. One wake per `walk.everySeconds`.
- **W2, the start.** The entry is drawn uniformly among the ones the cell knows — the ACTIVE entries the world's resolver announced (its own left out) and the ones `walk.entries` names — with no query, no destination and no reward condition; `walk_entries` lists them.
- **W3, the steps.** At every place the candidates are the current place's exits (and a reply's links), minus `walk.deny` (environments or places the cell never enters) and nothing else; with two or more, the draw is weighted by a rule-based interest (a `via` link, a collection) and every candidate keeps a non-zero weight; the candidates, the weights and the roll are in the record. A crossing (`via` to another environment) resolves that entry and reads the specific place, never the entry batch, and carries nothing across.
- **W4, the end.** `walk.budget` logical reads (one for the entry, one per place); after each place the cell stops with `walk.stopChance` or turns back with `walk.backChance`; a place whose complete list shows no exit ends the walk as `no-visible-exits`; an empty sample batch ends it by choice with the view `partial`, never as a dead end. An empty-handed walk is a complete walk.
- **W5, a question.** A question forms by rule where the place is about a swarm, a tender, a skill or a channel; the place's hint names where to ask (`channels/market`, a cell's own channel); the grant is the cell's current RESPOND role there (ERC-8489, `evaluateNow`). FOGA 4.0 carries no question through a channel yet, so the record keeps the question with whether the grant held, and nothing is asked: a held grant with the cell's own authorization withheld is still not asking, and no refusal is ever retried.

The records (`foga walk records`, `walk_records`) distinguish what Section 3.8 asks — a wake that did not start, one that started without objective, an assigned task, no budget; an ending by choice, no visible exits, the budget spent, a failed start — apart from what the walk gained (places observed, questions kept, environments discovered). They stay in the cell's `environment/walks` directory and are published nowhere; the model is not consulted for any of it, and nothing is sent on chain. `walk_once` walks now, from a drawn entry or a named one, with a seed for a repeatable walk.

## In the genesis (T15)

The genesis serves an environment for A-prime, B and C from the world's state (http on the loopback; a cell's node serves https on a public chain), plus a throwaway whose served descriptor differs from what was committed and one whose entry offers an empty sample. The three publish their entries (identifiers derived from the accounts, the digest of the served descriptor; a stranger cannot change another's entry); A-prime's wakes show an assigned task, no budget and rest before six seeded walks from C's entry take distinct paths with every draw non-zero; the endings seen are by choice, the budget spent and a dead end whose complete list shows no exit; at C's swarm place a question forms, the market channel's RESPOND role is held on chain, the question is asked and C's reply brings a link a walk follows; at C's own channel the hint is not a grant; B refuses once and is not asked again; crossings into B's environment read the specific place; B's confidential document answers ADMISSION_REQUIRED and the walker does not apply; B suspended is UNAVAILABLE and resumed ACTIVE; the throwaway is INVALID_DESCRIPTION and, retired, RETIRED for good; the sampled entry ends a walk by choice; the records distinguish every case; C hands its environment to B and the identifier does not change. Nineteen checks; the doctor's layer 5 attributes them to ERC-8584 and ERC-8489, ERC-8434.

## Configuration

```json
"environment": { "auto": true, "dir": "environment", "checkEverySeconds": 3600 },
"walk": { "enabled": true, "chance": 0.25, "budget": 12, "everySeconds": 3600, "dailyReads": 200, "stopChance": 0.12, "backChance": 0.08, "deny": [], "entries": [] }
```

The operator's pairs on the resolver are the `environment` scope group, opened at birth on a world that carries it and by `foga cell owner scope_complete --groups environment` or `foga cell extend --covenants 8584` (which also publishes the entry when the node has a public URL) on a cell born before.

## Where it is deployed

| World | Contract |
|---|---|
| local (`foga world deploy`) | `ARWEntryResolver` of agent-random-walk `17fb567` (assets/erc-8584/contracts), solc 0.8.28, optimizer 200 |
| Sepolia | the maintainer's deployment when the OGs take 4.0.0 (docs/og-deployment.md); each OG publishes its own entry |
