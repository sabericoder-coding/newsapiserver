
import { randomUUID } from "node:crypto";
import {
  Client,
  Permission,
  Query,
  Role,
  Storage,
} from "node-appwrite";
import { InputFile } from "node-appwrite/file";
import {
  SourceProfile,
  validateSourceProfile,
} from "../config/source-config";

interface AppwriteConfig {
  endpoint: string;
  projectId: string;
  bucketId: string;
  storage: Storage;
}

interface UploadedCommunityImage {
  fileId: string;
  url: string;
}

const SOURCE_PROFILE_PREFIX = "source-profile-";
const SOURCE_PROFILE_PAGE_SIZE = 100;

function getAppwriteConfig(): AppwriteConfig {
  const endpoint = process.env.APPWRITE_ENDPOINT?.trim();
  const projectId = process.env.APPWRITE_PROJECT_ID?.trim();
  const apiKey = process.env.APPWRITE_API_KEY?.trim();
  const bucketId = process.env.APPWRITE_BUCKET_ID?.trim();

  if (!endpoint || !projectId || !apiKey || !bucketId) {
    throw new Error(
      "Appwrite Storage is not configured. Check the required environment variables.",
    );
  }

  let parsedEndpoint: URL;

  try {
    parsedEndpoint = new URL(endpoint);
  } catch {
    throw new Error("APPWRITE_ENDPOINT is not a valid URL.");
  }

  if (
    !["http:", "https:"].includes(parsedEndpoint.protocol) ||
    (process.env.NODE_ENV === "production" &&
      parsedEndpoint.protocol !== "https:") ||
    parsedEndpoint.username ||
    parsedEndpoint.password ||
    parsedEndpoint.search ||
    parsedEndpoint.hash
  ) {
    throw new Error("APPWRITE_ENDPOINT is invalid.");
  }

  const client = new Client()
    .setEndpoint(endpoint.replace(/\/+$/, ""))
    .setProject(projectId)
    .setKey(apiKey);

  return {
    endpoint: endpoint.replace(/\/+$/, ""),
    projectId,
    bucketId,
    storage: new Storage(client),
  };
}

function validateSourceId(sourceId: string): string {
  const normalized = sourceId.trim();

  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(normalized)) {
    throw new Error("Invalid news source ID.");
  }

  return normalized;
}




function parseDownloadedJson(fileContent: unknown): unknown {
  if (
    fileContent instanceof ArrayBuffer ||
    ArrayBuffer.isView(fileContent) ||
    Buffer.isBuffer(fileContent)
  ) {
    return JSON.parse(Buffer.from(fileContent as ArrayBuffer).toString("utf8"));
  }

  if (typeof fileContent === "string") {
    return JSON.parse(fileContent);
  }

  if (
    typeof fileContent === "object" &&
    fileContent !== null
  ) {
    // node-appwrite may already parse application/json responses.
    return fileContent;
  }

  throw new Error("Downloaded source profile has an unsupported format.");
}

function getSourceProfileFilePrefix(sourceId: string): string {
  return `${SOURCE_PROFILE_PREFIX}${sourceId}-`;
}

function getProfileTimestamp(fileName: string): number {
  const match = fileName.match(/-(\d+)\.json$/);

  if (!match) {
    return 0;
  }

  const timestamp = Number(match[1]);

  return Number.isSafeInteger(timestamp) ? timestamp : 0;
}

function getImageExtension(contentType: string): string {
  switch (contentType.toLowerCase()) {
    case "image/jpeg":
      return "jpg";
    case "image/png":
      return "png";
    case "image/webp":
      return "webp";
    default:
      throw new Error("Unsupported image type.");
  }
}

export async function uploadCommunityReportImage(
  buffer: Buffer,
  contentType: string,
): Promise<UploadedCommunityImage> {
  if (!buffer.length) {
    throw new Error("Cannot upload an empty image.");
  }

  const config = getAppwriteConfig();
  const fileId = randomUUID();
  const extension = getImageExtension(contentType);
  const fileName = `community-report-${fileId}.${extension}`;

  await config.storage.createFile({
    bucketId: config.bucketId,
    fileId,
    file: InputFile.fromBuffer(buffer, fileName),
    permissions: [Permission.read(Role.any())],
  });

  const imageUrl =
    `${config.endpoint}/storage/buckets/` +
    `${encodeURIComponent(config.bucketId)}/files/` +
    `${encodeURIComponent(fileId)}/view?project=` +
    encodeURIComponent(config.projectId);

  return {
    fileId,
    url: imageUrl,
  };
}

export async function deleteCommunityReportImage(
  fileId: string,
): Promise<void> {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,35}$/.test(fileId)) {
    throw new Error("Invalid Appwrite file ID.");
  }

  const config = getAppwriteConfig();

  await config.storage.deleteFile({
    bucketId: config.bucketId,
    fileId,
  });
}

