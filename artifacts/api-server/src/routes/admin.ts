
import { Router, type IRouter, type RequestHandler } from "express";
import type { SourceProfile } from "../config/source-config";
import { and, desc, eq, ilike, or } from "drizzle-orm";
import { db, communityReportsTable } from "@workspace/db";
import {
  adminLoginHandler,
  adminLogoutHandler,
  requireAdminSession,
  loginRateLimit,
} from "../lib/admin-auth";
import {
  deleteCommunityReportImage,
  getCommunityReportImageFileId,
  saveSourceProfile,
  getSourceProfile,
  getSourceProfileByFileId,
} from "../lib/appwrite-storage";

const router: IRouter = Router();

const requireSameOrigin: RequestHandler = (req, res, next) => {
  const origin = req.get("origin");
  const host = req.get("host");

  if (!origin || !host) {
    res.status(403).json({ error: "Origin verification failed." });
    return;
  }

  try {
    const originUrl = new URL(origin);

    if (originUrl.host !== host) {
      res.status(403).json({ error: "Origin verification failed." });
      return;
    }
  } catch {
    res.status(403).json({ error: "Origin verification failed." });
    return;
  }

  next();
};

router.post(
  "/admin/login",
  requireSameOrigin,
  loginRateLimit,
  adminLoginHandler,
);

router.post(
  "/admin/logout",
  requireSameOrigin,
  adminLogoutHandler,
);

router.get("/admin/session", requireAdminSession, (_req, res) => {
  res.json({ authenticated: true });
});

router.get(
  "/admin/reports",
  requireAdminSession,
  async (req, res): Promise<void> => {
    const status =
      typeof req.query.status === "string" ? req.query.status : "pending";

    const search =
      typeof req.query.search === "string" ? req.query.search.trim() : "";

    const countryCode =
      typeof req.query.countryCode === "string"
        ? req.query.countryCode.trim().toUpperCase()
        : "";

    if (!["pending", "approved", "rejected", "all"].includes(status)) {
      res.status(400).json({ error: "Invalid report status." });
      return;
    }

    if (search.length > 200 || countryCode.length > 2) {
      res.status(400).json({ error: "Invalid search filters." });
      return;
    }

    try {
      const conditions = [];

      if (status !== "all") {
        conditions.push(
          eq(
            communityReportsTable.status,
            status as "pending" | "approved" | "rejected",
          ),
        );
      }

      if (countryCode) {
        conditions.push(
          eq(communityReportsTable.countryCode, countryCode),
        );
      }

      if (search) {
        const pattern = `%${search.replace(/[%_\\]/g, "\\$&")}%`;

        conditions.push(
          or(
            ilike(communityReportsTable.headline, pattern),
            ilike(communityReportsTable.countryName, pattern),
            ilike(communityReportsTable.authorName, pattern),
            ilike(communityReportsTable.body, pattern),
          )!,
        );
      }

      const reports = await db
        .select()
        .from(communityReportsTable)
        .where(conditions.length ? and(...conditions) : undefined)
        .orderBy(desc(communityReportsTable.createdAt))
        .limit(200);

      res.json(reports);
    } catch (error) {
      req.log.error({ err: error }, "Failed to load dashboard reports");
      res.status(500).json({ error: "Could not load reports." });
    }
  },
);

router.delete(
  "/admin/reports/:id/image",
  requireSameOrigin,
  requireAdminSession,
  async (req, res): Promise<void> => {
    const id = req.params.id;

    if (
      typeof id !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        id,
      )
    ) {
      res.status(400).json({ error: "Invalid report ID." });
      return;
    }

    try {
      const [report] = await db
        .select({
          id: communityReportsTable.id,
          imageUrl: communityReportsTable.imageUrl,
        })
        .from(communityReportsTable)
        .where(eq(communityReportsTable.id, id))
        .limit(1);

      if (!report) {
        res.status(404).json({ error: "Report not found." });
        return;
      }

      if (!report.imageUrl) {
        res.json({ message: "This report has no image." });
        return;
      }

      const fileId = getCommunityReportImageFileId(report.imageUrl);

      if (!fileId) {
        res.status(409).json({
          error: "The report image URL is not a recognized Appwrite file.",
        });
        return;
      }

      await deleteCommunityReportImage(fileId);

      await db
        .update(communityReportsTable)
        .set({ imageUrl: null })
        .where(
          and(
            eq(communityReportsTable.id, id),
            eq(communityReportsTable.imageUrl, report.imageUrl),
          ),
        );

      res.json({ message: "Report image deleted." });
    } catch (error) {
      req.log.error({ err: error }, "Failed to delete community report image");
      res.status(500).json({
        error: "Could not delete the report image.",
      });
    }
  },
);

