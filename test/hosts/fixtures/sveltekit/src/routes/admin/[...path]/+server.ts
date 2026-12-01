import type { RequestHandler } from "./$types";
import { adminHandler } from "#lib/server/xenon.ts";

const handle: RequestHandler = ({ request }) => adminHandler(request);

export const GET = handle;
export const fallback = handle;
