"use strict";
/* ================================================================
   Hadi TV — app.js
   ================================================================ */
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const PX  = u => "/p?u="   + encodeURIComponent(u);
const RAW = u => "/raw?u=" + encodeURIComponent(u);
const LS = {
  get(k, d) { try { const v = localStorage.getItem("hadi." + k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem("hadi." + k, JSON.stringify(v)); return true; } catch (e) { return false; } }
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const setAll = (sel, fn) => $$(sel).forEach(fn);
const vA = $("#vA"), vB = $("#vB");

/* ================= الشكل: الواجهة والألوان والخلفية ================= */
const THEMES = { pitch: ["ليل الملعب", "#0a0c10", "#2fd07f"], royal: ["أزرق ملكي", "#060a17", "#4c8dff"], maroon: ["عنابي", "#11060a", "#e5475f"],
  gold: ["أسود وذهبي", "#050505", "#d9b45a"], purple: ["بنفسجي", "#0b0714", "#a36bff"], light: ["فاتح", "#eef1f5", "#0f9d58"] };
const BGS = { lights: "أضواء الملعب", pitch: "خطوط الملعب", glass: "زجاجي", night: "ليلي", none: "سادة" };

function detectTV() {
  if (/[?&]tv=1/.test(location.search)) return true;
  if (/[?&]tv=0/.test(location.search)) return false;
  return /HadiTV-TV|Android TV|GoogleTV|BRAVIA|AFT[A-Z]|SMART-TV|SmartTV|Tizen|Web0S|AndroidTV/i.test(navigator.userAgent);
}
function isTV() { return document.body.classList.contains("tv"); }
function applyLook() {
  const ui = LS.get("ui", "auto"), tv = ui === "tv" || (ui === "auto" && detectTV());
  document.body.classList.toggle("tv", tv);
  // التلفزيون يعرض الصفحة بعرض ~960 بكسل فتطلع كل شي كبير: نخليه يرسم بعرض 1920 ويصغّرها على الشاشة
  const vp = document.querySelector('meta[name="viewport"]');
  if (vp) vp.setAttribute("content", tv ? "width=1920" : "width=device-width,initial-scale=1");
  document.body.dataset.theme = LS.get("theme", "pitch");
  document.body.dataset.bg = LS.get("bg", "lights");
  $$("#uiSeg button").forEach(b => b.classList.toggle("on", b.dataset.ui === ui));
  $$("#themeSw .sw").forEach(b => b.classList.toggle("on", b.dataset.v === document.body.dataset.theme));
  $$("#bgSw .sw").forEach(b => b.classList.toggle("on", b.dataset.v === document.body.dataset.bg));
  if (tv) renderTV();
}
function buildSwatches() {
  const ts = $("#themeSw"); ts.innerHTML = "";
  for (const [k, [name, bg, ac]] of Object.entries(THEMES)) {
    const b = document.createElement("button"); b.className = "sw"; b.dataset.v = k; b.textContent = name;
    b.style.background = `linear-gradient(135deg, ${bg} 55%, ${ac})`;
    b.onclick = () => { LS.set("theme", k); applyLook(); };
    ts.appendChild(b);
  }
  const bs = $("#bgSw"); bs.innerHTML = "";
  for (const [k, name] of Object.entries(BGS)) {
    const b = document.createElement("button"); b.className = "sw"; b.dataset.v = k; b.textContent = name;
    b.style.background = "var(--bg)"; b.setAttribute("data-bg", k); b.style.backgroundColor = "var(--panel2)";
    b.onclick = () => { LS.set("bg", k); applyLook(); };
    bs.appendChild(b);
  }
  $$("#uiSeg button").forEach(b => b.onclick = () => { LS.set("ui", b.dataset.ui); applyLook(); });
}

/* ================= القنوات ================= */
let channels = [], groups = [], curGroup = "__all";
// المكتبة: مباشر / أفلام / مسلسلات — "channels" تبقى القنوات المباشرة (المزامنة والبحث والاحتياطي يستخدمونها)
const LIB = { live: [], movie: [], series: [] };
let section = "live";
const SECTION_NAMES = { live: "📺 مباشر", movie: "🎬 أفلام", series: "🍿 مسلسلات" };
const items = () => LIB[section] || [];
function entryKind(c) { const p = c.url.split("?")[0]; return /\/movie\//i.test(p) ? "movie" : /\/series\//i.test(p) ? "series" : "live"; }
let favs = new Set(LS.get("favs", []));
let recents = LS.get("recents", []);
let cur = null, commCh = null, memFileText = null;

function parseM3U(text) {
  const out = []; let c = null;
  for (const raw of String(text || "").split(/\r?\n/)) {
    const s = raw.trim(); if (!s) continue;
    if (/^#EXTINF/i.test(s)) {
      let q = false, idx = -1;
      for (let i = 0; i < s.length; i++) { const ch = s[i]; if (ch === '"') q = !q; else if (ch === "," && !q) { idx = i; break; } }
      const attrs = idx >= 0 ? s.slice(0, idx) : s;
      const a = k => { const m = attrs.match(new RegExp(k + '="([^"]*)"', "i")); return m ? m[1] : ""; };
      const name = (idx >= 0 ? s.slice(idx + 1).trim() : "") || a("tvg-name") || "قناة";
      c = { name, logo: a("tvg-logo"), group: a("group-title") || "أخرى" };
    } else if (/^#EXTGRP:/i.test(s)) { if (c) c.group = s.slice(8).trim() || c.group; }
    else if (!s.startsWith("#")) {
      if (!/^https?:\/\//i.test(s)) { c = null; continue; }
      if (c) { c.url = s; out.push(c); c = null; }
      else out.push({ name: decodeURIComponent(s.split("?")[0].split("/").pop() || "قناة"), logo: "", group: "أخرى", url: s });
    }
  }
  return out;
}

async function fetchRetry(u, tries = 3) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 25000);
      const r = await fetch(RAW(u), { signal: ctl.signal }); clearTimeout(t);
      if (r.ok) return r;
      last = new Error("السيرفر رد بـ " + r.status);
      if (r.status < 500) break;
    } catch (e) { last = e.name === "AbortError" ? new Error("السيرفر ما رد") : e; }
    await sleep(700 * (i + 1));
  }
  throw last;
}
const getJSON = async u => { const t = await (await fetchRetry(u)).text(); try { return JSON.parse(t); } catch (e) { throw new Error("رد السيرفر مو صحيح — تأكد من الرابط"); } };
const getText = async u => (await fetchRetry(u)).text();
const normServer = s => { s = (s || "").trim().replace(/\/+$/, ""); if (s && !/^https?:\/\//i.test(s)) s = "http://" + s; return s; };

// يقبل السيرفر بأي شكل: رابط عادي، أو رابط get.php / player_api.php كامل فيه اليوزر والباس
function parseXtream(server, user, pass) {
  let u;
  try { u = new URL(normServer(server)); } catch (e) { throw new Error("رابط السيرفر مو صحيح"); }
  if (u.searchParams.get("username")) user = u.searchParams.get("username");
  if (u.searchParams.get("password")) pass = u.searchParams.get("password");
  const path = u.pathname.replace(/\/(get|player_api|xmltv|panel_api)\.php.*$/i, "").replace(/\/live\/.*$/i, "").replace(/\/+$/, "");
  return { server: u.origin + path, user: (user || "").trim(), pass: (pass || "").trim() };
}
let XT = null;   // بيانات Xtream (لجدول البرامج)
// الأفلام والمسلسلات تتحمل بالخلفية بعد القنوات عشان التطبيق يفتح بسرعة
async function loadXtreamVod(base, server, user, pass) {
  const u = encodeURIComponent(user), p = encodeURIComponent(pass);
  try {
    const [vc, vs] = await Promise.all([getJSON(base + "&action=get_vod_categories"), getJSON(base + "&action=get_vod_streams")]);
    const cm = {}; (Array.isArray(vc) ? vc : []).forEach(c => cm[c.category_id] = c.category_name);
    LIB.movie = (Array.isArray(vs) ? vs : []).filter(x => x && x.stream_id != null).map(x => ({
      name: String(x.name || "فيلم").trim(), logo: x.stream_icon || "", group: cm[x.category_id] || "أخرى", kind: "movie", vid: x.stream_id,
      meta: { rating: x.mpaa_rating || x.age || x.certification || "", adult: x.is_adult == 1, genre: x.genre || "" },
      url: `${server}/movie/${u}/${p}/${x.stream_id}.${x.container_extension || "mp4"}` }));
  } catch (e) { /* السيرفر ما يدعم الأفلام */ }
  try {
    const [sc, ss] = await Promise.all([getJSON(base + "&action=get_series_categories"), getJSON(base + "&action=get_series")]);
    const cm = {}; (Array.isArray(sc) ? sc : []).forEach(c => cm[c.category_id] = c.category_name);
    LIB.series = (Array.isArray(ss) ? ss : []).filter(x => x && x.series_id != null).map(x => ({
      name: String(x.name || "مسلسل").trim(), logo: x.cover || "", group: cm[x.category_id] || "أخرى", kind: "series",
      meta: { rating: x.mpaa_rating || x.age || x.certification || "", adult: x.is_adult == 1, genre: x.genre || "" },
      sid: x.series_id, url: `series:${x.series_id}` }));
  } catch (e) { /* السيرفر ما يدعم المسلسلات */ }
  XT.vod = { server, u, p };
  renderSections();
  if (section !== "live") refreshLists();
}
async function loadXtream(src) {
  const { server, user, pass } = parseXtream(src.server, src.user, src.pass);
  if (!user || !pass) throw new Error("اكتب اسم المستخدم وكلمة المرور");
  const q = `username=${encodeURIComponent(user)}&password=${encodeURIComponent(pass)}`;
  const base = `${server}/player_api.php?${q}`;
  XT = { base };
  let info = null, apiErr = null;
  try { info = await getJSON(base); } catch (e) { apiErr = e; }
  if (info && info.user_info) {
    if (+info.user_info.auth === 0) throw new Error("اسم المستخدم أو كلمة المرور غلط");
    if (info.user_info.status && !/active/i.test(info.user_info.status)) throw new Error("الاشتراك منتهي أو موقوف (" + info.user_info.status + ")");
    const [cats, streams] = await Promise.all([getJSON(base + "&action=get_live_categories"), getJSON(base + "&action=get_live_streams")]);
    const cm = {}; (Array.isArray(cats) ? cats : []).forEach(c => cm[c.category_id] = c.category_name);
    const list = (Array.isArray(streams) ? streams : []).filter(s => s && s.stream_id != null).map(s => ({
      name: String(s.name || "قناة").trim(), logo: s.stream_icon || "", group: cm[s.category_id] || "أخرى", sid: s.stream_id,
      url: `${server}/live/${encodeURIComponent(user)}/${encodeURIComponent(pass)}/${s.stream_id}.m3u8`
    }));
    if (list.length) { loadXtreamVod(base, server, user, pass); return list; }
  }
  // بعض السيرفرات تقفل الـ API: نجرب قائمة M3U من نفس الحساب
  try {
    const list = parseM3U(await getText(`${server}/get.php?${q}&type=m3u_plus&output=m3u8`));
    if (list.length) return list;
  } catch (e) { /* نكمل للرسالة تحت */ }
  if (apiErr && /404/.test(apiErr.message)) throw new Error("رابط السيرفر غلط (404) — اكتب الرابط بس، مثل http://example.com:8080");
  throw apiErr || new Error("ما قدرت أتصل بالسيرفر — تأكد من الرابط");
}

async function loadSource() {
  const src = LS.get("source", null);
  if (!src) { listNote("أضف اشتراكك من ⚙︎ الإعدادات"); openSettings(); return; }
  listNote("جاري تحميل القنوات…");
  try {
    if (src.type === "xtream") channels = await loadXtream(src);
    else if (src.type === "m3u") channels = parseM3U(await getText(src.url));
    else channels = parseM3U(memFileText || LS.get("fileText", ""));
  } catch (e) { listNote("ما قدرت أحمّل القائمة: " + e.message); toast("ما قدرت أحمّل القائمة"); return; }
  if (!channels.length) { listNote("القائمة فاضية"); return; }
  // قوائم M3U فيها أفلام ومسلسلات مع القنوات: نفرزها حسب الرابط
  const all = channels; LIB.live = []; if (src.type !== "xtream") { LIB.movie = []; LIB.series = []; }
  all.forEach(c => { c.kind = c.kind || entryKind(c); (LIB[c.kind] || LIB.live).push(c); });
  channels = LIB.live;
  renderSections(); refreshLists();
  const last = LS.get("last", null), c = last && channels.find(x => x.url === last);
  if (c && !cur) { cur = c; setNow(c.name); renderChannels(); centerMsg("<div><b>" + esc(c.name) + "</b><br>اختر القناة للتشغيل</div>"); }
}

// مسلسل من Xtream: نجيب الحلقات أول. غير كذا: نشغّل على طول
function openItem(c) { if (c.kind === "series" && c.sid != null) openSeries(c); else playMain(c); }
async function openSeries(s, startSeason, focusUrl) {
  $("#seriesTitle").textContent = s.name; $("#seasonChips").innerHTML = ""; $("#episodeList").innerHTML = '<div class="note">جاري تحميل الحلقات…</div>';
  $("#mSeries").hidden = false;
  let info;
  try { info = await getJSON(`${XT.base}&action=get_series_info&series_id=${s.sid}`); }
  catch (e) { $("#episodeList").innerHTML = '<div class="note">ما قدرت أجيب الحلقات</div>'; return; }
  const eps = (info && info.episodes) || {}, seasons = Object.keys(eps).sort((a, b) => a - b);
  if (!seasons.length) { $("#episodeList").innerHTML = '<div class="note">ما فيه حلقات</div>'; return; }
  const { server, u, p } = XT.vod;
  const makeEp = (sn, e, i) => {
    const num = +e.episode_num || (i + 1);
    return { name: `${s.name} — الموسم ${sn} الحلقة ${num}`, logo: (e.info && e.info.movie_image) || s.logo, group: s.group, kind: "episode",
      url: `${server}/series/${u}/${p}/${e.id}.${e.container_extension || "mp4"}`, ctx: { makeEp, eps, seasons, sn, i, series: s, info: info && info.info } };
  };
  const show = sn => {
    $$("#seasonChips .chip").forEach(b => b.classList.toggle("on", b.dataset.s === sn));
    const box = $("#episodeList"); box.innerHTML = "";
    const pos = LS.get("pos", {});
    (eps[sn] || []).forEach((e, i) => {
      const ep = makeEp(sn, e, i), num = +e.episode_num || (i + 1), url = ep.url;
      // عنوان الحلقة بدون اسم المسلسل وبدون S01E03 المكرر
      let title = String(e.title || "").replace(s.name, "").replace(/\(?\d{4}\)?/g, "").replace(/s\d+\s*e\d+/i, "").replace(/^[\s\-–—:|.]+|[\s\-–—:|.]+$/g, "");
      if (!title || /^(episode|ep|e)?\s*\d+$/i.test(title)) title = "";
      const dur = e.info && (e.info.duration || (e.info.duration_secs ? Math.round(e.info.duration_secs / 60) + " د" : ""));
      const t = document.createElement("button"); t.className = "ep";
      const img = ep.logo && /^https?:/i.test(ep.logo) ? `<img loading="lazy" referrerpolicy="no-referrer" src="${esc(ep.logo)}" onerror="this.remove()">` : "";
      const seen = pos[url] || 0, total = (e.info && e.info.duration_secs) || 0;
      t.innerHTML = `<div class="thumb">${img}<span class="num">${num}</span>${seen ? `<i class="bar" style="width:${total ? Math.min(100, seen / total * 100) : 40}%"></i>` : ""}</div>
        <div class="et"><b>الحلقة ${num}</b>${title ? `<span>${esc(title)}</span>` : ""}${dur ? `<small>${esc(String(dur))}</small>` : ""}</div>`;
      t.onclick = () => { closeModals(); playMain(ep); };
      box.appendChild(t);
    });
    setTimeout(() => { const f = $("#episodeList .ep"); if (f && isTV()) f.focus(); }, 30);
  };
  seasons.forEach(sn => { const b = document.createElement("button"); b.className = "chip"; b.dataset.s = sn; b.textContent = "الموسم " + sn; b.onclick = () => show(sn); $("#seasonChips").appendChild(b); });
  show(startSeason && eps[startSeason] ? String(startSeason) : seasons[0]);
  if (focusUrl) setTimeout(() => { const i = (eps[startSeason] || []).findIndex((e, k) => makeEp(startSeason, e, k).url === focusUrl); const b = $$("#episodeList .ep")[i]; if (b) b.focus(); }, 60);
}
// الأفلام والحلقات: نكمل من وين وقفت
const nearEnd = () => Math.min(90, vA.duration * 0.05);   // آخر الفيلم = خلص
const isVod = c => c && (c.kind === "movie" || c.kind === "episode" || (c.kind === "series" && c.sid == null));
setInterval(() => {
  if (!isVod(cur) || vA.paused || !isFinite(vA.duration) || vA.currentTime < 30) return;
  const m = LS.get("pos", {}); m[cur.url] = vA.currentTime > vA.duration - nearEnd() ? 0 : Math.floor(vA.currentTime);
  const keys = Object.keys(m); if (keys.length > 300) delete m[keys[0]];
  LS.set("pos", m);
}, 10000);
vA.addEventListener("loadedmetadata", () => {
  if (!isVod(cur) || !isFinite(vA.duration)) return;
  const t = LS.get("pos", {})[cur.url] || 0;
  if (t > 30 && t < vA.duration - nearEnd()) { vA.currentTime = t; toast("كمّلنا من وين وقفت"); }
});
setInterval(() => { const v = isVod(cur); $("#liveBadge").hidden = v; setAll("[data-live]", e => e.hidden = v); }, 1000);

/* ---------- تخطي المقدمة ----------
   نفس طريقة Plex/Jellyfin: موسيقى المقدمة نفسها في كل حلقة.
   1) أول حلقة تشوفها من بدايتها: نحفظ "بصمة" صوت أول 5 دقايق.
   2) الحلقة الثانية: نقارن صوتها بالبصمة؛ الجزء اللي يتطابق = المقدمة، فنحفظ بدايتها ونهايتها.
   3) من بعدها: أول ما تبدأ المقدمة (بعد ~4 ثواني منها) يطلع زر التخطي، أو يتخطاها لحاله إذا فعلت التلقائي. */
const INTRO = { key: null, codes: [], times: [], prev: null, lastT: -1, nextT: null, prof: null, match: null, skipAt: null, done: false, saveT: 0 };
const FPS = 16, F = FPS / 4;   // 16 بصمة بالثانية (نافذة 0.37ث متداخلة مثل طريقة Shazam/Philips)
function introKey(c) { return c && c.kind === "episode" && c.ctx && c.ctx.series ? "intro:" + c.ctx.series.name : null; }
function introReset() {
  INTRO.key = introKey(cur); INTRO.codes = []; INTRO.times = []; INTRO.prev = null; INTRO.lastT = -1; INTRO.nextT = null; INTRO.base = null; INTRO.q = [];
  INTRO.prof = INTRO.key ? LS.get(INTRO.key, null) : null; INTRO.match = null; INTRO.lastCheck = 0; INTRO.skipAt = null; INTRO.done = false;
  setAll("[data-skipbtn]", e => e.classList.remove("on"));
}
const bits = v => { let n = 0; while (v) { n += v & 1; v >>= 1; } return n; };
function ber(a, ai, b, bi, len) { let d = 0; for (let k = 0; k < len; k++) d += bits(a[ai + k] ^ b[bi + k]); return d / (7 * len); }
function bestAlign(live, ref, len) {   // نلقى أقرب مكان في المرجع لآخر "len" بصمة
  if (live.length < len || ref.length < len) return null;
  const li = live.length - len; let best = 1, at = -1;
  for (let r = 0; r + len <= ref.length; r++) { const v = ber(live, li, ref, r, len); if (v < best) { best = v; at = r; } }
  return { ber: best, at };
}
const decodeCodes = str => [...(str || "")].map(ch => ch.charCodeAt(0) - 48);
const encodeCodes = arr => arr.map(v => String.fromCharCode(48 + v)).join("");
// معالج الصوت يرسل طاقة 8 نطاقات لكل إطار صغير (~11ms) مع وقته بالضبط.
// نجمعها بنوافذ 0.37ث كل 1/16 ثانية على وقت الحلقة نفسه، فالبصمة ما تتأثر بمتى بدأ التشغيل
function introBands(q) {
  if (!ctx || !cur || !isVod(cur) || vA.paused || vA.seeking) { INTRO.prev = null; INTRO.q = []; INTRO.base = null; return; }
  if (introKey(cur) !== INTRO.key) introReset();
  if (!INTRO.key) return;
  const now = vA.currentTime - ctx.currentTime;   // وقت الحلقة = وقت الصوت + هذا الفرق
  INTRO.q = INTRO.q || [];
  for (let i = 0; i < q.length; i += 9) {
    const f = { m: q[i] + now, e: q.slice(i + 1, i + 9) }, L = INTRO.q[INTRO.q.length - 1];
    if (L && Math.abs(f.m - L.m) > 1) { INTRO.q = []; INTRO.base = null; INTRO.prev = null; }   // تقديم/تأخير
    INTRO.q.push(f);
  }
  const Q = INTRO.q, HW = 0.185, last = Q[Q.length - 1].m;
  if (INTRO.base == null) { INTRO.base = Math.ceil((Q[0].m + HW) * FPS) / FPS; INTRO.codes = []; INTRO.times = []; INTRO.match = null; INTRO.lastCheck = 0; INTRO.prev = null; }
  let t = null;
  while (true) {
    const g = INTRO.base + INTRO.codes.length / FPS + (INTRO.prev ? 0 : -1 / FPS);
    if (g + HW > last) break;
    const e = [0, 0, 0, 0, 0, 0, 0, 0];
    for (const f of Q) if (Math.abs(f.m - g) <= HW) for (let b = 0; b < 8; b++) e[b] += f.e[b];
    if (INTRO.prev) {
      let code = 0;
      for (let b = 0; b < 7; b++) if ((e[b] - e[b + 1]) - (INTRO.prev[b] - INTRO.prev[b + 1]) > 0) code |= 1 << b;
      INTRO.codes.push(code); INTRO.times.push(g); t = g;
    }
    INTRO.prev = e;
    while (Q.length && Q[0].m < g - HW) Q.shift();
  }
  if (t == null || t > 330) return;
  introLogic(t);
}
function introLogic(t) {
  const P = INTRO.prof;
  if (!P) {   // أول حلقة: نحفظ البصمة (لازم تكون من البداية)
    if (INTRO.times[0] > 8) return;
    if (Date.now() - INTRO.saveT > 5000 && INTRO.codes.length > 10 * F) { LS.set(INTRO.key, { ref: encodeCodes(INTRO.codes), t0: INTRO.times[0] }); INTRO.saveT = Date.now(); }
    return;
  }
  if (P.intro) {   // نعرف المقدمة: ندوّر عليها
    // نتأكد بـ 8 ثواني (32 بصمة) عشان المقاطع المتكررة داخل المقدمة ما تلخبط المكان
    const W = Math.min(32 * F, Math.floor(decodeCodes(P.intro).length / 2));
    if (INTRO.done || INTRO.codes.length < W || INTRO.codes.length % F) return;
    const ref = decodeCodes(P.intro), m = bestAlign(INTRO.codes, ref, W);
    if (m && m.ber < 0.28) {
      const left = (ref.length - (m.at + W)) / FPS;
      if (left > 3) {
        INTRO.skipAt = t + left; INTRO.done = true;
        INTRO.dbg = { at: m.at, ber: m.ber, t, n: INTRO.codes.length, rl: ref.length, base: INTRO.base, W };
        setAll("[data-skipbtn]", e => e.classList.add("on"));
        if (LS.get("autoSkip", false)) { vA.currentTime = INTRO.skipAt; toast("⏭ تخطينا المقدمة"); }
        else { toast("⏭ المقدمة بدأت — اضغط تخطي المقدمة"); if (isTV()) { showOv(); const b = $("#tvOv [data-skipbtn]"); if (b) b.focus(); } }
      }
    }
    return;
  }
  // الحلقة الثانية: نتعلم المقدمة من التطابق مع الحلقة الأولى
  const WL = 10 * F;
  if (INTRO.codes.length < WL || INTRO.codes.length - (INTRO.lastCheck || 0) < 2 * F) return;
  INTRO.lastCheck = INTRO.codes.length;
  const ref = decodeCodes(P.ref), m = bestAlign(INTRO.codes, ref, WL);
  if (!m) return;
  if (m.ber < 0.3) {
    if (!INTRO.match) INTRO.match = { liveStart: INTRO.codes.length - WL, refStart: m.at, len: WL };
    else if (Math.abs((m.at - INTRO.match.refStart) - (INTRO.codes.length - WL - INTRO.match.liveStart)) <= 3 * F) { INTRO.match.len = INTRO.codes.length - INTRO.match.liveStart; INTRO.match.bad = 0; }
    else INTRO.match = { liveStart: INTRO.codes.length - WL, refStart: m.at, len: WL };
  } else if (INTRO.match && INTRO.match.len >= 15 * FPS && !INTRO.match.bad) { INTRO.match.bad = 1;   // أول مرة يختلف: يمكن تقطيع، ننتظر الفحص الجاي
  } else if (INTRO.match && INTRO.match.len >= 15 * FPS) {   // خلص التطابق (15 ثانية أو أكثر) = هذي المقدمة
    // نحدد البداية والنهاية بدقة: نقارن بصمة ببصمة على نفس المحاذاة ونلقى أطول جزء متطابق
    const off = INTRO.match.refStart - INTRO.match.liveStart, L = INTRO.codes, err = [];
    for (let i = 0; i < L.length; i++) { const r = i + off; err.push(r >= 0 && r < ref.length ? bits(L[i] ^ ref[r]) / 7 : 1); }
    let best = [0, 0], runStart = -1;
    for (let i = 0; i <= err.length; i++) {
      let avg = 1; if (i < err.length) { let s2 = 0, n = 0; for (let k = Math.max(0, i - 6 * F); k <= Math.min(err.length - 1, i + 6 * F); k++) { s2 += err[k]; n++; } avg = s2 / n; }
      if (avg < 0.3) { if (runStart < 0) runStart = i; } else if (runStart >= 0) { if (i - runStart > best[1] - best[0]) best = [runStart, i]; runStart = -1; }
    }
    const a = best[0] + off, z = best[1] + off;
    if (z - a < 10 * FPS) { INTRO.match = null; return; }
    P.intro = encodeCodes(ref.slice(a, z)); P.introSec = (z - a) / FPS; LS.set(INTRO.key, P); INTRO.prof = P;
    toast("تعلمت مقدمة المسلسل — من الحلقة الجاية تقدر تتخطاها");
    INTRO.match = null; INTRO.done = true;
  } else INTRO.match = null;
}

vA.addEventListener("loadedmetadata", () => introReset());
function skipIntro() {
  if (!isVod(cur)) return;
  if (INTRO.skipAt && INTRO.skipAt > vA.currentTime) { vA.currentTime = INTRO.skipAt; toast("⏭ تخطينا المقدمة"); INTRO.skipAt = null; }
  else vodSeek(85);   // ما نعرف المقدمة بعد: نقفز 85 ثانية (طول أغلب المقدمات)
  setAll("[data-skipbtn]", e => e.classList.remove("on"));
}
function setAutoSkip(v) { LS.set("autoSkip", v); setAll("[data-autoskip]", e => e.textContent = v ? "شغال" : "مطفي"); }
setTimeout(() => setAutoSkip(LS.get("autoSkip", false)), 0);

/* ---------- تحذير المحتوى للكبار ---------- */
// نعتمد على بيانات السيرفر: التصنيف العمري (R / NC-17 / TV-MA / +18) أو علامة للكبار أو اسم القسم/العنوان
const ADULT_WORDS = /(^|[^\d])(\+\s?18|18\s?\+)(?!\d)|\b(adults? only|adult|xxx|porn\w*|erotic\w*|nsfw|hentai)\b|للكبار|إباحي|اباحي/i;
const ADULT_RATING = /^(rated\s*)?(r|nc-?17|tv-?ma|x|r-?18|18\+?|\+18)$/i;
const ADULT = { ok: new Set(), clean: new Set() };
function adultWhy(fields) {
  for (const [label, v] of fields) {
    if (v === true) return "السيرفر مصنّفه محتوى للكبار";
    const t = String(v || "").trim(); if (!t) continue;
    if (label === "rating" && ADULT_RATING.test(t)) return "تصنيفه العمري " + t.toUpperCase();
    if (label !== "rating" && ADULT_WORDS.test(t)) return label === "group" ? `من قسم "${t}"` : `مكتوب عليه "${t.match(ADULT_WORDS)[0].trim()}"`;
  }
  return "";
}
async function adultReason(c) {
  const series = c.ctx && c.ctx.series, info = (c.ctx && c.ctx.info) || {};
  const f = [], add = (m, name, group) => { if (!m) return; f.push(["flag", !!m.adult], ["rating", m.rating], ["genre", m.genre]); if (name) f.push(["name", name]); if (group) f.push(["group", group]); };
  add(c.meta, c.name, c.group);
  if (series) { add(series.meta, series.name, series.group); f.push(["rating", info.mpaa_rating || info.age || info.certification], ["genre", info.genre]); }
  let why = adultWhy(f);
  if (!why && c.kind === "movie" && c.vid != null && XT && XT.base) {   // معلومات الفيلم الكاملة (نستنى ثانيتين بالكثير)
    try {
      const d = await Promise.race([getJSON(`${XT.base}&action=get_vod_info&vod_id=${c.vid}`), new Promise(r => setTimeout(() => r(null), 2500))]);
      const i = (d && d.info) || {};
      why = adultWhy([["flag", i.is_adult == 1 || (d && d.movie_data && d.movie_data.is_adult == 1)], ["rating", i.mpaa_rating || i.age || i.certification || i.mpaa], ["genre", i.genre]]);
    } catch (e) {}
  }
  return why;
}
async function adultGate(c) {
  const key = c.ctx && c.ctx.series ? "s:" + c.ctx.series.name : c.url;
  if (ADULT.ok.has(key) || ADULT.clean.has(c.url)) return true;
  const why = await adultReason(c);
  if (!why) { ADULT.clean.add(c.url); return true; }
  const what = c.kind === "episode" ? "هذا المسلسل" : c.kind === "movie" ? "هذا الفيلم" : "هذا المحتوى";
  const ok = await ask("⚠️ تنبيه: محتوى للكبار", `${what} ممكن يكون فيه مشاهد مخلة بالآداب (${why}). متأكد تبي تشغله؟`, "شغّل", "رجوع", true);
  if (ok) ADULT.ok.add(key);
  return !!ok;
}

/* ---------- مستوى الصوت ---------- */
const VOL = { v: LS.get("vol", 1), muted: false };
function setVol(v) {
  VOL.v = Math.max(0, Math.min(2, Math.round(v * 10) / 10)); VOL.muted = false; LS.set("vol", VOL.v);
  if (G.master) G.master.gain.setTargetAtTime(VOL.v, ctx.currentTime, 0.03);
  setAll("[data-volname]", e => e.textContent = Math.round(VOL.v * 100) + "%");
toast("🔊 الصوت " + Math.round(VOL.v * 100) + "%");
}
function toggleMute() {
  VOL.muted = !VOL.muted;
  if (G.master) G.master.gain.setTargetAtTime(VOL.muted ? 0 : VOL.v, ctx.currentTime, 0.03);
  setAll("[data-volname]", e => e.textContent = VOL.muted ? "مكتوم" : Math.round(VOL.v * 100) + "%"); toast(VOL.muted ? "🔇 مكتوم" : "🔊 رجع الصوت");
}

/* ---------- مشغل الأفلام والمسلسلات (تقديم / تأخير / الحلقة التالية) ---------- */
function nextEpisode(c) {
  const x = c && c.ctx; if (!x) return null;
  const list = x.eps[x.sn] || [];
  if (x.i + 1 < list.length) return x.makeEp(x.sn, list[x.i + 1], x.i + 1);
  const k = x.seasons.indexOf(x.sn);
  if (k >= 0 && k + 1 < x.seasons.length) { const ns = x.seasons[k + 1], l2 = x.eps[ns] || []; if (l2.length) return x.makeEp(ns, l2[0], 0); }
  return null;
}
const fmtT = t => { if (!isFinite(t) || t < 0) t = 0; t = Math.floor(t); const h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, sec = t % 60;
  return (h ? h + ":" + String(m).padStart(2, "0") : m) + ":" + String(sec).padStart(2, "0"); };
function vodSeek(d) {
  if (!isVod(cur) || !isFinite(vA.duration)) return;
  vA.currentTime = Math.max(0, Math.min(vA.duration - 1, vA.currentTime + d));
  toast((d > 0 ? "⏩ " : "⏪ ") + Math.abs(d) + " ثانية — " + fmtT(vA.currentTime));
  vodTick();
}
function vodToggle() { if (vA.paused) vA.play().catch(() => {}); else vA.pause(); vodTick(); }
function vodTick() {
  if (!isVod(cur)) return;
  const d = vA.duration, f = isFinite(d) && d > 0 ? vA.currentTime / d * 100 : 0;
  setAll("[data-fill]", e => e.style.width = f + "%"); setAll("[data-knob]", e => e.style.left = f + "%");
  setAll("[data-tcur]", e => e.textContent = fmtT(vA.currentTime)); setAll("[data-tdur]", e => e.textContent = fmtT(d));
  setAll("[data-playbtn]", e => e.textContent = vA.paused ? "▶ تشغيل" : "⏸ إيقاف");
  const n = nextEpisode(cur); setAll("[data-nextep]", e => e.hidden = !n);
  vodTracks();
}
setInterval(vodTick, 500);
// مسارات الصوت والترجمة (لو البث فيه أكثر من مسار)
function audioList() { const h = engines.A; return h && window.Hls && h instanceof Hls ? (h.audioTracks || []).map((t, i) => ({ name: t.name || t.lang || "مسار " + (i + 1), i })) : []; }
function subList() {
  const h = engines.A;
  if (h && window.Hls && h instanceof Hls) return (h.subtitleTracks || []).map((t, i) => ({ name: t.name || t.lang || "ترجمة " + (i + 1), i }));
  return [...(vA.textTracks || [])].filter(t => /subtitles|captions/.test(t.kind)).map((t, i) => ({ name: t.label || t.language || "ترجمة " + (i + 1), i }));
}
function vodTracks() {
  const a = audioList(), sb = subList();
  setAll("[data-audiobtn]", e => e.hidden = a.length < 2); setAll("[data-subbtn]", e => e.hidden = !sb.length);
  const h = engines.A;
  if (a.length > 1 && h) setAll("[data-audioname]", e => e.textContent = (a[h.audioTrack] || a[0]).name);
  let curSub = -1;
  if (h && window.Hls && h instanceof Hls) curSub = h.subtitleTrack; else [...(vA.textTracks || [])].forEach((t, i) => { if (t.mode === "showing") curSub = i; });
  setAll("[data-subname]", e => e.textContent = curSub >= 0 && sb[curSub] ? sb[curSub].name : "الترجمة: مقفلة");
}
function cycleAudio() { const a = audioList(), h = engines.A; if (a.length < 2) return; h.audioTrack = (h.audioTrack + 1) % a.length; toast("الصوت: " + a[h.audioTrack].name); }
function cycleSubs() {
  const sb = subList(); if (!sb.length) return;
  const h = engines.A;
  if (h && window.Hls && h instanceof Hls) { h.subtitleTrack = h.subtitleTrack + 1 >= sb.length ? -1 : h.subtitleTrack + 1; h.subtitleDisplay = true;
    toast(h.subtitleTrack < 0 ? "الترجمة: مقفلة" : "الترجمة: " + sb[h.subtitleTrack].name); return; }
  const tt = [...vA.textTracks].filter(t => /subtitles|captions/.test(t.kind));
  let i = tt.findIndex(t => t.mode === "showing"); tt.forEach(t => t.mode = "disabled"); i = i + 1 >= tt.length ? -1 : i + 1;
  if (i >= 0) tt[i].mode = "showing"; toast(i < 0 ? "الترجمة: مقفلة" : "الترجمة: " + sb[i].name);
}
// نهاية الحلقة: الحلقة اللي بعدها تشتغل لحالها بعد 5 ثواني
vA.addEventListener("ended", () => {
  if (!isVod(cur)) return;
  const n = nextEpisode(cur);
  if (!n) { toast("خلصت 🎬"); return; }
  const from = cur; toast("الحلقة التالية بعد 5 ثواني…");
  setTimeout(() => { if (cur === from && vA.ended) playMain(n); }, 5000);
});
// الضغط على شريط الوقت (بالماوس)
$$("[data-seek]").forEach(b => b.addEventListener("click", e => {
  if (!isVod(cur) || !isFinite(vA.duration) || e.detail === 0) return;
  const r = b.getBoundingClientRect(); vA.currentTime = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * vA.duration; vodTick();
}));

function refreshLists() {
  const seen = new Set(); groups = [];
  items().forEach(c => { if (!seen.has(c.group)) { seen.add(c.group); groups.push(c.group); } });
  if (!["__all", "__fav", "__rec"].includes(curGroup) && !seen.has(curGroup)) curGroup = "__all";
  renderGroups(); renderChannels(); renderTV();
}
function setSection(sec) {
  if (!LIB[sec]) return;
  section = sec; curGroup = "__all"; $("#search").value = "";
  renderSections(); refreshLists();
  if (!items().length) listNote(sec === "live" ? "ما فيه قنوات" : "ما فيه " + (sec === "movie" ? "أفلام" : "مسلسلات") + " في اشتراكك (أو لسا تتحمل…)");
}
function renderSections() {
  setAll("[data-sections]", box => {
    box.innerHTML = "";
    for (const k of ["live", "movie", "series"]) {
      const b = document.createElement("button"); b.className = "sec" + (k === section ? " on" : "");
      b.textContent = SECTION_NAMES[k] + (LIB[k].length && k !== "live" ? ` (${LIB[k].length})` : "");
      b.onclick = () => setSection(k);
      box.appendChild(b);
    }
  });
}
function listNote(t) { $("#channels").innerHTML = '<div class="note">' + esc(t) + "</div>"; $("#tvGrid").innerHTML = '<div class="note">' + esc(t) + "</div>"; }
function groupList() { return [["__all", "الكل"], ["__fav", "★ المفضلة"], ["__rec", "🕘 الأخيرة"], ...groups.map(x => [x, x])]; }

function filtered(q, group) {
  q = (q || "").trim().toLowerCase();
  let list;
  if (group === "__rec") list = recents.map(u => items().find(c => c.url === u)).filter(Boolean);
  else list = items().filter(c => group === "__all" || (group === "__fav" ? favs.has(c.url) : c.group === group));
  return q ? list.filter(c => c.name.toLowerCase().includes(q)) : list;
}

function logoEl(c) {
  const li = document.createElement("div"); li.className = "logo-i";
  const letter = () => { li.textContent = (c.name.trim()[0] || "•").toUpperCase(); };
  if (c.logo && /^https?:/i.test(c.logo)) { const im = new Image(); im.loading = "lazy"; im.referrerPolicy = "no-referrer"; im.src = c.logo; im.onerror = letter; li.appendChild(im); }
  else letter();
  return li;
}
function chRow(c, onClick, withStar) {
  const d = document.createElement("button"); d.className = "ch" + (withStar && cur && cur.url === c.url ? " on" : "");
  const n = document.createElement("div"); n.className = "nm"; n.textContent = c.name; n.title = c.name;
  d.append(logoEl(c), n);
  if (withStar) {
    const s = document.createElement("span"); s.className = "star" + (favs.has(c.url) ? " on" : ""); s.textContent = "★"; s.title = "المفضلة";
    s.onclick = e => { e.stopPropagation(); toggleFav(c); s.classList.toggle("on", favs.has(c.url)); };
    d.appendChild(s);
  }
  d.onclick = () => onClick(c);
  return d;
}
function toggleFav(c) { favs.has(c.url) ? favs.delete(c.url) : favs.add(c.url); LS.set("favs", [...favs]); toast(favs.has(c.url) ? "★ انضافت للمفضلة" : "انشالت من المفضلة"); }

function renderGroups() {
  const g = $("#groups"); g.innerHTML = "";
  for (const [k, label] of groupList()) {
    const b = document.createElement("button"); b.className = "chip" + (k === curGroup ? " on" : ""); b.textContent = label;
    b.onclick = () => { curGroup = k; renderGroups(); renderChannels(); };
    g.appendChild(b);
  }
}
let visible = [];
function renderChannels() {
  visible = filtered($("#search").value, curGroup);
  const box = $("#channels"); box.innerHTML = "";
  if (!channels.length) return;
  if (!visible.length) { box.innerHTML = '<div class="note">' + (curGroup === "__fav" ? "ما أضفت قنوات للمفضلة" : "ما فيه نتائج") + "</div>"; return; }
  const f = document.createDocumentFragment();
  visible.slice(0, 500).forEach(c => f.appendChild(chRow(c, openItem, true)));
  box.appendChild(f);
  if (visible.length > 500) box.insertAdjacentHTML("beforeend", '<div class="note">يعرض أول 500 — استخدم البحث</div>');
}
$("#search").oninput = renderChannels;

/* ---------- شبكة التلفزيون ---------- */
let tvGroupTimer;
function renderTV() {
  if (!isTV()) return;
  const gl = $("#tvGroups"); gl.innerHTML = "";
  if (!channels.length) return;
  for (const [k, label] of groupList()) {
    const b = document.createElement("button"); b.textContent = label; b.dataset.g = k; if (k === curGroup) b.classList.add("cur");
    b.onfocus = () => { clearTimeout(tvGroupTimer); tvGroupTimer = setTimeout(() => { if (curGroup !== k) { curGroup = k; markTVGroup(); renderTVGrid(); renderGroups(); renderChannels(); } }, 220); };
    b.onclick = () => { curGroup = k; markTVGroup(); renderTVGrid(); const f = $("#tvGrid .tcard"); if (f) f.focus(); };
    gl.appendChild(b);
  }
  renderTVGrid();
}
function markTVGroup() { $$("#tvGroups button").forEach(b => b.classList.toggle("cur", b.dataset.g === curGroup)); }
function renderTVGrid() {
  visible = filtered("", curGroup);
  const g = $("#tvGrid"); g.innerHTML = "";
  if (!visible.length) { g.innerHTML = '<div class="note">' + (curGroup === "__fav" ? "اضغط ★ مفضلة وقت المشاهدة عشان تضيف قنوات هنا" : "ما فيه قنوات") + "</div>"; return; }
  const f = document.createDocumentFragment();
  visible.slice(0, 240).forEach(c => {
    const b = document.createElement("button"); b.className = "tcard";
    const n = document.createElement("div"); n.className = "nm"; n.textContent = (favs.has(c.url) ? "★ " : "") + c.name;
    b.append(logoEl(c), n); b.onclick = () => openItem(c);
    f.appendChild(b);
  });
  g.appendChild(f);
}
setInterval(() => { $("#clock").textContent = new Date().toLocaleTimeString("ar-SA", { hour: "2-digit", minute: "2-digit" }); }, 1000);

/* ================= التشغيل ================= */
const engines = { A: null, B: null };
// نوقف التشغيل كله: المراقبة، إعادة المحاولة، وأي سؤال مفتوح عن القناة
function stopMain() {
  WD.active = false; clearTimeout(WD.retryT); if (WD.asking) cancelAsk(); WD.asking = false; WD.stuck = 0; stopEngine("A", vA);
  $("#toast").classList.remove("show"); centerMsg("");
  document.body.classList.remove("vod"); setAll("[data-skipbtn]", e => e.classList.remove("on")); INTRO.skipAt = null;
  if (typeof setSepModes === "function") setSepModes();
}
function stopEngine(k, el) {
  const e = engines[k]; engines[k] = null;
  if (e) { try { e.destroy(); } catch (_) {} }
  el.onerror = null; el.pause(); el.removeAttribute("src"); try { el.load(); } catch (_) {}
}
function kindOf(url) {
  const path = url.split("?")[0].toLowerCase(), last = path.split("/").pop();
  if (/\.m3u8?$/.test(path)) return "hls";
  if (/\.ts$/.test(path) || !last.includes(".")) return "ts";
  return "file";
}
function playOn(k, el, url, opts = {}) {
  stopEngine(k, el);
  const token = (playOn.seq = (playOn.seq || 0) + 1); el.dataset.token = token;
  const alive = () => el.dataset.token == token;
  const kind = kindOf(url), pu = PX(url);
  let failed = false;
  const fail = (why) => {
    if (failed || !alive()) return; failed = true;
    if (!opts.retried && !(k === "A" && WD.everPlayed) && /\/live\/[^/]+\/[^/]+\/\d+\.m3u8$/i.test(url.split("?")[0]))
      return playOn(k, el, url.replace(/\.m3u8(\?.*)?$/i, ".ts"), { ...opts, retried: true });
    if (opts.onFail) opts.onFail(why);
  };
  const native = () => { el.src = pu; el.onerror = () => fail("native"); el.play().catch(() => {}); };
  if (opts.native) return native();
  const useMpegts = (src, onErr) => {
    const m = mpegts.createPlayer({ type: "mpegts", isLive: true, url: new URL(src, location.href).href },
      { enableWorker: true, lazyLoad: false, liveBufferLatencyChasing: false, enableStashBuffer: true, stashInitialSize: 1024 * 1024,
        autoCleanupSourceBuffer: true, autoCleanupMaxBackwardDuration: 600, autoCleanupMinBackwardDuration: 480 });
    m.attachMediaElement(el); m.load();
    m.on(mpegts.Events.ERROR, () => { if (alive()) onErr(); });
    const pr = m.play(); if (pr && pr.catch) pr.catch(() => {});
    engines[k] = m;
  };
  const hasMpegts = window.mpegts && mpegts.isSupported();

  // HLS: السيرفر المحلي يحوله لبث TS واحد ثابت (أقوى ضد التعليق)،
  // ولو ما نفع (بث مشفر/fMP4/مسارات صوت) نرجع لـ hls.js ثم المشغل المدمج
  if (kind === "hls" && hasMpegts && !opts.direct) {
    let started = false;
    el.addEventListener("playing", () => { started = true; }, { once: true });
    return useMpegts("/ts?u=" + encodeURIComponent(url), () => {
      if (!started) playOn(k, el, url, { ...opts, direct: true }); else fail("restream");
    });
  }
  if (kind === "hls" && window.Hls && Hls.isSupported()) {
    const h = new Hls({
      enableWorker: true, liveDurationInfinity: true, startFragPrefetch: true, lowLatencyMode: false,
      maxBufferLength: 45, maxMaxBufferLength: 120, backBufferLength: 600, maxBufferHole: 1,
      liveSyncDurationCount: 4, maxLiveSyncPlaybackRate: 1,
      manifestLoadingMaxRetry: 8, levelLoadingMaxRetry: 8, fragLoadingMaxRetry: 10,
      manifestLoadingRetryDelay: 500, levelLoadingRetryDelay: 500, fragLoadingRetryDelay: 500,
      nudgeMaxRetry: 10, highBufferWatchdogPeriod: 2, abrEwmaDefaultEstimate: 4e6
    });
    let netErrs = 0, mediaErrs = 0;
    h.on(Hls.Events.MANIFEST_PARSED, () => { if (opts.lowest) { h.autoLevelCapping = 0; h.nextLevel = 0; } el.play().catch(() => {}); });
    h.on(Hls.Events.FRAG_LOADED, () => { netErrs = 0; });
    if (k === "A") h.on(Hls.Events.AUDIO_TRACKS_UPDATED, () => showTracks(h));
    h.on(Hls.Events.ERROR, (_, d) => {
      if (!d.fatal || !alive()) return;
      if (d.type === Hls.ErrorTypes.MEDIA_ERROR) { if (++mediaErrs === 2) h.swapAudioCodec(); if (mediaErrs <= 3) h.recoverMediaError(); else fail("media"); }
      else if (d.type === Hls.ErrorTypes.NETWORK_ERROR && el.currentTime > 0 && ++netErrs <= 5) setTimeout(() => alive() && h.startLoad(), 800 * netErrs);
      else fail("net");
    });
    h.loadSource(pu); h.attachMedia(el); engines[k] = h;
  } else if (kind === "ts" && hasMpegts) {
    useMpegts(pu, () => fail("ts"));
  } else native();
}

function centerMsg(html) { const e = $("#centerMsg"); e.innerHTML = html || ""; e.style.display = html ? "grid" : "none"; }
function setNow(name) { setAll("[data-now]", e => e.textContent = name); document.title = name + " · Hadi TV"; }

function playMain(c, keepRecovery) {
  if (isVod(c) && !keepRecovery && !c._gated) {   // تحذير المحتوى للكبار قبل التشغيل
    adultGate(c).then(ok => { if (ok) { c._gated = true; playMain(c); } });
    return;
  }
  initAudio();
  if (!keepRecovery) { WD.tries = 0; WD.tried = new Set(); WD.declined = new Set(); WD.backupFrom = null; cancelAsk(); WD.everPlayed = false; clearHighlights(); BR.reset(); $("#trackBox").hidden = true; }
  clearTimeout(WD.retryT); WD.gaveUp = false; WD.active = true;
  WD.started = false; WD.startAt = Date.now(); WD.stuck = 0; WD.good = 0; WD.last = 0; WD.tried.add(c.url);
  cur = c; LS.set("last", c.url);
  document.body.classList.toggle("vod", isVod(c)); applyMix();
  recents = [c.url, ...recents.filter(u => u !== c.url)].slice(0, 20); LS.set("recents", recents);
  setNow(c.name);
  centerMsg('<div class="spin"></div>');
  if (isTV() && !document.body.classList.contains("watching")) { document.body.classList.add("watching"); showOv(); }
  if (!keepRecovery) WD.engine = (LS.get("eng", {})[c.url] || 0);
  WD.picChecked = false;
  playOn("A", vA, c.url, { ...engineOpts(WD.engine), onFail: () => { if (cur === c) recoverMain("fail"); } });
  renderChannels(); resetSync();
}
// طرق التشغيل بالترتيب: 0 بث موحد من السيرفر (mpegts) ← 1 hls.js ← 2 مشغل الجهاز المدمج
const ENGINE_NAMES = ["البث الموحد", "HLS", "مشغل الجهاز"];
function engineOpts(level) { return level >= 2 ? { native: true } : level === 1 ? { direct: true } : {}; }
function engineName() {
  const e = engines.A;
  if (!e) return ENGINE_NAMES[2];
  return e.unload ? "mpegts" : "hls.js";
}
// الصوت شغال بس ما فيه صورة (مثلًا ترميز H.265): نجرب الطريقة اللي بعدها ونحفظها للقناة
function tryNextEngine(why) {
  if (!cur || !WD.active) return false;
  if (why === "nopic" && WD.backupFrom && WD.backupFrom !== cur) {      // الاحتياطي بدون صورة → نرجع للأصلي
    const back = WD.backupFrom; WD.backupFrom = null; toast("الرابط الاحتياطي بدون صورة — رجعنا للأصلي");
    WD.tried.add(cur.url); playMain(back, true); return true;
  }
  if (WD.engine >= 2) return false;
  WD.engine++;
  const m = LS.get("eng", {}); m[cur.url] = WD.engine; LS.set("eng", m);
  toast(why === "nopic" ? "ما فيه صورة — نجرب طريقة تشغيل ثانية…" : "نجرب طريقة تشغيل ثانية…");
  playMain(cur, true);
  return true;
}
// لما القناة تعلق أو تفشل: رابط احتياطي، وإلا نعيد المحاولة بدون ما نوقف
function recoverMain(why) {
  if (!cur || !WD.active) return;
  WD.tries++;
  // إذا القناة كانت شغالة وعلّقت: أول مرة نعيد الاتصال بنفس الرابط، وبعدها نعرض الاحتياطي عليك
  const bk = (why === "stall" && WD.tries < 2) ? null : backupFor(cur);
  if (bk && !WD.asking) offerBackup(bk);
  if (!WD.everPlayed && WD.tries >= 2 && WD.engine < 2 && !bk && !WD.asking) { WD.tries = 0; tryNextEngine("fail"); return; }
  if (!WD.everPlayed && WD.tries >= 3 && !WD.asking) {
    WD.gaveUp = true;
    centerMsg("<div><b>القناة ما اشتغلت</b><br>جرّب قناة ثانية أو تأكد من الاشتراك</div>");
    return;
  }
  const target = cur, delay = Math.min(10000, 1500 * WD.tries);
  centerMsg('<div><div class="spin" style="margin:auto"></div><br>نعيد الاتصال…</div>');
  clearTimeout(WD.retryT);
  WD.retryT = setTimeout(() => { if (cur === target && WD.active) { WD.tried = new Set(); playMain(target, true); } }, delay);
}
// نسألك قبل ما ننقلك للاحتياطي، وبنفس الوقت نكمل نحاول بالرابط الحالي
function offerBackup(bk) {
  if (!WD.active) return;
  WD.asking = true; const from = cur;
  ask("القناة علّقت", `أنقلك للرابط الاحتياطي «${bk.name}»؟`, "انتقل", "لا، خلني هنا").then(ok => {
    WD.asking = false;
    if (ok === null || cur !== from || !WD.active) return;
    if (ok) { WD.backupFrom = WD.backupFrom || from; WD.tried.add(from.url); playMain(bk, true); }
    else { WD.declined.add(bk.url); toast("تمام — نكمل نحاول بنفس الرابط"); }
  });
}
vA.addEventListener("playing", () => { centerMsg(""); if (!(Date.now() < SY.quiet)) resetSync(); });
vA.addEventListener("waiting", () => { if (!SY.busy && vA.currentTime < 1) centerMsg('<div class="spin"></div>'); });
vB.addEventListener("playing", () => { if (!(Date.now() < SY.quiet)) resetSync(); });

/* ================= الصوت ================= */
let ctx = null; const G = {};
function initAudio() {
  if (ctx) { if (ctx.state === "suspended") ctx.resume(); return; }
  try { ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { ctx = null; return; }
  const gain = (v = 1) => { const n = ctx.createGain(); n.gain.value = v; return n; };
  function branch(el, delay) {
    const src = ctx.createMediaElementSource(el);
    const up = gain(1); up.channelCount = 2; up.channelCountMode = "explicit"; up.channelInterpretation = "speakers";
    if (delay) { src.connect(delay); delay.connect(up); } else src.connect(up);
    const sp = ctx.createChannelSplitter(2); up.connect(sp);
    const mid = gain(1), side = gain(1), lm = gain(0.5), rm = gain(0.5), ls = gain(0.5), rs = gain(-0.5);
    sp.connect(lm, 0); sp.connect(rm, 1); sp.connect(ls, 0); sp.connect(rs, 1);
    lm.connect(mid); rm.connect(mid); ls.connect(side); rs.connect(side);
    return { mid, side, up };
  }
  G.delayB = ctx.createDelay(120);            // تأخير صوت المعلق (بدل ما نوقف الفيديو)
  const A = branch(vA), B = branch(vB, G.delayB);
  G.midA = gain(1); G.sideA = gain(1); G.midB = gain(0);
  A.mid.connect(G.midA); A.side.connect(G.sideA); B.mid.connect(G.midB);
  const L = gain(1), R = gain(1), inv = gain(-1);
  for (const n of [L, R]) { n.channelCount = 1; n.channelCountMode = "explicit"; }
  G.midA.connect(L); G.midA.connect(R); G.midB.connect(L); G.midB.connect(R);
  G.sideA.connect(L); G.sideA.connect(inv); inv.connect(R);
  const mer = ctx.createChannelMerger(2); L.connect(mer, 0, 0); R.connect(mer, 0, 1);
  G.msOut = gain(1); mer.connect(G.msOut);
  G.mixBus = gain(1); G.msOut.connect(G.mixBus);

  G.bass = ctx.createBiquadFilter(); G.bass.type = "lowshelf"; G.bass.frequency.value = 110;
  G.treb = ctx.createBiquadFilter(); G.treb.type = "highshelf"; G.treb.frequency.value = 6500;
  G.comp = ctx.createDynamicsCompressor();
  G.makeup = gain(1); G.dry = gain(1); G.wet = gain(0);
  G.verb = ctx.createConvolver(); G.verb.buffer = makeImpulse(1.6);
  G.breakG = gain(1);
  const lim = ctx.createDynamicsCompressor();
  lim.threshold.value = -4; lim.knee.value = 2; lim.ratio.value = 20; lim.attack.value = 0.003; lim.release.value = 0.2;
  G.mixBus.connect(G.bass); G.bass.connect(G.treb); G.treb.connect(G.comp); G.comp.connect(G.makeup);
  G.makeup.connect(G.dry); G.makeup.connect(G.verb); G.verb.connect(G.wet);
  G.master = gain(VOL.v); G.dry.connect(G.breakG); G.wet.connect(G.breakG); G.breakG.connect(G.master); G.master.connect(lim); lim.connect(ctx.destination);

  const am = ctx.createChannelMerger(4);
  A.side.connect(am, 0, 0); B.side.connect(am, 0, 1); A.mid.connect(am, 0, 2); B.mid.connect(am, 0, 3);
  const proc = ctx.createScriptProcessor(4096, 4, 1);
  am.connect(proc); const z = gain(0); proc.connect(z); z.connect(ctx.destination);
  SY.dec = Math.max(1, Math.round(ctx.sampleRate / 4000)); SY.rate = ctx.sampleRate / SY.dec;
  SY.len = Math.round(SY.rate * 60); SY.ring = [0, 1, 2, 3].map(() => new Float32Array(SY.len));
  proc.onaudioprocess = onAudio;
  initSep(A.up, B.up).catch(() => {});      // الفصل الأقوى (لو الجهاز يدعمه)
  setMode(mode);
}
function makeImpulse(sec) {
  const n = Math.round(ctx.sampleRate * sec), b = ctx.createBuffer(2, n, ctx.sampleRate);
  for (let c = 0; c < 2; c++) { const d = b.getChannelData(c);
    for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, 3.2) * (i < ctx.sampleRate * 0.012 ? 0 : 1); }
  return b;
}
const MODES = {
  stereo:   { name: "ستيريو", width: 1.0,  bass: 0,  treb: 0, wet: 0,    comp: [0, 1],   makeup: 1 },
  surround: { name: "محيطي",  width: 1.7,  bass: 3,  treb: 2, wet: 0.14, comp: [-12, 2], makeup: 1.15 },
  cinema:   { name: "سينمائي", width: 1.45, bass: 7,  treb: 3, wet: 0.2,  comp: [-16, 3], makeup: 1.3 },
  night:    { name: "ليلي",   width: 1.0,  bass: -3, treb: 1, wet: 0,    comp: [-34, 8], makeup: 2.4 }
};
let mode = MODES[LS.get("mode", "stereo")] ? LS.get("mode", "stereo") : "stereo";
function setMode(mo) {
  if (!MODES[mo]) mo = "stereo";
  mode = mo; LS.set("mode", mo);
  $$("#modes button").forEach(b => b.classList.toggle("on", b.dataset.m === mo));
  setAll("[data-modename]", e => e.textContent = MODES[mo].name);
  if (ctx) {
    const p = MODES[mo], t = ctx.currentTime, k = 0.1;
    G.bass.gain.setTargetAtTime(p.bass, t, k); G.treb.gain.setTargetAtTime(p.treb, t, k);
    G.wet.gain.setTargetAtTime(p.wet, t, k); G.makeup.gain.setTargetAtTime(p.makeup, t, k);
    G.comp.threshold.value = p.comp[0]; G.comp.ratio.value = p.comp[1]; G.comp.attack.value = 0.01; G.comp.release.value = 0.25;
  }
  applyMix();
}
$$("#modes button").forEach(b => b.onclick = () => { setMode(b.dataset.m); toast("الصوت: " + MODES[b.dataset.m].name); });

/* ---------- فصل المعلق عن الجمهور (أقوى من Mid/Side) ----------
   صوت المعلق "مباشر": نفس الصوت في السماعتين (حتى لو مايل لجهة أو متأخر شوي).
   صوت الجمهور "محيطي": مختلف بين السماعتين.
   نقيس التشابه (coherence) لكل تردد كل 10ms، ونفصل المباشر عن المحيطي. */
const SEP_CODE = `
class HadiSep extends AudioWorkletProcessor {
  static get parameterDescriptors() { return [{ name: "hard", defaultValue: 0, minValue: -1, maxValue: 1 }]; }
  constructor(o) {
    super();
    const N = this.N = 1024, H = this.H = 512, K = N / 2 + 1;
    this.win = new Float32Array(N);
    for (let i = 0; i < N; i++) this.win[i] = Math.sqrt(0.5 - 0.5 * Math.cos(2 * Math.PI * i / N));
    this.inL = new Float32Array(N); this.inR = new Float32Array(N); this.n = 0;
    this.ola = [0, 1, 2, 3].map(() => new Float32Array(N));
    this.q = [0, 1, 2, 3].map(() => new Float32Array(H)); this.qp = 0;
    this.re = new Float32Array(N); this.im = new Float32Array(N);
    this.ar = new Float32Array(N); this.ai = new Float32Array(N); this.dr = new Float32Array(N); this.di = new Float32Array(N);
    this.pll = new Float32Array(K); this.prr = new Float32Array(K); this.plr = new Float32Array(K); this.pli = new Float32Array(K);
    this.dsm = new Float32Array(K); this.gsm = new Float32Array(K).fill(1);
    this.binHz = sampleRate / N;
    // بصمة تخطي المقدمة: طاقة 8 نطاقات كل ربع ثانية
    const edges = [100, 180, 300, 450, 650, 900, 1250, 1700, 1950];
    this.bandOf = new Int8Array(K).fill(-1);
    for (let k = 0; k < K; k++) { const hz = k * this.binHz; for (let b = 0; b < 8; b++) if (hz >= edges[b] && hz < edges[b + 1]) this.bandOf[k] = b; }
    this.fpAcc = new Float64Array(8); this.fpN = 0; this.fpOn = !!(o && o.processorOptions && o.processorOptions.fp);
    // mode: sep = فصل كامل · pass = يمرر الصوت مثل ما هو (أفلام/مسلسلات) · off = ما يشتغل أبد (توفير للجهاز)
    this.mode = "sep"; this.fp = false;
    this.port.onmessage = e => { if (e.data.mode) this.mode = e.data.mode; if ("fp" in e.data) this.fp = e.data.fp; };
  }
  fft(re, im, inv) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) { let b = n >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b;
      if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let len = 2; len <= n; len <<= 1) {
      const a = 2 * Math.PI / len * (inv ? 1 : -1), wr = Math.cos(a), wi = Math.sin(a), h = len >> 1;
      for (let i = 0; i < n; i += len) { let cr = 1, ci = 0;
        for (let j = 0; j < h; j++) { const p = i + j, q = p + h, xr = re[q] * cr - im[q] * ci, xi = re[q] * ci + im[q] * cr;
          re[q] = re[p] - xr; im[q] = im[p] - xi; re[p] += xr; im[p] += xi; const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t; } }
    }
  }
  frame(hard) {
    const N = this.N, K = N / 2 + 1, w = this.win, re = this.re, im = this.im;
    for (let i = 0; i < N; i++) { re[i] = this.inL[i] * w[i]; im[i] = this.inR[i] * w[i]; }
    this.fft(re, im, false);
    // hard > 0: نشيل المعلق بقوة — hard < 0: نشيل الجمهور بقوة
    const a = 0.92, lo = hard >= 0 ? 0.62 - 0.17 * hard : 0.62 - 0.16 * hard, hi = hard >= 0 ? 0.93 - 0.13 * hard : 0.93 - 0.05 * hard;
    let side = 0, tot = 0;
    const ar = this.ar, ai = this.ai, dr = this.dr, di = this.di;
    for (let k = 0; k < K; k++) {
      const m2 = (N - k) % N, zr = re[k], zi = im[k], yr = re[m2], yi = im[m2];
      const lr = (zr + yr) / 2, li = (zi - yi) / 2, rr = (zi + yi) / 2, ri = (yr - zr) / 2;
      const el = lr * lr + li * li, er = rr * rr + ri * ri;
      side += (lr - rr) * (lr - rr) + (li - ri) * (li - ri); tot += el + er;
      const bo = this.bandOf[k]; if (bo >= 0) this.fpAcc[bo] += (lr + rr) * (lr + rr) + (li + ri) * (li + ri);
      this.pll[k] = a * this.pll[k] + (1 - a) * el;
      this.prr[k] = a * this.prr[k] + (1 - a) * er;
      this.plr[k] = a * this.plr[k] + (1 - a) * (lr * rr + li * ri);
      this.pli[k] = a * this.pli[k] + (1 - a) * (li * rr - lr * ri);
      const coh = Math.sqrt(this.plr[k] * this.plr[k] + this.pli[k] * this.pli[k]) / Math.sqrt(this.pll[k] * this.prr[k] + 1e-20);
      let m = Math.min(1, Math.max(0, (coh - lo) / (hi - lo))); m = m * m * (3 - 2 * m);
      if (k === 0) m = 0;
      let g = 1 - m;
      // وضع "المعلق صفر": صدى الاستوديو وبقايا صوت المعلق تجي بعد كلامه مباشرة وبنفس الترددات،
      // فنتوقعها من صوت المعلق اللي قبلها (ذاكرة ~200ms) ونطرحها من صوت الجمهور
      if (hard > 0.5) {
        const ed = m * m * (el + er), ea = g * g * (el + er) + 1e-12;
        this.dsm[k] = Math.max(ed, this.dsm[k] * 0.95);
        const hz = k * this.binHz;
        if (hz > 30 && hz < 6000) {
          const beta = (hard - 0.5) * 2 * 0.6;
          let sg = Math.max(0.03, 1 - beta * this.dsm[k] / ea);
          sg = this.gsm[k] = sg < this.gsm[k] ? sg : 0.7 * this.gsm[k] + 0.3 * sg;   // ينزل بسرعة ويرجع بهدوء
          g *= sg;
        }
      } else { this.dsm[k] = 0; this.gsm[k] = 1; }
      // محيطي (الجمهور) و مباشر (المعلق) — نحطهم بصيغة L + iR عشان iFFT واحد يطلع القناتين
      const alr = lr * g, ali = li * g, arr = rr * g, ari = ri * g;
      const dlr = lr * m, dli = li * m, drr = rr * m, dri = ri * m;
      ar[k] = alr - ari; ai[k] = ali + arr; dr[k] = dlr - dri; di[k] = dli + drr;
      if (k > 0 && k < N / 2) { ar[N - k] = alr + ari; ai[N - k] = -ali + arr; dr[N - k] = dlr + dri; di[N - k] = -dli + drr; }
    }
    // بث مونو: ما فيه شي نفصله، نخلي الكل "جمهور" عشان ما ينكتم الصوت
    this.mono = side < tot * 1e-5;
    if (this.fpOn && this.fp) {
      this.fpQ = this.fpQ || [];
      this.fpQ.push(currentTime, ...this.fpAcc);
      if (this.fpQ.length >= 9 * 8) { this.port.postMessage(this.fpQ); this.fpQ = []; }
    }
    this.fpAcc.fill(0);
    this.fft(ar, ai, true); this.fft(dr, di, true);
    const o = this.ola;
    for (let i = 0; i < N; i++) {
      const s = w[i] / N;
      if (this.mono) { o[0][i] += this.inL[i] * w[i] * w[i]; o[1][i] += this.inR[i] * w[i] * w[i]; }
      else { o[0][i] += ar[i] * s; o[1][i] += ai[i] * s; o[2][i] += dr[i] * s; o[3][i] += di[i] * s; }
    }
    const H = this.H;
    for (let c = 0; c < 4; c++) { this.q[c].set(o[c].subarray(0, H)); o[c].copyWithin(0, H); o[c].fill(0, N - H); }
    this.qp = 0;
    this.inL.copyWithin(0, H); this.inR.copyWithin(0, H);
  }
  process(inputs, outputs, params) {
    const inp = inputs[0], L = inp[0], R = inp[1] || inp[0];
    const oa = outputs[0], od = outputs[1], n = (oa[0] || []).length || 128;
    if (this.mode !== "sep") {
      if (this.mode === "pass") { oa[0].set(L || oa[0].fill(0)); oa[1].set(R || oa[1].fill(0)); }
      if (this.mode === "pass" && this.fp) for (let i = 0; i < n; i++) {   // بس بصمة المقدمة
        const off = this.N - this.H + this.n;
        this.inL[off] = L ? L[i] : 0; this.inR[off] = R ? R[i] : 0;
        if (++this.n === this.H) { this.n = 0; this.frame(0); }
      }
      return true;
    }
    for (let i = 0; i < n; i++) {
      oa[0][i] = this.q[0][this.qp]; oa[1][i] = this.q[1][this.qp];
      od[0][i] = this.q[2][this.qp]; od[1][i] = this.q[3][this.qp]; this.qp++;
      const off = this.N - this.H + this.n;
      this.inL[off] = L ? L[i] : 0; this.inR[off] = R ? R[i] : 0;
      if (++this.n === this.H) { this.n = 0; this.frame(params.hard[0]); }
    }
    return true;
  }
}
registerProcessor("hadi-sep", HadiSep);`;
async function initSep(upA, upB) {
  if (!ctx.audioWorklet || !window.AudioWorkletNode) return;
  const url = URL.createObjectURL(new Blob([SEP_CODE], { type: "application/javascript" }));
  await ctx.audioWorklet.addModule(url);
  const mk = (up, fp) => { const n = new AudioWorkletNode(ctx, "hadi-sep", { numberOfInputs: 1, numberOfOutputs: 2, outputChannelCount: [2, 2], processorOptions: { fp } }); up.connect(n); return n; };
  G.sepA = mk(upA, true); G.sepB = mk(upB, false);
  G.sepA.port.onmessage = ev => introBands(ev.data);
  const g = v => { const n = ctx.createGain(); n.gain.value = v; return n; };
  G.ambA = g(1); G.dirA = g(1); G.dirB = g(0);
  // نسخة مونو من صوت المعلق: لما تشيل الجمهور، تلغي بقايا الجمهور اللي تسربت للمعلق
  G.dirAm = g(0); G.dirAm.channelCount = 1; G.dirAm.channelCountMode = "explicit"; G.dirAm.channelInterpretation = "speakers";
  G.sepA.connect(G.ambA, 0); G.sepA.connect(G.dirA, 1); G.sepA.connect(G.dirAm, 1); G.sepB.connect(G.dirB, 1);
  [G.ambA, G.dirA, G.dirAm, G.dirB].forEach(n => n.connect(G.mixBus));
  G.msOut.disconnect();
  G.useSep = true;
  applyMix();
}

// نشغّل الفصل الثقيل بس وقت ما نحتاجه
function setSepModes() {
  if (!G.useSep) return;
  const watching = WD.active && !!cur, vod = watching && isVod(cur);
  const mA = !watching ? "off" : vod ? "pass" : "sep", mB = watching && !vod && commCh ? "sep" : "off", fp = vod && cur.kind === "episode";
  if (G.sepAmode !== mA + fp) { G.sepAmode = mA + fp; G.sepA.port.postMessage({ mode: mA, fp }); }
  if (G.sepBmode !== mB) { G.sepBmode = mB; G.sepB.port.postMessage({ mode: mB }); }
}
function applyMix() {
  setSepModes();
  const cRaw = +$("#crowd").value, mRaw = +$("#comm").value;
  setAll("[data-crowdval]", e => e.textContent = cRaw + "%");
  setAll("[data-commval]", e => e.textContent = mRaw + "%");
  LS.set("mix", [cRaw, mRaw]);
  if (!ctx) return;
  const vod = isVod(cur);    // الأفلام والمسلسلات: صوت طبيعي بدون فصل جمهور/معلق
  const c = vod ? 1 : cRaw / 100 * MODES[mode].width, m = vod ? 1 : mRaw / 100, t = ctx.currentTime, k = 0.04;
  G.sideA.gain.setTargetAtTime(c, t, k);
  G.midA.gain.setTargetAtTime(commCh ? 0 : m, t, k);
  G.midB.gain.setTargetAtTime(commCh ? m : 0, t, k);
  if (G.useSep) {
    G.ambA.gain.setTargetAtTime(c, t, k);
    const cl = vod ? 0 : 1 - Math.min(1, cRaw / 100);
    G.dirA.gain.setTargetAtTime(commCh ? 0 : m * (1 - cl), t, k);
    G.dirAm.gain.setTargetAtTime(commCh ? 0 : m * cl, t, k);
    G.dirB.gain.setTargetAtTime(commCh ? m : 0, t, k);
    // كل ما نزّلت المعلق، الفصل يصير أشد
    const crowdLow = vod ? 0 : 1 - Math.min(1, cRaw / 100), commLow = vod ? 0 : commCh ? 1 : 1 - Math.min(1, m);
    G.sepA.parameters.get("hard").setTargetAtTime(Math.max(-1, Math.min(1, commLow - crowdLow)), t, k);
  }
}
$("#crowd").oninput = applyMix; $("#comm").oninput = applyMix;
const PRESETS = { normal: [100, 100], stadium: [260, 25], nocomm: [200, 0] };
function preset(p) { const [c, m] = PRESETS[p]; $("#crowd").value = c; $("#comm").value = m; applyMix(); toast({ normal: "عادي", stadium: "أجواء الملعب", nocomm: "بدون معلق" }[p]); }
function step(which, d) { const el = $("#" + which); el.value = Math.max(+el.min, Math.min(+el.max, +el.value + d)); applyMix(); }
{ const mx = LS.get("mix", null); if (Array.isArray(mx)) { $("#crowd").value = mx[0] > 3 ? mx[0] : mx[0] * 100; $("#comm").value = mx[1] > 2 ? mx[1] : mx[1] * 100; } }

/* ================= المزامنة التلقائية ================= */
const SY = { rate: 4000, dec: 12, len: 0, ring: null, w: 0, filled: 0, acc: [0, 0, 0, 0], cnt: 0, busy: false, ok: false, last: 0, bad: 0 };
function onAudio(e) {
  if (!WD.active || isVod(cur)) return;   // التحليل للمباريات بس
  const ib = e.inputBuffer, c0 = ib.getChannelData(0), c1 = ib.getChannelData(1), c2 = ib.getChannelData(2), c3 = ib.getChannelData(3);
  const d = SY.dec, r = SY.ring, a = SY.acc, n = c0.length;
  for (let i = 0; i < n; i++) {
    a[0] += c0[i]; a[1] += c1[i]; a[2] += c2[i]; a[3] += c3[i];
    if (++SY.cnt === d) {
      const w = SY.w; r[0][w] = a[0] / d; r[1][w] = a[1] / d; r[2][w] = a[2] / d; r[3][w] = a[3] / d;
      a[0] = a[1] = a[2] = a[3] = 0; SY.cnt = 0; SY.w = (w + 1) % SY.len; SY.filled++;
    }
  }
}
function resetSync() { SY.filled = 0; SY.ok = false; }
function lastN(ch, N) {
  const out = new Float64Array(N), r = SY.ring[ch], L = SY.len; let s = (SY.w - N + L) % L;
  for (let i = 0; i < N; i++) { out[i] = r[s]; if (++s === L) s = 0; }
  return out;
}
function rms(x) { let s = 0; for (let i = 0; i < x.length; i++) s += x[i] * x[i]; return Math.sqrt(s / Math.max(1, x.length)); }
function fft(re, im, inv) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) { let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = 2 * Math.PI / len * (inv ? 1 : -1), wr = Math.cos(ang), wi = Math.sin(ang), h = len >> 1;
    for (let i = 0; i < n; i += len) { let cr = 1, ci = 0;
      for (let j = 0; j < h; j++) {
        const ar = re[i + j + h], ai = im[i + j + h], vr = ar * cr - ai * ci, vi = ar * ci + ai * cr;
        re[i + j + h] = re[i + j] - vr; im[i + j + h] = im[i + j] - vi; re[i + j] += vr; im[i + j] += vi;
        const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr;
      } }
  }
}
// lag بالثواني: موجب = A متأخرة عن B
function gccPhat(a, b, rate, maxLagS) {
  let n = 1; while (n < a.length + b.length) n <<= 1;
  const ar = new Float64Array(n), ai = new Float64Array(n), br = new Float64Array(n), bi = new Float64Array(n);
  ar.set(a); br.set(b); fft(ar, ai, false); fft(br, bi, false);
  const lo = 150, hi = Math.min(1800, rate / 2 - 50);
  for (let k = 0; k < n; k++) {
    const f = (k <= n / 2 ? k : n - k) * rate / n;
    if (f < lo || f > hi) { ar[k] = ai[k] = 0; continue; }
    const xr = ar[k] * br[k] + ai[k] * bi[k], xi = ai[k] * br[k] - ar[k] * bi[k], m = Math.hypot(xr, xi) + 1e-12;
    ar[k] = xr / m; ai[k] = xi / m;
  }
  fft(ar, ai, true);
  const maxLag = Math.floor(maxLagS * rate);
  let best = -Infinity, bestLag = 0, s = 0, s2 = 0, cnt = 0;
  for (let lag = -maxLag; lag <= maxLag; lag++) { const v = ar[lag >= 0 ? lag : n + lag]; s += v; s2 += v * v; cnt++; if (v > best) { best = v; bestLag = lag; } }
  const mean = s / cnt, sd = Math.sqrt(Math.max(s2 / cnt - mean * mean, 1e-24));
  // تحسين دقة القمة (parabolic)
  const at = l => ar[l >= 0 ? l : n + l];
  let frac = 0;
  if (Math.abs(bestLag) < maxLag) { const y0 = at(bestLag - 1), y1 = best, y2 = at(bestLag + 1), den = y0 - 2 * y1 + y2; if (den < 0) frac = 0.5 * (y0 - y2) / den; }
  return { lag: (bestLag + frac) / rate, conf: (best - mean) / sd };
}
function measure() {
  const N = Math.min(SY.filled, SY.len);
  if (N < SY.rate * 15) return null;
  let a = lastN(0, N), b = lastN(1, N);
  const am = lastN(2, N), bm = lastN(3, N);
  if (rms(a) < 0.04 * rms(am) || rms(b) < 0.04 * rms(bm)) { a = am; b = bm; }
  if (rms(a) < 1e-5 || rms(b) < 1e-5) return null;
  return gccPhat(a, b, SY.rate, Math.min(25, N / SY.rate / 2));
}
function delayB() { return G.delayB ? G.delayB.delayTime.value : 0; }
function setDelayB(v) {
  if (!G.delayB) return;
  v = Math.max(0, Math.min(115, v));
  G.delayB.delayTime.cancelScheduledValues(ctx.currentTime); G.delayB.delayTime.setValueAtTime(v, ctx.currentTime);
}
// d > 0: الصورة متأخرة عن المعلق → نأخر صوت المعلق
// d < 0: المعلق متأخر → نقلل تأخيره، والباقي نأخر الصورة
async function shift(d) {
  if (d > 0) { setDelayB(delayB() + d); return; }
  const need = -d, cut = Math.min(need, delayB());
  if (cut > 0) setDelayB(delayB() - cut);
  if (need - cut > 0.02) await delayEl(vA, need - cut);
}
async function delayEl(el, sec) {
  if (sec < 0.8) { el.playbackRate = 0.9; await sleep(sec / 0.1 * 1000); el.playbackRate = 1; }
  else { el.pause(); await sleep(sec * 1000); await el.play().catch(() => {}); }
}
function setSync(state, text) { setAll("[data-syncdot]", e => e.className = "dot " + state); setAll("[data-synctext]", e => e.textContent = text); }
async function syncStep() {
  if (!commCh || SY.busy || !ctx) return;
  const r = measure();
  if (!r) { if (!SY.ok) setSync("wait", "يجهّز المزامنة…"); return; }
  if (r.conf < 7) { SY.bad++; if (!SY.ok) setSync(SY.bad > 3 ? "bad" : "wait", SY.bad > 3 ? "ما تطابقت — مباراة ثانية؟" : "يدور على التطابق…"); return; }
  SY.bad = 0;
  const d = r.lag;
  if (Math.abs(d) < 0.08) { SY.ok = true; SY.last = Date.now(); setSync("ok", "متزامن"); return; }
  SY.busy = true; setSync("wait", "يضبط التوقيت…");
  try { await shift(d); } finally { resetSync(); SY.busy = false; SY.quiet = Date.now() + 3000; }
  SY.ok = true; SY.last = Date.now(); setSync("ok", "متزامن");
}
setInterval(() => {
  if (!commCh) return;
  if (!$("#autoSync").checked) { if (!SY.busy) setSync("", "يدوي"); return; }
  if (!SY.ok || Date.now() - SY.last > 30000) syncStep();
}, 4000);

/* ================= المعلق من قناة ثانية ================= */
function setComm(c) {
  initAudio();
  commCh = c; SY.bad = 0; resetSync(); setDelayB(0);
  setAll("[data-commname]", e => e.textContent = c ? (isTV() ? "المعلق: " : "") + c.name : (isTV() ? "المعلق: نفس القناة" : "نفس القناة"));
  setAll("[data-syncpill]", e => e.hidden = !c); setAll("[data-needcomm]", e => e.hidden = !c);
  if (c) { $("#autoSync").checked = true; setSync("wait", "يجهّز المزامنة…");
    playOn("B", vB, c.url, { lowest: true, native: !!c.radio, onFail: () => { setSync("bad", "قناة المعلق ما اشتغلت"); toast("قناة المعلق ما اشتغلت"); } }); }
  else stopEngine("B", vB);
  applyMix();
}
let pickMode = "comm";
function renderPick() {
  const q = $("#pickSearch").value.trim().toLowerCase();
  let list = channels.filter(c => pickMode === "search" || !cur || c.url !== cur.url);
  if (q) list = list.filter(c => c.name.toLowerCase().includes(q));
  else if (cur) list = [...list].sort((x, y) => (y.group === cur.group) - (x.group === cur.group));
  const box = $("#pickList"); box.innerHTML = "";
  if (!list.length) { box.innerHTML = '<div class="note">ما فيه نتائج</div>'; return; }
  const f = document.createDocumentFragment();
  list.slice(0, 300).forEach(c => f.appendChild(chRow(c, ch => { closeModals(); pickMode === "search" ? playMain(ch) : setComm(ch); }, false)));
  box.appendChild(f);
}
function openPick(m) {
  if (!channels.length) return openSettings();
  pickMode = m; $("#pickTitle").textContent = m === "search" ? "بحث عن قناة" : "المعلق من قناة";
  $("#pickSame").hidden = m === "search"; $("#radioRow").hidden = m === "search";
  $("#mPick").hidden = false; $("#pickSearch").value = ""; renderPick();
  setTimeout(() => (isTV() && m !== "search" ? $("#pickSame") : $("#pickSearch")).focus(), 30);
}
$("#pickSearch").oninput = renderPick;
$("#pickSame").onclick = () => { closeModals(); setComm(null); };
$("#radioGo").onclick = () => {
  let u = $("#radioUrl").value.trim(); if (!u) return;
  if (!/^https?:\/\//i.test(u)) u = "http://" + u;
  LS.set("radio", u); closeModals();
  setComm({ name: "📻 إذاعة", url: u, radio: !/\.m3u8(\?|$)/i.test(u) });
};
$("#radioUrl").value = LS.get("radio", "");

/* ================= مانع التعليق ================= */
const WD = { active: false, declined: new Set(), asking: false, last: 0, stuck: 0, good: 0, tries: 0, tried: new Set(), started: false, everPlayed: false, startAt: 0, gaveUp: false, retryT: 0, lastB: 0, stuckB: 0 };
let toastT;
function toast(t) { const e = $("#toast"); e.textContent = t; e.classList.add("show"); clearTimeout(toastT); toastT = setTimeout(() => e.classList.remove("show"), 2600); }
function jumpGap(el) {
  const b = el.buffered, t = el.currentTime;
  for (let i = 0; i < b.length; i++) if (b.start(i) > t && b.start(i) - t < 5) { el.currentTime = b.start(i) + 0.05; return true; }
  return false;
}
function softRecover(k, el) {
  const e = engines[k];
  try {
    if (e && window.Hls && e instanceof Hls) { e.recoverMediaError(); e.startLoad(); }
    else if (e && e.unload) { e.unload(); e.load(); const p = e.play(); if (p && p.catch) p.catch(() => {}); }
    else { const src = el.src; el.src = src; }
  } catch (_) {}
  el.play().catch(() => {});
}
const normName = s => s.toLowerCase().replace(/\b(fhd|uhd|hd|sd|4k|hevc|h265|h264|backup|raw|vip|\d{3,4}p)\b|[\s|:._\-()\[\]★]+/g, "");
// درجة الجودة: نفضّل احتياطي بنفس الجودة، ونتجنب 4K/HEVC (أجهزة كثير ما تشغلها)
function qualityRank(name) {
  const s = name.toLowerCase();
  if (/\b(4k|uhd|2160p|hevc|h\.?265)\b/.test(s)) return 4;
  if (/\b(fhd|1080p?)\b/.test(s)) return 3;
  if (/\b(hd|720p?)\b/.test(s)) return 2;
  if (/\b(sd|480p?|low)\b/.test(s)) return 1;
  return 2;
}
function backupFor(c) {
  const n = normName(c.name); if (!n) return null;
  const q = qualityRank(c.name);
  const alts = channels.filter(x => x.url !== c.url && normName(x.name) === n && !WD.tried.has(x.url) && !WD.declined.has(x.url));
  if (!alts.length) return null;
  const cost = x => { const r = qualityRank(x.name); return (r === 4 && q !== 4 ? 100 : 0) + Math.abs(r - q); };
  return alts.sort((a, b) => cost(a) - cost(b))[0];
}
function watchdogTick() {
  if (!WD.active) { WD.last = vA.currentTime; return; }   // ما فيه شي شغال (القائمة/بعد الطلوع): لا مراقبة ولا تنبيهات
  if (!cur || WD.gaveUp || SY.busy || (vA.paused && WD.started)) { WD.last = vA.currentTime; }
  else {
    const t = vA.currentTime, prog = t > WD.last + 0.05; WD.last = t;
    if (!WD.started) {
      if (prog && t > 0.3) {
        WD.started = true; WD.everPlayed = true; WD.startedAt = Date.now();
        if (WD.asking) { cancelAsk(); toast("رجع البث"); }
      }
      else if (Date.now() - WD.startAt > 20000) { WD.startAt = Infinity; recoverMain("startup"); }
    } else if (prog) {
      WD.stuck = 0; if (++WD.good >= 15) WD.tries = 0;
      if (!WD.picChecked && Date.now() - WD.startedAt > 6000) {
        WD.picChecked = true;
        if (vA.videoWidth === 0 && !(cur && cur.radio)) tryNextEngine("nopic");
      }
    }
    else {
      WD.good = 0; WD.stuck++;
      if (WD.stuck === 2) jumpGap(vA);
      if (WD.stuck === 5) { toast("نعيد الاتصال…"); softRecover("A", vA); }
      if (WD.stuck >= 12) { WD.stuck = 0; recoverMain("stall"); }
    }
  }
  if (commCh && !vB.paused && !SY.busy) {
    WD.stuckB = vB.currentTime > WD.lastB + 0.05 ? 0 : WD.stuckB + 1;
    WD.lastB = vB.currentTime;
    if (WD.stuckB === 2) jumpGap(vB);
    if (WD.stuckB === 5) softRecover("B", vB);
    if (WD.stuckB === 12) { WD.stuckB = 0; setComm(commCh); }
  }
}
setInterval(watchdogTick, 1000);
window.addEventListener("online", () => { if (cur) { toast("رجع الإنترنت"); playMain(cur, true); } });
document.addEventListener("visibilitychange", () => { if (!document.hidden && ctx && ctx.state === "suspended") ctx.resume(); });

/* ================= تحسين الصورة (تكبير + حدة) ================= */
// يرسم الفيديو بـ WebGL بدقة الشاشة ويطبّق فلتر حدة ذكي (شبيه AMD FSR/CAS):
// يقوّي الحواف بدون ما يكبّر التشويش أو يسوي هالات حول الأشياء
const FX = { level: LS.get("fx", 0), gl: null, prog: null, tex: null, on: false, slow: 0,
  names: ["عادية", "حدة خفيفة", "حدة قوية", "سينمائي", "ألوان حية", "تقليل التشويش"],
  // [حدة، ألوان، تباين، تنعيم التشويش]
  params: [[0, 0, 0, 0], [0.45, 0.06, 0, 0], [1, 0.12, 0, 0], [0.4, 0.15, 0.35, 0], [0.3, 0.35, 0.15, 0], [0.25, 0.05, 0, 0.8]] };
function fxInit() {
  if (FX.gl) return true;
  const cv = $("#fx");
  const gl = cv.getContext("webgl", { alpha: false, antialias: false, preserveDrawingBuffer: false }) || cv.getContext("experimental-webgl");
  if (!gl) return false;
  const vs = "attribute vec2 p;varying vec2 uv;void main(){uv=vec2(p.x*.5+.5,.5-p.y*.5);gl_Position=vec4(p,0.,1.);}";
  const fs = `precision mediump float;varying vec2 uv;uniform sampler2D t;uniform vec2 px;uniform float sh;uniform float vib;uniform float con;uniform float dn;
    void main(){
      vec3 c=texture2D(t,uv).rgb;
      vec3 n=texture2D(t,uv-vec2(0.,px.y)).rgb, s=texture2D(t,uv+vec2(0.,px.y)).rgb;
      vec3 e=texture2D(t,uv+vec2(px.x,0.)).rgb, w=texture2D(t,uv-vec2(px.x,0.)).rgb;
      vec3 mn=min(c,min(min(n,s),min(e,w))), mx=max(c,max(max(n,s),max(e,w)));
      vec3 amp=sqrt(clamp(min(mn,1.-mx)/max(mx,1e-3),0.,1.));
      vec3 wt=amp*(-1./mix(8.,5.,sh));
      vec3 o=clamp((c+(n+s+e+w)*wt)/(1.+4.*wt),0.,1.);
      vec3 avg=(c*4.+n+s+e+w)/8.;
      float fl=1.-clamp(dot(mx-mn,vec3(.333))*10.,0.,1.);
      o=mix(o,avg,dn*fl);
      o=mix(o,o*o*(3.-2.*o),con);
      float l=dot(o,vec3(.299,.587,.114));
      o=mix(vec3(l),o,1.+vib);
      gl_FragColor=vec4(clamp(o,0.,1.),1.);
    }`;
  const sh = (type, src) => { const x = gl.createShader(type); gl.shaderSource(x, src); gl.compileShader(x); return x; };
  const p = gl.createProgram(); gl.attachShader(p, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) return false;
  gl.useProgram(p);
  const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(p, "p"); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
  for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
  FX.gl = gl; FX.prog = p; FX.tex = tex;
  FX.u = { px: gl.getUniformLocation(p, "px"), sh: gl.getUniformLocation(p, "sh"), vib: gl.getUniformLocation(p, "vib"), con: gl.getUniformLocation(p, "con"), dn: gl.getUniformLocation(p, "dn") };
  return true;
}
function fxDraw() {
  const gl = FX.gl, cv = $("#fx"), vw = vA.videoWidth, vh = vA.videoHeight;
  if (!gl || !vw || vA.readyState < 2) return false;
  const t0 = performance.now();
  // دقة الرسم = دقة الشاشة (بحد أعلى 4K) — هنا يصير التكبير
  const dpr = Math.min(window.devicePixelRatio || 1, 2), W = Math.min(3840, Math.round(cv.clientWidth * dpr)), H = Math.min(2160, Math.round(cv.clientHeight * dpr));
  if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
  const sc = Math.min(W / vw, H / vh), dw = Math.round(vw * sc), dh = Math.round(vh * sc);
  gl.viewport(0, 0, W, H); gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
  gl.viewport((W - dw) >> 1, (H - dh) >> 1, dw, dh);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, vA);
  gl.uniform2f(FX.u.px, 1 / vw, 1 / vh);
  const P = FX.params[FX.level] || FX.params[1];
  gl.uniform1f(FX.u.sh, P[0]); gl.uniform1f(FX.u.vib, P[1]); gl.uniform1f(FX.u.con, P[2]); gl.uniform1f(FX.u.dn, P[3]);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  const dt = performance.now() - t0;
  FX.slow = dt > 25 ? FX.slow + 1 : Math.max(0, FX.slow - 1);
  if (FX.slow > 90) { setFx(0); toast("الجهاز ما يتحمل تحسين الصورة — رجعناها عادية"); }
  return true;
}
function fxLoop() {
  if (!FX.on) return;
  try { fxDraw(); } catch (e) { setFx(0); toast("تحسين الصورة ما يشتغل على هالجهاز"); return; }
  if (vA.requestVideoFrameCallback) vA.requestVideoFrameCallback(fxLoop); else requestAnimationFrame(fxLoop);
}
function setFx(level) {
  level = Math.max(0, Math.min(FX.names.length - 1, +level || 0));
  if (level && !fxInit()) { toast("تحسين الصورة ما يشتغل على هالجهاز"); level = 0; }
  FX.level = level; LS.set("fx", level); FX.slow = 0;
  const was = FX.on; FX.on = level > 0;
  document.body.classList.toggle("fxon", FX.on);
  setAll("[data-fxname]", e => e.textContent = FX.names[level]);
  $$("#fxModes button").forEach(b => b.classList.toggle("on", +b.dataset.fx === level));
  if (FX.on && !was) fxLoop();
}
$$("#fxModes button").forEach(b => b.onclick = () => { setFx(+b.dataset.fx); toast("الصورة: " + FX.names[+b.dataset.fx]); });
vA.addEventListener("playing", () => { if (FX.on && vA.requestVideoFrameCallback) fxLoop(); });

/* ================= دوّر بث أوضح لنفس المباراة ================= */
// 1) جدول البرامج (لو متوفر) يرتب القنوات اللي تعرض نفس العنوان
// 2) نتأكد فعليًا: صوت الملعب في القناة الثانية لازم يطابق صوت قناتك (نفس تقنية المزامنة)
// 3) نعرض النتائج من الأوضح للأضعف وأنت تختار
const SPORT = /sport|بي ?ان|bein|sky|dazn|espn|ssc|alkass|الكاس|tnt|movistar|eurosport|canal|bt ?sport|premier|laliga|liga|serie ?a|bundesliga|ligue|fox|arena|abu ?dhabi|ad ?sport|thmanyah|ثمانية|shahid|شاهد|match|football|soccer|رياض|كورة|دوري|sport ?tv|supersport|nova|cosmote|ziggo|viaplay|setanta|astro/i;
const FIND = { busy: false, cancel: false, suggested: new Set() };
const b64 = t => { try { return decodeURIComponent(escape(atob(t))); } catch (e) { try { return atob(t); } catch (e2) { return t || ""; } } };
async function epgTitle(c) {
  if (!XT || c.sid == null) return "";
  try {
    const j = await getJSON(`${XT.base}&action=get_short_epg&stream_id=${c.sid}&limit=3`);
    const now = Date.now() / 1000, L = (j && j.epg_listings) || [];
    const e = L.find(x => +x.start_timestamp <= now && now < +x.stop_timestamp) || L[0];
    return e ? b64(e.title) : "";
  } catch (e) { return ""; }
}
const STOP = new Set(["vs", "v", "x", "live", "fc", "cf", "sc", "ac", "the", "match", "مباشر", "ضد", "مباراة", "الدوري", "hd", "fhd"]);
const toks = t => new Set(t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").split(" ").filter(w => w.length > 1 && !STOP.has(w)));
function titleSim(a, b) { const A = toks(a), B = toks(b); if (!A.size || !B.size) return 0; let n = 0; A.forEach(w => { if (B.has(w)) n++; }); return n / Math.min(A.size, B.size); }

function findStatus(t) { $("#findStatus").textContent = t; }
async function probe(c) {
  let failed = false;
  resetSync();
  playOn("B", vB, c.url, { lowest: true, onFail: () => { failed = true; } });
  const t0 = Date.now();
  while (Date.now() - t0 < 35000 && !FIND.cancel && !failed) {
    await sleep(1000);
    if (SY.filled >= SY.rate * 14) {
      const m = measure();
      if (m && m.conf >= 8) return { same: true, h: vB.videoHeight, w: vB.videoWidth };
      if (SY.filled >= SY.rate * 28) break;
    }
  }
  return { same: false };
}
async function findBetter() {
  if (!cur) return toast("شغّل المباراة أول");
  if (commCh) return toast("رجّع المعلق لنفس القناة أول");
  if (FIND.busy) { $("#mFind").hidden = false; return; }
  initAudio();
  FIND.busy = true; FIND.cancel = false;
  const me = cur, myH = vA.videoHeight || 0;
  $("#findList").innerHTML = ""; $("#mFind").hidden = false; setTimeout(() => $("#findStop").focus(), 30);
  findStatus("يجمع القنوات الرياضية…");
  let cands = channels.filter(c => c.url !== me.url && SPORT.test(c.name + " " + c.group));
  const myTitle = await epgTitle(me);
  if (myTitle && cands.length) {
    findStatus(`يدوّر على «${myTitle}» في جدول البرامج…`);
    const scored = [];
    for (let i = 0; i < Math.min(cands.length, 80) && !FIND.cancel; i += 8) {
      const part = cands.slice(i, i + 8);
      const ts = await Promise.all(part.map(epgTitle));
      part.forEach((c, k) => scored.push([c, titleSim(myTitle, ts[k])]));
    }
    scored.sort((a, b) => b[1] - a[1]);
    cands = scored.filter(x => x[1] >= 0.5).map(x => x[0]).concat(scored.filter(x => x[1] < 0.5).map(x => x[0]));
  } else {
    // بدون جدول: نبدأ بنفس اسم القناة (جودات ثانية) وبعدها الباقي
    const n = normName(me.name);
    cands.sort((a, b) => (normName(b.name) === n) - (normName(a.name) === n));
  }
  cands = cands.slice(0, 12);
  const found = [];
  for (let i = 0; i < cands.length && !FIND.cancel && cur === me; i++) {
    findStatus(`يفحص ${cands[i].name} (${i + 1} من ${cands.length})… لقى ${found.length}`);
    const r = await probe(cands[i]);
    if (r.same) { found.push({ c: cands[i], h: r.h }); renderFound(found, myH); if (r.h >= 1080 && r.h > myH) break; }
  }
  stopEngine("B", vB); resetSync();
  FIND.busy = false;
  if (cur !== me) return;
  const better = found.filter(f => f.h > myH);
  findStatus(FIND.cancel ? "وقفنا البحث." : found.length
    ? (better.length ? `لقيت ${found.length} بث لنفس المباراة — ${better.length} منها أوضح من الحالي (${myH}p):` : `لقيت ${found.length} بث لنفس المباراة، بس ما فيه أوضح من الحالي (${myH}p).`)
    : "ما لقيت قناة ثانية تنقل نفس المباراة.");
  renderFound(found, myH);
}
function renderFound(found, myH) {
  const box = $("#findList"); box.innerHTML = "";
  [...found].sort((a, b) => b.h - a.h).forEach(f => {
    const r = chRow({ ...f.c, name: `${f.c.name}  —  ${f.h ? f.h + "p" : "؟"}${f.h > myH ? "  ⬆ أوضح" : ""}` }, () => { closeModals(); playMain(f.c); }, false);
    box.appendChild(r);
  });
}
$("#findStop").onclick = () => { FIND.cancel = true; if (!FIND.busy) closeModals(); };
// الجودة ضعيفة؟ نقترح البحث مرة وحدة لكل قناة
setInterval(() => {
  if (!cur || isVod(cur) || !WD.started || FIND.busy || commCh || modalOpen() || FIND.suggested.has(cur.url)) return;
  if (Date.now() - WD.startedAt < 40000 || !vA.videoHeight || vA.videoHeight >= 720) return;
  if (!channels.some(c => c.url !== cur.url && SPORT.test(c.name + " " + c.group))) return;
  FIND.suggested.add(cur.url);
  ask("الجودة ضعيفة", `هالبث ${vA.videoHeight}p. أدور لك على بث أوضح لنفس المباراة في قنواتك؟`, "دوّر", "لا").then(ok => { if (ok) findBetter(); });
}, 5000);

/* ================= الإعادة واللقطات ================= */
function seekBoth(delta) {
  vA.currentTime = Math.max(0, vA.currentTime + delta);
  if (commCh) vB.currentTime = Math.max(0, vB.currentTime + delta);
}
function liveEdge() {
  const h = engines.A;
  if (h && window.Hls && h instanceof Hls && h.liveSyncPosition) return h.liveSyncPosition;
  const s = vA.seekable; if (s && s.length && isFinite(s.end(s.length - 1))) return s.end(s.length - 1) - 2;
  const b = vA.buffered; return b.length ? b.end(b.length - 1) - 1 : vA.currentTime;
}
const behindLive = () => liveEdge() - vA.currentTime;
function canSeekBack() {
  const e = engines.A;
  if (e) return true;                                   // hls.js / mpegts (MSE) يقدرون يرجعون
  const s = vA.seekable; return !!(s && s.length && s.start(0) < vA.currentTime - 5);
}
function replay() {
  if (!cur) return;
  if (!canSeekBack()) { toast("هالقناة ما تدعم الإعادة"); return; }
  seekBoth(-Math.min(10, vA.currentTime - (vA.buffered.length ? vA.buffered.start(0) : 0))); toast("⟲ إعادة");
}
function goLive() { if (cur && behindLive() > 3) { seekBoth(behindLive()); toast("رجعنا للمباشر"); } }
setInterval(() => {
  const i = cur && vA.videoWidth ? `${vA.videoWidth}×${vA.videoHeight} · ${engineName()}` : (cur ? engineName() : "");
  setAll("[data-info]", e => e.textContent = i);
}, 2000);
setInterval(() => { const b = !!cur && behindLive() > 6; $("#liveBadge").classList.toggle("behind", b); setAll("[data-live]", e => e.classList.toggle("behind", b)); }, 1000);

const HL = { lastAt: -1e9, hist: [], hot: 0 };
function clearHighlights() { HL.hist = []; HL.lastAt = -1e9; HL.hot = 0; setAll("[data-hl]", e => { e.hidden = true; e.querySelectorAll("button").forEach(b => b.remove()); }); }
function addHighlight(t) {
  const label = new Date().toLocaleTimeString("ar-SA", { hour: "2-digit", minute: "2-digit" });
  setAll("[data-hl]", bar => {
    const b = document.createElement("button"); b.textContent = label; b.title = "شوف اللقطة";
    b.onclick = () => { if (!canSeekBack()) return toast("هالقناة ما تدعم الإعادة"); seekBoth(t - vA.currentTime); toast("⚡ اللقطة"); };
    bar.appendChild(b); bar.hidden = false;
    const bs = bar.querySelectorAll("button"); if (bs.length > 8) bs[0].remove();
  });
  toast("⚡ لقطة حماسية انحفظت");
}
setInterval(() => {
  if (!ctx || !cur || isVod(cur) || vA.paused || SY.filled < SY.rate * 2 || BR.on || SY.busy) return;
  const N = Math.round(SY.rate), s = rms(lastN(0, N)), m = rms(lastN(2, N)), e = BR.stereo ? s : m;
  HL.hist.push(e); if (HL.hist.length > 90) HL.hist.shift();
  if (HL.hist.length < 12) return;
  const sorted = [...HL.hist].sort((x, y) => x - y), med = sorted[Math.floor(sorted.length / 2)];
  HL.hot = e > med * 1.7 && e > 1e-4 ? HL.hot + 1 : 0;
  if (HL.hot >= 2 && vA.currentTime - HL.lastAt > 45) { HL.lastAt = vA.currentTime; addHighlight(Math.max(0, vA.currentTime - 14)); }
}, 1000);

/* ================= صوت أخف بين الشوطين ================= */
const BR = {
  base: 0, low: 0, high: 0, on: false, stereo: true, samples: 0, hist: [],
  reset() { this.base = 0; this.low = 0; this.high = 0; this.samples = 0; this.hist = []; this.stereo = true; this.set(false); },
  set(v) {
    this.on = v;
    if (ctx) G.breakG.gain.setTargetAtTime(v && $("#breakMode").checked ? 0.4 : 1, ctx.currentTime, 0.8);
    setAll("[data-break]", e => e.innerHTML = v ? '<span class="badge">استراحة — الصوت أخف</span>' : "");
  }
};
setInterval(() => {
  if (!ctx || !cur || vA.paused || SY.filled < SY.rate * 3 || SY.busy) return;
  if (isVod(cur)) { if (BR.on) BR.set(false); return; }
  const N = Math.round(SY.rate * 3), s = rms(lastN(0, N)), m = rms(lastN(2, N));
  if (m < 1e-4) return;
  const r = s / m;
  if (!BR.on) {   // نتعلم مستوى "صوت الملعب" من وقت اللعب بس (الوسيط عشان ما يتأثر بالأهداف)
    if (BR.samples < 20 || r > BR.base * 0.5) { BR.hist.push(r); if (BR.hist.length > 120) BR.hist.shift(); }
    BR.samples++;
    const so = [...BR.hist].sort((x, y) => x - y); BR.base = so[Math.floor(so.length / 2)];
  }
  BR.stereo = BR.base > 0.08;
  if (!BR.stereo || BR.samples < 20) return;
  if (!BR.on) { BR.low = r < BR.base * 0.3 ? BR.low + 1 : 0; if (BR.low >= 15) { BR.set(true); BR.high = 0; } }
  else { BR.high = r > BR.base * 0.6 ? BR.high + 1 : 0; if (BR.high >= 4) { BR.set(false); BR.low = 0; } }
}, 1000);
$("#breakMode").checked = LS.get("breakMode", true);
$("#breakMode").onchange = () => { LS.set("breakMode", $("#breakMode").checked); BR.set(BR.on); };

/* ================= مسارات الصوت ================= */
function showTracks(h) {
  const sel = $("#audioTrack"), t = h.audioTracks || [];
  $("#trackBox").hidden = t.length < 2; if (t.length < 2) return;
  sel.innerHTML = "";
  t.forEach((x, i) => { const o = document.createElement("option"); o.value = i;
    o.textContent = "مسار الصوت: " + (x.name || x.lang || "مسار " + (i + 1)) + (/ac-?3|ec-?3|dolby/i.test((x.audioCodec || "") + (x.name || "")) ? " (Dolby)" : "");
    sel.appendChild(o); });
  sel.value = h.audioTrack;
  sel.onchange = () => { h.audioTrack = +sel.value; toast("تغيّر مسار الصوت"); };
}

/* ================= الإعدادات ================= */
let srcTab = "xtream";
function openSettings(tab) {
  const s = LS.get("source", null);
  if (s) { srcTab = s.type; if (s.type === "xtream") { $("#xsServer").value = s.server; $("#xsUser").value = s.user; $("#xsPass").value = s.pass; } if (s.type === "m3u") $("#m3uUrl").value = s.url; }
  showSrcTab(); showSetTab(tab || "src"); $("#srcMsg").textContent = ""; $("#mSettings").hidden = false;
  setTimeout(() => { const f = $("#mSettings .seg button"); if (f) f.focus(); }, 30);
}
function showSetTab(t) { $$("#setTabs button").forEach(b => b.classList.toggle("on", b.dataset.st === t)); $$("[data-pane]").forEach(p => p.hidden = p.dataset.pane !== t); }
function showSrcTab() { $$("#srcTabs button").forEach(b => b.classList.toggle("on", b.dataset.t === srcTab)); $$("[data-pane=src] .pane[data-t]").forEach(p => p.hidden = p.dataset.t !== srcTab); }
$$("#setTabs button").forEach(b => b.onclick = () => showSetTab(b.dataset.st));
$$("#srcTabs button").forEach(b => b.onclick = () => { srcTab = b.dataset.t; showSrcTab(); });
let askResolve = null;
function ask(title, text, yes = "نعم", no = "لا", focusNo = false) {
  return new Promise(res => {
    if (askResolve) askResolve(null);
    askResolve = res;
    $("#askTitle").textContent = title; $("#askText").textContent = text;
    $("#askYes").textContent = yes; $("#askNo").textContent = no;
    $("#mAsk").hidden = false;
    setTimeout(() => $(focusNo ? "#askNo" : "#askYes").focus(), 30);
  });
}
function answerAsk(v) { const r = askResolve; askResolve = null; $("#mAsk").hidden = true; if (isTV()) refocus(); if (r) r(v); }
function cancelAsk() { if (askResolve || !$("#mAsk").hidden) answerAsk(null); }
$("#askYes").onclick = () => answerAsk(true);
$("#askNo").onclick = () => answerAsk(false);
function closeModals() { if (askResolve) answerAsk(false); if (FIND.busy) FIND.cancel = true; $$(".modal").forEach(m => m.hidden = true); if (isTV()) refocus(); }
$$("[data-close]").forEach(b => b.onclick = closeModals);
$$(".modal").forEach(m => m.addEventListener("click", e => { if (e.target === m) closeModals(); }));
$("#btnSettings").onclick = () => openSettings();
$("#btnTvMode").onclick = () => { LS.set("ui", "tv"); applyLook(); setTimeout(refocus, 50); toast("واجهة التلفزيون — للرجوع: ⚙︎ الإعدادات ← الشكل"); };

$("#saveSrc").onclick = async () => {
  const msg = $("#srcMsg");
  if (srcTab === "xtream") {
    const server = $("#xsServer").value.trim(), user = $("#xsUser").value.trim(), pass = $("#xsPass").value;
    if (!server || !user) { msg.textContent = "عبّ السيرفر واسم المستخدم"; return; }
    LS.set("source", { type: "xtream", server, user, pass });
  } else if (srcTab === "m3u") {
    const url = $("#m3uUrl").value.trim(); if (!url) { msg.textContent = "حط الرابط"; return; }
    LS.set("source", { type: "m3u", url });
  } else {
    const f = $("#m3uFile").files[0]; if (!f) { msg.textContent = "اختر ملف"; return; }
    memFileText = await f.text();
    if (!LS.set("fileText", memFileText)) toast("الملف كبير، بيشتغل هالمرة بس");
    LS.set("source", { type: "file" });
  }
  closeModals(); curGroup = "__all"; channels = []; await loadSource();
};

/* ================= أزرار عامة (data-act) ================= */
const ACTS = {
  pickComm: () => openPick("comm"), search: () => openPick("search"), settings: () => openSettings(),
  findBetter: () => findBetter(),
  skipIntro: () => skipIntro(), toggleAutoSkip: () => { setAutoSkip(!LS.get("autoSkip", false)); toast("تخطي المقدمة التلقائي: " + (LS.get("autoSkip", false) ? "شغال" : "مطفي")); },
  volDown: () => setVol(VOL.v - 0.1), volUp: () => setVol(VOL.v + 0.1), mute: () => toggleMute(),
  vodBack: () => vodSeek(-10), vodFwd: () => vodSeek(10), vodToggle: () => vodToggle(),
  nextEp: () => { const n = nextEpisode(cur); if (n) playMain(n); },
  cycleAudio: () => cycleAudio(), cycleSubs: () => cycleSubs(), toggleFs: () => toggleFs(),
  cycleFx: () => { setFx((FX.level + 1) % FX.names.length); toast("الصورة: " + FX.names[FX.level]); },
  cycleMode: () => { const k = Object.keys(MODES); setMode(k[(k.indexOf(mode) + 1) % k.length]); toast("الصوت: " + MODES[mode].name); },
  replay, live: goLive, fav: () => cur && toggleFav(cur),
  syncNow: () => { $("#autoSync").checked = true; resetSync(); setSync("wait", "جاري المزامنة…"); },
  nudgeLate: () => { $("#autoSync").checked = false; shift(-0.25); },
  nudgeEarly: () => { $("#autoSync").checked = false; shift(0.25); }
};
document.addEventListener("click", e => {
  const b = e.target.closest("[data-act],[data-step]"); if (!b) return;
  if (b.dataset.step) { const [w, d] = b.dataset.step.split(":"); step(w, +d); return; }
  const [a, arg] = b.dataset.act.split(":");
  if (a === "preset") preset(arg); else if (ACTS[a]) ACTS[a]();
});
$("#advToggle").onclick = () => { $("#adv").hidden = !$("#adv").hidden; $("#advToggle").textContent = $("#adv").hidden ? "⋯ خيارات أكثر" : "▴ إخفاء الخيارات"; };

/* ================= واجهة البي سي: ملء الشاشة والإخفاء ================= */
const box = $("#playerBox"), ov = $("#ov"); let hideT;
function poke() { ov.classList.remove("hide"); box.style.cursor = ""; clearTimeout(hideT); hideT = setTimeout(() => { if (!vA.paused) { ov.classList.add("hide"); box.style.cursor = "none"; } }, 3000); }
box.addEventListener("mousemove", poke);
function toggleFs() { document.fullscreenElement ? document.exitFullscreen() : box.requestFullscreen().catch(() => {}); }
$("#btnFs").onclick = toggleFs; vA.ondblclick = toggleFs;
$("#btnReplay").onclick = replay; $("#liveBadge").onclick = goLive;

/* ================= التنقل بالريموت (التلفزيون) ================= */
let ovT;
const modalOpen = () => $$(".modal").some(m => !m.hidden);
function showOv() {
  $("#tvOv").classList.add("show"); clearTimeout(ovT); ovT = setTimeout(hideOv, 7000);
  if (!modalOpen() && !$("#tvOv").contains(document.activeElement)) {
    const f = isVod(cur) ? $("#tvOv [data-playbtn]") : $("#tvOv .tv-bottom > [data-liveonly] button");
    if (f) f.focus();
  }
}
function hideOv() { if (modalOpen()) { ovT = setTimeout(hideOv, 7000); return; } $("#tvOv").classList.remove("show"); if ($("#tvOv").contains(document.activeElement)) document.activeElement.blur(); }
function ovShown() { return $("#tvOv").classList.contains("show"); }
function navScope() {
  const m = $$(".modal").find(m => !m.hidden); if (m) return m.querySelector(".card");
  if (document.body.classList.contains("watching")) return ovShown() ? $("#tvOv") : null;
  return $("#tvHome");
}
function focusables(scope) {
  return [...scope.querySelectorAll("button,input,select")].filter(e => !e.disabled && e.offsetParent !== null && !e.closest("[hidden]"));
}
function refocus() {
  const s = navScope(); if (!s) return;
  if (s.contains(document.activeElement) && document.activeElement !== document.body) return;
  const pref = s.querySelector(".tcard") || s.querySelector(".tv-groups .cur") || focusables(s)[0];
  if (pref) pref.focus();
}
function move(dir) {
  const scope = navScope(); if (!scope) return false;
  const els = focusables(scope); if (!els.length) return false;
  const c = document.activeElement;
  if (!scope.contains(c) || c === document.body) { refocus(); return true; }
  const r = c.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
  let best = null, bs = Infinity;
  for (const e of els) {
    if (e === c) continue;
    const q = e.getBoundingClientRect(), x = q.left + q.width / 2, y = q.top + q.height / 2, dx = x - cx, dy = y - cy;
    let main, cross;
    if (dir === "left") { if (dx > -4) continue; main = -dx; cross = Math.abs(dy); }
    else if (dir === "right") { if (dx < 4) continue; main = dx; cross = Math.abs(dy); }
    else if (dir === "up") { if (dy > -4) continue; main = -dy; cross = Math.abs(dx); }
    else { if (dy < 4) continue; main = dy; cross = Math.abs(dx); }
    const sc = main + cross * 3;
    if (sc < bs) { bs = sc; best = e; }
  }
  if (best) { best.focus({ preventScroll: true }); best.scrollIntoView({ block: "nearest", inline: "nearest" }); return true; }
  return false;
}
function zap(d) {
  if (isVod(cur)) return;
  const list = visible.length ? visible : channels; if (!list.length) return;
  let i = cur ? list.findIndex(c => c.url === cur.url) : -1;
  i = (i + d + list.length) % list.length; playMain(list[i]); toast(list[i].name);
}
// زر الرجوع: يرجع true إذا تعامل معه
function hadiBack() {
  if ($$(".modal").some(m => !m.hidden)) { closeModals(); return true; }
  if (!isTV()) return false;
  if (document.body.classList.contains("watching")) {
    if (ovShown()) { hideOv(); return true; }
    // فيلم أو حلقة: نتأكد قبل ما نطلع
    if (isVod(cur)) {
      if (WD.exitAsk) return true;
      WD.exitAsk = true; const wasPaused = vA.paused; vA.pause();
      ask("متأكد تبي تطلع؟", cur.kind === "episode" ? "بترجع لحلقات المسلسل، ومكانك محفوظ." : "بترجع لقائمة الأفلام، ومكانك محفوظ.", "اطلع", "كمّل المشاهدة").then(ok => {
        WD.exitAsk = false;
        if (ok) leaveWatching(); else if (!wasPaused) vA.play().catch(() => {});
      });
      return true;
    }
    leaveWatching();
    return true;
  }
  return false;
}
function leaveWatching() {
  const c = cur;
  if (isVod(c) && isFinite(vA.duration) && vA.currentTime > 30) { const m = LS.get("pos", {}); m[c.url] = vA.currentTime > vA.duration - nearEnd() ? 0 : Math.floor(vA.currentTime); LS.set("pos", m); }
  document.body.classList.remove("watching");
  stopMain(); if (commCh) setComm(null);
  renderTVGrid();
  // من حلقة: نرجع لقائمة حلقات نفس المسلسل ونفس الموسم، وزر رجوع ثاني يرجع لكل المسلسلات
  if (c && c.kind === "episode" && c.ctx && c.ctx.series) { openSeries(c.ctx.series, c.ctx.sn, c.url); return; }
  setTimeout(() => { const t = [...$$("#tvGrid .tcard")].find(b => b.textContent.includes(c ? c.name : "")) || $("#tvGrid .tcard"); if (t) t.focus(); }, 30);
}
window.hadiBack = hadiBack;

// خانات الكتابة: سهم تحت/OK ينقل للخانة اللي بعدها بالترتيب، وآخر خانة تحفظ
function inputNav(e) {
  const k = e.key, el = e.target;
  if (el.tagName !== "INPUT" || !el.closest(".modal") || el.type === "file") return false;
  const ins = focusables(el.closest(".card")).filter(x => x.tagName === "INPUT" && x.type !== "file");
  const i = ins.indexOf(el);
  if (k === "ArrowUp" && i > 0) { ins[i - 1].focus(); return true; }
  if ((k === "ArrowDown" || k === "Enter") && i >= 0 && i < ins.length - 1) { ins[i + 1].focus(); return true; }
  if (k === "Enter") {
    if (["xsPass", "m3uUrl"].includes(el.id)) { $("#saveSrc").click(); return true; }
    if (el.id === "radioUrl") { $("#radioGo").click(); return true; }
    if (el.id === "pickSearch") { const f = $("#pickList .ch"); if (f) f.focus(); return true; }
  }
  if (k === "ArrowDown" && isTV()) { const n = el.closest(".card").querySelector(".actions button, #pickList .ch"); if (n) n.focus(); return true; }
  return false;
}

document.addEventListener("keydown", e => {
  const k = e.key, tag = e.target.tagName;
  if (inputNav(e)) { e.preventDefault(); return; }
  if (!isTV()) {
    if (tag === "INPUT" || tag === "SELECT") { if (k === "Escape") closeModals(); return; }
    if (isVod(cur) && !modalOpen()) {
      if (k === " ") { e.preventDefault(); vodToggle(); return; }
      if (k === "ArrowRight") { e.preventDefault(); vodSeek(10); return; }
      if (k === "ArrowLeft") { e.preventDefault(); vodSeek(-10); return; }
      if (k === "ArrowUp" || k === "ArrowDown") return;
    }
    if (k === "f" || k === "F") toggleFs();
    if (k === "r" || k === "R") replay();
    if (k === "l" || k === "L") goLive();
    if (k === "Escape") closeModals();
    if ((k === "ArrowDown" || k === "ArrowUp") && visible.length) { e.preventDefault(); zap(k === "ArrowDown" ? 1 : -1); }
    return;
  }
  const isBack = k === "Escape" || k === "GoBack" || k === "BrowserBack" || (k === "Backspace" && tag !== "INPUT");
  if (isBack) { e.preventDefault(); hadiBack(); return; }
  const watching = document.body.classList.contains("watching"), modal = $$(".modal").some(m => !m.hidden);
  // الأفلام والمسلسلات: OK إيقاف/تشغيل، يمين ويسار تقديم وتأخير 10 ثواني
  if (watching && !modal && isVod(cur)) {
    const onSeek = document.activeElement && document.activeElement.hasAttribute("data-seek");
    if (k === "MediaPlayPause" || (!ovShown() && (k === "Enter" || k === " "))) { e.preventDefault(); vodToggle(); showOv(); return; }
    if (k === "MediaFastForward") { vodSeek(30); showOv(); return; }
    if (k === "MediaRewind") { vodSeek(-30); showOv(); return; }
    if ((k === "ArrowRight" || k === "ArrowLeft") && (!ovShown() || onSeek)) {
      e.preventDefault(); vodSeek(k === "ArrowRight" ? 10 : -10); showOv(); const sk = $("#tvOv [data-seek]"); if (sk) sk.focus(); return;
    }
    if (!ovShown() && (k === "ArrowUp" || k === "ArrowDown")) { e.preventDefault(); showOv(); return; }
  }
  if (watching && !modal && !ovShown()) {
    if (k === "ArrowUp" || k === "ChannelUp" || k === "PageUp") { e.preventDefault(); zap(-1); return; }
    if (k === "ArrowDown" || k === "ChannelDown" || k === "PageDown") { e.preventDefault(); zap(1); return; }
    if (k === "MediaRewind") { replay(); return; }
    if (["Enter", "ArrowLeft", "ArrowRight", " ", "MediaPlayPause"].includes(k)) { e.preventDefault(); showOv(); return; }
  }
  if (watching && !modal) showOv();
  const dirs = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down" };
  if (dirs[k]) {
    if (tag === "INPUT" && (k === "ArrowLeft" || k === "ArrowRight") && e.target.type !== "range") return;
    if (move(dirs[k])) e.preventDefault();
  }
});

/* ================= البداية ================= */
// تحديث جديد: ننسى طرق التشغيل المحفوظة عشان القنوات تتجرب من جديد بالمكتبات الجديدة
const APP_VERSION = 10;
if (LS.get("ver", 0) !== APP_VERSION) { LS.set("eng", {}); LS.set("ver", APP_VERSION); }
buildSwatches();
applyLook();
setAll("[data-volname]", e => e.textContent = Math.round(VOL.v * 100) + "%");
setAll("[data-version]", e => e.textContent = `Hadi TV — نسخة ${APP_VERSION} · ${/HadiTV-TV/.test(navigator.userAgent) ? "تطبيق التلفزيون" : "نسخة المتصفح"}`);
setFx(FX.level);
setMode(mode);
loadSource().then(() => { if (isTV()) refocus(); });
