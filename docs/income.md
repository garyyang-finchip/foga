# An agent's income (ERC-8458: foga income …)

ERC-8458, Agent Income Statements, lets anyone state what one ERC-20 token paid into an agent's ERC-8004 `agentWallet` over a window of blocks, and lets anyone check it. A **statement** is an ordinary entry of the ERC-8004 Reputation Registry: `giveFeedback` with `tag1` `revenues`, `tag2` `x402.statement`, the cumulative income as its value, and a file — the canonical JSON of the window, the totals, a Merkle root over one leaf per payment and a few payments in full — carried as a `data:` URI whose keccak256 is the entry's `feedbackHash`. A writer's statements about one agent form a **chain**, numbered by `seq` and linked by `prev`, in one asset. Windows are cut at the agent's change logs: a transfer of the agent, a change of its wallet. A payment is a `Transfer` of the asset into the wallet, of more than nothing, from neither the zero address (a mint), nor the wallet itself, nor the agent's owner.

3.2.0 integrates it as its review asked: a conditional capability, three roles enabled apart, the local registries holding the official permissions, the public instance attached only once verified, and the reference implementation held to its own vectors. The code: `src/core/income.ts` (the writer and the reader of the ERC, ported from its reference implementation), `src/core/income-chain.ts` (the reads over an endpoint), `src/core/income-world.ts` (the world's registries, the applicability, a read), `src/node/income.ts` (the writer's plan and the proof in the node), `src/tools/income.ts` (the capabilities).

## What a statement says, and what it does not

