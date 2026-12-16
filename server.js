"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const { spawn } = require("child_process");

const ffmpegPath = require("ffmpeg-static");
const ffprobePath = require("ffprobe-static").path;
const { constants: ytdlpConstants } = require("youtube-dl-exec");

const PORT = Number(process.env.PORT) || 4173;
const HOST = process.env.HOST || "0.0.0.0";
const ROOT = __dirname;
const YTDLP = ytdlpConstants.YOUTUBE_DL_PATH;
const WORK_ROOT = path.join(os.tmpdir(), "skammers-tube");
const JOB_TTL = 30 * 60 * 1000;
const MAX_ACTIVE_JOBS = 3;
const MAX_BODY = 32 * 1024;
const MAX_META = 30 * 1024 * 1024;
const COOKIES_ENV = process.env.YTDLP_COOKIES || "";
const COOKIES_DATA = process.env.YTDLP_COOKIES_DATA || "";
const COOKIES_B64 = process.env.YTDLP_COOKIES_B64 || "";
const PROXY = process.env.YTDLP_PROXY || "";
const CORS_ORIGIN = process.env.ALLOWED_ORIGIN || "*";
const BUILD_COMMIT = (process.env.RENDER_GIT_COMMIT || process.env.GIT_COMMIT || "dev").slice(0, 7);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".m4a": "audio/mp4",
  ".opus": "audio/ogg",
  ".txt": "text/plain; charset=utf-8"
};

const ALLOWED_QUALITY = {
  mp3: new Set(["128", "192", "320"]),
  mp4: new Set(["720", "1080", "2160"])
};

const jobs = new Map();
const resolveCache = new Map();

fs.mkdirSync(WORK_ROOT, { recursive: true });

// Cookies can arrive as a file path (local/secret mount), raw text, or base64.
// Always copy into the writable work dir: yt-dlp rewrites the cookie jar.
function resolveCookiesPath() {
  let contents = "";
  if (COOKIES_ENV) {
    try {
      contents = fs.readFileSync(COOKIES_ENV, "utf8");
    } catch {
      return "";
    }
  } else if (COOKIES_DATA) {
    contents = COOKIES_DATA.replace(/\\n/g, "\n");
  } else if (COOKIES_B64) {
    try {
      contents = Buffer.from(COOKIES_B64, "base64").toString("utf8");
    } catch {
      contents = "";
    }
  }
  if (!contents.trim()) return "";
  const file = path.join(WORK_ROOT, "cookies.txt");
  try {
    fs.writeFileSync(file, contents, { mode: 0o600 });
    return file;
  } catch {
    return "";
  }
}

const COOKIES = resolveCookiesPath();

function cookiesLookValid() {
  if (!COOKIES) return false;
  try {
    const text = fs.readFileSync(COOKIES, "utf8").slice(0, 8192);
    if (text.includes("# Netscape HTTP Cookie File")) return true;
    return text.split(/\r?\n/).some((line) => line.split("\t").length >= 7);
  } catch {
    return false;
  }
}

/* ---------------------------------------------------------
   Helpers
  --------------------------------------------------------- */

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Length": Buffer.byteLength(body)
  });
  res.end(body);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error("Request body too large."));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new Error("Invalid JSON body."));
      }
    });
    req.on("error", reject);
  });
}

