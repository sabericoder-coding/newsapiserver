import { XMLParser } from "fast-xml-parser";
import { load } from "cheerio";


import type { SourceExtractionRules } from "../config/source-config";


async function assertPublicHttpUrl(value: string): Promise<URL> {
  let url: URL;

  try {
    url = new URL(value);
  } catch {
    throw new Error("Invalid request URL.");
  }

  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("URL must use HTTP or HTTPS.");
  }

  if (url.username || url.password) {
    throw new Error("URL credentials are not allowed.");
  }

  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");

  if (
    !hostname ||
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal")
  ) {
    throw new Error("Local network hostnames are not allowed.");
  }

  return url;
}



export type ExtractedArticle = {
  title: string;
  link: string;
  publisher: string;
  publishedAt: string | null;
  imageUrl: string | null;
  description: string | null;
};

type XmlRecord = Record<string, unknown>;

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  trimValues: true,
  processEntities: true,
});

function asRecord(value: unknown): XmlRecord | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }

  return value as XmlRecord;
}

function asArray(value: unknown): unknown[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

function textValue(value: unknown): string | null {
  if (typeof value === "string" || typeof value === "number") {
    const result = String(value).trim();
    return result || null;
  }

  const record = asRecord(value);
  if (!record) return null;

  return textValue(record["#text"] ?? record["#cdata"]);
}






function cleanFeedText(value: unknown): string | null {
  const raw = textValue(value);
  if (!raw) return null;

  const cleaned = load(`<div>${raw}</div>`)("div").text()
    .replace(/\s+/g, " ")
    .trim();

  return cleaned || null;
}

function resolveHttpUrl(value: unknown, baseUrl: string): string | null {
  const raw = textValue(value);
  if (!raw) return null;

  try {
    const url = new URL(raw, baseUrl);

    if (url.protocol !== "https:" && url.protocol !== "http:") {
      return null;
    }

    return url.toString();
  } catch {
    return null;
  }
}

function normalizeDate(value: unknown): string | null {
  const raw = textValue(value);
  if (!raw) return null;

  const timestamp = Date.parse(raw);
  if (!Number.isFinite(timestamp)) return null;

  return new Date(timestamp).toISOString();
}

function publisherFromUrl(feedUrl: string): string {
  try {
    const hostname = new URL(feedUrl).hostname.replace(/^www\./i, "");

    const firstPart = hostname.split(".")[0] ?? hostname;

    return firstPart
      .split(/[-_]/)
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(" ");
  } catch {
    return "Unknown source";
  }
}

function extractImage(item: XmlRecord, baseUrl: string): string | null {
  const candidates: unknown[] = [
    item["media:thumbnail"],
    item["media:content"],
    item.enclosure,
    item.image,
  ];

  for (const candidate of candidates) {
    for (const entry of asArray(candidate)) {
      const record = asRecord(entry);

      const rawUrl = record?.["@_url"] ?? record?.["@_href"] ?? entry;

      const imageUrl = resolveHttpUrl(rawUrl, baseUrl);
      if (imageUrl) return imageUrl;
    }
  }

  return null;
}

function parseRss(
  payload: XmlRecord,
  feedUrl: string,
  publisher: string,
): ExtractedArticle[] {
  const rss = asRecord(payload.rss);
  const channel = asRecord(rss?.channel);
  if (!channel) return [];

  return asArray(channel.item)
    .map((value): ExtractedArticle | null => {
      const item = asRecord(value);
      if (!item) return null;

      const title = cleanFeedText(item.title);
      const link = resolveHttpUrl(item.link, feedUrl);

      if (!title || !link) return null;

      const source = textValue(item.source);

      return {
        title,
        link,
        publisher: source || publisher,
        publishedAt: normalizeDate(item.pubDate ?? item.published ?? item.date),
        imageUrl: extractImage(item, feedUrl),
        description: cleanFeedText(item.description ?? item["content:encoded"]),
      };
    })
    .filter((article): article is ExtractedArticle => article !== null);
}

function parseAtom(
  payload: XmlRecord,
  feedUrl: string,
  publisher: string,
): ExtractedArticle[] {
  const feed = asRecord(payload.feed);
  if (!feed) return [];

  return asArray(feed.entry)
    .map((value): ExtractedArticle | null => {
      const entry = asRecord(value);
      if (!entry) return null;

      const title = cleanFeedText(entry.title);
      if (!title) return null;

      const links = asArray(entry.link)
        .map(asRecord)
        .filter((record): record is XmlRecord => record !== null);

      const alternateLink =
        links.find((link) => !link["@_rel"] || link["@_rel"] === "alternate") ??
        links[0];

      const link = resolveHttpUrl(alternateLink?.["@_href"], feedUrl);

      if (!link) return null;

      const author = asRecord(entry.author);
      const imageUrl = extractImage(entry, feedUrl);

      return {
        title,
        link,
        publisher:
          textValue(author?.name) || textValue(feed.title) || publisher,
        publishedAt: normalizeDate(entry.published ?? entry.updated),
        imageUrl,
        description: cleanFeedText(entry.summary ?? entry.content),
      };
    })
    .filter((article): article is ExtractedArticle => article !== null);
}

/**
 * Parses an RSS 2.0 or Atom XML feed.
 * The feed URL is used to resolve relative article and image URLs.
 */
export function parseNewsFeed(
  xml: string,
  feedUrl: string,
  fallbackPublisher?: string,
): ExtractedArticle[] {
  if (!xml.trim()) return [];

  let parsed: unknown;

  try {
    parsed = xmlParser.parse(xml);
  } catch {
    return [];
  }

  const payload = asRecord(parsed);
  if (!payload) return [];

  const publisher = fallbackPublisher?.trim() || publisherFromUrl(feedUrl);

  let articles: ExtractedArticle[] = [];

  if (payload.rss) {
    articles = parseRss(payload, feedUrl, publisher);
  } else if (payload.feed) {
    articles = parseAtom(payload, feedUrl, publisher);
  }

  const seen = new Set<string>();

  return articles.filter((article) => {
    try {
      const url = new URL(article.link);
      url.hash = "";

      const canonicalUrl = url.toString();

      if (seen.has(canonicalUrl)) return false;

      seen.add(canonicalUrl);
      return true;
    } catch {
      return false;
    }
  });

}

/**
 * Downloads and parses an RSS or Atom feed.
 */
export async function fetchNewsFeed(
  feedUrl: string,
  fallbackPublisher?: string,
): Promise<ExtractedArticle[]> {
  let url = await assertPublicHttpUrl(feedUrl);
  const signal = AbortSignal.timeout(8_000);
  const maxBytes = 2 * 1024 * 1024;

  for (let redirects = 0; redirects <= 5; redirects++) {
    const response = await fetch(url, {
      redirect: "manual",
      headers: {
        Accept:
          "application/rss+xml, application/atom+xml, application/xml, text/xml",
        "User-Agent": "CountryPulse/1.0 News Extractor",
      },
      signal,
    });

    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location");
      await response.body?.cancel();
      if (!location) throw new Error("Feed redirect has no location.");
      if (redirects === 5)
        throw new Error("Feed exceeded the redirect limit.");
      url = await assertPublicHttpUrl(new URL(location, url).toString());
      continue;
    }

    if (!response.ok)
      throw new Error(`Feed request failed with HTTP ${response.status}.`);

    const contentType =
      response.headers.get("content-type")?.toLowerCase() ?? "";
    if (
      contentType &&
      !contentType.includes("xml") &&
      !contentType.includes("rss") &&
      !contentType.includes("atom")
    ) {
      await response.body?.cancel();
      throw new Error("Feed response is not XML.");
    }

    const contentLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      await response.body?.cancel();
      throw new Error("Feed response exceeds the 2 MB limit.");
    }
    if (!response.body) throw new Error("Feed response has no body.");

    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel();
          throw new Error("Feed response exceeds the 2 MB limit.");
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }

    const bytes = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const xml = new TextDecoder().decode(bytes);
    if (!xml.trim()) throw new Error("Feed returned an empty response.");
    return parseNewsFeed(xml, url.toString(), fallbackPublisher);
  }

  throw new Error("Feed redirect limit exceeded.");
}

