
const $ = (s) => document.querySelector(s);

let mode = "prompt";
let format = "landscape";
let currentProject = null;

const input = $("#video-input");

// Parse API responses safely: a crashed or empty response yields a
// readable error instead of "Unexpected end of JSON input".
async function readJSON(response, fallback) {
  let body = "";
  try {
    body = await response.text();
  } catch {
    return { error: fallback };
  }
  if (!body.trim()) return { error: fallback };
  try {
    return JSON.parse(body);
  } catch {
    return { error: `${fallback} (server sent an unreadable response)` };
  }
}

function toast(message) {
  const el = $("#toast");
  el.textContent = message;
  el.classList.add("show");
  setTimeout(() => el.classList.remove("show"), 3000);
}

function showView(view) {
  $("#create-view").classList.toggle("hidden", view !== "create");
  $("#projects-view").classList.toggle("hidden", view !== "projects");
  $("#crumb-current").textContent =
    view === "create" ? "Create video" : "My projects";

  document.querySelectorAll(".nav").forEach(b =>
    b.classList.toggle("active", b.dataset.view === view)
  );

  if (view === "projects") loadProjects();
}

document.querySelectorAll(".nav").forEach(b =>
  b.addEventListener("click", () => showView(b.dataset.view))
);

document.querySelectorAll(".format-tab").forEach(b =>
  b.addEventListener("click", () => {
    format = b.dataset.format;
    document.querySelectorAll(".format-tab").forEach(x =>
      x.classList.toggle("selected", x === b)
    );
  })
);

document.querySelectorAll(".mode-tab").forEach(b =>
  b.addEventListener("click", () => {
    mode = b.dataset.mode;

    document.querySelectorAll(".mode-tab").forEach(x =>
      x.classList.toggle("selected", x === b)
    );

    $("#input-label").textContent =
      mode === "prompt"
        ? "Describe the video you want to create"
        : "Paste your video script";

    input.placeholder =
      mode === "prompt"
        ? "A hopeful short film about a young person planting trees in a Nigerian community..."
        : "Paste your complete narration or script here. Each sentence can become a scene...";
  })
);

input.addEventListener("input", () => {
  $("#char-count").textContent =
    `${input.value.length.toLocaleString()} characters`;
});

$("#create-btn").addEventListener("click", async () => {
  const text = input.value.trim();

  if (!text) return toast("Enter a prompt or script first.");

  const btn = $("#create-btn");
  btn.disabled = true;
  btn.textContent = "AI is writing your storyboard...";

  try {
    const response = await fetch("/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: $("#video-title").value,
        input: text,
        mode,
        format,
        caption: $("#social-caption").value.trim()
      })
    });

    const data = await readJSON(response, `Could not create project (${response.status}). Is the server connected to MongoDB?`);

    if (!response.ok) {
      throw new Error(data.error || "Could not create project.");
    }

    currentProject = data;
    renderStoryboard(data);
    toast("Storyboard created!");

  } catch (err) {
    toast(err.message);

  } finally {
    btn.disabled = false;
    btn.innerHTML =
      '<span>✦</span> Create storyboard <span class="arrow">→</span>';
  }
});

