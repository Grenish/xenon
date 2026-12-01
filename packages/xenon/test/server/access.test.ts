import { describe, expect, test } from "bun:test";
import { memoryAdapter } from "../../src/adapters/memory";
import { hashApiKey, resolveUser, toRole } from "../../src/auth";
import { XenonConfigError } from "../../src/core/config";
import { XenonError, type XenonErrorCode } from "../../src/core/errors";
import { roleOptions } from "../../src/core/roles";
import type { AccessArgs, XenonUser } from "../../src/core/types";
import { array, blocks, defineBlock, defineCollection, defineConfig, defineGlobal, group, relation, select, text } from "../../src/index";
import { loadDashboard } from "../../src/http/dashboard-data";
import { createXenon } from "../../src/server/xenon";

const SECRET = "access-test-secret-abcdefghijklmnopqrstuvwxyz-0123456789";
const admin: XenonUser = { id: "u-admin", email: "a@example.com", name: "Ada", role: "admin" };
const alice: XenonUser = { id: "u-alice", email: "alice@example.com", name: "Alice", role: "author" };
const bob: XenonUser = { id: "u-bob", email: "bob@example.com", name: "Bob", role: "author" };

const expectError = async (promise: Promise<unknown>, code: XenonErrorCode) => {
  const err = await promise.catch((e: unknown) => e);
  expect(err).toBeInstanceOf(XenonError);
  expect((err as XenonError).code).toBe(code);
  return err as XenonError;
};

const isAdmin = ({ user }: { user: XenonUser | null }) => user?.role === "admin";
const own = ({ user }: AccessArgs) => (user?.role === "admin" ? true : user ? { owner: { equals: user.id } } : false);

const seen: AccessArgs[] = [];

const authors = defineCollection({
  slug: "authors",
  fields: { name: text({ required: true }), team: text() },
  access: { read: ({ user }) => (user?.role === "admin" ? true : { team: { equals: "blue" } }) },
});

const quote = defineBlock({ slug: "quote", fields: { text: text(), source: text({ access: { read: isAdmin, update: isAdmin } }) } });

const posts = defineCollection({
  slug: "posts",
  versions: true,
  fields: {
    title: text({ required: true }),
    owner: text({ access: { update: isAdmin } }),
    status2: select({ options: ["new", "approved"], defaultValue: "new", access: { create: isAdmin, update: isAdmin } }),
    internal: text({ access: { read: isAdmin } }),
    seo: group({ fields: { title: text(), score: text({ access: { read: isAdmin, update: isAdmin } }) } }),
    links: array({ fields: { url: text(), note: text({ access: { read: isAdmin } }) } }),
    content: blocks({ blocks: [quote] }),
    author: relation({ relationTo: "authors" }),
  },
  access: {
    read: (args) => {
      seen.push(args);
      return own(args);
    },
    create: ({ user }) => (user?.role === "admin" ? true : user ? { owner: { equals: user.id } } : false),
    update: own,
    delete: own,
  },
});

const notes = defineCollection({
  slug: "notes",
  fields: { body: text() },
  // A forgotten `return` (undefined) must deny, not allow.
  access: { read: (() => undefined) as never },
});

const settings = defineGlobal({
  slug: "settings",
  fields: { siteName: text(), apiToken: text({ access: { read: isAdmin, update: isAdmin } }), owner: text() },
  access: { update: ({ user }) => (user?.role === "admin" ? true : user ? { owner: { equals: user.id } } : false) },
});

function setup() {
  const config = defineConfig({
    collections: [posts, authors, notes],
    globals: [settings],
    db: memoryAdapter(),
    auth: { secret: SECRET, roles: { author: { label: "Author", description: "Writes their own posts." }, reviewer: {} } },
  });
  return { config, xenon: createXenon(config) };
}

const as = (user: XenonUser | null) => ({ user, overrideAccess: false as const });