| A read | What it reports |
|---|---|
| `Sampled` (light) | the writer's claim: its chain decodes and links, its windows follow one another, and its anchors — the payments it carries in full — are found in the token's logs. The totals are not checked |
| `Rebuilt` (full) | every leaf of every window rebuilt from the token's and the identity registry's logs: the totals and the roots are checked |
| `Failed` | a rule failed (the reason is the ERC's error name); the chain counts nothing |
| `NoData` | no statement from the writers read: **no data, never zero income** |
| `AssetNotCounted` | statements in an asset the reader does not count |

A **membership proof** (`income_prove`) shows that one payment is a leaf of a statement's root — computed here and, where the world has one, by its `IncomeStatementVerifier` (`verifyPayment`; a transaction leaves the public `PaymentProven` record). It says nothing about whether the root is right: a verifier's `true` is not a checked total. A statement is evidence of receipts at one address in one asset — gross receipts, not profit, and not income in an accounting sense.

## Three things apart

`foga income status` (`income_status`, public) reports separately:

- **what the program supports**: the three roles, which of them the cell's configuration enables, and whether the operator's allow-list holds the writer's pair;
- **whether the world can carry statements**: an ERC-8004 Reputation Registry in the world file, bound to the world's identity registry (`getIdentityRegistry`), an identity registry that answers for an agent's permissions (`isAuthorizedOrOwner`), the verifier if any, and whether the endpoint serves the history a window needs;
- **whether statements exist**: about the cell's own agent (from the writer its owner names) and those the cell wrote.

A world that cannot carry statements leaves the cell no less complete: FOGA-Cell-v5's clause is conditional, and the preflight reports the row as not tested. Since 3.2.1 every other surface says the same: the manifest (`/.well-known/foga-cell.json`) lists ERC-8458 under `world.conditional` with whether the world carries it, never under `world.missing`; the card's `covenants` line says it is conditional and not carried; the advice to adopt FOGA-Cell-v5 never names it among the covenants to extend, and says how a chain's Reputation Registry comes in (`foga cell extend --covenants 8458`, nothing sent).

## The roles

| Role | Who | Enabled by | Capability |
|---|---|---|---|
| reader | anyone | `income.reader.enabled` (on) | `income_status`, `income_read`, `income_prove` (public reads) |
| writer | the operator, through the account | `income.writer.enabled` (off) and the `income-writer` pair (`foga cell owner scope_complete --json '{"groups":["income-writer"]}'`) | `income_write` |
| naming the preferred writer | the owner, through the account (which owns the agent) | — | `income_name_writer` |
| the agent's wallet | the owner, through the account | — | `income_wallet` |

**Writing.** A cell writes about another agent, never about its own: the Reputation Registry refuses an entry from the agent's owner, an operator its owner approved and its approved address, so eligibility is the identity registry's `isAuthorizedOrOwner`, read before anything is planned. One asset per writer chain: another asset takes another writer address. The window ends `income.writer.confirmations` blocks (64) before the head on a public chain. Before anything is sent the chain is read as a reader would read it, with the new statement, light and full: a posted file cannot be replaced, so a statement that would fail is never posted.

**Naming.** `incomeWriter` names the writer readers read first, and by default no other. It is a **preference of the agent's owner, not a certification or a guarantee**: a reader checks its statements as any other's. Naming a writer that holds a permission over the agent is refused (the registry would refuse its entries, and a reader treats such a key as unset).

**The wallet.** An agent registered through its account starts with the account as its wallet. A transfer of the agent clears it, so a cell that took its identity by succession has none until its owner sets it: `income_wallet` signs the registry's EIP-712 digest with the owner's key and the account answers it as its own signature (ERC-1271); `--unset` removes it.

## The boundaries (3.2.0)

- A statement is **evidence of receipts, not ERC-8548 income**. The books cite it beside the transfer it counts and classify the transfer under their own policy (below); they never take an amount, a classification or a total from it.
- A receipt is recorded once, by its transaction and log; one in a transaction the books record as a task settlement names that settlement and is not income again.
- No statement, and no number of them, makes the cell's ERC-8523 economic completeness hold.
- The owner and the operator do not write about their own agent.
- No statement is no data, never zero.

## In the books (policy @4)

A stream opened by 3.2.0 or later is kept under `x:foga:policy:native-accrual@4` (docs/ledger.md). It names, when it opens, the ERC-20 assets the configuration lists (`ledger.assets`; fixed at the opening): every transfer of one into or out of the account is a quantity in 1400 ("crypto assets held outside the cash scope") with **no amount** — no price is read, each posting discloses its measurement gap — carried in at the opening, reconciled to the account's `balanceOf` at each period's end. A receipt that a statement of the writer the cell's agent names counts **cites the statement** (its writer, feedback index, seq and root) as evidence. Nothing of it is income. A stream opened earlier keeps its policy and names no asset.

## Where it is deployed

| World | The Reputation Registry | The identity registry | The verifier |
|---|---|---|---|
| local (`foga world deploy`) | the official `ReputationRegistryUpgradeable` 2.0.0 of erc-8004/erc-8004-contracts `b9e466c`, deployed as upstream deploys it: an ERC-1967 proxy on a placeholder, upgraded and initialized with the world's identity registry | FOGA's stub with the official semantics: permissions (`isAuthorizedOrOwner`), the wallet set at registration and cleared on a transfer, EIP-712 and ERC-1271 for a new wallet, the metadata keys | `IncomeStatementVerifier` of ethereum/ERCs `dbd48a2`; and `foga/FogaTestAsset`, an ERC-20 worth nothing, for the genesis and the tests |
| Sepolia (`deployments/sepolia.example.json`) | the official instance `0x8004B663056A597Dffe9eCcC1965A193B7388713`, attached after it was verified read-only on 2026-12-13: its implementation's code is the official build, it is bound to the official identity registry, it answers `getVersion` 2.0.0 | the official instance `0x8004A818BFB912233c491871b3d84c89A494BD9e` (its implementation verified the same way) | none (optional) |
| a world of an earlier lock | none: its identity stub has no `isAuthorizedOrOwner`, so the official registry could not refuse self-feedback, and the world is reported as not carrying statements | | |

History: a statement's window is read at past blocks. A public endpoint that keeps only recent state (a non-archive endpoint keeps about ten thousand blocks) cannot serve a window older than that; `income_status` says whether the endpoint does (`world.history`), and a read that cannot be answered fails, never turns into a zero.

`foga cell extend --covenants 8458` adds the world's Reputation Registry (and the verifier where the packaged world has one) to a cell's world file and sends nothing; `--registry <address>` attaches another instance, read through the ERC's interface (with `--rpc` it must answer `getIdentityRegistry` with the world's identity registry).

## Evidence

- `test/income.test.ts`: the TypeScript writer and reader against every vector of the ERC's reference implementation.
- `test/income-node.test.ts`: on anvil, the statuses, the writer role off and on, the refusals, light and full reads, the named writer, a proof here and by the verifier, the owner's acts; a cell whose stream names the world's test asset, its receipts cited and reconciled at the watcher's close.
- the genesis, T13 (docs/genesis.md): twenty checks, attributed by the doctor's layer 5 to ERC-8458 (with ERC-8004, ERC-8548 and ERC-8523 where they bear on them).
- the doctor: the Reputation Registry's implementation slot and code, its binding (`getIdentityRegistry`), the identity registry's `isAuthorizedOrOwner`, the verifier's interface.

## Commands

- `foga income status --config …`
- `foga income read --asset <erc20> [--agent <id>] [--full] [--writers a,b] [--every-writer] --config …`
- `foga income prove --agent <id> --writer <addr> --index <n> --tx <hash> --log <n> --config …`
- `foga income write --agent <id> --asset <erc20> [--since <block>] --config … [--dry-run]`
- `foga income name-writer --writer <addr|0x0> --config …`
- `foga income wallet [--unset] --config …`
