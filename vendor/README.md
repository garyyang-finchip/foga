# vendor/

This directory holds the pinned upstream sources of the ten reference implementations and of the covenants attached after them: ERC-8490 since 0.8.0 (`agent-meditation-mechanism`), ERC-8489 since 0.9.0 (`aif-paradigm`), and since 2.0.0-alpha.1 ERC-8501 (`geo-framework`), ERC-8506 (`ai-inference-token`), ERC-8507 (`agent-allowlist-framework`), ERC-8523 (`ai-cell-completeness`) and ERC-8525 (`fhe-interaction-framework`). A source may declare `libs` — a library its contracts import that upstream fetches at build time (OpenZeppelin Contracts 5.3.0 for ERC-8506) — pinned by commit like the source and materialized under `vendor/<repo>/<path>` by the same sync.
Only `LOCK.json` is committed. Run `npm run vendor:sync` (or `foga vendor sync`) to
materialize `vendor/<repo>/` at exactly the locked commits; the directories are
gitignored so the FOGA repository itself stays small and uploadable by hand.

The sources are needed only to (re)build `artifacts/bundle.json`. Deploying a world,
running the doctor and (later) running cells all work from the committed bundle.

The upstream repositories are CC0-1.0 (with Apache-2.0 vendored ARD material inside
ard-onchain-framework); OpenZeppelin Contracts, fetched as a library of ERC-8506, is MIT.
FOGA does not modify them; changes it needs go back upstream as separate pull requests.
