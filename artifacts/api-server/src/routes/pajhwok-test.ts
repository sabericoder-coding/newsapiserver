import { Router, type IRouter } from "express";
import { refreshCountryNews } from "../lib/news-provider";

const router: IRouter = Router();

router.get("/test/pajhwok-news", async (req, res): Promise<void> => {
  const startedAt = Date.now();

  try {
    const articles = await refreshCountryNews("Afghanistan");

    const pajhwokArticles = articles.filter(
      (article) =>
        article.publisher.trim().toLowerCase() ===
        "pajhwok afghan news",
    );

    const publishers = [
      ...new Set(articles.map((article) => article.publisher)),
    ];

    req.log.info(
      {
        totalArticles: articles.length,
        pajhwokArticles: pajhwokArticles.length,
        publishers,
        elapsedMs: Date.now() - startedAt,
      },
      "Pajhwok extraction test completed",
    );

    res.setHeader("Cache-Control", "no-store");

    res.json({
      country: "Afghanistan",
      source: "Pajhwok Afghan News",
      totalArticles: articles.length,
      pajhwokArticles: pajhwokArticles.length,
      publishers,
      elapsedMs: Date.now() - startedAt,
      articles: pajhwokArticles,
    });
  } catch (error) {
    req.log.error(
      { err: error },
      "Pajhwok extraction test failed",
    );

    res.status(502).json({
      error: "Pajhwok extraction test failed.",
    });
  }
});

export default router;