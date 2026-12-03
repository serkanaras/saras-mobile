// SARAS telefon sürümü: veriler IndexedDB'de, senkron doğrudan Google Drive ile.
// Masaüstündeki saras/sync/engine.py ile aynı dosya düzenini kullanır.
const TABLES = ["notes", "tasks", "vault", "books", "trips", "documents"];
const NOTE_F = ["title", "body", "notebook", "tags", "archived"];
const TASK_F = ["title", "details", "due_at", "remind_at", "priority", "repeat", "done"];
let MSCHEMA, DB;

// ---------- IndexedDB ----------
function openDb() {
  return new Promise((ok, err) => {
    const r = indexedDB.open("saras", 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      TABLES.forEach(t => d.createObjectStore(t, { keyPath: "id" }));
      d.createObjectStore("meta");
      d.createObjectStore("change_log", { keyPath: "seq", autoIncrement: true });
      d.createObjectStore("versions", { autoIncrement: true });
      d.createObjectStore("sync_seen");
      d.createObjectStore("files");
    };
    r.onsuccess = () => ok(r.result);
    r.onerror = () => err(r.error);
  });
}
const req = r => new Promise((ok, err) => { r.onsuccess = () => ok(r.result); r.onerror = () => err(r.error); });
const store = (name, mode = "readonly") => DB.transaction(name, mode).objectStore(name);
const all = name => req(store(name).getAll());
const get = (name, key) => req(store(name).get(key));
const put = (name, val, key) => req(store(name, "readwrite").put(val, key));

// Python ile aynı biçim: 2026-12-03T19:00:00.123000+00:00
const now = () => new Date().toISOString().replace("Z", "000+00:00");
const fold = s => s == null ? "" : String(s).replace(/İ/g, "i").replace(/I/g, "ı").toLowerCase();
const uuid = () => crypto.randomUUID();
let DEVICE;

async function logChange(table, id, op, ts) {
  await put("change_log", { table_name: table, record_id: id, op, changed_at: ts, device_id: DEVICE, synced: 0 });
  scheduleSync();
}
async function saveVersion(table, row) {
  await put("versions", { table_name: table, record_id: row.id, data_json: JSON.stringify(row), saved_at: now() });
}

function pick(obj, fields) {
  const o = {};
  for (const f of fields) if (obj[f] !== undefined) o[f] = obj[f];
  return o;
}
function clean(name, data) {
  const o = {};
  for (const [k, [t]] of Object.entries(MSCHEMA[name].fields)) {
    if (!(k in data) || t === "readonly" || t.startsWith("hidden")) continue;
    let v = data[k];
    if (v === "" || v == null) v = null;
    else if (t === "int") { v = parseInt(v); if (isNaN(v)) throw new Error("Geçersiz değer"); }
    else if (t === "real") { v = parseFloat(v); if (isNaN(v)) throw new Error("Geçersiz değer"); }
    else v = String(v);
    o[k] = v;
  }
  return o;
}

async function create(table, data) {
  const ts = now();
  const row = { ...data, id: uuid(), created_at: ts, updated_at: ts, deleted_at: null, device_id: DEVICE };
  await put(table, row);
  await logChange(table, row.id, "insert", ts);
  return row;
}
async function update(table, id, data) {
  const old = await get(table, id);
  if (!old || old.deleted_at) throw new Error("Kayıt bulunamadı");
  const ts = now();
  await saveVersion(table, old);
  const row = { ...old, ...data, updated_at: ts, device_id: DEVICE };
  await put(table, row);
  await logChange(table, id, "update", ts);
  return row;
}
async function remove(table, id) {
  const old = await get(table, id);
  if (!old || old.deleted_at) throw new Error("Kayıt bulunamadı");
  const ts = now();
  await saveVersion(table, old);
  await put(table, { ...old, deleted_at: ts, updated_at: ts });
  await logChange(table, id, "delete", ts);
  return { deleted: true };
}
const live = async t => (await all(t)).filter(r => !r.deleted_at);
const byUpdated = (a, b) => (b.updated_at > a.updated_at ? 1 : -1);
const matches = (r, cols, q) => q.split(/\s+/).filter(Boolean)
  .every(w => cols.some(c => fold(r[c]).includes(fold(w))));

