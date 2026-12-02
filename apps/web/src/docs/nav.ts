export type NavPage = { title: string; slug: string[] };
export type NavSection = { title: string; pages: NavPage[] };

export function href(slug: string[]): string {
  return ["/docs", ...slug].join("/");
}

export const nav: NavSection[] = [
  {
    title: "Getting started",
    pages: [
      { title: "Introduction", slug: [] },
      { title: "New project", slug: ["start", "new-project"] },
      { title: "Existing project", slug: ["start", "existing-project"] },
      { title: "Installation", slug: ["start", "installation"] },
      { title: "Quickstart", slug: ["start", "quickstart"] },
      { title: "Starter templates & deploy", slug: ["start", "templates"] },
      { title: "Project structure", slug: ["start", "project-structure"] },
    ],
  },
  {
    title: "Concepts",
    pages: [
      { title: "Collections", slug: ["concepts", "collections"] },
      { title: "Fields", slug: ["concepts", "fields"] },
      { title: "Drafts and publishing", slug: ["concepts", "drafts"] },
      { title: "Access control", slug: ["concepts", "access"] },
      { title: "Type inference", slug: ["concepts", "types"] },
    ],
  },
  {
    title: "Admin",
    pages: [
      { title: "Mounting the admin", slug: ["admin", "setup"] },
      { title: "Users and roles", slug: ["admin", "editors"] },
      { title: "Sign-in and security", slug: ["admin", "sign-in"] },
      { title: "Branding and custom inputs", slug: ["admin", "customizing"] },
      { title: "Presence and soft locks", slug: ["admin", "presence"] },
    ],
  },
  {
    title: "Guides",
    pages: [
      { title: "Querying content", slug: ["guides", "querying"] },
      { title: "Localization", slug: ["guides", "localization"] },
      { title: "Rich text", slug: ["guides", "rich-text"] },
      { title: "Caching and revalidation", slug: ["guides", "caching"] },
      { title: "Uploads and media", slug: ["guides", "uploads"] },
      { title: "Responsive images & Media", slug: ["guides", "responsive-images"] },
      { title: "Postgres", slug: ["guides", "postgres"] },
      { title: "S3-compatible storage", slug: ["guides", "storage-s3"] },
      { title: "Plugins", slug: ["guides", "plugins"] },
      { title: "Webhooks", slug: ["guides", "webhooks"] },
      { title: "Audit log", slug: ["guides", "audit-log"] },
      { title: "MCP server", slug: ["guides", "mcp"] },
      { title: "Using the REST API", slug: ["guides", "rest-api"] },
      { title: "OpenAPI 3.1 & Typed Client", slug: ["guides", "openapi-client"] },
      { title: "Data & Migration CLI", slug: ["guides", "cli-migrations"] },
      { title: "AI field actions", slug: ["guides", "ai-actions"] },
      { title: "Deploying", slug: ["guides", "deploying"] },
    ],
  },
  {
    title: "Frameworks",
    pages: [
      { title: "Astro", slug: ["frameworks", "astro"] },
      { title: "TanStack Start", slug: ["frameworks", "tanstack-start"] },
      { title: "React Router v7", slug: ["frameworks", "react-router"] },
      { title: "SvelteKit", slug: ["frameworks", "sveltekit"] },
      { title: "Nuxt", slug: ["frameworks", "nuxt"] },
      { title: "Hono", slug: ["frameworks", "hono"] },
      { title: "Express", slug: ["frameworks", "express"] },
      { title: "Cloudflare Workers", slug: ["frameworks", "cloudflare-workers"] },
    ],
  },
  {
    title: "Migrations",
    pages: [
      { title: "From Payload CMS", slug: ["migrations", "payload"] },
      { title: "From Strapi", slug: ["migrations", "strapi"] },
      { title: "From Contentful", slug: ["migrations", "contentful"] },
    ],
  },
  {
    title: "Reference",
    pages: [
      { title: "Field helpers", slug: ["reference", "fields"] },
      { title: "defineCollection", slug: ["reference", "define-collection"] },
      { title: "defineConfig", slug: ["reference", "define-config"] },
      { title: "Local API", slug: ["reference", "local-api"] },
      { title: "xenon-cms/next", slug: ["reference", "next"] },
      { title: "REST endpoints", slug: ["reference", "rest"] },
      { title: "Database and storage adapters", slug: ["reference", "adapters"] },
      { title: "Errors", slug: ["reference", "errors"] },
    ],
  },
];
