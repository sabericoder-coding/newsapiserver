import { sql } from "drizzle-orm";
import {
  db,
  countryNewsCacheTable,
} from "@workspace/db";

export type CountryToRegister = {
  code: string;
  name: string;
};

export type ClaimedCountry = {
  countryCode: string;
  countryName: string;
  lockToken: string;
};

export type RefreshedArticle = {
  id: string;
  title: string;
  publisher: string;
  link: string;
  publishedAt: string;
  imageUrl?: string | null;
};

const DEFAULT_REFRESH_INTERVAL_MINUTES = 20;
const DEFAULT_RETRY_INTERVAL_MINUTES = 5;
const DEFAULT_LOCK_LEASE_SECONDS = 600;

export async function registerCountries(
  countries: CountryToRegister[],
): Promise<void> {
  if (countries.length === 0) {
    return;
  }

  const values = countries.map((country) => {
    const code = country.code.trim().toUpperCase();
    const name = country.name.trim();

    if (!/^[A-Z]{2}$/.test(code)) {
      throw new Error(`Invalid country code: ${country.code}`);
    }

    if (!name || name.length > 100) {
      throw new Error(`Invalid country name for ${code}.`);
    }

    return {
      countryCode: code,
      countryName: name,
      articles: [],
      nextRefreshAt: new Date(),
    };
  });

  await db
    .insert(countryNewsCacheTable)
    .values(values)
    .onConflictDoNothing({
      target: countryNewsCacheTable.countryCode,
    });
}

export async function claimDueCountries(
  limit = 10,
): Promise<ClaimedCountry[]> {
  const safeLimit = Math.max(1, Math.min(50, Math.floor(limit)));

  const result = await db.execute(sql`
    WITH due_countries AS (
      SELECT country_code
      FROM country_news_cache
      WHERE next_refresh_at <= NOW()
        AND (
          refresh_locked_until IS NULL
          OR refresh_locked_until <= NOW()
        )
      ORDER BY next_refresh_at ASC
      LIMIT ${safeLimit}
      FOR UPDATE SKIP LOCKED
    )
    UPDATE country_news_cache AS cache
    SET
      refresh_lock_token = gen_random_uuid(),
      refresh_locked_until =
        NOW() + (${DEFAULT_LOCK_LEASE_SECONDS} * INTERVAL '1 second'),
      last_attempt_at = NOW(),
      updated_at = NOW()
    FROM due_countries
    WHERE cache.country_code = due_countries.country_code
    RETURNING
      cache.country_code AS "countryCode",
      cache.country_name AS "countryName",
      cache.refresh_lock_token AS "lockToken"
  `);

  return result.rows as unknown as ClaimedCountry[];
}

export async function completeCountryRefresh(
  countryCode: string,
  lockToken: string,
  articles: RefreshedArticle[],
): Promise<boolean> {
  if (articles.length === 0) {
    throw new Error("Cannot complete a refresh with empty articles.");
  }

  const result = await db.execute(sql`
    UPDATE country_news_cache
    SET
      articles = ${JSON.stringify(articles)}::jsonb,
      fetched_at = NOW(),
      next_refresh_at =
        NOW() + (${DEFAULT_REFRESH_INTERVAL_MINUTES} * INTERVAL '1 minute'),
      last_error = NULL,
      refresh_locked_until = NULL,
      refresh_lock_token = NULL,
      updated_at = NOW()
    WHERE country_code = ${countryCode}
      AND refresh_lock_token = ${lockToken}::uuid
  `);

  return result.rowCount === 1;
}

export async function failCountryRefresh(
  countryCode: string,
  lockToken: string,
  error: unknown,
): Promise<boolean> {
  const errorMessage =
    error instanceof Error ? error.message : String(error);

  const result = await db.execute(sql`
    UPDATE country_news_cache
    SET
      next_refresh_at =
        NOW() + (${DEFAULT_RETRY_INTERVAL_MINUTES} * INTERVAL '1 minute'),
      last_error = ${errorMessage.slice(0, 4000)},
      refresh_locked_until = NULL,
      refresh_lock_token = NULL,
      updated_at = NOW()
    WHERE country_code = ${countryCode}
      AND refresh_lock_token = ${lockToken}::uuid
  `);

  return result.rowCount === 1;
}
