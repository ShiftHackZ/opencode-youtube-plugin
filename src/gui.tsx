import { Command, Plugin, SettingsPage, usePlugin } from "@opencode/plugin/gui";
import { createResource, createSignal, For, onCleanup, Show } from "solid-js";
import { GoogleClientSettings } from "./google-client.js";
import {
  aliasHint,
  aliasSchema,
  channelIDSchema,
  YouTubeAccounts,
  type Account,
} from "./rpc.js";
import { SignIn } from "./sign-in.js";
import logo from "./youtube.svg?raw";

const title = "YouTube";
const settingsID = "youtube-accounts";
const youtubeTerms = "https://www.youtube.com/t/terms";
const googlePrivacy = "https://policies.google.com/privacy";
const googlePermissions = "https://myaccount.google.com/permissions";

function PrivacyPolicy() {
  const ctx = usePlugin();
  return (
    <ctx.ui.Dialog title="YouTube plugin privacy policy and terms">
      <p>
        This plugin uses YouTube API Services. By using it, you agree to the
        YouTube Terms of Service.
      </p>
      <p>
        OpenCode stores channel aliases and IDs, OAuth client credentials, and
        tokens locally. YouTube receives requests for the channel, uploads,
        posts, comments, and analytics you use. The plugin sends tool results
        and action details into the OpenCode session, where the selected AI
        provider and OpenCode history may receive them. It has no separate data
        service.
      </p>
      <p>
        Disconnect to revoke access and remove the saved credential. Remove the
        channel to delete its alias and ID. Delete the OpenCode session to
        remove its tool history.
      </p>
      <ctx.ui.Button onClick={() => ctx.system.openExternal(youtubeTerms)}>
        YouTube Terms of Service
      </ctx.ui.Button>
      <ctx.ui.Button onClick={() => ctx.system.openExternal(googlePrivacy)}>
        Google Privacy Policy
      </ctx.ui.Button>
      <ctx.ui.Button onClick={() => ctx.system.openExternal(googlePermissions)}>
        Manage Google access
      </ctx.ui.Button>
      <ctx.ui.Button
        onClick={() => ctx.system.openExternal("https://moroz.cc")}
      >
        Contact the developer
      </ctx.ui.Button>
    </ctx.ui.Dialog>
  );
}

