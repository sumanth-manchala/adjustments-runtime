#!/usr/bin/env node
// Film the standalone Curve Studio Stageshow walkthrough into an animated GIF + H.264 MP4.
//
// Usage:
//   node scripts/film_demo.mjs [--url http://localhost:5173/?demo=stageshow&capture=1]
//                              [--gif docs/images/curve-studio-demo.gif]
//                              [--mp4 docs/images/curve-studio-demo.mp4]
//                              [--fps 16] [--slow 2] [--keep-frames]

import { mkdirSync, rmSync, existsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? fallback : args[i + 1];
};
const has = (name) => args.includes(`--${name}`);

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const url = opt("url", "http://localhost:5173/?demo=stageshow&capture=1");
const gifOut = resolve(repoRoot, opt("gif", "docs/images/curve-studio-demo.gif"));
const mp4Out = resolve(repoRoot, opt("mp4", "docs/images/curve-studio-demo.mp4"));
const fps = Number(opt("fps", "16"));
const slow = Number(opt("slow", "2"));
const keepFrames = has("keep-frames");
const framesDir = join(tmpdir(), "cs-demo-frames");
const palettePath = join(framesDir, "palette.png");

async function loadPlaywright() {
  const candidates = [
    join(repoRoot, "apps/adjustments-ui/node_modules/playwright-core/index.mjs"),
    join(repoRoot, ".agents/skills/stageshow/node_modules/playwright-core/index.mjs"),
  ];
  for (const c of candidates) {
    if (existsSync(c)) return await import(pathToFileURL(c).href);
  }
  return await import("playwright-core");
}

function runFfmpeg(ffArgs, label) {
  const res = spawnSync("ffmpeg", ffArgs, { encoding: "utf8" });
  if (res.status !== 0) {
    throw new Error(`ffmpeg failed (${label}): ${res.stderr || res.error?.message}`);
  }
}

function fmtSize(p) {
  const bytes = statSync(p).size;
  return bytes >= 1024 * 1024
    ? `${(bytes / (1024 * 1024)).toFixed(2)} MB`
    : `${(bytes / 1024).toFixed(1)} KB`;
}

if (existsSync(framesDir)) rmSync(framesDir, { recursive: true, force: true });
mkdirSync(framesDir, { recursive: true });
mkdirSync(dirname(gifOut), { recursive: true });
mkdirSync(dirname(mp4Out), { recursive: true });

const { chromium } = await loadPlaywright();
async function launchBrowser() {
  if (process.env.CHROME_PATH) {
    return await chromium.launch({ executablePath: process.env.CHROME_PATH });
  }
  try {
    return await chromium.launch();
  } catch {
    try {
      return await chromium.launch({ channel: "chrome" });
    } catch {
      throw new Error(
        "No Chromium/Chrome binary found. Run:\n" +
          "  pixi run pnpm --dir apps/adjustments-ui exec playwright-core install chromium\n" +
          "or set CHROME_PATH to an existing browser binary."
      );
    }
  }
}
const browser = await launchBrowser();

try {
  const page = await browser.newPage({
    viewport: { width: 960, height: 600 },
    deviceScaleFactor: 2,
    reducedMotion: "no-preference",
  });

  await page.addInitScript((s) => {
    window.__stageshow = { slow: s };
  }, slow);

  if (slow > 1) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Animation.enable");
    await cdp.send("Animation.setPlaybackRate", { playbackRate: 1 / slow });
  }

  console.log(`Opening ${url} (fps=${fps}, slow=${slow}x)...`);
  await page.goto(url, { waitUntil: "networkidle", timeout: 45000 });
  await page.waitForSelector(".ss-stage", { timeout: 15000 });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForFunction(
    () => {
      const st = document.querySelector(".ss-stage");
      return st && !st.hasAttribute("data-placing");
    },
    null,
    { timeout: 10000 },
  );

  // Wait for the very beginning of a clean loop cycle (data-mark="open").
  await page.waitForFunction(
    () => document.querySelector(".ss-stage")?.getAttribute("data-mark") === "open",
    null,
    { timeout: 20000 * slow },
  );

  const stage = await page.$(".ss-stage");
  const clip = await stage.boundingBox();
  if (!clip || clip.width === 0 || clip.height === 0) {
    throw new Error("Could not measure visible .ss-stage bounding box.");
  }

  const wallIntervalMs = (1000 / fps) * slow;
  const maxFrames = Math.ceil(fps * 16);
  let sawReset = false;
  let frame = 0;
  const t0 = Date.now();

  while (frame < maxFrames) {
    const targetTime = t0 + frame * wallIntervalMs;
    const waitMs = targetTime - Date.now();
    if (waitMs > 0) await page.waitForTimeout(waitMs);

    const mark = await stage.getAttribute("data-mark");
    if (mark === "reset") sawReset = true;
    // Stop on the exact seam where the script loops back to "open" after "reset".
    if (sawReset && mark === "open") {
      console.log(`Detected clean loop seam at frame ${frame} (~${(frame / fps).toFixed(2)}s).`);
      break;
    }

    const file = join(framesDir, `frame-${String(frame).padStart(4, "0")}.png`);
    await page.screenshot({ path: file, clip });
    frame += 1;
  }

  console.log(`Captured ${frame} frames (${Math.round(clip.width)}x${Math.round(clip.height)} @ 2x).`);

  const inputPattern = join(framesDir, "frame-%04d.png");

  // 1) H.264 MP4 at full 2x retina (1520x840)
  console.log("Encoding MP4...");
  runFfmpeg(
    [
      "-y",
      "-framerate",
      String(fps),
      "-i",
      inputPattern,
      "-vf",
      "scale=1520:840:flags=lanczos",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-crf",
      "20",
      "-movflags",
      "+faststart",
      mp4Out,
    ],
    "mp4",
  );

  // 2) Crisp 2-pass palettegen/paletteuse animated GIF (760px wide)
  console.log("Generating optimized GIF palette...");
  runFfmpeg(
    [
      "-y",
      "-framerate",
      String(fps),
      "-i",
      inputPattern,
      "-vf",
      `scale=760:-1:flags=lanczos,palettegen=max_colors=192:stats_mode=diff`,
      palettePath,
    ],
    "palettegen",
  );

  console.log("Encoding GIF...");
  runFfmpeg(
    [
      "-y",
      "-framerate",
      String(fps),
      "-i",
      inputPattern,
      "-i",
      palettePath,
      "-lavfi",
      `scale=760:-1:flags=lanczos [x]; [x][1:v] paletteuse=dither=sierra2_4a:diff_mode=rectangle`,
      "-loop",
      "0",
      gifOut,
    ],
    "paletteuse",
  );

  console.log(`Done!\n  GIF: ${gifOut} (${fmtSize(gifOut)})\n  MP4: ${mp4Out} (${fmtSize(mp4Out)})`);
} finally {
  await browser.close();
  if (!keepFrames && existsSync(framesDir)) {
    rmSync(framesDir, { recursive: true, force: true });
  }
}
