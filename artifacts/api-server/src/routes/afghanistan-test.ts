import { Router, type IRouter } from "express";
import { load } from "cheerio";

const router: IRouter = Router();

const HOMEPAGE = "https://pajhwok.com/";
const ALLOWED_HOSTS = new Set(["pajhwok.com", "www.pajhwok.com"]);

const REQUEST_TIMEOUT_MS = 20000;
const MAX_HTML_BYTES = 2 * 1024 * 1024;
const MAX_ARTICLES = 8;
const MAX_DISCOVERED_LINKS = 24;
const CONCURRENCY = 4;

const USER_AGENT =
  "CountryPulseNewsBot/1.0 (+https://pajhwok.com/)";

interface AfghanistanArticle {
  id: string;
  title: string;
  publisher: string;
  link: string;
  publishedAt: string;
  imageUrl?: string;
  description?: string;
  author?: string;
  category?: string;
  content?: string;
}

function safePajhwokUrl(value: string, base?: string): URL | null {
  try {
    const url = new URL(value, base);

    if (url.protocol !== "https:") return null;
    if (!ALLOWED_HOSTS.has(url.hostname.toLowerCase())) return null;
    if (url.username || url.password) return null;

    return url;
  } catch {
    return null;
  }
}

function normalizeArticleUrl(value: string): string | null {
  const url = safePajhwokUrl(value);
  if (!url) return null;

  if (!/^\/\d{4}\/\d{2}\/\d{2}\/[^/]+\/?$/.test(url.pathname)) {
    return null;
  }

  url.hash = "";
  url.search = "";

  return url.href;
}

async function fetchPajhwokPage(initialUrl: string): Promise<string> {
  let currentUrl = safePajhwokUrl(initialUrl);

  if (!currentUrl) {
    throw new Error("Rejected unsafe Pajhwok URL");
  }

  for (let redirects = 0; redirects <= 3; redirects++) {
    const response = await fetch(currentUrl, {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "text/html,application/xhtml+xml",
      },
    });

    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location");

      if (!location || redirects === 3) {
        throw new Error("Invalid or excessive redirect");
      }

      const nextUrl = safePajhwokUrl(location, currentUrl.href);

      if (!nextUrl) {
        throw new Error("Redirect points outside Pajhwok");
      }

      currentUrl = nextUrl;
      continue;
    }

    if (!response.ok) {
      throw new Error(`Pajhwok returned HTTP ${response.status}`);
    }

    const contentType = response.headers.get("content-type") ?? "";

    if (!contentType.toLowerCase().includes("text/html")) {
      throw new Error("Pajhwok response is not HTML");
    }

    const bytes = await response.arrayBuffer();

    if (bytes.byteLength > MAX_HTML_BYTES) {
      throw new Error("Pajhwok page exceeds the size limit");
    }

    return new TextDecoder().decode(bytes);
  }

  throw new Error("Unable to fetch Pajhwok page");
}

function discoverArticleLinks(html: string): string[] {
  const $ = load(html);
  const links = new Set<string>();

  $("a[href]").each((_index, element) => {
    const href = $(element).attr("href");
    if (!href) return;

    const normalized = normalizeArticleUrl(
      new URL(href, HOMEPAGE).href,
    );

    if (normalized) {
      links.add(normalized);
    }
  });

  return [...links].slice(0, MAX_DISCOVERED_LINKS);
}

function getMeta(
  $: ReturnType<typeof load>,
  selector: string,
): string | undefined {
  const value = $(selector).first().attr("content")?.trim();
  return value || undefined;
}

function findNewsArticle($: ReturnType<typeof load>): any | undefined {
  const scripts = $('script[type="application/ld+json"]');

  for (let index = 0; index < scripts.length; index++) {
    const raw = $(scripts[index]).contents().text().trim();
    if (!raw) continue;

    try {
      const parsed = JSON.parse(raw);
      const nodes = Array.isArray(parsed) ? parsed : [parsed];

      for (const node of nodes) {
        const graph = Array.isArray(node?.["@graph"])
          ? node["@graph"]
          : [];

        const candidates = [...nodes, ...graph];

        for (const candidate of candidates) {
          const type = candidate?.["@type"];
          const types = Array.isArray(type) ? type : [type];

          if (types.includes("NewsArticle")) {
            return candidate;
          }
        }
      }
    } catch {
      // Ignore malformed JSON-LD and try the next script.
    }
  }

  return undefined;
}

