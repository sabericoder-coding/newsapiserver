import {
  index,
  integer,
  jsonb,
  pgTable,
  timestamp,
  varchar,
} from "drizzle-orm/pg-core";

export type SourceProfileStatus =
  | "not_configured"
  | "validated"
  | "needs_revalidation";

export type SourceExtractionRules = {
  articleList: {
    linkSelectors: string[];
    paginationSelectors: string[];
    excludeUrlContains: string[];
    maxPages: number;
  };
  article: {
    title: { css: string[]; meta: string[]; jsonLd: string[] };
    publishedAt: { css: string[]; meta: string[]; jsonLd: string[] };
    image: { css: string[]; meta: string[]; jsonLd: string[] };
    author: { css: string[]; meta: string[]; jsonLd: string[] };
    content: { css: string[]; meta: string[]; jsonLd: string[] };
  };
};

export const newsSourceProfilesTable = pgTable(
  "news_source_profiles",
  {
    sourceId: varchar("source_id", { length: 150 }).primaryKey(),
    countryCode: varchar("country_code", { length: 2 }).notNull(),
    status: varchar("status", { length: 30 })
      .$type<SourceProfileStatus>()
      .notNull()
      .default("not_configured"),
    version: integer("version").notNull().default(1),
    generatedBy: varchar("generated_by", { length: 150 }),
    generatedAt: timestamp("generated_at", { withTimezone: true }),
    validatedAt: timestamp("validated_at", { withTimezone: true }),
    rules: jsonb("rules").$type<SourceExtractionRules>(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("news_source_profiles_country_idx").on(table.countryCode),
    index("news_source_profiles_status_idx").on(table.status),
  ],
);

export type NewsSourceProfile =
  typeof newsSourceProfilesTable.$inferSelect;
export type InsertNewsSourceProfile =
  typeof newsSourceProfilesTable.$inferInsert;
