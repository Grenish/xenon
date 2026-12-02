import type { DatabaseChoice, PackageManager, StarterFile, StarterTemplate, StarterTemplateResult } from "./templates";

const DOCS_URL = "https://github.com/Grenish/xenon#readme";

function dbDeps(db: DatabaseChoice): Record<string, string> {
  return db === "postgres" ? { postgres: "^4.1.1" } : { "@electric-sql/pglite": "^0.5.16" };
}

function runCmd(pm: PackageManager, script: string): string {
  return pm === "npm" ? `npm run ${script}` : `${pm} ${script}`;
}

export function renderSharedXenonConfig(db: DatabaseChoice): string {
  const dbImport =
    db === "postgres"
      ? `import { postgresAdapter } from "xenon-cms/postgres";`
      : `import { pgliteAdapter } from "xenon-cms/pglite";`;
  const dbLine =
    db === "postgres"
      ? `  db: postgresAdapter({ connectionString: process.env.DATABASE_URL! }),`
      : `  db: pgliteAdapter({ dataDir: ".xenon/pgdata" }),`;

  return `import {
  boolean,
  defineCollection,
  defineConfig,
  media,
  relation,
  richText,
  text,
  textarea,
} from "xenon-cms";
import type { InferCollectionType } from "xenon-cms";
${dbImport}
import { LocalStorageAdapter } from "xenon-cms/storage/local";

export const mediaCollection = defineCollection({
  slug: "media",
  upload: true,
  fields: {
    alt: text({ required: true }),
  },
});

export const categories = defineCollection({
  slug: "categories",
  labels: { singular: "Category", plural: "Categories" },
  slugFrom: "title",
  drafts: false,
  admin: { useAsTitle: "title", group: "Taxonomy" },
  fields: { title: text({ required: true }) },
});

export const tags = defineCollection({
  slug: "tags",
  slugFrom: "title",
  drafts: false,
  admin: { useAsTitle: "title", group: "Taxonomy" },
  fields: { title: text({ required: true }) },
});

export const posts = defineCollection({
  slug: "posts",
  slugFrom: "title",
  admin: { useAsTitle: "title" },
  fields: {
    title: text({ required: true, maxLength: 200 }),
    excerpt: textarea(),
    category: relation({ relationTo: "categories", admin: { position: "sidebar" } }),
    tags: relation({ relationTo: "tags", hasMany: true, admin: { position: "sidebar" } }),
    featured: boolean({ defaultValue: false }),
    cover: media({ relationTo: "media" }),
    body: richText(),
  },
});

export type Post = InferCollectionType<typeof posts>;
export type Media = InferCollectionType<typeof mediaCollection>;

export default defineConfig({
  collections: [posts, mediaCollection, categories, tags],
${dbLine}
  storage: new LocalStorageAdapter({ directory: ".xenon/uploads" }),
  auth: {
    apiKeys: process.env.XENON_API_KEY
      ? [{ key: process.env.XENON_API_KEY, role: "editor", name: "api" }]
      : [],
  },
});
`;
}

function renderEnv(db: DatabaseChoice, url: string): string {
  const lines = [
    "# Generate a strong random secret for production (e.g. `openssl rand -hex 32`)",
    "XENON_SECRET=",
    `XENON_URL=${url}`,
    "# Optional: Bearer API key for programmatic REST access",
    "# XENON_API_KEY=",
  ];
  if (db === "postgres") {
    lines.push("DATABASE_URL=postgres://postgres:postgres@localhost:5432/xenon");
  } else {
    lines.push("# Optional: switch from embedded PGlite to PostgreSQL");
    lines.push("# DATABASE_URL=postgres://postgres:postgres@localhost:5432/xenon");
  }
  return `${lines.join("\n")}\n`;
}

