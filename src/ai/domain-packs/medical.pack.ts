import type { DomainPackManifest } from './manifest';

/**
 * Industry Domain Pack: medical / clinical pharmacology. A DISTRIBUTABLE pack
 * (installed per-tenant from `packs/medical.pack.json`, NOT in BUILTIN_PACKS).
 * Scoped to DRUG / TREATMENT ontology (indications, dosing, interactions,
 * contraindications) — not patient records — so its predicates are piiClass
 * 'none'. Ships an extractionProfile + eval fixtures + memoryModel
 * (prescription / approval lifecycles, attention + retention hints, a recency
 * rule for dosage claims and a corroboration rule for contraindications).
 *
 * As of 0.3.0 the memoryModel also carries a MEDIA CONTRACT: imaging and
 * document scans as input modalities, the core capabilities the Evidence
 * Plane can actually run, and NO raw-evidence declaration — clinical
 * images never serve raw. 0.4.0 adds `ocr` now that a local OCR processor
 * exists: a scan carries its findings as pixels, and reading them is the
 * only way this pack's predicates ever see them.
 *
 * Bump `version` to update.
 */
export const MEDICAL_PACK: DomainPackManifest = {
  id: 'medical',
  version: '0.4.0',
  description:
    'Clinical pharmacology ontology — indications, dosing, routes, interactions, and contraindications of drugs/treatments, with a domain extraction profile and memory model.',
  predicates: [
    {
      localId: 'treats',
      displayLabel: 'treats',
      description: `TYPE   subject is a drug/treatment; value is a condition it is indicated for
ADMIT  text states what the drug is indicated for / treats ("indicated
       for hypertension", "treats type 2 diabetes")
VALUE  one condition per fact, verbatim ("hypertension")`,
      datatype: 'string',
      semantics: 'append_only',
      decayHalfLifeDays: null,
      piiClass: 'none',
      status: 'active',
    },
    {
      localId: 'dosed_at',
      displayLabel: 'dosed at',
      description: `TYPE   subject is a drug; value is a dosage
ADMIT  text states the dose/strength/frequency ("500 mg twice daily",
       "10 mg once daily")
VALUE  the dosage, verbatim ("500 mg twice daily")`,
      datatype: 'string',
      semantics: 'single_active',
      decayHalfLifeDays: null,
      piiClass: 'none',
      status: 'active',
    },
    {
      localId: 'administered_via',
      displayLabel: 'administered via',
      description: `TYPE   subject is a drug; value is a route of administration
ADMIT  text states how the drug is given ("oral", "intravenous",
       "subcutaneous injection")
VALUE  the route, verbatim ("oral", "IV")`,
      datatype: 'string',
      semantics: 'single_active',
      decayHalfLifeDays: null,
      piiClass: 'none',
      status: 'active',
    },
    {
      localId: 'interacts_with',
      displayLabel: 'interacts with',
      description: `TYPE   subject is a drug; value is another drug/substance it interacts with
ADMIT  text states a drug-drug/drug-food interaction ("interacts with
       warfarin", "avoid with grapefruit")
VALUE  one interacting agent per fact, verbatim ("warfarin")`,
      datatype: 'string',
      semantics: 'append_only',
      decayHalfLifeDays: null,
      piiClass: 'none',
      status: 'active',
    },
    {
      localId: 'contraindicated_with',
      displayLabel: 'contraindicated with',
      description: `TYPE   subject is a drug; value is a condition/population it must not be used in
ADMIT  text states a contraindication ("contraindicated in pregnancy",
       "not for patients with renal impairment")
VALUE  one contraindication per fact, verbatim ("pregnancy")`,
      datatype: 'string',
      semantics: 'append_only',
      decayHalfLifeDays: null,
      piiClass: 'none',
      status: 'active',
    },
  ],
  extractionProfile: {
    guidance: `Clinical inputs describe DRUGS or TREATMENTS (not patients). Treat
the named drug/treatment as the SUBJECT entity. Prefer the medical__* predicates
for indications (medical__treats), dosing (medical__dosed_at), route
(medical__administered_via), interactions (medical__interacts_with), and
contraindications (medical__contraindicated_with). Copy conditions, doses,
routes, and interacting agents VERBATIM — "500 mg twice daily" not "twice a
day", "warfarin" not "blood thinner". Do NOT infer patient-specific facts; this
pack captures drug ontology, not clinical records.`,
    fewShot: [
      {
        text: 'Metformin is indicated for type 2 diabetes, dosed at 500 mg twice daily, taken orally.',
        note: "drug 'Metformin' → medical__treats='type 2 diabetes', medical__dosed_at='500 mg twice daily', medical__administered_via='orally'.",
      },
      {
        text: 'Warfarin interacts with aspirin and is contraindicated in pregnancy.',
        note: "drug 'Warfarin' → medical__interacts_with='aspirin', medical__contraindicated_with='pregnancy'.",
      },
      {
        text: 'Ceftriaxone is administered via intravenous infusion.',
        note: "drug 'Ceftriaxone' → medical__administered_via='intravenous infusion'.",
      },
    ],
  },
  // The domain perception contract (docs/domain-packs.md). Declarative data
  // only — consumed by MemoryModelReaderService for installed tenants.
  // The media section (modalities/processors/rawEvidence) is the consent
  // surface: installing this pack requires `acceptModalities: true`.
  memoryModel: {
    sceneSchemas: [
      {
        id: 'medication_review',
        description:
          'A medication review or reconciliation: current drugs, doses, and interactions of a treatment plan are checked and adjusted.',
        cues: ['medication review', 'reconciliation', 'dose adjusted', 'titration'],
      },
      {
        id: 'adverse_event',
        description:
          'An adverse event or safety report: a suspected reaction, interaction, or harm involving a drug is described.',
        cues: ['adverse event', 'side effect', 'reaction', 'pharmacovigilance'],
      },
    ],
    stateModels: [
      {
        id: 'prescription_lifecycle',
        subjectType: 'prescription',
        states: ['started', 'dose_changed', 'paused', 'discontinued'],
        transitions: [
          { from: 'started', to: 'dose_changed' },
          { from: 'dose_changed', to: 'dose_changed' },
          { from: 'started', to: 'paused' },
          { from: 'dose_changed', to: 'paused' },
          { from: 'paused', to: 'started' },
          { from: 'started', to: 'discontinued' },
          { from: 'dose_changed', to: 'discontinued' },
          { from: 'paused', to: 'discontinued' },
        ],
      },
      {
        id: 'approval_lifecycle',
        subjectType: 'drug',
        states: ['investigational', 'approved', 'restricted', 'withdrawn'],
        transitions: [
          { from: 'investigational', to: 'approved' },
          { from: 'approved', to: 'restricted' },
          { from: 'approved', to: 'withdrawn' },
          { from: 'restricted', to: 'withdrawn' },
        ],
      },
    ],
    attentionHints: [
      { cue: 'indicated for', prefer: ['treats'], zoom: ['facts'], weight: 0.6 },
      { cue: 'dose', prefer: ['dosed_at'], zoom: ['facts', 'episodes'], weight: 0.7 },
      { cue: 'mg', prefer: ['dosed_at'], zoom: ['facts'], weight: 0.6 },
      { cue: 'interacts', prefer: ['interacts_with'], zoom: ['facts'], weight: 0.7 },
      { cue: 'contraindicated', prefer: ['contraindicated_with'], zoom: ['facts'], weight: 0.7 },
      { cue: 'route', prefer: ['administered_via'], zoom: ['facts'], weight: 0.5 },
      {
        cue: 'titrated',
        prefer: ['dosed_at'],
        zoom: ['medication_review', 'facts'],
        weight: 0.6,
      },
    ],
    // Dosage claims must not serve stale (doses get titrated and superseded);
    // contraindication claims are safety-critical — want a second source.
    verificationRules: [
      { claimPattern: 'dose', requires: 'recency_check' },
      { claimPattern: 'contraindicated', requires: 'corroboration' },
    ],
    retentionHints: [
      { predicateOrScene: 'treats', hint: 'durable' },
      { predicateOrScene: 'interacts_with', hint: 'durable' },
      { predicateOrScene: 'contraindicated_with', hint: 'durable' },
      { predicateOrScene: 'dosed_at', hint: 'standard' },
      { predicateOrScene: 'administered_via', hint: 'standard' },
      { predicateOrScene: 'adverse_event', hint: 'durable' },
      { predicateOrScene: 'medication_review', hint: 'standard' },
    ],
    // ── Media contract (Evidence Plane) ─────────────────────────────────
    // Clinical evidence arrives as IMAGING (scan / X-ray photographs) and
    // as DOCUMENT scans of reports, alongside plain text. Only the two
    // capabilities the trusted core can actually run today are requested:
    // image metadata (image → caption) and document text extraction
    // (document → text). OCR / ASR / vision-caption are deliberately NOT
    // declared — no adapter is installed for them, so declaring one would
    // arm a capability that always denies at dispatch.
    modalities: ['text', 'image', 'document'],
    processors: [
      { id: 'image_metadata', modality: 'image', produces: ['caption'] },
      { id: 'document_text', modality: 'document', produces: ['text'] },
      // 0.4.0: a clinical scan, a photographed lab report, a discharge
      // summary faxed as a TIFF — all arrive as IMAGE bytes with no text
      // layer, so `document_text` never sees them and `image_metadata`
      // can only say "2480x3508 greyscale TIFF". The values, units and
      // drug names that this pack's predicates exist to hold are printed
      // on the page and nowhere else; without OCR they are unreadable.
      { id: 'image_ocr', modality: 'image', produces: ['ocr'] },
    ],
    // rawEvidence is DELIBERATELY ABSENT — the most conservative setting
    // the schema offers (the only other legal value is `{ serve: true }`;
    // omission is what denies). Clinical images are sensitive, so
    // gateRawEvidence (src/evidence/raw-evidence-gate.ts) refuses raw bytes and
    // signed URLs for this pack unconditionally: only recomputable derived
    // representations, never the original pixels, leave the plane.
  },
  evalFixtures: [
    {
      id: 'indication',
      description: 'the treated condition is extracted',
      text: 'Metformin is indicated for type 2 diabetes.',
      expect: { facts: [{ predicate: 'treats', objectIncludes: 'type 2 diabetes' }] },
    },
    {
      id: 'dose',
      description: 'the dosage is captured verbatim',
      text: 'Amoxicillin is dosed at 500 mg three times daily.',
      expect: { facts: [{ predicate: 'dosed_at', objectIncludes: '500 mg' }] },
    },
    {
      id: 'contraindication',
      description: 'a contraindication is captured',
      text: 'Isotretinoin is contraindicated in pregnancy.',
      expect: {
        facts: [{ predicate: 'contraindicated_with', objectIncludes: 'pregnancy' }],
      },
    },
    {
      id: 'route',
      description: 'the route of administration is captured',
      text: 'Ceftriaxone is administered via intravenous infusion.',
      expect: { facts: [{ predicate: 'administered_via', objectIncludes: 'intravenous' }] },
    },
    {
      id: 'interaction',
      description: 'an interacting agent is captured',
      text: 'Warfarin interacts with aspirin.',
      expect: { facts: [{ predicate: 'interacts_with', objectIncludes: 'aspirin' }] },
    },
    {
      id: 'dose-and-route',
      description: 'a compound dosing sentence yields both facts',
      text: 'Metformin is dosed at 500 mg twice daily, taken orally.',
      expect: {
        facts: [
          { predicate: 'dosed_at', objectIncludes: '500 mg' },
          { predicate: 'administered_via', objectIncludes: 'oral' },
        ],
      },
    },
  ],
};
