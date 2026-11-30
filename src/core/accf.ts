/**
 * ERC-8523 AI Cell Completeness Framework (ACCF): the programmatic covenant of this program. A unit registry (the
 * unit descriptor, the cell manifest, membership, control, succession), a profile registry (what a policy asks for)
 * and a statement registry (assessments of a unit against a profile, with evidence read through adapters), over the
 * 27 baseline classes in three groups — infrastructure (1-10), protocol (11-19), economic (20-27). 2.0.0-alpha.1
 * carries the world layer: the two external libraries, the three registries and the three evidence adapters
 * (ERC-8419 assertions, ERC-8468 bindings, ERC-8490 maintenance state). The interaction gate takes a policy id, so
 * it belongs to the genesis (T10), not to the world. A cell's record, its manifest and its statements are the
 * ACCF batch (docs/world.md, "The seventeen").
 */
export const ACCF = {
  manifestLib: "8523/ACCFManifestLib",
  grantLib: "8523/ACCFGrantLib",
  units: "8523/ACCFUnitRegistry",
  profiles: "8523/ACCFProfileRegistry",
  statements: "8523/ACCFStatementRegistry",
  adapter8419: "8523/ACCFAdapter8419",
  adapter8468: "8523/ACCFAdapter8468",
  adapter8490: "8523/ACCFAdapter8490",
} as const;

/** As published in assets/erc-8523/vectors/interfaces.json. */
export const ACCF_INTERFACE_IDS = {
  IACCFUnits: "0x1cb642c7",
  IACCFProfiles: "0x0a1ba6c9",
  IACCFStatements: "0xaa9326b9",
  IACCFEvidenceAdapter: "0x9acebfb5",
} as const;

export const ACCF_CLOCK_MODE = "mode=timestamp";