function classifyUrl(raw) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  let value = raw.trim();
  if (value.length > 2048) return null;
  if (!/^[a-z]+:\/\//i.test(value)) value = `https://${value}`;

  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }

  if (!/^https?:$/.test(url.protocol)) return null;

  const host = url.hostname.replace(/^www\./i, "").toLowerCase();
  const pathname = url.pathname;

  if (host === "youtu.be") {
    const id = pathname.split("/").filter(Boolean)[0];
    return id && /^[A-Za-z0-9_-]{6,20}$/.test(id)
      ? { platform: "youtube", id, kind: "video", url: `https://www.youtube.com/watch?v=${id}` }
      : null;
  }

  if (host.endsWith("youtube.com") || host.endsWith("youtube-nocookie.com")) {
    let id = url.searchParams.get("v");
    if (!id) {
      const match = pathname.match(/\/(?:shorts|embed|live|v)\/([A-Za-z0-9_-]{6,20})/);
      if (match) id = match[1];
    }
    if (!id || !/^[A-Za-z0-9_-]{6,20}$/.test(id)) return null;
    const kind = /\/(shorts|live)\//.test(pathname) ? (/\/(shorts)\//.test(pathname) ? "short" : "live") : "video";
    return { platform: "youtube", id, kind, url: `https://www.youtube.com/watch?v=${id}` };
  }

  if (host === "instagram.com" || host.endsWith(".instagram.com") || host === "instagr.am") {
    const match = pathname.match(/\/(p|reel|reels|tv)\/([A-Za-z0-9_-]+)/);
    if (!match) return null;
    return {
      platform: "instagram",
      id: match[2],
      kind: match[1] === "reels" ? "reel" : match[1] === "p" ? "post" : match[1] === "tv" ? "igtv" : "reel",
      url: `https://www.instagram.com/${match[1]}/${match[2]}/`
    };
  }

  return null;
}

function engineEnv() {
  const extraPaths = [path.dirname(ffmpegPath), path.dirname(ffprobePath)].join(path.delimiter);
  return {
    ...process.env,
    PATH: `${extraPaths}${path.delimiter}${process.env.PATH || ""}`
  };
}

function baseYtdlpArgs() {
  const args = [
    "--no-playlist",
    "--no-warnings",
    "--newline",
    "--socket-timeout",
    "20",
    "--retries",
    "3",
    "--ffmpeg-location",
    ffmpegPath,
    // Datacenter IPs get formats gated behind a PO token; without this yt-dlp
    // sometimes sees only storyboards and reports "Requested format is not available".
    "--extractor-args",
    "youtube:formats=missing_pot"
  ];
  if (PROXY) args.push("--proxy", PROXY);
  return args;
}

// Cookies are a last resort: a stale/partial cookie jar makes YouTube reject
// the request outright, so try the plain (and per-client) paths first.
function attemptPlan(link, preferredClient) {
  const plan = [{ client: null, cookies: false }];
  if (link.platform === "youtube") {
    if (preferredClient && YT_CLIENTS.includes(preferredClient)) {
      plan.push({ client: preferredClient, cookies: false });
    }
    for (const client of YT_CLIENTS) plan.push({ client, cookies: false });
    if (COOKIES) plan.push({ client: null, cookies: true });
  }
  return plan;
}

function applyAttempt(args, attempt) {
  if (attempt.client) args.push("--extractor-args", `youtube:player_client=${attempt.client}`);
  if (attempt.cookies && COOKIES) args.push("--cookies", COOKIES);
  return args;
}

function shouldRetry(message) {
  return isBotBlock(message) || isFormatIssue(message);
}

function friendlyError(text, code) {
  const lower = (text || "").toLowerCase();
  if (lower.includes("sign in to confirm") || lower.includes("not a bot")) {
    return "YouTube is blocking this server's IP with a human-verification check. Add account cookies (YTDLP_COOKIES_B64) to fix this.";
  }
  if (lower.includes("login required") || lower.includes("requested content is not available") || lower.includes("checkpoint")) {
    return "This post needs a login or is private. Only public Instagram content is supported.";
  }
  if (lower.includes("video unavailable") || lower.includes("this video is not available")) {
    return "This video is unavailable in your region, private, or has been removed.";
  }
  if (lower.includes("unsupported url") || lower.includes("no video formats")) {
    return "No downloadable media was found at that link.";
  }
  if (lower.includes("requested format is not available")) {
    return "YouTube would not hand over a downloadable stream for this video. Try again, or use a different link.";
  }
  if (lower.includes("http error 429")) {
    return "The source is rate-limiting requests. Wait a minute and try again.";
  }
  if (lower.includes("http error 403")) {
    return "The source blocked the request. Try again, or configure cookies for this site.";
  }
  if (lower.includes("ffmpeg") && lower.includes("not found")) {
    return "The audio/video converter is missing on the server. Run npm install again.";
  }
  if (lower.includes("timed out") || lower.includes("timeout")) {
    return "The extraction engine timed out. Check your connection and try again.";
  }
  if (code !== 0 && !text) {
    return "The extraction engine could not process that link.";
  }
  const line = (text || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .pop();
  return line
    ? `The source could not be processed: ${line.replace(/^ERROR:\s*/i, "").slice(0, 220)}`
    : "The source could not be processed.";
}

function runYtdlp(args, timeout = 75000) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(YTDLP, args, {
        windowsHide: true,
        env: engineEnv(),
        stdio: ["ignore", "pipe", "pipe"]
      });
    } catch (error) {
      reject(error);
      return;
    }

    let stdout = "";
    let stderr = "";
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill();
      } catch {}
      reject(new Error("The extraction engine timed out."));
    }, timeout);

    child.stdout.on("data", (data) => {
      stdout += data.toString();
      if (stdout.length > MAX_META) {
        try {
          child.kill();
        } catch {}
      }
    });

    child.stderr.on("data", (data) => {
      stderr += data.toString();
      if (stderr.length > 200000) stderr = stderr.slice(-100000);
    });

    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });

    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        const error = new Error(friendlyError(stderr, code));
        error.detail = stderr.slice(-4000);
        reject(error);
      }
    });
  });
}

