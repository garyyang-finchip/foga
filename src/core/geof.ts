/**
 * ERC-8501 Generative Engine Optimization Framework (GEOF): a registry of declarations about subjects, observation
 * processes with committed observations, and published profiles — the shape in which a cell declares what it is to
 * the engines that read chains. 2.0.0-alpha.1 carries the world layer (the registry deployed, attached, checked);
 * the cell's declaration — a fixed-field object document, never the dynamic card — is the GEOF batch (docs/world.md,
 * "The seventeen").
 */
export const GEOF = {
  registry: "8501/GEOFRegistry",
} as const;

/** Computed from the interface's AST (upstream publishes no number; the registry answers `type(IGEOFRegistry).interfaceId`). */
export const GEOF_INTERFACE_IDS = {
  IGEOFRegistry: "0x586f6e21",
} as const;

export const GEOF_CLOCK_MODE = "mode=timestamp";
