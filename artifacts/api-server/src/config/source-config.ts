import countriesConfigJson from "./news-sources/countries.json";
import defaultConfigJson from "./news-sources/default.json";

export type ExtractionConfig = {
  method: "auto";
  allowRssDiscovery: boolean;
  allowSitemapDiscovery: boolean;
  allowHtmlDiscovery: boolean;
  allowJsonLd: boolean;
  allowLlmFallback: boolean;
};

export type FieldExtractionRules = {
  css: string[];
  meta: string[];
  jsonLd: string[];
};

export type SourceExtractionRules = {
  articleList: {
    linkSelectors: string[];
    paginationSelectors: string[];
    excludeUrlContains: string[];
    maxPages: number;
  };
  article: {
    title: FieldExtractionRules;
    publishedAt: FieldExtractionRules;
    image: FieldExtractionRules;
    author: FieldExtractionRules;
    content: FieldExtractionRules;
  };
};

export type SourceProfileStatus =
  | "not_configured"
  | "validated"
  | "needs_revalidation";

export type SourceProfile = {
  status: SourceProfileStatus;
  version: 1;
  generatedBy: string | null;
  generatedAt: string | null;
  validatedAt: string | null;
  rules: SourceExtractionRules | null;
};

export type CountryNewsSource = {
  id: string;
  name: string;
  website: string;
  enabled: boolean;
  priority: number;
  extraction: ExtractionConfig;
  profile: SourceProfile;
};

export type DefaultNewsSource = {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
};

type CountrySourceConfig = {
  countryCode: string;
  countryName: string;
  sources: CountryNewsSource[];
};

type DefaultSourceConfig = {
  sources: DefaultNewsSource[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(
      `Invalid news source configuration: ${field} must be a non-empty string.`,
    );
  }

  return value.trim();
}

function requireBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    throw new Error(
      `Invalid news source configuration: ${field} must be a boolean.`,
    );
  }

  return value;
}

function requireStringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value)) {
    throw new Error(
      `Invalid news source configuration: ${field} must be an array.`,
    );
  }

  return value.map((entry, index) =>
    requireString(entry, `${field}[${index}]`),
  );
}

function requireSelectorArray(value: unknown, field: string): string[] {
  const selectors = requireStringArray(value, field);
  if (selectors.length > 20) throw new Error("Invalid source profile: " + field + " has too many selectors.");
  for (const [index, selector] of selectors.entries()) {
    const normalized = selector.trim().toLowerCase();
    if (!normalized || selector.length > 200 || ["*", "html", "body", ":root"].includes(normalized)) {
      throw new Error("Invalid source profile: " + field + "[" + index + "] is not acceptable.");
    }
  }
  return selectors;
}

function validateTimestamp(value: unknown, field: string): string {
  const timestamp = requireString(value, field);

  if (
    !/^\d{4}-\d{2}-\d{2}T/.test(timestamp) ||
    Number.isNaN(Date.parse(timestamp))
  ) {
    throw new Error(
      `Invalid news source configuration: ${field} must be a valid ISO timestamp.`,
    );
  }

  return timestamp;
}

function validateHttpsUrl(value: unknown, field: string): string {
  const rawUrl = requireString(value, field);

  let parsed: URL;

  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(
      `Invalid news source configuration: ${field} is not a valid URL.`,
    );
  }

  if (
    parsed.protocol !== "https:" ||
    !parsed.hostname ||
    parsed.username ||
    parsed.password
  ) {
    throw new Error(
      `Invalid news source configuration: ${field} must be a valid HTTPS URL without credentials.`,
    );
  }

  return parsed.toString();
}

function validateFieldRules(
  value: unknown,
  field: string,
): FieldExtractionRules {
  if (!isRecord(value)) {
    throw new Error(
      `Invalid news source configuration: ${field} must be an object.`,
    );
  }

  return {
    css: requireSelectorArray(value.css, field + ".css"),
    meta: requireSelectorArray(value.meta, field + ".meta"),
    jsonLd: requireSelectorArray(value.jsonLd, field + ".jsonLd"),
  };
}

