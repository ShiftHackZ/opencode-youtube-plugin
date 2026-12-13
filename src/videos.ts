import { z } from "zod";
import {
  descriptionAdditions,
  formatDescription,
  videoDescription,
} from "./description.js";
import { mediaPath, type Page, type Channel } from "./google.js";
import {
  id,
  localizations,
  localizationPatch,
  mergeLocalizations,
  paging,
  path,
  selectFields,
  type RegisterTool,
  type ChannelToolContext,
} from "./tool.js";

const snippet = z.strictObject({
  title: z
    .string()
    .min(1)
    .regex(/^[^<>]+$/)
    .refine((value) => [...value].length <= 100, "Use up to 100 characters."),
  description: videoDescription,
  categoryId: z.string().regex(/^\d+$/),
  tags: z.array(z.string()).optional(),
  defaultLanguage: z.string().min(1).optional(),
  defaultAudioLanguage: z.string().min(1).optional(),
});
const status = z.strictObject({
  privacyStatus: z.enum(["private", "unlisted", "public"]),
  publishAt: z.iso
    .datetime({ offset: true })
    .optional()
    .describe("Future publication time for a private video."),
  selfDeclaredMadeForKids: z.boolean(),
  containsSyntheticMedia: z.boolean().optional(),
  embeddable: z.boolean().optional(),
  publicStatsViewable: z.boolean().optional(),
  license: z.enum(["youtube", "creativeCommon"]).optional(),
});
const common = {
  paidProductPlacementDetails: z
    .strictObject({ hasPaidProductPlacement: z.boolean() })
    .optional(),
  brandPartner: z
    .strictObject({
      channelId: id.optional(),
      channelHandle: z.string().min(1).optional(),
    })
    .optional(),
};
const videoParts = "snippet,status,contentDetails,statistics,localizations";

type Video = {
  id: string;
  snippet: Record<string, unknown> & {
    channelId: string;
    title: string;
    description?: string;
  };
  contentDetails?: { duration?: string };
  status?: Record<string, unknown>;
  etag?: string;
  localizations?: Record<string, unknown>;
};

export async function ownedVideo(
  { api, account }: ChannelToolContext,
  videoID: string,
  part = "snippet",
) {
  const result = await api.data<Page<Video>>("videos", {
    query: { part, id: videoID },
  });
  const video = result.items?.[0];
  if (!video || video.snippet.channelId !== account.channelID)
    throw new Error("Video not found on the selected channel.");
  return video;
}

