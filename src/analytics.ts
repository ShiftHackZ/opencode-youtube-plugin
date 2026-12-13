import { z } from "zod";
import type { Page } from "./google.js";
import {
  id,
  pageToken,
  type ChannelToolContext,
  type RegisterTool,
} from "./tool.js";

const groupId = id.describe("YouTube Analytics group ID.");
const title = z.string().min(1).max(100);
const dateRange = { startDate: z.iso.date(), endDate: z.iso.date() };
type Group = { id: string; snippet: { title: string } };
type GroupItem = { id: string; resource: { id: string; kind: string } };

function queryReport(
  { account, api }: ChannelToolContext,
  query: { startDate: string; endDate: string; metrics: string } & Record<
    string,
    string | number | undefined
  >,
) {
  if (query.startDate > query.endDate)
    throw new Error("Start date must be on or before end date.");
  return api.analytics("reports", {
    query: { ...query, ids: `channel==${account.channelID}` },
  });
}

async function getGroup({ api }: ChannelToolContext, id: string) {
  const result = await api.analytics<Page<Group>>("groups", { query: { id } });
  const group = result.items?.find((group) => group.id === id);
  if (!group) throw new Error("Analytics group not found on this connection.");
  return group;
}

export function registerAnalytics(add: RegisterTool) {
  add(
    "query_analytics",
    "Read a YouTube Analytics report for the selected channel. Data is read-only. Use supported channel metrics, dimensions, and filters, such as creatorContentType==SHORTS where supported.",
    {
      ...dateRange,
      metrics: z
        .string()
        .regex(/^\w+(,\w+)*$/)
        .describe(
          "Comma-separated metric names, for example views,estimatedMinutesWatched.",
        ),
      dimensions: z
        .string()
        .regex(/^\w+(,\w+)*$/)
        .optional()
        .describe("Comma-separated dimensions, for example day or video."),
      filters: z.string().max(10_000).optional(),
      sort: z
        .string()
        .regex(/^-?\w+(,-?\w+)*$/)
        .optional(),
      startIndex: z.number().int().positive().default(1),
      maxResults: z.number().int().min(1).max(200).default(50),
    },
    (query, context) => queryReport(context, query),
  );
  add(
    "search_terms",
    "Read the top YouTube Search queries that brought viewers to this channel or one of its videos. These are your traffic terms, not platform-wide keyword volumes or rankings.",
    {
      ...dateRange,
      videoId: id.optional(),
      maxResults: z.number().int().min(1).max(25).default(25),
    },
    ({ videoId, ...query }, context) =>
      queryReport(context, {
        ...query,
        dimensions: "insightTrafficSourceDetail",
        metrics: "views,engagedViews,estimatedMinutesWatched",
        filters: `insightTrafficSourceType==YT_SEARCH${videoId ? `;video==${videoId}` : ""}`,
        sort: "-views",
      }),
  );
  add(
    "list_analytics_groups",
    "List Analytics groups owned by the selected channel.",
    { pageToken },
    (query, { api }) =>
      api.analytics("groups", { query: { ...query, mine: true } }),
  );
  add(
    "get_analytics_group",
    "Read Analytics group metadata and its items.",
    { groupId },
    async ({ groupId }, context) => {
      const group = await getGroup(context, groupId);
      const members = await context.api.analytics<Page<GroupItem>>(
        "groupItems",
        { query: { groupId } },
      );
      return { group, items: members.items ?? [] };
    },
  );
  add(
    "create_analytics_group",
    "Create an empty YouTube Analytics group for the selected channel. Requires approval.",
    { title },
    async ({ title }, { api, approve }) => {
      await approve({ title });
      return api.analytics("groups", {
        method: "POST",
        body: { snippet: { title } },
      });
    },
  );
  add(
    "update_analytics_group",
    "Rename a YouTube Analytics group. Requires approval.",
    { groupId, title },
    async ({ groupId, title }, context) => {
      const group = await getGroup(context, groupId);
      await context.approve({
        groupId,
        currentTitle: group.snippet.title,
        title,
      });
      return context.api.analytics("groups", {
        method: "PUT",
        body: { id: groupId, snippet: { title } },
      });
    },
  );
  add(
    "delete_analytics_group",
    "Delete a YouTube Analytics group without deleting the underlying content. Requires approval.",
    { groupId },
    async ({ groupId }, context) => {
      const group = await getGroup(context, groupId);
      await context.approve({ groupId, title: group.snippet.title });
      await context.api.analytics("groups", {
        method: "DELETE",
        query: { id: groupId },
      });
      return { deleted: groupId };
    },
  );
  add(
    "add_analytics_group_item",
    "Add an owned video or playlist to a YouTube Analytics group. Requires approval.",
    {
      groupId,
      resourceId: id,
      kind: z.enum(["youtube#video", "youtube#playlist"]),
    },
    async ({ groupId, resourceId, kind }, context) => {
      const group = await getGroup(context, groupId);
      const resource = await context.api.data<
        Page<{ snippet: { channelId: string; title: string } }>
      >(kind === "youtube#video" ? "videos" : "playlists", {
        query: { id: resourceId, part: "snippet" },
      });
      const snippet = resource.items?.[0]?.snippet;
      if (!snippet || snippet.channelId !== context.account.channelID)
        throw new Error("Resource not found on the selected channel.");
      await context.approve({
        groupId,
        groupTitle: group.snippet.title,
        resourceId,
        kind,
        title: snippet.title,
      });
      const item = await context.api.analytics<GroupItem | object>(
        "groupItems",
        {
          method: "POST",
          body: { groupId, resource: { id: resourceId, kind } },
        },
      );
      return "id" in item
        ? item
        : { alreadyIncluded: true, groupId, resourceId };
    },
  );
  add(
    "remove_analytics_group_item",
    "Remove a membership from a YouTube Analytics group. Use the group item's ID, not its video or playlist ID. Requires approval.",
    { groupId, itemId: id },
    async ({ groupId, itemId }, context) => {
      const group = await getGroup(context, groupId);
      const members = await context.api.analytics<Page<GroupItem>>(
        "groupItems",
        { query: { groupId } },
      );
      const item = members.items?.find((item) => item.id === itemId);
      if (!item)
        throw new Error("Item not found in the selected Analytics group.");
      await context.approve({
        groupId,
        groupTitle: group.snippet.title,
        itemId,
        resource: item.resource,
      });
      await context.api.analytics("groupItems", {
        method: "DELETE",
        query: { id: itemId },
      });
      return { removed: itemId };
    },
  );
}