export function createFrameworkStarters(xenonVersionRange: string): StarterTemplate[] {
  const astroStarter: StarterTemplate = {
    id: "astro",
    label: "Astro",
    description: "Astro SSR app with `xenon-cms/astro`, mounted Admin SPA & zero host React",

    generate({ projectName, packageName, db, pm }): StarterTemplateResult {
      const appPkg = {
        name: packageName,
        version: "0.1.0",
        private: true,
        type: "module",
        scripts: {
          dev: "astro dev",
          build: "astro build",
          start: "node ./dist/server/entry.mjs",
          typecheck: "astro check",
        },
        dependencies: {
          "@astrojs/node": "^9.0.0",
          astro: "^5.0.0",
          "xenon-cms": xenonVersionRange,
          ...dbDeps(db),
        },
        devDependencies: {
          typescript: "^5.9.0",
        },
      };

      const files: StarterFile[] = [
        { path: "package.json", content: `${JSON.stringify(appPkg, null, 2)}\n` },
        {
          path: "astro.config.mjs",
          content: `import node from "@astrojs/node";
import { defineConfig } from "astro/config";

export default defineConfig({
  output: "server",
  adapter: node({ mode: "standalone" }),
  vite: {
    ssr: { external: ["@electric-sql/pglite"] },
  },
});
`,
        },
        {
          path: "tsconfig.json",
          content: `${JSON.stringify({ extends: "astro/tsconfigs/strict" }, null, 2)}\n`,
        },
        { path: "src/xenon.config.ts", content: renderSharedXenonConfig(db) },
        {
          path: "src/lib/xenon.ts",
          content: `import config from "../xenon.config";
import { createXenonAstro } from "xenon-cms/astro";

export const xenon = createXenonAstro(config);
`,
        },
        {
          path: "src/pages/api/xenon/[...path].ts",
          content: `import { xenon } from "../../../lib/xenon";

export const prerender = false;
export const ALL = xenon.api;
`,
        },
        {
          path: "src/pages/admin/[...path].ts",
          content: `import { xenon } from "../../lib/xenon";

export const prerender = false;
export const ALL = xenon.admin;
`,
        },
        {
          path: "src/pages/index.astro",
          content: `---
import { xenon } from "../lib/xenon";

const { docs: posts } = await xenon.xenon.find({ collection: "posts", sort: "-createdAt", limit: 20 });
---
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${projectName}</title>
  </head>
  <body style="font-family: system-ui, sans-serif; max-width: 44rem; margin: 3rem auto; padding: 0 1.25rem;">
    <h1>${projectName}</h1>
    <p><a href="/admin">Open Xenon Admin</a></p>
    {posts.length === 0 ? (
      <p>No published posts yet. Create one in <a href="/admin">/admin</a>.</p>
    ) : (
      <ul>
        {posts.map((post) => (
          <li><a href={\`/posts/\${post.slug}\`}>{post.title}</a></li>
        ))}
      </ul>
    )}
  </body>
</html>
`,
        },
        {
          path: "src/pages/posts/[slug].astro",
          content: `---
import { renderRichTextToHtml } from "xenon-cms/html";
import { xenon } from "../../lib/xenon";

const slug = Astro.params.slug ?? "";
const post = await xenon.xenon.findBySlug({ collection: "posts", slug });
if (!post) return new Response("Not found", { status: 404 });
const bodyHtml = renderRichTextToHtml(post.body);
---
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>{post.title}</title>
  </head>
  <body style="font-family: system-ui, sans-serif; max-width: 44rem; margin: 3rem auto; padding: 0 1.25rem;">
    <p><a href="/">← Back</a></p>
    <article>
      <h1>{post.title}</h1>
      <Fragment set:html={bodyHtml} />
    </article>
  </body>
</html>
`,
        },
        { path: ".env.example", content: renderEnv(db, "http://localhost:4321") },
        { path: ".gitignore", content: "node_modules/\ndist/\n.astro/\n.env\n.env.local\n.xenon/\n" },
        {
          path: "README.md",
          content: `# ${projectName}\n\nBuilt with [XenonCMS](https://github.com/Grenish/xenon) and Astro.\n\n\`\`\`bash\n${runCmd(pm, "dev")}\n\`\`\`\n\nOpen <http://localhost:4321/admin> to create the first admin user.\n\nDocumentation: <${DOCS_URL}>\n`,
        },
      ];

      const nextSteps: string[] = [];
      if (db === "postgres") nextSteps.push("Copy `.env.example` to `.env` and set `DATABASE_URL`");
      nextSteps.push(runCmd(pm, "dev"));
      nextSteps.push("Open http://localhost:4321/admin to create the first admin");
      return { files, nextSteps };
    },
  };

  const tanstackStarter: StarterTemplate = {
    id: "tanstack-start",
    label: "TanStack Start",
    description: "TanStack Start app with `xenon-cms/tanstack-start` server routes & mounted Admin SPA",

    generate({ projectName, packageName, db, pm }): StarterTemplateResult {
      const appPkg = {
        name: packageName,
        version: "0.1.0",
        private: true,
        type: "module",
        scripts: {
          dev: "vite dev",
          build: "vite build",
          typecheck: "tsc --noEmit",
        },
        dependencies: {
          "@tanstack/react-router": "^1.130.0",
          "@tanstack/react-start": "^1.130.0",
          react: "^19.0.0",
          "react-dom": "^19.0.0",
          "xenon-cms": xenonVersionRange,
          ...dbDeps(db),
        },
        devDependencies: {
          "@types/node": "^22.0.0",
          "@types/react": "^19.0.0",
          "@types/react-dom": "^19.0.0",
          "@vitejs/plugin-react": "^5.0.0",
          typescript: "^5.9.0",
          vite: "^7.0.0",
        },
      };

      const files: StarterFile[] = [
        { path: "package.json", content: `${JSON.stringify(appPkg, null, 2)}\n` },
        {
          path: "vite.config.ts",
          content: `import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [tanstackStart(), react()],
  ssr: { external: ["@electric-sql/pglite"] },
});
`,
        },
        {
          path: "tsconfig.json",
          content: `${JSON.stringify(
            {
              compilerOptions: {
                target: "ES2022",
                lib: ["DOM", "DOM.Iterable", "ES2022"],
                module: "ESNext",
                moduleResolution: "Bundler",
                jsx: "react-jsx",
                strict: true,
                skipLibCheck: true,
                noEmit: true,
              },
              include: ["src/**/*", "vite.config.ts"],
            },
            null,
            2,
          )}\n`,
        },
        { path: "src/xenon.config.ts", content: renderSharedXenonConfig(db) },
        {
          path: "src/lib/xenon.ts",
          content: `import config from "../xenon.config";
import { createXenonTanStack } from "xenon-cms/tanstack-start";

export const xenon = createXenonTanStack(config);
`,
        },
        {
          path: "src/routes/api/xenon/$.ts",
          content: `import { createFileRoute } from "@tanstack/react-router";
import { xenon } from "../../../lib/xenon";

export const Route = createFileRoute("/api/xenon/$")({
  server: { handlers: xenon.api },
});
`,
        },
        {
          path: "src/routes/admin/$.ts",
          content: `import { createFileRoute } from "@tanstack/react-router";
import { xenon } from "../../lib/xenon";

export const Route = createFileRoute("/admin/$")({
  server: { handlers: xenon.admin },
});
`,
        },
        {
          path: "src/routes/__root.tsx",
          content: `import { createRootRoute, HeadContent, Outlet, Scripts } from "@tanstack/react-router";

export const Route = createRootRoute({
  component: () => (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>${projectName}</title>
        <HeadContent />
      </head>
      <body style={{ fontFamily: "system-ui, sans-serif", maxWidth: "44rem", margin: "3rem auto", padding: "0 1.25rem" }}>
        <Outlet />
        <Scripts />
      </body>
    </html>
  ),
});
`,
        },
        {
          path: "src/routes/index.tsx",
          content: `import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { xenon } from "../lib/xenon";

const getPosts = createServerFn({ method: "GET" }).handler(async () => {
  const { docs } = await xenon.xenon.find({ collection: "posts", sort: "-createdAt", limit: 20 });
  return docs;
});

export const Route = createFileRoute("/")({
  loader: () => getPosts(),
  component: function Home() {
    const posts = Route.useLoaderData();
    return (
      <main>
        <h1>${projectName}</h1>
        <p><a href="/admin">Open Xenon Admin</a></p>
        {posts.length === 0 ? (
          <p>No published posts yet. Create one in <a href="/admin">/admin</a>.</p>
        ) : (
          <ul>
            {posts.map((post) => (
              <li key={post.id}>{post.title}</li>
            ))}
          </ul>
        )}
      </main>
    );
  },
});
`,
        },
        { path: ".env.example", content: renderEnv(db, "http://localhost:3000") },
        { path: ".gitignore", content: "node_modules/\ndist/\n.env\n.env.local\n.xenon/\n" },
        {
          path: "README.md",
          content: `# ${projectName}\n\nBuilt with [XenonCMS](https://github.com/Grenish/xenon) and TanStack Start.\n\n\`\`\`bash\n${runCmd(pm, "dev")}\n\`\`\`\n\nOpen <http://localhost:3000/admin> to create the first admin user.\n\nDocumentation: <${DOCS_URL}>\n`,
        },
      ];

      const nextSteps: string[] = [];
      if (db === "postgres") nextSteps.push("Copy `.env.example` to `.env` and set `DATABASE_URL`");
      nextSteps.push(runCmd(pm, "dev"));
      nextSteps.push("Open http://localhost:3000/admin to create the first admin");
      return { files, nextSteps };
    },
  };

  const reactRouterStarter: StarterTemplate = {
    id: "react-router",
    label: "React Router v7",
    description: "React Router v7 framework mode with `xenon-cms/react-router` & mounted Admin SPA",

    generate({ projectName, packageName, db, pm }): StarterTemplateResult {
      const appPkg = {
        name: packageName,
        version: "0.1.0",
        private: true,
        type: "module",
        scripts: {
          dev: "react-router dev",
          build: "react-router build",
          start: "react-router-serve ./build/server/index.js",
          typecheck: "react-router typegen && tsc --noEmit",
        },
        dependencies: {
          "@react-router/node": "^7.18.0",
          "@react-router/serve": "^7.18.0",
          isbot: "^5.1.22",
          react: "^19.0.0",
          "react-dom": "^19.0.0",
          "react-router": "^7.18.0",
          "xenon-cms": xenonVersionRange,
          ...dbDeps(db),
        },
        devDependencies: {
          "@react-router/dev": "^7.18.0",
          "@types/node": "^22.0.0",
          "@types/react": "^19.0.0",
          "@types/react-dom": "^19.0.0",
          typescript: "^5.9.0",
          vite: "^7.0.0",
        },
      };

      const files: StarterFile[] = [
        { path: "package.json", content: `${JSON.stringify(appPkg, null, 2)}\n` },
        {
          path: "react-router.config.ts",
          content: `import type { Config } from "@react-router/dev/config";

export default {
  ssr: true,
} satisfies Config;
`,
        },
        {
          path: "vite.config.ts",
          content: `import { reactRouter } from "@react-router/dev/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [reactRouter()],
  ssr: { external: ["@electric-sql/pglite"] },
});
`,
        },
        {
          path: "tsconfig.json",
          content: `${JSON.stringify(
            {
              compilerOptions: {
                lib: ["DOM", "DOM.Iterable", "ES2022"],
                types: ["node", "vite/client"],
                target: "ES2022",
                module: "ES2022",
                moduleResolution: "bundler",
                jsx: "react-jsx",
                strict: true,
                skipLibCheck: true,
                noEmit: true,
              },
              include: ["app/**/*", "react-router.config.ts", "vite.config.ts"],
            },
            null,
            2,
          )}\n`,
        },
        { path: "app/xenon.config.ts", content: renderSharedXenonConfig(db) },
        {
          path: "app/lib/xenon.ts",
          content: `import config from "../xenon.config";
import { createXenonReactRouter } from "xenon-cms/react-router";

export const xenon = createXenonReactRouter(config);
`,
        },
        {
          path: "app/routes.ts",
          content: `import { type RouteConfig, index, route } from "@react-router/dev/routes";

export default [
  index("routes/home.tsx"),
  route("posts/:slug", "routes/post.tsx"),
  route("api/xenon/*", "routes/api.xenon.ts"),
  route("admin", "routes/admin.ts", { id: "xenon-admin-root" }),
  route("admin/*", "routes/admin.ts", { id: "xenon-admin-splat" }),
] satisfies RouteConfig;
`,
        },
        {
          path: "app/root.tsx",
          content: `import { Links, Meta, Outlet, Scripts, ScrollRestoration } from "react-router";

export function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <Meta />
        <Links />
      </head>
      <body style={{ fontFamily: "system-ui, sans-serif", maxWidth: "44rem", margin: "3rem auto", padding: "0 1.25rem" }}>
        {children}
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

export default function App() {
  return <Outlet />;
}
`,
        },
        {
          path: "app/routes/api.xenon.ts",
          content: `import { xenon } from "../lib/xenon";

export const loader = xenon.api.loader;
export const action = xenon.api.action;
`,
        },
        {
          path: "app/routes/admin.ts",
          content: `import { xenon } from "../lib/xenon";

export const loader = xenon.admin.loader;
export const action = xenon.admin.action;
`,
        },
        {
          path: "app/routes/home.tsx",
          content: `import { useLoaderData } from "react-router";
import { xenon } from "../lib/xenon";

export async function loader() {
  const { docs } = await xenon.xenon.find({ collection: "posts", sort: "-createdAt", limit: 20 });
  return { posts: docs };
}

export default function Home() {
  const { posts } = useLoaderData<typeof loader>();
  return (
    <main>
      <h1>${projectName}</h1>
      <p><a href="/admin">Open Xenon Admin</a></p>
      {posts.length === 0 ? (
        <p>No published posts yet. Create one in <a href="/admin">/admin</a>.</p>
      ) : (
        <ul>
          {posts.map((post) => (
            <li key={post.id}><a href={\`/posts/\${post.slug}\`}>{post.title}</a></li>
          ))}
        </ul>
      )}
    </main>
  );
}
`,
        },
        {
          path: "app/routes/post.tsx",
          content: `import type { LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { renderRichTextToHtml } from "xenon-cms/html";
import { xenon } from "../lib/xenon";

export async function loader({ params }: LoaderFunctionArgs) {
  const post = await xenon.xenon.findBySlug({ collection: "posts", slug: params.slug ?? "" });
  if (!post) throw new Response("Not found", { status: 404 });
  return { title: post.title, bodyHtml: renderRichTextToHtml(post.body) };
}

export default function PostPage() {
  const { title, bodyHtml } = useLoaderData<typeof loader>();
  return (
    <article>
      <p><a href="/">← Back</a></p>
      <h1>{title}</h1>
      <div dangerouslySetInnerHTML={{ __html: bodyHtml }} />
    </article>
  );
}
`,
        },
        { path: ".env.example", content: renderEnv(db, "http://localhost:5173") },
        { path: ".gitignore", content: "node_modules/\nbuild/\n.react-router/\n.env\n.env.local\n.xenon/\n" },
        {
          path: "README.md",
          content: `# ${projectName}\n\nBuilt with [XenonCMS](https://github.com/Grenish/xenon) and React Router v7.\n\n\`\`\`bash\n${runCmd(pm, "dev")}\n\`\`\`\n\nOpen <http://localhost:5173/admin> to create the first admin user.\n\nDocumentation: <${DOCS_URL}>\n`,
        },
      ];

      const nextSteps: string[] = [];
      if (db === "postgres") nextSteps.push("Copy `.env.example` to `.env` and set `DATABASE_URL`");
      nextSteps.push(runCmd(pm, "dev"));
      nextSteps.push("Open http://localhost:5173/admin to create the first admin");
      return { files, nextSteps };
    },
  };

  const svelteKitStarter: StarterTemplate = {
    id: "sveltekit",
    label: "SvelteKit",
    description: "SvelteKit app with `hooks.server.ts` mounting Xenon API & Admin SPA",

    generate({ projectName, packageName, db, pm }): StarterTemplateResult {
      const appPkg = {
        name: packageName,
        version: "0.1.0",
        private: true,
        type: "module",
        scripts: {
          dev: "vite dev",
          build: "vite build",
          start: "node ./build/index.js",
          check: "svelte-kit sync && svelte-check --tsconfig ./tsconfig.json",
        },
        dependencies: {
          "xenon-cms": xenonVersionRange,
          ...dbDeps(db),
        },
        devDependencies: {
          "@sveltejs/adapter-node": "^5.0.0",
          "@sveltejs/kit": "^2.20.0",
          "@sveltejs/vite-plugin-svelte": "^5.0.0",
          svelte: "^5.0.0",
          "svelte-check": "^4.0.0",
          typescript: "^5.9.0",
          vite: "^7.0.0",
        },
      };

      const files: StarterFile[] = [
        { path: "package.json", content: `${JSON.stringify(appPkg, null, 2)}\n` },
        {
          path: "svelte.config.js",
          content: `import adapter from "@sveltejs/adapter-node";

export default {
  kit: {
    adapter: adapter(),
    csrf: { trustedOrigins: ["*"] },
  },
};
`,
        },
        {
          path: "vite.config.ts",
          content: `import { sveltekit } from "@sveltejs/kit/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [sveltekit()],
  ssr: { external: ["@electric-sql/pglite"] },
});
`,
        },
        {
          path: "tsconfig.json",
          content: `${JSON.stringify(
            {
              extends: "./.svelte-kit/tsconfig.json",
              compilerOptions: { strict: true, skipLibCheck: true },
            },
            null,
            2,
          )}\n`,
        },
        { path: "src/xenon.config.ts", content: renderSharedXenonConfig(db) },
        {
          path: "src/lib/server/xenon.ts",
          content: `import config from "../../xenon.config";
import { createAdminHandler, createHandler, getHttpXenon } from "xenon-cms/http";

export const xenon = getHttpXenon(config);
export const apiHandler = createHandler(config, { xenon });
export const adminHandler = createAdminHandler(config, { xenon });
`,
        },
        {
          path: "src/hooks.server.ts",
          content: `import type { Handle } from "@sveltejs/kit";
import { adminHandler, apiHandler } from "$lib/server/xenon";

export const handle: Handle = async ({ event, resolve }) => {
  const { pathname } = event.url;
  if (pathname === "/api/xenon" || pathname.startsWith("/api/xenon/")) {
    return apiHandler(event.request);
  }
  if (pathname === "/admin" || pathname.startsWith("/admin/")) {
    return adminHandler(event.request);
  }
  return resolve(event);
};
`,
        },
        {
          path: "src/app.html",
          content: `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    %sveltekit.head%
  </head>
  <body style="font-family: system-ui, sans-serif; max-width: 44rem; margin: 3rem auto; padding: 0 1.25rem;">
    <div>%sveltekit.body%</div>
  </body>
</html>
`,
        },
        {
          path: "src/routes/+page.server.ts",
          content: `import { xenon } from "$lib/server/xenon";

export async function load() {
  const { docs } = await xenon.find({ collection: "posts", sort: "-createdAt", limit: 20 });
  return { posts: docs };
}
`,
        },
        {
          path: "src/routes/+page.svelte",
          content: `<script lang="ts">
  let { data } = $props();
</script>

<h1>${projectName}</h1>
<p><a href="/admin">Open Xenon Admin</a></p>
{#if data.posts.length === 0}
  <p>No published posts yet. Create one in <a href="/admin">/admin</a>.</p>
{:else}
  <ul>
    {#each data.posts as post}
      <li>{post.title}</li>
    {/each}
  </ul>
{/if}
`,
        },
        { path: ".env.example", content: renderEnv(db, "http://localhost:5173") },
        { path: ".gitignore", content: "node_modules/\nbuild/\n.svelte-kit/\n.env\n.env.local\n.xenon/\n" },
        {
          path: "README.md",
          content: `# ${projectName}\n\nBuilt with [XenonCMS](https://github.com/Grenish/xenon) and SvelteKit.\n\n\`\`\`bash\n${runCmd(pm, "dev")}\n\`\`\`\n\nOpen <http://localhost:5173/admin> to create the first admin user.\n\nDocumentation: <${DOCS_URL}>\n`,
        },
      ];

      const nextSteps: string[] = [];
      if (db === "postgres") nextSteps.push("Copy `.env.example` to `.env` and set `DATABASE_URL`");
      nextSteps.push(runCmd(pm, "dev"));
      nextSteps.push("Open http://localhost:5173/admin to create the first admin");
      return { files, nextSteps };
    },
  };

  const honoStarter: StarterTemplate = {
    id: "hono",
    label: "Hono (Node / Bun)",
    description: "Lightweight Hono server mounting Xenon REST API, OpenAPI & Admin SPA",

    generate({ projectName, packageName, db, pm }): StarterTemplateResult {
      const appPkg = {
        name: packageName,
        version: "0.1.0",
        private: true,
        type: "module",
        scripts: {
          dev: pm === "bun" ? "bun --watch src/server.ts" : "tsx watch src/server.ts",
          start: pm === "bun" ? "bun src/server.ts" : "tsx src/server.ts",
          typecheck: "tsc --noEmit",
        },
        dependencies: {
          "@hono/node-server": "^1.13.0",
          hono: "^4.7.0",
          "xenon-cms": xenonVersionRange,
          ...dbDeps(db),
        },
        devDependencies: {
          "@types/node": "^22.0.0",
          ...(pm === "bun" ? {} : { tsx: "^4.19.0" }),
          typescript: "^5.9.0",
        },
      };

      const files: StarterFile[] = [
        { path: "package.json", content: `${JSON.stringify(appPkg, null, 2)}\n` },
        {
          path: "tsconfig.json",
          content: `${JSON.stringify(
            {
              compilerOptions: {
                target: "ES2022",
                module: "ESNext",
                moduleResolution: "Bundler",
                strict: true,
                skipLibCheck: true,
                noEmit: true,
              },
              include: ["src/**/*"],
            },
            null,
            2,
          )}\n`,
        },
        { path: "src/xenon.config.ts", content: renderSharedXenonConfig(db) },
        {
          path: "src/server.ts",
          content: `import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { createAdminHandler, createHandler, getHttpXenon } from "xenon-cms/http";
import config from "./xenon.config";

const xenon = getHttpXenon(config);
const api = createHandler(config, { xenon });
const admin = createAdminHandler(config, { xenon });

const app = new Hono();

app.all("/api/xenon/*", (c) => api(c.req.raw));
app.all("/admin", (c) => admin(c.req.raw));
app.all("/admin/*", (c) => admin(c.req.raw));

app.get("/", async (c) => {
  const { docs } = await xenon.find({ collection: "posts", sort: "-createdAt", limit: 20 });
  return c.html(\`<!doctype html>
<html lang="en">
  <head><meta charset="utf-8"><title>${projectName}</title></head>
  <body style="font-family: system-ui, sans-serif; max-width: 44rem; margin: 3rem auto; padding: 0 1.25rem;">
    <h1>${projectName}</h1>
    <p><a href="/admin">Open Xenon Admin</a></p>
    \${docs.length === 0 ? "<p>No published posts yet.</p>" : \`<ul>\${docs.map((p) => \`<li>\${p.title}</li>\`).join("")}</ul>\`}
  </body>
</html>\`);
});

const port = Number(process.env.PORT ?? "3000");
serve({ fetch: app.fetch, port }, () => {
  console.log(\`Xenon + Hono listening on http://localhost:\${port}\`);
});
`,
        },
        { path: ".env.example", content: renderEnv(db, "http://localhost:3000") },
        { path: ".gitignore", content: "node_modules/\ndist/\n.env\n.env.local\n.xenon/\n" },
        {
          path: "README.md",
          content: `# ${projectName}\n\nBuilt with [XenonCMS](https://github.com/Grenish/xenon) and Hono.\n\n\`\`\`bash\n${runCmd(pm, "dev")}\n\`\`\`\n\nOpen <http://localhost:3000/admin> to create the first admin user.\n\nDocumentation: <${DOCS_URL}>\n`,
        },
      ];

      const nextSteps: string[] = [];
      if (db === "postgres") nextSteps.push("Copy `.env.example` to `.env` and set `DATABASE_URL`");
      nextSteps.push(runCmd(pm, "dev"));
      nextSteps.push("Open http://localhost:3000/admin to create the first admin");
      return { files, nextSteps };
    },
  };

  return [astroStarter, tanstackStarter, reactRouterStarter, svelteKitStarter, honoStarter];
}
