import {
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

type CachedNewsArticle = {
  id: string;
  title: string;
  publisher: string;
  link: string;
  publishedAt: string;
  imageUrl?: string | null;
};

export const countryNewsCacheTable = pgTable(
  "country_news_cache",
  {
    countryCode: varchar("country_code", { length: 2 }).primaryKey(),
    countryName: varchar("country_name", { length: 100 }).notNull(),

    articles: jsonb("articles")
      .$type<CachedNewsArticle[]>()
      .notNull()
      .default([]),

    fetchedAt: timestamp("fetched_at", { withTimezone: true }),
    nextRefreshAt: timestamp("next_refresh_at", { withTimezone: true })
      .notNull()
      .defaultNow(),

    lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true }),
    refreshLockedUntil: timestamp("refresh_locked_until", {
      withTimezone: true,
    }),

    refreshLockToken: uuid("refresh_lock_token"),  

    lastError: text("last_error"),

    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),

    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("country_news_cache_next_refresh_idx").on(table.nextRefreshAt),
    index("country_news_cache_locked_until_idx").on(table.refreshLockedUntil),
  ],
);

export type CountryNewsCache = typeof countryNewsCacheTable.$inferSelect;
export type InsertCountryNewsCache = typeof countryNewsCacheTable.$inferInsert;
