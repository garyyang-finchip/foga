# What a cell earns and spends (foga economics …)

ERC-8523 makes economic completeness a computed result: income from attributable activity strictly above the full cost of the cell's existence and work, the ability to meet what falls due, and an executable replenishment path — and an unknown cost is never read as zero (docs/completeness.md). 2.0.5 gives the cell the report those classes are computed from: **documents/completeness/economics.json**, from the cell's own store, its configuration and the chain, over a declared window (`economics.windowDays`, thirty days by default, never before the unit was registered). The code: `src/core/economics.ts` (the computation, pure), `src/node/economics.ts` (the inputs, the document, the replenishment), `src/tools/economics.ts` (the capabilities).

## Three layers, kept apart

**1. The known revenue and costs, item by item, each with where it comes from.**

| Item | From |
|---|---|
| revenue (`service-revenue`) | the ERC-8414 rewards settled to the account: paid at settlement, or credited and withdrawn — two branches of one settlement, each reward counted once |
| `network-fees` (measured) | the gas the operator paid for the cell's operations, as the store recorded it from the receipts |
| `inference` (priced) | the cell's ERC-8506 receipts: the usage reported, at the price the owner declared for the cell's model (`foga model price`; what it came to is shown, never the price), in ETH at the declared rate (docs/inference.md); a series with no request in the window is zero, priced or not; zero when no model was called or the runner is the deterministic one, with the reason |
| `compute-and-hosting`, `labor`, `depreciation`, `obligations` (declared) | what the owner declares in `economics.costs`: an amount per day, month or year in a currency, spread over the window by days, with what it is and who pays it — or zero with the reason |
| `maintenance` | the cycles' gas is in the network fees (the program states this); a person's time spent on the cell is labor |

**2. The coverage.** Which classes are in, which are zero and why, which are unknown. A class the owner did not declare is unknown — never zero. A zero is a declaration with its reason, and a resource used for free names its supplier (the report also lists the dependencies that carry no declared cost: the chain's RPC endpoint, the model's supplier).

**3. The conclusion.** A full-cost surplus only on a complete cost basis. Otherwise the surplus is undetermined and so is the solvency (the next window's obligations are this window's full cost, projected — known only when the basis is complete); the report shows the **known net cash flow** (income less the known costs) as what it is, and concludes nothing more. Units a cell issued to itself and consumed are no revenue and do not stand in for the cost of the machine or the model.

The ERC-8523 economic statements of the cell's self-assessment carry the same figures (activity income, full cost, surplus, disposable resources, due, minimum replenishment, the replenishment arrangement), so the statements' findings are what the report concludes, and `checkEconomicStatement` recomputes them. The full cost and the surplus are among them only on a complete cost basis (since 2.1.0): on a partial one the sum of the known costs is not a full cost, and the statement says the surplus is undetermined without a figure that could be read as one.

## The replenishment path (class 23)

Settlements and withdrawals pay the account; the operator's key pays the gas; the host and a model's supplier bill the owner. Money on the account is not yet a replenished cell. The path FOGA offers is one the owner can review and must declare (`economics.replenishment`):

```json
"economics": {
  "replenishment": {
    "gas": { "floorWei": "10000000000000000", "targetWei": "50000000000000000", "maxPerDayWei": "20000000000000000" },
    "inference": false,
    "hosting": true
  }
}
```

The owner, as the cell's fiduciary, carries it out with `foga economics replenish --resource gas | inference | hosting` (`economics_replenish`) and by its rules alone: **gas** — when the operator holds less than the floor, the account pays it up to the target (through the account to the operator; on a one-key cell the account's sweep, the owner being the operator), at most the day's maximum; **inference** — the owner reimbursed by the account for the supplier's bill, up to the window's priced receipts; **hosting** — the owner reimbursed for the declared hosting cost of the window. Every amount is bounded by the cell's own income in the window not yet used for replenishment: the path spends income, never the capital the owner put in (that would be support, not replenishment). Every execution is kept (`replenished` in the journal, `replenishment.executions` in the report). No unlimited automatic transfer is opened for it.

Class 23 is satisfied when the declared path covers every resource the cell needs from its own income — the gas by a rule, the inference by a rule or because nothing is bought, the hosting by a rule over a declared cost or because it is declared zero with its reason. A resource the path leaves out stays at the owner's discretion, and the class says which.

## What an OG cell reports today

No income, the gas it pays measured, the deterministic runner (nothing bought), the host undeclared: the cost basis is incomplete, the known net cash flow is negative, surplus and solvency undetermined, replenishment not satisfied. That is the right report. 2.0 makes economic completeness measurable; making it hold is the business of real work and its income.

## Reading it

- `foga economics report [--keep] --config …` (`economics_report`, public): the three layers, the inference per model, the path and its executions; `--keep` writes the document where the node serves it. The completeness watcher keeps it whenever it issues statements.
- `foga economics replenish --resource gas|inference|hosting [--amount-wei <n>] --config … --wallet …` (`economics_replenish`, the owner).
- `/documents/completeness/economics.json`: the report as last kept.
