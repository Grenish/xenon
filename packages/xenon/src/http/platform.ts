/**
 * Admin-only HTTP routes for webhooks (`{api}/_webhooks`) and editorial audit logs (`{api}/_audit`) (#21).
 *
 *   GET    {api}/_webhooks
 *   POST   {api}/_webhooks
 *   PATCH  {api}/_webhooks/{id}
 *   DELETE {api}/_webhooks/{id}
 *   POST   {api}/_webhooks/{id}/rotate
 *   POST   {api}/_webhooks/{id}/test
 *   GET    {api}/_webhooks/deliveries                 ?endpointId&status&event&limit&page
 *   POST   {api}/_webhooks/deliveries/{id}/retry
 *   GET    {api}/_audit                               ?collection&documentId&actorId&action&from&to&limit&page
 */
import { XenonError } from "../core/errors";
import type { AuditAction, WebhookDeliveryStatus, WebhookEvent } from "../core/types";
import type { XenonInstance } from "../server/types";
import { PRIVATE_NO_STORE } from "./cache";

const NO_STORE = { "cache-control": PRIVATE_NO_STORE };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: NO_STORE });

function isBearerAuth(request: Request): boolean {
  return /^Bearer\s+.+$/i.test(request.headers.get("authorization") ?? "");
}

function intParam(params: URLSearchParams, key: string): number | undefined {
  const raw = params.get(key);
  if (raw === null || raw === "") return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) throw new XenonError("BAD_REQUEST", `${key} must be a positive integer.`);
  return n;
}

async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
  const contentType = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (contentType !== "application/json") {
    throw new XenonError("UNSUPPORTED_MEDIA_TYPE", "This endpoint requires application/json.");
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    throw new XenonError("BAD_REQUEST", "Invalid JSON body.");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new XenonError("BAD_REQUEST", "Request body must be a JSON object.");
  }
  return body as Record<string, unknown>;
}

async function requireAdminHttp(
  request: Request,
  xenon: XenonInstance,
  requireTrustedOrigin: () => void,
  message: string,
) {
  const user = await xenon.getUser(request.headers);
  if (!user) throw new XenonError("UNAUTHORIZED", "Authentication required.");
  if (String(user.role) !== "admin") throw new XenonError("FORBIDDEN", message);
  // Scoped API keys are limited to the content they list.
  if (user.apiKey?.scopes) throw new XenonError("FORBIDDEN", "This API key is scoped to content and can't use admin routes.");
  if (request.method !== "GET" && request.method !== "HEAD" && !isBearerAuth(request)) {
    requireTrustedOrigin();
  }
  return user;
}

export async function handleWebhookRoutes(
  request: Request,
  segments: readonly string[],
  xenon: XenonInstance,
  requireTrustedOrigin: () => void,
): Promise<Response> {
  const user = await requireAdminHttp(request, xenon, requireTrustedOrigin, "Only admins can manage webhooks.");
  const ctx = { user, overrideAccess: false } as const;
  const [, second, third, fourth] = segments;
  const params = new URL(request.url).searchParams;
  const method = request.method;

  if (segments.length === 1) {
    if (method === "GET") return json({ docs: await xenon.listWebhooks(ctx) });
    if (method === "POST") {
      const body = await readJsonBody(request);
      const created = await xenon.createWebhook({
        ...ctx,
        name: body.name as string,
        url: body.url as string,
        secret: typeof body.secret === "string" ? body.secret : undefined,
        events: body.events as WebhookEvent[],
        collections: body.collections as string[] | null | undefined,
        headers: body.headers as Record<string, string> | null | undefined,
        enabled: typeof body.enabled === "boolean" ? body.enabled : undefined,
      });
      return json(created, 201);
    }
    throw new XenonError("NOT_FOUND", "Route not found.");
  }

  if (second === "deliveries") {
    if (segments.length === 2 && method === "GET") {
      const res = await xenon.findWebhookDeliveries({
        ...ctx,
        endpointId: params.get("endpointId") || undefined,
        status: (params.get("status") || undefined) as WebhookDeliveryStatus | undefined,
        event: (params.get("event") || undefined) as WebhookEvent | undefined,
        limit: intParam(params, "limit"),
        page: intParam(params, "page"),
      });
      return json(res);
    }
    if (segments.length === 4 && third && fourth === "retry" && method === "POST") {
      return json(await xenon.retryWebhookDelivery({ ...ctx, id: third }));
    }
    throw new XenonError("NOT_FOUND", "Route not found.");
  }

  if (segments.length === 2 && second) {
    if (method === "PATCH") {
      const body = await readJsonBody(request);
      const updated = await xenon.updateWebhook({
        ...ctx,
        id: second,
        ...(Object.hasOwn(body, "name") ? { name: body.name as string } : {}),
        ...(Object.hasOwn(body, "url") ? { url: body.url as string } : {}),
        ...(Object.hasOwn(body, "events") ? { events: body.events as WebhookEvent[] } : {}),
        ...(Object.hasOwn(body, "collections") ? { collections: body.collections as string[] | null } : {}),
        ...(Object.hasOwn(body, "headers") ? { headers: body.headers as Record<string, string> | null } : {}),
        ...(Object.hasOwn(body, "enabled") ? { enabled: body.enabled as boolean } : {}),
      });
      return json(updated);
    }
    if (method === "DELETE") {
      return json(await xenon.deleteWebhook({ ...ctx, id: second }));
    }
    throw new XenonError("NOT_FOUND", "Route not found.");
  }

  if (segments.length === 3 && second && method === "POST") {
    if (third === "rotate") {
      const hasJson = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() === "application/json";
      const body = hasJson ? await readJsonBody(request) : {};
      return json(
        await xenon.rotateWebhookSecret({
          ...ctx,
          id: second,
          secret: typeof body.secret === "string" ? body.secret : undefined,
        }),
      );
    }
    if (third === "test") {
      return json(await xenon.testWebhook({ ...ctx, id: second }));
    }
  }

  throw new XenonError("NOT_FOUND", "Route not found.");
}

export async function handleAuditRoutes(
  request: Request,
  segments: readonly string[],
  xenon: XenonInstance,
): Promise<Response> {
  if (segments.length !== 1 || request.method !== "GET") {
    throw new XenonError("NOT_FOUND", "Route not found.");
  }
  const user = await requireAdminHttp(request, xenon, () => {}, "Only admins can view the audit log.");
  const params = new URL(request.url).searchParams;
  const res = await xenon.findAuditLogs({
    user,
    overrideAccess: false,
    collection: params.get("collection") || undefined,
    documentId: params.get("documentId") || undefined,
    actorId: params.get("actorId") || undefined,
    action: (params.get("action") || undefined) as AuditAction | undefined,
    from: params.get("from") || undefined,
    to: params.get("to") || undefined,
    limit: intParam(params, "limit"),
    page: intParam(params, "page"),
  });
  return json(res);
}
