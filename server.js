require("dotenv").config();

const express    = require("express");
const path       = require("path");
const fs         = require("fs");
const { spawn }  = require("child_process");
const crypto     = require("crypto");
const mongoose   = require("mongoose");
const { fal }    = require("@fal-ai/client");
const multer     = require("multer");

const app = express();

// Keep the process alive and loud when something escapes a route handler,
// so in-flight requests still get a JSON error instead of a dead connection.
process.on("unhandledRejection", (reason) => {
  console.error("Unhandled rejection:", reason && reason.stack ? reason.stack : reason);
});
process.on("uncaughtException", (err) => {
  console.error("Uncaught exception:", err && err.stack ? err.stack : err);
});

function generateVoiceover(text, outputPath) {
  return new Promise(async (resolve, reject) => {
    try {
      const { OpenAI } = require("openai");
      const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY, timeout: 60000, maxRetries: 1 });

      const speech = await Promise.race([
        openai.audio.speech.create({
          model: "tts-1",
          voice: "onyx",
          input: text.slice(0, 4096),
          speed: 0.95,
        }),
        new Promise((_, t) => setTimeout(() => t(new Error("Voiceover timed out after 75s")), 75000)),
      ]);

      const mp3 = await Promise.race([
        speech,
        new Promise((_, t) => setTimeout(() => t(new Error("Voiceover download timed out")), 30000)),
      ]).catch(() => speech);

      const buffer = Buffer.from(await mp3.arrayBuffer());
      fs.writeFileSync(outputPath, buffer);
      resolve(outputPath);
    } catch (err) {
      reject(err);
    }
  });
}

fal.config({ credentials: process.env.FAL_KEY });

const PORT            = process.env.PORT || 3001;
const VIDEO_DIR       = path.join(__dirname, "public", "videos");
const SCENE_VIDEO_DIR = path.join(__dirname, "public", "scene-videos");
const IMAGE_DIR       = path.join(__dirname, "public", "images");
const TEMP_DIR        = process.platform === "win32"
  ? path.join("C:\\w2v_temp")
  : path.join(__dirname, "temp");

fs.mkdirSync(VIDEO_DIR,       { recursive: true });
fs.mkdirSync(SCENE_VIDEO_DIR, { recursive: true });
fs.mkdirSync(IMAGE_DIR,       { recursive: true });
fs.mkdirSync(TEMP_DIR,        { recursive: true });

// ── Pixabay ───────────────────────────────────────────────────────────────────
const PIXABAY_STOPWORDS = new Set([
  "a","an","the","and","or","of","in","on","at","to","with","wearing","while",
  "into","onto","over","under","up","down","his","her","their","its","this",
  "that","these","those","is","are","was","were","be","being","been","as",
  "for","from","by","he","she","they","it","then","than","so","very","new",
  "freshly","carefully","slowly","gently","begins","scene","shot","close",
  "video","clip","footage","man","woman","person","young","old","adult",
  "visualize","depicts","showing","shows","show","another","other","next",
  "after","before","finally","once","again","professional","cinematic",
  "photography","photorealistic","widescreen","composition","camera","motion",
]);

function sceneTokens(scene) {
  const text = [scene.visual, scene.title, scene.narration]
    .filter(Boolean).join(" ")
    .replace(/^visualize:\s*/i, "");
  const counts = new Map();
  for (const raw of text.toLowerCase().split(/[^a-z0-9]+/)) {
    const w = raw.trim();
    if (w.length < 3 || PIXABAY_STOPWORDS.has(w)) continue;
    // Prefer words from the visual description by double-weighting them.
    const weight = (scene.visual || "").toLowerCase().includes(w) ? 2 : 1;
    counts.set(w, (counts.get(w) || 0) + weight);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([w]) => w);
}

function scoreHit(hit, tokens) {
  const haystack = [hit.tags, hit.title, hit.description]
    .filter(Boolean).join(" ").toLowerCase();
  if (!haystack) return 0;
  let score = 0;
  for (const t of tokens) {
    if (haystack.includes(t)) score += tokens.indexOf(t) === 0 ? 3 : 2;
  }
  return score;
}

function pickBestHit(hits, tokens) {
  let best = null;
  let bestScore = 0;
  for (const hit of hits) {
    const s = scoreHit(hit, tokens);
    if (s > bestScore) { best = hit; bestScore = s; }
  }
  return best ? { hit: best, score: bestScore } : null;
}

const MIN_RELEVANCE_SCORE = 3;