function renderStoryboard(project) {
  $("#empty-preview").classList.add("hidden");

  const board = $("#storyboard");
  board.classList.remove("hidden");

  const existingVideo = project.videoUrl
    ? `<div class="video-result">
        <h3>Your generated video</h3>
        <video controls playsinline
          src="${escapeAttr(project.videoUrl)}"
          style="width:100%;border-radius:12px;background:#000">
        </video>
        <p>
          <a href="/api/projects/${encodeURIComponent(project.id)}/download"
             download="${safeName(project.title)}.mp4">
             Download MP4 video
          </a>
        </p>
      </div>`
    : "";

  board.innerHTML =
    `<div class="panel-heading">
      <div>
        <h2>${escapeHtml(project.title)}</h2>
        <p>${project.scenes.length} ${project.scenes.length === 1 ? "scene" : "scenes"} · ${project.format === "portrait" ? "9:16 Portrait" : "16:9 Landscape"}</p>
      </div>
    </div>` +

    project.scenes.map((s, i) =>
      `<article class="scene-card" data-index="${i}">
        <div class="scene-art">
  ${
    s.imageUrl
      ? `<img src="${escapeAttr(s.imageUrl)}"
           alt="Scene ${i + 1}"
           style="width:100%;height:220px;object-fit:cover;border-radius:12px;">`
      : `<div style="padding:60px 20px;text-align:center;font-size:40px;">🎬</div>`
  }

  <label>Upload scene image</label>
  <input
    type="file"
    accept="image/jpeg,image/png,image/webp"
    data-image-upload="${i}"
  >
  <button
  type="button"
  data-generate-image="${i}"
  >
  ✨ Find Image from Pixabay
  </button>
<button
  type="button"
  data-generate-video="${i}"
>
  🎥 Generate 5-Second AI Video
</button>
${s.videoUrl
  ? `<video controls playsinline src="${escapeAttr(s.videoUrl)}"
       style="width:100%;margin-top:8px;border-radius:8px;background:#000"></video>`
  : ""}
</div>
        <div class="scene-content">
          <label>Narration</label>
          <input aria-label="Narration"
            data-field="narration"
            value="${escapeAttr(s.narration)}">

          <label>Visual description</label>
          <input aria-label="Visual description"
            data-field="visual"
            value="${escapeAttr(s.visual)}">

          <label>Duration (seconds)</label>
          <input aria-label="Duration"
            type="number" min="2" max="60"
            data-field="duration"
            value="${Number(s.duration) || 15}">
        </div>
      </article>`
    ).join("") +

    existingVideo +

    `<div class="story-actions">
      <button class="secondary" id="save-scenes">Save edits</button>
      <button class="secondary" id="download-json">Export storyboard JSON</button>
      <button class="primary" id="generate-mp4">🎬 Generate MP4</button>
      <p id="render-status" role="status"></p>
    </div>` +

    (project.caption ? `<div class="caption-box">
      <label>Social media caption</label>
      <p>${escapeHtml(project.caption)}</p>
      <button class="secondary" id="copy-caption">📋 Copy caption</button>
    </div>` : "");

  const videoResult = board.querySelector(".video-result");
  if (videoResult) videoResult.scrollIntoView({ behavior: "smooth", block: "center" });

  $("#save-scenes").addEventListener("click", saveScenes);
  if (project.caption && $("#copy-caption")) {
    $("#copy-caption").addEventListener("click", () => {
      navigator.clipboard.writeText(project.caption).then(() => toast("Caption copied!"));
    });
  }
board.querySelectorAll("[data-image-upload]").forEach(input => {
  input.addEventListener("change", async () => {
    const file = input.files[0];
    if (!file) return;

    const index = Number(input.dataset.imageUpload);
    const scene = currentProject.scenes[index];

    const formData = new FormData();
    formData.append("image", file);

    try {
      toast("Uploading scene image...");

      const response = await fetch(
        `/api/projects/${encodeURIComponent(currentProject.id)}/scenes/${encodeURIComponent(scene.id)}/image`,
        {
          method: "POST",
          body: formData
        }
      );

      const result = await response.json();

      if (!response.ok) {
        throw new Error(result.error || "Image upload failed.");
      }

      scene.imageUrl = result.imageUrl;

      renderStoryboard(currentProject);
      toast("Scene image uploaded successfully!");

    } catch (err) {
      toast(err.message);
    }
  });
});


board.querySelectorAll("[data-generate-image]").forEach(button => {
  button.addEventListener("click", async () => {
    const index = Number(button.dataset.generateImage);
    const scene = currentProject.scenes[index];

    try {
      button.disabled = true;
      button.textContent = "Generating image...";

      toast("Searching Pixabay for a matching image...");

      const response = await fetch(
        `/api/projects/${encodeURIComponent(currentProject.id)}/scenes/${encodeURIComponent(scene.id)}/generate-image`,
        { method: "POST" }
      );

      const result = await response.json();

      if (!response.ok) {
        throw new Error(result.error || "Image generation failed.");
      }

      scene.imageUrl = result.imageUrl;

      renderStoryboard(currentProject);
      toast("Pixabay image found!");

    } catch (err) {
      button.disabled = false;
      button.textContent = "✨ Find Image from Pixabay";
      toast(err.message);
    }
  });
});
  board.querySelectorAll("[data-generate-video]").forEach(button => {
    button.addEventListener("click", async () => {
      const index = Number(button.dataset.generateVideo);
      const scene = currentProject.scenes[index];

      if (!scene.imageUrl) {
        return toast("Generate or upload a scene image first.");
      }

      try {
        button.disabled = true;
        button.textContent = "Generating video...";
        toast("AI is animating your scene. This may take a minute...");

        const response = await fetch(
          `/api/projects/${encodeURIComponent(currentProject.id)}/scenes/${encodeURIComponent(scene.id)}/generate-video`,
          { method: "POST" }
        );

        const result = await response.json();

        if (!response.ok) {
          throw new Error(result.error || "Video generation failed.");
        }

        scene.videoUrl = result.videoUrl;
        renderStoryboard(currentProject);
        toast("Scene video generated!");

      } catch (err) {
        button.disabled = false;
        button.textContent = "🎥 Generate 5-Second AI Video";
        toast(err.message);
      }
    });
  });

  $("#download-json").addEventListener("click", () => {
    syncSceneInputs();

    download(
      `${safeName(project.title)}-storyboard.json`,
      JSON.stringify(currentProject, null, 2),
      "application/json"
    );
  });

  $("#generate-mp4").addEventListener("click", generateVideo);
}

