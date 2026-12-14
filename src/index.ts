import { randomBytes } from "node:crypto";
import { Plugin } from "@opencode/plugin";
import { z } from "zod";
import { registerAnalytics } from "./analytics.js";
import { registerCaptions } from "./captions.js";
import { registerChannel } from "./channel.js";
import { registerComments } from "./comments.js";
import { google, verifyChannel } from "./google.js";
import {
  authorizeGoogle,
  googleClientSchema,
  methodID,
  refreshGoogle,
  revokeGoogle,
} from "./oauth.js";
import { registerPlaylists } from "./playlists.js";
import { registerPosts } from "./posts.js";
import {
  accountList,
  aliasSchema,
  googleClientIntegrationID,
  pluginID,
  YouTubeAccounts,
  type Account,
} from "./rpc.js";
import type { RegisterTool } from "./tool.js";
import { registerVideos } from "./videos.js";

const storageKey = "accounts";
const writeAction = "youtube_write";
const stateKey = Symbol.for(`${pluginID}.accounts.v1`);
type State = {
  accounts: Account[];
  queue: Promise<void>;
  registries: Set<() => Promise<void>>;
};
const host = globalThis as typeof globalThis & { [stateKey]?: State };
const state = (host[stateKey] ??= {
  accounts: [],
  queue: Promise.resolve(),
  registries: new Set(),
});

