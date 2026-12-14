import { z } from "zod";
import type { Page } from "./google.js";
import {
  id,
  paging,
  type ChannelToolContext,
  type RegisterTool,
} from "./tool.js";

const playlistParts = "snippet,status,contentDetails,localizations";
const metadata = z.strictObject({
  title: z
    .string()
    .trim()
    .min(1)
    .regex(/^[^<>]+$/)
    .refine((value) => [...value].length <= 150, "Use up to 150 characters.")
    .describe("Playlist title."),
  description: z
    .string()
    .regex(/^[^<>]*$/)
    .refine((value) => [...value].length <= 5000, "Use up to 5,000 characters.")
    .optional()
    .describe("Playlist description. Use an empty string to clear it."),
  defaultLanguage: z
    .string()
    .trim()
    .min(1)
    .max(255)
    .optional()
    .describe(
      "BCP-47 language code for the title and description, such as en.",
    ),
});
const privacyStatus = z
  .enum(["private", "unlisted", "public"])
  .describe("Playlist visibility.");
const position = z
  .uint32()
  .describe(
    "Zero-based position. The first item is 0. Requires manual sorting.",
  );
const playlistId = id.describe("YouTube playlist ID, not a URL.");
const itemId = id.describe(
  "Playlist item ID from list_playlist_items, not a video ID.",
);

type Playlist = {
  etag?: string;
  snippet: {
    channelId: string;
    title: string;
    description?: string;
    defaultLanguage?: string;
  };
  localizations?: Record<string, { title: string; description: string }>;
};
type PlaylistItem = {
  id: string;
  etag?: string;
  snippet: {
    title: string;
    playlistId: string;
    position: number;
    resourceId: { kind: "youtube#video"; videoId: string };
  };
};

async function getPlaylist(
  api: ChannelToolContext["api"],
  playlistID: string,
  part: string,
) {
  const result = await api.data<Page<Playlist>>("playlists", {
    query: { id: playlistID, part },
  });
  const playlist = result.items?.[0];
  if (!playlist) throw new Error("Playlist not found or not accessible.");
  return playlist;
}

async function ownedPlaylist(
  { api, account }: ChannelToolContext,
  playlistID: string,
  part = "snippet",
) {
  const playlist = await getPlaylist(api, playlistID, part);
  if (playlist.snippet.channelId !== account.channelID)
    throw new Error("Playlist is not owned by the selected channel.");
  return playlist;
}

async function ownedPlaylistItem(
  context: ChannelToolContext,
  playlistID: string,
  itemID: string,
) {
  const playlist = await ownedPlaylist(context, playlistID);
  const result = await context.api.data<Page<PlaylistItem>>("playlistItems", {
    query: { id: itemID, part: "snippet" },
  });
  const item = result.items?.[0];
  if (!item || item.snippet.playlistId !== playlistID)
    throw new Error("Item not found in the selected playlist.");
  return { playlist, item };
}

