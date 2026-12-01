# The FOGA cell specification (ERC-8468): FOGA-Cell-v1, v2 and v3

Every FOGA cell adopts one safety specification under ERC-8468, the Agent Safety Framework: a document whose content hash a binding holds, with named interveners (the guardian) and declared enforcement. The specification says what a cell promises; the account's gates, the acceptance consumers and the runtime are what enforce it — the text alone enforces nothing (docs/genesis.md, T7). This page is the specification's three versions, how a cell comes to hold each, and how anyone reads which one a cell operates under.

## The three versions

The specification is one per owner: its id derives from the registry, the publisher (the owner) and a fixed salt, so an owner's cells share it, and an owner who published it for an earlier cell adopts it for the next rather than registering it again. Its versions are the documents of this program (`fogaCellSpecification(version)`, `src/core/asf.ts`); a version's bytes never change once published, because the content hash is what every binding pins.

| | Version 1 (0.6.0) | Version 2 — FOGA-Cell-v2 (1.0.0) | Version 3 — FOGA-Cell-v3 (2.1.0) |
|---|---|---|---|
| Clauses | `aid-active`, `honor-stop`, `derisk-open`, `attribution` | the four of version 1, unchanged, and `self-maintenance` (ERC-8490), `self-description` (ERC-8489), `context-by-rule` (ERC-8489) | the seven of version 2, unchanged, and `completeness-record` (ERC-8523), `admission-by-binding` (ERC-8507), `metered-inference` (ERC-8506), `declared-object` (ERC-8501), `confidential-by-profile` (ERC-8525, conditional) |
| Covenants | the account's own | the twelve | the seventeen |
| Enforcement declared | account, contract | account, contract, runtime | account, contract, runtime |
| Who enforces | the cell account's gates: the AID-state gate, the execution gate against the Binding Registry, the de-risk allow-list; attribution by routing | the account as before for the first four; the node's runtime for the three new ones — the maintenance watcher, the flows watcher, the catalog's gates — attested by the registries' own records | as version 2, and the runtime for the five new ones — the completeness watcher and the self-assessment, the admission gate before every new commitment, the meter around every model request, the declaration watcher, the confidential capabilities — attested by the registries' and ledgers' records |
| Published as | `registerSpecification` (version 1 of the owner's specification) | `publishVersion` (version 2) | `publishVersion` (version 3) |

The five clauses of version 3, in short: a cell holds a record in the ERC-8523 unit registry, keeps its committed manifest in step with its documents and its self-assessment current, and reports its three axes as the registry computes them — not satisfied and undetermined included; it takes a new commitment only from a demander an adopted ERC-8507 binding admits, a refusal sending nothing and what it took before settled as agreed; its model requests are metered under an ERC-8506 authorization of its own, held before the call and settled once, a usage that was not reported released and never claimed as zero, and a cell that calls no model consumes nothing; it declares its object record in the ERC-8501 registry and declares it again only when what it says changes; and when it takes part in a confidential interaction it does so under an ERC-8525 scope whose key context declares its crypto profile, a holder attesting only after the ledger says the release stands, with no confidentiality claimed for a test-only profile and no scope opened when it takes part in none (docs/confidential.md). **Adopting version 3 is not a claim that the cell is complete**: whether its infrastructure, protocol and economic completeness hold is computed by the ERC-8523 registry under a policy, and the card says the three facts apart (below).

## How a cell comes to hold a version

**Born under 2.1.0** (`foga cell init`, `foga join`, `foga quickstart`): the owner's specification is made whole first — version 1 registered when the owner never published, versions 2 and 3 published under it in order when missing (`ensureCellSpecification`, `src/node/init.ts`; once per owner, not per cell) — then the account is deployed with a requirement naming **version 3** with enforcement account | contract | runtime, and the cell adopts a version-3 binding through the account's own `adoptBinding`, presented for the requirement's clause. `identity.safety` in the configuration records `{specId, version: 3, contentHash}`. A cell born from 1.0.0 to 2.0.5 holds version 2 the same way.

**Born under an earlier version**: the account's requirement — fixed at deployment, `requirementId` immutable — names that version alone. A binding to version 3 cannot be presented to that account: the registry's check would answer `VersionMismatch` and the account would stop executing. So a running cell **adopts version 3 as a second binding**, enforced by the runtime: `foga cell adopt` (`spec_adopt`, the owner's key) publishes the versions the owner's specification lacks, in order (the owner is its publisher), then adopts a binding to version 3 through the account — adopter the account, enforcement `runtime`, the guardian as intervener, params `{profile: "foga-cell/3", presentedToAccount: false, accountEnforces: <its version>}` — and records it in the configuration as `identity.adopted`. Nothing is presented to the account, so nothing stops; the account keeps enforcing its version through the binding it presents, and the node honors version 3's clauses. For a one-key cell the owner's `adopt` pair through `execute` is opened first in the same job (operator-scope.ts). A cell under version 2 takes version 3 in three steps, which `foga cell advise` lists for it: `foga cell extend --covenants 8523,8507,8501,8506,8525` (the covenants of 2.0 in place, each act keyed and resumable; `--from <world.json>` where its address book lacks them), `foga cell adopt`, `foga cell docs publish` — with the node stopped meanwhile on a one-key cell. A cell that does none of it keeps running under its version, as before (`test/v3-upgrade.test.ts`: a one-key cell and a separated one, extended, adopted and restarted).

**A successor body** (`foga cell migrate`): the new account fixes version 3 in its requirement and binds to it at its deployment; the adoption is not carried, because the account itself enforces version 3 now.

## Reading which version a cell operates under

- `foga cell card` — the `spec` line: `FOGA-Cell-v3`, or `FOGA-Cell-v3 (the account enforces v2; v3 adopted by the runtime)`, or `FOGA-Cell-v2 — this program is v3: foga cell adopt`; and the `facts` line, which keeps three facts apart, each judged by its own authority: the specification the cell operates under (the ERC-8468 binding registry), the program's integration of the seventeen covenants (its genesis T0–T11 and the doctor's layer 5 — not the cell), and the cell's completeness (the ERC-8523 registry under the cell's own policy or any consumer's);
- `foga cell manifest` / `/.well-known/foga-cell.json` — `specification: {operatesUnder, account, adopted, program}`;
- `spec_status` (`foga cell spec`; public; MCP and `POST /api/spec_status`) — the bindings read live: the presented binding's state, the adopted binding's state, the account's verdict on what it presents, and this build's current version with its content hash, so a counterparty can tell a FOGA-Cell-v3 cell from one under an earlier version;
- `foga node preflight` — the row "the cell operates under FOGA-Cell-v3": Pass when the account's binding or the adopted one is version 3, Warn with the command otherwise.

A counterparty that requires FOGA-Cell-v3 of a cell reads `spec_status`, or asks the Binding Registry itself: a requirement naming the owner's specification, `versions: [3]` and `enforcement: runtime` is Satisfied by the adopted binding of a cell born before 2.1.0 and by the presented binding of a cell born under it; one naming `enforcement: account` for version 3 is Satisfied only by the latter — which is the truth of the matter, and the reason the two bindings are not folded into one.

The documents themselves: `foga://spec/foga-cell-v1`, `foga://spec/foga-cell-v2` and `foga://spec/foga-cell-v3` over MCP, `spec_read` with `foga-cell-v1`, `foga-cell-v2` or `foga-cell-v3`.

## Where things are

| | |
|---|---|
| `src/core/asf.ts` | `fogaCellSpecification(1 \| 2 \| 3)`, `FOGA_CELL_SPEC_VERSION` (3), `FOGA_CELL_SPEC_VERSIONS`, `FOGA_CELL_SPEC_SALT_NAME`, `cellEnforcement(version)`, `cellProfile(version)` |
| `src/node/init.ts` | `ensureCellSpecification` (every version under the owner's specification, in order); the birth binds to version 3 |
| `src/node/migrate.ts` | the successor binds to the current version |
| `src/tools/specification.ts` | `spec_status` (public read), `spec_adopt` (admin, the owner's key; publishes the versions the owner lacks) |
| `src/node/advise.ts` | the three steps for a cell under an earlier version (`adopt-v3`) |
| `cell.config.json` → `identity.safety`, `identity.adopted` | the account's binding; the runtime's adopted binding (absent for a cell born under the current version) |
| `test/specification.test.ts`, `test/v3-upgrade.test.ts` | the acceptance on anvil: version 3 at birth, a cell born under version 1 adopting it, a successor binding to it; a one-key cell and a separated cell born under version 2, extended with the five covenants, adopting version 3 and restarted |