function syncSceneInputs() {
  if (!currentProject) return;

  document.querySelectorAll(".scene-card").forEach(card => {
    const scene = currentProject.scenes[Number(card.dataset.index)];

    card.querySelectorAll("input").forEach(inp => {
      const field = inp.dataset.field;

      if (field === "duration") {
        scene.duration = Math.min(
          60,
          Math.max(2, Number(inp.value) || 15)
        );
      } else {
        scene[field] = inp.value;
      }
    });
  });
}

async function saveScenes() {
  syncSceneInputs();

  try {
    const response = await fetch(
      `/api/projects/${encodeURIComponent(currentProject.id)}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: currentProject.title,
          scenes: currentProject.scenes
        })
      }
    );

    if (!response.ok) {
      const err = await readJSON(response, `Save failed (${response.status}). Check that MongoDB is connected.`);
      throw new Error(err.error || `Save failed (${response.status}).`);
    }

    currentProject = await readJSON(response, "Save returned no data.");
    toast("Scene edits saved.");

  } catch (err) {
    toast(err.message);
  }
}

async function generateVideo() {
  if (!currentProject) return;

  syncSceneInputs();

  const btn = $("#generate-mp4");
  const status = $("#render-status");

  btn.disabled = true;
  btn.textContent = "Rendering video...";
  status.textContent = "Preparing your scenes. Please wait...";

  try {
    // Save the latest scene edits before rendering.
    const saveResponse = await fetch(
      `/api/projects/${encodeURIComponent(currentProject.id)}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: currentProject.title,
          scenes: currentProject.scenes
        })
      }
    );

    if (!saveResponse.ok) {
      const err = await readJSON(saveResponse, `Could not save your storyboard (${saveResponse.status}). Check that MongoDB is connected.`);
      throw new Error(err.error || `Could not save your storyboard (${saveResponse.status}).`);
    }

    currentProject = await readJSON(saveResponse, "Storyboard save returned no data.");

    const sceneCount = currentProject.scenes.length;
    const hasVideos  = currentProject.scenes.some(s => s.videoUrl);
    const hasImages  = currentProject.scenes.some(s => s.imageUrl);

    status.textContent = hasVideos
      ? `Rendering ${sceneCount} scene${sceneCount > 1 ? "s" : ""} using AI-generated videos...`
      : hasImages
        ? `Rendering ${sceneCount} scene${sceneCount > 1 ? "s" : ""} using scene images...`
        : `Rendering ${sceneCount} scene${sceneCount > 1 ? "s" : ""}...`;

    const response = await fetch(
      `/api/projects/${encodeURIComponent(currentProject.id)}/render`,
      { method: "POST" }
    );

    const result = await readJSON(response, `Render could not be started (${response.status}).`);
    if (!response.ok) {
      throw new Error(result.error || "Video generation failed.");
    }

    // Render runs in the background on the server; poll until it finishes.
    const pollUrl =
      `/api/projects/${encodeURIComponent(currentProject.id)}/render-status`;
    const maxAttempts = 120; // ~10 minutes
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      await new Promise((r) => setTimeout(r, 5000));
      let poll;
      try {
        const pollResponse = await fetch(pollUrl);
        poll = await readJSON(pollResponse, `Status check failed (${pollResponse.status}).`);
      } catch {
        continue; // transient network dip; keep polling
      }

      if (poll.status === "video-ready" && poll.videoUrl) {
        currentProject.videoUrl = poll.videoUrl;
        currentProject.status = "video-ready";
        status.textContent = "Your video is ready!";
        btn.disabled = false;
        btn.textContent = "🎬 Generate MP4";
        renderStoryboard(currentProject);
        toast("MP4 video generated successfully!");
        return;
      }

      if (poll.status === "render-failed") {
        throw new Error(poll.lastRenderError || "Video generation failed on the server.");
      }

      status.textContent =
        `Rendering in the background... ${Math.floor((attempt * 5) / 60)}m ${((attempt * 5) % 60)}s elapsed`;
    }

    throw new Error("Rendering is still running. Wait a moment, then reopen this project — the video will appear when ready.");

  } catch (err) {
    status.textContent = "Video generation failed.";
    toast(err.message);

    btn.disabled = false;
    btn.textContent = "🎬 Generate MP4";
  }
}

