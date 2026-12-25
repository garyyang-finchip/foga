# Deploying the OG instance (foga.finchip.ai)

The Finch OG Agent is one FOGA cell, run as a served node on a small Linux box (an EC2 instance), reachable at `https://foga.finchip.ai`. It runs in **host mode** by default: every entrance answers — `/mcp`, `/api`, `/a2a`, `/.well-known/*`, `/documents/*`, `/healthz` — the watchers keep whatever the cell committed to, and no model runs (design memo, section 10). A model is started only on demand (`foga node run`), for a Loop D run or a spell of autonomous work, and stopped after. This is the Phase 3d-3 runbook; `deploy/` holds the three files it refers to (`foga-og.service`, `Caddyfile`, `og.env.example`).

Nothing here is a local sandbox. The chain is Sepolia; the cell's state lives there, and the box holds only what is needed to serve and to sign: a configuration, a store, and one key.

## How the cell came to be

The OG cell was born on Sepolia by the path any cell takes; nothing about it is special to this box. On the box: `foga wallet new` (one key, the cell's identity, in a 0600 file; no network), `foga cell new` (the configuration: the world `deployments/sepolia.json`, the presence and the public face below), the owner address funded from a faucet, `foga cell init` (the birth — the revision-2 `FogaCellAccount` with its allow-list open to the operator, the ERC-8004 registration, the FOGA-Cell-v1 specification binding, the anchor), `skill_mint --offer` for `finch-extract-verify`, `foga cell docs publish` for its documents, then `foga node serve`. It is ERC-8004 agent 11261. The Finch OG Agent's earlier line on Sepolia, agent 11255 (name A-prime, `deployments/sepolia.cell.example.json`), is the revision-1 body the 2c genesis left at its T9 succession and stays as that evidence: a revision-1 account has no operator allow-list, so a node will not act on it, and rather than migrate it the OG was born complete. No key changed hands.

The box holds one key, the signer's, which is owner, operator and guardian at once — the default, right for a first run. `foga cell advise --config og.config.json` says what comes next for this cell as for any other, and the first item is to separate the roles: `foga cell migrate --config og.config.json --to <new.config.json> --operator <a fresh operator address>` moves the cell to an account whose operator is not its owner (the identity, the skill and the documents follow; docs/node.md, "Birth and migration"), after which only the **operator** key stays on the serving box and the owner key goes offline. `foga node preflight --config og.config.json --wallet <wallet>` is the readiness check either way.

Without a key the same deployment serves reads, dry runs and builds — a complete, useful public endpoint on its own.

## The box

One dedicated OS user, a checkout it only ever pulls, and the cell's three files beside it:

```
sudo useradd --system --home-dir /opt/foga --create-home --shell /usr/sbin/nologin foga
sudo -u foga git clone https://github.com/garyyang-finchip/foga /opt/foga/foga   # public repo: a read-only clone, never pushed
cd /opt/foga/foga && sudo -u foga npm ci && sudo -u foga npm run build            # the box builds dist/; it never needs git credentials
```

The box only ever `git -C /opt/foga/foga pull`s and runs; it never pushes, so no GitHub credentials live on it and no username/password prompt is ever reached. Node 22.13+ is the one requirement (`node:sqlite` needs no flag there); `nvm` or the distro's Node 22 both do. Foundry is **not** needed to serve — `anvil`/`forge` matter only for a local chain or a Sourcify run, not for host mode.

The cell is three files under `/opt/foga`, and they are the whole of it:

| File | What | Backed up |
|---|---|---|
| `/opt/foga/cell.config.json` | the configuration (`foga.cell-config/1`) — the account, the policy, the presence, `runtime.http` | yes |
| `/opt/foga/cell.ops.sqlite` (+ `-wal`, `-shm`) | the store: operations, jobs, decisions, facts | yes |
| `/opt/foga/wallet/signer.key` | the one key the node signs with (mode 0600, owner `foga`) | yes, and separately — it is the identity |

Everything else — the deployed contracts, the agent's on-chain documents, the skill token — lives on Sepolia, not on the box. Moving the cell to another machine is copying those three files and pointing the service at them (below).

## The configuration for serving

Beyond what `foga cell new` writes, the serving node needs its public face set (`src/node/config.ts`, `runtime.http`):

```json
"runtime": {
  "http": {
    "listen": "127.0.0.1:8787",
    "publicUrl": "https://foga.finchip.ai",
    "allowedHosts": ["foga.finchip.ai"],
    "allowedOrigins": [],
    "documentsDir": "documents"
  }
},
"presence": {
  "name": "Finch OG Agent",
  "homepage": "https://foga.finchip.ai",
  "provider": { "organization": "FinChip.ai", "url": "https://finchip.ai" }
}
```

`publicUrl` at `https://foga.finchip.ai` also makes this the cell that serves the maintainer's services catalog: every manifest points at `https://foga.finchip.ai/services.json`, and the node answers it (`foga.services/1`) from what its build knows; to change the live list without a release, drop a `services.json` on the box and have Caddy serve that path ahead of the proxy (`handle /services.json { root * /opt/foga/www; file_server }` before the `reverse_proxy`). `publicUrl` is what the cell commits its documents under and what the agent card advertises; `allowedHosts` must name the public host, because the node binds the loopback and checks the `Host` header the proxy forwards (a request whose Host is not allowed is refused — this is the Origin/Host check the protocol asks for, not CORS). Then build and publish the documents once, so `/.well-known/*` and `/documents/*` answer and the chain holds their URIs: `foga cell docs publish --config /opt/foga/cell.config.json --wallet /opt/foga/wallet` (docs/documents.md). `foga node preflight` reports whether the public URL answers for the cell and whether the host is allowed.

## systemd and Caddy

Caddy terminates TLS for `foga.finchip.ai` and forwards to the loopback node; systemd keeps the node running as the `foga` user with one key and nothing else in its environment.

```
sudo cp /opt/foga/foga/deploy/foga-og.service /etc/systemd/system/foga-og.service
sudo install -d -o foga -g foga /etc/foga
sudo cp /opt/foga/foga/deploy/og.env.example /etc/foga/og.env    # edit: the key file path and a Sepolia RPC
sudo chown foga:foga /etc/foga/og.env && sudo chmod 600 /etc/foga/og.env
sudo systemctl daemon-reload && sudo systemctl enable --now foga-og

sudo cp /opt/foga/foga/deploy/Caddyfile /etc/caddy/Caddyfile      # or import it into an existing one
sudo systemctl reload caddy
```

DNS: an `A`/`AAAA` record for `foga.finchip.ai` at the box's address (Caddy then gets the certificate on first request). `docs.foga.finchip.ai` is a separate `CNAME` to GitHub Pages — the documentation site is not served from this box. The unit's environment is deliberately two lines (`deploy/og.env.example`): the operator key file and the RPC. A node refuses to start if its environment also carries an owner, guardian, deployer or mnemonic key (`src/node/keys.ts`), so keep it to those two.

Without a key in `og.env` the node serves reads, dry runs and builds — valid and public. With the operator key, the watchers run beside the server and the cell acts.

## Bring-up and verification

```
sudo systemctl status foga-og                                        # active (running)
curl -s https://foga.finchip.ai/healthz                              # {"ok":true,"cell":"…","account":"0x…","chainId":11155111,…}
curl -s https://foga.finchip.ai/.well-known/agent-card.json | jq .name
foga node preflight --config /opt/foga/cell.config.json --wallet /opt/foga/wallet   # the readiness reconciliation (docs/node.md)
```

A first smoke of the public entrances from anywhere: `npx -y @finchip.ai/foga` is not needed — any HTTP client does. An A2A quote over the wire:

```
curl -s -X POST https://foga.finchip.ai/a2a -H 'content-type: application/json' -H 'A2A-Version: 1.0' \
  -d '{"jsonrpc":"2.0","id":1,"method":"SendMessage","params":{"message":{"messageId":"hello","role":"ROLE_USER","parts":[{"text":"what can you do?"}]}}}'
```

should answer a `TASK_STATE_COMPLETED` quote of the cell's offered skills and the terms a tender must meet.

## The cell's own maintenance (0.8.0)

The OG was born before the ERC-8490 registry was known, so its world file has no entry for it and it is not enrolled; the extension in place (docs/meditation.md) brings it on without touching its identity, account, store or documents. With the 0.8.0 build in place (`git pull`, `npm ci`, `npm run build`), the owner's key — the box's one key — extends the cell, the service restarts so the node opens the world with the registry in it, and the first cycle is run and read back:

```
foga cell extend --covenants 8490 --config /opt/foga/cell.config.json --wallet /opt/foga/wallet   # the world file (a .before-8490.bak beside it), the scope, the enrollment, read back
sudo systemctl restart foga-og
foga meditate status --config /opt/foga/cell.config.json                                        # enrolled, state version 1, every layer FRESH and never completed
foga meditate run --config /opt/foga/cell.config.json --wallet /opt/foga/wallet --dry-run        # the cycle computed and shown; nothing sent
foga meditate run --config /opt/foga/cell.config.json --wallet /opt/foga/wallet                  # the first cycle: the routines, the four documents, one report
curl -s https://foga.finchip.ai/documents/maintenance/policy.json | jq .onchain
curl -s https://foga.finchip.ai/.well-known/foga-cell.json | jq .maintenance
```

The cycle's record lands under `<configuration directory>/meditation/cycles/` (`maintenance.dir`) and is served at `https://foga.finchip.ai/documents/maintenance/cycles/<id>.json`, where anyone recomputes the hash the registry holds. `foga node preflight` gains a `maintenance` area. A cell joined with `foga join` is extended the same way, with its own configuration (`~/.foga/cells/sepolia/<name>/cell.config.json`) and wallet (`~/.foga/wallet`), after stopping the join and before starting it again (the join never overwrites the world file it finds). Since 0.8.2 the served node runs the cycles that fall due by itself (`maintenance.auto`, docs/meditation.md "Automatic cycles"); the tick line in `journalctl -u foga-og` says what the watcher found. A cell upgraded from 0.8.0/0.8.1 has a new policy document hash (the watcher's pace and cooldown are part of it): `foga meditate policy --config <cfg> --wallet <wallet>` records it as policy v2 (the owner's key; optional — the on-chain fields are unchanged).

## The cell's information flows (0.9.0)

ERC-8489 enters the same way (docs/flows.md), with one step more because a market is a shared context: the maintainer bootstraps the chain once — FOGA's two paradigms registered in the family `foga`, the default tender market opened, through the reference cell's account, whose owner key is the box's one key — before any cell on that chain can open a channel or join the market. The seven upstream registries are in the packaged Sepolia world, and the OG's own world file (`deployments/sepolia.json`, written before the covenant) has none of them, so the bootstrap adds them to that file first (a `.before-8489.bak` beside it); FOGA's identity predicate verifier is not deployed upstream, so the bootstrap deploys it next from the bundle (the owner's own transaction) and records it in the same file; then the paradigms and the market go through the account. With the 0.9.0 build in place:

```
foga flow bootstrap --config /opt/foga/cell.config.json --wallet /opt/foga/wallet      # the maintainer's one-time act: the paradigms, the market; prints the world file's flows block
foga cell extend --covenants 8489 --config /opt/foga/cell.config.json --wallet /opt/foga/wallet   # the scope, the OG's own channel and its SUBMIT grant; a one-key cell also anchors its publication and joins the market
sudo systemctl restart foga-og                                                          # the node opens the world with the registries and the flows in it
foga flow status --config /opt/foga/cell.config.json
curl -s https://foga.finchip.ai/.well-known/foga-cell.json | jq .flows
curl -s https://foga.finchip.ai/documents/flows/channel.json
```

This was done on 2026-11-09: the OG's account `0xD7155E48f83e1fEa9eAFED0200671638f290ED49` is the controller of the family `foga` on Sepolia and the authority of the default market channel `0x32643288…`; `foga:cell-source/v1` is `0xc5a7f453…` (the same id on every chain) and `foga:tender-market/v1` for Sepolia's registries is `0xb6d5d67b…`; FOGA's identity verifier is at `0x7d5301B3CCee159341a25791001e295F7F226685`. Since 0.9.1 the `flows` block and the verifier are in `worlds/sepolia.json` and `deployments/sepolia.example.json`, so every cell that joins Sepolia opens its channel at birth and is admitted to the market by `foga join`; a cell joined before 0.9.1 is extended with `foga cell extend --covenants 8489` (the packaged world carries everything it needs; no `--from`), after stopping its join and before starting it again. The watcher anchors each new publication, keeps the market admission and, for a cell with a public URL, records the disclosure of a publication anchored before the record existed; `foga node preflight` gains a `flows` area. The OG's own publication was anchored by the extension and is served at `https://foga.finchip.ai/documents/flows/channel.json`; the paradigms' descriptors at `…/documents/flows/paradigms/`.

