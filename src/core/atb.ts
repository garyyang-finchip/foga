/**
 * ERC-8548 Agent Trial Balance (ATB), as the world layer knows it (3.0.0): the step ids of the registry (Tier A:
 * streams, closes, reviews) and the journal (Tier B: charts, postings, seals), the three linked libraries that keep
 * each deployment under a 2^24 per-transaction gas cap, and the ERC-165 ids the upstream vectors publish. A stream
 * names its ERC-8454 unit registry itself, so the registry is bound to none at deployment.
 */
export const ATB = {
  registryLogic: "8548/ATBRegistryLogic",
  posting: "8548/ATBJournalPosting",
  sealing: "8548/ATBJournalSealing",
  registry: "8548/ATBRegistry",
  journal: "8548/ATBJournal",
} as const;

/** As published in assets/erc-8548/vectors/ids.json. */
export const ATB_INTERFACE_IDS = {
  IATBRegistry: "0x986b9828",
  IATBJournal: "0x67aba376",
} as const;