async function loadProjects() {
  const list = $("#projects-list");
  list.innerHTML = "<p>Loading projects...</p>";

  try {
    const response = await fetch("/api/projects");
    const projects = await response.json();

    if (!projects.length) {
      list.innerHTML =
        `<div class="project-card">
          <h3>No projects yet</h3>
          <p>Create your first storyboard to see it here.</p>
          <button class="secondary" id="go-create">Create video</button>
        </div>`;

      $("#go-create").addEventListener("click", () => showView("create"));
      return;
    }

    list.innerHTML = projects.map(p =>
      `<article class="project-card">
        <h3>${escapeHtml(p.title)}</h3>
        <p>
          ${p.scenes.length} scenes · ${escapeHtml(p.mode)}
          · ${new Date(p.createdAt).toLocaleDateString()}
        </p>
        <button class="secondary" data-open="${escapeAttr(p.id)}">
          Open project
        </button>
        ${p.videoUrl
          ? `<a href="/api/projects/${encodeURIComponent(p.id)}/download"
               download="${safeName(p.title)}.mp4">Download MP4</a>`
          : ""}
        <button class="secondary" data-delete="${escapeAttr(p.id)}">
          Delete
        </button>
      </article>`
    ).join("");

    list.querySelectorAll("[data-open]").forEach(btn =>
      btn.addEventListener("click", () => {
        const project = projects.find(p => p.id === btn.dataset.open);
        if (!project) return;

        currentProject = project;
        showView("create");
        renderStoryboard(project);
      })
    );

    list.querySelectorAll("[data-delete]").forEach(btn =>
      btn.addEventListener("click", async () => {
        if (!confirm("Delete this project?")) return;

        await fetch(
          `/api/projects/${encodeURIComponent(btn.dataset.delete)}`,
          { method: "DELETE" }
        );

        loadProjects();
        toast("Project deleted.");
      })
    );

  } catch {
    list.innerHTML =
      "<p>Could not load projects. Is the server running?</p>";
  }
}

function escapeHtml(s = "") {
  return String(s).replace(/[&<>"']/g, c => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[c]);
}

function escapeAttr(s = "") {
  return escapeHtml(s);
}

function safeName(s = "project") {
  return s.toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "project";
}

function download(name, content, type) {
  const url = URL.createObjectURL(
    new Blob([content], { type })
  );

  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();

  setTimeout(() => URL.revokeObjectURL(url), 1000);
}