const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const ago = (ts: number) => `${Math.round((Date.now() - ts) / 1000)}s ago`;

let token = "";
try {
  token = localStorage.getItem("controlToken") ?? "";
} catch {}

async function call<T = any>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", "x-control-token": token },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 401) {
    token = prompt("Control token") ?? "";
    try {
      localStorage.setItem("controlToken", token);
    } catch {}
    return call(path, body);
  }
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? res.statusText);
  return data;
}

async function waitJob(id: string, onTick: (j: any) => void): Promise<any> {
  for (;;) {
    const job = await call(`/api/jobs/${id}`);
    onTick(job);
    if (job.status === "succeeded" || job.status === "failed") return job;
    await new Promise((r) => setTimeout(r, 1500));
  }
}

// ---- tabs
let active = "build";
document.querySelectorAll<HTMLButtonElement>("nav button").forEach((b) =>
  b.addEventListener("click", () => {
    active = b.dataset.tab!;
    document.querySelectorAll("nav button").forEach((x) => x.classList.toggle("active", x === b));
    document.querySelectorAll("main section").forEach((s) => ((s as HTMLElement).hidden = s.id !== `tab-${active}`));
    refresh();
  }),
);

// ---- build flow
$("draft").addEventListener("click", async () => {
  const request = $<HTMLTextAreaElement>("request").value.trim();
  if (!request) return;
  $<HTMLButtonElement>("draft").disabled = true;
  try {
    const job = await call("/api/prd", { request });
    const done = await waitJob(job.id, (j) => ($("draftState").textContent = `${j.status}…`));
    if (done.status === "succeeded") {
      $<HTMLTextAreaElement>("prd").value = done.result.prd;
      $<HTMLButtonElement>("build").disabled = false;
      $("draftState").textContent = "PRD ready - review it below";
    } else $("draftState").textContent = `failed: ${done.error}`;
  } catch (e) {
    $("draftState").textContent = String(e);
  } finally {
    $<HTMLButtonElement>("draft").disabled = false;
  }
});

$("build").addEventListener("click", async () => {
  const prd = $<HTMLTextAreaElement>("prd").value.trim();
  if (!prd) return;
  $<HTMLButtonElement>("build").disabled = true;
  try {
    const job = await call("/api/build", { prd });
    const done = await waitJob(job.id, (j) => ($("buildState").textContent = `${j.status}: ${j.log.at(-1) ?? ""}`));
    $("buildState").textContent =
      done.status === "succeeded" ? `live: ${done.result.commit.slice(0, 8)} - ${done.result.summary}` : `failed: ${done.error} (see Jobs)`;
  } catch (e) {
    $("buildState").textContent = String(e);
  } finally {
    $<HTMLButtonElement>("build").disabled = false;
  }
});

$<HTMLInputElement>("autoHeal").addEventListener("change", (e) =>
  call("/api/settings", { autoHeal: (e.target as HTMLInputElement).checked }),
);

// ---- views
async function renderStatus() {
  const s = await call("/api/status");
  $("status").innerHTML = `app <span class="badge s-${s.app.status}">${s.app.status}</span> :${s.app.port} · restarts ${s.app.restarts} · db ${esc(s.db)} · llm ${esc(s.llm.provider)}/${esc(s.llm.model)}`;
  $<HTMLInputElement>("autoHeal").checked = s.autoHeal;
}

async function renderIncidents() {
  const list = await call<any[]>("/api/incidents");
  $("incidents").innerHTML =
    list.map((i) => `<div class="card"><div class="row"><span class="badge s-${i.status}">${i.status}</span><strong>${esc(i.title)}</strong><span class="muted">×${i.count} · ${ago(i.lastSeen)}${i.regressed ? " · regressed" : ""}</span>
      <span style="margin-left:auto"></span>
      <button data-heal="${i.id}" ${i.status === "healing" ? "disabled" : ""}>Heal</button>
      <button class="secondary" data-ignore="${i.id}">Ignore</button></div>
      <pre>${esc(i.sample)}</pre></div>`).join("") || `<p class="muted">No incidents. 🎉</p>`;
}

async function renderJobs() {
  const list = await call<any[]>("/api/jobs");
  $("jobs").innerHTML =
    list.map((j) => `<details class="card" data-job="${j.id}"><summary class="row"><span class="badge s-${j.status}">${j.status}</span> <strong>${esc(j.title)}</strong> <span class="muted">${ago(j.createdAt)}</span></summary><pre>loading…</pre></details>`).join("") ||
    `<p class="muted">No jobs yet.</p>`;
}

let logSince = 0;
async function renderLogs() {
  const lines = await call<any[]>(`/api/logs?since=${logSince}`);
  if (!lines.length) return;
  logSince = lines.at(-1).ts;
  const el = $("logs");
  const stick = el.scrollTop + el.clientHeight >= el.scrollHeight - 20;
  el.insertAdjacentHTML("beforeend", lines.map((l) => `<div class="${l.stream === "stderr" ? "err" : ""}">${esc(l.text)}</div>`).join(""));
  if (stick) el.scrollTop = el.scrollHeight;
}

async function renderHistory() {
  const list = await call<any[]>("/api/history");
  $("history").innerHTML = list
    .map((c, i) => `<div class="card row"><code>${c.hash.slice(0, 8)}</code><span>${esc(c.subject)}</span><span class="muted">${esc(c.date)}</span>
      <span style="margin-left:auto"></span>${i < list.length - 1 ? `<button class="secondary" data-revert="${c.hash}">Revert</button>` : ""}</div>`)
    .join("");
}

document.addEventListener("click", async (e) => {
  const t = e.target as HTMLElement;
  try {
    if (t.dataset.heal) await call(`/api/incidents/${t.dataset.heal}/heal`, {});
    else if (t.dataset.ignore) await call(`/api/incidents/${t.dataset.ignore}/ignore`, {});
    else if (t.dataset.revert && confirm(`Revert ${t.dataset.revert.slice(0, 8)}?`)) await call("/api/rollback", { commit: t.dataset.revert });
    else return;
    refresh();
  } catch (err) {
    alert(String(err));
  }
});

document.addEventListener("toggle", async (e) => {
  const d = e.target as HTMLDetailsElement;
  if (!d.open || !d.dataset.job) return;
  const job = await call(`/api/jobs/${d.dataset.job}`);
  d.querySelector("pre")!.textContent = job.log.join("\n") + (job.result ? `\n\n${JSON.stringify(job.result, null, 2)}` : "");
}, true);

async function refresh() {
  try {
    await renderStatus();
    if (active === "incidents") await renderIncidents();
    if (active === "jobs") await renderJobs();
    if (active === "logs") await renderLogs();
    if (active === "history") await renderHistory();
  } catch (e) {
    $("status").textContent = String(e);
  }
}

refresh();
setInterval(() => (active === "jobs" ? renderStatus() : refresh()), 3000);