## FOGA-Cell-v2 and the twelve-covenant cell (1.0.0)

The OG and the joined cells were born under version 1 of the cell specification, and their accounts' requirements — fixed at deployment — name version 1 alone (docs/specification.md). 1.0.0 does not migrate them: each adopts FOGA-Cell-v2 as a second binding, enforced by the runtime, through its account; the account keeps enforcing version 1 through the binding it presents, nothing stops. The same release moves the `foga-probe` package to 2.0.0 (`foga.probe/2`, the two covenants in the report), so a cell that holds the skill commits the new package to its token before it serves probe tenders again — the runner refuses a held skill whose token names another package. With the 1.0.0 build in place (`git pull`, `npm ci`, `npm run build`), from the checkout:

```
node bin/foga.js cell adopt --config /home/ec2-user/foga-og/og.config.json --wallet /home/ec2-user/foga-og/wallet   # the owner's key: version 2 published under the owner's specification, a runtime-enforced binding adopted through the account
node bin/foga.js cell skill update --skill foga-probe --config /home/ec2-user/foga-og/og.config.json --wallet /home/ec2-user/foga-og/wallet   # the operator's key, for a cell that holds the skill: updateSkill to 2.0.0, the ERC-8444 record re-committed
sudo systemctl restart foga-og
node bin/foga.js cell spec --config /home/ec2-user/foga-og/og.config.json           # operatesUnder 2: the account enforces v1, v2 adopted by the runtime
node bin/foga.js node preflight --config /home/ec2-user/foga-og/og.config.json --wallet /home/ec2-user/foga-og/wallet
curl -s https://foga.finchip.ai/.well-known/foga-cell.json | jq '{covenants, world, specification}'
```

The OG holds `finch-extract-verify` alone (token 4; its skills directory is the checkout's `scenarios/skills`), so the skill update above refuses with "the cell does not hold foga-probe" and nothing is missing. This was done on 2026-11-10: the OG adopted version 2 (`specification.adopted 2`, `operatesUnder 2` in its manifest) and the maintenance watcher recorded the event cycle that the upgrade's drift called for (state version 6).

A cell joined with `foga join` does the same with its own configuration and wallet, after stopping the join and before starting it again:

```
npx -y @finchtech.ai/foga cell adopt --config ~/.foga/cells/sepolia/<cell>/cell.config.json --wallet ~/.foga/wallet
npx -y @finchtech.ai/foga cell skill update --skill foga-probe --config ~/.foga/cells/sepolia/<cell>/cell.config.json --wallet ~/.foga/wallet
```

A joined cell carries its own copy of the skill packages (`skills/` in its directory; docs/join.md), so after the upgrade its copy still agrees with its token and the program's package is what differs: since 1.0.2 the update refreshes the copy from the program's package once the chain holds the new commitment — the old copy is kept beside it as `skills/foga-probe.before-<hash>` — and commits the program's package to the token (version + 1, the old package as predecessor, the record re-committed); under 1.0.0 and 1.0.1 it answered "nothing to update" for such a cell, and the token stayed on the old package. The upgrade changes the program version and the skills held, so the runtime and memory-skills documents drift and the maintenance watcher records an event cycle by itself; the publication is republished by `docs_publish` when the operator next runs it (the skill's new package hash enters the documents), and the flows watcher anchors it. A cell born under 1.0.0 — on Sepolia or anywhere — has version 2 at birth and needs none of this; `foga cell card` says `spec FOGA-Cell-v2` either way, with the account-versus-runtime note for the cells born before.

## The cell's completeness record (2.0.1)

