import { z } from "zod";
import { mediaPath, type Page } from "./google.js";
import { studioURL } from "./channel.js";
import {
  id,
  paging,
  path,
  type ChannelToolContext,
  type RegisterTool,
} from "./tool.js";

const parts = "snippet,attachments,status,statistics";
const postText = z.string().refine((value) => {
  const length = [...value.trim()].length;
  return length >= 1 && length <= 10_000;
}, "Use 1–10,000 characters after trimming whitespace.");
const pilot =
  "Requires a Google Cloud project approved for the Community Posts API pilot.";
type Post = {
  id: string;
  snippet: { channelId: string; textDisplay?: string };
};

async function posts<T>(context: ChannelToolContext, work: Promise<T>) {
  try {
    return await work;
  } catch (cause) {
    if (
      !(cause instanceof Error) ||
      !/^YouTube API returned (403|404)\b/.test(cause.message)
    )
      throw cause;
    throw new Error(
      `${cause.message}. ${pilot} Studio: ${studioURL(context.account.channelID)}/videos/post`,
    );
  }
}

export async function ownedPost(context: ChannelToolContext, postId: string) {
  const result = await posts(
    context,
    context.api.data<Page<Post>>("posts", { query: { part: parts, postId } }),
  );
  const post = result.items?.[0];
  if (!post || post.snippet.channelId !== context.account.channelID)
    throw new Error("Post not found on the selected channel.");
  return post;
}

export function registerPosts(add: RegisterTool) {
  add(
    "list_posts",
    `List Community Posts, including scheduled and archived posts available to the channel owner. ${pilot}`,
    paging,
    (query, context) =>
      posts(
        context,
        context.api.data("posts", {
          query: {
            ...query,
            part: parts,
            channelId: context.account.channelID,
          },
        }),
      ),
  );
  add(
    "get_post",
    `Read a Community Post and its metadata. ${pilot}`,
    { postId: id },
    ({ postId }, context) => ownedPost(context, postId),
  );
  add(
    "create_post",
    `Publish a text or image Community Post immediately and publicly. Scheduling is not supported. ${pilot} Requires approval.`,
    {
      text: postText.optional(),
      imagePaths: z.array(path).min(1).max(10).optional(),
    },
    async ({ text, imagePaths }, context) => {
      if (!text && !imagePaths)
        throw new Error("Provide post text or at least one image.");
      const files = await Promise.all((imagePaths ?? []).map(mediaPath));
      const channelId = context.account.channelID;
      await context.approve({
        visibility: "Public immediately",
        text,
        imagePaths: files,
      });
      const imageAttachments = [];
      for (const file of files) {
        const upload = await posts(
          context,
          context.api.image<{ imageUploadToken?: string }>(
            "posts/image",
            file,
            { channelId },
            16 * 1024 ** 2,
          ),
        );
        if (!upload.imageUploadToken)
          throw new Error("YouTube did not return a post image token.");
        imageAttachments.push({ uploadToken: upload.imageUploadToken });
      }
      const attachments = imageAttachments.length
        ? { imageAttachments }
        : undefined;
      return posts(
        context,
        context.api.data("posts", {
          method: "POST",
          query: {
            part: attachments ? "snippet,attachments,status" : "snippet,status",
          },
          body: { snippet: { channelId, textDisplay: text }, attachments },
        }),
      );
    },
  );
  add(
    "update_post",
    `Update Community Post text. YouTube does not support editing its images by API. ${pilot} Requires approval.`,
    { postId: id, text: postText },
    async ({ postId, text }, context) => {
      const post = await ownedPost(context, postId);
      await context.approve({
        postId,
        currentText: post.snippet.textDisplay,
        text,
      });
      return posts(
        context,
        context.api.data("posts", {
          method: "PUT",
          query: { part: "snippet,attachments,status" },
          body: { id: postId, snippet: { textDisplay: text } },
        }),
      );
    },
  );
  add(
    "delete_post",
    `Permanently delete a Community Post. ${pilot} Requires approval.`,
    { postId: id },
    async ({ postId }, context) => {
      const post = await ownedPost(context, postId);
      await context.approve({ postId, text: post.snippet.textDisplay });
      await posts(
        context,
        context.api.data("posts", { method: "DELETE", query: { id: postId } }),
      );
      return { deleted: postId };
    },
  );
}
