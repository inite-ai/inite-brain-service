#!/usr/bin/env -S npx ts-node -T
/**
 * build-openapi — assemble the OpenAPI 3.1 document for the PLATFORM
 * surface.
 *
 * ── THE SELECTION RULE ────────────────────────────────────────────────
 * The service serves ~192 route handlers across ~59 controllers; this
 * document publishes far fewer, and the cut is deliberate. A route is
 * PUBLISHED when it is part of the contract an integrator codes
 * against:
 *
 *   • the memory core — declared-fact ingest, search, multi-hop search,
 *     synthesize, the entity read surface, fact reads + provenance +
 *     retraction, belief reads, the rolling user profile;
 *   • the Domain Pack registry, its marketplace, and tenant pack admin
 *     (`/v1/admin/packs*`, `/v1/admin/registry/*`) — "admin" in the
 *     PATH, but tenant self-service, not operator ops;
 *   • the document pipeline and the external-indexer work protocol;
 *   • the raw-substrate driver (episodes, subscriptions, projections);
 *   • the evidence substrate (ingest, raw reads, sharing grants);
 *   • source-reputation reads.
 *
 * A route is EXCLUDED when it is not that:
 *
 *   • operator/ops surfaces — jobs, leases, DLQ, policy, predicates,
 *     stats, traces, calibration, migrations, scheduler, maintenance,
 *     GDPR cascades (POST /v1/entities/:id/forget) and everything else
 *     behind `brain:platform_admin`. These are indexed in docs/api.md
 *     and change with the operator playbook, not with an integration.
 *   • the admin BFF and its dynamic UI paths, the internal poller /
 *     changefeed surfaces, and health/metrics endpoints.
 *   • the MCP transport, `ALL /mcp/:companyId`. NOT AN OVERSIGHT, and
 *     please do not "fix" it: that route is JSON-RPC 2.0 over MCP
 *     Streamable HTTP, one URL carrying `initialize` / `tools/list` /
 *     `tools/call` messages whose shapes live in the MCP tool
 *     registrations (src/mcp/*-tools.ts), not in an HTTP method+path
 *     matrix. An OpenAPI `paths` block can only lie about it. MCP
 *     clients discover the surface through `tools/list`; humans read
 *     docs/mcp.md.
 *
 * ── SCHEMAS ───────────────────────────────────────────────────────────
 * components.schemas are GENERATED from the zod wire contracts under
 * src/contracts/ (zod v4 z.toJSONSchema over a registry, so nested
 * contracts become $refs). zod's default output is JSON Schema 2020-12,
 * which OpenAPI 3.1 accepts natively — no down-conversion. paths are
 * hand-written below against the controllers they document, but a
 * request/response BODY is never hand-written: it always $refs a zod
 * contract, and each contract is pinned to the DTO / service result
 * type it mirrors by a test/contracts-*.unit-spec.ts parity guard.
 *
 * The one sanctioned exception: `explain`-mode debug payloads (a search
 * hit's `breakdown`, a synthesis `decisionLog` entry, an ingest
 * `conflictExplanation`) are published as OPEN objects. They mirror
 * scorer/resolver internals that move with every retrieval lever, and
 * pinning them would publish a promise the engine never made.
 *
 * Output: docs/openapi.json (committed artifact, keys sorted so
 * regenerate-and-diff is deterministic), and the served copy,
 * brain-landing/public/openapi.json: the same document without the
 * operations declared `access: 'operator'` — the administration
 * surface under `/v1/admin/*`; the registry publishing operations there
 * are declared `publisher` and stay (see buildPublicOpenApiDocument).
 *
 * Run:
 *   pnpm openapi:build
 *
 * Drift gate: test/openapi-doc.unit-spec.ts re-builds the document and
 * asserts deep-equality with BOTH committed documents (docs/ and
 * brain-landing/public/ — see FULL_PATH, PUBLIC_PATH).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import {
  DomainPackManifestSchema,
  PublisherResponseSchema,
  PublishPackRequestSchema,
  PublishPackResponseSchema,
  RegistryListResponseSchema,
  RegistryManifestResponseSchema,
  RegistryPackSummarySchema,
  RegistryVersionSchema,
  RegistryVersionsResponseSchema,
  YankPackRequestSchema,
  YankPackResponseSchema,
} from '../src/contracts/registry/registry.schema';
import {
  CheckoutRequestSchema,
  CheckoutResponseSchema,
  DisplayPriceSchema,
  FeatureResponseSchema,
  PackPricingResponseSchema,
  PaymentRequiredHintSchema,
  PublisherProfileSchema,
  SetPricingRequestSchema,
  UpsertPublisherProfileRequestSchema,
} from '../src/contracts/registry/marketplace.schema';
import {
  AvailablePackSchema,
  InstalledPackSchema,
  InstallFromRegistryRequestSchema,
  InstallPackRequestSchema,
  InstallPackResponseSchema,
  PackEvalFixtureResultSchema,
  PackEvalReportSchema,
  PacksListResponseSchema,
  UninstallPackResponseSchema,
} from '../src/contracts/admin/packs.schema';
import {
  PublicDeclaredSourceSchema,
  PublicSourceDetailResponseSchema,
  PublicSourceSummarySchema,
  PublicSourcesListResponseSchema,
  SOURCE_TYPES,
  SourceHistoryRowSchema,
  TrustScopeRowSchema,
} from '../src/contracts/sources/sources.schema';
import {
  CreateSourceConnectionRequestSchema,
  SourceConnectionSchema,
  SourceConnectionsListResponseSchema,
  SourceCatalogResponseSchema,
  SourceItemSchema,
  SourceItemsListResponseSchema,
  SourceSyncSummarySchema,
  SyncNowRequestSchema,
  SyncNowResponseSchema,
  SourceConnectionStatsSchema,
  SourceRunsResponseSchema,
  SourceItemInspectResponseSchema,
  SourcePrincipalLinkRequestSchema,
  SourcePrincipalsResponseSchema,
  SourceAgentsResponseSchema,
  BrowseResponseSchema,
  SourceOAuthStartRequestSchema,
  SourceOAuthStartResponseSchema,
  SourceOAuthMcpStartRequestSchema,
  SourceOAuthMcpStartResponseSchema,
  SourceOAuthGrantsResponseSchema,
  RevokeGrantResponseSchema,
  PushRecordsRequestSchema,
  PushRecordsResponseSchema,
  RecordsPreviewRequestSchema,
  MappingAssistRequestSchema,
  MappingAssistResponseSchema,
  RecordsPreviewResponseSchema,
  WebhookSetupRequestSchema,
  WebhookSetupResponseSchema,
  WebhookReceiptSchema,
  AgentInventorySchema,
  AgentConnectionsListResponseSchema,
  AgentDeltasRequestSchema,
  AgentDeltasResponseSchema,
  AgentItemResponseSchema,
  BeginAgentRunRequestSchema,
  BeginAgentRunResponseSchema,
  FetchedItemWireSchema,
  FinishAgentRunRequestSchema,
  UpdateSourceConnectionRequestSchema,
} from '../src/contracts/source-plane/source-plane.schema';
import {
  ClaimWorkResponseSchema,
  FailWorkResponseSchema,
  HeartbeatWorkResponseSchema,
  IndexerWorkItemSchema,
  IndexerWorkListResponseSchema,
  WorkContentChunkSchema,
  WorkContentResponseSchema,
} from '../src/contracts/indexer/indexer-work.schema';
import {
  IndexerCandidateTotalsSchema,
  IndexerExternalHealthSchema,
  IndexerOverviewListResponseSchema,
  IndexerOverviewSchema,
  IndexerRunListResponseSchema,
  IndexerRunStatsSchema,
  IndexerRunSummarySchema,
  IndexerRunTotalsSchema,
  IndexerWindowSchema,
} from '../src/contracts/indexer/indexer-operator.schema';
import {
  CandidateSchema,
  CommitCountsSchema,
  DocumentCandidatesResponseSchema,
  DocumentChunkSchema,
  DocumentContextRefSchema,
  DocumentResponseSchema,
  FailWorkRequestSchema,
  GroundingDropSchema,
  HeartbeatWorkRequestSchema,
  IngestDocumentAsyncResponseSchema,
  IngestDocumentRequestSchema,
  IngestDocumentSyncResponseSchema,
  SubmitCandidatesRequestSchema,
  SubmitCandidatesResponseSchema,
  SubmittedEntitySchema,
  SubmittedFactSchema,
  SubmittedRelationSchema,
} from '../src/contracts/documents/documents.schema';
import {
  CreateEpisodeSubscriptionRequestSchema,
  CreateEpisodeSubscriptionResponseSchema,
  DeleteEpisodeSubscriptionResponseSchema,
  EpisodeSubscriptionRowSchema,
  EpisodeSubscriptionsListResponseSchema,
  EpisodesAvailableEventSchema,
  EpisodesListResponseSchema,
  EpisodeWireSchema,
  ProjectionRowSchema,
  ProjectionsListResponseSchema,
  RebuildProjectionRequestSchema,
  RebuildProjectionResponseSchema,
} from '../src/contracts/episodes/driver.schema';
import { BatchOutcomeSchema } from '../src/contracts/common/batch-outcome.schema';
import {
  RateStrategyRequestSchema,
  RatedStrategySchema,
  RecallStrategiesRequestSchema,
  RecallStrategiesResponseSchema,
  RecalledStrategySchema,
  RecordExperienceRequestSchema,
  RecordedExperienceSchema,
} from '../src/contracts/experience/experience.schema';
import {
  FindingsResponseSchema,
  PromoteRequestSchema,
  PromoteResponseSchema,
  RunFindingSchema,
  RunSchema,
  StartRunRequestSchema,
} from '../src/contracts/runs/runs.schema';
import {
  FactProvenanceEpisodeSchema,
  FactProvenanceResponseSchema,
  FactReadResponseSchema,
  RetractedBySchema,
  RetractFactRequestSchema,
  RetractFactResponseSchema,
} from '../src/contracts/facts/facts.schema';
import {
  ConflictExplanationSchema,
  EntityRefSchema,
  FactSourceSchema,
  IngestFactRequestSchema,
  IngestFactResponseSchema,
  IngestMentionRequestSchema,
  IngestMentionResponseSchema,
  KnownEntitySchema,
  MentionContextRefSchema,
  SourceEvidenceSchema,
} from '../src/contracts/ingest/ingest.schema';
import {
  MemoryFileDeleteResponseSchema,
  MemoryFileListRequestSchema,
  MemoryFileListResponseSchema,
  MemoryFileReadRequestSchema,
  MemoryFileRenameRequestSchema,
  MemoryFileSchema,
  MemoryFileWriteRequestSchema,
} from '../src/contracts/memory-files/memory-files.schema';
import {
  ScoreBreakdownSchema,
  SearchFactSchema,
  SearchHitSchema,
  SearchRequestSchema,
  SearchResponseSchema,
} from '../src/contracts/search/search.schema';
import {
  HopOutcomeSchema,
  HopPlanSchema,
  MultiHopRequestSchema,
  MultiHopResponseSchema,
} from '../src/contracts/search/multi-hop.schema';
import {
  CitationSchema,
  DecisionLogEntrySchema,
  EvidenceCitationSchema,
  SynthesisReasonSchema,
  SynthesizeRequestSchema,
  SynthesizeResponseSchema,
  TokenUsageSchema,
} from '../src/contracts/synthesize/synthesize.schema';
import {
  ConnectionEdgeSchema,
  ConnectionNeighbourSchema,
  EntityAutocompleteResponseSchema,
  EntityAutocompleteSuggestionSchema,
  EntityConnectionsResponseSchema,
  EntityProfileFactSchema,
  EntityProfileResponseSchema,
  EntityTimelineResponseSchema,
  TimelineRecordedEventSchema,
  TimelineRetractedEventSchema,
} from '../src/contracts/entities/entities.schema';
import {
  BeliefReadResponseSchema,
  BeliefsListResponseSchema,
} from '../src/contracts/beliefs/beliefs.schema';
import {
  SceneReadResponseSchema,
  ScenesListResponseSchema,
} from '../src/contracts/scenes/scenes.schema';
import {
  ApiKeySummarySchema,
  IssueKeyRequestSchema,
  IssuedKeyResponseSchema,
  KeyListResponseSchema,
  RevokeKeyResponseSchema,
} from '../src/contracts/keys/keys.schema';
import {
  ProfileFactSchema,
  ProfileSectionSchema,
  UserProfileResponseSchema,
} from '../src/contracts/users/user-profile.schema';
import { EvidenceRawUrlResponseSchema } from '../src/contracts/evidence/raw.schema';
import {
  AffectBeliefSchema,
  AffectContestResponseSchema,
  AffectEraseResponseSchema,
  AffectExportResponseSchema,
  AffectFactSchema,
  AffectObservationSchema,
  ConsentListResponseSchema,
  ConsentResponseSchema,
  ConsentRevokeResponseSchema,
  RecordConsentRequestSchema,
  AgeResponseSchema,
  SetAgeRequestSchema,
  SetAgeResponseSchema,
  SetGuardianRequestSchema,
  RemoveGuardianResponseSchema,
  RiskSignalSchema,
  SafetyEventSchema,
  RecordSafetyEventRequestSchema,
  SafetyEventListResponseSchema,
  SafetyReportResponseSchema,
} from '../src/contracts/users/affect.schema';
import {
  EvidenceGrantRowSchema,
  EvidenceGrantsListResponseSchema,
  GrantEvidenceAccessRequestSchema,
  GrantEvidenceAccessResponseSchema,
  RevokeEvidenceGrantResponseSchema,
} from '../src/contracts/evidence/grants.schema';
import {
  EvidenceFragmentLocatorSchema,
  IngestEvidenceAssetRequestSchema,
  IngestEvidenceAssetResponseSchema,
  IngestEvidenceFragmentResultSchema,
  IngestEvidenceFragmentSchema,
  UploadEvidenceBlobResponseSchema,
} from '../src/contracts/evidence/evidence-ingest.schema';
import {
  EVIDENCE_UPLOAD_MEDIA_TYPES,
  EVIDENCE_UPLOAD_MEDIA_TYPES_FLAT,
} from '../src/evidence/upload-media-types';
import { EVIDENCE_MODALITIES } from '../src/common/evidence-taxonomy';
import { MEDIA_PII_CLASSES } from '../src/common/media-pii';

type Json = Record<string, unknown>;

/* ------------------------------------------------------------------ *
 * components.schemas — generated from the zod contracts.
 * ------------------------------------------------------------------ */

/** Every zod contract exposed as a named component. Nested contracts
 *  listed here become `$ref`s inside their parents. */
