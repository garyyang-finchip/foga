# What a cell's inference costs and who stands behind it (ERC-8506: foga inference …)

ERC-8506, AI Inference Token Onchain (AITO), gives inference a ledger: **series** of units issued against declared records — a **Unit** (what is counted and how), a **Grade** (what is promised, never what was measured), a **Source** (who issues, who owes the supply, who fulfils, on what grounds) and **Terms** (what the ledger does not enforce by itself) — held as ERC-1155 balances on a home ledger and consumed per **logical request**: the holder's **authorization** of a consumer (a ceiling, not a reservation), a **hold** the fulfiller places for one request, a **usage claim** with a commitment to its evidence, an **acceptance** under the series' rule, and a **settlement** that deducts what was accepted and releases the rest — or a **release** that deducts nothing. A request's key is used once; a settlement takes effect once.

2.0.5 brings the metering into the kernel: a cell meters the inference its runner consumes, one request on the ledger per model call. The records registry and the ledger came with the world layer of 2.0.0 (docs/world.md); they are part of the base set since FOGA-Cell-v3 (2.1.0), whose `metered-inference` clause a cell born under it holds: a cell born before is brought onto them with `foga cell extend --covenants 8506`. The code: `src/core/aito.ts` (the terms and the series id, the EIP-712 digests, the request key, the claim and receipt hashes, the records, the registry and the ledger — held to the ERC's vectors by `test/aito.test.ts`), `src/node/inference.ts` (the series, the authorization, the meter and its recovery), `src/tools/inference.ts` (the capabilities), and the runner (`src/node/runner.ts`).

## The roles

| Role | Who | What it does |
|---|---|---|
| issuer, responsible party | the cell's **account** | issues the series and owes its supply (the ledger records the responsibility as accepted at creation, the two being one account) |
| holder | the cell's **account** | holds the units (they are not transferable: they serve the cell's own consumption) |
| authorization | the **owner**, through the account | registers on the ledger an authorization of the operator's key: a ceiling in units over every request, a period, a nonce; a replaced one is revoked in the same act |
| consumer | the **operator's key** | signs each request (`ConsumptionRequest`) and each acceptance (`UsageAcceptance`) under the ledger's EIP-712 domain — an externally owned account's signature; the account's own ERC-1271 is not involved |
| fulfiller of record | the cell's **account** | places the hold, claims the usage, submits the acceptance (or finalizes after the window) and releases — its operator, through it, inside its allow-list: the operator's key sends nothing anywhere but to the account |
| who confirms the usage, whose evidence | said by the series | the self-supplied drill: the cell's own count; a relayed supplier: the supplier's usage report, relayed by the cell. The Grade's verification policy, the Terms' metering rule and every Receipt say which |

The owner's acts (the records, the series, the fulfiller, the issue, the authorization) are calls through the account; on a one-key account before revision 3 they need the owner's pairs in the allow-list, which the issuing act opens. The operator's metering is the `inference` scope group (`hold`, `claimUsage`, `accept`, `finalize`, `release` on the ledger), opened by the owner with the series.

## The series

One series per model the runner calls (`<provider>/<model>`):

- **The deterministic runner** (`stub/foga-stub/1`) is the **self-supply drill**: the cell's own node, origin `own-capacity`, every proposition self-attested, acceptance `optimistic` (the consumer accepts by signature at once; anyone finalizes after the 600-second window). It runs no model, so every request is claimed at zero usage: a positive hold, a zero claim, a receipt that deducts nothing. It proves the pipeline and nothing about a model.
- **A relayed supplier** (provider `anthropic`) is the cell's own account with that supplier, origin `upstream-service-account`, the supplier's authorization to resell `not-applicable` (nothing is resold: the series is not transferable and its issuer is its only holder), metered by the supplier's own usage report, acceptance `provider-metered` (the supplier's report is accepted as made, bounded by the hold).

