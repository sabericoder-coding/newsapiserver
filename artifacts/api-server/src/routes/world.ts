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
    console.log(`[news-route] Checking PostgreSQL cache: country=${countryName}, code=${countryCode}.`);
    const cached = await getCountryNewsCache(countryCode);

    if (cached?.articles.length) {
      console.log(`[news-route] CACHE HIT: ${countryName}, ${cached.articles.length} saved article(s), fetchedAt=${cached.fetchedAt}. GapGPT was not called.`);
      const validatedItems = ListCountryNewsResponse.parse(
        cached.articles,
      );

      res.json(validatedItems);
      return;
    }

    console.warn(`[news-route] CACHE MISS: ${countryName}. No saved articles; starting live news fetch.`);

    // First-time cache miss: fetch news and save it for future requests.
    const items = await getCountryNews(countryName);
    console.log(`[news-route] Live news fetch completed: ${countryName}, ${items.length} article(s).`);

    if (!items.length) {
      res.status(502).json({
        error: `No fresh headlines found for ${countryName}.`,
      });
      return;
    }

    await saveCountryNewsCache(countryCode, countryName, items);
    console.log(`[news-route] DATABASE SAVE SUCCESS: ${countryName} (${countryCode}), ${items.length} article(s) saved to PostgreSQL.`);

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