function extractImage(value: any): string | undefined {
  if (typeof value === "string") {
    return safePajhwokUrl(value)?.href;
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      const image = extractImage(item);
      if (image) return image;
    }
  }

  if (value && typeof value === "object") {
    return extractImage(value.url ?? value.contentUrl);
  }

  return undefined;
}

function extractAuthor(value: any): string | undefined {
  if (Array.isArray(value)) {
    for (const item of value) {
      const author = extractAuthor(item);
      if (author) return author;
    }
  }

  if (typeof value === "string") return value.trim() || undefined;

  if (value && typeof value === "object") {
    return value.name?.trim() || undefined;
  }

  return undefined;
}

function extractArticle(html: string, link: string): AfghanistanArticle | null {
  const $ = load(html);
  const structured = findNewsArticle($);

  const title =
    structured?.headline?.trim() ||
    getMeta($, 'meta[property="og:title"]') ||
    $("article#body h1").first().text().trim() ||
    $("h1").first().text().trim();

  if (!title) return null;

  const description =
    structured?.description?.trim() ||
    getMeta($, 'meta[name="description"]') ||
    getMeta($, 'meta[property="og:description"]');

  const publishedValue =
    structured?.datePublished ||
    getMeta($, 'meta[property="article:published_time"]') ||
    $("article#body time[datetime]").first().attr("datetime");

  if (!publishedValue || !Number.isFinite(Date.parse(publishedValue))) {
    return null;
  }

  const imageUrl =
    extractImage(structured?.image) ||
    safePajhwokUrl(
      getMeta($, 'meta[property="og:image"]') ?? "",
    )?.href;

  const author = extractAuthor(structured?.author);

  const category =
    typeof structured?.articleSection === "string"
      ? structured.articleSection.trim()
      : undefined;

  const articleBody = $("article#body").first();

  const paragraphs = articleBody
    .find("p")
    .map((_index, element) => $(element).text().replace(/\s+/g, " ").trim())
    .get()
    .filter((paragraph) => paragraph.length >= 20);

  const content = paragraphs.join("\n\n").slice(0, 12000);

  return {
    id: link,
    title,
    publisher: "Pajhwok Afghan News",
    link,
    publishedAt: new Date(publishedValue).toISOString(),
    ...(imageUrl ? { imageUrl } : {}),
    ...(description ? { description } : {}),
    ...(author ? { author } : {}),
    ...(category ? { category } : {}),
    ...(content ? { content } : {}),
  };
}

async function scrapeArticle(link: string): Promise<AfghanistanArticle | null> {
  const html = await fetchPajhwokPage(link);
  return extractArticle(html, link);
}

router.get("/test/afghanistan-news", async (_req, res) => {
  const startedAt = Date.now();

  try {
    const homepageHtml = await fetchPajhwokPage(HOMEPAGE);
    const discoveredLinks = discoverArticleLinks(homepageHtml);

    const articles: AfghanistanArticle[] = [];
    let nextIndex = 0;
    let failed = 0;

    async function worker(): Promise<void> {
      while (
        nextIndex < discoveredLinks.length &&
        articles.length < MAX_ARTICLES
      ) {
        const index = nextIndex++;
        const link = discoveredLinks[index];

        try {
          const article = await scrapeArticle(link);

          if (
            article &&
            !articles.some((existing) => existing.link === article.link)
          ) {
            articles.push(article);
          }
        } catch {
          failed++;
        }
      }
    }

    await Promise.all(
      Array.from(
        { length: Math.min(CONCURRENCY, discoveredLinks.length) },
        () => worker(),
      ),
    );

    const result = articles.slice(0, MAX_ARTICLES);

    console.log("[Afghanistan Scraper]", {
      discovered: discoveredLinks.length,
      extracted: result.length,
      failed,
      durationMs: Date.now() - startedAt,
    });

    return res.json({
      country: "Afghanistan",
      source: "Pajhwok Afghan News",
      count: result.length,
      discovered: discoveredLinks.length,
      failed,
      durationMs: Date.now() - startedAt,
      articles: result,
    });
  } catch (error) {
    console.error("[Afghanistan Scraper] Failed:", error);

    return res.status(502).json({
      error: "Afghanistan news scraping failed",
      details: error instanceof Error ? error.message : "Unknown error",
    });
  }
});

export default router;