Two usage components, `input` and `output`; one unit is one output token and an input token weighs 0.2 by default (`inference.series.weights`), rounding up; the outcome classes charge as the Terms say (a provider error, a timeout nothing; a relayed supplier's refusal all its tokens). The Unit, Grade, Source and Terms are canonical records (RFC 8785) anchored by the account in the records registry, kept under `inference.dir/records/` and served at `/documents/inference/records/<id>.json`; without a public URL their locator is a URN naming them by id — the ledger keeps locators in storage, so a record never goes on chain whole. The series is issued for a year, with a cap of a billion units, a hundred million issued at once, a longest hold of an hour (`inference.series`); changing any of these makes another series, since a series' terms never change.

## One request per model call

The runner (`foga node run`) opens a request before every model call and closes it after:

1. **kept**: the request id (a function of the account, the tick and the round: a retry of the same request carries the same id, another request never does) and the authorization, in the store before anything is sent;
2. **checked**: the series consumable, the authorization in force with room under its ceiling for `inference.maxUnitsPerRequest` (50 000 units by default), the account's units, the account a registered fulfiller, the node's fee budget — a request that cannot be held is **not made**: the model is not called;
3. **signed and held**: the operator's key signs the request, the account places the hold (`inference.holdSeconds`, half an hour by default); the model is called once the hold is mined;
4. **claimed**: the usage the supplier reported (or the stub's own zero) claimed with the commitment to its evidence document (`inference.dir/evidence/<root>.json`: the request, the usage and who reported it, the outcome, the hashes of the prompt and the answer — never their text);
5. **settled**: under `optimistic` the consumer accepts by signature at once (anyone finalizes after the window); under `provider-metered` the claim settles as it is made; under `cosign` the consumer's signature is the acceptance;
6. **kept again**: the Receipt record (claim, evidence, acceptance, effect — each with what it shows and what it does not) under `inference.dir/receipts/<receiptHash>.json`, served at `/documents/inference/receipts/`.

**A usage not reported is never claimed as zero.** A response without a usage report (or with half of one) is not claimed: the hold is released and nothing is deducted, and the economics report counts the request as one whose cost is unknown. A **supplier that reports zero** is claimed at zero and settled: a receipt exists. A call that **failed** is claimed as a provider error, which the terms charge nothing for, so a receipt exists for it too.

**A stopped node resumes every open request first** (at the start of every runner tick): one whose hold was never placed is abandoned (no model was called); held and never reported is released; reported and not claimed is claimed and settled; claimed is settled — finalized when the window has passed; a hold that ended before its claim is released. **A request is settled once**: its key is used once on the ledger (a second hold under it reverts), and the store opens a label once and sends each of its operations once.

A cell that holds no series meters nothing and calls its model as before. A cell that meters calls a model only under a series of its own: a model without one — or without an authorization naming the current operator — is refused, and the tick's model calls are not made (`foga inference issue --provider … --model …`, then `foga inference authorize`). A served node in **host mode** (`foga node serve`) calls no model and meters nothing: the inference of an agent working the cell through its entrances is that agent's.

## What a request costs

The ledger deducts units, not money. The economics report (docs/economics.md) turns the receipts into a cost: the usage reported, priced at the supplier's price the configuration declares (`inference.pricing["<provider>/<model>"]`: per million input and output tokens, a currency, where the price was read and when), brought into ETH at the rate the configuration declares (`economics.rates`). A model without a declared price, a currency without a rate, a request without a usage report or one a stopped node interrupted: the cost is unknown, and the report says so. Units a cell issued to itself and consumed are an internal measure: no revenue, and no cost by themselves.

## Reading it

- `foga inference status --config …` (`inference_status`, public): the series (issued, available, held, consumed), the authorizations and their use, whether the runner's model is metered, the requests by how they ended. Whether the runner is metered is a fact about the cell — a series for its model and an authorization of its operator — so a read without the operator's key reports it metered and says apart that this process cannot meter a request itself (`thisProcessCanMeter`; 2.1.0).
- `foga inference report [--limit <n>] --config …` (`inference_report`, public): the window's requests per model with their cost at the declared price, each of the latest settled requests reconciled against the ledger (settled once, its claim hash recomputed from the kept usage and evidence, its deduction the series' schedule, its receipt hash one the ledger recorded), each authorization's use within its ceiling.
- `foga inference issue | authorize [--force] [--provider …] [--model …] --config … --wallet …` (`inference_series_issue`, `inference_authorize`, the owner).
- `foga inference bind --series <id> [--provider …] [--model …] --config …` (`inference_bind`): bind a series the ledger holds for the account (the account its fulfiller) to a model, and find the owner's authorization for it on the ledger — a store that lost its facts, or a series another issuer gave the account. Sends nothing.
- `foga inference probe [--provider …] [--model …] --config … --wallet …` (`inference_probe`, the operator): one real request metered end to end, with a fixed one-line prompt and no tools, reconciled against the ledger (the usage on chain is the supplier's report; the deduction is the schedule's; the receipt is the ledger's) and priced. With `--provider anthropic` the key comes from `ANTHROPIC_API_KEY` in the environment, as the runner's does.
- the card (`inference`) and the cell manifest: the series by model; the ERC-8523 manifest lists ERC-8506 among the covenants the cell uses and carries the metering in its `intelligence` entry, so issuing a series is an upgrade transition.
- the genesis: A meters its deterministic runner at the end of T3 — the series through its account (`A.aito.series`), a zero-usage receipt (`A.aito.zero`), the same request refused with nothing sent (`A.aito.once`), a usage not reported released (`A.aito.unreported`), a request a stopped node left open released on resumption (`A.aito.recovered`). The doctor's layer 5 attributes these checks to ERC-8506.
