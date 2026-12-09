require("dotenv").config();

const express  = require("express");
const path     = require("path");
const fs       = require("fs");
const { spawn } = require("child_process");
const crypto   = require("crypto");
const mongoose = require("mongoose");
const { fal }  = require("@fal-ai/client");
const multer   = require("multer");

const app = express();

fal.config({ credentials: process.env.FAL_KEY });

const PORT          = process.env.PORT || 3001;
const VIDEO_DIR     = path.join(__dirname, "public", "videos");
const SCENE_VIDEO_DIR = path.join(__dirname, "public", "scene-videos");
const TEMP_DIR      = process.platform === "win32"
  ? path.join("C:\\w2v_temp")
  : path.join(__dirname, "temp");
const IMAGE_DIR     = path.join(__dirname, "public", "images");

fs.mkdirSync(VIDEO_DIR,       { recursive: true });
fs.mkdirSync(SCENE_VIDEO_DIR, { recursive: true });
fs.mkdirSync(IMAGE_DIR,       { recursive: true });
fs.mkdirSync(TEMP_DIR,        { recursive: true });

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
  input:     String,
  scenes:    [sceneSchema],
  createdAt: { type: String, default: () => new Date().toISOString() },
  status:    { type: String, default: "storyboard" },
  videoUrl:  String,
});

const Project = mongoose.model("Project", projectSchema);

// ── Helpers ───────────────────────────────────────────────────────────────────
function splitIntoScenes(text, mode) {
  const clean = text.trim();
  if (!clean) return [];
  let parts = clean.split(/(?<=[.!?])\s+|\n+/).map(s => s.trim()).filter(Boolean);
  if (parts.length === 1 && parts[0].length > 220) {
    parts = parts[0].match(/.{1,180}(?:\s|$)/g) || [parts[0]];
  }
  if (mode === "prompt" && parts.length < 3) {
    const prompt = clean.replace(/[.!?]+$/, "");
    parts = [
      `Opening: Establish the setting for ${prompt}.`,
      `Main scene: Show the key action — ${prompt}.`,
      `Closing: End with a memorable visual that reinforces ${prompt}.`,
    ];
  }
  return parts.slice(0, 20).map((line, i) => ({
    id:        `${Date.now()}-${i}`,
    narration: line,
    visual:    `Visualize: ${line}`,
    duration:  5,
  }));
}

function ffEscape(str) {
  return String(str || "")
    .slice(0, 80)
    .replace(/\\/g, "\\\\")
    .replace(/'/g, "\u2019")
    .replace(/:/g, "\\:")
    .replace(/\[/g, "\\[")
    .replace(/\]/g, "\\]")
    .replace(/,/g, "\\,");
}

function runFFmpeg(args) {
  // On Render (Linux) ffmpeg is on PATH; on Windows use the local build
  const ffmpegBin = process.platform === "win32"
    ? "C:\\Users\\EJAIRU\\Downloads\\ffmpeg-9.1-full_build\\ffmpeg-9.1-full_build\\bin\\ffmpeg.exe"
    : "ffmpeg";

  return new Promise((resolve, reject) => {
    const ffmpeg = spawn(ffmpegBin, args, { windowsHide: true });
    let errorText = "";
    ffmpeg.stderr.on("data", (data) => { errorText += data.toString(); });
    ffmpeg.on("error", reject);
    ffmpeg.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(errorText || `FFmpeg exited with code ${code}`));
    });
  });
}

// ── Middleware ────────────────────────────────────────────────────────────────
app.use(express.json({ limit: "2mb" }));
app.use(express.static(path.join(__dirname, "public")));

// ── Routes ────────────────────────────────────────────────────────────────────
app.get("/api/health", (_req, res) => res.json({ status: "ok", name: "Word2Video AI" }));

// GET all projects
app.get("/api/projects", async (_req, res) => {
  try {
    const projects = await Project.find().sort({ createdAt: -1 }).lean();
    res.json(projects);
  } catch {
    res.status(500).json({ error: "Failed to fetch projects." });
  }
});

