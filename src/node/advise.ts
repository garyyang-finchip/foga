import { getAddress } from "ethers";
import type { Node } from "./node.js";
import { newCellConfig } from "./config.js";
import { FOGA_CELL_SPEC_VERSION } from "../core/asf.js";

/** Whether the node keeps what an extension with a covenant of 2.0 left (offline: the store's facts and the configuration). */
type Extension = "8523" | "8507" | "8501" | "8506" | "8525" | "8536" | "8537" | "8548" | "8458" | "8568" | "8584";
/** The covenants beyond the twelve a cell takes in place (foga cell extend), in the order an extension takes them. */
const EXTENSION_ORDER: Extension[] = ["8523", "8507", "8501", "8506", "8525", "8548", "8536", "8537", "8458", "8568", "8584"];

function extended(node: Node, covenant: Extension): boolean {
  const fact = (k: string) => node.store.getFact(k) !== undefined && node.store.getFact(k) !== null;
  const groups = node.store.getFact<{ groups?: string[] }>("extend.scope")?.groups ?? [];
  if (covenant === "8523") return fact("accf.unit");
  if (covenant === "8507") return fact("aaf.admission");
  if (covenant === "8501") return fact("geo.object");
  if (covenant === "8506") return (node.store.getFact<unknown[]>("aito.series") ?? []).length > 0;
  if (covenant === "8548") return fact("ledger.stream");
  if (covenant === "8536") return groups.includes("recruitment-member");
  if (covenant === "8537") return groups.includes("coevolution");
  // ERC-8458 asks nothing of the cell to take it: the world's Reputation Registry in its world file is the whole extension
  if (covenant === "8458") return true;
  // 4.0.0: the entropy registries and the entry resolver ask the operator's pairs of the owner (and 8584 the entry, once the node has a public URL)
  if (covenant === "8568") return groups.includes("entropy");
  if (covenant === "8584") return groups.includes("environment");
  return fact("fheif.profile");
}

/**
 * Advice for a cell that already runs (design memo, section 10, the progressive-hardening refinement). The first run
 * is kept to what it takes to be a cell and nothing more — one key, the defaults, no public face — so that becoming a
 * cell is never a project. What a cell should do *next* is this module's business, and it is advice: state-aware
 * (only what applies to this cell is said), never required, never a gate. Nothing here reads the chain or holds a
 * key; it looks at the configuration and the world's network, so it answers in milliseconds and offline.
 */
export interface Advice {
  id: string;
  /** `recommended` is what a cell that will hold value or run unattended should do; `optional` is good to know. */
  level: "recommended" | "optional";
  title: string;
  why: string;
  how: string;
}

const FREE_PUBLIC_RPC = /publicnode\.com|rpc\.sepolia\.org|1rpc\.io|drpc\.org|ankr\.com\/eth_sepolia|public\.blastapi\.io|gateway\.tenderly\.co|rpc\.ankr\.com\/eth/i;

const same = (a: string, b: string) => getAddress(a) === getAddress(b);