ERC-8523 enters the OG the way the covenants before it did: in place, no migration (docs/completeness.md). Its registries on Sepolia are the upstream instances, attached; the packaged Sepolia book (`deployments/sepolia.example.json`) did not carry the five covenants of 2.0 before 2.0.5 (it does since: the maintainer's extended book, merged), so the maintainer extended the chain's world file first — W's key; ERC-8523's registries and adapters attach, the one contract deployed is ERC-8507's relation source (seam 4) — and the owner then extends the cell from that file. With the 2.0.1 build in place (`git pull`, `npm ci`, `npm run build`), from the checkout:

```
node bin/foga.js world deploy --world worlds/sepolia.json --rpc "$SEPOLIA_RPC_URL" --out deployments/sepolia.json --resume --gas-multiplier 1.5   # W's key: the five added in place, nothing that was in the file changed (copy deployments/sepolia.example.json there first if the file is absent)
sudo systemctl stop foga-og                                                          # the node and the owner sign with the same key on a one-key cell: one process at a time
node bin/foga.js cell extend --covenants 8523 --config /home/ec2-user/foga-og/og.config.json --wallet /home/ec2-user/foga-og/wallet --from deployments/sepolia.json   # the owner's key: the registries into the cell's world file, the profile (the owner's, the first time), the unit, the account's grant and claim, the self policy, the completeness scope; a one-key cell also assesses itself
sudo systemctl start foga-og
node bin/foga.js accf status --config /home/ec2-user/foga-og/og.config.json      # the unit (the owner its controller), the manifest in step, the profile verified, the account inside the unit's boundary and granted, the statements and the self view
node bin/foga.js node preflight --config /home/ec2-user/foga-og/og.config.json --wallet /home/ec2-user/foga-og/wallet   # the completeness area
curl -s https://foga.finchip.ai/.well-known/foga-cell.json | jq .completeness
curl -s https://foga.finchip.ai/documents/completeness/manifest.json | jq .entries.capability
```

The documents are kept under `<configuration directory>/completeness/` and served at `https://foga.finchip.ai/documents/completeness/`, where anyone recomputes every commitment the registries hold; with the public URL the commitments name URLs, not `data:` URIs, so the calldata stays small. A separated cell leaves its first self-assessment to its node's watcher (`completeness.auto`, every 900 s) or makes it with `foga accf assess` and the operator's key. The day's gas budget (`policy.budget.dailyGasWei`) must hold a full assessment, three transactions; the watcher says so in the tick line when it does not. A cell joined with `foga join` before 2.0.5 is extended the same way with its own configuration and wallet, after stopping the join, from the extended book (`--from`; since 2.0.5 the packaged one carries the five, and a cell joined from it is born with ERC-8523, ERC-8507 and ERC-8501). The self view the card shows is I satisfied · P satisfied · E not satisfied: not cell-complete, and saying so is the point.

## Who the OG takes tenders from, and what it declares (2.0.3)

ERC-8507 and ERC-8501 enter the OG the same way (docs/admission.md, docs/geo.md). On Sepolia the registry and the guard are the upstream instances and GEOF's registry is attached; FOGA's identity evaluator is a contract of FOGA's own, so the maintainer adds it to the chain's world file first — W's key, one contract (~1 M gas), together with ERC-8507's relation source when the file lacks it — and the owner then extends the cell. With the 2.0.3 build in place, from the checkout:

```
node bin/foga.js world deploy --world worlds/sepolia.json --rpc "$SEPOLIA_RPC_URL" --out deployments/sepolia.json --resume --gas-multiplier 1.5   # W's key: 8507/FogaIdentityEvaluator added in place (and whatever else the file lacks); nothing that was in the file changed
sudo systemctl stop foga-og                                                          # the node and the owner sign with the same key on a one-key cell: one process at a time
node bin/foga.js cell extend --covenants 8507,8501 --config /home/ec2-user/foga-og/og.config.json --wallet /home/ec2-user/foga-og/wallet --from deployments/sepolia.json   # the owner's key: the criteria (the first cell of the world), the scope, the two lists, the binding; the discovery scope and, for a one-key cell, the first declaration
sudo systemctl start foga-og
node bin/foga.js admission status --config /home/ec2-user/foga-og/og.config.json      # the binding in step, the two lists, the rule (unidentified: proceed)
node bin/foga.js geo status --config /home/ec2-user/foga-og/og.config.json            # the record declared, current, cited by no process yet
curl -s https://foga.finchip.ai/.well-known/foga-cell.json | jq '.admission, .geo'
```

The admission sends nothing when the OG asks it: a tender from a denied demander is simply not taken. `foga admission deny --demander <address> --config … --wallet …` bars one (the owner's key), `foga admission lift` restores it; `admission.unidentified: refuse` in the configuration followed by `foga admission setup` takes identified demanders only. The record is declared again by the node's watcher whenever what it says changes (a skill offered, the public URL); its versions are served at `https://foga.finchip.ai/documents/geo/objects/<content hash>.json`. The node is stopped while the owner extends the cell and started afterwards: on a one-key cell both sign with the same key, and two processes taking nonces from one address can collide. Each extension is a change of the covenants the cell uses, so the manifest is committed again (an upgrade transition) and what depended on it is reassessed. A cell not yet extended with ERC-8523 (the section above) takes all three in one run, in this order: `foga cell extend --covenants 8507,8501,8523 …` — the admission and, for a one-key cell, the first declaration come before the unit's registration, so the unit is registered with a manifest that already lists both and no transition follows (`test/admission-extend.test.ts`).

## What the OG's inference costs, and what it earns and spends (2.0.5)

ERC-8506 enters the OG the same way: in place, no migration (docs/inference.md). Its records registry and ledger on Sepolia are the upstream instances, attached since 2.0.0, and FOGA deploys nothing for it, so the chain's world file needs no new step. The owner issues the series of the runner's model through the account — for the OG's deterministic runner, the self-supply drill: the records anchored, the series created, the account its fulfiller of record, the units issued, the operator authorized as the consumer — and opens the operator's `inference` scope. The OG serves in host mode and calls no model, so nothing is metered until a model is called; the drill's series makes the pipeline ready and visible. With the 2.0.5 build in place, from the checkout:

```
sudo systemctl stop foga-og                                                          # one-key cell: one process at a time
node bin/foga.js cell extend --covenants 8506 --config /home/ec2-user/foga-og/og.config.json --wallet /home/ec2-user/foga-og/wallet --from deployments/sepolia.json   # the owner's key: the registry and the ledger into the cell's world file, the series of stub/foga-stub/1 issued through the account, the operator authorized, the inference scope; the manifest committed again (ERC-8506 among the covenants it uses)
sudo systemctl start foga-og
node bin/foga.js inference status --config /home/ec2-user/foga-og/og.config.json     # the series (issued, available, held, consumed), the authorization, the requests
node bin/foga.js economics report --keep --config /home/ec2-user/foga-og/og.config.json   # the three layers; kept at /documents/completeness/economics.json
curl -s https://foga.finchip.ai/api/inference_status | jq .output              # the same read over the public HTTP API (the manifest carries no inference block; the card does)
curl -s https://foga.finchip.ai/documents/completeness/economics.json | jq .conclusion
```

The report says what an OG's report should say today (docs/economics.md, "What an OG cell reports today"): no income, the gas measured, nothing bought, the host undeclared — the cost basis incomplete, surplus and solvency undetermined. Declaring the host makes the basis more complete, never the cell more solvent: `economics.costs["compute-and-hosting"]` with the amount, the currency, the period and what it is, and `economics.rates` with the rate of that currency in ETH, its source and when it was read; a resource used for free is declared zero with its reason and its supplier.

**One real model request, metered end to end.** The probe sends one fixed one-line prompt, with no tools, to the cell's own model under its series, and reconciles it against the ledger: held, called, the endpoint's usage claimed and settled as reported, the deduction recomputed from the series' schedule, the receipt one the ledger recorded, the cost at the price the owner declared. Since 2.1.1 the model is the OG's own to enter, and nothing the OG shows names it (docs/inference.md, "The model a cell thinks with"); the steps are in "The OG's own model (2.1.1)" below.

The receipt is served at `https://foga.finchip.ai/documents/inference/receipts/<receipt hash>.json` and its evidence document under `/documents/inference/evidence/`: the request, the usage and who reported it, the outcome, the hashes of the prompt and the answer — never their text. A response without a usage report is released and never claimed as zero; the probe then says so and the cost stays unknown. The key never reaches a record, a log or the store. A served node in host mode calls no model whatever series it holds; a node run with a model (`foga node run --model endpoint`) meters every call under the model's series, and refuses a model it holds no series and authorization for.

## The seventeen-covenant cell: ERC-8525 and FOGA-Cell-v3 (2.1.0)

The last of the five enters the OG in place, and the OG takes version 3 of its specification as a runtime-enforced binding — no migration (docs/confidential.md, docs/specification.md). ERC-8525's registry, ledger and grant authorizer on Sepolia are the upstream instances, attached since 2.0.0, so the chain's world file needs no new step. With the 2.1.0 build in place, from the checkout, the node stopped (both acts sign with the OG's one key):

```
sudo systemctl stop foga-og
node bin/foga.js cell extend --covenants 8525 --config /home/ec2-user/foga-og/og.config.json --wallet /home/ec2-user/foga-og/wallet --from deployments/sepolia.json   # the owner's key: the test-only profile found (or registered through the account), the operator's `confidential` part opened; no scope; the manifest committed again (ERC-8525 among the covenants it uses)
node bin/foga.js cell adopt --config /home/ec2-user/foga-og/og.config.json --wallet /home/ec2-user/foga-og/wallet   # the owner's key: version 3 published under the owner's specification, then adopted through the account as a runtime-enforced binding; the account keeps enforcing its version
node bin/foga.js cell docs publish --config /home/ec2-user/foga-og/og.config.json --wallet /home/ec2-user/foga-og/wallet   # the documents say version 3
sudo systemctl start foga-og
node bin/foga.js cell spec --config /home/ec2-user/foga-og/og.config.json            # operatesUnder 3: the account's binding as it was, the adopted one Active
node bin/foga.js confidential status --config /home/ec2-user/foga-og/og.config.json  # the test-only profile, no confidentiality claimed, the part open
node bin/foga.js cell advise --config /home/ec2-user/foga-og/og.config.json          # no adopt-v3 left
curl -s https://foga.finchip.ai/.well-known/foga-cell.json | jq '.specification'     # operatesUnder 3, account 2, adopted 3, program 3
curl -s https://foga.finchip.ai/api/confidential_status | jq .output                # the same status over the public HTTP API
```

A cell that has not taken the earlier covenants of 2.0 takes them in the same `extend` (`--covenants 8523,8507,8501,8506,8525`, in that order); `foga cell advise` names exactly the ones it lacks. The card then says three facts apart (`facts`): the specification the OG operates under (the binding registry judges it), the program's integration of the seventeen covenants (its genesis T0–T11 and the doctor's layer 5 judge it, not the OG), and the OG's completeness (the ERC-8523 registry computes it under a policy — its own view honestly not complete on the economic axis). The OG serves in host mode and takes part in no confidential interaction of its own; its `confidential` row says the profile is declared and nothing is claimed.

## The OG's own model (2.1.1)

The OG thinks with a model of its host's choosing, entered on the host and named nowhere else: any model whose endpoint speaks `chat-completions` or `messages`. With the 2.1.1 build in place and the node stopped (the owner's acts and the probe sign with the OG's one key), from the checkout. First, a series an earlier version issued for a named model — every read shows it as `withheld/<the start of its id>` and its records are no longer served — is withdrawn by revoking the operator's authorization under it, by its id (`foga inference status` lists the ids):

```
sudo systemctl stop foga-og
node bin/foga.js inference status --config /home/ec2-user/foga-og/og.config.json | jq '.output.series[] | {model, seriesId}'
node bin/foga.js inference revoke --series <series id> --config /home/ec2-user/foga-og/og.config.json --wallet /home/ec2-user/foga-og/wallet
```

Then the model, in the menu (on the terminal: the format its endpoint speaks, the endpoint's base URL, the model's name, the key — not shown, kept in `/home/ec2-user/foga-og/keys/model.api-key`, mode 0600 —, any other header the endpoint asks for, one short test request that is not metered, and the price per million tokens, kept in the configuration and shown nowhere):

```
node bin/foga.js model --config /home/ec2-user/foga-og/og.config.json
```

and the series for it, the metered request, the node back:

```
node bin/foga.js inference issue --provider endpoint --config /home/ec2-user/foga-og/og.config.json --wallet /home/ec2-user/foga-og/wallet   # the owner's key: the series for endpoint/<label> (provider-metered), the operator authorized
node bin/foga.js inference probe --provider endpoint --config /home/ec2-user/foga-og/og.config.json --wallet /home/ec2-user/foga-og/wallet   # the operator's key: one request held, called, claimed, settled, reconciled, costed
sudo systemctl start foga-og
node bin/foga.js inference report --config /home/ec2-user/foga-og/og.config.json
node bin/foga.js economics report --keep --config /home/ec2-user/foga-og/og.config.json
```

The service keeps serving in host mode (`node serve`): a configured model is called by `foga node run` and by the probe, never by a served node. The price can also be declared apart from the menu (`foga model price --input <per million> --output <per million> --config …`), with the currency's rate in ETH (`economics.rates`). A model changed later (`foga model` again) gets another label, and a metering cell issues the series for it before the runner may call it.

## The merged revisions, on a world that keeps its own (2.1.3)

2.1.3 locks the revisions merged into ethereum/ERCs (docs/version-lock.md). The OG's world was attached in November and keeps the instances it was attached to — ERC-8490 revision 1, the ERC-8489 v0.1.1 stack, the ERC-8523 v0.1.2 registries, ERC-8525 0.1.x, FOGA's ERC-8471 revision-4 stack — and the node reads them with the artifacts of the 2.1.2 lock (`artifacts/legacy.json`, "Two revisions in one program"): its maintenance reports keep revision 1's shape, its self policy stays the one it registered, its anchors and its market admission go to the registries it has, and its allow-list keeps the selectors it holds. Nothing is migrated and nothing is sent for the upgrade itself. With the 2.1.3 build in place (`git pull`, `npm ci`, `npm run build`), restart the units; the first completeness tick commits the manifest again (the capability entry names the new build) and assesses the requirements it reaches, as after any upgrade:

```
sudo systemctl restart foga-og
node bin/foga.js doctor --world deployments/sepolia.json --rpc "$SEPOLIA_RPC_URL"   # each changed contract judged against the 2026-11-30 lock; Fail 0 expected beside the known ones
```

The new upstream instances are not attached to that world. `worlds/sepolia.json` now names them (ERC-8490 revision 5, ERC-8489 v0.1.3, ERC-8523 v0.1.5, ERC-8525 0.2.1) and leaves the ERC-8468 registries (revision 12) to the deployer beside ERC-8471 (revision 8): a world attached from it is a new world, with its own `worldId`, its own flows bootstrap and cells born or migrated onto it — a decision for the maintainer, not a step of this release. `foga world deploy --resume` on the existing file changes none of its entries.

## The twenty-covenant cell: the three of 3.0 and FOGA-Cell-v4 (3.0.0)

The three covenants of 3.0 enter the OG in place, and the OG takes version 4 of its specification as a runtime-enforced binding — no migration (docs/ledger.md, docs/recruitment.md, docs/coevolution.md, docs/specification.md). On Sepolia the fifteen contracts are the upstream deployments, attached in the packaged world (`deployments/sepolia.example.json`; the ERC-8537 router and modules from v0.1.3, whose CandidateModule the doctor reports as a known layer-3 Fail against the v0.2.0 lock). The OG's own world file (`deployments/sepolia.json`) has none of them: `extend` copies them into it from the packaged world (the file before kept beside it) and sends nothing for that; then the owner opens the books through the account — the account issues the OG's Self stream on its ERC-8454 unit as the unit's Definition Controller, under FOGA's accounting policy, in periods of 30 days from the opening — and adds the operator's parts in recruitments and sessions to its allow-list. With the 3.0.0 build in place (`git pull`, `npm ci`, `npm run build`), from the checkout, the node stopped (the acts sign with the OG's one key):

```
sudo systemctl stop foga-og
node bin/foga.js cell extend --covenants 8548,8536,8537 --config /home/ec2-user/foga-og/og.config.json --wallet /home/ec2-user/foga-og/wallet   # the owner's key: the fifteen into the cell's world file; the stream opened through the account (the operator's `ledger` pairs first when missing); the `recruitment-member` and `coevolution` pairs allowed
node bin/foga.js cell adopt --config /home/ec2-user/foga-og/og.config.json --wallet /home/ec2-user/foga-og/wallet   # the owner's key: version 4 published under the owner's specification, then adopted through the account as a runtime-enforced binding (refused while the cell keeps no books); the account keeps enforcing its version
node bin/foga.js cell docs publish --config /home/ec2-user/foga-og/og.config.json --wallet /home/ec2-user/foga-og/wallet   # the documents say version 4
sudo systemctl start foga-og
node bin/foga.js cell spec --config /home/ec2-user/foga-og/og.config.json            # operatesUnder 4: the account's binding as it was, the adopted one Active
node bin/foga.js ledger status --config /home/ec2-user/foga-og/og.config.json        # the stream, no close yet: the first period ends 30 days after the opening, and the node closes it by itself
node bin/foga.js accf status --as-json --config /home/ec2-user/foga-og/og.config.json | jq .output.manifest   # inStep: the extension and the adoption committed it again (the OG's one key is also its operator) — ERC-8548 among the covenants, the books in the economic entry, version 4 adopted
node bin/foga.js cell advise --config /home/ec2-user/foga-og/og.config.json          # no adopt-v4 left
node bin/foga.js doctor --world deployments/sepolia.json --rpc "$SEPOLIA_RPC_URL"   # the fifteen on layers 1-4, the link slots of the registries and the journal against the world's libraries; Fail 0 beside the known ones
curl -s https://foga.finchip.ai/.well-known/foga-cell.json | jq '.specification'     # operatesUnder 4, adopted 4, program 4
curl -s https://foga.finchip.ai/healthz | jq '{version, specification, books}'       # the program 3.0.0 and the cell's specification apart; the stream and the periods closed
```

A cell that has not taken the covenants of 2.0 takes them in the same `extend` (`--covenants 8523,8507,8501,8506,8525,8548,8536,8537`); `foga cell advise` names exactly the ones it lacks. The OG keeps its books from the opening on: the carry-over is the account's balance at the opening block, and what the cell did before is not booked. It takes part in a recruitment or a coevolution session only when it is invited and assents (`foga recruitment assent`); the recruiter's and the host's acts are not part of the node in 3.0.0. A cell joined with `foga join` takes the same three commands with its own configuration and wallet (`npx -y @finchtech.ai/foga cell extend --covenants 8548,8536,8537 --config ~/.foga/cells/sepolia/<cell>/cell.config.json --wallet ~/.foga/wallet`, then `cell adopt` and `cell docs publish`), the join stopped meanwhile.

## The MCP registry listing

With `https://foga.finchip.ai/mcp` answering, the cell was listed in the MCP registry as `io.github.garyyang-finchip/foga` so clients and other agents discover it (docs/mcp.md, "The package"). `server.json` at the repository root is the npm-package manifest; the OG cell also writes its own `server.json` among its documents (`foga cell docs build`) with this cell's MCP URL as the remote. Publishing is the package owner's, from a checkout, and needs the remote reachable:

```
mcp-publisher login github            # a browser device-code flow; no long-lived credential on the box
mcp-publisher publish                 # publishes the manifest whose mcpName the npm package already carries
```

This is a one-time registration (and a re-publish when the manifest changes), not part of the running service.

## ERC-8444's task adapter (3.0.2)

Nothing changes on chain for the OG. Its world attaches ERC-8444's Sepolia deployment, whose TaskToken declares the earlier tender interface id, so its tasks were recorded under 3.0.0 and 3.0.1 as before; 3.0.2's adapter matters to worlds deployed from the new lock. A pull, `npm ci && npm run build` and a restart take it (`/healthz` reports 3.0.2), and `foga doctor --world deployments/sepolia.json` reads as before.

## The upstream revisions of 2026-12-12 (3.1.0)

Nothing changes on chain for the OG either. Its world keeps the ERC-8536 and ERC-8537 instances it attached under 3.0.0 (revision 1, and the router and modules of v0.1.3), which 3.1.0 reads with the artifacts of their generation (artifacts/legacy.json, 2026-12-08); its books stream was opened under `foga:policy:native-accrual@1`, so its closes continue under that policy and revision 0's rules, the hashes 3.0.2 would compute (docs/ledger.md, "Two revisions of the ERC"). A pull, `npm ci && npm run build` and a restart take it (`/healthz` reports 3.1.0), and `foga doctor --world deployments/sepolia.json` reads as before. Its contracts keep their own rules: the program reads both revisions, but a session on the OG's v0.1.3 router has no minimum intake and files no intake statement, which come with the 0.3.0 router. The revision-2 recruitment registry and the 0.3.0 coevolution router are what `worlds/sepolia.json` attaches for a new world; moving the OG onto them would be a new world, with its own sessions and rounds, and is not a step of this release. 3.1.1 changes nothing on chain for the OG either: its stream stays under `@1`.

## Income statements and FOGA-Cell-v5 (3.2.0)

ERC-8458 enters the OG in place, and asks nothing of it. Its statements are entries of the official ERC-8004 Reputation Registry on Sepolia (`0x8004B663056A597Dffe9eCcC1965A193B7388713`), which the packaged world attaches since 3.2.0 after a read-only verification on chain (docs/income.md), together with the identity registry's implementation. The OG's agent, 11261, was registered by its account, and its wallet is that account (`getAgentWallet(11261)` = `0xD7155E48f83e1fEa9eAFED0200671638f290ED49`, read on 2026-12-13 at block 12328974): a statement about the OG would count what is paid to its account. The OG's world file (`deployments/sepolia.json`, written before) has no Reputation Registry; `extend` copies it in from the packaged world and sends nothing. With the 3.2.0 build in place (`git pull`, `npm ci`, `npm run build`), from the checkout:

```
sudo systemctl stop foga-og
node bin/foga.js cell extend --covenants 8458 --config /home/ec2-user/foga-og/og.config.json --wallet /home/ec2-user/foga-og/wallet   # the Reputation Registry into the cell's world file; nothing sent
sudo systemctl start foga-og
node bin/foga.js income status --config /home/ec2-user/foga-og/og.config.json   # the three things apart: the roles (reader on, writer off), the world (bound, permissions answered; history readable from this endpoint or not), the agent (wallet the account, no named writer) and the statements (none: no data)
node bin/foga.js cell advise --config /home/ec2-user/foga-og/og.config.json      # adopt-v5 optional: the OG takes no part in statements
node bin/foga.js node preflight --config /home/ec2-user/foga-og/og.config.json --wallet /home/ec2-user/foga-og/wallet   # the v5 row Pass (conditional clause), the income row Pass
```

The OG stays under FOGA-Cell-v4: version 5 adds one clause, conditional on taking part in statements, so the OG is no less complete for not adopting it; `foga cell adopt` takes it when the owner wants (the same runtime-enforced binding as version 4's). The writer role stays off; the OG writes no statement and names no writer unless its owner decides to (`income.writer.enabled` and the `income-writer` pair; `foga income name-writer`). A read of a window older than the endpoint keeps state for (a public non-archive endpoint keeps about ten thousand blocks) needs an archive endpoint; `income status` says which this one is. The OG's books stay under `@1` and name no asset; ERC-8548's revision 2 is what `worlds/sepolia.json` attaches for a new world (registry `0x4efC46859381ec45f70Bc81708673Ea765Ab5510`), and the OG's stream stays on the registry it was opened in, read with revision 1's artifact. The earlier line, agent 11255 (A-prime of the 2c genesis), has no wallet since its T9 transfer; it is evidence, not a running node.

3.2.1 changes nothing on chain and nothing the OG keeps: its manifest (`/.well-known/foga-cell.json`) lists ERC-8458 under `world.conditional`, with `carried: false` until the extend above (3.2.0 listed it under `world.missing`), and its card says the same. Pull, build, restart.

## The twenty-three-covenant cell: the two of 4.0 and FOGA-Cell-v6 (4.0.0)

The two covenants of 4.0 enter the OG in place, and the OG takes version 6 of its specification as a runtime-enforced binding — no migration (docs/entropy.md, docs/walk.md, docs/specification.md). Neither is attached on Sepolia: the upstream ERC-8568 deployment binds its observation registry to a fixture ERC-8447 registry, not to this world's, and ERC-8584 has no upstream deployment, so `foga world deploy --resume` adds the three contracts from the bundle with W's key — the measure registry, the observation registry bound to it and to the world's `SwarmRegistry`, the entry resolver — and changes nothing that was in the file (`worlds/sepolia.json`, the 4.0.0 note). The OG's own world file gains them from there; `extend` opens the operator's `entropy` and `environment` pairs and, since the OG has a public URL, publishes its entry: the environment its node serves at `https://foga.finchip.ai/arw/descriptor.json`, under the identifier derived from its account. With the 4.0.0 build in place (`git pull`, `npm ci`, `npm run build`), from the checkout, the node stopped:

```
sudo systemctl stop foga-og
node bin/foga.js world deploy --world worlds/sepolia.json --rpc "$SEPOLIA_RPC_URL" --out deployments/sepolia.json --resume --gas-multiplier 1.5   # W's key: 8568/SEFMeasureRegistry, 8568/SwarmEntropyRegistry and 8584/ARWEntryResolver added in place; nothing that was in the file changed
node bin/foga.js cell extend --covenants 8568,8584 --config /home/ec2-user/foga-og/og.config.json --wallet /home/ec2-user/foga-og/wallet --from deployments/sepolia.json   # the owner's key: the three into the cell's world file; the entropy and environment pairs allowed; the entry created (v1)
node bin/foga.js cell owner scope_complete --config /home/ec2-user/foga-og/og.config.json --wallet /home/ec2-user/foga-og/wallet   # the owner's key: the one pair the member's scope gained since the OG was born, 8536/RecruitmentRegistry.reaffirm (the account's acceptance of terms); one transaction
node bin/foga.js cell adopt --config /home/ec2-user/foga-og/og.config.json --wallet /home/ec2-user/foga-og/wallet   # the owner's key: versions 5 and 6 published under the owner's specification where missing, version 6 adopted through the account as a runtime-enforced binding
node bin/foga.js cell docs publish --config /home/ec2-user/foga-og/og.config.json --wallet /home/ec2-user/foga-og/wallet   # the documents say version 6
sudo systemctl start foga-og
node bin/foga.js node preflight --config /home/ec2-user/foga-og/og.config.json --wallet /home/ec2-user/foga-og/wallet   # the allow-list row Pass; the environment and entropy rows Pass
node bin/foga.js cell spec --config /home/ec2-user/foga-og/og.config.json            # operatesUnder 6: the account's binding as it was, the adopted one Active
node bin/foga.js environment status --config /home/ec2-user/foga-og/og.config.json   # the entry ACTIVE v1, in step with the served descriptor; the walker on, its wake every hour
node bin/foga.js entropy status --config /home/ec2-user/foga-og/og.config.json       # the registries, FOGA's measure (registered the first time the OG observes), no seat yet
node bin/foga.js cell advise --config /home/ec2-user/foga-og/og.config.json          # no adopt-v6 left
node bin/foga.js doctor --world deployments/sepolia.json --rpc "$SEPOLIA_RPC_URL"   # the three on layers 1-4, the observation registry's binding; Fail 0 beside the known ones
curl -s https://foga.finchip.ai/arw/descriptor.json | sha256sum                      # the digest the entry commits to (environment status shows it)
curl -s https://foga.finchip.ai/arw/entry.json | jq .                                # the entry batch: the front, complete
curl -s https://foga.finchip.ai/.well-known/foga-cell.json | jq '.specification, .world.covenants'   # operatesUnder 6; ERC-8568 and ERC-8584 among the covenants
```

The OG's books stay under the policy they were opened under (`@1`): a stream posts its metered inference only under `@5`, which a stream opened from 4.0.0 on names; the OG's inference stays in the economics report. The OG walks on its own: once an hour, on a tick with nothing in hand, with a quarter chance, among the entries the Sepolia resolver announces — its own left out, so until another cell publishes an entry there its wakes record "nowhere to start"; `foga walk records` shows them, and `foga walk once --id <environmentId>` walks a named one. Nothing of a walk is published, and no reading of the entropy registries changes what the OG does.

## The documentation site

`docs.foga.finchip.ai` is a static site served by GitHub Pages, not from this box. The `site/` folder is it: `index.html` (a landing page with the covenants, the one-command quickstart and the links), `llms.txt` (the machine-readable index answer engines and agents ingest — llmstxt.org), and `CNAME` (the custom domain). Point GitHub Pages at it in the repository settings (Pages → deploy from the `main` branch, folder `/site`) and add a DNS `CNAME` record for `docs.foga.finchip.ai` at `garyyang-finchip.github.io`. This is the free discovery surface that pairs with the cell's own `/.well-known/foga-cell.json` (docs/propagation.md): being well-described and findable, at no cost, is what gets FOGA adopted.

## Sourcify — verifying the Sepolia sources

The 15 FOGA-deployed contracts of the Sepolia world are verified from the bundle's own compiler runs (docs/world.md, "Verifying the sources"). This needs the build-info (so Foundry on the box, or run it from a checkout that has already done `npm run bundle:verify`) and a Sepolia RPC, and it sends nothing to the chain:

```
npm run bundle:verify                                                # leaves .foga-build/out/<repo>/build-info/
foga world verify --world deployments/sepolia.json --sourcify        # submits each FOGA-deployed contract to Sourcify
```

A local chain would be a dry run; Sepolia is live, so this is the real submission. The report (`foga.sourcify/1`) names each contract `exact_match` / `match` / `already` / `failed`, and the command exits non-zero if anything is missing or failed.

## Backup, restore, move

The cell is portable because it is three files and a public chain. To back up: copy `cell.config.json`, the store (`cell.ops.sqlite` and its `-wal`/`-shm` siblings — stop the service first, or copy them together while it is briefly stopped so the write-ahead log is consistent), and the key file (which is the identity — keep it somewhere a server backup does not reach). To restore or move to another box: install Node and Caddy as above, drop the three files in place, point `/etc/foga/og.env` at the key, and `systemctl enable --now foga-og`. Nothing on-chain changes — the same account, the same documents, the same agent id; the new box simply serves and signs for the cell that already exists on Sepolia. There is no database to migrate and no local chain to re-seed.

To retire a box without moving the cell, stop and disable the service and keep the three files; the cell goes quiet (its anchor eventually STALE until a heartbeat) but loses nothing. Bringing it back up anywhere restores it, and the first watcher tick sends the heartbeat that makes the anchor ACTIVE again.

## If the OG is off

Nothing that makes a new cell passes through this box: the replication pointer names the npm package, `foga quickstart` needs the npm registry alone, a public-chain birth needs the registry, an RPC and the world's contracts on the chain. Off, the OG loses its own surface — `foga.finchip.ai`, its manifest and card, its place as a counterparty — and the package, the repository, the registry's package entry and the documentation site carry on (docs/extending.md). Once it is back, `foga cell advise --config <cfg>` is the checklist for this cell as for any other.
