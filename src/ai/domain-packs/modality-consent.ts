import { createHash } from 'node:crypto';
import { canonicalJson } from './checksum';
import type {
  DomainPackManifest,
  PackAffectInference,
  PackMemoryModality,
  PackSafetyMonitoring,
  PackVoiceAffectInference,
  DeploymentContext,
  PackModalityProcessor,
  PackRawEvidenceCapability,
} from './manifest';

/**
 * Install-time consent for pack-declared NON-TEXT modality processing
 * (media/biometric tier, migration 0112 — the modality sibling of the
 * 0068 mcpTools consent in ./mcp-consent.ts).
 *
 * A pack that declares image/audio/video processing changes what the
 * tenant's memory substrate DOES with raw media (classification, storage,
 * possibly serving raw evidence back out) — that must be an explicit
 * operator decision, not a side effect of installing an ontology. ONE
 * checksum covers the whole media section (declared non-text modalities +
 * any raw-evidence capability declaration): any change to either is a
 * single re-consent trigger; a byte-identical section carries prior
 * consent over.
 *
 * Pure helpers — DomainPackInstallService owns the DB row and maps the
 * returned message to a 400.
 */

/** The manifest's media section, as consented to (checksum input). */
export interface ModalityConsentSection {
  /** Declared non-text modalities, verbatim from the manifest. */
  modalities: Exclude<PackMemoryModality, 'text'>[];
  /** Non-text core capability requests, included in the consent checksum. */
  processors?: PackModalityProcessor[];
  /** Raw-evidence capability declaration; absent when none. */
  rawEvidence?: PackRawEvidenceCapability;
  /** #909: inferring how a person feels from their words; absent when none. */
  affectInference?: PackAffectInference;
  /** #916: reading a person's words for a risk of suicide or self-harm. */
  safetyMonitoring?: PackSafetyMonitoring;
  /** #916: inferring arousal / energy from a person's voice — high-risk. */
  voiceAffectInference?: PackVoiceAffectInference;
}

/**
 * Returns null when the pack declares nothing beyond text (the inert
 * case — every existing pack), else the section that gets checksummed:
 * declared NON-TEXT modalities, non-text processor needs, and the
 * raw-evidence declaration. A change to any of them re-triggers consent.
 */
export function declaredModalitySection(
  manifest: DomainPackManifest,
): ModalityConsentSection | null {
  const memoryModel = manifest.memoryModel;
  if (!memoryModel) return null;
  const nonText = (memoryModel.modalities ?? []).filter(
    (modality): modality is Exclude<PackMemoryModality, 'text'> => modality !== 'text',
  );
  const processors = (memoryModel.processors ?? []).filter(
    (processor) => processor.modality !== 'text',
  );
  const rawEvidence = memoryModel.rawEvidence;
  const affectInference = memoryModel.affectInference;
  const safetyMonitoring = memoryModel.safetyMonitoring;
  const voiceAffectInference = memoryModel.voiceAffectInference;
  if (
    nonText.length === 0 &&
    processors.length === 0 &&
    rawEvidence === undefined &&
    affectInference === undefined &&
    safetyMonitoring === undefined &&
    voiceAffectInference === undefined
  ) {
    return null;
  }
  return {
    modalities: nonText,
    ...(processors.length > 0 ? { processors } : {}),
    ...(rawEvidence !== undefined ? { rawEvidence } : {}),
    // #909: what the substrate does with a person's words is the operator's
    // decision too — the same checksum, the same re-consent trigger.
    ...(affectInference !== undefined ? { affectInference } : {}),
    ...(safetyMonitoring !== undefined ? { safetyMonitoring } : {}),
    ...(voiceAffectInference !== undefined ? { voiceAffectInference } : {}),
  };
}

/** Whether a consent section covers media at all (anything beyond affect inference). */
function declaresMedia(section: ModalityConsentSection): boolean {
  return (
    section.modalities.length > 0 ||
    (section.processors?.length ?? 0) > 0 ||
    section.rawEvidence !== undefined
  );
}