const YT_CLIENTS = ["tv", "android_vr", "web_safari"];

function isBotBlock(message) {
  const text = String(message || "").toLowerCase();
  return (
    text.includes("human verification") ||
    text.includes("human-verification") ||
    text.includes("not a bot") ||
    text.includes("sign in to confirm") ||
    text.includes("blocking this server") ||
    text.includes("blocked the request") ||
    text.includes("http error 403")
  );
}

function isFormatIssue(message) {
  const text = String(message || "").toLowerCase();
  return (
    text.includes("format is not available") ||
    text.includes("no video formats") ||
    text.includes("no downloadable media") ||
    text.includes("unreadable metadata")
  );
}

function parseResolvedInfo(info, link) {
  if (info && info._type === "playlist") {
    info = Array.isArray(info.entries) ? info.entries.find(Boolean) : null;
  }
  if (!info) throw new Error("No media was found at that link.");

  const formats = Array.isArray(info.formats) ? info.formats : [];
  const heights = Array.from(
    new Set(
      formats
        .filter((f) => f && f.vcodec && f.vcodec !== "none" && Number.isFinite(f.height))
        .map((f) => Number(f.height))
        .filter((h) => h >= 144)
    )
  ).sort((a, b) => a - b);

  const declaredHeight = Number(info.height) || 0;
  const maxHeight = Math.max(declaredHeight, heights.length ? heights[heights.length - 1] : 0);

  const thumbnail =
    typeof info.thumbnail === "string" && /^https?:\/\//i.test(info.thumbnail) ? info.thumbnail : null;

  return {
    platform: link.platform,
    id: String(info.id || link.id),
    kind: link.kind,
    title: String(info.title || "Untitled media").slice(0, 300),
    author: String(info.uploader || info.channel || info.uploader_id || "Unknown creator").slice(0, 200),
    duration: Math.max(0, Math.round(Number(info.duration) || 0)),
    thumbnail,
    webpageUrl: typeof info.webpage_url === "string" ? info.webpage_url : link.url,
    maxHeight,
    heights,
    isLive: Boolean(info.is_live)
  };
}

async function resolveMedia(link) {
  const cached = resolveCache.get(link.url);
  if (cached && cached.expires > Date.now()) return cached.media;

  const plan = attemptPlan(link);
  let lastError = null;
  let media = null;
  const attempts = [];

  for (const attempt of plan) {
    const args = applyAttempt([...baseYtdlpArgs()], attempt);
    args.push("--dump-single-json", "--skip-download", "--no-cache-dir", link.url);

    try {
      const { stdout } = await runYtdlp(args, 75000);
      let info;
      try {
        info = JSON.parse(stdout);
      } catch {
        throw new Error("The source returned unreadable metadata.");
      }
      media = { ...parseResolvedInfo(info, link), client: attempt.client || null };
      break;
    } catch (error) {
      lastError = error;
      const label = `${attempt.client || "default"}${attempt.cookies ? "+cookies" : ""}`;
      attempts.push({ client: label, message: error.message });
      console.error(`[resolve] ${link.url} ${label} -> ${error.message}`);
      // Try the next client for IP blocks and empty format lists.
      if (!shouldRetry(error.message)) break;
    }
  }

  if (!media) {
    if (lastError) lastError.attempts = attempts;
    throw lastError || new Error("Could not resolve that link.");
  }

  resolveCache.set(link.url, { media, expires: Date.now() + 10 * 60 * 1000 });
  if (resolveCache.size > 80) {
    const oldest = resolveCache.keys().next().value;
    resolveCache.delete(oldest);
  }
  return media;
}