export type SitemapResult = {
  articleUrls: Array<{ url: string; lastModified: string | null }>;
  childSitemaps: string[];
};
export function parseNewsSitemap(
  xml: string,
  sitemapUrl: string,
): SitemapResult {
  if (!xml.trim()) return { articleUrls: [], childSitemaps: [] };
  let parsed: unknown;
  try {
    parsed = xmlParser.parse(xml);
  } catch {
    return { articleUrls: [], childSitemaps: [] };
  }
  const payload = asRecord(parsed);
  if (!payload) return { articleUrls: [], childSitemaps: [] };
  const urlSet = asRecord(payload.urlset);
  const sitemapIndex = asRecord(payload.sitemapindex);
  if (urlSet) {
    const articleUrls = asArray(urlSet.url).flatMap((value) => {
      const entry = asRecord(value);
      if (!entry) return [];
      const url = resolveHttpUrl(entry.loc, sitemapUrl);
      if (!url) return [];
      return [{ url, lastModified: normalizeDate(entry.lastmod) }];
    });
    return { articleUrls, childSitemaps: [] };
  }
  if (sitemapIndex) {
    const childSitemaps = asArray(sitemapIndex.sitemap).flatMap((value) => {
      const entry = asRecord(value);
      const url = resolveHttpUrl(entry?.loc, sitemapUrl);
      return url ? [url] : [];
    });
    return { articleUrls: [], childSitemaps };
  }
  return { articleUrls: [], childSitemaps: [] };
}
export async function fetchNewsSitemap(
  sitemapUrl: string,
): Promise<SitemapResult> {
  const url = new URL(sitemapUrl);
  if (url.protocol !== "https:" && url.protocol !== "http:")
    throw new Error("Sitemap URL must use HTTP or HTTPS.");
  const response = await fetch(url, {
    headers: {
      Accept: "application/xml, text/xml",
      "User-Agent": "CountryPulse/1.0 News Extractor",
    },
    signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok)
    throw new Error(`Sitemap request failed with HTTP ${response.status}.`);
  const maxBytes = 2 * 1024 * 1024;
  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await response.body?.cancel();
    throw new Error("Sitemap response exceeds the 2 MB limit.");
  }
  if (!response.body) throw new Error("Sitemap response has no body.");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel();
        throw new Error("Sitemap response exceeds the 2 MB limit.");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const xml = new TextDecoder().decode(bytes);
  if (!xml.trim()) throw new Error("Sitemap returned an empty response.");
  return parseNewsSitemap(xml, url.toString());
}