export function getCommunityReportImageFileId(
  imageUrl: string,
): string | null {
  let parsedUrl: URL;

  try {
    parsedUrl = new URL(imageUrl);
  } catch {
    return null;
  }

  const config = getAppwriteConfig();
  const endpointUrl = new URL(config.endpoint);

  if (
    parsedUrl.origin !== endpointUrl.origin ||
    parsedUrl.username ||
    parsedUrl.password ||
    parsedUrl.hash ||
    parsedUrl.searchParams.get("project") !== config.projectId
  ) {
    return null;
  }

  const endpointPath = endpointUrl.pathname.replace(/\/+$/, "");
  const expectedPrefix =
    `${endpointPath}/storage/buckets/${encodeURIComponent(config.bucketId)}/files/`;

  if (!parsedUrl.pathname.startsWith(expectedPrefix)) {
    return null;
  }

  const encodedFileId = parsedUrl.pathname.slice(expectedPrefix.length);

  if (!encodedFileId.endsWith("/view")) {
    return null;
  }

  const encodedId = encodedFileId.slice(0, -"/view".length);

  let fileId: string;

  try {
    fileId = decodeURIComponent(encodedId);
  } catch {
    return null;
  }

  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,35}$/.test(fileId)) {
    return null;
  }

  return fileId;
}

/**
 * Saves a validated source profile as a new private JSON file.
 *
 * Previous versions are intentionally retained so a newer profile
 * can never overwrite the last working version.
 */
export async function saveSourceProfile(
  sourceId: string,
  profile: SourceProfile,
): Promise<{ fileId: string; fileName: string }> {
  const normalizedSourceId = validateSourceId(sourceId);

  const validatedProfile = validateSourceProfile(
    profile,
    normalizedSourceId,
  );

  if (validatedProfile.status !== "validated") {
    throw new Error(
      `Only validated profiles can be saved for source ${normalizedSourceId}.`,
    );
  }

  const config = getAppwriteConfig();
  const timestamp = Date.now();
  const fileId = randomUUID();
  const fileName =
    `${getSourceProfileFilePrefix(normalizedSourceId)}` +
    `${timestamp}.json`;

  const document = {
    sourceId: normalizedSourceId,
    profile: validatedProfile,
  };

  const buffer = Buffer.from(
    JSON.stringify(document, null, 2),
    "utf8",
  );

  await config.storage.createFile({
    bucketId: config.bucketId,
    fileId,
    file: InputFile.fromBuffer(buffer, fileName),
  });

  return {
    fileId,
    fileName,
  };
}




/**
 * Downloads and validates a source profile using its exact Appwrite file ID.
 *
 * This bypasses listFiles() so storage downloads can be tested independently
 * of file-list queries.
 */
export async function getSourceProfileByFileId(
  sourceId: string,
  fileId: string,
): Promise<SourceProfile> {
  const normalizedSourceId = validateSourceId(sourceId);

  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,35}$/.test(fileId)) {
    throw new Error("Invalid Appwrite source profile file ID.");
  }

  const config = getAppwriteConfig();

  const fileContent = await config.storage.getFileDownload({
    bucketId: config.bucketId,
    fileId,
  });

let document: unknown;

try {
  document = parseDownloadedJson(fileContent);
} catch {
  throw new Error("Downloaded source profile is not valid JSON.");
}

  if (
    typeof document !== "object" ||
    document === null ||
    Array.isArray(document)
  ) {
    throw new Error(
      "Downloaded source profile has an invalid document structure.",
    );
  }

  const record = document as Record<string, unknown>;

  if (record.sourceId !== normalizedSourceId) {
    throw new Error(
      "Downloaded source profile has a mismatched source ID.",
    );
  }

  const profile = validateSourceProfile(
    record.profile,
    normalizedSourceId,
  );

  if (profile.status !== "validated") {
    throw new Error("Downloaded source profile is not validated.");
  }

  return profile;
}



/**
 * Loads the newest valid saved profile for a source.
 *
 * If a newer file is malformed or cannot be downloaded,
 * older versions are tried before returning null.
 */
export async function getSourceProfile(
  sourceId: string,
): Promise<SourceProfile | null> {
  const normalizedSourceId = validateSourceId(sourceId);
  const config = getAppwriteConfig();
  const filePrefix = getSourceProfileFilePrefix(normalizedSourceId);

  const matchingFiles: Array<{
    $id: string;
    name: string;
  }> = [];

  let offset = 0;

  while (true) {
    const result = await config.storage.listFiles({
      bucketId: config.bucketId,
      queries: [
        Query.startsWith("name", filePrefix),
        Query.limit(SOURCE_PROFILE_PAGE_SIZE),
        Query.offset(offset),
      ],
      total: false,
    });

    const pageFiles = result.files
      .filter(
        (file) =>
          file.name.startsWith(filePrefix) &&
          file.name.endsWith(".json"),
      )
      .map((file) => ({
        $id: file.$id,
        name: file.name,
      }));

    matchingFiles.push(...pageFiles);

    if (result.files.length < SOURCE_PROFILE_PAGE_SIZE) {
      break;
    }

    offset += SOURCE_PROFILE_PAGE_SIZE;
  }

  matchingFiles.sort(
    (a, b) =>
      getProfileTimestamp(b.name) - getProfileTimestamp(a.name),
  );

  for (const file of matchingFiles) {
    try {
      const fileContent = await config.storage.getFileDownload({
        bucketId: config.bucketId,
        fileId: file.$id,
      });

      const document = parseDownloadedJson(fileContent);
      if (
        typeof document !== "object" ||
        document === null ||
        Array.isArray(document)
      ) {
        continue;
      }

      const record = document as Record<string, unknown>;

      if (record.sourceId !== normalizedSourceId) {
        continue;
      }

      const profile = validateSourceProfile(
        record.profile,
        normalizedSourceId,
      );

      if (profile.status === "validated") {
        return profile;
      }
    } catch {
      // Ignore this version and try the next older profile.
      continue;
    }
  }

  return null;
}
