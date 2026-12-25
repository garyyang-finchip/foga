import { copyFileSync, existsSync, readFileSync } from "node:fs";
import { getAddress, id as id_ } from "ethers";
import { AAF, AAF_INTERFACE_IDS } from "../core/aaf.js";
import { ACCF, ACCF_INTERFACE_IDS } from "../core/accf.js";
import { AIFP, AIFP_INTERFACE_IDS } from "../core/aifp.js";
import { AITO, AITO_INTERFACE_IDS } from "../core/aito.js";
import { AMM_CONTRACT, AMM_INTERFACE_ID } from "../core/amm.js";
import { loadBundle } from "../bundle/load.js";
import { interfaceIdAt, legacyGenerationOf } from "../bundle/legacy.js";
import { FHEIF, FHEIF_INTERFACE_IDS } from "../core/fheif.js";
import { ATB, ATB_INTERFACE_IDS } from "../core/atb.js";
import { COEV, COEV_INTERFACE_IDS } from "../core/coevolution.js";
import { STR, STR_INTERFACE_IDS } from "../core/str.js";
import { SEF, SEF_INTERFACE_IDS } from "../core/sef.js";
import { ARW, ARW_INTERFACE_IDS } from "../core/arw.js";
import { GEOF, GEOF_INTERFACE_IDS } from "../core/geof.js";
import { chainById, packagedWorld } from "../core/chains.js";
import { PinnedProvider } from "../kernel/provider.js";
import { readJson, writeJson } from "../util/fs.js";
import { normalizeAddress } from "../world/deploy.js";
import type { WorldContract, WorldFile } from "../world/types.js";

/**
 * Extending a cell in place (docs/extending.md, docs/meditation.md, docs/flows.md): a covenant the program gained after
 * the cell's world file was written is added to that file — its contracts under their ERC keys, a step recorded as
 * attached, the chain's bootstrapped flows where the covenant has them — so the kernel opens them and the capabilities
 * find them. The cell's identity, account, store and documents are untouched; this is not a migration. What the cell
 * then does with the covenant (opening the operator's scope, enrolling, opening its channel) is the catalog's business
 * and is keyed in the store like any other act.
 */
export interface ExtensionContract {
  id: string;
  bundleKey: string;
  /** The ERC-165 id the contract answers for, checked over an RPC when one is at hand; null for a contract without one. */
  interfaceId: string | null;
  /** A contract the packaged world may lack and the extension still works without (deployed later by the maintainer). */
  optional?: boolean;
  /**
   * An address given by hand (`--registry`) is written without a bundle key or lock: an instance the maintainer did not
   * verify is read through the ERC's own interface and its code is not compared with the bundle's (3.2.0, ERC-8004).
   */
  abiOnly?: boolean;
  /** A view whose answer, checked over an RPC when one is at hand, must be the address of another world contract (the registry it is bound to). */
  boundTo?: { signature: string; ref: string };
}

export interface Extension {
  title: string;
  contracts: ExtensionContract[];
  /** The contract `--registry <address>` names, for an extension of one registry; null when the address book is the packaged world's alone. */
  single: string | null;
  /** Whether the chain's bootstrapped flows (paradigms, market) are copied from the packaged world. */
  flows: boolean;
  /** World contracts the extension needs before it applies. */
  requires?: string[];
}

