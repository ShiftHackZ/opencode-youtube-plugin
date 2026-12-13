import { z } from "zod";

const timecodePattern = /^(?:\d{1,3}:)?[0-5]?\d:[0-5]\d$/;
const chapterLinePattern = /^[ \t]*(?:\d{1,3}:)?[0-5]?\d:[0-5]\d[ \t]+\S/m;
const hashtagPattern = /(?:^|[\s(])(#[\p{L}\p{M}\p{N}_]+)/gu;

export const videoDescription = z
  .string()
  .regex(/^[^<>]*$/)
  .refine(
    (value) => Buffer.byteLength(value) <= 5000,
    "Use up to 5,000 UTF-8 bytes.",
  );

export const descriptionAdditions = {
  chapters: z
    .array(
      z.strictObject({
        timecode: z
          .string()
          .regex(timecodePattern)
          .describe("MM:SS or H:MM:SS."),
        title: z
          .string()
          .trim()
          .min(1)
          .regex(/^[^\r\n<>]+$/),
      }),
    )
    .min(3)
    .optional()
    .describe(
      "Manual chapters to append. Start at 00:00 and leave at least 10 seconds per chapter. To replace existing chapters, supply the revised base description without the old chapter block.",
    ),
  hashtags: z
    .array(z.string().regex(/^#?[\p{L}\p{M}\p{N}_]+$/u))
    .min(1)
    .max(60)
    .optional()
    .describe(
      "Relevant hashtags to append to the description, with or without #. Existing hashtags are preserved. To remove hashtags, explicitly edit the description.",
    ),
};

type Additions = z.output<z.ZodObject<typeof descriptionAdditions>>;

function timecodeSeconds(timecode: string) {
  return timecode
    .split(":")
    .reduce((seconds, part) => seconds * 60 + Number(part), 0);
}

function durationSeconds(duration = "") {
  const match =
    /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(
      duration,
    );
  if (!match) return undefined;
  const [, days, hours, minutes, seconds] = match;
  return (
    Number(days ?? 0) * 86400 +
    Number(hours ?? 0) * 3600 +
    Number(minutes ?? 0) * 60 +
    Number(seconds ?? 0)
  );
}

export function formatDescription(
  description: string,
  videoTitle: string,
  { chapters, hashtags }: Additions,
  duration?: string,
) {
  const sections = [description];
  if (chapters) {
    const starts = chapters.map(({ timecode }) => timecodeSeconds(timecode));
    if (
      starts[0] !== 0 ||
      starts.slice(1).some((start, index) => start - starts[index] < 10)
    ) {
      throw new Error(
        "Chapters must start at 00:00 and be listed in order at least 10 seconds apart.",
      );
    }
    const total = durationSeconds(duration);
    if (total && total - starts[starts.length - 1] < 10) {
      throw new Error(
        "The last chapter must start at least 10 seconds before the end of the video.",
      );
    }
    const block = chapters
      .map(
        ({ timecode, title }, index) =>
          `${index === 0 ? "00:00" : timecode.padStart(5, "0")} ${title}`,
      )
      .join("\n");
    const lines = `\n${description.replace(/\r\n/g, "\n")}\n`;
    if (!lines.includes(`\n${block}\n`)) {
      if (chapterLinePattern.test(description)) {
        throw new Error(
          "The description already has timestamp lines. To replace chapters, provide the revised description without the old chapter block.",
        );
      }
      sections.push(block);
    }
  }

  if (hashtags) {
    const existing = [
      ...`${videoTitle}\n${sections.join("\n")}`.matchAll(hashtagPattern),
    ];
    const key = (tag: string) => tag.normalize("NFC").toLowerCase();
    const seen = new Set(existing.map((match) => key(match[1])));
    const additions: string[] = [];
    for (const tag of hashtags) {
      const hashtag = tag.startsWith("#") ? tag : `#${tag}`;
      if (seen.has(key(hashtag))) continue;
      seen.add(key(hashtag));
      additions.push(hashtag);
    }
    if (existing.length + additions.length > 60) {
      throw new Error(
        "Use at most 60 hashtags across the video title and description.",
      );
    }
    if (additions.length) sections.push(additions.join(" "));
  }

  return videoDescription.parse(sections.filter(Boolean).join("\n\n"));
}
