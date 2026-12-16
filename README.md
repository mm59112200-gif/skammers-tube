# SKAMMER'S TUBE

A neon, futuristic web console that turns public **YouTube** and **Instagram**
links into downloadable **MP3** or **MP4** files. The UI runs in the browser;
extraction and conversion run locally through `yt-dlp` + `ffmpeg`, so no
third-party service ever receives your links.

## Highlights

- YouTube + Instagram URL detection with automatic platform switching
- MP3 audio extraction at 128 / 192 / 320 kbps
- MP4 video up to the best resolution the source provides (720p / 1080p / 4K)
- Live job progress, cancel support, and a real browser file save
- Responsive neon interface with animated background and motion-reduction support
- Graceful preview mode when the local engine is not running

## Requirements

- Node.js 18+ (Node 24 recommended)
- Windows, macOS, or Linux
- Internet access to reach the source platform

Runtime binaries are installed with the npm dependencies:

- `yt-dlp` via `youtube-dl-exec`
- `ffmpeg` via `ffmpeg-static`
- `ffprobe` via `ffprobe-static`

## Install and run

```bash
npm install
npm start
```

Open <http://127.0.0.1:4173>.

For development with auto-restart:

```bash
npm run dev
```

## Usage

1. Paste a public YouTube or Instagram link (or press **Try a sample link**).
2. Press **Analyze link** and wait for the metadata card.
3. Choose **MP3** or **MP4** and a quality.
4. Press **Download**. Progress is reported live; when the job finishes the file
   is saved through your browser. A **Save file** link stays available as a
   fallback.

Only download content you own or have permission to use, and respect each
platform's terms of service.

## API

| Method | Endpoint | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Engine status and active job count |
| `POST` | `/api/resolve` | Fetch metadata for `{ "url": "..." }` |
| `POST` | `/api/jobs` | Create a job: `{ "url", "format": "mp3"\|"mp4", "quality" }` |
| `GET` | `/api/jobs/:id` | Poll job status and progress |
| `GET` | `/api/jobs/:id/file` | Download the finished file |
| `DELETE` | `/api/jobs/:id` | Cancel a job and remove its temp files |

Jobs expire automatically. Completed files are removed after a short grace
period, and the API allows at most three concurrent jobs.

## Configuration

| Variable | Effect |
| --- | --- |
| `PORT` | Server port (default `4173`) |
| `HOST` | Bind address (default `0.0.0.0`; use `127.0.0.1` for local-only) |
| `ALLOWED_ORIGIN` | CORS origin for a separately hosted frontend (default `*`) |
| `YTDLP_COOKIES` | Path to a cookies file for sources that require sign-in |
| `YTDLP_COOKIES_DATA` | Raw Netscape cookies text (use `\n` for newlines) |
| `YTDLP_COOKIES_B64` | Base64-encoded Netscape cookies (easiest on hosted envs) |
| `YTDLP_PROXY` | Proxy URL passed to `yt-dlp` |

## Deploy

### Home PC + free Cloudflare tunnel (recommended for real YouTube downloads)

YouTube blocks most datacenter IPs (Render, Railway, Netlify functions) with a
"Sign in to confirm you're not a bot" check, even with cookies. A home
connection is not blocked, so the reliable free setup is:

- the interface can stay on Render / Netlify / GitHub Pages
- the real engine runs on your PC
- a free Cloudflare quick tunnel gives it a public HTTPS URL

On Windows just double-click **`START-SKAMMERS-TUBE.cmd`**. It will:

1. install dependencies the first time,
2. start `server.js` on <http://127.0.0.1:4173>,
3. download `cloudflared` once into `tools/`,
4. open a public `https://<random>.trycloudflare.com` URL,
5. open the site with `?api=<tunnel>` so the browser uses that engine.

The `?api=` link is remembered in local storage, so the tunnel URL can change
between runs without editing code. To reset it, open the site without the
parameter and run this in the browser console:

