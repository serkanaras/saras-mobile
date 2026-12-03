const PAGES = {
  panel: "Ana Panel", notlar: "Notlar", gorevler: "Görevler ve Hatırlatmalar",
  kasa: "Bilgi Kasası", kutuphane: "Kütüphane", seyahat: "Seyahat", belgeler: "Belge Arşivi",
};
const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const fmt = d => d ? new Date(d).toLocaleString("tr-TR", { dateStyle: "short", timeStyle: "short" }) : "";
const PRI = { 1: "Yüksek", 2: "Normal", 3: "Düşük" };
const REP = { none: "Tekrar yok", daily: "Her gün", weekly: "Her hafta", monthly: "Her ay" };

async function api(path, method = "GET", body) {
  if (window.localApi) return window.localApi(path, method, body); // telefon: IndexedDB
  const r = await fetch("/api" + path, {
    method, headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) throw new Error((await r.json()).detail || r.status);
  return r.json();
}

// ---------- Notlar ----------
async function notesPage(view, q = "", archived = false) {
  const list = await api(`/notes?q=${encodeURIComponent(q)}&archived=${archived}`);
  view.innerHTML = `
    <div class="row"><input id="q" placeholder="Notlarda ara…" value="${esc(q)}">
      <label><input type="checkbox" id="arc" ${archived ? "checked" : ""}> Arşiv</label>
      <button id="new">+ Yeni not</button></div>
    <div id="editor"></div>
    ${list.map(n => `<div class="card item" data-id="${n.id}">
      <b>${esc(n.title) || "(başlıksız)"}</b> <small>${esc(n.notebook)} ${esc(n.tags)} · ${fmt(n.updated_at)}</small>
      <p>${esc(n.body).slice(0, 160)}</p></div>`).join("") || "<p>Not yok.</p>"}`;
  let t;
  $("#q").oninput = e => { clearTimeout(t); t = setTimeout(() => notesPage(view, e.target.value, archived), 300); };
  $("#arc").onchange = e => notesPage(view, q, e.target.checked);
  $("#new").onclick = () => noteEditor(view, {});
  view.querySelectorAll(".item").forEach(el =>
    el.onclick = () => noteEditor(view, list.find(n => n.id === el.dataset.id)));
}

function noteEditor(view, n) {
  $("#editor").innerHTML = `<div class="card form">
    <input id="nt" placeholder="Başlık" value="${esc(n.title)}">
    <div class="row"><input id="nb" placeholder="Defter" value="${esc(n.notebook)}">
      <input id="ng" placeholder="Etiketler" value="${esc(n.tags)}"></div>
    <textarea id="nbody" rows="8" placeholder="Not…">${esc(n.body)}</textarea>
    <div class="row"><button id="save">Kaydet</button>
      ${n.id ? `<button id="arch">${n.archived ? "Arşivden çıkar" : "Arşivle"}</button>
      <button id="del" class="danger">Sil</button>` : ""}
      <button id="cancel">Kapat</button></div></div>`;
  const data = () => ({ title: $("#nt").value, notebook: $("#nb").value, tags: $("#ng").value, body: $("#nbody").value });
  $("#save").onclick = async () => { n.id ? await api(`/notes/${n.id}`, "PUT", data()) : await api("/notes", "POST", data()); render(); };
  $("#cancel").onclick = () => $("#editor").innerHTML = "";
  if (n.id) {
    $("#arch").onclick = async () => { await api(`/notes/${n.id}`, "PUT", { archived: !n.archived }); render(); };
    $("#del").onclick = async () => { await api(`/notes/${n.id}`, "DELETE"); render(); };
  }
}

// ---------- Görevler ----------
async function tasksPage(view, done = false) {
  const list = await api(`/tasks?done=${done}`);
  const now = new Date();
  view.innerHTML = `
    <div class="card form">
      <input id="tt" placeholder="Yeni görev…">
      <div class="row">
        <label>Son tarih <input type="datetime-local" id="td"></label>
        <label>Hatırlat <input type="datetime-local" id="tr"></label>
        <select id="tp">${[1, 2, 3].map(p => `<option value="${p}" ${p === 2 ? "selected" : ""}>${PRI[p]}</option>`)}</select>
        <select id="tx">${Object.entries(REP).map(([k, v]) => `<option value="${k}">${v}</option>`)}</select>
        <button id="add">Ekle</button></div></div>
    <label><input type="checkbox" id="sd" ${done ? "checked" : ""}> Tamamlananlar</label>
    ${list.map(t => `<div class="card item p${t.priority}">
      ${done ? "" : `<input type="checkbox" data-c="${t.id}">`}
      <b>${esc(t.title)}</b>
      <small>${t.due_at ? "Son: " + fmt(t.due_at) : ""} ${t.remind_at ? "⏰ " + fmt(t.remind_at) : ""}
      ${t.repeat !== "none" ? "↻ " + REP[t.repeat] : ""} ${t.due_at && new Date(t.due_at) < now && !t.done ? "<span class='late'>Gecikti</span>" : ""}</small>
      <button class="danger small" data-d="${t.id}">Sil</button></div>`).join("") || "<p>Görev yok.</p>"}`;
  $("#add").onclick = async () => {
    if (!$("#tt").value.trim()) return;
    await api("/tasks", "POST", {
      title: $("#tt").value, due_at: $("#td").value || null, remind_at: $("#tr").value || null,
      priority: +$("#tp").value, repeat: $("#tx").value,
    });
    if ($("#tr").value && "Notification" in window) Notification.requestPermission();
    render();
  };
  $("#sd").onchange = e => tasksPage(view, e.target.checked);
  view.querySelectorAll("[data-c]").forEach(el => el.onchange = async () => { await api(`/tasks/${el.dataset.c}/complete`, "POST"); render(); });
  view.querySelectorAll("[data-d]").forEach(el => el.onclick = async () => { await api(`/tasks/${el.dataset.d}`, "DELETE"); render(); });
}

// ---------- Kasa, Kütüphane, Seyahat, Belgeler (ortak) ----------
const MOD = { kasa: "vault", kutuphane: "books", seyahat: "trips", belgeler: "documents" };
let SCHEMA;

function field(k, [type, label], v, trips) {
  const val = esc(v);
  if (type.startsWith("hidden") || type === "readonly") return "";
  if (k === "trip_id") return `<label>${label} <select data-f="${k}"><option value="">-</option>
    ${trips.map(t => `<option value="${t.id}" ${t.id === v ? "selected" : ""}>${esc(t.title)}</option>`)}</select></label>`;
  if (type.startsWith("select:")) return `<label>${label} <select data-f="${k}">${type.slice(7).split(",")
    .map(o => `<option ${o === v ? "selected" : ""}>${o}</option>`)}</select></label>`;
  if (type === "longtext") return `<textarea data-f="${k}" rows="3" placeholder="${label}">${val}</textarea>`;
  if (type === "secret") return `<div class="row"><input type="password" data-f="${k}" placeholder="${label}" value="${val}">
    <button type="button" onclick="const i=this.previousElementSibling;i.type=i.type==='password'?'text':'password'">Göster</button></div>`;
  const t = { int: "number", real: "number", date: "date" }[type] || "text";
  return `<input type="${t}" ${type === "real" ? 'step="0.01"' : ""} data-f="${k}" placeholder="${label}" value="${val}">`;
}

async function modulePage(view, name, q = "") {
  SCHEMA ??= await api("/schema");
  const spec = SCHEMA[name];
  const [list, trips] = await Promise.all([api(`/m/${name}?q=${encodeURIComponent(q)}`),
    name === "documents" ? api("/m/trips") : []]);
  const summary = r => name === "books" ? `${esc(r.author)} · ${esc(r.status)} ${r.rating != null ? "★" + r.rating : ""}`
    : name === "trips" ? `${esc(r.destination)} · ${r.start_date || ""} – ${r.end_date || ""} · ${r.spent ?? 0} / ${r.budget ?? 0}`
    : name === "documents" ? `${esc(r.category)} · ${esc(r.filename)} <a href="/api/documents/${r.id}/file" data-file="${r.id}" target="_blank" onclick="event.stopPropagation()">Aç</a>`
    : `${esc(r.category)} ${esc(r.username)}`;
  view.innerHTML = `<div class="row"><input id="q" placeholder="Ara…" value="${esc(q)}"><button id="new">+ Yeni</button></div>
    ${name === "vault" ? `<p class="late">Uyarı: Kasa şimdilik şifrelenmiyor.</p>` : ""}
    <div id="editor"></div>
    ${list.map(r => `<div class="card item" data-id="${r.id}"><b>${esc(r.title) || "(başlıksız)"}</b> <small>${summary(r)}</small></div>`).join("") || "<p>Kayıt yok.</p>"}`;
  let t;
  $("#q").oninput = e => { clearTimeout(t); t = setTimeout(() => modulePage(view, name, e.target.value), 300); };
  const edit = r => {
    $("#editor").innerHTML = `<form class="card form">
      ${Object.entries(spec.fields).map(([k, f]) => field(k, f, r[k], trips)).join("")}
      ${name === "documents" && !r.id ? `<input type="file" id="file" required>` : ""}
      <div class="row"><button>Kaydet</button>${r.id ? `<button type="button" id="del" class="danger">Sil</button>` : ""}
      <button type="button" id="cancel">Kapat</button></div></form>`;
    const form = $("#editor form");
    form.onsubmit = async e => {
      e.preventDefault();
      const data = {};
      form.querySelectorAll("[data-f]").forEach(i => data[i.dataset.f] = i.value);
      if (name === "documents" && !r.id) {
        const fd = new FormData();
        Object.entries(data).forEach(([k, v]) => fd.append(k, v));
        fd.append("file", $("#file").files[0]);
        const res = window.localUpload ? await window.localUpload(fd)
          : await fetch("/api/documents/upload", { method: "POST", body: fd });
        if (!res.ok) return alert("Yükleme başarısız");
      } else await api(r.id ? `/m/${name}/${r.id}` : `/m/${name}`, r.id ? "PUT" : "POST", data);
      render();
    };
    $("#cancel").onclick = () => $("#editor").innerHTML = "";
    if (r.id) $("#del").onclick = async () => { await api(`/m/${name}/${r.id}`, "DELETE"); render(); };
  };
  $("#new").onclick = () => edit({});
  view.querySelectorAll(".item").forEach(el => el.onclick = () => edit(list.find(r => r.id === el.dataset.id)));
}

// ---------- Ana Panel ----------
async function panelPage(view) {
  const [tasks, notes, books, trips, docs] = await Promise.all(
    [api("/tasks"), api("/notes"), api("/m/books"), api("/m/trips"), api("/m/documents")]);
  const today = new Date().toISOString().slice(0, 10);
  view.innerHTML = `<div class="grid">
    <div class="card"><h3>Yaklaşan görevler</h3>${tasks.slice(0, 5).map(t => `<p>${esc(t.title)} <small>${fmt(t.due_at)}</small></p>`).join("") || "<p>Yok.</p>"}</div>
    <div class="card"><h3>Son notlar</h3>${notes.slice(0, 5).map(n => `<p>${esc(n.title) || "(başlıksız)"}</p>`).join("") || "<p>Yok.</p>"}</div>
    <div class="card"><h3>Okunan kitaplar</h3>${books.filter(b => b.status === "okunuyor").map(b => `<p>${esc(b.title)}</p>`).join("") || "<p>Yok.</p>"}</div>
    <div class="card"><h3>Yaklaşan seyahatler</h3>${trips.filter(t => (t.end_date || t.start_date || "") >= today).map(t => `<p>${esc(t.title)} <small>${t.start_date || ""}</small></p>`).join("") || "<p>Yok.</p>"}</div>
    <div class="card"><h3>Son belgeler</h3>${docs.slice(0, 5).map(d => `<p>${esc(d.title)}</p>`).join("") || "<p>Yok.</p>"}</div></div>`;
}

// ---------- Hatırlatma kontrolü (uygulama açıkken dakikada bir) ----------
async function checkReminders() {
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  const shown = JSON.parse(localStorage.getItem("saras_shown") || "[]");
  for (const t of await api("/tasks").catch(() => [])) {
    const key = t.id + t.remind_at;
    if (t.remind_at && new Date(t.remind_at) <= new Date() && !shown.includes(key)) {
      const reg = await navigator.serviceWorker?.getRegistration();
      reg ? reg.showNotification("SARAS hatırlatma", { body: t.title }) : new Notification("SARAS hatırlatma", { body: t.title });
      shown.push(key);
    }
  }
  localStorage.setItem("saras_shown", JSON.stringify(shown.slice(-200)));
}

async function render() {
  const key = location.hash.slice(1) in PAGES ? location.hash.slice(1) : "panel";
  document.querySelectorAll("nav a").forEach(a => a.classList.toggle("active", a.getAttribute("href") === "#" + key));
  const view = $("#view");
  view.innerHTML = `<h2>${PAGES[key]}</h2><div id="page"></div>`;
  const page = $("#page");
  const fn = { panel: panelPage, notlar: notesPage, gorevler: tasksPage }[key];
  try { MOD[key] ? await modulePage(page, MOD[key]) : fn ? await fn(page) : page.innerHTML = `<div class="card"><p>Bilinmeyen sayfa.</p></div>`; }
  catch (e) { page.innerHTML = `<div class="card"><p>Hata: ${esc(e.message)}</p></div>`; }
}

async function checkServer() {
  try {
    const s = await api("/sync");
    $("#status").textContent = !s.drive ? (window.localApi ? "Drive'a bağlanmak için dokun" : "Çevrimiçi · Drive bağlı değil")
      : s.state === "hata" ? `Senkron: ${s.error || "hata"}`
      : s.state === "çalışıyor" ? "Senkronize ediliyor…"
      : `Senkron: ${s.last ? fmt(s.last) : "-"}${s.pending ? ` · ${s.pending} bekliyor` : ""}`;
    $("#status").title = s.error || "Tıkla: şimdi senkronize et";
  } catch { $("#status").textContent = "Çevrimdışı"; }
}
$("#status").onclick = async () => { await api("/sync", "POST").catch(() => {}); setTimeout(checkServer, 1500); };
setInterval(checkServer, 30000);

window.addEventListener("hashchange", render);
window.addEventListener("online", checkServer);
window.addEventListener("offline", checkServer);
render();
checkServer();
checkReminders();
setInterval(checkReminders, 60000);
if ("serviceWorker" in navigator) navigator.serviceWorker.register(window.localApi ? "sw.js" : "/sw.js");
