/**
 * `xenon-cms/http` — framework-agnostic Web Standard HTTP handler, REST query parser,
 * HTTP caching helpers, and shared server-side admin loader & action dispatcher.
 */
export { createHandler, extractRouteSegments, handleApiSegments, requireTrustedOrigin } from "./handler";
export type { CreateHandlerOptions, XenonHttpHandler } from "./handler";
export { createAdminHandler, DEFAULT_ADMIN_CSP } from "./admin-handler";
export type { AdminAssetBundle, AdminAssetFile, CreateAdminHandlerOptions, XenonAdminHandler } from "./admin-handler";
export { parseDraft, parsePopulate, parseQuery, parseReadQuery, parseSelect, parseWhere } from "./query";
export type { ParsedQuery, ParsedReadQuery } from "./query";
export {
  computeEtag,
  DEFAULT_PUBLIC_CACHE_CONTROL,
  jsonCachedResponse,
  matchesIfNoneMatch,
  PRIVATE_NO_STORE,
} from "./cache";
export type { JsonCacheOptions } from "./cache";
export {
  canReadCollection,
  canReadGlobal,
  filterReadableCollections,
  filterReadableGlobals,
  loadAdminData,
  parseAdminPath,
  parseThemeCookie,
  resolveAdminSort,
  unpublishedChangesOnPage,
} from "./admin-loader";
export type { AdminRouteData, AdminShellPayload, LoadAdminDataOptions } from "./admin-loader";
export type { AdminBranding, ClientLocalization } from "../ui/shared/client-config";
export {
  actionErrorStatus,
  claimSetup,
  countUsers,
  dispatchAdminAction,
  dispatchAdminActionWithHeaders,
  getHttpXenon,
  listAllUsers,
  loadAdminDoc,
  loadAdminGlobal,
  mergeSessionHeaders,
  summaryTitle,
  titleFieldKey,
  toAdminDoc,
  toSummary,
} from "./admin-action";
export type {
  AdminActionExecution,
  AdminActionInput,
  AdminActionResult,
  DispatchAdminActionOptions,
} from "./admin-action";
export { loadDashboard } from "./dashboard-data";
export {
  buildPreviewCookie,
  clearPreviewCookie,
  createPreviewSession,
  isPreviewRequest,
  PREVIEW_COOKIE_NAME,
  PREVIEW_SESSION_TTL_MS,
  PREVIEW_TOKEN_TTL_MS,
  readPreviewCookie,
  resolvePreviewUrl,
  signPreviewToken,
  verifyPreviewRequest,
  verifyPreviewToken,
} from "../server/preview";
export type { CreatePreviewSessionArgs, PreviewSessionInfo, PreviewTokenPayload } from "../server/preview";
export {
  DEFAULT_WEBHOOK_TOLERANCE_SECONDS,
  signWebhookPayload,
  verifyWebhookSignature,
  WEBHOOK_ATTEMPT_HEADER,
  WEBHOOK_DELIVERY_HEADER,
  WEBHOOK_EVENT_HEADER,
  WEBHOOK_SIGNATURE_HEADER,
} from "../core/webhook-signature";
export type { SignedWebhookPayload, VerifyWebhookSignatureOptions } from "../core/webhook-signature";
export { buildListQueryParams, buildReadQueryParams, generateOpenApiSpec } from "../openapi";
export type {
  GenerateOpenApiOptions,
  OpenApiDocument,
  OpenApiOperation,
  OpenApiParameter,
  OpenApiPathItem,
  OpenApiRequestBody,
  OpenApiResponse,
} from "../openapi";
export type { ClientCollection, ClientField, ClientGlobal } from "../ui/shared/client-config";
export type {
  AccountSession,
  ActionResult,
  AdminAuditLogEntry,
  AdminAuditLogPage,
  AdminCreatedWebhook,
  AdminDoc,
  AdminListRow,
  AdminTeamMember,
  AdminTheme,
  AdminUserInfo,
  AdminWebhookDelivery,
  AdminWebhookDeliveryPage,
  AdminWebhookEndpoint,
  DashboardCollection,
  DashboardData,
  DashboardDoc,
  DashboardMedia,
  DocSummary,
  PreviewInfo,
  SearchInput,
  SearchResult,
  SettingsTab,
} from "../ui/shared/services";