async function searchPixabayImage(tokens, orientation) {
  if (!process.env.PIXABAY_API_KEY) {
    throw new Error("PIXABAY_API_KEY is not configured.");
  }

  // Widen progressively: strict AND-ed keywords first, then broader queries.
  const attempts = [...new Set([tokens.slice(0, 5), tokens.slice(0, 3), tokens.slice(0, 2)])]
    .filter((q) => q.length > 0);

  const seen = new Set();
  let best = null;

  for (const q of attempts) {
    const params = new URLSearchParams({
      key:         process.env.PIXABAY_API_KEY,
      q:           q.join(" "),
      image_type:  "photo",
      orientation: orientation === "portrait" ? "vertical" : "horizontal",
      per_page:    "20",
      safesearch:  "true",
      min_width:   orientation === "portrait" ? "720" : "1280",
    });

    const response = await fetch(`https://pixabay.com/api/?${params.toString()}`, {
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error(`Pixabay API error: ${response.status}`);

    const data = await response.json();
    for (const hit of data.hits || []) {
      const key = hit.id ?? hit.pageURL;
      if (seen.has(key)) continue;
      seen.add(key);
      const candidate = pickBestHit([hit], tokens);
      if (!best || (candidate && candidate.score > best.score)) {
        if (candidate) best = { hit, score: candidate.score };
      }
    }

    if (best && best.score >= MIN_RELEVANCE_SCORE) break; // strong match found
  }

  if (!best || best.score < MIN_RELEVANCE_SCORE) return null;

  console.log(`Pixabay image matched (score ${best.score}):`,
    String(best.hit.tags || best.hit.pageURL || "").slice(0, 120));
  return best.hit.largeImageURL || best.hit.webformatURL || null;
}

const PIXABAY_CATEGORIES = [
  "nature","backgrounds","people","animals","food","buildings","science",
  "transportation","sports","travel","places","industry","textures",
];

function pixabayCategoryFor(tokens) {
  const text = tokens.join(" ");
  for (const c of PIXABAY_CATEGORIES) {
    if (text.includes(c)) return c;
  }
  if (/(farm|field|garden|tree|plant|forest|grass|soil|seed)/.test(text)) return "nature";
  if (/(cook|kitchen|meal|vegetable|tomato|onion|pepper)/.test(text)) return "food";
  if (/(city|street|building|home|house|office)/.test(text)) return "buildings";
  return null;
}

async function searchPixabayVideo(tokens, orientation) {
  if (!process.env.PIXABAY_API_KEY) {
    throw new Error("Pixabay API key is missing.");
  }

  const attempts = [...new Set([tokens.slice(0, 5), tokens.slice(0, 3), tokens.slice(0, 2)])]
    .filter((q) => q.length > 0);

  const seen = new Set();
  let best = null;

  for (const q of attempts) {
    const params = new URLSearchParams({
      key:         process.env.PIXABAY_API_KEY,
      q:           q.join(" "),
      video_type:  "film",
      per_page:    "20",
      safesearch:  "true",
      orientation: orientation === "portrait" ? "vertical" : "horizontal",
    });
    const category = pixabayCategoryFor(tokens);
    if (category) params.set("category", category);

    const response = await fetch(`https://pixabay.com/api/videos/?${params.toString()}`, {
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error(`Pixabay API error: ${response.status}`);

    const data = await response.json();
    for (const hit of data.hits || []) {
      const key = hit.id ?? hit.pageURL;
      if (seen.has(key)) continue;
      seen.add(key);
      const candidate = pickBestHit([hit], tokens);
      if (!best || (candidate && candidate.score > best.score)) {
        if (candidate) best = { hit, score: candidate.score };
      }
    }

    if (best && best.score >= MIN_RELEVANCE_SCORE) break;
  }

  if (!best || best.score < MIN_RELEVANCE_SCORE || !best.hit.videos) return null;

  console.log(`Pixabay video matched (score ${best.score}):`,
    String(best.hit.tags || best.hit.pageURL || "").slice(0, 120));

  const video = best.hit.videos;
  return video.medium?.url || video.small?.url || video.large?.url || null;
}

async function downloadPixabayVideo(videoUrl, filename) {
  fs.mkdirSync(SCENE_VIDEO_DIR, { recursive: true });

  const response = await fetch(videoUrl, { signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw new Error(`Video download failed: ${response.status}`);

  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length === 0) throw new Error("Downloaded video is empty.");

  const filePath = path.join(SCENE_VIDEO_DIR, filename);
  fs.writeFileSync(filePath, buffer);
  return filePath;
}

// ── File upload ───────────────────────────────────────────────────────────────
const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, IMAGE_DIR),
  filename:    (_req, file,  cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, `${crypto.randomUUID()}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.mimetype)) {
      return cb(new Error("Only JPG, PNG and WEBP images are allowed."));
    }
    cb(null, true);
  },
});

// ── MongoDB ───────────────────────────────────────────────────────────────────
function connectDB() {
  mongoose
    .connect(process.env.MONGODB_URI)
    .then(() => console.log("Connected to MongoDB Atlas"))
    .catch((err) => {
      console.error("MongoDB connection failed, retrying in 5s...", err.message);
      setTimeout(connectDB, 5000);
    });
}

connectDB();

console.log("FFmpeg binary:", ffmpegBinary());
console.log("Font for drawtext:", resolveFont() || "none found");

const sceneSchema = new mongoose.Schema({
  id:        String,
  title:     String,
  narration: String,
  visual:    String,
  duration:  Number,
  imageUrl:  String,
  videoUrl:  String,
}, { _id: false });

const projectSchema = new mongoose.Schema({
  id:        { type: String, required: true, unique: true },
  title:     String,
  mode:      { type: String, default: "script" },
  format:    { type: String, default: "landscape" },
  caption:   String,
  input:     String,
  scenes:    [sceneSchema],
  createdAt: { type: String, default: () => new Date().toISOString() },
  status:    { type: String, default: "storyboard" },
  videoUrl:  String,
  lastRenderError: String,
});

const Project = mongoose.model("Project", projectSchema);

// ── Helpers ───────────────────────────────────────────────────────────────────
function splitIntoScenes(text, _mode) {
  // Single-scene mode: the whole input becomes one narration/visual pair.
  const clean = text.trim();
  if (!clean) return [];
  return [{
    id:        `${Date.now()}-0`,
    narration: clean,
    visual:    clean.replace(/^visualize:\s*/i, ""),
    duration:  15,
  }];
}

function wrapText(value, maxLength = 55) {
  const words = String(value || "").split(/\s+/);
  const lines = [];
  let line = "";
  for (const word of words) {
    if (!word) continue;
    if (line && (line.length + word.length + 1) > maxLength) {
      lines.push(line);
      line = word;
    } else {
      line += (line ? " " : "") + word;
    }
  }
  if (line) lines.push(line);
  return lines.join("\n");
}

function escapeFilterPath(filePath) {
  return filePath
    .replace(/\\/g, "/")
    .replace(/^([A-Za-z]):/, "$1\\:");
}

function ffmpegBinary() {
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH;
  // Windows: prefer a real local build — Desktop-synced node_modules exes
  // can be locked by Defender/sync, which makes spawn fail with EBUSY.
  if (process.platform === "win32") {
    const local =
      "C:\\Users\\EJAIRU\\Downloads\\ffmpeg-9.1-full_build\\ffmpeg-9.1-full_build\\bin\\ffmpeg.exe";
    if (fs.existsSync(local)) return local;
  }
  try {
    const p = require("ffmpeg-static");
    if (p && fs.existsSync(p)) return p;
  } catch { /* package not installed */ }
  return "ffmpeg";
}

// Pick the first readable TTF so drawtext works on Windows and Render alike.
function resolveFont() {
  const candidates = [
    process.env.FONT_PATH,
    "C:\\Windows\\Fonts\\arial.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    "/usr/share/fonts/dejavu/DejaVuSans.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
  ].filter(Boolean);

  for (const c of candidates) {
    try { if (fs.existsSync(c)) return c; } catch { /* ignore */ }
  }
  return null;
}

function ffmpegFontFilterPath() {
  const font = resolveFont();
  if (!font) return null;
  let p = font.replace(/\\/g, "/");
  if (/^[A-Za-z]:/.test(p)) p = p.replace(/^([A-Za-z]):/, "$1\\:");
  return p;
}

function runFFmpeg(args) {
  return new Promise((resolve, reject) => {
    const ffmpeg = spawn(ffmpegBinary(), args, { windowsHide: true });
    let errorText = "";
    ffmpeg.stderr.on("data", (data) => { errorText += data.toString(); });
    ffmpeg.on("error", reject);
    ffmpeg.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(errorText || `FFmpeg exited with code ${code}`));
    });
  });
}

// Read an audio file's playback length by parsing ffmpeg's own probe output.
function audioDurationSeconds(file) {
  return new Promise((resolve) => {
    const p = spawn(ffmpegBinary(), ["-hide_banner", "-i", file], { windowsHide: true });
    let err = "";
    p.stderr.on("data", (d) => { err += d.toString(); });
    p.on("error", () => resolve(0));
    p.on("close", () => {
      const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(err);
      resolve(m ? (+m[1]) * 3600 + (+m[2]) * 60 + parseFloat(m[3]) : 0);
    });
  });
}

// ── Middleware ────────────────────────────────────────────────────────────────
app.use(express.json({ limit: "2mb" }));
app.use(express.static(path.join(__dirname, "public")));

// ── Routes ────────────────────────────────────────────────────────────────────
app.get("/api/health", (_req, res) => res.json({ status: "ok", name: "Word2Video AI", version: "1.2-single-scene" }));

app.get("/api/projects", async (_req, res) => {
  try {
    const projects = await Project.find().sort({ createdAt: -1 }).lean();
    res.json(projects);
  } catch {
    res.status(500).json({ error: "Failed to fetch projects." });
  }
});

app.post("/api/projects", async (req, res) => {
  const { title, input, mode = "script", format = "landscape", caption = "" } = req.body || {};
  if (typeof input !== "string" || !input.trim()) {
    return res.status(400).json({ error: "Please enter a prompt or script." });
  }
  try {
    let scenes;
    let projectTitle = (title || input.trim().slice(0, 54) || "Untitled project").trim();

    if (process.env.OPENAI_API_KEY) {
      try {
        const { createVideoPlan } = await import("./agent.mjs");
        const plan = await createVideoPlan(input.trim());
        projectTitle = title || plan.title || projectTitle;

        const planScenes = Array.isArray(plan.scenes) && plan.scenes.length
          ? plan.scenes
          : [{ narration: input.trim(), visual: input.trim(), duration: 15 }];

        // Enforce single-scene output regardless of what the model returns:
        // merge every planned narration into one scene.
        const mergedNarration = planScenes
          .map(s => String(s.narration || "").trim())
          .filter(Boolean)
          .join(" ");
        const mergedVisual = planScenes
          .map(s => String(s.visual || "").trim())
          .filter(Boolean)
          .join(" ");
        const totalDuration = planScenes.reduce(
          (sum, s) => sum + (Number(s.duration) || 0), 0
        );

        scenes = [{
          id:        `${Date.now()}-0`,
          title:     planScenes[0].title || "",
          narration: mergedNarration || input.trim(),
          visual:    mergedVisual || input.trim(),
          duration:  Math.max(2, Math.min(60, Math.ceil(totalDuration || 15))),
        }];
        console.log(`Agent returned ${planScenes.length} scene(s); merged into 1.`);
      } catch (agentErr) {
        console.warn("AI agent failed, falling back:", agentErr.message);
        scenes = splitIntoScenes(input, mode);
      }
    } else {
      scenes = splitIntoScenes(input, mode);
    }

    const project = await Project.create({
      id:        `project-${Date.now()}`,
      title:     projectTitle,
      mode,
      format,
      caption,
      input:     input.trim(),
      scenes,
      createdAt: new Date().toISOString(),
      status:    "storyboard",
    });
    res.status(201).json(project);
  } catch (err) {
    console.error("Failed to create project:", err);
    res.status(500).json({ error: "Failed to create project." });
  }
});

app.put("/api/projects/:id", async (req, res) => {
  const { title, scenes } = req.body || {};
  const update = {};
  if (typeof title === "string") update.title = title;
  if (Array.isArray(scenes))     update.scenes = scenes;
  try {
    const project = await Project.findOneAndUpdate(
      { id: req.params.id },
      { $set: update },
      { new: true }
    ).lean();
    if (!project) return res.status(404).json({ error: "Project not found." });
    res.json(project);
  } catch {
    res.status(500).json({ error: "Failed to update project." });
  }
});

app.delete("/api/projects/:id", async (req, res) => {
  try {
    const result = await Project.deleteOne({ id: req.params.id });
    if (result.deletedCount === 0) return res.status(404).json({ error: "Project not found." });
    res.status(204).end();
  } catch {
    res.status(500).json({ error: "Failed to delete project." });
  }
});

app.post(
  "/api/projects/:id/scenes/:sceneId/image",
  upload.single("image"),
  async (req, res) => {
    try {
      if (!req.file) return res.status(400).json({ error: "Please select an image." });
      const project = await Project.findOne({ id: req.params.id });
      if (!project) { fs.unlinkSync(req.file.path); return res.status(404).json({ error: "Project not found." }); }
      const scene = project.scenes.find(s => s.id === req.params.sceneId);
      if (!scene) { fs.unlinkSync(req.file.path); return res.status(404).json({ error: "Scene not found." }); }
      scene.imageUrl = `/images/${req.file.filename}`;
      await project.save();
      res.json({ success: true, imageUrl: scene.imageUrl });
    } catch (err) {
      console.error("Image upload failed:", err);
      res.status(500).json({ error: "Image upload failed." });
    }
  }
);

app.post("/api/projects/:id/scenes/:sceneId/generate-image", async (req, res) => {
  try {
    if (!process.env.PIXABAY_API_KEY) {
      return res.status(500).json({ error: "PIXABAY_API_KEY is not configured." });
    }
    const project = await Project.findOne({ id: req.params.id });
    if (!project) return res.status(404).json({ error: "Project not found." });
    const scene = project.scenes.find(s => s.id === req.params.sceneId);
    if (!scene) return res.status(404).json({ error: "Scene not found." });
    if (!scene.visual && !scene.title && !scene.narration) {
      return res.status(400).json({ error: "Scene needs a visual description." });
    }

    const tokens = sceneTokens(scene);
    if (!tokens.length) {
      return res.status(400).json({ error: "Scene needs a visual description." });
    }
    console.log(`Searching Pixabay image for: [${tokens.join(", ")}]`);

    const imageUrl = await searchPixabayImage(tokens, project.format);
    if (!imageUrl) {
      return res.status(404).json({ error: "No relevant image found for this scene. Try editing the visual description with concrete nouns (e.g. 'farmer digging soil field')." });
    }

    const imageResponse = await fetch(imageUrl);
    if (!imageResponse.ok) throw new Error("Could not download the image.");

    const filename  = `${crypto.randomUUID()}.jpg`;
    fs.writeFileSync(path.join(IMAGE_DIR, filename), Buffer.from(await imageResponse.arrayBuffer()));
    scene.imageUrl = `/images/${filename}`;
    await project.save();
    res.json({ success: true, imageUrl: scene.imageUrl });
  } catch (err) {
    console.error("Image generation failed:", err);
    res.status(500).json({ error: err.message || "Image generation failed." });
  }
});

app.post("/api/projects/:id/scenes/:sceneId/generate-video", async (req, res) => {
  try {
    if (!process.env.FAL_KEY) return res.status(500).json({ error: "FAL_KEY is not configured." });
    const project = await Project.findOne({ id: req.params.id });
    if (!project) return res.status(404).json({ error: "Project not found." });
    const scene = project.scenes.find(s => s.id === req.params.sceneId);
    if (!scene) return res.status(404).json({ error: "Scene not found." });
    if (!scene.imageUrl) return res.status(400).json({ error: "Generate or upload a scene image first." });

    const imagePath = path.join(IMAGE_DIR, path.basename(scene.imageUrl));
    if (!fs.existsSync(imagePath)) return res.status(404).json({ error: "Scene image file not found." });

    const ext       = path.extname(imagePath).toLowerCase();
    const mimeTypes = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp" };
    const imageFile = new File([fs.readFileSync(imagePath)], path.basename(imagePath), { type: mimeTypes[ext] || "image/jpeg" });
    const falImageUrl = await fal.storage.upload(imageFile);

    const prompt = [scene.visual || scene.title,
      "Animate naturally with realistic movement and smooth cinematic camera motion."]
      .join(". ").slice(0, 1500);

    const result = await fal.subscribe("minimax/h3-max-turbo/image-to-video", {
      input: { prompt, image_url: falImageUrl, duration: 5, resolution: "480P", prompt_expansion_mode: "disabled" },
    });

    const videoUrl      = result.data.video.url;
    const videoResponse = await fetch(videoUrl);
    if (!videoResponse.ok) throw new Error("Could not download generated video.");

    const filename = `${crypto.randomUUID()}.mp4`;
    fs.writeFileSync(path.join(SCENE_VIDEO_DIR, filename), Buffer.from(await videoResponse.arrayBuffer()));
    scene.videoUrl = `/scene-videos/${filename}`;
    await project.save();
    res.json({ success: true, videoUrl: scene.videoUrl });
  } catch (err) {
    console.error("AI video generation failed:", err);
    res.status(500).json({ error: err.message || "AI video generation failed." });
  }
});

async function renderInBackground(project) {
  let jobDir;
  try {
    jobDir = path.join(TEMP_DIR, crypto.randomUUID());
    fs.mkdirSync(jobDir, { recursive: true });

    const clipPaths  = [];
    const isPortrait  = project.format === "portrait";
    const resolution  = isPortrait ? "720x1280" : "1280x720";
    const [vidW, vidH] = isPortrait ? [720, 1280] : [1280, 720];
    const fontPath = ffmpegFontFilterPath();
    if (!fontPath) console.warn("No TTF font found; rendering without text overlays.");
    const backgrounds = ["0x172033","0x20354A","0x263449","0x183B3B","0x302B45","0x243B55"];

    for (let i = 0; i < project.scenes.length; i++) {
      const scene = project.scenes[i];
      const requestedDuration = Math.max(2, Math.min(60, Number(scene.duration) || 15));
      const clipPath = path.join(jobDir, `scene-${i + 1}.mp4`);

      const narrationText = (scene.narration || scene.visual || "").trim();
      const audioPath     = path.join(jobDir, `audio-${i + 1}.mp3`);

      // Generate the voiceover FIRST so the scene length can follow the speech.
      let voiceoverReady = false;
      if (narrationText) {
        try {
          await generateVoiceover(narrationText, audioPath);
          voiceoverReady = fs.existsSync(audioPath) && fs.statSync(audioPath).size > 0;
        } catch (voiceErr) {
          console.warn(`Voiceover failed for scene ${i + 1}:`, voiceErr.message);
        }
      }

      let duration = requestedDuration;
      if (voiceoverReady) {
        const spoken = await audioDurationSeconds(audioPath);
        if (spoken > 0) {
          // Extend the scene just past the narration instead of cutting the
          // voice short or leaving long silent tails.
          duration = Math.max(requestedDuration, Math.min(Math.ceil(spoken + 0.8), 60));
          console.log(`Scene ${i + 1}: narration ${spoken.toFixed(1)}s -> scene ${duration}s`);
        }
      }

      // Write narration to a text file to avoid special-char issues
      const narrationFile = path.join(jobDir, `narration-${i + 1}.txt`);
      fs.writeFileSync(narrationFile, wrapText(scene.narration || scene.visual || "", 55), "utf8");
      const narrationFilePath = escapeFilterPath(narrationFile);

      // Priority: AI scene video > Pixabay video > still image > color bg
      let sceneVideoPath = scene.videoUrl
        ? path.join(SCENE_VIDEO_DIR, path.basename(scene.videoUrl))
        : null;

      if (!sceneVideoPath || !fs.existsSync(sceneVideoPath)) {
        try {
          const tokens = sceneTokens(scene);
          console.log(`Searching Pixabay video for: [${tokens.join(", ")}]`);
          const pixabayUrl = tokens.length
            ? await searchPixabayVideo(tokens, project.format)
            : null;
          if (pixabayUrl) {
            const filename = `pixabay-${crypto.randomUUID()}.mp4`;
            sceneVideoPath = await downloadPixabayVideo(pixabayUrl, filename);
            console.log(`Pixabay footage downloaded: ${filename}`);
          } else {
            console.log(`No relevant Pixabay footage for scene ${i + 1}; using image/color background`);
            sceneVideoPath = null;
          }
        } catch (pixabayErr) {
          console.error("Pixabay footage search failed:", pixabayErr.message);
          sceneVideoPath = null;
        }
      }

      const hasSceneVideo = sceneVideoPath && fs.existsSync(sceneVideoPath);
      const imagePath     = scene.imageUrl ? path.join(IMAGE_DIR, path.basename(scene.imageUrl)) : null;
      const hasImage      = imagePath && fs.existsSync(imagePath);

      const ffmpegArgs = ["-y"];
      if (hasSceneVideo) {
        ffmpegArgs.push("-i", sceneVideoPath);
      } else if (hasImage) {
        ffmpegArgs.push("-loop", "1", "-framerate", "25", "-i", imagePath);
      } else {
        ffmpegArgs.push("-f", "lavfi", "-i", `color=c=${backgrounds[i % backgrounds.length]}:s=${resolution}:r=25:d=${duration}`);
      }

      let vf = `scale=${vidW}:${vidH}:force_original_aspect_ratio=increase,crop=${vidW}:${vidH},setsar=1`;
      const narrationForOverlay = narrationText;
      if (narrationForOverlay && fontPath) {
        vf += `,drawtext=fontfile='${fontPath}':textfile='${narrationFilePath}':expansion=none:fontcolor=white:fontsize=28:line_spacing=10:x=(w-text_w)/2:y=h-text_h-60:box=1:boxcolor=black@0.6:boxborderw=12`;
      }
      vf += `,fade=t=in:st=0:d=0.4,fade=t=out:st=${Math.max(0, duration - 0.4)}:d=0.4`;

      ffmpegArgs.push(
        "-vf", vf,
        "-t", String(duration),
        "-an",
        "-c:v", "libx264",
        "-preset", "ultrafast",
        "-pix_fmt", "yuv420p",
        "-r", "25",
        clipPath
      );

      console.log(`Rendering scene ${i + 1} of ${project.scenes.length}`);
      await runFFmpeg(ffmpegArgs);
      console.log(`Scene ${i + 1}: base clip done`);

      // ── Attach audio ────────────────────────────────────────────────────────
      const silentClip = clipPath;
      const mixedClip  = path.join(jobDir, `mixed-${i + 1}.mp4`);

      let finalClip = null;

      if (voiceoverReady) {
        try {
          await runFFmpeg([
            "-y",
            "-i", silentClip,
            "-i", audioPath,
            "-map", "0:v:0", "-map", "1:a:0",
            "-c:v", "copy",
            "-c:a", "aac", "-b:a", "128k", "-ar", "44100", "-ac", "2",
            "-t", String(duration),
            mixedClip,
          ]);
          finalClip = mixedClip;
          console.log(`Voiceover added to scene ${i + 1}`);
        } catch (muxErr) {
          console.warn(`Voiceover mux failed for scene ${i + 1}:`, muxErr.message);
        }
      }

      // Guarantee an audio stream in every clip so concat stays uniform
      if (!finalClip) {
        const paddedClip = path.join(jobDir, `pad-${i + 1}.mp4`);
        await runFFmpeg([
          "-y",
          "-i", silentClip,
          "-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo",
          "-map", "0:v:0", "-map", "1:a:0",
          "-c:v", "copy",
          "-c:a", "aac", "-b:a", "128k", "-ar", "44100", "-ac", "2",
          "-t", String(duration),
          "-shortest",
          paddedClip,
        ]);
        finalClip = paddedClip;
      }

      clipPaths.push(finalClip);
    }

    // ── Caption outro scene ───────────────────────────────────────────────────
    if (project.caption && project.caption.trim()) {
      const outroDuration = 6;
      const outroClip     = path.join(jobDir, "outro.mp4");
      const captionFile   = path.join(jobDir, "caption.txt");
      const taglineFile   = path.join(jobDir, "tagline.txt");

      // FFmpeg drawtext cannot render emoji — strip them out
      const cleanCaption = project.caption.trim()
        .replace(/[^\x00-\x7F]/g, "")
        .trim();
      fs.writeFileSync(captionFile, wrapText(cleanCaption, isPortrait ? 32 : 52), "utf8");
      const captionFilePath = escapeFilterPath(captionFile);

      // Tagline without emoji
      fs.writeFileSync(taglineFile, "Plant trees.  Protect nature.  Build a greener future.", "utf8");
      const taglineFilePath = escapeFilterPath(taglineFile);

      const topBand   = Math.round(vidH * 0.35);
      const midStart  = Math.round(vidH * 0.30);
      const midH      = Math.round(vidH * 0.40);
      const botStart  = Math.round(vidH * 0.65);
      const botH      = Math.round(vidH * 0.35);
      const dividerY  = Math.round(vidH * 0.44);
      const taglineY  = Math.round(vidH * 0.16);
      const captionY  = Math.round(vidH * 0.52);
      const sideMargin = Math.round(vidW * 0.08);

      const outroVf = [
        "format=yuv420p",
        `drawbox=x=0:y=0:w=${vidW}:h=${vidH}:color=0x1a4731:t=fill`,
        `drawbox=x=0:y=0:w=${vidW}:h=${topBand}:color=0x2d6a4f@0.9:t=fill`,
        `drawbox=x=0:y=${midStart}:w=${vidW}:h=${midH}:color=0x1b4332@0.85:t=fill`,
        `drawbox=x=0:y=${botStart}:w=${vidW}:h=${botH}:color=0x081c15@0.95:t=fill`,
        `drawbox=x=0:y=0:w=${vidW}:h=8:color=0x52b788:t=fill`,
        `drawbox=x=0:y=${vidH - 8}:w=${vidW}:h=8:color=0x52b788:t=fill`,
        fontPath
          ? `drawtext=fontfile='${fontPath}':textfile='${taglineFilePath}':expansion=none:fontcolor=0xb7e4c7:fontsize=${isPortrait ? 24 : 22}:x=(w-text_w)/2:y=${taglineY}`
          : null,
        `drawbox=x=${sideMargin}:y=${dividerY}:w=${vidW - sideMargin * 2}:h=2:color=0x52b788@0.8:t=fill`,
        fontPath
          ? `drawtext=fontfile='${fontPath}':textfile='${captionFilePath}':expansion=none:fontcolor=white:fontsize=${isPortrait ? 28 : 26}:line_spacing=12:x=(w-text_w)/2:y=${captionY}`
          : null,
        `fade=t=in:st=0:d=0.6`,
        `fade=t=out:st=${outroDuration - 0.6}:d=0.6`,
      ].filter(Boolean).join(",");

      await runFFmpeg([
        "-y", "-f", "lavfi",
        "-i", `color=c=0x1a4731:s=${resolution}:r=25:d=${outroDuration}`,
        "-f", "lavfi", "-i", `anullsrc=r=44100:cl=stereo:d=${outroDuration}`,
        "-vf", outroVf,
        "-map", "0:v:0", "-map", "1:a:0",
        "-t", String(outroDuration),
        "-c:v", "libx264", "-preset", "ultrafast",
        "-c:a", "aac", "-b:a", "128k", "-ar", "44100", "-ac", "2",
        "-pix_fmt", "yuv420p", "-r", "25",
        outroClip,
      ]);

      clipPaths.push(outroClip);
      console.log("Caption outro rendered.");
    }

    const concatFile = path.join(jobDir, "clips.txt");
    fs.writeFileSync(concatFile,
      clipPaths.map(c => `file '${c.replace(/\\/g, "/").replace(/'/g, "'\\''")}'`).join("\n"),
      "utf8"
    );

    const outputName = `${crypto.randomUUID()}.mp4`;
    const outputPath = path.join(VIDEO_DIR, outputName);

    await runFFmpeg([
      "-y", "-f", "concat", "-safe", "0", "-i", concatFile,
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
      "-c:a", "aac", "-b:a", "128k",
      "-r", "25", "-movflags", "+faststart", outputPath,
    ]);

    const videoUrl = `/videos/${outputName}`;
    await Project.updateOne({ id: project.id }, { $set: { status: "video-ready", videoUrl, lastRenderError: "" } });
    console.log("Video successfully generated:", videoUrl);
    return { videoUrl };

  } catch (err) {
    console.error("Video generation failed:", err);
    await Project.updateOne(
      { id: project.id },
      { $set: { status: "render-failed", lastRenderError: String(err.message || err).slice(0, 500) } }
    );
  } finally {
    if (jobDir) fs.rmSync(jobDir, { recursive: true, force: true });
  }
}

