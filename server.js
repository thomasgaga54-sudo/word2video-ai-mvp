const express = require("express");
const path = require("path");
const fs = require("fs");

const app = express();
const PORT = process.env.PORT || 3000;
const DATA_DIR = path.join(__dirname, "data");
const PROJECTS_FILE = path.join(DATA_DIR, "projects.json");

fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(PROJECTS_FILE)) fs.writeFileSync(PROJECTS_FILE, "[]");

app.use(express.json({ limit: "2mb" }));
app.use(express.static(path.join(__dirname, "public")));

function readProjects() {
  try { return JSON.parse(fs.readFileSync(PROJECTS_FILE, "utf8")); }
  catch { return []; }
}
function writeProjects(projects) {
  fs.writeFileSync(PROJECTS_FILE, JSON.stringify(projects, null, 2));
}
function splitIntoScenes(text, mode) {
  const clean = text.trim();
  if (!clean) return [];
  let parts = clean.split(/(?<=[.!?])\s+|\n+/).map(s => s.trim()).filter(Boolean);
  if (parts.length === 1 && parts[0].length > 220) {
    parts = parts[0].match(/.{1,180}(?:\s|$)/g) || [parts[0]];
  }
  // Prompt mode becomes a simple starter storyboard; script mode follows sentences.
  if (mode === "prompt" && parts.length < 3) {
    const prompt = clean.replace(/[.!?]+$/, "");
    parts = [
      `Opening: Establish the setting for ${prompt}.`,
      `Main scene: Show the key action — ${prompt}.`,
      `Closing: End with a memorable visual that reinforces ${prompt}.`
    ];
  }
  return parts.slice(0, 20).map((line, i) => ({
    id: `${Date.now()}-${i}`,
    title: `Scene ${i + 1}`,
    narration: line,
    visual: `Visualize: ${line}`,
    duration: 5
  }));
}

app.get("/api/health", (_req, res) => res.json({ status: "ok", name: "Word2Video AI" }));
app.get("/api/projects", (_req, res) => res.json(readProjects()));

app.post("/api/projects", (req, res) => {
  const { title, input, mode = "script" } = req.body || {};
  if (typeof input !== "string" || !input.trim()) {
    return res.status(400).json({ error: "Please enter a prompt or script." });
  }
  const projects = readProjects();
  const project = {
    id: `project-${Date.now()}`,
    title: (title || input.trim().slice(0, 54) || "Untitled project").trim(),
    mode,
    input: input.trim(),
    scenes: splitIntoScenes(input, mode),
    createdAt: new Date().toISOString(),
    status: "storyboard"
  };
  projects.unshift(project);
  writeProjects(projects);
  res.status(201).json(project);
});

app.put("/api/projects/:id", (req, res) => {
  const projects = readProjects();
  const index = projects.findIndex(p => p.id === req.params.id);
  if (index < 0) return res.status(404).json({ error: "Project not found." });
  const { title, scenes } = req.body || {};
  if (typeof title === "string") projects[index].title = title;
  if (Array.isArray(scenes)) projects[index].scenes = scenes;
  writeProjects(projects);
  res.json(projects[index]);
});

app.delete("/api/projects/:id", (req, res) => {
  const projects = readProjects();
  const next = projects.filter(p => p.id !== req.params.id);
  if (next.length === projects.length) return res.status(404).json({ error: "Project not found." });
  writeProjects(next);
  res.status(204).end();
});

app.get("*", (_req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));
app.listen(PORT, () => console.log(`Word2Video AI running at http://localhost:${PORT}`));