function shift(v, rep) {
  if (!v) return null;
  const [d, t = "00:00"] = v.split("T");
  let [y, m, day] = d.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, day));
  if (rep === "daily") dt.setUTCDate(dt.getUTCDate() + 1);
  else if (rep === "weekly") dt.setUTCDate(dt.getUTCDate() + 7);
  else if (rep === "monthly") {
    m = m % 12 + 1; y += m === 1;
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    dt.setTime(Date.UTC(y, m - 1, Math.min(day, last)));
  }
  return dt.toISOString().slice(0, 10) + "T" + t.slice(0, 5);
}

// ---------- API taklidi (app.js aynı kalsın diye) ----------
window.localApi = async (path, method = "GET", body = {}) => {
  if (path === "/sync" && method === "POST") return syncNow(true); // dokunuşla aynı anda: Google penceresi engellenmesin
  await window.SARAS_READY;
  const [p, qs] = path.split("?");
  const q = Object.fromEntries(new URLSearchParams(qs || ""));
  const seg = p.split("/").filter(Boolean);
  if (p === "/sync") return syncStatus();
  if (p === "/schema") return MSCHEMA;
  if (seg[0] === "notes") {
    if (method === "GET" && seg.length === 1) {
      const arc = q.archived === "true" ? 1 : 0;
      return (await live("notes")).filter(n => (n.archived ? 1 : 0) === arc && matches(n, ["title", "body", "tags"], q.q || "")).sort(byUpdated);
    }
    if (method === "POST") return create("notes", { title: "", body: "", notebook: "", tags: "", archived: 0, ...pick(body, NOTE_F) });
    if (method === "PUT") { const d = pick(body, NOTE_F); if ("archived" in d) d.archived = d.archived ? 1 : 0; return update("notes", seg[1], d); }
    if (method === "DELETE") return remove("notes", seg[1]);
  }
  if (seg[0] === "tasks") {
    if (method === "GET") {
      const done = q.done === "true" ? 1 : 0;
      return (await live("tasks")).filter(t => t.done === done)
        .sort((a, b) => (!a.due_at) - (!b.due_at) || (a.due_at || "").localeCompare(b.due_at || "") || a.priority - b.priority);
    }
    if (method === "POST" && seg[2] === "complete") {
      const t = await get("tasks", seg[1]);
      if (t.repeat !== "none" && (t.due_at || t.remind_at))
        return update("tasks", t.id, { due_at: shift(t.due_at, t.repeat), remind_at: shift(t.remind_at, t.repeat) });
      return update("tasks", t.id, { done: 1 });
    }
    if (method === "POST") {
      if (!body.title) throw new Error("Başlık gerekli");
      return create("tasks", { details: "", due_at: null, remind_at: null, priority: 2, repeat: "none", done: 0, ...pick(body, TASK_F) });
    }
    if (method === "PUT") return update("tasks", seg[1], pick(body, TASK_F));
    if (method === "DELETE") return remove("tasks", seg[1]);
  }
  if (seg[0] === "m" && MSCHEMA[seg[1]]) {
    const name = seg[1];
    if (method === "GET") return (await live(name)).filter(r => matches(r, MSCHEMA[name].search, q.q || "")).sort(byUpdated);
    if (method === "POST") {
      const empty = Object.fromEntries(Object.keys(MSCHEMA[name].fields).map(k => [k, null]));
      return create(name, { ...empty, ...clean(name, body) });
    }
    if (method === "PUT") return update(name, seg[2], clean(name, body));
    if (method === "DELETE") return remove(name, seg[2]);
  }
  throw new Error("Bilinmeyen istek: " + path);
};

async function sha256(buf) {
  const h = await crypto.subtle.digest("SHA-256", buf);
  return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, "0")).join("");
}

window.localUpload = async fd => {
  await window.SARAS_READY;
  const file = fd.get("file");
  const buf = await file.arrayBuffer();
  const digest = await sha256(buf);
  const ext = (file.name.match(/\.[^.]+$/) || [""])[0].toLowerCase();
  const path = `${digest.slice(0, 2)}/${digest}${ext}`;
  await put("files", new Blob([buf], { type: file.type }), path);
  const data = clean("documents", Object.fromEntries(["title", "category", "tags", "trip_id"].map(k => [k, fd.get(k)])));
  const empty = Object.fromEntries(Object.keys(MSCHEMA.documents.fields).map(k => [k, null]));
  await create("documents", { ...empty, ...data, title: data.title || file.name, filename: file.name,
    path, sha256: digest, size: buf.byteLength, mime: file.type || null });
  return { ok: true };
};