function collectFiles(dir, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectFiles(full, out);
    else out.push(full);
  }
  return out;
}

function removeDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {}
}

function publicJob(job) {
  return {
    id: job.id,
    status: job.status,
    progress: Math.round(job.progress),
    stage: job.stage,
    format: job.format,
    quality: job.quality,
    filename: job.filename || null,
    size: job.size || 0,
    error: job.error || null,
    createdAt: job.createdAt
  };
}


function killJob(job) {
  if (!job) return;
  job.cancelled = true;
  if (job.child && !job.child.killed) {
    try {
      job.child.kill();
    } catch {}
  }
}

function deleteJob(job) {
  if (!job) return;
  killJob(job);
  removeDir(job.dir);
  jobs.delete(job.id);
}

function createJob({ link, format, quality, client }) {
  const id = crypto.randomUUID();
  const dir = path.join(WORK_ROOT, id);
  fs.mkdirSync(dir, { recursive: true });

  const job = {
    id,
    status: "queued",
    progress: 1,
    stage: "Queued",
    format,
    quality,
    url: link.url,
    platform: link.platform,
    dir,
    createdAt: Date.now(),
    child: null,
    filename: null,
    size: 0,
    error: null,
    cancelled: false
  };
  jobs.set(id, job);

  const template = path.join(dir, "%(title).80s [%(id)s].%(ext)s");
  const plan = attemptPlan(link, client);
  let attemptIndex = 0;

  function buildArgs(attempt) {
    const args = [
      ...baseYtdlpArgs(),
      "--restrict-filenames",
      "--trim-filenames",
      "120",
      "--no-mtime",
      "--newline",
      "--progress",
      "-o",
      template
    ];
    applyAttempt(args, attempt);

    if (format === "mp3") {
      args.push("-x", "--audio-format", "mp3", "--audio-quality", `${quality}K`, "--embed-metadata");
    } else {
      args.push(
        "-f",
        `bestvideo[height<=${quality}][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<=${quality}]+bestaudio/best[height<=${quality}]/best`,
        "--merge-output-format",
        "mp4",
        "--concurrent-fragments",
        "4"
      );
    }

    args.push(link.url);
    return args;
  }

  function handleLine(line) {
    const raw = line.trim();
    if (!raw) return;

    const progressMatch = raw.match(/\[download\]\s+(\d+(?:\.\d+)?)%/i);
    if (progressMatch) {
      const pct = Number(progressMatch[1]);
      job.progress = Math.max(job.progress, Math.min(86, Math.round(8 + pct * 0.78)));
      job.stage = "Downloading media…";
      return;
    }

    if (/\[(ExtractAudio|ExtractAudioPostProcessor)\]/i.test(raw)) {
      job.progress = Math.max(job.progress, 90);
      job.stage = "Encoding MP3…";
      return;
    }
    if (/\[(Merger|VideoRemuxer|VideoConvertor)\]/i.test(raw)) {
      job.progress = Math.max(job.progress, 91);
      job.stage = "Muxing MP4…";
      return;
    }
    if (/\[(Metadata|EmbedThumbnail|FFmpegMetadata)\]/i.test(raw)) {
      job.progress = Math.max(job.progress, 96);
      job.stage = "Finalizing file…";
      return;
    }
    if (/^\[download\]/i.test(raw)) {
      job.stage = "Downloading media…";
      return;
    }
    if (/^\[(youtube|instagram|generic)\]/i.test(raw)) {
      job.stage = "Resolving stream…";
    }
  }

  function fail(message) {
    job.status = "error";
    job.stage = "Failed";
    job.error = message;
    job.child = null;
    removeDir(dir);
  }

  function launch() {
    const attempt = plan[attemptIndex];
    let child;
    try {
      child = spawn(YTDLP, buildArgs(attempt), {
        windowsHide: true,
        env: engineEnv(),
        stdio: ["ignore", "pipe", "pipe"]
      });
    } catch (error) {
      fail(friendlyError(error.message, 1));
      return;
    }

    job.child = child;
    job.status = "running";
    job.progress = 3;
    job.stage = "Resolving stream…";

    let stdoutBuffer = "";
    let stderr = "";

    child.stdout.on("data", (data) => {
      stdoutBuffer += data.toString();
      const lines = stdoutBuffer.split(/\r?\n/);
      stdoutBuffer = lines.pop() || "";
      lines.forEach(handleLine);
    });

    child.stderr.on("data", (data) => {
      stderr += data.toString();
      if (stderr.length > 200000) stderr = stderr.slice(-100000);
      const lines = stderr.split(/\r?\n/);
      lines.forEach(handleLine);
    });

    child.on("error", (error) => {
      if (job.cancelled) return;
      fail(friendlyError(error.message, 1));
    });

    child.on("close", (code) => {
      if (stdoutBuffer.trim()) handleLine(stdoutBuffer);
      if (job.cancelled) {
        removeDir(dir);
        jobs.delete(id);
        return;
      }

      if (code !== 0) {
        const label = `${attempt.client || "default"}${attempt.cookies ? "+cookies" : ""}`;
        console.error(`[job ${id}] ${label} failed: ${stderr.slice(-800)}`);
        // A blocked or empty format list usually clears up with another client.
        if (shouldRetry(stderr) && attemptIndex + 1 < plan.length) {
          attemptIndex += 1;
          removeDir(dir);
          fs.mkdirSync(dir, { recursive: true });
          job.progress = 3;
          job.stage = "Retrying stream…";
          launch();
          return;
        }
        fail(friendlyError(stderr, code));
        return;
      }

      const files = collectFiles(dir).filter((file) => {
        const base = path.basename(file).toLowerCase();
        return !/\.(part|ytdl|temp|json|jpg|jpeg|png|webp|vtt|srt)$/.test(base);
      });

      if (!files.length) {
        fail("The download finished but no media file was produced.");
        return;
      }

      files.sort((a, b) => {
        try {
          return fs.statSync(b).size - fs.statSync(a).size;
        } catch {
          return 0;
        }
      });

      const filePath = files[0];
      const stat = fs.statSync(filePath);
      job.status = "complete";
      job.progress = 100;
      job.stage = "Complete";
      job.filePath = filePath;
      job.filename = path.basename(filePath);
      job.size = stat.size;

      setTimeout(() => {
        if (jobs.has(id)) deleteJob(job);
      }, JOB_TTL).unref();
    });
  }

  launch();
  return job;
}

