import { z } from "zod";
import { mediaPath, type Page } from "./google.js";
import {
  id,
  path,
  type ChannelToolContext,
  type RegisterTool,
} from "./tool.js";
import { ownedVideo } from "./videos.js";

const captionId = z
  .string()
  .regex(/^[\w=+-]+$/)
  .max(512)
  .describe("Caption track ID from list_captions.");
const target = { videoId: id, captionId };
const part = "snippet";
type Caption = {
  id: string;
  snippet: {
    videoId: string;
    language: string;
    name: string;
    isDraft: boolean;
    trackKind: string;
  };
};

async function getCaption(
  context: ChannelToolContext,
  videoId: string,
  captionId: string,
) {
  const video = await ownedVideo(context, videoId);
  const tracks = await context.api.data<Page<Caption>>("captions", {
    query: { part, videoId, id: captionId },
  });
  const caption = tracks.items?.find(
    (track) => track.id === captionId && track.snippet.videoId === videoId,
  );
  if (!caption)
    throw new Error("Caption track not found on the selected video.");
  return { video, caption };
}

export function registerCaptions(add: RegisterTool) {
  add(
    "list_captions",
    "List the languages, status, and track IDs of a video or Short's captions.",
    { videoId: id },
    async ({ videoId }, context) => {
      await ownedVideo(context, videoId);
      return context.api.data("captions", { query: { part, videoId } });
    },
  );
  add(
    "read_captions",
    "Read an available caption track as timed WebVTT. Use verified cues to draft chapters and titles.",
    target,
    async ({ videoId, captionId }, context) => {
      const { caption } = await getCaption(context, videoId, captionId);
      return {
        language: caption.snippet.language,
        text: await context.api.captionText(captionId),
      };
    },
  );
  add(
    "upload_caption",
    "Add a pre-timed caption file, such as SRT or VTT, to a video or Short. Requires approval.",
    {
      videoId: id,
      path,
      language: z
        .string()
        .regex(/^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/)
        .max(63)
        .describe("BCP 47 language code, for example en or pt-BR."),
      name: z
        .string()
        .refine(
          (value) => Buffer.byteLength(value) <= 150,
          "Use up to 150 UTF-8 bytes.",
        )
        .default(""),
      isDraft: z.boolean().default(true),
    },
    async ({ path, ...snippet }, context) => {
      const [video, file] = await Promise.all([
        ownedVideo(context, snippet.videoId),
        mediaPath(path),
      ]);
      await context.approve({
        title: video.snippet.title,
        path: file,
        ...snippet,
      });
      return context.api.caption("POST", file, part, { snippet });
    },
  );
  add(
    "update_caption",
    "Replace a manually uploaded caption file or change its draft status. Requires approval.",
    { ...target, path: path.optional(), isDraft: z.boolean().optional() },
    async ({ videoId, captionId, path, isDraft }, context) => {
      if (!path && isDraft === undefined)
        throw new Error("Provide a replacement file or set isDraft.");
      const { video, caption } = await getCaption(context, videoId, captionId);
      if (path && caption.snippet.trackKind === "ASR")
        throw new Error(
          "YouTube does not replace automatic tracks. Upload a separate caption track instead.",
        );
      const file = path ? await mediaPath(path) : undefined;
      const body = {
        id: captionId,
        snippet: isDraft === undefined ? undefined : { isDraft },
      };
      await context.approve({
        videoId,
        title: video.snippet.title,
        captionId,
        language: caption.snippet.language,
        path: file,
        isDraft,
      });
      return file
        ? context.api.caption("PUT", file, body.snippet ? part : "id", body)
        : context.api.data("captions", {
            method: "PUT",
            query: { part },
            body,
          });
    },
  );
}
