/**
 * ERC-8525 FHE Interaction Framework (FHE-IF): a registry of evaluation profiles and keys, a ledger of interactions
 * whose inputs, evaluations and disclosures are committed, and a grant authorizer that says who may evaluate what.
 * 2.0.0-alpha.1 carries the world layer (registry, ledger, authorizer deployed, attached, checked). Which backend a
 * cell declares (a homomorphic one, or `test-only`, which is plain bits under a banner), and the one paradigm that
 * runs under it, are the FHE-IF batch (docs/world.md, "The seventeen").
 */
export const FHEIF = {
  registry: "8525/FHEIFRegistry",
  ledger: "8525/FHEIFLedger",
  authorizer: "8525/FHEIFGrantAuthorizer",
} as const;

/** As published in assets/erc-8525/vectors/constants.json. */
export const FHEIF_INTERFACE_IDS = {
  IFHEIFRegistry: "0x2b46110f",
  IFHEIFLedger: "0x037b2205",
  IFHEIFAuthorizer: "0xb293c9c5",
} as const;