export function registerPlaylists(add: RegisterTool) {
  add(
    "list_playlists",
    "List playlists owned by the selected channel, including private and unlisted playlists. Pass nextPageToken to continue.",
    paging,
    (query, { api }) =>
      api.data("playlists", {
        query: { ...query, part: playlistParts, mine: true },
      }),
  );
  add(
    "search_playlists",
    "Search public YouTube playlists. Results contain id.playlistId. For private or unlisted playlists on your channel, use list_playlists.",
    {
      q: z.string().trim().min(1).max(500).describe("Playlist search terms."),
      channelId: id
        .optional()
        .describe("Restrict results to this uploader channel ID."),
      ...paging,
    },
    (query, { api }) =>
      api.data("search", {
        query: { ...query, part: "snippet", type: "playlist" },
      }),
  );
  add(
    "get_playlist",
    "Read playlist metadata, language, visibility, translations, and video count for a playlist accessible to the selected channel.",
    { playlistId },
    ({ playlistId }, { api }) => getPlaylist(api, playlistId, playlistParts),
  );
  add(
    "list_playlist_items",
    "List videos in playlist order with their positions and playlist item IDs. Pass nextPageToken to continue.",
    { playlistId, ...paging },
    (query, { api }) =>
      api.data("playlistItems", {
        query: { ...query, part: "snippet,contentDetails,status" },
      }),
  );
  add(
    "create_playlist",
    "Create a playlist on the selected channel. Visibility defaults to private. Requires approval.",
    { ...metadata.shape, privacyStatus: privacyStatus.default("private") },
    async ({ privacyStatus, ...snippet }, { api, approve }) => {
      const status = { privacyStatus };
      await approve({ snippet, status });
      return api.data("playlists", {
        method: "POST",
        query: { part: "snippet,status" },
        body: { snippet, status },
      });
    },
  );
  add(
    "update_playlist",
    "Edit the title, description, language, or visibility of an owned playlist. Preserves omitted fields and existing translations. Requires approval.",
    {
      playlistId,
      ...metadata.partial().shape,
      privacyStatus: privacyStatus.optional(),
    },
    async ({ playlistId, privacyStatus, ...changes }, context) => {
      if (
        privacyStatus === undefined &&
        Object.values(changes).every((value) => value === undefined)
      )
        throw new Error("Provide at least one playlist change.");
      const playlist = await ownedPlaylist(
        context,
        playlistId,
        "snippet,localizations",
      );
      const snippet = {
        title: changes.title ?? playlist.snippet.title,
        description: changes.description ?? playlist.snippet.description,
        defaultLanguage:
          changes.defaultLanguage ?? playlist.snippet.defaultLanguage,
      };
      const status =
        privacyStatus === undefined ? undefined : { privacyStatus };
      const localizations = Object.keys(playlist.localizations ?? {}).length
        ? playlist.localizations
        : undefined;
      const parts = ["snippet"];
      if (status) parts.push("status");
      // YouTube clears existing translations if they are omitted from the update.
      if (localizations) parts.push("localizations");
      await context.approve({
        playlistId,
        playlistTitle: playlist.snippet.title,
        changes: { ...changes, privacyStatus },
      });
      return context.api.data("playlists", {
        method: "PUT",
        query: { part: parts.join(",") },
        body: { id: playlistId, snippet, status, localizations },
        etag: playlist.etag,
      });
    },
  );
  add(
    "add_playlist_item",
    "Add a video to an owned playlist. Omit position to use the playlist's default ordering. Requires approval.",
    { playlistId, videoId: id, position: position.optional() },
    async ({ playlistId, videoId, position }, context) => {
      const playlist = await ownedPlaylist(context, playlistId);
      await context.approve({
        playlistId,
        playlistTitle: playlist.snippet.title,
        videoId,
        position,
      });
      return context.api.data("playlistItems", {
        method: "POST",
        query: { part: "snippet" },
        body: {
          snippet: {
            playlistId,
            resourceId: { kind: "youtube#video", videoId },
            position,
          },
        },
      });
    },
  );
  add(
    "move_playlist_item",
    "Move an item in an owned, manually sorted playlist to a zero-based position. Requires approval.",
    { playlistId, itemId, position },
    async ({ playlistId, itemId, position }, context) => {
      const { playlist, item } = await ownedPlaylistItem(
        context,
        playlistId,
        itemId,
      );
      if (item.snippet.position === position) return item;
      await context.approve({
        playlistId,
        playlistTitle: playlist.snippet.title,
        itemId,
        videoId: item.snippet.resourceId.videoId,
        title: item.snippet.title,
        fromPosition: item.snippet.position,
        toPosition: position,
      });
      return context.api.data("playlistItems", {
        method: "PUT",
        query: { part: "snippet" },
        body: {
          id: itemId,
          snippet: {
            playlistId,
            resourceId: item.snippet.resourceId,
            position,
          },
        },
        etag: item.etag,
      });
    },
  );
  add(
    "remove_playlist_item",
    "Remove an item from an owned playlist without deleting the video. Requires approval.",
    { playlistId, itemId },
    async ({ playlistId, itemId }, context) => {
      const { playlist, item } = await ownedPlaylistItem(
        context,
        playlistId,
        itemId,
      );
      await context.approve({
        playlistId,
        playlistTitle: playlist.snippet.title,
        itemId,
        videoId: item.snippet.resourceId.videoId,
        title: item.snippet.title,
      });
      await context.api.data("playlistItems", {
        method: "DELETE",
        query: { id: itemId },
      });
      return { removed: itemId, playlistId };
    },
  );
}
