import type { CollectionBySlug, CollectionSlug, InferFieldValue } from "./types";

/** Runtime values at a localized field boundary. A missing translation can be null or absent. */
export type LocaleMap<T> = Partial<Record<string, T | null>>;

type NestedValue<Cfg, F, V, L> =
  F extends { type: "group"; fields: infer Fields } ? LocalizedShape<Cfg, Fields, V, L> :
  F extends { type: "array"; fields: infer Fields } ? V extends readonly (infer R)[] ? LocalizedShape<Cfg, Fields, R, L>[] : V :
  F extends { type: "blocks"; blocks: readonly (infer B)[] } ? V extends readonly (infer R)[] ? LocalizedBlock<Cfg, B, R, L>[] : V :
  F extends { type: "relation" | "media"; relationTo: infer S extends CollectionSlug<Cfg> } ?
    CollectionBySlug<Cfg, S> extends { fields: infer Fields } ?
      V extends readonly (infer R)[] ? LocalizedShape<Cfg, Fields, R, L>[] : LocalizedShape<Cfg, Fields, V, L> : V :
  V;

type LocalizedBlock<Cfg, B, R, L> = R extends { blockType: infer S }
  ? Extract<B, { slug: S }> extends { fields: infer Fields } ? LocalizedShape<Cfg, Fields, R, L> : R : R;

/** Keep selected keys and write-time row shapes, with stored IDs at relation boundaries. */
type StoredBlock<B, R> = R extends { blockType: infer S }
  ? Extract<B, { slug: S }> extends { fields: infer Fs } ? StoredShape<Fs, R> : R : R;

type StoredValue<F, V> =
  F extends { type: "relation" | "media" } ? InferFieldValue<F> :
  F extends { type: "group"; fields: infer Fs } ? StoredShape<Fs, V> :
  F extends { type: "array"; fields: infer Fs } ? V extends readonly (infer R)[] ? StoredShape<Fs, R>[] : V :
  F extends { type: "blocks"; blocks: readonly (infer B)[] } ? V extends readonly (infer R)[] ? StoredBlock<B, R>[] : V :
  V;
type StoredShape<Fs, V> = V extends object ? { [K in keyof V]: K extends keyof Fs ? StoredValue<Fs[K], V[K]> : V[K] } : V;

type LocalizedShape<Cfg, Fields, V, L> = V extends object ? {
  [K in keyof V]: K extends keyof Fields ? Fields[K] extends { localized: true }
    ? L extends "all" ? LocaleMap<StoredValue<Fields[K], NonNullable<V[K]>>> : NestedValue<Cfg, Fields[K], V[K], L> | null
    : NestedValue<Cfg, Fields[K], V[K], L> : V[K]
} : V;

export type LocaleResult<Cfg, Container, V, L> = L extends undefined ? V :
  Container extends { fields: infer Fields } ? string extends keyof Fields ? V :
    string extends L ? LocalizedShape<Cfg, Fields, V, "all"> | LocalizedShape<Cfg, Fields, V, string> :
    LocalizedShape<Cfg, Fields, V, L> : V;
