# OpenCode YouTube Plugin

Connect multiple YouTube channels in OpenCode Desktop. Each alias is pinned to a channel ID and has its own Google authorization, including when one Google account manages several channels.

## 1. Install the plugin

Requires [OpenCode Desktop V2](https://opencode.ai/docs/#desktop) 2.6.4. Enable **YouTube** when prompted. Its Rune settings use `server-write` for channel RPCs, Google sign-in and OpenCode credential management.

### From npm

Install [the npm package](https://www.npmjs.com/package/@morozinc/opencode-youtube-plugin) into OpenCode:

```sh
opencode plugin add @morozinc/opencode-youtube-plugin@0.2.0
```

### From source

Requires Node.js 20.19+ or 22.12+. Run these commands from the `opencode-youtube-plugin` directory:

```sh
npm ci
npm run build
```

Add the absolute path to that directory to the `plugins` array in your [global OpenCode config](https://opencode.ai/docs/config#locations), `~/.config/opencode/opencode.jsonc` or `opencode.json`. Keep any existing entries:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["/absolute/path/to/opencode-youtube-plugin"],
}
```

## 2. Set up Google Cloud once

The plugin uses your Google OAuth client. Create one Google Cloud project for the plugin and reuse its OAuth client for all your channels.

1. Open [New project](https://console.cloud.google.com/projectcreate). Name the project `OpenCode Creator Tools` or choose your own name. Click **Create**, then select that project in the Google Cloud console. Keep the same project selected for every step below.
2. Open each API in the API Library and click **Enable**:
   - [YouTube Data API v3](https://console.cloud.google.com/apis/library/youtube.googleapis.com) (`youtube.googleapis.com`) is required for channel sign-in and management.
   - [YouTube Analytics API](https://console.cloud.google.com/apis/library/youtubeanalytics.googleapis.com) (`youtubeanalytics.googleapis.com`) is required for reports, search terms, and Analytics groups.
3. Open [Google Auth Platform → Overview](https://console.cloud.google.com/auth/overview) and click **Get started**. Enter an app name, user support email, and developer contact email. Choose **External** for personal Google accounts or accounts from different organizations. Choose **Internal** only if every Google account that will sign in is in the project's Google Workspace organization. If you use **External → Testing**, open [Audience](https://console.cloud.google.com/auth/audience) and add each Google login under **Test users**. This is the Google account email, even when that login manages several YouTube channels. [Google’s Testing mode](https://support.google.com/cloud/answer/15549945#publishing-status-testing) normally requires signing in again after seven days.
4. In [Data Access](https://console.cloud.google.com/auth/scopes), choose **Add or remove scopes**. Select the following scopes, or paste them under **Manually add scopes**, then save:

   ```text
   https://www.googleapis.com/auth/youtube
   https://www.googleapis.com/auth/youtube.force-ssl
   https://www.googleapis.com/auth/youtube.readonly
   https://www.googleapis.com/auth/yt-analytics.readonly
   ```

5. Open [Clients](https://console.cloud.google.com/auth/clients) and select **Create client → Desktop app**. Name the client `OpenCode Desktop` and click **Create**. Copy the **Client ID** and **Client secret** while the creation dialog is open, or download the credentials JSON and keep it private. The plugin uses a local `127.0.0.1` callback. You do not need to add a redirect URI or create an API key.

## 3. Connect your YouTube channels in OpenCode

1. Use OpenCode Desktop’s local server on the same computer as your browser. Open **Settings → YouTube**. Under **Google Cloud app**, paste the **OAuth client ID** and **OAuth client secret** from the same Desktop client. Review and accept the privacy policy and terms, then click **Save OAuth client**.
2. Switch to the intended channel on YouTube and copy its **Channel ID** (starts with `UC`) from [Advanced account settings](https://www.youtube.com/account_advanced). In OpenCode, give it an alias such as `tutorials`, paste the channel ID, then click **Add channel and sign in**. For a channel already listed, click **Sign in with Google** on its row.
3. In the browser, sign in with the Google account that can authorize that channel, choose the matching YouTube channel when prompted, and grant all requested permissions. Return to OpenCode and confirm the connection says **Connected**. If Google automatically chooses a different channel, [change the default channel](https://support.google.com/youtube/answer/6019090) and try again. YouTube Studio invitations do not necessarily grant API access.
4. Repeat steps 2–3 for every channel, even if they use the same Google login. In chat, try “Using YouTube tutorials, show my channel details.”

If sign-in shows **403 `accessNotConfigured`** or **`SERVICE_DISABLED`**, make sure YouTube Data API v3 is enabled in the project that owns your OAuth client. If only reports fail, check YouTube Analytics API in the same project. After enabling an API, give Google a few minutes to apply the change, then retry.

Under **Manage**, **Disable** blocks tool access while keeping authorization. Select **Disconnect** to revoke the saved credential before choosing **Remove** to delete the alias and channel ID. You can also [revoke access in Google](https://myaccount.google.com/permissions). Google may revoke related grants to the same OAuth project, so check other affected connections if they start requiring sign-in.

## What the tools support

| Area              | Capabilities                                                                                                                                                                                                                                                                                                                                                                                                        |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Videos and Shorts | Upload, list, read, edit metadata, and delete. Video metadata includes titles, descriptions, manual chapters, hashtags, tags, privacy, scheduling, audience, and localizations. Manage timed caption tracks and upload custom thumbnails where YouTube allows them. Shorts use the video tools: YouTube classifies eligible square or vertical uploads up to three minutes. Use Studio for a Shorts-only inventory. |
| Playlists         | List your channel’s playlists, search public playlists, and read metadata and video order. Create playlists or edit their title, description, language, and visibility. Add, move, and remove videos.                                                                                                                                                                                                               |
| Community Posts   | Approved Google Cloud pilot projects can list, create, edit text, and delete text or image posts. The API publishes immediately and cannot schedule posts or replace images. Other projects use YouTube Studio.                                                                                                                                                                                                     |
| Channel           | Read metadata including avatar thumbnails and banner data. Edit description, keywords, country, default language, trailer, localizations, and made-for-kids status. Upload or replace the banner. Use Studio to edit the display name, handle, profile links, or avatar, remove the banner, or create or delete a channel.                                                                                          |
| Comments          | List threads and replies, create comments, reply, edit and delete your channel’s comments, and moderate comments on its uploads. Comment operations on posts require pilot access. Some held replies are only accessible in Studio.                                                                                                                                                                                 |
| Analytics         | Query a channel’s non-monetary metrics and create, read, rename, and delete Analytics groups. Add and remove video or playlist memberships. YouTube’s report figures are read-only.                                                                                                                                                                                                                                 |

YouTube changes ask for approval with the channel alias, channel ID, and proposed data. Uploads use files on the OpenCode server. If a write times out, check YouTube before retrying. Google can restrict uploads from certain unaudited API projects to private viewing.

## Playlists and video overlays

- Ask “Using YouTube tutorials, list my playlists and show the order of videos in the beginner playlist.” Use `list_playlists` for your channel’s private and unlisted playlists and `search_playlists` for public discovery.
- To move or remove a video, use the **playlist item ID** from `list_playlist_items`. If the same video appears twice, the two entries have different item IDs. Positions start at `0`. Setting a position requires manual sorting. If YouTube returns `manualSortRequired`, change the playlist’s sort order to manual in YouTube first.
- The public YouTube API cannot read or set the [official series setting](https://support.google.com/youtube/answer/6084043), [end-screen elements](https://support.google.com/youtube/answer/6388789), or [info cards](https://support.google.com/youtube/answer/6140493). Set an official series in the playlist’s YouTube settings. Use **YouTube Studio → Content → Video → Editor** to manage end-screen timing and placement or add video and playlist cards. Previous/next links in the video description can be updated with `update_video`.

## Video SEO and channel growth

- Ask: “Using YouTube tutorials, show the search terms that drove views in the last 28 days and suggest title, description, and thumbnail updates for my latest video.” The `search_terms` tool reports actual YouTube Search traffic to your channel or a specific upload. `query_analytics` can compare views, watch time, and audience retention. Use Studio for thumbnail impressions, click-through rate, and title or thumbnail Test & Compare.
- Pass `chapters` to `upload_video` or `update_video` as a list of `{ "timecode": "00:00", "title": "Introduction" }` entries. YouTube requires at least three chapters, starting at `00:00`, with at least ten seconds per chapter. When editing a processed video, the plugin also checks the last chapter against its reported duration. For a new upload, leave at least ten seconds between the last timestamp and the end. YouTube decides whether chapters are available. For a standalone timecode, put it directly in the description. To replace existing chapter lines, provide the revised base description and the new chapter list.
- Pass `hashtags` to append relevant hashtags without duplicating those already in the title or description. Edit the description directly to remove or reposition them. Video tags are a separate metadata field. The approval shows the final description, including timecodes and hashtags.
- List or read timed captions, or upload and replace pre-timed files such as SRT and WebVTT. New caption tracks default to draft. Use timed captions or verified source timestamps when drafting chapters.

## Privacy and terms

This plugin uses YouTube API Services. By using it, you agree to the [YouTube Terms of Service](https://www.youtube.com/t/terms). See the [Google Privacy Policy](https://policies.google.com/privacy).

OpenCode stores aliases and channel IDs locally, and keeps Google OAuth credentials in its credential store. The plugin contacts Google and YouTube to authorize and carry out requested actions, including uploads. It has no separate data service or analytics cache. Tool inputs and results are part of the OpenCode session, so they can be sent to the selected AI provider and retained in OpenCode history. Delete the session to remove its local tool history. You can disconnect a channel in OpenCode, remove its alias and ID, and revoke access in [Google Account settings](https://myaccount.google.com/permissions). Contact the developer through [Moroz Inc.](https://moroz.cc).

## License

[MIT License](LICENSE). Developed by [Moroz Inc.](https://moroz.cc).
