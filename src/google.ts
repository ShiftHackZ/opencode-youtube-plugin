import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { Readable } from "node:stream";

const dataURL = "https://youtube.googleapis.com/youtube/v3/";
const uploadURL = "https://youtube.googleapis.com/upload/youtube/v3/";
const analyticsURL = "https://youtubeanalytics.googleapis.com/v2/";

type Query = Record<string, string | number | boolean | undefined>;
type RequestOptions = {
  method?: "GET" | "POST" | "PUT" | "DELETE";
  query?: Query;
  body?: object;
  etag?: string;
};
export type Page<T> = { items?: T[]; nextPageToken?: string };
export type Channel = {
  id: string;
  snippet: { title: string };
  contentDetails?: { relatedPlaylists: { uploads: string } };
  brandingSettings?: { channel?: Record<string, unknown> };
  localizations?: Record<string, unknown>;
  etag?: string;
};

function urlFor(base: string, path: string, query?: Query) {
  const url = new URL(path, base);
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined) url.searchParams.set(key, String(value));
  }
  return url;
}

async function checked(response: Response) {
  if (response.ok) return response;
  const error = (await response.json().catch(() => undefined))?.error;
  const info = Array.isArray(error?.details)
    ? error.details.find(
        (detail: { "@type"?: string } | null) =>
          detail?.["@type"] === "type.googleapis.com/google.rpc.ErrorInfo",
      )
    : undefined;
  const reason =
    info?.reason === "SERVICE_DISABLED"
      ? info.reason
      : (error?.errors?.[0]?.reason ?? info?.reason);
  const consumer = info?.metadata?.consumer;
  const project =
    reason === "SERVICE_DISABLED" && typeof consumer === "string"
      ? /^projects\/(\d+)$/.exec(consumer)?.[1]
      : undefined;
  const detail = [reason, error?.message]
    .filter((value) => typeof value === "string")
    .join(": ");
  throw new Error(
    `YouTube API returned ${response.status}${detail ? `: ${detail}` : ""}${project ? ` (project=${project})` : ""}`,
  );
}

async function json<T>(response: Response): Promise<T> {
  await checked(response);
  if (response.status === 204) return {} as T;
  const text = await response.text();
  return text ? JSON.parse(text) : ({} as T);
}

async function openMedia(path: string, limit: number) {
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const info = await file.stat();
    if (!info.isFile() || !info.size || info.size > limit)
      throw new Error(`Choose a non-empty regular file up to ${limit} bytes.`);
    return { file, size: info.size };
  } catch (error) {
    await file.close();
    throw error;
  }
}

export function google(accessToken: string, signal: AbortSignal) {
  const authorization = { Authorization: `Bearer ${accessToken}` };
  const request = (url: URL, init: RequestInit, timeout = 30_000) =>
    fetch(url, {
      ...init,
      headers: { ...authorization, ...init.headers },
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
    });

  async function call<T>(
    base: string,
    path: string,
    options: RequestOptions = {},
  ) {
    const { body, query, method = "GET", etag } = options;
    return json<T>(
      await request(urlFor(base, path, query), {
        method,
        headers: {
          ...(body ? { "Content-Type": "application/json" } : {}),
          ...(etag ? { "If-Match": etag } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      }),
    );
  }

  async function sendFile<T>(
    url: URL,
    path: string,
    method: "POST" | "PUT",
    limit: number,
    start?: (size: number) => Promise<URL>,
  ) {
    const { file, size } = await openMedia(path, limit);
    try {
      const destination = start ? await start(size) : url;
      const stream = file.createReadStream({
        autoClose: false,
        end: size - 1,
      });
      try {
        const init = {
          method,
          headers: {
            "Content-Type": "application/octet-stream",
            "Content-Length": String(size),
          },
          body: Readable.toWeb(stream) as ReadableStream<Uint8Array>,
          duplex: "half",
        };
        return await json<T>(
          await request(destination, init, start ? 2 * 60 * 60_000 : 120_000),
        );
      } finally {
        stream.destroy();
      }
    } finally {
      await file.close();
    }
  }

  return {
    data: <T = unknown>(path: string, options?: RequestOptions) =>
      call<T>(dataURL, path, options),
    analytics: <T = unknown>(path: string, options?: RequestOptions) =>
      call<T>(analyticsURL, path, options),
    image: <T = unknown>(
      endpoint: string,
      path: string,
      query: Query,
      limit: number,
    ) =>
      sendFile<T>(
        urlFor(uploadURL, endpoint, { ...query, uploadType: "media" }),
        path,
        "POST",
        limit,
      ),
    caption: async (
      method: "POST" | "PUT",
      path: string,
      part: string,
      metadata: object,
    ) => {
      const { file, size } = await openMedia(path, 20 * 1024 ** 2);
      const bytes = Buffer.alloc(size);
      try {
        const { bytesRead } = await file.read(bytes, 0, size, 0);
        if (bytesRead !== size)
          throw new Error("Could not read the full caption file.");
      } finally {
        await file.close();
      }
      const boundary = randomUUID();
      const body = new Blob([
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n`,
        JSON.stringify(metadata),
        `\r\n--${boundary}\r\nContent-Type: application/octet-stream\r\n\r\n`,
        bytes,
        `\r\n--${boundary}--\r\n`,
      ]);
      return json(
        await request(
          urlFor(uploadURL, "captions", { part, uploadType: "multipart" }),
          {
            method,
            headers: {
              "Content-Type": `multipart/related; boundary=${boundary}`,
            },
            body,
          },
          120_000,
        ),
      );
    },
    captionText: async (id: string) => {
      const url = urlFor(dataURL, `captions/${encodeURIComponent(id)}`, {
        tfmt: "vtt",
      });
      return (await checked(await request(url, { method: "GET" }))).text();
    },
    video: (
      path: string,
      part: string,
      body: object,
      notifySubscribers: boolean,
    ) => {
      const url = urlFor(uploadURL, "videos", {
        part,
        uploadType: "resumable",
        notifySubscribers,
      });
      return sendFile(url, path, "PUT", 256 * 1024 ** 3, async (size) => {
        const response = await checked(
          await request(url, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-Upload-Content-Type": "application/octet-stream",
              "X-Upload-Content-Length": String(size),
            },
            body: JSON.stringify(body),
          }),
        );
        const location = response.headers.get("location");
        if (!location)
          throw new Error("YouTube did not return an upload session.");
        const destination = new URL(location);
        if (
          ![
            "https://www.googleapis.com",
            "https://youtube.googleapis.com",
          ].includes(destination.origin)
        ) {
          throw new Error("YouTube returned an unexpected upload address.");
        }
        return destination;
      });
    },
  };
}

export async function verifyChannel(
  api: ReturnType<typeof google>,
  expected: string,
) {
  const result = await api.data<Page<Channel>>("channels", {
    query: { part: "snippet", mine: true, maxResults: 2 },
  });
  const channel = result.items?.[0];
  if (
    result.items?.length !== 1 ||
    result.nextPageToken ||
    channel?.id !== expected
  ) {
    throw new Error(
      `Google did not authorize channel ${expected}. Sign in again and choose that YouTube channel.`,
    );
  }
  return channel;
}

export async function mediaPath(path: string) {
  if (!isAbsolute(path))
    throw new Error("Use an absolute path on the OpenCode server.");
  return realpath(path);
}