// Belge açma: önce telefondaki kopya, yoksa Drive'dan indir.
document.addEventListener("click", async e => {
  const a = e.target.closest("[data-file]");
  if (!a) return;
  e.preventDefault(); e.stopPropagation();
  const d = await get("documents", a.dataset.file);
  let blob = await get("files", d.path);
  if (!blob) {
    try { blob = new Blob([await drive.read(`files/${d.path}`)], { type: d.mime || "" }); await put("files", blob, d.path); }
    catch { return alert("Dosya indirilemedi. Önce senkronize et (sağ üstteki yazıya dokun)."); }
  }
  window.open(URL.createObjectURL(blob), "_blank");
}, true);

// ---------- Google Drive (tarayıcıdan) ----------
const FOLDER = "application/vnd.google-apps.folder";
const API = "https://www.googleapis.com/drive/v3/files";
const UP = "https://www.googleapis.com/upload/drive/v3/files";
let token = null, tokenClient = null;
try { const t = JSON.parse(sessionStorage.getItem("saras_token")); if (t && t.exp > Date.now()) token = t; } catch {}

let onTok = () => {}, onTokErr = () => {};
function requestToken(interactive) {
  return new Promise((ok, err) => {
    if (!window.google?.accounts?.oauth2) return err(new Error("Google girişi yüklenemedi"));
    tokenClient ??= google.accounts.oauth2.initTokenClient({
      client_id: SARAS_CONFIG.clientId, scope: "https://www.googleapis.com/auth/drive.file",
      callback: r => onTok(r), error_callback: e => onTokErr(e),
    });
    const t = setTimeout(() => err(new Error("Drive'a bağlanmak için dokun")), 20000);
    onTokErr = e => { clearTimeout(t); err(new Error(e.type === "popup_failed_to_open" ? "Drive'a bağlanmak için dokun" : e.type)); };
    onTok = r => {
      clearTimeout(t);
      if (r.error) return err(new Error(r.error));
      token = { value: r.access_token, exp: Date.now() + (r.expires_in - 60) * 1000 };
      try { sessionStorage.setItem("saras_token", JSON.stringify(token)); localStorage.setItem("saras_linked", "1"); } catch {}
      ok();
    };
    tokenClient.requestAccessToken({ prompt: interactive ? "" : "none" });
  });
}

async function gfetch(url, opt = {}) {
  const r = await fetch(url, { ...opt, headers: { ...(opt.headers || {}), Authorization: "Bearer " + token.value } });
  if (!r.ok) throw new Error(`Drive hatası ${r.status}`);
  return r;
}

const drive = {
  ids: {},
  async q(q) {
    let out = [], pt = "";
    do {
      const r = await (await gfetch(`${API}?q=${encodeURIComponent(q + " and trashed=false")}&pageSize=1000&fields=nextPageToken,files(id,name,mimeType)${pt ? "&pageToken=" + pt : ""}`)).json();
      out = out.concat(r.files || []); pt = r.nextPageToken;
    } while (pt);
    return out;
  },
  async child(parent, name, create = false, folder = false) {
    const f = await this.q(`'${parent}' in parents and name='${name.replace(/'/g, "\\'")}'`);
    if (f.length) return f[0].id;
    if (!create) return null;
    const meta = { name, parents: [parent], ...(folder ? { mimeType: FOLDER } : {}) };
    return (await (await gfetch(API + "?fields=id", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(meta) })).json()).id;
  },
  async dir(path, create = false) {
    if (path in this.ids) return this.ids[path];
    let id;
    if (path === "") id = await this.child("root", "SARAS", true, true);
    else {
      const i = path.lastIndexOf("/");
      const pid = await this.dir(i < 0 ? "" : path.slice(0, i), create);
      if (!pid) return null;
      id = await this.child(pid, path.slice(i + 1), create, true);
    }
    if (id) this.ids[path] = id;
    return id;
  },
  async fileId(name) {
    const i = name.lastIndexOf("/");
    const pid = await this.dir(name.slice(0, i));
    return pid && this.child(pid, name.slice(i + 1));
  },
  async list(prefix) {
    const pid = await this.dir(prefix);
    if (!pid) return [];
    let out = [];
    for (const f of await this.q(`'${pid}' in parents`)) {
      const p = `${prefix}/${f.name}`;
      if (f.mimeType === FOLDER) { this.ids[p] = f.id; out = out.concat(await this.list(p)); }
      else out.push(p);
    }
    return out.sort();
  },
  async exists(name) { return !!(await this.fileId(name)); },
  async read(name) { return (await gfetch(`${API}/${await this.fileId(name)}?alt=media`)).arrayBuffer(); },
  async write(name, data) {
    const fid = await this.fileId(name);
    if (fid) return gfetch(`${UP}/${fid}?uploadType=media`, { method: "PATCH", body: data });
    const i = name.lastIndexOf("/");
    const meta = { name: name.slice(i + 1), parents: [await this.dir(name.slice(0, i), true)] };
    const form = new FormData();
    form.append("metadata", new Blob([JSON.stringify(meta)], { type: "application/json" }));
    form.append("file", new Blob([data]));
    return gfetch(`${UP}?uploadType=multipart&fields=id`, { method: "POST", body: form });
  },
};

