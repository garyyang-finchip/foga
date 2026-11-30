/**
 * ERC-8506 AI Inference Token Onchain (AITO): series of inference units issued against a supplier's records, held as
 * ERC-1155 balances in a ledger, consumed per request under holds, claims, acceptance and release. 2.0.0-alpha.1
 * carries the world layer (the records and the ledger deployed, attached, checked); a wrapper (ERC-20 over one
 * series) is constructed per series by whoever wraps it, so it is not a world contract. Metering per logical request,
 * the signer roles and the economics report are the AITO batch (docs/world.md, "The seventeen").
 */
export const AITO = {
  records: "8506/AITORecords",
  ledger: "8506/AITOLedger",
} as const;

/** As published in assets/erc-8506/vectors/interfaces.json. */
export const AITO_INTERFACE_IDS = {
  IAITORecords: "0xf4fcb5c6",
  IAITOInstrument: "0x66712ec4",
  IAITOConsumption: "0x109be9a0",
  IAITOBinding: "0x56f6d175",
  IAITOWrapper20: "0xd18ceaa3",
  IAITOPeriodic: "0xfa30b184",
} as const;

/** The ledger's EIP-712 domain (name, version), for the consumer signatures the consumption profile takes. */
export const AITO_DOMAIN = { name: "AITO", version: "1" } as const;