export function registerVideos(add: RegisterTool) {
  add(
    "list_videos",
    "List uploads from the connected channel, including Shorts and private videos. Pass the returned nextPageToken to continue.",
    paging,
    async (query, { account, api }) => {
      const channels = await api.data<Page<Channel>>("channels", {
        query: { id: account.channelID, part: "contentDetails" },
      });
      const playlistId =
        channels.items?.[0]?.contentDetails?.relatedPlaylists.uploads;
      if (!playlistId)
        throw new Error("YouTube did not return an uploads playlist.");
      const page = await api.data<
        Page<{ contentDetails: { videoId: string } }>
      >("playlistItems", {
        query: { ...query, part: "contentDetails", playlistId },
      });
      const ids = page.items?.map((item) => item.contentDetails.videoId) ?? [];
      const videos = ids.length
        ? await api.data<Page<Video>>("videos", {
            query: { id: ids.join(","), part: videoParts },
          })
        : {};
      const byID = new Map(
        videos.items
          ?.filter((video) => video.snippet.channelId === account.channelID)
          .map((video) => [video.id, video]),
      );
      return {
        items: ids.flatMap((videoID) => byID.get(videoID) ?? []),
        nextPageToken: page.nextPageToken,
      };
    },
  );
  add(
    "get_video",
    "Read video or Short metadata, statistics, and optional upload processing status.",
    { videoId: id, includeProcessing: z.boolean().default(false) },
    ({ videoId, includeProcessing }, context) =>
      ownedVideo(
        context,
        videoId,
        includeProcessing
          ? `${videoParts},processingDetails,fileDetails`
          : videoParts,
      ),
  );

  add(
    "upload_video",
    "Upload a video or Short with metadata and optional manual chapters and hashtags. YouTube classifies eligible square or vertical uploads up to 3 minutes as Shorts. Requires approval.",
    {
      path,
      snippet,
      ...descriptionAdditions,
      status,
      notifySubscribers: z.boolean().default(false),
      localizations: localizations.optional(),
      recordingDetails: z
        .strictObject({ recordingDate: z.iso.datetime({ offset: true }) })
        .optional(),
      ...common,
    },
    async (
      { path, notifySubscribers, chapters, hashtags, ...metadata },
      context,
    ) => {
      if (
        metadata.status.publishAt &&
        (metadata.status.privacyStatus !== "private" ||
          Date.parse(metadata.status.publishAt) <= Date.now())
      ) {
        throw new Error("Schedule a private video at a future time.");
      }
      if (chapters || hashtags) {
        metadata.snippet.description = formatDescription(
          metadata.snippet.description,
          metadata.snippet.title,
          { chapters, hashtags },
        );
      }
      const file = await mediaPath(path);
      const parts = Object.keys(metadata)
        .filter((part) => metadata[part as keyof typeof metadata] !== undefined)
        .join(",");
      await context.approve({ path: file, notifySubscribers, ...metadata });
      return context.api.video(file, parts, metadata, notifySubscribers);
    },
  );

  add(
    "update_video",
    "Patch video or Short metadata, including optional manual chapters and hashtags. Omitted fields are preserved. Set publishAt to null to clear scheduling, or use a future time on a private video. Requires approval.",
    {
      videoId: id,
      snippet: snippet.partial().optional(),
      ...descriptionAdditions,
      status: status
        .partial()
        .extend({
          publishAt: status.shape.publishAt.unwrap().nullable().optional(),
        })
        .optional(),
      localizations: localizationPatch.optional(),
      recordingDetails: z
        .strictObject({ recordingDate: z.iso.datetime({ offset: true }) })
        .optional(),
      ...common,
    },
    async ({ videoId, chapters, hashtags, ...changes }, context) => {
      const hasDescriptionAdditions = !!(chapters || hashtags);
      const snippetChanges = hasDescriptionAdditions
        ? (changes.snippet ?? {})
        : changes.snippet;
      changes.snippet = snippetChanges;
      const changed = Object.entries(changes).filter(
        ([part, value]) =>
          value &&
          (Object.keys(value).length > 0 ||
            part === "brandPartner" ||
            (part === "snippet" && hasDescriptionAdditions)),
      );
      const parts = changed.map(([part]) => part);
      if (!parts.length)
        throw new Error("Provide at least one metadata change.");
      const video = await ownedVideo(
        context,
        videoId,
        [
          ...new Set([
            "snippet",
            ...parts,
            ...(chapters ? ["contentDetails"] : []),
          ]),
        ].join(","),
      );
      if (hasDescriptionAdditions && snippetChanges) {
        snippetChanges.description = formatDescription(
          snippetChanges.description ?? video.snippet.description ?? "",
          snippetChanges.title ?? video.snippet.title,
          { chapters, hashtags },
          video.contentDetails?.duration,
        );
      }
      const body: Record<string, unknown> = {
        id: videoId,
        ...Object.fromEntries(changed),
      };
      if (body.snippet)
        body.snippet = {
          ...selectFields(video.snippet, snippet.shape),
          ...changes.snippet,
        };
      if (body.status) {
        const next = {
          ...selectFields(video.status, status.shape),
          ...changes.status,
        };
        if (
          changes.status?.publishAt &&
          (next.privacyStatus !== "private" ||
            Date.parse(changes.status.publishAt) <= Date.now())
        ) {
          throw new Error("Schedule a private video at a future time.");
        }
        if (next.publishAt === null || next.privacyStatus !== "private")
          delete next.publishAt;
        body.status = next;
      }
      if (changes.localizations && body.localizations)
        body.localizations = mergeLocalizations(
          video.localizations,
          changes.localizations,
        );
      await context.approve({
        videoId,
        title: video.snippet.title,
        changes: Object.fromEntries(changed),
      });
      return context.api.data("videos", {
        method: "PUT",
        query: { part: parts.join(",") },
        body,
        etag: video.etag,
      });
    },
  );

  add(
    "delete_video",
    "Permanently delete a video or Short from the selected channel. Requires approval.",
    { videoId: id },
    async ({ videoId }, context) => {
      const video = await ownedVideo(context, videoId);
      await context.approve({ videoId, title: video.snippet.title });
      await context.api.data("videos", {
        method: "DELETE",
        query: { id: videoId },
      });
      return { deleted: videoId };
    },
  );

  add(
    "set_thumbnail",
    "Set a custom JPG or PNG thumbnail for a video where YouTube allows custom thumbnails. Requires approval.",
    { videoId: id, path },
    async ({ videoId, path }, context) => {
      const [video, file] = await Promise.all([
        ownedVideo(context, videoId),
        mediaPath(path),
      ]);
      await context.approve({
        videoId,
        title: video.snippet.title,
        path: file,
      });
      return context.api.image(
        "thumbnails/set",
        file,
        { videoId },
        2 * 1024 ** 2,
      );
    },
  );

  add(
    "list_video_categories",
    "List YouTube video category IDs for a region.",
    {
      regionCode: z
        .string()
        .regex(/^[A-Z]{2}$/)
        .default("US"),
    },
    ({ regionCode }, { api }) =>
      api.data("videoCategories", { query: { regionCode, part: "snippet" } }),
  );
}
