
import app from "./app";
import { toFetchHandler } from "srvx/node";

interface AppwriteFunctionContext {
  req: {
    raw: Request;
  };
  log: (message: string) => void;
  error: (message: string) => void;
}

const fetchHandler = toFetchHandler(app);

export default async ({
  req,
  log,
  error,
}: AppwriteFunctionContext): Promise<Response> => {
  const url = new URL(req.raw.url);

  log(`Incoming request: ${req.raw.method} ${url.pathname}`);

  try {
    const response = await fetchHandler(req.raw);

    log(
      `Response: ${req.raw.method} ${url.pathname} - HTTP ${response.status}, Content-Type: ${response.headers.get("content-type")}, Content-Length: ${response.headers.get("content-length")}`,
    );

    return response;
  } catch (err) {
    const message =
      err instanceof Error ? err.message : String(err);

    error(`Country Pulse API request failed: ${message}`);

    return new Response("Internal Server Error", {
      status: 500,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
      },
    });
  }
};
