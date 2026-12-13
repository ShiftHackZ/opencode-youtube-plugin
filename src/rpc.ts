import { Rpc } from "@opencode/plugin/rpc";
import { z } from "zod";

export const pluginID = "opencode-youtube-plugin";
export const googleClientIntegrationID = "youtube-google-oauth-client";
export const aliasHint =
  "Use 2–24 lowercase letters, numbers, or hyphens, starting with a letter.";
export const aliasSchema = z
  .string()
  .regex(/^[a-z][a-z0-9-]{1,23}$/, aliasHint);
export const channelIDSchema = z
  .string()
  .regex(/^UC[\w-]{22}$/, "Enter the channel ID beginning with UC.");
export const clientIDSchema = z
  .string()
  .trim()
  .regex(/^[\w-]+\.apps\.googleusercontent\.com$/);
export const clientSecretSchema = z
  .string()
  .trim()
  .regex(/^[\w-]+$/);

const account = z.strictObject({
  alias: aliasSchema,
  channelID: channelIDSchema,
  name: z.string().regex(/^youtube-channel-[a-f0-9]{24}$/),
  isEnabled: z.boolean(),
});
export type Account = z.infer<typeof account>;
export const accountList = z.array(account);
const empty = z.strictObject({});
const accountName = account.pick({ name: true });
const errors = { account_error: empty };

export const YouTubeAccounts = Rpc.define({
  id: pluginID,
  methods: {
    list: {
      input: empty,
      output: z.strictObject({
        hasGoogleClient: z.boolean(),
        accounts: z.array(account.extend({ identity: z.string().optional() })),
      }),
    },
    add: {
      input: account.pick({ alias: true, channelID: true }),
      output: account,
      errors,
    },
    enable: {
      input: accountName.extend({ isEnabled: z.boolean() }),
      output: empty,
      errors,
    },
    remove: { input: accountName, output: empty, errors },
  },
  events: { changed: { schema: empty } },
});