export const EXTENSIONS: Record<string, Extension> = {
  "8490": { title: "ERC-8490 Agent Meditation Mechanism", single: AMM_CONTRACT, flows: false, contracts: [{ id: AMM_CONTRACT, bundleKey: "agent-meditation-mechanism:AgentMeditationRegistry", interfaceId: AMM_INTERFACE_ID }] },
  "8489": {
    title: "ERC-8489 Agent Information Flow Paradigm",
    single: null,
    flows: true,
    contracts: [
      { id: AIFP.paradigms, bundleKey: "aif-paradigm:AIFPParadigmRegistry", interfaceId: AIFP_INTERFACE_IDS.IAIFPParadigmRegistry },
      { id: AIFP.channels, bundleKey: "aif-paradigm:AIFPChannelRegistry", interfaceId: AIFP_INTERFACE_IDS.IAIFPChannelRegistry },
      { id: AIFP.participation, bundleKey: "aif-paradigm:AIFPParticipationRegistry", interfaceId: AIFP_INTERFACE_IDS.IAIFPParticipationRegistry },
      { id: AIFP.verifier, bundleKey: "aif-paradigm:AIFPCompositeVerifier", interfaceId: AIFP_INTERFACE_IDS.IAIFPCompositeVerifier },
      { id: AIFP.anchor, bundleKey: "aif-paradigm:AIFPEventAnchor", interfaceId: AIFP_INTERFACE_IDS.IAIFPEventAnchor },
      { id: AIFP.subjectSet, bundleKey: "aif-paradigm:AIFPSubjectSet", interfaceId: AIFP_INTERFACE_IDS.IAIFPSubjectSet, optional: true },
      { id: AIFP.objectionWindow, bundleKey: "aif-paradigm:AIFPObjectionWindow", interfaceId: null, optional: true },
      { id: AIFP.identityVerifier, bundleKey: "foga:FogaIdentityVerifier", interfaceId: AIFP_INTERFACE_IDS.IAIFPPredicateVerifier, optional: true },
    ],
  },
  // The five covenants of 2.0.0 (docs/world.md, "The seventeen"): a cell born on a world written before them gains their
  // contracts from the extended book of its chain (the packaged world, or --from the maintainer's file). What the cell then
  // does under each covenant comes with that covenant's batch; the contracts a batch has not reached yet are an address book only.
  "8501": { title: "ERC-8501 Generative Engine Optimization Framework", single: GEOF.registry, flows: false, contracts: [{ id: GEOF.registry, bundleKey: "geo-framework:GEOFRegistry", interfaceId: GEOF_INTERFACE_IDS.IGEOFRegistry }] },
  "8506": {
    title: "ERC-8506 AI Inference Token Onchain",
    single: null,
    flows: false,
    contracts: [
      { id: AITO.records, bundleKey: "ai-inference-token:AITORecords", interfaceId: AITO_INTERFACE_IDS.IAITORecords },
      { id: AITO.ledger, bundleKey: "ai-inference-token:AITOLedger", interfaceId: AITO_INTERFACE_IDS.IAITOInstrument },
    ],
  },
  "8507": {
    title: "ERC-8507 Agent Allowlist Framework",
    single: null,
    flows: false,
    contracts: [
      { id: AAF.registry, bundleKey: "agent-allowlist-framework:AAFRegistry", interfaceId: AAF_INTERFACE_IDS.IAAFRegistry },
      { id: AAF.guard, bundleKey: "agent-allowlist-framework:AAFGuard", interfaceId: AAF_INTERFACE_IDS.IAAFGuard },
      // the relation source does not answer ERC-165; a world may run without it (admission policies that name no relation)
      { id: AAF.boundAnchorRelation, bundleKey: "agent-allowlist-framework:AAFBoundAnchorRelation", interfaceId: null, optional: true },
      // 2.0.3: FOGA's identity evaluator, the allow list's module in every cell's admission (deployed by the world's maintainer)
      { id: AAF.identityEvaluator, bundleKey: "foga:FogaIdentityEvaluator", interfaceId: AAF_INTERFACE_IDS.IAAFEvaluator },
    ],
  },
  "8523": {
    title: "ERC-8523 AI Cell Completeness Framework",
    single: null,
    flows: false,
    contracts: [
      { id: ACCF.units, bundleKey: "ai-cell-completeness:ACCFUnitRegistry", interfaceId: ACCF_INTERFACE_IDS.IACCFUnits },
      { id: ACCF.profiles, bundleKey: "ai-cell-completeness:ACCFProfileRegistry", interfaceId: ACCF_INTERFACE_IDS.IACCFProfiles },
      { id: ACCF.statements, bundleKey: "ai-cell-completeness:ACCFStatementRegistry", interfaceId: ACCF_INTERFACE_IDS.IACCFStatements },
      // the adapters are stateless and answer no ERC-165; the libraries are linked into the unit registry
      { id: ACCF.adapter8419, bundleKey: "ai-cell-completeness:ACCFAdapter8419", interfaceId: null },
      { id: ACCF.adapter8468, bundleKey: "ai-cell-completeness:ACCFAdapter8468", interfaceId: null },
      { id: ACCF.adapter8490, bundleKey: "ai-cell-completeness:ACCFAdapter8490", interfaceId: null },
      { id: ACCF.manifestLib, bundleKey: "ai-cell-completeness:ACCFManifestLib", interfaceId: null, optional: true },
      { id: ACCF.grantLib, bundleKey: "ai-cell-completeness:ACCFGrantLib", interfaceId: null, optional: true },
    ],
  },
  "8525": {
    title: "ERC-8525 FHE Interaction Framework",
    single: null,
    flows: false,
    contracts: [
      { id: FHEIF.registry, bundleKey: "fhe-interaction-framework:FHEIFRegistry", interfaceId: FHEIF_INTERFACE_IDS.IFHEIFRegistry },
      { id: FHEIF.ledger, bundleKey: "fhe-interaction-framework:FHEIFLedger", interfaceId: FHEIF_INTERFACE_IDS.IFHEIFLedger },
      { id: FHEIF.authorizer, bundleKey: "fhe-interaction-framework:FHEIFGrantAuthorizer", interfaceId: FHEIF_INTERFACE_IDS.IFHEIFAuthorizer },
    ],
  },
  // 3.0.0: the three covenants of FOGA-Cell-v4; every contract is a world contract (the per-round modules are not)
  "8536": {
    title: "ERC-8536 Swarm Task Recruitment",
    single: null,
    flows: false,
    contracts: [
      { id: STR.registry, bundleKey: "swarm-task-recruitment:RecruitmentRegistry", interfaceId: STR_INTERFACE_IDS.IRecruitmentRegistry },
      { id: STR.adapter, bundleKey: "swarm-task-recruitment:SwarmPlacementAdapter", interfaceId: STR_INTERFACE_IDS.IPlacementSink },
      { id: STR.taskSource, bundleKey: "swarm-task-recruitment:TaskTenderSource", interfaceId: STR_INTERFACE_IDS.IObligationSource },
      { id: STR.bidSelection, bundleKey: "swarm-task-recruitment:AscendingBidSelection", interfaceId: STR_INTERFACE_IDS.ISelectionModule },
      // linked into the registry
      { id: STR.placementLib, bundleKey: "swarm-task-recruitment:PlacementLib", interfaceId: null, optional: true },
    ],
  },
  "8537": {
    title: "ERC-8537 Agent Coevolution",
    single: null,
    flows: false,
    contracts: [
      { id: COEV.registry, bundleKey: "agent-coevolution:AgentCoevolutionRegistry", interfaceId: COEV_INTERFACE_IDS.IAgentCoevolution },
      // the router's modules answer no ERC-165 of their own
      { id: COEV.session, bundleKey: "agent-coevolution:SessionModule", interfaceId: null },
      { id: COEV.candidate, bundleKey: "agent-coevolution:CandidateModule", interfaceId: null },
      { id: COEV.statement, bundleKey: "agent-coevolution:StatementModule", interfaceId: null },
      { id: COEV.view, bundleKey: "agent-coevolution:ViewModule", interfaceId: null },
    ],
  },
  // 3.2.0: ERC-8458 has no registry of its own — its statements are entries of the ERC-8004 Reputation Registry bound to
  // the world's identity registry; the verifier is an optional, stateless helper. Nothing is sent: the roles are the
  // configuration's (income.reader, income.writer) and the owner's naming of a writer is an act of its own
  "8458": {
    title: "ERC-8458 Agent Income Statements",
    single: "reputation8004",
    flows: false,
    requires: ["identity8004"],
    contracts: [
      { id: "reputation8004", bundleKey: "erc-8004-contracts:ERC1967Proxy", interfaceId: null, abiOnly: true, boundTo: { signature: "getIdentityRegistry()", ref: "identity8004" } },
      { id: "8458/IncomeStatementVerifier", bundleKey: "agent-income-statements:IncomeStatementVerifier", interfaceId: "0xcc3df75f", optional: true },
    ],
  },
  "8548": {
    title: "ERC-8548 Agent Trial Balance",
    single: null,
    flows: false,
    contracts: [
      { id: ATB.registry, bundleKey: "agent-trial-balance:ATBRegistry", interfaceId: ATB_INTERFACE_IDS.IATBRegistry },
      { id: ATB.journal, bundleKey: "agent-trial-balance:ATBJournal", interfaceId: ATB_INTERFACE_IDS.IATBJournal },
      // linked into the registry and the journal
      { id: ATB.registryLogic, bundleKey: "agent-trial-balance:ATBRegistryLogic", interfaceId: null, optional: true },
      { id: ATB.posting, bundleKey: "agent-trial-balance:ATBJournalPosting", interfaceId: null, optional: true },
      { id: ATB.sealing, bundleKey: "agent-trial-balance:ATBJournalSealing", interfaceId: null, optional: true },
    ],
  },
  // 4.0.0: the observation registry is bound to the measure registry at deployment and verifies native swarm subjects at the
  // world's ERC-8447 registry; the operator's pairs (`entropy`) are opened by the owner, nothing else is sent
  "8568": {
    title: "ERC-8568 Swarm Entropy Framework",
    single: null,
    flows: false,
    requires: ["8447/SwarmRegistry"],
    contracts: [
      { id: SEF.measures, bundleKey: "swarm-entropy-framework:SEFMeasureRegistry", interfaceId: SEF_INTERFACE_IDS.ISEFMeasureRegistry },
      { id: SEF.registry, bundleKey: "swarm-entropy-framework:SwarmEntropyRegistry", interfaceId: SEF_INTERFACE_IDS.ISwarmEntropyRegistry, boundTo: { signature: "measureRegistry()", ref: SEF.measures } },
    ],
  },
  // 4.0.0: one resolver; the cell's entry is published by `environment_publish` once the node has a public URL
  "8584": {
    title: "ERC-8584 Agent Random Walk",
    single: ARW.resolver,
    flows: false,
    contracts: [{ id: ARW.resolver, bundleKey: "agent-random-walk:ARWEntryResolver", interfaceId: ARW_INTERFACE_IDS.IARWEntryResolver }],
  },
};

