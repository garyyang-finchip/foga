# What a cell declares about itself (ERC-8501: foga geo …)

ERC-8501, the Generative Engine Optimization Framework, gives the engines that read chains a neutral record of what they are looking at: content-addressed **declarations** (an Object — the subject being represented — and frames, sources, methods, intents, metric definitions), **processes** in which observations of how engines represented a subject are committed, and **profiles** published over frozen processes. The registry stores hashes, URIs, attribution and order; it never interprets anything. A declaration proves only that its declarant submitted it.

2.0.3 brings the declaration into the kernel: a cell declares one **Object record** about itself, kind `agent`, and declares it again — superseding the last — only when what the record says changes. The registry came with the world layer of 2.0.0 (docs/world.md); it is part of the base set since FOGA-Cell-v3 (2.1.0), whose `declared-object` clause a cell born under it holds: a cell born before is brought onto it with `foga cell extend --covenants 8501`. Observation processes and profiles are the engines' and the observers' business, not the cell's. The code: `src/core/geof.ts` (the identifiers, the record, the schema checks, the registry), `src/node/geo.ts` (the declaration, the watcher), `src/tools/geo.ts` (the capabilities).

## The record

| Field | What FOGA writes |
|---|---|
| `subjectId`, `canonicalSubject` | the account: `caip10:eip155:<chainId>:<account>` (an address-rooted subject, never left-padded) and its keccak256 |
| `kind` | `agent` |
| `identifiers` | the account (caip10), its DID (`did:aid:…`), and the cell's public URL and homepage when it has them |
| `externalRecords` | the records that back it: its ERC-8004 agent, its ERC-8434 anchor, its ERC-8444 record, its ERC-8468 binding, and the ERC-8338 tokens of the skills it offers |
| `holderClaims` | the account's own claim, by its identity binding (the anchor bound to the agent) |
| `description` | the cell's description |
| `provenance` | the account as declarant, `declaredAt` in the registry's clock (timestamp mode) |

Fixed fields only: nothing in the record moves between two acts of the cell — no balance, no counter, no card. The cell's other records (its ERC-8523 unit, its admission binding) are found from the account and are not named, so the record does not change when they do. The record is checked against `geof-object.schema.json` before it is sent (`objectProblems`: required fields and constants, the subject string's shape and id, the enumerations, no other field).

## Stable by construction

`declaredAt` is the registry clock when a version is first composed, and it stays fixed for as long as the **material** — everything but the provenance — does not change: the node keeps it with the declaration (and before sending, so a resumed act sends the same record). The content hash is therefore a function of what the cell is; the declaration id is `keccak256(abi.encode(OBJECT, account, contentHash))`; the registry refuses a duplicate, and the node never sends one — `geo_declare` on an unchanged cell is the job already done (its content hash names it), and a new job is refused because the registry holds the record. There is no hash that cycles: a version is declared once, and the next only when the material changes.

## When a new version is declared

| Change | What follows |
|---|---|
| the birth | the owner declares the first version through the account (before the completeness record, so the manifest lists ERC-8501 among the covenants the cell uses, role declarant) |
| a skill minted (offered) or withdrawn | the follow-up of `skill_mint` declares the next version, superseding the last |
| the specification adopted (`spec_adopt`), the documents published with a new public URL (`docs_publish`) | the same follow-up |
| anything else that changes the material (a homepage, a description) | the watcher, on its pace (`geo.checkEverySeconds`, an hour by default) |

Every later version is the operator's act through the account, under the `discovery` scope group (`GEOFRegistry.declareObject`); the owner opens it at birth, or with `foga cell extend --covenants 8501` (`scope_complete --groups discovery`). A cell that never declared and lacks the scope is left alone by the watcher. Updating a skill's package does not supersede the record: the record names the token, and the token carries its own package commitment.

## Declared and cited

Being declared is not being cited. `geo_status` reports both apart: the version declared (id, content hash, `declaredAt`, what it supersedes, where it is served) and, as a live read, the observation processes engines opened over it (`ProcessOpened` events naming the declaration among their objects).

## Documents

Under `geo.dir` (default `geo/` beside the configuration) and served at `/documents/geo/`: `object.json` (the current version) and `objects/<contentHash>.json` (every version, by its content hash — the URI a declaration carries, so an old declaration still resolves to exactly what it committed to). Without a public URL the record travels as a data: URI.

## Reading it

- `foga geo status --config …` (`geo_status`, public): the version declared, whether it says what the cell is now, the record, the processes citing it (`--no-cited` skips the scan).
- `foga geo declare --config …` (`geo_declare`, the operator): a new version now, when one is due.
- the card (`geo`) and the cell manifest at `/.well-known/foga-cell.json` (`geo`): the declaration, the subject, the content hash, where the record is served.
- `foga node preflight` (area `discovery`): the record declared, the declared version the current one.
- the genesis: A declares at birth (T1 `A.geo.declared`), declares again once its skills exist (T2 `A.geo.updated`), and the record computed again is the version held (T2 `A.geo.stable`); A-prime declares its own at its birth (T9 `Aprime.geo.declared`: it supersedes nothing — A's records are A's). The doctor's layer 5 attributes these checks to ERC-8501.
