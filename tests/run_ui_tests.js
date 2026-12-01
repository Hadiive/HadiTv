// اختبارات Hadi TV الشاملة (Playwright + Chrome)
// التشغيل: node run_ui_tests.js [فلتر]
const { chromium } = require("playwright");
const fs = require("fs");

const APP = process.env.APP || "http://localhost:8765/";
const FS = "http://127.0.0.1:9100";
const FS_X = FS + "/xtream";
const SHOTS = process.env.SHOTS || "/tmp/shots";
fs.mkdirSync(SHOTS, { recursive: true });
const FILTER = process.argv[2] ? new RegExp(process.argv[2]) : null;
const CONC = +(process.env.CONC || 4);
let browser;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const uid = () => Math.random().toString(36).slice(2, 8);
const live = (sess, mode, ch) => `${FS}/live/${sess}/${mode}/${ch}/index.m3u8`;
const vod = ch => `${FS}/static/${ch}/vod.m3u8`;
const ts = (sess, mode, ch) => `${FS}/tslive/${sess}/${mode}/${ch}`;
const m3u = list => "#EXTM3U\n" + list.map(([n, u, g]) => `#EXTINF:-1 tvg-logo="" group-title="${g || "Sports"}",${n}\n${u}`).join("\n") + "\n";

async function open({ list, tv, ua, viewport, storage, query = "" } = {}) {
  const ctx = await browser.newContext({ viewport: viewport || { width: 1440, height: 900 }, userAgent: ua });
  const page = await ctx.newPage();
  page.errors = [];
  page.on("pageerror", e => page.errors.push(e.message));
  await page.route(/fonts\.googleapis|fonts\.gstatic|jsdelivr/, r => r.abort());
  await page.goto(APP + query);
  await page.evaluate(([list, tv, storage]) => {
    localStorage.clear();
    if (list) { localStorage.setItem("hadi.source", JSON.stringify({ type: "file" })); localStorage.setItem("hadi.fileText", JSON.stringify(list)); }
    if (tv !== undefined) localStorage.setItem("hadi.ui", JSON.stringify(tv ? "tv" : "pc"));
    for (const [k, v] of Object.entries(storage || {})) localStorage.setItem("hadi." + k, JSON.stringify(v));
  }, [list ? m3u(list) : null, tv, storage]);
  await page.reload();
  await page.waitForTimeout(800);
  page.close2 = () => ctx.close();
  return page;
}
const play = (page, i) => page.evaluate(i => playMain(channels[i]), i);
const state = page => page.evaluate(() => ({ t: vA.currentTime, paused: vA.paused, now: cur && cur.name, msg: document.querySelector("#centerMsg").textContent, toast: document.querySelector("#toast").textContent }));

// يراقب التشغيل N ثانية: كم تقدم وأطول توقف
async function watch(page, secs) {
  let prev = (await state(page)).t, adv = 0, stuck = 0, maxStuck = 0, pausedSecs = 0, names = new Set();
  for (let i = 0; i < secs; i++) {
    await sleep(1000);
    const s = await state(page); names.add(s.now);
    const d = s.t - prev; prev = s.t;
    // توقف مقصود (المزامنة توقف الصورة ثواني عشان تلحق المعلق) ما ينحسب تعليق
    if (d > 0.05 && d < 30) { adv += d; stuck = 0; } else if (d <= 0.05 && !s.paused) { stuck++; maxStuck = Math.max(maxStuck, stuck); }
    else if (s.paused) pausedSecs++;
  }
  return { adv, maxStuck, pausedSecs, names: [...names] };
}
async function waitPlaying(page, ms = 20000) {
  const t = Date.now();
  while (Date.now() - t < ms) { const s = await state(page); if (s.t > 0.5 && !s.paused) return true; await sleep(300); }
  return false;
}

// يوافق على نقل الرابط الاحتياطي لما يطلع السؤال
async function acceptBackups(p, ms) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await p.evaluate(() => !document.querySelector("#mAsk").hidden)) { await p.click("#askYes"); return true; }
    await sleep(500);
  }
  return false;
}
const T = [];
const test = (name, fn, opts = {}) => T.push({ name, fn, long: !!opts.long });

