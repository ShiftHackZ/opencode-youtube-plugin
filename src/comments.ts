import { z } from "zod";
import type { Page } from "./google.js";
import { ownedPost } from "./posts.js";
import {
  id,
  paging,
  type ChannelToolContext,
  type RegisterTool,
} from "./tool.js";
import { ownedVideo } from "./videos.js";

type Target = { videoId?: string; postId?: string };
type Comment = {
  id: string;
  snippet: Target & {
    channelId: string;
    parentId?: string;
    textDisplay: string;
    authorChannelId?: { value: string };
  };
};
type Thread = {
  snippet: { topLevelComment: Comment };
  replies?: { comments: Comment[] };
};
const target = { videoId: id.optional(), postId: id.optional() };
const text = z.string().refine((value) => {
  const length = [...value.trim()].length;
  return length >= 1 && length <= 10_000;
}, "Use 1–10,000 characters after trimming whitespace.");
const commentQuery = { part: "snippet", textFormat: "plainText" };

async function targetDetails(
  context: ChannelToolContext,
  { videoId, postId }: Target,
) {
  if (!!videoId === !!postId)
    throw new Error("Specify either a video ID or a post ID.");
  if (postId)
    return {
      postId,
      postText: (await ownedPost(context, postId)).snippet.textDisplay,
    };
  return {
    videoId,
    videoTitle: (await ownedVideo(context, videoId!)).snippet.title,
  };
}

async function getComment(context: ChannelToolContext, commentId: string) {
  const result = await context.api.data<Page<Comment>>("comments", {
    query: { ...commentQuery, id: commentId },
  });
  const comment = result.items?.[0];
  if (!comment)
    throw new Error(
      "Comment not found. For held comments use list_comment_threads with heldForReview.",
    );
  if (comment.snippet.channelId !== context.account.channelID)
    throw new Error("Comment is not on the selected channel.");
  return comment;
}

function requireAuthor(context: ChannelToolContext, comment: Comment) {
  if (comment.snippet.authorChannelId?.value !== context.account.channelID) {
    throw new Error(
      "Use moderation for comments from other authors. Only the author can edit or delete a comment.",
    );
  }
}

export function registerComments(add: RegisterTool) {
  add(
    "list_comment_threads",
    "List channel video comments, or comments for one owned video or pilot Community Post. Use list_comment_replies for complete replies.",
    {
      ...target,
      ...paging,
      moderationStatus: z
        .enum(["published", "heldForReview"])
        .default("published"),
    },
    async ({ videoId, postId, ...query }, context) => {
      if (videoId || postId) await targetDetails(context, { videoId, postId });
      return context.api.data("commentThreads", {
        query: {
          ...commentQuery,
          ...query,
          part: "snippet,replies",
          videoId,
          postId,
          allThreadsRelatedToChannelId:
            videoId || postId ? undefined : context.account.channelID,
        },
      });
    },
  );
  add(
    "get_comment",
    "Read a comment by its comment ID, rather than its thread ID.",
    { commentId: id },
    ({ commentId }, context) => getComment(context, commentId),
  );
  add(
    "list_comment_replies",
    "List replies to a top-level comment on the selected channel.",
    { parentId: id, ...paging },
    async ({ parentId, ...query }, context) => {
      await getComment(context, parentId);
      return context.api.data("comments", {
        query: { ...commentQuery, ...query, parentId },
      });
    },
  );

  add(
    "create_comment",
    "Post a top-level comment to a video or pilot Community Post on the selected channel. Requires approval.",
    { ...target, text },
    async ({ text, ...target }, context) => {
      const details = await targetDetails(context, target);
      await context.approve({ ...details, text });
      return context.api.data("commentThreads", {
        method: "POST",
        query: { part: "snippet" },
        body: {
          snippet: {
            channelId: context.account.channelID,
            ...target,
            topLevelComment: { snippet: { textOriginal: text } },
          },
        },
      });
    },
  );
  add(
    "reply_to_comment",
    "Reply to a top-level comment on the selected channel. Requires approval.",
    { parentId: id, text },
    async ({ parentId, text }, context) => {
      const parent = await getComment(context, parentId);
      if (parent.snippet.parentId)
        throw new Error("Use the top-level comment ID as the parent.");
      const details = await targetDetails(context, parent.snippet);
      await context.approve({
        ...details,
        parentId,
        parentText: parent.snippet.textDisplay,
        text,
      });
      return context.api.data("comments", {
        method: "POST",
        query: { part: "snippet" },
        body: { snippet: { parentId, textOriginal: text } },
      });
    },
  );
  add(
    "update_comment",
    "Edit a comment written by the selected channel. Requires approval.",
    { commentId: id, text },
    async ({ commentId, text }, context) => {
      const comment = await getComment(context, commentId);
      requireAuthor(context, comment);
      await context.approve({
        ...(await targetDetails(context, comment.snippet)),
        commentId,
        currentText: comment.snippet.textDisplay,
        text,
      });
      return context.api.data("comments", {
        method: "PUT",
        query: { part: "snippet" },
        body: { id: commentId, snippet: { textOriginal: text } },
      });
    },
  );
  add(
    "delete_comment",
    "Delete a comment written by the selected channel. Use moderation to reject other authors' comments. Requires approval.",
    { commentId: id },
    async ({ commentId }, context) => {
      const comment = await getComment(context, commentId);
      requireAuthor(context, comment);
      await context.approve({
        ...(await targetDetails(context, comment.snippet)),
        commentId,
        text: comment.snippet.textDisplay,
      });
      await context.api.data("comments", {
        method: "DELETE",
        query: { id: commentId },
      });
      return { deleted: commentId };
    },
  );

  add(
    "moderate_comment",
    "Publish, hold, or reject a comment on the selected channel. For a held comment, supply its video or post ID and the same pagination used to find it in the held queue. Requires approval.",
    {
      commentId: id,
      moderationStatus: z.enum(["published", "heldForReview", "rejected"]),
      heldQueueTarget: z.strictObject({ ...target, ...paging }).optional(),
    },
    async ({ commentId, moderationStatus, heldQueueTarget }, context) => {
      let comment: Comment | undefined;
      if (heldQueueTarget) {
        const { pageToken, maxResults, ...target } = heldQueueTarget;
        await targetDetails(context, target);
        const page = await context.api.data<Page<Thread>>("commentThreads", {
          query: {
            ...commentQuery,
            ...target,
            pageToken,
            part: "snippet,replies",
            moderationStatus: "heldForReview",
            maxResults,
          },
        });
        comment = page.items
          ?.flatMap(({ snippet, replies }) => [
            snippet.topLevelComment,
            ...(replies?.comments ?? []),
          ])
          .find(
            ({ id, snippet }) =>
              id === commentId &&
              snippet.channelId === context.account.channelID,
          );
        if (!comment)
          throw new Error(
            "Comment not found in that held queue page. Refresh the queue or moderate it in YouTube Studio.",
          );
      } else {
        comment = await getComment(context, commentId);
      }
      await context.approve({
        ...(await targetDetails(context, comment.snippet)),
        commentId,
        text: comment.snippet.textDisplay,
        moderationStatus,
      });
      await context.api.data("comments/setModerationStatus", {
        method: "POST",
        query: { id: commentId, moderationStatus },
      });
      return { commentId, moderationStatus };
    },
  );
}