function validateExtractionRules(value: unknown): SourceExtractionRules {
  if (
    !isRecord(value) ||
    !isRecord(value.articleList) ||
    !isRecord(value.article)
  ) {
    throw new Error(
      "Invalid news source configuration: profile.rules must contain articleList and article objects.",
    );
  }

  const articleList = value.articleList;
  const article = value.article;

  if (
    typeof articleList.maxPages !== "number" ||
    !Number.isInteger(articleList.maxPages) ||
    articleList.maxPages < 1 ||
    articleList.maxPages > 20
  ) {
    throw new Error(
      "Invalid news source configuration: profile.rules.articleList.maxPages must be an integer from 1 to 20.",
    );
  }

  return {
    articleList: {
      linkSelectors: requireSelectorArray(
        articleList.linkSelectors,
        "profile.rules.articleList.linkSelectors",
      ),
      paginationSelectors: requireSelectorArray(
        articleList.paginationSelectors,
        "profile.rules.articleList.paginationSelectors",
      ),
      excludeUrlContains: requireStringArray(
        articleList.excludeUrlContains,
        "profile.rules.articleList.excludeUrlContains",
      ),
      maxPages: articleList.maxPages,
    },
    article: {
      title: validateFieldRules(article.title, "profile.rules.article.title"),
      publishedAt: validateFieldRules(
        article.publishedAt,
        "profile.rules.article.publishedAt",
      ),
      image: validateFieldRules(article.image, "profile.rules.article.image"),
      author: validateFieldRules(article.author, "profile.rules.article.author"),
      content: validateFieldRules(
        article.content,
        "profile.rules.article.content",
      ),
    },
  };
}

export function validateSourceProfile(value: unknown, sourceId: string): SourceProfile {
  if (!isRecord(value)) {
    throw new Error(`Invalid profile for source ${sourceId}.`);
  }

  const status = value.status;

  if (
    status !== "not_configured" &&
    status !== "validated" &&
    status !== "needs_revalidation"
  ) {
    throw new Error(`Invalid profile status for source ${sourceId}.`);
  }

  if (value.version !== 1) {
    throw new Error(`Unsupported profile version for source ${sourceId}.`);
  }

  const generatedBy =
    value.generatedBy === null
      ? null
      : requireString(value.generatedBy, `${sourceId}.profile.generatedBy`);

  const generatedAt =
    value.generatedAt === null
      ? null
      : validateTimestamp(
          value.generatedAt,
          `${sourceId}.profile.generatedAt`,
        );

  const validatedAt =
    value.validatedAt === null
      ? null
      : validateTimestamp(
          value.validatedAt,
          `${sourceId}.profile.validatedAt`,
        );

  const rules =
    value.rules === null ? null : validateExtractionRules(value.rules);

  if (status === "not_configured") {
    if (
      generatedBy !== null ||
      generatedAt !== null ||
      validatedAt !== null ||
      rules !== null
    ) {
      throw new Error(
        `Unconfigured profile for source ${sourceId} must not contain generated rules or timestamps.`,
      );
    }
  } else {
    if (generatedBy === null || generatedAt === null || rules === null) {
      throw new Error(
        `Configured profile for source ${sourceId} must contain its generator, generation timestamp, and rules.`,
      );
    }

    if (status === "validated" && validatedAt === null) {
      throw new Error(
        `Validated profile for source ${sourceId} must contain validatedAt.`,
      );
    }

    if (
      status === "validated" &&
      (rules.articleList.linkSelectors.length === 0 ||
        rules.article.title.css.length +
          rules.article.title.meta.length +
          rules.article.title.jsonLd.length ===
          0)
    ) {
      throw new Error(
        `Validated profile for source ${sourceId} must define article link and title rules.`,
      );
    }
  }

  return {
    status,
    version: 1,
    generatedBy,
    generatedAt,
    validatedAt,
    rules,
  };
}