/* =============== التشغيل والتعليق =============== */
for (const [mode, minAdv, maxStuck] of [["ok", 37, 1], ["slow", 36, 2], ["flaky", 34, 3], ["drop", 30, 5]]) {
  test(`تشغيل HLS مباشر — ${mode}`, async (A) => {
    const s = uid(), p = await open({ list: [["Main", live(s, mode, "S")]] });
    await play(p, 0);
    A(await waitPlaying(p), "بدأ التشغيل");
    A(await p.evaluate(() => !!(engines.A && engines.A.unload)), "يستخدم البث الموحد من السيرفر (mpegts)");
    const w = await watch(p, 40);
    A(w.adv >= minAdv, `تقدم ${w.adv.toFixed(1)}ث من 40 (المطلوب ≥ ${minAdv})`);
    A(w.maxStuck <= maxStuck, `أطول توقف ${w.maxStuck}ث (المسموح ≤ ${maxStuck})`);
    A(!(await state(p)).msg.includes("ما اشتغلت"), "ما طلعت رسالة خطأ");
    A(!p.errors.length, "بدون أخطاء JS: " + p.errors.join(" | "));
    await p.close2();
  });
}
test("انقطاع السيرفر 8 ثواني (outage) ويرجع لحاله", async (A) => {
  const s = uid(), p = await open({ list: [["Main", live(s, "outage", "S")]] });
  await play(p, 0); A(await waitPlaying(p), "بدأ");
  const w = await watch(p, 55);
  A(w.adv >= 40, `تقدم ${w.adv.toFixed(1)}ث من 55`);
  const end = await watch(p, 5);
  A(end.adv >= 4, `يشتغل بعد الانقطاع (${end.adv.toFixed(1)}ث من 5)`);
  A(!p.errors.length, "بدون أخطاء JS");
  await p.close2();
}, { long: true });
test("البث يعلق نهائيًا → ينتقل للرابط الاحتياطي", async (A) => {
  const s = uid(), p = await open({ list: [["beIN Sports 1 HD", live(s, "stall", "S")], ["Other", live(s, "ok", "C")], ["beIN Sports 1 FHD", live(s, "ok", "S")]] });
  await play(p, 0); A(await waitPlaying(p), "بدأ");
  A(await acceptBackups(p, 70000), "سألني قبل ما ينقل للاحتياطي");
  let switched = false, t0 = Date.now();
  while (Date.now() - t0 < 75000) { const st = await state(p); if (st.now === "beIN Sports 1 FHD") { switched = true; break; } await sleep(1000); }
  A(switched, `انتقل للرابط الاحتياطي (بعد ${((Date.now() - t0) / 1000).toFixed(0)}ث)`);
  A(await waitPlaying(p, 20000), "الاحتياطي اشتغل");
  const w = await watch(p, 10);
  A(w.adv >= 8, `الاحتياطي يمشي (${w.adv.toFixed(1)}ث من 10)`);
  A(!w.names.includes("Other"), "ما راح لقناة غلط");
  await p.close2();
}, { long: true });
test("الاحتياطي يختار نفس الجودة ويتجنب 4K", async (A) => {
  const s = uid(), p = await open({ list: [["beIN Sports 1 FHD", live(s, "stall", "S")], ["beIN Sports 1 4K", live(s, "ok", "C")], ["beIN Sports 1 HD", live(s, "ok", "S")]] });
  await play(p, 0); A(await waitPlaying(p), "بدأ");
  const q = await (async () => { const t0 = Date.now(); while (Date.now() - t0 < 80000) { const v = await p.evaluate(() => document.querySelector("#mAsk").hidden ? "" : document.querySelector("#askText").textContent); if (v) return v; await sleep(500); } return ""; })();
  A(q.includes("beIN Sports 1 HD"), "السؤال فيه اسم الرابط: " + q);
  await p.click("#askYes");
  let now = ""; const t0 = Date.now();
  while (Date.now() - t0 < 90000) { now = (await state(p)).now; if (now !== "beIN Sports 1 FHD") break; await sleep(1000); }
  A(now === "beIN Sports 1 HD", "انتقل لـ HD مو 4K: " + now);
  await p.close2();
}, { long: true });
test("قناة H.265 بدون صورة → يجرب طريقة تشغيل ثانية ويحفظها", async (A) => {
  const p = await open({ list: [["HEVC Ch", vod("H")]] });
  await play(p, 0);
  let lvl = 0; const t0 = Date.now();
  while (Date.now() - t0 < 60000 && lvl < 1) { await sleep(1000); lvl = await p.evaluate(() => WD.engine); }
  A(lvl >= 1, "انتقل لطريقة تشغيل ثانية (المستوى " + lvl + ")");
  A(await p.evaluate(() => Object.values(JSON.parse(localStorage.getItem("hadi.eng") || "{}"))[0] >= 1), "انحفظت للقناة");
  A(!p.errors.length, "بدون أخطاء JS: " + p.errors.join(" | "));
  await p.close2();
});
test("رفض الاحتياطي → يبقى على نفس القناة ويكمل يحاول", async (A) => {
  const s = uid(), p = await open({ list: [["SSC 2 HD", live(s, "dead", "S")], ["SSC 2 FHD", live(s, "ok", "S")]] });
  await play(p, 0);
  let asked = false; for (let i = 0; i < 40 && !asked; i++) { await sleep(500); asked = await p.evaluate(() => !document.querySelector("#mAsk").hidden); }
  A(asked, "سألني");
  await p.click("#askNo"); await sleep(8000);
  A((await state(p)).now === "SSC 2 HD", "بقى على نفس القناة");
  A(await p.evaluate(() => document.querySelector("#mAsk").hidden), "ما رجع يسأل عن نفس الرابط");
  await p.close2();
});
test("تحسين الصورة (حدة) يرسم الفيديو فعليًا", async (A) => {
  const p = await open({ list: [["Main", vod("S720")]] });
  await play(p, 0); A(await waitPlaying(p), "بدأ"); await sleep(1500);
  await p.click("#advToggle"); await p.click("#fxModes button[data-fx='2']"); await sleep(1000);
  const r = await p.evaluate(() => {
    const ok = fxDraw(); const gl = FX.gl, cv = document.querySelector("#fx");
    const px = new Uint8Array(4); gl.readPixels(cv.width >> 1, cv.height >> 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    return { ok, on: document.body.classList.contains("fxon"), w: cv.width, h: cv.height, px: [...px], vis: getComputedStyle(cv).display };
  });
  A(r.ok && r.on && r.vis === "block", "الطبقة شغالة");
  A(r.px[1] > 20, "الصورة مرسومة (لون أخضر من الفيديو): " + r.px.join(","));
  A(r.w >= 900, "الرسم بدقة الشاشة (تكبير): " + r.w + "×" + r.h);
  await p.reload(); await sleep(800);
  A(await p.evaluate(() => FX.level === 2), "الإعداد انحفظ");
  A(!p.errors.length, "بدون أخطاء");
  await p.close2();
});
test("دوّر بث أوضح: يلقى نفس المباراة بجودة أعلى ويتجاهل مباراة ثانية", async (A) => {
  const s = uid(), p = await open({ list: [["beIN Sports 2", live(s, "ok", "S")], ["Movistar LaLiga", live(s, "ok", "C")], ["Cartoon Net", live(s, "ok", "T"), "Kids"], ["Sky Sports Main Event", live(s, "ok", "S720"), "UK"]] });
  await play(p, 0); A(await waitPlaying(p), "بدأ"); await sleep(1500);
  await p.evaluate(() => findBetter());
  let st = ""; const t0 = Date.now();
  while (Date.now() - t0 < 110000) { await sleep(2000); st = await p.textContent("#findStatus"); if (!(await p.evaluate(() => FIND.busy))) break; }
  const list = await p.$$eval("#findList .ch .nm", e => e.map(x => x.textContent));
  A(list.some(x => x.includes("Sky Sports") && x.includes("720p")), "لقى Sky Sports بـ 720p: " + list.join(" | "));
  A(!list.some(x => x.includes("Movistar")), "ما خلط مع المباراة الثانية");
  A(!list.some(x => x.includes("Cartoon")), "ما فحص قنوات غير رياضية");
  A(st.includes("أوضح"), "الحالة: " + st);
  await p.click("#findList .ch"); await sleep(1500);
  A((await state(p)).now === "Sky Sports Main Event", "انتقل للبث الأوضح");
  await p.close2();
}, { long: true });
test("رابط ميت → احتياطي فورًا", async (A) => {
  const s = uid(), p = await open({ list: [["SSC 1 HD", live(s, "dead", "S")], ["SSC 1 HD Backup", live(s, "ok", "S")]] });
  await play(p, 0);
  A(await acceptBackups(p, 20000), "سألني بالاسم");
  let ok = false; for (let i = 0; i < 25 && !ok; i++) { await sleep(1000); ok = (await state(p)).now === "SSC 1 HD Backup"; }
  A(ok, "انتقل للاحتياطي");
  A(await waitPlaying(p), "اشتغل");
  await p.close2();
});
test("رابط ميت بدون احتياطي → رسالة واضحة بدون تعليق للصفحة", async (A) => {
  const s = uid(), p = await open({ list: [["Lonely", live(s, "dead", "S")], ["Ok", live(s, "ok", "C")]] });
  await play(p, 0);
  let msg = ""; for (let i = 0; i < 25; i++) { await sleep(1000); msg = (await state(p)).msg; if (msg.includes("ما اشتغلت")) break; }
  A(msg.includes("ما اشتغلت"), "طلعت رسالة: " + msg);
  await play(p, 1); A(await waitPlaying(p), "القناة الثانية تشتغل بعدها عادي");
  await p.close2();
});
test("بث TS مستمر (mpegts) — طبيعي", async (A) => {
  const s = uid(), p = await open({ list: [["TS Main", ts(s, "ok", "S")]] });
  A(await p.evaluate(() => !!window.mpegts), "مكتبة mpegts محملة");
  await play(p, 0); A(await waitPlaying(p, 25000), "بدأ");
  const w = await watch(p, 40);
  A(w.adv >= 36, `تقدم ${w.adv.toFixed(1)}ث من 40`);
  A(w.maxStuck <= 2, `أطول توقف ${w.maxStuck}ث`);
  A(!p.errors.length, "بدون أخطاء JS: " + p.errors.join(" | "));
  await p.close2();
});
test("بث TS يعلق → احتياطي", async (A) => {
  const s = uid(), p = await open({ list: [["Alkass 1 HD", ts(s, "stall", "S")], ["Alkass 1 FHD", ts(s, "ok", "S")]] });
  await play(p, 0); A(await waitPlaying(p, 25000), "بدأ");
  A(await acceptBackups(p, 80000), "سألني");
  let ok = false, t0 = Date.now(); while (Date.now() - t0 < 30000 && !ok) { await sleep(1000); ok = (await state(p)).now === "Alkass 1 FHD"; if (process.env.DBG) console.log(await p.evaluate(() => [cur.name, WD.asking, WD.tries, WD.active, document.querySelector("#toast").textContent, document.querySelector("#mAsk").hidden, document.querySelector("#askTitle").textContent].join(" | "))); }
  A(ok, "انتقل للاحتياطي");
  A(await waitPlaying(p, 25000), "اشتغل");
  await p.close2();
}, { long: true });
test("تقليب سريع بين 15 قناة (ضغط)", async (A) => {
  const s = uid(), list = []; for (let i = 0; i < 15; i++) list.push(["Ch" + i, i % 3 ? live(s + i, "ok", "S") : vod(i % 2 ? "C" : "S")]);
  const p = await open({ list });
  for (let i = 0; i < 15; i++) { await play(p, i); await sleep(350); }
  A(await waitPlaying(p, 20000), "آخر قناة اشتغلت");
  const st = await state(p); A(st.now === "Ch14", "القناة الحالية صحيحة: " + st.now);
  A(!p.errors.length, "بدون أخطاء JS: " + p.errors.join(" | "));
  await p.close2();
});

/* =============== Xtream =============== */
test("Xtream: كلمة مرور غلط", async (A) => {
  const p = await open({ storage: { source: { type: "xtream", server: FS + "/xtream", user: "u", pass: "WRONG" } } });
  await sleep(2500);
  const t = await p.textContent("#channels");
  A(t.includes("غلط"), "رسالة واضحة: " + t.trim());
  await p.close2();
});
test("Xtream: دخول + فئات + تشغيل", async (A) => {
  const p = await open({ storage: { source: { type: "xtream", server: FS.replace("http://", "") + "/xtream/", user: "u", pass: "p" } } });
  await sleep(2500);
  const names = await p.evaluate(() => channels.map(c => c.name + "|" + c.group));
  A(names.length === 5, "5 قنوات: " + names.join(", "));
  A(names.includes("XT S|Sports") && names.includes("XT T|Tones"), "الفئات صحيحة");
  await p.click("#channels .ch"); A(await waitPlaying(p), "اشتغلت");
  await p.close2();
});
test("Xtream: لصق رابط get.php كامل في خانة السيرفر", async (A) => {
  const p = await open({ storage: { source: { type: "xtream", server: FS + "/xtream/get.php?username=u&password=p&type=m3u_plus&output=ts", user: "", pass: "" } } });
  await sleep(2500);
  A(await p.evaluate(() => channels.length) === 5, "القنوات تحملت: " + await p.textContent("#channels"));
  await p.close2();
});
test("Xtream: الـ API مقفل → يجيب القنوات من get.php", async (A) => {
  const p = await open({ storage: { source: { type: "xtream", server: FS + "/xtream2", user: "u", pass: "p" } } });
  await sleep(3000);
  const n = await p.evaluate(() => channels.map(c => c.name));
  A(n.length === 5 && !n.includes("Some Movie"), "5 قنوات مباشرة بدون أفلام: " + n.join(","));
  await play(p, 0); A(await waitPlaying(p), "تشتغل");
  await p.close2();
});
test("Xtream: سيرفر غلط → رسالة واضحة", async (A) => {
  const p = await open({ storage: { source: { type: "xtream", server: FS + "/nothing-here", user: "u", pass: "p" } } });
  await sleep(4000);
  const t = await p.textContent("#channels");
  A(t.includes("404") && t.includes("رابط السيرفر غلط"), "الرسالة: " + t.trim());
  await p.close2();
});
test("Xtream: الأفلام والمسلسلات ظاهرة وتشتغل، والفيلم يكمل من وين وقف", async (A) => {
  const p = await open({ storage: { source: { type: "xtream", server: FS + "/xtream", user: "u", pass: "p" } } });
  await sleep(3500);
  const secs = await p.$$eval(".side .secs .sec", e => e.map(x => x.textContent));
  A(secs.length === 3 && /أفلام \(3\)/.test(secs[1]) && /مسلسلات \(2\)/.test(secs[2]), "الأقسام: " + secs.join(" | "));
  A(await p.evaluate(() => channels.length) === 5, "القنوات المباشرة باقية");
  await p.click(".side .secs .sec:nth-child(2)"); await sleep(300);
  A((await p.textContent("#channels")).includes("Test Movie"), "الفيلم ظاهر");
  await p.click("#channels .ch"); A(await waitPlaying(p), "الفيلم اشتغل");
  await p.evaluate(() => { vA.currentTime = 50; }); await sleep(11500);
  const saved = await p.evaluate(() => Object.values(JSON.parse(localStorage.getItem("hadi.pos") || "{}"))[0]);
  A(saved >= 50, "انحفظ مكان المشاهدة: " + saved);
  await p.reload(); await sleep(3500);
  await p.click(".side .secs .sec:nth-child(2)"); await sleep(300); await p.click("#channels .ch"); await waitPlaying(p); await sleep(1500);
  A(await p.evaluate(() => vA.currentTime) >= 48, "كمّل من وين وقف: " + await p.evaluate(() => vA.currentTime.toFixed(0)));
  await p.click(".side .secs .sec:nth-child(3)"); await sleep(300);
  await p.click("#channels .ch"); await sleep(1500);
  const eps = await p.$$eval("#episodeList .ep", e => e.map(x => x.innerText.replace(/\s+/g, " ").trim()));
  A(eps.length === 2 && /الحلقة 1/.test(eps[0]) && /الحلقة 2/.test(eps[1]), "رقم الحلقة واضح: " + eps.join(" | "));
  A(/Pilot/.test(eps[0]) && !/Test Series/.test(eps[0]) && !/S01E01/.test(eps[0]), "العنوان بدون اسم المسلسل المكرر: " + eps[0]);
  A(!/Test Series/.test(eps[1]) && !/S01E02/.test(eps[1]), "حلقة بدون عنوان تطلع رقم بس: " + eps[1]);
  A((await p.$$("#seasonChips .chip")).length === 2, "موسمين");
  await p.click("#seasonChips .chip:nth-child(2)"); await sleep(300);
  A((await p.$$("#episodeList .ep")).length === 1, "الموسم الثاني");
  await p.click("#seasonChips .chip:nth-child(1)"); await sleep(300);
  await p.screenshot({ path: SHOTS + "/episodes.png" });
  await p.click("#seasonChips .chip:nth-child(2)"); await sleep(300);
  await p.click("#episodeList .ep"); A(await waitPlaying(p), "الحلقة اشتغلت");
  A(await p.evaluate(() => document.querySelector("#liveBadge").hidden), "ما يكتب 'مباشر' على الحلقة");
  A(!p.errors.length, "بدون أخطاء: " + p.errors.join(" | "));
  await p.close2();
});
test("مشغل الأفلام: بدون أزرار المباريات، وفيه تقديم وتأخير وإيقاف", async (A) => {
  const p = await open({ storage: { source: { type: "xtream", server: FS + "/xtream", user: "u", pass: "p" } } });
  await sleep(3500);
  await p.evaluate(() => setSection("movie")); await sleep(300);
  await p.click("#channels .ch"); A(await waitPlaying(p), "الفيلم اشتغل"); await sleep(1500);
  const vis = await p.evaluate(() => ({ vod: document.body.classList.contains("vod"), bar: getComputedStyle(document.querySelector(".bar")).display, vodpc: getComputedStyle(document.querySelector(".vodpc")).display, adv: getComputedStyle(document.querySelector("#advToggle")).display }));
  A(vis.vod && vis.bar === "none" && vis.adv === "none", "أزرار الجمهور والمعلق مخفية: " + JSON.stringify(vis));
  A(vis.vodpc !== "none", "أزرار الفيلم ظاهرة");
  const t0 = await p.evaluate(() => vA.currentTime);
  await p.keyboard.press("ArrowRight"); await sleep(600);
  const t1 = await p.evaluate(() => vA.currentTime);
  A(t1 - t0 >= 9, `سهم يمين قدّم ${(t1 - t0).toFixed(1)}ث`);
  await p.keyboard.press("ArrowLeft"); await sleep(600);
  A(Math.abs(await p.evaluate(() => vA.currentTime) - t1) >= 8, "سهم يسار أخّر");
  await p.keyboard.press(" "); await sleep(400);
  A(await p.evaluate(() => vA.paused), "مسطرة = إيقاف");
  A((await p.textContent(".vodpc [data-playbtn]")).includes("تشغيل"), "الزر صار تشغيل");
  await p.keyboard.press(" "); await sleep(600);
  A(!(await p.evaluate(() => vA.paused)), "مسطرة = تشغيل");
  const tm = await p.textContent(".vodpc [data-tdur]"); A(/1:3\d/.test(tm), "مدة الفيلم ظاهرة: " + tm);
  A(await p.evaluate(() => Math.abs(G.ambA ? G.ambA.gain.value - 1 : 0) < 0.01), "الصوت طبيعي بدون فصل");
  await p.screenshot({ path: SHOTS + "/vod_pc.png" });
  A(!p.errors.length, "بدون أخطاء: " + p.errors.join(" | "));
  await p.close2();
});
test("مشغل المسلسلات بالريموت: تقديم بالأسهم، OK إيقاف، الحلقة التالية تلقائي", async (A) => {
  const p = await open({ viewport: { width: 1920, height: 1080 }, query: "?tv=1", storage: { source: { type: "xtream", server: FS + "/xtream", user: "u", pass: "p" } } });
  await sleep(3500);
  await p.evaluate(() => setSection("series")); await sleep(300);
  await p.click("#tvGrid .tcard"); await sleep(1500);
  await p.keyboard.press("Enter"); A(await waitPlaying(p), "الحلقة 1 اشتغلت");
  await p.keyboard.press("Escape"); await sleep(400);   // نخفي الشريط
  const t0 = await p.evaluate(() => vA.currentTime);
  await p.keyboard.press("ArrowRight"); await sleep(600);
  A(await p.evaluate(() => vA.currentTime) - t0 >= 9, "يمين = تقديم 10");
  A(await p.evaluate(() => document.querySelector("#tvOv").classList.contains("show")), "الشريط ظهر مع التقديم");
  A(await p.evaluate(() => document.activeElement.hasAttribute("data-seek")), "التركيز على شريط الوقت");
  await p.keyboard.press("ArrowLeft"); await sleep(500);
  A(await p.evaluate(() => vA.currentTime) - t0 < 3, "يسار = تأخير");
  await p.keyboard.press("Escape"); await sleep(300);
  const n1 = await p.evaluate(() => cur.name);
  await p.keyboard.press("ArrowDown"); await sleep(400);
  A(await p.evaluate(() => cur.name) === n1, "سهم تحت ما يقلب قناة في المسلسل");
  await p.keyboard.press("Escape"); await sleep(300);
  await p.keyboard.press("Enter"); await sleep(400);
  A(await p.evaluate(() => vA.paused), "OK = إيقاف");
  A(!(await p.evaluate(() => getComputedStyle(document.querySelector("#tvOv [data-nextep]")).display === "none")), "زر الحلقة التالية ظاهر");
  await p.screenshot({ path: SHOTS + "/vod_tv.png" });
  await p.evaluate(() => { vA.play(); vA.currentTime = vA.duration - 1.5; }); await sleep(9000);
  A(/الحلقة 2/.test(await p.evaluate(() => cur.name)), "الحلقة التالية اشتغلت لحالها: " + await p.evaluate(() => cur.name));
  A(!p.errors.length, "بدون أخطاء: " + p.errors.join(" | "));
  await p.close2();
});
test("تخطي المقدمة: يتعلمها من حلقتين ويتخطاها بالثالثة تلقائي", async (A) => {
  const p = await open({ storage: { source: { type: "xtream", server: FS + "/xtream", user: "u", pass: "p" } } });
  await sleep(3500);
  const playEp = async (season, idx) => {
    await p.evaluate(s => openSeries(LIB.series[0], s), String(season)); await sleep(1200);
    await p.evaluate(i => document.querySelectorAll("#episodeList .ep")[i].click(), idx);
    await waitPlaying(p);
  };
  await playEp(1, 0); await sleep(42000);                       // الحلقة 1: المقدمة 8→33
  A(await p.evaluate(() => !!JSON.parse(localStorage.getItem("hadi.intro:Test Series") || "null")), "حفظ بصمة الحلقة الأولى");
  if (process.env.DBG) console.log("ep1", await p.evaluate(() => ({ n: INTRO.codes.length, base: INTRO.base, t: vA.currentTime, ref: (INTRO.prof || JSON.parse(localStorage.getItem("hadi.intro:Test Series") || "{}")).ref?.length })));
  await playEp(1, 1);
  for (let k = 0; k < 8; k++) { await sleep(5000); if (process.env.DBG) console.log("ep2", await p.evaluate(() => ({ n: INTRO.codes.length, base: INTRO.base, t: vA.currentTime, m: INTRO.match, lc: INTRO.lastCheck }))); }
  const prof = await p.evaluate(() => JSON.parse(localStorage.getItem("hadi.intro:Test Series") || "{}"));
  if (process.env.DBG) console.log("PROF", prof.introSec, prof.intro?.length);
  A(prof.intro && prof.introSec >= 21 && prof.introSec <= 28, "تعلم المقدمة: طولها " + prof.introSec + "ث (الحقيقي 25)");
  await p.evaluate(() => setAutoSkip(true));
  await playEp(2, 0);                                           // الحلقة 3: المقدمة 12→37
  let jumped = null, prevT = 0; const t0 = Date.now();
  while (Date.now() - t0 < 35000) { await sleep(400); const t = await p.evaluate(() => vA.currentTime); if (t - prevT > 4) { jumped = (Date.now() - t0) / 1000; break; } prevT = t; }
  A(jumped !== null && jumped < 24, `تخطى المقدمة لحاله بعد ${jumped}ث من بداية الحلقة (المقدمة تبدأ عند 12ث)`);
  const now = await p.evaluate(() => vA.currentTime);
  if (process.env.DBG) console.log("DET", await p.evaluate(() => INTRO.dbg));
  A(now >= 35 && now <= 40, "وصل لنهاية المقدمة بالضبط تقريبًا: " + now.toFixed(1) + " (النهاية 37)");
  A(!p.errors.length, "بدون أخطاء: " + p.errors.join(" | "));
  await p.close2();
}, { long: true });
test("الطلوع من الحلقة: يسأل، ويرجعك لحلقات المسلسل، ورجوع ثاني للقائمة", async (A) => {
  const p = await open({ viewport: { width: 1920, height: 1080 }, query: "?tv=1", storage: { source: { type: "xtream", server: FS + "/xtream", user: "u", pass: "p" } } });
  await sleep(3500);
  await p.evaluate(() => setSection("series")); await sleep(300);
  await p.click("#tvGrid .tcard"); await sleep(1500);
  await p.keyboard.press("Enter"); await waitPlaying(p);
  await p.keyboard.press("Escape"); await sleep(300);   // يخفي الشريط
  await p.keyboard.press("Escape"); await sleep(400);
  A(await p.evaluate(() => !document.querySelector("#mAsk").hidden && document.querySelector("#askTitle").textContent.includes("متأكد")), "سألني: متأكد تبي تطلع؟");
  A(await p.evaluate(() => vA.paused), "وقف الحلقة وهو يسأل");
  await p.keyboard.press("Escape"); await sleep(400);
  A(await p.evaluate(() => document.body.classList.contains("watching") && !vA.paused), "رجوع = كمّل المشاهدة");
  for (let i = 0; i < 3 && await p.evaluate(() => document.querySelector("#mAsk").hidden); i++) { await p.keyboard.press("Escape"); await sleep(400); }
  await p.click("#askYes"); await sleep(1500);
  A(await p.evaluate(() => !document.body.classList.contains("watching") && !document.querySelector("#mSeries").hidden), "طلع لقائمة حلقات المسلسل");
  await p.keyboard.press("Escape"); await sleep(400);
  A(await p.evaluate(() => document.querySelector("#mSeries").hidden && !!document.activeElement.closest("#tvHome")), "رجوع ثاني = قائمة المسلسلات");
  A(await p.evaluate(() => ![...document.querySelectorAll("[data-vodonly], .vodctl, .vodpc")].some(e => e.offsetParent !== null)), "أزرار المشغل (تخطي المقدمة…) مختفية بالشاشة الرئيسية");
  A(await p.evaluate(() => !document.body.classList.contains("vod") && !WD.active), "ما فيه شي شغال بالخلفية");
  A(!p.errors.length, "بدون أخطاء");
  await p.close2();
});
test("ما يطلع تنبيه 'القناة علّقت' وانت مو داخل قناة (فتح التطبيق + التنقل بالمسلسلات)", async (A) => {
  const s = uid(), url = live(s, "dead", "S");
  const p = await open({ viewport: { width: 1920, height: 1080 }, query: "?tv=1", list: [["SSC 1 HD", url], ["SSC 1 FHD", live(s, "dead", "S")]], storage: { last: url } });
  let msgs = [];
  const watchMsgs = async (secs) => { for (let i = 0; i < secs; i++) { await sleep(1000); const m = await p.evaluate(() => [document.querySelector("#mAsk").hidden ? "" : document.querySelector("#askTitle").textContent, document.querySelector("#toast").classList.contains("show") ? document.querySelector("#toast").textContent : ""].filter(Boolean)); msgs.push(...m); } };
  await watchMsgs(26);
  A(!msgs.some(m => /علّقت|نعيد|طريقة تشغيل/.test(m)), "فتح التطبيق وآخر قناة محفوظة: بدون تنبيهات (" + [...new Set(msgs)].join(" | ") + ")");
  A(await p.evaluate(() => !vA.getAttribute("src") && !engines.A), "وما شغّل القناة بالخلفية");
  // تشغيل قناة ما تشتغل وبعدين الطلوع منها قبل ما تبدأ، والتنقل بالقوائم
  await p.evaluate(() => playMain(channels[0])); await sleep(3000);
  await p.evaluate(() => hadiBack()); await sleep(300); await p.evaluate(() => { if (document.body.classList.contains("watching")) hadiBack(); });
  await sleep(500);
  A(await p.evaluate(() => !document.body.classList.contains("watching")), "طلع من القناة");
  await p.evaluate(() => setSection("series")); msgs = [];
  await watchMsgs(30);
  A(!msgs.some(m => /علّقت|نعيد|طريقة تشغيل|ما اشتغلت/.test(m)), "بعد الطلوع وانا بالمسلسلات: بدون تنبيهات (" + [...new Set(msgs)].join(" | ") + ")");
  A(await p.evaluate(() => !vA.getAttribute("src") && !engines.A && !WD.active), "ولا رجع شغّل القناة بالخلفية");
  A(!p.errors.length, "بدون أخطاء: " + p.errors.join(" | "));
  await p.close2();
}, { long: true });
test("فيلم كبير (أكبر من 40MB) يشتغل بصورة وصوت ويقدر يقدّم فيه", async (A) => {
  const p = await open({ viewport: { width: 1920, height: 1080 }, query: "?tv=1", storage: { source: { type: "xtream", server: FS + "/xtream", user: "u", pass: "p" } } });
  await sleep(3500);
  await p.evaluate(() => playMain(LIB.movie.find(m => m.name === "Big Movie")));
  A(await waitPlaying(p), "بدأ");
  await sleep(3000);
  const r = await p.evaluate(() => ({ w: vA.videoWidth, t: vA.currentTime, d: vA.duration }));
  A(r.w > 0 && r.t > 1, `فيه صورة (${r.w}px) والوقت يمشي ${r.t.toFixed(1)}`);
  A(Math.abs(r.d - 100) < 2, "يعرف طول الفيلم: " + r.d);
  const sp = await spectrum(p, 10); A(sp.all > 0.005, `فيه صوت (${sp.all.toFixed(3)})`);
  await p.evaluate(() => { vA.currentTime = 70; }); await sleep(3000);
  const t2 = await p.evaluate(() => vA.currentTime);
  A(t2 > 70 && t2 < 76 && !(await p.evaluate(() => vA.paused)), "قدّم لثانية 70 وكمّل: " + t2.toFixed(1));
  A(!p.errors.length, "بدون أخطاء: " + p.errors.join(" | "));
  await p.close2();
});
test("تحذير المحتوى للكبار قبل تشغيل الفيلم أو الحلقة", async (A) => {
  const p = await open({ storage: { source: { type: "xtream", server: FS + "/xtream", user: "u", pass: "p" } } });
  await sleep(3500);
  const askOpen = () => p.evaluate(() => !document.querySelector("#mAsk").hidden);
  await p.evaluate(() => playMain(LIB.movie.find(m => m.name === "Test Movie"))); await waitPlaying(p);
  A(!(await askOpen()), "فيلم عادي (PG-13) يشتغل بدون تحذير");
  await p.evaluate(() => playMain(LIB.movie.find(m => m.name === "Night Movie"))); await sleep(1500);
  A(await askOpen() && (await p.evaluate(() => document.querySelector("#askText").textContent)).includes("R"), "فيلم R: طلع التحذير مع السبب");
  A(await p.evaluate(() => document.activeElement.id === "askNo"), "المؤشر على رجوع (مو على شغّل)");
  A(await p.evaluate(() => cur.name === "Test Movie"), "ما شغّل شي قبل الموافقة");
  await p.click("#askNo"); await sleep(800);
  A(await p.evaluate(() => cur.name === "Test Movie"), "رجوع = ما يشغّله");
  await p.evaluate(() => playMain(LIB.movie.find(m => m.name === "Night Movie"))); await sleep(1500);
  await p.click("#askYes"); await waitPlaying(p);
  A(await p.evaluate(() => cur.name === "Night Movie"), "شغّل = يشتغل");
  await p.evaluate(() => openSeries(LIB.series.find(s => s.name === "Hot Show"))); await sleep(1200);
  await p.evaluate(() => document.querySelectorAll("#episodeList .ep")[0].click()); await sleep(1000);
  A(await askOpen() && (await p.evaluate(() => document.querySelector("#askText").textContent)).includes("+18"), "مسلسل من قسم +18: تحذير قبل الحلقة");
  await p.click("#askYes"); await waitPlaying(p);
  await p.evaluate(() => playMain(nextEpisode(cur))); await sleep(1000);
  A(!(await askOpen()) && await p.evaluate(() => cur.name.includes("الحلقة 2")), "الحلقة الجاية من نفس المسلسل ما يسأل مرة ثانية");
  await p.evaluate(() => openSeries(LIB.series.find(s => s.name === "Test Series"))); await sleep(1200);
  await p.evaluate(() => document.querySelectorAll("#episodeList .ep")[0].click()); await sleep(1000);
  A(!(await askOpen()), "مسلسل عادي بدون تحذير");
  A(!p.errors.length, "بدون أخطاء: " + p.errors.join(" | "));
  await p.close2();
});
test("الصوت وأوضاع الصورة الجديدة في مشغل الأفلام", async (A) => {
  const p = await open({ storage: { source: { type: "xtream", server: FS + "/xtream", user: "u", pass: "p" } } });
  await sleep(3500);
  await p.evaluate(() => setSection("movie")); await sleep(300);
  await p.click("#channels .ch"); await waitPlaying(p); await sleep(1500);
  await p.click(".vodpc [data-act=volDown]"); await p.click(".vodpc [data-act=volDown]"); await sleep(300);
  A(Math.abs(await p.evaluate(() => G.master.gain.value) - 0.8) < 0.02, "خفض الصوت 80%");
  await p.click(".vodpc [data-act=mute]"); await sleep(300);
  A(await p.evaluate(() => G.master.gain.value) < 0.01, "كتم");
  await p.click(".vodpc [data-act=mute]"); await sleep(300);
  A(Math.abs(await p.evaluate(() => G.master.gain.value) - 0.8) < 0.02, "رجع الصوت");
  for (let i = 3; i <= 5; i++) {
    const r = await p.evaluate(i => { setFx(i); const ok = fxDraw(); const gl = FX.gl, cv = document.querySelector("#fx"); const px = new Uint8Array(4); gl.readPixels(cv.width >> 1, cv.height >> 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); return { ok, px: [...px], name: FX.names[i] }; }, i);
    A(r.ok && r.px[0] + r.px[1] + r.px[2] > 20, `وضع ${r.name} يرسم الصورة: ${r.px.join(",")}`);
  }
  await p.evaluate(() => setFx(0));
  A(!p.errors.length, "بدون أخطاء");
  await p.close2();
});
test("ملف M3U فيه أفلام ومسلسلات: تنفرز في أقسامها", async (A) => {
  const list = [["Live 1", vod("S")], ["Movie A", FS + "/xtream/movie/u/p/201.mp4", "Movies"], ["Show S01E01", FS + "/xtream/series/u/p/401.mp4", "Shows"]];
  const p = await open({ list });
  A(await p.evaluate(() => [LIB.live.length, LIB.movie.length, LIB.series.length].join()) === "1,1,1", "الفرز صحيح");
  await p.click(".side .secs .sec:nth-child(3)"); await sleep(300);
  await p.click("#channels .ch"); A(await waitPlaying(p), "حلقة من M3U تشتغل مباشرة");
  await p.close2();
});
test("Xtream بدون HLS → يجرب .ts تلقائي", async (A) => {
  const p = await open({ storage: { source: { type: "xtream", server: FS + "/xtream", user: "u2", pass: "p" } } });
  await sleep(2500);
  await play(p, 0);
  A(await waitPlaying(p, 30000), "اشتغلت عن طريق .ts");
  await p.close2();
});

/* =============== المزامنة =============== */
for (const [ch, d] of [["B0p4", 0.4], ["B3", 3], ["B12", 12], ["Bm2", -2], ["Bm8", -8]]) {
  test(`مزامنة المعلق — فرق ${d}ث`, async (A) => {
    const p = await open({ list: [["Main", vod("S")], ["Comm", vod(ch)]] });
    await play(p, 0); A(await waitPlaying(p), "بدأ");
    await p.evaluate(() => setComm(channels[1]));
    let ok = false; const t0 = Date.now();
    while (Date.now() - t0 < 75000) { await sleep(1000); ok = await p.evaluate(() => SY.ok && !SY.busy); if (ok) break; }
    const took = ((Date.now() - t0) / 1000).toFixed(0);
    A(ok, `تزامن خلال ${took}ث`);
    await sleep(1500);
    const diff = await p.evaluate(() => vB.currentTime - G.delayB.delayTime.value - vA.currentTime);
    A(Math.abs(diff - d) < 0.15, `الفرق الحقيقي بعد المزامنة ${diff.toFixed(3)} (المطلوب ${d} ± 0.15)`);
    const status = await p.textContent("[data-synctext]");
    A(status.includes("متزامن"), "الحالة: " + status);
    await p.close2();
  }, { long: true });
}
test("المزامنة ما تتلخبط مع مباراة ثانية", async (A) => {
  const p = await open({ list: [["Main", vod("S")], ["OtherMatch", vod("C")]] });
  await play(p, 0); await waitPlaying(p);
  await p.evaluate(() => setComm(channels[1]));
  // نقيس التغيير عن الفرق اللي بدأ فيه (القناة الثانية طبيعي تبدأ متأخرة شوي)
  await sleep(4000); const off = () => p.evaluate(() => vB.currentTime - G.delayB.delayTime.value - vA.currentTime);
  const base = await off();
  await sleep(46000);
  const diff = (await off()) - base;
  A(Math.abs(diff) < 1.0, `ما سوى تعديل كبير غلط (الفرق ${diff.toFixed(2)})`);
  const st = await p.textContent("[data-synctext]");
  A(!st.includes("متزامن"), "ما ادعى إنه متزامن: " + st);
  await p.close2();
}, { long: true });
test("مزامنة قنوات مونو (فرق 2ث)", async (A) => {
  const p = await open({ list: [["Mono", vod("M")], ["Mono2", vod("MB2")]] });
  await play(p, 0); await waitPlaying(p);
  await p.evaluate(() => setComm(channels[1]));
  let ok = false; for (let i = 0; i < 70 && !ok; i++) { await sleep(1000); ok = await p.evaluate(() => SY.ok && !SY.busy); }
  A(ok, "تزامن");
  await sleep(1500);
  const diff = await p.evaluate(() => vB.currentTime - G.delayB.delayTime.value - vA.currentTime);
  A(Math.abs(diff - 2) < 0.2, `الفرق ${diff.toFixed(3)} (المطلوب 2 ± 0.2)`);
  await p.close2();
}, { long: true });
test("مزامنة على بث مباشر + تبقى ثابتة 90 ثانية", async (A) => {
  const s = uid(), p = await open({ list: [["Main", live(s, "ok", "S")], ["Comm", live(s, "ok", "B3")]] });
  await play(p, 0); await waitPlaying(p);
  await p.evaluate(() => setComm(channels[1]));
  let ok = false; for (let i = 0; i < 80 && !ok; i++) { await sleep(1000); ok = await p.evaluate(() => SY.ok && !SY.busy); }
  A(ok, "تزامن");
  await sleep(90000);
  // فحص مستقل: نقيس الفرق الحالي من الصوت مباشرة
  const r = await p.evaluate(() => { const m = measure(); return m && { lag: m.lag, conf: m.conf }; });
  A(r && Math.abs(r.lag) < 0.12 && r.conf > 7, "الفرق بعد 90ث: " + JSON.stringify(r));
  const w = await watch(p, 5); A(w.adv >= 4, "لا زال يشتغل");
  await p.close2();
}, { long: true });

/* =============== الصوت =============== */
async function spectrum(p, N = 20) {
  return p.evaluate(async (N) => {
    if (!window.__an) {
      const sp = ctx.createChannelSplitter(2), aL = ctx.createAnalyser(), aR = ctx.createAnalyser(), side = ctx.createAnalyser();
      [aL, aR, side].forEach(a => { a.fftSize = 8192; a.smoothingTimeConstant = 0; });
      const gL = ctx.createGain(), gR = ctx.createGain(); gR.gain.value = -1;
      G.breakG.connect(sp); sp.connect(aL, 0); sp.connect(aR, 1); sp.connect(gL, 0); sp.connect(gR, 1); gL.connect(side); gR.connect(side);
      window.__an = { aL, aR, side };
    }
    const { aL, side } = window.__an, bin = f => Math.round(f / (ctx.sampleRate / 8192));
    const acc = { f1000: 0, f1500: 0, side: 0, all: 0 }, buf = new Float32Array(4096), tbuf = new Float32Array(8192);
    for (let i = 0; i < N; i++) {
      aL.getFloatFrequencyData(buf);
      const pk = f => { let m = -200; for (let k = bin(f) - 2; k <= bin(f) + 2; k++) m = Math.max(m, buf[k]); return m; };
      acc.f1000 += pk(1000) / N; acc.f1500 += pk(1500) / N;
      side.getFloatTimeDomainData(tbuf); let s = 0; for (const v of tbuf) s += v * v; acc.side += Math.sqrt(s / tbuf.length) / N;
      aL.getFloatTimeDomainData(tbuf); s = 0; for (const v of tbuf) s += v * v; acc.all += Math.sqrt(s / tbuf.length) / N;
      await new Promise(r => setTimeout(r, 100));
    }
    return acc;
  }, N);
}
const db = x => 20 * Math.log10(Math.max(x, 1e-9));
test("فصل الصوت: خفض المعلق والجمهور يشتغل فعليًا", async (A) => {
  const p = await open({ list: [["Tone", vod("T")], ["ToneB", vod("TB")]] });
  await play(p, 0); await waitPlaying(p); await sleep(2000);
  const base = await spectrum(p);
  await p.evaluate(() => { document.querySelector("#comm").value = 0; applyMix(); }); await sleep(1200);
  const noComm = await spectrum(p);
  A(base.f1000 - noComm.f1000 >= 20, `المعلق نزل ${(base.f1000 - noComm.f1000).toFixed(1)} dB (المطلوب ≥ 20)`);
  A(db(noComm.side) - db(base.side) > -2, "صوت الجمهور باقي");
  await p.evaluate(() => { document.querySelector("#comm").value = 100; document.querySelector("#crowd").value = 0; applyMix(); }); await sleep(1200);
  const noCrowd = await spectrum(p);
  A(db(base.side) - db(noCrowd.side) >= 20, `الجمهور نزل ${(db(base.side) - db(noCrowd.side)).toFixed(1)} dB (المطلوب ≥ 20)`);
  A(noCrowd.f1000 >= base.f1000 - 3, `المعلق ما نقص (${base.f1000.toFixed(1)} → ${noCrowd.f1000.toFixed(1)} dB)`);
  await p.evaluate(() => { document.querySelector("#crowd").value = 300; applyMix(); }); await sleep(1200);
  const loud = await spectrum(p);
  A(db(loud.side) - db(base.side) >= 6, `رفع الجمهور زاد ${(db(loud.side) - db(base.side)).toFixed(1)} dB`);
  A(loud.all < 1.0, "ما فيه تشويه/clipping");
  await p.close2();
});
test("المعلق صفر = صفر فعلًا (حتى لو المعلق مايل لجهة)", async (A) => {
  const p = await open({ list: [["Panned", vod("P")]] });
  await play(p, 0); await waitPlaying(p); await sleep(6000);
  A(await p.evaluate(() => !!G.useSep), "الفصل المتقدم شغال");
  const base = await spectrum(p);
  await p.evaluate(() => { document.querySelector("#comm").value = 0; applyMix(); }); await sleep(1500);
  const off = await spectrum(p);
  A(base.f1000 - off.f1000 >= 35, `المعلق نزل ${(base.f1000 - off.f1000).toFixed(1)} dB (المطلوب ≥ 35 — يعني ما يتسمع)`);
  A(db(off.all) > db(base.all) - 8, "صوت الجمهور باقي");
  await p.evaluate(() => { document.querySelector("#comm").value = 100; applyMix(); }); await sleep(1500);
  const back = await spectrum(p);
  A(back.f1000 >= base.f1000 - 3, `رجّعته 100% ورجع المعلق (${base.f1000.toFixed(1)} → ${back.f1000.toFixed(1)} dB)`);
  A(!p.errors.length, "بدون أخطاء");
  await p.close2();
});
test("المعلق صفر مع صدى أستوديو (أصعب حالة) — ما يتسمع", async (A) => {
  const p = await open({ list: [["Reverb", vod("PR")]] });
  await play(p, 0); await waitPlaying(p); await sleep(3000);
  const base = await spectrum(p, 80);
  await p.evaluate(() => { document.querySelector("#comm").value = 0; applyMix(); }); await sleep(1500);
  const off = await spectrum(p, 80);
  const drop = db(base.all) - db(off.all);
  A(drop >= 30, `صوت المعلق (مع الصدى) نزل ${drop.toFixed(1)} dB (المطلوب ≥ 30)`);
  await p.close2();
});
test("تبديل المعلق: صوت معلق القناة الثانية بدل الأول", async (A) => {
  const p = await open({ list: [["Tone", vod("T")], ["ToneB", vod("TB")]] });
  await play(p, 0); await waitPlaying(p); await sleep(1500);
  const before = await spectrum(p);
  await p.evaluate(() => setComm(channels[1])); await sleep(4000);
  const after = await spectrum(p);
  A(before.f1000 - after.f1000 >= 20, `معلق القناة الأولى راح (${(before.f1000 - after.f1000).toFixed(1)} dB)`);
  A(after.f1500 - before.f1500 >= 20, `معلق القناة الثانية موجود (+${(after.f1500 - before.f1500).toFixed(1)} dB)`);
  await p.evaluate(() => setComm(null)); await sleep(2000);
  const back = await spectrum(p);
  A(back.f1000 >= before.f1000 - 3 && back.f1500 <= after.f1500 - 25, `الرجوع لنفس القناة رجع المعلق الأصلي (1000Hz: ${before.f1000.toFixed(1)} → ${back.f1000.toFixed(1)}، 1500Hz: ${before.f1500.toFixed(1)} → ${back.f1500.toFixed(1)})`);
  await p.close2();
});
test("أوضاع الصوت الأربعة بدون أخطاء ولا clipping", async (A) => {
  const p = await open({ list: [["Main", vod("S")]] });
  await play(p, 0); await waitPlaying(p);
  for (const m of ["surround", "cinema", "night", "stereo"]) {
    await p.click(`#modes button[data-m=${m}]`); await sleep(1200);
    const s = await spectrum(p);
    A(s.all > 0.005 && s.all < 1.0, `${m}: مستوى ${s.all.toFixed(3)}`);
  }
  A(!p.errors.length, "بدون أخطاء");
  await p.close2();
});
test("الاستراحة: الصوت يخف ويرجع + لقطة الهدف", async (A) => {
  const p = await open({ list: [["Main", vod("S")]] });
  await play(p, 0); await waitPlaying(p);
  let hlAt = null, brOn = null, brOff = null; const t0 = Date.now();
  while (Date.now() - t0 < 235000) {
    await sleep(1000);
    const st = await p.evaluate(() => ({ t: vA.currentTime, hl: document.querySelectorAll(".stage > [data-hl] button").length, br: BR.on, g: G.breakG.gain.value }));
    if (st.hl && hlAt === null) hlAt = st.t;
    if (st.br && brOn === null) brOn = st.t;
    if (brOn !== null && !st.br && brOff === null) brOff = st.t;
    if (st.t > 225) break;
  }
  A(hlAt !== null && hlAt >= 40 && hlAt <= 52, `لقطة الهدف (40ث) انحفظت عند ${hlAt && hlAt.toFixed(1)}ث`);
  const nHl = await p.evaluate(() => document.querySelectorAll(".stage > [data-hl] button").length);
  A(nHl <= 3, `ما فيه لقطات وهمية كثير (${nHl})`);
  A(brOn !== null && brOn >= 130 && brOn <= 155, `خفض الصوت بدأ عند ${brOn && brOn.toFixed(0)}ث (الاستراحة تبدأ 130)`);
  A(brOff !== null && brOff >= 210 && brOff <= 222, `رجع الصوت عند ${brOff && brOff.toFixed(0)}ث (المباراة ترجع 210)`);
  // زر اللقطة يرجع للوقت الصحيح
  await p.click(".stage > [data-hl] button"); await sleep(800);
  const t = await p.evaluate(() => vA.currentTime);
  A(Math.abs(t - (hlAt - 14)) < 3, `زر اللقطة رجع لـ ${t.toFixed(1)}ث`);
  await p.close2();
}, { long: true });
test("إعادة 10 ثواني والرجوع للمباشر (TS)", async (A) => {
  const s = uid(), p = await open({ list: [["Main", ts(s, "ok", "S")]] });
  await play(p, 0); await waitPlaying(p); await sleep(15000);
  const t1 = await p.evaluate(() => vA.currentTime);
  await p.click("#btnReplay"); await sleep(1500);
  const t2 = await p.evaluate(() => vA.currentTime);
  A(t1 - t2 > 7 && t1 - t2 < 12, `رجع ${(t1 - t2).toFixed(1)}ث`);
  A(await waitPlaying(p), "كمل تشغيل بعد الإعادة");
  await p.evaluate(() => goLive()); await sleep(1500);
  const b = await p.evaluate(() => behindLive());
  A(b < 4, `رجع للمباشر (متأخر ${b.toFixed(1)}ث)`);
  await p.close2();
});
test("إعادة 10 ثواني على بث HLS مباشر", async (A) => {
  const s = uid(), p = await open({ list: [["Main", live(s, "ok", "S")]] });
  await play(p, 0); await waitPlaying(p); await sleep(15000);
  const t1 = await p.evaluate(() => vA.currentTime);
  await p.click("#btnReplay"); await sleep(1500);
  const t2 = await p.evaluate(() => vA.currentTime);
  A(t1 - t2 > 7 && t1 - t2 < 12, `رجع ${(t1 - t2).toFixed(1)}ث`);
  A(await waitPlaying(p), "كمل تشغيل بعد الإعادة");
  await p.click("#liveBadge"); await sleep(1500);
  const b = await p.evaluate(() => behindLive());
  A(b < 4, `رجع للمباشر (متأخر ${b.toFixed(1)}ث)`);
  await p.close2();
});
test("الإعادة على بث ما يدعمها → رسالة بدون ما يخرب", async (A) => {
  const s = uid(), p = await open({ list: [["Main", live(s, "ok", "S")]], storage: {} });
  await p.evaluate(() => { window.mpegts = undefined; });
  await play(p, 0); await waitPlaying(p); await sleep(6000);
  const native = await p.evaluate(() => !engines.A);
  if (native) {
    await p.click("#btnReplay"); await sleep(300);
    A((await state(p)).toast.includes("ما تدعم"), "طلعت رسالة واضحة");
  } else A(true, "يستخدم hls.js (الإعادة مدعومة)");
  const w = await watch(p, 5); A(w.adv >= 4, "كمل تشغيل عادي");
  await p.close2();
});

/* =============== الواجهات =============== */
test("واجهة البي سي: القائمة، البحث، المفضلة، الحفظ", async (A) => {
  const list = [["beIN 1 HD", vod("S"), "beIN"], ["beIN 2 HD", vod("C"), "beIN"], ["SSC 1", vod("T"), "SSC"], ["قناة, بفاصلة", vod("M"), "عربي"]];
  const p = await open({ list, tv: false });
  A((await p.$$("#channels .ch")).length === 4, "4 قنوات ظاهرة");
  A((await p.textContent("#channels")).includes("قناة, بفاصلة"), "اسم فيه فاصلة انقرا صح");
  await p.fill("#search", "ssc"); await sleep(200);
  A((await p.$$("#channels .ch")).length === 1, "البحث يشتغل");
  await p.fill("#search", ""); await sleep(200);
  await p.click("#groups .chip:has-text('beIN')");
  A((await p.$$("#channels .ch")).length === 2, "فلتر المجموعة");
  await p.click("#channels .ch .star");
  await p.click("#comm"); await p.evaluate(() => { document.querySelector("#crowd").value = 200; applyMix(); });
  await p.click("#modes button[data-m=cinema]");
  await p.reload(); await sleep(1200);
  await p.click("#groups .chip:has-text('المفضلة')");
  A((await p.$$("#channels .ch")).length === 1, "المفضلة انحفظت بعد إعادة التحميل");
  A((await p.textContent("[data-crowdval]")) === "200%", "مستوى الجمهور انحفظ");
  A(await p.evaluate(() => mode === "cinema"), "وضع الصوت انحفظ");
  await p.screenshot({ path: SHOTS + "/pc_home.png" });
  await p.click("#channels .ch"); await waitPlaying(p); await sleep(1500);
  await p.screenshot({ path: SHOTS + "/pc_playing.png" });
  A(!p.errors.length, "بدون أخطاء");
  await p.close2();
});
test("الثيمات والخلفيات تتغير وتنحفظ", async (A) => {
  const p = await open({ list: [["A", vod("S")], ["B", vod("C")]], tv: false });
  const seen = new Set();
  await p.click("#btnSettings"); await p.click("#setTabs button[data-st=look]");
  for (const th of ["pitch", "royal", "maroon", "gold", "purple", "light"]) {
    await p.click(`#themeSw .sw[data-v=${th}]`); await sleep(150);
    const bg = await p.evaluate(() => getComputedStyle(document.body).backgroundColor);
    seen.add(bg);
    A(await p.evaluate(t => document.body.dataset.theme === t, th), "الثيم " + th);
  }
  A(seen.size === 6, `6 ألوان مختلفة فعليًا (${seen.size})`);
  for (const bg of ["pitch", "glass", "night", "none", "lights"]) {
    await p.click(`#bgSw .sw[data-v=${bg}]`); await sleep(100);
    A(await p.evaluate(b => document.body.dataset.bg === b, bg), "الخلفية " + bg);
  }
  await p.click(`#themeSw .sw[data-v=royal]`); await p.click(`#bgSw .sw[data-v=pitch]`);
  await p.reload(); await sleep(800);
  A(await p.evaluate(() => document.body.dataset.theme === "royal" && document.body.dataset.bg === "pitch"), "انحفظت بعد إعادة التحميل");
  for (const [th, bg] of [["royal", "pitch"], ["gold", "lights"], ["light", "glass"], ["maroon", "night"]]) {
    await p.evaluate(([t, b]) => { localStorage.setItem("hadi.theme", JSON.stringify(t)); localStorage.setItem("hadi.bg", JSON.stringify(b)); applyLook(); }, [th, bg]);
    await sleep(200); await p.screenshot({ path: `${SHOTS}/pc_theme_${th}.png` });
  }
  await p.close2();
});
test("واجهة التلفزيون بالريموت فقط (بدون ماوس)", async (A) => {
  const list = [["beIN 1", vod("S"), "beIN"], ["beIN 2", vod("C"), "beIN"], ["beIN 3", vod("M"), "beIN"], ["SSC 1", vod("T"), "SSC"], ["SSC 2", vod("TB"), "SSC"]];
  const p = await open({ list, viewport: { width: 1920, height: 1080 }, query: "?tv=1" });
  const key = async (k, n = 1) => { for (let i = 0; i < n; i++) { await p.keyboard.press(k); await sleep(250); } };
  const focused = () => p.evaluate(() => { const e = document.activeElement; return { cls: e.className, text: e.textContent.trim().slice(0, 30), inHome: !!e.closest("#tvHome"), inOv: !!e.closest("#tvOv"), inModal: !!e.closest(".modal") }; });
  A(await p.evaluate(() => document.body.classList.contains("tv")), "وضع التلفزيون مفعل");
  await sleep(500);
  let f = await focused(); A(f.cls.includes("tcard"), "التركيز على أول قناة: " + f.text);
  await p.screenshot({ path: SHOTS + "/tv_home.png" });
  await key("ArrowLeft"); f = await focused(); A(f.cls.includes("tcard") && f.text.includes("beIN 2"), "يسار ← القناة الثانية: " + f.text);
  await key("ArrowRight", 3); f = await focused(); A(f.inHome && !f.cls.includes("tcard"), "يمين ← قائمة المجموعات: " + f.text);
  for (let i = 0; i < 6 && !(f = await focused()).text.includes("beIN"); i++) await key("ArrowDown");
  await sleep(500); f = await focused();
  A(f.text.includes("beIN"), "وصلت لمجموعة beIN بالأسهم: " + f.text);
  A((await p.$$("#tvGrid .tcard")).length === 3, "الشبكة عرضت قنوات المجموعة");
  await key("ArrowDown"); await sleep(500);
  A((await p.$$("#tvGrid .tcard")).length === 2, "مجموعة SSC");
  await key("ArrowLeft"); f = await focused(); A(f.cls.includes("tcard"), "رجع للقنوات");
  await key("Enter"); A(await waitPlaying(p), "اشتغلت القناة بالـ OK");
  A(await p.evaluate(() => document.body.classList.contains("watching")), "صار ملء الشاشة");
  f = await focused(); A(f.inOv, "شريط التحكم ظاهر ومركز عليه");
  A(await p.evaluate(() => vA.getBoundingClientRect().width >= 1900 && vA.getBoundingClientRect().height >= 1000), "الفيديو ظاهر ملء الشاشة");
  await p.screenshot({ path: SHOTS + "/tv_overlay.png" });
  const crowd0 = await p.evaluate(() => +document.querySelector("#crowd").value);
  await p.evaluate(() => document.querySelector('#tvOv [data-step="crowd:25"]').focus());
  await key("Enter");
  A(await p.evaluate(() => +document.querySelector("#crowd").value) === crowd0 + 25, "زر + للجمهور يشتغل بالريموت");
  // اختيار المعلق بالريموت
  await p.evaluate(() => document.querySelector('#tvOv [data-act="pickComm"]').focus()); await key("Enter"); await sleep(300);
  f = await focused(); A(f.inModal, "نافذة المعلق انفتحت ومركز عليها");
  await key("ArrowDown", 2); await key("Enter"); await sleep(500);
  A(await p.evaluate(() => !!commCh), "تم اختيار قناة للمعلق: " + await p.evaluate(() => commCh && commCh.name));
  await key("Escape"); await sleep(300);
  A(!(await p.evaluate(() => document.querySelector("#tvOv").classList.contains("show"))), "رجوع ← يخفي الشريط");
  const n1 = await p.evaluate(() => cur.name); await key("ArrowDown"); await sleep(600);
  const n2 = await p.evaluate(() => cur.name); A(n1 !== n2, `سهم تحت يقلب القناة (${n1} → ${n2})`);
  await key("ArrowUp"); await sleep(600); A(await p.evaluate(() => cur.name) === n1, "سهم فوق يرجع");
  await key("Escape"); await sleep(400);
  A(!(await p.evaluate(() => document.body.classList.contains("watching"))), "رجوع ← الرئيسية");
  A(await p.evaluate(() => vA.paused), "وقف البث لما رجعنا");
  f = await focused(); A(f.cls.includes("tcard"), "التركيز رجع على القنوات");
  await key("ArrowUp", 2); f = await focused(); A(f.inHome && /الإعدادات|بحث|مباشر|أفلام|مسلسلات/.test(f.text), "فوق ← أزرار الأعلى: " + f.text);
  await p.evaluate(() => document.querySelector('#tvHome [data-act="settings"]').focus()); await key("Enter"); await sleep(300);
  A(await p.evaluate(() => !document.querySelector("#mSettings").hidden), "الإعدادات انفتحت");
  await p.screenshot({ path: SHOTS + "/tv_settings.png" });
  await key("Escape"); A(await p.evaluate(() => document.querySelector("#mSettings").hidden), "رجوع يسكر الإعدادات");
  A(await p.evaluate(() => hadiBack() === false), "زر الرجوع بالرئيسية يطلع من التطبيق");
  A(!p.errors.length, "بدون أخطاء: " + p.errors.join(" | "));
  await p.close2();
});
test("التلفزيون: تعبئة بيانات Xtream بالريموت خانة خانة", async (A) => {
  const p = await open({ viewport: { width: 1920, height: 1080 }, query: "?tv=1" });
  const key = async (k) => { await p.keyboard.press(k); await sleep(200); };
  const id = () => p.evaluate(() => document.activeElement.id || document.activeElement.textContent.trim().slice(0, 20));
  A(await p.evaluate(() => !document.querySelector("#mSettings").hidden), "الإعدادات انفتحت تلقائي أول مرة");
  await p.evaluate(() => document.querySelector("#xsServer").focus());
  await p.keyboard.type(FS_X); await key("ArrowDown");
  A(await id() === "xsUser", "سهم تحت ← اسم المستخدم (مو زر الحفظ): " + await id());
  await p.keyboard.type("u"); await key("Enter");
  A(await id() === "xsPass", "OK ← كلمة المرور: " + await id());
  await key("ArrowUp"); A(await id() === "xsUser", "سهم فوق يرجع");
  await key("ArrowDown"); await p.keyboard.type("p");
  const attrs = await p.evaluate(() => ["xsServer", "xsUser", "xsPass"].map(i => document.getElementById(i).getAttribute("autocapitalize")));
  A(attrs.every(a => a === "off"), "الكيبورد ما يكبّر أول حرف");
  await key("Enter"); await sleep(2500);
  A(await p.evaluate(() => document.querySelector("#mSettings").hidden), "OK في كلمة المرور = حفظ");
  A(await p.evaluate(() => channels.length) === 5, "القنوات تحملت: " + await p.evaluate(() => channels.length));
  await p.close2();
});
test("تلفزيون بعرض صغير (960 مثل Google TV): الواجهة تتصغر وتطلع 4 كروت أو أكثر بالسطر", async (A) => {
  const list = []; for (let i = 0; i < 30; i++) list.push(["مسلسل رقم " + i + " (2025)", vod("S"), "مسلسلات | AR"]);
  const ua = "Mozilla/5.0 (Linux; Android 12; BRAVIA 4K) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0 Mobile Safari/537.36 HadiTV-TV";
  const ctx = await browser.newContext({ viewport: { width: 960, height: 540 }, deviceScaleFactor: 2, isMobile: true, userAgent: ua });
  const p = await ctx.newPage(); await p.route(/fonts|jsdelivr/, r => r.abort());
  await p.goto(APP);
  await p.evaluate(m => { localStorage.clear(); localStorage.setItem("hadi.source", '{"type":"file"}'); localStorage.setItem("hadi.fileText", JSON.stringify(m)); }, m3u(list));
  await p.reload(); await sleep(1200);
  const r = await p.evaluate(() => {
    const cards = [...document.querySelectorAll("#tvGrid .tcard")].map(c => c.getBoundingClientRect());
    const firstRowTop = cards[0].top, perRow = cards.filter(c => Math.abs(c.top - firstRowTop) < 5).length;
    const g = document.querySelector("#tvGroups").getBoundingClientRect();
    return { iw: innerWidth, perRow, groupsVisible: g.right <= innerWidth + 1 && g.left >= -1, sw: document.documentElement.scrollWidth };
  });
  A(r.iw >= 1900, "الصفحة ترسم بعرض 1920 وتتصغر: " + r.iw);
  A(r.perRow >= 4, "كروت بالسطر: " + r.perRow);
  A(r.groupsVisible && r.sw <= r.iw + 1, "قائمة المجموعات على اليمين ظاهرة كاملة");
  await p.screenshot({ path: SHOTS + "/tv_960.png" });
  await ctx.close();
});
test("التعرف التلقائي على التلفزيون (User-Agent)", async (A) => {
  const ua = "Mozilla/5.0 (Linux; Android 12; BRAVIA 4K VH2 Build/STT1.211025.001.Z4; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0 Mobile Safari/537.36 HadiTV-TV";
  const p = await open({ list: [["A", vod("S")]], ua, viewport: { width: 1280, height: 720 } });
  A(await p.evaluate(() => document.body.classList.contains("tv")), "تلفزيون");
  await p.screenshot({ path: SHOTS + "/tv_720p.png" });
  await p.close2();
  const q = await open({ list: [["A", vod("S")]] });
  A(await q.evaluate(() => !document.body.classList.contains("tv")), "البي سي يبقى بي سي");
  await q.close2();
});
for (const [w, h, tv] of [[1366, 768, false], [1920, 1080, false], [1280, 720, true], [1920, 1080, true], [3840, 2160, true]]) {
  test(`مقاس الشاشة ${w}×${h} ${tv ? "تلفزيون" : "بي سي"}`, async (A) => {
    const list = []; for (let i = 0; i < 40; i++) list.push(["قناة رياضية طويلة الاسم جدا " + i, vod("S"), "G" + (i % 6)]);
    const p = await open({ list, tv, viewport: { width: w, height: h } });
    await sleep(500);
    const r = await p.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: innerWidth }));
    A(r.sw <= r.iw + 1, `ما فيه سحب أفقي (${r.sw} ≤ ${r.iw})`);
    if (!tv) {
      await play(p, 0); await waitPlaying(p);
      const vis = await p.evaluate(() => { const b = document.querySelector(".bar").getBoundingClientRect(); return b.bottom <= innerHeight + 2; });
      A(vis, "أزرار الصوت ظاهرة بدون سكرول");
    } else {
      const c = await p.evaluate(() => document.querySelectorAll("#tvGrid .tcard").length);
      A(c >= 6, `كروت القنوات ظاهرة (${c})`);
    }
    await p.screenshot({ path: `${SHOTS}/size_${w}x${h}_${tv ? "tv" : "pc"}.png` });
    await p.close2();
  });
}
test("تشغيل طويل 3 دقائق بدون تعليق (بث مباشر + معلق ثاني)", async (A) => {
  const s = uid(), p = await open({ list: [["Main", live(s, "slow", "S")], ["Comm", live(s, "flaky", "B3")]] });
  await play(p, 0); await waitPlaying(p);
  await p.evaluate(() => setComm(channels[1]));
  const w = await watch(p, 180);
  A(w.adv + w.pausedSecs >= 170, `تقدم ${w.adv.toFixed(0)}ث من 180 + ${w.pausedSecs}ث توقف مقصود للمزامنة`);
  A(w.pausedSecs <= 8, `التوقف المقصود للمزامنة ${w.pausedSecs}ث (مرة وحدة)`);
  A(w.maxStuck <= 4, `أطول توقف ${w.maxStuck}ث`);
  A(await p.evaluate(() => !vB.paused && vB.currentTime > 100), "قناة المعلق شغالة");
  A(!p.errors.length, "بدون أخطاء");
  await p.close2();
}, { long: true });

