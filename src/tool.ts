import { z } from "zod";
import type { google } from "./google.js";
import type { Account } from "./rpc.js";

export const id = z
  .string()
  .regex(/^[\w.-]+$/)
  .max(200)
  .describe("YouTube resource ID, not a URL.");
export const path = z
  .string()
  .min(1)
  .max(4096)
  .describe("Absolute file path on the OpenCode server.");
export const pageToken = z
  .string()
  .min(1)
  .max(4096)
  .optional()
  .describe("Next page token returned by YouTube.");
export const maxResults = z
  .number()
  .int()
  .min(1)
  .max(50)
  .default(20)
  .describe("Number of results in this page.");
export const paging = { pageToken, maxResults };
export const localization = z.strictObject({
  title: z.string(),
  description: z.string(),
});
export const localizations = z.record(
  z.string().regex(/^[A-Za-z0-9_-]+$/),
  localization,
);

export type ChannelToolContext = {
  api: ReturnType<typeof google>;
  account: Account;
  approve: (details: object) => Promise<void>;
};
export type RegisterTool = <S extends z.ZodRawShape>(
  name: string,
  description: string,
  shape: S,
  run: (
    input: z.output<z.ZodObject<S>>,
    context: ChannelToolContext,
  ) => Promise<unknown>,
) => void;

export function selectFields(
  source: Record<string, unknown> | undefined,
  mask: object,
) {
  return Object.fromEntries(
    Object.keys(mask)
      .filter((key) => source?.[key] !== undefined)
      .map((key) => [key, source?.[key]]),
  );
}

export function mergeLocalizations(
  current: Record<string, unknown> | undefined,
  changes: Record<string, unknown>,
) {
  const merged = { ...current };
  for (const [language, value] of Object.entries(changes)) {
    if (value === null) delete merged[language];
    else merged[language] = value;
  }
  return merged;
}

export const localizationPatch = z
  .record(localizations.keyType, localization.nullable())
  .describe(
    "Changes keyed by language code. Use null to remove that translation.",
  );
