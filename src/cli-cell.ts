import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { z } from "zod";
import { newCellConfig, saveCellConfig } from "./node/config.js";
import { cellInit } from "./node/init.js";
import { KeyIsolationError, forbiddenVariables, loadOperatorKey, loadRoleKey } from "./node/keys.js";
import { cellMigrate } from "./node/migrate.js";
import { Node, type NodeKeys } from "./node/node.js";
import { loadWallet, walletKey, type WalletInfo, type WalletRole } from "./node/wallet.js";
import { Watchers, formatTick } from "./node/watchers.js";
import { defaultCatalog, OPERATOR_CALLER, PUBLIC_CALLER, type Caller, type Mode } from "./tools/index.js";
import { exists, repoRoot } from "./util/fs.js";
import { resolveWorldSource } from "./world/source.js";
import { fail } from "./util/log.js";

/**
 * `foga cell …` and `foga node …`: the CLI entrance to the capability catalog (design memo, Phase 3, section 5).
 * Every capability is a subcommand generated from the catalog; the differences from the other entrances are who
 * is calling (the operator, at full level, unless --caller and --level say otherwise) and where the keys are (this
 * shell's environment, loaded for the one command: the operator's for an act, the owner's or guardian's for an
 * admin capability, none for reads, builds and dry runs).
 */
export const CELL_USAGE = `
  foga cell list [--public] [--as-json]          the capabilities (action, visibility, principal, modes) as the operator or as the public sees them
  foga cell schema <capability>                  the input and output JSON Schema of a capability
  foga cell new --name <cell> --world <world.json> --store <ops.sqlite> --out <cell.config.json> (--wallet <dir> | --owner <addr> --operator <addr> --guardian <addr>) [--rpc <url>] [--skills <dir>] [--input-dir <dir>]
  foga cell init --config <cell.config.json> [--wallet <dir>] [--rpc <url>] [--capital-wei <n>]
                                                 the cell's birth (the owner's key: the wallet's, or FOGA_OWNER_KEY[_FILE]); writes the account, agent id, binding, record and unit into the config
  foga cell migrate --config <cell.config.json> --to <new.config.json> [--store <new ops.sqlite>] [--operator <addr>] [--capital-wei <n>] [--no-sweep]
                                                 move the cell to a new revision-2 account (the owner's key); the new config and store are written beside
  foga cell extend --covenants 8490|8489|8501|8506|8507|8523|8525|8536|8537|8548|8458|8568|8584 --config <cell.config.json> [--wallet <dir>] [--rpc <url>] [--registry <addr> | --from <world.json>]
                                                 extend a running cell in place with a covenant the program gained: the contracts enter the cell's world
                                                 file (from the packaged world of its chain, a world file given, or --registry for a one-registry covenant), the owner opens the
                                                 operator's scope and — 8490 — enrolls the cell, or — 8489 — opens its channel and grants it SUBMIT (a
                                                 one-key cell also anchors its publication and joins the market), or — 8523 — registers its unit (the owner its
                                                 controller, the account claimed into it and granted the manifest scope) and its self policy
                                                 (a one-key cell also assesses itself), or — 8548 — opens the cell's books (the account issues a Self stream on
                                                 its unit), or — 8536, 8537 — opens the operator's part in recruitments and coevolution sessions, or — 8458 —
                                                 sends nothing (the world's Reputation Registry enters the file; the roles are income.reader/writer); read back;
                                                 idempotent, no migration
  foga cell status --config <cell.config.json>   cell_status as the operator
  foga cell skill update --skill <name> --config <cell.config.json> [--wallet <dir>]   commit the skill's new package to the token the cell holds (a joined cell's own copy refreshed from the program's package)
                                                 (ERC-8338 updateSkill, version + 1; the ERC-8444 record re-committed) when the program upgraded the skill — the
                                                 runner refuses a held skill whose token commits to another package until then (skill_update; skill mint = skill_mint)
  foga cell spec --config <cell.config.json>     which version of the FOGA cell specification the account enforces and which the runtime adopted (spec_status)
  foga cell adopt --config <cell.config.json> [--wallet <dir>]   a cell born before FOGA-Cell-v2 adopts it as a runtime-enforced second binding through its
                                                 account (the owner's key; publishes version 2 under the owner's specification when missing); nothing is
                                                 presented to the account, so nothing stops; a cell born under 1.0.0 has version 2 at birth (spec_adopt)
  foga cell card --config <cell.config.json> [--as-json]
                                                 the cell's card: what it is and how to reach it, in the words another agent needs (no chain call)
  foga cell advise --config <cell.config.json> [--brief] [--as-json]
                                                 what a running cell should do next — separate the roles, tune the policy, standing, a public face, a supervisor,
                                                 backups, a dedicated RPC — only what applies to this cell; advice, never required; no chain read, no key
  foga cell docs build --config <cell.config.json> [--rpc <url>] [--out <dir>]
                                                 the cell's documents from its configuration and the chain (registration, AID document, ARD descriptor, AUF unit,
                                                 agent card, server.json, manifest) under runtime.http.documentsDir — what the node serves at /documents and /.well-known
  foga cell docs publish --config <cell.config.json> [--wallet <dir>] [--rpc <url>]
                                                 build, then commit on chain what differs (setAgentURI, setDocumentURI, updateDescriptor, publishVersion; the operator
                                                 key, one keyed job), then read every commitment back
  foga cell docs status --config <cell.config.json> [--rpc <url>]   what is built, what the chain holds, what a publish would commit
  foga cell <capability> --config <cell.config.json> [--wallet <dir>] [--mode simulate|build|act] [--json '<input json>' | --json-file <f>] [--<field> <value> ...]
                                                 any capability; an act loads the operator key, an admin capability the owner's or the guardian's — from --wallet, or from
                                                 FOGA_OPERATOR_KEY[_FILE], FOGA_OWNER_KEY[_FILE], FOGA_GUARDIAN_KEY[_FILE]
                                                 [--caller <id> --level read|build|act] call as another caller (what the public or an API-key holder would get)
  foga cell owner <capability> … | foga cell guardian <capability> …   the same, said explicitly
  foga node <command> … [--wallet <dir>]         every node command takes the operator key from the wallet's operator.key (= FOGA_OPERATOR_KEY_FILE)
  foga node preflight --config <cell.config.json> [--wallet <dir>] [--rpc <url>] [--no-executors] [--no-network] [--out <report.json>] [--strict]
                                                 the readiness reconciliation before the public is served: the account and its allow-list, the operator key and its
                                                 gas, the standing, the skills' packages and executors, the documents against the chain, the public URL, the model;
                                                 advisory (exit 5 on a Fail only with --strict)
  foga node tick --config <cell.config.json>     run the watchers once (heartbeat, discovery, settlement, safety) in a node environment (operator key alone)
  foga node watch --config <cell.config.json> [--interval <s>]   run the watchers on the poll interval until stopped
  foga node mcp --config <cell.config.json>      MCP over stdio for a local client (Claude Desktop, Claude Code, Cursor): the operator's full level with
                                                 FOGA_OPERATOR_KEY[_FILE] in the environment, read and build without it; logs go to stderr
  foga node serve --config <cell.config.json> [--listen <host:port>] [--no-watch]
                                                 host mode: POST /api/<capability>, /mcp (Streamable HTTP), /a2a (A2A 1.0), /.well-known/agent-card.json, /documents/*,
                                                 /healthz, / — the public reads and builds, a Bearer key or a wallet signature (FOGA-EIP712) acts as its grant says;
                                                 the watchers run beside it; no model
  foga node key new --config <cell.config.json> --id <id> [--level read|build|act] [--visibility public|caller|operator] [--note <text>]
                                                 mint an API key for the HTTP entrance: printed once, kept only as its hash in the config
  foga node run --config <cell.config.json> [--model stub|endpoint] [--listen <host:port> | --no-http] [--interval <s>] [--once | --ticks <n>] [--transcripts <dir>]
                                                 the embedded node: the HTTP server, the watchers and the runner (a model proposing acts the catalog
                                                 judges) on the poll interval; the operator key alone; stub is the program's deterministic runner,
                                                 endpoint the model the cell configured (foga model: any endpoint that speaks chat-completions or messages)
  foga meditate status --config <cell.config.json> [--rpc <url>] [--as-json]   the ERC-8490 maintenance status: enrollment, state version and root, each layer's
                                                 timeliness (FRESH / DUE / OVERDUE) and commitment, the signal, the policy; what the node keeps beside it
  foga meditate run --config <cell.config.json> [--wallet <dir>] [--layers 0,1,2,3] [--trigger commanded|scheduled|event|self] [--detail <text>] [--dry-run] [--job-id <id>]
                                                 one maintenance cycle (meditate_run, the operator key): the routines locally, the four state documents
                                                 rebuilt, one report through the account; --dry-run computes and shows the cycle, sends and keeps nothing;
                                                 --job-id resumes an interrupted cycle
  foga meditate enroll | policy --config <cell.config.json> [--wallet <dir>]   the owner's acts through the account: enroll (baseline, policy, guardian as
                                                 controller; opens the maintenance scope when missing), policy (record maintenance.policy as a new version)
  foga meditate controller --to <addr> [--rights 7] --config … [--wallet <dir>]   appoint (the owner, when none is set) or transfer / shrink / renounce (the guardian)
  foga meditate demand [--layers …] [--due-in-seconds 86400] [--withdraw] | floor [--required-layers n] [--pulse-interval s] [--max-interval a,b,c,d]
                                                 the controller's acts (the guardian key): a demand with a deadline, a floor the policy cannot relax
  foga meditate pulse [--next-planned-at <ts>] [--force] --config … [--wallet <dir>]   an activity signal through the account (the operator key)
  foga flow status --config <cell.config.json> [--rpc <url>] [--as-json]   the ERC-8489 flows: the cell's channel (paradigm, authority, bindings, the roles it
                                                 holds, what it anchored and disclosed), the market it joins (roles held, current eligibility), the registries
  foga flow roles --subject <addr|canonical|bytes32> [--channel <id>] [--roles submit,respond] --config … [--rpc <url>]
                                                 a subject's four-valued roles in a channel (the market by default) and its bindings there — the public read
                                                 a counterparty makes before dealing
  foga flow open --config <cell.config.json> [--wallet <dir>]   the owner opens the cell's channel (foga:cell-source/v1, authority the account, the entrances
                                                 as transport bindings) and grants it SUBMIT; opens the flows scope when missing
  foga flow admit [--roles submit,respond] [--channel <id>] --config … [--wallet <dir>]   admit the cell to the market by the identity predicate (the operator
                                                 key); a refusal names the outcome the registry would obtain (NOT_SATISFIED, UNDETERMINABLE, VERIFIER_ERROR)
  foga flow anchor | disclose --config … [--wallet <dir>]   anchor the current publication in the cell's channel (publish, then supersede); record its disclosure
                                                 to the public (a cell with a public URL); the operator key; nothing is anchored or recorded twice
  foga accf status --config <cell.config.json> [--policy <id>] [--rpc <url>] [--as-json]   the ERC-8523 record: the unit (state, versions, root), whether the
                                                 manifest is in step with the cell, the profile (verified against the program's), the account's claim and grant, the cell's
                                                 statements and whether each applies, the self view, the view under --policy, the last transitions
  foga accf register --config <cell.config.json> [--wallet <dir>]   the owner's act: the profile published (when the world names none), the unit registered
                                                 (the owner its controller), the account granted the manifest scope (or renewed) and claimed into the unit,
                                                 the self policy, the operator's completeness scope
  foga accf reconcile [--reason <text>] | assess [--force] --config … [--wallet <dir>] [--dry-run]   the operator's acts: commit the manifest as the cell is now
                                                 (an upgrade transition through the account; the statements that depended on the change stop applying), issue anew
                                                 the statements that no longer stand (through the account, the assessor)
  foga accf policy --assessors <addr>[:axes][,…] [--mixing single-assessor|per-axis|per-requirement] [--conflict undetermined|priority|unanimous]
                    [--states active,degraded] [--no-live-evidence] [--window <req>[+<req>…]:<maxAge>:<minDuration>[,…]] --config … [--wallet <dir>]
                                                 register an evaluation policy (the operator, through the account); --window bounds the observation
                                                 windows of the requirements named (indices in the profile; seconds, 0 for no bound; ERC-8523 0.1.3
                                                 onwards): --window 20:2592000:7776000 asks Class 21's window to have ended within 30 days and lasted 90
  foga flow bootstrap --config <cell.config.json> [--wallet <dir>] [--from <world.json>]   the maintainer's one-time act on a chain (the owner key): register
                                                 FOGA's two paradigms in the family foga and open the default market channel through the cell's account; writes
                                                 the world file's flows block. A world file without the registries gains them first (from the packaged world of
                                                 the chain, or --from), and FOGA's identity verifier is deployed from the bundle when the world lacks it
  foga admission status --config <cell.config.json> [--rpc <url>]   the ERC-8507 admission: the binding (version, whether it is the configuration the cell
                                                 computes now), the two lists and their revisions, the rules, the documents
  foga admission check --demander <addr> --config … [--rpc <url>]   what the guard decides for a demander, as the cell asks before taking its tender
                                                 (outcome, disposition, reason, each list's finding); a view: nothing is sent
  foga admission setup --config … [--wallet <dir>]   the owner's act through the account: the identity criteria (once per world), the scope, the two lists and the
                                                 binding — or the binding amended when admission.unidentified changed; what is in place is not sent again
  foga admission deny --demander <addr> [--until <unix>] [--note <text>] | lift --demander <addr> --config … [--wallet <dir>]   the owner writes the
                                                 cell's deny list through the account: a denied demander is refused from that block, identified or not
  foga geo status [--no-cited] --config … [--rpc <url>]   the ERC-8501 object record: the version declared, whether it says what the cell is now,
                                                 the record, and the observation processes engines opened over it (declared and cited kept apart)
  foga geo declare --config … [--wallet <dir>] [--dry-run]   the operator declares the record through the account, superseding the last; refused
                                                 when the registry holds the record the cell would declare now
  foga inference status | report [--limit <n>] --config … [--rpc <url>]   the ERC-8506 metering: the series (one per model, by its public label), the
                                                 owner's authorizations and their use, the requests by how they ended; the report reconciles the latest settled
                                                 requests against the ledger and costs the window's receipts at the price the cell declared (shown nowhere)
  foga inference issue | authorize [--force] [--provider stub|endpoint] --config … [--wallet <dir>]   the owner's acts through the account: the records
                                                 anchored, the series created and issued to the account, the account its fulfiller, the operator the authorized
                                                 consumer (default: the runner's model; stub is the self-supply drill, endpoint the model foga model configured,
                                                 named in every record by its opaque label)
  foga inference bind --series <id> [--provider stub|endpoint] --config …   bind a series the ledger holds for the account (the account its fulfiller)
                                                 to the cell's model, and find the owner's authorization for it on the ledger; sends nothing
  foga inference revoke [--provider stub|endpoint | --series <id>] --config … [--wallet <dir>]   the owner revokes the operator's authorization under a
                                                 series through the account (--series names any series the cell holds, an earlier model's included): no request
                                                 is held under it until a new one (foga inference authorize); the series stays
  foga inference probe [--provider stub|endpoint] --config … [--wallet <dir>]   one real model request metered end to end (held, called, claimed,
                                                 settled), reconciled against the ledger and costed; endpoint: the model and key foga model configured
  foga economics report [--keep] --config … [--rpc <url>]   the three-layer economics report of the window: known revenue and costs, coverage,
                                                 conclusion (--keep writes documents/completeness/economics.json where the node serves it)
  foga economics replenish --resource gas|inference|hosting [--amount-wei <n>] --config … [--wallet <dir>]   the owner carries out the declared
                                                 replenishment path from the cell's own income (economics.replenishment); refused when nothing is due
  foga confidential status --config … [--rpc <url>]   ERC-8525: the profile the cell declares (test-only: it protects nothing), whether its part
                                                 through the account is open, and what it did as an executor, a re-executor and a holder
  foga confidential profile --config … [--wallet <dir>]   the owner declares the test-only profile (found, or registered through the account)
                                                 and opens the operator's part; no scope is opened
  foga confidential execute --operation <id> | reexecute --operation <id> | attest --disclosure <id> --config … [--wallet <dir>]
                                                 the operator, through the account: carry out an admitted operation named to the account (the test-only
                                                 backend; one it cannot carry out is reported failed), run one again and record the evidence when the bytes
                                                 agree, attest a release as a holder after the ledger says it still stands (a refusal sends nothing)
  foga ledger status --config … [--rpc <url>]   ERC-8548: the cell's stream, its closes, the period the next close waits for, the journal it
                                                 publishes and the latest close as a report cites it
  foga ledger open --config … [--wallet <dir>]   the owner opens the books through the account (a Self stream on the cell's unit, FOGA's policy)
  foga ledger close [--period <n>] --config … [--wallet <dir>] [--dry-run]   the operator closes the first ended period through the account: the
                                                 postings from the cell's records, reconciled to the account's balance, checked against the registry's close hash
  foga ledger review --journal <url|file> --period <n> --config … [--wallet <dir>]   recompute another cell's close from its published journal
                                                 and record the conclusion through the account (a Recomputation review)
  foga recruitment status --config … [--rpc <url>]   ERC-8536: the cell's placements, what each authorizes for FOGA's four actions, the duty
  foga recruitment assent --round <id> --role <name|id> --bid <n> --terms <json|url|file> [--claim <text>] --config … [--wallet <dir>]
                                                 the operator, through the account: the swarm declaration the role asks for, the application under
                                                 the current charter, the assent to the round's terms (checked against the round's commitment)
  foga recruitment withdraw --placement <id> --config … [--wallet <dir>]   withdraw an assent that is not delivered
  foga coev status [--session <id>] --config … [--rpc <url>]   ERC-8537: the sessions the cell takes part in, its roles, its records
  foga coev commit --session <id> --material <file|text> [--placement <id>] | reveal --session <id>   a blind draft: committed under a salt
                                                 (kept private), revealed after the commit deadline and published
  foga coev propose --session <id> --material <file|text> [--derivation revision|recombination|import|seed] [--parents 1,2] [--influences 7]
                                                 [--note <json|file>] [--placement <id>]   a version with its lineage, published as a document of the cell
  foga coev feedback --session <id> --candidate <id> --severity material|minor|suggestion --claim <text> | respond --session <id> --feedback <id>
                                                 --disposition adopted|partial|rejected|deferred --answer <text>   every act asked of the session's placement (D9)
  foga income status --config … [--rpc <url>]   ERC-8458: what the program supports and the cell enabled, whether the world can carry
                                                 statements (and the endpoint the history), statements about the cell and the chains it writes
  foga income read --asset <erc20> [--agent <id>] [--full] [--writers a,b] [--every-writer] --config …   an agent's income in one asset:
                                                 the named writer's chain, light (the writer's claim) or full (rebuilt); no statement is no data
  foga income prove --agent <id> --writer <addr> --index <n> --tx <hash> --log <n> --config …   one payment's membership proof (membership only)
  foga income write --agent <id> --asset <erc20> [--since <block>] --config … [--wallet <dir>] [--dry-run]   the writer role: the cell's next
                                                 statement about another agent, checked as a reader would before it is posted
  foga income name-writer --writer <addr|0x0> --config … [--wallet <dir>]   the owner names the writer readers read first (a preference)
  foga income wallet [--unset] --config … [--wallet <dir>]   the owner sets the agent's wallet to the account (where payments are counted)
  foga entropy status --config … [--rpc <url>]   ERC-8568: the registries, FOGA's measure, the swarms the cell sits in and the series over them,
                                                 the cell's own series, observations, recomputations and comparisons (no reading is a score)
  foga entropy read --series <id> | --observation <id> | --comparison <id> | --recomputation <id> | --measure <id> --config …   one record, decoded
  foga entropy recompute --observation <id> [--manifest <file|json> | --manifest-url <url>] --config …   FOGA's client over the manifest: MATCH or
                                                 DIVERGENT against the registry, nothing recorded
  foga entropy attest --observation <id> [--manifest … | --manifest-url …] --config … [--wallet <dir>] [--dry-run]   the recomputation recorded
  foga entropy observe --swarm <id> --config … [--wallet <dir>] [--dry-run]   the cell's own work in a swarm observed under FOGA's measure (the
                                                 measure registered and the series opened the first time); the manifest served for anyone to recompute
  foga entropy compare --left <id> --right <id> --question <text> [--left-manifest-url …] [--right-manifest-url …] --config … [--wallet <dir>]
  foga environment status --config … [--rpc <url>]   ERC-8584: the environment the node serves, its entry in the world's resolver, the walker
  foga environment resolve [--id <environmentId> | --account <addr>] --config …   resolve an entry and read its descriptor and batch, as a walker would
  foga environment publish --config … [--wallet <dir>] [--dry-run]   create or update the cell's entry (the served descriptor's digest and URL)
  foga environment suspend | resume --config … [--wallet <dir>]   the entry UNAVAILABLE for a while, then ACTIVE again
  foga environment retire --config … [--wallet <dir>]   the owner retires the entry for good
  foga environment transfer --to <account> --config … [--wallet <dir>]   the owner hands the environment to a successor (SUSPENDED until it publishes)
  foga walk once [--id <environmentId>] [--seed <text>] --config … [--wallet <dir>]   one walk now, as on a wake with nothing in it; the record kept
  foga walk records [--limit <n>] [--full] --config …   the wakes and walks the cell recorded (published nowhere)
  foga walk entries --config …   the entries the cell knows (the resolver's announcements and the configured ones)
`;

