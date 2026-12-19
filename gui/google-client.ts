import ui from "@opencode/ui";
import { localApi, type Integration } from "./api";

const integrationID = "youtube-google-oauth-client";

export function googleClient(
  ctx: WindowContext,
  changed: ScriptSignal,
  run: (action: () => Promise<void>) => Promise<void>,
) {
  const { request, integration } = localApi(ctx);
  const system = ctx.GetService("System");
  const client = ctx.CreateEditor(),
    secret = ctx.CreateEditor();
  secret.SetText("");
  let isEditing = false,
    hasConsented = false,
    hasSubmitted = false;
  function reset() {
    isEditing = hasConsented = hasSubmitted = false;
    client.SetText("");
    secret.SetText("");
    changed.Fire();
  }
  const isValidID = () =>
    /^[\w-]+\.apps\.googleusercontent\.com$/.test(client.Text().trim());
  const isValidSecret = () => /^[\w-]+$/.test(secret.Text().trim());
  function save() {
    hasSubmitted = true;
    changed.Fire();
    if (!isValidID() || !isValidSecret() || !hasConsented) return;
    const clientID = client.Text().trim();
    const key = secret.Text().trim();
    return run(async () => {
      const { connections } = await request<Integration>(
        "GET",
        integration(integrationID),
      );
      const created = await request<{ id: string }>("POST", "/api/credential", {
        integrationID,
        label: "Google Desktop OAuth client",
        activate: true,
        value: { type: "key", key, metadata: { clientID, hasConsented: true } },
      });
      reset();
      for (const connection of connections) {
        if (connection.type === "credential" && connection.id !== created.id)
          await request(
            "DELETE",
            `/api/credential/${ctx.GetService("Server").EncodeUri(connection.id)}`,
          );
      }
    });
  }
  const links = [
    ["YouTube Terms of Service", "https://www.youtube.com/t/terms"],
    ["Google Privacy Policy", "https://policies.google.com/privacy"],
    ["Manage Google access", "https://myaccount.google.com/permissions"],
    ["Contact the developer", "https://moroz.cc"],
  ];
  ctx.AddDialog({
    id: "privacy",
    render: (view) =>
      view.Memo("policy", 1, () =>
        ui.col({ w: "full", gap: 12 }, [
          ui.dialogHeader({ title: "YouTube plugin privacy policy and terms" }),
          ui.col({ w: "full", px: 20, pb: 20, gap: 12 }, [
            ui.text(
              "This plugin uses YouTube API Services. By using it, you agree to the YouTube Terms of Service.",
              { wrap: true },
            ),
            ui.text(
              "OpenCode stores channel aliases and IDs, OAuth client credentials, and tokens locally. YouTube receives requests for the channel, uploads, posts, comments, and analytics you use. The plugin sends tool results and action details into the OpenCode session, where the selected AI provider and OpenCode history may receive them. It has no separate data service.",
              { wrap: true },
            ),
            ui.text(
              "Disconnect to revoke access and remove the saved credential. Remove the channel to delete its alias and ID. Delete the OpenCode session to remove its tool history.",
              { wrap: true },
            ),
            ...links.map(([text, url]) =>
              ui.button({ text, onPress: () => system.OpenExternal(url) }),
            ),
          ]),
        ]),
      ),
  });

  function render(hasClient: boolean, isBusy: boolean) {
    const hasInvalidID = hasSubmitted && !isValidID(),
      hasInvalidSecret = hasSubmitted && !isValidSecret();
    const rows =
      hasClient && !isEditing
        ? [
            ui.settingsRow(
              {
                id: "saved",
                title: "Desktop OAuth client saved",
                description:
                  "OpenCode uses this app for Google sign-in on every channel.",
              },
              ui.button({
                text: "Replace",
                disabled: isBusy,
                onPress: () => {
                  isEditing = true;
                  changed.Fire();
                },
              }),
            ),
          ]
        : [
            ui.settingsRow(
              {
                id: "setup",
                title: "One-time Google Cloud setup",
                description:
                  "Enable YouTube Data API v3 and YouTube Analytics API in your Google Cloud project. Set up the consent screen, then create a Desktop app OAuth client. If your app is in Testing, add your Google account as a test user.",
              },
              ui.button({
                text: "Open Google Cloud",
                onPress: () =>
                  system.OpenExternal(
                    "https://console.cloud.google.com/auth/clients",
                  ),
              }),
            ),
            ui.settingsRow(
              {
                id: "client",
                title: "OAuth client ID",
                description: hasInvalidID
                  ? "Enter the client ID ending in .apps.googleusercontent.com."
                  : "Copy the Client ID from your Desktop app credentials.",
              },
              ui.field({
                key: "client",
                editor: client,
                w: 210,
                label: "OAuth client ID",
                disabled: isBusy,
                invalid: hasInvalidID,
              }),
            ),
            ui.settingsRow(
              {
                id: "secret",
                title: "OAuth client secret",
                description: hasInvalidSecret
                  ? "Enter a valid Desktop client secret."
                  : "Copy the client secret from the same Desktop app.",
              },
              ui.field({
                key: "secret",
                editor: secret,
                w: 210,
                label: "OAuth client secret",
                secure: true,
                disabled: isBusy,
                invalid: hasInvalidSecret,
              }),
            ),
            ui.settingsRow(
              {
                id: "consent",
                title: "Accept privacy policy and YouTube terms",
              },
              ui.switch({
                label: "Accept privacy policy and YouTube terms",
                checked: hasConsented,
                disabled: isBusy,
                onChange: (event) => {
                  hasConsented = !!event.checked;
                  changed.Fire();
                },
              }),
            ),
            ui.settingsRow(
              {
                id: "save",
                title: "Save OAuth client",
                description:
                  "OpenCode saves it locally for all your YouTube channels.",
              },
              ui.row({ gap: 6 }, [
                hasClient &&
                  ui.button({
                    text: "Cancel",
                    disabled: isBusy,
                    onPress: reset,
                  }),
                ui.button({
                  text: "Save OAuth client",
                  variant: "contrast",
                  disabled: isBusy || !hasConsented,
                  onPress: save,
                }),
              ]),
            ),
          ];
    rows.push(
      ui.settingsRow(
        {
          id: "terms",
          title: "Privacy and terms",
          description: "Review how this plugin uses YouTube data.",
        },
        ui.button({
          text: "Privacy and terms",
          onPress: () => ctx.GetService("Dialog").Open("privacy"),
        }),
      ),
    );
    return ui.settingsList({ title: "Google Cloud app" }, rows);
  }
  return {
    reset,
    render,
    version: () => `${client.Version()}:${secret.Version()}`,
  };
}