/** The manifest's raw-evidence capability declaration, or null when the
 *  pack does not declare it (raw serving denied — see
 *  src/evidence/raw-evidence-gate.ts). Same bind-point discipline as
 *  {@link declaredModalitySection}. */
export function rawEvidenceCapability(
  manifest: DomainPackManifest,
): PackRawEvidenceCapability | null {
  return declaredModalitySection(manifest)?.rawEvidence ?? null;
}

/** sha256 hex of the canonical media section; null when absent. Takes the
 *  section as an ARGUMENT (not the manifest) so the exact manifest field
 *  name can land later without touching the checksum. */
export function modalitiesChecksum(section: ModalityConsentSection | null): string | null {
  if (!section) return null;
  return createHash('sha256').update(canonicalJson(section)).digest('hex');
}

/** The 0112 consent columns as a serving-side reader sees them (raw
 *  domain_pack row fields — deliberately `unknown`, DB shapes are never
 *  trusted). */
export interface ModalityConsentRow {
  manifest?: unknown;
  acceptedModalities?: unknown;
  acceptedModalitiesChecksum?: unknown;
}

/**
 * Serving-side consent gate (MM-zoom PR2): does the tenant hold CURRENT
 * modality consent — i.e. does at least one installed pack declare a
 * non-text media section AND carry acceptedModalities=true with a
 * stored checksum equal to the checksum of the manifest's CURRENT media
 * section? Absent (no declaring pack, or never accepted) and STALE
 * (declaration changed since consent — the single re-consent trigger)
 * both answer false — the fragment lane then serves NOTHING (fail
 * closed). Mirrors clause (b) of gateRawEvidence
 * (src/evidence/raw-evidence-gate.ts) folded over the tenant's rows; a
 * malformed manifest row counts as no consent, never a throw.
 */
export function hasCurrentModalityConsent(rows: ReadonlyArray<ModalityConsentRow>): boolean {
  for (const row of rows) {
    try {
      if (typeof row.manifest !== 'object' || row.manifest === null) continue;
      const section = declaredModalitySection(row.manifest as DomainPackManifest);
      // A section that only declares affect inference (#909) consents to
      // reading words, not to serving media.
      if (!section || !declaresMedia(section)) continue;
      if (row.acceptedModalities !== true) continue;
      const checksum = modalitiesChecksum(section);
      if (checksum !== null && row.acceptedModalitiesChecksum === checksum) return true;
    } catch {
      // Malformed manifest — not consent.
    }
  }
  return false;
}

/**
 * #909: the affect inference the tenant's operator consented to — the
 * declaration of an installed pack whose CURRENT media section carries
 * accepted consent (the hasCurrentModalityConsent rule). Several packs:
 * the shortest retention wins. Null = no inference for this tenant.
 */
export function currentAffectInference(
  rows: ReadonlyArray<ModalityConsentRow>,
): PackAffectInference | null {
  return strictestAccepted(rows, (section) => section.affectInference);
}

/**
 * #916: the safety monitoring the tenant's operator accepted — same rule
 * as {@link currentAffectInference}; several packs, the shortest
 * retention wins. Null = no safety reading for this tenant.
 */
export function currentSafetyMonitoring(
  rows: ReadonlyArray<ModalityConsentRow>,
): PackSafetyMonitoring | null {
  return strictestAccepted(rows, (section) => section.safetyMonitoring);
}

/** Deployment contexts where voice emotion recognition is prohibited (AI Act art. 5(1)(f)). */
const VOICE_PROHIBITED: readonly string[] = ['workplace', 'education'];

/**
 * #916: why an install of this manifest in this deployment context must be
 * refused, or null. Voice affect needs a declared context, and never one
 * where the AI Act prohibits emotion recognition.
 */
export function voiceContextRefusal(
  manifest: DomainPackManifest,
  context: DeploymentContext | string | undefined,
): string | null {
  if (!manifest.memoryModel?.voiceAffectInference) return null;
  if (!context) {
    return `pack "${manifest.id}" infers emotion from voice: declare deploymentContext (consumer | other) at install`;
  }
  if (VOICE_PROHIBITED.includes(context)) {
    return `pack "${manifest.id}" infers emotion from voice, which the EU AI Act prohibits in a ${context} deployment (art. 5(1)(f))`;
  }
  return null;
}