function serialize<T>(work: () => Promise<T>): Promise<T> {
  const result = state.queue.then(work);
  state.queue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

export default Plugin.define({
  id: pluginID,
  setup(ctx) {
    return serialize(async () => {
      state.accounts = accountList.parse(
        (await ctx.storage.get(storageKey)) ?? [],
      );
      const lifetime = new AbortController();

      async function connectionFor(account: Account) {
        return ctx.integration.connection.active(account.name);
      }

      async function getGoogleClient() {
        const connection = await ctx.integration.connection.active(
          googleClientIntegrationID,
        );
        if (connection?.type !== "credential" || connection.method !== "key")
          return;
        const credential = await ctx.integration.connection.resolve(connection);
        if (
          credential?.type !== "key" ||
          credential.metadata?.hasConsented !== true
        )
          return;
        return googleClientSchema.safeParse({
          clientID: credential.metadata.clientID,
          clientSecret: credential.key,
        }).data;
      }

      async function getCredential(account: Account) {
        const active = await connectionFor(account);
        if (
          active?.type !== "credential" ||
          active.status?.status === "needs_auth"
        ) {
          throw new Error(
            `Connect YouTube channel "${account.alias}" in Settings > YouTube.`,
          );
        }
        const credential = await ctx.integration.connection.resolve(active);
        if (
          credential?.type !== "oauth" ||
          credential.methodID !== methodID ||
          credential.metadata?.channelID !== account.channelID ||
          credential.expires <= Date.now()
        ) {
          throw new Error(
            `YouTube authorization for "${account.alias}" is unavailable. Disconnect and sign in again in Settings > YouTube.`,
          );
        }
        return { active, credential };
      }

      await ctx.integration.transform((editor) => {
        editor.update(googleClientIntegrationID, (integration) => {
          integration.name = "YouTube: Google Cloud app";
        });
        for (const account of state.accounts) {
          editor.update(account.name, (integration) => {
            integration.name = `YouTube: ${account.alias}`;
          });
          editor.method.update({
            integrationID: account.name,
            method: {
              id: methodID,
              type: "oauth",
              label: "Sign in with Google from Settings > YouTube",
            },
            authorize: async () => {
              const client = await getGoogleClient();
              if (!client)
                throw new Error(
                  "Set up the Google Cloud app in Settings > YouTube first.",
                );
              return authorizeGoogle(
                client,
                account.channelID,
                lifetime.signal,
              );
            },
            refresh: refreshGoogle,
            revoke: revokeGoogle,
            label: ({ metadata }) =>
              typeof metadata?.channelTitle === "string"
                ? metadata.channelTitle
                : undefined,
          });
        }
      });

      await ctx.permission.hook("evaluate", (event) => {
        if (event.action !== writeAction || event.effect === "deny") return;
        event.effect = "ask";
        event.message = `Approve this YouTube change?\n${event.resources.join("\n")}`;
      });

      await ctx.tool.transform((editor) => {
        const options = { namespace: "youtube", codemode: true };
        editor.namespace({
          name: "youtube",
          description:
            "Manage independently authorized YouTube channels by alias.",
        });
        editor.add({
          name: "list_channels",
          description:
            "List configured YouTube channel aliases, channel IDs and connection status. Ask which channel to use when ambiguous.",
          input: z.toJSONSchema(z.strictObject({}), { io: "input" }),
          options,
          execute: async () => ({
            content: JSON.stringify(
              await Promise.all(
                state.accounts.map(async (account) => {
                  const connection = await connectionFor(account);
                  return {
                    alias: account.alias,
                    channelId: account.channelID,
                    title:
                      connection?.type === "credential"
                        ? connection.label
                        : undefined,
                    isEnabled: account.isEnabled,
                    isConnected:
                      connection?.type === "credential" &&
                      connection.status?.status !== "needs_auth",
                  };
                }),
              ),
            ),
          }),
        });

        const add: RegisterTool = (name, description, shape, run) => {
          const schema = z.strictObject({
            ...shape,
            alias: aliasSchema.describe("Exact alias from list_channels."),
          });
          editor.add({
            name,
            description,
            input: z.toJSONSchema(schema, { io: "input" }),
            options,
            execute: async (input, call) => {
              const { alias, ...args } = schema.parse(input) as {
                alias: string;
              } & Record<string, unknown>;
              const account = state.accounts.find(
                (item) => item.alias === alias && item.isEnabled,
              );
              if (!account)
                throw new Error(
                  `YouTube channel "${alias}" is not configured or is disabled.`,
                );
              const { active, credential } = await getCredential(account);
              const api = google(credential.access, call.signal);
              const result = await run(args as Parameters<typeof run>[0], {
                account,
                api,
                approve: async (details) => {
                  await ctx.permission.assert({
                    sessionID: call.sessionID,
                    agent: call.agent,
                    source: {
                      type: "tool",
                      messageID: call.messageID,
                      id: call.id,
                    },
                    action: writeAction,
                    save: [],
                    resources: [
                      `${name} · ${alias} (${active.label}, ${account.channelID})`,
                      JSON.stringify(details, null, 2),
                    ],
                  });
                  const current = state.accounts.find(
                    ({ name }) => name === account.name,
                  );
                  const connection = current?.isEnabled
                    ? await connectionFor(current)
                    : undefined;
                  if (
                    connection?.type !== "credential" ||
                    connection.id !== active.id
                  ) {
                    throw new Error(
                      "The YouTube connection changed while awaiting approval. Try again.",
                    );
                  }
                  await verifyChannel(api, account.channelID);
                },
              });
              return { content: JSON.stringify(result) };
            },
          });
        };
        registerChannel(add);
        registerVideos(add);
        registerPlaylists(add);
        registerCaptions(add);
        registerPosts(add);
        registerComments(add);
        registerAnalytics(add);
      });

      await ctx.session.hook("context", (event) => {
        const aliases = state.accounts.filter(({ isEnabled }) => isEnabled);
        if (!aliases.length) return;
        event.system.push({
          type: "text",
          text: [
            `YouTube channel aliases: ${aliases.map(({ alias, channelID }) => `${alias} (${channelID})`).join(", ")}.`,
            "Always select the intended YouTube channel alias. If multiple channels could match, ask the user. Never substitute another channel if the requested one is unavailable.",
            "Only change YouTube data when explicitly requested. Show the exact proposed changes. After an uncertain or timed-out write, check YouTube before retrying.",
            "For YouTube SEO, use channel search terms as evidence, suggest relevant metadata, and use real caption cues or user-provided timestamps for chapters. Never invent timecodes, traffic, or rankings.",
            "Reports are read-only. Use Studio links for unsupported features, including avatar and profile link edits. Community Posts and their comments require an approved Google Cloud pilot project.",
            "The public API does not expose the official series setting, end screens, or info cards. For an official series, link to the playlist (https://www.youtube.com/playlist?list=PLAYLIST_ID) and its playlist settings. For end screens and cards, link to the video's Studio page (https://studio.youtube.com/video/VIDEO_ID/edit) and point to Editor. Description links can be updated with update_video.",
          ].join("\n"),
        });
      });

      const reload = () => ctx.integration.reload();
      const registration = await ctx.rpc.register(YouTubeAccounts, {
        list: async () => ({
          hasGoogleClient: !!(await getGoogleClient()),
          accounts: await Promise.all(
            state.accounts.map(async (account) => {
              const connection = await connectionFor(account);
              return connection?.type === "credential"
                ? { ...account, identity: connection.label }
                : account;
            }),
          ),
        }),
        add: (input, rpc) =>
          serialize(async () => {
            if (state.accounts.some(({ alias }) => alias === input.alias))
              return rpc.error(
                "account_error",
                "That alias already exists.",
                {},
              );
            if (
              state.accounts.some(
                ({ channelID }) => channelID === input.channelID,
              )
            )
              return rpc.error(
                "account_error",
                "That channel already has a connection.",
                {},
              );
            const account = {
              ...input,
              name: `youtube-channel-${randomBytes(12).toString("hex")}`,
              isEnabled: true,
            };
            await save([...state.accounts, account], true);
            return account;
          }),
        enable: ({ name, isEnabled }, rpc) =>
          serialize(async () => {
            if (!state.accounts.some((account) => account.name === name))
              return rpc.error(
                "account_error",
                "This channel was removed.",
                {},
              );
            await save(
              state.accounts.map((account) =>
                account.name === name ? { ...account, isEnabled } : account,
              ),
              false,
            );
            return {};
          }),
        remove: ({ name }, rpc) =>
          serialize(async () => {
            const account = state.accounts.find((item) => item.name === name);
            if (account && (await connectionFor(account)))
              return rpc.error(
                "account_error",
                "Disconnect this channel before removing it.",
                {},
              );
            await save(
              state.accounts.filter((item) => item.name !== name),
              true,
            );
            return {};
          }),
      });

      async function save(accounts: Account[], inventoryChanged: boolean) {
        await ctx.storage.set(storageKey, accounts);
        state.accounts = accounts;
        try {
          if (inventoryChanged) {
            const registries = [...state.registries];
            const results = await Promise.allSettled(
              registries.map((reconcile) => reconcile()),
            );
            if (
              results.some(
                (result, index) =>
                  result.status === "rejected" &&
                  state.registries.has(registries[index]),
              )
            ) {
              throw new Error(
                "Channel changes were saved. Use /reload to refresh all YouTube connections.",
              );
            }
          }
        } finally {
          await registration.events.emit("changed", {}).catch(() => undefined);
        }
      }

      state.registries.add(reload);
      return () => {
        lifetime.abort();
        state.registries.delete(reload);
      };
    });
  },
});