function validateCountryConfig(
  value: unknown,
  expectedCode: string,
): CountrySourceConfig {
  if (!isRecord(value)) {
    throw new Error(`Invalid configuration for country ${expectedCode}.`);
  }

  const countryCode = requireString(value.countryCode, "countryCode");

  if (countryCode !== expectedCode) {
    throw new Error(
      `Country configuration code mismatch: expected ${expectedCode}.`,
    );
  }

  if (!/^[A-Z]{2}$/.test(countryCode)) {
    throw new Error(`Invalid ISO country code: ${countryCode}.`);
  }

  const countryName = requireString(value.countryName, "countryName");

  if (!Array.isArray(value.sources)) {
    throw new Error(`Sources must be an array for ${countryCode}.`);
  }

  const ids = new Set<string>();

  const sources = value.sources.map((entry, index): CountryNewsSource => {
    if (!isRecord(entry) || !isRecord(entry.extraction)) {
      throw new Error(`Invalid source at index ${index} for ${countryCode}.`);
    }

    const id = requireString(entry.id, `sources[${index}].id`);

    if (ids.has(id)) {
      throw new Error(`Duplicate source ID ${id} in ${countryCode}.`);
    }

    ids.add(id);

    if (
      typeof entry.priority !== "number" ||
      !Number.isInteger(entry.priority) ||
      entry.priority < 1
    ) {
      throw new Error(`Invalid priority for source ${id}.`);
    }

    const extraction = entry.extraction;

    if (extraction.method !== "auto") {
      throw new Error(`Unsupported extraction method for source ${id}.`);
    }

    return {
      id,
      name: requireString(entry.name, `sources[${index}].name`),
      website: validateHttpsUrl(
        entry.website,
        `sources[${index}].website`,
      ),
      enabled: requireBoolean(entry.enabled, `${id}.enabled`),
      priority: entry.priority,
      extraction: {
        method: "auto",
        allowRssDiscovery: requireBoolean(
          extraction.allowRssDiscovery,
          `${id}.allowRssDiscovery`,
        ),
        allowSitemapDiscovery: requireBoolean(
          extraction.allowSitemapDiscovery,
          `${id}.allowSitemapDiscovery`,
        ),
        allowHtmlDiscovery: requireBoolean(
          extraction.allowHtmlDiscovery,
          `${id}.allowHtmlDiscovery`,
        ),
        allowJsonLd: requireBoolean(
          extraction.allowJsonLd,
          `${id}.allowJsonLd`,
        ),
        allowLlmFallback: requireBoolean(
          extraction.allowLlmFallback,
          `${id}.allowLlmFallback`,
        ),
      },
      profile: validateSourceProfile(entry.profile, id),
    };
  });

  return {
    countryCode,
    countryName,
    sources,
  };
}

function validateCountriesConfig(
  value: unknown,
): Map<string, CountrySourceConfig> {
  if (!isRecord(value)) {
    throw new Error("Invalid countries news source registry.");
  }

  const countries = new Map<string, CountrySourceConfig>();
  const globalSourceIds = new Set<string>();

  for (const [code, entry] of Object.entries(value)) {
    if (!/^[A-Z]{2}$/.test(code)) {
      throw new Error(`Invalid country registry key: ${code}.`);
    }

    const config = validateCountryConfig(entry, code);

    for (const source of config.sources) {
      if (globalSourceIds.has(source.id)) {
        throw new Error(`Duplicate source ID across countries: ${source.id}.`);
      }

      globalSourceIds.add(source.id);
    }

    countries.set(code, config);
  }

  return countries;
}

function validateDefaultConfig(value: unknown): DefaultSourceConfig {
  if (!isRecord(value) || !Array.isArray(value.sources)) {
    throw new Error("Invalid default news source configuration.");
  }

  const ids = new Set<string>();

  const sources = value.sources.map((entry, index): DefaultNewsSource => {
    if (!isRecord(entry)) {
      throw new Error(`Invalid default source at index ${index}.`);
    }

    const id = requireString(entry.id, `default.sources[${index}].id`);

    if (ids.has(id)) {
      throw new Error(`Duplicate default source ID: ${id}.`);
    }

    ids.add(id);

    return {
      id,
      name: requireString(entry.name, `default.sources[${index}].name`),
      url: validateHttpsUrl(
        entry.url,
        `default.sources[${index}].url`,
      ),
      enabled: requireBoolean(entry.enabled, `${id}.enabled`),
    };
  });

  return { sources };
}

const countryConfigs = validateCountriesConfig(countriesConfigJson);
const defaultConfig = validateDefaultConfig(defaultConfigJson);

export function getCountryNewsSources(
  countryCode: string,
): CountryNewsSource[] {
  const normalizedCode = countryCode.trim().toUpperCase();
  const config = countryConfigs.get(normalizedCode);

  if (!config) {
    return [];
  }

  return config.sources
    .filter((source) => source.enabled)
    .sort((a, b) => a.priority - b.priority);
}

export function getDefaultNewsSources(): DefaultNewsSource[] {
  return defaultConfig.sources.filter((source) => source.enabled);
}

export function getConfiguredCountryCodes(): string[] {
  return [...countryConfigs.keys()];
}

export function getConfiguredCountryNames(): string[] {
  return [...countryConfigs.values()].map((country) => country.countryName);
}







export function getCountryCodeByName(countryName: string): string | null {
  const normalizedName = countryName.trim().toLowerCase();

  if (!normalizedName) {
    return null;
  }

  const normalizedCode = countryName.trim().toUpperCase();

  if (countryConfigs.has(normalizedCode)) {
    return normalizedCode;
  }

  for (const [countryCode, country] of countryConfigs) {
    if (country.countryName.trim().toLowerCase() === normalizedName) {
      return countryCode;
    }
  }

  return null;
}