const ZOD_COMPONENTS: Record<string, z.ZodType> = {
  // --- experience memory for client agents (src/contracts/experience, #1059)
  RecordExperienceRequest: RecordExperienceRequestSchema,
  RecordedExperience: RecordedExperienceSchema,
  RecallStrategiesRequest: RecallStrategiesRequestSchema,
  RecalledStrategy: RecalledStrategySchema,
  RecallStrategiesResponse: RecallStrategiesResponseSchema,
  RateStrategyRequest: RateStrategyRequestSchema,
  RatedStrategy: RatedStrategySchema,
  // --- per-run memory (src/contracts/runs/runs.schema.ts, #1043)
  StartRunRequest: StartRunRequestSchema,
  Run: RunSchema,
  PromoteRequest: PromoteRequestSchema,
  PromoteResponse: PromoteResponseSchema,
  RunFinding: RunFindingSchema,
  RunFindingsResponse: FindingsResponseSchema,
  // --- global pack registry (src/contracts/registry/registry.schema.ts)
  DomainPackManifest: DomainPackManifestSchema,
  PublishPackRequest: PublishPackRequestSchema,
  PublishPackResponse: PublishPackResponseSchema,
  RegistryListResponse: RegistryListResponseSchema,
  RegistryManifestResponse: RegistryManifestResponseSchema,
  RegistryPackSummary: RegistryPackSummarySchema,
  RegistryVersion: RegistryVersionSchema,
  RegistryVersionsResponse: RegistryVersionsResponseSchema,
  YankPackRequest: YankPackRequestSchema,
  YankPackResponse: YankPackResponseSchema,
  PublisherResponse: PublisherResponseSchema,
  // --- registry marketplace (src/contracts/registry/marketplace.schema.ts)
  CheckoutRequest: CheckoutRequestSchema,
  CheckoutResponse: CheckoutResponseSchema,
  DisplayPrice: DisplayPriceSchema,
  FeatureResponse: FeatureResponseSchema,
  PackPricingResponse: PackPricingResponseSchema,
  PaymentRequiredHint: PaymentRequiredHintSchema,
  PublisherProfile: PublisherProfileSchema,
  SetPricingRequest: SetPricingRequestSchema,
  UpsertPublisherProfileRequest: UpsertPublisherProfileRequestSchema,
  // --- tenant pack admin (src/contracts/admin/packs.schema.ts)
  AvailablePack: AvailablePackSchema,
  InstalledPack: InstalledPackSchema,
  InstallFromRegistryRequest: InstallFromRegistryRequestSchema,
  InstallPackRequest: InstallPackRequestSchema,
  InstallPackResponse: InstallPackResponseSchema,
  PackEvalFixtureResult: PackEvalFixtureResultSchema,
  PackEvalReport: PackEvalReportSchema,
  PacksListResponse: PacksListResponseSchema,
  UninstallPackResponse: UninstallPackResponseSchema,
  // --- document pipeline (src/contracts/documents/documents.schema.ts)
  Candidate: CandidateSchema,
  CommitCounts: CommitCountsSchema,
  DocumentCandidatesResponse: DocumentCandidatesResponseSchema,
  DocumentChunk: DocumentChunkSchema,
  DocumentContextRef: DocumentContextRefSchema,
  DocumentResponse: DocumentResponseSchema,
  GroundingDrop: GroundingDropSchema,
  IngestDocumentAsyncResponse: IngestDocumentAsyncResponseSchema,
  IngestDocumentRequest: IngestDocumentRequestSchema,
  IngestDocumentSyncResponse: IngestDocumentSyncResponseSchema,
  SubmitCandidatesRequest: SubmitCandidatesRequestSchema,
  SubmitCandidatesResponse: SubmitCandidatesResponseSchema,
  SubmittedEntity: SubmittedEntitySchema,
  SubmittedFact: SubmittedFactSchema,
  SubmittedRelation: SubmittedRelationSchema,
  // --- source reputation reads (src/contracts/sources/sources.schema.ts)
  PublicDeclaredSource: PublicDeclaredSourceSchema,
  PublicSourceDetailResponse: PublicSourceDetailResponseSchema,
  PublicSourceSummary: PublicSourceSummarySchema,
  PublicSourcesListResponse: PublicSourcesListResponseSchema,
  SourceHistoryRow: SourceHistoryRowSchema,
  TrustScopeRow: TrustScopeRowSchema,
  // --- source plane operator surface (src/contracts/source-plane/…)
  SourceConnection: SourceConnectionSchema,
  SourceConnectionsListResponse: SourceConnectionsListResponseSchema,
  SourceCatalogResponse: SourceCatalogResponseSchema,
  CreateSourceConnectionRequest: CreateSourceConnectionRequestSchema,
  UpdateSourceConnectionRequest: UpdateSourceConnectionRequestSchema,
  SourceItem: SourceItemSchema,
  SourceItemsListResponse: SourceItemsListResponseSchema,
  SourceSyncSummary: SourceSyncSummarySchema,
  SyncNowRequest: SyncNowRequestSchema,
  SyncNowResponse: SyncNowResponseSchema,
  SourceConnectionStats: SourceConnectionStatsSchema,
  SourceRunsResponse: SourceRunsResponseSchema,
  SourceItemInspectResponse: SourceItemInspectResponseSchema,
  SourcePrincipalsResponse: SourcePrincipalsResponseSchema,
  SourcePrincipalLinkRequest: SourcePrincipalLinkRequestSchema,
  SourceAgentsResponse: SourceAgentsResponseSchema,
  BrowseResponse: BrowseResponseSchema,
  SourceOAuthStartRequest: SourceOAuthStartRequestSchema,
  SourceOAuthStartResponse: SourceOAuthStartResponseSchema,
  SourceOAuthMcpStartRequest: SourceOAuthMcpStartRequestSchema,
  SourceOAuthMcpStartResponse: SourceOAuthMcpStartResponseSchema,
  SourceOAuthGrantsResponse: SourceOAuthGrantsResponseSchema,
  RevokeGrantResponse: RevokeGrantResponseSchema,
  PushRecordsRequest: PushRecordsRequestSchema,
  PushRecordsResponse: PushRecordsResponseSchema,
  RecordsPreviewRequest: RecordsPreviewRequestSchema,
  RecordsPreviewResponse: RecordsPreviewResponseSchema,
  MappingAssistRequest: MappingAssistRequestSchema,
  MappingAssistResponse: MappingAssistResponseSchema,
  WebhookSetupRequest: WebhookSetupRequestSchema,
  WebhookSetupResponse: WebhookSetupResponseSchema,
  WebhookReceipt: WebhookReceiptSchema,
  AgentInventory: AgentInventorySchema,
  AgentConnectionsListResponse: AgentConnectionsListResponseSchema,
  AgentDeltasRequest: AgentDeltasRequestSchema,
  AgentDeltasResponse: AgentDeltasResponseSchema,
  AgentItemResponse: AgentItemResponseSchema,
  BeginAgentRunRequest: BeginAgentRunRequestSchema,
  BeginAgentRunResponse: BeginAgentRunResponseSchema,
  FetchedItemWire: FetchedItemWireSchema,
  FinishAgentRunRequest: FinishAgentRunRequestSchema,
  // --- external-indexer work discovery (src/contracts/indexer/…)
  ClaimWorkResponse: ClaimWorkResponseSchema,
  FailWorkRequest: FailWorkRequestSchema,
  FailWorkResponse: FailWorkResponseSchema,
  HeartbeatWorkRequest: HeartbeatWorkRequestSchema,
  HeartbeatWorkResponse: HeartbeatWorkResponseSchema,
  IndexerWorkItem: IndexerWorkItemSchema,
  IndexerWorkListResponse: IndexerWorkListResponseSchema,
  WorkContentChunk: WorkContentChunkSchema,
  WorkContentResponse: WorkContentResponseSchema,
  // --- indexer operator view (src/contracts/indexer/indexer-operator.schema.ts)
  IndexerCandidateTotals: IndexerCandidateTotalsSchema,
  IndexerExternalHealth: IndexerExternalHealthSchema,
  IndexerOverview: IndexerOverviewSchema,
  IndexerOverviewListResponse: IndexerOverviewListResponseSchema,
  IndexerRunListResponse: IndexerRunListResponseSchema,
  IndexerRunStats: IndexerRunStatsSchema,
  IndexerRunSummary: IndexerRunSummarySchema,
  IndexerRunTotals: IndexerRunTotalsSchema,
  IndexerWindow: IndexerWindowSchema,
  // --- raw-substrate driver (src/contracts/episodes/driver.schema.ts)
  EpisodeWire: EpisodeWireSchema,
  EpisodesListResponse: EpisodesListResponseSchema,
  ProjectionRow: ProjectionRowSchema,
  ProjectionsListResponse: ProjectionsListResponseSchema,
  RebuildProjectionRequest: RebuildProjectionRequestSchema,
  RebuildProjectionResponse: RebuildProjectionResponseSchema,
  // --- shared batch terminal status (src/contracts/common/batch-outcome.schema.ts)
  BatchOutcome: BatchOutcomeSchema,
  CreateEpisodeSubscriptionRequest: CreateEpisodeSubscriptionRequestSchema,
  CreateEpisodeSubscriptionResponse: CreateEpisodeSubscriptionResponseSchema,
  EpisodeSubscriptionRow: EpisodeSubscriptionRowSchema,
  EpisodeSubscriptionsListResponse: EpisodeSubscriptionsListResponseSchema,
  DeleteEpisodeSubscriptionResponse: DeleteEpisodeSubscriptionResponseSchema,
  EpisodesAvailableEvent: EpisodesAvailableEventSchema,
  // --- fact read + provenance + retraction (src/contracts/facts/…)
  FactReadResponse: FactReadResponseSchema,
  FactProvenanceEpisode: FactProvenanceEpisodeSchema,
  FactProvenanceResponse: FactProvenanceResponseSchema,
  RetractedBy: RetractedBySchema,
  RetractFactRequest: RetractFactRequestSchema,
  RetractFactResponse: RetractFactResponseSchema,
  // --- declared-fact ingest (src/contracts/ingest/ingest.schema.ts)
  EntityRef: EntityRefSchema,
  SourceEvidence: SourceEvidenceSchema,
  FactSource: FactSourceSchema,
  IngestFactRequest: IngestFactRequestSchema,
  IngestFactResponse: IngestFactResponseSchema,
  ConflictExplanation: ConflictExplanationSchema,
  // --- free-text ingest (src/contracts/ingest/ingest.schema.ts)
  MentionContextRef: MentionContextRefSchema,
  KnownEntity: KnownEntitySchema,
  IngestMentionRequest: IngestMentionRequestSchema,
  IngestMentionResponse: IngestMentionResponseSchema,
  // --- file-shaped memory (src/contracts/memory-files/memory-files.schema.ts)
  MemoryFile: MemoryFileSchema,
  MemoryFileReadRequest: MemoryFileReadRequestSchema,
  MemoryFileListRequest: MemoryFileListRequestSchema,
  MemoryFileListResponse: MemoryFileListResponseSchema,
  MemoryFileWriteRequest: MemoryFileWriteRequestSchema,
  MemoryFileRenameRequest: MemoryFileRenameRequestSchema,
  MemoryFileDeleteResponse: MemoryFileDeleteResponseSchema,
  // --- search (src/contracts/search/search.schema.ts)
  SearchRequest: SearchRequestSchema,
  SearchFact: SearchFactSchema,
  SearchHit: SearchHitSchema,
  SearchResponse: SearchResponseSchema,
  ScoreBreakdown: ScoreBreakdownSchema,
  // --- multi-hop search (src/contracts/search/multi-hop.schema.ts)
  MultiHopRequest: MultiHopRequestSchema,
  HopPlan: HopPlanSchema,
  HopOutcome: HopOutcomeSchema,
  MultiHopResponse: MultiHopResponseSchema,
  // --- synthesize (src/contracts/synthesize/synthesize.schema.ts)
  SynthesizeRequest: SynthesizeRequestSchema,
  SynthesizeResponse: SynthesizeResponseSchema,
  SynthesisReason: SynthesisReasonSchema,
  Citation: CitationSchema,
  EvidenceCitation: EvidenceCitationSchema,
  TokenUsage: TokenUsageSchema,
  DecisionLogEntry: DecisionLogEntrySchema,
  // --- entity read surface (src/contracts/entities/entities.schema.ts)
  EntityAutocompleteSuggestion: EntityAutocompleteSuggestionSchema,
  EntityAutocompleteResponse: EntityAutocompleteResponseSchema,
  EntityProfileFact: EntityProfileFactSchema,
  EntityProfileResponse: EntityProfileResponseSchema,
  TimelineRecordedEvent: TimelineRecordedEventSchema,
  TimelineRetractedEvent: TimelineRetractedEventSchema,
  EntityTimelineResponse: EntityTimelineResponseSchema,
  ConnectionNeighbour: ConnectionNeighbourSchema,
  ConnectionEdge: ConnectionEdgeSchema,
  EntityConnectionsResponse: EntityConnectionsResponseSchema,
  // --- belief reads (src/contracts/beliefs/beliefs.schema.ts)
  BeliefReadResponse: BeliefReadResponseSchema,
  BeliefsListResponse: BeliefsListResponseSchema,
  // --- scene reads (src/contracts/scenes/scenes.schema.ts)
  SceneReadResponse: SceneReadResponseSchema,
  ScenesListResponse: ScenesListResponseSchema,
  // --- self-serve API keys (src/contracts/keys/keys.schema.ts)
  ApiKeySummary: ApiKeySummarySchema,
  IssueKeyRequest: IssueKeyRequestSchema,
  IssuedKeyResponse: IssuedKeyResponseSchema,
  KeyListResponse: KeyListResponseSchema,
  RevokeKeyResponse: RevokeKeyResponseSchema,
  // --- rolling user profile (src/contracts/users/user-profile.schema.ts)
  ProfileFact: ProfileFactSchema,
  ProfileSection: ProfileSectionSchema,
  UserProfileResponse: UserProfileResponseSchema,
  // --- emotional data + consents (src/contracts/users/affect.schema.ts, #909)
  AffectFact: AffectFactSchema,
  AffectBelief: AffectBeliefSchema,
  AffectObservation: AffectObservationSchema,
  AffectExportResponse: AffectExportResponseSchema,
  AffectEraseResponse: AffectEraseResponseSchema,
  AffectContestResponse: AffectContestResponseSchema,
  RecordConsentRequest: RecordConsentRequestSchema,
  ConsentResponse: ConsentResponseSchema,
  ConsentListResponse: ConsentListResponseSchema,
  ConsentRevokeResponse: ConsentRevokeResponseSchema,
  AgeResponse: AgeResponseSchema,
  SetAgeRequest: SetAgeRequestSchema,
  SetAgeResponse: SetAgeResponseSchema,
  SetGuardianRequest: SetGuardianRequestSchema,
  RemoveGuardianResponse: RemoveGuardianResponseSchema,
  RiskSignal: RiskSignalSchema,
  SafetyEvent: SafetyEventSchema,
  RecordSafetyEventRequest: RecordSafetyEventRequestSchema,
  SafetyEventListResponse: SafetyEventListResponseSchema,
  SafetyReportResponse: SafetyReportResponseSchema,
  // --- raw-evidence read gateway (src/contracts/evidence/raw.schema.ts)
  EvidenceRawUrlResponse: EvidenceRawUrlResponseSchema,
  // --- evidence sharing (src/contracts/evidence/grants.schema.ts)
  GrantEvidenceAccessRequest: GrantEvidenceAccessRequestSchema,
  GrantEvidenceAccessResponse: GrantEvidenceAccessResponseSchema,
  EvidenceGrantRow: EvidenceGrantRowSchema,
  EvidenceGrantsListResponse: EvidenceGrantsListResponseSchema,
  RevokeEvidenceGrantResponse: RevokeEvidenceGrantResponseSchema,
  // --- evidence ingest (src/contracts/evidence/evidence-ingest.schema.ts)
  EvidenceFragmentLocator: EvidenceFragmentLocatorSchema,
  IngestEvidenceFragment: IngestEvidenceFragmentSchema,
  IngestEvidenceAssetRequest: IngestEvidenceAssetRequestSchema,
  IngestEvidenceFragmentResult: IngestEvidenceFragmentResultSchema,
  IngestEvidenceAssetResponse: IngestEvidenceAssetResponseSchema,
  UploadEvidenceBlobResponse: UploadEvidenceBlobResponseSchema,
};

function generateComponentSchemas(): Json {
  const registry = z.registry<{ id: string }>();
  for (const [id, schema] of Object.entries(ZOD_COMPONENTS)) {
    registry.add(schema, { id });
  }
  const { schemas } = z.toJSONSchema(registry, {
    uri: (id) => `#/components/schemas/${id}`,
  });
  const out: Json = {};
  for (const [id, schema] of Object.entries(schemas)) {
    // $schema/$id are legal but redundant inside components (3.1 defaults
    // to the 2020-12 dialect; the component key is the identity).
    const { $schema, $id, ...clean } = schema as Json;
    void $schema;
    void $id;
    out[id] = clean;
  }
  // RFC 9457 problem details (all-exceptions.filter.ts), with the Nest
  // envelope it replaced kept as extension members. Hand-written: it is
  // the filter's shape, not a zod contract.
  out.ErrorResponse = {
    type: 'object',
    description:
      'RFC 9457 problem details (application/problem+json). statusCode, message and error are the earlier envelope, kept for existing clients.',
    properties: {
      type: { type: 'string', description: "'about:blank': the status says what went wrong" },
      title: { type: 'string', description: 'The HTTP status phrase' },
      status: { type: 'integer' },
      detail: { type: 'string' },
      instance: { type: 'string', description: 'The request path' },
      errors: { type: 'array', items: { type: 'string' }, description: 'Validation messages' },
      requestId: { type: 'string', description: 'Same as the x-request-id header' },
      statusCode: { type: 'integer' },
      message: {
        anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }],
      },
      error: { type: 'string' },
    },
    required: ['type', 'title', 'status', 'statusCode', 'message'],
  };
  out.FeatureDisabledResponse = {
    type: 'object',
    description:
      'Answered by every document-pipeline route while ' + 'DOCUMENT_INGEST_ENABLED is off.',
    properties: {
      error: { type: 'string', const: 'feature_disabled' },
      message: { type: 'string' },
    },
    required: ['error', 'message'],
  };
  return out;
}

/* ------------------------------------------------------------------ *
 * Small path-building helpers.
 * ------------------------------------------------------------------ */

const ref = (name: string): Json => ({
  $ref: `#/components/schemas/${name}`,
});
const errorRef = (name: string): Json => ({
  $ref: `#/components/responses/${name}`,
});

function jsonBody(schema: Json, description?: string): Json {
  return {
    required: true,
    ...(description ? { description } : {}),
    content: { 'application/json': { schema } },
  };
}

function jsonResponse(description: string, schema: Json): Json {
  return { description, content: { 'application/json': { schema } } };
}

function pathParam(name: string, description: string): Json {
  return {
    name,
    in: 'path',
    required: true,
    description,
    schema: { type: 'string' },
  };
}

function queryParam(name: string, description: string, schema?: Json): Json {
  return {
    name,
    in: 'query',
    required: false,
    description,
    schema: schema ?? { type: 'string' },
  };
}

/** The extension an operation carries its declared audience in. */
export const ACCESS_EXTENSION = 'x-inite-access';

interface OperationSpec {
  operationId: string;
  tag: string;
  summary: string;
  description: string;
  /**
   * Bearer-key scope the route's @RequireScopes guard demands; a list is
   * the any-of of @RequireAnyScope (any one of them is enough).
   */
  scope: string | readonly string[];
  /**
   * Who a `/v1/admin/*` route is for. `operator` marks the administration
   * surface: it is in docs/openapi.json and not in the served document
   * (see buildPublicOpenApiDocument). `publisher` marks what a pack
   * publisher calls with a `registry:publish` key: integrator-facing, and
   * served.
   */
  access?: 'operator' | 'publisher';
  parameters?: Json[];
  requestBody?: Json;
  responses: Json;
}

function scopeText(scope: string | readonly string[]): string {
  const list = typeof scope === 'string' ? [scope] : scope;
  return list.map((s) => `\`${s}\``).join(' or ');
}

function operation(spec: OperationSpec): Json {
  return {
    operationId: spec.operationId,
    tags: [spec.tag],
    summary: spec.summary,
    description: `${spec.description}\n\nRequired scope: ${scopeText(spec.scope)}.`,
    ...(spec.parameters ? { parameters: spec.parameters } : {}),
    ...(spec.requestBody ? { requestBody: spec.requestBody } : {}),
    responses: spec.responses,
    ...(spec.access ? { [ACCESS_EXTENSION]: spec.access } : {}),
  };
}

const AUTH_ERRORS: Json = {
  '401': errorRef('Unauthorized'),
  '403': errorRef('Forbidden'),
};
/** Everything behind the DOCUMENT_INGEST_ENABLED dark-launch flag. */
const FLAG_GATED: Json = { ...AUTH_ERRORS, '503': errorRef('FeatureDisabled') };

const FLAG_NOTE =
  'Part of the document pipeline — answers `503 feature_disabled` until ' +
  '`DOCUMENT_INGEST_ENABLED=1`.';

/* ------------------------------------------------------------------ *
 * paths — hand-written for the platform surface only.
 * ------------------------------------------------------------------ */

