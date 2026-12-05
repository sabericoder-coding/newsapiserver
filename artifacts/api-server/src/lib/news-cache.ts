import { db, countryNewsCacheTable } from "@workspace/db";
import { eq } from "drizzle-orm";

export type CachedNewsArticle = {
  id: string;
  title: string;
  publisher: string;
  link: string;
  publishedAt: string;
  imageUrl?: string | null;
};

const DEFAULT_REFRESH_INTERVAL_MS = 20 * 60 * 1000;

export async function getCountryNewsCache(countryCode: string) {
  const normalizedCode = countryCode.trim().toUpperCase();

  if (!/^[A-Z]{2}$/.test(normalizedCode)) {
    throw new Error(`Invalid country code: ${countryCode}`);
  }

  const rows = await db
    .select()
    .from(countryNewsCacheTable)
    .where(eq(countryNewsCacheTable.countryCode, normalizedCode))
    .limit(1);

  return rows[0] ?? null;
}

export async function saveCountryNewsCache(
  countryCode: string,
  countryName: string,
  articles: CachedNewsArticle[],
) {
  const normalizedCode = countryCode.trim().toUpperCase();
  const normalizedName = countryName.trim();

  if (!/^[A-Z]{2}$/.test(normalizedCode)) {
    throw new Error(`Invalid country code: ${countryCode}`);
  }

  if (!normalizedName) {
    throw new Error("Country name cannot be empty.");
  }

  if (normalizedName.length > 100) {
    throw new Error("Country name cannot exceed 100 characters.");
  }

  if (articles.length === 0) {
    throw new Error("Cannot save an empty news cache.");
  }

  const now = new Date();
  const nextRefreshAt = new Date(
    now.getTime() + DEFAULT_REFRESH_INTERVAL_MS,
  );

  const rows = await db
    .insert(countryNewsCacheTable)
    .values({
      countryCode: normalizedCode,
      countryName: normalizedName,
      articles,
      fetchedAt: now,
      nextRefreshAt,
      lastAttemptAt: now,
      lastError: null,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: countryNewsCacheTable.countryCode,
      set: {
        countryName: normalizedName,
        articles,
        fetchedAt: now,
        nextRefreshAt,
        lastAttemptAt: now,
        lastError: null,
        updatedAt: now,
      },
    })
    .returning();

  return rows[0];
}