// POST create project
app.post("/api/projects", async (req, res) => {
  const { title, input, mode = "script" } = req.body || {};
  if (typeof input !== "string" || !input.trim()) {
    return res.status(400).json({ error: "Please enter a prompt or script." });
  }
  try {
    let scenes;
    let projectTitle = (title || input.trim().slice(0, 54) || "Untitled project").trim();

    // Use AI agent if OpenAI key is available
    if (process.env.OPENAI_API_KEY) {
      try {
        const { createVideoPlan } = await import("./agent.mjs");
        const plan = await createVideoPlan(input.trim());
        projectTitle = title || plan.title || projectTitle;
        scenes = plan.scenes.map((s, i) => ({
          id:        `${Date.now()}-${i}`,
          title:     s.title || "",
          narration: s.narration,
          visual:    s.visual,
          duration:  Math.max(2, Math.min(15, s.duration || 5)),
        }));
      } catch (agentErr) {
        console.warn("AI agent failed, falling back to basic split:", agentErr.message);
        scenes = splitIntoScenes(input, mode);
      }
    } else {
      scenes = splitIntoScenes(input, mode);
    }

    const project = await Project.create({
      id:        `project-${Date.now()}`,
      title:     projectTitle,
      mode,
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

// PUT update project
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

// DELETE project
app.delete("/api/projects/:id", async (req, res) => {
  try {
    const result = await Project.deleteOne({ id: req.params.id });
    if (result.deletedCount === 0) return res.status(404).json({ error: "Project not found." });
    res.status(204).end();
  } catch {
    res.status(500).json({ error: "Failed to delete project." });
  }
});

// POST upload scene image
app.post(
  "/api/projects/:id/scenes/:sceneId/image",
  upload.single("image"),
  async (req, res) => {
    try {
      if (!req.file) return res.status(400).json({ error: "Please select an image." });

      const project = await Project.findOne({ id: req.params.id });
      if (!project) {
        fs.unlinkSync(req.file.path);
        return res.status(404).json({ error: "Project not found." });
      }

      const scene = project.scenes.find(s => s.id === req.params.sceneId);
      if (!scene) {
        fs.unlinkSync(req.file.path);
        return res.status(404).json({ error: "Scene not found." });
      }

      scene.imageUrl = `/images/${req.file.filename}`;
      await project.save();
      res.json({ success: true, imageUrl: scene.imageUrl });
    } catch (err) {
      console.error("Image upload failed:", err);
      res.status(500).json({ error: "Image upload failed." });
    }
  }
);

// POST generate scene image with AI
app.post("/api/projects/:id/scenes/:sceneId/generate-image", async (req, res) => {
  try {
    if (!process.env.FAL_KEY) {
      return res.status(500).json({ error: "FAL_KEY is not configured." });
    }

    const project = await Project.findOne({ id: req.params.id });
    if (!project) return res.status(404).json({ error: "Project not found." });

    const scene = project.scenes.find(s => s.id === req.params.sceneId);
    if (!scene) return res.status(404).json({ error: "Scene not found." });

    if (!scene.visual && !scene.title) {
      return res.status(400).json({ error: "This scene needs a visual description or title." });
    }

    const prompt = [
      scene.visual,
      scene.title,
      "Cinematic realistic photography, professional video scene, widescreen composition.",
    ].filter(Boolean).join(". ").slice(0, 1500);

    const result = await fal.subscribe("fal-ai/flux/schnell", {
      input: {
        prompt,
        image_size:          { width: 1280, height: 720 },
        num_inference_steps: 4,
        num_images:          1,
        output_format:       "jpeg",
      },
    });

    const imageUrl      = result.data.images[0].url;
    const imageResponse = await fetch(imageUrl);
    if (!imageResponse.ok) throw new Error("Could not download the generated image.");

    const filename    = `${crypto.randomUUID()}.jpg`;
    const imagePath   = path.join(IMAGE_DIR, filename);
    const imageBuffer = Buffer.from(await imageResponse.arrayBuffer());
    fs.writeFileSync(imagePath, imageBuffer);

    scene.imageUrl = `/images/${filename}`;
    await project.save();
    res.json({ success: true, imageUrl: scene.imageUrl });
  } catch (err) {
    console.error("AI image generation failed:", err);
    res.status(500).json({ error: err.message || "AI image generation failed." });
  }
});

// POST generate scene video with AI
app.post("/api/projects/:id/scenes/:sceneId/generate-video", async (req, res) => {
  try {
    if (!process.env.FAL_KEY) {
      return res.status(500).json({ error: "FAL_KEY is not configured." });
    }

    const project = await Project.findOne({ id: req.params.id });
    if (!project) return res.status(404).json({ error: "Project not found." });

    const scene = project.scenes.find(s => s.id === req.params.sceneId);
    if (!scene) return res.status(404).json({ error: "Scene not found." });

    if (!scene.imageUrl) {
      return res.status(400).json({ error: "Generate or upload a scene image first." });
    }

    const imagePath = path.join(IMAGE_DIR, path.basename(scene.imageUrl));
    if (!fs.existsSync(imagePath)) {
      return res.status(404).json({ error: "Scene image file not found." });
    }

    const ext       = path.extname(imagePath).toLowerCase();
    const mimeTypes = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp" };
    const imageBuffer = fs.readFileSync(imagePath);
    const imageFile   = new File([imageBuffer], path.basename(imagePath), {
      type: mimeTypes[ext] || "image/jpeg",
    });

    const falImageUrl = await fal.storage.upload(imageFile);

    const prompt = [
      scene.visual || scene.title,
      "Animate this image naturally with realistic movement and smooth cinematic camera motion. Preserve the main subject and visual style.",
    ].join(". ").slice(0, 1500);

    const result = await fal.subscribe("minimax/h3-max-turbo/image-to-video", {
      input: {
        prompt,
        image_url:             falImageUrl,
        duration:              5,
        resolution:            "480P",
        prompt_expansion_mode: "disabled",
      },
    });

    const videoUrl      = result.data.video.url;
    const videoResponse = await fetch(videoUrl);
    if (!videoResponse.ok) throw new Error("Could not download generated video.");

    const filename    = `${crypto.randomUUID()}.mp4`;
    const videoPath   = path.join(SCENE_VIDEO_DIR, filename);
    const videoBuffer = Buffer.from(await videoResponse.arrayBuffer());
    fs.writeFileSync(videoPath, videoBuffer);

    scene.videoUrl = `/scene-videos/${filename}`;
    await project.save();
    res.json({ success: true, videoUrl: scene.videoUrl });
  } catch (err) {
    console.error("AI video generation failed:", err);
    res.status(500).json({ error: err.message || "AI video generation failed." });
  }
});

// POST render full project video with FFmpeg
app.post("/api/projects/:id/render", async (req, res) => {
  let jobDir;

  try {
    const project = await Project.findOne({ id: req.params.id }).lean();

    if (!project) {
      return res.status(404).json({ error: "Project not found." });
    }

    if (!Array.isArray(project.scenes) || project.scenes.length === 0) {
      return res.status(400).json({ error: "This project has no scenes to render." });
    }

    jobDir = path.join(TEMP_DIR, crypto.randomUUID());
    fs.mkdirSync(jobDir, { recursive: true });

    const clipPaths = [];

    const fontPath = process.platform === "win32"
      ? "C\\:/Windows/Fonts/arial.ttf"
      : "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf";

    const backgrounds = [
      "0x172033",
      "0x20354A",
      "0x263449",
      "0x183B3B",
      "0x302B45",
      "0x243B55"
    ];

    // Prepare text for display in the video.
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

    // Make file paths safe for FFmpeg filter arguments.
    function escapeFilterPath(filePath) {
      return filePath
        .replace(/\\/g, "/")
        .replace(/^([A-Za-z]):/, "$1\\:");
    }

    for (let i = 0; i < project.scenes.length; i++) {
      const scene = project.scenes[i];

      const duration = Math.max(
        2,
        Math.min(15, Number(scene.duration) || 5)
      );

      const clipPath = path.join(jobDir, `scene-${i + 1}.mp4`);

      const title = wrapText(scene.title || `Scene ${i + 1}`, 35);
      const narration = wrapText(
        scene.narration || scene.visual || "",
        55
      );

      // Save text in files to avoid FFmpeg special-character problems.
      const titleFile = path.join(jobDir, `title-${i + 1}.txt`);
      const narrationFile = path.join(jobDir, `narration-${i + 1}.txt`);

      fs.writeFileSync(titleFile, title, "utf8");
      fs.writeFileSync(narrationFile, narration, "utf8");

      const titleFilePath = escapeFilterPath(titleFile);
      const narrationFilePath = escapeFilterPath(narrationFile);

      // Check whether this scene already has a generated video or image.
      const sceneVideoPath = scene.videoUrl
        ? path.join(SCENE_VIDEO_DIR, path.basename(scene.videoUrl))
        : null;

      const hasSceneVideo =
        sceneVideoPath && fs.existsSync(sceneVideoPath);

      const imagePath = scene.imageUrl
        ? path.join(IMAGE_DIR, path.basename(scene.imageUrl))
        : null;

      const hasImage = imagePath && fs.existsSync(imagePath);

      const ffmpegArgs = ["-y"];

      if (hasSceneVideo) {
        ffmpegArgs.push("-i", sceneVideoPath);
      } else if (hasImage) {
        ffmpegArgs.push(
          "-loop", "1",
          "-framerate", "25",
          "-i", imagePath
        );
      } else {
        const background = backgrounds[i % backgrounds.length];

        ffmpegArgs.push(
          "-f", "lavfi",
          "-i",
          `color=c=${background}:s=1280x720:r=25:d=${duration}`
        );
      }

      // Prepare the video background.
      let vf =
        "scale=1280:720:force_original_aspect_ratio=increase," +
        "crop=1280:720,setsar=1";

      // Add a subtle moving panel for a simple animated effect.
      vf +=
        ",drawbox=x='mod(t*70,1480)-200':y=0:w=200:h=720:" +
        "color=white@0.06:t=fill";

      // Display the scene title.
      vf +=
        `,drawtext=fontfile='${fontPath}':` +
        `textfile='${titleFilePath}':` +
        "expansion=none:" +
        "fontcolor=white:fontsize=48:" +
        "x=(w-text_w)/2:y=145:" +
        "box=1:boxcolor=black@0.35:boxborderw=18";

      // Display the narration.
      if (narration.trim()) {
        vf +=
          `,drawtext=fontfile='${fontPath}':` +
          `textfile='${narrationFilePath}':` +
          "expansion=none:" +
          "fontcolor=white:fontsize=28:" +
          "line_spacing=12:" +
          "x=(w-text_w)/2:y=h-text_h-100:" +
          "box=1:boxcolor=black@0.65:boxborderw=14";
      }

      // Fade each scene in and out.
      vf +=
        ",fade=t=in:st=0:d=0.5" +
        `,fade=t=out:st=${Math.max(0, duration - 0.5)}:d=0.5`;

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

      clipPaths.push(clipPath);
    }

    // Join all rendered scenes into one video.
    const concatFile = path.join(jobDir, "clips.txt");

    const concatContent = clipPaths
      .map(clip =>
        `file '${clip.replace(/\\/g, "/").replace(/'/g, "'\\''")}'`
      )
      .join("\n");

    fs.writeFileSync(concatFile, concatContent, "utf8");

    // Create the final MP4.
    const outputName = `${crypto.randomUUID()}.mp4`;
    const outputPath = path.join(VIDEO_DIR, outputName);

    await runFFmpeg([
      "-y",
      "-f", "concat",
      "-safe", "0",
      "-i", concatFile,
      "-c:v", "libx264",
      "-preset", "ultrafast",
      "-pix_fmt", "yuv420p",
      "-r", "25",
      "-an",
      "-movflags", "+faststart",
      outputPath
    ]);

    const videoUrl = `/videos/${outputName}`;

    await Project.updateOne(
      { id: project.id },
      {
        $set: {
          status: "video-ready",
          videoUrl
        }
      }
    );

    console.log("Video successfully generated:", videoUrl);

    res.json({
      success: true,
      videoUrl
    });

  } catch (err) {
    console.error("Video generation failed:", err);

    res.status(500).json({
      error: "Video generation failed.",
      details: err.message
    });

  } finally {
    if (jobDir) {
      fs.rmSync(jobDir, { recursive: true, force: true });
    }
  }
});

app.get("*", (_req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));

app.listen(PORT, () => console.log(`Word2Video AI running at http://localhost:${PORT}`));