/**
 * #916: the voice affect inference the operator accepted, for a row whose
 * recorded deployment context allows it — null otherwise (fail closed).
 */
export function currentVoiceAffect(
  rows: ReadonlyArray<ModalityConsentRow & { deploymentContext?: unknown }>,
): PackVoiceAffectInference | null {
  return strictestAccepted(
    rows.filter(
      (r) =>
        typeof r.deploymentContext === 'string' &&
        !VOICE_PROHIBITED.includes(r.deploymentContext) &&
        typeof r.manifest === 'object' &&
        r.manifest !== null &&
        voiceContextRefusal(r.manifest as DomainPackManifest, r.deploymentContext) === null,
    ),
    (section) => section.voiceAffectInference,
  );
}

/** The accepted declaration with the shortest retention across installed packs. */
function strictestAccepted<T extends { retentionDays: number }>(
  rows: ReadonlyArray<ModalityConsentRow>,
  pick: (section: ModalityConsentSection) => T | undefined,
): T | null {
  let best: T | null = null;
  for (const row of rows) {
    try {
      if (typeof row.manifest !== 'object' || row.manifest === null) continue;
      const section = declaredModalitySection(row.manifest as DomainPackManifest);
      const declared = section ? pick(section) : undefined;
      if (!section || !declared || row.acceptedModalities !== true) continue;
      if (row.acceptedModalitiesChecksum !== modalitiesChecksum(section)) continue;
      if (!best || declared.retentionDays < best.retentionDays) best = declared;
    } catch {
      // Malformed manifest — not consent.
    }
  }
  return best;
}

/**
 * Decide whether this install/upgrade needs the `acceptModalities` flag —
 * mirrors mcpConsentRequired: re-consent on checksum change, carry-over
 * when the stored checksum matches. Returns the client-facing refusal
 * message (listing what the operator would accept), or null when consent
 * is granted or not required.
 */
export function modalityConsentRequired(opts: {
  packId: string;
  version: string;
  /** From {@link declaredModalitySection} — null = nothing declared. */
  declared: ModalityConsentSection | null;
  accepted: boolean | undefined;
  /** Prior row state — pass false/null on a fresh install. */
  priorAccepted: boolean;
  priorChecksum: string | null;
}): string | null {
  const checksum = modalitiesChecksum(opts.declared);
  if (!checksum || !opts.declared) return null; // nothing declared — inert
  if (opts.accepted === true) return null;
  if (opts.priorAccepted && opts.priorChecksum === checksum) return null;
  const names = [
    ...opts.declared.modalities,
    ...(opts.declared.processors ?? []).map((processor) => processor.modality),
  ]
    .filter((name, index, all) => all.indexOf(name) === index)
    .join(', ');
  const rawNote =
    opts.declared.rawEvidence !== undefined ? '; declares the raw-evidence capability' : '';
  const affect = opts.declared.affectInference;
  const affectNote = affect
    ? `; infers how a person feels from their words (kept ${String(affect.retentionDays)} days, each person's own consent required)`
    : '';
  const safety = opts.declared.safetyMonitoring;
  const voiceNote = opts.declared.voiceAffectInference
    ? `; infers arousal from people's VOICE (biometric emotion recognition, high-risk under the EU AI Act; kept ${String(opts.declared.voiceAffectInference.retentionDays)} days)`
    : '';
  const safetyNote = safety
    ? `; reads people's words for a risk of suicide or self-harm (basis ${safety.basis}, kept ${String(safety.retentionDays)} days)`
    : '';
  return (
    `pack "${opts.packId}" v${opts.version} declares non-text modality ` +
    `processing (${names || 'none'})${rawNote}${affectNote}${safetyNote}${voiceNote}. ` +
    `Review the declaration and repeat the install with acceptModalities: true.`
  );
}
