import { z } from "zod";
import { mediaPath, type Channel, type Page } from "./google.js";
import {
  localizationPatch,
  mergeLocalizations,
  path,
  selectFields,
  type ChannelToolContext,
  type RegisterTool,
} from "./tool.js";

const branding = z.strictObject({
  description: z.string().max(1000).optional(),
  country: z
    .string()
    .regex(/^(?:[A-Z]{2})?$/)
    .optional(),
  defaultLanguage: z.string().min(1).optional(),
  keywords: z
    .string()
    .optional()
    .describe(
      "YouTube's space-separated channel keywords. Use an empty string to clear.",
    ),
  trackingAnalyticsAccountId: z.string().optional(),
  unsubscribedTrailer: z.string().optional(),
});

async function getChannel({ account, api }: ChannelToolContext, part: string) {
  const result = await api.data<Page<Channel>>("channels", {
    query: { id: account.channelID, part },
  });
  const channel = result.items?.[0];
  if (!channel || channel.id !== account.channelID)
    throw new Error("YouTube did not return the selected channel.");
  return channel;
}

export function studioURL(channelID: string) {
  return `https://studio.youtube.com/channel/${channelID}`;
}

export function registerChannel(add: RegisterTool) {
  add(
    "get_channel",
    "Read the connected channel's metadata, avatar thumbnails, branding, banner, localizations and statistics.",
    {},
    (input, context) =>
      getChannel(
        context,
        "snippet,brandingSettings,status,localizations,contentDetails,statistics",
      ),
  );

  add(
    "update_channel",
    "Patch channel description, keywords, country, language, trailer, localizations or made-for-kids setting. For title, handle, avatar, and profile links use Studio. Requires approval.",
    {
      branding: branding.optional(),
      localizations: localizationPatch.optional(),
      selfDeclaredMadeForKids: z.boolean().optional(),
    },
    async (
      { branding: changes, localizations, selfDeclaredMadeForKids },
      context,
    ) => {
      const hasBranding = !!changes && Object.keys(changes).length > 0;
      const hasTranslations =
        !!localizations && Object.keys(localizations).length > 0;
      const hasStatus = selfDeclaredMadeForKids !== undefined;
      if (!hasBranding && !hasTranslations && !hasStatus)
        throw new Error("Provide at least one channel change.");
      if (hasBranding && (hasTranslations || hasStatus))
        throw new Error(
          "YouTube requires branding changes in a separate request. Submit branding and other changes separately.",
        );
      const id = context.account.channelID;
      const update = { id } as Record<string, unknown>;
      const part = hasBranding
        ? "brandingSettings"
        : [hasTranslations && "localizations", hasStatus && "status"]
            .filter(Boolean)
            .join(",");
      const current = await getChannel(context, `snippet,${part}`);
      if (hasBranding) {
        update.brandingSettings = {
          channel: {
            ...selectFields(current.brandingSettings?.channel, branding.shape),
            ...changes,
          },
        };
      }
      if (hasTranslations)
        update.localizations = mergeLocalizations(
          current.localizations,
          localizations,
        );
      if (hasStatus) update.status = { selfDeclaredMadeForKids };
      await context.approve({
        branding: changes,
        localizations,
        selfDeclaredMadeForKids,
      });
      return context.api.data("channels", {
        method: "PUT",
        query: { part },
        body: update,
        etag: current.etag,
      });
    },
  );

  add(
    "set_banner",
    "Upload and set a JPEG or PNG channel banner. YouTube requires 16:9 and at least 2048×1152 pixels. Requires approval.",
    { path },
    async ({ path }, { account, api, approve }) => {
      const file = await mediaPath(path);
      await approve({ path: file });
      return api.image(
        "channelBanners/insert",
        file,
        { channelId: account.channelID },
        6 * 1024 ** 2,
      );
    },
  );

  add(
    "studio_links",
    "Get channel-specific Studio links for customization, Shorts, Community Posts, thumbnail impressions and click-through rate, and title or thumbnail testing.",
    {},
    async (_input, { account }) => ({
      customization: `${studioURL(account.channelID)}/editing`,
      analytics: `${studioURL(account.channelID)}/analytics/tab-overview/period-default`,
      videos: `${studioURL(account.channelID)}/videos/upload`,
      shorts: `${studioURL(account.channelID)}/videos/short`,
      posts: `${studioURL(account.channelID)}/videos/post`,
      publicPosts: `https://www.youtube.com/channel/${account.channelID}/posts`,
    }),
  );
}