// ---------- Senkron (engine.py ile aynı mantık) ----------
const status = { state: "kapalı", last: null, error: null, result: null, drive: false };
let running = false, timer;

async function push() {
  const log = (await all("change_log")).filter(c => !c.synced);
  if (!log.length) return 0;
  const keys = [...new Set(log.filter(c => TABLES.includes(c.table_name)).map(c => c.table_name + "|" + c.record_id))];
  const records = [];
  for (const k of keys) {
    const [t, id] = k.split("|");
    const row = await get(t, id);
    if (!row) continue;
    records.push({ table: t, row });
    if (t === "documents" && row.path && !row.deleted_at) {
      const blob = await get("files", row.path);
      if (blob && !(await drive.exists(`files/${row.path}`))) await drive.write(`files/${row.path}`, blob);
    }
  }
  const first = log[0].seq, last = log[log.length - 1].seq;
  const pad = n => String(n).padStart(10, "0");
  // Telefonun sırası masaüstüyle çakışmasın diye cihaz klasörü ayrı.
  await drive.write(`sync/${DEVICE}/${pad(first)}-${pad(last)}.json`,
    new TextEncoder().encode(JSON.stringify({ device: DEVICE, records })));
  for (const c of log) await put("change_log", { ...c, synced: 1 });
  return records.length;
}

async function apply(t, row) {
  if (!TABLES.includes(t)) return 0;
  const local = await get(t, row.id);
  if (!local) { await put(t, row); return 1; }
  const newer = row.updated_at > local.updated_at || (row.updated_at === local.updated_at && row.device_id > local.device_id);
  if (newer) { await saveVersion(t, local); await put(t, { ...local, ...row }); return 1; }
  if (JSON.stringify(row) !== JSON.stringify(local)) await saveVersion(t, row);
  return 0;
}

async function pull() {
  let n = 0;
  for (const name of await drive.list("sync")) {
    if (name.startsWith(`sync/${DEVICE}/`) || await get("sync_seen", name)) continue;
    const data = JSON.parse(new TextDecoder().decode(await drive.read(name)));
    for (const rec of data.records) n += await apply(rec.table, rec.row);
    await put("sync_seen", 1, name);
  }
  return n;
}

async function syncNow(interactive = false) {
  if (running) return { started: false };
  running = true;
  status.state = "çalışıyor"; status.error = null;
  try {
    if (!token || token.exp < Date.now()) {
      if (!interactive && !localStorage.getItem("saras_linked")) throw new Error("Drive'a bağlanmak için dokun");
      await requestToken(interactive);
    }
    status.drive = true;
    const pulled = await pull();
    status.result = { pulled, pushed: await push() };
    status.state = "tamam"; status.last = new Date().toISOString();
    if (pulled && window.render) render(); // gelen veriler ekranda görünsün
  } catch (e) {
    status.state = "hata"; status.error = e.message;
  } finally { running = false; }
  return { started: true };
}

function scheduleSync() {
  clearTimeout(timer);
  if (token && token.exp > Date.now()) timer = setTimeout(() => syncNow(false), 5000);
}

async function syncStatus() {
  const pending = (await all("change_log")).filter(c => !c.synced).length;
  return { ...status, drive: status.drive || !!localStorage.getItem("saras_linked"), pending };
}

// ---------- Başlangıç ----------
window.SARAS_READY = (async () => {
  MSCHEMA = await (await fetch("schema.json")).json();
  DB = await openDb();
  DEVICE = await get("meta", "device_id");
  if (!DEVICE) { DEVICE = uuid(); await put("meta", DEVICE, "device_id"); }
  window.addEventListener("online", () => syncNow(false));
  setTimeout(() => syncNow(false), 1500); // açılışta otomatik
})();