export interface ExtendWorldOptions {
  /** The cell's world file (cell.config.json `world`). */
  worldPath: string;
  covenant: string;
  /** The registry's address when the packaged world of the chain does not carry it (another chain, a deployment of one's own); extensions of one registry only. */
  address?: string;
  /** A world file to take the covenant's contracts and flows from, instead of the packaged world of the chain (a world of one's own). */
  from?: string;
  /** An RPC to check that each address holds a contract answering ERC-165 for its interface id; skipped when absent. */
  rpc?: string;
  log?: (line: string) => void;
}

export interface ExtendWorldResult {
  covenant: string;
  contracts: { id: string; address: string; outcome: "present" | "added" }[];
  /** "present" when the world file had everything already; "added" when this call wrote something. */
  outcome: "present" | "added";
  source: string;
  backup: string | null;
  /** The chain's flows copied from the packaged world (ERC-8489), when they were. */
  flows: "present" | "added" | "none" | null;
  /** Optional contracts the packaged world does not carry yet. */
  missing: string[];
}

/** Add the covenant's contracts (and flows) to the world file when they are missing; idempotent. */
export async function extendWorld(o: ExtendWorldOptions): Promise<ExtendWorldResult> {
  const ext = EXTENSIONS[o.covenant];
  if (!ext) throw new Error(`unknown extension ${o.covenant}; this build knows ${Object.keys(EXTENSIONS).join(", ")}`);
  const log = o.log ?? (() => {});
  if (!existsSync(o.worldPath)) throw new Error(`world file ${o.worldPath} not found`);
  const world = readJson<WorldFile>(o.worldPath);
  if (world.schema !== "foga.world/1") throw new Error(`${o.worldPath} is not a world file (foga.world/1)`);
  if (o.address && !ext.single) throw new Error(`${ext.title} is several contracts; --registry names one. Extend from the packaged world of the chain, or add the entries to ${o.worldPath} by hand.`);
  for (const r of ext.requires ?? []) if (!world.contracts[r]) throw new Error(`${ext.title} needs the world's ${r}; ${o.worldPath} has none, and nothing was changed`);

  // the address book: given (one registry), a world file given (--from), or the packaged world of the same chain
  const chain = chainById(world.chainId);
  const packaged = o.from ?? (chain ? packagedWorld(chain) : null);
  const pw = packaged && existsSync(packaged) ? readJson<WorldFile>(packaged) : null;
  if (pw && pw.chainId !== world.chainId) throw new Error(`${packaged} is a world of chain ${pw.chainId}; the cell's world is on ${world.chainId}`);
  const source = o.address ? "--registry" : o.from ? `the world file ${o.from}` : `the packaged world ${chain?.world ?? "(none)"}`;
  const entries: Record<string, WorldContract> = {};
  const missing: string[] = [];
  for (const c of ext.contracts) {
    const have = world.contracts[c.id];
    if (have) {
      if (o.address && c.id === ext.single && getAddress(o.address) !== getAddress(have.address)) throw new Error(`${o.worldPath} already has ${c.id} at ${have.address}; --registry ${o.address} disagrees. A world file names one instance; nothing was changed.`);
      continue;
    }
    if (o.address && c.id === ext.single) {
      if (c.abiOnly) {
        entries[c.id] = { address: normalizeAddress(o.address, c.id), note: `${ext.title}; attached by foga cell extend from the address given, read through the ERC's interface (its code is not compared with the bundle's)` };
        continue;
      }
      // an address given is read as the bundle's revision unless the RPC check below finds an earlier one
      const lock = loadBundle().lockedAt;
      entries[c.id] = { address: normalizeAddress(o.address, c.id), bundleKey: c.bundleKey, ...(lock ? { lock } : {}), note: `${ext.title}; attached by foga cell extend from the address given` };
      continue;
    }
    const pc = pw?.contracts[c.id];
    if (!pc) {
      if (c.optional) {
        missing.push(c.id);
        continue;
      }
      throw new Error(`no ${c.id} is known for chain ${world.chainId}${chain ? ` (${chain.name})` : ""}: ${o.from ? `${o.from} does not carry one` : "the packaged world does not carry one"}. Deploy the covenant (foga world deploy adds it to a new world from the bundle)${ext.single ? ", pass --registry <address>" : ""} or --from <world.json> of a world that has it.`);
    }
    entries[c.id] = { ...pc, address: normalizeAddress(pc.address, c.id) };
  }
  const flowsToAdd = ext.flows && !world.flows && pw?.flows ? pw.flows : null;
  if (!Object.keys(entries).length && !flowsToAdd) {
    return { covenant: o.covenant, contracts: ext.contracts.filter((c) => world.contracts[c.id]).map((c) => ({ id: c.id, address: world.contracts[c.id].address, outcome: "present" as const })), outcome: "present", source: "the world file", backup: null, flows: ext.flows ? (world.flows ? "present" : "none") : null, missing };
  }

  // each address holds a contract that answers for its interface, when an RPC is at hand — the interface as the revision
  // the entry is read with declares it (an entry of a world written before 2.1.3: that revision's id, bundle/legacy.ts)
  if (o.rpc && Object.keys(entries).length) {
    const bundle = loadBundle();
    const provider = new PinnedProvider(o.rpc, undefined, { staticNetwork: true, cacheTimeout: -1 });
    try {
      const net = await provider.getNetwork();
      if (Number(net.chainId) !== world.chainId) throw new Error(`the RPC serves chain ${net.chainId}; the world is on ${world.chainId}`);
      for (const [id, e] of Object.entries(entries)) {
        const code = await provider.getCode(e.address);
        if (code === "0x") throw new Error(`no contract at ${e.address} (${id}) on chain ${world.chainId}`);
        const spec = ext.contracts.find((c) => c.id === id);
        if (spec?.boundTo) {
          const want = entries[spec.boundTo.ref]?.address ?? world.contracts[spec.boundTo.ref]?.address;
          const answer = await provider.call({ to: e.address, data: id_(spec.boundTo.signature).slice(0, 10) }).catch(() => "0x");
          const got = answer.length >= 66 ? getAddress("0x" + answer.slice(26, 66)) : null;
          if (!want || !got || getAddress(want) !== got) throw new Error(`${e.address} (${id}) answers ${spec.boundTo.signature} with ${got ?? "nothing"}; the world's ${spec.boundTo.ref} is ${want ?? "absent"}: not the ${id} of this world`);
          log(`  extend: ${id} at ${e.address} is bound to the world's ${spec.boundTo.ref} (${got})`);
        }
        if (!spec?.interfaceId) continue;
        const repo = spec.bundleKey.split(":")[0];
        const iid = interfaceIdAt(bundle, repo, spec.interfaceId, e.lock);
        const answers = async (x: string) => /^0x0*1$/.test(await provider.call({ to: e.address, data: "0x01ffc9a7" + x.slice(2).padEnd(64, "0") }));
        if (await answers(iid)) {
          log(`  extend: ${id} at ${e.address} answers for ${iid} on chain ${world.chainId}${legacyGenerationOf(bundle, spec.bundleKey, e.lock) ? " (a revision before 2.1.3, read with its own artifact)" : ""}`);
          continue;
        }
        // a registry given by address may be an earlier revision: it is then written without a lock and read with the artifact it was deployed from
        const earlier = interfaceIdAt(bundle, repo, spec.interfaceId, undefined);
        if (o.address && id === ext.single && earlier !== iid && (await answers(earlier))) {
          delete e.lock;
          e.note = `${e.note}; an earlier revision (answers for ${earlier}, not ${iid}): read with the artifact it was deployed from (artifacts/legacy.json)`;
          log(`  extend: ${id} at ${e.address} answers for ${earlier}, the revision before 2.1.3, on chain ${world.chainId}; the entry is written without a lock and read with that revision's artifact`);
          continue;
        }
        throw new Error(`${e.address} does not answer supportsInterface(${iid}) with true; not the ${id} of ${ext.title}`);
      }
    } finally {
      provider.destroy();
    }
  }

  const backup = `${o.worldPath}.before-${o.covenant}.bak`;
  if (!existsSync(backup)) copyFileSync(o.worldPath, backup);
  for (const [id, e] of Object.entries(entries)) {
    world.contracts[id] = e;
    world.steps.push({ id, status: "attached", note: `${ext.title} added in place by foga cell extend (${source})` });
  }
  if (flowsToAdd) world.flows = flowsToAdd;
  world.notes.push(`${ext.title} (${Object.keys(entries).join(", ") || "flows"}) attached by foga cell extend --covenants ${o.covenant} on ${new Date().toISOString()} (${source}); the previous file is ${backup}`);
  writeJson(o.worldPath, world);
  log(`  extend: ${Object.keys(entries).length} contract(s) of ${ext.title} added to ${o.worldPath} (from ${source})${flowsToAdd ? "; the chain's flows (paradigms, market) copied" : ""}${missing.length ? `; not in the packaged world yet: ${missing.join(", ")}` : ""}; the file before is ${backup}`);
  return {
    covenant: o.covenant,
    contracts: ext.contracts.filter((c) => world.contracts[c.id]).map((c) => ({ id: c.id, address: world.contracts[c.id].address, outcome: entries[c.id] ? ("added" as const) : ("present" as const) })),
    outcome: "added",
    source,
    backup,
    flows: ext.flows ? (flowsToAdd ? "added" : world.flows ? "present" : "none") : null,
    missing,
  };
}

/** The covenants a world file carries that this build knows as extensions in place, by number (every non-optional contract present); ERC-8489 and ERC-8490 are part of the base set since 1.0.0, so for them this says which an older world file has gained; the five of 2.0.0 join the base set with FOGA-Cell-v3. */
export function worldExtensions(worldPath: string): string[] {
  const world = JSON.parse(readFileSync(worldPath, "utf8")) as WorldFile;
  return Object.keys(EXTENSIONS).filter((c) => EXTENSIONS[c].contracts.filter((x) => !x.optional).every((x) => Boolean(world.contracts[x.id])));
}