export async function fetchRecursiveNewsSitemap(
  sitemapUrl: string,
  options: { maxDepth?: number; maxSitemaps?: number } = {},
): Promise<SitemapResult> {
  const maxDepth = Math.max(0, Math.min(5, options.maxDepth ?? 3));
  const maxSitemaps = Math.max(1, Math.min(50, options.maxSitemaps ?? 20));
  const visited = new Set<string>();
  const articles = new Map<string, string | null>();

  async function visit(url: string, depth: number): Promise<void> {
    if (depth > maxDepth || visited.size >= maxSitemaps) return;

    const normalizedUrl = new URL(url).toString();
    if (visited.has(normalizedUrl)) return;
    visited.add(normalizedUrl);

    const result = await fetchNewsSitemap(normalizedUrl);

    for (const article of result.articleUrls) {
      const existing = articles.get(article.url);
      if (!articles.has(article.url) || (!existing && article.lastModified)) {
        articles.set(article.url, article.lastModified);
      }
    }

    if (depth === maxDepth) return;

    for (const childUrl of result.childSitemaps) {
      if (visited.size >= maxSitemaps) break;
      try {
        await visit(childUrl, depth + 1);
      } catch {
        // A failed child sitemap must not discard successfully collected articles.
      }
    }
  }

  await visit(sitemapUrl, 0);

  return {
    articleUrls: Array.from(articles, ([url, lastModified]) => ({
      url,
      lastModified,
    })),
    childSitemaps: [],
  };
}

export type DiscoveredArticleLink = { url: string; anchorText: string };
export function discoverHtmlArticleLinks(
  html: string,
  pageUrl: string,
  maxLinks = 100,
): DiscoveredArticleLink[] {
  if (!html.trim()) return [];

  const base = new URL(pageUrl);
  if (base.protocol !== "https:" && base.protocol !== "http:") {
    throw new Error("Page URL must use HTTP or HTTPS.");
  }

  const linkLimit = Number.isFinite(maxLinks)
    ? Math.max(1, Math.min(Math.floor(maxLinks), 500))
    : 100;

  const $ = load(html);
  const found = new Map<string, DiscoveredArticleLink>();

  const excluded =
    /\/(tag|tags|category|categories|author|authors|login|register|account|search|privacy|terms|contact|about|advertise|newsletter|video|videos|photo|photos)(\/|$)|facebook\.com|twitter\.com|x\.com|instagram\.com|youtube\.com|linkedin\.com/i;

  $("a[href]").each((_, element) => {
    if (found.size >= linkLimit) return;

    const rawHref = $(element).attr("href");
    if (!rawHref) return;

    let url: URL;
    try {
      url = new URL(rawHref, base);
    } catch {
      return;
    }

    if (url.protocol !== "https:" && url.protocol !== "http:") return;
    if (url.username || url.password) return;
    if (url.hostname.toLowerCase() !== base.hostname.toLowerCase()) return;

    url.hash = "";

    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_.+|fbclid|gclid|mc_cid|mc_eid)$/i.test(key)) {
        url.searchParams.delete(key);
      }
    }

    url.searchParams.sort();

    if (
      url.pathname === "/" ||
      excluded.test(url.pathname) ||
      excluded.test(url.hostname)
    ) {
      return;
    }

    const normalized = url.toString();
    if (found.has(normalized)) return;

    const anchorText = $(element)
      .text()
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 300);

    found.set(normalized, { url: normalized, anchorText });
  });

  return [...found.values()];
}






