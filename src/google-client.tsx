import { usePlugin } from "@opencode/plugin/gui";
import { createSignal, Show } from "solid-js";
import {
  clientIDSchema,
  clientSecretSchema,
  googleClientIntegrationID,
} from "./rpc.js";

export function GoogleClientSettings(props: {
  hasGoogleClient: boolean;
  isBusy: boolean;
  run: (action: () => Promise<void>) => Promise<void>;
  onShowPolicy: () => void;
}) {
  const ctx = usePlugin();
  const ui = ctx.ui;
  const [isEditing, setIsEditing] = createSignal(false);
  const [clientID, setClientID] = createSignal("");
  const [clientSecret, setClientSecret] = createSignal("");
  const [hasConsented, setHasConsented] = createSignal(false);
  const [hasSubmitted, setHasSubmitted] = createSignal(false);
  const id = () => clientIDSchema.safeParse(clientID());
  const secret = () => clientSecretSchema.safeParse(clientSecret());
  const hasInvalidID = () => hasSubmitted() && !id().success;
  const hasInvalidSecret = () => hasSubmitted() && !secret().success;

  function closeEditor() {
    setIsEditing(false);
    setClientID("");
    setClientSecret("");
    setHasConsented(false);
    setHasSubmitted(false);
  }

  function save() {
    setHasSubmitted(true);
    const parsedID = id();
    const parsedSecret = secret();
    if (!parsedID.success || !parsedSecret.success || !hasConsented()) return;
    void props.run(async () => {
      const integrationID = googleClientIntegrationID;
      const { data } = await ctx.client.integration.get({ integrationID });
      await ctx.client.credential.create({
        integrationID,
        label: "Google Desktop OAuth client",
        value: {
          type: "key",
          key: parsedSecret.data,
          metadata: { clientID: parsedID.data, hasConsented: true },
        },
        activate: true,
      });
      closeEditor();
      for (const connection of data.connections) {
        if (connection.type === "credential")
          await ctx.client.credential.remove({ credentialID: connection.id });
      }
    });
  }

  return (
    <ui.SettingsSection title="Google Cloud app">
      <Show
        when={!props.hasGoogleClient || isEditing()}
        fallback={
          <ui.SettingsRow
            title="Desktop OAuth client saved"
            description="OpenCode uses this app for Google sign-in on every channel."
          >
            <ui.Button
              disabled={props.isBusy}
              onClick={() => setIsEditing(true)}
            >
              Replace OAuth client
            </ui.Button>
          </ui.SettingsRow>
        }
      >
        <ui.SettingsRow
          title="One-time Google Cloud setup"
          description="Enable YouTube Data API v3 and YouTube Analytics API in your Google Cloud project. Set up the consent screen, then create a Desktop app OAuth client. If your app is in Testing, add your Google account as a test user."
        >
          <ui.Button
            onClick={() =>
              ctx.system.openExternal(
                "https://console.cloud.google.com/auth/clients",
              )
            }
          >
            Open Google Cloud
          </ui.Button>
        </ui.SettingsRow>
        <ui.SettingsRow
          title="OAuth client ID"
          description={
            hasInvalidID()
              ? "Enter the client ID ending in .apps.googleusercontent.com."
              : "Copy the Client ID from your Desktop app credentials."
          }
        >
          <ui.TextInput
            label="OAuth client ID"
            value={clientID()}
            onInput={setClientID}
            invalid={hasInvalidID()}
            disabled={props.isBusy}
          />
        </ui.SettingsRow>
        <ui.SettingsRow
          title="OAuth client secret"
          description={
            hasInvalidSecret()
              ? "Enter the client secret from your Desktop app credentials."
              : "Copy the Client secret from the same credentials."
          }
        >
          <ui.TextInput
            label="OAuth client secret"
            type="password"
            value={clientSecret()}
            onInput={setClientSecret}
            invalid={hasInvalidSecret()}
            disabled={props.isBusy}
          />
        </ui.SettingsRow>
        <ui.SettingsRow title="Accept privacy policy and YouTube terms">
          <ui.Switch
            label="Accept privacy policy and YouTube terms"
            hideLabel
            checked={hasConsented()}
            onChange={setHasConsented}
            disabled={props.isBusy}
          />
        </ui.SettingsRow>
        <ui.SettingsRow
          title="Save OAuth client"
          description="OpenCode saves it locally for all your YouTube channels."
        >
          <ui.Button
            variant="contrast"
            onClick={save}
            busy={props.isBusy}
            disabled={!hasConsented()}
          >
            Save OAuth client
          </ui.Button>
          <Show when={props.hasGoogleClient}>
            <ui.Button disabled={props.isBusy} onClick={closeEditor}>
              Cancel
            </ui.Button>
          </Show>
        </ui.SettingsRow>
      </Show>
      <ui.SettingsRow
        title="Privacy and terms"
        description="Review how this plugin uses YouTube data."
      >
        <ui.Button onClick={props.onShowPolicy}>
          View policy and terms
        </ui.Button>
      </ui.SettingsRow>
    </ui.SettingsSection>
  );
}
