import { createHash, randomBytes } from "node:crypto";
import { createServer, type ServerResponse } from "node:http";
import { Integration } from "@opencode/plugin";
import { z } from "zod";
import { google, verifyChannel } from "./google.js";
import { clientIDSchema, clientSecretSchema } from "./rpc.js";

const scopePrefix = "https://www.googleapis.com/auth/";
const scopes = [
  "youtube",
  "youtube.force-ssl",
  "youtube.readonly",
  "yt-analytics.readonly",
].map((name) => scopePrefix + name);
export const googleClientSchema = z.object({
  clientID: clientIDSchema,
  clientSecret: clientSecretSchema,
});
const tokenResponse = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  expires_in: z.number().int().positive(),
  scope: z.string().optional(),
});
export const methodID = Integration.MethodID.make("google-youtube");

function sendCallbackPage(
  response: ServerResponse,
  result: "verified" | "failed" | "cancelled",
) {
  const title = {
    verified: "YouTube channel verified",
    failed: "YouTube sign-in could not finish",
    cancelled: "YouTube sign-in was cancelled",
  }[result];
  const message =
    result === "verified"
      ? "You can close this tab and return to OpenCode to finish connecting your channel."
      : "You can close this tab. Return to OpenCode for details and try again there.";
  response.writeHead(
    result === "verified" ? 200 : result === "failed" ? 502 : 400,
    {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy":
        "default-src 'none'; style-src 'unsafe-inline'",
    },
  ).end(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title}</title>
  <style>:root{color-scheme:light dark;font:1rem/1.6 system-ui} main{max-width:36rem;margin:12vh auto;padding:0 1.25rem}</style>
</head>
<body><main><h1>${title}</h1><p>${message}</p></main></body>
</html>`);
}

async function token(
  client: z.infer<typeof googleClientSchema>,
  parameters: Record<string, string>,
  signal = AbortSignal.timeout(20_000),
) {
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({
      client_id: client.clientID,
      client_secret: client.clientSecret,
      ...parameters,
    }),
    redirect: "error",
    signal,
  });
  if (!response.ok) {
    const error = (await response.json().catch(() => undefined))?.error;
    const reason =
      typeof error === "string" && /^[a-z_]+$/.test(error) ? ` (${error})` : "";
    throw new Error(
      `Google OAuth failed${reason}. Check the OAuth client or sign in again.`,
    );
  }
  return tokenResponse.parse(await response.json());
}

export async function authorizeGoogle(
  client: z.infer<typeof googleClientSchema>,
  channelID: string,
  pluginSignal: AbortSignal,
) {
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const expiresAt = Date.now() + 5 * 60_000;
  const signal = AbortSignal.any([
    pluginSignal,
    AbortSignal.timeout(5 * 60_000),
  ]);
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("Could not start the local Google OAuth callback.");
  }
  const redirect = new URL(`http://127.0.0.1:${address.port}/oauth2callback`);
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    client_id: client.clientID,
    redirect_uri: redirect.href,
    response_type: "code",
    scope: scopes.join(" "),
    state,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    access_type: "offline",
    prompt: "select_account consent",
  }).toString();

  async function exchange(code: string) {
    const requestSignal = AbortSignal.any([
      signal,
      AbortSignal.timeout(30_000),
    ]);
    const result = await token(
      client,
      {
        grant_type: "authorization_code",
        code,
        code_verifier: verifier,
        redirect_uri: redirect.href,
      },
      requestSignal,
    );
    if (
      !result.refresh_token ||
      !scopes.every((scope) => result.scope?.split(/\s+/).includes(scope))
    ) {
      throw new Error(
        "Google did not grant offline access and all requested YouTube permissions. Reconnect and approve them.",
      );
    }
    const channel = await verifyChannel(
      google(result.access_token, requestSignal),
      channelID,
    );
    return {
      type: "oauth" as const,
      methodID,
      refresh: result.refresh_token,
      access: result.access_token,
      expires: Date.now() + result.expires_in * 1000,
      metadata: { ...client, channelID, channelTitle: channel.snippet.title },
    };
  }

  const callback = new Promise<Awaited<ReturnType<typeof exchange>>>(
    (resolve, reject) => {
      const abort = () =>
        close(new Error("Google sign-in expired or was interrupted."));
      function close(error?: Error) {
        signal.removeEventListener("abort", abort);
        server.close();
        if (error) reject(error);
      }
      server.once("error", close);
      let hasReceivedCallback = false;
      server.on("request", (request, response) => {
        const received = URL.parse(request.url ?? "/", redirect);
        response.setHeader("Cache-Control", "no-store");
        response.setHeader("Referrer-Policy", "no-referrer");
        response.setHeader("Content-Type", "text/plain; charset=utf-8");
        if (
          hasReceivedCallback ||
          !received ||
          request.method !== "GET" ||
          request.headers.host !== redirect.host ||
          received.origin !== redirect.origin ||
          received.pathname !== redirect.pathname ||
          received.searchParams.get("state") !== state
        ) {
          response
            .writeHead(400)
            .end("Invalid YouTube authorization callback.");
          return;
        }
        hasReceivedCallback = true;
        close();
        const code = received.searchParams.get("code");
        if (!code || received.searchParams.has("error")) {
          sendCallbackPage(response, "cancelled");
          reject(new Error("Google authorization was not completed."));
          return;
        }
        void exchange(code).then(
          (credential) => {
            sendCallbackPage(response, "verified");
            resolve(credential);
          },
          (error) => {
            sendCallbackPage(response, "failed");
            reject(error);
          },
        );
      });
      if (signal.aborted) abort();
      else signal.addEventListener("abort", abort, { once: true });
    },
  );
  void callback.catch(() => undefined);

  return {
    url: url.href,
    mode: "auto" as const,
    callback,
    expiresAt,
    instructions: "Choose the YouTube channel matching the saved channel ID.",
  };
}

export async function refreshGoogle<
  T extends {
    metadata?: unknown;
    refresh: string;
    access: string;
    expires: number;
  },
>(credential: T) {
  const client = googleClientSchema.parse(credential.metadata);
  const result = await token(client, {
    grant_type: "refresh_token",
    refresh_token: credential.refresh,
  });
  return {
    ...credential,
    access: result.access_token,
    refresh: result.refresh_token ?? credential.refresh,
    expires: Date.now() + result.expires_in * 1000,
  };
}

export async function revokeGoogle(credential: { refresh: string }) {
  const response = await fetch("https://oauth2.googleapis.com/revoke", {
    method: "POST",
    body: new URLSearchParams({ token: credential.refresh }),
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok && response.status !== 400)
    throw new Error("Google could not revoke the YouTube connection.");
}
