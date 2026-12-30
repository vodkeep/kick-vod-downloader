# Kick VOD & Clip Downloader (Chrome / Edge Extension)

A free, open-source MV3 browser extension to download public Kick VODs and clips directly in your browser as clean, edit-ready `.mp4` files (up to `1080p60`). Trim just the start and end range you need, with zero watermarks, zero backend servers, and zero tracking.

![Kick VOD Downloader options and time range trimming](docs/screenshots/vod-options-dark.png)

![Download complete saving MP4 directly to disk](docs/screenshots/download-complete-dark.png)

## Ways to Use / Install

- **No Install (Online Web Tool):** Paste any public Kick VOD or clip link at [vodkeep.com/en/tools/kick-vod-downloader](https://www.vodkeep.com/en/tools/kick-vod-downloader/?utm_source=github&utm_medium=readme&utm_campaign=kick_vod_downloader_oss).
- **Microsoft Edge (`v0.2.0` Live):** Install from [Microsoft Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/gakkfjicbecealonpnjlnefdofadjcjn).
- **Chrome / Brave / Arc (`v0.2.0` Live):** Install from [Chrome Web Store](https://chromewebstore.google.com/detail/vod-downloader-for-kick/fjcpobckiedlnpamhhnmgfknekhfgccn).
- **Manual Load (`.zip`):** Download `kick-vod-downloader-0.2.0-chrome.zip` from [GitHub Releases](https://github.com/vodkeep/kick-vod-downloader/releases/latest), unzip it, open `chrome://extensions`, enable **Developer mode**, and click **Load unpacked** pointing to the unzipped folder.
- **Build from Source** (Node 20+, pnpm 10+, Chrome/Edge 116+):

```bash
pnpm install
pnpm typecheck
pnpm test
pnpm build     # outputs to .output/chrome-mv3/
pnpm zip       # packages .output/kick-vod-downloader-0.2.0-chrome.zip
```

To verify the full download pipeline against a live public VOD (requires `ffmpeg`):

```bash
pnpm smoke https://kick.com/<channel>/videos/<uuid>
```

## 60s Walkthrough Videos

- **English:** [How to Download Kick VODs & Clips Free (1080p60 MP4)](https://youtu.be/KRvgpa2JdKk)
- **Español:** [Cómo Descargar Clips de Kick, Videos y VODs Gratis (1080p60 MP4)](https://youtu.be/1UYmqXvWt8c)
- **Türkçe:** [Kick Klip İndir, Kick VOD ve Video İndirme (Ücretsiz 1080p60 MP4)](https://youtu.be/NCFjkbzBuHw)

## Multilingual Online Pages

- **Español:** [Descargar VODs y Clips de Kick](https://www.vodkeep.com/es/tools/kick-vod-downloader/?utm_source=github&utm_medium=readme&utm_campaign=kick_vod_downloader_oss)
- **Türkçe:** [Kick VOD ve Klip İndir](https://www.vodkeep.com/en/tools/kick-vod-downloader/?utm_source=github&utm_medium=readme&utm_campaign=kick_vod_downloader_oss)
- **简体中文:** [Kick 回放与片段在线下载](https://www.vodkeep.com/zh/tools/kick-vod-downloader/?utm_source=github&utm_medium=readme&utm_campaign=kick_vod_downloader_oss)

## How It Works & Why Custom Progressive MP4

```text
kick.com button ─▶ background ─▶ dedicated downloads tab (one per video)
                                      │
          kick-api metadata & m3u8 ◀──┤
                                      ▼
  concurrent HLS segment scheduler ─▶ Web Worker TS demuxer ─▶ progressive MP4 muxer (co64) ─▶ your disk
```

Downloads run inside a dedicated tab rather than a service worker (which browsers suspend after ~30 seconds of idle time) or a popup (which closes when the OS save dialog opens).

Instead of wrapping raw fragmented MP4 segments, this extension uses a lightweight TypeScript TS demuxer (`utils/ts-demux.ts`) and progressive MP4 muxer (`utils/mp4-muxer.ts`):

- **Zero re-encoding:** Original video and audio streams are remuxed locally without quality loss.
- **Multi-hour VOD safe:** Uses 64-bit `co64` chunk offsets and `mdat` sizes so recordings over 4 GB remain valid.
- **Editor friendly:** Produces constant `60fps` timestamps and a standard `moov` index compatible with QuickTime, Premiere Pro, DaVinci Resolve, and Final Cut Pro.
- **Uses your own browser connection:** Zero server proxies, zero upload/download bandwidth limits from third-party servers.

## Privacy & Permissions

- **`storage`:** Stores theme preference (`light`/`dark`/`system`) and syncs download progress to the toolbar popup.
- **Host permissions (`kick.com`, `web.kick.com`, `stream.kick.com`, `clips.kick.com` only):** Reads public VOD/clip metadata and fetches HLS video segments directly from Kick. VOD sub-playlists hosted on `*.cloudfront.net` send `Access-Control-Allow-Origin: *` and require no extra host permission; clips save via the browser's built-in download handler.
- **Zero backend & zero tracking:** There are no API calls to our servers, no accounts, and no analytics SDKs. A few static links point to VodKeep (`www.vodkeep.com`) and open only when you click them (`utm_*` indicates which UI state linked there, containing no video or user data).

## Limitations

- Public Kick VODs and clips only (cannot access subscriber-only or deleted broadcasts).
- Closing the browser stops an active download (no background resume).
- Requires Chromium 116+ (Chrome, Edge, Brave, Arc). Firefox is not currently supported.
- Single download UI per tab; no batch queue, subtitle export, or live stream recording.

Please download content only for personal use and respect creator rights and platform terms.

## Auto-Record Kick Live Streams Before VODs Are Deleted

If a streamer turns replays off or deletes VODs before you get a chance to watch them, [VodKeep Desktop (`vodkeep/vodkeep`)](https://github.com/vodkeep/vodkeep) automatically records live streams with separate `.ass` live chat subtitles across 18 platforms on macOS and Windows — free for 1 room at a time with no time limit and no watermark.

Learn more: [Kick Live Recorder](https://www.vodkeep.com/en/kick-live-recorder/?utm_source=github&utm_medium=readme&utm_campaign=kick_vod_downloader_oss).

## Support

Open an issue on [GitHub Issues](https://github.com/vodkeep/kick-vod-downloader/issues) or email [support@vodkeep.com](mailto:support@vodkeep.com).

## License

[MIT](LICENSE)
