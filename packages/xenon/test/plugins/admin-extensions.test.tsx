import { describe, expect, spyOn, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { memoryAdapter } from "../../src/adapters/memory";
import { createAdminHandler } from "../../src/http/admin-handler";
import { loadAdminData } from "../../src/http/admin-loader";
import { defineCollection, defineConfig, text } from "../../src/index";
import { adminMetadata } from "../../src/next/admin/page";
import { createXenon } from "../../src/server/xenon";
import type { AdminAssetBundle } from "../../src/spa/constants";
import { BrandMark, BrandTile, BrandWordmark } from "../../src/ui/admin/brand";
import type { FieldInputProps } from "../../src/ui/form/field-types";
import { FormRenderer } from "../../src/ui/form/form-renderer";
import { AdminExtensionsProvider } from "../../src/ui/shared/admin-extensions";
import { toAdminBranding, toClientCollection } from "../../src/ui/shared/client-config";

const SECRET = "admin-extensions-secret-0123456789-abcdefghijklmnopq";
const posts = defineCollection({
  slug: "posts",
  fields: { title: text(), color: text({ admin: { component: "color-picker" } }), mystery: text({ admin: { component: "not-registered" } }) },
});

function ColorPicker({ id, value }: FieldInputProps) {
  return <input id={id} type="color" data-custom="color-picker" defaultValue={String(value ?? "")} />;
}

describe("custom admin field components", () => {
  test("config validates the component key; the client field carries it", () => {
    expect(toClientCollection(posts).fields.find((f) => f.name === "color")?.admin.component).toBe("color-picker");
    const bad = defineCollection({ slug: "b", fields: { a: text({ admin: { component: "<script>" } }) } });
    expect(() => defineConfig({ collections: [bad] })).toThrow(/admin.component must be a component key/);
  });

  test("a registered component replaces the built-in input; an unknown key falls back with one warning", () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const fields = toClientCollection(posts).fields;
    const html = renderToStaticMarkup(
      <AdminExtensionsProvider components={{ "color-picker": ColorPicker }}>
        <FormRenderer fields={fields} data={{ title: "T", color: "#ff0000", mystery: "m" }} onChange={() => {}} />
      </AdminExtensionsProvider>,
    );
    expect(html).toContain('data-custom="color-picker"');
    expect(html).toContain('value="#ff0000"');
    // The unknown key renders the built-in text input with its value.
    expect(html).toMatch(/<input[^>]*value="m"/);
    expect(warn.mock.calls.filter((c) => String(c[0]).includes('"not-registered"'))).toHaveLength(1);
    renderToStaticMarkup(<FormRenderer fields={fields} data={{}} onChange={() => {}} />);
    expect(warn.mock.calls.filter((c) => String(c[0]).includes('"not-registered"'))).toHaveLength(1);
    warn.mockRestore();
  });
});

describe("white-label branding", () => {
  const base = { collections: [posts], db: memoryAdapter(), auth: { secret: SECRET, baseURL: "http://localhost:3000" } };

  test("config validation and the client shape", () => {
    expect(() => defineConfig({ ...base, admin: { title: "" } })).toThrow(/admin.title/);
    expect(() => defineConfig({ ...base, admin: { title: "x".repeat(61) } })).toThrow(/admin.title/);
    expect(() => defineConfig({ ...base, admin: { logo: { dark: "/d.svg" } as never } })).toThrow(/admin.logo/);
    const config = defineConfig({ ...base, admin: { path: "/cms", title: "Acme CMS", logo: { light: "/l.svg", dark: "/d.svg" }, icon: "/i.png" } });
    expect(config.admin).toEqual({ path: "/cms", title: "Acme CMS", logo: { light: "/l.svg", dark: "/d.svg" }, icon: "/i.png" });
    expect(toAdminBranding(config.admin)).toEqual({ title: "Acme CMS", logo: { light: "/l.svg", dark: "/d.svg" }, icon: "/i.png" });
    expect(toAdminBranding({ logo: "/only.svg" })).toEqual({ title: null, logo: { light: "/only.svg", dark: null }, icon: null });
    expect(toAdminBranding({ path: "/admin" } as never)).toBeNull();
    expect(adminMetadata(config)).toEqual({ title: "Acme CMS Admin", icons: { icon: "/i.png" }, robots: { index: false, follow: false } });
    expect(adminMetadata(defineConfig(base))).toEqual({ title: "Xenon Admin", robots: { index: false, follow: false } });
  });

  test("the shell payload carries branding, including on the sign-in screen", async () => {
    const config = defineConfig({ ...base, admin: { title: "Acme CMS", logo: "/l.svg" } });
    const data = await loadAdminData({ config, xenon: createXenon(config), segments: ["setup"], query: {}, headers: new Headers(), theme: "system" });
    expect(data.kind).toBe("auth");
    expect(data.kind !== "redirect" && data.shell?.branding).toEqual({ title: "Acme CMS", logo: { light: "/l.svg", dark: null }, icon: null });
  });

  test("brand components: the logo and name replace Xenon's mark", () => {
    const branded = (node: React.ReactNode) =>
      renderToStaticMarkup(<AdminExtensionsProvider branding={{ title: "Acme", logo: { light: "/l.svg", dark: "/d.svg" }, icon: null }}>{node}</AdminExtensionsProvider>);
    expect(branded(<BrandMark />)).toContain('src="/l.svg"');
    expect(branded(<BrandMark />)).toContain('src="/d.svg"');
    expect(branded(<BrandWordmark />)).toContain("Acme");
    expect(branded(<BrandWordmark />)).not.toContain(">Xe<");
    expect(branded(<BrandTile />)).not.toContain("131.29");
    // Unbranded: the element tile.
    expect(renderToStaticMarkup(<BrandTile />)).toContain("131.29");
    expect(renderToStaticMarkup(<BrandWordmark />)).toContain("Xenon");
  });

  test("the mounted admin's HTML: branded title and favicon, and your own client script", async () => {
    const bundle: AdminAssetBundle = {
      script: "admin-abc.js",
      style: "admin-def.css",
      files: {
        "admin-abc.js": { type: "text/javascript", etag: '"a"', size: 1, encoding: "text", load: async () => ";" },
        "admin-def.css": { type: "text/css", etag: '"d"', size: 1, encoding: "text", load: async () => "" },
      },
    };
    const config = defineConfig({ ...base, admin: { title: "Acme CMS", icon: "/favicon.png" } });
    const xenon = createXenon(config);
    const html = async (options: { clientScript?: string; title?: string }) =>
      (await createAdminHandler(config, { xenon, assets: async () => bundle, ...options })(new Request("http://localhost:3000/admin/setup"))).text();
    const branded = await html({});
    expect(branded).toContain("<title>Acme CMS</title>");
    expect(branded).toContain('<link rel="icon" href="/favicon.png">');
    expect(branded).toContain('src="/admin/_xenon/admin-abc.js"');
    const custom = await html({ clientScript: "/admin-client.js", title: "Override" });
    expect(custom).toContain('<script type="module" src="/admin-client.js"></script>');
    expect(custom).not.toContain("admin-abc.js");
    expect(custom).toContain("admin-def.css");
    expect(custom).toContain("<title>Override</title>");
  });
});