/** The advice that applies to this cell, recommended first, in the order a reader should act on it. */
export function adviseCell(node: Node): Advice[] {
  const cfg = node.config;
  const local = node.world.network === "anvil";
  const chain = local ? "a local chain" : "a public chain";
  const out: Advice[] = [];
  const id = cfg.identity;
  const oneKey = same(id.owner, id.operator) && same(id.owner, id.guardian);

  if (oneKey) {
    out.push({
      id: "separate-roles",
      level: "recommended",
      title: "One key fills owner, operator and guardian; separate them before this cell holds value or runs unattended.",
      why: "The key that serves — always online, on the box — is the one most likely to leak. With the roles separated the box holds only the operator (bounded by the owner's allow-list and the policy; it cannot transfer ownership or move assets outside its scope), the owner stays cold and offline, and an independent guardian can suspend the cell without either. One key gives up all of that for convenience, which is right for a first run and wrong for a cell that matters.",
      how: "Next cell: `foga wallet new --cell` makes the three keys and `foga cell new --wallet` / `foga cell init --wallet` births with them. This cell: `foga cell owner operator_rotate --config <cfg> --operator <a fresh operator address> --wallet <dir>` separates the roles in place (the account, the identity, the skills and the documents stay; the node then runs with the new operator key, and the owner key leaves the serving machine). `foga cell migrate --config <cfg> --to <new.config.json> --operator <address>` is the way when the account itself must change — and a one-key cell on a revision-2 account (born before 1.0.3) rotates first, because that account refuses the owner's asset moves while the owner is also its operator.",
    });
  } else {
    out.push({
      id: "owner-offline",
      level: "recommended",
      title: "Keep the owner key off the serving machine.",
      why: "Serving needs the operator key alone (`foga node serve --wallet` reads operator.key; `FOGA_OPERATOR_KEY_FILE` names it). The owner key is for birth, configuration changes and recovery, and a node refuses to start with it in its environment on purpose.",
      how: "Move owner.key (and guardian.key) to cold storage; leave operator.key on the box, mode 0600, owned by the service user.",
    });
  }

  const defaults = newCellConfig({ name: "x", world: "w", store: "s", owner: id.owner, operator: id.operator, guardian: id.guardian });
  const b = cfg.policy.budget, db = defaults.policy.budget, t = cfg.policy.tenders, dt = defaults.policy.tenders;
  if (b.dailyValueWei === db.dailyValueWei && b.perOperationValueWei === db.perOperationValueWei && b.dailyGasWei === db.dailyGasWei && t.minRewardWei === dt.minRewardWei) {
    out.push({
      id: "tune-policy",
      level: "recommended",
      title: "The policy is at its defaults; set the budget and the tender floor to this cell's own risk.",
      why: "The defaults are sized for a demonstration. `policy.budget` is the most the cell may move per day and per operation and the gas its operator may burn; `policy.tenders` is the least it works for and the deadlines it accepts. Every act is held to them before anything is sent, so they are the cell's real limits.",
      how: "Edit `policy.budget` (dailyValueWei, perOperationValueWei, dailyGasWei, maxConcurrentCommitments) and `policy.tenders` (minRewardWei, the windows, counterpartyMinLevel) in the configuration, then `foga node preflight --config <cfg>`.",
    });
  }

  if (!id.standing) {
    out.push({
      id: "standing",
      level: local ? "optional" : "recommended",
      title: "No standing yet: have an issuer attest the cell under a KYA scheme.",
      why: "A tender may require a KYA level of its fulfiller, and the cell cannot attest itself (ERC-8419). Without standing it takes only the tenders that ask for none.",
      how: "Name the scheme and its issuers in `identity.standing` once an issuer has attested the cell's account; `kya_check` reads it back. On the OG's world the FOGA scheme is registered and the maintainer attests (see the services in /.well-known/foga-cell.json).",
    });
  }

  if (!cfg.runtime.http.publicUrl) {
    out.push({
      id: "public-face",
      level: local ? "optional" : "recommended",
      title: "No public URL: the cell's documents commit as data: URIs and nothing can find it by address.",
      why: "With `runtime.http.publicUrl` set and `allowedHosts` naming it, `foga cell docs publish` commits the ERC-8004 registration, the AID document and the descriptor as URLs the chain points at, the agent card and this manifest answer at /.well-known/*, and the MCP registry can list the remote.",
      how: "Set `runtime.http.publicUrl` and `runtime.http.allowedHosts` (and `presence.provider`), put TLS in front (deploy/Caddyfile), then `foga cell docs publish --config <cfg> --wallet <dir>`.",
    });
  }

  if (!local) {
    out.push({
      id: "supervise",
      level: "recommended",
      title: "Run the node as a service, not in a terminal.",
      why: "A foreground `foga node serve` ends with the session; a reboot or a dropped SSH leaves the cell unreachable and its heartbeat unsent. A supervisor restarts it and keeps it up.",
      how: "deploy/foga-og.service (systemd, host mode) with deploy/og.env.example, and deploy/Caddyfile for TLS — docs/og-deployment.md walks through it.",
    });
    out.push({
      id: "backup",
      level: "recommended",
      title: "Back up the three files; the key is the identity.",
      why: "A cell is its configuration, its store and its key. Config and store restore a node anywhere; the key cannot be regenerated — losing it is losing the cell.",
      how: "Copy cell.config.json and the store (with its -wal/-shm siblings while the node is stopped) to a backup; keep the key file where server backups do not reach. docs/og-deployment.md, \"Backup, restore, move\".",
    });
    if (FREE_PUBLIC_RPC.test(node.rpc)) {
      out.push({
        id: "dedicated-rpc",
        level: "recommended",
        title: "The node runs on a free public RPC; give a cell that matters a dedicated endpoint.",
        why: "Shared endpoints are load-balanced clusters whose nodes lag each other, cap log ranges and rate-limit: the watchers see block-range errors, a skill's log scan can time out, and a transaction can be dropped silently.",
        how: "Set `rpc` in the configuration (or FOGA_RPC_URL) to an endpoint with a key of your own; `foga node preflight` confirms it serves the world's chain.",
      });
    }
  }

  if (cfg.access.keys.length === 0) {
    out.push({
      id: "partner-keys",
      level: "optional",
      title: "No API keys: partners and your own integrations get the public's level only.",
      why: "The public reads and builds; an act — taking a tender for the cell — needs a credential. A key names a caller and bounds what it may do.",
      how: "`foga node key new --config <cfg> --id <name> --level act` mints one (the hash is kept, the key shown once); or grant a wallet by address or ERC-8004 id in `access.signers`.",
    });
  }

  if (!local && cfg.runtime.http.publicUrl) {
    out.push({
      id: "list-registry",
      level: "optional",
      title: "List the cell in the MCP registry so agents find it by search.",
      why: "The registry is the free discovery route beside this manifest and the card; a listing names the npm package and this cell's remote.",
      how: "`foga cell docs build` writes this cell's server.json; `mcp-publisher login github` then `mcp-publisher publish` from that directory (docs/og-deployment.md).",
    });
  }

  // 3.0.0: a born cell that operates under an earlier version of its specification takes the program's version in three
  // steps (the world file's covenants and the store's facts are local reads, like the rest of this module); a cell under
  // version 2 takes the covenants of 2.0 in the same extension. 3.2.0: version 5 adds one conditional clause (ERC-8458),
  // so for a cell under version 4 that takes no part in income statements adopting it is optional (3.2.0's review).
  // 4.0.0: version 6 adds the duties over ERC-8568 and ERC-8584 — a cell under version 5 is advised to adopt it
  const operatesUnder = Math.max(id.safety.version, id.adopted?.version ?? 0);
  if (id.account && operatesUnder < FOGA_CELL_SPEC_VERSION) {
    const inWorld: string[] = typeof node.world.covenants === "function" ? node.world.covenants() : [];
    // 3.2.1: ERC-8458 is conditional — never among the covenants a cell extends to adopt; where the world lacks it, the
    // advice says how a chain's Reputation Registry comes in, and that the cell is no less complete without it
    const required = EXTENSION_ORDER.filter((c) => c !== "8458");
    const lacks = required.filter((c) => !inWorld.includes(`ERC-${c}`) || !(node.store && extended(node, c)));
    const incomeNote = inWorld.length && !inWorld.includes("ERC-8458") ? " ERC-8458 is conditional and not among them: where the chain has an ERC-8004 Reputation Registry, `foga cell extend --covenants 8458` copies it into the world file and sends nothing; a world without one carries no statements, and the cell is no less complete." : "";
    out.push({
      id: `adopt-v${FOGA_CELL_SPEC_VERSION}`,
      level: "recommended",
      title: `This cell operates under FOGA-Cell-v${operatesUnder}; this program is FOGA-Cell-v${FOGA_CELL_SPEC_VERSION}, the twenty-three-covenant cell — three steps, no migration.`,
      why: `Version 6 keeps every clause of version 5 — the account's gates, the cell's own maintenance and self-description, its part in shared contexts by their rules, the duties over the covenants of 2.0 (the completeness record, admission by binding, metered inference, a declared object record, a confidential interaction under a declared profile), over those of 3.0 (a seat in a swarm's work taken only by the cell's own assent, a coevolution session's contributions recorded with their material, books in an ERC-8548 stream closed every period) and the conditional duty over ERC-8458 income statements — and adds the duties of 4.0: an ERC-8568 entropy reading observed only over the cell's own work under a declared measure and scope rule, recomputable from a served manifest, compared only under a declared policy and never read as a score or fed into a decision; and the cell's ERC-8584 environment, made of what it already publishes, its entry committed to the served descriptor and handed on at succession, with walks taken only on an empty wake within a budget, without identification, every candidate at a non-zero chance, questions asked only under a current grant and once, the records kept and published nowhere. The account and its gates do not change, so a running cell adopts it as a runtime-enforced binding; a cell that does not keeps running under its version as before. Adopting it is not a claim that the cell is complete.`,
      how: `With the node stopped: \`foga cell extend --covenants ${lacks.length ? lacks.join(",") : required.join(",")} --config <cfg> --wallet <dir>\` (each act keyed and resumable; --from <world.json> where the cell's address book lacks the contracts), then \`foga cell adopt --config <cfg> --wallet <dir>\` (the owner publishes the versions its specification lacks and adopts v${FOGA_CELL_SPEC_VERSION}), then \`foga cell docs publish --config <cfg> --wallet <dir>\`; start the node again.${incomeNote}`,
    });
  }

  out.push({
    id: "onchain-discovery",
    level: "optional",
    title: "On-chain discovery (ERC-8444) is the one route that costs gas; the manifest and the card are the free one.",
    why: "`docs_publish` commits the ARD descriptor so the cell is findable on chain by anyone who never reads this manifest. It is worth doing for a cell that wants to be found that way, and strictly optional.",
    how: "`foga cell docs publish --config <cfg> --wallet <dir>` (sends only what differs from the chain).",
  });

  return out.sort((a, b) => Number(a.level === "optional") - Number(b.level === "optional"));
}

/** The advice as text: the full list, or the short block printed after a success (recommended only, at most five). */
export function formatAdvice(advice: Advice[], o: { brief?: boolean; config?: string } = {}): string {
  if (o.brief) {
    const top = advice.filter((a) => a.level === "recommended").slice(0, 5);
    if (!top.length) return "";
    const lines = ["Next (advice, nothing required):", ...top.map((a) => `  - ${a.title}`)];
    lines.push(`  foga cell advise${o.config ? ` --config ${o.config}` : ""} explains each and lists the rest.`);
    return lines.join("\n");
  }
  if (!advice.length) return "Nothing to advise: this cell is set up as a cell that holds value should be.";
  const lines: string[] = [];
  for (const a of advice) {
    lines.push(`${a.level === "recommended" ? "RECOMMENDED" : "optional   "}  ${a.id}`);
    lines.push(`  ${a.title}`);
    lines.push(`  why: ${a.why}`);
    lines.push(`  how: ${a.how}`);
    lines.push("");
  }
  lines.push("Advice, not requirements: a cell is complete without any of it. Do what fits the value this cell will hold.");
  return lines.join("\n");
}
