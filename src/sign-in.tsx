import { usePlugin } from "@opencode/plugin/gui";
import { createSignal, onCleanup, onMount, Show } from "solid-js";
import type { Account } from "./rpc.js";

export function SignIn(props: { account: Account; onDone: () => void }) {
  const ctx = usePlugin();
  const ui = ctx.ui;
  const [url, setURL] = createSignal("");
  const [error, setError] = createSignal("");
  const controller = new AbortController();
  const request = { signal: controller.signal };
  const integrationID = props.account.name;
  let attemptID: string | undefined;

  function cancel() {
    if (!attemptID) return;
    void ctx.client.integration.oauth
      .cancel({ integrationID, attemptID })
      .catch(() => undefined);
    attemptID = undefined;
  }
  onCleanup(() => {
    controller.abort();
    cancel();
  });

  async function start() {
    setError("");
    try {
      const { data } = await ctx.client.integration.get(
        { integrationID },
        request,
      );
      const method = data.methods.find(({ type }) => type === "oauth");
      if (!method || method.type !== "oauth")
        throw new Error("YouTube sign-in is unavailable.");
      if (controller.signal.aborted) return;
      const { data: attempt } = await ctx.client.integration.oauth.connect({
        integrationID,
        methodID: method.id,
      });
      attemptID = attempt.attemptID;
      if (controller.signal.aborted) return;
      const address = new URL(attempt.url);
      if (address.origin !== "https://accounts.google.com")
        throw new Error("Unexpected Google sign-in address.");
      setURL(address.href);
      ctx.system.openExternal(address.href);

      while (!controller.signal.aborted) {
        const { data: status } = await ctx.client.integration.oauth.status(
          { integrationID, attemptID },
          request,
        );
        if (status.status === "complete") {
          attemptID = undefined;
          props.onDone();
          return;
        }
        if (status.status !== "pending") {
          attemptID = undefined;
          setError(
            status.status === "failed"
              ? status.message
              : `Google sign-in ${status.status}. Try again.`,
          );
          return;
        }
        await new Promise<void>((resolve) => setTimeout(resolve, 1000));
      }
    } catch {
      if (!controller.signal.aborted)
        setError(
          "Could not start or check Google sign-in. Check the Google Cloud app setup and try again.",
        );
    } finally {
      cancel();
      setURL("");
    }
  }

  onMount(() => void start());

  return (
    <ui.Dialog
      title={`Sign in to YouTube: ${props.account.alias}`}
      description={`Choose channel ${props.account.channelID} in your browser, then return to OpenCode.`}
    >
      <div
        style={{
          display: "grid",
          "grid-template-columns": "minmax(0, 1fr)",
          gap: "12px",
        }}
      >
        <Show when={!error()}>
          <p role="status">
            {url() ? "Waiting for Google sign-in…" : "Opening Google sign-in…"}
          </p>
        </Show>
        <Show when={url()}>
          {(address) => (
            <ui.Button onClick={() => ctx.system.openExternal(address())}>
              Reopen Google sign-in
            </ui.Button>
          )}
        </Show>
        <Show when={error()}>
          {(message) => {
            const needsAPI = () =>
              /YouTube API returned 403: (?:accessNotConfigured|SERVICE_DISABLED)\b/.test(
                message(),
              );
            function openAPISettings() {
              const project = /\bproject(?:=|\s+)(\d+)\b/i.exec(message())?.[1];
              const settings = new URL(
                "https://console.cloud.google.com/apis/library/youtube.googleapis.com",
              );
              if (project) settings.searchParams.set("project", project);
              ctx.system.openExternal(settings.href);
            }
            return (
              <>
                <p role="alert" style={{ "overflow-wrap": "anywhere" }}>
                  {needsAPI()
                    ? "YouTube Data API v3 is disabled for your Google Cloud project. Enable it, wait a few minutes, then try again."
                    : message()}
                </p>
                <Show when={needsAPI()}>
                  <ui.Button variant="contrast" onClick={openAPISettings}>
                    Open YouTube Data API v3 in Google Cloud
                  </ui.Button>
                </Show>
                <ui.Button
                  variant={needsAPI() ? undefined : "contrast"}
                  onClick={() => void start()}
                >
                  Try again
                </ui.Button>
              </>
            );
          }}
        </Show>
      </div>
    </ui.Dialog>
  );
}