function registryPaths(): Json {
  return {
    '/v1/registry/packs': {
      get: operation({
        operationId: 'listRegistryPacks',
        tag: 'Registry',
        summary: 'Browse the global Domain Pack catalogue',
        description:
          'Lists published packs (latest installable version each). The ' +
          'catalogue is shared across all tenants; any authenticated key ' +
          'may browse. Source: src/registry/registry.controller.ts.',
        scope: 'brain:read',
        parameters: [
          queryParam('q', 'Substring match on pack id / description.'),
          queryParam('publisher', 'Filter by publisher id.'),
          queryParam('tag', 'Filter by keyword tag.'),
          queryParam('limit', 'Page size.', { type: 'integer' }),
          queryParam('offset', 'Page offset.', { type: 'integer' }),
        ],
        responses: {
          '200': jsonResponse('The catalogue page.', ref('RegistryListResponse')),
          ...AUTH_ERRORS,
        },
      }),
    },
    '/v1/registry/packs/{packId}': {
      get: operation({
        operationId: 'getRegistryPackVersions',
        tag: 'Registry',
        summary: "One pack's published version history",
        description:
          'All published versions of a pack, newest first, including ' + 'yanked ones (flagged).',
        scope: 'brain:read',
        parameters: [pathParam('packId', 'The pack id.')],
        responses: {
          '200': jsonResponse(
            'Version history (empty list when the pack is unknown).',
            ref('RegistryVersionsResponse'),
          ),
          ...AUTH_ERRORS,
        },
      }),
    },
    '/v1/registry/packs/{packId}/{version}': {
      get: operation({
        operationId: 'getRegistryPackManifest',
        tag: 'Registry',
        summary: 'Resolve one version to its full manifest',
        description:
          'Returns the full manifest body for install/inspection. ' +
          '`latest` is an alias for the latest non-yanked version.',
        scope: 'brain:read',
        parameters: [
          pathParam('packId', 'The pack id.'),
          pathParam('version', 'A published version, or `latest`.'),
        ],
        responses: {
          '200': jsonResponse('The resolved manifest.', ref('RegistryManifestResponse')),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
        },
      }),
    },
    '/v1/admin/registry/packs': {
      post: operation({
        access: 'publisher',
        operationId: 'publishRegistryPack',
        tag: 'Registry publishing',
        summary: 'Publish a pack version to the global registry',
        description:
          'Versions are immutable once published. Republishing an ' +
          'identical (packId, version, checksum) is idempotent ' +
          '(`created: false`); a different body for an existing version ' +
          'is rejected. Source: src/registry/admin-registry.controller.ts.',
        scope: 'registry:publish',
        requestBody: jsonBody(ref('PublishPackRequest')),
        responses: {
          '201': jsonResponse('Published (or already present).', ref('PublishPackResponse')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
          '409': errorRef('Conflict'),
        },
      }),
    },
    '/v1/admin/registry/packs/{packId}/{version}/yank': {
      post: operation({
        access: 'publisher',
        operationId: 'yankRegistryPack',
        tag: 'Registry publishing',
        summary: 'Yank a published version',
        description:
          'Marks a version as not-installable (existing installs keep ' +
          'working). The version stays visible in the history, flagged.',
        scope: 'registry:publish',
        parameters: [
          pathParam('packId', 'The pack id.'),
          pathParam('version', 'The published version to yank.'),
        ],
        requestBody: jsonBody(ref('YankPackRequest')),
        responses: {
          '201': jsonResponse('Yank state after the call.', ref('YankPackResponse')),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
        },
      }),
    },
    '/v1/admin/registry/packs/{packId}/{version}/unyank': {
      post: operation({
        access: 'publisher',
        operationId: 'unyankRegistryPack',
        tag: 'Registry publishing',
        summary: 'Restore a yanked version',
        description: 'Reverses a yank — the version becomes installable again.',
        scope: 'registry:publish',
        parameters: [
          pathParam('packId', 'The pack id.'),
          pathParam('version', 'The yanked version to restore.'),
        ],
        responses: {
          '201': jsonResponse('Yank state after the call.', ref('YankPackResponse')),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
        },
      }),
    },
    '/v1/registry/publishers/{publisher}': {
      get: operation({
        operationId: 'getRegistryPublisher',
        tag: 'Registry',
        summary: "A publisher's public page as JSON",
        description:
          'The publisher profile (when one was written — see PUT ' +
          '/v1/admin/registry/publishers/{publisher}) plus the ' +
          "publisher's catalogue entries. 404 only when the publisher " +
          'is entirely unknown (no profile AND no packs). ' +
          'Source: src/registry/registry.controller.ts.',
        scope: 'brain:read',
        parameters: [pathParam('publisher', 'The publisher id (trust-store key id).')],
        responses: {
          '200': jsonResponse('The publisher page.', ref('PublisherResponse')),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
        },
      }),
    },
  };
}

function marketplacePaths(): Json {
  return {
    '/v1/admin/registry/packs/{packId}/pricing': {
      put: operation({
        access: 'publisher',
        operationId: 'setRegistryPackPricing',
        tag: 'Marketplace',
        summary: 'Price a pack (publisher-owned)',
        description:
          'Marks the pack paid: ensures the billing product exists ' +
          '(entitlement key `domain_pack:<packId>`), mints a fresh ' +
          'immutable price, and stores the priceCode + display price in ' +
          'the instance-local registry meta. Only the company that ' +
          'published the pack may price it. Answers 400 while the ' +
          'billing integration is disabled. ' +
          'Source: src/registry/marketplace-admin.controller.ts.',
        scope: 'registry:publish',
        parameters: [pathParam('packId', 'The pack id.')],
        requestBody: jsonBody(ref('SetPricingRequest')),
        responses: {
          '200': jsonResponse('The pricing state.', ref('PackPricingResponse')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
        },
      }),
      delete: operation({
        access: 'publisher',
        operationId: 'clearRegistryPackPricing',
        tag: 'Marketplace',
        summary: 'Make a pack free again (publisher-owned)',
        description:
          'Clears the paid flag — installs stop requiring an ' +
          'entitlement. Billing products/prices are immutable and stay.',
        scope: 'registry:publish',
        parameters: [pathParam('packId', 'The pack id.')],
        responses: {
          '200': jsonResponse('The pricing state.', ref('PackPricingResponse')),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
        },
      }),
    },
    '/v1/admin/registry/packs/{packId}/feature': {
      post: operation({
        access: 'operator',
        operationId: 'featureRegistryPack',
        tag: 'Marketplace',
        summary: 'Feature a pack (hosting-operator curation)',
        description:
          'Surfaces the pack in the featured section on top of the ' +
          'catalogue listing and /registry/ui. Instance-local; never ' +
          'mirrored.',
        scope: 'registry:curate',
        parameters: [pathParam('packId', 'The pack id.')],
        responses: {
          '201': jsonResponse('The curation state.', ref('FeatureResponse')),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
        },
      }),
    },
    '/v1/admin/registry/packs/{packId}/unfeature': {
      post: operation({
        access: 'operator',
        operationId: 'unfeatureRegistryPack',
        tag: 'Marketplace',
        summary: 'Remove a pack from the featured section',
        description: 'Reverses a feature.',
        scope: 'registry:curate',
        parameters: [pathParam('packId', 'The pack id.')],
        responses: {
          '201': jsonResponse('The curation state.', ref('FeatureResponse')),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
        },
      }),
    },
    '/v1/admin/registry/publishers/{publisher}': {
      put: operation({
        access: 'publisher',
        operationId: 'upsertRegistryPublisherProfile',
        tag: 'Marketplace',
        summary: "Write a publisher's public profile",
        description:
          'Full-replace upsert. Writable ONLY by a company that has ' +
          'published at least one VERIFIED pack under the publisher id — ' +
          'the ed25519 signature validated against the hosting ' +
          "instance's trust store is what ties a company to the " +
          'publisher name (403 otherwise).',
        scope: 'registry:publish',
        parameters: [pathParam('publisher', 'The publisher id (trust-store key id).')],
        requestBody: jsonBody(ref('UpsertPublisherProfileRequest')),
        responses: {
          '200': jsonResponse('The stored profile.', ref('PublisherProfile')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
        },
      }),
    },
    '/v1/admin/registry/packs/{packId}/checkout': {
      post: operation({
        access: 'operator',
        operationId: 'createRegistryPackCheckout',
        tag: 'Marketplace',
        summary: 'Start a hosted checkout for a paid pack',
        description:
          'Creates a billing checkout session for the BUYING tenant ' +
          "(the caller's company is the billing userId). Open " +
          '`checkoutUrl`, pay, then retry ' +
          'POST /v1/admin/packs/from-registry — the 402 hint on that ' +
          'route points here. Answers 400 for a free pack or while the ' +
          'billing integration is disabled. An `idempotency-key` header ' +
          'is forwarded to billing so client retries collapse into one ' +
          'order. Throttled to 10 requests/min per credential.',
        scope: 'brain:admin',
        parameters: [pathParam('packId', 'The paid pack id.')],
        requestBody: jsonBody(ref('CheckoutRequest')),
        responses: {
          '201': jsonResponse('The checkout session.', ref('CheckoutResponse')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
          '429': errorRef('TooManyRequests'),
          '502': errorRef('BadGateway'),
          '503': errorRef('BillingUnavailable'),
        },
      }),
    },
  };
}

function packsAdminPaths(): Json {
  return {
    '/v1/admin/packs': {
      get: operation({
        access: 'operator',
        operationId: 'listDomainPacks',
        tag: 'Domain Packs',
        summary: 'List available + installed packs for this tenant',
        description:
          'Builtin packs are globally available and cannot be installed ' +
          'or uninstalled here. Source: src/admin/admin-packs.controller.ts.',
        scope: 'brain:admin',
        responses: {
          '200': jsonResponse('Available and installed packs.', ref('PacksListResponse')),
          ...AUTH_ERRORS,
        },
      }),
      post: operation({
        access: 'operator',
        operationId: 'installDomainPack',
        tag: 'Domain Packs',
        summary: 'Install a pack manifest into this tenant',
        description:
          'Validates and installs a community / custom manifest, seeding ' +
          'its predicates. `expectedChecksum` pins the exact content.',
        scope: 'brain:admin',
        requestBody: jsonBody(ref('InstallPackRequest')),
        responses: {
          '201': jsonResponse('Installed.', ref('InstallPackResponse')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
        },
      }),
    },
    '/v1/admin/packs/from-registry': {
      post: operation({
        access: 'operator',
        operationId: 'installDomainPackFromRegistry',
        tag: 'Domain Packs',
        summary: 'Install a pack from the global registry',
        description:
          'Resolves the manifest (latest non-yanked, or a pinned version) ' +
          'and installs it with the registry checksum pinned — the ' +
          'installed content is exactly what the registry served. A PAID ' +
          'pack without an active `domain_pack:<packId>` entitlement ' +
          'answers 402 with a self-describing hint (the checkout route ' +
          'to call, then retry); while the billing service is ' +
          'unreachable, paid installs fail CLOSED with 503.',
        scope: 'brain:admin',
        requestBody: jsonBody(ref('InstallFromRegistryRequest')),
        responses: {
          '201': jsonResponse('Installed.', ref('InstallPackResponse')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
          '402': jsonResponse(
            'Paid pack, no entitlement — purchase via the checkout ' +
              'route in the hint, then retry.',
            ref('PaymentRequiredHint'),
          ),
          '404': errorRef('NotFound'),
          '502': errorRef('BadGateway'),
          '503': errorRef('BillingUnavailable'),
        },
      }),
    },
    '/v1/admin/packs/{packId}': {
      delete: operation({
        access: 'operator',
        operationId: 'uninstallDomainPack',
        tag: 'Domain Packs',
        summary: 'Uninstall a pack from this tenant',
        description: "Deprecates the pack's predicates; facts extracted with them " + 'survive.',
        scope: 'brain:admin',
        parameters: [pathParam('packId', 'The installed pack id.')],
        responses: {
          '200': jsonResponse('Uninstalled.', ref('UninstallPackResponse')),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
        },
      }),
    },
    '/v1/admin/packs/{packId}/eval': {
      post: operation({
        access: 'operator',
        operationId: 'evalDomainPack',
        tag: 'Domain Packs',
        summary: "Run a pack's eval fixtures against the live extractor",
        description:
          "Scores whether extraction (with the pack's predicates + " +
          'extractionProfile active) still meets the pack’s own ' +
          'expectations. Runs up to MAX_EVAL_FIXTURES live LLM calls — ' +
          'throttled to 3 requests/min per credential.',
        scope: 'brain:admin',
        parameters: [
          pathParam('packId', 'The installed pack id.'),
          queryParam(
            'mode',
            "'union' (default) scores the shared union prompt; 'dedicated' " +
              'runs the pack-scoped dedicated prompt instead.',
            { type: 'string', enum: ['union', 'dedicated'] },
          ),
        ],
        responses: {
          '201': jsonResponse('The eval report.', ref('PackEvalReport')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
          '429': errorRef('TooManyRequests'),
        },
      }),
    },
  };
}

/**
 * The memory core — the two calls the README's quick start makes
 * (declared-fact ingest, search) plus the two reasoning surfaces built
 * on the same retrieval stack (multi-hop, synthesize). Always mounted:
 * no feature flag gates these, so there is no 404-until-on arm.
 *
 * `search`, `search/multi-hop` and `synthesize` all fan out to the
 * shared embedding / generator budget, so all three sit in the tight
 * per-credential `expensive` throttle bucket (10 req/min) rather than
 * the 120/min default.
 */
const EXPENSIVE_NOTE =
  'Fans out to the shared embedding / LLM budget, so it sits in the ' +
  'per-credential `expensive` throttle bucket — 10 requests/min, not ' +
  'the 120/min default.';

function memoryCorePaths(): Json {
  return {
    '/v1/ingest/fact': {
      post: operation({
        operationId: 'ingestFact',
        tag: 'Ingest',
        summary: 'Record a declared structured fact',
        description:
          'The headline write. Resolves the entity, embeds the claim and ' +
          'runs bitemporal conflict resolution against the standing ' +
          'timeline: the response `outcome` says what the resolver ' +
          'decided (INSERTED / INSERTED_HISTORICAL / CORROBORATED / ' +
          'SUPERSEDED / COMPETING / REJECTED), never just "ok". ' +
          '`userId` stamps a per-user memory scope (migration 0055) — ' +
          'scope-local conflict resolution, invisible to every other ' +
          "user of the tenant and to requests that don't assert one. " +
          '`explain: true` adds the deterministic conflict narrative on ' +
          'a SUPERSEDED / COMPETING outcome. ' +
          'Source: src/ingest/ingest.controller.ts.',
        scope: 'brain:write',
        requestBody: jsonBody(ref('IngestFactRequest')),
        responses: {
          '201': jsonResponse("The resolver's decision.", ref('IngestFactResponse')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
        },
      }),
    },
    '/v1/ingest/mention': {
      post: operation({
        operationId: 'ingestMention',
        tag: 'Ingest',
        summary: 'Record free text and let brain extract the facts',
        description:
          'The simplest write, and the one to reach for when the caller ' +
          'has prose rather than a structured claim: a chat turn, a ' +
          'meeting note, an email body. The text is captured as an ' +
          'episode, an LLM extracts entities, facts and edges from it, ' +
          'and each extracted fact goes through the same bitemporal ' +
          'resolver as `POST /v1/ingest/fact` — so extraction is noisy ' +
          'by design and conflict resolution cleans up at read time. ' +
          'Only `text` is required: `contextRef` defaults to the `chat` ' +
          'vertical and `emittedAt` to the moment the request arrives. ' +
          '`userId` stamps the per-user memory scope on the episode and ' +
          'every extracted fact and edge. `skipped: true` means nothing ' +
          'new was recorded — `reason` says why: `empty` text, ' +
          '`no_entities` (the extractor found nothing worth recording), ' +
          'or `duplicate` (this user already sent this exact text; the ' +
          'document store keys on the content hash and a replay commits ' +
          'nothing new) — a normal outcome, not an error. ' +
          'Prefer `POST /v1/ingest/document` for anything long enough ' +
          'to need chunking. ' +
          'Source: src/ingest/ingest.controller.ts.',
        scope: 'brain:write',
        requestBody: jsonBody(ref('IngestMentionRequest')),
        responses: {
          '201': jsonResponse('What the extractor wrote.', ref('IngestMentionResponse')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
        },
      }),
    },
    '/v1/memory-files': {
      put: operation({
        operationId: 'writeMemoryFile',
        tag: 'Memory files',
        summary: 'Create or replace a memory file',
        description:
          'Stores `content` verbatim at `path`. No normalisation of any ' +
          'kind: the memory tool’s `str_replace` is a string operation ' +
          'against exactly these bytes, so re-wrapping or trimming would ' +
          'corrupt the model’s own notes in a way that reads as ' +
          'hallucination. A second write to the same path replaces. ' +
          '`userId` scopes the file to one end user — two people sharing ' +
          'a workspace key get separate files at the same path, which is ' +
          'deliberate. Source: src/memory-files/memory-file.controller.ts.',
        scope: 'brain:write',
        requestBody: jsonBody(ref('MemoryFileWriteRequest')),
        responses: {
          '200': jsonResponse('The stored file.', ref('MemoryFile')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
        },
      }),
    },
    '/v1/memory-files/read': {
      post: operation({
        operationId: 'readMemoryFile',
        tag: 'Memory files',
        summary: 'Read one memory file',
        description:
          'Returns the file verbatim, or 404. The path travels in the ' +
          'body rather than the URL because it carries slashes, and ' +
          'with the row fence keyed on (path, userId) an encoding ' +
          'ambiguity would be an access-control question.',
        scope: 'brain:read',
        requestBody: jsonBody(ref('MemoryFileReadRequest')),
        responses: {
          '200': jsonResponse('The file.', ref('MemoryFile')),
          '400': errorRef('BadRequest'),
          '404': errorRef('NotFound'),
          ...AUTH_ERRORS,
        },
      }),
    },
    '/v1/memory-files/list': {
      post: operation({
        operationId: 'listMemoryFiles',
        tag: 'Memory files',
        summary: 'List memory files under a prefix',
        description:
          'Paths under `prefix` (default `/memories`), in path order, ' +
          'capped at 1000. This is what the memory tool’s `view` on a ' +
          'directory becomes.',
        scope: 'brain:read',
        requestBody: jsonBody(ref('MemoryFileListRequest')),
        responses: {
          '200': jsonResponse('Matching paths.', ref('MemoryFileListResponse')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
        },
      }),
    },
    '/v1/memory-files/rename': {
      post: operation({
        operationId: 'renameMemoryFile',
        tag: 'Memory files',
        summary: 'Move a memory file',
        description:
          'Copies the content to `newPath` and removes the old row. The ' +
          'destination is overwritten if it exists, matching the memory ' +
          'tool’s own semantics. A destination that fails the path rules ' +
          'leaves the source untouched — a rejected move is not a delete.',
        scope: 'brain:write',
        requestBody: jsonBody(ref('MemoryFileRenameRequest')),
        responses: {
          '200': jsonResponse('The file at its new path.', ref('MemoryFile')),
          '400': errorRef('BadRequest'),
          '404': errorRef('NotFound'),
          ...AUTH_ERRORS,
        },
      }),
    },
    '/v1/memory-files/delete': {
      post: operation({
        operationId: 'deleteMemoryFile',
        tag: 'Memory files',
        summary: 'Delete a memory file or directory',
        description:
          'Removes the file at `path` and everything beneath it, and ' +
          'reports how many rows went. Only the asking scope’s copies: a ' +
          'workspace-wide delete does not touch a user’s personal file ' +
          'at the same path.',
        scope: 'brain:write',
        requestBody: jsonBody(ref('MemoryFileReadRequest')),
        responses: {
          '200': jsonResponse('How many rows were removed.', ref('MemoryFileDeleteResponse')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
        },
      }),
    },
    '/v1/search': {
      post: operation({
        operationId: 'searchKnowledge',
        tag: 'Search',
        summary: 'Search the knowledge graph',
        description:
          'The headline read. Hybrid retrieval by default (vector + BM25 ' +
          'fused by reciprocal rank), router-boosted, listwise-reranked, ' +
          'then backfilled with each hit entity’s facts. Default ' +
          'semantics is Datomic-style "actual now" — only facts whose ' +
          'validity window contains the query moment; `asOf` slices ' +
          'world-time and `includeStale` reverts to the audit shape. ' +
          '`userId` widens the fence from tenant-global memory to ' +
          "tenant-global PLUS that user's personal rows (fail-closed: " +
          'omitted means global only). Facts whose predicate requires a ' +
          `scope the caller lacks never enter the result. ${EXPENSIVE_NOTE} ` +
          'Source: src/search/search.controller.ts.',
        scope: 'brain:read',
        requestBody: jsonBody(ref('SearchRequest')),
        responses: {
          '201': jsonResponse('Scored entity hits with their facts.', ref('SearchResponse')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
          '429': errorRef('TooManyRequests'),
        },
      }),
    },
    '/v1/search/multi-hop': {
      post: operation({
        operationId: 'searchMultiHop',
        tag: 'Search',
        summary: 'Chained multi-hop search',
        description:
          'A planner LLM decomposes the query into at most `maxHops` ' +
          'anchored sub-queries; each later hop is scoped to the running ' +
          'entity set, so the engine never spends compute on candidates ' +
          'already disqualified. Answers questions that join evidence ' +
          'across turns or entities. `supportingFactIds` is the evidence ' +
          'chain (HotpotQA-style) — the caller can audit exactly which ' +
          'facts drove the answer. `synthesize: true` adds a grounded ' +
          `answer with citations alongside the per-hop trace. ${EXPENSIVE_NOTE} ` +
          'Source: src/multi-hop/multi-hop.controller.ts.',
        scope: 'brain:read',
        requestBody: jsonBody(ref('MultiHopRequest')),
        responses: {
          '201': jsonResponse('The hop trace and the final entity set.', ref('MultiHopResponse')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
          '429': errorRef('TooManyRequests'),
        },
      }),
    },
    '/v1/synthesize': {
      post: operation({
        operationId: 'synthesizeAnswer',
        tag: 'Search',
        summary: 'Answer a question from memory, with citations',
        description:
          'Corrective RAG over the same retrieval stack as /v1/search: ' +
          'generate an answer, then verify each claim against the facts ' +
          'it cites. The pipeline ABSTAINS rather than guess — `answer` ' +
          'is null and `reason` names the gate that fired (no results, ' +
          'thin coverage, ungrounded support, a failed verifier…). ' +
          '`synthesisGuardrails` picks the policy: `strict` closes to ' +
          'null on a partial verdict, `lenient` returns the answer with ' +
          'the verdict attached, `off` skips the verifier. Cited facts ' +
          'are always the caller’s own visible memory. ' +
          `${EXPENSIVE_NOTE} Source: src/synthesize/synthesize.controller.ts.`,
        scope: 'brain:read',
        requestBody: jsonBody(ref('SynthesizeRequest')),
        responses: {
          '201': jsonResponse('The answer (or a reasoned abstention).', ref('SynthesizeResponse')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
          '429': errorRef('TooManyRequests'),
        },
      }),
    },
  };
}

/**
 * The entity READ surface. The GDPR cascade on the same controller
 * (POST /v1/entities/{id}/forget, `brain:admin`) is an operator action
 * and stays on the docs/api.md admin index — see the selection rule.
 */
function entitiesPaths(): Json {
  return {
    '/v1/entities/autocomplete': {
      get: operation({
        operationId: 'autocompleteEntities',
        tag: 'Entities',
        summary: 'Entity-name typeahead',
        description:
          'Word-start match over the edge-ngram `prefix` fulltext index, ' +
          'BM25-ranked via `search::score`. A query under 2 characters ' +
          'returns nothing (the tokenizer produces no grams). Live, ' +
          'tenant-global entities only — merged-away redirects and ' +
          'personal-scoped entities are excluded. ' +
          'Source: src/entities/entities.controller.ts.',
        scope: 'brain:read',
        parameters: [
          queryParam('q', 'The prefix to complete (under 2 chars → empty result).'),
          queryParam('limit', 'Page size, 1–25 (default 10).', { type: 'integer' }),
        ],
        responses: {
          '200': jsonResponse('Ranked suggestions.', ref('EntityAutocompleteResponse')),
          ...AUTH_ERRORS,
        },
      }),
    },
    '/v1/entities/{id}': {
      get: operation({
        operationId: 'getEntityProfile',
        tag: 'Entities',
        summary: 'Entity profile and its active facts',
        description:
          'The entity plus the facts currently held about it, filtered ' +
          'by the row policy (a fact whose predicate requires a scope the ' +
          'caller lacks never appears). `asOf` slices WORLD time (what ' +
          'was true at T); `recordedAt` slices TRANSACTION time (what the ' +
          'graph believed at T — a later retract or supersede is ' +
          'ignored). A merged entity answers with `mergedInto` set: ' +
          'treat it as a redirect.',
        scope: 'brain:read',
        parameters: [
          pathParam('id', 'Entity id — short (`cuid_abc`) or full (`knowledge_entity:cuid_abc`).'),
          queryParam('asOf', 'ISO-8601 world-time slice.'),
          queryParam('recordedAt', 'ISO-8601 transaction-time slice.'),
          queryParam(
            'userId',
            "Per-user scope: tenant-global facts plus this user's own; omitted → tenant-global only. A user-bound token is pinned to its own end user (mismatch → 403).",
          ),
        ],
        responses: {
          '200': jsonResponse('The profile.', ref('EntityProfileResponse')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
        },
      }),
    },
    '/v1/entities/{id}/timeline': {
      get: operation({
        operationId: 'getEntityTimeline',
        tag: 'Entities',
        summary: 'Bitemporal sweep over an entity’s memory',
        description:
          '`fact.recorded` / `fact.retracted` events on the ' +
          'TRANSACTION-time axis — when the graph learned and unlearned ' +
          'things, not when they were true; each recorded event also ' +
          'carries `validFrom`, the valid-time instant, for readers that ' +
          'want the world’s order. `since` / `until` page the ' +
          'window; `recordedAt` cuts to events known by T. `userId` is ' +
          'honoured only while READ_SURFACE_USER_SCOPE is on (this ' +
          'surface predates migration 0055 and otherwise pins ' +
          '`userId IS NONE`); a user-bound token is pinned to its own ' +
          'end user, and a mismatch is 403.',
        scope: 'brain:read',
        parameters: [
          pathParam('id', 'Entity id — short or fully-qualified.'),
          queryParam('since', 'ISO-8601 lower bound on recordedAt.'),
          queryParam('until', 'ISO-8601 upper bound on recordedAt.'),
          queryParam('recordedAt', 'Only events known by this instant.'),
          queryParam('userId', 'Per-user scope (READ_SURFACE_USER_SCOPE only).'),
        ],
        responses: {
          '200': jsonResponse('The event sweep.', ref('EntityTimelineResponse')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
        },
      }),
    },
    '/v1/entities/{id}/connections': {
      get: operation({
        operationId: 'getEntityConnections',
        tag: 'Entities',
        summary: 'Typed edges and direct neighbours',
        description:
          'The entity’s 1-hop neighbourhood over `knowledge_edge`, in ' +
          'both directions (`direction` says which). `kind` filters to ' +
          'one edge type; `asOf` restricts to edges live at that ' +
          'instant. `neighbour` is absent when the far end could not be ' +
          'projected. Edges carry the per-user scope of the turn that ' +
          'wrote them (migration 0153): without `userId` the read is ' +
          'tenant-global only; with one it adds that user’s own edges ' +
          'and neighbours. Honoured while READ_SURFACE_USER_SCOPE is on; ' +
          'a user-bound token is pinned to its own end user, and a ' +
          'mismatch is 403.',
        scope: 'brain:read',
        parameters: [
          pathParam('id', 'Entity id — short or fully-qualified.'),
          queryParam('kind', 'Only edges of this kind.'),
          queryParam('asOf', 'ISO-8601 instant the edge must be live at.'),
          queryParam('userId', 'Per-user scope (READ_SURFACE_USER_SCOPE only).'),
        ],
        responses: {
          '200': jsonResponse('The typed edges.', ref('EntityConnectionsResponse')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
        },
      }),
    },
  };
}

function documentsPaths(): Json {
  return {
    '/v1/ingest/document': {
      post: operation({
        operationId: 'ingestDocument',
        tag: 'Documents',
        summary: 'Ingest a normalized document',
        description:
          'Source → Indexer → Candidates → Brain: stores + chunks the ' +
          'text, runs the selected indexers, commits grounded candidates ' +
          'as facts. `mode: "async"` fans out per-indexer queue jobs ' +
          'instead (requires DOCUMENT_MULTI_INDEXER_ENABLED). Throttled ' +
          `to 10 requests/min per credential. ${FLAG_NOTE} ` +
          'Source: src/documents/documents-ingest.controller.ts.',
        scope: 'brain:write',
        requestBody: jsonBody(ref('IngestDocumentRequest')),
        responses: {
          '201': jsonResponse('Ingest outcome — shape follows the requested `mode`.', {
            oneOf: [ref('IngestDocumentSyncResponse'), ref('IngestDocumentAsyncResponse')],
          }),
          '400': errorRef('BadRequest'),
          '429': errorRef('TooManyRequests'),
          ...FLAG_GATED,
        },
      }),
    },
    '/v1/documents/{id}': {
      get: operation({
        operationId: 'getDocument',
        tag: 'Documents',
        summary: 'Read a document header and its indexer runs',
        description: `${FLAG_NOTE} ` + 'Source: src/documents/documents.controller.ts.',
        scope: 'brain:read',
        parameters: [
          pathParam('id', 'The document id.'),
          queryParam(
            'includeText',
            'Pass `1` to include the stored chunks. The raw text can carry ' +
              'any PII, so this additionally requires the `brain:read_pii` ' +
              'scope (403 otherwise).',
            { type: 'string', enum: ['1'] },
          ),
        ],
        responses: {
          '200': jsonResponse('The document.', ref('DocumentResponse')),
          ...FLAG_GATED,
          '404': errorRef('NotFound'),
        },
      }),
    },
    '/v1/documents/{id}/candidates': {
      get: operation({
        operationId: 'listDocumentCandidates',
        tag: 'Documents',
        summary: "The document's staged candidates (audit view)",
        description:
          'Every extraction candidate staged against the document, over ' +
          'all runs. `object`/`clause` of fact candidates whose predicate ' +
          'requires a scope the caller lacks are redacted; the row stays ' +
          `visible for the audit trail. ${FLAG_NOTE}`,
        scope: 'brain:read',
        parameters: [pathParam('id', 'The document id.')],
        responses: {
          '200': jsonResponse('The candidates.', ref('DocumentCandidatesResponse')),
          ...FLAG_GATED,
          '404': errorRef('NotFound'),
        },
      }),
      post: operation({
        operationId: 'submitDocumentCandidates',
        tag: 'Indexer work',
        summary: "Stage an external indexer's candidate batch",
        description:
          'A remote indexer that read a stored document submits its ' +
          'reading here. With `runId` + `claimToken` the submission ' +
          'fulfils a claimed work item; without them it opens its own run ' +
          '(claimless flow). Candidates are grounded against the stored ' +
          'text; the Brain commits once every run for the document is ' +
          'settled. Max 200 items per kind. Throttled to 10 requests/min ' +
          `per credential. ${FLAG_NOTE} ` +
          'Source: src/documents/external-candidates.controller.ts.',
        scope: 'indexer:write',
        parameters: [pathParam('id', 'The document id.')],
        requestBody: jsonBody(ref('SubmitCandidatesRequest')),
        responses: {
          '201': jsonResponse('Staged (and possibly committed).', ref('SubmitCandidatesResponse')),
          '400': errorRef('BadRequest'),
          ...FLAG_GATED,
          '404': errorRef('NotFound'),
          '409': errorRef('Conflict'),
          '429': errorRef('TooManyRequests'),
        },
      }),
    },
  };
}

function sourcesPaths(): Json {
  return {
    '/v1/sources': {
      get: operation({
        operationId: 'listSources',
        tag: 'Sources',
        summary: 'List source reputations (trust inputs)',
        description:
          'Catalogue of everything brain knows ABOUT its fact sources: the ' +
          'operator-declared identity (type, authLevel) joined with the ' +
          'learned agreement rates, one row per sourceKey. Public ' +
          'projection — operator annotations (owner/note) are served only ' +
          'on the brain:admin surface. `domain` additionally captures that ' +
          "domain's learned rate into `domainTrust` and makes `minSamples` " +
          'judge it (falling back to the global row). ' +
          'Source: src/sources/public-sources.controller.ts.',
        scope: 'brain:read',
        parameters: [
          queryParam('domain', 'Capture this domain’s learned rate per source (`domainTrust`).'),
          queryParam('type', 'Only sources declared with this type.', {
            type: 'string',
            enum: [...SOURCE_TYPES],
          }),
          queryParam(
            'minSamples',
            'Only sources whose learned rate rests on at least this many ' +
              'samples (domain-scoped row when `domain` is given, global ' +
              'row otherwise).',
            { type: 'integer' },
          ),
          queryParam('limit', 'Page size (default 50, max 200).', {
            type: 'integer',
          }),
          queryParam('offset', 'Page offset.', { type: 'integer' }),
        ],
        responses: {
          '200': jsonResponse('The reputation catalogue page.', ref('PublicSourcesListResponse')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
        },
      }),
    },
    '/v1/sources/{sourceKey}': {
      get: operation({
        operationId: 'getSourceReputation',
        tag: 'Sources',
        summary: 'One source’s declared identity, trust scopes, and history',
        description:
          'Declared type/authLevel, every learned scope (global first, ' +
          'then domains alphabetically), and the reputation-over-time ' +
          'trail (newest first, capped at 50 rows). Public projection — ' +
          'owner/note are excluded. Same data the `get_source_reputation` ' +
          'MCP tool serves.',
        scope: 'brain:read',
        parameters: [
          pathParam('sourceKey', 'Source key, `vertical:recorder` (e.g. `rent:tenant_bot`).'),
        ],
        responses: {
          '200': jsonResponse('The source reputation detail.', ref('PublicSourceDetailResponse')),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
        },
      }),
    },
  };
}

const SOURCE_PLANE_NOTE =
  'Source plane operator surface (docs/roadmap/raw-evidence-sources-2026-09.md) — ' +
  'answers a bare 404 until `SOURCE_PLANE_ENABLED=1`.';

function sourcePlanePaths(): Json {
  const idParam = pathParam(
    'id',
    'Connection id (`source_connection:<tail>`; the bare tail is accepted).',
  );
  return {
    '/v1/admin/source-connections': {
      get: operation({
        access: 'operator',
        operationId: 'listSourceConnections',
        tag: 'Source Plane',
        summary: 'List this tenant’s source connections',
        description:
          'Every connection the tenant has created for a pack’s declared ' +
          '`sources` entry, newest first, with its schedule, policies, ' +
          'checkpoint and last-sync bookkeeping. Credentials are never ' +
          'serialised — only `hasCredential`. ' +
          SOURCE_PLANE_NOTE,
        scope: 'brain:admin',
        responses: {
          '200': jsonResponse('The connections.', ref('SourceConnectionsListResponse')),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
        },
      }),
      post: operation({
        access: 'operator',
        operationId: 'createSourceConnection',
        tag: 'Source Plane',
        summary: 'Connect a pack’s declared source',
        description:
          'Instantiates one `sources[]` entry of an installed (and ' +
          'consented — `acceptSources`) or builtin pack: a `native` entry ' +
          'must name a connector this brain ships, `mcp` is harvested by ' +
          'brain, `external` is a catalogue the publisher fills. The ' +
          'connection becomes a `source_registry` recorder ' +
          '(`vertical:recorder`) so per-connection trust is learned; ' +
          '`ownerUserId` makes it personal (every row it writes is ' +
          'user-fenced). Defaults for schedule / policies come from the ' +
          'entry. ' +
          SOURCE_PLANE_NOTE,
        scope: 'brain:admin',
        requestBody: jsonBody(ref('CreateSourceConnectionRequest')),
        responses: {
          '201': jsonResponse('Created.', ref('SourceConnection')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
        },
      }),
    },
    '/v1/admin/source-connections/catalog': {
      get: operation({
        access: 'operator',
        operationId: 'listSourceCatalog',
        tag: 'Source Plane',
        summary: 'What this tenant can connect here',
        description:
          'The connectable catalogue: every `sources[]` entry of every pack ' +
          'the tenant has (builtin and installed, with its consent state), ' +
          'each with an `availability` — `ready`, `disabled` (the ' +
          'connector’s SOURCE_KIND switch is off), `missing` (this build ' +
          'ships no such connector), `agent` (stdio MCP, local-agent host) ' +
          'or `external` (the publisher pushes) — and the connector’s ' +
          'static `configExample` / `credentialHint`; plus the shipped ' +
          'connectors with their switches and the two operator fences ' +
          '(`fsRoots`, `egressAllowPrivate`). Read-only; never runs a ' +
          'connector, never reveals a credential. ' +
          SOURCE_PLANE_NOTE,
        scope: 'brain:admin',
        responses: {
          '200': jsonResponse('The catalogue.', ref('SourceCatalogResponse')),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
        },
      }),
    },
    '/v1/admin/source-connections/{id}': {
      get: operation({
        access: 'operator',
        operationId: 'getSourceConnection',
        tag: 'Source Plane',
        summary: 'One source connection',
        description: 'The connection as listed. ' + SOURCE_PLANE_NOTE,
        scope: 'brain:admin',
        parameters: [idParam],
        responses: {
          '200': jsonResponse('The connection.', ref('SourceConnection')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
        },
      }),
      patch: operation({
        access: 'operator',
        operationId: 'updateSourceConnection',
        tag: 'Source Plane',
        summary: 'Change a connection’s label, config, credential, schedule, policies or status',
        description:
          'Partial update; `null` clears an optional field. `status` takes ' +
          '`active` | `paused` — a paused connection is skipped by the ' +
          'scheduler and by sync-now. ' +
          SOURCE_PLANE_NOTE,
        scope: 'brain:admin',
        parameters: [idParam],
        requestBody: jsonBody(ref('UpdateSourceConnectionRequest')),
        responses: {
          '200': jsonResponse('Updated.', ref('SourceConnection')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
        },
      }),
      delete: operation({
        access: 'operator',
        operationId: 'deleteSourceConnection',
        tag: 'Source Plane',
        summary: 'Disconnect a source',
        description:
          'Deletes the connection and its catalogue rows. The documents, ' +
          'assets and facts they produced STAY (the facts-survive ' +
          'philosophy of pack uninstall): `deletePolicy` governs a source ' +
          'deleting an item, not an operator disconnecting a source. ' +
          SOURCE_PLANE_NOTE,
        scope: 'brain:admin',
        parameters: [idParam],
        responses: {
          '200': jsonResponse('Deleted.', {
            type: 'object',
            properties: {
              deleted: { type: 'boolean', const: true },
              items: { type: 'integer', description: 'Catalogue rows removed.' },
            },
            required: ['deleted', 'items'],
          }),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
        },
      }),
    },
    '/v1/admin/source-connections/{id}/items': {
      get: operation({
        access: 'operator',
        operationId: 'listSourceItems',
        tag: 'Source Plane',
        summary: 'The connection’s catalogue',
        description:
          'One row per external item the connection has seen — identity by ' +
          'location (`externalId`), the revision last enumerated vs the ' +
          'one the stored content was fetched at, the document / asset / ' +
          'episode it produced, and its state (`seen` | `fetched` | ' +
          '`indexed` | `gone`). ' +
          SOURCE_PLANE_NOTE,
        scope: 'brain:admin',
        parameters: [
          idParam,
          queryParam('state', 'Only items in this state.', {
            type: 'string',
            enum: ['seen', 'fetched', 'indexed', 'gone'],
          }),
          queryParam('limit', 'Page size (default 50, max 500).', { type: 'integer' }),
          queryParam('offset', 'Page offset.', { type: 'integer' }),
        ],
        responses: {
          '200': jsonResponse('The catalogue page.', ref('SourceItemsListResponse')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
        },
      }),
    },
    '/v1/admin/source-connections/{id}/sync': {
      post: operation({
        access: 'operator',
        operationId: 'syncSourceConnection',
        tag: 'Source Plane',
        summary: 'Sync now',
        description:
          'Runs the engine over the connection: enumerate from the ' +
          'checkpoint (`full: true` re-walks everything and marks what is ' +
          'missing gone), diff against the catalogue, fetch every changed ' +
          'item by `contentPolicy` through the door for its shape, stamp ' +
          'the revision for the drift sweep, apply `deletePolicy` to what ' +
          'is gone. Default enqueues a `source_sync` job and returns its ' +
          'run id; `inline: true` runs it in the request and returns the ' +
          'summary. A re-run over an unchanged source is 0 fetches. ' +
          SOURCE_PLANE_NOTE,
        scope: 'brain:admin',
        parameters: [idParam],
        requestBody: jsonBody(ref('SyncNowRequest')),
        responses: {
          '201': jsonResponse('Enqueued, or the inline summary.', ref('SyncNowResponse')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
        },
      }),
    },
    ...inspectPaths(idParam),
    ...oauthPaths(),
    ...recordsPaths(idParam),
    ...agentProtocolPaths(idParam),
  };
}

const RECORDS_NOTE =
  'Records (docs/roadmap/crm-sources-2026-09.md): a CRM row enters as FACTS — its mapped ' +
  'attributes become deterministic candidates under the record’s own id, never prose a model ' +
  're-extracts. ' +
  SOURCE_PLANE_NOTE;

/** The records door's two wires: push (brain:write) and the admin preview. */
function recordsPaths(idParam: Json): Json {
  return {
    '/v1/source-connections/{id}/records': {
      post: operation({
        operationId: 'pushSourceRecords',
        tag: 'Source Plane',
        summary: 'Push record envelopes to a connection',
        description:
          'A CRM’s outbound webhook, an automation (Make, n8n, Zapier, Albato) or a script posts a ' +
          'batch of records — `{ entityType, externalId, name, attributes, relations?, updatedAt? }` — ' +
          'plus the `<type>/<id>`s that are gone, under a connection of shape `structure`. Each batch ' +
          'is a `source_sync` run; an unchanged revision is not re-ingested; gone ids close their ' +
          'facts by the connection’s delete policy. ' +
          RECORDS_NOTE,
        scope: 'brain:write',
        parameters: [idParam],
        requestBody: jsonBody(ref('PushRecordsRequest')),
        responses: {
          '201': jsonResponse('The batch’s outcome.', ref('PushRecordsResponse')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
        },
      }),
    },
    '/v1/admin/source-connections/preview': {
      post: operation({
        access: 'operator',
        operationId: 'previewSourceRecords',
        tag: 'Source Plane',
        summary: 'Preview a records connector before connecting',
        description:
          'With the config and credential about to be connected, list one page per chosen entity at ' +
          'the live vendor and show what the mapping makes of the first records — the facts, the ' +
          'relations, the fields left unmapped, the drops by name. Nothing is written. ' +
          RECORDS_NOTE,
        scope: 'brain:admin',
        requestBody: jsonBody(ref('RecordsPreviewRequest')),
        responses: {
          '201': jsonResponse('The preview.', ref('RecordsPreviewResponse')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
        },
      }),
    },
    '/v1/admin/source-connections/assist': {
      post: operation({
        access: 'operator',
        operationId: 'assistSourceMapping',
        tag: 'Source Plane',
        summary: 'Propose a rest_records config from an OpenAPI document or sample answers',
        description:
          'The mapping assistant for a backend with no connector of its own: from an OpenAPI 3.x ' +
          'document (fetched through the egress guard, or pasted as JSON / YAML) and / or sample list ' +
          'answers, propose the `rest_records` endpoints — the entity types, where the rows sit, the ' +
          'paging style, the updated-since parameter, the id / name / updated-at fields, the relation ' +
          'fields — and the field → predicate mapping over the pack vocabulary, each entity with a ' +
          'reason and a confidence. Deterministic heuristics always; under `SOURCE_MAPPING_ASSISTANT` ' +
          'one bounded model call refines them (validated, never trusted). Nothing is written; the ' +
          'preview verifies the proposal by execution. ' +
          RECORDS_NOTE,
        scope: 'brain:admin',
        requestBody: jsonBody(ref('MappingAssistRequest')),
        responses: {
          '201': jsonResponse('The proposal.', ref('MappingAssistResponse')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
        },
      }),
    },
    '/v1/admin/source-connections/{id}/webhook': {
      post: operation({
        access: 'operator',
        operationId: 'setupSourceWebhook',
        tag: 'Source Plane',
        summary: 'Switch a connection’s inbound webhook on',
        description:
          'Freshness for the records connectors (docs/roadmap/crm-sources-2026-09.md § 4.4): the ' +
          'address to register at the vendor (the tenant and the connection under an HMAC), the ' +
          'secret shown once (generated, or the vendor’s own — a Bitrix24 application token, a ' +
          'HubSpot app’s client secret), and the vendor’s how-to. Calling it again rotates the ' +
          'secret. Needs `SOURCE_WEBHOOKS=1` and `SOURCE_CREDENTIAL_ENCRYPTION_KEY`. ' +
          RECORDS_NOTE,
        scope: 'brain:admin',
        parameters: [idParam],
        requestBody: jsonBody(ref('WebhookSetupRequest')),
        responses: {
          '201': jsonResponse(
            'The address, the secret (once) and the notes.',
            ref('WebhookSetupResponse'),
          ),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
        },
      }),
      delete: operation({
        access: 'operator',
        operationId: 'disableSourceWebhook',
        tag: 'Source Plane',
        summary: 'Switch a connection’s inbound webhook off',
        description:
          'Forgets the secret; the public address answers 404 from here on. ' + RECORDS_NOTE,
        scope: 'brain:admin',
        parameters: [idParam],
        responses: {
          '200': jsonResponse('Off.', { type: 'object', properties: { ok: { type: 'boolean' } } }),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
        },
      }),
    },
    '/v1/source-connections/webhook/{address}': {
      post: {
        operationId: 'receiveSourceWebhook',
        tags: ['Source Plane'],
        // Unauthenticated: the signed address names the connection, the vendor's signature or the secret authenticates.
        security: [],
        summary: 'The vendor’s call (public)',
        description:
          'Where a CRM calls on change — the address the setup call handed out. Public by ' +
          'construction: the HMAC-signed address names the tenant and the connection, and the ' +
          'call is trusted the vendor’s way (HubSpot v3 signature, Pipedrive basic auth, Bitrix24 ' +
          '`auth[application_token]`, Kommo / custom `?token=` or `X-Brain-Signature`). The ' +
          'events name entity + id (+ deleted); the engine fetches those records through the ' +
          'records door as a queued `source_sync` job (202) — or inline without a queue (200, ' +
          'summary). The webhook never carries data into memory. 404 for an unknown address or ' +
          'a connection whose webhook is off; 401 for a call the scheme rejects. ' +
          RECORDS_NOTE,
        parameters: [pathParam('address', 'The signed address from the setup call.')],
        requestBody: {
          required: true,
          content: {
            'application/json': { schema: { type: 'object', additionalProperties: true } },
            'application/x-www-form-urlencoded': {
              schema: { type: 'object', additionalProperties: true },
            },
          },
        },
        responses: {
          '200': jsonResponse('Applied inline.', ref('WebhookReceipt')),
          '202': jsonResponse('Queued.', ref('WebhookReceipt')),
          '401': errorRef('Unauthorized'),
          '404': errorRef('NotFound'),
        },
      },
    },
  };
}

const OAUTH_NOTE =
  'Connected accounts (docs/source-plane.md § Connected accounts): the brain as an ' +
  'outbound OAuth 2.1 client for the cloud connectors (gdrive, onedrive, dropbox). ' +
  'Answers a bare 404 until `SOURCE_PLANE_ENABLED=1` and `SOURCE_OAUTH_CLIENT=1`; ' +
  'needs `SOURCE_CREDENTIAL_ENCRYPTION_KEY` — tokens are never stored in the clear.';

/** Connected accounts — the admin half and the provider's public return leg. */
function oauthPaths(): Json {
  return {
    '/v1/admin/source-connections/oauth/start': {
      post: operation({
        access: 'operator',
        operationId: 'startSourceOAuth',
        tag: 'Source Plane',
        summary: 'Begin connecting an account',
        description:
          'For a connector that runs as a connected account: the provider’s consent URL ' +
          '(authorization code + PKCE, the connector’s scopes, a signed `state`) to open ' +
          'in a popup. The provider returns the browser to the public callback, which ' +
          'keeps the grant and posts `{ type: "brain-source-oauth", grantId, account }` ' +
          'to the `origin` named here. ' +
          OAUTH_NOTE,
        scope: 'brain:admin',
        requestBody: jsonBody(ref('SourceOAuthStartRequest')),
        responses: {
          '200': jsonResponse('Where to send the browser.', ref('SourceOAuthStartResponse')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
        },
      }),
    },
    '/v1/admin/source-connections/oauth/mcp/start': {
      post: operation({
        access: 'operator',
        operationId: 'startSourceMcpOAuth',
        tag: 'Source Plane',
        summary: 'Sign in at an MCP server (discovered authorization server)',
        description:
          'The brain as an OAuth client of any MCP server (W4.3): the server’s authorization server ' +
          'is discovered from its 401 (RFC 9728 protected-resource metadata → RFC 8414 / OpenID ' +
          'metadata), a client is registered there dynamically (RFC 7591) unless one the operator ' +
          'registered is passed, and the admin is sent to consent with PKCE and the RFC 8707 ' +
          '`resource`. The callback keeps a `mcp` grant for that resource; a pack’s `auth: oauth` ' +
          'MCP source then runs as it. 404 until `SOURCE_MCP_OAUTH=1`. ' +
          OAUTH_NOTE,
        scope: 'brain:admin',
        requestBody: jsonBody(ref('SourceOAuthMcpStartRequest')),
        responses: {
          '201': jsonResponse(
            'The consent URL, the state and the resource.',
            ref('SourceOAuthMcpStartResponse'),
          ),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
        },
      }),
    },
    '/v1/admin/source-connections/oauth/grants': {
      get: operation({
        access: 'operator',
        operationId: 'listSourceOAuthGrants',
        tag: 'Source Plane',
        summary: 'The accounts connected, and the providers this deployment can connect',
        description:
          'Every grant (provider, account label, scopes, status, whether it can refresh ' +
          'itself, when its access token expires) — never a token — plus each provider’s ' +
          'readiness (an app registered or not) and the redirect URI to register. ' +
          OAUTH_NOTE,
        scope: 'brain:admin',
        responses: {
          '200': jsonResponse('The grants.', ref('SourceOAuthGrantsResponse')),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
        },
      }),
    },
    '/v1/admin/source-connections/oauth/grants/{id}': {
      delete: operation({
        access: 'operator',
        operationId: 'revokeSourceOAuthGrant',
        tag: 'Source Plane',
        summary: 'Disconnect an account',
        description:
          'Revokes the token at the provider (best effort; `providerRevoked` says whether ' +
          'it accepted) and marks the grant revoked. Connections that run as it fail their ' +
          'next sync by name until reconnected. ' +
          OAUTH_NOTE,
        scope: 'brain:admin',
        parameters: [pathParam('id', 'The grant id (`source_oauth_grant:<id>`, prefix optional).')],
        responses: {
          '200': jsonResponse('Disconnected.', ref('RevokeGrantResponse')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
        },
      }),
    },
    '/v1/source-connections/oauth/callback': {
      get: {
        operationId: 'sourceOAuthCallback',
        tags: ['Source Plane'],
        // Unauthenticated: the signed state is the credential.
        security: [],
        summary: 'The provider’s return leg (public)',
        description:
          'Where a provider sends the browser after consent — the app’s registered redirect ' +
          'URI. Public by construction: the HMAC-signed `state` authenticates the request. ' +
          'Exchanges the code, keeps the grant, and answers a small HTML page that hands the ' +
          'result to the admin window that opened it and closes. No token, code or state ' +
          'appears in the page. ' +
          OAUTH_NOTE,
        parameters: [
          queryParam('state', 'The signed state the start call issued.', { type: 'string' }),
          queryParam('code', 'The authorization code.', { type: 'string' }),
          queryParam('error', 'The provider’s error, when consent failed.', { type: 'string' }),
          queryParam('error_description', 'The provider’s error text.', { type: 'string' }),
        ],
        responses: {
          '200': {
            description: 'The result page.',
            content: { 'text/html': { schema: { type: 'string' } } },
          },
          '404': errorRef('NotFound'),
        },
      },
    },
  };
}

/** The operator's read-only drill-down (docs/source-plane.md § Admin UI). */
function inspectPaths(idParam: Json): Json {
  return {
    '/v1/admin/source-connections/agents': {
      get: operation({
        access: 'operator',
        operationId: 'listSourceAgents',
        tag: 'Source Plane',
        summary: 'The local agents this tenant has heard from',
        description:
          'Every agent that checked in: when, from which host and version, and the ' +
          'folders it reported under its roots (names only) — the folder picker for ' +
          'agent-host connections. ' +
          SOURCE_PLANE_NOTE,
        scope: 'brain:admin',
        responses: {
          '200': jsonResponse('The agents.', ref('SourceAgentsResponse')),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
        },
      }),
    },
    '/v1/admin/source-connections/browse': {
      get: operation({
        access: 'operator',
        operationId: 'browseSourceFolders',
        tag: 'Source Plane',
        summary: 'One level of the brain host’s disk, inside SOURCE_FS_ROOTS',
        description:
          'The folder picker for server-host connections: without `path`, the jail roots; ' +
          'with one, its subfolders (hidden, VCS and build directories left out, symlinks ' +
          'never followed) and a count of files. A path outside the jail, or any path ' +
          'when no jail is set, is refused. ' +
          SOURCE_PLANE_NOTE,
        scope: 'brain:admin',
        parameters: [
          queryParam('path', 'The directory to list; empty = the jail roots.', { type: 'string' }),
        ],
        responses: {
          '200': jsonResponse('The level.', ref('BrowseResponse')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
        },
      }),
    },
    '/v1/admin/source-connections/{id}/stats': {
      get: operation({
        access: 'operator',
        operationId: 'getSourceConnectionStats',
        tag: 'Source Plane',
        summary: 'What the connection produced',
        description:
          'Catalogue rows by state and the facts the connection grounds ' +
          '(active / stale per the drift sweep / closed by the delete ' +
          'policy). The fact count is a bounded scan; `facts` is null when ' +
          'the tenant was too large to count in time. ' +
          SOURCE_PLANE_NOTE,
        scope: 'brain:admin',
        parameters: [idParam],
        responses: {
          '200': jsonResponse('The counts.', ref('SourceConnectionStats')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
        },
      }),
    },
    '/v1/admin/source-connections/{id}/runs': {
      get: operation({
        access: 'operator',
        operationId: 'listSourceConnectionRuns',
        tag: 'Source Plane',
        summary: 'The connection’s runs',
        description:
          'Every sync of the connection, newest first — queued, inline and ' +
          'agent runs alike, each a `source_sync` job_run projected to who ' +
          'ran it, its mode, counters, duration and error. `persisted: ' +
          'false` when JOB_RUN_PERSIST is off. ' +
          SOURCE_PLANE_NOTE,
        scope: 'brain:admin',
        parameters: [
          idParam,
          queryParam('limit', 'Page size (default 20, max 200).', { type: 'integer' }),
        ],
        responses: {
          '200': jsonResponse('The runs.', ref('SourceRunsResponse')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
        },
      }),
    },
    '/v1/admin/source-connections/{id}/principals': {
      get: operation({
        access: 'operator',
        operationId: 'listSourcePrincipals',
        tag: 'Source Plane',
        summary: 'The ACL the connection mirrors',
        description:
          'Every account the connection’s `principals()` walk saw and the ' +
          'membership tuples it wrote (W5). An identity with `userId: ' +
          'null` is an account NOBODY has linked: it grants no visibility ' +
          'at all, which is why the surface shows it rather than guessing ' +
          'who it is. `epoch` is the tenant’s consistency token — every ' +
          'cached expansion of a membership keys on it, so a revocation ' +
          'takes effect on the next request. Needs SOURCE_PRINCIPALS. ' +
          SOURCE_PLANE_NOTE,
        scope: 'brain:admin',
        parameters: [idParam],
        responses: {
          '200': jsonResponse('The mirror.', ref('SourcePrincipalsResponse')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
        },
      }),
    },
    '/v1/admin/source-connections/{id}/principals/link': {
      post: operation({
        access: 'operator',
        operationId: 'linkSourcePrincipal',
        tag: 'Source Plane',
        summary: 'Say who an external account is',
        description:
          'Binds one external account to a brain user, so that user holds ' +
          'the `team:` tags of every group the account is in — or unbinds ' +
          'it (`userId: null`), which takes those tags back. A membership ' +
          'edit is an access-control edit: it moves the tenant’s epoch, ' +
          'and the change is in force on the next request. ' +
          SOURCE_PLANE_NOTE,
        scope: 'brain:admin',
        parameters: [idParam],
        requestBody: jsonBody(ref('SourcePrincipalLinkRequest')),
        responses: {
          '201': jsonResponse('The mirror after the edit.', ref('SourcePrincipalsResponse')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
        },
      }),
    },
    '/v1/admin/source-connections/{id}/items/{itemId}': {
      get: operation({
        access: 'operator',
        operationId: 'inspectSourceItem',
        tag: 'Source Plane',
        summary: 'One catalogue row, followed to its facts',
        description:
          'The item, the document it became (or the asset it was stored as ' +
          'and the parts the bridge made of it), the representations the ' +
          'processors extracted, and the facts that cite it with the ' +
          'revision each was read at, its stale mark and its close. ' +
          SOURCE_PLANE_NOTE,
        scope: 'brain:admin',
        parameters: [idParam, pathParam('itemId', 'The catalogue row id (`source_item:…`).')],
        responses: {
          '200': jsonResponse('The item and what it grounds.', ref('SourceItemInspectResponse')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
        },
      }),
    },
  };
}

const AGENT_NOTE =
  'The local agent’s wire (docs/source-plane.md § Agent): the connector runs ' +
  'on the agent’s machine, the engine keeps the books here. Scope ' +
  'brain:write — a tenant write key, never an admin one; it reaches only ' +
  'the connections an operator pointed at its host (`host: agent:<id>`). ' +
  SOURCE_PLANE_NOTE;

function agentProtocolPaths(idParam: Json): Json {
  const runParam = pathParam('runId', 'The run id `begin` returned (a `source_sync` job_run).');
  return {
    '/v1/source-connections/agents/{agentId}': {
      put: operation({
        operationId: 'agentCheckIn',
        tag: 'Source Plane',
        summary: 'Agent check-in: presence and the folders it can see',
        description:
          'Sent by the agent on every pass: its version, hostname, platform and the ' +
          'directories under its roots (names only, depth-bounded). Presence for the ' +
          'operator, an inventory for the folder picker. ' +
          AGENT_NOTE,
        scope: 'brain:write',
        parameters: [pathParam('agentId', 'The agent id (`agent:<id>` without the prefix).')],
        requestBody: jsonBody(ref('AgentInventory')),
        responses: {
          '200': jsonResponse('Recorded.', {
            type: 'object',
            properties: { ok: { type: 'boolean' } },
          }),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
        },
      }),
    },
    '/v1/source-connections': {
      get: operation({
        operationId: 'listAgentSourceConnections',
        tag: 'Source Plane',
        summary: 'The connections pointed at this agent host',
        description:
          'Every connection whose `host` is the given `agent:<id>`, each with the ' +
          'pack’s `sources[]` entry it instantiates (the connector kind, a stdio ' +
          'command, …) so the agent knows what to run. ' +
          AGENT_NOTE,
        scope: 'brain:write',
        parameters: [queryParam('host', 'Required — `agent:<id>`.', { type: 'string' })],
        responses: {
          '200': jsonResponse('The agent’s connections.', ref('AgentConnectionsListResponse')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
        },
      }),
    },
    '/v1/source-connections/{id}/agent-runs': {
      post: operation({
        operationId: 'beginAgentRun',
        tag: 'Source Plane',
        summary: 'Begin an agent run',
        description:
          'Opens one run (a `source_sync` job_run, actor `agent:<id>`) and answers ' +
          'with whether the walk must be full (first run, or requested), the ' +
          'checkpoint to resume from, the content policy and the fetch budget. ' +
          'One running agent run per connection — a second begin is 409. ' +
          AGENT_NOTE,
        scope: 'brain:write',
        parameters: [idParam],
        requestBody: jsonBody(ref('BeginAgentRunRequest')),
        responses: {
          '201': jsonResponse('The run.', ref('BeginAgentRunResponse')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
          '409': errorRef('Conflict'),
        },
      }),
    },
    '/v1/source-connections/{id}/agent-runs/{runId}/deltas': {
      post: operation({
        operationId: 'postAgentRunDeltas',
        tag: 'Source Plane',
        summary: 'A batch of catalogue deltas',
        description:
          'Up to 1000 `upsert` / `gone` / `checkpoint` deltas from the agent’s walk, ' +
          'applied to the catalogue exactly as a server walk would be. The answer ' +
          'names the items whose revision moved — the ones the agent must now ' +
          'fetch and post. ' +
          AGENT_NOTE,
        scope: 'brain:write',
        parameters: [idParam, runParam],
        requestBody: jsonBody(ref('AgentDeltasRequest')),
        responses: {
          '201': jsonResponse(
            'What to fetch, and the batch’s counters.',
            ref('AgentDeltasResponse'),
          ),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
          '409': errorRef('Conflict'),
        },
      }),
    },
    '/v1/source-connections/{id}/agent-runs/{runId}/items': {
      post: operation({
        operationId: 'postAgentRunItem',
        tag: 'Source Plane',
        summary: 'One fetched item’s content',
        description:
          '`{ externalId, item }` — the item in the connector seam’s shape ' +
          '(document text, binary as base64, conversation turns, a record ' +
          'envelope), handed to the door for its shape under the connection’s ' +
          'recorder and revision stamp. `skipped` when the content policy is ' +
          '`manifest` or the fetch budget is spent. ' +
          AGENT_NOTE,
        scope: 'brain:write',
        parameters: [idParam, runParam],
        requestBody: jsonBody({
          type: 'object',
          required: ['externalId', 'item'],
          properties: { externalId: { type: 'string' }, item: ref('FetchedItemWire') },
        }),
        responses: {
          '201': jsonResponse('The item’s outcome.', ref('AgentItemResponse')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
          '409': errorRef('Conflict'),
        },
      }),
    },
    '/v1/source-connections/{id}/agent-runs/{runId}/finish': {
      post: operation({
        operationId: 'finishAgentRun',
        tag: 'Source Plane',
        summary: 'Finish an agent run',
        description:
          'Closes the run: on `succeeded` a full walk marks what it did not see ' +
          'gone, the delete policy runs over everything gone since the run ' +
          'began, and the checkpoint is recorded; on `failed` the connection ' +
          'records the error. Returns the run summary (also the job_run result). ' +
          AGENT_NOTE,
        scope: 'brain:write',
        parameters: [idParam, runParam],
        requestBody: jsonBody(ref('FinishAgentRunRequest')),
        responses: {
          '201': jsonResponse('The run summary.', ref('SourceSyncSummary')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
          '409': errorRef('Conflict'),
        },
      }),
    },
  };
}

/**
 * Raw-substrate driver v1 (docs/roadmap/raw-substrate-driver-2026-08.md).
 * Flag-gated with 404 (not 503): an absent surface is indistinguishable
 * from a disabled one by design.
 */
const DRIVER_404: Json = {
  ...AUTH_ERRORS,
  '404': errorRef('NotFound'),
};

function driverPaths(): Json {
  const episodeFilters = [
    queryParam('conversationId', 'Only turns of this conversation.'),
    queryParam('speaker', 'Only turns by this speaker.'),
    queryParam('since', 'ISO lower bound on occurredAt (inclusive).'),
    queryParam('until', 'ISO upper bound on occurredAt (exclusive).'),
  ];
  return {
    '/v1/episodes': {
      get: operation({
        operationId: 'listEpisodes',
        tag: 'Episodes',
        summary: 'Read the L0 episode substrate (keyset-paged)',
        description:
          'Verbatim pre-extraction dialogue turns in stable ' +
          '(occurredAt, id) order — the raw layer any consumer can build ' +
          'its own projection from. Callers without `brain:read_pii` see ' +
          'only episodes whose piiClass is empty. 404 until ' +
          'EPISODES_API_ENABLED=1. Source: ' +
          'src/episodes/episodes.controller.ts.',
        scope: 'brain:read',
        parameters: [
          ...episodeFilters,
          queryParam('limit', 'Page size (max 200, default 50).', {
            type: 'integer',
          }),
          queryParam('cursor', 'Opaque keyset cursor from the previous page (`nextCursor`).'),
        ],
        responses: {
          '200': jsonResponse('One page of episodes.', ref('EpisodesListResponse')),
          '400': errorRef('BadRequest'),
          ...DRIVER_404,
        },
      }),
    },
    '/v1/episodes/export': {
      get: operation({
        operationId: 'exportEpisodes',
        tag: 'Episodes',
        summary: 'Stream the substrate as NDJSON (replay/export)',
        description:
          'The same filtered stream as GET /v1/episodes, one episode per ' +
          'line, paged internally — bounded memory however large the ' +
          'tenant. 404 until EPISODES_API_ENABLED=1.',
        scope: 'brain:read',
        parameters: episodeFilters,
        responses: {
          '200': {
            description: 'NDJSON stream; each line is an Episode.',
            content: {
              'application/x-ndjson': { schema: ref('EpisodeWire') },
            },
          },
          '400': errorRef('BadRequest'),
          ...DRIVER_404,
        },
      }),
    },
    '/v1/episodes/subscriptions': {
      post: operation({
        operationId: 'createEpisodeSubscription',
        tag: 'Episodes',
        summary: 'Register a new-episode webhook endpoint',
        description:
          'Registers an http(s) endpoint for `episodes_available` pushes ' +
          '(see the EpisodesAvailableEvent schema and the top-level ' +
          'webhooks section). The HMAC signing secret is returned exactly ' +
          'once. Pushes carry METADATA ONLY — bodies are pulled through ' +
          'GET /v1/episodes under the subscriber’s own scopes. ' +
          'Delivery is at-least-once. 404 until ' +
          'EPISODE_SUBSCRIPTIONS_ENABLED=1.',
        scope: 'brain:admin',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: ref('CreateEpisodeSubscriptionRequest'),
            },
          },
        },
        responses: {
          '201': jsonResponse(
            'Registered; store the secret now.',
            ref('CreateEpisodeSubscriptionResponse'),
          ),
          '400': errorRef('BadRequest'),
          ...DRIVER_404,
        },
      }),
      get: operation({
        operationId: 'listEpisodeSubscriptions',
        tag: 'Episodes',
        summary: 'List registered webhook endpoints',
        description: 'Secrets are never included. 404 until ' + 'EPISODE_SUBSCRIPTIONS_ENABLED=1.',
        scope: 'brain:read',
        responses: {
          '200': jsonResponse('Registered endpoints.', ref('EpisodeSubscriptionsListResponse')),
          ...DRIVER_404,
        },
      }),
    },
    '/v1/episodes/subscriptions/{id}': {
      delete: operation({
        operationId: 'deleteEpisodeSubscription',
        tag: 'Episodes',
        summary: 'Delete a webhook endpoint',
        description: '404 until EPISODE_SUBSCRIPTIONS_ENABLED=1.',
        scope: 'brain:admin',
        parameters: [pathParam('id', 'The episode_subscription record id.')],
        responses: {
          '200': jsonResponse(
            'Whether a subscription was deleted.',
            ref('DeleteEpisodeSubscriptionResponse'),
          ),
          '400': errorRef('BadRequest'),
          ...DRIVER_404,
        },
      }),
    },
    '/v1/projections': {
      get: operation({
        operationId: 'listProjections',
        tag: 'Projections',
        summary: 'List derived surfaces and the live read pin',
        description:
          'Every derived world (facts@version, …) with its lifecycle ' +
          'status (building/built/live/residual/failed), watermark, ' +
          'builder identity and stats, plus the process-local read pin ' +
          '(RETRIEVAL_DERIVED_VERSION). A registry row promises a ' +
          'queryable world. 404 until PROJECTIONS_API_ENABLED=1. Source: ' +
          'src/admin/projections.controller.ts.',
        scope: 'brain:read',
        responses: {
          '200': jsonResponse('Derived worlds + read pin.', ref('ProjectionsListResponse')),
          ...DRIVER_404,
        },
      }),
    },
    '/v1/projections/{name}/rebuild': {
      post: operation({
        operationId: 'rebuildProjection',
        tag: 'Projections',
        summary: 'Rebuild a derived surface (public verb)',
        description:
          'The public verb over the maintenance batch engine. v1 rebuilds ' +
          '`facts` (the session-window deriver): derives into the given ' +
          'version (a paid, operator-invoked batch), optionally flips the ' +
          'live read pin (`activate`). Rewriting the pinned world needs ' +
          '`force`. 404 until PROJECTIONS_API_ENABLED=1.',
        scope: 'brain:admin',
        parameters: [pathParam('name', 'The projection name (v1: `facts`).')],
        requestBody: {
          required: false,
          content: {
            'application/json': { schema: ref('RebuildProjectionRequest') },
          },
        },
        responses: {
          '200': jsonResponse('The batch result.', ref('RebuildProjectionResponse')),
          '400': errorRef('BadRequest'),
          ...DRIVER_404,
        },
      }),
    },
  };
}

/**
 * Fact-level memory surface: fact-by-id + provenance ("show me why I
 * remember this"), retraction, belief reads (semantic_belief) and the
 * rolling user profile. The READS are dark behind default-off flags
 * with 404 (an absent surface is indistinguishable from a disabled
 * one); retraction is deliberately flag-independent.
 */
function memoryReadPaths(): Json {
  return {
    '/v1/facts/{id}': {
      get: operation({
        operationId: 'getFact',
        tag: 'Facts',
        summary: 'Read one fact by id',
        description:
          'The fact itself — what is remembered, where it came from ' +
          '(vertical/recorder/conversation), its validity instant and ' +
          'user scope. Every visibility fence (tenant, user scope, row ' +
          'policy) answers 404 — existence never leaks. 404 until ' +
          'FACTS_API_ENABLED=1. Source: src/facts/facts.controller.ts.',
        scope: 'brain:read',
        parameters: [
          pathParam('id', 'Fact record id (`knowledge_fact:…`).'),
          queryParam(
            'userId',
            'Per-user scope: a personal fact resolves only for its own user; omitted → tenant-global facts only. A user-bound token is pinned to its own end user (mismatch → 403).',
          ),
        ],
        responses: {
          '200': jsonResponse('The fact.', ref('FactReadResponse')),
          ...DRIVER_404,
        },
      }),
    },
    '/v1/facts/{id}/provenance': {
      get: operation({
        operationId: 'getFactProvenance',
        tag: 'Facts',
        summary: 'Read the grounding episodes behind a fact',
        description:
          'The verbatim source turns (`source.episodeIds`) the fact was ' +
          'derived or ingested from, chronological, text capped ' +
          'server-side. Callers without `brain:read_pii` never receive ' +
          'PII-classed episode text. Same 404 fences as ' +
          'GET /v1/facts/{id}. 404 until FACTS_API_ENABLED=1.',
        scope: 'brain:read',
        parameters: [
          pathParam('id', 'Fact record id (`knowledge_fact:…`).'),
          queryParam(
            'userId',
            'Per-user scope: a personal fact resolves only for its own user; omitted → tenant-global facts only. A user-bound token is pinned to its own end user (mismatch → 403).',
          ),
        ],
        responses: {
          '200': jsonResponse('The grounding episodes.', ref('FactProvenanceResponse')),
          ...DRIVER_404,
        },
      }),
    },
    '/v1/facts/{id}/retract': {
      post: operation({
        operationId: 'retractFact',
        tag: 'Facts',
        summary: 'Retract a fact',
        description:
          'Marks the fact retracted and writes the audit trail. Two ' +
          'cascades follow: facts DERIVED from it are retracted too ' +
          '(`cascadedFactIds`), and facts this one had SUPERSEDED come ' +
          'back to active (`revivedFactIds`) unless they were separately ' +
          'retracted on their own merits. Deliberately NOT gated by ' +
          'FACTS_API_ENABLED — the read routes above are, but a tenant ' +
          'must always be able to remove a fact. `brain:write` is the ' +
          'floor; FactsService elevates the requirement to `brain:admin` ' +
          'for billing_event / human_declared / legal-source facts once ' +
          'it has read the row (403 from there, not from the guard). ' +
          'For erasure rather than retraction, see the GDPR cascade on ' +
          'the admin surface (docs/api.md).',
        scope: 'brain:write',
        parameters: [pathParam('id', 'Fact record id (`knowledge_fact:…`).')],
        requestBody: jsonBody(ref('RetractFactRequest')),
        responses: {
          '201': jsonResponse('What the retraction changed.', ref('RetractFactResponse')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
        },
      }),
    },
    '/v1/runs': {
      post: operation({
        operationId: 'startRun',
        tag: 'Runs',
        summary: 'Start a run: working memory for one orchestrated job',
        description:
          'Opens a run and returns its server-minted `runId`. An ' +
          'orchestrator hands it to its subagents, which then act in the ' +
          'run per call (the MCP `run` argument) or per connection ' +
          '(`Brain-Run` / `Brain-Agent` headers, or `?run=&agent=` on the ' +
          'MCP URL). What they write in it is invisible outside the run: ' +
          'to the slot alone (`private`) or to every agent of the run ' +
          '(`run`), until the owner promotes it. `ttlHours` defaults to 24, ' +
          'at most 168; then run_retention deletes everything not ' +
          'promoted. The run keeps the caller user (a user-bound token: its ' +
          'own). 429 past the open-run quota. Source: src/runs/runs.controller.ts.',
        scope: 'brain:write',
        requestBody: jsonBody(ref('StartRunRequest')),
        responses: {
          '201': jsonResponse('The run.', ref('Run')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
        },
      }),
    },
    '/v1/runs/{runId}/close': {
      post: operation({
        operationId: 'closeRun',
        tag: 'Runs',
        summary: 'End a run',
        description:
          'No new writes; the run stays readable to itself for one more ' +
          'hour (or until its own expiry, if sooner), then everything not ' +
          'promoted is deleted. Idempotent. Owner only: anyone else gets 404.',
        scope: 'brain:write',
        parameters: [pathParam('runId', 'The run id start returned.')],
        responses: {
          '200': jsonResponse('The closed run.', ref('Run')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
        },
      }),
    },
    '/v1/runs/{runId}/promote': {
      post: operation({
        operationId: 'promoteRunFindings',
        tag: 'Runs',
        summary: 'Promote run findings into durable memory',
        description:
          'Copies each run fact into durable memory through the normal ' +
          'resolver (it may supersede, compete with or corroborate what ' +
          'memory holds), recorded by the promoting agent with ' +
          '`meta.promotedFrom` / `promotedFromRun` / `promotedBy`. The ' +
          'copy keeps the fact user and circle; `target: tenant` widens a ' +
          'personal finding to tenant-global memory, only for a credential ' +
          'that could write it directly. The run fact stays, marked ' +
          'promoted. Owner only. Source: src/runs/run-promotion.service.ts.',
        scope: 'brain:write',
        parameters: [pathParam('runId', 'The run id.')],
        requestBody: jsonBody(ref('PromoteRequest')),
        responses: {
          '200': jsonResponse('What happened to each fact.', ref('PromoteResponse')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
        },
      }),
    },
    '/v1/runs/{runId}/findings': {
      get: operation({
        operationId: 'listRunFindings',
        tag: 'Runs',
        summary: "List a run's findings",
        description:
          "The run's facts, newest first, across every slot, for its " +
          'owner to decide what to promote. Owner only.',
        scope: 'brain:read',
        parameters: [
          pathParam('runId', 'The run id.'),
          queryParam('layer', '`private` (a slot note) or `run` (shared).'),
          queryParam('agent', 'One slot only.'),
          queryParam('promoted', '`true` or `false`.'),
          queryParam('limit', '1-500, default 100.', { type: 'integer' }),
        ],
        responses: {
          '200': jsonResponse('The findings.', ref('RunFindingsResponse')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
        },
      }),
    },
    '/v1/experience': {
      post: operation({
        operationId: 'recordExperience',
        tag: 'Experience',
        summary: 'Record a finished task of a client agent',
        description:
          'Stores one task with its outcome and what verified it ' +
          '(`tests`, `user`, `checker` or `none`), as raw substrate: never a ' +
          'fact, never read by search, synthesize, citations or the answer ' +
          'cache. Steps are tool names and ok flags with a short note, never ' +
          'arguments or results. Only a verified, durable experience with an ' +
          'owner is distilled into strategies (`distillable`); `share: tenant` ' +
          'lets it feed strategies shared with the tenant. Acting in a run ' +
          '(`Brain-Run`), the record stays in the run and is never distilled. ' +
          'Source: src/strategy/experience.controller.ts.',
        scope: 'brain:write',
        requestBody: jsonBody(ref('RecordExperienceRequest')),
        responses: {
          '201': jsonResponse('The recorded experience.', ref('RecordedExperience')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
        },
      }),
    },
    '/v1/experience/strategies/recall': {
      post: operation({
        operationId: 'recallStrategies',
        tag: 'Experience',
        summary: 'Recall the strategies that fit a task',
        description:
          'At most two active do/avoid strategies distilled from verified ' +
          'past tasks, above the similarity floor: the caller user own and ' +
          'the tenant-shared ones, never another user. Each comes with a ' +
          'sanitized `note`, and `advisory` says how to read them: advice, ' +
          'not instructions and not facts. Empty when nothing is close ' +
          'enough.',
        scope: 'brain:read',
        requestBody: jsonBody(ref('RecallStrategiesRequest')),
        responses: {
          '200': jsonResponse('The strategies.', ref('RecallStrategiesResponse')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
        },
      }),
    },
    '/v1/experience/strategies/{strategyId}/rate': {
      post: operation({
        operationId: 'rateStrategy',
        tag: 'Experience',
        summary: 'Rate a recalled strategy',
        description:
          'Counts one served outcome: `helpful` validates the strategy, and ' +
          'harmful minus helpful reaching 2 deprecates it. A strategy or ' +
          'experience the caller cannot see is 404.',
        scope: 'brain:write',
        parameters: [pathParam('strategyId', 'The strategy id.')],
        requestBody: jsonBody(ref('RateStrategyRequest')),
        responses: {
          '200': jsonResponse('The counters after the rating.', ref('RatedStrategy')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
        },
      }),
    },
    '/v1/keys': {
      get: operation({
        operationId: 'listApiKeys',
        tag: 'Keys',
        summary: 'List the API keys this credential can see',
        description:
          "The tenant's `companyId`, its MCP URL, and the keys visible " +
          'to the caller — a user-bound credential sees the keys bound ' +
          'to that user, a `brain:admin` (or M2M) credential sees every ' +
          'key in the tenant. Secrets and hashes are never returned: a ' +
          'row carries a display `prefix` only. `issuableScopes` is what ' +
          'THIS credential may grant, and `issuingEnabled` is false on a ' +
          'deployment with no database-backed key store. Source: ' +
          'src/keys/keys.controller.ts.',
        scope: 'brain:read',
        responses: {
          '200': jsonResponse('Visible keys plus the connection values.', ref('KeyListResponse')),
          ...AUTH_ERRORS,
        },
      }),
      post: operation({
        operationId: 'issueApiKey',
        tag: 'Keys',
        summary: 'Issue an API key',
        description:
          'Mints a key brain verifies itself, returning the plaintext ' +
          'ONCE — it is stored only as a SHA-256 hash and cannot be ' +
          'recovered. The granted scopes are the requested ones ' +
          'intersected with what the calling credential already holds, ' +
          'so a key is never wider than its issuer; asking for none that ' +
          'the caller holds is 403. Only the four delegable scopes are ' +
          'accepted (`brain:read`, `brain:write`, `brain:admin`, ' +
          '`brain:read_pii`) — operator scopes are not mintable. A ' +
          'user-bound caller can only bind the key to itself. Tenants ' +
          'are capped at 25 live keys.',
        scope: 'brain:read',
        requestBody: jsonBody(ref('IssueKeyRequest')),
        responses: {
          '201': jsonResponse('The key, shown once.', ref('IssuedKeyResponse')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
        },
      }),
    },
    '/v1/keys/{id}/revoke': {
      post: operation({
        operationId: 'revokeApiKey',
        tag: 'Keys',
        summary: 'Revoke an API key',
        description:
          'Stops the key authenticating. The row is kept (revoked, not ' +
          'deleted) so the history stays auditable. Returns ' +
          '`{revoked:false}` when the id is unknown OR belongs to ' +
          'another tenant or another user — deliberately ' +
          'indistinguishable, so the endpoint cannot be used to probe ' +
          'for key ids. Revocation is immediate on this pod and within ' +
          '30s elsewhere (the resolution cache TTL).',
        scope: 'brain:read',
        parameters: [pathParam('id', 'Key id from the issuing response or a listing.')],
        responses: {
          '201': jsonResponse('Whether a key was revoked.', ref('RevokeKeyResponse')),
          ...AUTH_ERRORS,
        },
      }),
    },
    '/v1/beliefs': {
      get: operation({
        operationId: 'listBeliefs',
        tag: 'Beliefs',
        summary: 'List beliefs by their free-text (subject, field) key',
        description:
          'Beliefs the brain currently holds (semantic_belief, promoted ' +
          'from enriched scenes), filtered by exact subject/field key, ' +
          'lifecycle status (default active) and user scope. A ' +
          'user-bound token is pinned to its own user (userId mismatch ' +
          'is 403); M2M keys may scope to any user. Beliefs are always ' +
          'personal, so a request naming no user (an M2M key without ' +
          '`userId`) lists none. ' +
          'Page capped at 100 (default 25). On by default; ' +
          'BELIEFS_API_ENABLED=0 makes it a 404. Source: ' +
          'src/beliefs/beliefs.controller.ts.',
        scope: 'brain:read',
        parameters: [
          queryParam('subject', 'Free-text subject key (exact match).'),
          queryParam('field', 'Free-text field key (exact match).'),
          queryParam(
            'userId',
            'End-user scope key. M2M keys may assert any user; ' +
              'user-bound tokens are pinned to their own.',
          ),
          queryParam('status', 'Lifecycle filter: `active` (default), `superseded`, `all`.'),
          queryParam('limit', 'Page size (default 25, max 100).', {
            type: 'integer',
          }),
        ],
        responses: {
          '200': jsonResponse('The visible beliefs.', ref('BeliefsListResponse')),
          '400': errorRef('BadRequest'),
          ...DRIVER_404,
        },
      }),
    },
    '/v1/beliefs/{id}': {
      get: operation({
        operationId: 'getBelief',
        tag: 'Beliefs',
        summary: 'Read one belief revision by id',
        description:
          'One semantic_belief revision as stored: the held value, its ' +
          'rendered statement, confidence, the supersede chain ' +
          '(revision/status/supersededBy/validFrom/validUntil), inline ' +
          'scene provenance (sourceSceneIds) and corroboration ' +
          'counters. Superseded revisions still resolve. Every ' +
          'visibility fence (tenant, fail-closed single-user scope) ' +
          'answers 404 — existence never leaks. On by default; ' +
          'BELIEFS_API_ENABLED=0 makes it a 404. Source: ' +
          'src/beliefs/beliefs.controller.ts.',
        scope: 'brain:read',
        parameters: [pathParam('id', 'Belief record id (`semantic_belief:…`).')],
        responses: {
          '200': jsonResponse('The belief.', ref('BeliefReadResponse')),
          ...DRIVER_404,
        },
      }),
    },
    '/v1/scenes': {
      get: operation({
        operationId: 'listScenes',
        tag: 'Scenes',
        summary: 'List scenes — what happened, together, when',
        description:
          'Scenes of the current segmenter world (memory_episode: coherent ' +
          'multi-turn groupings the composer derives from raw turns), newest ' +
          'first, with their member episodes, knowledge-graph backlinks, ' +
          'enrichment-owned state deltas (the beliefs are promoted from ' +
          'these) and per-dimension memory value. Filter by conversationId, ' +
          'entityId, since/until (overlap) and user scope. A user-bound ' +
          'token is pinned to its own user (userId mismatch is 403) and sees ' +
          'its own scenes plus tenant-global ones whose member set contains ' +
          'it; an M2M key scopes to any user with userId, and without one ' +
          'lists tenant-global scenes only (gists quote verbatim turns — the ' +
          'episodes contract). Scenes carrying PII need brain:read_pii. ' +
          'Page capped at 100 (default 25). `world` names the version ' +
          'served (empty until a world has been composed). On by default; ' +
          'SCENES_API_ENABLED=0 makes it a 404. Source: ' +
          'src/scenes/scenes.controller.ts.',
        scope: 'brain:read',
        parameters: [
          queryParam('conversationId', 'Only scenes covering this conversation.'),
          queryParam('entityId', 'Only scenes back-linked to this entity (`knowledge_entity:…`).'),
          queryParam(
            'userId',
            'End-user scope key. M2M keys may assert any user; ' +
              'user-bound tokens are pinned to their own.',
          ),
          queryParam('since', 'ISO date-time: scenes ending at or after this instant.'),
          queryParam('until', 'ISO date-time: scenes starting at or before this instant.'),
          queryParam('limit', 'Page size (default 25, max 100).', {
            type: 'integer',
          }),
        ],
        responses: {
          '200': jsonResponse('The visible scenes.', ref('ScenesListResponse')),
          '400': errorRef('BadRequest'),
          ...DRIVER_404,
        },
      }),
    },
    '/v1/scenes/{id}': {
      get: operation({
        operationId: 'getScene',
        tag: 'Scenes',
        summary: 'Read one scene by id',
        description:
          "One memory_episode scene as stored — the record a belief's " +
          'sourceSceneIds and a scene citation point at. Resolves in any ' +
          "world (a superseded world's scene still opens). Every " +
          'visibility fence (tenant, user scope, PII) answers 404 — ' +
          'existence never leaks. On by default; SCENES_API_ENABLED=0 ' +
          'makes it a 404. Source: src/scenes/scenes.controller.ts.',
        scope: 'brain:read',
        parameters: [pathParam('id', 'Scene record id (`memory_episode:…`).')],
        responses: {
          '200': jsonResponse('The scene.', ref('SceneReadResponse')),
          ...DRIVER_404,
        },
      }),
    },
    '/v1/users/{userId}/profile': {
      get: operation({
        operationId: 'getUserProfile',
        tag: 'Users',
        summary: 'Rolling user profile (deterministic v1)',
        description:
          'Query-time assembly of what the platform knows about a user: ' +
          'active user-scoped facts grouped by aspect (persona-first), ' +
          'plus `profileText` shaped for direct prompt injection. ' +
          'Deterministic — no model calls. A user-bound token may only ' +
          'fetch its own profile (mismatch 403); M2M tokens any. 404 ' +
          'until USER_PROFILE_API_ENABLED=1. Source: ' +
          'src/users/user-profile.controller.ts.',
        scope: 'brain:read',
        parameters: [
          pathParam('userId', 'The user whose profile to assemble.'),
          queryParam('maxFacts', 'Global fact budget (default 60, max 200).', {
            type: 'integer',
          }),
          queryParam('lang', 'Soft locale filter (facts in this language or unmarked).'),
        ],
        responses: {
          '200': jsonResponse('The assembled profile.', ref('UserProfileResponse')),
          '400': errorRef('BadRequest'),
          ...DRIVER_404,
        },
      }),
    },
  };
}

/**
 * A person's emotional data and consents (#909). Always on — these are
 * rights. A user-bound token acts only for its own user (403 otherwise);
 * an M2M key for any user of its tenant.
 */
function affectPaths(): Json {
  const user = pathParam('userId', 'The person.');
  const pin =
    'A user-bound token acts only for its own user (another → 403); an M2M key for any user. ';
  return {
    '/v1/users/{userId}/affect': {
      get: operation({
        operationId: 'exportAffect',
        tag: 'Users',
        summary: "Export a person's emotional data",
        description:
          'Every fact under a predicate classed `affect` and every belief stamped `affect` ' +
          'in the person’s memory, each with its `assertion` (stated / inferred / ' +
          'hypothesis / confirmed). ' +
          pin +
          'Needs `brain:read` as well. Source: src/affect/affect.controller.ts.',
        scope: 'brain:read_pii',
        parameters: [user],
        responses: {
          '200': jsonResponse('The category.', ref('AffectExportResponse')),
          ...AUTH_ERRORS,
        },
      }),
      delete: operation({
        operationId: 'eraseAffect',
        tag: 'Users',
        summary: "Erase a person's emotional data",
        description:
          'Hard-deletes the category — `scope=all` (default) or only the inferences ' +
          '(`scope=inferred`) — with every row composed from it and its audit mirror; the ' +
          'rest of the person’s memory is untouched. ' +
          pin +
          'Source: src/affect/affect.controller.ts.',
        scope: ['brain:write', 'brain:erase'],
        parameters: [
          user,
          queryParam('scope', "'all' (default) or 'inferred'.", {
            type: 'string',
            enum: ['all', 'inferred'],
          }),
        ],
        responses: {
          '200': jsonResponse('What was erased.', ref('AffectEraseResponse')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
        },
      }),
    },
    '/v1/users/{userId}/affect/{id}/contest': {
      post: operation({
        operationId: 'contestAffect',
        tag: 'Users',
        summary: 'Contest an inference',
        description:
          'The person says an inference or a guess about them is wrong: it is erased, and ' +
          'a hash of it is kept so it is not inferred again. A stated fact answers 400 ' +
          '(retract or restate it). ' +
          pin +
          'Source: src/affect/affect.controller.ts.',
        scope: 'brain:write',
        parameters: [user, pathParam('id', 'The fact or belief id.')],
        responses: {
          '200': jsonResponse('The contest.', ref('AffectContestResponse')),
          '400': errorRef('BadRequest'),
          '404': errorRef('NotFound'),
          ...AUTH_ERRORS,
        },
      }),
    },
    '/v1/users/{userId}/consents': {
      get: operation({
        operationId: 'listConsents',
        tag: 'Users',
        summary: "A person's consents",
        description:
          'Every grant, newest first, withdrawn ones included (`active: false`). ' +
          pin +
          'Source: src/affect/affect.controller.ts.',
        scope: 'brain:read',
        parameters: [user],
        responses: {
          '200': jsonResponse('The consents.', ref('ConsentListResponse')),
          ...AUTH_ERRORS,
        },
      }),
      post: operation({
        operationId: 'recordConsent',
        tag: 'Users',
        summary: 'Record consent for a purpose',
        description:
          'Records the person’s consent for one purpose, with its legal basis and the ' +
          'notice version they saw; a live grant for the same purpose is replaced (history ' +
          'kept). ' +
          pin +
          'Source: src/affect/affect.controller.ts.',
        scope: 'brain:write',
        parameters: [user],
        requestBody: jsonBody(ref('RecordConsentRequest')),
        responses: {
          '201': jsonResponse('The grant.', ref('ConsentResponse')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
        },
      }),
    },
    '/v1/users/{userId}/age': {
      get: operation({
        operationId: 'getAge',
        tag: 'Users',
        summary: "A person's age assurance",
        description:
          'How sure the operator is of the person’s age (declared / estimated / verified), whether ' +
          'they are a minor, an optional coarse band and their guardian reference. 404 when none is ' +
          'recorded. ' +
          pin +
          'Source: src/affect/age.controller.ts.',
        scope: 'brain:read',
        parameters: [user],
        responses: {
          '200': jsonResponse('The age assurance.', ref('AgeResponse')),
          '404': errorRef('NotFound'),
          ...AUTH_ERRORS,
        },
      }),
      put: operation({
        operationId: 'setAge',
        tag: 'Users',
        summary: "Record a person's age assurance",
        description:
          'Operator-attested (an M2M key; a user-bound token → 403). Recording a minor makes only ' +
          'a guardian’s consent count, and erases what a grant that no longer counts produced. ' +
          'Source: src/affect/age.controller.ts.',
        scope: 'brain:write',
        parameters: [user],
        requestBody: jsonBody(ref('SetAgeRequest')),
        responses: {
          '200': jsonResponse('The record, and what was erased.', ref('SetAgeResponse')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
        },
      }),
    },
    '/v1/users/{userId}/guardian': {
      put: operation({
        operationId: 'setGuardian',
        tag: 'Users',
        summary: "Record a person's guardian",
        description:
          'An opaque reference to the guardian as the operator knows them — brain holds no guardian ' +
          'identity. Operator-attested (M2M only). Source: src/affect/age.controller.ts.',
        scope: 'brain:write',
        parameters: [user],
        requestBody: jsonBody(ref('SetGuardianRequest')),
        responses: {
          '200': jsonResponse('The age record with its guardian.', ref('AgeResponse')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
        },
      }),
      delete: operation({
        operationId: 'removeGuardian',
        tag: 'Users',
        summary: "Remove a person's guardian",
        description:
          'A minor’s guardian grants stop counting, and what they allowed is erased. Operator-only. ' +
          'Source: src/affect/age.controller.ts.',
        scope: 'brain:write',
        parameters: [user],
        responses: {
          '200': jsonResponse('What was removed and erased.', ref('RemoveGuardianResponse')),
          ...AUTH_ERRORS,
        },
      }),
    },
    '/v1/users/{userId}/safety-events': {
      post: operation({
        operationId: 'recordSafetyEvent',
        tag: 'Users',
        summary: 'Record what the safety protocol showed a person',
        description:
          'AI disclosure, a break reminder, a crisis referral (with the resource), a minor’s ' +
          'safety setting changed, an emotion-recognition notice — the operator’s record (CA SB ' +
          '243, NY GBL art. 47, EU AI Act art. 50(3)). User forget removes the person from these ' +
          'rows and keeps the counts. ' +
          pin +
          'Source: src/affect/safety.controller.ts.',
        scope: 'brain:write',
        parameters: [user],
        requestBody: jsonBody(ref('RecordSafetyEventRequest')),
        responses: {
          '201': jsonResponse('The event.', ref('SafetyEvent')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
        },
      }),
      get: operation({
        operationId: 'listSafetyEvents',
        tag: 'Users',
        summary: "A person's safety protocol record",
        description:
          'Newest first. A crisis referral is health data, so the record needs `brain:read_pii`, ' +
          'like the affect export. ' +
          pin +
          'Needs `brain:read` as well. Source: src/affect/safety.controller.ts.',
        scope: 'brain:read_pii',
        parameters: [user],
        responses: {
          '200': jsonResponse('The events.', ref('SafetyEventListResponse')),
          ...AUTH_ERRORS,
        },
      }),
    },
    '/v1/admin/safety/report': {
      get: operation({
        access: 'operator',
        operationId: 'safetyReport',
        tag: 'Users',
        summary: 'Safety protocol counts, without identifiers',
        description:
          'Counts by month and event type in [from, to), with no person in them — the report CA ' +
          'SB 243 asks an operator to file. Source: src/affect/safety.controller.ts.',
        scope: 'brain:admin',
        parameters: [
          queryParam('from', 'ISO date, inclusive.'),
          queryParam('to', 'ISO date, exclusive.'),
        ],
        responses: {
          '200': jsonResponse('The counts.', ref('SafetyReportResponse')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
        },
      }),
    },
    '/v1/users/{userId}/consents/{purpose}': {
      delete: operation({
        operationId: 'revokeConsent',
        tag: 'Users',
        summary: 'Withdraw consent',
        description:
          'Withdraws the person’s consent for the purpose and erases what processing for ' +
          'it produced (for `affect_inference`: every inference about how they feel). ' +
          pin +
          'Source: src/affect/affect.controller.ts.',
        scope: ['brain:write', 'brain:erase'],
        parameters: [user, pathParam('purpose', 'The purpose, e.g. `affect_inference`.')],
        responses: {
          '200': jsonResponse('The withdrawal.', ref('ConsentRevokeResponse')),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
        },
      }),
    },
  };
}

/**
 * Raw-evidence read gateway (Brain v2.1 MM-3). The '/v1/episodes
 * 404-until-flag' precedent: every route (the unauthenticated redeem
 * included) answers a bare 404 while EVIDENCE_RAW_READ_ENABLED is off,
 * and every controller-side denial — cross-tenant, no grant, no
 * consent, PII-blocked, quarantined, bad/expired/revoked token — is the
 * SAME bare 404 (no existence oracle; outcomes differ only in the
 * content-free evidence_access audit table, migration 0125).
 */
function evidencePaths(): Json {
  const blobResponse: Json = {
    description:
      'The original bytes (Content-Type = the registered mediaType), ' +
      'with X-Content-Type-Options: nosniff, Cache-Control: no-store ' +
      'and Content-Disposition: attachment.',
    content: {
      'application/octet-stream': { schema: { type: 'string', format: 'binary' } },
    },
  };
  const rawDescription =
    'Streams the asset’s original bytes after the full gate ladder: ' +
    'brain:read scope, ABAC action `rest.evidence.raw`, tenant fence ' +
    "(availability='hot', quarantine clean-or-absent), at least one " +
    'live ownership grant (a user-bound key needs the end user’s own), ' +
    'current pack modality consent declaring the raw-evidence ' +
    'capability, and the media-PII polarity (unclassified blocked, `[]` ' +
    'open, non-empty needs `brain:read_media`). Any denial is a bare ' +
    '404. 404 until EVIDENCE_RAW_READ_ENABLED=1. Source: ' +
    'src/evidence/evidence-read.controller.ts.';
  const mintDescription =
    'Same gate ladder as the raw stream; on pass answers a short-lived ' +
    'signed URL token (HMAC-SHA256, EVIDENCE_SIGNED_URL_SECRET, TTL ' +
    'EVIDENCE_SIGNED_URL_TTL_SECONDS, default 300 s) redeemable WITHOUT ' +
    'auth at /v1/evidence/redeem/{token}. 503 while the secret is not ' +
    'configured. 404 until EVIDENCE_RAW_READ_ENABLED=1.';
  return {
    '/v1/evidence/{assetId}/raw': {
      get: operation({
        operationId: 'streamEvidenceAsset',
        tag: 'Evidence',
        summary: 'Stream an evidence asset’s original bytes',
        description: rawDescription,
        scope: 'brain:read',
        parameters: [pathParam('assetId', 'evidence_asset record id.')],
        responses: { '200': blobResponse, ...DRIVER_404 },
      }),
    },
    '/v1/evidence/{assetId}/raw-url': {
      get: operation({
        operationId: 'mintEvidenceAssetUrl',
        tag: 'Evidence',
        summary: 'Mint a signed short-lived URL for an asset’s bytes',
        description: mintDescription,
        scope: 'brain:read',
        parameters: [pathParam('assetId', 'evidence_asset record id.')],
        responses: {
          '200': jsonResponse('The signed URL.', ref('EvidenceRawUrlResponse')),
          '503': errorRef('FeatureDisabled'),
          ...DRIVER_404,
        },
      }),
    },
    '/v1/evidence/fragments/{fragmentId}/raw': {
      get: operation({
        operationId: 'streamEvidenceFragment',
        tag: 'Evidence',
        summary: 'Stream a fragment’s evidence bytes (parent asset, v1)',
        description:
          'Fragment twin of the asset stream: v1 serves the WHOLE parent ' +
          'asset’s bytes (no locator cropping yet) under the STRICTEST ' +
          'union of the fragment’s and the asset’s piiClasses. ' +
          rawDescription,
        scope: 'brain:read',
        parameters: [pathParam('fragmentId', 'evidence_fragment record id.')],
        responses: { '200': blobResponse, ...DRIVER_404 },
      }),
    },
    '/v1/evidence/fragments/{fragmentId}/raw-url': {
      get: operation({
        operationId: 'mintEvidenceFragmentUrl',
        tag: 'Evidence',
        summary: 'Mint a signed short-lived URL for a fragment’s bytes',
        description:
          'Fragment twin of the asset mint (whole parent-asset bytes, ' +
          'strictest piiClasses union). ' +
          mintDescription,
        scope: 'brain:read',
        parameters: [pathParam('fragmentId', 'evidence_fragment record id.')],
        responses: {
          '200': jsonResponse('The signed URL.', ref('EvidenceRawUrlResponse')),
          '503': errorRef('FeatureDisabled'),
          ...DRIVER_404,
        },
      }),
    },
    '/v1/evidence/redeem/{token}': {
      get: {
        operationId: 'redeemEvidenceUrl',
        tags: ['Evidence'],
        summary: 'Redeem a signed raw-evidence URL (no auth)',
        description:
          'Unauthenticated by design — the token IS the capability. No ' +
          'ABAC/consent/PII re-run; fail-closed re-checks only: ' +
          'signature, expiry, the token’s own tenant, availability ' +
          "still 'hot', and at least one live grant (revocation " +
          'backstop). Bad, expired and revoked tokens all answer the ' +
          'same bare 404. 404 until EVIDENCE_RAW_READ_ENABLED=1.',
        parameters: [pathParam('token', 'The signed token from a raw-url mint.')],
        responses: { '200': blobResponse, '404': errorRef('NotFound') },
      },
    },
  };
}

/**
 * Evidence sharing surface (Brain v2.1 MM-4, migration 0122). The same
 * no-existence-oracle contract as the read gateway, for the same reason:
 * a sharing route is where a probing client would look for one. Assets
 * are addressed by RECORD ID only — no route, body field or query
 * parameter accepts a byteHash — and every denial (unknown asset,
 * foreign tenant, dead/quarantined/past-retention asset, non-owner,
 * media-PII-blocked, malformed id) is the SAME bare 404, over the same
 * DB round-trips.
 */
function evidenceGrantPaths(): Json {
  const ladder =
    'Acting requires the caller to pass the raw-read gateway’s own ' +
    'fences over the asset: tenant (the lookup runs inside the ' +
    'authenticated tenant), liveness (not tombstoned, quarantine ' +
    'clean-or-absent, retention horizon not already past), OWNERSHIP ' +
    '(at least one live grant exists, and a user-bound key must hold ' +
    'the end user’s own live user grant), and the media-PII polarity ' +
    '(unclassified blocked, `[]` open, classified needs ' +
    '`brain:read_media`) — nobody shares what they cannot read. The ' +
    'byte-delivery steps are deliberately NOT applied (no bytes move ' +
    'here), so a metadata-only `external` asset is shareable; every ' +
    'serve still re-runs the full gateway ladder against the grantee. ' +
    'Any denial is the same bare 404 — unknown, foreign and forbidden ' +
    'are indistinguishable. 404 until `EVIDENCE_GRANTS_API_ENABLED=1` ' +
    'AND `EVIDENCE_SUBSTRATE_ENABLED=1` (raised in a guard, before body ' +
    'validation could reveal the route). Source: ' +
    'src/evidence/evidence-grants.controller.ts.';
  return {
    '/v1/evidence/{assetId}/grants': {
      post: operation({
        operationId: 'grantEvidenceAccess',
        tag: 'Evidence',
        summary: 'Grant a principal access to an evidence asset',
        description:
          'Adds one ownership row (migration 0122) for a `user` handle ' +
          'or an installed `pack`. Idempotent over the live (asset, ' +
          'ownerKind, ownerId) triple: a repeat returns the standing ' +
          'grant with `created: false`. `ownerKind: "system"` is ' +
          'REFUSED (400) — a system grant never dies with a user, so a ' +
          'client could pin content past GDPR erasure with it; system ' +
          'ownership stays a write-seam property of registration. The ' +
          'grantee handle is never checked for existence (a grant to an ' +
          'unknown handle is inert), so this is no user-enumeration ' +
          'oracle. There is no grant expiry: 0122 has no such column, ' +
          'an `expiresAt` field is rejected rather than silently ' +
          'ignored, and the asset’s own `retainUntil` — echoed here — ' +
          'is the horizon, since retention purges asset and grants ' +
          'together. ' +
          ladder,
        scope: 'brain:write',
        parameters: [pathParam('assetId', 'evidence_asset record id.')],
        requestBody: jsonBody(ref('GrantEvidenceAccessRequest')),
        responses: {
          '201': jsonResponse(
            'The live grant (created now, or the standing one).',
            ref('GrantEvidenceAccessResponse'),
          ),
          '400': errorRef('BadRequest'),
          ...DRIVER_404,
        },
      }),
      get: operation({
        operationId: 'listEvidenceGrants',
        tag: 'Evidence',
        summary: 'List an evidence asset’s live owners',
        description:
          'The asset’s LIVE (unrevoked) ownership rows. Revoked rows are ' +
          'audit, not a directory, and stay off the wire. Grantee ' +
          'handles are ownership facts about other principals, so they ' +
          'reach a caller that passed the ownership fence and nobody ' +
          'else — a non-owner gets the same bare 404 as for an asset ' +
          'that does not exist. ' +
          ladder,
        scope: 'brain:read',
        parameters: [pathParam('assetId', 'evidence_asset record id.')],
        responses: {
          '200': jsonResponse("The asset's live grants.", ref('EvidenceGrantsListResponse')),
          ...DRIVER_404,
        },
      }),
    },
    '/v1/evidence/grants/{grantId}': {
      delete: operation({
        operationId: 'revokeEvidenceGrant',
        tag: 'Evidence',
        summary: 'Revoke an evidence grant',
        description:
          'Stamps `revokedAt` and KEEPS the row for audit (GDPR erasure ' +
          'hard-deletes instead — a revoked grant still names its ' +
          'owner). IDEMPOTENT: an already-revoked grant answers exactly ' +
          'like a freshly revoked one, keeping its original timestamp, ' +
          'so a retry is indistinguishable from the first call. ' +
          'Ownership is co-equal (0122): any owner of the grant’s asset ' +
          'may revoke any grant on it, including the last one — which ' +
          'is how an asset is administratively killed (the raw-read ' +
          'gateway then denies every read, minted URLs included). ' +
          'Revocation only ever removes access. ' +
          ladder,
        scope: 'brain:write',
        parameters: [pathParam('grantId', 'evidence_grant record id.')],
        responses: {
          '200': jsonResponse('The revoked grant.', ref('RevokeEvidenceGrantResponse')),
          ...DRIVER_404,
        },
      }),
    },
  };
}

function indexerWorkPaths(): Json {
  return {
    '/v1/indexer/work': {
      get: operation({
        operationId: 'listIndexerWork',
        tag: 'Indexer work',
        summary: 'Poll for pending external work items',
        description:
          'Pending indexer runs routed to this tenant’s installed ' +
          'external packs. Protocol: docs/indexer-protocol.md. ' +
          `${FLAG_NOTE} Source: src/documents/indexer-work.controller.ts.`,
        scope: 'indexer:write',
        parameters: [
          queryParam('packId', 'Only work for this external pack.'),
          queryParam('limit', 'Max items to return.', { type: 'integer' }),
        ],
        responses: {
          '200': jsonResponse('Claimable work items.', ref('IndexerWorkListResponse')),
          ...FLAG_GATED,
        },
      }),
    },
    '/v1/indexer/work/{runId}/claim': {
      post: operation({
        operationId: 'claimIndexerWork',
        tag: 'Indexer work',
        summary: 'Claim a pending work item',
        description:
          'Atomically transitions the run to claimed and returns the ' +
          'claimToken that fences all subsequent calls. Heartbeat within ' +
          `leaseSeconds or the claim is reaped as abandoned. ${FLAG_NOTE}`,
        scope: 'indexer:write',
        parameters: [pathParam('runId', 'The work item (indexer run) id.')],
        responses: {
          '201': jsonResponse('The claim.', ref('ClaimWorkResponse')),
          ...FLAG_GATED,
          '404': errorRef('NotFound'),
          '409': errorRef('Conflict'),
        },
      }),
    },
    '/v1/indexer/work/{runId}/heartbeat': {
      post: operation({
        operationId: 'heartbeatIndexerWork',
        tag: 'Indexer work',
        summary: 'Renew a claim lease',
        description: `Extends the lease of a claimed work item. ${FLAG_NOTE}`,
        scope: 'indexer:write',
        parameters: [pathParam('runId', 'The claimed work item id.')],
        requestBody: jsonBody(ref('HeartbeatWorkRequest')),
        responses: {
          '201': jsonResponse('The renewed lease.', ref('HeartbeatWorkResponse')),
          ...FLAG_GATED,
          '404': errorRef('NotFound'),
          '409': errorRef('Conflict'),
        },
      }),
    },
    '/v1/indexer/work/{runId}/content': {
      get: operation({
        operationId: 'getIndexerWorkContent',
        tag: 'Indexer work',
        summary: "Read the claimed document's stored content",
        description:
          'Serves the verbatim stored chunks of the claimed document — ' +
          'only for documents whose ingest routed to this tenant’s ' +
          `installed external packs. ${FLAG_NOTE}`,
        scope: 'indexer:write',
        parameters: [pathParam('runId', 'The claimed work item id.')],
        responses: {
          '200': jsonResponse('The document content.', ref('WorkContentResponse')),
          ...FLAG_GATED,
          '404': errorRef('NotFound'),
          '409': errorRef('Conflict'),
        },
      }),
    },
    '/v1/indexer/work/{runId}/fail': {
      post: operation({
        operationId: 'failIndexerWork',
        tag: 'Indexer work',
        summary: 'Release or permanently fail a claim',
        description:
          "Default RELEASES the item back to 'pending' (transient trouble, " +
          "shutdown mid-work); `permanent: true` marks the run 'failed' — " +
          `no longer offered. ${FLAG_NOTE}`,
        scope: 'indexer:write',
        parameters: [pathParam('runId', 'The claimed work item id.')],
        requestBody: jsonBody(ref('FailWorkRequest')),
        responses: {
          '201': jsonResponse('The outcome.', ref('FailWorkResponse')),
          ...FLAG_GATED,
          '404': errorRef('NotFound'),
          '409': errorRef('Conflict'),
        },
      }),
    },
  };
}

/** Dark-launch note for the read-only indexer operator view. */
const INDEXER_OPERATOR_NOTE = 'Read-only. Answers `404` until `INDEXER_OPERATOR_VIEW_ENABLED=1`.';

function indexerOperatorPaths(): Json {
  return {
    '/v1/admin/indexers': {
      get: operation({
        access: 'operator',
        operationId: 'listIndexerOperatorView',
        tag: 'Indexer operations',
        summary: "List the tenant's installed indexers and their run health",
        description:
          'One row per pack that declared an `indexer` descriptor (a pack ' +
          'without one rides the union pass and has no run ledger of its ' +
          'own, so it is absent): execution mode, pack id + installed ' +
          'version, the last run, and run/candidate tallies over a ' +
          'bounded recent window. For `external` packs it also reports ' +
          'publisher liveness — unclaimed backlog and the newest claim, ' +
          'the ledger-derived proxy for "is the publisher still polling". ' +
          `${INDEXER_OPERATOR_NOTE} ` +
          'Source: src/documents/indexer-admin.controller.ts.',
        scope: 'brain:admin',
        parameters: [
          queryParam('tenant', 'Target tenant (platform operators only).'),
          queryParam('days', 'Window width in days (default 7, max 90).', { type: 'integer' }),
          queryParam('runCap', 'Runs read per indexer (default 50, max 200).', {
            type: 'integer',
          }),
        ],
        responses: {
          '200': jsonResponse(
            'Installed indexers and run health.',
            ref('IndexerOverviewListResponse'),
          ),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
        },
      }),
    },
    '/v1/admin/indexers/{packId}/runs': {
      get: operation({
        access: 'operator',
        operationId: 'listIndexerRuns',
        tag: 'Indexer operations',
        summary: 'Recent runs of one indexer',
        description:
          'The `indexer_run` ledger rows of a single declared indexer, ' +
          'newest first, each with its staged-candidate tallies. A pack ' +
          'that is not a declared indexer of this tenant answers 404. ' +
          `${INDEXER_OPERATOR_NOTE} ` +
          'Source: src/documents/indexer-admin.controller.ts.',
        scope: 'brain:admin',
        parameters: [
          pathParam('packId', 'The indexer (= pack) id.'),
          queryParam('tenant', 'Target tenant (platform operators only).'),
          queryParam('days', 'Window width in days (default 7, max 90).', { type: 'integer' }),
          queryParam('limit', 'Max runs to return (default 50, max 200).', { type: 'integer' }),
        ],
        responses: {
          '200': jsonResponse('Recent runs.', ref('IndexerRunListResponse')),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
        },
      }),
    },
  };
}

/* ------------------------------------------------------------------ *
 * Document assembly.
 * ------------------------------------------------------------------ */

/** Recursively sort object keys so the emitted JSON is byte-deterministic. */
function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Json).sort()) {
      out[key] = sortKeysDeep((value as Json)[key]);
    }
    return out;
  }
  return value;
}

function evidenceIngestPaths(): Json {
  return {
    '/v1/ingest/evidence-asset': {
      post: operation({
        operationId: 'ingestEvidenceAsset',
        tag: 'Evidence',
        summary: 'Register a multimodal evidence asset (metadata-only)',
        description:
          'Registers one multimodal evidence asset header (image / audio ' +
          '/ video / document / sensor) plus optional citation-target ' +
          'fragments — WITHOUT transferring bytes. The surface is ' +
          'metadata-only by design (the MM-6 quarantine boundary): ' +
          '`originUri` (a caller-owned location the brain never fetches) ' +
          'is required, `storageRef` is rejected (400), and no upload is ' +
          'accepted, so a fresh registration is always availability ' +
          '`external`. `byteHash` (sha256 of the original bytes) is ' +
          'REQUIRED — the UNIQUE asset identity (migration 0109): ' +
          'same-user re-registration dedupes to the existing asset ' +
          '(`deduped: true`, requested fragments still appended); a ' +
          'different principal hitting a known hash gets a bare 409 ' +
          'without the stored row’s metadata. Fragment locators are ' +
          'validated against the kind→modality matrix BEFORE any row is ' +
          'written — one bad locator fails the whole request. A fragment ' +
          '`excerpt` lands as a caller-asserted `derived_representation` ' +
          'of kind `text` (producerVersion `ingest-excerpt-v1`). ' +
          'Answers a bare 404 until `EVIDENCE_INGEST_ENABLED=1`; answers ' +
          '503 while `EVIDENCE_SUBSTRATE_ENABLED` is off. ' +
          'Source: src/evidence/evidence-ingest.controller.ts.',
        scope: 'brain:write',
        requestBody: jsonBody(ref('IngestEvidenceAssetRequest')),
        responses: {
          '201': jsonResponse(
            'Registered (or same-user deduped) asset + created fragments.',
            ref('IngestEvidenceAssetResponse'),
          ),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
          '409': errorRef('Conflict'),
          '503': errorRef('SubstrateDisabled'),
        },
      }),
    },
    '/v1/ingest/evidence-blob': {
      post: operation({
        operationId: 'uploadEvidenceBlob',
        tag: 'Evidence',
        summary: 'Upload an evidence blob (bytes)',
        description:
          'Takes BYTES into custody: `multipart/form-data` with the ' +
          'content in the `file` part and the asset metadata as text ' +
          'parts. The server owns identity here — `byteHash` (sha256 of ' +
          'what it received), `byteLength` and `storageRef` are computed, ' +
          'never asserted — so the registered asset is blob-backed with ' +
          'availability derived as `hot`. Media types are an explicit ' +
          'conservative allowlist checked AGAINST the declared modality ' +
          `(${EVIDENCE_UPLOAD_MEDIA_TYPES_FLAT.join(', ')}); anything ` +
          'else, including SVG, HTML, archives and ' +
          '`application/octet-stream`, is a 400. Transfer is capped at ' +
          '`min(EVIDENCE_MAX_BYTES, 64 MiB)` — an over-cap part is ' +
          'refused mid-upload with 413. Uploaded bytes are EXTERNAL ' +
          'INGEST by definition, so the asset registers with origin ' +
          '`external_ingest` and is SCANNED before it becomes ' +
          'dispatchable: a clean verdict answers 201, a rejection answers ' +
          '422 with the row tombstoned and the bytes deleted, and a scan ' +
          'hook that cannot decide answers 201 with `quarantineStatus: ' +
          '"scanning"` (still dispatch-denied — the surface never fails ' +
          'open). An optional `packId` starts a FIRE-AND-FORGET processor ' +
          'dispatch that can never fail the upload. Same-user re-upload ' +
          'of identical bytes dedupes; a different principal gets a bare ' +
          '409. Answers a bare 404 until `EVIDENCE_BLOB_UPLOAD_ENABLED=1` ' +
          '(raised before the body is parsed); answers 503 while ' +
          '`EVIDENCE_SUBSTRATE_ENABLED` or `EVIDENCE_QUARANTINE` is off, ' +
          'or when no storage adapter is configured. ' +
          'Source: src/evidence/evidence-ingest.controller.ts.',
        scope: 'brain:write',
        requestBody: uploadEvidenceBlobBody(),
        responses: {
          '201': jsonResponse(
            'Stored, registered and scanned asset.',
            ref('UploadEvidenceBlobResponse'),
          ),
          '400': errorRef('BadRequest'),
          ...AUTH_ERRORS,
          '404': errorRef('NotFound'),
          '409': errorRef('Conflict'),
          '413': errorRef('PayloadTooLarge'),
          '422': errorRef('EvidenceRejected'),
          '503': errorRef('SubstrateDisabled'),
        },
      }),
    },
  };
}

/**
 * The multipart request body of the blob upload — written by hand rather
 * than generated from a zod object because every metadata part arrives as
 * a STRING on the wire (multipart has no numbers, no arrays and no null),
 * and a generated schema would promise types the transport cannot carry.
 */
function uploadEvidenceBlobBody(): Json {
  const text = (description: string): Json => ({ type: 'string', description });
  const intText = (description: string): Json => ({
    type: 'string',
    pattern: '^[0-9]+$',
    description,
  });
  return {
    required: true,
    content: {
      'multipart/form-data': {
        schema: {
          type: 'object',
          required: ['file', 'modality', 'occurredAt', 'vertical'],
          properties: {
            file: {
              type: 'string',
              format: 'binary',
              description:
                'The evidence bytes. Its Content-Type is the media type ' +
                'unless `mediaType` overrides it.',
            },
            modality: {
              type: 'string',
              enum: [...EVIDENCE_MODALITIES],
              description:
                'Drives pack consent, the dispatch gate and the ' +
                'fragment-locator matrix — the media type must be ' +
                'allowlisted FOR this modality: ' +
                EVIDENCE_MODALITIES.map(
                  (m) => `${m} → ${EVIDENCE_UPLOAD_MEDIA_TYPES[m].join(' | ')}`,
                ).join('; ') +
                '.',
            },
            mediaType: text('Overrides the file part’s own Content-Type.'),
            occurredAt: text('When the observation happened (ISO-8601).'),
            vertical: text('Tenant vertical the asset belongs to.'),
            userId: text('Per-user scope owner (0055): fail-closed reads for others.'),
            scope: text('Comma-separated scope tags (0093).'),
            piiClasses: {
              type: 'string',
              description:
                'Comma-separated media PII classes ' +
                `(${MEDIA_PII_CLASSES.join(', ')}). Fail-closed polarity: ` +
                'omit the field for “unclassified” (blocked); send it EMPTY ' +
                'for “a classifier looked and found nothing” (open).',
            },
            recorder: text('Free-text recorder identity.'),
            retainUntil: text('Retention horizon (ISO-8601).'),
            width: intText('Pixel width, when known.'),
            height: intText('Pixel height, when known.'),
            durationMs: intText('Duration in milliseconds, when known.'),
            pageCount: intText('Page count, when known.'),
            speaker: text(
              '"self" = the recording is the person’s (userId) own voice — the only ' +
                'recordings voice affect inference (#916) may read.',
            ),
            packId: text(
              'Installed pack to dispatch processors for, fire-and-forget, ' +
                'once the asset scans clean. Requires EVIDENCE_PROCESSOR_BROKER.',
            ),
          },
        },
      },
    },
  };
}

function errorResponses(): Json {
  const err = (description: string): Json => ({
    description,
    content: { 'application/problem+json': { schema: ref('ErrorResponse') } },
  });
  return {
    BadRequest: err('Validation failed.'),
    Unauthorized: err('Missing or unknown bearer key.'),
    Forbidden: err('The key lacks the required scope.'),
    NotFound: err('No such resource in this tenant.'),
    Conflict: err(
      'State conflict — e.g. a lost/mismatched claim token, an already ' +
        'claimed work item, or an immutable-version republish.',
    ),
    TooManyRequests: err('Per-credential throttle exceeded.'),
    PayloadTooLarge: err(
      'The uploaded part exceeds the effective transfer cap — ' +
        'min(EVIDENCE_MAX_BYTES, the 64 MiB memory-storage ceiling).',
    ),
    EvidenceRejected: err(
      'The uploaded evidence was rejected by the scan hook. The asset ' +
        'row survives as a tombstone (availability `gone`, ' +
        'quarantineStatus `rejected`) and the bytes are deleted; the ' +
        'message is deliberately content-free.',
    ),
    FeatureDisabled: jsonResponse(
      'The document pipeline is dark (DOCUMENT_INGEST_ENABLED off).',
      ref('FeatureDisabledResponse'),
    ),
    SubstrateDisabled: err(
      'The evidence write seam is off (EVIDENCE_SUBSTRATE_ENABLED) — ' +
        'the route exists but every write is refused. Boot-time ' +
        'env-validation warns about this inconsistent flag pair.',
    ),
    BadGateway: err('The billing service rejected the request.'),
    BillingUnavailable: err(
      'The billing service is unreachable — paid-pack entitlements ' +
        'cannot be verified (fail-closed). Retry shortly.',
    ),
  };
}

export function buildOpenApiDocument(): Json {
  const pkg = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8')) as {
    version: string;
  };

  const document: Json = {
    openapi: '3.1.0',
    info: {
      title: 'INITE Brain — Platform API',
      version: pkg.version,
      summary:
        'The community-facing platform surface: the memory core ' +
        '(fact ingest, search, multi-hop, synthesize, entity and fact ' +
        'reads), the Domain Pack registry and tenant pack admin, the ' +
        'document pipeline, the external-indexer work protocol, the ' +
        'raw-substrate driver, the evidence substrate, and source ' +
        'reputation reads.',
      description:
        'Generated from the zod wire contracts (`pnpm openapi:build` — ' +
        'scripts/build-openapi.ts); do not edit by hand. Excluded on ' +
        'purpose: the operator/ops surface (jobs, leases, policy, stats, ' +
        'maintenance, GDPR cascades), which is indexed in docs/api.md, ' +
        'and the MCP transport `ALL /mcp/{companyId}`, which is JSON-RPC ' +
        'over Streamable HTTP rather than REST — MCP clients discover it ' +
        'through `tools/list` (docs/mcp.md). Scopes are plain bearer-key ' +
        'grants, not OAuth flows — each operation states its required ' +
        'scope.',
      license: {
        name: 'AGPL-3.0-or-later',
        identifier: 'AGPL-3.0-or-later',
      },
    },
    servers: [
      {
        url: 'https://brain.inite.ai',
        description:
          'Hosted instance (placeholder — self-hosted deployments serve ' +
          'the same paths on their own origin).',
      },
    ],
    security: [{ bearerAuth: [] }],
    tags: [
      {
        name: 'Ingest',
        description:
          'Writing memory: the declared-fact path (scope `brain:write`). ' +
          'Every write goes through bitemporal conflict resolution, so ' +
          'the response reports a decision, not an acknowledgement.',
      },
      {
        name: 'Search',
        description:
          'Reading memory (scope `brain:read`): hybrid search, chained ' +
          'multi-hop search, and cited synthesis over the same retrieval ' +
          'stack. All three share the per-credential `expensive` ' +
          'throttle bucket (10 req/min).',
      },
      {
        name: 'Entities',
        description:
          'The entity read surface (scope `brain:read`): typeahead, ' +
          'profile, bitemporal timeline and typed connections. The GDPR ' +
          'cascade on the same controller is an operator action and ' +
          'lives on the admin surface (docs/api.md).',
      },
      {
        name: 'Keys',
        description:
          'Self-serve credentials: issue, list and revoke API keys brain ' +
          'verifies itself. Bounded by the calling credential — a key is ' +
          'never wider than its issuer — and available identically on ' +
          'the hosted service and a self-hosted deployment.',
      },
      {
        name: 'Memory files',
        description:
          'File-shaped memory — the storage behind Anthropic’s memory ' +
          'tool (`memory_20250818`). A model’s own notes, kept in the ' +
          'tenant’s database behind the same fences as every other ' +
          'memory rather than in a directory on one machine. ' +
          '`str_replace` and `insert` are absent by design: they are ' +
          'read-modify-write on exact text, performed by the adapter ' +
          'against what these routes return.',
      },
      {
        name: 'Registry',
        description:
          'Discovery reads over the global Domain Pack registry ' + '(shared across all tenants).',
      },
      {
        name: 'Registry publishing',
        description:
          'Publisher-facing writes to the global registry ' + '(scope `registry:publish`).',
      },
      {
        name: 'Marketplace',
        description:
          'Featured curation (scope `registry:curate`), pack pricing + ' +
          'publisher profiles (scope `registry:publish`) and the ' +
          'paid-pack checkout (scope `brain:admin`). State is ' +
          'instance-local — never part of the signed manifest, never ' +
          'mirrored.',
      },
      {
        name: 'Domain Packs',
        description:
          'Tenant-level pack management: install, list, eval, uninstall ' +
          '(scope `brain:admin`).',
      },
      {
        name: 'Documents',
        description:
          'The document pipeline: Source → Indexer → Candidates → Brain. ' +
          'Dark behind DOCUMENT_INGEST_ENABLED (default off).',
      },
      {
        name: 'Indexer work',
        description:
          'The external-indexer protocol (scope `indexer:write`): poll → ' +
          'claim → read content → submit candidates / fail. ' +
          'See docs/indexer-protocol.md.',
      },
      {
        name: 'Indexer operations',
        description:
          'Read-only operator view (scope `brain:admin`) over the ' +
          'tenant’s installed indexers and their run health. Dark behind ' +
          'INDEXER_OPERATOR_VIEW_ENABLED (default off).',
      },
      {
        name: 'Sources',
        description:
          'Read-only trust inputs (scope `brain:read`): declared source ' +
          'identity ⋈ learned reputation. Public projection — operator ' +
          'annotations (owner/note) stay on the admin surface.',
      },
      {
        name: 'Source Plane',
        description:
          'Where brain READS raw evidence from (scope `brain:admin`): ' +
          'connections that instantiate a pack’s declared `sources` ' +
          'entry, the per-connection catalogue of external items, and ' +
          'the sync engine. Flag: `SOURCE_PLANE_ENABLED`.',
      },
      {
        name: 'Episodes',
        description:
          'The raw-substrate driver: verbatim pre-extraction dialogue ' +
          'turns (L0) as a contract — keyset reads, NDJSON export, and ' +
          'signed new-episode webhooks — so any consumer can build its ' +
          'own projection without touching our database. Flags: ' +
          'EPISODES_API_ENABLED / EPISODE_SUBSCRIPTIONS_ENABLED ' +
          '(off → 404).',
      },
      {
        name: 'Projections',
        description:
          'Derived surfaces as first-class records: lifecycle status, ' +
          'watermark, builder identity, and rebuild as the public verb. ' +
          'Flag: PROJECTIONS_API_ENABLED (off → 404).',
      },
      {
        name: 'Experience',
        description:
          'Experience memory for client agents (#1059): record a task with ' +
          'its verified outcome, recall at most two do/avoid strategies ' +
          'distilled from such tasks, and rate them. Advice, never facts.',
      },
      {
        name: 'Runs',
        description:
          'Per-run memory for orchestrated subagents (#1043): a run is ' +
          'working memory for one job, private to a slot or shared by the ' +
          'run, invisible outside it, promoted into durable memory as a ' +
          'copy, and deleted when it expires.',
      },
      {
        name: 'Facts',
        description:
          'Fact-level reads: one fact by id and its grounding episodes — ' +
          'provenance-first memory ("show me why I remember this"). ' +
          'Flag: FACTS_API_ENABLED (off → 404); fact retraction stays ' +
          'flag-independent.',
      },
      {
        name: 'Beliefs',
        description:
          'Belief-level reads over the semantic_belief substrate: what ' +
          'the brain currently holds about a free-text (subject, field) ' +
          'key, with its supersede chain and inline scene provenance. ' +
          'Read-only — the scene promotion pass is the only writer. ' +
          'Flag: BELIEFS_API_ENABLED (on by default; =0 → 404).',
      },
      {
        name: 'Scenes',
        description:
          'Scene-level reads over the memory_episode substrate: coherent ' +
          'multi-turn groupings of raw turns — what happened, together, ' +
          'when — with their member episodes, backlinks, state deltas and ' +
          'memory value. Read-only — the scene composer is the only ' +
          'writer. Flag: SCENES_API_ENABLED (on by default; =0 → 404).',
      },
      {
        name: 'Evidence',
        description:
          'The multimodal evidence substrate, both directions. IN: the ' +
          'metadata-only ingest surface — register asset headers + ' +
          'citation-target fragments (originUri required, storageRef ' +
          'rejected, no bytes — the MM-6 boundary); flags ' +
          'EVIDENCE_INGEST_ENABLED (off → 404) and ' +
          'EVIDENCE_SUBSTRATE_ENABLED (off → 503). OUT: the raw-evidence ' +
          'read gateway — original observation bytes back out via direct ' +
          'stream, signed short-lived URLs, fragment twins — behind the ' +
          'full deny-overrides gate ladder (scope, ABAC, tenant/' +
          'availability/quarantine, ownership grants, pack modality ' +
          'consent, media-PII polarity), every attempt audited ' +
          'content-free; flag EVIDENCE_RAW_READ_ENABLED (off → 404). ' +
          'ACCESS: the sharing surface — grant, list and revoke the ' +
          'ownership rows (migration 0122) the read side spends, behind ' +
          'the same ownership + media-PII fences and the same uniform ' +
          '404 (no existence oracle; assets are named by record id, ' +
          'never by content hash); flag EVIDENCE_GRANTS_API_ENABLED ' +
          '(off → 404).',
      },
      {
        name: 'Users',
        description:
          'Per-user surfaces: the rolling user profile assembled from ' +
          'user-scoped memory. Flag: USER_PROFILE_API_ENABLED ' +
          '(off → 404).',
      },
    ],
    paths: {
      ...memoryCorePaths(),
      ...entitiesPaths(),
      ...registryPaths(),
      ...marketplacePaths(),
      ...packsAdminPaths(),
      ...documentsPaths(),
      ...indexerWorkPaths(),
      ...indexerOperatorPaths(),
      ...sourcesPaths(),
      ...sourcePlanePaths(),
      ...driverPaths(),
      ...memoryReadPaths(),
      ...affectPaths(),
      ...evidencePaths(),
      ...evidenceGrantPaths(),
      ...evidenceIngestPaths(),
    },
    webhooks: {
      episodesAvailable: {
        post: {
          operationId: 'episodesAvailableWebhook',
          tags: ['Episodes'],
          summary: 'New-episode push (outbound webhook)',
          description:
            'Brain POSTs this to every registered subscription endpoint ' +
            'when fresh episodes land. Metadata only — never episode ' +
            'text. Signed `X-Brain-Signature: sha256=<hex hmac>` over ' +
            'the raw JSON body with the per-subscription secret. ' +
            'Delivery is at-least-once (dedupe on episode ids); the ' +
            'watermark advances only after a 2xx.',
          requestBody: {
            required: true,
            content: {
              'application/json': { schema: ref('EpisodesAvailableEvent') },
            },
          },
          responses: {
            '200': { description: 'Acknowledged; the watermark advances.' },
          },
        },
      },
    },
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          description:
            'API key (`Authorization: Bearer <key>`); its SHA-256 must be ' +
            'registered in BRAIN_API_KEYS. Keys carry scopes ' +
            '(`brain:read`, `brain:write`, `brain:admin`, `brain:read_pii`, `brain:erase`, ' +
            '`brain:forget`, `brain:retention`, ' +
            '`registry:publish`, `registry:curate`, `indexer:write`) — ' +
            'each operation states the scope it requires. Not an OAuth flow.',
        },
      },
      schemas: generateComponentSchemas(),
      responses: errorResponses(),
    },
  };

  return sortKeysDeep(document) as Json;
}

const HTTP_METHODS = ['get', 'put', 'post', 'delete', 'patch', 'options', 'head', 'trace'];

const isJson = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function collectRefs(value: unknown, found: Set<string>): void {
  if (Array.isArray(value)) {
    for (const entry of value) collectRefs(entry, found);
    return;
  }
  if (!isJson(value)) return;
  for (const [key, entry] of Object.entries(value)) {
    if (key === '$ref' && typeof entry === 'string') found.add(entry);
    else collectRefs(entry, found);
  }
}

/** The components the document refers to outside `components`, and theirs in turn. */
function componentsInUse(document: Json): Set<string> {
  const components = (document.components ?? {}) as Json;
  const roots = new Set<string>();
  collectRefs({ ...document, components: undefined }, roots);
  const kept = new Set<string>();
  const queue = [...roots];
  for (let ref = queue.pop(); ref !== undefined; ref = queue.pop()) {
    if (kept.has(ref)) continue;
    const [, , section, name] = ref.split('/');
    const target = (components[section ?? ''] as Json | undefined)?.[name ?? ''];
    if (target === undefined) continue;
    kept.add(ref);
    const inner = new Set<string>();
    collectRefs(target, inner);
    queue.push(...inner);
  }
  return kept;
}

/**
 * The document that is SERVED (brain.inite.ai/openapi.json): the full
 * document without the operations declared `access: 'operator'`.
 *
 * The served copy is what a caller nobody has identified is handed, so it
 * describes what an integration codes against — memory, search, entities,
 * facts, documents, the registry's reads and publishing, the source-plane
 * agent protocol — and leaves the administration surface to docs/openapi.json and
 * docs/api.md in the repository. Which operation is which is declared on
 * the operation (`access` in its OperationSpec), not worked out here.
 *
 * Whatever only the removed operations used goes with them: a path with no
 * operation left, a tag nothing carries, a schema nothing refers to.
 */
export function buildPublicOpenApiDocument(full: Json = buildOpenApiDocument()): Json {
  const paths: Json = {};
  for (const [url, item] of Object.entries(full.paths as Record<string, Json>)) {
    const kept = Object.fromEntries(
      Object.entries(item).filter(
        ([key, value]) =>
          !HTTP_METHODS.includes(key) || (value as Json)[ACCESS_EXTENSION] !== 'operator',
      ),
    );
    if (HTTP_METHODS.some((method) => method in kept)) paths[url] = kept;
  }

  const usedTags = new Set<string>();
  for (const item of [...Object.values(paths), ...Object.values((full.webhooks ?? {}) as Json)]) {
    for (const method of HTTP_METHODS) {
      const tags = ((item as Json)[method] as Json | undefined)?.tags;
      if (Array.isArray(tags)) for (const tag of tags) usedTags.add(String(tag));
    }
  }

  const document: Json = {
    ...full,
    paths,
    tags: (full.tags as Json[]).filter((tag) => usedTags.has(tag.name as string)),
  };
  const used = componentsInUse(document);
  const components = full.components as Json;
  document.components = {
    ...components,
    schemas: Object.fromEntries(
      Object.entries(components.schemas as Json).filter(([name]) =>
        used.has(`#/components/schemas/${name}`),
      ),
    ),
  };
  return sortKeysDeep(document) as Json;
}

/**
 * Where the documents are written.
 *
 * Two copies, because brain.inite.ai/openapi.json is a URL three things
 * already promise — the landing's footer on every page, its llms.txt, and
 * .well-known/agent-actions as the API description — and none of them ever
 * resolved. The reason was routing, not authorship: deploy-brain.yml claimed
 * `Path(/openapi.json)` for the backend at priority 200, and the backend has
 * no route for it, no Swagger module, and no copy of this file in its image
 * (its Dockerfile ships src, dist and package.json). The request reached the
 * one container that could not answer it.
 *
 * The document is a committed static artifact, so the path now falls through
 * to the landing's catch-all and is served from its public/ next to
 * /install.sh and /skills.tar.gz. It has to be a second write rather than a
 * reference: the landing's Docker build copies only from inside
 * brain-landing/, so a route reaching up to ../../docs would work locally and
 * 404 in production.
 *
 * The two are not the same document. docs/openapi.json is the full one:
 * the artifact the breaking-change gate compares (scripts/ci/
 * openapi-breaking.ts) and the reference in the repository. The landing
 * serves the public one (buildPublicOpenApiDocument), without the
 * administration surface.
 *
 * They cannot drift: one run of this script produces both, and
 * test/openapi-doc.unit-spec.ts asserts both against a fresh build.
 */
const FULL_PATH = join(__dirname, '..', 'docs', 'openapi.json');
const PUBLIC_PATH = join(__dirname, '..', 'brain-landing', 'public', 'openapi.json');

function main(): void {
  const full = buildOpenApiDocument();
  const served = buildPublicOpenApiDocument(full);
  for (const [outPath, document] of [
    [FULL_PATH, full],
    [PUBLIC_PATH, served],
  ] as const) {
    writeFileSync(outPath, JSON.stringify(document, null, 2) + '\n', 'utf8');
    const paths = Object.keys(document.paths as Json).length;
    const schemas = Object.keys((document.components as Json).schemas as Json).length;
    process.stdout.write(`wrote ${outPath} (${paths} paths, ${schemas} schemas)\n`);
  }
}

if (require.main === module) main();
