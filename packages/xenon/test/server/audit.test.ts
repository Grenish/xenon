import { describe, expect, test } from "bun:test";
import { memoryAdapter } from "../../src/adapters/memory";
import { pgliteAdapter } from "../../src/adapters/postgres/pglite";
import type { DatabaseAdapter } from "../../src/adapters/types";
import { defineCollection, defineConfig, defineGlobal, text } from "../../src";
import { CALL_SOURCE } from "../../src/server/events";
import { createXenon } from "../../src/server/xenon";

const adapters: { label: string; create: () => DatabaseAdapter }[] = [
  { label: "memory", create: () => memoryAdapter() },
  { label: "pglite", create: () => pgliteAdapter() },
];

for (const { label, create: createDb } of adapters) {
  describe(`audit log (${label})`, () => {
    test("records editorial lifecycle, changedFields, actor roles & API keys, skips autosaves, filters, and prunes", async () => {
      const db = createDb();
      const posts = defineCollection({
        slug: "posts",
        slugFrom: "title",
        drafts: true,
        trash: true,
        admin: { useAsTitle: "title" },
        fields: {
          title: text({ required: true }),
          subtitle: text(),
        },
      });
      const site = defineGlobal({
        slug: "site",
        fields: { name: text({ required: true }) },
      });

      const xenon = createXenon(
        defineConfig({
          collections: [posts],
          globals: [site],
          db,
          // Audit log is enabled by default!
        }),
      );

      try {
        await xenon.init();
        const admin = { id: "u-admin", email: "admin@example.com", name: "Ada", role: "admin" as const };
        const apiKeyActor = { id: "apikey:ci-bot", email: "", name: "ci-bot", role: "editor" as const };

        // 1. Create draft
        const doc = await xenon.create({
          collection: "posts",
          data: { title: "First Post", subtitle: "v1" },
          draft: true,
          user: admin,
          ...({ [CALL_SOURCE]: "admin" } as object),
        });

        // 2. Autosave must NOT create an audit row
        await xenon.update({
          collection: "posts",
          id: doc.id,
          data: { subtitle: "typing..." },
          draft: true,
          autosave: true,
          user: admin,
        });

        // 3. Draft update tracks changedFields and API-key source
        await xenon.update({
          collection: "posts",
          id: doc.id,
          data: { subtitle: "v2" },
          draft: true,
          user: apiKeyActor,
        });

        // 4. Publish
        await xenon.update({ collection: "posts", id: doc.id, data: {}, draft: false, user: admin });
        // 5. Unpublish
        await xenon.unpublish({ collection: "posts", id: doc.id, user: admin });
        // 6. Soft delete (trash)
        await xenon.delete({ collection: "posts", id: doc.id, user: admin });
        // 7. Restore from trash
        await xenon.restore({ collection: "posts", id: doc.id, user: admin });
        // 8. Purge permanently
        await xenon.purge({ collection: "posts", id: doc.id, user: admin });
        // 9. Global publish
        await xenon.updateGlobal({ slug: "site", data: { name: "Xenon" }, draft: false, user: admin });

        const all = await xenon.findAuditLogs({ limit: 50 });
        expect(all.totalDocs).toBe(8);
        expect(all.docs.map((d) => d.action)).toEqual([
          "publish", // global
          "purge",
          "restore",
          "delete",
          "unpublish",
          "publish",
          "update",
          "create",
        ]);

        // Verify changedFields & API key actor recorded verbatim with source: "api"
        const updateEntry = all.docs.find((d) => d.action === "update")!;
        expect(updateEntry.actor).toEqual({ id: "apikey:ci-bot", email: "", name: "ci-bot", role: "editor" });
        expect(updateEntry.source).toBe("api");
        expect(updateEntry.meta?.changedFields).toEqual(["subtitle"]);

        const createEntry = all.docs.find((d) => d.action === "create")!;
        expect(createEntry.source).toBe("admin");
        expect(createEntry.documentTitle).toBe("First Post");

        // Filtering by actorId, action, collection
        const byActor = await xenon.findAuditLogs({ actorId: "apikey:ci-bot" });
        expect(byActor.totalDocs).toBe(1);
        const byCollection = await xenon.findAuditLogs({ collection: "_xenon_globals" });
        expect(byCollection.totalDocs).toBe(1);
        const byAction = await xenon.findAuditLogs({ action: "purge" });
        expect(byAction.totalDocs).toBe(1);

        // Access enforcement when overrideAccess: false
        await expect(xenon.findAuditLogs({ overrideAccess: false, user: null })).rejects.toThrow(/Authentication/i);
        await expect(
          xenon.findAuditLogs({ overrideAccess: false, user: { id: "u-ed", email: "e@x.com", name: "Ed", role: "editor" } }),
        ).rejects.toThrow(/Only admins/i);
        const asAdmin = await xenon.findAuditLogs({ overrideAccess: false, user: admin, limit: 2, page: 1 });
        expect(asAdmin.docs).toHaveLength(2);
        expect(asAdmin.hasNextPage).toBe(true);

        // Retention pruning: default 90 days keeps recent entries, prunes entries older than 90 days
        expect(await xenon.pruneAuditLogs({ now: new Date() })).toBe(0);
        const future91Days = new Date(Date.now() + 91 * 86_400_000);
        expect(await xenon.pruneAuditLogs({ now: future91Days })).toBe(8);
        expect((await xenon.findAuditLogs()).totalDocs).toBe(0);
      } finally {
        await db.close?.();
      }
    });

    test("auditLog: false and excludeCollections suppress audit rows", async () => {
      const db1 = createDb();
      const db2 = createDb();
      const posts = defineCollection({ slug: "posts", fields: { title: text({ required: true }) } });
      const logs = defineCollection({ slug: "logs", fields: { msg: text({ required: true }) } });

      const xDisabled = createXenon(defineConfig({ collections: [posts], db: db1, auditLog: false }));
      const xExcluded = createXenon(
        defineConfig({ collections: [posts, logs], db: db2, auditLog: { excludeCollections: ["logs"] } }),
      );
      try {
        await xDisabled.create({ collection: "posts", data: { title: "No Audit" } });
        expect((await xDisabled.findAuditLogs()).totalDocs).toBe(0);

        await xExcluded.create({ collection: "logs", data: { msg: "Skip me" } });
        await xExcluded.create({ collection: "posts", data: { title: "Keep me" } });
        const entries = await xExcluded.findAuditLogs();
        expect(entries.totalDocs).toBe(1);
        expect(entries.docs[0]?.collection).toBe("posts");
      } finally {
        await db1.close?.();
        await db2.close?.();
      }
    });
  });
}
