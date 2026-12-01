import type { RequestHandler } from "./$types";
import { apiHandler } from "#lib/server/xenon.ts";

const handle: RequestHandler = ({ request }) => apiHandler(request);

export const GET = handle;
export const POST = handle;
export const PATCH = handle;
export const PUT = handle;
export const DELETE = handle;
export const fallback = handle;
