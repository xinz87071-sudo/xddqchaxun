import { manualCaptchaBroker, spawnWithManualCaptcha as spawn, withGameLoginRequest, withoutManualGameLogin } from './manualCaptchaRuntime.ts'
import { createManualCaptchaRouteHandler } from './manualCaptchaRoutes.ts'
import { createAlliancePlannerRouteHandler } from './alliancePlannerRoutes.ts'
import { mergePreviews } from '../shared/mergePreview.ts'
import { plannerSupremeLine } from './plannerSupremeLine.ts'
import { createMergeSimulation, simulationRequest, simulationResponse } from './crossMergeSimulation.ts'
import type { PlannerTarget } from '../shared/alliancePlanner.ts'
import { createPlannerReadinessService, plannerShanghaiDay } from './alliancePlannerReadiness.ts'
import { createPlannerDataRunner } from './alliancePlannerDataRunner.ts'
import { previousPlannerDay, resolvePlannerScope } from './alliancePlannerScope.ts'
import { createPlannerJobs } from './alliancePlannerJobs.ts'
import { createPlannerSavedStore } from './alliancePlannerSaved.ts'
import { createPlannerRunner } from './alliancePlannerRunner.ts'
import { parseSupremeGuildQuery, selectLegacySupremeScope, selectSupremeScope, unavailableSupremeLines, type SupremeScope } from './supremeLinesService.ts'
import { createSupremeSegmentLinesRunner, createSupremeSegmentLinesService } from './supremeSegmentLinesService.ts'
import { createSupremeDailyStore } from './supremeDailyStore.ts'
import { createSupremeDailyLinesService } from './supremeDailyLinesService.ts'
import { createSupremeDailyRecalculation } from './supremeDailyRecalculation.ts'
import { loadSupremeInferredCatalog } from './supremeInferredCatalog.ts'
import { createSupremeTierTracker } from './supremeTierState.ts'
import { readPlannerModelBundle } from './alliancePlannerModels.ts'
import { readLatestPlannerQuota } from './alliancePlannerQuota.ts'
import { PlannerProcessError } from './plannerJsonProcess.ts'
import { readCrossProjectionVersion } from './crossProjectionVersion.ts'
import { CollectionJobControl, initialFullPoolJob, type FullPoolKind } from './collectionJobControl.ts'
import { createAccountStorageLock } from './accountStorageLock.ts'
import { sanitizeLoginGatewayJob, validateLoginServerSelection } from '../src/localData/loginGateway.js'
import { buildPlayerServerCatalog, matchPlayerServers, playerServerLabel, resolvePlayerServerBatch } from '../src/localData/playerServers.ts'
import { buildPhysicalServerIndex } from '../src/localData/physicalServerIndex.ts'
import { parseRankingAttributeMode, parseRankingGrowthDays } from '../src/localData/rankingAttributes.ts'
import { normalizeRankingAlliances } from '../src/localData/rankingAlliances.ts'
import { buildRankingAllianceFilter } from './rankingAccess.ts'
import { buildLoginCollectChildArgs, buildLoginCollectRunningJob, LoginCollectStartError, parseLoginCollectRegionId, terminalizeLoginCollectJob, validateLoginCollectMetadata } from './loginCollect.ts'
import { parseMemberSearchFilters, type MemberSearchFilters } from '../src/localData/memberSearchFilters.ts'
import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto'
import fs from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import {
  SiteAuthError,
  SiteAuthService,
  type SiteAllianceIdentity,
  type JiuyouDiscussionEntryKind,
  type JiuyouDiscussionScope,
} from './siteAuth.ts'
import { sendAuthError, sendJson, sendJsonCompact, sendPrivateJson, sendXlsx } from './http/response.ts'
import { AuditLogger, SecurityMonitor } from './auditLog.ts'
import {
  expiredSessionCookie,
  InMemoryRateLimiter,
  loadSecurityConfig,
  parseJsonBody,
  readLimitedBody,
  RequestSecurityError,
  requestIp,
  requestSessionToken,
  sessionCookie,
} from './security.ts'
import { createSecurityMiddleware } from './http/securityPlugin.ts'
import { createMiddlewareRunner, type HttpMiddleware } from './http/middleware.ts'
import { createHttpMiddlewareAssembly } from './http/pluginAssembly.ts'
import { createSiteAnnouncementMiddleware } from './siteAnnouncementRoutes.ts'
import { createMiniRouteHandler } from './miniRoutes.ts'
import { rewardedAdUnitId, searchActivity, type PointsAccount } from './personalPoints.ts'
import { createMiniDiscoveryRouteHandler } from './miniDiscoveryRoutes.ts'
import { createAdminUserPasswordResetRouteHandler } from './adminUserPasswordResetRoutes.ts'
import { createAdminPersonalMembershipRouteHandler } from './adminPersonalMembershipRoutes.ts'
import { submitRegistrationDiscovery } from './registrationDiscoverySubmission.ts'
import { createManagedAllianceRefresh } from './managedAllianceRefresh.ts'
import { isMiniAllowedLocalDataPath, isMiniPlanningPath, isMiniReviewAllowedLocalDataPath, isPointsReadPath, miniDatabaseDataPath } from './miniDataPaths.ts'
import { exchangeMiniCode } from './miniWechat.ts'
import {
  enforceRequestRateLimit,
  REQUEST_RATE_LIMITS,
  type RequestRateLimitPolicy,
} from './http/rateLimit.ts'
import {
  canConfigureGuildRatingAccount,
  canExportGuildMembers,
  canReadGuildTrends,
  canReadLegacyLocalGuild,
  isOwnGuild,
  resolveGuildTrendTarget,
} from './guildAccess.ts'
import {
  createMemberPublicId,
  isMemberPublicId,
  memberPublicIdMatches,
} from './memberPublicId.ts'
import {
  compareAllianceTagRanges,
  getLocalRankingDataVersion,
  parseLocalRankingBoard,
  parseLocalRankingSort,
  queryLatestAlliancePowerRows,
  queryLocalCatalogStats,
  queryLocalRankings,
  queryRankingAllianceIdentities,
} from './localRankings.ts'
import { TtlCache } from './ttlCache.ts'
import { CrossProjectionCache } from './crossProjectionCache.ts'
import { isCollectionLockHeld } from './collectionActivity.ts'
import { createGuixuService } from './guixu.ts'
import { createGuixuAccountRegionResolver } from './guixuAccountDisplay.ts'
import { createLatestPowerService, selectLatestPowerTargets } from './latestPower.ts'
import { createJsonArtifactCache } from './jsonArtifactCache.ts'
import { createManualRatingScopeWrites } from './manualRatingScopeWrites.ts'
import { updateConcurrencyLimits, validUpdateConcurrency } from '../shared/collectionConcurrency.ts'
import { latestPowerConcurrency } from '../shared/latestPower.ts'
import { createGuildOverviewService, GuildOverviewError } from './guildOverview.ts'
import { resolveGuildOverviewPoolAccount, type GuildOverviewAccountInput, type GuildOverviewAccountReference, type GuildOverviewAccountTarget } from './guildOverviewAccounts.ts'
import { canUseGuildOverview, createGuildOverviewRouteHandler } from './guildOverviewRoutes.ts'
import { buildJiuyouAllGroupsPlan, buildJiuyouPoolAccountOptions, failInterruptedJiuyouAllGroupsJob, resolveJiuyouBlockCapturePlan, sanitizeJiuyouAllGroupsJob, sanitizeJiuyouCapturedScopes, selectJiuyouBlockCaptureAccounts } from './jiuyouAllGroups.ts'
import { buildJiuyouScopeRunPlan } from './jiuyouScheduleRun.ts'
import { readJiuyouExportFile } from './jiuyouExportFiles.ts'
import { buildJiuyouCaptureJsonExport } from './jiuyouCaptureExport.ts'
import { buildJiuyouExistingJsonPoolOptions } from './jiuyouExistingLoginJson.ts'
import {
  buildCurrentRegistrationRegions,
  createCurrentRegionGuildResolver,
  currentRegionForGuild,
  currentRegionNameBySource,
  currentRegionRows,
  currentSourceRegionRows,
  registrationAlliancesForCurrent,
  regionMergeStatusForAdmin,
} from './regionMergeProjection.ts'
import { optionalLocalSearchNumber } from './localSearchValues.ts'
import { JIUYOU_ZONE_COUNT } from '../shared/jiuyouMapping.ts'
import { runJsonLineProcess } from './jsonLineProcess.ts'
import { sendJsonLineStream } from './http/jsonLineStream.ts'
import { buildSearchRegionEvidence, visibleSearchRegionDates } from './searchRegionEvidence.ts'
import { chinaCalendarDay } from './adminDailyUpdateStatus.ts'
import { queryAdminDailyUpdateStatusAsync } from './adminDailyUpdateStatusRunner.ts'
import { queryAdminMonthlyRatingKeys } from './adminMonthlyRatingKeysRunner.ts'
import { AdminQuerySnapshot } from './adminQuerySnapshot.ts'
import { readAdminQueryVersion } from './adminQueryVersion.ts'
import type { AdminDailyUpdateStatus } from '../src/localData/types.ts'
import { loadAdminDailyUpdateEvidence } from './adminDailyUpdateEvidence.ts'
import {
  allianceTagSelectionDigest,
  filterAllianceTagRows,
  normalizeAllianceTagFilter,
  projectAllianceTagRows,
  resolveAllianceTagBatchTargets,
} from './allianceTagAdmin.ts'
import {
  applyJiuyouClassification,
  applyJiuyouFactions,
  buildJiuyouAccountOptions,
  buildJiuyouMonthlyBoard,
  buildJiuyouPublicCapture,
  buildJiuyouPublicNavigation,
  buildJiuyouZonePowerBoard,
  classifyJiuyouGroupId,
  confirmJiuyouCapture,
  currentJiuyouPeriod,
  importJiuyouLocalPackage,
  normalizeJiuyouCaptureStore,
  publishJiuyouCapture,
  revokeJiuyouPublication,
  resolveJiuyouServerRange,
  type JiuyouCaptureStore,
  type JiuyouCapture,
  type JiuyouHalf,
} from './jiuyou.ts'
import {
  buildJiuyouMatchExportPayload,
  jiuyouMatchExportFilename,
  type JiuyouMatchExportRequest,
  type JiuyouMatchExportScope,
} from './jiuyouMatchExport.ts'
import { sanitizeJiuyouRegularCaptureJob, selectJiuyouSettlementAccount } from './jiuyouSettlement.ts'
import {
  isLocalJiuyouMumuCaptureRequest,
  resolveMumuLoginMaterialPath,
} from './jiuyouMumuCapture.ts'
import {
  deleteJiuyouDatabaseCaptureAtPath,
  loadJiuyouDatabaseStore,
  saveJiuyouDatabaseStoreAtPath,
} from './jiuyouDatabase.ts'
import { publishGroupForecasts, readGroupForecast } from './jiuyouGroupForecast.ts'
import {
  normalizeManualGuildRating,
  type ManualGuildRating,
} from './guildManualRatings.ts'
import { resolveRankingAccess, resolveRankingMountainRangeForAccess } from './rankingAccess.ts'
import { buildHomeCatalogSummary, shouldUsePublicRankingPreview } from './homeSummary.ts'
import {
  buildRankingMountainRangeFilter,
  intersectRankingAllianceFilters,
  isFullRankingMountainRange,
} from './rankingMountainRange.ts'
import {
  hasResolvedRegistrationAllianceName,
  managedAllianceNeedsDiscovery,
  mergeRegistrationUnionSources,
  normalizeRegistrationUnionId,
  registrationCatalogAutoRefreshEnabled,
  selectResolvedRegistrationAllianceName,
  resolveRegistrationEntityTarget,
  resolveRegistrationTarget,
} from './registrationDiscovery.ts'
import { hasPremiumAccess } from '../src/auth/access.ts'
import { isAttributeTrendColumnKey } from '../src/pages/attributeTrendColumns.ts'
import { extraAttributeMap } from '../src/localData/attributeCatalog.ts'
import {
  buildCrossCoverage,
  buildLocalCrossGuildData,
  buildLocalGuildData,
  sanitizeCrossAccount,
} from '../src/localData/normalizers.ts'
import {
  buildExportOptions,
  exportScopeLabel,
  resolveExportRegions,
} from '../src/localData/exportScope.ts'
import {
  buildDeduplicatedExportRegions,
  buildCurrentExportRegionSources,
  buildExportGuilds,
  buildHistoryUnionBundle,
} from '../src/localData/exportManifest.ts'
import type { ExportScope } from '../src/localData/exportScope.ts'
import {
  buildMountainCatalog,
  mergeOwnedCrossAllianceTags,
  selectMountainReference,
} from '../src/localData/ownedCrossRegions.ts'
import { sortByCrossRegionId } from '../src/localData/sort.ts'
import {
  getMajorRealmDefinition,
  parseRealmFilterKey,
  REALM_FILTER_ALL,
} from '../src/utils/realm.ts'
import {
  buildFullUnionRoutingRegions,
  resolveFullUnionGuild,
  type ResolvedFullUnionGuild,
} from '../src/localData/fullUnionPool.ts'
import {
  buildFailedManualRatingBackfillJob,
  buildManualRatingCoverage,
  buildManualRatingCurrentStateSummary,
  buildManualRatingObservedStateSummary,
  currentManualRatingMonth,
  buildManualRatingTargets,
  buildManualRatingTargetSnapshot,
  buildPendingManualRatingBackfillJob,
  createAccountHomeMountainResolver,
  isManualRatingBackfillTerminalStatus,
  normalizeManualRatingScope,
  parseManualRatingQueryRange,
  projectManualRatingBackfillJob,
  projectManualRatingCoverage,
  type ManualRatingCatalogTargetRow,
  type MountainCatalogRow,
  type SourceRegion,
} from './manualRatingBackfill.ts'
import { buildAdminCrossRegionOptions } from '../src/localData/adminCrossRegionOptions.ts'
import { ManualRatingScopeConflictError, validateManualRatingCollectionScope } from './manualRatingCollectionScope.ts'
import {
  buildManualRatingAccountAliases,
  buildRatingBlockCatalog,
  deriveManualRatingBlockBatchStatus,
  isManualRatingBlockBatchTerminal,
  manualRatingLoginHealth,
  parseManualRatingBlockBatchInput,
  ratingBlockByNumber,
  ratingBlockOfServer,
  ratingTargetsForBlock,
  selectManualRatingBlockAccounts,
  type ManualRatingBlockBatch,
  type ManualRatingBlockBatchBlock,
  type ManualRatingBlockBatchStatus,
  type ManualRatingBlockStatus,
  type RatingBlockCatalog,
} from './manualRatingBlocks.ts'
import {
  buildAdminRatingManagement,
  queryAdminRatingManagementCoverage,
  type AdminRatingManagementTargetInput,
} from './adminRatingManagement.ts'
import { projectMonthlyRatingKeys } from './monthlyRatingKeys.ts'
import {
  gateLegacyRatingBundle, gateOwnGuildRatings,
  type CurrentRatingVisibility,
} from './currentRatingVisibility.ts'
import { createJiuyouGuildPathResolver } from './jiuyouGuildPath.ts'
import {
  DEFAULT_JIUYOU_SCHEDULE,
  listManualJiuyouScopeKeys,
  matchesJiuyouAccountQuery,
  normalizeJiuyouSchedule,
  validateJiuyouSchedule,
  type JiuyouScheduleConfig,
} from './jiuyouSchedule.ts'
import { decodeLocalCsvBuffer } from './csvEncoding.ts'
import type {
  CurrentRegionCatalog,
  CurrentRegionDefinition,
  FullUnionPoolArtifact,
  ReferenceUnionIndex,
  LocalCrossTopOutput,
  LocalCrossTopUnion,
  LocalCrossSnapshot,
  LocalGuildData,
  LocalGuildGrade,
  LocalMemberAttrsOutput,
  LocalSearchResponse,
  LocalSearchChunk,
  LocalSearchScope,
  LocalUnionMembersOutput,
  RegionRow,
  StoredCrossAccount,
} from '../src/localData/types.ts'

const UPSTREAM = 'https://xddq.lwwusgnn.cn'
const PROJECT_ROOT = process.env.WENDINGTAI_PROJECT_ROOT
  || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const RUNTIME_ROOT = process.env.XDDQ_RUNTIME_ROOT || path.join(PROJECT_ROOT, 'runtime')
const LOCAL_OUTPUTS_ROOT = process.env.XDDQ_OUTPUTS_ROOT || path.join(RUNTIME_ROOT, 'outputs')
const LOCAL_SECRETS_ROOT = process.env.XDDQ_SECRETS_ROOT || path.join(RUNTIME_ROOT, 'secrets')
const LOCAL_REGIONS_FILE = process.env.XDDQ_REGIONS_FILE || path.join(PROJECT_ROOT, 'samples', 'regions.json')
const LOCAL_MOUNTAIN_CATALOG_FILE = process.env.XDDQ_MOUNTAIN_CATALOG_FILE
  || path.join(PROJECT_ROOT, 'samples', 'mountains.json')
const LOCAL_ACCOUNTS_FILE = path.join(LOCAL_SECRETS_ROOT, 'cross_accounts.local.json')
const LOCAL_CROSS_REGIONS_ROOT = path.join(LOCAL_OUTPUTS_ROOT, 'cross_regions')
const LOCAL_FULL_UNION_FILE = path.join(LOCAL_OUTPUTS_ROOT, 'full_union_pool', 'full_union_data_latest.json')
const LOCAL_REFERENCE_INDEX_FILE = path.join(LOCAL_OUTPUTS_ROOT, 'reference_union_index', 'reference_union_index_latest.json')
const LOCAL_COLLECTION_JOBS_ROOT = path.join(LOCAL_OUTPUTS_ROOT, 'collection_jobs')
const LOCAL_REGISTRATION_DISCOVERY_ROOT = path.join(LOCAL_OUTPUTS_ROOT, 'registration_discovery')
const LOCAL_REGISTRATION_DISCOVERIES_FILE = path.join(LOCAL_REGISTRATION_DISCOVERY_ROOT, 'discovered_unions.json')
const LOCAL_SCRIPTS_ROOT = process.env.XDDQ_SCRIPTS_ROOT || path.join(RUNTIME_ROOT, 'scripts')
const LOCAL_PRIVATE_ACCOUNTS_FILE = path.join(LOCAL_SECRETS_ROOT, 'cross_accounts.private.csv')
const LOCAL_PRIVATE_WORKBOOK_SCRIPT = path.join(LOCAL_SCRIPTS_ROOT, 'private_accounts_workbook.py')
const LOCAL_PRIVATE_WORKBOOK_FILE = process.env.XDDQ_PRIVATE_WORKBOOK_FILE
  || path.join(LOCAL_SECRETS_ROOT, 'cross_accounts.private.xlsx')
const LOCAL_HISTORY_DB = process.env.XDDQ_HISTORY_DB || path.join(RUNTIME_ROOT, 'data', 'xddq_history.sqlite3')
const LOCAL_REGION_MERGE_STATE_FILE = process.env.XDDQ_REGION_MERGE_STATE_FILE
  || path.join(RUNTIME_ROOT, 'data', 'region_merge_inference.json')
const LOCAL_SITE_AUTH_DB = process.env.WENDINGTAI_AUTH_DB || path.join(RUNTIME_ROOT, 'data', 'site_auth.sqlite3')
const LOCAL_SITE_ADMIN_SEED = process.env.WENDINGTAI_ADMIN_SEED
  || path.join(LOCAL_SECRETS_ROOT, 'site_admin.local.json')
const LOCAL_HISTORY_DB_SCRIPT = path.join(LOCAL_SCRIPTS_ROOT, 'history_db.py')
const LOCAL_CROSS_MEMBER_EXPORT_SCRIPT = path.join(LOCAL_SCRIPTS_ROOT, 'export_cross_members.py')
const LOCAL_FULL_UNION_SCRIPT = path.join(LOCAL_SCRIPTS_ROOT, 'collect_full_union_pool.py')
const LOCAL_FULL_MEMBER_SCRIPT = path.join(LOCAL_SCRIPTS_ROOT, 'collect_full_member_pool.py')
const LOCAL_JIUYOU_CAPTURE_SCRIPT = path.join(LOCAL_SCRIPTS_ROOT, 'collect_jiuyou_admin_groups.py')
const LOCAL_JIUYOU_ALL_GROUPS_SCRIPT = path.join(LOCAL_SCRIPTS_ROOT, 'collect_jiuyou_all_groups.py')
const LOCAL_JIUYOU_MUMU_LOGIN_CAPTURE_SCRIPT = path.join(LOCAL_SCRIPTS_ROOT, 'capture_mumu_login_material.py')
const LOCAL_JIUYOU_MATCH_TABLE_EXPORT_SCRIPT = path.join(LOCAL_SCRIPTS_ROOT, 'export_jiuyou_match_table.py')
const LOCAL_JIUYOU_JOBS_ROOT = path.join(LOCAL_OUTPUTS_ROOT, 'jiuyou_jobs')
const LOCAL_JIUYOU_CAPTURES_FILE = path.join(LOCAL_OUTPUTS_ROOT, 'jiuyou_admin', 'captures.json')
const LOCAL_JIUYOU_DATABASE = process.env.XDDQ_JIUYOU_DB || path.join(RUNTIME_ROOT, 'data', 'jiuyou.sqlite3')
const LOCAL_JIUYOU_EXPORTS_ROOT = path.join(LOCAL_OUTPUTS_ROOT, 'jiuyou_admin', 'exports')
const LOCAL_JIUYOU_SETTLEMENT_BACKUPS_ROOT = path.join(RUNTIME_ROOT, 'backups')
const LOCAL_JIUYOU_SCHEDULE_FILE = path.join(RUNTIME_ROOT, 'config', 'jiuyou_schedule.json')
const LOCAL_JIUYOU_POOL_STATE_ROOT = path.join(LOCAL_OUTPUTS_ROOT, 'jiuyou_pool')
const LOCAL_MANUAL_RATING_SCRIPT = path.join(LOCAL_SCRIPTS_ROOT, 'collect_manual_rating_backfill.py')
const LOCAL_MANUAL_RATING_ACCOUNT_SCRIPT = path.join(LOCAL_SCRIPTS_ROOT, 'collect_manual_rating_account.py')
const LOCAL_MANUAL_RATING_ROOT = path.join(LOCAL_OUTPUTS_ROOT, 'manual_rating_backfill')
const LOCAL_MANUAL_RATING_BLOCK_BATCH_ROOT = path.join(LOCAL_OUTPUTS_ROOT, 'manual_rating_block_batches')
const LOCAL_MANUAL_RATING_STATE_FILE = path.join(RUNTIME_ROOT, 'data', 'manual_rating_backfill_state.json')
// A full cross-zone Jiuyou package can legitimately contain far more than the
// historical 60 KiB browser threshold. Keep the download limit bounded, but
// make it consistent with the authenticated import route below.
const LOCAL_JIUYOU_EXPORT_PACKAGE_MAX_BYTES = 512 * 1024
const JIUYOU_IMPORT_MAX_BODY_BYTES = 1_048_576
const JIUYOU_CHAINED_NETWORK_PROFILE_ID = cleanText(process.env.XDDQ_JIUYOU_CHAINED_NETWORK_PROFILE_ID)
  || 'zhizhu-vpn-socks5'
const JIUYOU_CHAINED_NETWORK_PROFILES_FILE = process.env.XDDQ_JIUYOU_CHAINED_NETWORK_PROFILES_JSON
  || path.join(LOCAL_SECRETS_ROOT, 'network_profiles.zhizhu_vpn_socks5.private.json')
const COLLECTION_LOCK_FILE = process.env.XDDQ_COLLECTION_LOCK_FILE
  || path.join(RUNTIME_ROOT, 'locks', 'daily-collection.lock')
// The production host is Linux and only guarantees Python 3.  Keep the
// explicit environment override for the release venv and Windows setups.
const PYTHON_COMMAND = process.env.XDDQ_PYTHON
  || (process.platform === 'win32' ? 'python' : 'python3')
const accountStorage = createAccountStorageLock({ pythonCommand: PYTHON_COMMAND,
  scriptsRoot: LOCAL_SCRIPTS_ROOT, runtimeRoot: RUNTIME_ROOT, directory: LOCAL_SECRETS_ROOT })
let adminQueryAbort = new AbortController()
const dailyUpdateSnapshot = new AdminQuerySnapshot<AdminDailyUpdateStatus>()
const monthlyRatingKeysSnapshot = new AdminQuerySnapshot<string[]>()
type GuildRatingVisibility = CurrentRatingVisibility & { quotaGrades?: LocalGuildGrade[] | null }
const currentRatingVisibilitySnapshots = new Map<string, AdminQuerySnapshot<GuildRatingVisibility>>()
const guixuService = createGuixuService({
  runtimeRoot: RUNTIME_ROOT,
  outputsRoot: LOCAL_OUTPUTS_ROOT,
  pythonCommand: PYTHON_COMMAND,
  scriptPath: path.join(LOCAL_SCRIPTS_ROOT, 'collect_guixu_admin.py'),
})
const latestPowerService = createLatestPowerService({ runtimeRoot: RUNTIME_ROOT, outputsRoot: LOCAL_OUTPUTS_ROOT,
  pythonCommand: PYTHON_COMMAND, scriptPath: path.join(LOCAL_SCRIPTS_ROOT, 'collect_latest_power_admin.py') })
const FULL_POOL_VALIDATION_CONCURRENCY = Math.min(
  12,
  Math.max(1, Math.floor(cleanNumber(process.env.XDDQ_FULL_POOL_VALIDATION_CONCURRENCY) ?? 4)),
)
const FULL_UNION_POOL_SIZE = Math.min(
  12,
  Math.max(1, Math.floor(cleanNumber(process.env.XDDQ_FULL_UNION_POOL_SIZE) ?? 6)),
)
const FULL_MEMBER_POOL_SIZE = Math.min(
  24,
  Math.max(1, Math.floor(cleanNumber(process.env.XDDQ_FULL_MEMBER_POOL_SIZE) ?? 12)),
)
// These defaults apply to manual updates only. The timer has its own configuration.
const updateConcurrencyDefaults = { union: FULL_UNION_POOL_SIZE, member: FULL_MEMBER_POOL_SIZE, rating: 12 }
const FULL_MEMBER_ATTRIBUTE_WINDOW = Math.min(
  4,
  Math.max(1, Math.floor(cleanNumber(process.env.XDDQ_FULL_MEMBER_ATTRIBUTE_WINDOW) ?? 3)),
)
const MANUAL_RATING_ACCOUNT_CONCURRENCY = Math.min(
  8,
  Math.max(1, Math.floor(cleanNumber(process.env.XDDQ_MANUAL_RATING_ACCOUNT_CONCURRENCY) ?? 1)),
)
const MANUAL_RATING_BLOCK_CONCURRENCY = Math.min(
  12,
  Math.max(1, Math.floor(cleanNumber(process.env.XDDQ_MANUAL_RATING_BLOCK_CONCURRENCY) ?? 4)),
)
const MANUAL_RATING_REQUEST_TIMEOUT = Math.min(
  60,
  Math.max(5, cleanNumber(process.env.XDDQ_MANUAL_RATING_REQUEST_TIMEOUT) ?? 15),
)
const MANUAL_RATING_REQUEST_SLEEP = Math.min(
  60,
  Math.max(0, cleanNumber(process.env.XDDQ_MANUAL_RATING_REQUEST_SLEEP) ?? 0),
)
const LOCAL_GUILD_NAME = '蜀山'
const LOCAL_GUILD_REGION_NAME = '番条13-东始-金星4'
const MEMBER_PUBLIC_ID_SECRET = process.env.WENDINGTAI_MEMBER_ID_SECRET
  || randomBytes(32).toString('base64url')
const SECURITY_CONFIG = loadSecurityConfig()
const SESSION_DAYS = Math.max(1, cleanNumber(process.env.WENDINGTAI_SESSION_DAYS) ?? 30)
const AUDIT_LOG = new AuditLogger(
  process.env.WENDINGTAI_AUDIT_ROOT || path.join(RUNTIME_ROOT, 'logs', 'security'),
  cleanNumber(process.env.WENDINGTAI_AUDIT_RETENTION_DAYS) ?? 90,
)
const SECURITY_MONITOR = new SecurityMonitor(process.env.WENDINGTAI_ALERT_WEBHOOK || '')
const REQUEST_LIMITER = new InMemoryRateLimiter()
const activeCollectionAccounts = new Map<string, string>()
let activeRatingUpdateJobId: string | null = null
let activeRatingUpdate: { mode: 'all-rating' | 'only-pending-month'; concurrency: number } | null = null
let activeFullUnionUpdateJobId: string | null = null
let activeFullUnionUpdateMode: 'all-existing' | 'only-pending-today' | null = null
let activeFullMemberUpdateJobId: string | null = null
let activeFullMemberUpdateMode: 'all-existing' | 'only-pending-today' | null = null
const fullPoolControl = new CollectionJobControl(LOCAL_COLLECTION_JOBS_ROOT)
let activeJiuyouJobId: string | null = null
const activeJiuyouJobIds = new Set<string>()
let activeManualRatingJobId: string | null = null
const activeManualRatingJobIds = new Set<string>()
const pendingScopeWrites = createManualRatingScopeWrites(accountStorage, activeCollectionAccounts)
let registrationDiscoveryQueue = Promise.resolve()
const activeRegistrationDiscoveries = new Map<string, string>()
const managedAllianceRefresh = createManagedAllianceRefresh({
  root: path.join(LOCAL_OUTPUTS_ROOT, 'managed_alliance_refresh'),
  unionScript: LOCAL_FULL_UNION_SCRIPT,
  memberScript: LOCAL_FULL_MEMBER_SCRIPT,
  managementDb: LOCAL_SITE_AUTH_DB,
  historyDb: LOCAL_HISTORY_DB,
  run: (args, allowed) => withoutManualGameLogin(() => runPythonCommand(args, allowed)),
  isExcluded: unionId => siteAuth.excludedAllianceIds().has(unionId),
  isBusy: async () => Boolean(activeFullUnionUpdateJobId || activeFullMemberUpdateJobId
    || activeRatingUpdateJobId || activeManualRatingJobIds.size
    || activeRegistrationDiscoveries.size) || await isCollectionLockHeld(COLLECTION_LOCK_FILE),
})
const guildOverviewService = createGuildOverviewService({
  runtimeRoot: RUNTIME_ROOT,
  secretsRoot: LOCAL_SECRETS_ROOT,
  outputsRoot: LOCAL_OUTPUTS_ROOT,
  scriptsRoot: LOCAL_SCRIPTS_ROOT,
  pythonCommand: PYTHON_COMMAND,
  isExternalBusy: () => false,
  collectionLockFile: COLLECTION_LOCK_FILE,
  accountStore: { resolve: resolveSharedGuildOverviewAccount, save: saveSharedGuildOverviewAccount },
})
const registrationDiscoveryRate = new Map<string, number[]>()
interface OverviewSharedPoolSnapshot { version: string; accounts: StoredCrossAccount[]; credentials: Record<string, string>[] }
let overviewSharedPoolCache: OverviewSharedPoolSnapshot | null = null
let overviewSharedPoolRead: Promise<OverviewSharedPoolSnapshot> | null = null
const jsonFileCache = createJsonArtifactCache()
const rankingRowsCache = new TtlCache<ReturnType<typeof queryLocalRankings>>(60_000)
let rankingCatalogSequence = 0
const rankingCatalogIds = new WeakMap<object, number>()
function rankingCatalogIdentity(catalog: object) {
  let id = rankingCatalogIds.get(catalog)
  if (id === undefined) {
    id = ++rankingCatalogSequence
    rankingCatalogIds.set(catalog, id)
  }
  return id
}
const registrationAllianceSnapshots = [
  new AdminQuerySnapshot<RegistrationAlliance[]>(),
  new AdminQuerySnapshot<RegistrationAlliance[]>(),
]
type RatingManagementData = Awaited<ReturnType<typeof loadAdminRatingManagement>>
let ratingManagementSwr: {
  key: string
  value?: RatingManagementData
  freshUntil: number
  pending?: Promise<RatingManagementData>
} | null = null
let jiuyouCapturesResponseCache: {
  version: string
  value: {
    rows: JiuyouCaptureStore['captures']
    activeJobId: string | null
    defaultPeriod: ReturnType<typeof currentJiuyouPeriod>
    blockCapture: ReturnType<typeof resolveJiuyouBlockCapturePlan>
  }
} | null = null
type JiuyouPublicPagePayload = {
  capture: ReturnType<typeof buildJiuyouPublicCapture>
  navigation: ReturnType<typeof buildJiuyouPublicNavigation>
  monthly: ReturnType<typeof buildJiuyouMonthlyBoard>
  zonePower?: unknown
  forecast?: unknown
}
let jiuyouCaptureStoreCache: { version: string; store: JiuyouCaptureStore } | null = null
let jiuyouCaptureStorePending: { version: string; promise: Promise<JiuyouCaptureStore> } | null = null
let jiuyouPublicPageStoreVersion = ''
const jiuyouPublicPageCache = new Map<string, JiuyouPublicPagePayload>()
const crossSnapshotCacheIds = new WeakMap<readonly LocalCrossSnapshot[], number>()
let nextCrossSnapshotCacheId = 1
function crossSnapshotCacheKey(snapshots: readonly LocalCrossSnapshot[]) {
  let id = crossSnapshotCacheIds.get(snapshots)
  if (id == null) {
    id = nextCrossSnapshotCacheId++
    crossSnapshotCacheIds.set(snapshots, id)
  }
  return id
}
function clearJiuyouPublicPageCache() {
  jiuyouPublicPageCache.clear()
  jiuyouPublicPageStoreVersion = ''
}
function lookupJiuyouPublicPage(version: string, key: string) {
  if (jiuyouPublicPageStoreVersion !== version) {
    jiuyouPublicPageCache.clear()
    jiuyouPublicPageStoreVersion = version
  }
  return jiuyouPublicPageCache.get(key)
}
function rememberJiuyouPublicPage(version: string, key: string, value: JiuyouPublicPagePayload) {
  lookupJiuyouPublicPage(version, key)
  if (jiuyouPublicPageCache.size >= 24) {
    const oldest = jiuyouPublicPageCache.keys().next().value
    if (oldest !== undefined) jiuyouPublicPageCache.delete(oldest)
  }
  jiuyouPublicPageCache.set(key, value)
}
let crossCoverageCache: {
  regions: unknown
  snapshots: unknown
  accounts: unknown
  value: ReturnType<typeof buildCrossCoverage>
} | null = null
const supremeDailyMode = process.env.XDDQ_SUPREME_LINES_MODE === 'daily'
const supremeDailyStore = createSupremeDailyStore({
  file: process.env.XDDQ_SUPREME_DAILY_DB || path.join(RUNTIME_ROOT, 'data', 'supreme_daily.sqlite3'),
})
const supremeDailyRecalculation = createSupremeDailyRecalculation({
  enabled: supremeDailyMode,
  projectRoot: PROJECT_ROOT,
  store: supremeDailyStore,
})
const supremeDailyLinesService = createSupremeDailyLinesService({
  read: supremeDailyStore.read,
  readPreviousDay: supremeDailyStore.readPreviousDay,
})
const supremeLinesService = createSupremeSegmentLinesService({
  version: () => getLocalRankingDataVersion(LOCAL_HISTORY_DB),
  calculate: createSupremeSegmentLinesRunner({ pythonCommand: PYTHON_COMMAND,
    scriptPath: path.join(LOCAL_SCRIPTS_ROOT, 'supreme_segment_model.py'), dbPath: LOCAL_HISTORY_DB,
    mountainsPath: LOCAL_MOUNTAIN_CATALOG_FILE, cacheDir:path.join(RUNTIME_ROOT,'cache','supreme_segment_model') }),
})
const supremeTierTracker = createSupremeTierTracker({ file: path.join(RUNTIME_ROOT,'data','supreme_inferred_tier_state.json') })
let crossProjectionCache: CrossProjectionCache | null = null

function getCrossProjectionCache() {
  return crossProjectionCache ??= new CrossProjectionCache({
    db: LOCAL_HISTORY_DB, regions: LOCAL_REGIONS_FILE, mountains: LOCAL_MOUNTAIN_CATALOG_FILE,
    reference: LOCAL_REFERENCE_INDEX_FILE, full: LOCAL_FULL_UNION_FILE,
    discoveries: LOCAL_REGISTRATION_DISCOVERIES_FILE, state: LOCAL_REGION_MERGE_STATE_FILE,
    projectionDb: path.join(RUNTIME_ROOT, 'cache', 'cross_projection.sqlite3'),
  }, {
    isCollecting: async () => Boolean(activeFullUnionUpdateJobId || activeFullMemberUpdateJobId
      || activeRatingUpdateJobId || activeRegistrationDiscoveries.size || activeCollectionAccounts.size
      || managedAllianceRefresh.isActive()) || await isCollectionLockHeld(COLLECTION_LOCK_FILE),
  })
}

function spawnLockedCollection(command: string, args: string[], options: Parameters<typeof spawn>[2]) {
  // Collectors enforce account-scoped leases; never lock the whole process tree.
  return spawn(command, args, options)
}

interface LocalStatusBase {
  guild: {
    id: number
    name: string
    memberCount: number
    totalPower: string
    lastUpdated: string
  }
  crossTop: {
    createdAt: string | null
    crossServerCount: number
    unionCount: number
    topN: number
    memberCount: number
  }
  coverage: {
    total: number
    covered: number
    missing: number
  }
  catalog: {
    allianceCount: number
    memberCount: number
    lastUpdated: string
  }
}

const localStatusCache = new TtlCache<LocalStatusBase>(60_000)
const siteAuth = new SiteAuthService({
  authDbPath: LOCAL_SITE_AUTH_DB,
  historyDbPath: LOCAL_HISTORY_DB,
  adminSeedPath: LOCAL_SITE_ADMIN_SEED,
  sessionDays: SESSION_DAYS,
  miniIdentitySecret: process.env.WENDINGTAI_MINI_IDENTITY_SECRET,
})

const rewardedMiniAdUnitId = rewardedAdUnitId(process.env)

function miniPointsAccount(identity: NonNullable<ReturnType<typeof siteAuth.authenticateMiniToken>>): PointsAccount {
  const user = identity.siteUser
  return {
    identityId: identity.identityId,
    bound: Boolean(identity.bound && user && user.region_id > 0 && user.union_id),
    unlimited: Boolean(identity.reviewAccess || hasPremiumAccess(user?.role)),
  }
}

function webPointsAccount(user: NonNullable<ReturnType<typeof requestSiteUser>>): PointsAccount | null {
  const identityId = siteAuth.activePointsIdentityForWebUser(user)
  return identityId === null ? null : {
    identityId,
    bound: Boolean(user.region_id > 0 && user.union_id),
    unlimited: hasPremiumAccess(user.role),
  }
}

async function fileVersion(file: string) {
  try {
    const stat = await fs.stat(file)
    return `${stat.size}:${stat.mtimeMs}`
  } catch {
    return 'missing'
  }
}

function readJson<T>(file: string, fallback: T): Promise<T> {
  return jsonFileCache.read(file, fallback)
}

async function readGzipJson<T>(file: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(gunzipSync(await fs.readFile(file)).toString('utf8')) as T
  } catch {
    return fallback
  }
}

async function writeJson(file: string, value: unknown) {
  if (file === LOCAL_ACCOUNTS_FILE) return writeJsonAtomic(file, value)
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, JSON.stringify(value, null, 2), 'utf8')
}

async function writeJsonAtomic(file: string, value: unknown) {
  await fs.mkdir(path.dirname(file), { recursive: true })
  const tempFile = `${file}.${randomUUID()}.tmp`
  try {
    await fs.writeFile(tempFile, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
    await fs.rename(tempFile, file)
  } finally {
    await fs.unlink(tempFile).catch(() => undefined)
  }
}

function securityMiddleware(): HttpMiddleware {
  return createSecurityMiddleware({
    config: SECURITY_CONFIG,
    sendJson,
    requestSiteUser,
    auditRequest,
    securityMonitor: SECURITY_MONITOR,
  })
}

/** Only explicitly marked interactive task-start requests enable human CAPTCHA. */
function gameLoginContextMiddleware(): HttpMiddleware {
  return async (req, res, next) => {
    try {
      await withGameLoginRequest(req, requestSiteUser(req), next)
    } catch {
      return sendJson(res, 503, { ok: false, error: 'captcha_unavailable', message: '游戏登录验证服务暂不可用' })
    }
  }
}

const manualCaptchaRouteHandler = createManualCaptchaRouteHandler({
  broker: manualCaptchaBroker, config: SECURITY_CONFIG, sendJson,
})

function enforceRateLimit(
  req: IncomingMessage,
  res: ServerResponse,
  policy: RequestRateLimitPolicy,
  authenticatedAdmin = false,
) {
  return enforceRequestRateLimit({
    authenticatedAdmin,
    request: req,
    response: res,
    limiter: REQUEST_LIMITER,
    policy,
    config: SECURITY_CONFIG,
    sendJson,
    record: SECURITY_MONITOR.record.bind(SECURITY_MONITOR),
  })
}

const miniRouteHandler = createMiniRouteHandler({
  siteAuth,
  exchangeWechatCode: (code) => exchangeMiniCode(code),
  sendJson,
  sendAuthError,
  enforceRateLimit,
  loginRateLimit: REQUEST_RATE_LIMITS.miniLogin,
  accountLoginRateLimit: REQUEST_RATE_LIMITS.login,
  bindingRateLimit: REQUEST_RATE_LIMITS.miniBinding,
  registerRateLimit: REQUEST_RATE_LIMITS.register,
  memberVerifyRateLimit: REQUEST_RATE_LIMITS.memberVerify,
  findRegistrationAlliance,
})

const miniDiscoveryRouteHandler = createMiniDiscoveryRouteHandler({
  siteAuth,
  sendJson,
  submit: (unionId, req) => submitPublicRegistrationDiscovery(unionId, req),
  read: async (jobId) => {
    const job = await readRegistrationDiscoveryJob(jobId)
    return job ? publicRegistrationDiscoveryJob(job) : null
  },
  allowRead: (req, res) => enforceRateLimit(req, res, REQUEST_RATE_LIMITS.miniDiscoveryRead),
})

const adminUserPasswordResetRouteHandler = createAdminUserPasswordResetRouteHandler({
  siteAuth,
  sendJson,
  sendAuthError,
  audit: (req, admin, details) => auditRequest(req, 'admin_user_password_reset', true, { ...details }, admin),
})

const adminPersonalMembershipRouteHandler = createAdminPersonalMembershipRouteHandler({
  siteAuth,
  sendJson,
  sendAuthError,
  audit: (req, admin, details) => auditRequest(req, 'admin_personal_membership_renewed', true, { ...details }, admin),
})

function auditRequest(
  req: IncomingMessage,
  event: string,
  success: boolean,
  detail: Record<string, unknown> = {},
  user?: { id?: number; username?: string; role?: string } | null,
) {
  AUDIT_LOG.log({
    event,
    success,
    requestId: String(req.headers['x-request-id'] || ''),
    ip: requestIp(req, SECURITY_CONFIG),
    route: new URL(req.url || '/', 'http://127.0.0.1').pathname,
    userId: user?.id,
    username: user?.username,
    role: user?.role,
    detail,
  })
}

const UPSTREAM_GET_ALLOWLIST = [
  /^\/api\/guild\/\d+$/,
  /^\/api\/guild\/\d+\/(?:members|departed-members|member-changes|power-history|supreme-prediction|export)$/,
  /^\/api\/guild\/member\/[^/]+\/history$/,
]

function upstreamRouteAllowed(pathname: string, method: string | undefined) {
  return method === 'GET' && UPSTREAM_GET_ALLOWLIST.some((pattern) => pattern.test(pathname))
}

async function readRequestJson(req: IncomingMessage, maxBodyBytes = SECURITY_CONFIG.maxBodyBytes) {
  return parseJsonBody(await readLimitedBody(req, maxBodyBytes))
}

function jiuyouCollectorEnvironment(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    PYTHONIOENCODING: 'utf-8',
    XDDQ_PRIVATE_WORKBOOK_FILE: LOCAL_PRIVATE_WORKBOOK_FILE,
    // SQLite is authoritative for the web application. Explicitly pass its
    // path so a Python capture/settlement cannot write only the retired JSON
    // mirror.
    XDDQ_JIUYOU_DB: LOCAL_JIUYOU_DATABASE,
  }
}

function isLocalJiuyouExportRequest(req: IncomingMessage) {
  return isLocalJiuyouMumuCaptureRequest(String(req.headers.host || ''), process.env.NODE_ENV)
}

function localGuixuMumuAvailable(req: IncomingMessage) {
  const address = req.socket.remoteAddress || ''
  return process.platform === 'win32' && isLocalJiuyouExportRequest(req)
    && /^(?:127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/.test(address)
}

const guildOverviewRouteHandler = createGuildOverviewRouteHandler({
  service: guildOverviewService,
  readJson: readRequestJson,
  sendJson,
  sendXlsx,
  collectionBusy: async () => false,
  resolveTarget: async (requestedRegionId, unionId) => {
    const identity = await resolveOwnedCrossGuildIdentity(requestedRegionId, unionId)
    const data = identity ? await loadOwnedCrossGuild(requestedRegionId, unionId, identity) : null
    if (!data) return null
    const regionId = data.guild.region_id
    return {
      regionId,
      unionId,
      guildName: data.guild.name,
      unionServerId: cleanInteger(identity?.union.serverId),
      accessRegionIds: resolvedGuildRegionIds(requestedRegionId, identity, regionId),
    }
  },
  audit: (req, event, details) => auditRequest(req, event, true, details, requestSiteUser(req)),
})

async function loadGuixuAccountContext(includeMountain: boolean) {
  if (includeMountain) {
    // Read cards and current server bounds from the same generation, only for the picker.
    const [context, projection] = await Promise.all([
      loadManualRatingProjectionContext().catch(() => null),
      getCrossProjectionCache().read().catch(() => null),
    ])
    const snapshot = projection?.snapshot
    return {
      regions: context?.regions ?? await loadRoutingRegions(),
      resolveHome: context ? createAccountHomeMountainResolver(context.regions as unknown as SourceRegion[], context.mountains, context.physicalServers) : null,
      resolveRegion: snapshot ? createGuixuAccountRegionResolver(snapshot.catalog.regions, snapshot.rows) : null,
    }
  }
  return { regions: await loadRoutingRegions(), resolveHome: null, resolveRegion: null }
}

async function loadGuixuAccountOptions({ includeMountain = false } = {}) {
  const [privateRows, runtimeAccounts, { regions, resolveHome, resolveRegion }] = await Promise.all([
    readPrivateAccountRows(), loadStoredAccounts(), loadGuixuAccountContext(includeMountain),
  ])
  const configuredAccounts = new Map(runtimeAccounts.map(account => [account.id, account]))
  return buildJiuyouAccountOptions(privateRows, runtimeAccounts, regions, []).map(option => {
    const account = configuredAccounts.get(option.accountId)
    // Guixu deliberately disables server-range probing. Reflect the same
    // prerequisite as its credential refresher rather than offering a job
    // that is guaranteed to fail before reaching the game session.
    const knownServer = Boolean(account && Number.isSafeInteger(account.serverId) && Number(account.serverId) > 0
      && Number.isSafeInteger(account.regionId) && Number(account.regionId) > 0)
    const row = !option.ready || knownServer ? option : { ...option, ready: false, status: 'missing_known_server' }
    if (!includeMountain) return row
    const home = account ? resolveHome?.(account) : null
    const crossRegion = row.ready && account?.serverId
      ? resolveRegion?.(row.regionId, account.serverId) ?? null : null
    return { ...row, mountainName: home?.name || null, homeSid: home?.sid ?? null, crossRegion }
  })
}

async function loadLocalGuildData() {
  const unionOutput = await readJson<LocalUnionMembersOutput>(
    path.join(LOCAL_OUTPUTS_ROOT, 'shushan_union_members_direct_latest.json'),
    {},
  )
  const attrsOutput = await readJson<LocalMemberAttrsOutput>(
    path.join(LOCAL_OUTPUTS_ROOT, 'shushan_member_attrs_selected_latest.json'),
    {},
  )
  const data = buildLocalGuildData(unionOutput, attrsOutput, {
    guildName: LOCAL_GUILD_NAME,
    regionName: LOCAL_GUILD_REGION_NAME,
  })
  const ratingState = await loadCurrentRatingVisibility([], String(data.guild.id), [
    unionOutput.serverId, ...(unionOutput.members || []).map((member) => member.serverId),
  ])
  return gateOwnGuildRatings(data, ratingState)
}

async function loadCrossTop() {
  const snapshots = await loadCrossSnapshots()
  const topUnions = snapshots.flatMap((snapshot) => snapshot.output.topUnions || [])
  const createdAt = snapshots
    .map((snapshot) => snapshot.output.createdAt || '')
    .sort()
    .at(-1) || ''
  return {
    createdAt,
    crossServers: snapshots
      .map((snapshot) => snapshot.regionId)
      .filter((regionId): regionId is number => regionId != null),
    crossServerCount: snapshots.length,
    unionCount: topUnions.length,
    topN: topUnions.length,
    topUnions,
    memberCount: topUnions.reduce((sum, union) => sum + Number(union.amount || 0), 0),
  }
}

async function loadLocalStatusBase() {
  const sourceVersion = [
    getLocalRankingDataVersion(LOCAL_HISTORY_DB),
    ...(await Promise.all([
      fileVersion(path.join(LOCAL_OUTPUTS_ROOT, 'shushan_union_members_direct_latest.json')),
      fileVersion(path.join(LOCAL_OUTPUTS_ROOT, 'shushan_member_attrs_selected_latest.json')),
      fileVersion(LOCAL_REFERENCE_INDEX_FILE),
      fileVersion(LOCAL_FULL_UNION_FILE),
      fileVersion(LOCAL_REGIONS_FILE),
      fileVersion(LOCAL_ACCOUNTS_FILE),
      fileVersion(LOCAL_REGION_MERGE_STATE_FILE),
    ])),
  ].join('|')
  return localStatusCache.getOrLoad('local-status', sourceVersion, async () => {
    const [guildData, snapshots, currentCatalog, accounts, crossTop] = await Promise.all([
      loadLocalGuildData(),
      loadCrossSnapshots(),
      loadCurrentRegionCatalog(),
      loadStoredAccounts(),
      loadCrossTop(),
    ])
    const coverage = buildCrossCoverage(currentCatalog.regions, snapshots, accounts)
    const catalog = queryLocalCatalogStats(LOCAL_HISTORY_DB, {
      allianceCount: crossTop.unionCount,
      memberCount: crossTop.memberCount,
      lastUpdated: crossTop.createdAt || undefined,
    })
    return {
      guild: {
        id: guildData.guild.id,
        name: guildData.guild.name,
        memberCount: guildData.members.length,
        totalPower: guildData.guild.total_power,
        lastUpdated: guildData.guild.last_update_at,
      },
      crossTop: {
        createdAt: crossTop.createdAt || null,
        crossServerCount: currentCatalog.regions.length,
        unionCount: crossTop.unionCount || 0,
        topN: crossTop.topN || crossTop.topUnions?.length || 0,
        memberCount: crossTop.memberCount || 0,
      },
      coverage: coverage.summary,
      catalog,
    }
  })
}

const LOCAL_SEARCH_SCOPES: LocalSearchScope[] = ['all', 'alliances', 'members', 'regions']
const searchRegionEvidenceCache = new WeakMap<CurrentRegionCatalog, ReturnType<typeof buildSearchRegionEvidence>>()

function cleanLocalSearchScope(value: string | null): LocalSearchScope {
  const scope = cleanText(value).toLowerCase()
  return LOCAL_SEARCH_SCOPES.includes(scope as LocalSearchScope)
    ? scope as LocalSearchScope
    : 'all'
}

function cleanLocalSearchLimit(value: string | null): number {
  const limit = cleanNumber(value)
  return Math.min(50, Math.max(1, Math.floor(limit ?? 50)))
}

function localSearchText(value: unknown): string {
  return value == null ? '' : String(value)
}

function localSearchNumber(value: unknown): number | null {
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

function publicMemberId(regionId: number, unionId: string | number, playerId: string | number) {
  return createMemberPublicId(MEMBER_PUBLIC_ID_SECRET, regionId, unionId, playerId)
}

function protectGuildMemberIds(data: LocalGuildData): LocalGuildData {
  const regionId = data.guild.region_id
  const unionId = data.guild.union_id
  return {
    ...data,
    members: data.members.map((member) => ({
      ...member,
      id: publicMemberId(regionId, unionId, member.id),
    })),
    departed: data.departed.map((member) => ({
      ...member,
      id: publicMemberId(regionId, unionId, member.id),
    })),
    joined: (data.joined || []).map((member) => ({
      ...member,
      id: publicMemberId(regionId, unionId, member.id),
    })),
  }
}

function manualGuildRatingAssignmentsForBrowser(
  data: LocalGuildData,
  assignments: Map<string, ManualGuildRating>,
) {
  const projected: Record<string, ManualGuildRating> = {}
  for (const member of data.members) {
    const rating = assignments.get(String(member.id))
    if (rating != null) {
      projected[publicMemberId(data.guild.region_id, data.guild.union_id, member.id)] = rating
    }
  }
  return projected
}

async function resolveCrossMemberPlayerId(
  regionId: number,
  unionId: string,
  memberId: string,
  identity?: ResolvedFullUnionGuild | null,
) {
  if (!isMemberPublicId(memberId)) return null
  const resolved = identity === undefined
    ? await resolveOwnedCrossGuildIdentity(regionId, unionId)
    : identity
  const candidateRegionIds = resolved
    ? [resolved.canonicalRegionId, ...resolved.candidateRegionIds]
    : [regionId]
  for (const candidateRegionId of [...new Set(candidateRegionIds)]) {
    const result = await runPythonJson([
      LOCAL_HISTORY_DB_SCRIPT,
      '--db-path',
      LOCAL_HISTORY_DB,
      'query-union-members',
      '--region-id',
      String(candidateRegionId),
      '--union-id',
      unionId,
    ]) as { rows?: Array<Record<string, unknown>> }
    const member = (result.rows || []).find((row) => {
      const playerId = localSearchText(row.player_id)
      return playerId && memberPublicIdMatches(
        MEMBER_PUBLIC_ID_SECRET,
        memberId,
        candidateRegionId,
        unionId,
        playerId,
      )
    })
    if (member) return { playerId: localSearchText(member.player_id), regionId: candidateRegionId }
  }
  return null
}

function regionMatchesLocalSearch(region: RegionRow, query: string): boolean {
  const normalized = query.toLocaleLowerCase()
  const name = `${region.name || ''} ${region.display_name || ''} ${region.id}`.toLocaleLowerCase()
  if (name.includes(normalized)) return true
  const serverId = Number(query)
  if (!Number.isInteger(serverId)) return false
  const bid = region.bid ?? region.min_sid
  const eid = region.eid ?? region.max_sid
  return bid != null && eid != null && serverId >= bid && serverId <= eid
}

async function loadLocalSearch(
  query: string,
  scope: LocalSearchScope,
  limit: number,
  filters: MemberSearchFilters = {},
  offset = 0,
  progressive?: { emit: (chunk: LocalSearchChunk) => Promise<void>; signal: AbortSignal },
): Promise<LocalSearchResponse> {
  const excludedUnionIds = siteAuth.excludedAllianceIds()
  const result: LocalSearchResponse = { q: query, scope, offset, limit, alliances: [], members: [], regions: [] }
  await progressive?.emit({ type: 'meta', q: query, scope, offset, limit })
  const [serverCatalog, projection] = await Promise.all([
    loadPlayerServerCatalog(), getCrossProjectionCache().read(),
  ])
  if (progressive?.signal.aborted) throw new Error('search_cancelled')
  const currentCatalog = projection.snapshot.catalog
  const resolveCurrentGuild = createCurrentRegionGuildResolver(currentCatalog)
  const regionById = new Map(currentCatalog.regions.map(region => [region.id, region]))
  const regionNames = currentRegionNameBySource(currentCatalog)
  const matchedServers = scope === 'alliances' || scope === 'regions' ? [] : matchPlayerServers(query, serverCatalog)
  const effectiveFilters = { ...filters }
  let memberQuery = query
  if (matchedServers.length) {
    const ids = matchedServers.map(server => server.id)
    effectiveFilters.servers = filters.servers?.length ? ids.filter(id => filters.servers!.includes(id)) : ids
    if (!effectiveFilters.servers.length) effectiveFilters.servers = [1]
    memberQuery = ''
  }
  let latestAtByCurrent = new Map<number, string>()
  if (scope === 'all' || scope === 'regions') {
    let dates = searchRegionEvidenceCache.get(currentCatalog)
    if (!dates) {
      dates = buildSearchRegionEvidence(currentCatalog, projection.snapshot.members, queryLatestAlliancePowerRows(LOCAL_HISTORY_DB))
      searchRegionEvidenceCache.set(currentCatalog, dates)
    }
    latestAtByCurrent = visibleSearchRegionDates(dates, excludedUnionIds)
  }
  const regionName = (regionId: number, unionId: string) => {
    const current = resolveCurrentGuild(regionId, unionId)
    return current?.displayName || current?.name || regionNames.get(regionId) || `跨服#${regionId}`
  }
  const mapAlliances = (rows: Array<Record<string, unknown>>) => rows.filter(
    (row) => !excludedUnionIds.has(localSearchText(row.union_id)),
  ).map((row) => {
    const regionId = localSearchNumber(row.region_id) || 0
    return {
      regionId,
      regionName: regionName(regionId, localSearchText(row.union_id)),
      unionId: localSearchText(row.union_id),
      serverId: localSearchNumber(row.server_id),
      name: localSearchText(row.name),
      rank: localSearchNumber(row.rank),
      totalPower: localSearchText(row.total_power) || '0',
      memberCount: localSearchNumber(row.member_count) || 0,
      leaderName: localSearchText(row.leader_name),
      recordedAt: localSearchText(row.recorded_at),
    }
  })
  const mapMembers = (rows: Array<Record<string, unknown>>) => rows.filter(
    (row) => !excludedUnionIds.has(localSearchText(row.union_id)),
  ).map((row) => {
    const regionId = localSearchNumber(row.region_id) || 0
    return {
      regionId,
      regionName: regionName(regionId, localSearchText(row.union_id)),
      unionId: localSearchText(row.union_id),
      playerId: publicMemberId(regionId, localSearchText(row.union_id), localSearchText(row.player_id)),
      serverId: localSearchNumber(row.server_id),
      serverLabel: playerServerLabel(localSearchNumber(row.server_id), serverCatalog),
      name: localSearchText(row.name),
      unionName: localSearchText(row.union_name),
      power: localSearchText(row.power) || '0',
      roleLevel: localSearchNumber(row.role_level) || 0,
      position: localSearchText(row.position),
      rate: localSearchText(row.rate),
      recordedAt: localSearchText(row.recorded_at),
      damageBuff: localSearchText(row.damage_buff),
      damageReduction: localSearchText(row.damage_reduction),
      strongHeal: localSearchText(row.strong_heal),
      weakHeal: localSearchText(row.weak_heal),
      strongSpirit: localSearchText(row.strong_spirit),
      weakSpirit: localSearchText(row.weak_spirit),
      parry: localSearchText(row.parry) || null,
      reduceParry: localSearchText(row.reduce_parry) || null,
      breakingArmor: localSearchText(row.breaking_armor) || null,
      reduceBreakingArmor: localSearchText(row.reduce_breaking_armor) || null,
      universeLevel: optionalLocalSearchNumber(row.universe_level),
      universePuzzleLevel: optionalLocalSearchNumber(row.universe_puzzle_level),
      divineSpinalLevel: optionalLocalSearchNumber(row.divine_spinal_level),
      attributesUpdatedAt: localSearchText(row.attrs_updated_at),
      extraAttributes: extraAttributeMap(row.extra_attributes),
    }
  })
  await runJsonLineProcess(PYTHON_COMMAND, [
    LOCAL_HISTORY_DB_SCRIPT, '--db-path', LOCAL_HISTORY_DB, 'search', '--stream',
    '--q', query, '--scope', scope, '--limit', String(limit),
    '--member-filters', JSON.stringify(effectiveFilters), '--member-query', memberQuery,
    '--offset', String(offset), '--excluded-unions', JSON.stringify([...excludedUnionIds]),
  ], {
    cwd: path.dirname(LOCAL_SCRIPTS_ROOT), signal: progressive?.signal,
    onValue: async (value) => {
      const batch = value as { type: string; rows?: Array<Record<string, unknown>>; total?: number;
        region_ids?: unknown[]; regions?: Array<Record<string, unknown>> }
      if (batch.type === 'captured-regions') {
        const capturedRegionIds = new Set((batch.region_ids || []).map(localSearchNumber)
          .filter((id): id is number => id != null))
        const latestAtByRegion = new Map((batch.regions || [])
          .map(row => [localSearchNumber(row.region_id), localSearchText(row.recorded_at)] as const)
          .filter((entry): entry is [number, string] => entry[0] != null))
        result.regions = (scope === 'all' || scope === 'regions' ? currentRegionRows(currentCatalog) : [])
          .filter((region) => {
            const current = regionById.get(region.id)
            if (!current) return false
            const captured = latestAtByCurrent.has(current.id) || current.sourceRegionIds.some((id) => (
              capturedRegionIds.has(id) && currentCatalog.currentBySourceId.get(id)?.id === current.id
            ))
            if (!captured) return false
            return regionMatchesLocalSearch(region, query)
              || current.sourceRegionIds.some((id) => String(id).includes(query))
          })
          .map((region) => ({
            id: region.id,
            name: region.name,
            displayName: region.display_name || region.name,
            bid: region.bid ?? region.min_sid ?? null,
            eid: region.eid ?? region.max_sid ?? null,
            recordedAt: latestAtByCurrent.get(region.id) || (regionById.get(region.id)?.sourceRegionIds || [])
              .map((sourceRegionId) => latestAtByRegion.get(sourceRegionId) || '')
              .sort()
              .at(-1) || '',
          }))
        await progressive?.emit({ type: 'regions', rows: result.regions })
      } else if (batch.type === 'alliances') {
        result.alliances = mapAlliances(batch.rows || [])
        await progressive?.emit({ type: 'alliances', rows: result.alliances })
      } else if (batch.type === 'members') {
        const rows = mapMembers(batch.rows || [])
        result.members.push(...rows)
        await progressive?.emit({ type: 'members', rows })
      } else if (batch.type === 'member-total') {
        result.memberTotal = batch.total || 0
        await progressive?.emit({ type: 'member-total', total: result.memberTotal })
      } else { throw new Error('search_invalid_batch') }
    },
  })
  result.memberTotal ??= 0
  return result
}

async function loadCrossSnapshots(): Promise<LocalCrossSnapshot[]> {
  return (await getCrossProjectionCache().read()).snapshot.snapshots
}

async function loadOwnedCrossRegions() {
  const projection = await getCrossProjectionCache().readDisplay()
  const excludedUnionIds = siteAuth.excludedAllianceIds()
  const rows = mergeOwnedCrossAllianceTags(projection.snapshot.rows, siteAuth.allianceTagMap())
    .flatMap((region) => {
      const alliances = region.alliances.filter((alliance) => !excludedUnionIds.has(alliance.unionId))
      return alliances.length ? [{ ...region, alliances }] : []
    })
  const visible = new Set(rows.map(row => row.id))
  for (const row of rows) {
    if (row.nextRegionId != null && !visible.has(row.nextRegionId)) delete row.nextRegionId
  }
  return {
    rows, mountains: projection.snapshot.mountains, mergeRegions: projection.snapshot.mergeRegions,
    projection: {
      builtAt: projection.snapshot.builtAt,
      refreshing: projection.refreshing, refreshFailed: projection.refreshFailed,
      persisted: projection.persisted,
    },
  }
}

async function resolveOwnedCrossGuildIdentity(
  regionId: number,
  unionId: string,
): Promise<ResolvedFullUnionGuild | null> {
  const [snapshots, memberEvidence] = await Promise.all([
    loadCrossSnapshots(),
    loadCurrentRegionMemberEvidence(),
  ])
  return resolveFullUnionGuild(snapshots, regionId, unionId, memberEvidence)
}

function resolvedGuildRegionIds(
  requestedRegionId: number,
  identity: ResolvedFullUnionGuild | null | undefined,
  actualRegionId?: number,
): number[] {
  return [
    identity?.canonicalRegionId,
    ...(identity?.candidateRegionIds || []),
    actualRegionId,
    requestedRegionId,
  ].filter((value, index, values): value is number => (
    Number.isFinite(value) && values.indexOf(value) === index
  ))
}

function guildManualRatingsForRegions(regionIds: readonly number[], unionId: string) {
  return new Map(regionIds.flatMap((regionId) => (
    [...siteAuth.guildManualRatingMap(regionId, unionId).entries()]
  )))
}

type HistoryUnionQueryResult = { rows?: Array<Record<string, unknown>> }

async function loadHistoryUnionMembersFromRegions(
  regionIds: readonly number[],
  unionId: string,
): Promise<{ regionId: number; result: HistoryUnionQueryResult }> {
  let firstError: unknown = null
  let lastResult: HistoryUnionQueryResult = {}
  for (const candidateRegionId of [...new Set(regionIds)]) {
    try {
      const result = await loadHistoryUnionMembers(candidateRegionId, unionId)
      lastResult = result
      if (result.rows?.length) return { regionId: candidateRegionId, result }
    } catch (error) {
      firstError ??= error
    }
  }
  if (firstError) throw firstError
  return { regionId: regionIds[0] || 0, result: lastResult }
}

async function loadLegacyCrossUnionFromRegions(
  regionIds: readonly number[],
  unionId: string,
): Promise<{ regionId: number; output: LocalCrossTopOutput } | null> {
  for (const candidateRegionId of [...new Set(regionIds)]) {
    const output = await readJson<LocalCrossTopOutput>(
      path.join(LOCAL_CROSS_REGIONS_ROOT, String(candidateRegionId), 'cross_top3_union_member_attrs_latest.json'),
      {},
    )
    if ((output.unions || []).some((bundle) => String(bundle.union?.unionId || '') === unionId)) {
      return { regionId: candidateRegionId, output }
    }
  }
  return null
}

async function loadUnionMonthlyTrendFromRegions(
  regionIds: readonly number[],
  unionId: string,
  options: { month: string; startDate: string; endDate: string; view: 'power' | 'bonus' },
) {
  let fallback: Record<string, unknown> = {}
  for (const candidateRegionId of [...new Set(regionIds)]) {
    const result = await runPythonJson([
      LOCAL_HISTORY_DB_SCRIPT,
      '--db-path',
      LOCAL_HISTORY_DB,
      'query-union-monthly-trends',
      '--region-id',
      String(candidateRegionId),
      '--union-id',
      unionId,
      '--month',
      options.month,
      '--start-date',
      options.startDate,
      '--end-date',
      options.endDate,
      '--view',
      options.view,
    ]) as Record<string, unknown>
    fallback = result
    const power = result.power as { rows?: unknown[]; sampleCount?: number } | undefined
    const bonus = result.bonus as { rows?: unknown[]; sampleCount?: number } | undefined
    if ((Number(result.memberCount) || 0) > 0
      || (power?.rows?.length || 0) > 0
      || (bonus?.rows?.length || 0) > 0) return result
  }
  return fallback
}

async function loadUnionPowerHistoryFromRegions(
  regionIds: readonly number[],
  unionId: string,
  days: number,
) {
  let fallback: { rows?: Array<Record<string, unknown>> } = {}
  for (const candidateRegionId of [...new Set(regionIds)]) {
    const result = await runPythonJson([
      LOCAL_HISTORY_DB_SCRIPT,
      '--db-path',
      LOCAL_HISTORY_DB,
      'query-union-history',
      '--region-id',
      String(candidateRegionId),
      '--union-id',
      unionId,
      '--days',
      String(days),
    ]) as { rows?: Array<Record<string, unknown>> }
    fallback = result
    if (result.rows?.length) return result
  }
  return fallback
}

async function loadOwnedCrossGuild(
  regionId: number,
  unionId: string,
  identity?: ResolvedFullUnionGuild | null,
) {
  if (siteAuth.excludedAllianceIds().has(unionId)) return null
  const resolved = identity === undefined
    ? await resolveOwnedCrossGuildIdentity(regionId, unionId)
    : identity
  if (!resolved) return null
  const candidateRegionIds = [
    resolved.canonicalRegionId,
    ...resolved.candidateRegionIds,
  ].filter((value, index, values) => values.indexOf(value) === index)
  const [routingRegions, currentMembersResult, accounts, currentCatalog] = await Promise.all([
    loadRoutingRegions(),
    loadHistoryUnionMembersFromRegions(candidateRegionIds, unionId),
    loadStoredAccounts(),
    loadCurrentRegionCatalog(),
  ])
  let effectiveRegionId = currentMembersResult.regionId || resolved.canonicalRegionId
  let legacyOutput: LocalCrossTopOutput | null = null
  const fullSnapshot: LocalCrossSnapshot = {
    ...resolved.snapshot,
    regionId: effectiveRegionId,
    region: routingRegions.find((row) => row.id === effectiveRegionId) || resolved.snapshot.region,
  }
  const union = resolved.union
  const currentMembers = currentMembersResult.result
  let unions: LocalCrossTopOutput['unions']
  if (currentMembers.rows?.length) {
    const bundle = buildHistoryUnionBundle(union, currentMembers.rows)
    unions = bundle ? [bundle] : []
  } else {
    const legacy = await loadLegacyCrossUnionFromRegions(candidateRegionIds, unionId)
    if (legacy) {
      effectiveRegionId = legacy.regionId
      legacyOutput = legacy.output
      unions = legacy.output.unions
    } else {
      const detailOutput = await readJson<LocalCrossTopOutput>(
        path.join(LOCAL_CROSS_REGIONS_ROOT, String(effectiveRegionId), 'cross_top3_union_member_attrs_latest.json'),
        {},
      )
      unions = detailOutput.unions
    }
  }
  const [departedMembers, memberChanges] = await Promise.all([
    runPythonJson([
      LOCAL_HISTORY_DB_SCRIPT,
      '--db-path',
      LOCAL_HISTORY_DB,
      'query-union-departed',
      '--region-id',
      String(effectiveRegionId),
      '--union-id',
      unionId,
    ]) as Promise<{ rows?: Array<Record<string, unknown>> }>,
    runPythonJson([
      LOCAL_HISTORY_DB_SCRIPT,
      '--db-path',
      LOCAL_HISTORY_DB,
      'query-union-member-changes',
      '--region-id',
      String(effectiveRegionId),
      '--union-id',
      unionId,
      '--days',
      '30',
      '--include-joined-members',
    ]) as Promise<{ days?: unknown; joined?: unknown; left?: unknown; joinedMembers?: Array<Record<string, unknown>> }>,
  ])
  const effectiveRegion = routingRegions.find((row) => row.id === effectiveRegionId)
  const output: LocalCrossTopOutput = {
    ...fullSnapshot.output,
    ...(legacyOutput || {}),
    unions,
  }
  const homeServerId = Number(union.serverId)
  const currentRegion = currentRegionForGuild(currentCatalog, effectiveRegionId, unionId, homeServerId)
  const quotaRegions = currentRegion
    ? [resolved.canonicalRegionId, effectiveRegionId, currentRegion.id, ...currentRegion.sourceRegionIds]
    : candidateRegionIds
  const ratingState = await loadCurrentRatingVisibility(candidateRegionIds, unionId, [
    union.serverId,
    ...(unions || []).flatMap((bundle) => (bundle.memberResults || []).map((row) => row.member?.serverId)),
  ], { homeServerId, sourceRegionIds: quotaRegions })
  if (ratingState.invalidatedAt) {
    output.unions = (output.unions || []).map((bundle) => gateLegacyRatingBundle(bundle, ratingState))
  }
  // Grade limits are independently collected and persisted by rating month.
  // Replace the old limits on either row selected by the detail normalizer.
  const withCurrentQuota = (row: LocalCrossTopUnion) => String(row.unionId) === unionId
    ? { ...row, gradeList: ratingState.quotaGrades ?? undefined }
    : row
  output.topUnions = output.topUnions?.map(withCurrentQuota)
  output.unions = output.unions?.map((bundle) => (
    bundle.union && String(bundle.union.unionId) === unionId
      ? { ...bundle, union: withCurrentQuota(bundle.union) }
      : bundle
  ))
  const baseGuildData = buildLocalCrossGuildData({
    regionId: effectiveRegionId,
    region: effectiveRegion || fullSnapshot.region,
    output,
  }, unionId)
  if (!baseGuildData) return null
  const ratingAccount = accounts.find((account) => (
    account.regionId != null
    && candidateRegionIds.includes(account.regionId)
    && account.ratingAccount === true
  ))
  const ratingAccountReady = Boolean(
    ratingAccount
    && (ratingAccount.token || ratingAccount.loginMaterialPath)
    && ratingAccount.tokenStatus !== 'expired'
    && ratingAccount.tokenStatus !== 'error'
  )
  const gameRatingAvailable = baseGuildData.members.some((member) => normalizeManualGuildRating(member.rate) != null)
  const guildData = buildLocalCrossGuildData({
    regionId: effectiveRegionId,
    region: effectiveRegion || fullSnapshot.region,
    output,
  }, unionId, {
    ratingProjection: {
      gameRatingAvailable,
      manualRatings: ratingState.invalidatedAt ? new Map() : guildManualRatingsForRegions(candidateRegionIds, unionId),
    },
  })
  if (!guildData) return null
  const allianceTag = candidateRegionIds
    .map((candidateRegionId) => siteAuth.allianceTagMap().get(`${candidateRegionId}:${unionId}`))
    .find((tag) => tag != null)
  const serverCatalog = await loadPlayerServerCatalog()
  return {
    ...guildData,
    members: guildData.members.map(member => ({ ...member, server_label: playerServerLabel(member.server_id, serverCatalog) })),
    guild: {
      ...guildData.guild,
      region_name: currentRegion?.displayName || guildData.guild.region_name,
      parent_alliance: allianceTag?.tagName || '',
      parent_color: allianceTag?.tagColor || '',
    },
    meta: {
      ...guildData.meta,
      ratingConfigured: Boolean(ratingAccount),
      ratingAccountReady,
    },
    departed: (departedMembers.rows || []).map((row) => ({
      id: localSearchNumber(row.player_id) || 0,
      role_name: localSearchText(row.player_name),
      role_level: localSearchNumber(row.realm_id) || 0,
      last_power: localSearchText(row.last_power) || '0',
      departed_at: localSearchText(row.departed_at),
    })),
    changes: {
      days: localSearchNumber(memberChanges.days) || 30,
      joined: localSearchNumber(memberChanges.joined) || 0,
      left: localSearchNumber(memberChanges.left) || 0,
    },
    joined: (memberChanges.joinedMembers || []).map((row) => ({
      id: localSearchText(row.player_id),
      role_name: localSearchText(row.player_name),
      role_level: localSearchNumber(row.realm_id) || 0,
      joined_power: localSearchText(row.joined_power) || '0',
      joined_at: localSearchText(row.joined_at),
      current_member: row.current_member == null ? null : Number(row.current_member) === 1,
    })),
  }
}

async function loadHistoryUnionMembers(regionId: number, unionId: string) {
  return runPythonJson([
    LOCAL_HISTORY_DB_SCRIPT,
    '--db-path',
    LOCAL_HISTORY_DB,
    'query-union-members',
    '--region-id',
    String(regionId),
    '--union-id',
    unionId,
    '--rating-month',
    currentManualRatingMonth(),
  ]) as Promise<{ rows?: Array<Record<string, unknown>> }>
}

async function loadCurrentRatingVisibility(
  regionIds: readonly number[],
  unionId: string,
  serverIds: readonly unknown[],
  quotaIdentity?: { homeServerId: number; sourceRegionIds: readonly number[] },
): Promise<GuildRatingVisibility> {
  const regions = [...new Set(regionIds.filter((value) => Number.isSafeInteger(value) && value > 0))].sort((a, b) => a - b)
  const servers = [...new Set(serverIds.map(Number).filter((value) => Number.isSafeInteger(value) && value > 0))].sort((a, b) => a - b)
  const quotaRegions = [...new Set(quotaIdentity?.sourceRegionIds.filter((value) => Number.isSafeInteger(value) && value > 0))].sort((a, b) => a - b)
  const quotaHomeServerId = quotaIdentity?.homeServerId ?? 0
  const quotaArgs = Number.isSafeInteger(quotaHomeServerId) && quotaHomeServerId > 0 && quotaRegions.length
    ? ['--quota-home-server-id', String(quotaHomeServerId), '--quota-source-region-ids', quotaRegions.join(',')]
    : []
  if (!unionId || (!regions.length && !servers.length)) return { invalidatedAt: null, rates: {} }
  const ratingMonth = currentManualRatingMonth()
  const identity = JSON.stringify([regions, unionId, servers, quotaArgs])
  let snapshot = currentRatingVisibilitySnapshots.get(identity)
  if (!snapshot) {
    // Bound cached guild identities. Each entry runs once per real DB revision,
    // not once per status/detail/legacy export request.
    if (currentRatingVisibilitySnapshots.size >= 128) {
      const oldest = currentRatingVisibilitySnapshots.keys().next().value
      if (oldest !== undefined) currentRatingVisibilitySnapshots.delete(oldest)
    }
    snapshot = new AdminQuerySnapshot<GuildRatingVisibility>()
    currentRatingVisibilitySnapshots.set(identity, snapshot)
  }
  const version = await readAdminQueryVersion({ dbPath: LOCAL_HISTORY_DB, context: [ratingMonth, identity] })
  return snapshot.get(version, () => runPythonJson([
    LOCAL_HISTORY_DB_SCRIPT, '--db-path', LOCAL_HISTORY_DB, 'query-union-rating-state',
    '--region-ids', regions.join(','), '--union-id', unionId,
    '--rating-month', ratingMonth, '--server-ids', servers.join(','),
    ...quotaArgs,
  ]) as Promise<GuildRatingVisibility>)
}

async function loadOwnedCrossOutput(
  regionId: number,
  fallbackRegionIds: readonly number[] = [regionId],
): Promise<LocalCrossTopOutput | null> {
  const candidateRegionIds = [regionId, ...fallbackRegionIds]
    .filter((value, index, values) => values.indexOf(value) === index)
  const [snapshots, legacyOutputs] = await Promise.all([
    loadCrossSnapshots(),
    Promise.all(candidateRegionIds.map(async (candidateRegionId) => ({
      regionId: candidateRegionId,
      output: await readJson<LocalCrossTopOutput>(
        path.join(LOCAL_CROSS_REGIONS_ROOT, String(candidateRegionId), 'cross_top3_union_member_attrs_latest.json'),
        {},
      ),
    }))),
  ])
  const fullSnapshot = snapshots.find((snapshot) => snapshot.regionId === regionId)
    || snapshots.find((snapshot) => candidateRegionIds.includes(snapshot.regionId ?? 0))
  const legacyOutput = legacyOutputs.find((entry) => Object.keys(entry.output).length)?.output || {}
  if (!fullSnapshot && !Object.keys(legacyOutput).length) return null

  const output: LocalCrossTopOutput = {
    ...legacyOutput,
    ...(fullSnapshot?.output || {}),
  }
  const legacyBundles = new Map(
    legacyOutputs.flatMap((entry) => (entry.output.unions || []).map((bundle) => [
      String(bundle.union?.unionId || ''),
      bundle,
    ] as const)),
  )
  const unions = await Promise.all((output.topUnions || []).map(async (union) => {
    const unionId = String(union.unionId || '').trim()
    if (!unionId) return null
    const currentMembers = await loadHistoryUnionMembersFromRegions(candidateRegionIds, unionId)
    const bundle = buildHistoryUnionBundle(union, currentMembers.result.rows || [])
      || legacyBundles.get(unionId)
      || null
    if (!bundle) return null
    const state = await loadCurrentRatingVisibility(candidateRegionIds, unionId, [
      union.serverId, ...(bundle.memberResults || []).map((row) => row.member?.serverId),
    ])
    return gateLegacyRatingBundle(bundle, state)
  }))
  return {
    ...legacyOutput,
    ...output,
    unions: unions.filter((bundle): bundle is NonNullable<typeof bundle> => Boolean(bundle)),
  }
}

function parseExportScope(value: string): ExportScope {
  if (
    value === 'self'
    || value === 'current'
    || value === 'next'
    || value === 'region32'
    || value === 'region64'
  ) return value
  throw new Error('导出范围无效')
}

/** Raw maintained region rows used by collection and credential-source paths. */
async function loadMaintainedRegions(): Promise<RegionRow[]> {
  return readJson<RegionRow[]>(LOCAL_REGIONS_FILE, [])
}

/** Routing catalog for source aliases and server-range identity resolution. */
async function loadRoutingRegions(): Promise<RegionRow[]> {
  const [stored, reference] = await Promise.all([
    loadMaintainedRegions(),
    readJson<ReferenceUnionIndex>(LOCAL_REFERENCE_INDEX_FILE, {}),
  ])
  return buildFullUnionRoutingRegions(reference, stored)
}

/** Current user-facing grouping; source IDs remain authoritative for stored data. */
async function loadCurrentRegionCatalog(): Promise<CurrentRegionCatalog> {
  return (await getCrossProjectionCache().read()).snapshot.catalog
}

function loadSupremeRegionCatalog() {
  return loadSupremeInferredCatalog({regions:LOCAL_REGIONS_FILE,mountains:LOCAL_MOUNTAIN_CATALOG_FILE,
    reference:LOCAL_REFERENCE_INDEX_FILE,state:LOCAL_REGION_MERGE_STATE_FILE})
}

async function readInferredSupremeLines(catalog: CurrentRegionCatalog, scope: SupremeScope | null) {
  const now = new Date()
  if (!scope) return unavailableSupremeLines(now,null,'未取得可用的自推跨服范围。')
  if (supremeDailyMode) {
    const matches = catalog.regions.filter(region => region.id === scope.id && region.bid === scope.bid
      && region.eid === scope.eid && region.size === scope.mergeSize && region.sequenceKey)
    if (matches.length !== 1) return unavailableSupremeLines(now,scope,'自推范围无法唯一确定。')
    return supremeDailyLinesService.read({ ...scope, sequenceKey: matches[0].sequenceKey! }, now)
  }
  try {
    const topology = await supremeTierTracker.update(catalog.regions,now)
    return await supremeLinesService.read(topology,scope,now)
  } catch {
    return unavailableSupremeLines(now,scope,'暂未取得可核验的合区状态或预测。')
  }
}

async function loadCurrentRegionMemberEvidence() {
  return (await getCrossProjectionCache().read()).snapshot.members
}

async function loadPlayerServerCatalog() {
  const [stored, regions, reference] = await Promise.all([
    loadMaintainedRegions(),
    loadRoutingRegions(),
    loadMountainReference(),
  ])
  return buildPlayerServerCatalog(stored, regions, reference)
}

async function loadMountainReference() {
  const [maintained, runtime] = await Promise.all([
    readJson<ReferenceUnionIndex>(LOCAL_MOUNTAIN_CATALOG_FILE, {}),
    readJson<ReferenceUnionIndex>(LOCAL_REFERENCE_INDEX_FILE, {}),
  ])
  return selectMountainReference(maintained, runtime)
}

async function loadMountainCatalog() {
  return (await getCrossProjectionCache().read()).snapshot.mountains
}

async function loadManualRatingProjectionContext() {
  const [regions, reference] = await Promise.all([
    loadRoutingRegions(),
    loadMountainReference(),
  ])
  const catalog = buildMountainCatalog(regions, reference)
  const mountains: MountainCatalogRow[] = catalog.names.flatMap((name, index) => (
    name.trim() ? [{ sid: index + 1, name }] : []
  ))
  const physicalServers = buildPhysicalServerIndex(reference)
  return { regions, reference, catalog, mountains, physicalServers }
}

async function sanitizeStoredCrossAccounts(accounts: StoredCrossAccount[]): Promise<ReturnType<typeof sanitizeCrossAccount>[]> {
  const { regions, mountains, physicalServers } = await loadManualRatingProjectionContext()
  const resolveHomeMountain = createAccountHomeMountainResolver(regions as unknown as SourceRegion[], mountains, physicalServers)
  return Promise.all(accounts.map(async (account) => {
    const safe = sanitizeCrossAccount(account, resolveHomeMountain(account))
    const rawPath = cleanText(account.loginMaterialPath)
    if (!rawPath) return safe
    const materialPath = path.isAbsolute(rawPath) ? rawPath : path.resolve(path.dirname(LOCAL_ACCOUNTS_FILE), rawPath)
    try {
      // Metadata only: listing accounts never logs in or reads authentication contents.
      const stat = await fs.stat(materialPath)
      return { ...safe, loginMaterialFileExists: stat.isFile() && stat.size <= 4 * 1024 * 1024 }
    } catch {
      return { ...safe, loginMaterialFileExists: false }
    }
  }))
}

async function hasUsableManualRatingLoginMaterial(account: StoredCrossAccount): Promise<boolean> {
  const rawPath = cleanText(account.loginMaterialPath)
  if (account.tokenStatus !== 'valid' || !rawPath) return false
  const materialPath = path.isAbsolute(rawPath)
    ? rawPath
    : path.resolve(path.dirname(LOCAL_ACCOUNTS_FILE), rawPath)
  try {
    const stat = await fs.stat(materialPath)
    if (!stat.isFile() || stat.size > 4 * 1024 * 1024) return false
    const rawDocument = await fs.readFile(materialPath, 'utf8')
    const document = JSON.parse(rawDocument.replace(/^\uFEFF/u, '')) as Record<string, unknown>
    if (!document || typeof document !== 'object' || !Array.isArray(document.results)) return false
    return document.results.some((entry) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false
      const parsed = (entry as Record<string, unknown>).parsed
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false
      const row = parsed as Record<string, unknown>
      const playerId = cleanNumber(row.playerId)
      return row.ret === 0
        && playerId != null
        && Number.isSafeInteger(playerId)
        && playerId > 0
        && Boolean(cleanText(row.token))
        && Boolean(cleanText(row.wsAddress))
    })
  } catch {
    return false
  }
}

async function loadManualRatingBackfillPlanningContext(singleAccountId?: string) {
  // A single account is already reserved by the caller. Other accounts' saves
  // must not hold up this read of the atomically replaced roster.
  if (!singleAccountId) await pendingScopeWrites.settled()
  const [{ regions, reference, catalog, mountains, physicalServers }, alliances, storedAccounts] = await Promise.all([
    loadManualRatingProjectionContext(),
    loadRegistrationAlliances(true),
    loadStoredAccounts(),
  ])
  const canonicalCatalog: ManualRatingCatalogTargetRow[] = alliances.flatMap((alliance) => {
    const unionId = normalizeRegistrationUnionId(alliance.unionId)
    if (!unionId) return []
    const knownRegion = regions.find((region) => region.id === alliance.regionId) || null
    const resolved = resolveRegistrationTarget(regions, unionId, knownRegion, physicalServers)
    return resolved ? [{
      unionId,
      regionId: alliance.regionId,
      serverId: resolved.serverId,
      unionName: alliance.allianceName,
    }] : []
  })
  const exclusions = [...siteAuth.excludedAllianceIds()].sort()
  const excludedIds = new Set(exclusions)
  const targets = buildManualRatingTargets({
    catalog: canonicalCatalog.filter((row) => !excludedIds.has(row.unionId)),
    regions: regions as unknown as SourceRegion[],
    mountains,
    physicalServers,
  })
  const safeRows = await sanitizeStoredCrossAccounts(storedAccounts)
  const safeAccounts = await Promise.all(safeRows.map(async (account, index) => ({
    id: account.id,
    label: account.label,
    ratingAccount: account.ratingAccount === true,
    tokenStatus: account.tokenStatus || 'pending',
    hasLoginMaterial: await hasUsableManualRatingLoginMaterial(storedAccounts[index]),
    loginHealth: manualRatingLoginHealth(storedAccounts[index]),
    manualRatingScope: account.manualRatingScope,
    homeMountainSid: account.homeMountainSid,
    homeMountainName: account.homeMountainName,
    regionId: account.regionId,
    serverId: storedAccounts[index].serverId ?? null,
    serverStart: account.serverStart,
    serverEnd: account.serverEnd,
    serverRange: account.serverRange,
    updatedAt: account.updatedAt,
  })))
  return {
    catalog,
    reference,
    regions,
    mountains,
    canonicalCatalog,
    targets,
    safeAccounts,
    exclusions,
  }
}

/** Current-month cumulative game ratings, projected onto actual current ranges. */
async function loadAdminRatingManagement(range?: { minSid: number; maxSid: number }) {
  const [context, projection] = await Promise.all([
    loadManualRatingBackfillPlanningContext(),
    getCrossProjectionCache().read(),
  ])
  const ratingMonth = currentManualRatingMonth()
  const catalog = projection.snapshot.catalog
  const resolveGuild = createCurrentRegionGuildResolver(catalog)
  const regionKey = (region: CurrentRegionDefinition) => `${region.id}:${region.bid ?? '?'}-${region.eid ?? '?'}`
  const names = projection.snapshot.mountains.names
  const regions = catalog.regions.map((region) => ({
    key: regionKey(region),
    regionId: region.id,
    name: region.displayName || region.name,
    minSid: region.minSid,
    maxSid: region.maxSid,
    startMountainName: region.minSid != null ? names[region.minSid - 1] || null : null,
    endMountainName: region.maxSid != null ? names[region.maxSid - 1] || null : null,
    serverStart: region.bid,
    serverEnd: region.eid,
    size: region.size,
    sortOrder: region.sortOrder,
  }))
  const targets: AdminRatingManagementTargetInput[] = context.targets.filter((target) =>
    !range || (target.targetSid >= range.minSid && target.targetSid <= range.maxSid)).map((target) => {
    const current = resolveGuild(target.targetRegionId, target.targetUnionId, target.targetServerId)
    return {
      unionId: target.targetUnionId,
      name: target.unionName,
      regionKey: current ? regionKey(current) : 'unmapped',
      sourceRegionIds: [...new Set([
        target.targetRegionId,
        ...(current ? [current.id, ...current.sourceRegionIds] : []),
      ])],
      homeSid: target.targetSid,
      homeServerId: current ? target.targetServerId : null,
    }
  })
  const coverage = await queryAdminRatingManagementCoverage({
    pythonCommand: PYTHON_COMMAND,
    scriptPath: path.join(LOCAL_SCRIPTS_ROOT, 'query_rating_management.py'),
    dbPath: LOCAL_HISTORY_DB,
    ratingMonth,
    targets,
    evidenceRoot: LOCAL_OUTPUTS_ROOT,
  })
  return buildAdminRatingManagement({
    ratingMonth,
    generatedAt: new Date().toISOString(),
    ...coverage,
    regions,
    targets,
    accounts: context.safeAccounts,
  })
}

interface RegistrationUnionSource {
  union_id?: string | number
  server_id?: string | number
  alliance_id?: string | number
  alliance_name?: string
  total_power?: string | number
  region_id?: string | number
  region_label?: string
  member_count?: string | number
  captured_at?: string
  region_kind?: 'physical-server'
}

interface RegistrationDiscoveryJob {
  id: string
  unionId: string
  status: 'queued' | 'running' | 'success' | 'failed'
  phase: 'queued' | 'catalog' | 'alliance' | 'members' | 'complete' | 'failed'
  message: string
  createdAt: string
  finishedAt: string | null
  result?: {
    regionId: number
    regionName: string
    unionId: string
    allianceName: string
  }
  adminError?: string
}

interface FullUnionResultRow {
  union_id?: string | number
  server_id?: string | number
  alliance_name?: string
  source_alliance_name?: string
  source_alliance_id?: string | number
  source_total_power?: string | number
  source_region_id?: string | number
  source_region_label?: string
  region_id?: string | number
  region_label?: string
  total_power_raw?: string | number
  total_power?: string | number
  member_count?: string | number
  status?: string
}

interface RegistrationAlliance extends SiteAllianceIdentity {
  totalPower: string
  memberCount: number
}

async function loadRegistrationAlliances(includeExcluded = false): Promise<RegistrationAlliance[]> {
  const [referenceVersion, discoveredVersion, fullVersion, regionsVersion, catalogVersion, projection] = await Promise.all([
    fileVersion(LOCAL_REFERENCE_INDEX_FILE),
    fileVersion(LOCAL_REGISTRATION_DISCOVERIES_FILE),
    fileVersion(LOCAL_FULL_UNION_FILE),
    fileVersion(LOCAL_REGIONS_FILE),
    fileVersion(LOCAL_MOUNTAIN_CATALOG_FILE),
    getCrossProjectionCache().read().then((result) => result.snapshot.builtAt).catch(() => 'missing'),
  ])
  const excluded = includeExcluded ? '*' : [...siteAuth.excludedAllianceIds()].sort().join(',')
  const version = [referenceVersion, discoveredVersion, fullVersion, regionsVersion, catalogVersion, projection, excluded].join('|')
  return registrationAllianceSnapshots[includeExcluded ? 1 : 0].get(
    version,
    () => loadRegistrationAlliancesUncached(includeExcluded),
  )
}

async function loadRegistrationAlliancesUncached(includeExcluded: boolean): Promise<RegistrationAlliance[]> {
  const [reference, discovered, full, regions, currentCatalog, mountains] = await Promise.all([
    readJson<{ unions?: RegistrationUnionSource[] }>(LOCAL_REFERENCE_INDEX_FILE, {}),
    readJson<{ unions?: RegistrationUnionSource[] }>(LOCAL_REGISTRATION_DISCOVERIES_FILE, {}),
    readJson<{ results?: FullUnionResultRow[] }>(LOCAL_FULL_UNION_FILE, {}),
    loadRoutingRegions(),
    loadCurrentRegionCatalog(),
    loadMountainReference(),
  ])
  const physicalServers = buildPhysicalServerIndex(mountains)
  const orderByRegion = new Map([...currentCatalog.currentBySourceId].map(([sourceRegionId, region]) => [
    sourceRegionId,
    region.sortOrder,
  ]))
  const currentNames = currentRegionNameBySource(currentCatalog)
  const latestByUnion = new Map(
    (full.results || [])
      .filter((row) => row.status === 'success')
      .map((row) => [cleanText(row.union_id), row]),
  )
  const sourceByUnionId = new Map(
    mergeRegistrationUnionSources(
      reference.unions || [],
      discovered.unions || [],
      full.results || [],
    ).map((row) => [cleanText(row.union_id), row] as const)
      .filter(([unionId]) => Boolean(unionId)),
  )
  const excludedUnionIds = includeExcluded ? new Set<string>() : siteAuth.excludedAllianceIds()
  const resolveCurrentGuild = createCurrentRegionGuildResolver(currentCatalog)
  const sortOrderByUnionId = new Map<string, number>()
  const rows = [...sourceByUnionId.values()].flatMap((row) => {
    const unionId = cleanText(row.union_id)
    const sourceRegionId = cleanNumber(row.region_id)
    const knownRegion = sourceRegionId == null
      ? null
      : regions.find((region) => region.id === sourceRegionId) || null
    const resolvedTarget = resolveRegistrationTarget(regions, unionId, knownRegion, physicalServers)
    const regionId = resolvedTarget?.region.id ?? sourceRegionId
    if (!unionId || regionId == null || excludedUnionIds.has(unionId)) return []
    const currentRegion = resolveCurrentGuild(regionId, unionId)
    sortOrderByUnionId.set(unionId, currentRegion?.sortOrder ?? orderByRegion.get(regionId) ?? regionId)
    const latest = latestByUnion.get(unionId)
    return [{
      allianceId: cleanNumber(row.alliance_id) ?? 0,
      allianceName: selectResolvedRegistrationAllianceName(unionId, [
        // The directory supplies stable identity; successful collection supplies current names.
        latest?.alliance_name,
        row.alliance_name,
        latest?.source_alliance_name,
      ]) || cleanText(row.alliance_name),
      regionId,
      regionName: currentRegion?.displayName || currentNames.get(regionId)
        || resolvedTarget?.region.display_name
        || resolvedTarget?.region.name
        || cleanText(row.region_label),
      unionId,
      totalPower: cleanText(latest?.total_power_raw ?? latest?.total_power ?? row.total_power) || '0',
      memberCount: cleanNumber(latest?.member_count ?? row.member_count) ?? 0,
    }]
  })
  return rows.sort((a, b) => (
    sortOrderByUnionId.get(a.unionId)! - sortOrderByUnionId.get(b.unionId)!
    || a.allianceName.localeCompare(b.allianceName, 'zh-CN')
  ))
}

async function loadRegistrationRegions(query = '') {
  const [catalog, alliances] = await Promise.all([loadCurrentRegionCatalog(), loadRegistrationAlliances()])
  const normalized = query.toLocaleLowerCase()
  return buildCurrentRegistrationRegions(catalog, alliances)
    .filter((region) => {
      if (!normalized) return true
      const current = catalog.regions.find((entry) => entry.id === region.id)
      return `${region.id} ${current?.sourceRegionIds.join(' ') || ''} ${region.name}`
        .toLocaleLowerCase()
        .includes(normalized)
    })
}

async function findRegistrationAlliance(regionId: number, unionId: string) {
  const [alliances, catalog] = await Promise.all([loadRegistrationAlliances(), loadCurrentRegionCatalog()])
  return alliances.find((row) => row.unionId === unionId && (
    row.regionId === regionId || currentRegionForGuild(catalog, row.regionId, unionId)?.id === regionId
  )) || null
}

function buildAllianceTagCatalog(tags: Iterable<{ tagName: string; tagColor: string }>) {
  const catalog = new Map<string, { name: string; color: string; count: number }>()
  for (const tag of tags) {
    const key = `${tag.tagName.toLocaleLowerCase()}\u001f${tag.tagColor.toLocaleLowerCase()}`
    const current = catalog.get(key)
    catalog.set(key, {
      name: tag.tagName,
      color: tag.tagColor,
      count: (current?.count || 0) + 1,
    })
  }
  return [...catalog.values()].sort((left, right) => left.name.localeCompare(right.name, 'zh-CN'))
}

async function loadStoredAccounts() {
  return readJson<StoredCrossAccount[]>(LOCAL_ACCOUNTS_FILE, [])
}

function cleanText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function cleanNumber(value: unknown): number | null {
  if (value == null || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function makeStoredAccount(input: Record<string, unknown>): StoredCrossAccount {
  const now = new Date().toISOString()
  const label = cleanText(input.label)
  const crossServerName = cleanText(input.crossServerName)
  if (!label && !crossServerName) {
    throw new Error('账号备注或跨服名至少填一个')
  }
  return {
    id: randomUUID(),
    label: label || crossServerName,
    crossServerName: crossServerName || undefined,
    regionId: cleanNumber(input.regionId),
    serverId: cleanNumber(input.serverId),
    playerId: cleanNumber(input.playerId),
    serverRange: cleanText(input.serverRange) || undefined,
    serverStart: cleanNumber(input.serverStart),
    serverEnd: cleanNumber(input.serverEnd),
    topN: cleanTopN(input.topN),
    loginMaterialPath: cleanText(input.loginMaterialPath) || undefined,
    token: cleanText(input.token) || undefined,
    tokenStatus: cleanText(input.token) ? 'pending' : 'pending',
    lastVerifiedAt: null,
    lastCollectedAt: null,
    lastError: null,
    note: cleanText(input.note) || undefined,
    createdAt: now,
    updatedAt: now,
  }
}

const PRIVATE_ACCOUNT_HEADER = [
  'account_id',
  'region_id',
  'cross_server_name',
  'server_range',
  'account',
  'password',
  'device_profile_id',
  'top_n',
  'login_material_path',
  'player_id',
  'token_status',
  'last_verified_at',
  'note',
]

function csvEscape(value: unknown): string {
  const text = value == null ? '' : String(value)
  if (!/[",\r\n]/.test(text)) return text
  return `"${text.replace(/"/g, '""')}"`
}

function parseCsvLine(line: string): string[] {
  const cells: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i]
    if (char === '"') {
      if (quoted && line[i + 1] === '"') {
        cell += '"'
        i += 1
      } else {
        quoted = !quoted
      }
    } else if (char === ',' && !quoted) {
      cells.push(cell)
      cell = ''
    } else {
      cell += char
    }
  }
  cells.push(cell)
  return cells
}

function runPrivateWorkbookSync(direction: 'to-csv' | 'to-xlsx'): Promise<void> {
  const syncFlag = direction === 'to-csv' ? '--sync-to-csv' : '--sync-to-xlsx'
  return new Promise((resolve, reject) => {
    const child = spawn(PYTHON_COMMAND, [LOCAL_PRIVATE_WORKBOOK_SCRIPT, '--csv', LOCAL_PRIVATE_ACCOUNTS_FILE, '--workbook', LOCAL_PRIVATE_WORKBOOK_FILE, syncFlag], {
      cwd: path.dirname(LOCAL_SCRIPTS_ROOT),
      detached: false,
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
      env: {
        ...accountStorage.environment(),
        XDDQ_PRIVATE_WORKBOOK_FILE: LOCAL_PRIVATE_WORKBOOK_FILE,
      },
    })
    let stderr = ''
    child.stderr?.on('data', (chunk) => { stderr += String(chunk) })
    child.once('error', (error) => reject(new Error(`无法启动私密 XLSX 同步：${error.message}`)))
    child.once('close', (code) => {
      if (code === 0) resolve()
      else reject(new Error(`私密 XLSX 同步失败${stderr ? `：${stderr.trim()}` : ''}`))
    })
  })
}

function syncPrivateWorkbook(direction: 'to-csv' | 'to-xlsx'): Promise<void> {
  return accountStorage.run(() => runPrivateWorkbookSync(direction))
}

async function readPrivateAccountRows(): Promise<Record<string, string>[]> {
  await syncPrivateWorkbook('to-csv')
  return readPrivateAccountCsvRows()
}

async function readPrivateAccountCsvRows(): Promise<Record<string, string>[]> {
  try {
    const text = decodeLocalCsvBuffer(await fs.readFile(LOCAL_PRIVATE_ACCOUNTS_FILE))
    const lines = text.split(/\r?\n/).filter((line) => line.trim())
    if (!lines.length) return []
    const header = parseCsvLine(lines[0])
    return lines.slice(1).map((line) => {
      const cells = parseCsvLine(line)
      const row: Record<string, string> = {}
      header.forEach((key, index) => {
        row[key] = cells[index] || ''
      })
      return row
    })
  } catch {
    return []
  }
}

async function guildOverviewSharedPoolVersion() {
  return (await Promise.all([LOCAL_ACCOUNTS_FILE, LOCAL_PRIVATE_ACCOUNTS_FILE, LOCAL_PRIVATE_WORKBOOK_FILE].map(fileVersion))).join('|')
}

async function loadGuildOverviewSharedPool() {
  const version = await guildOverviewSharedPoolVersion()
  if (overviewSharedPoolCache?.version === version) return overviewSharedPoolCache
  if (overviewSharedPoolRead) return overviewSharedPoolRead
  overviewSharedPoolRead = (async () => {
    // Keep the existing XLSX -> CSV synchronization, but do not spawn it on
    // every 1.5-second overview poll when all three pool files are unchanged.
    await syncPrivateWorkbook('to-csv')
    for (let attempt = 0; attempt < 2; attempt++) {
      const before = await guildOverviewSharedPoolVersion()
      const [accounts, credentials] = await Promise.all([loadStoredAccounts(), readPrivateAccountCsvRows()])
      const after = await guildOverviewSharedPoolVersion()
      if (before === after) {
        overviewSharedPoolCache = { version: after, accounts, credentials }
        return overviewSharedPoolCache
      }
    }
    throw new GuildOverviewError(503, 'storage_failure', '账号池正在更新，请稍后重试')
  })()
  try { return await overviewSharedPoolRead } finally { overviewSharedPoolRead = null }
}

async function resolveSharedGuildOverviewAccount(target: GuildOverviewAccountTarget, reference: GuildOverviewAccountReference | null) {
  const pool = await loadGuildOverviewSharedPool()
  let accounts = pool.accounts
  if (!reference) {
    // A regional rating account need not be a member of this guild. Only
    // auto-reuse it when the current local member snapshot proves an exact ID.
    const guild = await loadOwnedCrossGuild(target.regionId, target.unionId).catch(() => null)
    const memberIds = new Set(guild?.members.map(member => String(member.id)) || [])
    accounts = accounts.filter(account => account.playerId != null && memberIds.has(String(account.playerId)))
  }
  return resolveGuildOverviewPoolAccount(target, reference, accounts, pool.credentials)
}

async function saveSharedGuildOverviewAccount(target: GuildOverviewAccountTarget, input: GuildOverviewAccountInput) {
  // Same persistence path and rating marker as the existing guild rating form;
  // no separate activity credentials or game login material are written.
  const region = (await loadRoutingRegions()).find(row => row.id === target.regionId)
  if (!region) throw new GuildOverviewError(404, 'guild_not_found', '未找到对应跨服')
  const serverStart = cleanInteger(region.bid)
  const serverEnd = cleanInteger(region.eid)
  const serverId = Number(input.serverId)
  if (serverStart == null || serverEnd == null || serverId < serverStart || serverId > serverEnd) {
    throw new GuildOverviewError(400, 'invalid_account', '账号游戏服号不属于该跨服，请核对完整服号')
  }
  const result = await saveCrossRegionCredential({
    regionId: target.regionId,
    crossServerName: region.display_name || region.name || `跨服 ${target.regionId}`,
    serverRange: serverStart != null && serverEnd != null ? `${serverStart}-${serverEnd}` : '',
    serverStart, serverEnd, serverId, account: input.username, password: input.password,
    ratingAccount: true, playerSubmitted: true,
  })
  overviewSharedPoolCache = null
  return {
    accountId: result.account.id,
    ...(result.account.serverId != null ? { serverId: String(result.account.serverId) } : {}),
  }
}

async function sortPrivateAccountRows(rows: Record<string, string>[]): Promise<Record<string, string>[]> {
  const regions = await loadRoutingRegions()
  const orderByRegion = new Map(regions.map((region) => [
    Number(region.id),
    Number(region.sort_order ?? region.id),
  ]))
  return sortByCrossRegionId(
    rows,
    (row) => row.region_id,
    (row) => orderByRegion.get(Number(row.region_id)),
    (row) => row.server_range,
  )
}

async function writePrivateAccountRows(rows: Record<string, string>[]) {
  await fs.mkdir(path.dirname(LOCAL_PRIVATE_ACCOUNTS_FILE), { recursive: true })
  const sortedRows = await sortPrivateAccountRows(rows)
  const lines = [
    PRIVATE_ACCOUNT_HEADER.join(','),
    ...sortedRows.map((row) => PRIVATE_ACCOUNT_HEADER.map((key) => csvEscape(row[key] || '')).join(',')),
  ]
  const temporary = `${LOCAL_PRIVATE_ACCOUNTS_FILE}.${randomUUID()}.tmp`
  try {
    await fs.writeFile(temporary, `\uFEFF${lines.join('\n')}\n`, 'utf8')
    await fs.rename(temporary, LOCAL_PRIVATE_ACCOUNTS_FILE)
  } finally {
    await fs.unlink(temporary).catch(() => undefined)
  }
  await syncPrivateWorkbook('to-xlsx')
}

function privateAccountPayloadRow(row: Record<string, string>, runtimeAccount?: StoredCrossAccount) {
  return {
    accountId: cleanText(row.account_id) || cleanText(runtimeAccount?.id),
    regionId: cleanNumber(row.region_id) || 0,
    crossServerName: cleanText(row.cross_server_name),
    serverRange: cleanText(row.server_range),
    account: cleanText(row.account),
    password: row.password || '',
    deviceProfileId: cleanText(row.device_profile_id),
    topN: cleanTopN(row.top_n || runtimeAccount?.topN),
    loginMaterialPath: cleanText(row.login_material_path) || cleanText(runtimeAccount?.loginMaterialPath),
    playerId: cleanText(row.player_id) || (runtimeAccount?.playerId ? String(runtimeAccount.playerId) : ''),
    tokenStatus: cleanText(runtimeAccount?.tokenStatus) || cleanText(row.token_status),
    lastVerifiedAt: cleanText(runtimeAccount?.lastVerifiedAt) || cleanText(row.last_verified_at),
    note: cleanText(row.note) || cleanText(runtimeAccount?.note),
  }
}

async function readJiuyouSchedule(): Promise<JiuyouScheduleConfig> {
  return normalizeJiuyouSchedule(await readJson(LOCAL_JIUYOU_SCHEDULE_FILE, DEFAULT_JIUYOU_SCHEDULE))
}

async function jiuyouScheduleView(accountQuery = '') {
  const [config, privateRows, runtimeAccounts, mountainContext] = await Promise.all([
    readJiuyouSchedule(),
    readPrivateAccountRows(),
    loadStoredAccounts(),
    loadManualRatingProjectionContext(),
  ])
  const { regions, mountains, physicalServers } = mountainContext
  const accountOptions = buildJiuyouAccountOptions(
    privateRows,
    runtimeAccounts,
    regions,
    [],
  )
  const period = currentJiuyouPeriod()
  const state = await readJson<Record<string, unknown>>(
    path.join(LOCAL_JIUYOU_POOL_STATE_ROOT, `${period.eventMonth}.json`),
    { accounts: {} },
  )
  const accountState = state.accounts && typeof state.accounts === 'object'
    ? state.accounts as Record<string, Record<string, unknown>>
    : {}
  const regionById = new Map(regions.map((region) => [Number(region.id), region]))
  const accountRowsById = new Map(privateRows.map((row) => [String(row.account_id || '').trim(), row]))
  const runtimeById = new Map(runtimeAccounts.map((account) => [account.id, account]))
  const resolveHomeMountain = createAccountHomeMountainResolver(regions as unknown as SourceRegion[], mountains, physicalServers)
  const query = accountQuery.trim()
  const matchingAccountIds = new Set(privateRows
    .filter((row) => {
      const accountId = String(row.account_id || '').trim()
      const region = regionById.get(Number(row.region_id))
      const home = resolveHomeMountain(runtimeById.get(accountId) || { serverId: null })
      return matchesJiuyouAccountQuery({
        accountId,
        account: row.account,
        mountainName: home?.name || region?.name || region?.display_name,
        crossServerName: row.cross_server_name || region?.name || region?.display_name,
        serverRange: row.server_range,
      }, query)
    })
    .map((row) => String(row.account_id || '').trim())
    .filter(Boolean))
  const scopes = new Set<string>()
  for (const saved of Object.values(accountState)) {
    if (saved?.status === 'success' && (saved.half === 'upper' || saved.half === 'lower' || saved.half === 'final') && Number.isInteger(saved.zone)) {
      scopes.add(`${saved.zone}:${saved.half}`)
    }
  }
  const visibleAccountOptions = accountOptions.filter((option) => !query || matchingAccountIds.has(option.accountId))
  const safeRuntimeAccounts = new Map((await sanitizeStoredCrossAccounts(runtimeAccounts)).map(account => [account.id, account]))
  const accounts = visibleAccountOptions.map((option) => {
    const accountId = option.accountId
    const privateRow = accountRowsById.get(accountId)
    const saved = accountState[accountId] || {}
    const region = regionById.get(Number(privateRow?.region_id))
    const home = resolveHomeMountain(runtimeById.get(accountId) || { serverId: null })
    const mountainName = cleanText(home?.name || region?.name || region?.display_name) || null
    const safeRuntime = safeRuntimeAccounts.get(accountId)
    return {
      ...option,
      mountainName,
      mountainSid: home?.sid || null,
      serverRange: safeRuntime?.serverRange || null,
      serverId: safeRuntime?.serverId || null,
      // Do not add the character ID to the schedule response. Same-server role changes invalidate old UI results.
      roleRevision: safeRuntime?.playerId
        ? createHash('sha256').update(JSON.stringify([accountId, safeRuntime.playerId])).digest('hex') : undefined,
      hasLoginMaterial: safeRuntime?.hasLoginMaterial === true,
      loginMaterialFileExists: safeRuntime?.loginMaterialFileExists,
      loginMaterialCapturedAt: safeRuntime?.loginMaterialCapturedAt || null,
      lastVerifiedAt: safeRuntime?.lastVerifiedAt || null,
      loginDiagnostics: safeRuntime?.loginDiagnostics,
      scopeKey: saved.status === 'success' && (saved.half === 'upper' || saved.half === 'lower' || saved.half === 'final') && Number.isInteger(saved.zone)
        ? `${saved.zone}:${saved.half}` : null,
      status: String(saved.status || option.status || 'unverified'),
      disabled: config.disabledAccounts.includes(accountId),
      primaryScopes: Object.entries(config.primaryAccounts).filter(([, selected]) => selected === accountId).map(([scope]) => scope),
    }
  })
  const scopeKeys = config.scheduleMode === 'manual' ? listManualJiuyouScopeKeys() : [...scopes].sort()
  const latest = await readJson<{ id?: string }>(path.join(LOCAL_JIUYOU_JOBS_ROOT, 'schedule-latest.json'), {})
  const lastJob = latest.id && /^[0-9a-f-]{36}$/i.test(latest.id)
    ? await readJson<Record<string, unknown> | null>(path.join(LOCAL_JIUYOU_JOBS_ROOT, `${latest.id}.json`), null) : null
  return { config, eventMonth: period.eventMonth, scopes: scopeKeys, accounts,
    lastRun: lastJob ? sanitizeJiuyouAllGroupsJob(lastJob) : null }
}

function credentialViewPasswordMatches(password: string) {
  const stored = cleanText(process.env.WENDINGTAI_CREDENTIAL_VIEW_PASSWORD_HASH)
  const [algorithm, saltHex, hashHex] = stored.split('$')
  if (algorithm !== 'scrypt' || !saltHex || !hashHex || !password) return false
  try {
    const expected = Buffer.from(hashHex, 'hex')
    const actual = scryptSync(password, Buffer.from(saltHex, 'hex'), expected.length)
    return expected.length > 0 && expected.length === actual.length && timingSafeEqual(expected, actual)
  } catch {
    return false
  }
}

async function upsertPrivateCrossAccount(input: {
  accountId: string
  regionId: number
  crossServerName: string
  serverRange: string
  account: string
  password: string
  topN: number
}) {
  return await accountStorage.run(async () => {
    const rows = await readPrivateAccountRows()
    const old = rows.find((row) => (
      (cleanText(row.account_id) && cleanText(row.account_id) === input.accountId)
      || (
        Number(row.region_id) === input.regionId
        && cleanText(row.account) === input.account
      )
    ))
    const next = rows.filter((row) => row !== old)
    next.push({
      account_id: input.accountId,
      region_id: String(input.regionId),
      cross_server_name: input.crossServerName,
      server_range: input.serverRange,
      account: input.account,
      password: input.password,
      device_profile_id: old?.device_profile_id || '',
      top_n: String(input.topN),
      login_material_path: old?.login_material_path || '',
      player_id: old?.player_id || '',
      token_status: old?.token_status || 'pending',
      last_verified_at: old?.last_verified_at || '',
      note: old?.note || '管理员页录入；等待登录采集',
  })
  next.sort((a, b) => (
    Number(a.region_id) - Number(b.region_id)
    || cleanText(a.account).localeCompare(cleanText(b.account))
  ))
  await writePrivateAccountRows(next)
  })
}

async function upsertRuntimeCrossAccount(input: {
  accountId?: string
  groupName?: string
  accountText?: string
  regionId: number
  crossServerName: string
  serverRange: string
  serverStart: number | null
  serverEnd: number | null
  serverId?: number | null
  topN?: number | null
  ratingAccount?: boolean
  playerSubmitted?: boolean
}): Promise<{ account: StoredCrossAccount; rows: StoredCrossAccount[] }> {
  return await accountStorage.run(async () => {
    const now = new Date().toISOString()
    const accounts = await loadStoredAccounts()
    const existing = input.accountId
      ? accounts.find((account) => account.id === input.accountId)
      : undefined
    const safeAccount = cleanText(input.accountText).replace(/[^0-9A-Za-z_-]+/g, '').slice(0, 18)
    const id = existing?.id || input.accountId || `cross-${input.regionId}-${safeAccount || randomUUID().slice(0, 8)}-${randomUUID().slice(0, 8)}`
    const isRatingAccount = input.ratingAccount === true || existing?.ratingAccount === true
    const ratingReviewStatus = isRatingAccount ? undefined : existing?.ratingReviewStatus
    const retainedServerId = cleanInteger(existing?.serverId)
    const requestedServerId = cleanInteger(input.serverId)
    const isUsableServerId = (value: number | null) => value != null
      && value >= 100_000
      && value <= 9_999_999
      && input.serverStart != null
      && input.serverEnd != null
      && value >= input.serverStart
      && value <= input.serverEnd
    const serverId = isUsableServerId(retainedServerId)
      ? retainedServerId
      : isUsableServerId(requestedServerId)
        ? requestedServerId
        : null
    const account: StoredCrossAccount = {
      ...(existing || {}),
      id,
      ...(input.groupName ? { groupName: input.groupName } : {}),
      label: existing?.label || `${input.regionId} ${input.crossServerName}${input.accountText ? ` ${input.accountText}` : ''}`,
      crossServerName: input.crossServerName,
      regionId: input.regionId,
      serverId,
      playerId: existing?.playerId ?? null,
      serverRange: input.serverRange,
      serverStart: input.serverStart,
      serverEnd: input.serverEnd,
      topN: cleanTopN(input.topN ?? existing?.topN),
      ratingAccount: isRatingAccount,
      playerSubmittedAt: input.playerSubmitted === true ? now : (existing?.playerSubmittedAt ?? null),
      ratingReviewStatus,
      loginMaterialPath: existing?.loginMaterialPath,
      tokenStatus: existing?.tokenStatus || 'pending',
      lastVerifiedAt: existing?.lastVerifiedAt ?? null,
      lastCollectedAt: existing?.lastCollectedAt ?? null,
      lastError: existing?.lastError ?? null,
      note: isRatingAccount ? '已加入跨服采集账号池；等待有效登录材料' : (existing?.note || '管理员页录入；等待处理'),
      createdAt: existing?.createdAt || now,
      updatedAt: now,
    }
    if (existing?.token) account.token = existing.token
    const remaining = accounts
      .filter((row) => row.id !== account.id)
      .map((row) => (
        input.ratingAccount === true && row.regionId === input.regionId
          ? { ...row, ratingAccount: false, ratingReviewStatus: undefined }
          : row
      ))
    const rows = [account, ...remaining]
      .sort((a, b) => Number(a.regionId || 0) - Number(b.regionId || 0))
    await writeJson(LOCAL_ACCOUNTS_FILE, rows)
    return { account, rows }
  })
}

function cleanInteger(value: unknown): number | null {
  const n = cleanNumber(value)
  return n == null ? null : Math.trunc(n)
}

function cleanTopN(value: unknown): number {
  const n = cleanInteger(value)
  if (n == null) return 3
  return Math.max(1, Math.min(20, n))
}

function cleanDays(value: unknown): number {
  const n = cleanInteger(value)
  if (n == null) return 30
  return Math.max(0, Math.min(3650, n))
}

function runPythonJson(args: string[]): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const child = spawn(PYTHON_COMMAND, args, {
      cwd: path.dirname(LOCAL_SCRIPTS_ROOT),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      env: {
        ...process.env,
        PYTHONIOENCODING: 'utf-8',
      },
    })
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    child.stdout?.on('data', (chunk) => stdout.push(Buffer.from(chunk)))
    child.stderr?.on('data', (chunk) => stderr.push(Buffer.from(chunk)))
    child.once('error', reject)
    child.once('close', (code) => {
      const out = Buffer.concat(stdout).toString('utf8').trim()
      const err = Buffer.concat(stderr).toString('utf8').trim()
      if (code !== 0) {
        reject(new Error(err || out || `python exited ${code}`))
        return
      }
      try {
        resolve(out ? JSON.parse(out) : {})
      } catch (error) {
        reject(error)
      }
    })
  })
}

function runPythonCommand(args: string[], allowedExitCodes = [0]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(PYTHON_COMMAND, args, {
      cwd: path.dirname(LOCAL_SCRIPTS_ROOT),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      env: {
        ...process.env,
        PYTHONIOENCODING: 'utf-8',
        XDDQ_PRIVATE_WORKBOOK_FILE: LOCAL_PRIVATE_WORKBOOK_FILE,
      },
    })
    let output = ''
    const append = (chunk: unknown) => {
      output = `${output}${String(chunk)}`.slice(-16_000)
    }
    child.stdout?.on('data', append)
    child.stderr?.on('data', append)
    child.once('error', reject)
    child.once('close', (code) => {
      if (allowedExitCodes.includes(code ?? -1)) resolve()
      else reject(new Error(output.trim() || `python exited ${code}`))
    })
  })
}

async function ensureRegistrationCatalogFresh(): Promise<void> {
  // The former reference-site provider is retired. Keep this call site as a
  // no-op so registration discovery can continue from the durable local index
  // and discovered-union artifacts until a replacement provider is installed.
  return
}

async function writeRegistrationDiscoveryJob(job: RegistrationDiscoveryJob) {
  await writeJson(path.join(LOCAL_REGISTRATION_DISCOVERY_ROOT, job.id, 'job.json'), job)
}

async function readRegistrationDiscoveryJob(jobId: string) {
  return readJson<RegistrationDiscoveryJob | null>(
    path.join(LOCAL_REGISTRATION_DISCOVERY_ROOT, jobId, 'job.json'),
    null,
  )
}

async function updateRegistrationDiscoveryJob(
  jobId: string,
  patch: Partial<RegistrationDiscoveryJob>,
) {
  const current = await readRegistrationDiscoveryJob(jobId)
  if (!current) throw new Error('registration discovery job missing')
  const next = { ...current, ...patch }
  await writeRegistrationDiscoveryJob(next)
  return next
}

async function saveDiscoveredRegistrationUnion(source: RegistrationUnionSource) {
  const artifact = await readJson<{ unions?: RegistrationUnionSource[] }>(
    LOCAL_REGISTRATION_DISCOVERIES_FILE,
    {},
  )
  const unionId = cleanText(source.union_id)
  const rows = [
    ...(artifact.unions || []).filter((row) => cleanText(row.union_id) !== unionId),
    source,
  ].sort((left, right) => (
    (cleanNumber(left.region_id) ?? Number.MAX_SAFE_INTEGER)
      - (cleanNumber(right.region_id) ?? Number.MAX_SAFE_INTEGER)
    || cleanText(left.union_id).localeCompare(cleanText(right.union_id))
  ))
  await writeJson(LOCAL_REGISTRATION_DISCOVERIES_FILE, {
    updatedAt: new Date().toISOString(),
    unions: rows,
  })
}

function publicRegistrationDiscoveryJob(job: RegistrationDiscoveryJob) {
  const value = { ...job }
  delete value.adminError
  return value
}

function registrationDiscoveryClientKey(req: IncomingMessage) {
  const forwarded = cleanText(req.headers['x-forwarded-for']).split(',')[0]?.trim()
  return forwarded || req.socket.remoteAddress || 'unknown'
}

function consumeRegistrationDiscoveryRate(clientKey: string, now = Date.now()) {
  const cutoff = now - 60 * 60 * 1000
  const recent = (registrationDiscoveryRate.get(clientKey) || []).filter((time) => time >= cutoff)
  if (recent.length >= 3) {
    registrationDiscoveryRate.set(clientKey, recent)
    return false
  }
  recent.push(now)
  registrationDiscoveryRate.set(clientKey, recent)
  return true
}

function submitPublicRegistrationDiscovery(unionId: unknown, req: IncomingMessage) {
  return submitRegistrationDiscovery(unionId, registrationDiscoveryClientKey(req), {
    isExcluded: (id) => siteAuth.excludedAllianceIds().has(id),
    activeJobId: (id) => activeRegistrationDiscoveries.get(id),
    isBusy: () => false,
    consumeRate: consumeRegistrationDiscoveryRate,
    start: startRegistrationDiscoveryJob,
    read: readRegistrationDiscoveryJob,
  })
}

function registrationDiscoveryPublicError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error)
  if (/union server is outside maintained mountain ranges/i.test(message)) {
    return '该妖盟的源服尚未收录到服号索引，请联系管理员更新索引'
  }
  if (/no login material candidates|no account session/i.test(message)) {
    return '当前没有可用的游戏采集会话，请稍后重试'
  }
  if (/union detail ret|unavailable|returned no members/i.test(message)) {
    return '未查询到该妖盟，可能是妖盟 ID 错误或妖盟已解散'
  }
  if (/正在执行|update.*running/i.test(message)) {
    return '系统正在执行日常更新，请稍后重新提交'
  }
  return '自动采集失败，异常已记录，请稍后重试'
}

async function runRegistrationDiscovery(jobId: string, unionId: string) {
  try {
    await updateRegistrationDiscoveryJob(jobId, {
      status: 'running',
      phase: 'catalog',
      message: '正在读取现有山头与妖盟目录…',
    })
    await ensureRegistrationCatalogFresh()
    const known = (await loadRegistrationAlliances()).find((row) => row.unionId === unionId)
    const [storedRegions, mountains] = await Promise.all([loadRoutingRegions(), loadMountainReference()])
    const knownRegion = known
      ? storedRegions.find((region) => region.id === known.regionId) || {
          id: known.regionId,
          name: known.regionName,
          display_name: known.regionName,
        }
      : null
    const resolvedTarget = resolveRegistrationTarget(storedRegions, unionId, knownRegion, buildPhysicalServerIndex(mountains))
    if (
      known
      && hasResolvedRegistrationAllianceName(known.allianceName, known.unionId)
      && siteAuth.hasCurrentAllianceMembers(known.regionId, known.unionId)
      && (!resolvedTarget || resolvedTarget.region.id === known.regionId)
    ) {
      await updateRegistrationDiscoveryJob(jobId, {
        status: 'success',
        phase: 'complete',
        message: `已找到 ${known.regionName} · ${known.allianceName}，请重新开始注册`,
        finishedAt: new Date().toISOString(),
        result: {
          regionId: known.regionId,
          regionName: known.regionName,
          unionId: known.unionId,
          allianceName: known.allianceName,
        },
      })
      return
    }

    const serverId = resolvedTarget?.serverId ?? null
    const region = resolvedTarget?.region ?? null
    if (!serverId || !region) {
      throw new Error('union server is outside maintained mountain ranges')
    }
    const regionName = region.display_name || region.name
    const jobRoot = path.join(LOCAL_REGISTRATION_DISCOVERY_ROOT, jobId)
    const indexPath = path.join(jobRoot, 'target_index.json')
    const unionOutput = path.join(jobRoot, 'union')
    const memberOutput = path.join(jobRoot, 'members')
    const source: RegistrationUnionSource = {
      union_id: unionId,
      server_id: serverId,
      alliance_id: 0,
      alliance_name: selectResolvedRegistrationAllianceName(unionId, [known?.allianceName]),
      total_power: '0',
      region_id: region.id,
      region_label: regionName,
      region_kind: region.source_kind,
      captured_at: new Date().toISOString(),
    }
    await writeJson(indexPath, {
      source: 'registration-discovery',
      capturedAt: new Date().toISOString(),
      regions: [],
      unions: [source],
    })

    await updateRegistrationDiscoveryJob(jobId, {
      phase: 'alliance',
      message: `已定位 ${regionName}，正在从游戏查询妖盟…`,
    })
    await runPythonCommand([
      LOCAL_FULL_UNION_SCRIPT,
      '--index-json', indexPath,
      '--output-dir', unionOutput,
      '--history-db', LOCAL_HISTORY_DB,
      '--pool-size', '3',
      '--validation-concurrency', '3',
      '--report-every', '1',
      '--limit', '1',
    ])
    const unionArtifact = await readJson<{ results?: FullUnionResultRow[] }>(
      path.join(unionOutput, 'full_union_data_latest.json'),
      {},
    )
    const unionResult = (unionArtifact.results || []).find(
      (row) => cleanText(row.union_id) === unionId && row.status === 'success',
    )
    if (!unionResult) throw new Error('union unavailable')
    const resolvedUnionName = selectResolvedRegistrationAllianceName(unionId, [
      (unionResult as RegistrationUnionSource).alliance_name,
      known?.allianceName,
    ])
    const allianceName = resolvedUnionName || `妖盟 #${unionId}`
    const collectedSource: RegistrationUnionSource = {
      ...source,
      alliance_name: resolvedUnionName,
      total_power: unionResult.total_power_raw ?? unionResult.total_power ?? '0',
      member_count: unionResult.member_count ?? 0,
      captured_at: new Date().toISOString(),
    }
    await writeJson(indexPath, {
      source: 'registration-discovery',
      capturedAt: new Date().toISOString(),
      regions: [],
      unions: [collectedSource],
    })

    await updateRegistrationDiscoveryJob(jobId, {
      phase: 'members',
      message: `已找到 ${allianceName}，正在采集当前成员并写入数据库…`,
    })
    await runPythonCommand([
      LOCAL_FULL_MEMBER_SCRIPT,
      '--index-json', indexPath,
      '--output-dir', memberOutput,
      '--db-path', LOCAL_HISTORY_DB,
      '--pool-size', '3',
      '--validation-concurrency', '3',
      '--attribute-window', '2',
      '--report-every-unions', '1',
      '--report-every-members', '50',
      '--limit-unions', '1',
    ], [0, 2])
    const memberSummary = await readJson<{
      unionSuccess?: number
      memberTotal?: number
    }>(path.join(memberOutput, 'full_member_summary_latest.json'), {})
    if (!memberSummary.unionSuccess || !memberSummary.memberTotal) {
      throw new Error('union detail returned no members')
    }
    const memberArtifact = await readGzipJson<{
      members?: Array<{ union_name?: string }>
    }>(path.join(memberOutput, 'full_member_data_latest.json.gz'), {})
    const finalAllianceName = selectResolvedRegistrationAllianceName(unionId, [
      resolvedUnionName,
      ...(memberArtifact.members || []).map((member) => member.union_name),
    ]) || allianceName
    const finalSource = {
      ...collectedSource,
      alliance_name: finalAllianceName,
    }

    await saveDiscoveredRegistrationUnion(finalSource)
    await updateRegistrationDiscoveryJob(jobId, {
      status: 'success',
      phase: 'complete',
      message: `已成功添加 ${regionName} · ${finalAllianceName}，请重新开始注册`,
      finishedAt: new Date().toISOString(),
      result: {
        regionId: region.id,
        regionName,
        unionId,
        allianceName: finalAllianceName,
      },
    })
  } catch (error) {
    await updateRegistrationDiscoveryJob(jobId, {
      status: 'failed',
      phase: 'failed',
      message: registrationDiscoveryPublicError(error),
      adminError: error instanceof Error ? error.message : String(error),
      finishedAt: new Date().toISOString(),
    }).catch(() => undefined)
  } finally {
    activeRegistrationDiscoveries.delete(unionId)
  }
}

async function startRegistrationDiscoveryJob(unionId: string) {
  const existing = activeRegistrationDiscoveries.get(unionId)
  if (existing) return existing

  const jobId = randomUUID()
  // Reserve before the first filesystem await so Guixu cannot race an
  // already accepted registration collection (and duplicate submissions).
  activeRegistrationDiscoveries.set(unionId, jobId)
  try {
    await writeRegistrationDiscoveryJob({
      id: jobId,
      unionId,
      status: 'queued',
      phase: 'queued',
      message: '请求已进入采集队列，请等待…',
      createdAt: new Date().toISOString(),
      finishedAt: null,
    })
    const task = registrationDiscoveryQueue.then(() => withoutManualGameLogin(() => runRegistrationDiscovery(jobId, unionId)))
    registrationDiscoveryQueue = task.catch(() => undefined)
  } catch (error) {
    activeRegistrationDiscoveries.delete(unionId)
    throw error
  }
  return jobId
}

function runPythonBinary(args: string[], input: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn(PYTHON_COMMAND, args, {
      cwd: path.dirname(LOCAL_SCRIPTS_ROOT),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: {
        ...process.env,
        PYTHONIOENCODING: 'utf-8',
      },
    })
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    child.stdout?.on('data', (chunk) => stdout.push(Buffer.from(chunk)))
    child.stderr?.on('data', (chunk) => stderr.push(Buffer.from(chunk)))
    child.once('error', reject)
    child.once('close', (code) => {
      const out = Buffer.concat(stdout)
      const err = Buffer.concat(stderr).toString('utf8').trim()
      if (code !== 0) {
        reject(new Error(err || `python exited ${code}`))
        return
      }
      if (!out.length) {
        reject(new Error('Excel 生成器未返回文件内容'))
        return
      }
      resolve(out)
    })
    child.stdin?.end(input)
  })
}

async function findExistingPrivateAccountId(regionId: number, accountText: string, createOnly = false) {
  const rows = await readPrivateAccountRows()
  const existingPrivate = rows.find((row) => (
    Number(row.region_id) === regionId
    && cleanText(row.account) === accountText
  ))
  // Check before the legacy ID fallback, under the same storage lock as insertion.
  if (createOnly && existingPrivate) {
    throw new RequestSecurityError(409, 'cross_account_exists', '该账号在这个跨服已存在，未覆盖原记录。')
  }
  const accountId = cleanText(existingPrivate?.account_id)
  if (accountId) return accountId
  if (existingPrivate) {
    const runtimeAccounts = (await loadStoredAccounts()).filter((account) => account.regionId === regionId)
    if (runtimeAccounts.length === 1) return runtimeAccounts[0].id
  }
  return ''
}

async function saveCrossRegionCredential(input: {
  accountId?: string
  createOnly?: boolean
  groupName?: string
  regionId: number
  crossServerName: string
  serverRange: string
  serverStart: number | null
  serverEnd: number | null
  serverId?: number | null
  account: string
  password: string
  topN?: number | null
  ratingAccount?: boolean
  playerSubmitted?: boolean
}) {
  return await accountStorage.run(async () => {
    const explicitId = input.createOnly ? '' : cleanText(input.accountId)
    const accountId = explicitId || await findExistingPrivateAccountId(input.regionId, input.account, input.createOnly)
    const runtime = await upsertRuntimeCrossAccount({
      accountId,
      groupName: input.groupName,
      accountText: input.account,
      regionId: input.regionId,
      crossServerName: input.crossServerName,
      serverRange: input.serverRange,
      serverStart: input.serverStart,
      serverEnd: input.serverEnd,
      serverId: input.serverId,
      topN: input.topN,
      ratingAccount: input.ratingAccount,
      playerSubmitted: input.playerSubmitted,
  })
  await upsertPrivateCrossAccount({
    accountId: runtime.account.id,
    regionId: input.regionId,
    crossServerName: input.crossServerName,
    serverRange: input.serverRange,
    account: input.account,
    password: input.password,
    topN: cleanTopN(input.topN ?? runtime.account.topN),
  })
  return runtime
  })
}

async function saveJiuyouCredential(input: {
  account: string
  password: string
}) {
  const privateRows = await readPrivateAccountRows()
  const accountMatches = privateRows.filter((row) => cleanText(row.account) === input.account)
  if (accountMatches.length > 1) {
    throw new Error('私密账号配置中存在重复账号，请先清理后重试')
  }
  const matched = accountMatches[0]
  if (!matched) {
    throw new Error('该账号尚未录入私密账号配置，请先在“妖盟与账号”中保存')
  }

  const playerIdText = cleanText(matched.player_id)
  const [regions, physicalReference] = await Promise.all([loadRoutingRegions(), loadMountainReference()])
  const inferred = resolveRegistrationEntityTarget(regions, playerIdText, buildPhysicalServerIndex(physicalReference))
  const playerServerId = inferred?.serverId ?? null
  const inferredRegion = inferred?.region ?? null
  const regionId = Number(matched.region_id) || inferredRegion?.id || 0
  if (!Number.isSafeInteger(regionId) || regionId <= 0) {
    throw new Error('私密账号配置中的账号缺少跨服归属')
  }
  const region = regions.find((item) => item.id === regionId) || inferredRegion
  const regionStart = cleanNumber(region?.bid)
  const regionEnd = cleanNumber(region?.eid)
  const serverRange = resolveJiuyouServerRange({
    playerServerId,
    configuredRange: cleanText(matched.server_range),
    regionStart,
    regionEnd,
  })
  if (!serverRange) {
    throw new Error('私密账号配置中的账号缺少可用服段或角色记录')
  }
  return saveCrossRegionCredential({
    accountId: cleanText(matched.account_id) || undefined,
    regionId,
    crossServerName: cleanText(matched.cross_server_name)
      || region?.display_name
      || region?.name
      || `跨服 ${regionId}`,
    serverRange: `${serverRange.start}-${serverRange.end}`,
    serverStart: serverRange.start,
    serverEnd: serverRange.end,
    account: input.account,
    password: input.password,
    topN: cleanTopN(matched.top_n),
  })
}

async function saveJiuyouCredentialByAccountId(accountIdInput: string) {
  const accountId = cleanText(accountIdInput)
  if (!accountId || accountId.length > 128) {
    throw new Error('九幽账号编号无效')
  }
  const privateRows = await readPrivateAccountRows()
  const matches = privateRows.filter((row) => cleanText(row.account_id) === accountId)
  if (matches.length > 1) {
    throw new Error('私密账号配置中存在重复账号，请先清理后重试')
  }
  const matched = matches[0]
  if (!matched) {
    throw new Error('该九幽账号不在可用账号库中')
  }
  const account = cleanText(matched.account)
  const password = cleanText(matched.password)
  if (!account || !password) {
    throw new Error('该九幽账号缺少可用凭据')
  }

  const playerIdText = cleanText(matched.player_id)
  const [regions, physicalReference] = await Promise.all([loadRoutingRegions(), loadMountainReference()])
  const inferred = resolveRegistrationEntityTarget(regions, playerIdText, buildPhysicalServerIndex(physicalReference))
  const playerServerId = inferred?.serverId ?? null
  const inferredRegion = inferred?.region ?? null
  const regionId = Number(matched.region_id) || inferredRegion?.id || 0
  if (!Number.isSafeInteger(regionId) || regionId <= 0) {
    throw new Error('该九幽账号缺少跨服归属')
  }
  const region = regions.find((item) => item.id === regionId) || inferredRegion
  if (!region) {
    throw new Error('该九幽账号所属跨服已不存在')
  }
  const regionStart = cleanNumber(region.bid)
  const regionEnd = cleanNumber(region.eid)
  const serverRange = resolveJiuyouServerRange({
    playerServerId,
    configuredRange: cleanText(matched.server_range),
    regionStart,
    regionEnd,
  })
  if (!serverRange) {
    throw new Error('该九幽账号缺少可用服段或角色记录')
  }
  const runtime = await upsertRuntimeCrossAccount({
    accountId,
    accountText: account,
    regionId,
    crossServerName: cleanText(matched.cross_server_name)
      || region.display_name
      || region.name
      || `跨服 ${regionId}`,
    serverRange: `${serverRange.start}-${serverRange.end}`,
    serverStart: serverRange.start,
    serverEnd: serverRange.end,
    topN: cleanTopN(matched.top_n),
  })
  return { accountId, account: runtime.account }
}

async function resolveJiuyouCaptureAccount(input: Record<string, unknown>) {
  const accountIdText = cleanText(input.accountId)
  const accountText = cleanText(input.account)
  const passwordText = cleanText(input.password)
  if (accountIdText && (accountText || passwordText)) {
    throw new Error('账号库模式不能同时提交账号密码')
  }
  if (!accountIdText && (!accountText || accountText.length > 64 || !passwordText || passwordText.length > 128)) {
    throw new Error('请选择账号库中的账号，或输入有效的账号和密码')
  }
  if (accountIdText) return (await saveJiuyouCredentialByAccountId(accountIdText)).accountId
  return (await saveJiuyouCredential({ account: accountText, password: passwordText })).account.id
}

async function jiuyouCaptureStoreVersion() {
  const [database, legacy] = await Promise.all([
    fileVersion(LOCAL_JIUYOU_DATABASE),
    fileVersion(LOCAL_JIUYOU_CAPTURES_FILE),
  ])
  return `${database}|${legacy}`
}

async function loadJiuyouCaptureStore(): Promise<JiuyouCaptureStore> {
  const version = await jiuyouCaptureStoreVersion()
  if (jiuyouCaptureStoreCache?.version === version) return jiuyouCaptureStoreCache.store
  if (jiuyouCaptureStorePending?.version === version) return jiuyouCaptureStorePending.promise
  const promise = (async () => {
    const legacyStore = normalizeJiuyouCaptureStore(await readJson(LOCAL_JIUYOU_CAPTURES_FILE, null))
    const store = loadJiuyouDatabaseStore(LOCAL_JIUYOU_DATABASE, legacyStore)
    // Only publish the cache when the files did not change while parsing.
    if (await jiuyouCaptureStoreVersion() === version) {
      jiuyouCaptureStoreCache = { version, store }
    }
    return store
  })()
  jiuyouCaptureStorePending = { version, promise }
  try {
    return await promise
  } finally {
    if (jiuyouCaptureStorePending?.promise === promise) jiuyouCaptureStorePending = null
  }
}

async function saveJiuyouCaptureStore(store: JiuyouCaptureStore) {
  saveJiuyouDatabaseStoreAtPath(LOCAL_JIUYOU_DATABASE, store)
  jiuyouCaptureStoreCache = null
  clearJiuyouPublicPageCache()
}

let jiuyouCaptureStoreMutation = Promise.resolve()

function withJiuyouCaptureStoreMutation<T>(operation: () => Promise<T>): Promise<T> {
  jiuyouCaptureStoreCache = null
  clearJiuyouPublicPageCache()
  const result = jiuyouCaptureStoreMutation.then(operation, operation)
  jiuyouCaptureStoreMutation = result.then(() => undefined, () => undefined)
  return result.finally(() => {
    jiuyouCaptureStoreCache = null
    clearJiuyouPublicPageCache()
  })
}

async function loadJiuyouLocalExportUsage(): Promise<Array<Record<string, unknown>>> {
  const entries = await fs.readdir(LOCAL_JIUYOU_JOBS_ROOT, { withFileTypes: true }).catch(() => [])
  const jobs = await Promise.all(entries
    .filter((entry) => entry.isFile() && /^[0-9a-f-]{36}\.json$/i.test(entry.name))
    .map((entry) => readJson(
      path.join(LOCAL_JIUYOU_JOBS_ROOT, entry.name),
      null as Record<string, unknown> | null,
    )))
  // Local export packages intentionally omit account ids.  Their local task
  // records are therefore the authoritative, administrator-only usage source.
  // Direct captures already retain their account id in the capture store and
  // must not be counted a second time from their job record.
  return jobs.filter((job): job is Record<string, unknown> => (
    job != null && job.type === 'jiuyou-local-export'
  ))
}

function sanitizeJiuyouCaptureJob(job: Record<string, unknown>) {
  if (job.type === 'jiuyou-all-group-capture') return sanitizeJiuyouAllGroupsJob(job)
  return sanitizeJiuyouRegularCaptureJob(job)
}

function usedJiuyouAccountIds(options: Array<{ accountId: string; captureCount: number; lastCaptureAt: string | null }>) {
  return options
    .filter((option) => option.captureCount > 0 && option.lastCaptureAt)
    .sort((left, right) => right.lastCaptureAt!.localeCompare(left.lastCaptureAt!)
      || right.captureCount - left.captureCount
      || left.accountId.localeCompare(right.accountId))
    .map((option) => option.accountId)
}

function positiveSafeInteger(value: unknown): number | null {
  const candidate = typeof value === 'number'
    ? value
    : typeof value === 'string' && value.trim() ? Number(value.trim()) : NaN
  return Number.isSafeInteger(candidate) && candidate > 0 ? candidate : null
}

function gameServerId(value: unknown): number | null {
  const candidate = positiveSafeInteger(value)
  return candidate != null && candidate >= 100_000 && candidate <= 9_999_999 ? candidate : null
}

function jiuyouAccountOrderingMetadata<T extends { accountId: string; regionId: number | null; minSid?: number | null; serverStart?: number | null }>(
  options: T[],
  runtimeAccounts: unknown[],
  regions: unknown[],
): T[] {
  const runtimeById = new Map(runtimeAccounts.map((raw) => {
    const row = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
    return [cleanText(row.id ?? row.accountId ?? row.account_id), row] as const
  }))
  const regionById = new Map(regions.map((raw) => {
    const row = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
    return [cleanNumber(row.id), row] as const
  }))
  return options.map((option) => {
    const runtime = runtimeById.get(option.accountId) || {}
    const region = option.regionId != null ? regionById.get(option.regionId) || {} : {}
    const regionMinSid = positiveSafeInteger(region.min_sid ?? region.minSid)
    const runtimeServerStart = gameServerId(runtime.serverStart ?? runtime.server_start)
    const serverRange = cleanText(runtime.serverRange ?? runtime.server_range).match(/(\d{6,7})\s*[-–]\s*(\d{6,7})/)
    const rangeServerStart = serverRange ? gameServerId(serverRange[1]) : null
    const regionServerStart = gameServerId(region.bid)
    return {
      ...option,
      minSid: option.minSid ?? regionMinSid,
      serverStart: option.serverStart ?? runtimeServerStart ?? rangeServerStart ?? regionServerStart,
    }
  })
}

function actualJiuyouCaptureScopes(capture: JiuyouCapture) {
  if (!Array.isArray(capture.groups) || capture.groups.length === 0) return []
  if (capture.half === 'final' && Number.isInteger(capture.zone) && capture.zone >= 1 && capture.zone <= 20) {
    // Final-bracket groupId ranges are not a stable zone map; the stored zone
    // already reflects the alliance consensus or an administrator's correction.
    return [{ zone: capture.zone, half: 'final' as const }]
  }
  const groupScopes = capture.groups.flatMap((group) => {
    if (!Number.isInteger(group.gameType) || group.gameType < 1 || group.gameType > 4) return []
    const location = classifyJiuyouGroupId(group.groupId, group.gameType)
    if (!location) return []
    const half = group.gameType === 3 || group.gameType === 4 ? 'final' : location.half
    return [{ zone: location.zone, half }]
  })
  return sanitizeJiuyouCapturedScopes(groupScopes)
}

async function backupJiuyouCaptureStoreForSettlement() {
  await loadJiuyouCaptureStore()
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const backupDirectory = path.join(LOCAL_JIUYOU_SETTLEMENT_BACKUPS_ROOT, `pre-jiuyou-settlement-${stamp}-${randomUUID().slice(0, 8)}`)
  await fs.mkdir(backupDirectory, { recursive: true })
  await fs.copyFile(LOCAL_JIUYOU_DATABASE, path.join(backupDirectory, 'jiuyou.sqlite3'))
}

function parseJiuyouDiscussionScope(input: Record<string, unknown>): JiuyouDiscussionScope {
  const eventMonth = cleanText(input.eventMonth)
  const weekIndex = cleanInteger(input.weekIndex)
  const zone = cleanInteger(input.zone)
  const half = cleanText(input.half)
  const groupLabel = cleanText(input.groupLabel || input.group)
  if (!/^\d{4}-\d{2}$/.test(eventMonth)
    || weekIndex == null || weekIndex < 1 || weekIndex > 4
    || zone == null || zone < 1 || zone > JIUYOU_ZONE_COUNT
    || (half !== 'upper' && half !== 'lower')
    || !groupLabel || groupLabel.length > 48) {
    throw new SiteAuthError('invalid_discussion_scope', 400, '九幽讨论分组无效')
  }
  return { eventMonth, weekIndex, zone, half, groupLabel }
}

function assertPublishedJiuyouDiscussionScope(
  store: JiuyouCaptureStore,
  scope: JiuyouDiscussionScope,
) {
  const capture = buildJiuyouPublicCapture(store.captures, {
    eventMonth: scope.eventMonth,
    weekIndex: scope.weekIndex,
    zone: scope.zone,
    half: scope.half,
    group: scope.groupLabel,
  })
  if (!capture?.groups.some((group) => group.label === scope.groupLabel)) {
    throw new SiteAuthError('jiuyou_discussion_unavailable', 404, '该分组尚未发布或不存在')
  }
}

function publishedJiuyouPredictionFactions(
  store: JiuyouCaptureStore,
  scope: JiuyouDiscussionScope,
): string[] {
  const capture = buildJiuyouPublicCapture(store.captures, {
    eventMonth: scope.eventMonth,
    weekIndex: scope.weekIndex,
    zone: scope.zone,
    half: scope.half,
    group: scope.groupLabel,
  })
  const group = capture?.groups.find((item) => item.label === scope.groupLabel)
  if (!group) throw new SiteAuthError('jiuyou_prediction_unavailable', 404, '该分组尚未发布或不存在')
  return (group.factions || []).filter((faction) => !faction.neutral).map((faction) => faction.label)
}

async function updateJiuyouCapture(
  captureId: string,
  updater: (capture: JiuyouCaptureStore['captures'][number]) => JiuyouCaptureStore['captures'][number],
) {
  return withJiuyouCaptureStoreMutation(async () => {
    const store = await loadJiuyouCaptureStore()
    const index = store.captures.findIndex((capture) => capture.id === captureId)
    if (index < 0) return null
    store.captures[index] = updater(store.captures[index])
    await saveJiuyouCaptureStore(store)
    return store.captures[index]
  })
}

async function assertJiuyouChainedNetworkAvailable() {
  const requiredEnvironment = [
    'XDDQ_ZHIZHU_SOCKS5_USERNAME',
    'XDDQ_ZHIZHU_SOCKS5_PASSWORD',
    'XDDQ_LOCAL_VPN_HTTP_PROXY_HOST',
    'XDDQ_LOCAL_VPN_HTTP_PROXY_PORT',
  ]
  if (requiredEnvironment.some((name) => !cleanText(process.env[name]))) {
    throw new Error('本机分段采集网络配置未就绪，请设置代理环境变量后重启本地服务')
  }
  try {
    await fs.access(JIUYOU_CHAINED_NETWORK_PROFILES_FILE)
  } catch {
    throw new Error('本机分段采集网络配置未就绪，请检查本地 profile 文件')
  }
}

interface JiuyouAllGroupsSettings {
  concurrency: number
  intervalSeconds: number
  exportPackages?: boolean
  blockMode?: boolean
  finalBlockMode?: boolean
}

async function startJiuyouAllGroupsJob(
  plan: Omit<ReturnType<typeof buildJiuyouAllGroupsPlan>, 'loginMode'> & { loginMode?: 'existing_json' | 'refresh_credentials' },
  settings: JiuyouAllGroupsSettings = { concurrency: 16, intervalSeconds: 0 },
) {
  const jobId = randomUUID()
  const jobFile = path.join(LOCAL_JIUYOU_JOBS_ROOT, `${jobId}.json`)
  const planFile = path.join(LOCAL_JIUYOU_JOBS_ROOT, `${jobId}.plan.json`)
  const skipped = plan.accounts.filter(row => row.status === 'skipped').length
  const initialJob = {
    id: jobId,
    type: 'jiuyou-all-group-capture',
    ...(settings.blockMode ? { blockMode: true } : {}),
    ...(settings.finalBlockMode ? { finalBlockMode: true } : {}),
    scopeMode: plan.accounts.length > 0 && plan.accounts.every(row => row.scopeKey),
    status: 'queued',
    createdAt: new Date().toISOString(),
    finishedAt: null,
    message: plan.loginMode === 'existing_json' ? '已有登录 JSON 分组任务等待启动' : '全部账号分组任务等待启动',
    progress: 0,
    concurrency: settings.concurrency,
    intervalSeconds: settings.intervalSeconds,
    activeAccountCount: 0,
    accountTotal: plan.accounts.length,
    accountCompleted: skipped,
    accountSuccess: 0,
    accountFailed: 0,
    accountSkipped: skipped,
    groupCount: 0,
    addedGroupCount: 0,
    duplicateGroupCount: 0,
    accounts: plan.accounts.map(({ index, label, status, message, scopeKey }) => ({ index, label, status, message, progress: 0, ...(scopeKey ? { scopeKey } : {}) })),
  }
  // The plan contains only configured pool IDs, login mode and public labels; no
  // credentials are passed through HTTP, argv or task result payloads.
  await writeJsonAtomic(planFile, {
    ...plan,
    ...(settings.blockMode ? { blockMode: true } : {}),
    ...(settings.finalBlockMode ? { finalBlockMode: true } : {}),
  })
  await writeJsonAtomic(jobFile, initialJob)
  if (initialJob.scopeMode) await writeJsonAtomic(path.join(LOCAL_JIUYOU_JOBS_ROOT, 'schedule-latest.json'), { id: jobId })
  const child = spawn(PYTHON_COMMAND, [
    LOCAL_JIUYOU_ALL_GROUPS_SCRIPT,
    '--plan-file', planFile,
    '--job-id', jobId,
    '--concurrency', String(settings.concurrency),
    '--interval-seconds', String(settings.intervalSeconds),
  ], {
    cwd: path.dirname(LOCAL_SCRIPTS_ROOT),
    detached: false,
    stdio: 'ignore',
    windowsHide: true,
    env: { ...jiuyouCollectorEnvironment(), XDDQ_COLLECTION_LOCK_FILE: COLLECTION_LOCK_FILE,
      XDDQ_JIUYOU_EXPORT_PACKAGES: settings.exportPackages ? '1' : '0' },
  })
  activeJiuyouJobIds.add(jobId)
  activeJiuyouJobId = jobId
  let finishing = false
  const finish = async () => {
    if (finishing) return
    finishing = true
    try {
      const current = await readJson<Record<string, unknown>>(jobFile, initialJob)
      const failed = failInterruptedJiuyouAllGroupsJob(current, new Date().toISOString())
      if (failed) await writeJsonAtomic(jobFile, failed)
    } catch {
      // Keep an explicit terminal result even if the child wrote malformed data.
      await writeJsonAtomic(jobFile, failInterruptedJiuyouAllGroupsJob(initialJob, new Date().toISOString())).catch(() => undefined)
    } finally {
      activeJiuyouJobIds.delete(jobId)
      if (activeJiuyouJobId === jobId) activeJiuyouJobId = [...activeJiuyouJobIds].at(-1) ?? null
      await fs.unlink(planFile).catch(() => undefined)
    }
  }
  child.once('close', () => { void finish() })
  child.once('error', () => { void finish() })
  return jobId
}

async function startJiuyouCaptureJob(accountId: string) {
  const jobId = randomUUID()
  await writeJsonAtomic(path.join(LOCAL_JIUYOU_JOBS_ROOT, `${jobId}.json`), {
    id: jobId,
    accountId,
    type: 'jiuyou-group-capture',
    status: 'queued',
    createdAt: new Date().toISOString(),
    finishedAt: null,
    message: '九幽分组采集任务等待启动',
    progress: 0,
  })
  const child = spawn(PYTHON_COMMAND, [
    LOCAL_JIUYOU_CAPTURE_SCRIPT,
    '--account-id',
    accountId,
    '--job-id',
    jobId,
    '--block-collect',
  ], {
    cwd: path.dirname(LOCAL_SCRIPTS_ROOT),
    detached: false,
    stdio: 'ignore',
    windowsHide: true,
    env: jiuyouCollectorEnvironment(),
  })
  activeJiuyouJobIds.add(jobId)
  activeJiuyouJobId = jobId
  activeCollectionAccounts.set(accountId, jobId)
  const clear = () => {
    activeJiuyouJobIds.delete(jobId)
      if (activeJiuyouJobId === jobId) activeJiuyouJobId = [...activeJiuyouJobIds].at(-1) ?? null
    if (activeCollectionAccounts.get(accountId) === jobId) activeCollectionAccounts.delete(accountId)
  }
  child.once('exit', clear)
  child.once('error', async () => {
    clear()
    await writeJsonAtomic(path.join(LOCAL_JIUYOU_JOBS_ROOT, `${jobId}.json`), {
      id: jobId,
      type: 'jiuyou-group-capture',
      status: 'failed',
      createdAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      message: '无法启动九幽分组采集器',
      progress: 100,
    })
  })
  return jobId
}

async function startJiuyouLocalExportJob(accountId: string, collectionMode: 'direct' | 'vpn_chained_socks5' = 'direct') {
  const jobId = randomUUID()
  const exportPath = path.join(LOCAL_JIUYOU_EXPORTS_ROOT, `${jobId}.json`)
  await writeJsonAtomic(path.join(LOCAL_JIUYOU_JOBS_ROOT, `${jobId}.json`), {
    id: jobId,
    accountId,
    type: 'jiuyou-local-export',
    status: 'queued',
    createdAt: new Date().toISOString(),
    finishedAt: null,
    message: collectionMode === 'vpn_chained_socks5' ? '本机分段采集任务等待启动' : '本机九幽采集任务等待启动',
    progress: 0,
    collectionMode,
  })
  const args = [
    LOCAL_JIUYOU_CAPTURE_SCRIPT,
    '--account-id',
    accountId,
    '--job-id',
    jobId,
    '--export-file',
    exportPath,
  ]
  if (collectionMode === 'vpn_chained_socks5') {
    args.push(
      '--network-profiles-json',
      JIUYOU_CHAINED_NETWORK_PROFILES_FILE,
      '--network-profile-id',
      JIUYOU_CHAINED_NETWORK_PROFILE_ID,
    )
  }
  const child = spawn(PYTHON_COMMAND, args, {
    cwd: path.dirname(LOCAL_SCRIPTS_ROOT),
    detached: false,
    stdio: 'ignore',
    windowsHide: true,
    env: jiuyouCollectorEnvironment(),
  })
  activeJiuyouJobIds.add(jobId)
  activeJiuyouJobId = jobId
  activeCollectionAccounts.set(accountId, jobId)
  const clear = () => {
    activeJiuyouJobIds.delete(jobId)
      if (activeJiuyouJobId === jobId) activeJiuyouJobId = [...activeJiuyouJobIds].at(-1) ?? null
    if (activeCollectionAccounts.get(accountId) === jobId) activeCollectionAccounts.delete(accountId)
  }
  child.once('exit', clear)
  child.once('error', async () => {
    clear()
    await writeJsonAtomic(path.join(LOCAL_JIUYOU_JOBS_ROOT, `${jobId}.json`), {
      id: jobId,
      type: 'jiuyou-local-export',
      status: 'failed',
      createdAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      message: '无法启动本机九幽采集器',
      progress: 100,
    })
  })
  return jobId
}

async function startJiuyouMumuLocalExportJob() {
  const jobId = randomUUID()
  const exportPath = path.join(LOCAL_JIUYOU_EXPORTS_ROOT, `${jobId}.json`)
  const jobPath = path.join(LOCAL_JIUYOU_JOBS_ROOT, `${jobId}.json`)
  const createdAt = new Date().toISOString()
  await writeJsonAtomic(jobPath, {
    id: jobId,
    type: 'jiuyou-local-export',
    source: 'mumu-current',
    status: 'queued',
    createdAt,
    finishedAt: null,
    message: '当前 MuMu 九幽采集任务等待启动',
    progress: 0,
  })
  activeJiuyouJobIds.add(jobId)
  activeJiuyouJobId = jobId

  const clear = () => {
    activeJiuyouJobIds.delete(jobId)
      if (activeJiuyouJobId === jobId) activeJiuyouJobId = [...activeJiuyouJobIds].at(-1) ?? null
  }
  const fail = async () => {
    clear()
    await writeJsonAtomic(jobPath, {
      id: jobId,
      type: 'jiuyou-local-export',
      source: 'mumu-current',
      status: 'failed',
      createdAt,
      finishedAt: new Date().toISOString(),
      message: '当前 MuMu 九幽采集未完成，请确认 MuMu 已登录后再试',
      progress: 100,
      requiresAdminAttention: true,
    })
  }

  void (async () => {
    try {
      await writeJsonAtomic(jobPath, {
        id: jobId,
        type: 'jiuyou-local-export',
        source: 'mumu-current',
        status: 'running',
        createdAt,
        finishedAt: null,
        message: '正在读取当前 MuMu 登录态',
        progress: 5,
      })
      const result = await runPythonJson([
        LOCAL_JIUYOU_MUMU_LOGIN_CAPTURE_SCRIPT,
        '--region-id',
        '0',
      ])
      const loginMaterialPath = resolveMumuLoginMaterialPath(result, LOCAL_SECRETS_ROOT)
      await fs.access(loginMaterialPath)
      await writeJsonAtomic(jobPath, {
        id: jobId,
        type: 'jiuyou-local-export',
        source: 'mumu-current',
        status: 'running',
        createdAt,
        finishedAt: null,
        message: 'MuMu 登录态已就绪，正在读取九幽分组',
        progress: 10,
      })
      const child = spawn(PYTHON_COMMAND, [
        LOCAL_JIUYOU_CAPTURE_SCRIPT,
        '--login-json',
        loginMaterialPath,
        '--job-id',
        jobId,
        '--export-file',
        exportPath,
      ], {
        cwd: path.dirname(LOCAL_SCRIPTS_ROOT),
        detached: false,
        stdio: 'ignore',
        windowsHide: true,
        env: {
          ...process.env,
          PYTHONIOENCODING: 'utf-8',
        },
      })
      child.once('exit', clear)
      child.once('error', () => { void fail() })
    } catch {
      await fail()
    }
  })()
  return jobId
}

function parseJiuyouMatchExportRequest(input: Record<string, unknown>): JiuyouMatchExportRequest {
  const eventMonth = cleanText(input.eventMonth)
  const weekIndex = cleanInteger(input.weekIndex)
  const zone = cleanInteger(input.zone)
  const scope = cleanText(input.scope)
  if (!/^\d{4}-\d{2}$/.test(eventMonth)
    || weekIndex == null || weekIndex < 1 || weekIndex > 4
    || zone == null || zone < 1
    || (scope !== 'zone' && scope !== 'upper' && scope !== 'lower' && scope !== 'final')) {
    throw new Error('对阵表范围无效')
  }
  return { eventMonth, weekIndex, zone, scope: scope as JiuyouMatchExportScope }
}

async function buildJiuyouMatchExportFile(payload: unknown) {
  const exportId = randomUUID()
  const directory = path.join(LOCAL_JIUYOU_EXPORTS_ROOT, '.match-table-tmp')
  const inputPath = path.join(directory, `${exportId}.json`)
  const outputPath = path.join(directory, `${exportId}.xlsx`)
  try {
    await writeJsonAtomic(inputPath, payload)
    await runPythonCommand([
      LOCAL_JIUYOU_MATCH_TABLE_EXPORT_SCRIPT,
      '--input', inputPath,
      '--output', outputPath,
    ])
    return await fs.readFile(outputPath)
  } catch {
    throw new Error('对阵表生成失败，请检查分组是否完整')
  } finally {
    await fs.unlink(inputPath).catch(() => undefined)
    await fs.unlink(outputPath).catch(() => undefined)
  }
}

async function readJiuyouLocalExportPackage(jobId: string, job: Record<string, unknown>) {
  const raw = await readJiuyouExportFile(LOCAL_JIUYOU_EXPORTS_ROOT, jobId, job, LOCAL_JIUYOU_EXPORT_PACKAGE_MAX_BYTES)
  const payload = JSON.parse(raw.toString('utf8')) as unknown
  importJiuyouLocalPackage({ version: 1, captures: [] }, payload, { id: randomUUID() })
  return payload
}

function jiuyouLocalExportDownloadName(job: Record<string, unknown>) {
  const value = cleanText(job.exportFileName)
  if (/^问鼎台-九幽分组-\d{4}-\d{2}-第[1-4]周-第\d+战区(?:上半区|下半区|决赛)\.json$/.test(value)) {
    return value
  }
  return '问鼎台-九幽分组.json'
}

function sendJiuyouLocalExport(res: ServerResponse, payload: unknown, filename: string) {
  const body = Buffer.from(JSON.stringify(payload, null, 2))
  res.statusCode = 200
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Content-Length', String(body.length))
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`)
  res.setHeader('Cache-Control', 'no-store')
  res.end(body)
}

async function startJiuyouSettlementJob(captureId: string, accountId: string) {
  const jobId = randomUUID()
  await writeJsonAtomic(path.join(LOCAL_JIUYOU_JOBS_ROOT, `${jobId}.json`), {
    id: jobId,
    captureId,
    accountId,
    type: 'jiuyou-settlement',
    status: 'queued',
    createdAt: new Date().toISOString(),
    finishedAt: null,
    message: '九幽赛后结算任务等待启动',
    progress: 0,
  })
  const child = spawn(PYTHON_COMMAND, [
    LOCAL_JIUYOU_CAPTURE_SCRIPT,
    '--account-id',
    accountId,
    '--job-id',
    jobId,
    '--settlement-capture-id',
    captureId,
  ], {
    cwd: path.dirname(LOCAL_SCRIPTS_ROOT),
    detached: false,
    stdio: 'ignore',
    windowsHide: true,
    env: jiuyouCollectorEnvironment(),
  })
  activeJiuyouJobIds.add(jobId)
  activeJiuyouJobId = jobId
  activeCollectionAccounts.set(accountId, jobId)
  const clear = () => {
    activeJiuyouJobIds.delete(jobId)
      if (activeJiuyouJobId === jobId) activeJiuyouJobId = [...activeJiuyouJobIds].at(-1) ?? null
    if (activeCollectionAccounts.get(accountId) === jobId) activeCollectionAccounts.delete(accountId)
  }
  child.once('exit', clear)
  child.once('error', async () => {
    clear()
    await writeJsonAtomic(path.join(LOCAL_JIUYOU_JOBS_ROOT, `${jobId}.json`), {
      id: jobId,
      captureId,
      type: 'jiuyou-settlement',
      status: 'failed',
      createdAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      message: '无法启动九幽赛后结算器',
      progress: 100,
    })
  })
  return jobId
}

function requestSiteUser(req: IncomingMessage) {
  return siteAuth.authenticate(requestSessionToken(req))
}

function requestMiniBearerToken(req: IncomingMessage) {
  const header = typeof req.headers.authorization === 'string' ? req.headers.authorization : ''
  const match = header.match(/^Bearer\s+([A-Za-z0-9._~-]{1,512})$/i)
  return match?.[1] || null
}

async function readCollectionJob(jobId: string) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(jobId)) return null
  const raw = await readJson(path.join(LOCAL_COLLECTION_JOBS_ROOT, `${jobId}.json`), null as Record<string, unknown> | null)
  if (raw?.type === 'login-gateway') return (sanitizeLoginGatewayJob(raw) ?? null) as Record<string, unknown> | null
  return raw
}

function startCollectionJob(accountId: string, options: { useExistingLogin?: boolean } = {}) {

  if (activeCollectionAccounts.has(accountId)) {
    throw new Error('该账号已有采集任务正在执行')
  }
  const jobId = randomUUID()
  const collector = path.join(LOCAL_SCRIPTS_ROOT, 'collect_cross_region.py')
  const args = [collector, '--account-id', accountId, '--job-id', jobId]
  if (options.useExistingLogin) args.push('--use-existing-login')
  const child = spawn(PYTHON_COMMAND, args, {
    cwd: path.dirname(LOCAL_SCRIPTS_ROOT),
    detached: false,
    stdio: 'ignore',
    windowsHide: true,
  })
  activeCollectionAccounts.set(accountId, jobId)
  child.once('exit', () => activeCollectionAccounts.delete(accountId))
  child.once('error', async () => {
    activeCollectionAccounts.delete(accountId)
    await writeJson(path.join(LOCAL_COLLECTION_JOBS_ROOT, `${jobId}.json`), {
      id: jobId,
      accountId,
      status: 'failed',
      createdAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      message: '无法启动本地采集器',
    })
  })
  return jobId
}

function startMumuLoginMaterialJob(accountId: string) {

  if (activeCollectionAccounts.has(accountId)) {
    throw new Error('该账号已有采集任务正在执行')
  }
  const jobId = randomUUID()
  const collector = path.join(LOCAL_SCRIPTS_ROOT, 'collect_cross_region.py')
  const child = spawn(PYTHON_COMMAND, [
    collector,
    '--account-id',
    accountId,
    '--job-id',
    jobId,
    '--capture-login-only',
  ], {
    cwd: path.dirname(LOCAL_SCRIPTS_ROOT),
    detached: false,
    stdio: 'ignore',
    windowsHide: true,
    env: {
      ...process.env,
      PYTHONIOENCODING: 'utf-8',
    },
  })
  activeCollectionAccounts.set(accountId, jobId)
  child.once('exit', () => activeCollectionAccounts.delete(accountId))
  child.once('error', async () => {
    activeCollectionAccounts.delete(accountId)
    await writeJson(path.join(LOCAL_COLLECTION_JOBS_ROOT, `${jobId}.json`), {
      id: jobId,
      type: 'mumu-login-material',
      accountId,
      status: 'failed',
      createdAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      message: '无法启动当前 MuMu 登录 JSON 采集器',
    })
  })
  return jobId
}

async function startLoginCollectJob(accountId: string, regionId: number, serverId?: number) {

  if (activeCollectionAccounts.has(accountId)) {
    throw new Error('该账号已有采集任务正在执行')
  }
  const jobId = randomUUID()
  const createdAt = new Date().toISOString()
  const collector = path.join(LOCAL_SCRIPTS_ROOT, 'login_and_collect_cross_region.py')
  const jobPath = path.join(LOCAL_COLLECTION_JOBS_ROOT, `${jobId}.json`)
  const runningJob = buildLoginCollectRunningJob({ jobId, accountId, regionId, createdAt })
  // Reserve synchronously before the first await so concurrent requests cannot race.
  activeCollectionAccounts.set(accountId, jobId)
  const clearReservation = () => {
    if (activeCollectionAccounts.get(accountId) === jobId) activeCollectionAccounts.delete(accountId)
  }
  try {
    await writeJson(jobPath, runningJob)
  } catch {
    clearReservation()
    throw new LoginCollectStartError()
  }

  const settleMissingTerminalState = async () => {
    clearReservation()
    try {
      const current = await readCollectionJob(jobId)
      const terminal = terminalizeLoginCollectJob(current, runningJob, new Date().toISOString())
      if (terminal) await writeJson(jobPath, terminal)
    } catch {
      // Do not leak filesystem/process details or leave an unhandled event promise.
    }
  }
  let child: ReturnType<typeof spawn>
  try {
    child = spawn(PYTHON_COMMAND, buildLoginCollectChildArgs(collector, accountId, jobId, serverId), {
      cwd: path.dirname(LOCAL_SCRIPTS_ROOT),
      detached: false,
      stdio: 'ignore',
      windowsHide: true,
    })
  } catch {
    await settleMissingTerminalState()
    throw new LoginCollectStartError()
  }

  let settlement: Promise<void> | null = null
  const settle = () => {
    if (!settlement) settlement = settleMissingTerminalState()
    void settlement.catch(() => undefined)
  }
  child.once('exit', settle)
  child.once('error', settle)
  return jobId
}

function startRefreshLoginMaterialJob(accountId: string, serverId?: number, loginProvider?: string) {

  if (activeCollectionAccounts.has(accountId)) {
    throw new Error('该账号已有任务正在执行')
  }
  const jobId = randomUUID()
  const createdAt = new Date().toISOString()
  const jobPath = path.join(LOCAL_COLLECTION_JOBS_ROOT, `${jobId}.json`)
  const refresher = path.join(LOCAL_SCRIPTS_ROOT, 'login_gateway.py')
  const args = [refresher, '--account-id', accountId, '--job-id', jobId]
  if (serverId != null) args.push('--server-id', String(serverId))
  // An explicit provider freezes the account's saved login method for this task;
  // the backend still validates it and fails closed on unknown values.
  if (loginProvider) args.push('--login-provider', loginProvider)
  activeCollectionAccounts.set(accountId, jobId)
  let settlement: Promise<void> | null = null
  const settle = () => {
    settlement ??= (async () => {
      let tempFile: string | undefined
      try {
        // Bypass the API projection/cache: only ENOENT means a missing job.
        const snapshot = async () => {
          try { return await fs.readFile(jobPath, 'utf8') } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
            throw error
          }
        }
        const before = await snapshot()
        const current = before === null ? null : JSON.parse(before)
        if (before !== null && (!current || typeof current !== 'object' || Array.isArray(current)
          || current.id !== jobId || current.accountId !== accountId
          || current.schemaVersion !== 2 || current.type !== 'login-gateway' || current.status !== 'running')) return
        const safe = sanitizeLoginGatewayJob(current)
        const terminal = {
          ...safe,
          id: jobId, accountId, schemaVersion: 2, type: 'login-gateway',
          status: 'failed', state: 'failed', createdAt: safe?.createdAt || createdAt,
          finishedAt: new Date().toISOString(), message: '登录网关进程已结束，但未完成任务',
        }
        await fs.mkdir(LOCAL_COLLECTION_JOBS_ROOT, { recursive: true })
        tempFile = `${jobPath}.${randomUUID()}.tmp`
        await fs.writeFile(tempFile, `${JSON.stringify(terminal, null, 2)}\n`, 'utf8')
        // A child-published terminal record wins even if it appeared during I/O.
        if (await snapshot() !== before) return
        await fs.rename(tempFile, jobPath)
      } catch {
        // Never expose process/argv/filesystem details or reject an event handler.
      } finally {
        if (tempFile) await fs.unlink(tempFile).catch(() => undefined)
        if (activeCollectionAccounts.get(accountId) === jobId) activeCollectionAccounts.delete(accountId)
      }
    })()
    return settlement
  }
  let child: ReturnType<typeof spawn>
  try {
    child = spawn(PYTHON_COMMAND, args, {
      cwd: path.dirname(LOCAL_SCRIPTS_ROOT),
      detached: false,
      stdio: 'ignore',
      windowsHide: true,
      env: {
        ...process.env,
        PYTHONIOENCODING: 'utf-8',
        XDDQ_PRIVATE_WORKBOOK_FILE: LOCAL_PRIVATE_WORKBOOK_FILE,
        // Only explicit refresh jobs may consume a separately armed one-shot
        // marker; background collection workers do not receive this permission.
        XDDQ_AUTO_CAPTCHA_OBSERVE_ALLOWED: '1',
      },
    })
  } catch {
    void settle()
    return jobId
  }
  child.once('exit', settle)
  child.once('close', settle)
  child.once('error', () => {
    // A failed kill/send can emit error while a spawned child remains alive.
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return settle()
  })
  return jobId
}

function startRatingCollectionJob(accountId: string) {

  if (activeCollectionAccounts.has(accountId)) {
    throw new Error('该账号已有任务正在执行')
  }
  const jobId = randomUUID()
  const collector = path.join(LOCAL_SCRIPTS_ROOT, 'collect_rating_account.py')
  const child = spawn(PYTHON_COMMAND, [collector, '--account-id', accountId, '--job-id', jobId], {
    cwd: path.dirname(LOCAL_SCRIPTS_ROOT),
    detached: false,
    stdio: 'ignore',
    windowsHide: true,
    env: {
      ...process.env,
      PYTHONIOENCODING: 'utf-8',
      XDDQ_PRIVATE_WORKBOOK_FILE: LOCAL_PRIVATE_WORKBOOK_FILE,
    },
  })
  activeCollectionAccounts.set(accountId, jobId)
  child.once('exit', () => activeCollectionAccounts.delete(accountId))
  child.once('error', async () => {
    activeCollectionAccounts.delete(accountId)
    await writeJson(path.join(LOCAL_COLLECTION_JOBS_ROOT, `${jobId}.json`), {
      id: jobId,
      type: 'rating-account-update',
      accountId,
      status: 'failed',
      createdAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      message: '无法启动评级账号采集器',
      requiresAdminAttention: true,
    })
  })
  return jobId
}

async function configureRatingAccountForRegion(
  regionId: number,
  input: Record<string, unknown>,
  options: { playerSubmitted?: boolean } = {},
) {
  const accountText = cleanText(input.account)
  const passwordText = cleanText(input.password)
  if (!Number.isFinite(regionId) || regionId <= 0) {
    return {
      statusCode: 400,
      body: { ok: false, error: 'invalid_region_id', message: '跨服编号无效' },
    }
  }
  if (!accountText || !passwordText) {
    return {
      statusCode: 400,
      body: { ok: false, error: 'missing_credentials', message: '账号和密码不能为空' },
    }
  }
  const region = (await loadRoutingRegions()).find((row) => row.id === regionId)
  if (!region) {
    return {
      statusCode: 404,
      body: { ok: false, error: 'region_not_found', message: '未找到对应跨服' },
    }
  }
  const serverStart = cleanInteger(region.bid)
  const serverEnd = cleanInteger(region.eid)
  const serverRange = serverStart != null && serverEnd != null
    ? `${serverStart}-${serverEnd}`
    : ''
  const { account, rows } = await saveCrossRegionCredential({
    regionId,
    crossServerName: region.display_name || region.name || `跨服 ${regionId}`,
    serverRange,
    serverStart,
    serverEnd,
    account: accountText,
    password: passwordText,
    ratingAccount: true,
    playerSubmitted: options.playerSubmitted === true,
  })
  return {
    statusCode: 201,
    body: {
      ok: true,
      status: 'saved',
      message: '评级账号已加入跨服采集账号池；获得有效登录材料后将用于跨服和评级数据更新',
      account: sanitizeCrossAccount(account),
      rows: rows.map(sanitizeCrossAccount),
    },
  }
}

function startRatingMonthlyUpdateJob(options: { onlyPendingMonth?: boolean; concurrency: number }) {

  if (activeRatingUpdateJobId || managedAllianceRefresh.isActive()) {
    throw new Error('已有成员评级更新任务正在执行')
  }
  const jobId = randomUUID()
  const mode = options.onlyPendingMonth ? 'only-pending-month' : 'all-rating'
  const collector = path.join(LOCAL_SCRIPTS_ROOT, 'daily_update_cross_regions.py')
  const args = [collector, '--job-id', jobId, '--rating-only']
  args.push('--concurrency', String(options.concurrency))
  if (options.onlyPendingMonth) args.push('--only-pending-month')
  const child = spawn(PYTHON_COMMAND, args, {
    cwd: path.dirname(LOCAL_SCRIPTS_ROOT),
    detached: false,
    stdio: 'ignore',
    windowsHide: true,
    env: {
      ...process.env,
      PYTHONIOENCODING: 'utf-8',
      XDDQ_PRIVATE_WORKBOOK_FILE: LOCAL_PRIVATE_WORKBOOK_FILE,
    },
  })
  activeRatingUpdateJobId = jobId
  activeRatingUpdate = { mode, concurrency: options.concurrency }
  child.once('exit', () => {
    if (activeRatingUpdateJobId === jobId) {
      activeRatingUpdateJobId = null
      activeRatingUpdate = null
    }
  })
  child.once('error', async () => {
    if (activeRatingUpdateJobId === jobId) {
      activeRatingUpdateJobId = null
      activeRatingUpdate = null
    }
    await writeJson(path.join(LOCAL_COLLECTION_JOBS_ROOT, `${jobId}.json`), {
      id: jobId,
      type: 'rating-monthly-update',
      mode,
      status: 'failed',
      createdAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      message: '无法启动成员评级更新脚本',
      total: 0,
      success: 0,
      failed: 1,
      skipped: 0,
      results: [],
    })
  })
  return jobId
}

function startFullUnionUpdateJob(options: { onlyPendingToday?: boolean; concurrency: number }) {

  if (activeFullUnionUpdateJobId || managedAllianceRefresh.isActive()) {
    throw new Error('已有全妖盟战力更新正在执行')
  }
  const jobId = randomUUID()
  const mode = options.onlyPendingToday ? 'only-pending-today' : 'all-existing'
  const collector = path.join(LOCAL_SCRIPTS_ROOT, 'collect_full_union_pool.py')
  const args = [
    collector,
    '--job-id', jobId,
    '--stop-file', fullPoolControl.stopFile(jobId),
    '--pool-size', String(options.concurrency),
    '--validation-concurrency', String(FULL_POOL_VALIDATION_CONCURRENCY),
    '--report-every', '200',
  ]
  if (options.onlyPendingToday) args.push('--only-pending-today')
  const fullUpdateCommand = process.platform === 'win32' ? PYTHON_COMMAND : 'nice'
  const fullUpdateArgs = process.platform === 'win32'
    ? args
    : ['-n', '10', PYTHON_COMMAND, ...args]
  const child = spawnLockedCollection(fullUpdateCommand, fullUpdateArgs, {
    cwd: path.dirname(LOCAL_SCRIPTS_ROOT),
    detached: process.platform !== 'win32',
    stdio: 'ignore',
    windowsHide: true,
    env: {
      ...process.env,
      PYTHONIOENCODING: 'utf-8',
      XDDQ_PRIVATE_WORKBOOK_FILE: LOCAL_PRIVATE_WORKBOOK_FILE,
    },
  })
  activeFullUnionUpdateJobId = jobId
  activeFullUnionUpdateMode = mode
  fullPoolControl.track('union', child, initialFullPoolJob('union', jobId, mode, options.concurrency), () => {
    if (activeFullUnionUpdateJobId === jobId) {
      activeFullUnionUpdateJobId = null
      activeFullUnionUpdateMode = null
    }
  })
  return jobId
}

function startFullMemberUpdateJob(options: { onlyPendingToday?: boolean; concurrency: number }) {

  if (activeFullMemberUpdateJobId || managedAllianceRefresh.isActive()) {
    throw new Error('已有全妖盟成员更新正在执行')
  }
  const jobId = randomUUID()
  const mode = options.onlyPendingToday ? 'only-pending-today' : 'all-existing'
  const collector = path.join(LOCAL_SCRIPTS_ROOT, 'collect_full_member_pool.py')
  const args = [
    collector,
    '--job-id', jobId,
    '--stop-file', fullPoolControl.stopFile(jobId),
    '--pool-size', String(options.concurrency),
    '--validation-concurrency', String(FULL_POOL_VALIDATION_CONCURRENCY),
    '--attribute-window', String(FULL_MEMBER_ATTRIBUTE_WINDOW),
    '--report-every-unions', '200',
    '--report-every-members', '1000',
  ]
  if (options.onlyPendingToday) args.push('--only-pending-today')
  const fullUpdateCommand = process.platform === 'win32' ? PYTHON_COMMAND : 'nice'
  const fullUpdateArgs = process.platform === 'win32'
    ? args
    : ['-n', '10', PYTHON_COMMAND, ...args]
  const child = spawnLockedCollection(fullUpdateCommand, fullUpdateArgs, {
    cwd: path.dirname(LOCAL_SCRIPTS_ROOT),
    detached: process.platform !== 'win32',
    stdio: 'ignore',
    windowsHide: true,
    env: {
      ...process.env,
      PYTHONIOENCODING: 'utf-8',
      XDDQ_PRIVATE_WORKBOOK_FILE: LOCAL_PRIVATE_WORKBOOK_FILE,
    },
  })
  activeFullMemberUpdateJobId = jobId
  activeFullMemberUpdateMode = mode
  fullPoolControl.track('member', child, initialFullPoolJob('member', jobId, mode, options.concurrency), () => {
    if (activeFullMemberUpdateJobId === jobId) {
      activeFullMemberUpdateJobId = null
      activeFullMemberUpdateMode = null
    }
  })
  return jobId
}

async function readManualRatingBackfillJob(jobId: string, includeAttempts = true): Promise<{
  job: Record<string, unknown>
  attempts: unknown[]
} | null> {
  if (!/^[A-Za-z0-9_-]{1,128}$/u.test(jobId)) return null
  const jobDirectory = path.join(LOCAL_MANUAL_RATING_ROOT, jobId)
  let job: Record<string, unknown>
  try {
    const jobFile = path.join(jobDirectory, 'job.json')
    const stat = await fs.stat(jobFile)
    if (!stat.isFile() || stat.size > 2 * 1024 * 1024) return null
    const parsed = JSON.parse(await fs.readFile(jobFile, 'utf8')) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    job = parsed as Record<string, unknown>
  } catch {
    return null
  }
  if (!job || job.type !== 'manual-rating-backfill' || cleanText(job.jobId) !== jobId) return null
  const attemptsFile = path.join(jobDirectory, 'attempts.jsonl')
  const attempts: unknown[] = []
  if (includeAttempts) {
    try {
      const stat = await fs.stat(attemptsFile)
      if (stat.size <= 8 * 1024 * 1024) {
        const lines = (await fs.readFile(attemptsFile, 'utf8'))
          .split(/\r?\n/u)
          .filter(Boolean)
          .slice(-5_000)
        for (const line of lines) {
          try {
            attempts.push(JSON.parse(line) as unknown)
          } catch {
            // Keep the task readable even if one append-only diagnostic line is damaged.
          }
        }
      }
    } catch {
      // A pending task legitimately has no attempts file yet.
    }
  }
  return { job, attempts }
}

async function startCrossAccountManualRatingCollectionJob(accountId: string, input: unknown) {
  if (pendingScopeWrites.has(accountId)) throw new Error('山头范围保存正在执行，请稍后重试')
  if (activeCollectionAccounts.has(accountId)) throw new Error('该账号已有任务正在执行')

  const jobId = randomUUID()
  activeManualRatingJobIds.add(jobId)
  activeManualRatingJobId = jobId
  activeCollectionAccounts.set(accountId, jobId)
  try {
    const [context, accounts] = await Promise.all([
      loadManualRatingBackfillPlanningContext(accountId),
      loadStoredAccounts(),
    ])
    const account = accounts.find((row) => row.id === accountId)
    if (!account) throw new RangeError('未找到跨区账号')
    const requested = validateManualRatingCollectionScope(input, account.manualRatingScope, context.catalog.maxSid)

    const generatedAt = new Date().toISOString()
    const snapshot = buildManualRatingTargetSnapshot({
      schemaVersion: 1,
      jobId,
      generatedAt,
      requestedMinSid: requested.minSid,
      requestedMaxSid: requested.maxSid,
      catalog: {
        maxSid: context.catalog.maxSid,
        names: context.catalog.names,
        targets: context.canonicalCatalog,
      },
      exclusions: context.exclusions,
      targets: context.targets,
    })
    const jobDirectory = path.join(LOCAL_MANUAL_RATING_ROOT, jobId)
    const targetSnapshotFile = path.join(jobDirectory, 'target_snapshot.json')
    const jobFile = path.join(jobDirectory, 'job.json')
    // Reject an empty plan before writing artifacts or launching any login.
    const pendingJob = buildPendingManualRatingBackfillJob(snapshot)
    await writeJsonAtomic(targetSnapshotFile, snapshot)
    await writeJsonAtomic(jobFile, pendingJob)

    const settleProcess = async (message: string) => {
      if (activeCollectionAccounts.get(accountId) === jobId) activeCollectionAccounts.delete(accountId)
      activeManualRatingJobIds.delete(jobId)
      if (activeManualRatingJobId === jobId) activeManualRatingJobId = [...activeManualRatingJobIds].at(-1) ?? null
      const current = await readCollectionJob(jobId)
      if (current && ['success', 'failed'].includes(cleanText(current.status))) return
      await writeJsonAtomic(path.join(LOCAL_COLLECTION_JOBS_ROOT, `${jobId}.json`), {
        id: jobId,
        type: 'manual-rating-account-update',
        accountId,
        regionId: cleanInteger(account.regionId) || 0,
        status: 'failed',
        createdAt: generatedAt,
        finishedAt: new Date().toISOString(),
        message,
        requiresAdminAttention: true,
        requestedMinSid: requested.minSid,
        requestedMaxSid: requested.maxSid,
        progress: {
          phase: 'collect-rating',
          current: 1,
          total: 2,
          percent: 50,
          message,
        },
      })
    }

    const args = [
      LOCAL_MANUAL_RATING_ACCOUNT_SCRIPT,
      '--account-id', accountId,
      '--job-id', jobId,
      '--target-snapshot', targetSnapshotFile,
      '--accounts-file', LOCAL_ACCOUNTS_FILE,
      '--db', LOCAL_HISTORY_DB,
      '--output-root', LOCAL_MANUAL_RATING_ROOT,
      '--state-file', LOCAL_MANUAL_RATING_STATE_FILE,
      '--jobs-dir', LOCAL_COLLECTION_JOBS_ROOT,
      '--max-account-concurrency', '1',
      '--request-timeout', String(MANUAL_RATING_REQUEST_TIMEOUT),
      '--request-sleep', String(MANUAL_RATING_REQUEST_SLEEP),
    ]
    let child: ReturnType<typeof spawnLockedCollection>
    try {
      child = spawnLockedCollection(PYTHON_COMMAND, args, {
        cwd: path.dirname(LOCAL_SCRIPTS_ROOT),
        detached: false,
        stdio: 'ignore',
        windowsHide: true,
        env: {
          ...process.env,
          PYTHONIOENCODING: 'utf-8',
          XDDQ_PRIVATE_WORKBOOK_FILE: LOCAL_PRIVATE_WORKBOOK_FILE,
        },
      })
    } catch {
      await settleProcess('无法启动单账号手动补评级采集器')
      return { jobId, requestedMinSid: requested.minSid, requestedMaxSid: requested.maxSid }
    }
    child.once('exit', (code) => {
      void settleProcess(
        code === 0
          ? '单账号手动补评级采集器未生成最终任务结果'
          : `单账号手动补评级采集器异常退出（代码 ${code ?? 'unknown'}）`,
      ).catch((error) => console.error('[manual-rating-account]', error instanceof Error ? error.name : 'Error'))
    })
    child.once('error', () => {
      void settleProcess('无法启动单账号手动补评级采集器')
        .catch((error) => console.error('[manual-rating-account]', error instanceof Error ? error.name : 'Error'))
    })
    return { jobId, requestedMinSid: requested.minSid, requestedMaxSid: requested.maxSid }
  } catch (error) {
    if (activeCollectionAccounts.get(accountId) === jobId) activeCollectionAccounts.delete(accountId)
    activeManualRatingJobIds.delete(jobId)
      if (activeManualRatingJobId === jobId) activeManualRatingJobId = [...activeManualRatingJobIds].at(-1) ?? null
    throw error
  }
}

async function startManualRatingBackfillJob(input: unknown) {
  const jobId = randomUUID()
  activeManualRatingJobIds.add(jobId)
  activeManualRatingJobId = jobId
  try {
    const context = await loadManualRatingBackfillPlanningContext()
    const requested = normalizeManualRatingScope(input, context.catalog.maxSid)
    const staleAccount = context.safeAccounts.find((account) => {
      const scope = account.manualRatingScope
      return Boolean(
        scope
        && account.hasLoginMaterial
        && scope.maxSid > context.catalog.maxSid
        && scope.minSid <= requested.maxSid
        && scope.maxSid >= requested.minSid,
      )
    })
    if (staleAccount) throw new RangeError(`账号「${staleAccount.label}」的手动补评级范围已超出当前山头目录，请先重新保存`)

    const generatedAt = new Date().toISOString()
    const snapshot = buildManualRatingTargetSnapshot({
      schemaVersion: 1,
      jobId,
      generatedAt,
      requestedMinSid: requested.minSid,
      requestedMaxSid: requested.maxSid,
      catalog: {
        maxSid: context.catalog.maxSid,
        names: context.catalog.names,
        targets: context.canonicalCatalog,
      },
      exclusions: context.exclusions,
      targets: context.targets,
    })
    const pendingJob = buildPendingManualRatingBackfillJob(snapshot)
    const jobDirectory = path.join(LOCAL_MANUAL_RATING_ROOT, jobId)
    const targetSnapshotFile = path.join(jobDirectory, 'target_snapshot.json')
    const jobFile = path.join(jobDirectory, 'job.json')
    await writeJsonAtomic(targetSnapshotFile, snapshot)
    await writeJsonAtomic(jobFile, pendingJob)

    const settleManualRatingBackfillProcess = async (message: string) => {
      activeManualRatingJobIds.delete(jobId)
      if (activeManualRatingJobId === jobId) activeManualRatingJobId = [...activeManualRatingJobIds].at(-1) ?? null
      const artifact = await readManualRatingBackfillJob(jobId)
      const current = artifact?.job || pendingJob
      if (isManualRatingBackfillTerminalStatus(current.status)) return
      await writeJsonAtomic(jobFile, buildFailedManualRatingBackfillJob(
        current,
        jobId,
        new Date().toISOString(),
        message,
      ))
    }

    const args = [
      LOCAL_MANUAL_RATING_SCRIPT,
      '--job-id', jobId,
      '--target-snapshot', targetSnapshotFile,
      '--accounts-file', LOCAL_ACCOUNTS_FILE,
      '--db', LOCAL_HISTORY_DB,
      '--output-root', LOCAL_MANUAL_RATING_ROOT,
      '--state-file', LOCAL_MANUAL_RATING_STATE_FILE,
      '--max-account-concurrency', String(MANUAL_RATING_ACCOUNT_CONCURRENCY),
      '--request-timeout', String(MANUAL_RATING_REQUEST_TIMEOUT),
      '--request-sleep', String(MANUAL_RATING_REQUEST_SLEEP),
    ]
    let child: ReturnType<typeof spawnLockedCollection>
    try {
      child = spawnLockedCollection(PYTHON_COMMAND, args, {
        cwd: path.dirname(LOCAL_SCRIPTS_ROOT),
        detached: false,
        stdio: 'ignore',
        windowsHide: true,
        env: {
          ...process.env,
          PYTHONIOENCODING: 'utf-8',
        },
      })
    } catch {
      await settleManualRatingBackfillProcess('无法启动手动补评级采集器')
      return jobId
    }
    child.once('exit', (code) => {
      void settleManualRatingBackfillProcess(
        code === 0 ? '手动补评级采集器未生成最终任务结果' : `手动补评级采集器异常退出（代码 ${code ?? 'unknown'}）`,
      ).catch((error) => console.error('[manual-rating-backfill]', error instanceof Error ? error.name : 'Error'))
    })
    child.once('error', () => {
      void settleManualRatingBackfillProcess('无法启动手动补评级采集器')
        .catch((error) => console.error('[manual-rating-backfill]', error instanceof Error ? error.name : 'Error'))
    })
    return jobId
  } catch (error) {
    activeManualRatingJobIds.delete(jobId)
      if (activeManualRatingJobId === jobId) activeManualRatingJobId = [...activeManualRatingJobIds].at(-1) ?? null
    throw error
  }
}

interface ManualRatingBlockRunnable {
  block: number
  jobId: string
  snapshotFile: string
  jobFile: string
  accountId: string
  accountLabel: string
  aliases: string[]
}

interface ActiveManualRatingBlockBatch {
  batch: ManualRatingBlockBatch
  runnable: Map<number, ManualRatingBlockRunnable>
  running: Map<number, { child: ReturnType<typeof spawn>; aliases: string[] }>
  queue: Promise<void>
  write: Promise<void>
}

let activeManualRatingBlockBatch: ActiveManualRatingBlockBatch | null = null

function manualRatingBlockBatchFile(batchId: string) {
  return path.join(LOCAL_MANUAL_RATING_BLOCK_BATCH_ROOT, `${batchId}.json`)
}

function cloneManualRatingBlockBatch(batch: ManualRatingBlockBatch): ManualRatingBlockBatch {
  return JSON.parse(JSON.stringify(batch)) as ManualRatingBlockBatch
}

function normalizeStoredManualRatingBlockBatch(value: unknown): ManualRatingBlockBatch | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const row = value as Record<string, unknown>
  if (row.schemaVersion !== 1 || row.type !== 'manual-rating-block-batch') return null
  const batchId = cleanText(row.batchId)
  const status = cleanText(row.status) as ManualRatingBlockBatchStatus
  if (!/^[A-Za-z0-9_-]{1,64}$/u.test(batchId)) return null
  if (!['pending', 'running', 'completed', 'completed_with_failures', 'failed'].includes(status)) return null
  const concurrency = cleanNumber(row.concurrency)
  if (concurrency == null || !Number.isInteger(concurrency) || concurrency < 1 || concurrency > 12) return null
  if (!Array.isArray(row.blocks) || !row.blocks.length) return null
  const blocks: ManualRatingBlockBatchBlock[] = []
  for (const raw of row.blocks) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
    const item = raw as Record<string, unknown>
    const positive = (key: string): number | null => {
      const number = cleanNumber(item[key])
      return number != null && Number.isInteger(number) && number >= 1 ? number : null
    }
    const nonNegative = (key: string): number | null => {
      const number = cleanNumber(item[key])
      return number != null && Number.isInteger(number) && number >= 0 ? number : null
    }
    const block = positive('block')
    const rankStart = positive('rankStart')
    const rankEnd = positive('rankEnd')
    const serverStart = positive('serverStart')
    const serverEnd = positive('serverEnd')
    const minSid = positive('minSid')
    const maxSid = positive('maxSid')
    const targetUnionCount = nonNegative('targetUnionCount')
    const targetMountainCount = nonNegative('targetMountainCount')
    const entryStatus = cleanText(item.status) as ManualRatingBlockStatus
    if (
      block == null || rankStart == null || rankEnd == null || serverStart == null || serverEnd == null
      || minSid == null || maxSid == null || targetUnionCount == null || targetMountainCount == null
      || !['queued', 'running', 'completed', 'completed_with_failures', 'failed', 'skipped'].includes(entryStatus)
    ) return null
    const jobId = cleanText(item.jobId) || null
    if (jobId && !/^[A-Za-z0-9_-]{1,128}$/u.test(jobId)) return null
    blocks.push({
      block,
      rankStart,
      rankEnd,
      serverStart,
      serverEnd,
      minSid,
      maxSid,
      targetUnionCount,
      targetMountainCount,
      jobId,
      accountId: cleanText(item.accountId) || null,
      accountLabel: cleanText(item.accountLabel) || null,
      status: entryStatus,
      message: cleanText(item.message) || null,
      startedAt: cleanText(item.startedAt) || null,
      finishedAt: cleanText(item.finishedAt) || null,
    })
  }
  return {
    schemaVersion: 1,
    type: 'manual-rating-block-batch',
    batchId,
    status,
    concurrency,
    createdAt: cleanText(row.createdAt),
    updatedAt: cleanText(row.updatedAt),
    finishedAt: cleanText(row.finishedAt) || null,
    blocks,
  }
}

function queueManualRatingBlockBatchWrite(active: ActiveManualRatingBlockBatch, snapshot: ManualRatingBlockBatch) {
  active.write = active.write
    .then(() => writeJsonAtomic(manualRatingBlockBatchFile(snapshot.batchId), snapshot))
    .catch((error) => console.error('[manual-rating-block-batch]', error instanceof Error ? error.name : 'Error'))
}

async function loadManualRatingBlockJobProgress(jobId: string) {
  const artifact = await readManualRatingBackfillJob(jobId, false)
  return artifact ? projectManualRatingBackfillJob(artifact.job, []) : null
}

function projectManualRatingBlockBatchBlock(
  entry: ManualRatingBlockBatchBlock,
  job: Awaited<ReturnType<typeof loadManualRatingBlockJobProgress>>,
) {
  const loginFailure = job?.loginDiagnosticsByAccount?.[0]?.loginDiagnostics?.lastFailure
  const loginMessage = loginFailure && (job?.targetUnionSuccess ?? 0) === 0
    ? `游戏登录未成功（${loginFailure.phase}：${loginFailure.status}），未取得评级`
    : null
  return {
    block: entry.block,
    rankStart: entry.rankStart,
    rankEnd: entry.rankEnd,
    serverStart: entry.serverStart,
    serverEnd: entry.serverEnd,
    minSid: entry.minSid,
    maxSid: entry.maxSid,
    targetUnionCount: entry.targetUnionCount,
    targetMountainCount: entry.targetMountainCount,
    accountId: entry.accountId,
    accountLabel: entry.accountLabel,
    jobId: entry.jobId,
    status: entry.status,
    message: entry.message || job?.message || (entry.status !== 'completed' ? loginMessage : null) || null,
    startedAt: entry.startedAt,
    finishedAt: entry.finishedAt,
    phase: job?.phase ?? null,
    targetUnionCompleted: job?.targetUnionCompleted ?? 0,
    targetUnionSuccess: job?.targetUnionSuccess ?? 0,
    attemptTotal: job?.attemptTotal ?? 0,
    attemptCompleted: job?.attemptCompleted ?? 0,
    requestSentCount: job?.requestSentCount ?? 0,
    successWithoutRateCount: job?.successWithoutRateCount ?? 0,
    serverRejectedCount: job?.serverRejectedCount ?? 0,
    suspectedRateLimitCount: job?.suspectedRateLimitCount ?? 0,
    loginUnavailableCount: job?.loginUnavailableCount ?? 0,
    persistedMemberRatingCount: job?.persistedMemberRatingCount ?? 0,
    validMemberRatingCount: job?.validMemberRatingCount ?? 0,
    stateUpdated: job?.stateUpdated === true,
    backfillCounts: job?.backfillCounts ?? null,
  }
}

async function readManualRatingBlockBatch(batchId: string) {
  if (!/^[A-Za-z0-9_-]{1,64}$/u.test(batchId)) return null
  let raw: unknown
  try {
    raw = JSON.parse(await fs.readFile(manualRatingBlockBatchFile(batchId), 'utf8')) as unknown
  } catch {
    return null
  }
  const batch = normalizeStoredManualRatingBlockBatch(raw)
  if (!batch || batch.batchId !== batchId) return null
  if (!isManualRatingBlockBatchTerminal(batch.status) && activeManualRatingBlockBatch?.batch.batchId !== batch.batchId) {
    const now = new Date().toISOString()
    for (const entry of batch.blocks) {
      if (entry.status !== 'queued' && entry.status !== 'running') continue
      entry.status = 'failed'
      entry.finishedAt = now
      entry.message = '服务重启或采集批次中断，请重新启动'
    }
    const derived = deriveManualRatingBlockBatchStatus(batch.blocks)
    batch.status = derived === 'pending' || derived === 'running' ? 'failed' : derived
    batch.finishedAt = now
    batch.updatedAt = now
    try {
      await writeJsonAtomic(manualRatingBlockBatchFile(batchId), batch)
    } catch {
      // The stale recovery still reports this read as interrupted.
    }
  }
  const jobs = await Promise.all(batch.blocks.map(async (entry) => (
    entry.jobId ? await loadManualRatingBlockJobProgress(entry.jobId) : null
  )))
  const blocks = batch.blocks.map((entry, index) => projectManualRatingBlockBatchBlock(entry, jobs[index]))
  return {
    schemaVersion: 1 as const,
    batchId: batch.batchId,
    status: batch.status,
    concurrency: batch.concurrency,
    createdAt: batch.createdAt,
    updatedAt: batch.updatedAt,
    finishedAt: batch.finishedAt,
    blockCount: blocks.length,
    completedBlockCount: blocks.filter((block) => block.status === 'completed').length,
    failedBlockCount: blocks.filter((block) => block.status === 'failed' || block.status === 'completed_with_failures').length,
    skippedBlockCount: blocks.filter((block) => block.status === 'skipped').length,
    blocks,
  }
}

async function loadLatestManualRatingBlockBatch() {
  const activeId = activeManualRatingBlockBatch?.batch.batchId
  if (activeId) {
    const current = await readManualRatingBlockBatch(activeId)
    if (current) return current
  }
  try {
    const names = (await fs.readdir(LOCAL_MANUAL_RATING_BLOCK_BATCH_ROOT))
      .filter((name) => /^[A-Za-z0-9_-]{1,64}\.json$/u.test(name))
    if (!names.length) return null
    const withTimes = await Promise.all(names.map(async (name) => ({
      batchId: name.slice(0, -5),
      mtimeMs: (await fs.stat(path.join(LOCAL_MANUAL_RATING_BLOCK_BATCH_ROOT, name))).mtimeMs,
    })))
    withTimes.sort((left, right) => right.mtimeMs - left.mtimeMs || right.batchId.localeCompare(left.batchId))
    for (const row of withTimes.slice(0, 3)) {
      const batch = await readManualRatingBlockBatch(row.batchId)
      if (batch) return batch
    }
  } catch {
    // No batch artifact directory exists before the first launch.
  }
  return null
}

async function loadManualRatingBlockLauncherContext() {
  const [context, storedAccounts, privateRows] = await Promise.all([
    loadManualRatingBackfillPlanningContext(),
    loadStoredAccounts(),
    readPrivateAccountCsvRows(),
  ])
  let catalog: RatingBlockCatalog
  try {
    catalog = buildRatingBlockCatalog((context.reference.mountains || []) as unknown[])
  } catch (error) {
    throw new RangeError(error instanceof Error ? error.message : '山头对照目录缺少区服范围')
  }
  return {
    context,
    catalog,
    accountAliases: buildManualRatingAccountAliases(storedAccounts, privateRows),
  }
}

function countManualRatingBlockTargets(
  targets: readonly { targetServerId: number; targetSid: number }[],
  catalog: RatingBlockCatalog,
): Map<number, { targetUnionCount: number; targetMountainCount: number }> {
  const counts = new Map<number, { targetUnionCount: number; mountainSids: Set<number> }>()
  for (const target of targets) {
    const block = ratingBlockOfServer(catalog, target.targetServerId)
    if (block == null) continue
    const row = counts.get(block) || { targetUnionCount: 0, mountainSids: new Set<number>() }
    row.targetUnionCount += 1
    row.mountainSids.add(target.targetSid)
    counts.set(block, row)
  }
  return new Map([...counts.entries()].map(([block, row]) => [block, {
    targetUnionCount: row.targetUnionCount,
    targetMountainCount: row.mountainSids.size,
  }] as const))
}

async function loadManualRatingBlocksPreview() {
  const { context, catalog, accountAliases } = await loadManualRatingBlockLauncherContext()
  const counts = countManualRatingBlockTargets(context.targets, catalog)
  const selection = selectManualRatingBlockAccounts({
    catalog,
    accounts: context.safeAccounts,
    accountAliases,
    unavailableAccountIds: new Set(activeCollectionAccounts.keys()),
  })
  const accountByBlock = new Map(selection.accounts.map((account) => [account.block, account]))
  const blocks = catalog.blocks.map((definition) => {
    const count = counts.get(definition.block)
    const account = accountByBlock.get(definition.block)
    return {
      ...definition,
      targetUnionCount: count?.targetUnionCount || 0,
      targetMountainCount: count?.targetMountainCount || 0,
      candidateCount: selection.candidateCounts.get(definition.block) || 0,
      account: account ? {
        id: account.accountId,
        label: account.label,
        homeMountainSid: account.homeMountainSid,
        loginHealth: account.loginHealth,
      } : null,
    }
  })
  return {
    ok: true as const,
    schemaVersion: 1 as const,
    blockCount: catalog.blockCount,
    totalServers: catalog.totalServers,
    catalogMaxSid: context.catalog.maxSid,
    concurrencyDefault: MANUAL_RATING_BLOCK_CONCURRENCY,
    concurrencyMax: 12 as const,
    missingBlocks: selection.missingBlocks.filter((block) => (counts.get(block)?.targetUnionCount || 0) > 0),
    noTargetBlocks: blocks.filter((block) => block.targetUnionCount === 0).map((block) => block.block),
    blocks,
    latestBatch: await loadLatestManualRatingBlockBatch(),
  }
}

function spawnManualRatingBlockRunnable(
  active: ActiveManualRatingBlockBatch,
  entry: ManualRatingBlockBatchBlock,
  runnable: ManualRatingBlockRunnable,
): boolean {
  const now = new Date().toISOString()
  entry.status = 'running'
  entry.startedAt = now
  active.batch.updatedAt = now
  activeManualRatingJobIds.add(runnable.jobId)
  let child: ReturnType<typeof spawn>
  try {
    child = spawn(PYTHON_COMMAND, [
      LOCAL_MANUAL_RATING_ACCOUNT_SCRIPT,
      '--job-id', runnable.jobId,
      '--target-snapshot', runnable.snapshotFile,
      '--accounts-file', LOCAL_ACCOUNTS_FILE,
      '--db', LOCAL_HISTORY_DB,
      '--output-root', LOCAL_MANUAL_RATING_ROOT,
      '--state-file', LOCAL_MANUAL_RATING_STATE_FILE,
      '--jobs-dir', LOCAL_COLLECTION_JOBS_ROOT,
      '--max-account-concurrency', '1',
      '--request-timeout', String(MANUAL_RATING_REQUEST_TIMEOUT),
      '--request-sleep', String(MANUAL_RATING_REQUEST_SLEEP),
      '--account-id', runnable.accountId,
      '--ignore-account-scope',
    ], {
      cwd: path.dirname(LOCAL_SCRIPTS_ROOT),
      detached: false,
      stdio: 'ignore',
      windowsHide: true,
      env: {
        ...process.env,
        PYTHONIOENCODING: 'utf-8',
        XDDQ_PRIVATE_WORKBOOK_FILE: LOCAL_PRIVATE_WORKBOOK_FILE,
      },
    })
  } catch {
    activeManualRatingJobIds.delete(runnable.jobId)
    entry.status = 'failed'
    entry.message = '无法启动区块补评级采集器'
    entry.finishedAt = new Date().toISOString()
    return false
  }
  active.running.set(entry.block, { child, aliases: runnable.aliases })
  child.once('exit', (code) => {
    enqueueManualRatingBlockSettlement(active, entry.block, runnable, code === 0 ? 'exit_ok' : `exit_${code ?? 'unknown'}`)
  })
  child.once('error', () => {
    enqueueManualRatingBlockSettlement(active, entry.block, runnable, 'spawn_error')
  })
  return true
}

function pumpManualRatingBlockBatch(active: ActiveManualRatingBlockBatch) {
  if (activeManualRatingBlockBatch !== active) return
  const batch = active.batch
  const busyAliases = new Set<string>()
  for (const running of active.running.values()) {
    for (const alias of running.aliases) busyAliases.add(alias)
  }
  for (const entry of batch.blocks) {
    if (entry.status !== 'queued') continue
    if (active.running.size >= batch.concurrency) break
    const runnable = active.runnable.get(entry.block)
    if (!runnable || runnable.aliases.some((alias) => busyAliases.has(alias))) continue
    if (!spawnManualRatingBlockRunnable(active, entry, runnable)) continue
    for (const alias of runnable.aliases) busyAliases.add(alias)
  }
  const now = new Date().toISOString()
  if (active.running.size === 0) {
    // No live child can hold a slot or alias; any queued row left behind is
    // unrunnable and must fail explicitly instead of stalling the batch.
    for (const entry of batch.blocks) {
      if (entry.status !== 'queued') continue
      entry.status = 'failed'
      entry.message = '缺少可执行的区块采集配置'
      entry.finishedAt = now
    }
  }
  batch.status = active.running.size > 0 ? 'running' : deriveManualRatingBlockBatchStatus(batch.blocks)
  batch.updatedAt = now
  if (isManualRatingBlockBatchTerminal(batch.status)) batch.finishedAt = batch.finishedAt || now
  queueManualRatingBlockBatchWrite(active, cloneManualRatingBlockBatch(batch))
  if (isManualRatingBlockBatchTerminal(batch.status)) {
    const finalWrite = active.write
    active.write = finalWrite.finally(() => {
      if (activeManualRatingBlockBatch === active) activeManualRatingBlockBatch = null
    })
  }
}

async function readManualRatingAccountUpdateMessage(jobId: string): Promise<string> {
  try {
    const parsed = JSON.parse(await fs.readFile(
      path.join(LOCAL_COLLECTION_JOBS_ROOT, `${jobId}.json`),
      'utf8',
    )) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return ''
    const row = parsed as Record<string, unknown>
    if (row.id !== jobId || row.type !== 'manual-rating-account-update' || row.status !== 'failed') return ''
    return cleanText(row.message).slice(0, 300)
  } catch {
    return ''
  }
}

async function settleManualRatingBlock(
  active: ActiveManualRatingBlockBatch,
  blockNumber: number,
  runnable: ManualRatingBlockRunnable,
  outcome: string,
) {
  if (activeManualRatingBlockBatch !== active) return
  const entry = active.batch.blocks.find((row) => row.block === blockNumber)
  if (!entry || entry.status !== 'running' || !active.running.has(blockNumber)) return
  active.running.delete(blockNumber)
  activeManualRatingJobIds.delete(runnable.jobId)
  const finishedAt = new Date().toISOString()
  let artifact = await readManualRatingBackfillJob(runnable.jobId, false)
  let current = artifact?.job || null
  if (!current || !isManualRatingBackfillTerminalStatus(cleanText(current.status))) {
    try {
      const base = current || {
        schemaVersion: 1,
        type: 'manual-rating-backfill',
        jobId: runnable.jobId,
        phase: 'planning',
        createdAt: entry.startedAt || finishedAt,
        requestedMinSid: entry.minSid,
        requestedMaxSid: entry.maxSid,
      }
      const accountUpdateMessage = await readManualRatingAccountUpdateMessage(runnable.jobId)
      const failureMessage = accountUpdateMessage || (outcome === 'exit_ok'
        ? '区块补评级采集器未生成最终任务结果'
        : outcome === 'spawn_error'
          ? '无法启动区块补评级采集器'
          : `区块补评级采集器异常退出（${outcome}）`)
      const failedJob = buildFailedManualRatingBackfillJob(
        base,
        runnable.jobId,
        finishedAt,
        failureMessage,
      )
      await writeJsonAtomic(runnable.jobFile, failedJob)
      artifact = await readManualRatingBackfillJob(runnable.jobId, false)
      current = artifact?.job || null
    } catch (error) {
      console.error('[manual-rating-block-batch]', error instanceof Error ? error.name : 'Error')
    }
  }
  const projected = current ? projectManualRatingBackfillJob(current, []) : null
  entry.status = projected?.status === 'completed'
    ? 'completed'
    : projected?.status === 'completed_with_failures'
      ? 'completed_with_failures'
      : 'failed'
  entry.finishedAt = finishedAt
  entry.message = projected?.message || (entry.status === 'failed' ? '区块补评级采集器未生成可用任务结果' : null)
  pumpManualRatingBlockBatch(active)
}

function enqueueManualRatingBlockSettlement(
  active: ActiveManualRatingBlockBatch,
  blockNumber: number,
  runnable: ManualRatingBlockRunnable,
  outcome: string,
) {
  active.queue = active.queue
    .then(() => settleManualRatingBlock(active, blockNumber, runnable, outcome))
    .catch((error) => console.error('[manual-rating-block-batch]', error instanceof Error ? error.name : 'Error'))
}

async function startManualRatingBlockBatch(input: unknown) {
  if (activeManualRatingBlockBatch) throw new Error('手动评级区块采集批次正在执行，请等待结束')
  const createdAt = new Date().toISOString()
  const batchId = randomUUID()
  const placeholder: ManualRatingBlockBatch = {
    schemaVersion: 1,
    type: 'manual-rating-block-batch',
    batchId,
    status: 'pending',
    concurrency: MANUAL_RATING_BLOCK_CONCURRENCY,
    createdAt,
    updatedAt: createdAt,
    finishedAt: null,
    blocks: [],
  }
  const active: ActiveManualRatingBlockBatch = {
    batch: placeholder,
    runnable: new Map(),
    running: new Map(),
    queue: Promise.resolve(),
    write: Promise.resolve(),
  }
  activeManualRatingBlockBatch = active
  const createdJobIds: string[] = []
  try {
    const { context, catalog, accountAliases } = await loadManualRatingBlockLauncherContext()
    const parsed = parseManualRatingBlockBatchInput(input, catalog.blockCount, MANUAL_RATING_BLOCK_CONCURRENCY)
    const counts = countManualRatingBlockTargets(context.targets, catalog)
    const requestedRunBlocks = parsed.blocks.filter((block) => (counts.get(block)?.targetUnionCount || 0) > 0)
    if (!requestedRunBlocks.length) throw new RangeError('所选区块当前没有可采集的妖盟目标')
    const selection = selectManualRatingBlockAccounts({
      catalog,
      accounts: context.safeAccounts,
      blockNumbers: requestedRunBlocks,
      accountAliases,
      unavailableAccountIds: new Set(activeCollectionAccounts.keys()),
    })
    if (selection.missingBlocks.length) {
      throw new RangeError(`以下区块缺少可用账号（需有效登录且归属该区块）：${selection.missingBlocks.map((block) => `区块${block}`).join('、')}`)
    }
    const accountByBlock = new Map(selection.accounts.map((account) => [account.block, account]))
    const generatedAt = new Date().toISOString()
    const blocks: ManualRatingBlockBatchBlock[] = []
    const runnable = new Map<number, ManualRatingBlockRunnable>()
    for (const blockNumber of parsed.blocks) {
      const definition = ratingBlockByNumber(catalog, blockNumber)
      if (!definition) continue
      const count = counts.get(blockNumber) || { targetUnionCount: 0, targetMountainCount: 0 }
      const base = {
        block: definition.block,
        rankStart: definition.rankStart,
        rankEnd: definition.rankEnd,
        serverStart: definition.serverStart,
        serverEnd: definition.serverEnd,
        minSid: definition.minSid,
        maxSid: definition.maxSid,
        targetUnionCount: count.targetUnionCount,
        targetMountainCount: count.targetMountainCount,
      }
      if (count.targetUnionCount === 0) {
        blocks.push({
          ...base,
          jobId: null,
          accountId: null,
          accountLabel: null,
          status: 'skipped',
          message: '该区块当前没有可采集的妖盟目标',
          startedAt: null,
          finishedAt: null,
        })
        continue
      }
      const account = accountByBlock.get(blockNumber)
      if (!account) throw new RangeError(`区块${blockNumber}缺少可用账号`)
      const jobId = randomUUID()
      const blockTargets = ratingTargetsForBlock(context.targets, catalog, blockNumber)
      const snapshot = buildManualRatingTargetSnapshot({
        schemaVersion: 1,
        jobId,
        generatedAt,
        requestedMinSid: definition.minSid,
        requestedMaxSid: definition.maxSid,
        catalog: {
          maxSid: context.catalog.maxSid,
          names: context.catalog.names,
          targets: context.canonicalCatalog,
        },
        exclusions: context.exclusions,
        targets: blockTargets,
      })
      const pendingJob = buildPendingManualRatingBackfillJob(snapshot)
      const jobDirectory = path.join(LOCAL_MANUAL_RATING_ROOT, jobId)
      const snapshotFile = path.join(jobDirectory, 'target_snapshot.json')
      const jobFile = path.join(jobDirectory, 'job.json')
      await writeJsonAtomic(snapshotFile, snapshot)
      await writeJsonAtomic(jobFile, pendingJob)
      createdJobIds.push(jobId)
      const aliases = accountAliases.get(account.accountId)
      runnable.set(blockNumber, {
        block: blockNumber,
        jobId,
        snapshotFile,
        jobFile,
        accountId: account.accountId,
        accountLabel: account.label,
        aliases: aliases && aliases.length ? [...aliases] : [`account:${account.accountId}`],
      })
      blocks.push({
        ...base,
        jobId,
        accountId: account.accountId,
        accountLabel: account.label,
        status: 'queued',
        message: null,
        startedAt: null,
        finishedAt: null,
      })
    }
    blocks.sort((left, right) => left.block - right.block)
    const batch: ManualRatingBlockBatch = {
      ...placeholder,
      concurrency: parsed.concurrency,
      updatedAt: generatedAt,
      blocks,
      status: deriveManualRatingBlockBatchStatus(blocks),
    }
    active.batch = batch
    active.runnable = runnable
    pumpManualRatingBlockBatch(active)
    await active.write
    return {
      batchId,
      status: batch.status,
      concurrency: batch.concurrency,
      blockCount: batch.blocks.length,
      blockNumbers: batch.blocks.map((block) => block.block),
    }
  } catch (error) {
    if (activeManualRatingBlockBatch === active) activeManualRatingBlockBatch = null
    await Promise.all(createdJobIds.map((jobId) => (
      fs.rm(path.join(LOCAL_MANUAL_RATING_ROOT, jobId), { recursive: true, force: true }).catch(() => undefined)
    )))
    throw error
  }
}

function localDataMiddleware(plannerHandler: ReturnType<typeof createAlliancePlannerRouteHandler>,
  loadSimulation: ReturnType<typeof createMergeSimulation>): HttpMiddleware {
  return async (req, res, next) => {
        const url = new URL(req.url || '/', 'http://127.0.0.1')
        const pathname = decodeURIComponent(url.pathname)
        const localDataPath = miniDatabaseDataPath(pathname)
        if (!pathname.startsWith('/local-data') && !pathname.startsWith('/local-admin') && !localDataPath) {
          return next()
        }

        try {
          const cookieUser = requestSiteUser(req)
          const miniToken = requestMiniBearerToken(req)
          const miniIdentity = miniToken ? siteAuth.authenticateMiniToken(miniToken) : null
          const resolvedLocalDataPath = localDataPath || pathname
          // Planning aliases never fall back to a web cookie (including expired mini tokens).
          if (localDataPath && isMiniPlanningPath(localDataPath, req.method) && !miniIdentity) {
            return sendJson(res,401,{error:'authentication_required'})
          }
          // Review projections are never real website accounts. Only use their
          // read grant after excluding all admin, export and business writes.
          if (miniIdentity?.reviewAccess && !isMiniReviewAllowedLocalDataPath(resolvedLocalDataPath, req.method)) {
            return sendJson(res, 403, {
              ok: false,
              error: 'mini_review_read_only',
              message: '当前账号仅支持查看数据',
            })
          }
          const miniBoundUser = miniIdentity?.reviewAccess
            ? miniIdentity.siteUser
            : miniIdentity?.bound ? siteAuth.authenticateMiniBoundUser(miniToken) : null
          if (miniIdentity && !isMiniAllowedLocalDataPath(resolvedLocalDataPath, req.method)) {
            return sendJson(res, 403, {
              ok: false,
              error: 'mini_read_only',
              message: '小程序令牌仅可读取首页、排行榜、跨服、搜索和九幽数据',
            })
          }
          const authUser = miniIdentity ? miniBoundUser : cookieUser
          const browserAdmin = Boolean(!miniIdentity && cookieUser?.role === 'admin')
          const premiumUser = authUser && hasPremiumAccess(authUser.role) ? authUser : null
          const premiumAllowed = Boolean(premiumUser)
          const pointsAccount = miniIdentity
            ? (!miniIdentity.bound || miniBoundUser ? miniPointsAccount(miniIdentity) : null)
            : !localDataPath && cookieUser && !premiumAllowed ? webPointsAccount(cookieUser) : null
          const pointAccess = Boolean(pointsAccount && !pointsAccount.unlimited)
          const visitHeader = req.headers['x-wendingtai-visit']
          const suppliedVisit = typeof visitHeader === 'string' && /^[\w-]{16,80}$/.test(visitHeader) ? visitHeader : ''
          const spend = (activity: string) => {
            if (!pointAccess || !pointsAccount) return true
            if (res.destroyed) return false
            if (!suppliedVisit) {
              sendJson(res, 400, { error: 'points_visit_required', message: '请刷新页面后重试' })
              return false
            }
            const receipt = siteAuth.personalPoints.spend(pointsAccount, activity, suppliedVisit)
            if (receipt.kind === 'free') return true
            // The same receipt works for JSON and progressive (NDJSON) responses.
            res.setHeader('X-Wendingtai-Points', receipt.kind)
            if (receipt.kind === 'charged') {
              res.setHeader('X-Wendingtai-Points-Remaining', String(receipt.remaining))
              return true
            }
            const { points } = receipt
            const ads = rewardedMiniAdUnitId ? Math.max(0, points.adLimit - points.adClaims) : 0
            res.setHeader('X-Wendingtai-Points-Ads', String(ads))
            sendJson(res, 429, {
              error: 'personal_points_exhausted',
              message: ads > 0
                ? '今日积分已用完，可到小程序「我的」看视频领取积分。'
                : '今日积分已用完，北京时间明天 0 点恢复。',
              points: { ...points, adEnabled: Boolean(rewardedMiniAdUnitId) },
            })
            return false
          }
          const sendPointData = (data: unknown) => pointAccess || miniIdentity
            ? sendJson(res, 200, data)
            : sendPrivateJson(req, res, 200, data)

          const plannerUrl = new URL(url)
          plannerUrl.pathname = resolvedLocalDataPath
          if (miniIdentity && resolvedLocalDataPath.startsWith('/local-data/alliance-planner/') && !premiumUser) {
            return sendJson(res,403,{error:'membership_required',message:'请绑定有效会员账号后使用合盟规划'})
          }
          if (await plannerHandler({ req, res, url: plannerUrl, user: authUser })) return

          if (req.method === 'GET' && resolvedLocalDataPath === '/local-data/rankings') {
            const board = parseLocalRankingBoard(url.searchParams.get('board'))
            const preview = url.searchParams.get('preview') === '1'
            const summaryRanking = shouldUsePublicRankingPreview(preview, pointAccess, suppliedVisit)
            const attributeMode = parseRankingAttributeMode(url.searchParams.get('attribute'))
            const growthDays = parseRankingGrowthDays(url.searchParams.get('days'))
            // Ranking order is intentionally descending-only. Keep accepting the
            // legacy query parameter so old links cannot change the result order.
            const direction = 'desc' as const
            const sort = parseLocalRankingSort(url.searchParams.get('sort'))
            const trim = Math.max(0, Math.min(20, cleanNumber(url.searchParams.get('trim')) ?? 0))
            const selectedRealm = board === 'leader_power' || board === 'leader_bonus'
              ? parseRealmFilterKey(url.searchParams.get('realm'))
              : REALM_FILTER_ALL
            const realmDefinition = selectedRealm === REALM_FILTER_ALL
              ? null
              : getMajorRealmDefinition(selectedRealm)
            const access = resolveRankingAccess(
              summaryRanking ? undefined : pointAccess ? 'member' : authUser?.role,
              board,
              cleanText(url.searchParams.get('alliance')) || 'all',
            )
            if (!access.allowed) {
              return sendJson(res, 403, {
                error: 'membership_required',
                message: '非会员仅可查看妖盟战力榜前 10 名',
              })
            }
            if (!enforceRateLimit(req, res, REQUEST_RATE_LIMITS.rankingRead)) return
            if (preview && board === 'alliance_power') {
              // Only the ten displayed rows need a region label. Don't build
              // the full registration directory, tag ranges or mountain filters.
              const catalog = await loadCurrentRegionCatalog()
              const excludedUnionIds = [...siteAuth.excludedAllianceIds()].sort()
              const rawRows = await rankingRowsCache.getOrLoad(
                'home-alliance-power',
                JSON.stringify([getLocalRankingDataVersion(LOCAL_HISTORY_DB), excludedUnionIds]),
                () => queryLocalRankings(LOCAL_HISTORY_DB, { board, limit: access.limit, excludedUnionIds }),
              )
              const regionNames = currentRegionNameBySource(catalog)
              const rows = rawRows.map(row => ({
                ...row,
                regionName: currentRegionForGuild(catalog, row.regionId, row.unionId)?.displayName
                  || regionNames.get(row.regionId) || row.regionName,
              }))
              return sendPointData({
                board, attributeMode, direction, rows, limited: access.limited, limit: access.limit,
                sort, trim, selectedRealm, allianceTags: [], selectedAllianceTag: 'all', selectedAllianceTags: ['all'],
              })
            }
            const selectedAllianceTags = normalizeRankingAlliances(access.premium ? url.searchParams.getAll('alliance') : ['all'])
            const selectedAllianceTag = selectedAllianceTags.length === 1 ? selectedAllianceTags[0] : 'all'
            const limit = access.limit
            const [currentCatalog, mountainCatalog] = await Promise.all([
              loadCurrentRegionCatalog(),
              loadMountainCatalog(),
            ])
            const rangeRequested = url.searchParams.has('min_sid') || url.searchParams.has('max_sid')
            const selectedMountainRange = resolveRankingMountainRangeForAccess(
              access.premium,
              rangeRequested,
              url.searchParams.get('min_sid'),
              url.searchParams.get('max_sid'),
              mountainCatalog,
            )
            const resolveCurrentGuild = createCurrentRegionGuildResolver(currentCatalog)
            const regionNames = currentRegionNameBySource(currentCatalog)
            const allianceTags = siteAuth.allianceTagMap()
            const excludedUnionIds = siteAuth.excludedAllianceIds()
            const tagCatalog = new Map<string, {
              key: string
              name: string
              color: string
              count: number
              minSid: number | null
              maxSid: number | null
            }>()
            const allianceKeysByTag = new Map<string, string[]>()
            for (const [allianceKey, tag] of allianceTags) {
              if (excludedUnionIds.has(tag.unionId)) continue
              const key = `${tag.tagName}\u001f${tag.tagColor.toLocaleLowerCase()}`
              const current = tagCatalog.get(key)
              const regionId = Number(allianceKey.split(':', 1)[0])
              const bounds = resolveCurrentGuild(regionId, tag.unionId)
              const minSid = bounds?.minSid ?? null
              const maxSid = bounds?.maxSid ?? null
              tagCatalog.set(key, {
                key,
                name: tag.tagName,
                color: tag.tagColor,
                count: (current?.count || 0) + 1,
                minSid: minSid == null
                  ? current?.minSid ?? null
                  : Math.min(current?.minSid ?? minSid, minSid),
                maxSid: maxSid == null
                  ? current?.maxSid ?? null
                  : Math.max(current?.maxSid ?? maxSid, maxSid),
              })
              const keys = allianceKeysByTag.get(key) || []
              keys.push(allianceKey)
              allianceKeysByTag.set(key, keys)
            }
            const excludedKeys = new Set<string>()
            for (const alliance of await loadRegistrationAlliances(true)) {
              if (excludedUnionIds.has(alliance.unionId)) {
                excludedKeys.add(`${alliance.regionId}:${alliance.unionId}`)
              }
            }
            const rangeNeedsFilter = Boolean(selectedMountainRange)
              && !isFullRankingMountainRange(selectedMountainRange!, mountainCatalog)
            const rankingIdentities = rangeNeedsFilter
              ? queryRankingAllianceIdentities(LOCAL_HISTORY_DB)
              : []
            if (rangeNeedsFilter) {
              // Registration identities can be projected onto current IDs;
              // ranking SQL uses the original source IDs. Add hidden exclusions
              // in that exact ranking identity space before intersecting filters.
              for (const identity of rankingIdentities) {
                if (excludedUnionIds.has(identity.unionId)) {
                  excludedKeys.add(`${identity.regionId}:${identity.unionId}`)
                }
              }
            }
            const baseAllianceFilter = buildRankingAllianceFilter(
              selectedAllianceTags,
              allianceKeysByTag,
              allianceTags.keys(),
              excludedKeys,
            )
            const mountainFilter = rangeNeedsFilter
              ? buildRankingMountainRangeFilter(
                  rankingIdentities,
                  mountainCatalog,
                  selectedMountainRange!,
                  (sourceRegionId, unionId) => resolveCurrentGuild(sourceRegionId, unionId),
                )
              : undefined
            const allianceFilter = intersectRankingAllianceFilters(baseAllianceFilter, mountainFilter)
            const rankingCacheKey = JSON.stringify({
              attributeMode,
              direction,
              board,
              growthDays,
              sort,
              trim,
              permission: access.limited ? 'limited' : 'full',
              limit,
              realm: selectedRealm,
              mountainRange: selectedMountainRange ?? null,
              catalog: rankingCatalogIdentity(currentCatalog),
              allianceFilter: allianceFilter
                ? { mode: allianceFilter.mode, keys: [...allianceFilter.keys].sort() }
                : null,
            })
            const rankingRows = await rankingRowsCache.getOrLoad(
              rankingCacheKey,
              getLocalRankingDataVersion(LOCAL_HISTORY_DB),
              () => queryLocalRankings(LOCAL_HISTORY_DB, {
                attributeMode,
                direction,
                board,
                growthDays,
                sort,
                trim,
                limit,
                regionNames,
                allianceFilter,
                levelRange: realmDefinition
                  ? { minLevel: realmDefinition.minLevel, maxLevel: realmDefinition.maxLevel }
                  : undefined,
              }),
            )
            const rows = rankingRows.map((row) => {
              const tag = allianceTags.get(`${row.regionId}:${row.unionId}`)
              const taggedRow = {
                ...row,
                regionName: resolveCurrentGuild(row.regionId, row.unionId)?.displayName
                  || row.regionName,
                allianceTag: tag ? { name: tag.tagName, color: tag.tagColor } : null,
              }
              return 'playerId' in taggedRow
                ? {
                    ...taggedRow,
                    playerId: publicMemberId(taggedRow.regionId, taggedRow.unionId, taggedRow.playerId),
                  }
                : taggedRow
            })
            if (!summaryRanking && rows.length && !spend('rankings')) return
            return sendPointData({
              board,
              attributeMode,
              direction,
              growthDays,
              rows: rows.slice(0, 250),
              limited: access.limited,
              limit,
              sort,
              trim,
              selectedRealm,
              allianceTags: [...tagCatalog.values()].sort(compareAllianceTagRanges),
              selectedAllianceTag,
              selectedAllianceTags,
              mountains: mountainCatalog,
              selectedMountainRange,
            })
          }

          if (req.method === 'GET' && resolvedLocalDataPath === '/local-data/status') {
            if (url.searchParams.get('home') === '1') {
              const crossTop = await loadCrossTop()
              const fallbackLastUpdated = crossTop.createdAt
                ? crossTop.createdAt
                : queryLocalCatalogStats(LOCAL_HISTORY_DB).lastUpdated
              return sendPrivateJson(req, res, 200, {
                catalog: buildHomeCatalogSummary(crossTop, fallbackLastUpdated),
              })
            }
            const statusBase = await loadLocalStatusBase()
            const accountCount = authUser?.role === 'admin'
              ? (await loadStoredAccounts()).length
              : 0
            return sendPrivateJson(req, res, 200, {
              ok: true,
              guild: authUser ? statusBase.guild : {
                id: 0,
                name: '',
                memberCount: 0,
                totalPower: '0',
                lastUpdated: '',
              },
              crossTop: statusBase.crossTop,
              coverage: statusBase.coverage,
              catalog: statusBase.catalog,
              accountCount,
            })
          }

          if (req.method === 'GET' && resolvedLocalDataPath === '/local-data/compare') {
            if (!premiumAllowed && !pointAccess) {
              return sendJson(res, authUser || miniIdentity ? 403 : 401, {
                error: 'points_account_required', message: '请通过微信登录，或绑定当前网站账号',
              })
            }
            const keys = url.searchParams.getAll('player')
            if (keys.length < 2 || keys.length > 4 || new Set(keys).size !== keys.length) {
              return sendJson(res, 400, { error: 'invalid_comparison', message: '请选择 2 至 4 位不同的玩家' })
            }
            const targets = keys.map(key => /^(\d+)\/([A-Za-z0-9._~-]{1,128})\/([A-Za-z0-9._~-]{1,128})$/.exec(key))
            if (targets.some(target => !target || !Number.isSafeInteger(Number(target[1])) || Number(target[1]) < 1 || !isMemberPublicId(target[3]))) {
              return sendJson(res, 400, { error: 'invalid_comparison', message: '对比对象无效' })
            }
            if (!enforceRateLimit(req, res, REQUEST_RATE_LIMITS.ownGuildTrendRead)) return
            const guilds = new Map<string, ReturnType<typeof loadOwnedCrossGuild>>()
            const rows = await Promise.all(targets.map(async (target) => {
              const [, region, unionId, memberId] = target!
              const regionId = Number(region)
              const guildKey = `${regionId}/${unionId}`
              let pending = guilds.get(guildKey)
              if (!pending) {
                pending = loadOwnedCrossGuild(regionId, unionId)
                guilds.set(guildKey, pending)
              }
              const data = await pending
              if (!data) return null
              const member = data.members.find(row => [regionId, data.guild.region_id].some(id => (
                memberPublicIdMatches(MEMBER_PUBLIC_ID_SECRET, memberId, id, unionId, String(row.id))
              )))
              if (!member) return null
              return { member: { ...member, id: memberId }, guildName: data.guild.name, capturedAt: data.meta.attrsCreatedAt }
            }))
            if (rows.some(row => !row)) return sendJson(res, 404, { error: 'member_not_found', message: '部分玩家已不在最新成员列表中' })
            const activity = `compare:${createHash('sha256').update(JSON.stringify([...keys].sort())).digest('hex')}`
            if (!spend(activity)) return
            return sendJson(res, 200, { rows })
          }

          if (!authUser && !miniIdentity) {
            return sendJson(res, 401, {
              ok: false,
              error: 'authentication_required',
              message: '请登录后访问',
            })
          }
          const miniSimulation = miniIdentity && pointAccess && resolvedLocalDataPath === '/local-data/cross/merge-simulation'
          if (!authUser && !miniSimulation && !(pointAccess && req.method === 'GET' && isPointsReadPath(resolvedLocalDataPath))) {
            return sendJson(res, 403, {
              ok: false,
              error: 'membership_required',
              message: '绑定网站账号并开通会员后访问',
            })
          }
          if (pathname.startsWith('/local-admin') && (!browserAdmin || authUser?.role !== 'admin')) {
            return sendJson(res, 403, {
              ok: false,
              error: 'admin_required',
              message: '需要管理员权限',
            })
          }

          if (await guildOverviewRouteHandler({ req, res, pathname, user: miniIdentity ? null : cookieUser })) return

          if (req.method === 'GET' && resolvedLocalDataPath === '/local-data/jiuyou') {
            if (!premiumAllowed && !pointAccess) {
              return sendJson(res, 403, {
                error: 'membership_required',
                message: '会员可查看九幽分组',
              })
            }
            const zoneText = cleanText(url.searchParams.get('zone'))
            const halfText = cleanText(url.searchParams.get('half'))
            const eventMonth = cleanText(url.searchParams.get('eventMonth'))
            const weekIndexText = cleanText(url.searchParams.get('weekIndex'))
            const zone = zoneText ? cleanInteger(zoneText) : null
            const weekIndex = weekIndexText ? cleanInteger(weekIndexText) : null
            if (zoneText && (zone == null || zone < 1 || zone > JIUYOU_ZONE_COUNT)) {
              return sendJson(res, 400, { error: 'invalid_zone', message: '战区编号无效' })
            }
            if (halfText && halfText !== 'upper' && halfText !== 'lower' && halfText !== 'final') {
              return sendJson(res, 400, { error: 'invalid_half', message: '分组范围无效' })
            }
            if (eventMonth && !/^\d{4}-\d{2}$/.test(eventMonth)) {
              return sendJson(res, 400, { error: 'invalid_event_month', message: '九幽月份无效' })
            }
            if (weekIndexText && (weekIndex == null || weekIndex < 1 || weekIndex > 4)) {
              return sendJson(res, 400, { error: 'invalid_week_index', message: '九幽周次无效' })
            }
            const viewText = cleanText(url.searchParams.get('view'))
            const groupText = cleanText(url.searchParams.get('group'))
              || cleanText(url.searchParams.get('groupLabel'))
            const storeVersion = await jiuyouCaptureStoreVersion()
            const snapshots = await loadCrossSnapshots()
            const excludedUnionIds = siteAuth.excludedAllianceIds()
            const scopeKey = [
              storeVersion,
              crossSnapshotCacheKey(snapshots),
              [...excludedUnionIds].sort().join(','),
              eventMonth,
              weekIndex ?? '',
              zoneText,
              halfText,
              groupText,
              viewText,
              viewText === 'power' && zone != null
                ? `${await fileVersion(LOCAL_HISTORY_DB)}~${await fileVersion(LOCAL_MOUNTAIN_CATALOG_FILE)}`
                : '',
            ].join('|')
            let result = lookupJiuyouPublicPage(storeVersion, scopeKey)
            if (!result) {
              const [store, regions] = await Promise.all([
                loadJiuyouCaptureStore(),
                loadRoutingRegions(),
              ])
              const guildPathResolver = createJiuyouGuildPathResolver(
                regions,
                snapshots,
                excludedUnionIds,
              )
              const periodFilter = {
                eventMonth: eventMonth || undefined,
                weekIndex: weekIndex ?? undefined,
              }
              const navigation = buildJiuyouPublicNavigation(store.captures, periodFilter)
              const base = {
                capture: buildJiuyouPublicCapture(store.captures, {
                  ...periodFilter,
                  zone: zone ?? undefined,
                  half: halfText === 'upper' || halfText === 'lower' || halfText === 'final' ? halfText : undefined,
                  group: groupText || undefined,
                }, { guildPathResolver }),
                navigation,
                monthly: buildJiuyouMonthlyBoard(
                  store.captures,
                  navigation.eventMonth || undefined,
                  { guildPathResolver },
                ),
              }
              if (zone != null && viewText === 'power') {
                const [currentCatalog, mountainCatalog] = await Promise.all([
                  loadCurrentRegionCatalog(),
                  loadMountainCatalog(),
                ])
                const regionIdsByUnion = new Map<string, number[]>()
                for (const identity of queryRankingAllianceIdentities(LOCAL_HISTORY_DB)) {
                  const list = regionIdsByUnion.get(identity.unionId)
                  if (list) list.push(identity.regionId)
                  else regionIdsByUnion.set(identity.unionId, [identity.regionId])
                }
                const resolveCurrentGuild = createCurrentRegionGuildResolver(currentCatalog)
                const zonePower = buildJiuyouZonePowerBoard(store.captures, {
                  zone,
                  eventMonth: navigation.eventMonth || eventMonth || undefined,
                  guildPathResolver: (unionId) => guildPathResolver(unionId),
                  resolveUnionRegionBounds: (unionId) => {
                    for (const regionId of regionIdsByUnion.get(unionId) || []) {
                      const resolved = resolveCurrentGuild(regionId, unionId)
                      if (resolved && (resolved.minSid != null || resolved.maxSid != null)) return resolved
                    }
                    const indexed = currentCatalog.currentByUnionId?.get(unionId)
                    return indexed && (indexed.minSid != null || indexed.maxSid != null) ? indexed : null
                  },
                  mountainNames: mountainCatalog.names,
                })
                const publicBoard = zonePower && {
                  ...zonePower,
                  rows: zonePower.rows.map(({ rank, name, power, tier, groupLabel, half, guildPath }) => (
                    { rank, name, power, tier, groupLabel, half, guildPath }
                  )),
                }
                result = { ...base, zonePower: publicBoard }
              } else if (viewText === 'forecast') {
                const forecast = base.capture && (!halfText || halfText === base.capture.half)
                  && (!zone || base.capture.zone === zone)
                  ? readGroupForecast(LOCAL_JIUYOU_DATABASE, store.captures, base.capture, guildPathResolver)
                  : null
                result = { ...base, forecast }
              } else {
                result = base
              }
              rememberJiuyouPublicPage(storeVersion, scopeKey, result)
            }
            if ((result.capture || result.navigation.rows.length || result.monthly.rows.length) && !spend('jiuyou')) return
            return sendPointData(result)
          }

          if (req.method === 'GET' && pathname === '/local-data/jiuyou/discussions') {
            if (!premiumUser) {
              return sendJson(res, 403, {
                error: 'membership_required',
                message: '会员可查看九幽分组讨论',
              })
            }
            const scope = parseJiuyouDiscussionScope({
              eventMonth: url.searchParams.get('eventMonth'),
              weekIndex: url.searchParams.get('weekIndex'),
              zone: url.searchParams.get('zone'),
              half: url.searchParams.get('half'),
              groupLabel: url.searchParams.get('groupLabel') || url.searchParams.get('group'),
            })
            const store = await loadJiuyouCaptureStore()
            assertPublishedJiuyouDiscussionScope(store, scope)
            return sendJson(res, 200, siteAuth.listJiuyouDiscussion(premiumUser, scope))
          }

          if (req.method === 'GET' && pathname === '/local-data/jiuyou/predictions') {
            if (!premiumUser) {
              return sendJson(res, 403, {
                error: 'membership_required',
                message: '会员可查看九幽胜负预测',
              })
            }
            const scope = parseJiuyouDiscussionScope({
              eventMonth: url.searchParams.get('eventMonth'),
              weekIndex: url.searchParams.get('weekIndex'),
              zone: url.searchParams.get('zone'),
              half: url.searchParams.get('half'),
              groupLabel: url.searchParams.get('groupLabel') || url.searchParams.get('group'),
            })
            const store = await loadJiuyouCaptureStore()
            const factionLabels = publishedJiuyouPredictionFactions(store, scope)
            return sendJson(res, 200, siteAuth.listJiuyouPredictions(premiumUser, scope, factionLabels))
          }

          if ((req.method === 'POST' || req.method === 'DELETE') && pathname === '/local-data/jiuyou/predictions') {
            if (!premiumUser) {
              return sendJson(res, 403, {
                error: 'membership_required',
                message: '会员可参与九幽胜负预测',
              })
            }
            if (!enforceRateLimit(req, res, REQUEST_RATE_LIMITS.jiuyouPrediction)) return
            const input = await readRequestJson(req)
            const scope = parseJiuyouDiscussionScope(input)
            const store = await loadJiuyouCaptureStore()
            const factionLabels = publishedJiuyouPredictionFactions(store, scope)
            const prediction = req.method === 'POST'
              ? siteAuth.setJiuyouPrediction(premiumUser, scope, input.factionLabel, factionLabels)
              : siteAuth.clearJiuyouPrediction(premiumUser, scope, factionLabels)
            auditRequest(req, 'jiuyou_prediction_updated', true, {
              eventMonth: scope.eventMonth,
              weekIndex: scope.weekIndex,
              zone: scope.zone,
              half: scope.half,
              groupLabel: scope.groupLabel,
              action: req.method === 'POST' ? 'set' : 'clear',
            }, authUser)
            return sendJson(res, 200, prediction)
          }

          if (req.method === 'POST' && pathname === '/local-data/jiuyou/discussions/topics') {
            if (!premiumUser) {
              return sendJson(res, 403, {
                error: 'membership_required',
                message: '会员可发布九幽讨论',
              })
            }
            if (!enforceRateLimit(req, res, REQUEST_RATE_LIMITS.jiuyouDiscussionTopic)) return
            const input = await readRequestJson(req)
            const scope = parseJiuyouDiscussionScope(input)
            const store = await loadJiuyouCaptureStore()
            assertPublishedJiuyouDiscussionScope(store, scope)
            const created = siteAuth.createJiuyouDiscussionTopic(premiumUser, scope, input)
            auditRequest(req, 'jiuyou_discussion_topic_created', true, {
              eventMonth: scope.eventMonth,
              weekIndex: scope.weekIndex,
              zone: scope.zone,
              half: scope.half,
              groupLabel: scope.groupLabel,
              topicId: created.id,
            }, authUser)
            return sendJson(res, 201, {
              ok: true,
              discussion: siteAuth.listJiuyouDiscussion(premiumUser, scope),
            })
          }

          const jiuyouDiscussionLikeMatch = pathname.match(/^\/local-data\/jiuyou\/discussions\/topics\/(\d+)\/like$/)
          if (jiuyouDiscussionLikeMatch && (req.method === 'POST' || req.method === 'DELETE')) {
            if (!premiumUser) {
              return sendJson(res, 403, {
                error: 'membership_required',
                message: '会员可点赞九幽讨论',
              })
            }
            if (!enforceRateLimit(req, res, REQUEST_RATE_LIMITS.jiuyouDiscussionLike)) return
            const topicId = Number(jiuyouDiscussionLikeMatch[1])
            const scope = siteAuth.jiuyouDiscussionTopicScope(premiumUser, topicId)
            const store = await loadJiuyouCaptureStore()
            assertPublishedJiuyouDiscussionScope(store, scope)
            const updated = siteAuth.setJiuyouDiscussionTopicLiked(premiumUser, topicId, req.method === 'POST')
            auditRequest(req, 'jiuyou_discussion_topic_liked', true, {
              topicId,
              liked: updated.liked,
            }, authUser)
            return sendJson(res, 200, {
              ok: true,
              discussion: siteAuth.listJiuyouDiscussion(premiumUser, scope),
            })
          }

          const jiuyouDiscussionReplyMatch = pathname.match(/^\/local-data\/jiuyou\/discussions\/topics\/(\d+)\/replies$/)
          if (jiuyouDiscussionReplyMatch && req.method === 'POST') {
            if (!premiumUser) {
              return sendJson(res, 403, {
                error: 'membership_required',
                message: '会员可回复九幽讨论',
              })
            }
            if (!enforceRateLimit(req, res, REQUEST_RATE_LIMITS.jiuyouDiscussionReply)) return
            const topicId = Number(jiuyouDiscussionReplyMatch[1])
            const scope = siteAuth.jiuyouDiscussionTopicScope(premiumUser, topicId)
            const store = await loadJiuyouCaptureStore()
            assertPublishedJiuyouDiscussionScope(store, scope)
            const input = await readRequestJson(req)
            const created = siteAuth.createJiuyouDiscussionReply(premiumUser, topicId, input)
            auditRequest(req, 'jiuyou_discussion_reply_created', true, {
              topicId,
              replyId: created.id,
            }, authUser)
            return sendJson(res, 201, {
              ok: true,
              discussion: siteAuth.listJiuyouDiscussion(premiumUser, scope),
            })
          }

          const jiuyouDiscussionDeleteMatch = pathname.match(/^\/local-data\/jiuyou\/discussions\/(topics|replies)\/(\d+)$/)
          if (jiuyouDiscussionDeleteMatch && req.method === 'DELETE') {
            if (!premiumUser) {
              return sendJson(res, 403, {
                error: 'membership_required',
                message: '会员可管理自己的九幽讨论',
              })
            }
            if (!enforceRateLimit(req, res, REQUEST_RATE_LIMITS.jiuyouDiscussionDelete)) return
            const kind: JiuyouDiscussionEntryKind = jiuyouDiscussionDeleteMatch[1] === 'topics' ? 'topic' : 'reply'
            const entryId = Number(jiuyouDiscussionDeleteMatch[2])
            const deleted = siteAuth.deleteJiuyouDiscussionEntry(premiumUser, kind, entryId)
            auditRequest(req, 'jiuyou_discussion_entry_deleted', true, { kind, entryId }, authUser)
            return sendJson(res, 200, {
              ok: true,
              discussion: siteAuth.listJiuyouDiscussion(premiumUser, deleted.scope),
            })
          }

          if (
            pathname.startsWith('/local-data/guild/')
            && pathname !== '/local-data/guild/trends'
            && !(req.method === 'GET' && pathname === '/local-data/guild/supreme-lines')
            && !canReadLegacyLocalGuild(cookieUser)
          ) {
            return sendJson(res, 403, {
              ok: false,
              error: 'admin_required',
              message: '固定本地妖盟数据仅管理员可访问',
            })
          }

          if (req.method === 'GET' && pathname === '/local-data/guild/current') {
            const data = await loadLocalGuildData()
            return sendJson(res, 200, { guild: data.guild, meta: data.meta })
          }

          if (req.method === 'GET' && pathname === '/local-data/guild/members') {
            if (!premiumAllowed) return sendJson(res, 403, { error: 'membership_required', message: '会员可查看成员数据' })
            const data = protectGuildMemberIds(await loadLocalGuildData())
            return sendJson(res, 200, { rows: data.members, meta: data.meta })
          }

          if (req.method === 'GET' && pathname === '/local-data/guild/departed-members') {
            if (!premiumAllowed) return sendJson(res, 403, { error: 'membership_required', message: '会员可查看退盟记录' })
            const data = protectGuildMemberIds(await loadLocalGuildData())
            return sendJson(res, 200, { rows: data.departed, meta: data.meta })
          }

          if (req.method === 'GET' && pathname === '/local-data/guild/member-changes') {
            if (!premiumAllowed) return sendJson(res, 403, { error: 'membership_required', message: '会员可查看成员变化' })
            const data = await loadLocalGuildData()
            return sendJson(res, 200, data.changes)
          }

          if (req.method === 'GET' && pathname === '/local-data/guild/power-history') {
            if (!premiumAllowed) return sendJson(res, 403, { error: 'membership_required', message: '会员可查看战力历史' })
            const data = await loadLocalGuildData()
            return sendJson(res, 200, { rows: data.history, meta: data.meta })
          }

          if (req.method === 'GET' && resolvedLocalDataPath === '/local-data/guild/trends') {
            const miniTrendUser = pathname === '/api/mini/data/guild/trends'
              && miniIdentity?.bound && !miniIdentity.reviewAccess ? miniBoundUser : null
            const trendUser = miniTrendUser ?? authUser
            if (!pointAccess && (!trendUser || !hasPremiumAccess(trendUser.role))) {
              return sendJson(res, 403, { error: 'membership_required', message: '会员可查看妖盟趋势' })
            }
            const allowMiniMemberTarget = pointAccess || miniTrendUser?.role === 'member'
            const requestedRegionId = cleanText(url.searchParams.get('regionId'))
            const requestedUnionId = cleanText(url.searchParams.get('unionId'))
            const view = url.searchParams.get('view') === 'bonus' ? 'bonus' : 'power'
            const explicitTarget = url.searchParams.has('regionId') || url.searchParams.has('unionId')
            const isMiniTrendRequest = pathname === '/api/mini/data/guild/trends'
            let requestedTargetRegionId: number
            let unionId: string
            if (explicitTarget && !isMiniTrendRequest) {
              requestedTargetRegionId = Number(requestedRegionId)
              unionId = requestedUnionId
              if (url.searchParams.getAll('regionId').length !== 1
                || url.searchParams.getAll('unionId').length !== 1
                || !/^[1-9]\d*$/.test(requestedRegionId)
                || !Number.isSafeInteger(requestedTargetRegionId)
                || !/^[1-9]\d{0,31}$/.test(unionId)) {
                return sendJson(res, 400, { error: 'invalid_guild_target', message: '请同时提供有效的区服和妖盟' })
              }
            } else {
              const target = resolveGuildTrendTarget(trendUser ?? { role: 'user', region_id: 0, union_id: '' }, {
                regionId: requestedRegionId,
                unionId: requestedUnionId,
              }, { allowMiniMemberTarget, allowPointsTarget: pointAccess })
              if (!target.ok) return sendJson(res, target.status, { error: target.error, message: target.message })
              requestedTargetRegionId = target.regionId
              unionId = target.unionId
            }
            const targetIdentity = await resolveOwnedCrossGuildIdentity(requestedTargetRegionId, unionId)
            if (!targetIdentity || ((!isMiniTrendRequest || pointAccess) && trendUser?.role !== 'admin' && siteAuth.excludedAllianceIds().has(unionId))) {
              return sendJson(res, 404, { error: 'guild_not_found', message: '未找到本机采集的妖盟详情' })
            }
            const regionId = targetIdentity.canonicalRegionId
            const accessRegionIds = resolvedGuildRegionIds(requestedTargetRegionId, targetIdentity, regionId)
            if (isMiniTrendRequest && !allowMiniMemberTarget && !accessRegionIds.some((candidateRegionId) => (
              canReadGuildTrends(trendUser, candidateRegionId, unionId)
            ))) {
              return sendJson(res, 403, { error: 'own_guild_required', message: '仅可查看自己的妖盟趋势' })
            }
            const month = cleanText(url.searchParams.get('month'))
            if (month && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
              return sendJson(res, 400, { error: 'invalid_month', message: '月份格式应为 YYYY-MM' })
            }
            const startDate = cleanText(url.searchParams.get('startDate'))
            const endDate = cleanText(url.searchParams.get('endDate'))
            const isIsoDate = (value: string) => {
              const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
              if (!match) return false
              const [year, monthIndex, day] = match.slice(1).map(Number)
              const date = new Date(Date.UTC(year, monthIndex - 1, day))
              return date.getUTCFullYear() === year
                && date.getUTCMonth() === monthIndex - 1
                && date.getUTCDate() === day
            }
            if (Boolean(startDate) !== Boolean(endDate)) {
              return sendJson(res, 400, { error: 'incomplete_date_range', message: '开始日期和结束日期需同时提供' })
            }
            if ((startDate && !isIsoDate(startDate)) || (endDate && !isIsoDate(endDate))) {
              return sendJson(res, 400, { error: 'invalid_date_range', message: '日期格式应为 YYYY-MM-DD' })
            }
            if (startDate && endDate && startDate > endDate) {
              return sendJson(res, 400, { error: 'invalid_date_range', message: '开始日期不能晚于结束日期' })
            }
            if (!enforceRateLimit(req, res, REQUEST_RATE_LIMITS.ownGuildTrendRead)) return
            const result = await loadUnionMonthlyTrendFromRegions(accessRegionIds, unionId, {
              view,
              month,
              startDate,
              endDate,
            })
            if (Number(result.memberCount) > 0 && !spend(`trend:${regionId}:${unionId}`)) return
            return sendJson(res, 200, result)
          }

          if (req.method === 'GET' && pathname === '/local-data/guild/supreme-prediction') {
            if (!premiumAllowed) return sendJson(res, 403, { error: 'membership_required', message: '会员可查看至尊预测' })
            const data = await loadLocalGuildData()
            return sendJson(res, 200, data.supreme)
          }

          if (req.method === 'GET' && resolvedLocalDataPath === '/local-data/guild/supreme-lines') {
            const miniSupreme = pathname === '/api/mini/data/guild/supreme-lines'
            if (miniSupreme ? !miniIdentity?.bound || !hasPremiumAccess(miniBoundUser?.role) : !premiumAllowed) {
              return sendJson(res, 403, { error: 'membership_required', message: '会员可查看至尊预测' })
            }
            if (!enforceRateLimit(req, res, REQUEST_RATE_LIMITS.ownGuildTrendRead)) return
            const target = parseSupremeGuildQuery(url.searchParams)
            if (!target || (miniSupreme && target.kind !== 'cross')) return sendJson(res, 400, { error: 'invalid_guild', message: '跨服和妖盟标识必须同时有效' })
            if (target.kind === 'cross') {
              const [catalog, identity] = await Promise.all([
                loadSupremeRegionCatalog(), resolveOwnedCrossGuildIdentity(target.regionId, target.unionId),
              ])
              if (!identity || siteAuth.excludedAllianceIds().has(target.unionId)) {
                return sendJson(res, 404, { message: '未找到本机采集的妖盟详情' })
              }
              const currentRegion = currentRegionForGuild(catalog, identity.canonicalRegionId, target.unionId,
                cleanInteger(identity.union.serverId))
              return sendJson(res, 200, await readInferredSupremeLines(catalog,selectSupremeScope(currentRegion)))
            }
            if (!canReadLegacyLocalGuild(cookieUser)) {
              return sendJson(res, 403, { error: 'admin_required', message: '固定本地妖盟数据仅管理员可访问' })
            }
            const [catalog, { meta }] = await Promise.all([loadSupremeRegionCatalog(), loadLocalGuildData()])
            const scope = selectLegacySupremeScope(catalog.regions, String(meta.unionId ?? ''), cleanInteger(meta.serverId))
            return sendJson(res, 200, await readInferredSupremeLines(catalog,scope))
          }

          const localMemberHistoryMatch = pathname.match(/^\/local-data\/guild\/member\/([^/]+)\/history$/)
          if (req.method === 'GET' && localMemberHistoryMatch) {
            if (!premiumAllowed) return sendJson(res, 403, { error: 'membership_required', message: '会员可查看成员历史' })
            if (!isMemberPublicId(decodeURIComponent(localMemberHistoryMatch[1]))) {
              return sendJson(res, 404, { error: 'member_not_found', message: '未找到成员' })
            }
            return sendJson(res, 200, { rows: [] })
          }

          if (req.method === 'GET' && pathname === '/local-data/cross/top') {
            if (!browserAdmin) {
              return sendJson(res, 403, { error: 'admin_required', message: '原始跨服数据仅管理员可读取' })
            }
            const crossTop = await loadCrossTop()
            return sendJson(res, 200, crossTop)
          }

          if (req.method === 'GET' && resolvedLocalDataPath === '/local-data/search') {
            if (!premiumAllowed && !pointAccess) {
              return sendJson(res, 403, { error: 'membership_required', message: '会员可使用搜索功能' })
            }
            const query = cleanText(url.searchParams.get('q'))
            if (url.searchParams.get('batch') === '1') {
              const catalog = await loadPlayerServerCatalog()
              try { return sendJson(res, 200, resolvePlayerServerBatch(url.searchParams.get('text') || '', catalog)) }
              catch (error) { return sendJson(res, 400, { message: error instanceof Error ? error.message : '区服列表无效' }) }
            }
            if (url.searchParams.get('options') === '1') {
              const catalog = await loadPlayerServerCatalog()
              const rows = query ? matchPlayerServers(query, catalog) : catalog
              const selected = (url.searchParams.get('ids') || '').split(',').slice(0, 200).map(Number)
              return sendJson(res, 200, { servers: rows.slice(0, 80), selectedServers: catalog.filter(row => selected.includes(row.id)), total: rows.length })
            }
            let filters: MemberSearchFilters
            try { filters = parseMemberSearchFilters(url.searchParams.get('filters') || '{}') }
            catch (error) { return sendJson(res, 400, { message: error instanceof Error ? error.message : '筛选条件无效' }) }
            const scope = cleanLocalSearchScope(url.searchParams.get('scope'))
            const selection = url.searchParams.get('selection') === '1'
            const limit = cleanLocalSearchLimit(url.searchParams.get('limit'))
            const offset = Math.min(100000, Math.max(0, Math.floor(Number(url.searchParams.get('offset')) || 0)))
            if (selection) {
              if (!query) return sendJson(res, 200, { q: '', scope, alliances: [], members: [], regions: [] })
              if (!enforceRateLimit(req, res, REQUEST_RATE_LIMITS.rankingRead)) return
              const result = await loadLocalSearch(query, scope === 'alliances' ? 'alliances' : 'members', limit)
              return sendJson(res, 200, { ...result, members: result.members.map(row => ({
                playerId: row.playerId, regionId: row.regionId, regionName: row.regionName, unionId: row.unionId,
                unionName: row.unionName, name: row.name, serverId: row.serverId, serverLabel: row.serverLabel,
                power: row.power, roleLevel: row.roleLevel,
              })) })
            }
            if (pointAccess) {
              if (!enforceRateLimit(req, res, REQUEST_RATE_LIMITS.rankingRead)) return
              // Meter before returning any result, including the first progressive batch.
              const result = await loadLocalSearch(query, scope, limit, filters, offset)
              const hasResults = result.members.length || result.alliances.length || result.regions.length
              if (hasResults && !spend(searchActivity(query, filters))) return
              if (url.searchParams.get('stream') === '1') {
                return sendJsonLineStream(res, async emit => {
                  await emit({ type: 'meta', q: query, scope, offset, limit })
                  await emit({ type: 'regions', rows: result.regions })
                  await emit({ type: 'alliances', rows: result.alliances })
                  await emit({ type: 'members', rows: result.members })
                  await emit({ type: 'member-total', total: result.memberTotal ?? result.members.length })
                })
              }
              return sendJson(res, 200, result)
            }
            if (url.searchParams.get('stream') === '1') {
              return sendJsonLineStream(res, async (emit, signal) => {
                await loadLocalSearch(query, scope, limit, filters, offset, { emit, signal })
              })
            }
            const result = await loadLocalSearch(query, scope, limit, filters, offset)
            return sendJson(res, 200, result)
          }

          if (resolvedLocalDataPath === '/local-data/cross/merge-simulation') {
            if (!premiumAllowed && !pointAccess) return sendJson(res,403,{message:'需要会员或个人积分权限'})
            if (req.method !== 'GET' && req.method !== 'POST') return sendJson(res,405,{message:'请求方式无效'})
            if (!enforceRateLimit(req,res,REQUEST_RATE_LIMITS.ownGuildTrendRead)) return
            const ids = ['regionId','peerId'].map(key => url.searchParams.getAll(key))
            if (ids.some(parts => parts.length!==1 || !/^[1-9]\d*$/.test(parts[0]) || !Number.isSafeInteger(Number(parts[0])))) {
              return sendJson(res,400,{message:'请选择有效的合区位面'})
            }
            const selection = req.method==='POST' ? simulationRequest(await readRequestJson(req,16384)) : null
            if (req.method==='POST' && !selection) return sendJson(res,400,{message:'请选择有效的模拟成员'})
            const controller = new AbortController()
            const abort = () => controller.abort()
            res.once('close',abort)
            try {
              const roster = await loadSimulation(Number(ids[0][0]),Number(ids[1][0]),controller.signal,premiumAllowed || Boolean(selection))
              if (controller.signal.aborted || res.destroyed) return
              if (!roster) return sendJson(res,409,{message:'暂时无法核对两个位面的范围或名册，请稍后重新载入。'})
              const result = simulationResponse(roster,premiumAllowed,selection,spend)
              if (result === false) return
              if (result === 'empty') return sendJson(res,422,{message:'所选成员暂无评级和属性数据，本次未扣积分。'})
              if (!result) return sendJson(res,409,{message:'成员名单已更新，请重新载入名单。'})
              res.setHeader('Cache-Control','private, no-store')
              return sendJson(res,200,result)
            } catch {
              if (!controller.signal.aborted && !res.destroyed) return sendJson(res,503,{message:'模拟数据暂时不可用，请稍后重试。'})
              return
            } finally { res.removeListener('close',abort) }
          }

          if (req.method === 'GET' && resolvedLocalDataPath === '/local-data/cross/regions') {
            if (!premiumAllowed && !pointsAccount) {
              return sendJson(res, 403, { error: 'membership_required', message: '会员可查看跨服数据' })
            }
            const returnAll = url.searchParams.get('all') === '1'
            if (returnAll && !enforceRateLimit(req, res, REQUEST_RATE_LIMITS.crossRegionsFull)) return
            const query = cleanText(url.searchParams.get('q')).toLocaleLowerCase()
            const sidMinRaw = cleanNumber(url.searchParams.get('sid_min'))
            const sidMaxRaw = cleanNumber(url.searchParams.get('sid_max'))
            const offset = Math.max(0, Math.floor(cleanNumber(url.searchParams.get('offset')) ?? 0))
            const limit = Math.min(100, Math.max(1, Math.floor(cleanNumber(url.searchParams.get('limit')) ?? 24)))
            const { rows: allRows, mountains, mergeRegions, projection } = await loadOwnedCrossRegions()
            // Use the same order as the website before mini pagination or filtering.
            const pairs = localDataPath ? mergePreviews(allRows) : null
            if (pairs && url.searchParams.has('pairId')) {
              const pair = pairs.get(Number(url.searchParams.get('pairId')))
              if (!pair) return sendJson(res,404,{message:'合区范围已更新，请刷新跨服列表'})
              return sendPointData(pair)
            }
            const filteredRows = allRows.filter((row) => {
              if (sidMinRaw != null && (row.maxSid == null || row.maxSid < sidMinRaw)) return false
              if (sidMaxRaw != null && (row.minSid == null || row.minSid > sidMaxRaw)) return false
              if (
                query &&
                !row.label.toLocaleLowerCase().includes(query) &&
                !String(row.id).includes(query) &&
                !row.alliances.some(
                  (alliance) =>
                    alliance.name.toLocaleLowerCase().includes(query) || alliance.unionId.includes(query),
                )
              ) {
                return false
              }
              return true
            })
            const rows = returnAll ? filteredRows : filteredRows.slice(offset, offset + limit)
            if (pointAccess && rows.length && url.searchParams.get('search') === '1' && query && !spend(searchActivity(query))) return
            return sendPointData({
              rows: pairs ? rows.map(row=>({...row,mergePreviewLabel:pairs.get(row.id)?.label})) : rows,
              total: filteredRows.length,
              offset: returnAll ? 0 : offset,
              limit: returnAll ? filteredRows.length : limit,
              mountains,
              mergeRegions,
              projection,
            })
          }

          const ownedCrossExportMatch = resolvedLocalDataPath.match(/^\/local-data\/cross\/(\d+)\/union\/([^/]+)\/export$/)
          if (ownedCrossExportMatch && req.method === 'GET') {
            if (!premiumAllowed) return sendJson(res, 403, { error: 'membership_required', message: '会员可导出成员数据' })
            const requestedRegionId = Number(ownedCrossExportMatch[1])
            const unionId = decodeURIComponent(ownedCrossExportMatch[2])
            const identity = await resolveOwnedCrossGuildIdentity(requestedRegionId, unionId)
            const regionId = identity?.canonicalRegionId || requestedRegionId
            const accessRegionIds = resolvedGuildRegionIds(requestedRegionId, identity, regionId)
            if (!accessRegionIds.some((candidateRegionId) => (
              canExportGuildMembers(authUser, candidateRegionId, unionId)
            ))) {
              return sendJson(res, 403, {
                ok: false,
                error: 'own_guild_required',
                message: '会员只能导出自己所属妖盟的数据',
              })
            }
            if (!enforceRateLimit(req, res, REQUEST_RATE_LIMITS.crossMemberExport)) return
            const scope = parseExportScope(cleanText(url.searchParams.get('scope')))
            const [currentCatalog, routingRegions] = await Promise.all([
              loadCurrentRegionCatalog(),
              loadRoutingRegions(),
            ])
            const currentRegion = currentRegionForGuild(currentCatalog, regionId, unionId)
            let selectedRegions: CurrentRegionDefinition[]
            try {
              selectedRegions = scope === 'self'
                ? (currentRegion ? [currentRegion] : [])
                : resolveExportRegions(scope, currentRegion?.id ?? regionId, currentCatalog.regions)
            } catch (error) {
              return sendJson(res, 409, {
                ok: false,
                error: 'local_export_scope_unavailable',
                message: error instanceof Error ? error.message : String(error),
              })
            }
            const selectedCurrentIds = new Set(selectedRegions.map((region) => region.id))
            const aliasSourceIds = scope === 'self' ? [] : (await loadCrossSnapshots()).flatMap((snapshot) => {
              const physicalSourceId = snapshot.regionId
              if (physicalSourceId == null) return []
              return (snapshot.output.topUnions || []).some((union) => {
                const owner = currentRegionForGuild(currentCatalog, physicalSourceId, String(union.unionId))
                return owner != null && selectedCurrentIds.has(owner.id)
              }) ? [physicalSourceId] : []
            })
            const exportRegionIds = scope === 'self'
              ? [regionId]
              : [...new Set([...selectedRegions.flatMap((region) => region.sourceRegionIds), ...aliasSourceIds])]
            const regionById = new Map(routingRegions.map((region) => [region.id, region]))
            const scopeLabel = exportScopeLabel(scope, currentRegion?.id ?? regionId, currentCatalog.regions)
            const identityRegionIds = identity
              ? [identity.canonicalRegionId, ...identity.candidateRegionIds]
              : [regionId]
            const loaded = await Promise.all(exportRegionIds.map(async (id) => ({
              region: regionById.get(id),
              output: await loadOwnedCrossOutput(
                id,
                id === regionId ? identityRegionIds : [id],
              ),
            })))
            // A missing nominal source file is not a missing current group if
            // that group's guilds live under a historical neighbouring alias.
            // Validate coverage after identity projection, not once per raw
            // routing id. Member coverage is checked on the projected groups
            // below; this does not grant access to another union.
            const capturedCurrentIds = new Set(loaded.flatMap((item, index) => (
              (item.output?.topUnions || []).flatMap((union) => {
                const owner = currentRegionForGuild(currentCatalog, exportRegionIds[index], String(union.unionId))
                return owner ? [owner.id] : []
              })
            )))
            const missing = scope === 'self'
              ? loaded.flatMap((item, index) => item.output ? [] : [String(exportRegionIds[index])])
              : selectedRegions.filter((region) => !capturedCurrentIds.has(region.id))
                .map((region) => `${region.id}（${region.displayName || region.name}）`)
            if (missing.length) {
              return sendJson(res, 409, {
                ok: false,
                error: 'local_export_data_missing',
                message: `无法导出：以下跨区尚无系统采集数据：${missing.join('、')}`,
              })
            }
            const sourceOutputs = loaded.flatMap((item, index) => {
              const output = item.output
              if (!output) return []
              return [{
                regionId: exportRegionIds[index],
                regionName: item.region?.display_name || item.region?.name || `跨服#${exportRegionIds[index]}`,
                output,
              }]
            })
            // A source such as 900 may serve several real groups. Select the
            // standard regions first, then slice every loaded source by guild
            // identity/home server; never export the whole routing window.
            const regionSources = scope === 'self'
              ? sourceOutputs.map((source) => ({
                  ...source,
                  regionName: currentRegion?.displayName || source.regionName,
                  output: {
                    ...source.output,
                    topUnions: (source.output.topUnions || []).filter((union) => String(union.unionId) === unionId),
                    unions: (source.output.unions || []).filter((bundle) => String(bundle.union?.unionId) === unionId),
                  },
                }))
              : buildCurrentExportRegionSources(selectedRegions, sourceOutputs, currentCatalog.regions)
            const currentGuild = regionSources
              .flatMap((source) => buildExportGuilds(source.output))
              .find((guild) => guild.unionId === unionId)
            if (!currentGuild) {
              return sendJson(res, 404, {
                ok: false,
                error: 'local_export_union_missing',
                message: '当前妖盟没有可导出的成员数据，请先完成该妖盟成员采集。',
              })
            }
            const emptyRegions = regionSources.filter((item) => !buildExportGuilds(item.output).length)
            if (scope !== 'self' && emptyRegions.length) {
              return sendJson(res, 409, {
                ok: false,
                error: 'local_export_members_missing',
                message: `无法导出 ${scopeLabel}：以下跨区没有可导出的成员数据：${emptyRegions.map((item) => `${item.regionId}（${item.regionName}）`).join('、')}`,
              })
            }
            const regionPayloads = buildDeduplicatedExportRegions(regionSources)
            const body = await runPythonBinary(
              [LOCAL_CROSS_MEMBER_EXPORT_SCRIPT],
              Buffer.from(JSON.stringify({
                scope,
                generatedAt: new Date().toISOString(),
                regions: regionPayloads,
              }), 'utf8'),
            )
            const day = new Date().toISOString().slice(0, 10)
            return sendXlsx(res, body, `${currentGuild.name}-${scopeLabel}-成员战力-${day}.xlsx`)
          }

          const manualRatingBatchMatch = pathname.match(
            /^\/local-data\/cross\/(\d+)\/union\/([^/]+)\/manual-ratings\/batch$/,
          )
          if (manualRatingBatchMatch && req.method === 'POST') {
            const regionId = Number(manualRatingBatchMatch[1])
            const unionId = decodeURIComponent(manualRatingBatchMatch[2])
            if (!browserAdmin || !authUser) {
              return sendJson(res, 403, { error: 'admin_required', message: '需要管理员权限' })
            }
            const input = await readRequestJson(req)
            const rating = normalizeManualGuildRating(input.rating)
            const requestedMemberIds = Array.isArray(input.memberIds) ? input.memberIds : []
            if (rating == null || requestedMemberIds.length < 1 || requestedMemberIds.length > 100) {
              return sendJson(res, 400, { error: 'invalid_manual_rating_batch', message: '人工评级参数无效' })
            }
            const rawData = await loadOwnedCrossGuild(regionId, unionId)
            if (!rawData) {
              return sendJson(res, 404, { error: 'guild_not_found', message: '未找到本机采集的妖盟详情' })
            }
            const dataRegionId = rawData.guild.region_id
            const currentMembers = new Map(rawData.members.map((member) => [
              publicMemberId(dataRegionId, unionId, member.id),
              String(member.id),
            ]))
            const seenMemberIds = new Set<string>()
            const assignments: Array<{ playerId: string; rating: ManualGuildRating }> = []
            for (const value of requestedMemberIds) {
              const memberId = typeof value === 'string' ? value : ''
              if (!memberId || seenMemberIds.has(memberId)) {
                return sendJson(res, 400, { error: 'invalid_manual_rating_batch', message: '人工评级成员无效' })
              }
              seenMemberIds.add(memberId)
              const playerId = currentMembers.get(memberId)
              if (!playerId) {
                return sendJson(res, 404, { error: 'member_not_found', message: '成员不属于当前妖盟' })
              }
              assignments.push({ playerId, rating })
            }
            try {
              const result = siteAuth.setGuildManualRatings(authUser, dataRegionId, unionId, assignments)
              auditRequest(req, 'admin_guild_manual_ratings_changed', true, {
                regionId: dataRegionId,
                unionId,
                rating,
                matched: result.matched,
                changed: result.changed,
                unchanged: result.unchanged,
              }, authUser)
              return sendJson(res, 200, {
                ok: true,
                rating,
                matched: result.matched,
                changed: result.changed,
                unchanged: result.unchanged,
                assignments: manualGuildRatingAssignmentsForBrowser(rawData, result.assignments),
              })
            } catch (error) {
              auditRequest(req, 'admin_guild_manual_ratings_changed', false, {
                regionId: dataRegionId,
                unionId,
                reason: 'write_failed',
              }, authUser)
              return sendAuthError(res, error)
            }
          }

          const ownedCrossGuildMatch = resolvedLocalDataPath.match(/^\/local-data\/cross\/(\d+)\/union\/([^/]+)$/)
          if (ownedCrossGuildMatch && req.method === 'GET') {
            const requestedRegionId = Number(ownedCrossGuildMatch[1])
            const unionId = decodeURIComponent(ownedCrossGuildMatch[2])
            const identity = await resolveOwnedCrossGuildIdentity(requestedRegionId, unionId)
            const [rawData, currentCatalog] = await Promise.all([
              loadOwnedCrossGuild(requestedRegionId, unionId, identity),
              loadCurrentRegionCatalog(),
            ])
            if (!rawData) return sendJson(res, 404, { message: '未找到本机采集的妖盟详情' })
            const regionId = rawData.guild.region_id
            const data = protectGuildMemberIds(rawData)
            if (url.searchParams.get('selection') === '1' && (premiumAllowed || pointAccess)) {
              if (!enforceRateLimit(req, res, REQUEST_RATE_LIMITS.rankingRead)) return
              return sendJson(res, 200, {
                guild: { name: data.guild.name, region_id: regionId, union_id: unionId },
                meta: { unionId },
                members: data.members.map(row => ({ id: row.id, role_name: row.role_name, server_id: row.server_id,
                  server_label: row.server_label, latest_power: row.latest_power, role_level: row.role_level })),
              })
            }
            const accessRegionIds = resolvedGuildRegionIds(requestedRegionId, identity, regionId)
            const manualRatingManagement = browserAdmin
              ? {
                assignments: manualGuildRatingAssignmentsForBrowser(
                  rawData,
                  guildManualRatingsForRegions(accessRegionIds, unionId),
                ),
              }
              : undefined
            const ownGuild = !miniIdentity?.reviewAccess && accessRegionIds.some((candidateRegionId) => (
              isOwnGuild(authUser, candidateRegionId, unionId)
            ))
            const canExportMembers = !miniIdentity?.reviewAccess && accessRegionIds.some((candidateRegionId) => (
              canExportGuildMembers(authUser, candidateRegionId, unionId)
            ))
            const currentRegion = currentRegionForGuild(currentCatalog, regionId, unionId)
            const access = {
              premium: premiumAllowed,
              ...(pointAccess ? { pointsRead: true } : {}),
              ownGuild,
              canOpenOverview: !miniIdentity && canUseGuildOverview(authUser, { accessRegionIds, unionId })
                && await guildOverviewService.isEnabled(regionId, unionId),
              canConfigureRatingAccount: !miniIdentity?.reviewAccess && accessRegionIds.some((candidateRegionId) => (
                canConfigureGuildRatingAccount(authUser, candidateRegionId, unionId)
              )),
              canExportMembers,
              exportOptions: canExportMembers
                ? buildExportOptions(currentRegion?.id ?? regionId, currentCatalog.regions, { allowUnmappedSource: true })
                : [],
            }
            if (!spend(`guild:${identity?.canonicalRegionId ?? regionId}:${unionId}`)) return
            if (!premiumAllowed && !pointAccess) {
              return sendJson(res, 200, {
                ...data,
                guild: {
                  ...data.guild,
                  is_own_alliance: ownGuild,
                  leaders: [],
                  has_rating: false,
                  rating_has_quota: false,
                  grades: {},
                  grade_s_num: 0,
                  grade_s_max: 0,
                  grade_a_num: 0,
                  grade_a_max: 0,
                  grade_b_num: 0,
                  grade_b_max: 0,
                  grade_c_num: 0,
                  grade_c_max: 0,
                },
                members: [],
                departed: [],
                joined: [],
                history: [],
                supreme: null,
                changes: { days: 30, joined: 0, left: 0 },
                access,
              })
            }
            return sendJson(res, 200, {
              ...data,
              guild: { ...data.guild, is_own_alliance: ownGuild },
              supreme: ownGuild && premiumAllowed ? data.supreme : null,
              access,
              ...(manualRatingManagement ? { manualRatingManagement } : {}),
            })
          }

          const memberRatingAccountMatch = resolvedLocalDataPath.match(
            /^\/local-data\/cross\/(\d+)\/union\/([^/]+)\/rating-account$/,
          )
          if (memberRatingAccountMatch && req.method === 'POST') {
            const requestedRegionId = Number(memberRatingAccountMatch[1])
            const unionId = decodeURIComponent(memberRatingAccountMatch[2])
            const identity = await resolveOwnedCrossGuildIdentity(requestedRegionId, unionId)
            const regionId = identity?.canonicalRegionId || requestedRegionId
            const accessRegionIds = resolvedGuildRegionIds(requestedRegionId, identity, regionId)
            if (!accessRegionIds.some((candidateRegionId) => (
              canConfigureGuildRatingAccount(authUser, candidateRegionId, unionId)
            ))) {
              return sendJson(res, 403, {
                ok: false,
                error: 'own_guild_membership_required',
                message: '只有该妖盟的有效会员可以配置评级账号',
              })
            }
            if (!(await loadOwnedCrossGuild(requestedRegionId, unionId, identity))) {
              return sendJson(res, 404, {
                ok: false,
                error: 'guild_not_found',
                message: '未找到本机采集的妖盟详情',
              })
            }
            const result = await configureRatingAccountForRegion(regionId, await readRequestJson(req), { playerSubmitted: true })
            return sendJson(res, result.statusCode, result.body)
          }

          const memberRatingJobMatch = pathname.match(
            /^\/local-data\/cross\/(\d+)\/union\/([^/]+)\/rating-account\/jobs\/([^/]+)$/,
          )
          if (memberRatingJobMatch && req.method === 'GET') {
            const requestedRegionId = Number(memberRatingJobMatch[1])
            const unionId = decodeURIComponent(memberRatingJobMatch[2])
            const jobId = decodeURIComponent(memberRatingJobMatch[3])
            const identity = await resolveOwnedCrossGuildIdentity(requestedRegionId, unionId)
            const regionId = identity?.canonicalRegionId || requestedRegionId
            const accessRegionIds = resolvedGuildRegionIds(requestedRegionId, identity, regionId)
            const candidateRegionIds = new Set(accessRegionIds)
            if (!accessRegionIds.some((candidateRegionId) => (
              canConfigureGuildRatingAccount(authUser, candidateRegionId, unionId)
            ))) {
              return sendJson(res, 403, {
                ok: false,
                error: 'own_guild_membership_required',
                message: '无权读取该妖盟的评级采集任务',
              })
            }
            const job = await readCollectionJob(jobId)
            const runningAccountId = [...activeCollectionAccounts.entries()].find(([, id]) => id === jobId)?.[0]
            const accountId = cleanText(job?.accountId) || runningAccountId || ''
            const account = (await loadStoredAccounts()).find((row) => row.id === accountId)
            const jobRegionId = cleanNumber(job?.regionId) ?? account?.regionId
            if ((jobRegionId != null && !candidateRegionIds.has(jobRegionId))
              || (job && cleanText(job.type) !== 'rating-account-update')) {
              return sendJson(res, 404, {
                ok: false,
                error: 'rating_job_not_found',
                message: '未找到评级采集任务',
              })
            }
            if (job) return sendJson(res, 200, job)
            if (runningAccountId) {
              return sendJson(res, 200, {
                id: jobId,
                type: 'rating-account-update',
                accountId: runningAccountId,
                regionId,
                status: 'running',
                createdAt: new Date().toISOString(),
                finishedAt: null,
                message: '正在启动评级采集器',
              })
            }
            return sendJson(res, 404, {
              ok: false,
              error: 'rating_job_not_found',
              message: '未找到评级采集任务',
            })
          }

          if (req.method === 'GET' && pathname === '/local-data/cross/snapshots') {
            if (!browserAdmin) {
              return sendJson(res, 403, { error: 'admin_required', message: '原始成员快照仅管理员可读取' })
            }
            const snapshots = await loadCrossSnapshots()
            return sendJson(res, 200, { rows: snapshots })
          }

          const crossPowerHistoryMatch = resolvedLocalDataPath.match(/^\/local-data\/cross\/(\d+)\/([^/]+)\/power-history$/)
          if (crossPowerHistoryMatch && req.method === 'GET') {
            if (!premiumAllowed && !pointAccess) return sendJson(res, 403, { error: 'membership_required', message: '会员可查看战力历史' })
            const requestedRegionId = Number(crossPowerHistoryMatch[1])
            const unionId = decodeURIComponent(crossPowerHistoryMatch[2])
            const identity = await resolveOwnedCrossGuildIdentity(requestedRegionId, unionId)
            if (!identity) return sendJson(res, 404, { error: 'guild_not_found', message: '未找到本机采集的妖盟详情' })
            const regionId = identity.canonicalRegionId
            const days = cleanDays(url.searchParams.get('days'))
            const result = await loadUnionPowerHistoryFromRegions(
              resolvedGuildRegionIds(requestedRegionId, identity, regionId),
              unionId,
              days,
            )
            if (pointAccess && result.rows?.length && !spend(`guild:${regionId}:${unionId}`)) return
            return sendPointData(result)
          }

          const crossMemberHistoryMatch = resolvedLocalDataPath.match(/^\/local-data\/cross\/(\d+)\/([^/]+)\/member\/([^/]+)\/history$/)
          if (crossMemberHistoryMatch && req.method === 'GET') {
            if (!premiumAllowed && !pointAccess) return sendJson(res, 403, { error: 'membership_required', message: '会员可查看成员历史' })
            const requestedRegionId = Number(crossMemberHistoryMatch[1])
            const unionId = decodeURIComponent(crossMemberHistoryMatch[2])
            const memberId = decodeURIComponent(crossMemberHistoryMatch[3])
            const identity = await resolveOwnedCrossGuildIdentity(requestedRegionId, unionId)
            const member = await resolveCrossMemberPlayerId(requestedRegionId, unionId, memberId, identity)
            if (!member) {
              return sendJson(res, 404, { error: 'member_not_found', message: '未找到成员' })
            }
            const regionId = member.regionId
            const days = cleanDays(url.searchParams.get('days'))
            const result = await runPythonJson([
              LOCAL_HISTORY_DB_SCRIPT,
              '--db-path',
              LOCAL_HISTORY_DB,
              'query-member-history',
              '--region-id',
              String(regionId),
              '--union-id',
              unionId,
              '--player-id',
              member.playerId,
              '--days',
              String(days),
              ...(url.searchParams.get('all') === '1' ? ['--all-attributes'] : []),
            ])
            if (url.searchParams.get('all') === '1') {
              const rows = (result as { rows?: Array<{ extra_attributes?: unknown }> }).rows || []
              for (const row of rows) {
                if (row.extra_attributes != null) row.extra_attributes = extraAttributeMap(row.extra_attributes)
              }
            }
            const comparingHistory = url.searchParams.get('comparison') === '1'
            const activity = comparingHistory
              ? `compare-history:${regionId}:${unionId}:${memberId}`
              : `guild:${identity?.canonicalRegionId ?? requestedRegionId}:${unionId}`
            if (pointAccess) {
              const rows = (result as { rows?: Array<{ recorded_at?: string; source_kind?: string }> }).rows || []
              if (!rows.length) return sendPointData(result)
              if (comparingHistory) {
                const days = new Set(rows.filter(row => row.source_kind !== 'prior-day').map(row => row.recorded_at?.slice(0, 10)).filter(Boolean))
                if (days.size < 2) return sendJson(res, 200, { rows: [] })
              }
              if (!spend(activity)) return
            }
            return sendPointData(result)
          }

          if (req.method === 'GET' && pathname === '/local-admin/cross/coverage') {
            const [currentCatalog, snapshots, accounts] = await Promise.all([
              loadCurrentRegionCatalog(),
              loadCrossSnapshots(),
              loadStoredAccounts(),
            ])
            // Projection generations and the cached accounts array are immutable
            // until their files change; reuse the expensive aggregate verbatim.
            if (crossCoverageCache?.regions === currentCatalog.regions
              && crossCoverageCache.snapshots === snapshots
              && crossCoverageCache.accounts === accounts) {
              return sendJsonCompact(res, 200, crossCoverageCache.value)
            }
            const value = buildCrossCoverage(currentCatalog.regions, snapshots, accounts)
            crossCoverageCache = {
              regions: currentCatalog.regions,
              snapshots,
              accounts,
              value,
            }
            return sendJsonCompact(res, 200, value)
          }

          if (req.method === 'GET' && pathname === '/local-admin/cross/region-merge-status') {
            return sendJson(res, 200, regionMergeStatusForAdmin(await loadCurrentRegionCatalog()))
          }

          if (req.method === 'GET' && pathname === '/local-admin/daily-update-status') {
            const day = chinaCalendarDay()
            try {
              // Check inexpensive file metadata, not the full statistics SQL.
              // Successful results live until an input changes or the day turns.
              const version = await readAdminQueryVersion({
                dbPath: LOCAL_HISTORY_DB,
                files: [
                  LOCAL_REGIONS_FILE, LOCAL_MOUNTAIN_CATALOG_FILE,
                  LOCAL_REFERENCE_INDEX_FILE, LOCAL_FULL_UNION_FILE,
                  LOCAL_REGISTRATION_DISCOVERIES_FILE, LOCAL_REGION_MERGE_STATE_FILE,
                ],
                jsonDirectories: [
                  path.join(LOCAL_OUTPUTS_ROOT, 'full_member_pool'),
                  path.join(LOCAL_OUTPUTS_ROOT, 'collection_jobs'),
                ],
                context: [day, ...[...siteAuth.excludedAllianceIds()].sort()],
              })
              const status = await dailyUpdateSnapshot.get(version, async () => {
                const [alliances, evidence] = await Promise.all([
                  loadRegistrationAlliances(),
                  loadAdminDailyUpdateEvidence(LOCAL_OUTPUTS_ROOT, day),
                ])
                return queryAdminDailyUpdateStatusAsync({
                  dbPath: LOCAL_HISTORY_DB,
                  targets: alliances.map((alliance) => ({
                    regionId: alliance.regionId,
                    unionId: alliance.unionId,
                    regionName: alliance.regionName,
                    allianceName: alliance.allianceName,
                  })),
                  today: day,
                  evidence,
                  signal: adminQueryAbort.signal,
                })
              })
              return sendJsonCompact(res, 200, status)
            } catch {
              return sendJson(res, 503, {
                error: 'admin_statistics_unavailable',
                message: '更新统计暂时无法读取，请稍后刷新',
              })
            }
          }

          if (req.method === 'GET' && pathname === '/local-admin/security/status') {
            const backupRoot = process.env.WENDINGTAI_BACKUP_ROOT || path.join(RUNTIME_ROOT, 'backups')
            const backupEntries = await fs.readdir(backupRoot, { withFileTypes: true }).catch(() => [])
            return sendJson(res, 200, {
              ok: true,
              audit: AUDIT_LOG.status(),
              alerts: SECURITY_MONITOR.status(),
              backups: {
                directory: backupRoot,
                count: backupEntries.filter((entry) => entry.isDirectory()).length,
              },
              security: {
                secureCookies: SECURITY_CONFIG.secureCookies,
                requireOrigin: SECURITY_CONFIG.requireOrigin,
                maxBodyBytes: SECURITY_CONFIG.maxBodyBytes,
              },
            })
          }

          if (req.method === 'GET' && pathname === '/local-admin/latest-power') {
            const [context, jobs] = await Promise.all([loadOwnedCrossRegions(), latestPowerService.listJobs()])
            return sendJson(res, 200, { mountains: context.mountains, jobs })
          }
          if ((req.method === 'GET' && pathname === '/local-admin/latest-power/preview')
            || (req.method === 'POST' && pathname === '/local-admin/latest-power/jobs')) {
            const input = req.method === 'POST' ? await readRequestJson(req) : {
              minSid: Number(url.searchParams.get('minSid')), maxSid: Number(url.searchParams.get('maxSid')),
            }
            if (!input || Array.isArray(input) || Object.keys(input).some(key => key !== 'minSid' && key !== 'maxSid' && !(req.method === 'POST' && key === 'concurrency'))) {
              return sendJson(res, 400, { error: 'invalid_range', message: '仅接受山头起止范围和并发数' })
            }
            let concurrency: number
            try { concurrency = latestPowerConcurrency((input as Record<string, unknown>).concurrency) }
            catch { return sendJson(res, 400, { error: 'invalid_concurrency', message: '并发数必须为正整数' }) }
            const context = await loadOwnedCrossRegions()
            let targets
            try { targets = selectLatestPowerTargets(context.rows, context.mountains, input) }
            catch { return sendJson(res, 400, { error: 'invalid_range', message: '请选择有效的山头起止范围' }) }
            if (req.method === 'GET') return sendJson(res, 200, { total: targets.length, targets: targets.slice(0, 50) })
            if (!targets.length) return sendJson(res, 400, { error: 'no_targets', message: '所选范围没有网站已有妖盟' })
            try {
              const job = await latestPowerService.start({ minSid: input.minSid as number, maxSid: input.maxSid as number, concurrency, targets })
              auditRequest(req, 'admin_latest_power_started', true, { jobId: job.id, total: job.total, concurrency: job.concurrency }, authUser)
              return sendJson(res, 202, { job })
            } catch (error) {
              const busy = error instanceof Error && error.message.includes('正在执行')
              return sendJson(res, busy ? 409 : 503, { error: busy ? 'collection_busy' : 'collector_unavailable',
                message: busy ? '已有最新战力任务正在执行，请在任务结束后启动' : '战力任务暂时无法启动，请稍后重试' })
            }
          }
          const latestPowerMatch = pathname.match(/^\/local-admin\/latest-power\/jobs\/([0-9a-f-]{36})(\/csv)?$/i)
          if (latestPowerMatch && req.method === 'GET') {
            const job = await latestPowerService.getJob(latestPowerMatch[1])
            if (!job) return sendJson(res, 404, { error: 'job_not_found', message: '未找到战力任务' })
            if (!latestPowerMatch[2]) return sendJson(res, 200, { job })
            try {
              const output = await latestPowerService.readCsv(job.id)
              res.statusCode = 200
              res.setHeader('Content-Type', 'text/csv; charset=utf-8')
              res.setHeader('Content-Length', String(output.buffer.length))
              res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(output.filename)}`)
              res.setHeader('Cache-Control', 'no-store')
              res.end(output.buffer)
              return
            } catch { return sendJson(res, 409, { error: 'csv_unavailable', message: '战力 CSV 尚未准备好，请刷新任务状态' }) }
          }

          if (req.method === 'GET' && pathname === '/local-admin/guixu') {
            return sendJson(res, 200, { ...await guixuService.getSummary(), localMumuAvailable: localGuixuMumuAvailable(req) })
          }

          if (req.method === 'GET' && pathname === '/local-admin/guixu/accounts') {
            try { return sendJson(res, 200, { rows: await loadGuixuAccountOptions({ includeMountain: true }) }) }
            catch { return sendJson(res, 503, { error: 'guixu_accounts_unavailable', message: '采集账号库暂不可用，请稍后重试' }) }
          }

          if (req.method === 'POST' && pathname === '/local-admin/guixu/collections') {
            if (!enforceRateLimit(req, res, REQUEST_RATE_LIMITS.guixuCollect, browserAdmin)) return
            const input = await readRequestJson(req)
            if (!input || (input.source !== 'pool' && input.source !== 'mumu')
              || Object.keys(input).some(key => key !== 'source' && key !== 'accountId')
              || (input.source === 'mumu' && 'accountId' in input)) {
              return sendJson(res, 400, { error: 'invalid_guixu_source', message: '请选择账号池或本地 MuMu 采集' })
            }
            if (input.source === 'mumu' && !localGuixuMumuAvailable(req)) {
              return sendJson(res, 403, { error: 'local_mumu_only', message: 'MuMu 采集仅在本机管理页可用' })
            }

            try {

              const accountId = cleanText(input.accountId)
              if (input.source === 'pool' && !(await loadGuixuAccountOptions()).some(row => row.accountId === accountId && row.ready)) {
                return sendJson(res, 400, { error: 'invalid_guixu_account', message: '请选择可用的采集账号' })
              }
              const job = await guixuService.startCollection(input.source === 'mumu' ? { source: 'mumu' } : { source: 'pool', accountId })
              auditRequest(req, 'admin_guixu_collection_started', true, { jobId: job.id, source: input.source }, authUser)
              return sendJson(res, 202, { ok: true, jobId: job.id, status: 'queued' })
            } catch (error) {
              const message = error instanceof Error ? error.message : ''
              const busy = /正在执行|正在启动|稍后重试|busy/i.test(message)
              auditRequest(req, 'admin_guixu_collection_started', false, { reason: busy ? 'busy' : 'unavailable' }, authUser)
              return sendJson(res, busy ? 409 : 503, {
                error: busy ? 'collection_busy' : 'guixu_collector_unavailable',
                message: busy ? '已有采集任务正在执行，请稍后重试' : '归墟采集器暂不可用，请稍后重试',
              })
            }
          }

          const guixuJobMatch = pathname.match(/^\/local-admin\/guixu\/jobs\/([0-9a-f-]{36})(\/workbook)?$/i)
          if (guixuJobMatch && req.method === 'GET') {
            const jobId = guixuJobMatch[1]
            const job = await guixuService.getJob(jobId)
            if (!job) return sendJson(res, 404, { error: 'guixu_job_not_found', message: '未找到归墟采集任务' })
            if (!guixuJobMatch[2]) return sendJson(res, 200, { job })
            if (!enforceRateLimit(req, res, REQUEST_RATE_LIMITS.guixuExport, browserAdmin)) return
            try {
              const workbook = await guixuService.readWorkbook(jobId)
              auditRequest(req, 'admin_guixu_workbook_downloaded', true, { jobId }, authUser)
              return sendXlsx(res, workbook.buffer, workbook.filename)
            } catch {
              return sendJson(res, 409, { error: 'guixu_workbook_unavailable', message: '尚未生成完整的 16 妖盟表格' })
            }
          }

          if (req.method === 'POST' && pathname === '/local-admin/jiuyou/group-forecasts') {
            const { captureIds } = await readRequestJson(req)
            if (!Array.isArray(captureIds) || !captureIds.length || captureIds.length > JIUYOU_ZONE_COUNT * 2
              || captureIds.some(id => typeof id !== 'string' || !id.trim() || id.length > 256)) {
              return sendJson(res, 400, { error: 'invalid_forecast_scope', message: '请选择有效的九幽分组' })
            }
            return await withJiuyouCaptureStoreMutation(async () => {
              const store = await loadJiuyouCaptureStore()
              const result = publishGroupForecasts(LOCAL_JIUYOU_DATABASE, store.captures, captureIds, new Date().toISOString())
              auditRequest(req, 'admin_jiuyou_group_forecasts', true, {
                published: result.published.length, rejected: result.rejected.length,
              }, authUser)
              return sendJson(res, 200, result)
            })
          }

          if (req.method === 'GET' && pathname === '/local-admin/jiuyou/captures') {
            const period = currentJiuyouPeriod()
            const version = [
              await fileVersion(LOCAL_JIUYOU_DATABASE),
              await fileVersion(LOCAL_JIUYOU_CAPTURES_FILE),
              activeJiuyouJobId ?? '',
              period.eventMonth,
              period.weekIndex,
            ].join('|')
            let value = jiuyouCapturesResponseCache?.version === version
              ? jiuyouCapturesResponseCache.value
              : null
            if (!value) {
              const store = await loadJiuyouCaptureStore()
              value = {
                rows: [...store.captures].sort((left, right) => right.createdAt.localeCompare(left.createdAt)),
                activeJobId: activeJiuyouJobId,
                defaultPeriod: currentJiuyouPeriod(),
                blockCapture: resolveJiuyouBlockCapturePlan(store.captures),
              }
              jiuyouCapturesResponseCache = { version, value }
            }
            const scopeMode = cleanText(url.searchParams.get('scope'))
            if (scopeMode === 'week' || scopeMode === 'month') {
              const monthText = cleanText(url.searchParams.get('eventMonth'))
              const weekText = cleanText(url.searchParams.get('weekIndex'))
              const zoneText = cleanText(url.searchParams.get('zone'))
              if (monthText && !/^\d{4}-\d{2}$/.test(monthText)) {
                return sendJson(res, 400, { error: 'invalid_event_month', message: '九幽月份无效' })
              }
              const parsedWeek = weekText ? cleanInteger(weekText) : null
              if (weekText && (parsedWeek == null || parsedWeek < 1 || parsedWeek > 4)) {
                return sendJson(res, 400, { error: 'invalid_week_index', message: '九幽周次无效' })
              }
              const parsedZone = zoneText ? cleanInteger(zoneText) : null
              if (zoneText && (parsedZone == null || parsedZone < 1 || parsedZone > JIUYOU_ZONE_COUNT)) {
                return sendJson(res, 400, { error: 'invalid_zone', message: '战区编号无效' })
              }
              const months = [...new Set(value.rows.map((row) => row.eventMonth).filter(Boolean))]
                .sort((left, right) => right.localeCompare(left))
              let latestPeriod: { eventMonth: string; weekIndex: number } | null = null
              for (const row of value.rows) {
                if (!latestPeriod || row.eventMonth > latestPeriod.eventMonth
                  || (row.eventMonth === latestPeriod.eventMonth && row.weekIndex > latestPeriod.weekIndex)) {
                  latestPeriod = { eventMonth: row.eventMonth, weekIndex: row.weekIndex }
                }
              }
              let targetMonth = monthText || period.eventMonth
              let targetWeek = parsedWeek ?? period.weekIndex
              if (!monthText) {
                const hasCurrentMonth = scopeMode === 'month'
                  ? value.rows.some((row) => row.eventMonth === targetMonth)
                  : value.rows.some((row) => row.eventMonth === targetMonth && row.weekIndex === targetWeek)
                if (!hasCurrentMonth && latestPeriod) {
                  targetMonth = latestPeriod.eventMonth
                  if (scopeMode === 'week' && parsedWeek == null) targetWeek = latestPeriod.weekIndex
                }
              }
              const monthRows = value.rows.filter((row) => row.eventMonth === targetMonth)
              const rows = scopeMode === 'month'
                ? monthRows
                : monthRows.filter((row) => row.weekIndex === targetWeek
                  && (parsedZone == null || row.zone === parsedZone))
              const zones = [...new Set(monthRows.map((row) => row.zone))].sort((left, right) => left - right)
              return sendJsonCompact(res, 200, {
                rows,
                activeJobId: value.activeJobId,
                defaultPeriod: value.defaultPeriod,
                blockCapture: value.blockCapture,
                months,
                zones,
                scope: {
                  eventMonth: targetMonth,
                  weekIndex: scopeMode === 'month' ? null : targetWeek,
                  zone: parsedZone,
                },
                latestPeriod,
              })
            }
            return sendJsonCompact(res, 200, value)
          }

          const jiuyouCaptureDeleteMatch = pathname.match(/^\/local-admin\/jiuyou\/captures\/([^/]+)$/)
          if (jiuyouCaptureDeleteMatch && req.method === 'DELETE') {
            const captureId = jiuyouCaptureDeleteMatch[1]
            return await withJiuyouCaptureStoreMutation(async () => {
              await loadJiuyouCaptureStore()
              if (!deleteJiuyouDatabaseCaptureAtPath(LOCAL_JIUYOU_DATABASE, captureId)) {
                auditRequest(req, 'admin_jiuyou_capture_deleted', false, { captureId, reason: 'capture_not_found' }, authUser)
                return sendJson(res, 404, { ok: false, error: 'capture_not_found', message: '未找到九幽分组记录' })
              }
              auditRequest(req, 'admin_jiuyou_capture_deleted', true, { captureId }, authUser)
              return sendJson(res, 200, { ok: true, captureId })
            })
          }

          const jiuyouCaptureExportMatch = pathname.match(/^\/local-admin\/jiuyou\/captures\/([^/]+)\/export$/)
          if (jiuyouCaptureExportMatch && req.method === 'GET') {
            // pathname has already been decoded once by the route middleware.
            const captureId = jiuyouCaptureExportMatch[1]
            const store = await loadJiuyouCaptureStore()
            const capture = store.captures.find(item => item.id === captureId)
            if (!capture) return sendJson(res, 404, { ok: false, error: 'capture_not_found', message: '未找到要导出的九幽分组记录' })
            try {
              const exported = await buildJiuyouCaptureJsonExport(capture, { exportsRoot: LOCAL_JIUYOU_EXPORTS_ROOT })
              auditRequest(req, 'admin_jiuyou_capture_json_exported', true, { captureId, source: exported.source, groupCount: capture.groups.length }, authUser)
              res.statusCode = 200
              res.setHeader('Content-Type', 'application/json; charset=utf-8')
              res.setHeader('Content-Length', String(exported.body.length))
              res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(exported.filename)}`)
              res.setHeader('Cache-Control', 'no-store')
              res.setHeader('X-Jiuyou-Export-Source', exported.source)
              res.end(exported.body)
              return
            } catch {
              auditRequest(req, 'admin_jiuyou_capture_json_exported', false, { captureId, reason: 'export_unavailable' }, authUser)
              return sendJson(res, 503, { ok: false, error: 'capture_export_unavailable', message: '九幽 JSON 暂时无法导出，请稍后重试' })
            }
          }

          if (req.method === 'GET' && pathname === '/local-admin/jiuyou/schedule') {
            return sendJson(res, 200, { ok: true, ...(await jiuyouScheduleView(url.searchParams.get('accountQuery') || '')) })
          }

          if (req.method === 'POST' && pathname === '/local-admin/jiuyou/schedule/runs') {
            const input = await readRequestJson(req) as Record<string, unknown> | null
            if (!input || typeof input !== 'object' || Array.isArray(input)
              || Object.keys(input).some(key => !['primaryAccounts', 'refreshLogin', 'mode'].includes(key))
              || ('refreshLogin' in input && typeof input.refreshLogin !== 'boolean')
              || ('mode' in input && input.mode !== 'scopes' && input.mode !== 'block')) {
              return sendJson(res, 400, { ok: false, message: '启动参数无效' })
            }
            if (!enforceRateLimit(req, res, REQUEST_RATE_LIMITS.jiuyouAllGroups, browserAdmin)) return

            try {

              const refreshLogin = input.refreshLogin === true
              const [runtimeAccounts, regions, privateRows] = await Promise.all([
                loadStoredAccounts(), loadRoutingRegions(), refreshLogin ? readPrivateAccountRows() : Promise.resolve([]),
              ])
              const options = refreshLogin ? buildJiuyouPoolAccountOptions(privateRows, runtimeAccounts, regions)
                : await buildJiuyouExistingJsonPoolOptions(runtimeAccounts, regions, LOCAL_SECRETS_ROOT)
              const mode = input.mode === 'block' ? 'block' : 'scopes'
              const plan = buildJiuyouScopeRunPlan(input.primaryAccounts, options, refreshLogin, mode)
              if (!plan.accounts.some(row => row.status === 'queued')) throw new Error('所选账号均不可用，请先刷新 JSON')
              const jobId = await startJiuyouAllGroupsJob(plan, { concurrency: 16, intervalSeconds: 0, exportPackages: isLocalJiuyouExportRequest(req) })
              auditRequest(req, 'admin_jiuyou_scope_run_started', true, { jobId, scopeCount: plan.accounts.length }, authUser)
              return sendJson(res, 202, { ok: true, jobId, status: 'queued' })
            } catch (error) {
              const message = error instanceof Error ? error.message : ''
              const busy = /正在执行|正在启动|稍后重试|完成后再采集/.test(message)
              const invalid = /请选择|请配置|范围或账号|只能选择|所选账号|区块采集/.test(message)
              auditRequest(req, 'admin_jiuyou_scope_run_started', false, { reason: busy ? 'busy' : invalid ? 'invalid_input' : 'unavailable' }, authUser)
              return sendJson(res, busy ? 409 : invalid ? 400 : 503, { ok: false,
                error: busy ? 'collection_busy' : invalid ? 'invalid_scope_plan' : 'jiuyou_batch_unavailable',
                message: busy || invalid ? message : '分组任务暂不可用，请检查账号配置和采集器' })
            }
          }

          if (req.method === 'PUT' && pathname === '/local-admin/jiuyou/schedule') {
            let input: JiuyouScheduleConfig
            try {
              input = normalizeJiuyouSchedule(await readRequestJson(req))
            } catch {
              auditRequest(req, 'admin_jiuyou_schedule_updated', false, { reason: 'invalid_config' }, authUser)
              return sendJson(res, 400, { ok: false, error: 'invalid_jiuyou_schedule', message: '九幽计划配置无效' })
            }

            let rows: Record<string, string>[]
            let scopes: Set<string>
            try {
              rows = await readPrivateAccountRows()
              const period = currentJiuyouPeriod()
              const state = await readJson<Record<string, unknown>>(
                path.join(LOCAL_JIUYOU_POOL_STATE_ROOT, `${period.eventMonth}.json`),
                { accounts: {} },
              )
              const accountState = state.accounts && typeof state.accounts === 'object'
                ? state.accounts as Record<string, Record<string, unknown>> : {}
              scopes = new Set(Object.values(accountState)
                .filter((saved) => saved?.status === 'success' && (saved.half === 'upper' || saved.half === 'lower' || saved.half === 'final') && Number.isInteger(saved.zone))
                .map((saved) => `${saved.zone}:${saved.half}`))
            } catch {
              auditRequest(req, 'admin_jiuyou_schedule_updated', false, { reason: 'storage_unavailable' }, authUser)
              return sendJson(res, 503, { ok: false, error: 'jiuyou_schedule_unavailable', message: '九幽计划存储暂不可用，请稍后重试' })
            }

            try {
              validateJiuyouSchedule(input, new Set(rows.map((row) => String(row.account_id || '').trim())), scopes)
            } catch (error) {
              const message = error instanceof Error ? error.message : '九幽计划配置无效'
              auditRequest(req, 'admin_jiuyou_schedule_updated', false, { reason: 'invalid_config' }, authUser)
              return sendJson(res, 400, { ok: false, error: 'invalid_jiuyou_schedule', message })
            }

            try {
              await writeJsonAtomic(LOCAL_JIUYOU_SCHEDULE_FILE, input)
            } catch {
              auditRequest(req, 'admin_jiuyou_schedule_updated', false, { reason: 'write_failed' }, authUser)
              return sendJson(res, 503, { ok: false, error: 'jiuyou_schedule_write_failed', message: '九幽计划保存失败，请稍后重试' })
            }
            auditRequest(req, 'admin_jiuyou_schedule_updated', true, {
              enabled: input.enabled,
              scheduleMode: input.scheduleMode,
              collectionAt: input.collectionAt,
              primaryCount: Object.keys(input.primaryAccounts).length,
            }, authUser)
            return sendJson(res, 200, { ok: true, ...(await jiuyouScheduleView()) })
          }

          if (req.method === 'GET' && pathname === '/local-admin/jiuyou/discussions') {
            return sendJson(res, 200, {
              rows: siteAuth.listAdminJiuyouDiscussionEntries(cookieUser!, cleanInteger(url.searchParams.get('limit')) ?? 80),
            })
          }

          const adminJiuyouDiscussionDeleteMatch = pathname.match(/^\/local-admin\/jiuyou\/discussions\/(topics|replies)\/(\d+)$/)
          if (adminJiuyouDiscussionDeleteMatch && req.method === 'DELETE') {
            const input = await readRequestJson(req)
            const kind: JiuyouDiscussionEntryKind = adminJiuyouDiscussionDeleteMatch[1] === 'topics' ? 'topic' : 'reply'
            const entryId = Number(adminJiuyouDiscussionDeleteMatch[2])
            siteAuth.deleteJiuyouDiscussionEntry(cookieUser!, kind, entryId, input.reason)
            auditRequest(req, 'admin_jiuyou_discussion_entry_deleted', true, { kind, entryId }, authUser)
            return sendJson(res, 200, { ok: true })
          }

          if (req.method === 'GET' && pathname === '/local-admin/jiuyou/accounts') {
            try {
              const [privateRows, runtimeAccounts, regions, captureStore, localExportUsage] = await Promise.all([
                readPrivateAccountRows().catch(() => [] as Record<string, string>[]),
                loadStoredAccounts(),
                loadRoutingRegions(),
                loadJiuyouCaptureStore(),
                loadJiuyouLocalExportUsage(),
              ])
              const rows = buildJiuyouAccountOptions(
                  privateRows,
                  runtimeAccounts,
                  regions,
                  [...localExportUsage, ...captureStore.captures],
                )
              const batchRows = buildJiuyouPoolAccountOptions(
                privateRows,
                runtimeAccounts,
                regions,
                [...localExportUsage, ...captureStore.captures],
              )
              const existingJsonBatchRows = await buildJiuyouExistingJsonPoolOptions(
                runtimeAccounts,
                regions,
                LOCAL_SECRETS_ROOT,
                [...localExportUsage, ...captureStore.captures],
              )
              return sendJson(res, 200, {
                rows: jiuyouAccountOrderingMetadata(rows, runtimeAccounts, regions),
                batchRows: jiuyouAccountOrderingMetadata(batchRows, runtimeAccounts, regions),
                existingJsonBatchRows: jiuyouAccountOrderingMetadata(existingJsonBatchRows, runtimeAccounts, regions),
                recentAccountIds: usedJiuyouAccountIds(rows).slice(0, 20),
              })
            } catch {
              return sendJson(res, 503, {
                ok: false,
                error: 'jiuyou_account_catalog_unavailable',
                message: '九幽账号库暂不可用，请稍后重试',
              })
            }
          }

          if (req.method === 'POST' && pathname === '/local-admin/jiuyou/mumu-exports') {
            if (!isLocalJiuyouExportRequest(req)) {
              return sendJson(res, 403, {
                ok: false,
                error: 'local_export_only',
                message: '当前 MuMu 登录态只能在本机管理页使用',
              })
            }

            try {

              const jobId = await startJiuyouMumuLocalExportJob()
              auditRequest(req, 'admin_jiuyou_mumu_export_started', true, { jobId }, authUser)
              return sendJson(res, 202, { ok: true, jobId, status: 'queued' })
            } catch (error) {
              const rawMessage = error instanceof Error ? error.message : '当前 MuMu 九幽采集启动失败'
              const busy = rawMessage.includes('正在执行') || rawMessage.includes('稍后重试')
              auditRequest(req, 'admin_jiuyou_mumu_export_started', false, { reason: busy ? 'busy' : 'unavailable' }, authUser)
              return sendJson(res, busy ? 409 : 400, {
                ok: false,
                error: busy ? 'collection_busy' : 'mumu_capture_unavailable',
                message: busy ? rawMessage : '当前 MuMu 九幽采集暂不可用，请确认本机 MuMu 已登录后再试',
              })
            }
          }

          if (req.method === 'POST' && pathname === '/local-admin/jiuyou/match-tables') {
            if (!enforceRateLimit(req, res, REQUEST_RATE_LIMITS.jiuyouMatchExport, browserAdmin)) return
            let request: JiuyouMatchExportRequest | null = null
            try {
              request = parseJiuyouMatchExportRequest(await readRequestJson(req))
              const store = await loadJiuyouCaptureStore()
              const payload = buildJiuyouMatchExportPayload(store.captures, request)
              const body = await buildJiuyouMatchExportFile(payload)
              auditRequest(req, 'admin_jiuyou_match_table_exported', true, {
                eventMonth: request.eventMonth,
                weekIndex: request.weekIndex,
                zone: request.zone,
                scope: request.scope,
                halfCount: payload.halves.length,
              }, authUser)
              return sendXlsx(res, body, jiuyouMatchExportFilename(request))
            } catch (error) {
              const message = error instanceof Error && error.message.length <= 80
                ? error.message
                : '对阵表暂无法导出，请检查分组是否完整'
              auditRequest(req, 'admin_jiuyou_match_table_exported', false, {
                eventMonth: request?.eventMonth || '',
                weekIndex: request?.weekIndex || 0,
                zone: request?.zone || 0,
                scope: request?.scope || '',
                reason: 'invalid_scope_or_capture',
              }, authUser)
              return sendJson(res, 400, { ok: false, error: 'jiuyou_match_export_unavailable', message })
            }
          }

          if (req.method === 'POST' && pathname === '/local-admin/jiuyou/local-exports') {
            if (!isLocalJiuyouExportRequest(req)) {
              return sendJson(res, 403, {
                ok: false,
                error: 'local_export_only',
                message: '本机九幽采集只能在本地管理页启动',
              })
            }

            try {

              const input = await readRequestJson(req)
              const collectionMode = cleanText(input.collectionMode)
              if (collectionMode && collectionMode !== 'vpn_chained_socks5') {
                throw new Error('本机采集模式无效')
              }
              if (collectionMode === 'vpn_chained_socks5') {
                await assertJiuyouChainedNetworkAvailable()
              }
              const accountId = await resolveJiuyouCaptureAccount(input)
              const jobId = collectionMode === 'vpn_chained_socks5'
                ? await startJiuyouLocalExportJob(accountId, 'vpn_chained_socks5')
                : await startJiuyouLocalExportJob(accountId)
              auditRequest(req, 'admin_jiuyou_local_export_started', true, {
                jobId,
                collectionMode: collectionMode || 'direct',
              }, authUser)
              return sendJson(res, 202, { ok: true, jobId, status: 'queued' })
            } catch (error) {
              const rawMessage = error instanceof Error ? error.message : '本机九幽采集启动失败'
              const busy = rawMessage.includes('正在执行') || rawMessage.includes('稍后重试')
              const sensitive = /runtime|secrets|password|token|workbook|xlsx|csv|login_material/i.test(rawMessage)
              const message = busy || !sensitive ? rawMessage : '本机九幽账号配置暂不可用，请稍后重试'
              auditRequest(req, 'admin_jiuyou_local_export_started', false, { reason: busy ? 'busy' : 'invalid_input' }, authUser)
              return sendJson(res, busy ? 409 : 400, {
                ok: false,
                error: busy ? 'collection_busy' : 'jiuyou_account_invalid',
                message,
              })
            }
          }

          const jiuyouBatchExportMatch = pathname.match(/^\/local-admin\/jiuyou\/jobs\/([0-9a-f-]{36})\/exports\/(\d+)$/i)
          if (jiuyouBatchExportMatch && req.method === 'GET') {
            if (!isLocalJiuyouExportRequest(req)) return sendJson(res, 403, { ok: false, message: '采集包只能在本地管理页下载' })
            const jobId = jiuyouBatchExportMatch[1]
            const job = await readJson<Record<string, unknown> | null>(path.join(LOCAL_JIUYOU_JOBS_ROOT, `${jobId}.json`), null)
            const row = job?.type === 'jiuyou-all-group-capture' && Array.isArray(job.accounts)
              ? job.accounts.find((item: Record<string, unknown>) => item.index === Number(jiuyouBatchExportMatch[2])) : null
            if (!row || row.status !== 'success' || !row.exportRelativePath) return sendJson(res, 409, { ok: false, message: '该组采集包尚未准备完成' })
            try {
              const payload = await readJiuyouLocalExportPackage(jobId, row)
              return sendJiuyouLocalExport(res, payload, jiuyouLocalExportDownloadName(row))
            } catch { return sendJson(res, 409, { ok: false, message: '该组采集包不可用，请检查归档文件' }) }
          }

          const jiuyouLocalExportMatch = pathname.match(/^\/local-admin\/jiuyou\/local-exports\/([0-9a-f-]{36})$/)
          if (jiuyouLocalExportMatch && req.method === 'GET') {
            if (!isLocalJiuyouExportRequest(req)) {
              return sendJson(res, 403, {
                ok: false,
                error: 'local_export_only',
                message: '本机九幽采集包只能在本地管理页下载',
              })
            }
            const jobId = jiuyouLocalExportMatch[1]
            const job = await readJson(path.join(LOCAL_JIUYOU_JOBS_ROOT, `${jobId}.json`), null as Record<string, unknown> | null)
            if (!job || job.type !== 'jiuyou-local-export') {
              return sendJson(res, 404, { ok: false, error: 'job_not_found', message: '本机九幽采集任务不存在' })
            }
            if (job.status !== 'success') {
              return sendJson(res, 409, { ok: false, error: 'export_not_ready', message: '本机采集包尚未准备完成' })
            }
            try {
              const payload = await readJiuyouLocalExportPackage(jobId, job)
              auditRequest(req, 'admin_jiuyou_local_export_downloaded', true, { jobId }, authUser)
              return sendJiuyouLocalExport(res, payload, jiuyouLocalExportDownloadName(job))
            } catch {
              auditRequest(req, 'admin_jiuyou_local_export_downloaded', false, { jobId, reason: 'invalid_export' }, authUser)
              return sendJson(res, 409, { ok: false, error: 'export_not_ready', message: '本机采集包不可用，请重新采集' })
            }
          }

          if (req.method === 'POST' && pathname === '/local-admin/jiuyou/imports') {
            if (!enforceRateLimit(req, res, REQUEST_RATE_LIMITS.jiuyouImport, browserAdmin)) return
            try {
              const input = await readRequestJson(req, JIUYOU_IMPORT_MAX_BODY_BYTES)
              const result = await withJiuyouCaptureStoreMutation(async () => {
                const imported = importJiuyouLocalPackage(
                  await loadJiuyouCaptureStore(),
                  input,
                  { id: randomUUID() },
                )
                if (imported.status !== 'duplicate') await saveJiuyouCaptureStore(imported.store)
                return imported
              })
              const message = result.status === 'created'
                ? '本地分组已导入，等待管理员审核'
                : result.status === 'updated'
                  ? `已补充赛后积分并结算 ${result.settledGroupCount} 个分组，原审核数据未覆盖`
                  : '同月同周的相同分组已存在，未覆盖原审核数据'
              auditRequest(req, 'admin_jiuyou_local_imported', true, {
                status: result.status,
                eventMonth: result.capture.eventMonth,
                weekIndex: result.capture.weekIndex,
                zone: result.capture.zone,
                half: result.capture.half,
                groupCount: result.capture.groups.length,
                scoreUpdateCount: result.scoreUpdateCount,
                settledGroupCount: result.settledGroupCount,
              }, authUser)
              return sendJson(res, result.status === 'created' ? 201 : 200, {
                ok: true,
                status: result.status,
                message,
                capture: result.capture,
                scoreUpdateCount: result.scoreUpdateCount,
                settledGroupCount: result.settledGroupCount,
              })
            } catch (error) {
              const message = error instanceof Error && error.message.length <= 80
                ? error.message
                : '本地采集包无效，请重新从本机导出'
              auditRequest(req, 'admin_jiuyou_local_imported', false, { reason: 'invalid_import' }, authUser)
              return sendJson(res, 400, { ok: false, error: 'invalid_jiuyou_import', message })
            }
          }

          if (req.method === 'POST' && (pathname === '/local-admin/jiuyou/block-captures' || pathname === '/local-admin/jiuyou/final-block-captures')) {
            const finalBlockRequest = pathname === '/local-admin/jiuyou/final-block-captures'
            let body: unknown = {}
            try {
              body = await readRequestJson(req)
            } catch {
              return sendJson(res, 400, { ok: false, error: 'invalid_jiuyou_block_input', message: '请求内容无效' })
            }
            if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body as object).length) {
              return sendJson(res, 400, { ok: false, error: 'invalid_jiuyou_block_input', message: '此入口无需额外参数，将自动选取区块账号' })
            }
            if (!enforceRateLimit(req, res, REQUEST_RATE_LIMITS.jiuyouAllGroups, browserAdmin)) return

            try {
              const [runtimeAccounts, regions, captureStore, privateRows] = await Promise.all([
                loadStoredAccounts(), loadRoutingRegions(), loadJiuyouCaptureStore(), readPrivateAccountCsvRows(),
              ])
              const loginKeys = new Map<string, string>()
              for (const row of privateRows) {
                const accountId = cleanText(row.account_id)
                const loginName = cleanText(row.account).toLowerCase()
                if (accountId && loginName) loginKeys.set(accountId, `login:${loginName}`)
              }
              const options = await buildJiuyouExistingJsonPoolOptions(runtimeAccounts, regions, LOCAL_SECRETS_ROOT)
              const blockPlan = resolveJiuyouBlockCapturePlan(captureStore.captures)
              const blockCount = finalBlockRequest ? 8 : blockPlan.blockCount
              const zoneCount = finalBlockRequest ? 16 : blockPlan.zoneCount
              const selection = selectJiuyouBlockCaptureAccounts(captureStore.captures, options, blockCount, loginKeys)
              if (selection.missingBlocks.length) {
                return sendJson(res, 400, {
                  ok: false,
                  error: 'jiuyou_block_accounts_unavailable',
                  message: `以下区块缺少可用的已有登录 JSON 账号，请先刷新对应账号：${selection.missingBlocks.map(block => `区块${block}`).join('、')}`,
                })
              }
              const plan = {
                version: 1 as const,
                loginMode: 'existing_json' as const,
                accounts: selection.accounts.map((row, index) => ({
                  index: index + 1,
                  accountId: row.accountId,
                  label: row.label,
                  status: 'queued' as const,
                })),
              }
              const jobId = await startJiuyouAllGroupsJob(plan, {
                concurrency: 8, intervalSeconds: 0, exportPackages: isLocalJiuyouExportRequest(req),
                blockMode: true, finalBlockMode: finalBlockRequest,
              })
              auditRequest(req, finalBlockRequest ? 'admin_jiuyou_final_blocks_started' : 'admin_jiuyou_all_blocks_started', true, { jobId, blockCount: selection.accounts.length, zoneCount }, authUser)
              return sendJson(res, 202, { ok: true, jobId, status: 'queued', blockCount: selection.accounts.length, zoneCount })
            } catch (error) {
              const raw = error instanceof Error ? error.message : ''
              const busy = /正在执行|正在启动|稍后重试|完成后再采集/.test(raw)
              auditRequest(req, finalBlockRequest ? 'admin_jiuyou_final_blocks_started' : 'admin_jiuyou_all_blocks_started', false, { reason: busy ? 'busy' : 'unavailable' }, authUser)
              return sendJson(res, busy ? 409 : 503, {
                ok: false,
                error: busy ? 'collection_busy' : 'jiuyou_block_batch_unavailable',
                message: busy ? '已有采集任务正在执行，请稍后重试'
                  : finalBlockRequest ? '决赛区块并发采集暂不可用，请检查账号配置和采集器'
                    : '区块并发采集暂不可用，请检查账号配置和采集器',
              })
            }
          }

          if (req.method === 'POST' && pathname === '/local-admin/jiuyou/all-group-captures') {
            const input = await readRequestJson(req)
            if (!input || typeof input !== 'object' || Array.isArray(input)) {
              return sendJson(res, 400, { ok: false, error: 'invalid_jiuyou_batch_input', message: '此入口使用已配置的跨服采集账号池，不接受账号或筛选参数' })
            }
            const body = input as Record<string, unknown>
            const validKeys = new Set(['existingLoginJsonOnly', 'concurrency', 'intervalSeconds'])
            const validExistingLoginJsonOnly = !('existingLoginJsonOnly' in body)
              || typeof body.existingLoginJsonOnly === 'boolean'
            const validConcurrency = !('concurrency' in body)
              || (typeof body.concurrency === 'number' && Number.isInteger(body.concurrency)
                && body.concurrency >= 1 && body.concurrency <= 16)
            const validIntervalSeconds = !('intervalSeconds' in body)
              || (typeof body.intervalSeconds === 'number' && Number.isFinite(body.intervalSeconds)
                && body.intervalSeconds >= 0 && body.intervalSeconds <= 300)
            if (Object.keys(body).some(key => !validKeys.has(key))
              || !validExistingLoginJsonOnly || !validConcurrency || !validIntervalSeconds) {
              return sendJson(res, 400, { ok: false, error: 'invalid_jiuyou_batch_input', message: '此入口仅接受有效的账号池采集模式、并发数和请求间隔参数' })
            }
            const existingLoginJsonOnly = body.existingLoginJsonOnly === true
            const settings: JiuyouAllGroupsSettings = {
              concurrency: body.concurrency === undefined ? 16 : body.concurrency as number,
              intervalSeconds: body.intervalSeconds === undefined ? 0 : body.intervalSeconds as number,
            }
            if (!enforceRateLimit(req, res, REQUEST_RATE_LIMITS.jiuyouAllGroups, browserAdmin)) return

            try {

              const [privateRows, runtimeAccounts, regions] = await Promise.all([
                existingLoginJsonOnly ? Promise.resolve([]) : readPrivateAccountRows(), loadStoredAccounts(), loadRoutingRegions(),
              ])
              const options = existingLoginJsonOnly
                ? await buildJiuyouExistingJsonPoolOptions(runtimeAccounts, regions, LOCAL_SECRETS_ROOT)
                : buildJiuyouPoolAccountOptions(privateRows, runtimeAccounts, regions)
              const plan = buildJiuyouAllGroupsPlan(options, existingLoginJsonOnly ? 'existing_json' : 'refresh_credentials')
              if (!plan.accounts.some(row => row.status === 'queued')) {
                return sendJson(res, 400, { ok: false, error: 'jiuyou_accounts_unavailable', message: existingLoginJsonOnly ? '跨服采集账号池没有可用的已有登录 JSON' : '跨服采集账号池没有可用账号，请先补全账号配置' })
              }
              const jobId = await startJiuyouAllGroupsJob(plan, { ...settings, exportPackages: isLocalJiuyouExportRequest(req) })
              auditRequest(req, 'admin_jiuyou_all_groups_started', true, { jobId, accountCount: plan.accounts.length, existingLoginJsonOnly, ...settings }, authUser)
              return sendJson(res, 202, { ok: true, jobId, status: 'queued' })
            } catch (error) {
              const raw = error instanceof Error ? error.message : ''
              const busy = /正在执行|正在启动|稍后重试|完成后再采集/.test(raw)
              auditRequest(req, 'admin_jiuyou_all_groups_started', false, { reason: busy ? 'busy' : 'unavailable' }, authUser)
              return sendJson(res, busy ? 409 : 503, {
                ok: false,
                error: busy ? 'collection_busy' : 'jiuyou_batch_unavailable',
                message: busy ? '已有采集任务正在执行，请稍后重试' : '全部账号分组任务暂不可用，请检查账号库和采集器',
              })
            }
          }

          const accountJiuyouJsonCaptureMatch = pathname.match(/^\/local-admin\/cross-accounts\/([^/]+)\/jiuyou-group-captures$/)
          if (req.method === 'POST' && accountJiuyouJsonCaptureMatch) {
            const input = await readRequestJson(req)
            if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length) {
              return sendJson(res, 400, { ok: false, error: 'invalid_jiuyou_account_input', message: '此入口仅使用当前账号的已有登录 JSON' })
            }
            if (!enforceRateLimit(req, res, REQUEST_RATE_LIMITS.jiuyouAllGroups, browserAdmin)) return

            try {

              const accountId = decodeURIComponent(accountJiuyouJsonCaptureMatch[1])
              const [runtimeAccounts, regions] = await Promise.all([loadStoredAccounts(), loadRoutingRegions()])
              const matchingAccounts = runtimeAccounts.filter(account => account.id === accountId)
              if (!matchingAccounts.length) {
                return sendJson(res, 404, { ok: false, error: 'cross_account_not_found', message: '未找到当前跨服采集账号' })
              }
              const options = await buildJiuyouExistingJsonPoolOptions(matchingAccounts, regions, LOCAL_SECRETS_ROOT)
              const plan = buildJiuyouAllGroupsPlan(options, 'existing_json')
              if (!plan.accounts.some(row => row.status === 'queued')) {
                return sendJson(res, 400, { ok: false, error: 'jiuyou_login_json_unavailable', message: '当前账号没有可用的已有登录 JSON' })
              }
              const jobId = await startJiuyouAllGroupsJob(plan, { concurrency: 1, intervalSeconds: 0, exportPackages: isLocalJiuyouExportRequest(req) })
              auditRequest(req, 'admin_jiuyou_account_json_started', true, { jobId, accountId }, authUser)
              return sendJson(res, 202, { ok: true, jobId, status: 'queued' })
            } catch (error) {
              const raw = error instanceof Error ? error.message : ''
              const busy = /正在执行|正在启动|稍后重试|完成后再采集/.test(raw)
              auditRequest(req, 'admin_jiuyou_account_json_started', false, { reason: busy ? 'busy' : 'unavailable' }, authUser)
              return sendJson(res, busy ? 409 : 503, {
                ok: false,
                error: busy ? 'collection_busy' : 'jiuyou_batch_unavailable',
                message: busy ? '已有采集任务正在执行，请稍后重试' : '当前 JSON 分组采集暂不可用',
              })
            }
          }

          if (req.method === 'POST' && pathname === '/local-admin/jiuyou/captures') {

            try {

              const accountId = await resolveJiuyouCaptureAccount(await readRequestJson(req))
              const jobId = await startJiuyouCaptureJob(accountId)
              auditRequest(req, 'admin_jiuyou_capture_started', true, { jobId })
              return sendJson(res, 202, { ok: true, jobId, status: 'queued' })
            } catch (error) {
              const rawMessage = error instanceof Error ? error.message : '九幽分组采集启动失败'
              const busy = rawMessage.includes('正在执行') || rawMessage.includes('稍后重试')
              const sensitive = /runtime|secrets|password|token|workbook|xlsx|csv|login_material/i.test(rawMessage)
              const message = busy || !sensitive ? rawMessage : '九幽账号配置暂不可用，请稍后重试'
              auditRequest(req, 'admin_jiuyou_capture_started', false, { reason: busy ? 'busy' : 'invalid_input' })
              return sendJson(res, busy ? 409 : 400, {
                ok: false,
                error: busy ? 'collection_busy' : 'jiuyou_account_invalid',
                message,
              })
            }
          }

          const jiuyouSettlementMatch = pathname.match(/^\/local-admin\/jiuyou\/captures\/([^/]+)\/settlement$/)
          if (jiuyouSettlementMatch && req.method === 'POST') {
            const captureId = decodeURIComponent(jiuyouSettlementMatch[1])
            let input: unknown = {}
            const hasRequestBody = Number(req.headers['content-length'] || 0) > 0 || Boolean(req.headers['transfer-encoding'])
            if (hasRequestBody) {
              try {
                input = await readRequestJson(req)
              } catch {
                auditRequest(req, 'admin_jiuyou_settlement_started', false, { captureId, reason: 'invalid_request' }, authUser)
                return sendJson(res, 400, {
                  ok: false,
                  error: 'invalid_jiuyou_settlement_request',
                  message: '九幽结算请求无效，只能选择已配置的结算账号',
                })
              }
            }
            const store = await loadJiuyouCaptureStore()
            const capture = store.captures.find((item) => item.id === captureId)
            if (!capture) {
              return sendJson(res, 404, { ok: false, error: 'capture_not_found', message: '未找到要结算的九幽分组记录' })
            }

            let selection: ReturnType<typeof selectJiuyouSettlementAccount>
            try {
              const [privateRows, runtimeAccounts, regions, localExportUsage] = await Promise.all([
                readPrivateAccountRows().catch(() => [] as Record<string, string>[]),
                loadStoredAccounts(),
                loadRoutingRegions(),
                loadJiuyouLocalExportUsage(),
              ])
              const usage = [...localExportUsage, ...store.captures]
              selection = selectJiuyouSettlementAccount({
                body: input,
                captureAccountId: capture.accountId,
                settlementAccountIds: capture.settlementAccountIds,
                poolAccountOptions: buildJiuyouPoolAccountOptions(privateRows, runtimeAccounts, regions, usage),
                legacyAccountOptions: buildJiuyouAccountOptions(privateRows, runtimeAccounts, regions, usage),
              })
            } catch {
              auditRequest(req, 'admin_jiuyou_settlement_started', false, { captureId, reason: 'account_catalog_unavailable' }, authUser)
              return sendJson(res, 503, {
                ok: false,
                error: 'jiuyou_account_catalog_unavailable',
                message: '九幽结算账号列表暂不可用，请稍后重试',
              })
            }
            if (!selection.ok) {
              auditRequest(req, 'admin_jiuyou_settlement_started', false, { captureId, reason: selection.error }, authUser)
              return sendJson(res, selection.status, {
                ok: false,
                error: selection.error,
                message: selection.message,
              })
            }

            try {

              let accountId = selection.accountId
              if (selection.source === 'legacy') {
                const saved = await saveJiuyouCredentialByAccountId(accountId)
                if (saved.accountId !== accountId) throw new Error('九幽结算账号配置发生变化，请重试')
              }
              await backupJiuyouCaptureStoreForSettlement()
              const jobId = await startJiuyouSettlementJob(captureId, accountId)
              auditRequest(req, 'admin_jiuyou_settlement_started', true, { captureId, jobId })
              return sendJson(res, 202, { ok: true, jobId, status: 'queued' })
            } catch (error) {
              const rawMessage = error instanceof Error ? error.message : '九幽赛后结算启动失败'
              const busy = rawMessage.includes('正在执行') || rawMessage.includes('稍后重试')
              const sensitive = /runtime|secrets|password|token|session|json|workbook|xlsx|csv|login_material|credential/i.test(rawMessage)
              const message = busy || !sensitive ? rawMessage : '九幽结算账号暂不可用，请稍后重试'
              auditRequest(req, 'admin_jiuyou_settlement_started', false, { captureId, reason: busy ? 'busy' : 'unavailable' })
              return sendJson(res, busy ? 409 : 400, {
                ok: false,
                error: busy ? 'collection_busy' : 'jiuyou_settlement_unavailable',
                message,
              })
            }
          }

          const jiuyouJobMatch = pathname.match(/^\/local-admin\/jiuyou\/jobs\/([^/]+)$/)
          if (jiuyouJobMatch && req.method === 'GET') {
            const jobId = decodeURIComponent(jiuyouJobMatch[1])
            if (!/^[0-9a-f-]{36}$/i.test(jobId)) {
              return sendJson(res, 400, { ok: false, error: 'invalid_job_id', message: '任务编号无效' })
            }
            const job = await readJson(path.join(LOCAL_JIUYOU_JOBS_ROOT, `${jobId}.json`), null as Record<string, unknown> | null)
            if (!job) return sendJson(res, 404, { ok: false, error: 'job_not_found', message: '九幽采集任务不存在' })
            const publicJob = sanitizeJiuyouCaptureJob(job)
            if (job.type === 'jiuyou-group-capture') {
              // Do not trust collector-supplied scope fields here. The public
              // result is resolved only through the saved capture IDs and its
              // actual group IDs, never account routing, detected-only guesses, or an
              // administrator's later zone/half reclassification.
              delete publicJob.capturedScopes
              if (job.status === 'success' || job.status === 'duplicate') {
                const captureIds = [job.captureId, job.duplicateCaptureId]
                  .filter((value): value is string => typeof value === 'string' && value.length > 0)
                if (captureIds.length) {
                  const store = await loadJiuyouCaptureStore()
                  const capture = store.captures.find((row) => captureIds.includes(row.id))
                  if (capture) {
                    const capturedScopes = actualJiuyouCaptureScopes(capture)
                    if (capturedScopes.length) publicJob.capturedScopes = capturedScopes
                  }
                }
              }
            }
            return sendJson(res, 200, publicJob)
          }

          const jiuyouClassificationMatch = pathname.match(/^\/local-admin\/jiuyou\/captures\/([^/]+)\/classification$/)
          if (jiuyouClassificationMatch && req.method === 'POST') {
            const captureId = decodeURIComponent(jiuyouClassificationMatch[1])
            const input = await readRequestJson(req)
            try {
              const capture = await updateJiuyouCapture(captureId, (current) => applyJiuyouClassification(current, {
                zone: cleanInteger(input.zone) ?? 0,
                half: cleanText(input.half) as JiuyouHalf,
              }))
              if (!capture) return sendJson(res, 404, { ok: false, error: 'capture_not_found', message: '未找到九幽分组记录' })
              auditRequest(req, 'admin_jiuyou_classification_changed', true, { captureId, zone: capture.zone, half: capture.half })
              return sendJson(res, 200, { ok: true, capture })
            } catch (error) {
              return sendJson(res, 400, {
                ok: false,
                error: 'invalid_classification',
                message: error instanceof Error ? error.message : '战区划分无效',
              })
            }
          }

          const jiuyouFactionsMatch = pathname.match(/^\/local-admin\/jiuyou\/captures\/([^/]+)\/factions$/)
          if (jiuyouFactionsMatch && req.method === 'POST') {
            const captureId = decodeURIComponent(jiuyouFactionsMatch[1])
            const input = await readRequestJson(req)
            try {
              if (!Array.isArray(input.factions)) {
                throw new Error('阵营列表无效')
              }
              const factions = input.factions.map((value) => {
                const faction = value && typeof value === 'object' ? value as Record<string, unknown> : {}
                return {
                  label: cleanText(faction.label),
                  unionIds: Array.isArray(faction.unionIds)
                    ? faction.unionIds.map((unionId) => cleanText(unionId))
                    : [],
                  neutral: faction.neutral === true,
                }
              })
              const capture = await updateJiuyouCapture(captureId, (current) => applyJiuyouFactions(current, {
                gameType: cleanInteger(input.gameType) ?? 0,
                groupId: cleanInteger(input.groupId) ?? 0,
                factions,
              }))
              if (!capture) return sendJson(res, 404, { ok: false, error: 'capture_not_found', message: '未找到九幽分组记录' })
              auditRequest(req, 'admin_jiuyou_factions_changed', true, {
                captureId,
                factionCount: factions.length,
              }, authUser)
              return sendJson(res, 200, { ok: true, capture })
            } catch (error) {
              auditRequest(req, 'admin_jiuyou_factions_changed', false, { captureId, reason: 'invalid_input' }, authUser)
              return sendJson(res, 400, {
                ok: false,
                error: 'invalid_jiuyou_factions',
                message: error instanceof Error ? error.message : '阵营划分无效',
              })
            }
          }

          const jiuyouConfirmMatch = pathname.match(/^\/local-admin\/jiuyou\/captures\/([^/]+)\/confirm$/)
          if (jiuyouConfirmMatch && req.method === 'POST') {
            const captureId = decodeURIComponent(jiuyouConfirmMatch[1])
            const capture = await updateJiuyouCapture(captureId, (current) => (
              confirmJiuyouCapture(current, new Date().toISOString())
            ))
            if (!capture) return sendJson(res, 404, { ok: false, error: 'capture_not_found', message: '未找到九幽分组记录' })
            auditRequest(req, 'admin_jiuyou_capture_confirmed', true, { captureId })
            return sendJson(res, 200, { ok: true, capture })
          }

          const jiuyouPublishMatch = pathname.match(/^\/local-admin\/jiuyou\/captures\/([^/]+)\/publish$/)
          if (jiuyouPublishMatch && req.method === 'POST') {
            const captureId = decodeURIComponent(jiuyouPublishMatch[1])
            try {
              const capture = await updateJiuyouCapture(
                captureId,
                (current) => publishJiuyouCapture(current, new Date().toISOString()),
              )
              if (!capture) return sendJson(res, 404, { ok: false, error: 'capture_not_found', message: '未找到九幽分组记录' })
              auditRequest(req, 'admin_jiuyou_capture_published', true, { captureId })
              return sendJson(res, 200, { ok: true, capture })
            } catch (error) {
              auditRequest(req, 'admin_jiuyou_capture_published', false, { captureId, reason: 'not_confirmed' })
              return sendJson(res, 400, {
                ok: false,
                error: 'capture_not_confirmed',
                message: error instanceof Error ? error.message : '九幽分组尚未审核',
              })
            }
          }

          const jiuyouRevokePublishMatch = pathname.match(/^\/local-admin\/jiuyou\/captures\/([^/]+)\/publish\/revoke$/)
          if (jiuyouRevokePublishMatch && req.method === 'POST') {
            const captureId = decodeURIComponent(jiuyouRevokePublishMatch[1])
            try {
              const capture = await updateJiuyouCapture(
                captureId,
                (current) => revokeJiuyouPublication(current),
              )
              if (!capture) return sendJson(res, 404, { ok: false, error: 'capture_not_found', message: '未找到九幽分组记录' })
              auditRequest(req, 'admin_jiuyou_capture_publication_revoked', true, { captureId })
              return sendJson(res, 200, { ok: true, capture })
            } catch (error) {
              auditRequest(req, 'admin_jiuyou_capture_publication_revoked', false, { captureId, reason: 'not_published' })
              return sendJson(res, 400, {
                ok: false,
                error: 'capture_not_published',
                message: error instanceof Error ? error.message : '九幽分组当前未发布',
              })
            }
          }

          const ratingAccountMatch = pathname.match(/^\/local-admin\/cross-regions\/(\d+)\/rating-account$/)
          if (ratingAccountMatch && req.method === 'POST') {
            const regionId = Number(ratingAccountMatch[1])
            const result = await configureRatingAccountForRegion(regionId, await readRequestJson(req))
            return sendJson(res, result.statusCode, result.body)
          }

          if (req.method === 'GET' && pathname === '/local-admin/cross-regions/options') {
            const [regions, { catalog, reference }] = await Promise.all([
              loadMaintainedRegions(),
              loadManualRatingProjectionContext(),
            ])
            const rows = buildAdminCrossRegionOptions(regions, reference)
            return sendJson(res, 200, { rows, mountainCatalogMaxSid: catalog.maxSid })
          }

          const saveCredentialMatch = pathname.match(/^\/local-admin\/cross-regions\/(\d+)\/accounts$/)
          if (saveCredentialMatch && req.method === 'POST') {
            const input = await readRequestJson(req)
            const regionId = Number(saveCredentialMatch[1])
            const accountText = cleanText(input.account)
            const passwordText = cleanText(input.password)
            let crossServerName = cleanText(input.crossServerName)
            let serverRangeText = cleanText(input.serverRange)
            let serverStart = cleanInteger(input.serverStart)
            let serverEnd = cleanInteger(input.serverEnd)
            if (!Number.isSafeInteger(regionId) || regionId <= 0) {
              return sendJson(res, 400, { ok: false, error: 'invalid_region_id', message: 'regionId 无效' })
            }
            if (!accountText || !passwordText) {
              return sendJson(res, 400, { ok: false, error: 'missing_credentials', message: '账号和密码不能为空' })
            }
            if (cleanText(input.source) === 'catalog') {
              const region = (await loadMaintainedRegions()).find((row) => row.id === regionId)
              if (!region) {
                return sendJson(res, 404, { ok: false, error: 'region_not_found', message: '未找到对应跨服' })
              }
              serverStart = cleanInteger(region.bid)
              serverEnd = cleanInteger(region.eid)
              crossServerName = region.display_name || region.name || `跨服 ${regionId}`
              serverRangeText = serverStart != null && serverEnd != null ? `${serverStart}-${serverEnd}` : ''
            }
            if (!crossServerName || !serverRangeText || serverStart == null || serverEnd == null || serverEnd < serverStart) {
              return sendJson(res, 400, { ok: false, error: 'missing_region_meta', message: '跨服名和服段不能为空' })
            }
            const groupName = cleanText(input.groupName)
            if (groupName.length > 64 || /[\r\n\t]/.test(groupName)) {
              return sendJson(res, 400, { ok: false, error: 'invalid_account_group', message: '请填写不超过 64 个字符的单行分组名' })
            }
            const { account, rows } = await saveCrossRegionCredential({
              accountId: cleanText(input.accountId) || undefined,
              createOnly: input.createOnly === true,
              groupName,
              regionId,
              crossServerName,
              serverRange: serverRangeText,
              serverStart,
              serverEnd,
              account: accountText,
              password: passwordText,
              topN: cleanTopN(input.topN),
            })
            return sendJson(res, 201, {
              accountId: account.id,
              status: 'saved',
              account: sanitizeCrossAccount(account),
              rows: rows.map(sanitizeCrossAccount),
            })
          }

          const manualCollectMatch = pathname.match(/^\/local-admin\/cross-regions\/(\d+)\/manual-collect$/)
          if (manualCollectMatch && req.method === 'POST') {
            const input = await readRequestJson(req)
            const regionId = Number(manualCollectMatch[1])
            const accountText = cleanText(input.account)
            const passwordText = cleanText(input.password)
            const crossServerName = cleanText(input.crossServerName)
            const serverRangeText = cleanText(input.serverRange)
            if (!Number.isFinite(regionId)) {
              return sendJson(res, 400, { ok: false, error: 'invalid_region_id', message: 'regionId 无效' })
            }
            if (!accountText || !passwordText) {
              return sendJson(res, 400, { ok: false, error: 'missing_credentials', message: '账号和密码不能为空' })
            }
            if (!crossServerName || !serverRangeText) {
              return sendJson(res, 400, { ok: false, error: 'missing_region_meta', message: '跨服名和服段不能为空' })
            }
            const { account, rows } = await saveCrossRegionCredential({
              accountId: cleanText(input.accountId) || undefined,
              regionId,
              crossServerName,
              serverRange: serverRangeText,
              serverStart: cleanInteger(input.serverStart),
              serverEnd: cleanInteger(input.serverEnd),
              account: accountText,
              password: passwordText,
              topN: cleanTopN(input.topN),
            })
            const jobId = startCollectionJob(account.id)
            return sendJson(res, 202, {
              jobId,
              accountId: account.id,
              status: 'running',
              account: sanitizeCrossAccount(account),
              rows: rows.map(sanitizeCrossAccount),
            })
          }

          const loginCollectMatch = pathname.match(/^\/local-admin\/cross-regions\/(\d+)\/login-collect$/)
          if (loginCollectMatch && req.method === 'POST') {
            const input = await readRequestJson(req)
            const regionId = parseLoginCollectRegionId(loginCollectMatch[1])
            const accountText = cleanText(input.account)
            const passwordText = cleanText(input.password)
            const crossServerName = cleanText(input.crossServerName)
            const serverRangeText = cleanText(input.serverRange)
            if (regionId == null) {
              return sendJson(res, 400, { ok: false, error: 'invalid_region_id', message: 'regionId 无效' })
            }
            if (!accountText || !passwordText) {
              return sendJson(res, 400, { ok: false, error: 'missing_credentials', message: '账号和密码不能为空' })
            }
            if (!crossServerName || !serverRangeText) {
              return sendJson(res, 400, { ok: false, error: 'missing_region_meta', message: '跨服名和服段不能为空' })
            }
            const metadata = validateLoginCollectMetadata({
              crossServerName,
              serverRange: input.serverRange,
              serverStart: input.serverStart,
              serverEnd: input.serverEnd,
              serverId: input.serverId,
            })
            if (!metadata.ok) {
              return sendJson(res, 400, { ok: false, error: metadata.error, message: metadata.message })
            }
            const { account, rows } = await saveCrossRegionCredential({
              accountId: cleanText(input.accountId) || undefined,
              regionId,
              crossServerName: metadata.value.crossServerName,
              serverRange: metadata.value.serverRange,
              serverStart: metadata.value.serverStart,
              serverEnd: metadata.value.serverEnd,
              serverId: metadata.value.serverId,
              account: accountText,
              password: passwordText,
              topN: cleanTopN(input.topN),
            })
            let jobId: string
            try {
              jobId = await startLoginCollectJob(account.id, regionId, metadata.value.serverId)
            } catch (error) {
              if (error instanceof LoginCollectStartError) {
                return sendJson(res, 503, {
                  ok: false,
                  error: 'login_collect_start_unavailable',
                  message: '登录采集任务暂不可用，请稍后重试',
                })
              }
              throw error
            }
            return sendJson(res, 202, {
              jobId,
              accountId: account.id,
              status: 'running',
              account: sanitizeCrossAccount(account),
              rows: rows.map(sanitizeCrossAccount),
            })
          }

          if (pathname === '/local-admin/cross-accounts/private' && req.method === 'POST') {
            const input = await readRequestJson(req)
            if (!cleanText(process.env.WENDINGTAI_CREDENTIAL_VIEW_PASSWORD_HASH)) {
              return sendJson(res, 503, {
                ok: false,
                error: 'credential_view_not_configured',
                message: '私密凭据查看功能尚未配置二级密码',
              })
            }
            if (!credentialViewPasswordMatches(cleanText(input.secondaryPassword))) {
              auditRequest(req, 'admin_private_credentials_viewed', false, { reason: 'invalid_secondary_password' }, authUser)
              return sendJson(res, 403, {
                ok: false,
                error: 'invalid_secondary_password',
                message: '二级密码错误',
              })
            }
            const [privateRows, runtimeAccounts] = await Promise.all([
              readPrivateAccountRows(),
              loadStoredAccounts(),
            ])
            const rows = await sortPrivateAccountRows(privateRows)
            const runtimeByAccount = new Map(runtimeAccounts.map((account) => [account.id, account]))
            const runtimeByRegion = new Map(
              runtimeAccounts
                .filter((account) => account.regionId)
                .map((account) => [Number(account.regionId), account]),
            )
            return sendJson(res, 200, {
              rows: rows
                .map((row) => privateAccountPayloadRow(
                  row,
                  runtimeByAccount.get(cleanText(row.account_id))
                    || runtimeByRegion.get(cleanNumber(row.region_id) || 0),
                ))
                .filter((row) => row.regionId && row.account),
            })
          }

          const regionSettingsMatch = pathname.match(/^\/local-admin\/cross-regions\/(\d+)\/settings$/)
          if (regionSettingsMatch && req.method === 'POST') {
            return await accountStorage.run(async () => {
              const input = await readRequestJson(req)
              const regionId = Number(regionSettingsMatch[1])
              const topN = cleanTopN(input.topN)
              const accounts = await loadStoredAccounts()
              const nextAccounts = accounts.map((account) => (
                account.regionId === regionId
                  ? { ...account, topN, updatedAt: new Date().toISOString() }
                  : account
              ))
              await writeJson(LOCAL_ACCOUNTS_FILE, nextAccounts)
              const privateRows = await readPrivateAccountRows()
              await writePrivateAccountRows(privateRows.map((row) => (
                Number(row.region_id) === regionId ? { ...row, top_n: String(topN) } : row
              )))
              return sendJson(res, 200, { ok: true, rows: nextAccounts.map(sanitizeCrossAccount) })
            })
          }

          if (pathname === '/local-admin/rating-accounts/monthly-update' && req.method === 'POST') {
            const input = await readRequestJson(req)
            const concurrency = input.concurrency === undefined ? updateConcurrencyDefaults.rating : input.concurrency
            if (!validUpdateConcurrency('rating', concurrency)) {
              return sendJson(res, 400, { error: 'invalid_concurrency', message: '并发数须为 1 到 ' + updateConcurrencyLimits.rating + ' 之间的整数' })
            }
            const jobId = startRatingMonthlyUpdateJob({ onlyPendingMonth: input.onlyPendingMonth === true, concurrency })
            return sendJson(res, 202, { jobId, status: 'running', concurrency })
          }

          if (pathname === '/local-admin/full-union-pool/update' && req.method === 'POST') {
            const input = await readRequestJson(req)
            const concurrency = input.concurrency === undefined ? updateConcurrencyDefaults.union : input.concurrency
            if (!validUpdateConcurrency('union', concurrency)) {
              return sendJson(res, 400, { error: 'invalid_concurrency', message: '并发数须为 1 到 ' + updateConcurrencyLimits.union + ' 之间的整数' })
            }
            const jobId = startFullUnionUpdateJob({ onlyPendingToday: input.onlyPendingToday === true, concurrency })
            return sendJson(res, 202, { jobId, status: 'running', concurrency })
          }

          if (pathname === '/local-admin/full-member-pool/update' && req.method === 'POST') {
            const input = await readRequestJson(req)
            const concurrency = input.concurrency === undefined ? updateConcurrencyDefaults.member : input.concurrency
            if (!validUpdateConcurrency('member', concurrency)) {
              return sendJson(res, 400, { error: 'invalid_concurrency', message: '并发数须为 1 到 ' + updateConcurrencyLimits.member + ' 之间的整数' })
            }
            const jobId = startFullMemberUpdateJob({ onlyPendingToday: input.onlyPendingToday === true, concurrency })
            return sendJson(res, 202, { jobId, status: 'running', concurrency })
          }

          if (pathname === '/local-admin/full-pool/active' && req.method === 'GET') {
            // Legacy pages treat every non-union job as a member job. Keep rating separate.
            return sendJson(res, 200, {
              jobs: fullPoolControl.active(),
              ratingJob: activeRatingUpdate && { jobId: activeRatingUpdateJobId, ...activeRatingUpdate },
              concurrencyLimits: updateConcurrencyLimits, concurrencyDefaults: updateConcurrencyDefaults,
            })
          }

          const fullPoolStopMatch = pathname.match(/^\/local-admin\/full-(union|member)-pool\/jobs\/([A-Za-z0-9_-]{1,128})\/stop$/)
          if (fullPoolStopMatch && req.method === 'POST') {
            const kind = fullPoolStopMatch[1] as FullPoolKind
            const jobId = fullPoolStopMatch[2]
            try {
              const result = await fullPoolControl.stop(kind, jobId)
              if (result === 'not_owned') {
                const job = await readCollectionJob(jobId)
                if (job?.type === `full-${kind}-update` && job.status === 'stopped') {
                  return sendJson(res, 200, { jobId, status: 'stopped' })
                }
                return sendJson(res, 409, { ok: false, error: 'collection_job_not_controlled',
                  message: '该任务已结束，或不是本服务当前持有的采集进程；未终止任何其他进程' })
              }
              return sendJson(res, result === 'stopped' ? 200 : 202, { jobId, status: result })
            } catch {
              return sendJson(res, 503, { ok: false, error: 'collection_stop_unconfirmed', message: '停止请求尚未确认，请重试；不会显示为已停止' })
            }
          }

          const fullMemberJobMatch = pathname.match(/^\/local-admin\/full-member-pool\/jobs\/([^/]+)$/)
          if (fullMemberJobMatch && req.method === 'GET') {
            const jobId = decodeURIComponent(fullMemberJobMatch[1])
            const job = fullPoolControl.project('member', jobId, await readCollectionJob(jobId))
            if (job) return sendJson(res, 200, job)
            if (activeFullMemberUpdateJobId === jobId) {
              return sendJson(res, 200, {
                id: jobId,
                type: 'full-member-update',
                mode: activeFullMemberUpdateMode || 'all-existing',
                status: 'running',
                phase: 'sessions',
                createdAt: new Date().toISOString(),
                finishedAt: null,
                message: '正在启动全妖盟成员采集器',
                unionTotal: 0,
                unionCompleted: 0,
                unionSuccess: 0,
                unionFailed: 0,
                memberTotal: 0,
                memberCompleted: 0,
                attributeSuccess: 0,
                attributeFailed: 0,
              })
            }
            return sendJson(res, 404, {
              ok: false,
              error: 'full_member_job_not_found',
              message: '未找到全妖盟成员更新任务',
            })
          }

          const fullUnionJobMatch = pathname.match(/^\/local-admin\/full-union-pool\/jobs\/([^/]+)$/)
          if (fullUnionJobMatch && req.method === 'GET') {
            const jobId = decodeURIComponent(fullUnionJobMatch[1])
            const job = fullPoolControl.project('union', jobId, await readCollectionJob(jobId))
            if (job) return sendJson(res, 200, job)
            if (activeFullUnionUpdateJobId === jobId) {
              return sendJson(res, 200, {
                id: jobId,
                type: 'full-union-update',
                mode: activeFullUnionUpdateMode || 'all-existing',
                status: 'running',
                createdAt: new Date().toISOString(),
                finishedAt: null,
                message: '正在启动全妖盟采集器',
                total: 0,
                completed: 0,
                success: 0,
                unavailable: 0,
                failed: 0,
                stale: 0,
              })
            }
            return sendJson(res, 404, {
              ok: false,
              error: 'full_union_job_not_found',
              message: '未找到全妖盟更新任务',
            })
          }

          const ratingJobMatch = pathname.match(/^\/local-admin\/rating-update\/jobs\/([^/]+)$/)
          if (ratingJobMatch && req.method === 'GET') {
            const jobId = decodeURIComponent(ratingJobMatch[1])
            const job = await readCollectionJob(jobId)
            if (job) return sendJson(res, 200, job)
            if (activeRatingUpdateJobId === jobId) {
              return sendJson(res, 200, {
                id: jobId,
                type: 'rating-monthly-update',
                mode: activeRatingUpdate?.mode || 'all-rating',
                configuredConcurrency: activeRatingUpdate?.concurrency,
                status: 'running',
                createdAt: new Date().toISOString(),
                finishedAt: null,
                message: '正在启动成员评级更新脚本',
                total: 0,
                success: 0,
                failed: 0,
                skipped: 0,
                results: [],
              })
            }
            return sendJson(res, 404, { ok: false, error: 'rating_update_job_not_found', message: '未找到成员评级更新任务' })
          }

          if (pathname === '/local-admin/supreme-daily/recalculate' && (req.method === 'GET' || req.method === 'POST')) {
            if (req.method === 'POST' && !supremeDailyMode) {
              return sendJson(res, 409, { error: 'supreme_daily_mode_disabled', message: '当前为按需预测模式，无需手动重算。' })
            }
            try {
              return req.method === 'GET'
                ? sendJson(res, 200, supremeDailyRecalculation.status())
                : sendJson(res, 202, supremeDailyRecalculation.start())
            } catch {
              return sendJson(res, 503, {
                error: 'supreme_daily_recalculation_unavailable',
                message: '暂时无法访问至尊线重算，请稍后重试。',
              })
            }
          }

          if (pathname === '/local-admin/rating-management' && req.method === 'GET') {
            if (url.searchParams.has('month') || url.searchParams.has('ratingMonth')) {
              return sendJson(res, 400, {
                error: 'current_month_only',
                message: '评级管理只显示当月',
              })
            }
            const month = currentManualRatingMonth()
            const accountsVersion = await fileVersion(LOCAL_ACCOUNTS_FILE)
            const excluded = [...siteAuth.excludedAllianceIds()].sort()
            const key = `${month}|${accountsVersion}|${excluded.join(',')}`
            const refresh = url.searchParams.get('refresh') === '1'
            // Aggregating thousands of guilds from the history database takes
            // seconds. Keep a fresh snapshot for a minute, then serve it stale
            // while one background refresh runs; an explicit refresh waits for
            // the new aggregate instead.
            const startRefresh = (stale?: RatingManagementData) => {
              let pending: Promise<RatingManagementData>
              pending = loadAdminRatingManagement().then((value) => {
                if (ratingManagementSwr?.pending === pending) {
                  ratingManagementSwr = { key, value, freshUntil: Date.now() + 60_000 }
                }
                return value
              }, (error: unknown) => {
                if (ratingManagementSwr?.pending === pending) {
                  ratingManagementSwr = stale
                    ? { key, value: stale, freshUntil: 0 }
                    : null
                }
                throw error
              })
              pending.catch(() => undefined)
              ratingManagementSwr = { key, value: stale, freshUntil: 0, pending }
              return pending
            }
            const cached = ratingManagementSwr?.key === key ? ratingManagementSwr : null
            let management: RatingManagementData
            if (!refresh && cached?.value) {
              if (cached.freshUntil > Date.now()) {
                management = cached.value
              } else {
                if (!cached.pending) startRefresh(cached.value)
                management = cached.value
              }
            } else if (cached?.pending) {
              management = await cached.pending
            } else {
              management = await startRefresh(cached?.value)
            }
            return sendJsonCompact(res, 200, management)
          }

          if (pathname === '/local-admin/manual-rating/blocks' && req.method === 'GET') {
            try {
              return sendJson(res, 200, await loadManualRatingBlocksPreview())
            } catch (error) {
              const message = error instanceof Error && error.message.length <= 120
                ? error.message
                : '评级区块启动器暂不可用'
              return sendJson(res, 503, {
                ok: false,
                error: 'manual_rating_blocks_unavailable',
                message,
              })
            }
          }

          if (pathname === '/local-admin/manual-rating/block-batches' && req.method === 'POST') {
            if (!enforceRateLimit(req, res, REQUEST_RATE_LIMITS.manualRatingBlockStart, browserAdmin)) return
            let input: unknown
            try {
              input = await readRequestJson(req)
            } catch {
              return sendJson(res, 400, {
                ok: false,
                error: 'invalid_manual_rating_block_input',
                message: '请求内容无效',
              })
            }
            try {
              const result = await startManualRatingBlockBatch(input)
              auditRequest(req, 'admin_manual_rating_block_batch_started', true, {
                batchId: result.batchId,
                blocks: result.blockNumbers,
                concurrency: result.concurrency,
              }, authUser)
              return sendJson(res, 202, { ok: true, ...result })
            } catch (error) {
              const message = error instanceof Error ? error.message : '无法启动评级区块采集'
              if (error instanceof RangeError) {
                auditRequest(req, 'admin_manual_rating_block_batch_started', false, {
                  reason: 'invalid_request',
                }, authUser)
                return sendJson(res, 400, {
                  ok: false,
                  error: 'invalid_manual_rating_block_request',
                  message,
                })
              }
              if (message.includes('正在执行')) {
                auditRequest(req, 'admin_manual_rating_block_batch_started', false, {
                  reason: 'busy',
                }, authUser)
                return sendJson(res, 409, {
                  ok: false,
                  error: 'manual_rating_block_batch_busy',
                  message,
                })
              }
              throw error
            }
          }

          const manualRatingBlockBatchMatch = pathname.match(/^\/local-admin\/manual-rating\/block-batches\/([^/]+)$/)
          if (manualRatingBlockBatchMatch && req.method === 'GET') {
            const batch = await readManualRatingBlockBatch(decodeURIComponent(manualRatingBlockBatchMatch[1]))
            if (!batch) {
              return sendJson(res, 404, {
                ok: false,
                error: 'manual_rating_block_batch_not_found',
                message: '未找到评级区块采集批次',
              })
            }
            return sendJson(res, 200, { ok: true, batch })
          }

          if (pathname === '/local-admin/manual-rating/coverage' && req.method === 'GET') {
            const context = await loadManualRatingBackfillPlanningContext()
            let requested: { minSid: number; maxSid: number }
            try {
              requested = parseManualRatingQueryRange(
                url.searchParams.get('minSid'),
                url.searchParams.get('maxSid'),
                context.catalog.maxSid,
              )
            } catch {
              return sendJson(res, 400, {
                ok: false,
                error: 'invalid_manual_rating_range',
                message: '目标山头范围无效或超出当前山头目录',
              })
            }
            const coverage = buildManualRatingCoverage({
              ...requested,
              targets: context.targets,
              accounts: context.safeAccounts,
            })
            const ratingMonth = currentManualRatingMonth()
            const combined = await loadAdminRatingManagement(requested)
            const incompleteIds = combined.dataAvailable ? new Set(combined.regions.flatMap(region =>
              region.unions.filter(union => union.backfillReason != null && union.backfillReason !== 'complete')
                .map(union => union.unionId))) : null
            let currentState: ReturnType<typeof buildManualRatingCurrentStateSummary>
            try {
              const version = await readAdminQueryVersion({ dbPath: LOCAL_HISTORY_DB, context: [ratingMonth] })
              const keys = await monthlyRatingKeysSnapshot.get(version, async () => {
                const observed = await queryAdminMonthlyRatingKeys({
                  pythonCommand: PYTHON_COMMAND,
                  scriptPath: LOCAL_HISTORY_DB_SCRIPT,
                  dbPath: LOCAL_HISTORY_DB,
                  ratingMonth,
                  signal: adminQueryAbort.signal,
                })
                if (!observed.dataAvailable) throw new Error('rating_keys_unavailable')
                return observed.keys
              })
              const successfulKeys = projectMonthlyRatingKeys(
                keys,
                context.targets,
                await loadCurrentRegionCatalog(),
              )
              currentState = buildManualRatingObservedStateSummary(
                context.targets,
                successfulKeys,
                requested.minSid,
                requested.maxSid,
                ratingMonth,
              )
            } catch {
              currentState = buildManualRatingCurrentStateSummary(
                // A failed database check is unknown, never a latest-job failure
                // masquerading as cumulative current-month missing ratings.
                null,
                requested.minSid,
                requested.maxSid,
                ratingMonth,
              )
            }
            return sendJson(res, 200, projectManualRatingCoverage(coverage, context.catalog.maxSid, {
              unconfiguredAccountCount: context.safeAccounts.filter((account) => !account.manualRatingScope).length,
              currentState,
              backfillDataAvailable: combined.dataAvailable,
              pendingBackfillSids: context.targets
                .filter(target => (incompleteIds === null || incompleteIds.has(target.targetUnionId)) && target.targetSid >= requested.minSid && target.targetSid <= requested.maxSid)
                .map(target => target.targetSid),
            }))
          }

          if (pathname === '/local-admin/manual-rating/jobs' && req.method === 'POST') {
            const input = await readRequestJson(req)
            try {
              const jobId = await startManualRatingBackfillJob(input)
              auditRequest(req, 'admin_manual_rating_backfill_started', true, {
                jobId,
                minSid: cleanInteger(input.minSid),
                maxSid: cleanInteger(input.maxSid),
              }, authUser)
              return sendJson(res, 202, { jobId, status: 'pending' })
            } catch (error) {
              const message = error instanceof Error ? error.message : '无法启动手动补评级任务'
              if (error instanceof RangeError) {
                return sendJson(res, 400, { ok: false, error: 'invalid_manual_rating_range', message })
              }
              if (message.includes('正在执行')) {
                return sendJson(res, 409, { ok: false, error: 'manual_rating_job_conflict', message })
              }
              throw error
            }
          }

          const manualRatingJobMatch = pathname.match(/^\/local-admin\/manual-rating\/jobs\/([^/]+)$/)
          if (manualRatingJobMatch && req.method === 'GET') {
            const jobId = manualRatingJobMatch[1]
            const artifact = await readManualRatingBackfillJob(jobId)
            const job = artifact
              ? projectManualRatingBackfillJob(artifact.job, artifact.attempts)
              : null
            if (job) return sendJson(res, 200, job)
            return sendJson(res, 404, {
              ok: false,
              error: 'manual_rating_job_not_found',
              message: '未找到手动补评级任务',
            })
          }

          // A successful response means the storage lease and account reservation
          // have both been released; the client can collect immediately after a save.
          const scopeResult = (status: number, body: Record<string, unknown>) => ({ status, body })
          const scopeBusy = () => scopeResult(409, {
            ok: false, error: 'manual_rating_scope_busy',
            message: '范围保存或账号采集正在执行，暂不能修改或清除山头范围',
          })
          const manualRatingScopePostMatch = pathname.match(/^\/local-admin\/cross-accounts\/([^/]+)\/manual-rating-scope$/)
          if (manualRatingScopePostMatch && req.method === 'POST') {
            const accountId = decodeURIComponent(manualRatingScopePostMatch[1])
            const input = await readRequestJson(req)
            const result = await pendingScopeWrites.run(accountId, scopeBusy, async () => {
              const accounts = await loadStoredAccounts()
              const account = accounts.find((row) => row.id === accountId)
              if (!account) {
                return scopeResult(404, { ok: false, error: 'cross_account_not_found', message: '未找到跨区账号' })
              }
              const { catalog } = await loadManualRatingProjectionContext()
              let scope: { minSid: number; maxSid: number }
              try {
                scope = normalizeManualRatingScope(input, catalog.maxSid)
              } catch {
                return scopeResult(400, {
                  ok: false,
                  error: 'invalid_manual_rating_scope',
                  message: '范围无效，请填写当前山头目录内的有效整数范围',
                })
              }
              const updatedAt = new Date().toISOString()
              const updated: StoredCrossAccount = {
                ...account,
                manualRatingScope: {
                  ...scope,
                  updatedAt,
                },
                updatedAt,
              }
              const nextAccounts = accounts.map((row) => row.id === accountId ? updated : row)
              await writeJsonAtomic(LOCAL_ACCOUNTS_FILE, nextAccounts)
              const safeRows = await sanitizeStoredCrossAccounts(nextAccounts)
              const safeAccount = safeRows.find((row) => row.id === accountId)
              auditRequest(req, 'admin_cross_account_manual_rating_scope_saved', true, {
                accountId,
                minSid: scope.minSid,
                maxSid: scope.maxSid,
              }, authUser)
              return scopeResult(200, { ok: true, account: safeAccount, rows: safeRows })
            })
            return sendJson(res, result.status, result.body)
          }

          const manualRatingScopeDeleteMatch = pathname.match(/^\/local-admin\/cross-accounts\/([^/]+)\/manual-rating-scope$/)
          if (manualRatingScopeDeleteMatch && req.method === 'DELETE') {
            const accountId = decodeURIComponent(manualRatingScopeDeleteMatch[1])
            const result = await pendingScopeWrites.run(accountId, scopeBusy, async () => {
              const accounts = await loadStoredAccounts()
              const account = accounts.find((row) => row.id === accountId)
              if (!account) {
                return scopeResult(404, { ok: false, error: 'cross_account_not_found', message: '未找到跨区账号' })
              }
              const { manualRatingScope: _manualRatingScope, ...accountWithoutScope } = account
              const updated: StoredCrossAccount = {
                ...accountWithoutScope,
                updatedAt: new Date().toISOString(),
              }
              const nextAccounts = accounts.map((row) => row.id === accountId ? updated : row)
              await writeJsonAtomic(LOCAL_ACCOUNTS_FILE, nextAccounts)
              const safeRows = await sanitizeStoredCrossAccounts(nextAccounts)
              const safeAccount = safeRows.find((row) => row.id === accountId)
              auditRequest(req, 'admin_cross_account_manual_rating_scope_cleared', true, { accountId }, authUser)
              return scopeResult(200, { ok: true, account: safeAccount, rows: safeRows })
            })
            return sendJson(res, result.status, result.body)
          }

          const manualRatingCollectionMatch = pathname.match(
            /^\/local-admin\/cross-accounts\/([^/]+)\/manual-rating-collection$/,
          )
          if (manualRatingCollectionMatch && req.method === 'POST') {
            const accountId = decodeURIComponent(manualRatingCollectionMatch[1])
            const input = await readRequestJson(req)
            const accounts = await loadStoredAccounts()
            const account = accounts.find((row) => row.id === accountId)
            if (!account) {
              return sendJson(res, 404, { ok: false, error: 'cross_account_not_found', message: '未找到跨区账号' })
            }
            if (!account.manualRatingScope) {
              return sendJson(res, 400, {
                ok: false,
                error: 'manual_rating_scope_missing',
                message: '请先保存手动山头范围',
              })
            }
            try {
              const result = await startCrossAccountManualRatingCollectionJob(accountId, input)
              auditRequest(req, 'admin_cross_account_manual_rating_collection_started', true, {
                accountId,
                jobId: result.jobId,
                minSid: result.requestedMinSid,
                maxSid: result.requestedMaxSid,
              }, authUser)
              return sendJson(res, 202, { ...result, status: 'running' })
            } catch (error) {
              const message = error instanceof Error ? error.message : '无法启动单账号手动补评级任务'
              if (error instanceof RangeError || error instanceof ManualRatingScopeConflictError || message.includes('正在执行')) {
                auditRequest(req, 'admin_cross_account_manual_rating_collection_rejected', false, {
                  accountId,
                  requestedMinSid: cleanInteger(input.minSid),
                  requestedMaxSid: cleanInteger(input.maxSid),
                  savedMinSid: account.manualRatingScope.minSid,
                  savedMaxSid: account.manualRatingScope.maxSid,
                  reason: message,
                }, authUser)
              }
              if (error instanceof ManualRatingScopeConflictError) {
                return sendJson(res, 409, { ok: false, error: 'manual_rating_scope_changed', message })
              }
              if (error instanceof RangeError) {
                return sendJson(res, 400, { ok: false, error: 'invalid_manual_rating_scope', message })
              }
              if (message.includes('正在执行')) {
                return sendJson(res, 409, { ok: false, error: 'manual_rating_job_conflict', message })
              }
              throw error
            }
          }

          const collectMatch = pathname.match(/^\/local-admin\/cross-accounts\/([^/]+)\/collect$/)
          if (collectMatch && req.method === 'POST') {
            const accountId = decodeURIComponent(collectMatch[1])
            const accounts = await loadStoredAccounts()
            if (!accounts.some((account) => account.id === accountId)) {
              return sendJson(res, 404, { ok: false, error: 'cross_account_not_found', message: '未找到跨区账号' })
            }
            const jobId = startCollectionJob(accountId)
            return sendJson(res, 202, { jobId, status: 'running' })
          }

          const mumuLoginMaterialMatch = pathname.match(/^\/local-admin\/cross-accounts\/([^/]+)\/mumu-login-material$/)
          if (mumuLoginMaterialMatch && req.method === 'POST') {
            if (!isLocalJiuyouExportRequest(req)) {
              return sendJson(res, 403, {
                ok: false,
                error: 'local_mumu_only',
                message: '当前 MuMu 登录 JSON 只能在本机管理页获取',
              })
            }
            const accountId = decodeURIComponent(mumuLoginMaterialMatch[1])
            const accounts = await loadStoredAccounts()
            if (!accounts.some((account) => account.id === accountId)) {
              return sendJson(res, 404, { ok: false, error: 'cross_account_not_found', message: '未找到跨区账号' })
            }
            const jobId = startMumuLoginMaterialJob(accountId)
            auditRequest(req, 'admin_cross_account_mumu_login_material_started', true, { accountId, jobId }, authUser)
            return sendJson(res, 202, { jobId, status: 'running' })
          }

          const ratingCollectMatch = pathname.match(/^\/local-admin\/cross-accounts\/([^/]+)\/rating-collection$/)
          if (ratingCollectMatch && req.method === 'POST') {
            const accountId = decodeURIComponent(ratingCollectMatch[1])
            const accounts = await loadStoredAccounts()
            const account = accounts.find((row) => row.id === accountId)
            if (!account) {
              return sendJson(res, 404, { ok: false, error: 'cross_account_not_found', message: '未找到跨区账号' })
            }
            if (account.ratingAccount !== true) {
              return sendJson(res, 400, { ok: false, error: 'not_rating_account', message: '该账号未配置为评级账号' })
            }
            const jobId = startRatingCollectionJob(accountId)
            return sendJson(res, 202, { jobId, status: 'running' })
          }

          const collectExistingMatch = pathname.match(/^\/local-admin\/cross-accounts\/([^/]+)\/collect-existing$/)
          if (collectExistingMatch && req.method === 'POST') {
            const accountId = decodeURIComponent(collectExistingMatch[1])
            const accounts = await loadStoredAccounts()
            const account = accounts.find((row) => row.id === accountId)
            if (!account) {
              return sendJson(res, 404, { ok: false, error: 'cross_account_not_found', message: '未找到跨区账号' })
            }
            if (!cleanText(account.loginMaterialPath)) {
              return sendJson(res, 400, {
                ok: false,
                error: 'login_material_missing',
                message: '该账号没有登录 JSON，请先采集当前 MuMu 登录',
              })
            }
            const jobId = startCollectionJob(accountId, { useExistingLogin: true })
            return sendJson(res, 202, { jobId, status: 'running' })
          }

          const refreshLoginMaterialMatch = pathname.match(/^\/local-admin\/cross-accounts\/([^/]+)\/refresh-login-material$/)
          if (refreshLoginMaterialMatch && req.method === 'POST') {
            const accountId = decodeURIComponent(refreshLoginMaterialMatch[1])
            const input = await readRequestJson(req)
            const accounts = await loadStoredAccounts()
            const account = accounts.find((row) => row.id === accountId)
            if (!account) {
              return sendJson(res, 404, { ok: false, error: 'cross_account_not_found', message: '未找到跨区账号' })
            }
            let serverId: number | undefined
            if (input.serverId != null || input.selectionJobId != null) {
              const previous = typeof input.selectionJobId === 'string' ? await readCollectionJob(input.selectionJobId) : null
              try { serverId = validateLoginServerSelection(input, previous, accountId) } catch {
                return sendJson(res, 400, { ok: false, error: 'login_server_selection_invalid', message: '区服选择不属于该账号的有效候选，或任务已过期，请重新确认' })
              }
            }
            const jobId = startRefreshLoginMaterialJob(accountId, serverId, cleanText(account.loginMethod) || undefined)
            return sendJson(res, 202, { jobId, status: 'running' })
          }

          const accountSettingsMatch = pathname.match(/^\/local-admin\/cross-accounts\/([^/]+)\/settings$/)
          if (accountSettingsMatch && req.method === 'POST') {
            return await accountStorage.run(async () => {
              const input = await readRequestJson(req)
              const accountId = decodeURIComponent(accountSettingsMatch[1])
              const topN = cleanTopN(input.topN)
              const accounts = await loadStoredAccounts()
              const account = accounts.find((row) => row.id === accountId)
              if (!account) {
                return sendJson(res, 404, { ok: false, error: 'cross_account_not_found', message: '未找到跨区账号' })
              }
              const updated = { ...account, topN, updatedAt: new Date().toISOString() }
              const nextAccounts = accounts.map((row) => row.id === accountId ? updated : row)
              await writeJson(LOCAL_ACCOUNTS_FILE, nextAccounts)
              const privateRows = await readPrivateAccountRows()
              await writePrivateAccountRows(privateRows.map((row) => (
                cleanText(row.account_id) === accountId ? { ...row, top_n: String(topN) } : row
              )))
              return sendJson(res, 200, {
                ok: true,
                account: sanitizeCrossAccount(updated),
                rows: nextAccounts.map(sanitizeCrossAccount),
            })
            })
          }

          const accountLoginMethodMatch = pathname.match(/^\/local-admin\/cross-accounts\/([^/]+)\/login-method$/)
          if (accountLoginMethodMatch && req.method === 'POST') {
            return await accountStorage.run(async () => {
              const accountId = decodeURIComponent(accountLoginMethodMatch[1])
              const input = await readRequestJson(req)
              const loginMethod = cleanText(input.loginMethod)
              if (loginMethod !== 'legacy' && loginMethod !== 'ni') {
                return sendJson(res, 400, {
                  ok: false, error: 'invalid_login_method', message: '登录方式只能是 legacy 或 ni',
                })
              }
              if (activeCollectionAccounts.has(accountId)) {
                return sendJson(res, 409, {
                  ok: false, error: 'account_task_running', message: '该账号正在执行任务，完成后再切换登录方式',
                })
              }
              const accounts = await loadStoredAccounts()
              const account = accounts.find((row) => row.id === accountId)
              if (!account) {
                return sendJson(res, 404, { ok: false, error: 'cross_account_not_found', message: '未找到跨区账号' })
              }
              const updated: StoredCrossAccount = {
                ...account,
                loginMethod,
                updatedAt: new Date().toISOString(),
              }
              const nextAccounts = accounts.map((row) => row.id === accountId ? updated : row)
              await writeJsonAtomic(LOCAL_ACCOUNTS_FILE, nextAccounts)
              const safeRows = await sanitizeStoredCrossAccounts(nextAccounts)
              const safeAccount = safeRows.find((row) => row.id === accountId)
              auditRequest(req, 'admin_cross_account_login_method_saved', true, { accountId, loginMethod }, authUser)
              return sendJson(res, 200, { ok: true, account: safeAccount, rows: safeRows })
            })
          }

          const jobMatch = pathname.match(/^\/local-admin\/collect\/jobs\/([^/]+)$/)
          if (jobMatch && req.method === 'GET') {
            const jobId = decodeURIComponent(jobMatch[1])
            const job = await readCollectionJob(jobId)
            if (job) return sendJson(res, 200, job)
            const runningAccountId = [...activeCollectionAccounts.entries()].find(([, id]) => id === jobId)?.[0]
            if (runningAccountId) {
              return sendJson(res, 200, {
                id: jobId,
                accountId: runningAccountId,
                status: 'running',
                createdAt: new Date().toISOString(),
                finishedAt: null,
                message: '正在启动本地采集器',
              })
            }
            return sendJson(res, 404, { ok: false, error: 'collection_job_not_found', message: '未找到采集任务' })
          }

          const deleteAccountMatch = pathname.match(/^\/local-admin\/cross-accounts\/([^/]+)$/)
          if (deleteAccountMatch && req.method === 'DELETE') {
            return await accountStorage.run(async () => {
              const accountId = decodeURIComponent(deleteAccountMatch[1])
              if (activeCollectionAccounts.has(accountId)) {
                return sendJson(res, 409, {
                  ok: false,
                  error: 'account_collection_running',
                  message: '该账号正在采集，完成后再移除',
                })
              }
              const accounts = await loadStoredAccounts()
              if (!accounts.some((account) => account.id === accountId)) {
                return sendJson(res, 404, { ok: false, error: 'cross_account_not_found', message: '未找到跨区账号' })
              }
              const privateRows = await readPrivateAccountRows()
              await writePrivateAccountRows(privateRows.filter((row) => cleanText(row.account_id) !== accountId))
              const nextAccounts = accounts.filter((account) => account.id !== accountId)
              await writeJson(LOCAL_ACCOUNTS_FILE, nextAccounts)
              return sendJson(res, 200, { ok: true, rows: nextAccounts.map(sanitizeCrossAccount) })
            })
          }

          if (pathname === '/local-admin/cross-accounts') {
            const accounts = await loadStoredAccounts()
            if (req.method === 'GET') {
              const [rows, jsonOptions] = await Promise.all([
                sanitizeStoredCrossAccounts(accounts),
                loadRoutingRegions().then(regions => buildJiuyouExistingJsonPoolOptions(accounts, regions, LOCAL_SECRETS_ROOT)),
              ])
              const readyJsonIds = new Set(jsonOptions.filter(option => option.ready).map(option => option.accountId))
              return sendJson(res, 200, { rows: rows.map(row => ({ ...row, canUseExistingLoginJson: readyJsonIds.has(row.id) })) })
            }
            if (req.method === 'POST') {
              return await accountStorage.run(async () => {
                const accounts = await loadStoredAccounts()
                const input = await readRequestJson(req)
                const account = makeStoredAccount(input)
                const nextAccounts = [account, ...accounts]
                await writeJson(LOCAL_ACCOUNTS_FILE, nextAccounts)
                const safeRows = await sanitizeStoredCrossAccounts(nextAccounts)
                return sendJson(res, 201, {
                  account: safeRows.find((row) => row.id === account.id),
                  rows: safeRows,
              })
              })
            }
          }

          return sendJson(res, 404, { ok: false, error: 'local_endpoint_not_found' })
        } catch (e) {
          if (e instanceof RequestSecurityError) {
            return sendJson(res, e.status, {
              ok: false,
              error: e.code,
              message: e.message,
            })
          }
          return sendJson(res, 400, {
            ok: false,
            error: 'local_endpoint_failed',
            message: e instanceof Error ? e.message : String(e),
          })
        }
  }
}

/**
 * 自定义 /api 中间件转发原站。
 * （本机 vite 内置 proxy 曾对 GET 返回 SPA HTML，故不用默认 proxy。）
 */
function apiMiddleware(): HttpMiddleware {
  return async (req, res, next) => {
        if (!req.url?.startsWith('/api')) return next()

        try {
          const requestUrl = new URL(req.url || '/', 'http://127.0.0.1')
          const pathname = requestUrl.pathname
          const body = await readLimitedBody(req, pathname.startsWith('/api/game-login/captchas')
            ? 12 * 1024 : SECURITY_CONFIG.maxBodyBytes)
          const sessionToken = requestSessionToken(req)
          const localUser = siteAuth.authenticate(sessionToken)

          if (pathname === '/api/user/points' && req.method === 'GET') {
            if (!localUser) return sendJson(res, 401, { error: 'authentication_required', message: '请先登录' })
            const account = webPointsAccount(localUser)
            return sendJson(res, 200, { points: account ? {
              ...siteAuth.personalPoints.status(account), adEnabled: !account.unlimited && Boolean(rewardedMiniAdUnitId),
            } : null })
          }

          if (pathname === '/api/mini/points' || pathname === '/api/mini/points/ad/start' || pathname === '/api/mini/points/ad/complete') {
            const identity = siteAuth.authenticateMiniToken(requestMiniBearerToken(req))
            if (!identity || (identity.bound && !identity.siteUser)) return sendJson(res, 401, { error: 'authentication_required', message: '请先微信登录' })
            if (identity.reviewAccess) return sendJson(res, 403, { error: 'mini_review_read_only' })
            const account = miniPointsAccount(identity)
            const result = () => ({
              ...siteAuth.personalPoints.status(account),
              adUnitId: !account.unlimited ? rewardedMiniAdUnitId : '',
            })
            if (pathname === '/api/mini/points' && req.method === 'GET') return sendJson(res, 200, { points: result() })
            if (req.method !== 'POST' || pathname === '/api/mini/points') return sendJson(res, 405, { error: 'method_not_allowed' })
            if (!rewardedMiniAdUnitId || account.unlimited) {
              return sendJson(res, 403, { error: 'rewarded_ad_unavailable', message: '激励视频暂不可用' })
            }
            if (!enforceRateLimit(req, res, REQUEST_RATE_LIMITS.miniPointReward)) return
            if (pathname.endsWith('/start')) {
              const attempt = siteAuth.personalPoints.startAd(account)
              return attempt
                ? sendJson(res, 200, { attempt })
                : sendJson(res, 429, { error: 'daily_ad_limit', message: '今日广告奖励已领完' })
            }
            const input = parseJsonBody(body)
            const attempt = cleanText(input.attempt)
            if (input.isEnded !== true || !/^[0-9a-f-]{36}$/.test(attempt) || !siteAuth.personalPoints.completeAd(account, attempt)) {
              return sendJson(res, 409, { error: 'reward_not_completed', message: '视频未完整播放或领取已失效' })
            }
            return sendJson(res, 200, { points: result() })
          }

          if (manualCaptchaRouteHandler({ req, res, pathname, user: localUser, body })) return

          if (await miniDiscoveryRouteHandler({ req, res, pathname, body })) return
          if (await miniRouteHandler({
            req,
            res,
            pathname,
            body,
            localUser,
          })) return

          if (pathname === '/api/metrics/activity' && req.method === 'POST') {
            const input = parseJsonBody(body)
            siteAuth.recordSiteActivity({ pageViews: input.pageViews, clicks: input.clicks })
            return sendJson(res, 202, { ok: true })
          }

          if (pathname === '/api/user/login' && req.method === 'POST') {
            if (!enforceRateLimit(req, res, REQUEST_RATE_LIMITS.login)) return
            const input = parseJsonBody(body)
            const username = cleanText(input.username).toLocaleLowerCase()
            const usernameLimit = REQUEST_LIMITER.check(
              `login-user:${requestIp(req, SECURITY_CONFIG)}:${username}`,
              10,
              15 * 60_000,
            )
            if (!usernameLimit.allowed) {
              res.setHeader('Retry-After', String(usernameLimit.retryAfterSeconds))
              SECURITY_MONITOR.record('rate_limited', { bucket: 'login-user', username })
              return sendJson(res, 429, { error: 'rate_limited', message: '登录尝试过于频繁，请稍后再试' })
            }
            try {
              const result = siteAuth.login(input.username, input.password)
              res.setHeader('Set-Cookie', sessionCookie(
                result.token,
                SESSION_DAYS * 86_400,
                SECURITY_CONFIG.secureCookies,
              ))
              return sendJson(res, 200, { ok: true, user: result.user })
            } catch (error) {
              SECURITY_MONITOR.record('login_failed', {
                ip: requestIp(req, SECURITY_CONFIG),
                username,
              })
              return sendAuthError(res, error)
            }
          }

          if (pathname === '/api/user/me' && req.method === 'GET') {
            if (!localUser) return sendJson(res, 401, { error: 'authentication_required', message: '请先登录' })
            return sendJson(res, 200, { user: { ...localUser, personalPointsAvailable: Boolean(webPointsAccount(localUser)) } })
          }

          if (pathname === '/api/user/preferences/attribute-trend') {
            if (!localUser) return sendJson(res, 401, { error: 'authentication_required', message: '请先登录' })
            const accountId = localUser.id
            if (req.method === 'GET') {
              return sendJson(res, 200, { accountId, columns: siteAuth.getAttributeTrendColumns(accountId) })
            }
            if (req.method !== 'PUT') {
              res.setHeader('Allow', 'GET, PUT')
              return sendJson(res, 405, { error: 'method_not_allowed' })
            }
            const input = parseJsonBody(body)
            if (input.accountId !== accountId) {
              return sendJson(res, 409, { error: 'account_changed', message: '登录账号已变化，请重新打开属性提升' })
            }
            if (!Array.isArray(input.columns) || !input.columns.every(isAttributeTrendColumnKey)) {
              return sendJson(res, 400, { error: 'invalid_attribute_trend_columns', message: '属性提升列设置无效' })
            }
            try {
              return sendJson(res, 200, { accountId, columns: siteAuth.setAttributeTrendColumns(accountId, input.columns) })
            } catch (error) {
              return sendAuthError(res, error)
            }
          }

          if (pathname === '/api/user/membership-history' && req.method === 'GET') {
            res.setHeader('Cache-Control', 'no-store')
            if (!localUser) return sendJson(res, 401, { error: 'authentication_required', message: '请先登录' })
            try {
              return sendJson(res, 200, siteAuth.listMyAllianceMembershipHistory(
                localUser, requestUrl.searchParams.get('beforeId'),
              ))
            } catch (error) {
              return sendAuthError(res, error)
            }
          }

          if (pathname === '/api/admin/site-stats' && req.method === 'GET') {
            if (localUser?.role !== 'admin') {
              return sendJson(res, 403, { error: 'admin_required', message: '需要管理员权限' })
            }
            return sendJson(res, 200, siteAuth.adminSiteStats(localUser))
          }

          if (pathname === '/api/admin/users' && req.method === 'GET') {
            if (localUser?.role !== 'admin') {
              return sendJson(res, 403, { error: 'admin_required', message: '需要管理员权限' })
            }
            try {
              res.setHeader('Cache-Control', 'no-store')
              return sendJson(res, 200, siteAuth.listAdminUsers(localUser, {
                search: requestUrl.searchParams.get('search'),
                role: requestUrl.searchParams.get('role'),
                baseRole: requestUrl.searchParams.get('baseRole'),
                status: requestUrl.searchParams.get('status'),
                page: requestUrl.searchParams.get('page'),
                pageSize: requestUrl.searchParams.get('pageSize'),
              }))
            } catch (error) {
              return sendAuthError(res, error)
            }
          }

          const adminUserDeleteMatch = pathname.match(/^\/api\/admin\/users\/(\d+)$/)
          if (adminUserDeleteMatch && req.method === 'DELETE') {
            if (localUser?.role !== 'admin') {
              return sendJson(res, 403, { error: 'admin_required', message: '需要管理员权限' })
            }
            try {
              const result = siteAuth.deleteAdminUser(localUser, adminUserDeleteMatch[1])
              auditRequest(req, 'admin_user_deleted', true, {
                targetUserId: result.userId,
                revokedSessions: result.revokedSessions,
              }, localUser)
              return sendJson(res, 200, { ok: true, ...result })
            } catch (error) {
              return sendAuthError(res, error)
            }
          }

          if (await adminUserPasswordResetRouteHandler({ req, res, pathname, localUser })) return

          if (/^\/api\/admin\/users\/\d+\/personal-membership$/.test(pathname)) {
            const input = req.method === 'POST' && localUser?.role === 'admin' ? parseJsonBody(body) : undefined
            if (adminPersonalMembershipRouteHandler({ req, res, pathname, localUser, body: input })) return
          }

          const adminUserStatusMatch = pathname.match(/^\/api\/admin\/users\/(\d+)\/status$/)
          if (adminUserStatusMatch && req.method === 'POST') {
            if (localUser?.role !== 'admin') {
              return sendJson(res, 403, { error: 'admin_required', message: '需要管理员权限' })
            }
            try {
              const input = parseJsonBody(body)
              const targetUserId = Number(adminUserStatusMatch[1])
              const result = siteAuth.setAdminUserDisabled(localUser, targetUserId, input.disabled)
              auditRequest(req, 'admin_user_status_changed', true, {
                targetUserId,
                disabled: result.user.disabled,
                revokedSessions: result.revokedSessions,
              }, localUser)
              return sendJson(res, 200, { ok: true, ...result })
            } catch (error) {
              return sendAuthError(res, error)
            }
          }

          const adminUserRevokeMatch = pathname.match(/^\/api\/admin\/users\/(\d+)\/revoke-sessions$/)
          if (adminUserRevokeMatch && req.method === 'POST') {
            if (localUser?.role !== 'admin') {
              return sendJson(res, 403, { error: 'admin_required', message: '需要管理员权限' })
            }
            try {
              const targetUserId = Number(adminUserRevokeMatch[1])
              const result = siteAuth.forceLogoutAdminUser(localUser, targetUserId)
              auditRequest(req, 'admin_user_sessions_revoked', true, {
                targetUserId,
                revokedSessions: result.revokedSessions,
              }, localUser)
              return sendJson(res, 200, { ok: true, ...result })
            } catch (error) {
              return sendAuthError(res, error)
            }
          }

          const adminUserMiniCooldownMatch = pathname.match(/^\/api\/admin\/users\/(\d+)\/mini-binding-cooldown$/)
          if (adminUserMiniCooldownMatch && req.method === 'POST') {
            if (localUser?.role !== 'admin') {
              return sendJson(res, 403, { error: 'admin_required', message: '需要管理员权限' })
            }
            try {
              const targetUserId = Number(adminUserMiniCooldownMatch[1])
              const result = siteAuth.clearAdminMiniBindingCooldown(localUser, targetUserId)
              auditRequest(req, 'admin_mini_binding_cooldown_cleared', true, {
                targetUserId,
                cleared: result.cleared,
              }, localUser)
              return sendJson(res, 200, { ok: true, ...result })
            } catch (error) {
              return sendAuthError(res, error)
            }
          }

          if (pathname === '/api/user/logout' && req.method === 'POST') {
            siteAuth.logout(sessionToken)
            res.setHeader('Set-Cookie', expiredSessionCookie(SECURITY_CONFIG.secureCookies))
            return sendJson(res, 200, { ok: true })
          }

          if (pathname === '/api/user/register' && req.method === 'POST') {
            if (!enforceRateLimit(req, res, REQUEST_RATE_LIMITS.register)) return
            const input = parseJsonBody(body)
            const regionId = cleanNumber(input.regionId)
            const unionId = cleanText(input.unionId)
            const alliance = regionId == null ? null : await findRegistrationAlliance(regionId, unionId)
            if (!alliance) {
              return sendJson(res, 404, { error: 'alliance_not_found', message: '未找到所选妖盟' })
            }
            try {
              const result = siteAuth.register({
                username: input.username,
                password: input.password,
                gameRoleId: input.gameRoleId,
                gameRoleName: input.gameRoleName,
                alliance,
              })
              res.setHeader('Set-Cookie', sessionCookie(
                result.token,
                SESSION_DAYS * 86_400,
                SECURITY_CONFIG.secureCookies,
              ))
              return sendJson(res, 201, { ok: true, user: result.user })
            } catch (error) {
              return sendAuthError(res, error)
            }
          }

          if (pathname === '/api/user/password' && req.method === 'POST') {
            const input = parseJsonBody(body)
            try {
              siteAuth.changePassword(sessionToken, input.currentPassword, input.newPassword)
              return sendJson(res, 200, { ok: true })
            } catch (error) {
              return sendAuthError(res, error)
            }
          }

          if (pathname === '/api/registration/regions' && req.method === 'GET') {
            await ensureRegistrationCatalogFresh().catch((error) => {
              console.error('[registration-catalog]', error)
            })
            const rows = await loadRegistrationRegions(cleanText(requestUrl.searchParams.get('q')))
            return sendJson(res, 200, { rows })
          }

          const registrationAllianceMatch = pathname.match(/^\/api\/registration\/regions\/(\d+)\/alliances$/)
          if (registrationAllianceMatch && req.method === 'GET') {
            const regionId = Number(registrationAllianceMatch[1])
            const query = cleanText(requestUrl.searchParams.get('q')).toLocaleLowerCase()
            const [catalog, alliances] = await Promise.all([
              loadCurrentRegionCatalog(),
              loadRegistrationAlliances(),
            ])
            const rows = registrationAlliancesForCurrent(catalog, regionId, alliances)
              .filter((row) => !query || `${row.allianceName} ${row.unionId}`.toLocaleLowerCase().includes(query))
            return sendJson(res, 200, {
              rows: rows.map(({ totalPower: _totalPower, memberCount: _memberCount, ...row }) => row),
            })
          }

          if (pathname === '/api/registration/discovery' && req.method === 'POST') {
            const input = parseJsonBody(body)
            const result = await submitPublicRegistrationDiscovery(input.unionId, req)
            return sendJson(res, result.status, result.body)
          }

          const registrationDiscoveryJobMatch = pathname.match(
            /^\/api\/registration\/discovery\/([0-9a-f-]{36})$/i,
          )
          if (registrationDiscoveryJobMatch && req.method === 'GET') {
            const job = await readRegistrationDiscoveryJob(registrationDiscoveryJobMatch[1])
            if (!job) {
              return sendJson(res, 404, {
                error: 'registration_discovery_not_found',
                message: '未找到该补录任务',
              })
            }
            return sendJson(res, 200, publicRegistrationDiscoveryJob(job))
          }

          if (pathname === '/api/registration/member/verify' && req.method === 'POST') {
            if (!enforceRateLimit(req, res, REQUEST_RATE_LIMITS.memberVerify)) return
            const input = parseJsonBody(body)
            const regionId = cleanNumber(input.regionId)
            const unionId = cleanText(input.unionId)
            const alliance = regionId == null ? null : await findRegistrationAlliance(regionId, unionId)
            if (!alliance) {
              return sendJson(res, 404, { error: 'alliance_not_found', message: '未找到所选妖盟' })
            }
            try {
              siteAuth.verifyRegistrationMember({
                gameRoleId: input.gameRoleId,
                gameRoleName: input.gameRoleName,
                alliance,
              })
              return sendJson(res, 200, { ok: true })
            } catch (error) {
              return sendAuthError(res, error)
            }
          }

          if (pathname === '/api/admin/managed-alliances' && req.method === 'GET') {
            if (localUser?.role !== 'admin') {
              return sendJson(res, 403, { error: 'admin_required', message: '需要管理员权限' })
            }
            const query = cleanText(requestUrl.searchParams.get('q')).toLocaleLowerCase()
            const status = cleanText(requestUrl.searchParams.get('status'))
            const managed = siteAuth.managedAllianceMap()
            const allRows = (await loadRegistrationAlliances(true)).map((row) => ({
              ...row,
              status: managed.get(row.unionId)?.status || 'active',
              managed: managed.has(row.unionId),
              updatedAt: managed.get(row.unionId)?.updatedAt || null,
            }))
            const rows = allRows.filter((row) => (
              (!status || status === 'all' || row.status === status)
              && (!query || `${row.allianceName} ${row.unionId} ${row.regionName} ${row.regionId}`
                .toLocaleLowerCase().includes(query))
            ))
            return sendJsonCompact(res, 200, {
              rows,
              total: rows.length,
              active: allRows.filter((row) => row.status === 'active').length,
              excluded: allRows.filter((row) => row.status === 'excluded').length,
            })
          }

          if (pathname === '/api/admin/managed-alliances' && req.method === 'POST') {
            if (localUser?.role !== 'admin') {
              return sendJson(res, 403, { error: 'admin_required', message: '需要管理员权限' })
            }
            const input = parseJsonBody(body)
            const unionId = normalizeRegistrationUnionId(input.unionId)
            if (!unionId) {
              return sendJson(res, 400, { error: 'invalid_union_id', message: '请输入正确的数字妖盟 ID' })
            }
            const alliance = (await loadRegistrationAlliances(true)).find((row) => row.unionId === unionId)
            const needsDiscovery = managedAllianceNeedsDiscovery(
              alliance,
              alliance ? siteAuth.hasCurrentAllianceMembers(alliance.regionId, alliance.unionId) : false,
            )
            if (alliance && !needsDiscovery) {
              const managed = siteAuth.setManagedAlliance(localUser, alliance, 'active', 'admin')
              return sendJson(res, 200, { ok: true, status: 'active', alliance: managed })
            }
            const jobId = await startRegistrationDiscoveryJob(unionId)
            return sendJson(res, 202, { ok: true, status: 'discovering', jobId })
          }

          const managedAllianceDiscoveryMatch = pathname.match(
            /^\/api\/admin\/managed-alliances\/discovery\/([0-9a-f-]{36})$/i,
          )
          if (managedAllianceDiscoveryMatch && req.method === 'GET') {
            if (localUser?.role !== 'admin') {
              return sendJson(res, 403, { error: 'admin_required', message: '需要管理员权限' })
            }
            const job = await readRegistrationDiscoveryJob(managedAllianceDiscoveryMatch[1])
            if (!job) return sendJson(res, 404, { error: 'discovery_not_found', message: '未找到该添加任务' })
            return sendJson(res, 200, job)
          }

          const managedAllianceRefreshJobMatch = pathname.match(
            /^\/api\/admin\/managed-alliances\/refresh\/([0-9a-f-]{36})$/i,
          )
          if (managedAllianceRefreshJobMatch && req.method === 'GET') {
            if (localUser?.role !== 'admin') {
              return sendJson(res, 403, { error: 'admin_required', message: '需要管理员权限' })
            }
            const job = await managedAllianceRefresh.read(managedAllianceRefreshJobMatch[1])
            if (!job) return sendJson(res, 404, { error: 'refresh_not_found', message: '未找到该更新任务' })
            return sendJson(res, 200, job)
          }

          const managedAllianceRefreshMatch = pathname.match(
            /^\/api\/admin\/managed-alliances\/([1-9]\d{7,19})\/refresh$/,
          )
          if (managedAllianceRefreshMatch && req.method === 'POST') {
            if (localUser?.role !== 'admin') {
              return sendJson(res, 403, { error: 'admin_required', message: '需要管理员权限' })
            }
            const unionId = managedAllianceRefreshMatch[1]
            const { regionId } = parseJsonBody(body)
            if (typeof regionId !== 'number' || !Number.isSafeInteger(regionId) || regionId <= 0) {
              return sendJson(res, 400, { error: 'invalid_region', message: '请选择该妖盟所在的跨服' })
            }
            if (siteAuth.excludedAllianceIds().has(unionId)) {
              return sendJson(res, 409, { error: 'alliance_refresh_excluded', message: '该妖盟已停用，请先恢复' })
            }
            const [known, regions, mountains] = await Promise.all([
              loadRegistrationAlliances(true), loadRoutingRegions(), loadMountainReference(),
            ])
            const alliance = known.find(row => row.unionId === unionId)
            if (!alliance) return sendJson(res, 404, { error: 'alliance_not_found', message: '未找到该妖盟' })
            const target = resolveRegistrationTarget(regions, unionId,
              regions.find(row => row.id === alliance.regionId) ?? null, buildPhysicalServerIndex(mountains))
            if (alliance.regionId !== regionId || target?.region.id !== regionId) {
              return sendJson(res, 409, { error: 'alliance_identity_changed', message: '无法确认妖盟所在跨服，请刷新清单后重试' })
            }
            try {
              const jobId = await managedAllianceRefresh.start({
                ...alliance, serverId: target.serverId, sourceKind: target.region.source_kind,
              })
              return sendJson(res, 202, { ok: true, status: 'refreshing', jobId })
            } catch (error) {
              const code = error instanceof Error ? error.message : ''
              if (code === 'alliance_refresh_busy') {
                return sendJson(res, 409, { error: code, message: '已有妖盟采集任务在运行，请等它结束再更新' })
              }
              if (code === 'alliance_refresh_excluded') {
                return sendJson(res, 409, { error: code, message: '该妖盟已停用，请先恢复' })
              }
              return sendJson(res, 503, { error: 'alliance_refresh_unavailable', message: '暂时无法启动妖盟更新' })
            }
          }

          const managedAllianceStatusMatch = pathname.match(
            /^\/api\/admin\/managed-alliances\/(\d{6,20})\/status$/,
          )
          if (managedAllianceStatusMatch && req.method === 'POST') {
            if (localUser?.role !== 'admin') {
              return sendJson(res, 403, { error: 'admin_required', message: '需要管理员权限' })
            }
            const input = parseJsonBody(body)
            const status = cleanText(input.status)
            if (status !== 'active' && status !== 'excluded') {
              return sendJson(res, 400, { error: 'invalid_status', message: '妖盟状态无效' })
            }
            const unionId = managedAllianceStatusMatch[1]
            const known = (await loadRegistrationAlliances(true)).find((row) => row.unionId === unionId)
            const stored = siteAuth.managedAllianceMap().get(unionId)
            const alliance = known || (stored ? {
              allianceId: 0,
              allianceName: stored.allianceName,
              regionId: stored.regionId,
              regionName: stored.regionName,
              unionId: stored.unionId,
            } : null)
            if (!alliance) return sendJson(res, 404, { error: 'alliance_not_found', message: '未找到该妖盟' })
            const managed = siteAuth.setManagedAlliance(localUser, alliance, status, 'admin')
            return sendJson(res, 200, { ok: true, alliance: managed })
          }

          if (pathname === '/api/admin/memberships' && req.method === 'GET') {
            if (localUser?.role !== 'admin') {
              return sendJson(res, 403, { error: 'admin_required', message: '需要管理员权限' })
            }
            const query = cleanText(requestUrl.searchParams.get('q')).toLocaleLowerCase()
            const regionId = cleanNumber(requestUrl.searchParams.get('region_id'))
            const memberships = siteAuth.membershipMap()
            const rows = (await loadRegistrationAlliances())
              .filter((row) => regionId == null || row.regionId === regionId)
              .filter((row) => !query || `${row.allianceName} ${row.unionId} ${row.regionName}`.toLocaleLowerCase().includes(query))
              .slice(0, 300)
              .map((row) => {
                const membership = memberships.get(`${row.regionId}:${row.unionId}`)
                const expiresAt = cleanText(membership?.expires_at)
                return {
                  ...row,
                  expiresAt: expiresAt || null,
                  active: Boolean(expiresAt && expiresAt > new Date().toISOString()),
                }
              })
            return sendJson(res, 200, { rows })
          }

          if (req.method === 'POST' && (pathname === '/api/admin/memberships/bulk-preview' || pathname === '/api/admin/memberships/bulk-renew')) {
            if (localUser?.role !== 'admin') {
              return sendJson(res, 403, { error: 'admin_required', message: '需要管理员权限' })
            }
            const { scope, days, previewToken } = parseJsonBody(body)
            try {
              const catalog = await loadRegistrationAlliances()
              const result = pathname.endsWith('/bulk-preview')
                ? siteAuth.previewBulkMembershipRenewal(localUser, catalog, { scope, days })
                : siteAuth.bulkRenewMembership(localUser, catalog, { scope, days, previewToken })
              return sendJson(res, 200, result)
            } catch (error) {
              return sendAuthError(res, error)
            }
          }

          if (pathname === '/api/admin/memberships/history' && req.method === 'GET') {
            if (localUser?.role !== 'admin') {
              return sendJson(res, 403, { error: 'admin_required', message: '需要管理员权限' })
            }
            try {
              const params = requestUrl.searchParams
              const result = siteAuth.listAllianceMembershipHistory(
                localUser, params.get('regionId'), params.get('unionId'), params.get('beforeId'),
              )
              res.setHeader('Cache-Control', 'no-store')
              return sendJson(res, 200, result)
            } catch (error) {
              return sendAuthError(res, error)
            }
          }

          if (pathname === '/api/admin/memberships/reduce' && req.method === 'POST') {
            if (localUser?.role !== 'admin') {
              return sendJson(res, 403, { error: 'admin_required', message: '需要管理员权限' })
            }
            const input = parseJsonBody(body)
            const regionId = cleanNumber(input.regionId)
            const unionId = cleanText(input.unionId)
            const alliance = regionId == null ? null : await findRegistrationAlliance(regionId, unionId)
            if (!alliance) return sendJson(res, 404, { error: 'alliance_not_found', message: '未找到所选妖盟' })
            try {
              const result = siteAuth.reduceMembership(localUser, alliance, {
                days: typeof input.days === 'number' ? input.days : NaN,
                expectedExpiresAt: cleanText(input.expectedExpiresAt),
              })
              return sendJson(res, 200, { ok: true, ...result })
            } catch (error) {
              return sendAuthError(res, error)
            }
          }

          if (pathname === '/api/admin/memberships/renew' && req.method === 'POST') {
            if (localUser?.role !== 'admin') {
              return sendJson(res, 403, { error: 'admin_required', message: '需要管理员权限' })
            }
            const input = parseJsonBody(body)
            const regionId = cleanNumber(input.regionId)
            const unionId = cleanText(input.unionId)
            const alliance = regionId == null ? null : await findRegistrationAlliance(regionId, unionId)
            if (!alliance) return sendJson(res, 404, { error: 'alliance_not_found', message: '未找到所选妖盟' })
            const kind = cleanText(input.kind)
            if (kind !== 'week' && kind !== 'month' && kind !== 'custom' && kind !== 'custom-days') {
              return sendJson(res, 400, { error: 'invalid_membership_duration', message: '续费时长无效' })
            }
            try {
              const result = siteAuth.renewMembership(localUser, alliance, {
                kind,
                months: cleanNumber(input.months) ?? undefined,
                days: cleanNumber(input.days) ?? undefined,
              })
              return sendJson(res, 200, { ok: true, ...result })
            } catch (error) {
              return sendAuthError(res, error)
            }
          }

          if (pathname === '/api/admin/alliance-tags' && req.method === 'GET') {
            if (localUser?.role !== 'admin') {
              return sendJson(res, 403, { error: 'admin_required', message: '需要管理员权限' })
            }
            const tagMap = siteAuth.allianceTagMap()
            const [alliances, catalog, mountains] = await Promise.all([
              loadRegistrationAlliances(),
              loadCurrentRegionCatalog(),
              loadMountainCatalog(),
            ])
            const filter = normalizeAllianceTagFilter({
              query: requestUrl.searchParams.get('q'),
              tagName: requestUrl.searchParams.get('tag'),
              sidMin: requestUrl.searchParams.get('sid_min'),
              sidMax: requestUrl.searchParams.get('sid_max'),
            }, mountains)
            const resolveGuild = createCurrentRegionGuildResolver(catalog)
            const matched = filterAllianceTagRows(
              projectAllianceTagRows(alliances, currentSourceRegionRows(catalog), tagMap, (alliance) => {
                const current = resolveGuild(alliance.regionId, alliance.unionId)
                return current ? {
                  id: alliance.regionId,
                  name: current.displayName,
                  min_sid: current.minSid ?? undefined,
                  max_sid: current.maxSid ?? undefined,
                } : null
              }),
              filter,
            )
            return sendJsonCompact(res, 200, {
              rows: matched.slice(0, 400),
              total: matched.length,
              selectionDigest: allianceTagSelectionDigest(matched),
              tags: buildAllianceTagCatalog(tagMap.values()),
              mountains,
            })
          }

          if (pathname === '/api/admin/alliance-tags/batch' && req.method === 'POST') {
            if (localUser?.role !== 'admin') {
              return sendJson(res, 403, { error: 'admin_required', message: '需要管理员权限' })
            }
            const input = parseJsonBody(body)
            const operation = cleanText(input.operation)
            if (operation !== 'set' && operation !== 'clear') {
              throw new SiteAuthError('invalid_operation', 400, '批量标签操作无效')
            }
            const tagMap = siteAuth.allianceTagMap()
            const selectionMode = input.selection && typeof input.selection === 'object'
              ? cleanText((input.selection as Record<string, unknown>).mode)
              : ''
            const [alliances, catalog, mountains] = await Promise.all([
              loadRegistrationAlliances(),
              loadCurrentRegionCatalog(),
              loadMountainCatalog(),
            ])
            const targets = resolveAllianceTagBatchTargets(
              projectAllianceTagRows(alliances, currentSourceRegionRows(catalog), tagMap, (alliance) => {
                const current = currentRegionForGuild(catalog, alliance.regionId, alliance.unionId)
                return current ? {
                  id: alliance.regionId,
                  name: current.displayName,
                  min_sid: current.minSid ?? undefined,
                  max_sid: current.maxSid ?? undefined,
                } : null
              }),
              input.selection,
              mountains,
            )
            const result = operation === 'clear'
              ? siteAuth.clearAllianceTagsBatch(localUser, targets)
              : siteAuth.setAllianceTagsBatch(localUser, targets, {
                  tagName: input.tagName,
                  tagColor: input.tagColor,
                })
            auditRequest(req, 'admin_alliance_tags_batch_changed', true, {
              operation,
              selectionMode,
              matched: result.matched,
              changed: result.changed,
              unchanged: result.unchanged,
              tagName: 'tagName' in result ? result.tagName : undefined,
              tagColor: 'tagColor' in result ? result.tagColor : undefined,
            }, localUser)
            return sendJson(res, 200, {
              ok: true,
              operation,
              matched: result.matched,
              changed: result.changed,
              unchanged: result.unchanged,
              tags: buildAllianceTagCatalog(siteAuth.allianceTagMap().values()),
            })
          }

          if (pathname === '/api/admin/alliance-tags' && req.method === 'POST') {
            if (localUser?.role !== 'admin') {
              return sendJson(res, 403, { error: 'admin_required', message: '需要管理员权限' })
            }
            const input = parseJsonBody(body)
            const regionId = cleanNumber(input.regionId)
            const unionId = cleanText(input.unionId)
            const alliance = regionId == null ? null : await findRegistrationAlliance(regionId, unionId)
            if (!alliance) return sendJson(res, 404, { error: 'alliance_not_found', message: '未找到所选妖盟' })
            try {
              const tag = siteAuth.setAllianceTag(localUser, alliance, {
                tagName: input.tagName,
                tagColor: input.tagColor,
              })
              return sendJson(res, 200, { ok: true, tag })
            } catch (error) {
              return sendAuthError(res, error)
            }
          }

          const allianceTagDeleteMatch = pathname.match(/^\/api\/admin\/alliance-tags\/(\d+)\/([^/]+)$/)
          if (allianceTagDeleteMatch && req.method === 'DELETE') {
            if (localUser?.role !== 'admin') {
              return sendJson(res, 403, { error: 'admin_required', message: '需要管理员权限' })
            }
            try {
              const result = siteAuth.clearAllianceTag(
                localUser,
                Number(allianceTagDeleteMatch[1]),
                decodeURIComponent(allianceTagDeleteMatch[2]),
              )
              return sendJson(res, 200, { ok: true, ...result })
            } catch (error) {
              return sendAuthError(res, error)
            }
          }

          if (!localUser) {
            return sendJson(res, 401, { error: 'authentication_required', message: '请登录后访问' })
          }
          if (
            localUser.role === 'user'
            && /^\/api\/guild\/.*(?:members|history|prediction|export)/.test(pathname)
          ) {
            return sendJson(res, 403, { error: 'membership_required', message: '会员可查看该数据' })
          }

          if (!upstreamRouteAllowed(pathname, req.method)) {
            return sendJson(res, 404, {
              error: 'api_endpoint_not_allowed',
              message: '该接口未开放',
            })
          }

          const headers: Record<string, string> = {
            Accept: req.headers.accept || 'application/json, text/plain, */*',
            'User-Agent': req.headers['user-agent'] || 'xddq-clone-proxy',
          }

          const upstream = await fetch(UPSTREAM + req.url, {
            method: 'GET',
            headers,
            redirect: 'manual',
            signal: AbortSignal.timeout(20_000),
          })
          if (upstream.status >= 300 && upstream.status < 400) {
            return sendJson(res, 502, { error: 'upstream_redirect_rejected', message: '上游响应异常' })
          }
          const maxUpstreamBytes = 20 * 1024 * 1024
          const declaredLength = Number(upstream.headers.get('content-length') || 0)
          if (Number.isFinite(declaredLength) && declaredLength > maxUpstreamBytes) {
            return sendJson(res, 502, { error: 'upstream_response_too_large', message: '上游响应过大' })
          }

          res.statusCode = upstream.status
          const ct = upstream.headers.get('content-type')
          if (ct) res.setHeader('Content-Type', ct)
          res.setHeader('Cache-Control', 'no-store')

          const buf = Buffer.from(await upstream.arrayBuffer())
          if (buf.length > maxUpstreamBytes) {
            return sendJson(res, 502, { error: 'upstream_response_too_large', message: '上游响应过大' })
          }
          res.end(buf)
        } catch (e) {
          if (e instanceof RequestSecurityError) {
            return sendJson(res, e.status, { error: e.code, message: e.message })
          }
          if (e instanceof SiteAuthError) return sendAuthError(res, e)
          console.error('[api-proxy]', req.url, e)
          res.statusCode = 502
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          res.end(JSON.stringify({ error: 'proxy_failed', message: String(e) }))
        }
  }
}

export interface WendingtaiApplication {
  handler: (req: IncomingMessage, res: ServerResponse, next?: (error?: Error) => void) => void
  close: () => Promise<void>
}

/**
 * API routes are shared by Vite development and the standalone production
 * server. Persistent runtime paths stay outside the release bundle.
 */
export function createWendingtaiApplication(): WendingtaiApplication {
  if (adminQueryAbort.signal.aborted) adminQueryAbort = new AbortController()
  getCrossProjectionCache().start()
  const registrationCatalogTimer = registrationCatalogAutoRefreshEnabled()
    ? setInterval(() => {
      void ensureRegistrationCatalogFresh().catch((error) => {
        console.error('[registration-catalog]', error)
      })
    }, 60 * 60 * 1000)
    : null
  registrationCatalogTimer?.unref()

  const plannerPaths = {
    db: LOCAL_HISTORY_DB, regions: LOCAL_REGIONS_FILE, mountains: LOCAL_MOUNTAIN_CATALOG_FILE,
    reference: LOCAL_REFERENCE_INDEX_FILE, full: LOCAL_FULL_UNION_FILE,
    discoveries: LOCAL_REGISTRATION_DISCOVERIES_FILE, state: LOCAL_REGION_MERGE_STATE_FILE,
  }
  const evidenceRoot = path.join(LOCAL_OUTPUTS_ROOT, 'full_member_pool')
  const plannerRunner = createPlannerDataRunner({ python: PYTHON_COMMAND,
    scriptPath: path.join(LOCAL_SCRIPTS_ROOT, 'planner_local_data.py'), dbPath: LOCAL_HISTORY_DB,
    evidenceRoot, cwd: PROJECT_ROOT })
  async function resolvePlannerData(target:PlannerTarget, asOfDay:string, expectedPair?:readonly [number,number], includeAnalysis=true) {
    const projection = await getCrossProjectionCache().read()
    const version = await readCrossProjectionVersion(plannerPaths)
    const fullUnionPool = await readJson<FullUnionPoolArtifact>(LOCAL_FULL_UNION_FILE, {})
    const scope = resolvePlannerScope({ target, asOfDay, expectedPair, catalog: projection.snapshot.catalog, displayRows: projection.snapshot.rows,
      catalogVersion: createHash('sha256').update(version.key).digest('hex'), fullUnionPool,
      mountains: target.mergeMonth ? (await readJson<ReferenceUnionIndex>(plannerPaths.mountains, {})).mountains : undefined,
      excludedUnionIds: siteAuth.excludedAllianceIds() })
    if (includeAnalysis && scope.merge && scope.merge.size !== 64 && scope.physicalBounds && !projection.refreshing && !projection.refreshFailed) {
      // An unavailable forecast must not prevent choosing members. The
      // planner reports its headcount fallback separately from a site line.
      try {
        const line = await plannerSupremeLine(await loadSupremeRegionCatalog(), scope.physicalBounds,
          scope.merge.size, asOfDay, readInferredSupremeLines)
        if (line) scope.merge.siteLine = line
      } catch {
        console.warn('[planner] target-tier supreme prediction unavailable')
      }
    }
    // Last-good display generations are for browsing, not a current roster.
    if (projection.refreshing || projection.refreshFailed) {
      scope.physicalBounds = null
      scope.guilds = []
      scope.populationEvidence = 'unresolved'
      scope.issues.push({ code: 'snapshot_changed', message: '合区目录正在刷新，请稍后重试' })
    }
    return scope
  }
  const loadSimulation = createMergeSimulation({
    day:plannerShanghaiDay, regions:loadOwnedCrossRegions, resolve:resolvePlannerData, read:plannerRunner.simulation,
    publicId:(region,union,player)=>createMemberPublicId(MEMBER_PUBLIC_ID_SECRET,region,union,player),
    serverLabels:async()=>new Map((await loadPlayerServerCatalog()).map(server=>[server.id,server.label])),
  })
  const plannerReadinessService = createPlannerReadinessService({
    currentDay: plannerShanghaiDay,
    audit: plannerRunner.audit,
    snapshot: plannerRunner.snapshot,
    publicId: m => createMemberPublicId(MEMBER_PUBLIC_ID_SECRET, m.regionId, m.unionId, m.playerId),
    models: (scope, day) => readPlannerModelBundle(path.join(RUNTIME_ROOT, 'config', 'alliance_planner_models.json'),
      path.join(LOCAL_OUTPUTS_ROOT, 'alliance_planner', 'models'), scope.scopeKey, day),
    readSourceVersion: async asOfDay => {
      const version = await readCrossProjectionVersion(plannerPaths)
      const evidence: Array<[string, string]> = []
      try {
        // Match the worker's actual daily + latest inputs, including compact proofs.
        const days = [asOfDay, previousPlannerDay(asOfDay)].flatMap(d => d ? [d.replaceAll('-', '')] : [])
        const names = (await fs.readdir(evidenceRoot)).filter(name => {
          const part = /^full_member_(?:data|proof)_(.*)\.json(?:\.gz)?$/.exec(name)?.[1]
          return part === 'latest' || days.some(day => part?.startsWith(day))
        }).sort()
        if (names.length > 128) throw new PlannerProcessError('planner_unavailable')
        evidence.push(...await Promise.all(names.map(async (name): Promise<[string, string]> => {
          const stat = await fs.stat(path.join(evidenceRoot, name), { bigint: true })
          return [name, `${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.ino}`]
        })))
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        evidence.push(['inventory', 'missing'])
      }
      return createHash('sha256').update(JSON.stringify([version.key, evidence])).digest('hex')
    },
    resolveScope: async (target, asOfDay) => {
      const scope = await resolvePlannerData(target,asOfDay)
      if (scope.currentQuota === null) {
        const observedQuota = readLatestPlannerQuota(LOCAL_HISTORY_DB, target.unionId, scope.ratingMonth)
        if (observedQuota) scope.currentQuota = observedQuota
      }
      return scope
    },
  })
  const plannerCompute = createPlannerRunner({ python: PYTHON_COMMAND,
    scriptPath: path.join(LOCAL_SCRIPTS_ROOT, 'local_alliance_planner.py'), cwd: PROJECT_ROOT })
  const plannerSaved = createPlannerSavedStore(path.join(RUNTIME_ROOT,'data','alliance_planner_saved.sqlite3'), {
    file:LOCAL_HISTORY_DB, day:plannerShanghaiDay,
    publicId:(region,union,player) => createMemberPublicId(MEMBER_PUBLIC_ID_SECRET,region,union,player),
  })
  const plannerTrackingTimer = setInterval(() => {
    try { plannerSaved.tick() } catch { console.warn('[planner] tracking update unavailable') }
  }, 5 * 60_000)
  plannerTrackingTimer.unref()
  const plannerJobs = createPlannerJobs({ run: plannerCompute.run, save:plannerSaved.save,
    prepare: async (target, request, signal) => {
      const loaded = await plannerReadinessService.load(target, signal, request.currentQuota ?? undefined)
      if (loaded.readiness.snapshotVersion !== request.snapshotVersion) throw new PlannerProcessError('planner_snapshot_changed')
      if (loaded.readiness.status !== 'ready' || !loaded.snapshot || !loaded.bundle) return { readiness: loaded.readiness }
      return { readiness: loaded.readiness, sources:loaded.sources, input: { schemaVersion: 1, snapshot: loaded.snapshot, bundle: loaded.bundle,
        request: { ...request, currentQuota: request.currentQuota ?? loaded.snapshot.currentQuota } } }
    },
  })
  const plannerHandler = createAlliancePlannerRouteHandler({
    inspect: plannerReadinessService.inspect, sendJson, jobs: plannerJobs, saved:plannerSaved.read,
    members: async (target, signal, quota) => {
      const loaded = await plannerReadinessService.loadRoster(target, signal, quota)
      const catalog = loaded.roster?.length ? await loadPlayerServerCatalog() : []
      const serverLabels = new Map(catalog.map(server => [server.id, server.label]))
      const members = (loaded.roster ?? []).map(({ serverId, ...member }) =>
        ({ ...member, serverLabel: serverLabels.get(serverId) || `区服 ${serverId}` }))
      return { readiness: loaded.readiness, members, currentQuota: loaded.snapshot?.currentQuota ?? null }
    },
    allowStart: (req, res) => enforceRateLimit(req, res, REQUEST_RATE_LIMITS.alliancePlannerStart),
    allowRead: (req, res) => enforceRateLimit(req, res, REQUEST_RATE_LIMITS.alliancePlannerReadiness),
    allowProgress: (req,res,owner) => {
      const policy = REQUEST_RATE_LIMITS.alliancePlannerProgress
      return enforceRateLimit(req,res,{...policy,bucket:policy.bucket + ':' + owner})
    },
    audit: (req, user, detail) => auditRequest(req, 'alliance_planner_readiness', detail.status !== 'failed', detail, user),
    resolveTarget: async (user, url) => {
      // Premium members and administrators can select any serviced guild once its data readiness
      // passes; the target is explicit from search, or defaults to the bound
      // guild when the URL carries no target.
      const requestedRegionId = String(url.searchParams.get('regionId') ?? '').trim()
      const requestedUnionId = String(url.searchParams.get('unionId') ?? '').trim()
      const hasRequestedTarget = Boolean(requestedRegionId || requestedUnionId)
      let regionId: number
      let unionId: string
      if (hasRequestedTarget) {
        if (!/^[1-9][0-9]*$/.test(requestedRegionId) || !Number.isSafeInteger(Number(requestedRegionId))
          || !/^[A-Za-z0-9._~-]{1,128}$/.test(requestedUnionId)) {
          throw Object.assign(new Error('planner_target_rejected'), { code: 'invalid_guild_target' })
        }
        regionId = Number(requestedRegionId)
        unionId = requestedUnionId
      } else {
        regionId = Number(user.region_id)
        unionId = String(user.union_id ?? '').trim()
        if (!Number.isSafeInteger(regionId) || regionId <= 0 || !/^[A-Za-z0-9._~-]{1,128}$/.test(unionId)) {
          throw Object.assign(new Error('planner_target_rejected'), { code: 'guild_target_required' })
        }
      }
      const identity = await resolveOwnedCrossGuildIdentity(regionId, unionId)
      if (!identity || siteAuth.excludedAllianceIds().has(unionId)) throw Object.assign(new Error('planner_target_rejected'), { code: 'guild_not_found' })
      return { regionId: identity.canonicalRegionId, unionId }
    },
  })

  const assembly = createHttpMiddlewareAssembly(
    securityMiddleware(),
    localDataMiddleware(plannerHandler,loadSimulation),
    apiMiddleware(),
  )
  const announcements = createSiteAnnouncementMiddleware({
    file: path.join(RUNTIME_ROOT, 'data', 'site_announcements.json'),
    authenticate: requestSiteUser,
    writeAtomic: writeJsonAtomic,
    changed: (req, actor, action, id) => auditRequest(req, `site_announcement_${action}`, true, { announcementId: id }, actor),
  })
  return {
    handler: createMiddlewareRunner([assembly[0], announcements, gameLoginContextMiddleware(), ...assembly.slice(1)], sendJson),
    async close() {
      adminQueryAbort.abort()
      if (registrationCatalogTimer) clearInterval(registrationCatalogTimer)
      clearInterval(plannerTrackingTimer)
      crossProjectionCache?.close()
      crossProjectionCache = null
      await Promise.all([latestPowerService.close(), guixuService.close(), guildOverviewService.close(), fullPoolControl.close(), manualCaptchaBroker.close(), plannerJobs.close(), plannerReadinessService.close()])
      plannerSaved.close()
    },
  }
}