/* =============== التشغيل =============== */
(async () => {
  browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--autoplay-policy=no-user-gesture-required", "--disable-background-media-suspend", "--disable-renderer-backgrounding", "--disable-background-timer-throttling"] });
  const todo = T.filter(t => !FILTER || FILTER.test(t.name)).sort((a, b) => b.long - a.long);
  const results = []; let idx = 0;
  async function worker() {
    while (idx < todo.length) {
      const t = todo[idx++], checks = [], start = Date.now();
      const A = (cond, msg) => checks.push([!!cond, msg]);
      try { await t.fn(A); } catch (e) { checks.push([false, "استثناء: " + e.message.split("\n")[0]]); }
      const pass = checks.length && checks.every(c => c[0]);
      results.push({ name: t.name, pass, checks, secs: (Date.now() - start) / 1000 });
      console.log(`${pass ? "✅" : "❌"} ${t.name} (${((Date.now() - start) / 1000).toFixed(0)}ث)`);
      for (const [ok, m] of checks) if (!ok || process.env.VERBOSE) console.log(`     ${ok ? "✓" : "✗"} ${m}`);
    }
  }
  await Promise.all(Array.from({ length: CONC }, worker));
  await browser.close();
  const passN = results.filter(r => r.pass).length, checksN = results.reduce((s, r) => s + r.checks.length, 0);
  console.log(`\nالنتيجة: ${passN}/${results.length} اختبار نجح — ${checksN} فحص`);
  fs.writeFileSync((process.env.OUT || "/tmp") + "/ui_results.json", JSON.stringify(results, null, 1));
  process.exit(passN === results.length ? 0 : 1);
})();
