import type { APIRoute } from "astro";
import type { RouteServerOptions } from "@tanstack/react-start";
import { createXenonAstro } from "../../src/astro";
import { defineCollection, defineConfig, text } from "../../src/index";
import { createXenonTanStack } from "../../src/tanstack-start";

const posts = defineCollection({
  slug: "posts",
  fields: { title: text({ required: true }) },
});

const config = defineConfig({ collections: [posts] });

// Astro adapter types match Astro's APIRoute and preserve typed collection slugs.
const astro = createXenonAstro(config);
const _astroApi: APIRoute = astro.api;
const _astroAdmin: APIRoute = astro.admin;
async function _astroQuery() {
  const res = await astro.xenon.find({ collection: "posts" });
  const _title: string | undefined = res.docs[0]?.title;
  return _title;
}

// TanStack Start adapter types match RouteServerOptions["handlers"] and preserve typed collection slugs.
const tanstack = createXenonTanStack(config);
type AnyServerHandlers = NonNullable<RouteServerOptions<any, any, "/admin/$", any, any, any, any, any, any, any, typeof tanstack.admin>["handlers"]>;
const _tsApi: AnyServerHandlers = tanstack.api;
const _tsAdmin: AnyServerHandlers = tanstack.admin;
async function _tsQuery() {
  const res = await tanstack.xenon.find({ collection: "posts" });
  const _title: string | undefined = res.docs[0]?.title;
  return _title;
}

void [_astroApi, _astroAdmin, _astroQuery, _tsApi, _tsAdmin, _tsQuery];