// POST kick off rendering in the background; clients poll render-status
app.post("/api/projects/:id/render", async (req, res) => {
  try {
    const project = await Project.findOne({ id: req.params.id }).lean();
    if (!project) return res.status(404).json({ error: "Project not found." });
    if (!Array.isArray(project.scenes) || project.scenes.length === 0) {
      return res.status(400).json({ error: "This project has no scenes to render." });
    }

    await Project.updateOne({ id: project.id }, { $set: { status: "rendering", lastRenderError: "" } });
    renderInBackground(project);

    res.json({ success: true, started: true });
  } catch (err) {
    console.error("Render kick-off failed:", err);
    res.status(500).json({ error: "Render kick-off failed.", details: err.message });
  }
});

// GET render state for polling
app.get("/api/projects/:id/render-status", async (req, res) => {
  try {
    const project = await Project.findOne({ id: req.params.id })
      .select("status videoUrl lastRenderError")
      .lean();
    if (!project) return res.status(404).json({ error: "Project not found." });
    res.json({
      status: project.status,
      videoUrl: project.videoUrl || null,
      lastRenderError: project.lastRenderError || null,
    });
  } catch {
    res.status(500).json({ error: "Status check failed." });
  }
});

// GET download the rendered MP4 for a project
app.get("/api/projects/:id/download", async (req, res) => {
  try {
    const project = await Project.findOne({ id: req.params.id }).lean();
    if (!project || !project.videoUrl) {
      return res.status(404).json({ error: "No rendered video for this project yet." });
    }

    const fileName = path.basename(project.videoUrl);
    const filePath = path.join(VIDEO_DIR, fileName);

    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: "Video file not found on the server." });
    }

    const safeTitle = String(project.title || "video")
      .replace(/[^a-z0-9]+/gi, "-")
      .replace(/^-+|-+$/g, "") || "video";

    res.setHeader("Content-Type", "video/mp4");
    res.setHeader("Content-Disposition", `attachment; filename="${safeTitle}.mp4"`);
    res.setHeader("Content-Length", fs.statSync(filePath).size);

    const stream = fs.createReadStream(filePath);
    stream.pipe(res);
  } catch (err) {
    console.error("Download failed:", err);
    res.status(500).json({ error: "Download failed." });
  }
});

app.get("*", (_req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));

const server = app.listen(PORT, () => console.log(`Word2Video AI running at http://localhost:${PORT}`));

// Never linger as a deaf zombie: retry a busy port briefly, then die loudly.
server.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    console.error(`Port ${PORT} already in use — another server instance is running.`);
    console.error("Stop it first (or reuse it) instead of keeping this process alive uselessly.");
    process.exit(1);
  }
  console.error("Listen error:", err);
  process.exit(1);
});
