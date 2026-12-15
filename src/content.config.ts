/**
 * Content collections: the data/ directory, checked against the schemas in src/lib/schema.ts
 * (the data contract, shared with `npm run validate`).
 */
import { defineCollection } from 'astro:content';
import { dataLoader } from './lib/astro-loader.ts';
import {
  hazardSchema,
  listingSchema,
  marketplaceSchema,
  productSchema,
  correctionSchema,
  regulationSchema,
  responseSchema,
  reportSchema,
  sellerSchema,
  severitySchema,
  verificationLevelSchema,
  categorySchema,
} from './lib/schema.ts';

export const collections = {
  marketplaces: defineCollection({ loader: dataLoader('marketplaces'), schema: marketplaceSchema }),
  sellers: defineCollection({ loader: dataLoader('sellers'), schema: sellerSchema }),
  listings: defineCollection({ loader: dataLoader('listings'), schema: listingSchema }),
  products: defineCollection({ loader: dataLoader('products'), schema: productSchema }),
  reports: defineCollection({ loader: dataLoader('reports'), schema: reportSchema }),
  hazards: defineCollection({ loader: dataLoader('hazards'), schema: hazardSchema }),
  regulations: defineCollection({ loader: dataLoader('regulations'), schema: regulationSchema }),
  responses: defineCollection({ loader: dataLoader('responses'), schema: responseSchema }),
  corrections: defineCollection({ loader: dataLoader('corrections'), schema: correctionSchema }),
  severities: defineCollection({ loader: dataLoader('severities'), schema: severitySchema }),
  'verification-levels': defineCollection({ loader: dataLoader('verification-levels'), schema: verificationLevelSchema }),
  categories: defineCollection({ loader: dataLoader('categories'), schema: categorySchema }),
};
