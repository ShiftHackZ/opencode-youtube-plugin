import ui from "@opencode/ui";
import { localApi, type Integration } from "./api";

interface Channel {
  name: string;
  alias: string;
  channelID: string;
}

export function signInDialog(ctx: WindowContext, onDone: () => void) {
  const { request, integration } = localApi(ctx);
  const changed = ctx.CreateSignal();
  const system = ctx.GetService("System");
  const dialog = ctx.GetService("Dialog");
  let channel: Channel;
  let generation = 0;
  let attempt = "",
    address = "",
    error = "";

  function cancel() {
    generation++;
    if (attempt) {
      const path = attempt;
      task.spawn(async () => {
        try {
          await request("DELETE", path);
        } catch {
          /* Already expired. */
        }
      });
    }
    attempt = address = error = "";
    changed.Fire();
  }

  async function start() {
    cancel();
    const token = generation;
    const isActive = () => token === generation && dialog.IsOpen("sign-in");
    const base = integration(channel.name);
    try {
      const { methods } = await request<Integration>("GET", base);
      if (!isActive()) return;
      const method = methods.find((item) => item.type === "oauth");
      if (!method) throw new Error("OAuth unavailable");
      const data = await request<{ attemptID: string; url: string }>(
        "POST",
        `${base}/connect/oauth`,
        { methodID: method.id },
      );
      const path = `${base}/connect/oauth/${ctx.GetService("Server").EncodeUri(data.attemptID)}`;
      if (
        !isActive() ||
        !/^https:\/\/accounts\.google\.com(?::443)?\//i.test(data.url)
      ) {
        await request("DELETE", path);
        if (token === generation) {
          error = "Unexpected Google sign-in address.";
          changed.Fire();
        }
        return;
      }
      attempt = path;
      address = data.url;
      changed.Fire();
      system.OpenExternal(address);
      while (isActive()) {
        const status = await request<{ status: string; message?: string }>(
          "GET",
          path,
        );
        if (!isActive()) return;
        if (status.status !== "pending") {
          attempt = address = "";
          if (status.status === "complete") {
            dialog.Close();
            onDone();
          } else {
            error =
              status.message || `Google sign-in ${status.status}. Try again.`;
            changed.Fire();
          }
          return;
        }
        await task.wait(1);
      }
    } catch {
      if (token === generation) {
        error =
          "Could not start or check Google sign-in. Check the Google Cloud app setup and try again.";
        changed.Fire();
      }
    } finally {
      if (token === generation && attempt) {
        const message = error;
        cancel();
        error = message;
        changed.Fire();
      }
    }
  }
  ctx.AddDialog({
    id: "sign-in",
    onDismiss: cancel,
    render: (view) =>
      view.Memo("google", changed.Version(), () => {
        const needsAPI =
          /YouTube API returned 403: (?:accessNotConfigured|SERVICE_DISABLED)\b/.test(
            error,
          );
        const project = /\bproject(?:=|\s+)(\d+)\b/i.exec(error)?.[1];
        return ui.col({ w: "full", gap: 12 }, [
          ui.dialogHeader({
            title: `Sign in to YouTube: ${channel.alias}`,
            description: `Choose channel ${channel.channelID} in your browser, then return to OpenCode.`,
          }),
          ui.col({ w: "full", px: 20, pb: 20, gap: 12 }, [
            !error &&
              ui.text(
                address
                  ? "Waiting for Google sign-in…"
                  : "Opening Google sign-in…",
                { role: "status" },
              ),
            address &&
              ui.button({
                text: "Reopen Google sign-in",
                onPress: () => system.OpenExternal(address),
              }),
            error &&
              ui.text(
                needsAPI
                  ? "YouTube Data API v3 is disabled for your Google Cloud project. Enable it, wait a few minutes, then try again."
                  : error,
                { color: "status-danger", role: "alert", wrap: true },
              ),
            needsAPI &&
              ui.button({
                text: "Open YouTube Data API v3 in Google Cloud",
                onPress: () =>
                  system.OpenExternal(
                    "https://console.cloud.google.com/apis/library/youtube.googleapis.com" +
                      (project ? `?project=${project}` : ""),
                  ),
              }),
            error && ui.button({ text: "Try again", onPress: start }),
          ]),
        ]);
      }),
  });
  return (account: Channel) => {
    channel = account;
    dialog.Open("sign-in");
    task.spawn(start);
  };
}
