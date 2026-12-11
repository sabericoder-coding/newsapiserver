import { Router, type IRouter } from "express";
import {
  ListCountriesResponse,
  ListCountryNewsQueryParams,
  ListCountryNewsResponse,
} from "@workspace/api-zod";

import { getCountryDirectory } from "../lib/country-directory";
import { getCountryCodeByName } from "../config/source-config";
import {
  getCountryNewsCache,
  saveCountryNewsCache,
} from "../lib/news-cache";
import { getCountryNews } from "../lib/news-provider";

const router: IRouter = Router();

router.get("/countries", async (req, res): Promise<void> => {
  try {
    const countries = await getCountryDirectory();

    res.json(ListCountriesResponse.parse(countries));
  } catch (error) {
    req.log.error(
      { err: error },
      "Failed to load country directory",
    );

    res.status(502).json({
      error: "Country directory is unavailable.",
    });
  }
});

router.get("/news", async (req, res): Promise<void> => {
  const parsed = ListCountryNewsQueryParams.safeParse({
    country: req.query.country,
  });

  if (!parsed.success) {
    res.status(400).json({
      error: "A country name is required.",
    });
    return;
  }

  const countryName = parsed.data.country;

  try {
    const countryCode = await getCountryCodeByName(countryName);

    if (!countryCode) {
      res.status(400).json({
        error: `Unknown country: ${countryName}.`,
      });
      return;
    }

    // Return PostgreSQL cache immediately, regardless of its age.
    req.log.info({ country: countryName, countryCode }, "[news-route] Checking PostgreSQL cache.");
    const cached = await getCountryNewsCache(countryCode);

    if (cached?.articles.length) {
      req.log.info({ country: countryName, countryCode, articleCount: cached.articles.length, fetchedAt: cached.fetchedAt }, "[news-route] CACHE HIT: Returning saved PostgreSQL articles without running GapGPT.");
      const validatedItems = ListCountryNewsResponse.parse(
        cached.articles,
      );

      res.json(validatedItems);
      return;
    }

    req.log.warn({ country: countryName, countryCode }, "[news-route] CACHE MISS: Starting live news fetch.");

    // First-time cache miss: fetch news and save it for future requests.
    const items = await getCountryNews(countryName);
    req.log.info({ country: countryName, articleCount: items.length }, "[news-route] Live news fetch completed.");

    if (!items.length) {
      res.status(502).json({
        error: `No fresh headlines found for ${countryName}.`,
      });
      return;
    }

    await saveCountryNewsCache(countryCode, countryName, items);
    req.log.info({ country: countryName, countryCode, articleCount: items.length }, "[news-route] DATABASE SAVE SUCCESS: Live articles saved to PostgreSQL.");

    const validatedItems = ListCountryNewsResponse.parse(items);

    res.json(validatedItems);
  } catch (error) {
    req.log.error(
      {
        err: error,
        country: countryName,
      },
      "Failed to load country news",
    );

    res.status(502).json({
      error: "Headlines are unavailable right now.",
    });
  }
});

export default router;