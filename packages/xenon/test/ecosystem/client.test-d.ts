import {
  createXenonClient,
  defineCollection,
  defineConfig,
  defineGlobal,
  media,
  relation,
  text,
} from "../../src";

type Expect<T extends true> = T;
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

const mediaCol = defineCollection({
  slug: "media",
  upload: true,
  fields: { alt: text({ required: true }) },
});

const authorsCol = defineCollection({
  slug: "authors",
  fields: { name: text({ required: true }) },
});

const postsCol = defineCollection({
  slug: "posts",
  fields: {
    title: text({ required: true }),
    excerpt: text(),
    author: relation({ relationTo: "authors" }),
    cover: media({ relationTo: "media" }),
  },
});

const settings = defineGlobal({
  slug: "site-settings",
  fields: {
    siteName: text({ required: true }),
    logo: media({ relationTo: "media" }),
  },
});

const config = defineConfig({
  collections: [mediaCol, authorsCol, postsCol],
  globals: [settings],
});

const client = createXenonClient<typeof config>({ baseURL: "https://example.com/api/xenon" });

async function typeChecks() {
  const list = await client.find({
    collection: "posts",
    select: { title: true },
  });
  type Row = (typeof list.docs)[number];
  type _1 = Expect<Equal<Row["id"], string>>;
  type _2 = Expect<Equal<Row["title"], string>>;
  // @ts-expect-error excerpt was not selected
  list.docs[0]?.excerpt;

  const populated = await client.findById({
    collection: "posts",
    id: "1",
    populate: { author: true, cover: true },
  });
  if (populated) {
    const _authorName: string | undefined = populated.author?.name;
    const _coverAlt: string | undefined = populated.cover?.alt;
    const _coverFocal: number | null | undefined = populated.cover?.focalX;
    void _authorName;
    void _coverAlt;
    void _coverFocal;
  }

  const g = await client.getGlobal({
    slug: "site-settings",
    populate: { logo: true },
  });
  if (g) {
    const _siteName: string = g.siteName;
    const _logoAlt: string | undefined = g.logo?.alt;
    void _siteName;
    void _logoAlt;
  }

  // @ts-expect-error unknown collection slug
  await client.find({ collection: "nope" });

  // @ts-expect-error unknown global slug
  await client.getGlobal({ slug: "nope" });

  // @ts-expect-error required title missing on non-draft create
  await client.create({ collection: "posts", data: {} });

  // Draft create allows partial data
  await client.create({ collection: "posts", draft: true, data: {} });
}

void typeChecks;
