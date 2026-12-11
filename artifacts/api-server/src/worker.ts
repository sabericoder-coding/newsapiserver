
import { getCountryDirectory } from "./lib/country-directory";
import {
  claimDueCountries,
  completeCountryRefresh,
  failCountryRefresh,
  registerCountries,
} from "./lib/news-cache-scheduler";
import { refreshCountryNews } from "./lib/news-provider";

const CLAIM_BATCH_SIZE = 5;
const REFRESH_CONCURRENCY = 5;

async function refreshOneCountry(country: Awaited<ReturnType<typeof claimDueCountries>>[number]): Promise<void> {
  console.log(`[worker] REFRESH START: ${country.countryName} (${country.countryCode}).`);
  try {
    const articles = await refreshCountryNews(country.countryName);
    console.log(`[worker] PROVIDER COMPLETE: ${country.countryName} returned ${articles.length} article(s).`);

    if (articles.length === 0) {
      throw new Error("The news provider returned no articles.");
    }

    const saved = await completeCountryRefresh(
      country.countryCode,
      country.lockToken,
      articles,
    );

    if (!saved) {
      console.warn(
        `[worker] Lock was no longer owned for ${country.countryCode}; results were not saved.`,
      );
      return;
    }

    console.log(
      `[worker] DATABASE SAVE SUCCESS: ${country.countryName} (${country.countryCode}), ${articles.length} article(s).`,
    );
  } catch (error) {
    console.error(
      `[worker] Refresh failed for ${country.countryName} (${country.countryCode}):`,
      error,
    );

    try {
      const released = await failCountryRefresh(
        country.countryCode,
        country.lockToken,
        error,
      );

      if (!released) {
        console.warn(
          `[worker] Could not release or update the lock for ${country.countryCode}; it may have expired or been claimed again.`,
        );
      }
    } catch (failureError) {
      console.error(
        `[worker] Failed to record refresh failure for ${country.countryCode}:`,
        failureError,
      );
    }
  }
}

async function processBatch(
  countries: Awaited<ReturnType<typeof claimDueCountries>>,
): Promise<void> {
  for (
    let index = 0;
    index < countries.length;
    index += REFRESH_CONCURRENCY
  ) {
    const group = countries.slice(index, index + REFRESH_CONCURRENCY);
    await Promise.all(group.map(refreshOneCountry));
  }
}


const MAX_COUNTRIES_PER_RUN = 10;

async function runWorker(): Promise<void> {
  const directory = await getCountryDirectory();

  await registerCountries(
    directory.map((country) => ({
      code: country.code,
      name: country.name,
    })),
  );

  console.log(
    `[worker] Registered/verified ${directory.length} countries.`,
  );

  let totalClaimed = 0;

  while (totalClaimed < MAX_COUNTRIES_PER_RUN) {
    const remaining = MAX_COUNTRIES_PER_RUN - totalClaimed;
    const claimed = await claimDueCountries(
      Math.min(CLAIM_BATCH_SIZE, remaining),
    );

    if (claimed.length === 0) {
      break;
    }

    totalClaimed += claimed.length;

    console.log(
      `[worker] Claimed ${claimed.length} countries; ${totalClaimed} claimed in this run.`,
    );

    await processBatch(claimed);
  }

  console.log(
    `[worker] Run complete. Total countries claimed: ${totalClaimed}.`,
  );
}



export default async ({ req, res, log, error }: any) => {
  log("[worker] Appwrite worker execution started.");

  try {
    await runWorker();

    log("[worker] Appwrite worker execution completed.");

    return res.json({
      success: true,
      message: "Country news worker completed successfully.",
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : String(err);

    error(`[worker] Execution failed: ${message}`);

    return res.json(
      {
        success: false,
        error: message,
      },
      500,
    );
  }
};