describe("row-level access (#19)", () => {
  test("a Where result filters lists in the database; admins see everything", async () => {
    const { xenon } = setup();
    await xenon.create({ collection: "posts", data: { title: "A1", owner: alice.id } });
    await xenon.create({ collection: "posts", data: { title: "A2", owner: alice.id } });
    await xenon.create({ collection: "posts", data: { title: "B1", owner: bob.id } });
    const mine = await xenon.find({ collection: "posts", ...as(alice), sort: "title", limit: 0 });
    expect(mine.docs.map((d) => d.title)).toEqual(["A1", "A2"]);
    expect(mine.totalDocs).toBe(2);
    // Combined with the caller's own filter.
    const filtered = await xenon.find({ collection: "posts", ...as(alice), where: { title: { equals: "B1" } } });
    expect(filtered.totalDocs).toBe(0);
    expect((await xenon.find({ collection: "posts", ...as(admin), limit: 0 })).totalDocs).toBe(3);
    await expectError(xenon.find({ collection: "posts", ...as(null) }), "UNAUTHORIZED");
  });

  test("single-document reads and writes on non-matching rows read as not found", async () => {
    const { xenon } = setup();
    const theirs = await xenon.create({ collection: "posts", data: { title: "B1", owner: bob.id } });
    const mine = await xenon.create({ collection: "posts", data: { title: "A1", owner: alice.id } });

    expect(await xenon.findById({ collection: "posts", id: theirs.id, ...as(alice) })).toBeNull();
    expect((await xenon.findById({ collection: "posts", id: mine.id, ...as(alice) }))?.title).toBe("A1");
    await expectError(xenon.update({ collection: "posts", id: theirs.id, data: { title: "hacked" }, ...as(alice) }), "NOT_FOUND");
    await expectError(xenon.delete({ collection: "posts", id: theirs.id, ...as(alice) }), "NOT_FOUND");
    await expectError(xenon.findVersions({ collection: "posts", id: theirs.id, ...as(alice) }), "NOT_FOUND");
    await expectError(xenon.duplicate({ collection: "posts", id: theirs.id, ...as(alice) }), "NOT_FOUND");
    expect((await xenon.findById({ collection: "posts", id: theirs.id }))?.title).toBe("B1");

    const updated = await xenon.update({ collection: "posts", id: mine.id, data: { title: "A1b" }, ...as(alice) });
    expect(updated.title).toBe("A1b");
    await xenon.delete({ collection: "posts", id: mine.id, ...as(alice) });
  });

  test("permission is decided before 'not found' (no existence leak to callers without access)", async () => {
    const { xenon } = setup();
    await expectError(xenon.update({ collection: "authors", id: "missing", data: { name: "x" }, ...as(null) }), "UNAUTHORIZED");
    await expectError(xenon.delete({ collection: "authors", id: "missing", ...as(null) }), "UNAUTHORIZED");
    const scoped = { ...admin, apiKey: { id: "k", name: "k", scopes: { collections: { authors: ["read" as const] } } } };
    await expectError(xenon.delete({ collection: "authors", id: "missing", ...as(scoped) }), "FORBIDDEN");
    await expectError(xenon.delete({ collection: "authors", id: "missing", ...as(admin) }), "NOT_FOUND");
  });

  test("access functions receive the id and the current document", async () => {
    const { xenon } = setup();
    const doc = await xenon.create({ collection: "posts", data: { title: "A1", owner: alice.id } });
    seen.length = 0;
    await xenon.findById({ collection: "posts", id: doc.id, ...as(alice) });
    expect(seen[0]?.id).toBe(doc.id);
    expect(seen[0]?.doc?.title).toBe("A1");
    seen.length = 0;
    await xenon.find({ collection: "posts", ...as(alice) });
    expect(seen[0]).toEqual({ user: alice });
  });

  test("a create Where is checked against the submitted data", async () => {
    const { xenon } = setup();
    await expectError(xenon.create({ collection: "posts", data: { title: "X", owner: bob.id }, ...as(alice) }), "FORBIDDEN");
    const ok = await xenon.create({ collection: "posts", data: { title: "X", owner: alice.id }, ...as(alice) });
    expect(ok.owner).toBe(alice.id);
  });

  test("anything but true or a Where denies", async () => {
    const { xenon } = setup();
    await expectError(xenon.find({ collection: "notes", ...as(admin) }), "FORBIDDEN");
  });

  test("populate leaves out related documents the user can't read", async () => {
    const { xenon } = setup();
    const blue = await xenon.create({ collection: "authors", data: { name: "Blue", team: "blue" } });
    const red = await xenon.create({ collection: "authors", data: { name: "Red", team: "red" } });
    await xenon.create({ collection: "posts", data: { title: "P1", owner: alice.id, author: blue.id } });
    await xenon.create({ collection: "posts", data: { title: "P2", owner: alice.id, author: red.id } });
    const { docs } = await xenon.find({ collection: "posts", ...as(alice), sort: "title", populate: { author: true } });
    expect((docs[0]!.author as { name?: string } | null)?.name).toBe("Blue");
    expect(typeof docs[1]!.author === "object" && docs[1]!.author !== null && "name" in docs[1]!.author).toBe(false);
    const all = await xenon.find({ collection: "posts", ...as(admin), sort: "title", populate: { author: true } });
    expect((all.docs[1]!.author as { name?: string }).name).toBe("Red");
  });

  test("the admin dashboard counts and lists only rows the user can read, without unreadable titles", async () => {
    const { xenon, config } = setup();
    await xenon.create({ collection: "posts", data: { title: "A1", owner: alice.id } });
    await xenon.create({ collection: "posts", data: { title: "B1", owner: bob.id } });
    await xenon.create({ collection: "posts", data: { title: "B2", owner: bob.id } });
    const mine = await loadDashboard(xenon, config, alice);
    expect(mine.collections.find((c) => c.slug === "posts")?.total).toBe(1);
    expect(mine.recent.filter((d) => d.collection === "posts").map((d) => d.title)).toEqual(["A1"]);
    const all = await loadDashboard(xenon, config, admin);
    expect(all.collections.find((c) => c.slug === "posts")?.total).toBe(3);
  });

  test("trusted calls (no overrideAccess: false) skip every rule", async () => {
    const { xenon } = setup();
    await xenon.create({ collection: "posts", data: { title: "B1", owner: bob.id, internal: "secret" } });
    const { docs } = await xenon.find({ collection: "posts" });
    expect(docs[0]!.internal).toBe("secret");
  });
});