router.patch(
  "/admin/reports/:id",
  requireSameOrigin,
  requireAdminSession,
  async (req, res): Promise<void> => {
    const id = req.params.id;
    const status = req.body?.status;

    const reviewerNote =
      typeof req.body?.reviewerNote === "string"
        ? req.body.reviewerNote.trim()
        : "";

    if (
      typeof id !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        id,
      )
    ) {
      res.status(400).json({ error: "Invalid report ID." });
      return;
    }

    if (status !== "approved" && status !== "rejected") {
      res.status(400).json({
        error: "Status must be approved or rejected.",
      });
      return;
    }

    if (reviewerNote.length > 2000) {
      res.status(400).json({
        error: "Reviewer note cannot exceed 2000 characters.",
      });
      return;
    }

    try {
      const [report] = await db
        .update(communityReportsTable)
        .set({
          status,
          reviewedAt: new Date(),
          reviewerNote: reviewerNote || null,
        })
        .where(eq(communityReportsTable.id, id))
        .returning();

      if (!report) {
        res.status(404).json({ error: "Report not found." });
        return;
      }

      res.json({ message: `Report ${status}.`, report });
    } catch (error) {
      req.log.error({ err: error }, "Failed to moderate dashboard report");
      res.status(500).json({ error: "Could not update report." });
    }
  },
);

router.post(
  "/admin/source-profile-storage-test",
  requireSameOrigin,
  requireAdminSession,
  async (req, res): Promise<void> => {
    const sourceId = `storage-test-${Date.now()}`;
    const timestamp = new Date().toISOString();

    const profile: SourceProfile = {
      status: "validated",
      version: 1,
      generatedBy: "storage-round-trip-test",
      generatedAt: timestamp,
      validatedAt: timestamp,
      rules: {
        articleList: {
          linkSelectors: ["a[href]"],
          paginationSelectors: [],
          excludeUrlContains: [],
          maxPages: 1,
        },
        article: {
          title: {
            css: ["h1"],
            meta: ["og:title"],
            jsonLd: ["headline"],
          },
          publishedAt: {
            css: [],
            meta: ["article:published_time"],
            jsonLd: ["datePublished"],
          },
          image: {
            css: [],
            meta: ["og:image"],
            jsonLd: ["image"],
          },
          author: {
            css: [],
            meta: ["author"],
            jsonLd: ["author.name"],
          },
          content: {
            css: ["article"],
            meta: ["description"],
            jsonLd: ["articleBody"],
          },
        },
      },
    };

    let fileId: string | null = null;
    let fileName: string | null = null;
    let stage = "upload";

    try {
      const saved = await saveSourceProfile(sourceId, profile);

      fileId = saved.fileId;
      fileName = saved.fileName;

      stage = "download-by-file-id";

      const loadedByFileId = await getSourceProfileByFileId(
        sourceId,
        saved.fileId,
      );

      const fileIdMatches =
        JSON.stringify(loadedByFileId) === JSON.stringify(profile);

      if (!fileIdMatches) {
        res.status(500).json({
          success: false,
          sourceId,
          fileId,
          fileName,
          stage,
          loadedByFileIdFound: true,
          fileIdProfilesMatch: false,
          loadedByLookupFound: false,
          lookupProfilesMatch: false,
        });
        return;
      }

      stage = "lookup-by-source-id";

      const loadedByLookup = await getSourceProfile(sourceId);

      const lookupMatches =
        loadedByLookup !== null &&
        JSON.stringify(loadedByLookup) === JSON.stringify(profile);

      const success = fileIdMatches && lookupMatches;

      res.status(success ? 200 : 500).json({
        success,
        sourceId,
        fileId,
        fileName,
        loadedByFileIdFound: true,
        fileIdProfilesMatch: fileIdMatches,
        loadedByLookupFound: loadedByLookup !== null,
        lookupProfilesMatch: lookupMatches,
      });
    } catch (error) {
      const diagnostic =
        error instanceof Error
          ? `${error.name}: ${error.message}`
          : String(error);

      req.log.error(
        { err: error, stage, fileId, fileName },
        "Source profile storage test failed",
      );

      res.status(500).json({
        success: false,
        error: "Source profile storage test failed.",
        stage,
        diagnostic,
        fileId,
        fileName,
      });
    }
  },
);

export default router;