type Flags = Record<string, string | boolean>;
const str = (flags: Flags, key: string): string | undefined => (typeof flags[key] === "string" ? (flags[key] as string) : undefined);

const RESERVED = new Set(["config", "mode", "json", "json-file", "caller", "level", "rpc", "public", "help", "wallet"]);

function inputFromFlags(flags: Flags): Record<string, unknown> {
  let input: Record<string, unknown> = {};
  const inline = str(flags, "json");
  const file = str(flags, "json-file");
  if (inline) input = JSON.parse(inline);
  if (file) input = { ...input, ...JSON.parse(readFileSync(resolve(file), "utf8")) };
  for (const [k, v] of Object.entries(flags)) {
    if (RESERVED.has(k)) continue;
    if (typeof v === "boolean") input[k] = v;
    else if (/^[\[{]/.test(v)) {
      try {
        input[k] = JSON.parse(v);
      } catch {
        input[k] = v;
      }
    } else input[k] = v;
  }
  return input;
}

function callerFromFlags(flags: Flags): Caller {
  const id = str(flags, "caller");
  const level = str(flags, "level") as Caller["level"] | undefined;
  if (!id && !level) return OPERATOR_CALLER;
  const lvl = level ?? "build";
  if (!["read", "build", "act", "admin"].includes(lvl)) fail(`--level must be read, build, act or admin`);
  return { id: id ?? "caller", entrance: "cli", level: lvl, visibility: lvl === "admin" ? "operator" : id ? "caller" : "public" };
}

/** The wallet `--wallet <dir>` names, or null without the flag. */
function walletFromFlags(flags: Flags): WalletInfo | null {
  const dir = str(flags, "wallet");
  if (!dir) return null;
  const w = loadWallet(resolve(dir));
  if (!w) fail(`${resolve(dir)} holds no wallet (no wallet.json); foga wallet new --dir ${resolve(dir)} makes one`);
  return w;
}

/**
 * The RPC a one-shot command uses: `--rpc`, the configuration's `rpc`, `FOGA_RPC_URL`, else — on a chain the program
 * knows — its first public endpoint, said once on stderr (what `foga join` does; shared and rate-limited, a dedicated one
 * is advised). A local world needs none (Node.open falls back to anvil's address).
 */
async function rpcFor(configPath: string, flagRpc: string | undefined, log: (line: string) => void): Promise<string | undefined> {
  if (flagRpc) return flagRpc;
  try {
    const { loadCellConfig, configPath: cfgPath } = await import("./node/config.js");
    const loaded = loadCellConfig(configPath);
    if (loaded.config.rpc) return loaded.config.rpc;
    if (process.env.FOGA_RPC_URL) return process.env.FOGA_RPC_URL;
    const world = JSON.parse(readFileSync(cfgPath(loaded, loaded.config.world), "utf8")) as { chainId?: number; network?: string };
    if (world.network === "anvil") return undefined;
    const { chainById } = await import("./core/chains.js");
    const chain = world.chainId ? chainById(Number(world.chainId)) : null;
    if (chain && process.env[chain.rpcEnv]) return process.env[chain.rpcEnv];
    if (chain?.rpc[0]) {
      log(`no RPC given; using the public endpoint ${chain.rpc[0]} (shared and rate-limited — a dedicated one is advised: --rpc <url> or ${chain.rpcEnv})`);
      return chain.rpc[0];
    }
  } catch {
    /* Node.open says what is missing */
  }
  return undefined;
}

/** A role's key: from the wallet when --wallet is given, from the environment otherwise. */
function keysFor(role: "operator" | "owner" | "guardian", strict = false, wallet: WalletInfo | null = null): string {
  if (wallet) {
    try {
      return walletKey(wallet, role as WalletRole);
    } catch (e) {
      fail((e as Error).message);
    }
  }
  try {
    return (role === "operator" && strict ? loadOperatorKey() : loadRoleKey(role)).privateKey;
  } catch (e) {
    if (e instanceof KeyIsolationError) fail(e.message);
    throw e;
  }
}

function print(value: unknown, redact: (text: string) => string = (t) => t): void {
  console.log(redact(JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2)));
}

export async function cellCommand(cmd: string | undefined, rest: string[], flags: Flags): Promise<void> {
  const catalog = defaultCatalog();
  if (!cmd || cmd === "help") {
    console.log(CELL_USAGE);
    return;
  }
  if (cmd === "list") {
    const caller = flags.public ? PUBLIC_CALLER : OPERATOR_CALLER;
    const rows = catalog.list(caller).map((c) => ({ name: c.name, action: c.action, visibility: c.visibility, principal: c.principal, modes: c.modes.join("/") || "-", ercs: c.ercs.join(" "), title: c.title }));
    if (flags["as-json"]) return print(rows);
    const w = Math.max(...rows.map((r) => r.name.length));
    console.log(`${"capability".padEnd(w)}  action  visibility  principal  modes               ercs`);
    for (const r of rows) console.log(`${r.name.padEnd(w)}  ${r.action.padEnd(6)}  ${r.visibility.padEnd(10)}  ${r.principal.padEnd(9)}  ${r.modes.padEnd(18)}  ${r.ercs}`);
    console.log(`\n${rows.length} capabilities${flags.public ? " visible to the public" : ""}; foga cell schema <capability> for the input and output schemas`);
    return;
  }
  if (cmd === "schema") {
    const name = rest[0];
    const cap = name ? catalog.get(name) : undefined;
    if (!cap) fail(`unknown capability ${name ?? "(none)"}; foga cell list shows them`);
    return print({ name: cap.name, title: cap.title, description: cap.description, action: cap.action, visibility: cap.visibility, principal: cap.principal, ercs: cap.ercs, input: z.toJSONSchema(cap.input, { target: "draft-2020-12", io: "input" }), output: z.toJSONSchema(cap.output, { target: "draft-2020-12", io: "output" }) });
  }
  if (cmd === "new") {
    const wallet = walletFromFlags(flags);
    const need = (k: string) => str(flags, k) ?? (wallet && wallet.addresses[k] ? wallet.addresses[k] : fail(`--${k} is required (or --wallet <dir> with a ${k} key)`));
    const out = resolve(need("out"));
    if (exists(out)) fail(`${out} exists; choose another --out (a config is never overwritten)`);
    // paths in a config resolve against the config's directory; the defaults point at the repository's skills and
    // fixtures, relative when the config lives inside the repository and absolute when it does not
    const outDir = dirname(out);
    const root = repoRoot();
    const defaultDir = (sub: string) => (outDir.startsWith(root) ? relative(outDir, join(root, sub)) || "." : join(root, sub));
    // --world is a path or an https:// URL of a published address book; a URL is fetched once and kept under ~/.foga/worlds/
    const worldPath = (await resolveWorldSource(need("world"), { log: (line) => console.error(line) })).path;
    const cfg = newCellConfig({ name: need("name"), world: relative(outDir, worldPath), store: relative(outDir, resolve(need("store"))), owner: need("owner"), operator: need("operator"), guardian: need("guardian"), rpc: str(flags, "rpc"), skillsDir: str(flags, "skills") ?? defaultDir("scenarios/skills"), inputDir: str(flags, "input-dir") ?? defaultDir("scenarios/fixtures") });
    saveCellConfig(out, cfg);
    console.log(`cell config written to ${out}; fill presence and policy as you like, then: foga cell init --config ${out}`);
    return;
  }

  const configPath = str(flags, "config") ?? fail("--config <cell.config.json> is required");
  const log = (line: string) => console.error(line);
  const rpc = await rpcFor(configPath, str(flags, "rpc"), log);
  const wallet = walletFromFlags(flags);

  if (cmd === "card") {
    const { cellCard, formatCard } = await import("./node/card.js");
    const { version } = await import("./util/version.js");
    const node = await Node.open({ configPath, rpc, keys: {}, allowUnborn: true, log: () => {} });
    try {
      const card = cellCard(node, { version });
      if (flags["as-json"]) return print(card);
      console.log(formatCard(card));
    } finally {
      node.close();
    }
    return;
  }

  if (cmd === "advise") {
    const { adviseCell, formatAdvice } = await import("./node/advise.js");
    const node = await Node.open({ configPath, rpc, keys: {}, allowUnborn: true, log: () => {} });
    try {
      const advice = adviseCell(node);
      if (flags["as-json"]) return print(advice);
      console.log(formatAdvice(advice, { brief: Boolean(flags.brief), config: configPath }));
    } finally {
      node.close();
    }
    return;
  }

  if (cmd === "init") {
    const owner = keysFor("owner", false, wallet);
    const node = await Node.open({ configPath, rpc, keys: { owner }, allowUnborn: true, log });
    try {
      const capital = str(flags, "capital-wei");
      const result = await cellInit(node, { capitalWei: capital ? BigInt(capital) : undefined, log });
      print(result);
      // Born: say what a cell should do next, once, briefly — the first run stays minimal, the hardening is advice.
      const { adviseCell, formatAdvice } = await import("./node/advise.js");
      const next = formatAdvice(adviseCell(node), { brief: true, config: configPath });
      if (next) console.error(`\n${next}`);
    } finally {
      node.close();
    }
    return;
  }
  if (cmd === "migrate") {
    const owner = keysFor("owner", false, wallet);
    const to = resolve(str(flags, "to") ?? fail("--to <new.config.json> is required"));
    if (exists(to)) fail(`${to} exists; choose another --to`);
    const node = await Node.open({ configPath, rpc, keys: { owner }, log });
    try {
      const capital = str(flags, "capital-wei");
      const result = await cellMigrate(node, { toConfigPath: to, toStorePath: str(flags, "store") ?? to.replace(/\.json$/, "") + ".ops.sqlite", operator: str(flags, "operator"), capitalWei: capital ? BigInt(capital) : undefined, sweep: !flags["no-sweep"], log });
      print(result);
    } finally {
      node.close();
    }
    return;
  }

  if (cmd === "extend") {
    const covenants = (str(flags, "covenants") ?? fail("--covenants 8490|8489|8501|8506|8507|8523|8525|8536|8537|8548|8458 is required (the covenant to extend the cell with)")).split(",").map((c) => c.trim()).filter(Boolean);
    const { extendWorld, EXTENSIONS } = await import("./node/extend.js");
    const { loadCellConfig, configPath: cfgPath } = await import("./node/config.js");
    for (const c of covenants) if (!EXTENSIONS[c]) fail(`unknown covenant ${c}; this build extends with ${Object.keys(EXTENSIONS).join(", ")}`);
    const owner = keysFor("owner", false, wallet);
    const loaded = loadCellConfig(configPath);
    const worldPath = cfgPath(loaded, loaded.config.world);
    const rpcUrl = rpc;
    const results: Record<string, unknown> = {};
    // a one-key cell's owner is its operator: the operator's acts the extension ends with (the first anchor, the market admission)
    // can be made in the same run; a separated cell leaves them to its node's watcher
    const oneKeyCell = loaded.config.identity.owner.toLowerCase() === loaded.config.identity.operator.toLowerCase();
    for (const c of covenants) {
      // 1. the world file: the covenant's contracts, from the packaged world of the chain or the address given
      const ext = await extendWorld({ worldPath, covenant: c, address: str(flags, "registry"), from: str(flags, "from"), rpc: rpcUrl, log });
      log(`extend ${c}: ${ext.contracts.filter((x) => x.outcome === "added").length} contract(s) added to the world file, ${ext.contracts.filter((x) => x.outcome === "present").length} already in it${ext.flows ? `; flows ${ext.flows}` : ""}${ext.missing.length ? `; not in the packaged world yet: ${ext.missing.join(", ")}` : ""}`);
      // 2. the cell: the owner's acts through the account (one keyed job each; a refusal because it is done already is the end state)
      const node = await Node.open({ configPath, rpc: rpcUrl, keys: oneKeyCell ? { owner, operator: owner } : { owner }, log });
      try {
        if (c === "8490") {
          const head = await node.kernel.meditation.headOf(node.body.address);
          let enrollment: unknown;
          if (head.enrolled) {
            enrollment = { alreadyEnrolled: true, stateVersion: head.stateVersion.toString(), root: head.root, policyVersion: head.policyVersion };
            log(`extend ${c}: ${node.body.address} is already enrolled (state version ${head.stateVersion}, policy v${head.policyVersion}); nothing sent`);
          } else {
            const r = await catalog.invoke(node, "meditate_enroll", {}, OPERATOR_CALLER, { mode: "act" });
            if (!r.ok) {
              print(r);
              process.exitCode = 2;
              return;
            }
            enrollment = r.output;
            log(`extend ${c}: enrolled — state version ${(r.output as { stateVersion: string }).stateVersion}, root ${(r.output as { root: string }).root}${(r.output as { scopeOpened: string[] }).scopeOpened.length ? `; scope opened: ${(r.output as { scopeOpened: string[] }).scopeOpened.join(", ")}` : ""} (job ${r.jobId})`);
          }
          // the scope, when the cell was enrolled before this build added the group
          const sc = await catalog.invoke(node, "scope_complete", { groups: ["maintenance"] }, OPERATOR_CALLER, { mode: "act" });
          if (sc.ok) log(`extend ${c}: allow-list completed: ${(sc.output as { added: string[] }).added.join(", ")}`);
          else if (!/allowed already/.test(sc.reason)) log(`extend ${c}: scope: ${sc.reason}`);
          // 3. read back
          const st = await catalog.invoke(node, "meditate_status", {}, OPERATOR_CALLER);
          results[c] = { world: ext, enrollment, status: st.ok ? st.output : st.reason };
        }
        if (c === "8489") {
          const { cellChannelId } = await import("./node/flows.js");
          // the operator's scope (admit, readmit, anchor, recordDisclosure) and, for a one-key cell, the owner's pairs
          const sc = await catalog.invoke(node, "scope_complete", { groups: ["flows"] }, OPERATOR_CALLER, { mode: "act" });
          if (sc.ok) log(`extend ${c}: allow-list completed: ${(sc.output as { added: string[] }).added.join(", ")}`);
          else if (!/allowed already/.test(sc.reason)) log(`extend ${c}: scope: ${sc.reason}`);
          // the channel: opened by the owner unless the cell has one
          let channel: unknown;
          if (cellChannelId(node)) {
            channel = { alreadyOpen: true, channelId: cellChannelId(node) };
            log(`extend ${c}: the cell has its channel ${cellChannelId(node)} already; nothing sent`);
          } else {
            const r = await catalog.invoke(node, "flow_open", {}, OPERATOR_CALLER, { mode: "act" });
            if (!r.ok) {
              print({ ...results, [c]: { world: ext, channel: r } });
              process.exitCode = 2;
              return;
            }
            channel = r.output;
            log(`extend ${c}: channel ${(r.output as { channelId: string }).channelId} opened (${(r.output as { bindingIds: string[] }).bindingIds.length} transport binding(s)); SUBMIT granted to the cell (job ${r.jobId})`);
          }
          // the operator's acts, in the same run when the one key is both: the publication anchored, the market joined
          let anchored: unknown = null;
          let admitted: unknown = null;
          if (oneKeyCell) {
            const a = await catalog.invoke(node, "flow_anchor", {}, OPERATOR_CALLER, { mode: "act" });
            anchored = a.ok ? a.output : { skipped: a.reason };
            log(`extend ${c}: ${a.ok ? `publication anchored (${(a.output as { action: string }).action})` : `anchor: ${a.reason}`}`);
            if (node.config.flows.market.join) {
              const m = await catalog.invoke(node, "flow_admit", {}, OPERATOR_CALLER, { mode: "act" });
              admitted = m.ok ? m.output : { refused: `${m.gate}: ${m.reason}` };
              log(`extend ${c}: ${m.ok ? `market: admitted as ${(m.output as { admitted: { role: string }[] }).admitted.map((x) => x.role).join(", ") || "nothing new"}` : `market admission ${m.gate}: ${m.reason}`}`);
            }
          } else log(`extend ${c}: the roles are separated; the node's watcher anchors the publication and joins the market with the operator's key`);
          const st = await catalog.invoke(node, "flow_status", {}, OPERATOR_CALLER);
          results[c] = { world: ext, channel, anchored, admitted, status: st.ok ? st.output : st.reason };
        }
        if (c === "8523") {
          // 2.0.1: the owner registers the unit (with the profile, the account's grant and claim, the self policy and the completeness scope);
          // a one-key cell assesses itself in the same run, a separated one leaves the first assessment to its node's watcher
          let registration: unknown;
          const r = await catalog.invoke(node, "accf_register", {}, OPERATOR_CALLER, { mode: "act" });
          if (r.ok) {
            registration = r.output;
            const o = r.output as { unitId: string; profileId: string; profileSource: string; steps: string[] };
            log(`extend ${c}: ${o.steps.join(", ")} — unit ${o.unitId}, profile ${o.profileId} (${o.profileSource === "world" ? "the world's" : "the owner's"}) (job ${r.jobId})`);
          } else if (/setup is complete/.test(r.reason)) {
            registration = { complete: r.reason };
            log(`extend ${c}: ${r.reason}; nothing sent`);
          } else {
            print({ ...results, [c]: { world: ext, registration: r } });
            process.exitCode = 2;
            return;
          }
          let reconciled: unknown = null;
          let assessment: unknown = null;
          if (oneKeyCell) {
            // a unit registered with an earlier manifest (one read back from an earlier run) is brought in step first, so
            // the assessment is made on the manifest as the cell is now; a fresh registration is in step and sends nothing
            const rc = await catalog.invoke(node, "accf_reconcile", { reason: "extended in place" }, OPERATOR_CALLER, { mode: "act" });
            if (rc.ok) {
              reconciled = rc.output;
              log(`extend ${c}: manifest committed again (${(rc.output as { changed: string[] }).changed.join(", ")})`);
            } else if (!/in step/.test(rc.reason)) log(`extend ${c}: reconcile ${rc.gate}: ${rc.reason}`);
            const a = await catalog.invoke(node, "accf_assess", {}, OPERATOR_CALLER, { mode: "act" });
            assessment = a.ok ? a.output : { skipped: `${a.gate}: ${a.reason}` };
            log(`extend ${c}: ${a.ok ? `${(a.output as { issued: unknown[] }).issued.length} statement(s) issued` : `assessment ${a.gate}: ${a.reason}`}`);
          } else log(`extend ${c}: the roles are separated; the node's watcher makes the first self-assessment with the operator's key`);
          const st = await catalog.invoke(node, "accf_status", {}, OPERATOR_CALLER);
          results[c] = { world: ext, registration, reconciled, assessment, status: st.ok ? st.output : st.reason };
        }
        if (c === "8507") {
          // 2.0.3: the owner sets the admission up through the account (criteria once per world, scope, the two lists, the binding)
          let setup: unknown;
          const r = await catalog.invoke(node, "admission_setup", {}, OPERATOR_CALLER, { mode: "act" });
          if (r.ok) {
            setup = r.output;
            const o = r.output as { steps: string[]; bindingId: string; unidentified: string };
            log(`extend ${c}: ${o.steps.join(", ")} — binding ${o.bindingId} (unidentified demanders ${o.unidentified === "refuse" ? "refused" : "proceed"}) (job ${r.jobId})`);
          } else if (/admission is in place/.test(r.reason)) {
            setup = { complete: r.reason };
            log(`extend ${c}: ${r.reason}; nothing sent`);
          } else {
            print({ ...results, [c]: { world: ext, setup: r } });
            process.exitCode = 2;
            return;
          }
          const st = await catalog.invoke(node, "admission_status", {}, OPERATOR_CALLER);
          results[c] = { world: ext, setup, status: st.ok ? st.output : st.reason };
        }
        if (c === "8501") {
          // 2.0.3: the operator's discovery scope (the owner opens it), then the first declaration — in the same run for a one-key
          // cell; a separated one leaves it to its node's watcher, which declares with the operator's key
          const sc = await catalog.invoke(node, "scope_complete", { groups: ["discovery"] }, OPERATOR_CALLER, { mode: "act" });
          if (sc.ok) log(`extend ${c}: allow-list completed: ${(sc.output as { added: string[] }).added.join(", ")}`);
          else if (!/allowed already/.test(sc.reason)) log(`extend ${c}: scope: ${sc.reason}`);
          let declared: unknown = null;
          if (oneKeyCell) {
            const d = await catalog.invoke(node, "geo_declare", {}, OPERATOR_CALLER, { mode: "act" });
            declared = d.ok ? d.output : { skipped: `${d.gate}: ${d.reason}` };
            log(`extend ${c}: ${d.ok ? `object record ${(d.output as { declarationId: string }).declarationId} declared` : `declaration ${d.gate}: ${d.reason}`}`);
          } else log(`extend ${c}: the roles are separated; the node's watcher declares the object record with the operator's key`);
          const st = await catalog.invoke(node, "geo_status", { cited: false }, OPERATOR_CALLER);
          results[c] = { world: ext, declared, status: st.ok ? st.output : st.reason };
        }
        if (c === "8506") {
          // 2.0.5: the owner issues, through the account, the series the runner's model is metered under (the deterministic
          // runner gets the self-supply drill), registers the account as its fulfiller of record and authorizes the operator as
          // the consumer: one keyed job; the runner then holds, claims and settles one request per model call
          let issued: unknown;
          const r = await catalog.invoke(node, "inference_series_issue", {}, OPERATOR_CALLER, { mode: "act" });
          if (r.ok) {
            issued = r.output;
            const o = r.output as { model: string; seriesId: string; supply: string; steps: string[]; authorizationId: string | null };
            log(`extend ${c}: ${o.steps.join(", ")} — series ${o.seriesId.slice(0, 16)}… for ${o.model} (${o.supply === "self" ? "the cell's own supply" : "relayed"})${o.authorizationId ? `, the operator authorized (${o.authorizationId.slice(0, 10)}…)` : ""} (job ${r.jobId})`);
          } else if (/is in place/.test(r.reason)) {
            issued = { complete: r.reason };
            log(`extend ${c}: ${r.reason}; nothing sent`);
          } else {
            print({ ...results, [c]: { world: ext, issued: r } });
            process.exitCode = r.gate === "pending" ? 3 : 2;
            return;
          }
          const st = await catalog.invoke(node, "inference_status", {}, OPERATOR_CALLER);
          results[c] = { world: ext, issued, status: st.ok ? st.output : st.reason };
        }
        if (c === "8525") {
          // 2.1.0: the owner declares the test-only profile (found on the registry, or registered through the account) and
          // opens the operator's part (the `confidential` group); no scope is opened — a cell that takes part in no
          // confidential interaction holds none
          let declared: unknown;
          const r = await catalog.invoke(node, "confidential_profile", {}, OPERATOR_CALLER, { mode: "act" });
          if (r.ok) {
            declared = r.output;
            const o = r.output as { profileId: string; registrant: string; steps: string[] };
            log(`extend ${c}: ${o.steps.length ? o.steps.join(", ") : "nothing to send"} — the test-only profile ${o.profileId.slice(0, 16)}… (registrant ${o.registrant}); it protects nothing; no scope opened (job ${r.jobId})`);
          } else if (/is declared/.test(r.reason)) {
            declared = { complete: r.reason };
            log(`extend ${c}: ${r.reason}; nothing sent`);
          } else {
            print({ ...results, [c]: { world: ext, declared: r } });
            process.exitCode = r.gate === "pending" ? 3 : 2;
            return;
          }
          const st = await catalog.invoke(node, "confidential_status", {}, OPERATOR_CALLER);
          results[c] = { world: ext, declared, status: st.ok ? st.output : st.reason };
        }
        if (c === "8548") {
          // 3.0.0: the owner opens the books through the account (the operator's `ledger` pairs first when missing); the
          // operator's node closes each period once it ended
          let opened: unknown;
          const { streamFact } = await import("./node/ledger.js");
          const have = streamFact(node);
          const r = have ? { ok: false as const, gate: "policy", reason: `the cell's stream ${have.streamId} is open already` } : await catalog.invoke(node, "ledger_open", {}, OPERATOR_CALLER, { mode: "act" });
          if (r.ok) {
            opened = r.output;
            const o = r.output as { streamId: string; unitId: string; unitVersion: number; periodSeconds: number; scopeOpened: string[] };
            log(`extend ${c}: stream ${o.streamId} opened by the account on unit ${o.unitId} v${o.unitVersion}, periods of ${o.periodSeconds} s${o.scopeOpened.length ? `; scope opened: ${o.scopeOpened.join(", ")}` : ""} (job ${r.jobId})`);
          } else if (/is open already/.test(r.reason)) {
            opened = { complete: r.reason };
            log(`extend ${c}: ${r.reason}; nothing sent`);
          } else {
            print({ ...results, [c]: { world: ext, opened: r } });
            process.exitCode = r.gate === "pending" ? 3 : 2;
            return;
          }
          const st = await catalog.invoke(node, "ledger_status", {}, OPERATOR_CALLER);
          results[c] = { world: ext, opened, status: st.ok ? st.output : st.reason };
        }
        if (c === "8536" || c === "8537") {
          // 3.0.0: the operator's part, opened by the owner — the assent and its withdrawal and the swarm-side application
          // (8536), the contributions to a session (8537); nothing else is sent: a cell takes part when it is invited
          const group = c === "8536" ? "recruitment-member" : "coevolution";
          const sc = await catalog.invoke(node, "scope_complete", { groups: [group] }, OPERATOR_CALLER, { mode: "act" });
          if (sc.ok) log(`extend ${c}: allow-list completed: ${(sc.output as { added: string[] }).added.join(", ")}`);
          else if (/allowed already/.test(sc.reason)) log(`extend ${c}: the ${group} pairs are allowed already; nothing sent`);
          else {
            print({ ...results, [c]: { world: ext, scope: sc } });
            process.exitCode = sc.gate === "pending" ? 3 : 2;
            return;
          }
          results[c] = { world: ext, scope: sc.ok ? sc.output : { complete: sc.reason } };
        }
        if (c === "8458") {
          // 3.2.0: nothing is sent — the roles are the configuration's (income.reader on, income.writer off by default) and
          // the writer's pair (income-writer) and the owner's naming of a writer are acts of their own; what the world
          // and the agent say is read back
          const st = await catalog.invoke(node, "income_status", {}, OPERATOR_CALLER);
          const out = st.ok ? (st.output as { world: { applicable: boolean; reasons: string[] } }) : null;
          log(`extend ${c}: ${out ? (out.world.applicable ? "the world carries statements; nothing sent (foga income status reads the agent's)" : `the world cannot carry statements yet: ${out.world.reasons.join("; ")}`) : `status: ${(st as { reason: string }).reason}`}`);
          results[c] = { world: ext, status: st.ok ? st.output : (st as { reason: string }).reason };
        }
        if (c === "8568" || c === "8584") {
          // 4.0.0: the operator's part, opened by the owner — the entropy registries (8568: a recomputation attested, the cell's
          // own work observed, a comparison) or the entry resolver (8584: the entry published, kept, suspended, handed on); under
          // 8584 the entry itself is published when the node has a public URL (the watcher keeps it in step afterwards)
          const group = c === "8568" ? "entropy" : "environment";
          const sc = await catalog.invoke(node, "scope_complete", { groups: [group] }, OPERATOR_CALLER, { mode: "act" });
          if (sc.ok) log(`extend ${c}: allow-list completed: ${(sc.output as { added: string[] }).added.join(", ")}`);
          else if (/allowed already/.test(sc.reason)) log(`extend ${c}: the ${group} pairs are allowed already; nothing sent`);
          else {
            print({ ...results, [c]: { world: ext, scope: sc } });
            process.exitCode = sc.gate === "pending" ? 3 : 2;
            return;
          }
          let published: unknown = null;
          if (c === "8584") {
            const pub = await catalog.invoke(node, "environment_publish", {}, OPERATOR_CALLER, { mode: "act" });
            published = pub.ok ? pub.output : { notPublished: `${pub.gate}: ${pub.reason}` };
            log(`extend ${c}: ${pub.ok ? `entry ${(pub.output as { action: string; version: number }).action} (v${(pub.output as { version: number }).version})` : `entry not published: ${pub.reason}`}`);
          }
          const st = await catalog.invoke(node, c === "8568" ? "entropy_status" : "environment_status", {}, OPERATOR_CALLER);
          results[c] = { world: ext, scope: sc.ok ? sc.output : { complete: sc.reason }, ...(c === "8584" ? { published } : {}), status: st.ok ? st.output : (st as { reason: string }).reason };
        }
        if (!["8490", "8489", "8523", "8507", "8501", "8506", "8525", "8536", "8537", "8548", "8458", "8568", "8584"].includes(c)) {
          // 2.0.0: the covenants enter the cell's address book; the acts under each (the backend of ERC-8525) come with that
          // covenant's batch and are not sent here
          log(`extend ${c}: address book extended; this build sends nothing under ${EXTENSIONS[c].title} yet`);
          results[c] = { world: ext };
        }
      } finally {
        node.close();
      }
    }
    print(results);
    return;
  }

  if (cmd === "docs") {
    const sub = rest[0];
    const { buildDocuments, readBack, documentsDir, onChainState, readBuilt, publishSteps } = await import("./node/documents.js");
    const { version } = await import("./util/version.js");
    if (sub === "build") {
      const node = await Node.open({ configPath, rpc, keys: {}, log });
      try {
        const built = await buildDocuments(node, { version, dir: str(flags, "out") });
        console.error(`documents v${built.manifest.version} written to ${built.dir}:`);
        for (const [file, d] of Object.entries(built.manifest.documents)) console.error(`  ${file.padEnd(20)} ${d.standard.padEnd(40)} ${d.contentHash}`);
        const { steps, unchanged } = await publishSteps(node, built);
        console.error(steps.length ? `a publish would commit: ${steps.map((x) => x.label).join("; ")}` : "every commitment on chain matches what was built");
        if (unchanged.length) console.error(`already as built: ${unchanged.join(", ")}`);
        print(built.manifest);
      } finally {
        node.close();
      }
      return;
    }
    if (sub === "status") {
      const node = await Node.open({ configPath, rpc, keys: {}, log });
      try {
        const dir = documentsDir(node);
        const built = readBuilt(dir);
        const rows = built ? await readBack(node, built) : [];
        print({ dir, manifest: built?.manifest ?? null, onChain: await onChainState(node), readBack: rows, pending: built ? (await publishSteps(node, built)).steps.map((x) => x.label) : [] });
        if (rows.some((r) => r.ok === false)) process.exitCode = 2;
      } finally {
        node.close();
      }
      return;
    }
    if (sub === "publish") {
      const node = await Node.open({ configPath, rpc, keys: { operator: keysFor("operator", false, wallet) }, log });
      try {
        const result = await catalog.invoke(node, "docs_publish", {}, OPERATOR_CALLER, { mode: "act" });
        if (!result.ok) {
          print(result);
          process.exitCode = 2;
          return;
        }
        const out = result.output as { dir: string; version: number; committed: string[]; unchanged: string[]; readBack: { commitment: string; ok: boolean | null; detail: string }[]; jobId: string; operations: string[] };
        console.error(`documents v${out.version} in ${out.dir}: ${out.committed.length ? `committed ${out.committed.join(", ")}` : "nothing to commit"}${out.unchanged.length ? `; already as built: ${out.unchanged.join(", ")}` : ""} (job ${out.jobId}, ${out.operations.length} operation(s))`);
        // the read-back from here fetches the URLs too, when the node serves them
        const built = readBuilt(out.dir)!;
        const rows = await readBack(node, built, { fetchUrls: true });
        for (const r of rows) console.error(`  ${r.ok === true ? "ok     " : r.ok === false ? "FAIL   " : "unread "} ${r.commitment.padEnd(26)} ${r.detail}`);
        print({ ...out, readBack: rows });
        if (rows.some((r) => r.ok === false)) {
          console.error("a commitment read back from the chain does not match what was built: the publish is not complete");
          process.exitCode = 2;
        }
      } finally {
        node.close();
      }
      return;
    }
    fail("foga cell docs build | publish | status");
  }

  // a capability, possibly said as "owner <capability>" / "guardian <capability>"
  let name = cmd;
  let explicitRole: "owner" | "guardian" | null = null;
  if (cmd === "owner" || cmd === "guardian") {
    explicitRole = cmd;
    name = rest.shift() ?? fail(`foga cell ${cmd} <capability> …`);
  }
  if (name === "status") name = "cell_status";
  if (name === "adopt") name = "spec_adopt";
  if (name === "spec") name = "spec_status";
  if (name === "skill") name = `skill_${rest.shift() ?? fail("foga cell skill mint|update --skill <name> --config <cell.config.json> [--wallet <dir>]")}`;
  const cap = catalog.get(name);
  if (!cap) fail(`unknown capability ${name}; foga cell list shows them`);
  const mode = (str(flags, "mode") ?? "act") as Mode;
  if (!["simulate", "build", "act"].includes(mode)) fail("--mode must be simulate, build or act");
  const caller = callerFromFlags(flags);
  const keys: NodeKeys = {};
  if (cap.action !== "read" && mode === "act") {
    if (cap.action === "admin") {
      const role = cap.signer ?? explicitRole ?? "owner";
      keys[role] = keysFor(role, false, wallet);
      // a one-key cell's owner is its operator (3.0.0): the follow-ups of an owner's act that are the operator's — the
      // manifest committed again after an adoption, as `foga cell extend` already did — run in the same command
      const id = (await import("./node/config.js")).loadCellConfig(configPath).config.identity;
      if (role === "owner" && id.owner.toLowerCase() === id.operator.toLowerCase()) keys.operator = keys.owner;
    } else keys.operator = keysFor("operator", false, wallet);
  }
  const node = await Node.open({ configPath, rpc, keys, log });
  try {
    const input = inputFromFlags(flags);
    const result = await catalog.invoke(node, name, input, caller, { mode });
    print(result);
    if (!result.ok) process.exitCode = 2;
  } finally {
    node.close();
  }
}

/**
 * `foga meditate <verb> …`: the ERC-8490 capabilities said in the maintenance vocabulary. Each verb is one capability
 * of the catalog with the key its signer needs: run and pulse the operator's, enroll and policy the owner's, demand and
 * floor the guardian's, controller the owner's or the guardian's as the registry's state decides (docs/meditation.md).
 */
export async function meditateCommand(verb: string | undefined, _rest: string[], flags: Flags): Promise<void> {
  const catalog = defaultCatalog();
  const verbs: Record<string, { capability: string; role: "operator" | "owner" | "guardian" | "none" | "either" }> = {
    status: { capability: "meditate_status", role: "none" },
    run: { capability: "meditate_run", role: "operator" },
    pulse: { capability: "meditate_pulse", role: "operator" },
    enroll: { capability: "meditate_enroll", role: "owner" },
    policy: { capability: "meditate_policy", role: "owner" },
    controller: { capability: "meditate_controller", role: "either" },
    demand: { capability: "meditate_demand", role: "guardian" },
    floor: { capability: "meditate_floor", role: "guardian" },
  };
  if (!verb || verb === "help" || !verbs[verb]) {
    if (verb && verb !== "help") console.error(`unknown verb ${verb}`);
    const lines = CELL_USAGE.split("\n");
    const from = lines.findIndex((l) => /foga meditate status/.test(l));
    const to = lines.findIndex((l) => /foga meditate pulse/.test(l));
    console.log(from >= 0 && to >= from ? lines.slice(from, to + 1).join("\n") : CELL_USAGE);
    return;
  }
  const { capability, role } = verbs[verb];
  const configPath = str(flags, "config") ?? fail("--config <cell.config.json> is required");
  const log = (line: string) => console.error(line);
  const rpc = await rpcFor(configPath, str(flags, "rpc"), log);
  const wallet = walletFromFlags(flags);
  const dryRun = Boolean(flags["dry-run"]);
  const mode: Mode = dryRun ? "simulate" : "act";
  // the input: the flags, in the capability's names
  const input: Record<string, unknown> = {};
  const take = (flag: string, field: string, f: (v: string) => unknown = (v) => v) => {
    const v = str(flags, flag);
    if (v !== undefined) input[field] = f(v);
    else if (flags[flag] === true) input[field] = true;
  };
  take("layers", "layers");
  take("trigger", "trigger");
  take("detail", "detail");
  take("job-id", "jobId");
  take("next-planned-at", "nextPlannedAt", Number);
  take("force", "force");
  take("to", "to");
  take("rights", "rights", Number);
  take("due-in-seconds", "dueInSeconds", Number);
  take("withdraw", "withdraw");
  take("required-layers", "requiredLayers", Number);
  take("pulse-interval", "pulseInterval", Number);
  take("max-interval", "maxInterval", (v) => v.split(",").map((x) => Number(x.trim())));
  take("subject", "subject");
  const keys: NodeKeys = {};
  if (mode === "act" && role !== "none") {
    if (role === "either") {
      // the registry's state decides whose act it is; both keys may be at hand, and the plan refuses when the right one is not
      for (const r of ["owner", "guardian"] as const) {
        try {
          keys[r] = keysFor(r, false, wallet);
        } catch {
          /* not here */
        }
      }
      if (!keys.owner && !keys.guardian) fail("meditate controller needs the owner's key (to appoint a controller) or the guardian's (to transfer, shrink or renounce)");
    } else keys[role] = keysFor(role, false, wallet);
  }
  const node = await Node.open({ configPath, rpc, keys, log });
  try {
    const result = await catalog.invoke(node, capability, input, OPERATOR_CALLER, { mode });
    if (verb === "status" && result.ok && !flags["as-json"]) {
      const { formatMaintenanceStatus } = await import("./node/meditation-cycle.js");
      console.log(formatMaintenanceStatus(result.output as Parameters<typeof formatMaintenanceStatus>[0]));
      return;
    }
    print(result);
    if (!result.ok) process.exitCode = result.gate === "pending" ? 3 : 2;
  } finally {
    node.close();
  }
}

/**
 * `foga accf <verb> …`: the ERC-8523 capabilities said in the completeness vocabulary. Each verb is one capability with the
 * key its signer needs: register the owner's; reconcile, assess and policy the operator's; status none (docs/completeness.md).
 */
/**
 * `foga admission <verb> …`: the ERC-8507 capabilities (docs/admission.md). The status and the check are reads; the setup and
 * the deny list are the owner's acts through the account.
 */
export async function admissionCommand(verb: string | undefined, _rest: string[], flags: Flags): Promise<void> {
  const catalog = defaultCatalog();
  const verbs: Record<string, { capability: string; role: "owner" | "none" }> = {
    status: { capability: "admission_status", role: "none" },
    check: { capability: "admission_check", role: "none" },
    setup: { capability: "admission_setup", role: "owner" },
    deny: { capability: "admission_deny", role: "owner" },
    lift: { capability: "admission_lift", role: "owner" },
  };
  if (!verb || verb === "help" || !verbs[verb]) {
    if (verb && verb !== "help") console.error(`unknown verb ${verb}`);
    const lines = CELL_USAGE.split("\n");
    const from = lines.findIndex((l) => /foga admission status/.test(l));
    console.log(from >= 0 ? lines.slice(from, from + 8).join("\n") : CELL_USAGE);
    return;
  }
  const { capability, role } = verbs[verb];
  const configPath = str(flags, "config") ?? fail("--config <cell.config.json> is required");
  const log = (line: string) => console.error(line);
  const rpc = await rpcFor(configPath, str(flags, "rpc"), log);
  const wallet = walletFromFlags(flags);
  const mode: Mode = flags["dry-run"] ? "simulate" : "act";
  const input: Record<string, unknown> = {};
  for (const [flag, field] of [["demander", "demander"], ["note", "note"], ["job-id", "jobId"]] as const) {
    const v = str(flags, flag);
    if (v !== undefined) input[field] = v;
  }
  if (str(flags, "until") !== undefined) input.until = Number(str(flags, "until"));
  const keys: NodeKeys = {};
  if (mode === "act" && role !== "none") keys[role] = keysFor(role, false, wallet);
  const node = await Node.open({ configPath, rpc, keys, log });
  try {
    const result = await catalog.invoke(node, capability, input, OPERATOR_CALLER, { mode });
    print(result);
    if (!result.ok) process.exitCode = result.gate === "pending" ? 3 : 2;
  } finally {
    node.close();
  }
}

/** `foga inference <verb> …`: the ERC-8506 capabilities (docs/inference.md): the reads, the owner's series and authorization, the binding, the probe. */
export async function inferenceCommand(verb: string | undefined, _rest: string[], flags: Flags): Promise<void> {
  const catalog = defaultCatalog();
  const verbs: Record<string, { capability: string; role: "operator" | "owner" | "none" }> = {
    status: { capability: "inference_status", role: "none" },
    report: { capability: "inference_report", role: "none" },
    issue: { capability: "inference_series_issue", role: "owner" },
    authorize: { capability: "inference_authorize", role: "owner" },
    revoke: { capability: "inference_revoke", role: "owner" },
    bind: { capability: "inference_bind", role: "none" },
    probe: { capability: "inference_probe", role: "operator" },
  };
  if (!verb || verb === "help" || !verbs[verb]) {
    if (verb && verb !== "help") console.error(`unknown verb ${verb}`);
    const lines = CELL_USAGE.split("\n");
    const from = lines.findIndex((l) => /foga inference status/.test(l));
    console.log(from >= 0 ? lines.slice(from, from + 15).join("\n") : CELL_USAGE);
    return;
  }
  const { capability, role } = verbs[verb];
  const configPath = str(flags, "config") ?? fail("--config <cell.config.json> is required");
  const log = (line: string) => console.error(line);
  const rpc = await rpcFor(configPath, str(flags, "rpc"), log);
  const wallet = walletFromFlags(flags);
  const mode: Mode = flags["dry-run"] ? "simulate" : "act";
  const input: Record<string, unknown> = {};
  const provider = str(flags, "provider");
  if (provider !== undefined && provider !== "stub" && provider !== "endpoint") fail("--provider is stub (the program's deterministic runner) or endpoint (the model the cell configured with foga model)");
  for (const [flag, field] of [["provider", "provider"], ["model", "model"], ["series", "seriesId"], ["job-id", "jobId"]] as const) {
    const v = str(flags, flag);
    if (v !== undefined) input[field] = v;
  }
  if (str(flags, "limit") !== undefined) input.limit = Number(str(flags, "limit"));
  if (flags.force) input.force = true;
  const keys: NodeKeys = {};
  if (mode === "act" && role !== "none") {
    keys[role] = keysFor(role, false, wallet);
    // a one-key cell's owner is its operator: the manifest committed again after the series (the operator's follow-up) in the same run
    if (role === "owner") {
      const { loadCellConfig } = await import("./node/config.js");
      const id = loadCellConfig(configPath).config.identity;
      if (id.owner.toLowerCase() === id.operator.toLowerCase()) keys.operator = keys.owner;
    }
  }
  const node = await Node.open({ configPath, rpc, keys, log });
  try {
    const result = await catalog.invoke(node, capability, input, OPERATOR_CALLER, { mode });
    print(result);
    if (!result.ok) process.exitCode = result.gate === "pending" ? 3 : 2;
  } finally {
    node.close();
  }
}

/** `foga economics <verb> …`: the economics report (a read; --keep writes its document) and the owner's replenishment by the declared path. */
export async function economicsCommand(verb: string | undefined, _rest: string[], flags: Flags): Promise<void> {
  const catalog = defaultCatalog();
  const verbs: Record<string, { capability: string; role: "owner" | "none" }> = {
    report: { capability: "economics_report", role: "none" },
    replenish: { capability: "economics_replenish", role: "owner" },
  };
  if (!verb || verb === "help" || !verbs[verb]) {
    if (verb && verb !== "help") console.error(`unknown verb ${verb}`);
    const lines = CELL_USAGE.split("\n");
    const from = lines.findIndex((l) => /foga economics report/.test(l));
    console.log(from >= 0 ? lines.slice(from, from + 4).join("\n") : CELL_USAGE);
    return;
  }
  const { capability, role } = verbs[verb];
  const configPath = str(flags, "config") ?? fail("--config <cell.config.json> is required");
  const log = (line: string) => console.error(line);
  const rpc = await rpcFor(configPath, str(flags, "rpc"), log);
  const wallet = walletFromFlags(flags);
  const mode: Mode = flags["dry-run"] ? "simulate" : "act";
  const input: Record<string, unknown> = {};
  for (const [flag, field] of [["resource", "resource"], ["amount-wei", "amountWei"], ["job-id", "jobId"]] as const) {
    const v = str(flags, flag);
    if (v !== undefined) input[field] = v;
  }
  const keys: NodeKeys = {};
  if (mode === "act" && role !== "none") keys[role] = keysFor(role, false, wallet);
  const node = await Node.open({ configPath, rpc, keys, log });
  try {
    if (verb === "report" && flags.keep) {
      const { keepEconomicsReport } = await import("./node/economics.js");
      const { report, uri } = await keepEconomicsReport(node);
      console.error(`economics report kept: ${uri}`);
      print({ ok: true, output: report });
      return;
    }
    const result = await catalog.invoke(node, capability, input, OPERATOR_CALLER, { mode });
    print(result);
    if (!result.ok) process.exitCode = result.gate === "pending" ? 3 : 2;
  } finally {
    node.close();
  }
}

/** `foga confidential <verb> …`: the ERC-8525 capabilities (docs/confidential.md): the status is a read; the profile is the owner's; the rest the operator's. */
export async function confidentialCommand(verb: string | undefined, _rest: string[], flags: Flags): Promise<void> {
  const catalog = defaultCatalog();
  const verbs: Record<string, { capability: string; role: "owner" | "operator" | "none" }> = {
    status: { capability: "confidential_status", role: "none" },
    profile: { capability: "confidential_profile", role: "owner" },
    execute: { capability: "confidential_execute", role: "operator" },
    reexecute: { capability: "confidential_reexecute", role: "operator" },
    attest: { capability: "confidential_attest", role: "operator" },
  };
  if (!verb || verb === "help" || !verbs[verb]) {
    if (verb && verb !== "help") console.error(`unknown verb ${verb}`);
    const lines = CELL_USAGE.split("\n");
    const from = lines.findIndex((l) => /foga confidential status/.test(l));
    console.log(from >= 0 ? lines.slice(from, from + 8).join("\n") : CELL_USAGE);
    return;
  }
  const { capability, role } = verbs[verb];
  const configPath = str(flags, "config") ?? fail("--config <cell.config.json> is required");
  const log = (line: string) => console.error(line);
  const rpc = await rpcFor(configPath, str(flags, "rpc"), log);
  const wallet = walletFromFlags(flags);
  const mode: Mode = flags["dry-run"] ? "simulate" : "act";
  const input: Record<string, unknown> = {};
  for (const [flag, field] of [["operation", "operationId"], ["disclosure", "disclosureId"], ["job-id", "jobId"]] as const) {
    const v = str(flags, flag);
    if (v !== undefined) input[field] = v;
  }
  if ((verb === "execute" || verb === "reexecute") && !input.operationId) fail(`--operation <id> is required for confidential ${verb}`);
  if (verb === "attest" && !input.disclosureId) fail("--disclosure <id> is required for confidential attest");
  const keys: NodeKeys = {};
  if (mode === "act" && role !== "none") keys[role] = keysFor(role, false, wallet);
  const node = await Node.open({ configPath, rpc, keys, log });
  try {
    const result = await catalog.invoke(node, capability, input, OPERATOR_CALLER, { mode });
    print(result);
    if (!result.ok) process.exitCode = result.gate === "pending" ? 3 : 2;
  } finally {
    node.close();
  }
}

/** `foga geo <verb> …`: the ERC-8501 capabilities (docs/geo.md): the status is a read; the declaration is the operator's act through the account. */
export async function geoCommand(verb: string | undefined, _rest: string[], flags: Flags): Promise<void> {
  const catalog = defaultCatalog();
  const verbs: Record<string, { capability: string; role: "operator" | "none" }> = {
    status: { capability: "geo_status", role: "none" },
    declare: { capability: "geo_declare", role: "operator" },
  };
  if (!verb || verb === "help" || !verbs[verb]) {
    if (verb && verb !== "help") console.error(`unknown verb ${verb}`);
    const lines = CELL_USAGE.split("\n");
    const from = lines.findIndex((l) => /foga geo status/.test(l));
    console.log(from >= 0 ? lines.slice(from, from + 4).join("\n") : CELL_USAGE);
    return;
  }
  const { capability, role } = verbs[verb];
  const configPath = str(flags, "config") ?? fail("--config <cell.config.json> is required");
  const log = (line: string) => console.error(line);
  const rpc = await rpcFor(configPath, str(flags, "rpc"), log);
  const wallet = walletFromFlags(flags);
  const mode: Mode = flags["dry-run"] ? "simulate" : "act";
  const input: Record<string, unknown> = {};
  if (flags["no-cited"]) input.cited = false;
  if (str(flags, "job-id") !== undefined) input.jobId = str(flags, "job-id");
  const keys: NodeKeys = {};
  if (mode === "act" && role !== "none") keys[role] = keysFor(role, false, wallet);
  const node = await Node.open({ configPath, rpc, keys, log });
  try {
    const result = await catalog.invoke(node, capability, input, OPERATOR_CALLER, { mode });
    print(result);
    if (!result.ok) process.exitCode = result.gate === "pending" ? 3 : 2;
  } finally {
    node.close();
  }
}

export async function accfCommand(verb: string | undefined, _rest: string[], flags: Flags): Promise<void> {
  const catalog = defaultCatalog();
  const verbs: Record<string, { capability: string; role: "operator" | "owner" | "none" }> = {
    status: { capability: "accf_status", role: "none" },
    register: { capability: "accf_register", role: "owner" },
    reconcile: { capability: "accf_reconcile", role: "operator" },
    assess: { capability: "accf_assess", role: "operator" },
    policy: { capability: "accf_policy", role: "operator" },
  };
  if (!verb || verb === "help" || !verbs[verb]) {
    if (verb && verb !== "help") console.error(`unknown verb ${verb}`);
    const lines = CELL_USAGE.split("\n");
    const from = lines.findIndex((l) => /foga accf status/.test(l));
    const to = lines.findIndex((l) => /foga flow bootstrap/.test(l));
    console.log(from >= 0 && to > from ? lines.slice(from, to).join("\n") : CELL_USAGE);
    return;
  }
  const { capability, role } = verbs[verb];
  const configPath = str(flags, "config") ?? fail("--config <cell.config.json> is required");
  const log = (line: string) => console.error(line);
  const rpc = await rpcFor(configPath, str(flags, "rpc"), log);
  const wallet = walletFromFlags(flags);
  const mode: Mode = flags["dry-run"] ? "simulate" : "act";
  const input: Record<string, unknown> = {};
  const take = (flag: string, field: string, f: (v: string) => unknown = (v) => v) => {
    const v = str(flags, flag);
    if (v !== undefined) input[field] = f(v);
    else if (flags[flag] === true) input[field] = true;
  };
  take("policy", "policy");
  take("unit", "unit");
  take("reason", "reason");
  take("force", "force");
  take("job-id", "jobId");
  take("profile", "profile");
  take("mixing", "mixing");
  take("conflict", "conflictRule");
  take("max-age", "maxAge", Number);
  take("states", "acceptedStates", (v) => v.split(",").map((x) => x.trim()).filter(Boolean));
  take("methods", "methods", (v) => v.split(",").map((x) => x.trim()).filter(Boolean));
  take("note", "note");
  if (flags["no-live-evidence"]) input.liveEvidence = false;
  // --window 20:2592000:7776000,3+4:86400:0 (requirements joined by +, then the maximum age and the minimum duration in seconds, 0 for no bound)
  take("window", "windowLimits", (v) => v.split(",").map((x) => x.trim()).filter(Boolean).map((x) => {
    const [reqs, maxAge, minDuration] = x.split(":");
    return { requirements: reqs.split("+").map((r) => Number(r.trim())), ...(Number(maxAge) ? { maxAge: Number(maxAge) } : {}), ...(Number(minDuration) ? { minDuration: Number(minDuration) } : {}) };
  }));
  // --assessors 0xA:infrastructure+protocol,0xB:economic (axes default to all three)
  take("assessors", "assessors", (v) => v.split(",").map((x) => x.trim()).filter(Boolean).map((x) => {
    const [assessor, axes] = x.split(":");
    return axes ? { assessor, axes: axes.split("+").map((a) => a.trim()) } : { assessor };
  }));
  const keys: NodeKeys = {};
  if (mode === "act" && role !== "none") keys[role] = keysFor(role, false, wallet);
  const node = await Node.open({ configPath, rpc, keys, log });
  try {
    const result = await catalog.invoke(node, capability, input, OPERATOR_CALLER, { mode });
    if (verb === "status" && result.ok && !flags["as-json"]) {
      const { formatCompletenessStatus } = await import("./node/completeness-format.js");
      console.log(formatCompletenessStatus(result.output as Parameters<typeof formatCompletenessStatus>[0]));
      return;
    }
    print(result);
    if (!result.ok) process.exitCode = result.gate === "pending" ? 3 : 2;
  } finally {
    node.close();
  }
}

/**
 * `foga flow <verb> …`: the ERC-8489 capabilities said in the flows vocabulary. Each verb is one capability; the key it
 * needs is loaded for the one command (the owner's for open and bootstrap, the operator's for admit, anchor and disclose,
 * none for status and roles). `--dry-run` runs the capability in simulate mode.
 */
export async function flowCommand(verb: string | undefined, _rest: string[], flags: Flags): Promise<void> {
  const catalog = defaultCatalog();
  const verbs: Record<string, { capability: string; role: "operator" | "owner" | "none" }> = {
    status: { capability: "flow_status", role: "none" },
    roles: { capability: "flow_roles", role: "none" },
    open: { capability: "flow_open", role: "owner" },
    bootstrap: { capability: "flow_bootstrap", role: "owner" },
    admit: { capability: "flow_admit", role: "operator" },
    anchor: { capability: "flow_anchor", role: "operator" },
    disclose: { capability: "flow_disclose", role: "operator" },
  };
  if (!verb || verb === "help" || !verbs[verb]) {
    if (verb && verb !== "help") console.error(`unknown verb ${verb}`);
    const lines = CELL_USAGE.split("\n");
    const from = lines.findIndex((l) => /foga flow status/.test(l));
    const to = lines.findIndex((l) => /foga flow bootstrap/.test(l));
    console.log(from >= 0 && to >= from ? lines.slice(from, to + 1).join("\n") : CELL_USAGE);
    return;
  }
  const { capability, role } = verbs[verb];
  const configPath = str(flags, "config") ?? fail("--config <cell.config.json> is required");
  const log = (line: string) => console.error(line);
  const rpc = await rpcFor(configPath, str(flags, "rpc"), log);
  const wallet = walletFromFlags(flags);
  const dryRun = Boolean(flags["dry-run"]);
  const mode: Mode = dryRun ? "simulate" : "act";
  const input: Record<string, unknown> = {};
  const take = (flag: string, field: string, f: (v: string) => unknown = (v) => v) => {
    const v = str(flags, flag);
    if (v !== undefined) input[field] = f(v);
  };
  take("subject", "subject");
  take("channel", "channelId");
  take("roles", "roles", (v) => v.split(",").map((x) => x.trim()).filter(Boolean));
  take("job-id", "jobId");
  const keys: NodeKeys = {};
  if (mode === "act" && role !== "none") keys[role] = keysFor(role, false, wallet);
  // the maintainer's bootstrap from a cell born before the covenant: its world file gains the registries first (the packaged world
  // of the chain carries the upstream's seven, or --from names a world that does), and on a chain whose packaged world lacks FOGA's
  // identity verifier (the upstream deploys only its own contracts) the owner deploys it from the bundle, as a keyed operation of
  // the cell's store, and the world file gains it too
  if (verb === "bootstrap" && mode === "act") {
    const { AIFP, AIFP_CORE } = await import("./core/aifp.js");
    const { loadCellConfig, configPath: cfgPath } = await import("./node/config.js");
    const { readJson, writeJson } = await import("./util/fs.js");
    const loaded = loadCellConfig(configPath);
    const worldPath = cfgPath(loaded, loaded.config.world);
    let world = readJson<import("./world/types.js").WorldFile>(worldPath);
    if (!AIFP_CORE.every((id) => Boolean(world.contracts[id]))) {
      const { extendWorld } = await import("./node/extend.js");
      const ext = await extendWorld({ worldPath, covenant: "8489", from: str(flags, "from"), rpc, log });
      log(`flow bootstrap: ${ext.contracts.filter((x) => x.outcome === "added").length} ERC-8489 contract(s) added to ${worldPath} (from ${ext.source})${ext.missing.length ? `; not in the packaged world: ${ext.missing.join(", ")}` : ""}`);
      world = readJson<import("./world/types.js").WorldFile>(worldPath);
    }
    if (!world.contracts[AIFP.identityVerifier]) {
      const node = await Node.open({ configPath, rpc, keys, log });
      try {
        const k = node.kernel;
        if (!k.flows.available) fail(`the world has no ERC-8489 registries; foga cell extend --covenants 8489 adds them first`);
        const { address, confirmed } = await k.deploy("flow.bootstrap.verifier", "owner", "foga:FogaIdentityVerifier", [k.identity.address, k.aid.address]);
        world.contracts[AIFP.identityVerifier] = { address, bundleKey: "foga:FogaIdentityVerifier", txHash: confirmed.txHash, block: confirmed.receipt.blockNumber, args: [k.identity.address, k.aid.address], ...(k.world.bundle.lockedAt ? { lock: k.world.bundle.lockedAt } : {}), note: `FOGA's identity predicate verifier (ERC-8489 kind 7) over the world's ERC-8004 and ERC-8434 registries, deployed by the maintainer's owner key (foga flow bootstrap) on ${new Date().toISOString()}` };
        world.steps.push({ id: AIFP.identityVerifier, status: "deployed", txHash: confirmed.txHash, note: "deployed by foga flow bootstrap" });
        writeJson(worldPath, world);
        log(`flow bootstrap: ${AIFP.identityVerifier} deployed at ${address} (${confirmed.txHash}); added to ${worldPath}`);
      } finally {
        node.close();
      }
    }
  }
  const node = await Node.open({ configPath, rpc, keys, log });
  try {
    const result = await catalog.invoke(node, capability, input, OPERATOR_CALLER, { mode });
    if (verb === "status" && result.ok && !flags["as-json"]) {
      const { formatFlowStatus } = await import("./node/flows-format.js");
      console.log(formatFlowStatus(result.output as Parameters<typeof formatFlowStatus>[0]));
      return;
    }
    print(result);
    if (!result.ok) process.exitCode = result.gate === "pending" ? 3 : 2;
  } finally {
    node.close();
  }
}

/** The node's own key situation: the operator key alone (acting), or none at all (reads and builds); anything else is refused. */
function nodeKeys(): { operator?: string } {
  const forbidden = forbiddenVariables(process.env);
  if (forbidden.length) fail(`the node's environment holds ${forbidden.join(", ")}: a node runs with its operator key alone (FOGA_OPERATOR_KEY or FOGA_OPERATOR_KEY_FILE), or with no key for reads and builds`);
  try {
    return { operator: loadOperatorKey().privateKey };
  } catch (e) {
    if (e instanceof KeyIsolationError && /no operator key/.test(e.message)) return {};
    if (e instanceof KeyIsolationError) fail(e.message);
    throw e;
  }
}

/** Who a local stdio client is: the operator when the key is here, otherwise the machine's user — operator data, build level. */
function localCaller(hasKey: boolean): Caller {
  return hasKey ? { ...OPERATOR_CALLER, entrance: "mcp" } : { id: "local", entrance: "mcp", level: "build", visibility: "operator" };
}

export async function nodeCommand(cmd: string | undefined, rest: string[], flags: Flags): Promise<void> {
  if (!cmd || cmd === "help") {
    console.log(CELL_USAGE);
    return;
  }
  const configPath = str(flags, "config") ?? fail("--config <cell.config.json> is required");
  const log = (line: string) => console.error(line);
  const rpcGiven = await rpcFor(configPath, str(flags, "rpc"), log);
  if (rpcGiven) flags.rpc = rpcGiven;
  // --wallet <dir>: the operator key file of the wallet, as FOGA_OPERATOR_KEY_FILE would name it; never beside another key source
  const wallet = walletFromFlags(flags);
  if (wallet) {
    if (process.env.FOGA_OPERATOR_KEY || process.env.FOGA_OPERATOR_KEY_FILE) fail("--wallet and FOGA_OPERATOR_KEY[_FILE] are both set; a node takes its operator key from one place");
    if (!wallet.files.operator) fail(`wallet ${wallet.dir} has no operator key`);
    process.env.FOGA_OPERATOR_KEY_FILE = wallet.files.operator;
  }

  if (cmd === "preflight") {
    const { preflight, printPreflight } = await import("./node/preflight.js");
    const { writeJson } = await import("./util/fs.js");
    const node = await Node.open({ configPath, rpc: str(flags, "rpc"), keys: {}, log });
    try {
      const report = await preflight(node, { executors: !flags["no-executors"], network: !flags["no-network"] });
      printPreflight(report, (line) => console.log(line));
      if (str(flags, "out")) writeJson(resolve(str(flags, "out")!), report);
      if (flags.strict && report.summary.Fail > 0) process.exitCode = 5;
    } finally {
      node.close();
    }
    return;
  }

  if (cmd === "key") {
    if (rest[0] !== "new") fail("foga node key new --config <cfg> --id <id> [--level act] [--visibility caller]");
    const id = str(flags, "id") ?? fail("--id <id> is required");
    const { loadCellConfig } = await import("./node/config.js");
    const loaded = loadCellConfig(configPath);
    if (loaded.config.access.keys.some((k) => k.id === id)) fail(`a key with id ${id} exists; choose another id (or remove the old entry from the config first)`);
    const level = (str(flags, "level") ?? "act") as "read" | "build" | "act";
    const visibility = (str(flags, "visibility") ?? "caller") as "public" | "caller" | "operator";
    if (!["read", "build", "act"].includes(level)) fail("--level must be read, build or act");
    if (!["public", "caller", "operator"].includes(visibility)) fail("--visibility must be public, caller or operator");
    const { newApiKey } = await import("./http/server.js");
    const made = newApiKey(id);
    loaded.config.access.keys.push({ id, sha256: made.sha256, level, visibility, note: str(flags, "note") });
    saveCellConfig(loaded.path, loaded.config);
    console.error(`key ${id} (${level}, ${visibility}) recorded in ${loaded.path} as its hash; the key itself is printed once below and never again:`);
    console.log(made.key);
    return;
  }

  if (cmd === "mcp") {
    const keys = nodeKeys();
    const node = await Node.open({ configPath, rpc: str(flags, "rpc"), keys, log });
    const catalog = defaultCatalog();
    const caller = localCaller(Boolean(keys.operator));
    const { buildMcpServer } = await import("./mcp/server.js");
    const { serveStdio } = await import("@modelcontextprotocol/server/stdio");
    const { version } = await import("./util/version.js");
    log(`foga ${version}: MCP over stdio for cell ${node.config.name}${node.cell ? ` (${node.cell.address})` : ""}; caller ${caller.id} at level ${caller.level}`);
    const handle = await serveStdio(() => buildMcpServer({ node, catalog, caller, version }), { onerror: (e) => log(`mcp: ${node.redact(e.message)}`) });
    const stop = () => {
      handle.close().finally(() => {
        node.close();
        process.exit(0);
      });
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
    process.stdin.on("end", stop);
    return;
  }

  if (cmd === "serve") {
    const keys = nodeKeys();
    const node = await Node.open({ configPath, rpc: str(flags, "rpc"), keys, log });
    const catalog = defaultCatalog();
    const { createHttpServer, startWatchLoop } = await import("./http/server.js");
    const { version } = await import("./util/version.js");
    const listen = str(flags, "listen") ?? node.config.runtime.http.listen;
    const running = await createHttpServer({ node, catalog, version, log }).listen(listen);
    const { documentsDir, readBuilt } = await import("./node/documents.js");
    const built = readBuilt(documentsDir(node));
    const signers = node.config.access.signers;
    log(`foga ${version}: serving cell ${node.config.name}${node.cell ? ` (${node.cell.address})` : ""} at ${running.url} — /mcp, /api/<capability>, /a2a, /.well-known/agent-card.json, /documents/*, /healthz; ${keys.operator ? "acting with the operator key" : "no operator key: reads and builds only"}; ${node.config.access.keys.length} API key(s) configured; signatures: ${signers.default} by default, ${signers.allow.length} allowed${signers.standing ? `, standing level ${signers.standing.minLevel}+ granted ${signers.standing.level}` : ""}; documents ${built ? `v${built.manifest.version}` : "not built (foga cell docs build)"}`);
    {
      // One line of advice at start-up (the full list is `foga cell advise`); nothing here is a condition of serving.
      const { adviseCell } = await import("./node/advise.js");
      const recommended = adviseCell(node).filter((a) => a.level === "recommended");
      if (recommended.length) log(`advice: ${recommended.map((a) => a.id).join(", ")} — foga cell advise --config ${configPath} explains; nothing required`);
    }
    const stopWatch = !flags["no-watch"] && keys.operator && node.cell ? startWatchLoop(new Watchers(node, catalog), node.config.runtime.pollSeconds * 1000, (line) => log(node.redact(line))) : () => {};
    const stop = () => {
      stopWatch();
      running.close().finally(() => {
        node.close();
        process.exit(0);
      });
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
    return;
  }

  if (cmd === "run") {
    const keys = nodeKeys();
    if (!keys.operator) fail("foga node run acts for the cell and needs its operator key (FOGA_OPERATOR_KEY or FOGA_OPERATOR_KEY_FILE); without a key, foga node serve offers reads and builds");
    const node = await Node.open({ configPath, rpc: str(flags, "rpc"), keys, log });
    const catalog = defaultCatalog();
    const { Runner } = await import("./node/runner.js");
    const { modelAdapterFor } = await import("./node/model/adapters.js");
    const { modelIdentity } = await import("./node/model/identity.js");
    const { version } = await import("./util/version.js");
    const providerName = str(flags, "model") ?? node.config.runtime.model.provider;
    if (providerName !== "stub" && providerName !== "endpoint") fail("--model must be stub (the program's deterministic runner) or endpoint (the model this cell configured with foga model)");
    let adapter;
    try {
      // the endpoint, the model and its key are the cell's own (foga model); nothing here names them
      adapter = modelAdapterFor(node.loaded, { provider: providerName });
    } catch (e) {
      node.close();
      fail((e as Error).message);
    }
    const shown = providerName === "stub" ? `stub/${adapter.model}` : `endpoint/${modelIdentity(node).model}`;
    const runner = new Runner(node, catalog, adapter, { transcriptsDir: str(flags, "transcripts"), log: node.log });
    const watchers = new Watchers(node, catalog);
    let running: { url: string; close(): Promise<void> } | null = null;
    if (!flags["no-http"]) {
      const { createHttpServer } = await import("./http/server.js");
      running = await createHttpServer({ node, catalog, version, log }).listen(str(flags, "listen") ?? node.config.runtime.http.listen);
    }
    log(`foga ${version}: running cell ${node.config.name} (${node.body.address}) with model ${shown}${running ? ` at ${running.url}` : ", no HTTP"}; ${node.config.runtime.model.dailyCalls} model calls a day, ${node.config.runtime.model.maxActsPerTick} act(s) and ${node.config.runtime.model.maxToolCallsPerTick} tool call(s) a tick`);
    const interval = Number(str(flags, "interval") ?? node.config.runtime.pollSeconds) * 1000;
    const ticks = flags.once ? 1 : str(flags, "ticks") ? Number(str(flags, "ticks")) : Infinity;
    let stop = false;
    const shutdown = () => {
      stop = true;
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
    let done = 0;
    try {
      while (!stop && done < ticks) {
        try {
          const w = await watchers.tick();
          node.log(formatTick(w));
        } catch (e) {
          node.log(`watch: ${(e as Error).message}`);
        }
        try {
          const r = await runner.tick();
          if (r.skipped) node.log(`runner: ${r.skipped}`);
        } catch (e) {
          node.log(`runner: ${(e as Error).message}`);
        }
        done++;
        if (stop || done >= ticks) break;
        await new Promise((r) => setTimeout(r, interval));
      }
    } finally {
      if (running) await running.close();
      node.close();
    }
    return;
  }

  if (cmd !== "tick" && cmd !== "watch") fail(`unknown node command ${cmd}; tick, watch, mcp, serve, run, preflight or key`);
  // a node environment: the operator key alone, nothing that derives another role
  const operator = keysFor("operator", true);
  const node = await Node.open({ configPath, rpc: str(flags, "rpc"), keys: { operator }, log });
  const watchers = new Watchers(node, defaultCatalog());
  try {
    if (cmd === "tick") {
      print(await watchers.tick(), (t) => node.redact(t));
      return;
    }
    const interval = Number(str(flags, "interval") ?? node.config.runtime.pollSeconds) * 1000;
    let stop = false;
    process.on("SIGINT", () => (stop = true));
    process.on("SIGTERM", () => (stop = true));
    console.error(`watching cell ${node.config.name} (${node.body.address}) every ${interval / 1000} s; Ctrl-C to stop`);
    while (!stop) {
      try {
        const r = await watchers.tick();
        console.error(node.redact(formatTick(r)));
      } catch (e) {
        console.error(`tick failed: ${node.redact((e as Error).message)}`);
      }
      await new Promise((r) => setTimeout(r, interval));
    }
  } finally {
    node.close();
  }
}

/** `foga ledger <verb> …`: the ERC-8548 capabilities (docs/ledger.md): the status is a read; opening is the owner's act; closing and reviewing the operator's. */
export async function ledgerCommand(verb: string | undefined, _rest: string[], flags: Flags): Promise<void> {
  const catalog = defaultCatalog();
  const verbs: Record<string, { capability: string; role: "owner" | "operator" | "none" }> = {
    status: { capability: "ledger_status", role: "none" },
    open: { capability: "ledger_open", role: "owner" },
    close: { capability: "ledger_close", role: "operator" },
    review: { capability: "ledger_review", role: "operator" },
  };
  if (!verb || verb === "help" || !verbs[verb]) {
    if (verb && verb !== "help") console.error(`unknown verb ${verb}`);
    const lines = CELL_USAGE.split("\n");
    const from = lines.findIndex((l) => /foga ledger status/.test(l));
    console.log(from >= 0 ? lines.slice(from, from + 8).join("\n") : CELL_USAGE);
    return;
  }
  const { capability, role } = verbs[verb];
  const configPath = str(flags, "config") ?? fail("--config <cell.config.json> is required");
  const log = (line: string) => console.error(line);
  const rpc = await rpcFor(configPath, str(flags, "rpc"), log);
  const wallet = walletFromFlags(flags);
  const mode: Mode = flags["dry-run"] ? "simulate" : "act";
  const input: Record<string, unknown> = {};
  for (const [flag, field] of [["period", "period"], ["journal", "journal"], ["job-id", "jobId"]] as const) {
    const v = str(flags, flag);
    if (v !== undefined) input[field] = v;
  }
  if (verb === "review" && (!input.journal || !input.period)) fail("--journal <url|file> and --period <n> are required for ledger review");
  const keys: NodeKeys = {};
  if (mode === "act" && role !== "none") keys[role] = keysFor(role, false, wallet);
  const node = await Node.open({ configPath, rpc, keys, log });
  try {
    const result = await catalog.invoke(node, capability, input, OPERATOR_CALLER, { mode });
    print(result);
    if (!result.ok) process.exitCode = result.gate === "pending" ? 3 : 2;
  } finally {
    node.close();
  }
}

/** One command group over capabilities: the verbs, the role whose key each needs, and the flags each takes (flag → input field). */
async function capabilityGroup(group: string, verbs: Record<string, { capability: string; role: "owner" | "operator" | "none" }>, fields: [string, string][], verb: string | undefined, flags: Flags, required: Record<string, string[]> = {}): Promise<void> {
  const catalog = defaultCatalog();
  if (!verb || verb === "help" || !verbs[verb]) {
    if (verb && verb !== "help") console.error(`unknown verb ${verb}`);
    const lines = CELL_USAGE.split("\n");
    const from = lines.findIndex((l) => new RegExp(`foga ${group} (status|once)`).test(l));
    console.log(from >= 0 ? lines.slice(from, from + 12).join("\n") : CELL_USAGE);
    return;
  }
  const { capability, role } = verbs[verb];
  const configPath = str(flags, "config") ?? fail("--config <cell.config.json> is required");
  const log = (line: string) => console.error(line);
  const rpc = await rpcFor(configPath, str(flags, "rpc"), log);
  const wallet = walletFromFlags(flags);
  const mode: Mode = flags["dry-run"] ? "simulate" : "act";
  const input: Record<string, unknown> = {};
  for (const [flag, field] of fields) {
    const v = str(flags, flag);
    if (v !== undefined) input[field] = v;
  }
  for (const f of required[verb] ?? []) if (input[f] === undefined) fail(`--${fields.find(([, x]) => x === f)?.[0] ?? f} is required for ${group} ${verb}`);
  const keys: NodeKeys = {};
  if (mode === "act" && role !== "none") keys[role] = keysFor(role, false, wallet);
  const node = await Node.open({ configPath, rpc, keys, log });
  try {
    const result = await catalog.invoke(node, capability, input, OPERATOR_CALLER, { mode });
    print(result);
    if (!result.ok) process.exitCode = result.gate === "pending" ? 3 : 2;
  } finally {
    node.close();
  }
}

/** `foga income <verb> …`: ERC-8458, the reader's, the writer's and the agent's owner's parts (docs/income.md). */
export async function incomeCommand(verb: string | undefined, _rest: string[], flags: Flags): Promise<void> {
  // boolean flags and lists as the capabilities take them
  const f: Flags = { ...flags };
  if (flags.full === true) f.full = "true";
  if (flags["every-writer"] === true) f["every-writer"] = "true";
  if (flags.unset === true) f.unset = "true";
  const verbs: Record<string, { capability: string; role: "owner" | "operator" | "none" }> = {
    status: { capability: "income_status", role: "none" },
    read: { capability: "income_read", role: "none" },
    prove: { capability: "income_prove", role: "none" },
    write: { capability: "income_write", role: "operator" },
    "name-writer": { capability: "income_name_writer", role: "owner" },
    wallet: { capability: "income_wallet", role: "owner" },
  };
  if (verb === "read" && typeof flags.writers === "string") {
    const catalog = defaultCatalog();
    const configPath = str(flags, "config") ?? fail("--config <cell.config.json> is required");
    const log = (line: string) => console.error(line);
    const rpc = await rpcFor(configPath, str(flags, "rpc"), log);
    const node = await Node.open({ configPath, rpc, keys: {}, log });
    try {
      const input: Record<string, unknown> = { asset: str(flags, "asset") ?? fail("--asset <erc20> is required for income read"), writers: (flags.writers as string).split(",").map((x) => x.trim()).filter(Boolean) };
      if (str(flags, "agent")) input.agentId = str(flags, "agent");
      if (f.full) input.full = f.full;
      if (f["every-writer"]) input.everyWriter = f["every-writer"];
      const result = await catalog.invoke(node, "income_read", input, OPERATOR_CALLER, { mode: "act" });
      print(result);
      if (!result.ok) process.exitCode = 2;
    } finally {
      node.close();
    }
    return;
  }
  await capabilityGroup(
    "income",
    verbs,
    [["agent", "agentId"], ["asset", "asset"], ["full", "full"], ["every-writer", "everyWriter"], ["writer", "writer"], ["index", "feedbackIndex"], ["tx", "tx"], ["log", "log"], ["since", "since"], ["unset", "unset"], ["job-id", "jobId"]],
    verb,
    f,
    { read: ["asset"], prove: ["agentId", "writer", "feedbackIndex", "tx", "log"], write: ["agentId", "asset"], "name-writer": ["writer"] },
  );
}

/** `foga entropy <verb> …`: ERC-8568 (docs/entropy.md): reads for anyone, the acts the operator's through the account. */
export async function entropyCommand(verb: string | undefined, _rest: string[], flags: Flags): Promise<void> {
  const f: Flags = { ...flags };
  for (const key of ["manifest", "left-manifest", "right-manifest"]) {
    const v = str(flags, key);
    if (v !== undefined) f[key] = existsSync(v) ? readFileSync(v, "utf8") : v;
  }
  const verbs: Record<string, { capability: string; role: "owner" | "operator" | "none" }> = {
    status: { capability: "entropy_status", role: "none" },
    read: { capability: "entropy_read", role: "none" },
    recompute: { capability: "entropy_recompute", role: "none" },
    attest: { capability: "entropy_attest", role: "operator" },
    observe: { capability: "entropy_observe", role: "operator" },
    compare: { capability: "entropy_compare", role: "operator" },
  };
  if (verb && ["recompute", "attest", "compare"].includes(verb)) {
    // inline manifests are JSON documents, not strings: parsed here, the rest through the common path
    const catalog = defaultCatalog();
    const configPath = str(flags, "config") ?? fail("--config <cell.config.json> is required");
    const log = (line: string) => console.error(line);
    const rpc = await rpcFor(configPath, str(flags, "rpc"), log);
    const wallet = walletFromFlags(flags);
    const mode: Mode = flags["dry-run"] ? "simulate" : "act";
    const input: Record<string, unknown> = {};
    const parse = (text: string | undefined) => (text === undefined ? undefined : (JSON.parse(text) as Record<string, unknown>));
    if (verb === "compare") {
      input.left = str(flags, "left") ?? fail("--left <observationId> is required");
      input.right = str(flags, "right") ?? fail("--right <observationId> is required");
      input.question = str(flags, "question") ?? fail("--question <text> is required");
      if (str(f, "left-manifest")) input.leftManifest = parse(str(f, "left-manifest"));
      if (str(f, "right-manifest")) input.rightManifest = parse(str(f, "right-manifest"));
      if (str(flags, "left-manifest-url")) input.leftManifestUrl = str(flags, "left-manifest-url");
      if (str(flags, "right-manifest-url")) input.rightManifestUrl = str(flags, "right-manifest-url");
    } else {
      input.observationId = str(flags, "observation") ?? fail("--observation <id> is required");
      if (str(f, "manifest")) input.manifest = parse(str(f, "manifest"));
      if (str(flags, "manifest-url")) input.manifestUrl = str(flags, "manifest-url");
    }
    if (str(flags, "job-id")) input.jobId = str(flags, "job-id");
    const keys: NodeKeys = {};
    if (mode === "act" && verbs[verb].role !== "none") keys[verbs[verb].role as "operator"] = keysFor(verbs[verb].role as "operator", false, wallet);
    const node = await Node.open({ configPath, rpc, keys, log });
    try {
      const result = await catalog.invoke(node, verbs[verb].capability, input, OPERATOR_CALLER, { mode });
      print(result);
      if (!result.ok) process.exitCode = result.gate === "pending" ? 3 : 2;
    } finally {
      node.close();
    }
    return;
  }
  await capabilityGroup("entropy", verbs, [["series", "seriesId"], ["observation", "observationId"], ["comparison", "comparisonId"], ["recomputation", "recomputationId"], ["measure", "measureId"], ["swarm", "swarmId"], ["job-id", "jobId"]], verb, f, { observe: ["swarmId"] });
}

/** `foga environment <verb> …`: ERC-8584, the cell as an environment (docs/walk.md). */
export async function environmentCommand(verb: string | undefined, _rest: string[], flags: Flags): Promise<void> {
  const verbs: Record<string, { capability: string; role: "owner" | "operator" | "none" }> = {
    status: { capability: "environment_status", role: "none" },
    resolve: { capability: "environment_resolve", role: "none" },
    publish: { capability: "environment_publish", role: "operator" },
    suspend: { capability: "environment_suspend", role: "operator" },
    resume: { capability: "environment_resume", role: "operator" },
    retire: { capability: "environment_retire", role: "owner" },
    transfer: { capability: "environment_transfer", role: "owner" },
  };
  await capabilityGroup("environment", verbs, [["id", "environmentId"], ["account", "account"], ["to", "to"], ["job-id", "jobId"]], verb, flags, { transfer: ["to"] });
}

/** `foga walk <verb> …`: ERC-8584, the cell as a walker (docs/walk.md). */
export async function walkCommand(verb: string | undefined, _rest: string[], flags: Flags): Promise<void> {
  const f: Flags = { ...flags };
  if (flags.full === true) f.full = "true";
  const verbs: Record<string, { capability: string; role: "owner" | "operator" | "none" }> = {
    once: { capability: "walk_once", role: "operator" },
    records: { capability: "walk_records", role: "none" },
    entries: { capability: "walk_entries", role: "none" },
  };
  await capabilityGroup("walk", verbs, [["id", "environmentId"], ["seed", "seed"], ["limit", "limit"], ["full", "full"], ["job-id", "jobId"]], verb, f);
}

/** `foga recruitment <verb> …`: ERC-8536, the member's side (docs/recruitment.md). */
export async function recruitmentCommand(verb: string | undefined, _rest: string[], flags: Flags): Promise<void> {
  await capabilityGroup(
    "recruitment",
    { status: { capability: "str_status", role: "none" }, assent: { capability: "str_assent", role: "operator" }, withdraw: { capability: "str_withdraw", role: "operator" } },
    [["round", "round"], ["role", "role"], ["bid", "bid"], ["terms", "terms"], ["claim", "claim"], ["revocable", "revocable"], ["placement", "placement"], ["job-id", "jobId"]],
    verb,
    flags,
    { assent: ["round", "role", "bid", "terms"], withdraw: ["placement"] },
  );
}

/** `foga coev <verb> …`: ERC-8537, a participant's side (docs/coevolution.md). */
export async function coevCommand(verb: string | undefined, _rest: string[], flags: Flags): Promise<void> {
  await capabilityGroup(
    "coev",
    { status: { capability: "coev_status", role: "none" }, commit: { capability: "coev_commit", role: "operator" }, reveal: { capability: "coev_reveal", role: "operator" }, propose: { capability: "coev_propose", role: "operator" }, feedback: { capability: "coev_feedback", role: "operator" }, respond: { capability: "coev_respond", role: "operator" } },
    [["session", "session"], ["material", "material"], ["title", "title"], ["media-type", "mediaType"], ["derivation", "derivation"], ["parents", "parents"], ["influences", "influences"], ["note", "note"], ["candidate", "candidate"], ["severity", "severity"], ["claim", "claim"], ["locus", "locus"], ["resolution", "resolution"], ["feedback", "feedback"], ["disposition", "disposition"], ["answer", "answer"], ["placement", "placement"], ["job-id", "jobId"]],
    verb,
    flags,
    { commit: ["session", "material"], reveal: ["session"], propose: ["session", "material"], feedback: ["session", "candidate", "severity", "claim"], respond: ["session", "feedback", "disposition", "answer"] },
  );
}