describe("field-level access (#19)", () => {
  test("unreadable fields are removed from every read and write result, at any depth", async () => {
    const { xenon } = setup();
    const created = await xenon.create({
      collection: "posts",
      data: {
        title: "A1",
        owner: alice.id,
        internal: "secret",
        seo: { title: "t", score: "9" },
        links: [{ url: "https://x.dev", note: "private" }],
        content: [{ blockType: "quote", text: "hi", source: "anon" }],
      },
    });
    const read = await xenon.findById({ collection: "posts", id: created.id, ...as(alice) });
    expect(read).not.toHaveProperty("internal");
    expect(read!.seo).toEqual({ title: "t" });
    expect((read!.links as Record<string, unknown>[])[0]).not.toHaveProperty("note");
    expect((read!.content as Record<string, unknown>[])[0]).not.toHaveProperty("source");
    const listed = await xenon.find({ collection: "posts", ...as(alice) });
    expect(listed.docs[0]).not.toHaveProperty("internal");
    const updated = await xenon.update({ collection: "posts", id: created.id, data: { title: "A1b" }, ...as(alice) });
    expect(updated).not.toHaveProperty("internal");
    const versions = await xenon.findVersions({ collection: "posts", id: created.id, ...as(alice) });
    expect(versions.docs[0]!.doc).not.toHaveProperty("internal");
    const asAdmin = await xenon.findById({ collection: "posts", id: created.id, ...as(admin) });
    expect(asAdmin!.internal).toBe("secret");
  });

  test("filtering or sorting by an unreadable field is refused", async () => {
    const { xenon } = setup();
    await expectError(xenon.find({ collection: "posts", ...as(alice), where: { internal: { equals: "x" } } }), "FORBIDDEN");
    await expectError(xenon.find({ collection: "posts", ...as(alice), where: { or: [{ "seo.score": { exists: true } }] } }), "FORBIDDEN");
    await expectError(xenon.find({ collection: "posts", ...as(alice), sort: "-internal" }), "FORBIDDEN");
    await xenon.find({ collection: "posts", ...as(admin), where: { internal: { equals: "x" } } });
  });

  test("values the user may not set are ignored: defaults on create, stored values on update", async () => {
    const { xenon } = setup();
    const doc = await xenon.create({ collection: "posts", data: { title: "A1", owner: alice.id, status2: "approved" }, ...as(alice) });
    expect(doc.status2).toBe("new");
    const raw = await xenon.findById({ collection: "posts", id: doc.id });
    expect(raw!.status2).toBe("new");

    await xenon.update({ collection: "posts", id: doc.id, data: { status2: "approved", seo: { score: "1" } } });
    const updated = await xenon.update({
      collection: "posts",
      id: doc.id,
      data: { title: "A1b", status2: "new", owner: bob.id, seo: { title: "new", score: "99" } },
      ...as(alice),
    });
    expect(updated.title).toBe("A1b");
    const stored = await xenon.findById({ collection: "posts", id: doc.id });
    expect(stored!.status2).toBe("approved");
    expect(stored!.owner).toBe(alice.id);
    expect(stored!.seo).toEqual({ title: "new", score: "1" });
  });

  test("array and block rows keep protected values by row id; unreadable values survive a save without them", async () => {
    const { xenon } = setup();
    const doc = await xenon.create({
      collection: "posts",
      data: {
        title: "A1",
        owner: alice.id,
        links: [{ id: "r1", url: "https://a.dev", note: "keep" }],
        content: [{ id: "b1", blockType: "quote", text: "hi", source: "orig" }],
      },
    });
    // The admin sends rows back without the fields it couldn't read.
    await xenon.update({
      collection: "posts",
      id: doc.id,
      data: {
        links: [{ id: "r1", url: "https://b.dev" }, { id: "r2", url: "https://c.dev", note: "new row" }],
        content: [{ id: "b1", blockType: "quote", text: "hello", source: "forged" }],
      },
      ...as(alice),
    });
    const stored = await xenon.findById({ collection: "posts", id: doc.id });
    expect(stored!.links).toEqual([
      { id: "r1", url: "https://b.dev", note: "keep" },
      { id: "r2", url: "https://c.dev", note: "new row" },
    ]);
    expect(stored!.content).toEqual([{ id: "b1", blockType: "quote", text: "hello", source: "orig" }]);
  });

  test("globals: Where access, unreadable and protected fields", async () => {
    const { xenon } = setup();
    await xenon.updateGlobal({ slug: "settings", data: { siteName: "Site", apiToken: "tok", owner: alice.id } });
    const read = await xenon.getGlobal({ slug: "settings", ...as(alice) });
    expect(read).not.toHaveProperty("apiToken");
    expect(read!.siteName).toBe("Site");
    const saved = await xenon.updateGlobal({ slug: "settings", data: { siteName: "New", apiToken: "forged" }, ...as(alice) });
    expect(saved).not.toHaveProperty("apiToken");
    expect((await xenon.getGlobal({ slug: "settings" }))!.apiToken).toBe("tok");
    await expectError(xenon.updateGlobal({ slug: "settings", data: { siteName: "Nope" }, ...as(bob) }), "FORBIDDEN");
  });
});

