import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * BUG-next-1: server-rendered admin forms (Next.js `AdminPage`) can be submitted before React hydrates. Without
 * `method="post"` the browser falls back to GET and puts fields — passwords included — into the URL.
 */
test('every admin <form> declares method="post"', () => {
  const root = join(import.meta.dir, "../../src/ui");
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (path.endsWith(".tsx")) {
        for (const match of readFileSync(path, "utf8").matchAll(/<form\b[^>]*>/gs)) {
          if (!/\bmethod="post"/.test(match[0])) offenders.push(`${path}: ${match[0].slice(0, 60)}`);
        }
      }
    }
  };
  walk(root);
  expect(offenders).toEqual([]);
});
