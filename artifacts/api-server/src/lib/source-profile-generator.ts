import type { CountryNewsSource } from "../config/source-config";

export type GapGptNewsItem = {
  id: string;
  title: string;
  publisher: string;
  link: string;
  publishedAt: string;
  imageUrl?: string | null;
};

type ResponsesPayload = {
  output_text?: string;
  output?: Array<{
    type?: string;
    content?: Array<{
      type?: string;
      text?: string;
    }>;
  }>;
};

function normalizeDate(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) return "";

  const timestamp = Date.parse(value);

  return Number.isNaN(timestamp)
    ? ""
    : new Date(timestamp).toISOString();
}

function normalizeImage(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;

  try {
    const url = new URL(value.trim());

    return url.protocol === "https:" || url.protocol === "http:"
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

function extractOutputText(payload: ResponsesPayload): string {
  if (payload.output_text?.trim()) {
    return payload.output_text.trim();
  }

  for (const item of payload.output ?? []) {
    if (item.type !== "message") continue;

    const output = (item.content ?? [])
      .filter(
        (part) =>
          part.type === "output_text" &&
          typeof part.text === "string",
      )
      .map((part) => part.text)
      .join("\n")
      .trim();

    if (output) return output;
  }

  throw new Error("GapGPT returned no final text response.");
}

function parseArticles(content: string): unknown[] {
  const cleaned = content
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "");

  let decoded: unknown;

  try {
    decoded = JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");

    if (start < 0 || end <= start) {
      throw new Error("GapGPT did not return valid JSON.");
    }

    decoded = JSON.parse(cleaned.slice(start, end + 1));
  }

  if (
    !decoded ||
    typeof decoded !== "object" ||
    !("articles" in decoded) ||
    !Array.isArray((decoded as { articles: unknown }).articles)
  ) {
    throw new Error(
      "GapGPT response does not contain an articles array.",
    );
  }

  return (decoded as { articles: unknown[] }).articles;
}

function isPublisherArticleUrl(
  value: unknown,
  website: string,
): string | null {
  if (typeof value !== "string" || !value.trim()) return null;

  try {
    const candidate = new URL(value.trim());
    const source = new URL(website);

    const sourceHost = source.hostname
      .toLowerCase()
      .replace(/^www\./i, "");

    const candidateHost = candidate.hostname
      .toLowerCase()
      .replace(/^www\./i, "");

    const samePublisher =
      candidateHost === sourceHost ||
      candidateHost.endsWith(`.${sourceHost}`);

    if (
      candidate.protocol !== "https:" ||
      !samePublisher ||
      candidate.username ||
      candidate.password ||
      candidate.pathname === "/"
    ) {
      return null;
    }

    candidate.hash = "";

    return candidate.toString();
  } catch {
    return null;
  }
}

export async function searchPublisherNews(
  country: string,
  source: CountryNewsSource,
): Promise<GapGptNewsItem[]> {
  if (!source.enabled) {
    return [];
  }

  const apiKey = process.env.GAPGPT_API_KEY?.trim();

  if (!apiKey) {
    throw new Error("GAPGPT_API_KEY is not configured.");
  }

  const model =
    process.env.GAPGPT_MODEL?.trim() ||
    "gapgpt-deepseek-v4.1-flash";

  const sourceUrl = new URL(source.website);

  if (sourceUrl.protocol !== "https:") {
    throw new Error("Configured publisher website must use HTTPS.");
  }

  const hostname = sourceUrl.hostname
    .toLowerCase()
    .replace(/^www\./i, "");

  const prompt = `
You are the autonomous news discovery and extraction engine for Country Pulse.

PUBLISHER NAME: ${source.name}
PUBLISHER WEBSITE: ${source.website}
PUBLISHER DOMAIN: ${hostname}
TARGET COUNTRY: ${country}
MAXIMUM ARTICLES: 10

YOUR RESPONSIBILITY:

Independently search the internet using your web_search tool.
Discover genuine, recently published news articles from the
specified publisher that are meaningfully relevant to the target
country.

The backend does not download publisher webpages, provide HTML,
discover article links, or extract article content for you.

You must perform the discovery and extraction yourself.

DISCOVERY INSTRUCTIONS:

1. Search the publisher website for its latest news articles.
2. Perform multiple relevant searches when necessary.
3. Do not rely on only one search query.
4. Search across politics, business, economy, society, public
   affairs, crime, health, education, technology, sports,
   culture, and international relations.
5. Prefer original articles published on the specified publisher
   website.
6. Prefer recent articles, but never invent articles to reach
   the requested number.
7. Examine available search results and accessible article
   information to verify that each result is a genuine article.

COUNTRY RELEVANCE:

Only return articles with a meaningful connection to ${country}.

Do not include an article simply because the publisher is
based in ${country}.

An incidental mention of the country is not sufficient.

GENUINE ARTICLE REQUIREMENTS:

Return only actual news articles.

Exclude:
- Publisher homepages.
- Category pages.
- Archive pages.
- Search pages.
- Author profile pages.
- Comment pages and individual comments.
- Advertisements and sponsored promotions.
- Social media posts.
- Third-party copies of articles.
- Duplicate articles.
- Unrelated content.
- URLs that do not identify an actual article.

Never mistake a comment URL containing an article title
for the original article.

PUBLISHER REQUIREMENTS:

Every returned article must belong to ${source.name}.

Its original article URL must belong to ${hostname}
or one of its subdomains.

Prefer the original canonical article URL.
Do not return tracking URLs or third-party URLs.

ARTICLE DATA:

For every article extract:

- title: Original headline, preserving its wording.
- url: Complete canonical URL of the original article.
- publishedAt: Original publication date in ISO 8601 UTC
  format. Use null if unavailable.
- imageUrl: Actual featured image URL. Use null if unavailable.

Do not confuse publication dates with update dates
or search access dates.

Prefer the article's actual featured image, not logos,
advertisements, icons, or unrelated images.

Never fabricate headlines, URLs, dates, or images.

DEDUPLICATION:

Remove duplicate canonical URLs and duplicate articles
with matching headlines.

Return each article only once.

FINAL VALIDATION:

Before returning each result, verify that it:

- Is a genuine published news article.
- Belongs to the specified publisher.
- Has a meaningful connection to ${country}.
- Has an original article URL on the publisher's domain.
- Has an authentic headline.
- Has a genuine publication date when available.
- Is not a homepage, comment page, category page, or duplicate.

OUTPUT REQUIREMENTS:

Return ONLY one valid JSON object in this exact structure:

{
  "articles": [
    {
      "title": "Original article headline",
      "url": "https://publisher.com/news/article",
      "publishedAt": "2026-11-21T10:30:00.000Z",
      "imageUrl": null
    }
  ]
}

Use null for an unavailable publication date or image URL.

Never invent missing information.

Return no more than 10 articles.

If no qualifying articles are found, return:
{"articles": []}

Do not include Markdown, explanations, comments,
or additional fields.
`;

  console.log(
    `[GapGPT] SEARCH START: Publisher="${source.name}", country="${country}", domain="${hostname}".`,
  );

  const response = await fetch(
    "https://api.gapgpt.app/v1/responses",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        model,
        tools: [
          {
            type: "web_search",
            filters: {
              allowed_domains: [hostname],
            },
          },
        ],
        tool_choice: "required",
        input: prompt,
        text: {
          format: {
            type: "json_object",
          },
        },
      }),
      signal: AbortSignal.timeout(45_000),
    },
  );

  if (!response.ok) {
    const errorText = (await response.text()).slice(0, 1000);

    throw new Error(
      `GapGPT returned HTTP ${response.status}: ${errorText}`,
    );
  }

  console.log(
    `[GapGPT] API RESPONSE: Publisher="${source.name}", HTTP ${response.status}.`,
  );

  const payload = (await response.json()) as ResponsesPayload;

  const rawArticles = parseArticles(
    extractOutputText(payload),
  );

  const results: GapGptNewsItem[] = [];
  const seenUrls = new Set<string>();
  const seenTitles = new Set<string>();

  for (const raw of rawArticles) {
    if (!raw || typeof raw !== "object") continue;

    const article = raw as Record<string, unknown>;

    const title =
      typeof article.title === "string"
        ? article.title.trim()
        : "";

    const link = isPublisherArticleUrl(
      article.url ?? article.link,
      source.website,
    );

    if (!title || title.length < 8 || !link) continue;

    const normalizedTitle = title.toLowerCase();

    if (
      seenUrls.has(link) ||
      seenTitles.has(normalizedTitle)
    ) {
      continue;
    }

    seenUrls.add(link);
    seenTitles.add(normalizedTitle);

    results.push({
      id: link,
      title,
      publisher: source.name,
      link,
      publishedAt: normalizeDate(article.publishedAt),
      imageUrl: normalizeImage(article.imageUrl),
    });

    if (results.length >= 10) break;
  }

  console.log(
    `[GapGPT] ${source.name}: ${results.length} validated article(s) for ${country}.`,
  );

  return results;
}