type ArticleField = keyof SourceExtractionRules["article"];

function cleanText(value: string | null | undefined): string | null {
  if (!value) return null;
  const cleaned = value.replace(/\s+/g, " ").trim();
  return cleaned || null;
}

function readMeta(
  $: ReturnType<typeof load>,
  names: string[],
): string | null {
  for (const name of names) {
    const value =
      $(`meta[property="${name}"]`).attr("content") ??
      $(`meta[name="${name}"]`).attr("content");

    const cleaned = cleanText(value);
    if (cleaned) return cleaned;
  }

  return null;
}

function readJsonLdObjects(html: string): Record<string, unknown>[] {
  const $ = load(html);
  const results: Record<string, unknown>[] = [];

  function visit(value: unknown): void {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }

    if (!value || typeof value !== "object") return;

    const record = value as Record<string, unknown>;
    results.push(record);

    if (record["@graph"]) visit(record["@graph"]);
    if (record.mainEntity) visit(record.mainEntity);
    if (record.itemListElement) visit(record.itemListElement);
  }

  $('script[type="application/ld+json"]').each((_, element) => {
    const raw = $(element).text().trim();
    if (!raw) return;

    try {
      visit(JSON.parse(raw));
    } catch {
      // Ignore malformed JSON-LD blocks.
    }
  });

  return results;
}

function readJsonLdValue(
  objects: Record<string, unknown>[],
  paths: string[],
): string | null {
  for (const path of paths) {
    for (const object of objects) {
      let value: unknown = object;

      for (const segment of path.split(".")) {
        if (Array.isArray(value)) {
          value = value[0];
        }

        if (!value || typeof value !== "object") {
          value = null;
          break;
        }

        value = (value as Record<string, unknown>)[segment];
      }

      if (typeof value === "string" || typeof value === "number") {
        const cleaned = cleanText(String(value));
        if (cleaned) return cleaned;
      }

      if (value && typeof value === "object" && !Array.isArray(value)) {
        const record = value as Record<string, unknown>;
        const nested = record.name ?? record.url ?? record.contentUrl;
        if (typeof nested === "string") {
          const cleaned = cleanText(nested);
          if (cleaned) return cleaned;
        }
      }
    }
  }

  return null;
}

function readCssValue(
  $: ReturnType<typeof load>,
  selectors: string[],
  attribute?: string,
): string | null {
  for (const selector of selectors) {
    try {
      const element = $(selector).first();
      const value = attribute
        ? element.attr(attribute)
        : element.text();

      const cleaned = cleanText(value);
      if (cleaned) return cleaned;
    } catch {
      // Ignore invalid source-specific selectors.
    }
  }

  return null;
}






function readCssImage(
  $: ReturnType<typeof load>,
  selectors: string[],
): string | null {
  for (const selector of selectors) {
    try {
      const element = $(selector).first();
      if (!element.length) continue;

      const value =
        element.attr("src") ??
        element.attr("data-src") ??
        element.attr("data-lazy-src") ??
        element.attr("srcset") ??
        element.attr("data-srcset");

      const cleaned = cleanText(value);
      if (cleaned) {
        const firstSrc = cleaned.split(",")[0]?.trim().split(/\s+/)[0];
        if (firstSrc) return firstSrc;
      }
    } catch {
      // Ignore invalid source-specific selectors.
    }
  }
  return null;
}










function readArticleContent(
  $: ReturnType<typeof load>,
  selectors: string[],
): string | null {
  for (const selector of selectors) {
    try {
      const element = $(selector).first().clone();

      if (!element.length) continue;

      element.find("script, style, noscript, nav, aside, form, button").remove();

      const paragraphs = element
        .find("p")
        .map((_, paragraph) => cleanText($(paragraph).text()))
        .get()
        .filter((text): text is string => text !== null);

      const content = paragraphs.length
        ? paragraphs.join("\n\n")
        : cleanText(element.text());

      if (content) return content;
    } catch {
      // Ignore invalid source-specific selectors.
    }
  }

  return null;
}



