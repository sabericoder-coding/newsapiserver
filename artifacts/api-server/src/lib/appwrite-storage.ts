import { randomUUID } from "node:crypto";
import {
  Client,
  Permission,
  Query,
  Role,
  Storage,
} from "node-appwrite";
import { InputFile } from "node-appwrite/file";
import type { PublisherConfiguration } from "../config/source-config";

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

const PUBLISHER_CONFIG_PREFIX = "publisher-config-";
const PUBLISHER_CONFIG_PAGE_SIZE = 100;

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

  const normalizedEndpoint = endpoint.replace(/\/+$/, "");

  const client = new Client()
    .setEndpoint(normalizedEndpoint)
    .setProject(projectId)
    .setKey(apiKey);

  return {
    endpoint: normalizedEndpoint,
    projectId,
    bucketId,
    storage: new Storage(client),
  };
}

function parseDownloadedJson(fileContent: unknown): unknown {
  if (
    fileContent instanceof ArrayBuffer ||
    ArrayBuffer.isView(fileContent) ||
    Buffer.isBuffer(fileContent)
  ) {
    return JSON.parse(
      Buffer.from(fileContent as ArrayBuffer).toString("utf8"),
    );
  }

  if (typeof fileContent === "string") {
    return JSON.parse(fileContent);
  }

  if (typeof fileContent === "object" && fileContent !== null) {
    return fileContent;
  }

  throw new Error("Downloaded publisher configuration has an unsupported format.");
}

function validatePublisherConfiguration(
  value: unknown,
): PublisherConfiguration {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value)
  ) {
    throw new Error("Publisher configuration must be an object.");
  }

  const result: PublisherConfiguration = {};

  for (const [countryCode, rawSources] of Object.entries(value)) {
    if (!/^[A-Z]{2}$/.test(countryCode)) {
      throw new Error(`Invalid country code in publisher configuration: ${countryCode}`);
    }

    if (!Array.isArray(rawSources)) {
      throw new Error(`Publishers for ${countryCode} must be an array.`);
    }

    result[countryCode] = rawSources.map((rawSource, index) => {
      if (
        typeof rawSource !== "object" ||
        rawSource === null ||
        Array.isArray(rawSource)
      ) {
        throw new Error(
          `Invalid publisher at ${countryCode}[${index}].`,
        );
      }

      const source = rawSource as Record<string, unknown>;

      if (
        source.countryCode !== countryCode ||
        typeof source.name !== "string" ||
        !source.name.trim() ||
        typeof source.website !== "string" ||
        typeof source.enabled !== "boolean"
      ) {
        throw new Error(
          `Publisher at ${countryCode}[${index}] has invalid fields.`,
        );
      }

      let website: URL;

      try {
        website = new URL(source.website);
      } catch {
        throw new Error(
          `Invalid website for publisher ${source.name}.`,
        );
      }

      if (
        website.protocol !== "https:" ||
        website.username ||
        website.password
      ) {
        throw new Error(
          `Publisher ${source.name} must have a valid HTTPS website.`,
        );
      }

      return {
        countryCode,
        name: source.name.trim(),
        website: source.website.trim(),
        enabled: source.enabled,
      };
    });
  }

  return result;
}

function getPublisherConfigTimestamp(fileName: string): number {
  const match = fileName.match(/^publisher-config-(\d+)\.json$/);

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
 * Saves a new version of the publisher configuration.
 * Previous versions are retained as backups.
 */
export async function savePublisherConfiguration(
  configuration: PublisherConfiguration,
): Promise<{ fileId: string; fileName: string }> {
  const validatedConfiguration =
    validatePublisherConfiguration(configuration);

  const config = getAppwriteConfig();
  const timestamp = Date.now();
  const fileId = randomUUID();
  const fileName = `${PUBLISHER_CONFIG_PREFIX}${timestamp}.json`;

  const document = {
    version: 1,
    updatedAt: new Date(timestamp).toISOString(),
    configuration: validatedConfiguration,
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
 * Loads the newest valid publisher configuration.
 * If a version is damaged, older versions are tried.
 */
export async function getPublisherConfiguration(): Promise<PublisherConfiguration | null> {
  const config = getAppwriteConfig();

  const matchingFiles: Array<{
    fileId: string;
    name: string;
  }> = [];

  let offset = 0;

  while (true) {
    const result = await config.storage.listFiles({
      bucketId: config.bucketId,
      queries: [
        Query.startsWith("name", PUBLISHER_CONFIG_PREFIX),
        Query.limit(PUBLISHER_CONFIG_PAGE_SIZE),
        Query.offset(offset),
      ],
      total: false,
    });

    const pageFiles = result.files
      .filter(
        (file) =>
          file.name.startsWith(PUBLISHER_CONFIG_PREFIX) &&
          file.name.endsWith(".json"),
      )
      .map((file) => ({
        fileId: file.$id,
        name: file.name,
      }));

    matchingFiles.push(...pageFiles);

    if (result.files.length < PUBLISHER_CONFIG_PAGE_SIZE) {
      break;
    }

    offset += PUBLISHER_CONFIG_PAGE_SIZE;
  }

  matchingFiles.sort(
    (a, b) =>
      getPublisherConfigTimestamp(b.name) -
      getPublisherConfigTimestamp(a.name),
  );

  for (const file of matchingFiles) {
    try {
      const fileContent = await config.storage.getFileDownload({
        bucketId: config.bucketId,
        fileId: file.fileId,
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

      const configuration = validatePublisherConfiguration(
        record.configuration,
      );

      return configuration;
    } catch {
      // Try the next older configuration version.
      continue;
    }
  }

  return null;
}