describe("custom roles (#19)", () => {
  test("toRole maps stored roles: admin wins, known custom roles pass, unknown reads as editor", () => {
    const { config } = setup();
    expect(toRole("author", config)).toBe("author");
    expect(toRole("author,admin", config)).toBe("admin");
    expect(toRole("ghost", config)).toBe("editor");
    expect(toRole("author")).toBe("editor");
    expect(toRole(null, config)).toBe("editor");
  });

  test("roleOptions lists built-ins then custom roles with labels", () => {
    const { config } = setup();
    expect(roleOptions(config).map((r) => [r.id, r.label])).toEqual([
      ["admin", "Admin"],
      ["editor", "Editor"],
      ["author", "Author"],
      ["reviewer", "Reviewer"],
    ]);
  });

  test("defineConfig rejects invalid role names", () => {
    expect(() => defineConfig({ collections: [], auth: { roles: { "Bad Role": {} } } })).toThrow(XenonConfigError);
    expect(() => defineConfig({ collections: [], auth: { roles: { "a,b": {} } } })).toThrow(XenonConfigError);
  });
});

describe("API keys (#19)", () => {
  test("create returns the key once, stores only its hash, and authenticates with its role", async () => {
    const { xenon, config } = setup();
    const { key, apiKey } = await xenon.createApiKey({ name: "Site build", role: "author", user: admin });
    expect(key).toMatch(/^xe_[A-Za-z0-9_-]{43}$/);
    expect(apiKey).toMatchObject({ name: "Site build", role: "author", status: "active", createdBy: admin.id, scopes: null });
    expect(key.startsWith(apiKey.prefix)).toBe(true);
    expect(JSON.stringify(await config.db!.listApiKeys!())).not.toContain(key);
    expect((await config.db!.findApiKeyByHash!(hashApiKey(key)))?.id).toBe(apiKey.id);

    const user = await xenon.getUser(new Headers({ authorization: `Bearer ${key}` }));
    expect(user).toEqual({ id: `apikey:${apiKey.id}`, email: "", name: "Site build", role: "author", apiKey: { id: apiKey.id, name: "Site build", scopes: null } });
    expect(await xenon.getUser(new Headers({ authorization: "Bearer xe_wrong" }))).toBeNull();
  });

  test("revoked and expired keys stop working; lastUsedAt is throttled", async () => {
    const { xenon, config } = setup();
    const { key, apiKey } = await xenon.createApiKey({ name: "k", role: "editor" });
    const headers = new Headers({ authorization: `Bearer ${key}` });
    await xenon.getUser(headers);
    const first = (await xenon.listApiKeys())[0]!.lastUsedAt;
    expect(first).not.toBeNull();
    await xenon.getUser(headers);
    expect((await xenon.listApiKeys())[0]!.lastUsedAt).toBe(first);

    expect((await xenon.revokeApiKey(apiKey.id)).status).toBe("revoked");
    expect(await xenon.getUser(headers)).toBeNull();

    const soon = await xenon.createApiKey({ name: "soon", role: "editor", expiresAt: new Date(Date.now() + 60_000) });
    const stored = (await config.db!.findApiKeyByHash!(hashApiKey(soon.key)))!;
    // Simulate time passing: move the expiry into the past.
    stored.expiresAt = new Date(Date.now() - 1000);
    await config.db!.deleteApiKey!(stored.id);
    await config.db!.createApiKey!({ ...stored });
    expect(await xenon.getUser(new Headers({ authorization: `Bearer ${soon.key}` }))).toBeNull();
    expect((await xenon.listApiKeys()).find((k) => k.name === "soon")?.status).toBe("expired");

    await xenon.deleteApiKey(apiKey.id);
    await expectError(xenon.revokeApiKey(apiKey.id), "NOT_FOUND");
  });

  test("validation: name, role, scopes and expiry", async () => {
    const { xenon } = setup();
    await expectError(xenon.createApiKey({ name: " ", role: "editor" }), "VALIDATION");
    await expectError(xenon.createApiKey({ name: "k", role: "ghost" as never }), "VALIDATION");
    await expectError(xenon.createApiKey({ name: "k", role: "editor", scopes: { collections: { nope: ["read"] } } }), "VALIDATION");
    await expectError(xenon.createApiKey({ name: "k", role: "editor", scopes: { collections: { posts: ["publish" as never] } } }), "VALIDATION");
    await expectError(xenon.createApiKey({ name: "k", role: "editor", scopes: { globals: { settings: ["delete" as never] } } }), "VALIDATION");
    await expectError(xenon.createApiKey({ name: "k", role: "editor", expiresAt: new Date(Date.now() - 1) }), "VALIDATION");
  });

  test("scopes narrow a key per collection / global and operation", async () => {
    const { xenon } = setup();
    const { key } = await xenon.createApiKey({
      name: "reader",
      role: "admin",
      scopes: { collections: { posts: ["read"] }, globals: { settings: ["read"] } },
    });
    const user = (await xenon.getUser(new Headers({ authorization: `Bearer ${key}` })))!;
    await xenon.create({ collection: "posts", data: { title: "P" } });
    expect((await xenon.find({ collection: "posts", ...as(user) })).totalDocs).toBe(1);
    await expectError(xenon.create({ collection: "posts", data: { title: "Q" }, ...as(user) }), "FORBIDDEN");
    await expectError(xenon.find({ collection: "authors", ...as(user) }), "FORBIDDEN");
    await xenon.getGlobal({ slug: "settings", ...as(user) });
    await expectError(xenon.updateGlobal({ slug: "settings", data: { siteName: "x" }, ...as(user) }), "FORBIDDEN");
  });

  test("static auth.apiKeys keep working and accept scopes", async () => {
    const config = defineConfig({
      collections: [posts, authors, notes],
      db: memoryAdapter(),
      auth: { secret: SECRET, apiKeys: [{ key: "static-key-0123456789", role: "editor", name: "ci", scopes: { collections: { posts: ["read"] } } }] },
    });
    const user = await resolveUser(config, null, new Headers({ authorization: "Bearer static-key-0123456789" }), { db: config.db });
    expect(user?.apiKey).toEqual({ id: "static:ci", name: "ci", scopes: { collections: { posts: ["read"] } } });
  });
});
