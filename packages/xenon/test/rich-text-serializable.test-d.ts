/**
 * BUG-tanstack-start-2: rich-text documents must pass mapped serializability checks such as TanStack Start's
 * `createServerFn` return validation (which rejects `unknown`).
 */
import type { RichTextAttrs, RichTextDocument } from "../src/index";

type Serializable<T> = T extends string | number | boolean | null | undefined
  ? T
  : T extends readonly (infer U)[]
    ? Serializable<U>[]
    : T extends (...args: never[]) => unknown
      ? never
      : T extends object
        ? { [K in keyof T]: Serializable<T[K]> }
        : never;

declare const doc: RichTextDocument;
export const ok: Serializable<RichTextDocument> = doc;

// Attributes stay JSON: functions or class instances are rejected.
// @ts-expect-error functions are not JSON
export const badAttrs: RichTextAttrs = { onClick: () => {} };
