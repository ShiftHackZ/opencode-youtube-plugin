import plugin from "@opencode/plugin";
import ui from "@opencode/ui";
import { localApi } from "./api";
import { googleClient } from "./google-client";
import { signInDialog } from "./sign-in";

interface Account {
  name: string;
  alias: string;
  channelID: string;
  identity?: string;
  isEnabled: boolean;
}
interface Accounts {
  hasGoogleClient: boolean;
  accounts: Account[];
}
const page = "youtube-accounts";
const aliasHint =
  "Use 2–24 lowercase letters, numbers, or hyphens, starting with a letter.";

export default plugin.defineWindow((ctx) => {
  const { rpc, signOut } = localApi(ctx);
  const app = ctx.GetService("App");
  const dialog = ctx.GetService("Dialog");
  const server = ctx.GetService("Server");
  const changed = ctx.CreateSignal<[]>();
  const alias = ctx.CreateEditor(),
    channel = ctx.CreateEditor();
  const client = googleClient(ctx, changed, run);
  const signIn = signInDialog(ctx, refresh);
  let data: Accounts | undefined;
  let isBusy = false,
    isLoading = false;
  let revision = 0;
  let error = "",
    loadError = "";

  async function refresh() {
    const current = ++revision;
    isLoading = true;
    loadError = "";
    changed.Fire();
    try {
      const result = await rpc<Accounts>("list");
      if (current === revision) data = result;
    } catch {
      if (current === revision) {
        data = undefined;
        loadError = "Could not load YouTube connections. Refresh to try again.";
      }
    } finally {
      if (current === revision) {
        isLoading = false;
        changed.Fire();
      }
    }
  }
  let isSettingsOpen = false;
  function refreshIfOpen() {
    if (isSettingsOpen && !isBusy) task.spawn(refresh);
  }
  app.RouteChanged.Connect(({ settingsPage }) => {
    if (!isSettingsOpen || settingsPage === `${ctx.id}.${page}`) return;
    isSettingsOpen = false;
    client.reset();
  });
  server
    .OnEvent(`rpc.${ctx.id}.changed`, { server: "local" })
    .Connect(refreshIfOpen);
  server.Connected.Connect(refreshIfOpen);

  async function run(action: () => Promise<void>) {
    if (isBusy) return;
    isBusy = true;
    error = "";
    changed.Fire();
    try {
      await action();
    } catch (cause) {
      error = String(cause);
    } finally {
      isBusy = false;
      await refresh();
    }
  }
  function add() {
    if (!data?.hasGoogleClient || isBusy) return;
    const value = alias.Text().trim().toLowerCase();
    const channelID = channel.Text().trim();
    if (!/^[a-z][a-z0-9-]{1,23}$/.test(value)) error = aliasHint;
    else if (!/^UC[\w-]{22}$/.test(channelID))
      error = "Enter a YouTube channel ID beginning with UC.";
    else
      return run(async () => {
        const account = await rpc<Account>("add", { alias: value, channelID });
        alias.SetText("");
        channel.SetText("");
        signIn(account);
      });
    changed.Fire();
  }

  function row(account: Account) {
    const { name, identity, channelID, isEnabled } = account;
    async function manage() {
      const choice = await ctx.GetService("Menu").OpenAsync({
        anchorKey: name,
        align: "end",
        items: [
          { id: "studio", title: "Open YouTube Studio" },
          { id: "toggle", title: isEnabled ? "Disable" : "Enable" },
          {
            id: "disconnect",
            title: "Disconnect…",
            enabled: !!identity,
            danger: true,
          },
          { id: "remove", title: "Remove…", enabled: !identity, danger: true },
        ],
      });
      if (choice === "studio")
        ctx
          .GetService("System")
          .OpenExternal(`https://studio.youtube.com/channel/${channelID}`);
      if (choice === "toggle")
        await run(() => rpc<void>("enable", { name, isEnabled: !isEnabled }));
      if (
        choice === "disconnect" &&
        identity &&
        (await dialog.ConfirmAsync({
          title: `Disconnect ${account.alias}?`,
          body: "Revoke Google authorization and remove the saved YouTube credential. This keeps the channel alias.",
          confirmLabel: "Disconnect",
          destructive: true,
        }))
      )
        await run(() => signOut(name));
      if (
        choice === "remove" &&
        !identity &&
        (await dialog.ConfirmAsync({
          title: `Remove ${account.alias}?`,
          body: "Remove this channel's alias and ID from OpenCode.",
          confirmLabel: "Remove",
          destructive: true,
        }))
      )
        await run(() => rpc<void>("remove", { name }));
    }
    return ui.settingsRow(
      {
        id: name,
        title: `${account.alias} · ${!isEnabled ? "Disabled" : identity ? "Connected" : "Sign-in required"}`,
        description: [identity, channelID].filter(Boolean).join(" · "),
      },
      ui.row({ gap: 6 }, [
        !identity &&
          isEnabled &&
          ui.button({
            text: "Sign in with Google",
            disabled: isBusy || !data?.hasGoogleClient,
            onPress: () => signIn(account),
          }),
        ui.button({
          key: name,
          label: `Manage ${account.alias}`,
          text: "Manage",
          disabled: isBusy || isLoading,
          onPress: manage,
        }),
      ]),
    );
  }

  ctx.AddSettingsPage({
    id: page,
    title: "YouTube",
    icon: `${ctx.id}:logo`,
    description:
      "Connect each YouTube channel separately, including channels managed by the same Google account.",
    entries: [
      {
        id: "add",
        title: "Add a YouTube channel",
        keywords: "youtube channels accounts google oauth",
      },
    ],
    renderActions: (view) =>
      view.Memo("refresh", changed.Version(), () =>
        ui.button({
          text: "Refresh",
          disabled: isBusy || isLoading,
          onPress: () => {
            error = "";
            return refresh();
          },
        }),
      ),
    render: (view) => {
      if (!isSettingsOpen) {
        isSettingsOpen = true;
        task.defer(refreshIfOpen);
      }
      return view.Memo(
        "channels",
        `${changed.Version()}:${alias.Version()}:${channel.Version()}:${client.version()}`,
        () =>
          ui.col({ w: "full", gap: 14 }, [
            (loadError || error) &&
              ui.text(loadError || error, {
                role: "alert",
                color: "status-danger",
                wrap: true,
              }),
            !data &&
              isLoading &&
              ui.text("Loading YouTube connections…", { role: "status" }),
            data && client.render(data.hasGoogleClient, isBusy),
            data &&
              ui.settingsList({ title: "Add a channel" }, [
                ui.settingsRow(
                  { id: "add", title: "Channel alias", description: aliasHint },
                  ui.field({
                    key: "alias",
                    label: "Channel alias",
                    editor: alias,
                    placeholder: "e.g. tutorials",
                    disabled: isBusy,
                    w: 210,
                    onSubmit: add,
                  }),
                ),
                ui.settingsRow(
                  {
                    id: "channel",
                    title: "Channel ID",
                    description:
                      "Copy the UC… channel ID from YouTube’s advanced account settings.",
                  },
                  ui.field({
                    key: "channel",
                    label: "Channel ID",
                    editor: channel,
                    placeholder: "UC…",
                    disabled: isBusy,
                    w: 210,
                    onSubmit: add,
                  }),
                ),
                ui.settingsRow(
                  {
                    id: "google",
                    title: "Google sign-in",
                    description: data.hasGoogleClient
                      ? "Opens Google in your browser so you can choose the matching YouTube channel."
                      : "Save your Google Cloud OAuth client above to start sign-in.",
                  },
                  ui.button({
                    text: "Add channel and sign in",
                    variant: "contrast",
                    disabled:
                      isBusy ||
                      !data.hasGoogleClient ||
                      !alias.Text().trim() ||
                      !channel.Text().trim(),
                    onPress: add,
                  }),
                ),
              ]),
            data &&
              ui.settingsList(
                { title: "Connections" },
                data.accounts.length
                  ? data.accounts.map(row)
                  : [
                      ui.settingsRow({
                        id: "empty",
                        title: "No YouTube channels added yet.",
                      }),
                    ],
              ),
            ui.text(
              "In chat, try: “Using YouTube tutorials, list my latest uploads.”",
              { size: 12, color: "text-weak", wrap: true },
            ),
          ]),
      );
    },
  });
  ctx.AddCommand({
    id: "accounts",
    title: "YouTube",
    keywords: "manage youtube channels google",
    run: () => ctx.GetService("Layout").OpenSettings(page),
  });
});
