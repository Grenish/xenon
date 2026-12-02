import { astroTemplate } from "./astro";
import { expressTemplate } from "./express";
import { honoTemplate } from "./hono";
import { nextjsTemplate } from "./nextjs";
import { nuxtTemplate } from "./nuxt";
import { reactRouterTemplate } from "./react-router";
import { sveltekitTemplate } from "./sveltekit";
import { tanstackStartTemplate } from "./tanstack-start";
import type { FrameworkTemplate, ProjectContext } from "./types";

/**
 * Registered `xenon-cms init` framework templates.
 * Ordered so Next.js remains the fallback when no host framework is detected in an empty directory.
 */
export const TEMPLATES: readonly FrameworkTemplate[] = [
  nextjsTemplate,
  astroTemplate,
  tanstackStartTemplate,
  reactRouterTemplate,
  sveltekitTemplate,
  nuxtTemplate,
  honoTemplate,
  expressTemplate,
];

const FRAMEWORK_ALIASES: Record<string, string> = {
  nextjs: "next",
  "next.js": "next",
  tanstack: "tanstack-start",
  start: "tanstack-start",
  reactrouter: "react-router",
  remix: "react-router",
  rr: "react-router",
  "svelte-kit": "sveltekit",
  svelte: "sveltekit",
  nuxt3: "nuxt",
  nuxt4: "nuxt",
  fetch: "hono",
  node: "express",
};

export function getTemplate(
  id: string,
  templates: readonly FrameworkTemplate[] = TEMPLATES,
): FrameworkTemplate | undefined {
  const normalized = id.trim().toLowerCase();
  const canonical = FRAMEWORK_ALIASES[normalized] ?? normalized;
  return templates.find((t) => t.id === canonical || t.id === normalized);
}

export function detectTemplate(
  ctx: ProjectContext,
  templates: readonly FrameworkTemplate[] = TEMPLATES,
): FrameworkTemplate {
  let best = templates[0]!;
  let bestScore = -1;
  for (const template of templates) {
    const score = template.detect(ctx);
    if (score > bestScore) {
      best = template;
      bestScore = score;
    }
  }
  return best;
}

export function listTemplateIds(templates: readonly FrameworkTemplate[] = TEMPLATES): string[] {
  return templates.map((t) => t.id);
}