```js
localStorage.removeItem("skammers-api-base");
```

Closing the startup window stops both the engine and the tunnel. Set the
machine to never sleep while you need the site online.

### Netlify — static interface only

Netlify cannot run Node, `yt-dlp`, or `ffmpeg`, so it can only host the
interface (preview mode). Point the interface at your tunnel instead:

```
https://your-site.netlify.app/?api=https://<random>.trycloudflare.com
```

The engine sends CORS headers, so the remote console can create jobs and fetch
files.

### Render / Railway — full app, datacenter IP caveat

The repository ships with a `Dockerfile` and a `render.yaml` blueprint:

1. Push this folder to a GitHub repository.
2. On Render choose **New → Blueprint** and select the repo, or on Railway
   choose **Deploy from GitHub** (the Dockerfile is detected automatically).
3. Open the generated URL. `/api/health` should report `"ok": true`.

Free instances sleep when idle, so the first request after a pause is slow.
The engine already retries several player clients and falls back to cookies,
but on shared datacenter IPs YouTube can still refuse every request. Use the
home-PC tunnel above when that happens.

#### Keeping the free Render service awake (24/7)

Render's free web service sleeps after ~15 minutes without traffic, and the
free plan includes 750 instance hours per month (a single always-on service
uses about 720). An external ping keeps it warm:

1. Deploy and copy the public URL, for example
   `https://skammers-tube.onrender.com`.
2. Create a free account at <https://cron-job.org>.
3. New cron job: URL `https://skammers-tube.onrender.com/api/health`,
   interval **every 10 minutes**, method `GET`.
4. Save. The service now stays awake around the clock.

Notes for the free tier:

- If the ping stops, the next visit takes 30–60 seconds to wake up.
- `512 MB` RAM is enough for MP3 and 720p/1080p MP4; 4K jobs may be tight.
- YouTube sometimes asks datacenter IPs for verification. If that happens,
  export cookies from a signed-in browser and set `YTDLP_COOKIES_B64`
  (base64 of the Netscape `cookies.txt`) in Render's environment variables.

### VPS

```bash
npm ci --omit=dev
HOST=0.0.0.0 PORT=4173 npm start
```

Put Nginx or Caddy in front for TLS.

## Troubleshooting

- **"Preview build" chip instead of "Live engine"** — the API is unreachable.
  Start the server with `npm start` and reload.
- **YouTube asks for human verification** — wait a moment and retry, or provide
  cookies through `YTDLP_COOKIES` / `YTDLP_COOKIES_DATA` / `YTDLP_COOKIES_B64`.
  On cloud hosts this is common because datacenter IPs are flagged.

  Fastest fix on Render:

  1. Install the **Get cookies.txt LOCALLY** browser extension.
  2. Sign in to YouTube (a secondary account is safer), open youtube.com, export
     `cookies.txt`.
  3. In PowerShell:
     ```powershell
     [Convert]::ToBase64String([IO.File]::ReadAllBytes("cookies.txt")) | Set-Clipboard
     ```
  4. Render → your service → **Environment** → add `YTDLP_COOKIES_B64` and
     paste the clipboard value → **Save** (redeploy).
  5. Retry the link. Re-export the cookies when they expire (usually weeks).
- **Instagram post needs a login** — private or age-restricted posts are not
  supported; only public media can be fetched.
- **Conversion fails** — run `npm install` again to restore the bundled
  `ffmpeg` / `ffprobe` binaries.

## Project structure

```
index.html            Interface markup
assets/css/styles.css Neon styling and responsive layout
assets/js/app.js      UI engine, live API client, preview fallback
server.js             Static server + yt-dlp extraction API
Dockerfile            Container image for Render / Railway / Fly.io
render.yaml           Render blueprint (Docker deploy)
SKAMMERS-TUBE-netlify.zip  Static build for Netlify drop
```
