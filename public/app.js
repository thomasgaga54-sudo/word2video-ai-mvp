const $ = (s) => document.querySelector(s);
let mode = "prompt";
let currentProject = null;
const input = $("#video-input");

function toast(message) {
  const el = $("#toast"); el.textContent = message; el.classList.add("show");
  setTimeout(() => el.classList.remove("show"), 2600);
}
function showView(view) {
  $("#create-view").classList.toggle("hidden", view !== "create");
  $("#projects-view").classList.toggle("hidden", view !== "projects");
  $("#crumb-current").textContent = view === "create" ? "Create video" : "My projects";
  document.querySelectorAll(".nav").forEach(b => b.classList.toggle("active", b.dataset.view === view));
  if (view === "projects") loadProjects();
}
document.querySelectorAll(".nav").forEach(b => b.addEventListener("click", () => showView(b.dataset.view)));
document.querySelectorAll(".mode-tab").forEach(b => b.addEventListener("click", () => {
  mode = b.dataset.mode;
  document.querySelectorAll(".mode-tab").forEach(x => x.classList.toggle("selected", x === b));
  $("#input-label").textContent = mode === "prompt" ? "Describe the video you want to create" : "Paste your video script";
  input.placeholder = mode === "prompt" ? "A hopeful short film about a young person planting trees in a Nigerian community..." : "Paste your complete narration or script here. Each sentence can become a scene...";
}));
input.addEventListener("input", () => $("#char-count").textContent = `${input.value.length.toLocaleString()} characters`);

$("#create-btn").addEventListener("click", async () => {
  const text = input.value.trim();
  if (!text) return toast("Enter a prompt or script first.");
  const btn = $("#create-btn"); btn.disabled = true; btn.innerHTML = "Creating storyboard…";
  try {
    const response = await fetch("/api/projects", { method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({title:$("#video-title").value, input:text, mode}) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not create project.");
    currentProject = data; renderStoryboard(data); toast("Storyboard created!");
  } catch (err) { toast(err.message); }
  finally { btn.disabled = false; btn.innerHTML = '<span>✦</span> Create storyboard <span class="arrow">→</span>'; }
});

function renderStoryboard(project) {
  $("#empty-preview").classList.add("hidden");
  const board = $("#storyboard"); board.classList.remove("hidden");
  board.innerHTML = `<div class="panel-heading"><div><h2>${escapeHtml(project.title)}</h2><p>${project.scenes.length} scenes · Editable storyboard</p></div></div>` +
    project.scenes.map((s,i)=>`<article class="scene-card" data-index="${i}">
      <div class="scene-art">✧<div class="scene-meta">SCENE ${i+1}</div></div>
      <div class="scene-content"><h3>${escapeHtml(s.title)}</h3>
      <p>${escapeHtml(s.narration)}</p><p class="visual">${escapeHtml(s.visual)}</p>
      <input aria-label="Scene narration" data-field="narration" value="${escapeAttr(s.narration)}">
      <input aria-label="Visual description" data-field="visual" value="${escapeAttr(s.visual)}">
      <div class="scene-meta">${s.duration} sec · Storyboard placeholder</div></div></article>`).join("") +
    `<div class="story-actions"><button class="secondary" id="save-scenes">Save edits</button><button class="secondary" id="download-json">Export storyboard JSON</button></div>`;
  $("#save-scenes").addEventListener("click", saveScenes);
  $("#download-json").addEventListener("click", () => {
    syncSceneInputs(); download(`${safeName(project.title)}-storyboard.json`, JSON.stringify(currentProject,null,2), "application/json");
  });
}
function syncSceneInputs() {
  if (!currentProject) return;
  document.querySelectorAll(".scene-card").forEach(card => {
    const scene = currentProject.scenes[Number(card.dataset.index)];
    card.querySelectorAll("input").forEach(inp => scene[inp.dataset.field] = inp.value);
  });
}
async function saveScenes() {
  syncSceneInputs();
  try {
    const r = await fetch(`/api/projects/${currentProject.id}`, {method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({title:currentProject.title,scenes:currentProject.scenes})});
    if (!r.ok) throw new Error("Save failed");
    currentProject = await r.json(); toast("Scene edits saved.");
  } catch(e) { toast(e.message); }
}
async function loadProjects() {
  const list = $("#projects-list"); list.innerHTML = "<p>Loading projects…</p>";
  try {
    const projects = await (await fetch("/api/projects")).json();
    if (!projects.length) { list.innerHTML = '<div class="project-card"><h3>No projects yet</h3><p>Create your first storyboard to see it here.</p><button class="secondary" onclick="showView(\\'create\\')">Create video</button></div>'; return; }
    list.innerHTML = projects.map(p=>`<article class="project-card"><h3>${escapeHtml(p.title)}</h3><p>${p.scenes.length} scenes · ${p.mode} · ${new Date(p.createdAt).toLocaleDateString()}</p><button class="secondary" data-open="${p.id}">Open project</button><button class="secondary" data-delete="${p.id}">Delete</button></article>`).join("");
    list.querySelectorAll("[data-open]").forEach(b=>b.addEventListener("click",async()=>{const p=projects.find(x=>x.id===b.dataset.open);currentProject=p;showView("create");renderStoryboard(p);}));
    list.querySelectorAll("[data-delete]").forEach(b=>b.addEventListener("click",async()=>{if(!confirm("Delete this project?"))return;await fetch(`/api/projects/${b.dataset.delete}`,{method:"DELETE"});loadProjects();toast("Project deleted.");}));
  } catch { list.innerHTML = "<p>Could not load projects. Is the server running?</p>"; }
}
function escapeHtml(s=""){return String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
function escapeAttr(s=""){return escapeHtml(s);}
function safeName(s="project"){return s.toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"")||"project";}
function download(name, content, type){const a=document.createElement("a");a.href=URL.createObjectURL(new Blob([content],{type}));a.download=name;a.click();URL.revokeObjectURL(a.href);}