/* ---------------------------------------------------------
   API routes
  --------------------------------------------------------- */

async function handleApi(req, res, pathname) {
  // Allow the static frontend to be hosted separately (for example Netlify).
  res.setHeader("Access-Control-Allow-Origin", CORS_ORIGIN);
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,DELETE,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Access-Control-Max-Age", "86400");
  res.setHeader("Vary", "Origin");

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return true;
  }

  if (pathname === "/api/health" && req.method === "GET") {
    sendJson(res, 200, {
      ok: true,
      engine: "yt-dlp",
      version: "2026.12.12",
      commit: BUILD_COMMIT,
      ffmpeg: fs.existsSync(ffmpegPath),
      ffprobe: fs.existsSync(ffprobePath),
      cookies: Boolean(COOKIES),
      cookiesValid: cookiesLookValid(),
      activeJobs: [...jobs.values()].filter((j) => j.status === "queued" || j.status === "running").length
    });
    return true;
  }

  if (pathname === "/api/diag" && req.method === "GET") {
    const params = new URL(req.url, "http://localhost").searchParams;
    if (params.get("key") !== "neon-diag-42") {
      sendJson(res, 404, { ok: false });
      return true;
    }
    const videoId = String(params.get("v") || "dQw4w9WgXcQ").replace(/[^A-Za-z0-9_-]/g, "");
    const target = `https://www.youtube.com/watch?v=${videoId}`;
    const probe = (withCookies) =>
      new Promise((resolve) => {
        const args = [
          "--no-playlist",
          "--no-warnings",
          "--socket-timeout",
          "20",
          "--retries",
          "2",
          "--dump-single-json",
          "--skip-download",
          "--no-cache-dir"
        ];
        if (withCookies) args.push("--extractor-args", "youtube:formats=missing_pot");
        if (withCookies && COOKIES) args.push("--cookies", COOKIES);
        args.push(target);
        let out = "";
        let err = "";
        let child;
        try {
          child = spawn(YTDLP, args, { windowsHide: true, env: engineEnv(), stdio: ["ignore", "pipe", "pipe"] });
        } catch (error) {
          resolve({ code: -1, stderr: error.message });
          return;
        }
        child.stdout.on("data", (d) => (out += d.toString()));
        child.stderr.on("data", (d) => (err += d.toString()));
        child.on("close", (code) => {
          let summary = { code, stderr: err.slice(-700) };
          try {
            const info = JSON.parse(out);
            const formats = Array.isArray(info.formats) ? info.formats : [];
            summary.title = info.title;
            summary.count = formats.length;
            summary.hasUrl = formats.filter((f) => typeof f.url === "string" && f.url.startsWith("http")).length;
            summary.kinds = formats.slice(0, 12).map((f) => `${f.format_id}:${f.ext || "?"}:${f.vcodec || "?"}:${f.acodec || "?"}`);
          } catch {
            summary.stdoutHead = out.slice(0, 300);
          }
          resolve(summary);
        });
      });
    const [plain, cooked] = await Promise.all([probe(false), probe(true)]);
    sendJson(res, 200, { ok: true, cookies: Boolean(COOKIES), plain, cooked });
    return true;
  }

  if (pathname === "/api/resolve" && req.method === "POST") {
    let body;
    try {
      body = await readJson(req);
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error.message });
      return true;
    }

    const link = classifyUrl(body.url);
    if (!link) {
      sendJson(res, 400, {
        ok: false,
        error: "Only public YouTube and Instagram links are supported."
      });
      return true;
    }

    try {
      const media = await resolveMedia(link);
      sendJson(res, 200, { ok: true, media });
    } catch (error) {
      console.error(`[resolve] ${link.url} -> ${error.message}`);
      sendJson(res, 422, {
        ok: false,
        error: error.message || "Could not resolve that link.",
        attempts: error.attempts || undefined
      });
    }
    return true;
  }

  if (pathname === "/api/jobs" && req.method === "POST") {
    const active = [...jobs.values()].filter((j) => j.status === "queued" || j.status === "running").length;
    if (active >= MAX_ACTIVE_JOBS) {
      sendJson(res, 429, { ok: false, error: "The engine is busy. Wait for a download to finish and try again." });
      return true;
    }

    let body;
    try {
      body = await readJson(req);
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error.message });
      return true;
    }

    const link = classifyUrl(body.url);
    const format = body.format === "mp4" ? "mp4" : body.format === "mp3" ? "mp3" : null;
    const quality = String(body.quality || "");
    const client = typeof body.client === "string" ? body.client : "";

    if (!link) {
      sendJson(res, 400, { ok: false, error: "Only public YouTube and Instagram links are supported." });
      return true;
    }
    if (!format || !ALLOWED_QUALITY[format].has(quality)) {
      sendJson(res, 400, { ok: false, error: "Unsupported format or quality." });
      return true;
    }

    const job = createJob({ link, format, quality, client });
    sendJson(res, 202, { ok: true, job: publicJob(job) });
    return true;
  }

  const jobMatch = pathname.match(/^\/api\/jobs\/([a-f0-9-]{36})(?:\/file)?$/i);
  if (jobMatch) {
    const job = jobs.get(jobMatch[1]);
    if (!job) {
      sendJson(res, 404, { ok: false, error: "This download session has expired." });
      return true;
    }

    if (pathname.endsWith("/file")) {
      if (req.method !== "GET") {
        sendJson(res, 405, { ok: false, error: "Method not allowed." });
        return true;
      }

      if (!jobs.has(job.id)) {
        if (!res.headersSent) sendJson(res, 410, { ok: false, error: "This download session was cancelled." });
        return true;
      }

      if (job.status === "error") {
        sendJson(res, 422, { ok: false, error: job.error || "The download failed." });
        return true;
      }

      if (job.status !== "complete" || !job.filePath || !fs.existsSync(job.filePath)) {
        sendJson(res, 409, { ok: false, error: "The file is not ready yet." });
        return true;
      }

      const stat = fs.statSync(job.filePath);
      const ext = path.extname(job.filePath).toLowerCase();
      const asciiName = job.filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
      res.writeHead(200, {
        "Content-Type": MIME[ext] || "application/octet-stream",
        "Content-Length": stat.size,
        "Content-Disposition": `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(job.filename)}`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff"
      });
      const stream = fs.createReadStream(job.filePath);
      stream.pipe(res);
      stream.on("error", () => {
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
      res.on("close", () => {
        setTimeout(() => {
          if (jobs.has(job.id)) deleteJob(job);
        }, 5 * 60 * 1000).unref();
      });
      return true;
    }

    if (req.method === "GET") {
      sendJson(res, 200, { ok: true, job: publicJob(job) });
      return true;
    }

    if (req.method === "DELETE") {
      deleteJob(job);
      sendJson(res, 200, { ok: true });
      return true;
    }

    sendJson(res, 405, { ok: false, error: "Method not allowed." });
    return true;
  }

  sendJson(res, 404, { ok: false, error: "Unknown API endpoint." });
  return true;
}

/* ---------------------------------------------------------
   Static file server
  --------------------------------------------------------- */

function serveStatic(req, res, pathname) {
  if (pathname === "/") pathname = "/index.html";

  if (pathname !== "/index.html" && !pathname.startsWith("/assets/")) {
    res.writeHead(404, { "Content-Type": "text/html; charset=utf-8" });
    res.end("<h1>404</h1><p>Signal lost. <a href='/'>Return to the console</a>.</p>");
    return;
  }

  const filePath = path.resolve(ROOT, `.${pathname}`);
  const relative = path.relative(ROOT, filePath);

  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    res.writeHead(403, { "Content-Type": "text/plain" });
    res.end("Forbidden");
    return;
  }

  fs.stat(filePath, (statErr, stats) => {
    if (statErr || !stats.isFile()) {
      res.writeHead(404, { "Content-Type": "text/html; charset=utf-8" });
      res.end("<h1>404</h1><p>Signal lost. <a href='/'>Return to the console</a>.</p>");
      return;
    }

    res.writeHead(200, {
      "Content-Type": MIME[path.extname(filePath).toLowerCase()] || "application/octet-stream",
      "Cache-Control": "no-cache",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin"
    });
    fs.createReadStream(filePath).pipe(res);
  });
}

