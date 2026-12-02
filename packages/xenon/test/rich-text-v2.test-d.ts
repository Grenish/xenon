/** Rich Text v2 (#24): typed block data and a typed collection `url()`. */
import { defineBlock, defineCollection, number, richText, select, text } from "../src/index";
import type { InferRichTextBlockData } from "../src/index";
import type { RichTextBlocks } from "../src/react/index";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const assert = <T extends true>() => {};

const callout = defineBlock({
  slug: "callout",
  fields: { title: text({ required: true }), tone: select({ options: ["info", "warning"] }), count: number() },
});

type CalloutData = InferRichTextBlockData<typeof callout>;
assert<Equal<CalloutData["title"], string>>();
assert<Equal<CalloutData["tone"], "info" | "warning" | null | undefined>>();

export const posts = defineCollection({
  slug: "posts",
  fields: { title: text({ required: true }), body: richText({ blocks: [callout] }) },
  // `doc` is typed from the fields.
  url: (doc) => `/blog/${doc.slug}/${doc.title.toLowerCase()}`,
});

export const bad = defineCollection({
  slug: "bad",
  fields: { title: text() },
  // @ts-expect-error `nope` is not a field
  url: (doc) => `/x/${doc.nope}`,
});

export const renderers: RichTextBlocks = {
  callout: ({ data }) => (data as CalloutData).title,
};
