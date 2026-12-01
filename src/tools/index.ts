import { ADMIN_CAPABILITIES } from "./admin.js";
import { ADMISSION_ACTS, ADMISSION_READS } from "./admission.js";
import { Catalog } from "./catalog.js";
import { COMPLETENESS_CAPABILITIES, RECONCILE_AFTER, reconcileFollowUp } from "./completeness.js";
import { DOCUMENT_CAPABILITIES } from "./documents.js";
import { ECONOMICS_CAPABILITIES } from "./economics.js";
import { FLOW_CAPABILITIES } from "./flows.js";
import { GEO_AFTER, GEO_CAPABILITIES, geoFollowUp } from "./geo.js";
import { IDENTITY_CAPABILITIES } from "./identity.js";
import { INFERENCE_CAPABILITIES } from "./inference.js";
import { CONFIDENTIAL_CAPABILITIES } from "./confidential.js";
import { MEDITATION_CAPABILITIES } from "./meditation.js";
import { PROPAGATION_CAPABILITIES } from "./propagation.js";
import { READ_CAPABILITIES } from "./read.js";
import { SPECIFICATION_CAPABILITIES } from "./specification.js";
import { TENDER_CAPABILITIES } from "./tenders.js";

export { Catalog, hashInput, succeeded } from "./catalog.js";
export type { CapabilitySummary, InvokeOptions } from "./catalog.js";
export * from "./types.js";

/** The catalog every entrance exposes: the Loop D path of the design memo's 43 capabilities (Phase 3a), the documents, the administration, the ERC-8490 maintenance (0.8.0), the ERC-8489 flows (0.9.0), the cell specification (1.0.0), the ERC-8523 completeness (2.0.1), the ERC-8507 admission and the ERC-8501 declaration (2.0.3), the ERC-8506 metering and the economics report (2.0.5). */
export function defaultCatalog(): Catalog {
  const c = new Catalog();
  for (const cap of [...READ_CAPABILITIES, ...PROPAGATION_CAPABILITIES, ...TENDER_CAPABILITIES, ...IDENTITY_CAPABILITIES, ...DOCUMENT_CAPABILITIES, ...MEDITATION_CAPABILITIES, ...FLOW_CAPABILITIES, ...SPECIFICATION_CAPABILITIES, ...ADMIN_CAPABILITIES, ...COMPLETENESS_CAPABILITIES, ...ADMISSION_READS, ...ADMISSION_ACTS, ...GEO_CAPABILITIES, ...INFERENCE_CAPABILITIES, ...ECONOMICS_CAPABILITIES, ...CONFIDENTIAL_CAPABILITIES]) c.register(cap);
  // an act that changes what the cell's ERC-8523 manifest describes is followed by the manifest committed again
  c.afterSuccess(RECONCILE_AFTER, reconcileFollowUp());
  // an act that changes what the cell's ERC-8501 object record says is followed by the record declared again
  c.afterSuccess(GEO_AFTER, geoFollowUp());
  return c;
}
