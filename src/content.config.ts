import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import { z } from 'astro/zod';

// Blog posts migrated from the old Laravel site (scripts/migrate-blogs.mjs).
// The entry id is the file name = the old slug, served at /{slug} (URLs must not change).
const blog = defineCollection({
  loader: glob({ pattern: '*.md', base: './src/content/blog' }),
  schema: ({ image }) =>
    z.object({
      title: z.string(), // H1 / visible title
      metaTitle: z.string().max(70), // <title>; ≤ 60 preferred
      description: z.string().max(170), // meta description; ≤ 160 preferred
      pubDate: z.coerce.date(),
      updatedDate: z.coerce.date().optional(), // only when materially edited
      image: image().optional(), // src/assets/blog/<slug>.webp
      imageAlt: z.string().optional(),
      legacyId: z.number().optional(), // only posts migrated from the old site
      relatedServices: z.array(z.string()).default([]), // slugs from src/data/services.json
    }),
});

export const collections = { blog };