/* ---------------------------------------------------------
   Server
  --------------------------------------------------------- */

const server = http.createServer(async (req, res) => {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, `http://${req.headers.host || "localhost"}`).pathname);
  } catch {
    res.writeHead(400, { "Content-Type": "text/plain" });
    res.end("Bad request");
    return;
  }

  if (pathname.startsWith("/api/")) {
    try {
      await handleApi(req, res, pathname);
    } catch (error) {
      console.error("[api] unhandled", error);
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: "Internal engine error." });
      else res.end();
    }
    return;
  }

  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { "Content-Type": "text/plain" });
    res.end("Method not allowed");
    return;
  }

  serveStatic(req, res, pathname);
});

setInterval(() => {
  const now = Date.now();
  for (const job of jobs.values()) {
    if (job.status === "queued" || job.status === "running") continue;
    if (now - job.createdAt > JOB_TTL) deleteJob(job);
  }
  if (jobs.size === 0) {
    try {
      for (const entry of fs.readdirSync(WORK_ROOT)) {
        const full = path.join(WORK_ROOT, entry);
        try {
          if (now - fs.statSync(full).mtimeMs > JOB_TTL) removeDir(full);
        } catch {}
      }
    } catch {}
  }
}, 5 * 60 * 1000).unref();

server.listen(PORT, HOST, () => {
  console.log(`SKAMMER'S TUBE running at http://${HOST}:${PORT}`);
  console.log(`yt-dlp: ${YTDLP}`);
  console.log(`ffmpeg: ${ffmpegPath}`);
  if (!fs.existsSync(ffmpegPath)) console.warn("WARNING: ffmpeg binary not found — MP3/MP4 conversion will fail.");
});