function YouTubeSettings() {
  const ctx = usePlugin();
  const ui = ctx.ui;
  const rpc = () => ctx.client.rpc(YouTubeAccounts);
  const [alias, setAlias] = createSignal("");
  const [channelID, setChannelID] = createSignal("");
  const [isBusy, setIsBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const [view, { refetch }] = createResource(async () => {
    try {
      return await rpc().list({});
    } catch {
      setError("Could not load YouTube connections. Refresh to try again.");
      return undefined;
    }
  });
  onCleanup(
    rpc().events.on("changed", () => {
      void refetch();
    }),
  );
  const showPolicy = () => ctx.dialogs.open(() => <PrivacyPolicy />);

  async function run(action: () => Promise<void>) {
    if (isBusy()) return;
    setIsBusy(true);
    setError("");
    try {
      await action();
    } catch (cause) {
      if (
        cause &&
        typeof cause === "object" &&
        "type" in cause &&
        cause.type === "account_error" &&
        "message" in cause &&
        typeof cause.message === "string"
      )
        setError(cause.message);
      else
        setError(
          "Could not complete the YouTube connection change. Refresh and try again.",
        );
    } finally {
      setIsBusy(false);
      void refetch();
    }
  }

  function signIn(account: Account) {
    ctx.dialogs.open((dialog) => (
      <SignIn
        account={account}
        onDone={() => {
          dialog.close();
          void refetch();
        }}
      />
    ));
  }

  function add() {
    if (!view()?.hasGoogleClient) return;
    const chosenAlias = aliasSchema.safeParse(alias().trim().toLowerCase());
    const channel = channelIDSchema.safeParse(channelID().trim());
    if (!chosenAlias.success || !channel.success) {
      setError(
        chosenAlias.success
          ? "Enter a YouTube channel ID beginning with UC."
          : aliasHint,
      );
      return;
    }
    void run(async () => {
      const account = await rpc().add({
        alias: chosenAlias.data,
        channelID: channel.data,
      });
      setAlias("");
      setChannelID("");
      signIn(account);
    });
  }

  async function disconnect(account: Account) {
    if (
      !(await ctx.dialogs.confirm({
        title: `Disconnect ${account.alias}?`,
        description:
          "Revoke Google authorization and remove the saved YouTube credential. This keeps the channel alias.",
        confirm: "Disconnect",
        danger: true,
      }))
    )
      return;
    await run(async () => {
      const { data } = await ctx.client.integration.get({
        integrationID: account.name,
      });
      for (const connection of data.connections) {
        if (connection.type === "credential")
          await ctx.client.credential.remove({ credentialID: connection.id });
      }
    });
  }

  async function remove(account: Account) {
    if (
      !(await ctx.dialogs.confirm({
        title: `Remove ${account.alias}?`,
        description: "Remove this channel's alias and ID from OpenCode.",
        confirm: "Remove",
        danger: true,
      }))
    )
      return;
    await run(async () => {
      await rpc().remove({ name: account.name });
    });
  }

  return (
    <ui.SettingsLayout
      title={title}
      description="Connect each YouTube channel separately, including channels managed by the same Google account."
      actions={
        <ui.Button
          onClick={() => {
            setError("");
            void refetch();
          }}
        >
          Refresh
        </ui.Button>
      }
    >
      <Show when={view()}>
        {(data) => (
          <GoogleClientSettings
            hasGoogleClient={data().hasGoogleClient}
            isBusy={isBusy()}
            run={run}
            onShowPolicy={showPolicy}
          />
        )}
      </Show>
      <ui.SettingsSection title="Add a channel">
        <ui.SettingsRow id="add" title="Channel alias" description={aliasHint}>
          <ui.TextInput
            label="Channel alias"
            placeholder="e.g. tutorials"
            value={alias()}
            onInput={setAlias}
            onSubmit={add}
            disabled={isBusy()}
          />
        </ui.SettingsRow>
        <ui.SettingsRow
          title="Channel ID"
          description="Copy the UC… channel ID from YouTube’s advanced account settings."
        >
          <ui.TextInput
            label="Channel ID"
            placeholder="UC…"
            value={channelID()}
            onInput={setChannelID}
            onSubmit={add}
            disabled={isBusy()}
          />
        </ui.SettingsRow>
        <ui.SettingsRow
          title="Google sign-in"
          description={
            view()?.hasGoogleClient
              ? "Opens Google in your browser so you can choose the matching YouTube channel."
              : "Save your Google Cloud OAuth client above to start sign-in."
          }
        >
          <ui.Button
            variant="contrast"
            onClick={add}
            busy={isBusy()}
            disabled={
              !view()?.hasGoogleClient || !alias().trim() || !channelID().trim()
            }
          >
            Add channel and sign in
          </ui.Button>
        </ui.SettingsRow>
      </ui.SettingsSection>
      <Show when={error()}>
        <p role="alert">{error()}</p>
      </Show>
      <Show when={view.loading && !view()}>
        <p role="status">Loading YouTube connections…</p>
      </Show>
      <Show when={view()}>
        {(data) => (
          <ui.SettingsSection
            title="Connections"
            footer={
              "In chat, try: “Using YouTube tutorials, list my latest uploads.”"
            }
          >
            <For
              each={data().accounts}
              fallback={<p>No YouTube channels added yet.</p>}
            >
              {(account) => (
                <ui.SettingsRow
                  title={`${account.alias} · ${!account.isEnabled ? "Disabled" : account.identity ? "Connected" : "Sign-in required"}`}
                  description={[account.identity, account.channelID]
                    .filter(Boolean)
                    .join(" · ")}
                >
                  <Show when={!account.identity && account.isEnabled}>
                    <ui.Button
                      disabled={isBusy() || !data().hasGoogleClient}
                      onClick={() => signIn(account)}
                    >
                      Sign in with Google
                    </ui.Button>
                  </Show>
                  <ui.Menu
                    label={`Manage ${account.alias}`}
                    disabled={isBusy()}
                    items={[
                      {
                        label: "Open YouTube Studio",
                        onSelect: () =>
                          ctx.system.openExternal(
                            `https://studio.youtube.com/channel/${account.channelID}`,
                          ),
                      },
                      {
                        label: account.isEnabled ? "Disable" : "Enable",
                        onSelect: () =>
                          void run(async () => {
                            await rpc().enable({
                              name: account.name,
                              isEnabled: !account.isEnabled,
                            });
                          }),
                      },
                      {
                        label: "Disconnect…",
                        disabled: !account.identity,
                        onSelect: () => void disconnect(account),
                      },
                      {
                        label: "Remove…",
                        disabled: !!account.identity,
                        onSelect: () => void remove(account),
                      },
                    ]}
                  />
                </ui.SettingsRow>
              )}
            </For>
          </ui.SettingsSection>
        )}
      </Show>
    </ui.SettingsLayout>
  );
}

export default Plugin.define({
  icons: { logo },
  setup(ctx) {
    ctx.add(SettingsPage, {
      id: settingsID,
      title,
      icon: ctx.icons.logo,
      entries: [
        {
          id: "add",
          title: "Add a YouTube channel",
          keywords: "youtube channels accounts google oauth",
        },
      ],
      render: () => <YouTubeSettings />,
    });
    ctx.add(Command, {
      id: "accounts",
      title,
      keywords: "manage youtube channels google",
      run: () => ctx.layout.settings(settingsID),
    });
  },
});
