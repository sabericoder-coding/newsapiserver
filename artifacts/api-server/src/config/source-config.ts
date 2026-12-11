import countriesConfigJson from "./news-sources/countries.json";
import { getPublisherConfiguration, savePublisherConfiguration } from "../lib/appwrite-storage";

export type CountryNewsSource = {
  countryCode: string;
  name: string;
  website: string;
  enabled: boolean;
};

export type PublisherConfiguration = Record<
  string,
  CountryNewsSource[]
>;

function isRecord(
  value: unknown,
): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value)
  );
}

function validateWebsite(value: unknown, sourceName: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`Invalid website for publisher ${sourceName}.`);
  }

  let url: URL;

  try {
    url = new URL(value.trim());
  } catch {
    throw new Error(`Invalid website URL for publisher ${sourceName}.`);
  }

  if (
    url.protocol !== "https:" ||
    !url.hostname ||
    url.username ||
    url.password
  ) {
    throw new Error(
      `Publisher ${sourceName} must have a valid HTTPS website.`,
    );
  }

  return url.toString();
}

export function validatePublisherConfiguration(
  value: unknown,
): PublisherConfiguration {
  if (!isRecord(value)) {
    throw new Error("Invalid publisher configuration.");
  }

  const result: PublisherConfiguration = {};

  for (const [countryCode, entries] of Object.entries(value)) {
    if (!/^[A-Z]{2}$/.test(countryCode)) {
      throw new Error(`Invalid country code: ${countryCode}.`);
    }

    if (!Array.isArray(entries)) {
      throw new Error(`Invalid publishers for ${countryCode}.`);
    }

    result[countryCode] = entries.map((entry) => {
      if (!isRecord(entry)) {
        throw new Error(`Invalid publisher in ${countryCode}.`);
      }

      if (entry.countryCode !== countryCode) {
        throw new Error(
          `Publisher country code mismatch in ${countryCode}.`,
        );
      }

      if (typeof entry.name !== "string" || !entry.name.trim()) {
        throw new Error(`Publisher name is required in ${countryCode}.`);
      }

      if (typeof entry.enabled !== "boolean") {
        throw new Error(
          `Publisher enabled status must be boolean in ${countryCode}.`,
        );
      }

      return {
        countryCode,
        name: entry.name.trim(),
        website: validateWebsite(entry.website, entry.name),
        enabled: entry.enabled,
      };
    });
  }

  return result;
}

const defaultPublisherConfiguration =
  validatePublisherConfiguration(countriesConfigJson);

const PUBLISHER_CONFIGURATION_CACHE_TTL_MS = 60 * 1000;
let publisherConfigurationCache: PublisherConfiguration | null = null;
let publisherConfigurationCacheExpiresAt = 0;
let publisherConfigurationLoad: Promise<PublisherConfiguration> | null = null;

async function loadPublisherConfiguration(): Promise<PublisherConfiguration> {
  if (publisherConfigurationCache && Date.now() < publisherConfigurationCacheExpiresAt) {
    return publisherConfigurationCache;
  }

  if (publisherConfigurationLoad) {
    return publisherConfigurationLoad;
  }

  const load = (async (): Promise<PublisherConfiguration> => {
    try {
      const saved = await getPublisherConfiguration();
      const configuration = saved ?? getDefaultPublisherConfiguration();

      if (!saved) {
        try {
          await savePublisherConfiguration(configuration);
          console.log("[news] Initial publisher configuration saved to Appwrite Storage.");
        } catch (error) {
          console.warn("[news] Could not save initial publisher configuration to Appwrite Storage:", error instanceof Error ? error.message : error);
        }
      }

      publisherConfigurationCache = configuration;
      publisherConfigurationCacheExpiresAt = Date.now() + PUBLISHER_CONFIGURATION_CACHE_TTL_MS;
      return configuration;
    } catch (error) {
      console.warn("[news] Could not load publisher configuration from Appwrite Storage; using countries.json:", error instanceof Error ? error.message : error);
      const configuration = getDefaultPublisherConfiguration();
      publisherConfigurationCache = configuration;
      publisherConfigurationCacheExpiresAt = Date.now() + PUBLISHER_CONFIGURATION_CACHE_TTL_MS;
      return configuration;
    } finally {
      publisherConfigurationLoad = null;
    }
  })();

  publisherConfigurationLoad = load;
  return load;
}

export function getDefaultPublisherConfiguration(): PublisherConfiguration {
  return Object.fromEntries(
    Object.entries(defaultPublisherConfiguration).map(
      ([countryCode, sources]) => [
        countryCode,
        sources.map((source) => ({ ...source })),
      ],
    ),
  );
}

export async function getCountryNewsSources(
  countryCode: string,
): Promise<CountryNewsSource[]> {
  const configuration = await loadPublisherConfiguration();
  const normalizedCode = countryCode.trim().toUpperCase();

  return (configuration[normalizedCode] ?? [])
    .filter((source) => source.enabled)
    .map((source) => ({ ...source }));
}

export function getConfiguredCountryCodes(): string[] {
  return Object.keys(defaultPublisherConfiguration);
}