function extractArticleField(
  $: ReturnType<typeof load>,
  objects: Record<string, unknown>[],
  rules: SourceExtractionRules["article"][ArticleField],
  fallbackMeta: string[],
  fallbackCss: string[],
  fallbackJsonLd: string[],
  attribute?: string,
): string | null {
  return (
    readJsonLdValue(objects, rules.jsonLd) ??
    readMeta($, rules.meta) ??
    readCssValue($, rules.css, attribute) ??
    readJsonLdValue(objects, fallbackJsonLd) ??
    readMeta($, fallbackMeta) ??
    readCssValue($, fallbackCss, attribute)
  );
}

export type ArticlePageMetadata = {
  title: string | null;
  publishedAt: string | null;
  imageUrl: string | null;
  author: string | null;
  description: string | null;
  content: string | null;
};

export function parseArticlePage(
  html: string,
  articleUrl: string,
  rules?: SourceExtractionRules,
): ArticlePageMetadata {
  if (!html.trim()) {
    return {
      title: null,
      publishedAt: null,
      imageUrl: null,
      author: null,
      description: null,
      content: null,
    };
  }

  const $ = load(html);
  const objects = readJsonLdObjects(html);
  const articleRules = rules?.article;

  const title = extractArticleField(
    $,
    objects,
    articleRules?.title ?? { css: [], meta: [], jsonLd: [] },
    ["og:title", "twitter:title"],
    ["h1", "article h1", "main h1", "title"],
    ["headline", "name"],
  );

  const rawDate = extractArticleField(
    $,
    objects,
    articleRules?.publishedAt ?? { css: [], meta: [], jsonLd: [] },
    ["article:published_time", "datePublished", "pubdate"],
    ["time[datetime]", "time", "[itemprop='datePublished']"],
    ["datePublished", "dateCreated"],
    "datetime",
  );

  const rawImage = extractArticleField(
    $,
    objects,
    articleRules?.image ?? { css: [], meta: [], jsonLd: [] },
    ["og:image", "twitter:image"],
    ["article img", "main img"],
    ["image", "thumbnailUrl"],
  );

  const author = extractArticleField(
    $,
    objects,
    articleRules?.author ?? { css: [], meta: [], jsonLd: [] },
    ["author", "article:author"],
    ["[rel='author']", ".author", ".byline", "[itemprop='author']"],
    ["author.name", "creator"],
  );

  const description = extractArticleField(
    $,
    objects,
    { css: [], meta: [], jsonLd: [] },
    ["og:description", "description", "twitter:description"],
    [".article-summary", ".summary", ".standfirst", "article p"],
    ["description"],
  );

  const content =
    readArticleContent($, articleRules?.content.css ?? []) ??
    readJsonLdValue(objects, articleRules?.content.jsonLd ?? []) ??
    readJsonLdValue(objects, ["articleBody"]) ??
    readArticleContent($, [
      "article",
      "[itemprop='articleBody']",
      "main",
    ]);


  return {
    title,
    publishedAt: normalizeDate(rawDate),
    imageUrl: resolveHttpUrl(rawImage, articleUrl),
    author,
    description,
    content,
  };
}



export async function fetchArticlePage(
  articleUrl: string,
  rules?: SourceExtractionRules,
): Promise<ArticlePageMetadata> {
  let url = await assertPublicHttpUrl(articleUrl);
  const signal = AbortSignal.timeout(60_000);
  const maxBytes = 2 * 1024 * 1024;

  for (let redirects = 0; redirects <= 5; redirects++) {
    const response = await fetch(url, {
      redirect: "manual",
      headers: {
        Accept: "text/html, application/xhtml+xml",
        "User-Agent": "CountryPulse/1.0 News Extractor",
      },
      signal,
    });

    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location");
      await response.body?.cancel();
      if (!location) throw new Error("Article redirect has no location.");
      if (redirects === 5)
        throw new Error("Article exceeded the redirect limit.");
      url = await assertPublicHttpUrl(new URL(location, url).toString());
      continue;
    }

    if (!response.ok)
      throw new Error(`Article request failed with HTTP ${response.status}.`);

    const contentType =
      response.headers.get("content-type")?.toLowerCase() ?? "";
    if (
      contentType &&
      !contentType.includes("text/html") &&
      !contentType.includes("application/xhtml+xml")
    )
      throw new Error("Article response is not HTML.");

    const contentLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      await response.body?.cancel();
      throw new Error("Article response exceeds the 2 MB limit.");
    }
    if (!response.body) throw new Error("Article response has no body.");

    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel();
          throw new Error("Article response exceeds the 2 MB limit.");
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }

    const bytes = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const html = new TextDecoder().decode(bytes);
    if (!html.trim()) throw new Error("Article returned an empty response.");
    return parseArticlePage(html, url.toString(), rules);
  }

  throw new Error("Article redirect limit exceeded.");
}
