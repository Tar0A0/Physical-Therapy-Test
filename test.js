const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const zlib = require("zlib");

const BASE_URL = "https://example.com/Physical-Therapy-Test/";

function makeClassList() {
  const set = new Set();
  return {
    add: (...cs) => cs.forEach((c) => set.add(c)),
    remove: (...cs) => cs.forEach((c) => set.delete(c)),
    toggle: (c, force) => {
      if (force === undefined) {
        if (set.has(c)) { set.delete(c); return false; }
        set.add(c); return true;
      }
      if (force) set.add(c); else set.delete(c);
      return Boolean(force);
    },
    contains: (c) => set.has(c),
  };
}

function makeCacheStorage() {
  const stores = new Map();
  let putCount = 0;
  const open = async (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const map = stores.get(name);
    return {
      async addAll(urls) {
        for (const u of urls) {
          const abs = new URL(typeof u === "string" ? u : u.url, BASE_URL).href;
          map.set(abs, { ok: true, status: 200, url: abs, body: "v1-shell", clone() { return this; } });
        }
      },
      async match(req, opts = {}) {
        const raw = typeof req === "string" ? req : req.url;
        const abs = new URL(raw, BASE_URL).href;
        if (map.has(abs)) return map.get(abs);
        if (opts.ignoreSearch) {
          const clean = abs.split("?")[0];
          for (const [k, v] of map.entries()) {
            if (k.split("?")[0] === clean) return v;
          }
        }
        return undefined;
      },
      async put(req, resp) {
        putCount++;
        const raw = typeof req === "string" ? req : req.url;
        const abs = new URL(raw, BASE_URL).href;
        map.set(abs, resp);
      },
      async keys() {
        return [...map.keys()].map((url) => ({ url }));
      },
      async delete(req) {
        const raw = typeof req === "string" ? req : req.url;
        const abs = new URL(raw, BASE_URL).href;
        return map.delete(abs);
      },
    };
  };
  return {
    stores,
    get putCount() { return putCount; },
    resetPutCount() { putCount = 0; },
    open,
    async keys() { return [...stores.keys()]; },
    async delete(k) { return stores.delete(k); },
  };
}

function createAppHarness({ initialStorage = {}, hasSwController = false, popupAllowed = true } = {}) {
  const elements = new Map();
  const chips = [];
  const scrolled = [];
  const winListeners = new Map();
  const docListeners = new Map();
  const fetchedUrls = [];
  const appCaches = makeCacheStorage();
  const store = new Map(Object.entries(initialStorage));
  let online = true;
  let registeredSw = null;

  const makeEl = (id) => {
    const el = {
      id,
      value: "",
      textContent: "",
      hidden: id === "installPwaBtn" || id === "noticeBar" || id === "recentHistoryWrap",
      disabled: false,
      checked: id === "mixOptions",
      className: "",
      classList: makeClassList(),
      dataset: {},
      style: {},
      attrs: {},
      offsetHeight: id === "quizNav" ? 104 : 0,
      _checkedIdx: null,
      closest() { return { hidden: false }; },
      querySelector(sel) {
        if (sel === "input:checked") return this._checkedIdx !== null ? { value: String(this._checkedIdx) } : null;
        if (sel === ".explain") return (this._ex ||= makeEl(`${id}_ex`));
        if (sel === ".quiz-actions") return { remove() {} };
        const cm = sel.match(/^\.q-chip\[data-qidx="(\d+)"\]$/);
        if (cm) return chips[+cm[1]] || null;
        return null;
      },
      querySelectorAll(sel) {
        if (sel === ".q-chip.current") return chips.filter((c) => c.classList.contains("current"));
        if (sel === "input") return (this._inputs ||= [{ disabled: false }, { disabled: false }, { disabled: false }, { disabled: false }]);
        if (sel === "label.opt-item") {
          return (this._labels ||= [0, 1, 2, 3].map((j) => {
            const noteEl = makeEl(`${id}_n_${j}`);
            noteEl.hidden = true;
            return { classList: makeClassList(), querySelector: () => noteEl };
          }));
        }
        return [];
      },
      setAttribute(k, v) { this.attrs[k] = String(v); },
      addEventListener() {},
      click() {},
      focus() {},
      select() {},
      scrollIntoView() { scrolled.push(id); },
    };
    Object.defineProperty(el, "innerHTML", {
      get() { return this._html || ""; },
      set(v) {
        this._html = String(v);
        if (id === "exam" || id === "subject") {
          const opts = [...this._html.matchAll(/<option>(.*?)<\/option>/g)].map((m) => m[1]);
          this.options = opts;
          if (!opts.includes(this.value)) this.value = opts[0] || "";
        }
        if (id === "quiz") {
          chips.length = 0;
          for (const m of this._html.matchAll(/class="q-chip" data-qidx="(\d+)"/g)) {
            const chip = makeEl(`chip_${m[1]}`);
            chip.classList.add("q-chip");
            chip.dataset = { qidx: m[1] };
            chips.push(chip);
          }
        }
      },
    });
    return el;
  };

  const getEl = (id) => (elements.has(id) ? elements.get(id) : (elements.set(id, makeEl(id)), elements.get(id)));
  getEl("count").value = "5";
  getEl("noRepeatMode").value = "paper";
  getEl("noRepeatHours").value = "12";
  getEl("mixOptions").checked = false;

  const ctx = {
    document: {
      getElementById: getEl,
      createElement: () => makeEl("tmp"),
      body: { style: {}, appendChild() {}, removeChild() {} },
      addEventListener: (ev, fn) => docListeners.set(ev, fn),
      removeEventListener: (ev, fn) => { if (docListeners.get(ev) === fn) docListeners.delete(ev); },
    },
    window: {
      scrollTo() {},
      isSecureContext: false,
      open: () => (popupAllowed ? {} : null),
      addEventListener: (ev, fn) => winListeners.set(ev, fn),
    },
    location: { protocol: "https:", href: BASE_URL },
    navigator: {
      get onLine() { return online; },
      serviceWorker: {
        get controller() { return hasSwController ? {} : null; },
        register: async (p) => { registeredSw = p; },
      },
    },
    caches: appCaches,
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    fetch: async (url) => {
      const u = String(url);
      fetchedUrls.push(u);
      const abs = new URL(u, BASE_URL).href;
      if (!online) {
        const c = await appCaches.open("pt-exam-data-v1");
        const hit = await c.match(abs);
        if (hit) return hit;
        throw new Error("Offline");
      }
      const rel = u.split("?")[0].replace(/^\//, "");
      const buf = fs.readFileSync(rel);
      return {
        ok: true,
        status: 200,
        url: abs,
        clone() { return this; },
        async arrayBuffer() { return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength); },
      };
    },
    alert: () => { throw new Error("Browser alert() must never be called"); },
    confirm: () => { throw new Error("Browser confirm() must never be called"); },
    Blob,
    Response,
    DecompressionStream,
    TextDecoder,
    URL,
    console,
    setTimeout,
    clearTimeout,
  };

  for (const file of ["app.js", "clinic.js"]) vm.runInNewContext(fs.readFileSync(file, "utf8"), ctx);

  return {
    ctx,
    getEl,
    chips,
    scrolled,
    store,
    appCaches,
    fetchedUrls,
    winListeners,
    setOnline: (v) => { online = v; },
    getRegisteredSw: () => registeredSw,
    async waitReady() {
      for (let i = 0; i < 40; i++) {
        if (getEl("exam").options && getEl("exam").options.length > 1) break;
        await new Promise((r) => setTimeout(r, 20));
      }
      await new Promise((r) => setTimeout(r, 20));
    },
  };
}

async function testChunksAndDecompression() {
  const man = JSON.parse(fs.readFileSync("data/manifest.json", "utf8"));
  assert.strictEqual(man.exams.length, 16);
  assert.strictEqual(man.subjects.length, 6);
  assert.strictEqual(man.total, 7680);
  assert.strictEqual(man.chunks.length, 96);

  let total = 0;
  for (const c of man.chunks) {
    const gz = new Uint8Array(fs.readFileSync(path.join("data/chunks", c.file)));
    assert.strictEqual(gz[0], 0x1f);
    assert.strictEqual(gz[1], 0x8b);
    const arr = await new Response(new Blob([gz]).stream().pipeThrough(new DecompressionStream("gzip"))).json();
    assert.strictEqual(arr.length, c.count);
    total += arr.length;
  }
  assert.strictEqual(total, 7680);
}

async function testServiceWorker() {
  const swCaches = makeCacheStorage();
  swCaches.stores.set("old-cache", new Map([["stale", 1]]));
  const handlers = {};
  let online = true;
  let netFetches = [];
  let serverHtml = "v2-fresh-html";
  const cacheModes = [];

  const swCtx = {
    URL,
    Request: class { constructor(url, init) { this.url = url; cacheModes.push(init.cache); } },
    caches: swCaches,
    self: {
      location: { origin: "https://example.com", href: `${BASE_URL}sw.js` },
      addEventListener: (ev, fn) => { handlers[ev] = fn; },
      skipWaiting: async () => {},
      clients: { claim: async () => {} },
    },
    fetch: async (req, init) => {
      const u = typeof req === "string" ? req : req.url;
      netFetches.push(u);
      if (init) cacheModes.push(init.cache);
      if (!online) throw new Error("offline");
      return { ok: true, status: 200, url: u, body: serverHtml, clone() { return { ...this }; } };
    },
  };
  vm.runInNewContext(fs.readFileSync("sw.js", "utf8"), swCtx);

  let p;
  handlers.install({ waitUntil: (x) => { p = x; } });
  await p;
  assert.strictEqual(swCaches.stores.get("pt-exam-app-v1").size, 10);
  assert.deepStrictEqual(cacheModes.splice(0), Array(10).fill("reload"));

  handlers.activate({ waitUntil: (x) => { p = x; } });
  await p;
  assert(!swCaches.stores.has("old-cache"));

  // Chunk cache-first
  netFetches = [];
  let respP;
  handlers.fetch({ request: { method: "GET", url: `${BASE_URL}data/chunks/115-2_s3.json.gz?v=1`, mode: "cors" }, respondWith: (x) => { respP = x; } });
  await respP;
  assert.strictEqual(netFetches.length, 1);

  netFetches = [];
  handlers.fetch({ request: { method: "GET", url: `${BASE_URL}data/chunks/115-2_s3.json.gz?v=1`, mode: "cors" }, respondWith: (x) => { respP = x; } });
  await respP;
  assert.strictEqual(netFetches.length, 0);

  // Online root visit updates "./" and offline navigate returns updated HTML
  handlers.fetch({ request: { method: "GET", url: BASE_URL, mode: "navigate" }, respondWith: (x) => { respP = x; } });
  await respP;
  assert.deepStrictEqual(cacheModes, ["no-cache"]);
  online = false;
  handlers.fetch({ request: { method: "GET", url: `${BASE_URL}?from=homescreen`, mode: "navigate" }, respondWith: (x) => { respP = x; } });
  const nav = await respP;
  assert.strictEqual(nav.body, "v2-fresh-html");
}

async function testLazySamplingAndFallbackCap() {
  const h = createAppHarness();
  await h.waitReady();

  // Only manifest fetched on startup
  assert.deepStrictEqual(h.fetchedUrls, ["data/manifest.json"]);

  // Single scope loads 1 chunk
  h.fetchedUrls.length = 0;
  h.getEl("exam").value = "115年第二次";
  h.getEl("subject").value = "神經疾病物理治療學";
  h.getEl("count").value = "5";
  await h.ctx.startQuiz("normal");
  assert.strictEqual(h.fetchedUrls.length, 1);
  assert.strictEqual(vm.runInNewContext("picked.length", h.ctx), 5);

  // All x All count=1 loads <= 1 chunk; count=10 loads <= 10 chunks
  h.fetchedUrls.length = 0;
  h.getEl("exam").value = "全部";
  h.getEl("subject").value = "全部";
  h.getEl("count").value = "1";
  await h.ctx.startQuiz("normal");
  assert(h.fetchedUrls.length <= 1);

  h.fetchedUrls.length = 0;
  h.getEl("count").value = "10";
  await h.ctx.startQuiz("normal");
  assert(h.fetchedUrls.length <= 10);
  assert.strictEqual(vm.runInNewContext("picked.length", h.ctx), 10);

  // Fallback loop cap: when count=1 hits only a 2-question 承上題 group in a chunk, stops after <= 2 chunks total
  const s3 = JSON.parse(zlib.gunzipSync(fs.readFileSync("data/chunks/115-2_s3.json.gz")).toString("utf8"));
  const gIdx = s3.findIndex((q) => /[承呈同依]上題/.test(q.q));
  assert(gIdx > 0);
  const seenOnlyGroupUnseen = {};
  for (const c of vm.runInNewContext("manifest.chunks", h.ctx)) {
    for (let num = 1; num <= c.count; num++) {
      if (c.file === "115-2_s3.json.gz" && (num === s3[gIdx - 1].num || num === s3[gIdx].num)) continue;
      seenOnlyGroupUnseen[`${c.exam}||${c.subject}||${num}`] = Date.now();
    }
  }
  const hCap = createAppHarness({ initialStorage: { seenQuestions: JSON.stringify(seenOnlyGroupUnseen) } });
  await hCap.waitReady();
  hCap.fetchedUrls.length = 0;
  hCap.getEl("exam").value = "115年第二次";
  hCap.getEl("subject").value = "神經疾病物理治療學";
  hCap.getEl("count").value = "1";
  await hCap.ctx.startQuiz("normal");
  assert.strictEqual(hCap.fetchedUrls.length, 1);
  assert.strictEqual(vm.runInNewContext("picked.length", hCap.ctx), 2);
}

async function testBlankSubmitAndRaces() {
  const h = createAppHarness({ initialStorage: { instantExplain: "0" } });
  await h.waitReady();
  h.getEl("exam").value = "115年第二次";
  h.getEl("subject").value = "神經疾病物理治療學";
  h.getEl("count").value = "3";

  // 1. Blank submit -> confirm -> grades blanks as wrong
  await h.ctx.startQuiz("normal");
  const p0 = vm.runInNewContext("picked", h.ctx);
  h.getEl("q0")._checkedIdx = p0[0].answer;
  h.getEl("q1")._checkedIdx = null;
  h.getEl("q2")._checkedIdx = null;
  const s0 = h.ctx.submit({ preventDefault() {} });
  assert(h.getEl("noticeBar").innerHTML.includes("還有 2 題未作答"));
  h.getEl("noticeConfirm").onclick();
  await s0;
  assert.strictEqual(h.getEl("score").textContent, "得分：1 / 3（33 分，未作答 2 題）");

  // 2. Fill missed question while banner is open, then click Submit again (no deadlock, no scroll to q2)
  h.getEl("result").hidden = true;
  await h.ctx.startQuiz("normal");
  const p1 = vm.runInNewContext("picked", h.ctx);
  h.getEl("q0")._checkedIdx = p1[0].answer;
  h.getEl("q1")._checkedIdx = p1[1].answer;
  h.getEl("q2")._checkedIdx = null;
  h.scrolled.length = 0;
  const firstSub = h.ctx.submit({ preventDefault() {} });
  h.getEl("q2")._checkedIdx = p1[2].answer;
  await h.ctx.submit({ preventDefault() {} });
  await firstSub;
  assert.deepStrictEqual(h.scrolled, ["result"]);
  assert.strictEqual(h.getEl("score").textContent, "得分：3 / 3（100 分）");

  // 3. Fill missed question while banner is open, then click 仍要交卷 -> actualUnanswered = 0
  h.getEl("result").hidden = true;
  await h.ctx.startQuiz("normal");
  const p2 = vm.runInNewContext("picked", h.ctx);
  h.getEl("q0")._checkedIdx = p2[0].answer;
  h.getEl("q1")._checkedIdx = p2[1].answer;
  h.getEl("q2")._checkedIdx = null;
  const s2 = h.ctx.submit({ preventDefault() {} });
  h.getEl("q2")._checkedIdx = p2[2].answer;
  h.getEl("noticeConfirm").onclick();
  await s2;
  assert.strictEqual(h.getEl("score").textContent, "得分：3 / 3（100 分）");
}

async function testStatsAndTrends() {
  const h = createAppHarness({
    initialStorage: {
      instantExplain: "0",
      examHistory: JSON.stringify([
        { time: "t2", subject: "115年第二次・神經疾病物理治療學", correct: 2, total: 5, pct: 40 },
        { time: "t1", subject: "全部", correct: 5, total: 10, pct: 50 },
        { time: "t0", subject: "[錯題] 骨科疾病物理治療學", correct: 4, total: 5, pct: 80 },
      ]),
    },
  });
  await h.waitReady();

  const migrated = JSON.parse(h.store.get("subjectStats"));
  assert.strictEqual(migrated["神經疾病物理治療學"].total, 5);
  assert.strictEqual(migrated["骨科疾病物理治療學"].total, 5);
  assert.strictEqual(migrated["全部"], undefined);
  assert(h.getEl("subjectStatsList").innerHTML.indexOf("神經疾病物理治療學") < h.getEl("subjectStatsList").innerHTML.indexOf("骨科疾病物理治療學"));
  assert.strictEqual(h.ctx.computeSubjectTrend([{ c: 1, t: 2 }]).label, "首次作答");
  assert.strictEqual(h.ctx.computeSubjectTrend([{ c: 2, t: 5 }, { c: 2, t: 5 }, { c: 4, t: 5 }, { c: 5, t: 5 }]).cls, "trend-up");
  assert.strictEqual(h.ctx.computeSubjectTrend([{ c: 5, t: 5 }, { c: 4, t: 5 }, { c: 2, t: 5 }, { c: 1, t: 5 }]).cls, "trend-down");

  // 25 mixed-subject submits -> cumulative stats exceed 20-entry examHistory cap
  h.store.delete("subjectStats");
  h.store.delete("examHistory");
  h.getEl("exam").value = "全部";
  h.getEl("subject").value = "全部";
  h.getEl("count").value = "4";
  for (let i = 0; i < 25; i++) {
    await h.ctx.startQuiz("normal");
    const p = vm.runInNewContext("picked", h.ctx);
    p.forEach((q, idx) => { h.getEl(`q${idx}`)._checkedIdx = q.answer; });
    await h.ctx.submit({ preventDefault() {} });
  }
  const cum = JSON.parse(h.store.get("subjectStats"));
  assert.strictEqual(Object.values(cum).reduce((s, v) => s + v.total, 0), 100);
  assert.strictEqual(JSON.parse(h.store.get("examHistory")).length, 20);
}

async function testPwaAndPopupFallback() {
  // Without SW controller: downloadAllChunksOffline puts 96 chunks once each
  const hNoCtrl = createAppHarness({ hasSwController: false });
  await hNoCtrl.waitReady();
  assert.strictEqual(hNoCtrl.getRegisteredSw(), "./sw.js");
  hNoCtrl.appCaches.resetPutCount();
  await hNoCtrl.getEl("offlineCacheBtn").onclick();
  assert.strictEqual(hNoCtrl.appCaches.putCount, 96);
  assert.strictEqual(hNoCtrl.getEl("offlineCacheBtn").textContent, "離線題庫已就緒（96/96）");

  // Offline startQuiz succeeds from cache; uncached shows offline notice
  hNoCtrl.setOnline(false);
  vm.runInNewContext("chunkCache.clear()", hNoCtrl.ctx);
  hNoCtrl.getEl("exam").value = "115年第二次";
  hNoCtrl.getEl("subject").value = "神經疾病物理治療學";
  await hNoCtrl.ctx.startQuiz("normal");
  assert.strictEqual(vm.runInNewContext("picked.length", hNoCtrl.ctx), 5);

  await (await hNoCtrl.appCaches.open("pt-exam-data-v1")).delete(
    hNoCtrl.ctx.resolveAppUrl(hNoCtrl.ctx.getChunkUrl(vm.runInNewContext('chunkByPair.get("108年第一次||骨科疾病物理治療學")', hNoCtrl.ctx)))
  );
  vm.runInNewContext("chunkCache.clear()", hNoCtrl.ctx);
  hNoCtrl.getEl("exam").value = "108年第一次";
  hNoCtrl.getEl("subject").value = "骨科疾病物理治療學";
  await hNoCtrl.ctx.startQuiz("normal");
  assert(hNoCtrl.getEl("noticeBar").innerHTML.includes("離線下載全題庫"));

  // With SW controller: downloadAllChunksOffline performs 0 duplicate main-thread cache.put calls
  const hCtrl = createAppHarness({ hasSwController: true, popupAllowed: false });
  await hCtrl.waitReady();
  hCtrl.appCaches.resetPutCount();
  await hCtrl.getEl("offlineCacheBtn").onclick();
  assert.strictEqual(hCtrl.appCaches.putCount, 0);

  // Popup-blocked window.open shows fallback link in noticeBar
  await hCtrl.ctx.askGeminiWithQuestion({
    exam: "115年第二次",
    subject: "神經疾病物理治療學",
    num: 1,
    q: "測試題幹",
    options: ["A", "B", "C", "D"],
    answer: 0,
  }, 0, null, "aiMode");
  assert(hCtrl.getEl("noticeBar").innerHTML.includes("開啟 Gemini ↗"));
}

async function testFirstTimeUiDefaults() {
  const h = createAppHarness();
  const presetBtns = [1, 10, 20, 50, 80].map((n) => ({
    dataset: { count: String(n) },
    classList: makeClassList(),
  }));
  h.getEl("countPresets").querySelectorAll = () => presetBtns;
  h.getEl("count").value = "1";
  h.ctx.syncCountPresetUI();

  await h.waitReady();

  // Friendly bank label and hidden resetBank when using built-in bank
  assert(h.getEl("bankInfo").textContent.includes("歷屆國考題庫（108–115 年，共 7,680 題）"));
  assert.strictEqual(h.getEl("resetBank").hidden, true);

  // Calm empty wrong-book state
  assert(h.getEl("wrongSection").classList.contains("is-empty"));
  assert.strictEqual(h.getEl("wrongActions").hidden, true);

  // Preset click updates #count and active class
  assert(presetBtns[0].classList.contains("active"));
  h.getEl("countPresets").onclick({ target: { closest: () => presetBtns[3] } });
  assert.strictEqual(h.getEl("count").value, "50");
  assert(!presetBtns[0].classList.contains("active") && presetBtns[3].classList.contains("active"));

  // CSV bank unhides resetBank; adding a wrong question unhides wrongActions
  h.store.set("examBank", JSON.stringify([{ subject: "骨科", q: "題目", options: ["A", "B"], answer: 0 }]));
  await h.ctx.loadBank();
  assert.strictEqual(h.getEl("resetBank").hidden, false);

  h.ctx.addWrongQuestion({ exam: "115年第二次", subject: "神經疾病物理治療學", num: 1, q: "錯題", options: ["A", "B"], answer: 0 });
  h.ctx.renderWrongBook();
  assert(!h.getEl("wrongSection").classList.contains("is-empty"));
  assert.strictEqual(h.getEl("wrongActions").hidden, false);
}

async function testInstantExplainMode() {
  // 1. Default ON, persists "0" to turn OFF
  const h = createAppHarness();
  await h.waitReady();
  assert.strictEqual(h.getEl("instantExplain").checked, true);

  h.getEl("exam").value = "115年第二次";
  h.getEl("subject").value = "神經疾病物理治療學";
  h.getEl("count").value = "3";
  await h.ctx.startQuiz("normal");

  assert(h.getEl("quiz").innerHTML.includes('id="cancelQuiz"'));
  assert(!h.getEl("quiz").innerHTML.includes('type="submit"'));
  assert(!h.getEl("quiz").innerHTML.includes("完成並記錄成績"));
  const p = vm.runInNewContext("picked", h.ctx);

  // Answer Q1 right and Q2 wrong via onchange -> immediate lock + reveal + chip color + live progress, NO storage writes yet
  const q0Right = p[0].answer;
  const q1Wrong = (p[1].answer + 1) % 4;
  h.getEl("q0")._checkedIdx = q0Right;
  h.getEl("quiz").onchange({
    target: { name: "q0", value: String(q0Right), matches: (s) => s === 'input[type="radio"]' },
  });
  h.getEl("q1")._checkedIdx = q1Wrong;
  h.getEl("quiz").onchange({
    target: { name: "q1", value: String(q1Wrong), matches: (s) => s === 'input[type="radio"]' },
  });

  assert.strictEqual(h.getEl("q0").className, "right");
  assert.strictEqual(h.getEl("q1").className, "wrong");
  assert(h.getEl("q0").querySelectorAll("input").every((el) => el.disabled === true));
  assert.strictEqual(h.getEl("q0").querySelector(".explain").hidden, false);
  assert.strictEqual(h.getEl("q0").querySelectorAll("label.opt-item")[0].querySelector(".opt-note").hidden, false);
  assert(h.chips[0].classList.contains("right") && !h.chips[0].classList.contains("answered"));
  assert(h.chips[1].classList.contains("wrong"));
  assert(h.getEl("quizProgress").innerHTML.includes("2 / 3"));
  assert(h.getEl("quizProgress").innerHTML.includes("答對 1、答錯 1"));
  assert.strictEqual(h.getEl("result").hidden, true);
  assert.strictEqual(h.store.get("wrongBook"), undefined);
  assert.strictEqual(h.store.get("subjectStats"), undefined);
  assert.strictEqual(h.store.get("examHistory"), undefined);

  // 2. Cancel quiz leaves zero records
  h.getEl("cancelQuiz").onclick();
  assert.strictEqual(h.store.get("wrongBook"), undefined);
  assert.strictEqual(h.store.get("subjectStats"), undefined);
  assert.strictEqual(h.store.get("examHistory"), undefined);

  // 3. Re-run and answer all 3 questions -> auto-finalizes without scrolling away; submit() is a no-op
  await h.ctx.startQuiz("normal");
  h.scrolled.length = 0;
  const p2 = vm.runInNewContext("picked", h.ctx);
  h.getEl("q0")._checkedIdx = p2[0].answer;
  h.getEl("quiz").onchange({
    target: { name: "q0", value: String(p2[0].answer), matches: (s) => s === 'input[type="radio"]' },
  });
  h.getEl("q1")._checkedIdx = (p2[1].answer + 1) % 4;
  h.getEl("quiz").onchange({
    target: { name: "q1", value: String(h.getEl("q1")._checkedIdx), matches: (s) => s === 'input[type="radio"]' },
  });
  assert.strictEqual(h.getEl("result").hidden, true);
  h.getEl("q2")._checkedIdx = p2[2].answer;
  h.getEl("quiz").onchange({
    target: { name: "q2", value: String(p2[2].answer), matches: (s) => s === 'input[type="radio"]' },
  });
  assert.strictEqual(h.getEl("result").hidden, false);
  assert.strictEqual(h.getEl("jumpUnanswered").hidden, true);
  assert(!h.scrolled.includes("result"));
  assert.strictEqual(h.getEl("score").textContent, "得分：2 / 3（67 分）");
  assert.strictEqual(JSON.parse(h.store.get("wrongBook")).length, 1);
  assert.strictEqual(JSON.parse(h.store.get("subjectStats"))["神經疾病物理治療學"].total, 3);
  assert.strictEqual(JSON.parse(h.store.get("examHistory")).length, 1);

  await h.ctx.submit({ preventDefault() {} });
  assert.strictEqual(JSON.parse(h.store.get("examHistory")).length, 1);

  // 4. Turn OFF -> persists "0", renders "交卷", onchange does NOT reveal
  h.getEl("instantExplain").checked = false;
  h.getEl("instantExplain").onchange();
  assert.strictEqual(h.store.get("instantExplain"), "0");

  const hOff = createAppHarness({ initialStorage: { instantExplain: "0" } });
  await hOff.waitReady();
  assert.strictEqual(hOff.getEl("instantExplain").checked, false);
  hOff.getEl("exam").value = "115年第二次";
  hOff.getEl("subject").value = "神經疾病物理治療學";
  hOff.getEl("count").value = "2";
  await hOff.ctx.startQuiz("normal");
  assert(hOff.getEl("quiz").innerHTML.includes(">交卷<"));
  const pOff = vm.runInNewContext("picked", hOff.ctx);
  hOff.getEl("q0")._checkedIdx = pOff[0].answer;
  hOff.getEl("quiz").onchange({
    target: { name: "q0", value: String(pOff[0].answer), matches: (s) => s === 'input[type="radio"]' },
  });
  assert.strictEqual(pOff[0]._revealed, undefined);
  assert.strictEqual(hOff.getEl("q0").className, "");
  assert(hOff.chips[0].classList.contains("answered"));
}

async function testTabLayoutAndSettings() {
  const html = fs.readFileSync("index.html", "utf8");
  for (const tab of ["draw", "clinic", "wrong", "notebook", "stats", "settings"]) {
    assert(html.includes(`data-tab="${tab}"`), `missing nav tab ${tab}`);
    assert(html.includes(`data-tab-panel="${tab}"`), `missing tab panel ${tab}`);
  }
  assert(/src="app\.js"[\s\S]*src="clinic\.js"/.test(html), "clinic.js must load after app.js");
  const css = fs.readFileSync("style.css", "utf8");
  assert.strictEqual((css.match(/\{/g) || []).length, (css.match(/\}/g) || []).length, "unbalanced CSS braces");

  const h = createAppHarness();
  await h.waitReady();

  // shortSubjectName maps all 6 subjects cleanly
  assert.strictEqual(h.ctx.shortSubjectName("神經疾病物理治療學"), "神經");
  assert.strictEqual(h.ctx.shortSubjectName("心肺疾病與小兒疾病物理治療學"), "心肺與小兒");

  // Wrong book renders list directly when non-empty
  h.ctx.addWrongQuestion({ exam: "112年第一次", subject: "神經疾病物理治療學", num: 5, q: "錯題題幹", options: ["A", "B", "C", "D"], answer: 0 });
  h.ctx.renderWrongBook();
  assert.strictEqual(h.getEl("wrongList").hidden, false);
  assert(h.getEl("wrongList").innerHTML.includes("錯題題幹"));

  // noRepeatToggle syncs with noRepeatMode and restores previous mode
  h.getEl("noRepeatMode").value = "7d";
  h.getEl("noRepeatMode").onchange();
  assert.strictEqual(h.getEl("noRepeatToggle").checked, true);
  assert.strictEqual(h.getEl("noRepeatPeriodWrap").hidden, false);
  h.getEl("noRepeatToggle").checked = false;
  h.getEl("noRepeatToggle").onchange();
  assert.strictEqual(h.getEl("noRepeatMode").value, "off");
  assert.strictEqual(h.getEl("noRepeatPeriodWrap").hidden, true);
  h.getEl("noRepeatToggle").checked = true;
  h.getEl("noRepeatToggle").onchange();
  assert.strictEqual(h.getEl("noRepeatMode").value, "7d");
}

async function testPowerUpgrades() {
  const h = createAppHarness({ initialStorage: { instantExplain: "0" } });
  await h.waitReady();

  // 1. Keyword topic search filters matching questions
  h.getEl("exam").value = "115年第二次";
  h.getEl("subject").value = "神經疾病物理治療學";
  h.getEl("count").value = "3";
  h.getEl("keywordFilter").value = "脊髓";
  await h.ctx.startQuiz("normal");
  const kwPicked = vm.runInNewContext("picked", h.ctx);
  assert(kwPicked.length >= 1 && kwPicked.length <= 3);
  assert(kwPicked.every((q) => {
    const txt = [q.q, ...(q.options || []), q.explain || "", ...(q.optionExplains || [])].join(" ");
    return txt.includes("脊髓");
  }));
  h.getEl("keywordFilter").value = "";

  // 2. Flag, strike-through, bookmark, personal note & draft auto-save/resume
  h.ctx.toggleQuestionFlag(0);
  h.ctx.toggleOptionEliminated(0, 1);
  h.ctx.toggleQuestionBookmarkInQuiz(0);
  const q0Key = h.ctx.getQKey(kwPicked[0].rawQ || kwPicked[0]);
  h.ctx.saveQuestionNote(q0Key, "記憶口訣：測試筆記");
  assert.strictEqual(h.ctx.getQuestionNote(q0Key), "記憶口訣：測試筆記");
  assert.strictEqual(h.ctx.isQuestionBookmarked(q0Key), true);
  assert.strictEqual(h.ctx.loadBookmarks().length, 1);
  assert.strictEqual(h.chips[0].classList.contains("flagged"), true);

  // Draft saved on interaction and restorable
  const draft = h.ctx.loadQuizDraft();
  assert(draft && draft.items.length === kwPicked.length);
  assert.strictEqual(draft.items[0]._flagged, true);
  assert.deepStrictEqual(Array.from(draft.items[0]._eliminated), [1]);
  h.ctx.renderResumeDraftCard();
  assert.strictEqual(h.getEl("resumeDraftCard").hidden, false);

  // Resume restores state cleanly
  h.ctx.resumeQuizFromDraft();
  const resumed = vm.runInNewContext("picked", h.ctx);
  assert.strictEqual(resumed[0]._flagged, true);
  assert.deepStrictEqual(Array.from(resumed[0]._eliminated), [1]);

  // 3. Finalize clears draft, records daily streak, shows review filter & retryWrongOnly
  resumed.forEach((q, idx) => {
    h.getEl(`q${idx}`)._checkedIdx = idx === 0 ? (q.answer + 1) % 4 : q.answer;
  });
  await h.ctx.submit({ preventDefault() {} });
  assert.strictEqual(h.ctx.loadQuizDraft(), null);
  assert.strictEqual(h.getEl("retryWrongOnly").hidden, false);
  assert.strictEqual(h.getEl("quizFilterBar").hidden, false);
  assert.strictEqual(h.ctx.computeStudyStreak().todayCount, resumed.length);
  assert.strictEqual(h.ctx.computeStudyStreak().streakDays, 1);
  assert.strictEqual(h.getEl("wrongNavBadge").hidden, false);
  assert.strictEqual(h.getEl("wrongNavBadge").textContent, "1");

  // Review filter hides correct questions when set to "wrong"
  h.ctx.applyQuizReviewFilter("wrong");
  assert.strictEqual(h.getEl("q0").hidden, false);
  if (resumed.length > 1) assert.strictEqual(h.getEl("q1").hidden, true);
  h.ctx.applyQuizReviewFilter("all");
  if (resumed.length > 1) assert.strictEqual(h.getEl("q1").hidden, false);

  // 4. Wrong book search & sort
  h.ctx.addWrongQuestion({ exam: "114年第一次", subject: "骨科疾病物理治療學", num: 10, q: "ACL 前十字韌帶測試", options: ["Lachman", "B", "C", "D"], answer: 0 });
  h.ctx.addWrongQuestion({ exam: "114年第一次", subject: "骨科疾病物理治療學", num: 10, q: "ACL 前十字韌帶測試", options: ["Lachman", "B", "C", "D"], answer: 0 });
  h.getEl("wrongSort").value = "count";
  const sortedWrong = h.ctx.getFilteredWrongBook();
  assert.strictEqual(sortedWrong[0].wrongCount, 2);
  h.getEl("wrongSearch").value = "Lachman";
  const searchedWrong = h.ctx.getFilteredWrongBook();
  assert.strictEqual(searchedWrong.length, 1);
  h.getEl("wrongSearch").value = "";

  // 5. JSON backup & restore roundtrip
  const backup = h.ctx.buildStudyBackupPayload();
  assert.strictEqual(backup.version, 1);
  const h2 = createAppHarness();
  await h2.waitReady();
  h2.ctx.restoreStudyBackupPayload(backup);
  assert.strictEqual(h2.ctx.loadBookmarks().length, 1);
  assert.strictEqual(h2.ctx.getQuestionNote(q0Key), "記憶口訣：測試筆記");
  assert.strictEqual(h2.ctx.loadWrongBook().length, 2);

  // 6. Lightbox open & close
  h.ctx.openImgLightbox("img/test.png");
  assert.strictEqual(h.getEl("imgLightbox").hidden, false);
  assert.strictEqual(h.getEl("imgLightboxImg").src, "img/test.png");
  h.ctx.closeImgLightbox();
  assert.strictEqual(h.getEl("imgLightbox").hidden, true);
}

async function testNotebook() {
  const h = createAppHarness();
  await h.waitReady();
  const [basic, , , neuro] = vm.runInNewContext("NOTE_SUBJECTS", h.ctx);
  const open = (subject) => h.getEl("noteSubjectTabs").onclick({ target: { closest: () => ({ dataset: { subject } }) } });
  const type = (id, value) => h.getEl("noteList").oninput({ target: { value, closest: () => ({ dataset: { id }, querySelector: () => ({}) }) } });
  const search = (value) => { h.getEl("noteSearch").value = value; h.getEl("noteSearch").oninput(); return h.getEl("noteList").innerHTML; };
  const texts = (tokens = []) => [...h.ctx.searchNotebook(tokens)].map((n) => n.text);

  // six subjects, each showing only its own notes
  assert.strictEqual((h.getEl("noteSubjectTabs").innerHTML.match(/data-subject=/g) || []).length, 6);
  type("a", "前鋸肌\n長胸神經 C5-C7");
  open(neuro);
  assert(h.getEl("noteList").innerHTML.includes("「神經」還沒有筆記"));
  type("b", "Brunnstrom 分期\n<b>第一期</b>軟癱");
  open(neuro);
  let html = h.getEl("noteList").innerHTML;
  assert(html.includes("Brunnstrom 分期") && !html.includes("前鋸肌"));
  assert(html.includes("&lt;b&gt;第一期") && !html.includes("<b>第一期"), "note text reached the page unescaped");

  // search: case-insensitive, every keyword must match, covers all six subjects
  assert(search("brunnstrom　軟癱").includes("Brunnstrom 分期"));
  assert(search("brunnstrom 骨折").includes("沒有符合的筆記"));
  assert(search("長胸").includes("其他科有 1 則"));
  search("");

  // editing replaces the note and moves it to the front; clearing it deletes it
  type("c", "第二則");
  type("b", "改過的內容");
  assert.deepStrictEqual(texts(), ["改過的內容", "第二則", "前鋸肌\n長胸神經 C5-C7"]);
  type("c", "  \n ");
  assert.strictEqual(texts().length, 2);

  // delete asks first and removes only that note
  const click = (id, cls, dataset = {}) => h.getEl("noteList").onclick({
    target: { closest: (sel) => (sel === ".note-card" ? { dataset: { id } } : sel === cls ? { dataset } : null) },
  });
  const clickDelete = (id) => click(id, ".note-delete");
  let pending = clickDelete("b");
  h.getEl("noticeCancel").onclick();
  await pending;
  assert.strictEqual(texts().length, 2);
  pending = clickDelete("b");
  h.getEl("noticeConfirm").onclick();
  await pending;
  assert.deepStrictEqual(texts(), ["前鋸肌\n長胸神經 C5-C7"]);

  // backup carries the notebook; an older backup without it leaves notes alone
  const backup = h.ctx.buildStudyBackupPayload();
  const h2 = createAppHarness();
  await h2.waitReady();
  h2.ctx.restoreStudyBackupPayload(backup);
  assert.strictEqual(h2.ctx.loadNotebook()[0].subject, basic);
  h2.ctx.restoreStudyBackupPayload({ data: {} });
  assert.strictEqual(h2.ctx.loadNotebook().length, 1);

  // images: kept outside localStorage, survive text edits, and an image alone keeps the note
  const fakeImages = (app) => {
    const map = new Map();
    const store = {
      get: (id) => ({ result: map.get(id) }),
      put: (src, id) => { map.set(id, src); },
      delete: (id) => map.delete(id),
      getAllKeys: () => ({ set onsuccess(fn) { fn({ target: { result: [...map.keys()] } }); } }),
    };
    app.ctx.withNoteImages = async (mode, run) => run(store);
    return map;
  };
  const images = fakeImages(h);
  h.ctx.shrinkNoteImage = async (file) => { if (file.bad) throw new Error("decode"); return `data:image/jpeg;base64,${file.name}`; };
  const upload = async (id, ...files) => { await click(id, ".note-add-img"); await h.getEl("noteImageFile").onchange({ target: { files } }); };
  const note = (app, id) => peek(app, `findNote("${id}") || null`);
  open(neuro);
  await upload("p", { name: "one" }, { name: "壞檔.pdf", bad: true }, { name: "two" });
  assert(h.getEl("noticeBar").innerHTML.includes("「壞檔.pdf」沒有加進去"));
  assert.strictEqual(note(h, "p").imgs.length, 2);
  assert.strictEqual(note(h, "p").subject, neuro);
  assert(!h.store.get("notebook").includes("data:image"), "image data must not go to localStorage");
  type("p", "有圖的筆記");
  type("p", "");
  assert.strictEqual(note(h, "p").imgs.length, 2);
  const [firstImg] = note(h, "p").imgs;
  pending = click("p", ".note-img-remove", { img: firstImg });
  h.getEl("noticeConfirm").onclick();
  await pending;
  assert(!images.has(firstImg) && images.size === 1);

  // export and import through the real buttons carry the images
  let file;
  h.ctx.URL = { createObjectURL: (blob) => { file = blob; return "blob:x"; } };
  await h.getEl("exportDataBtn").onclick();
  const json = await file.text();
  const h3 = createAppHarness();
  await h3.waitReady();
  const images3 = fakeImages(h3);
  images3.set("old", "data:image/jpeg;base64,old");
  const importFile = async (text) => {
    const done = h3.getEl("importDataFile").onchange({ target: { files: [{ text: async () => text }] } });
    await new Promise((r) => setTimeout(r, 0));
    h3.getEl("noticeConfirm").onclick();
    await done;
  };
  await importFile(json);
  assert.deepStrictEqual([...images3.entries()], [...images.entries()]);
  assert.deepStrictEqual(note(h3, "p"), note(h, "p"));
  // a backup may only bring in embedded images, never a link to another site
  await importFile(JSON.stringify({ data: {}, noteImages: { [note(h, "p").imgs[0]]: "https://example.com/x.png" } }));
  assert.deepStrictEqual([...images3.entries()], [...images.entries()]);

  // deleting the note deletes its images
  pending = clickDelete("p");
  h.getEl("noticeConfirm").onclick();
  await pending;
  assert.strictEqual(images.size, 0);

  // full storage: tell the user instead of losing the text silently
  h.ctx.localStorage.setItem = () => { throw new Error("QuotaExceededError"); };
  type("d", "存不下的筆記");
  assert(h.getEl("noticeBar").innerHTML.includes("筆記沒有存到"));

  // damaged data must not stop the page from loading
  for (const notebook of ["{oops", "null", '{"a":1}', '[null,{"id":"x"},{"id":"y","subject":"不存在","text":"z"}]']) {
    const bad = createAppHarness({ initialStorage: { notebook } });
    assert.strictEqual(bad.ctx.loadNotebook().length, 0);
  }
}

// ---------- 診所 ----------
const CLINIC_STEPS = ["ask", "test", "dx", "tx"];
const indexesWith = (c, step, field) => c[step].flatMap((it, i) => (it[field] ? [i] : []));
const perfectPicks = (c) => ({
  ask: indexesWith(c, "ask", "key"),
  test: indexesWith(c, "test", "key"),
  dx: indexesWith(c, "dx", "ok"),
  tx: indexesWith(c, "tx", "ok"),
});
// JSON roundtrip: objects from another vm realm never pass deepStrictEqual
const peek = (h, expr) => JSON.parse(vm.runInContext(`JSON.stringify(${expr})`, h.ctx));

async function openClinicHarness(clinicSave) {
  const h = createAppHarness({ initialStorage: { instantExplain: "0", ...(clinicSave && { clinicSave }) } });
  await h.waitReady();
  await h.ctx.openClinic();
  return h;
}

function clickClinic(h, dataset) {
  const el = { dataset, tagName: "BUTTON" };
  const closest = (sel) => (Object.keys(dataset).some((k) => sel.includes(`data-${k}`)) ? el : null);
  h.getEl("clinicBody").onclick({ target: { closest } });
}

function playClinic(h, c, picks) {
  h.ctx.startClinicCase(c.id);
  for (const step of CLINIC_STEPS) for (const i of picks[step] || []) h.ctx.clinicPick(step, i);
  h.ctx.finishClinicCase();
  return h.ctx.clinicScore(c, peek(h, "clinicSave.run.done"));
}

async function testClinicCaseData() {
  const man = JSON.parse(fs.readFileSync("data/manifest.json", "utf8"));
  const cases = JSON.parse(fs.readFileSync("data/cases.json", "utf8"));
  const bank = new Map();
  for (const { file } of man.chunks) {
    for (const q of JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join("data/chunks", file))))) {
      bank.set(`${q.exam}||${q.subject}||${q.num}`, q);
    }
  }

  assert.strictEqual(cases.length, man.subjects.length * 2);
  assert.strictEqual(new Set(cases.map((c) => c.id)).size, cases.length, "duplicate case id");
  for (const subject of man.subjects) {
    assert.strictEqual(cases.filter((c) => c.subject === subject).length, 2, `${subject} needs exactly 2 cases`);
  }

  const citeSubjects = ["基礎", "概論", "技術", "神經", "骨科", "心肺"];
  for (const c of cases) {
    for (const step of CLINIC_STEPS) {
      for (const it of c[step]) {
        const where = `${c.id} ${step}「${it.t}」`;
        const needed = step === "ask" || step === "test" ? ["t", "a", "why"] : ["t", "why"];
        for (const field of needed) assert(typeof it[field] === "string" && it[field].trim(), `${where} has no ${field}`);
        assert(!(it.harm && (it.ok || it.key)), `${where} is both right and harmful`);

        const cites = [...it.why.matchAll(/(\d{3})-([12]) (基礎|概論|技術|神經|骨科|心肺) (\d+)/g)];
        assert.strictEqual(cites.length, (it.why.match(/\d{3}-[12]/g) || []).length, `${where} has a malformed citation: ${it.why}`);
        for (const [text, year, term, tag, num] of cites) {
          const key = `${year}年第${term === "1" ? "一" : "二"}次||${man.subjects[citeSubjects.indexOf(tag)]}||${num}`;
          assert(bank.has(key), `${where} cites a missing question: ${text}`);
        }
      }
    }

    const right = perfectPicks(c);
    assert.strictEqual(right.dx.length, 1, `${c.id} needs exactly 1 correct dx`);
    assert.strictEqual(right.tx.length, 3, `${c.id} needs exactly 3 correct tx`);
    assert(right.ask.length * 2 + right.test.length * 5 <= 30, `${c.id} key items do not fit in 30 minutes`);
    assert(["test", "tx"].some((s) => indexesWith(c, s, "harm").length), `${c.id} has no harmful option`);

    assert.deepStrictEqual([c.exams.length, new Set(c.exams).size], [3, 3], `${c.id} needs 3 distinct closing questions`);
    for (const key of c.exams) {
      const q = bank.get(key);
      assert(q, `${c.id} closing question not in bank: ${key}`);
      assert.strictEqual(q.subject, c.subject, `${c.id} closing question from another subject: ${key}`);
      assert(!q.answers, `${key} has more than one answer`);
      assert(!/[承呈同依]上題/.test(q.q), `${key} is a linked question`);
      assert(![q.q, ...q.options].some((s) => s.includes("[IMG")), `${key} needs an image`);
    }
  }
}

async function testClinicScoring() {
  const cases = JSON.parse(fs.readFileSync("data/cases.json", "utf8"));
  const h = createAppHarness();
  await h.waitReady();

  // Cases are downloaded on the first open only
  const caseFetches = () => h.fetchedUrls.filter((u) => u.includes("cases.json")).length;
  assert.strictEqual(caseFetches(), 0);
  await h.getEl("clinicNavBtn").onclick();
  await h.ctx.openClinic();
  assert.strictEqual(caseFetches(), 1);

  for (const c of cases) {
    const right = perfectPicks(c);
    const best = () => peek(h, "clinicSave.best")[c.id];
    const keyCount = right.ask.length + right.test.length;
    const testFits = 30 - right.ask.length * 2 - right.test.length * 5 >= 5;

    // One harmful choice costs 20 plus the right choice it displaces
    let bestSoFar = 0;
    for (const step of ["test", "tx"]) {
      for (const bad of indexesWith(c, step, "harm")) {
        const extra = step === "test" && testFits;
        const lost = step === "tx" ? 10 : (extra ? 0 : 40 - Math.round((40 * (keyCount - 1)) / keyCount));
        const score = playClinic(h, c, { ...right, [step]: [...(extra ? right[step] : right[step].slice(1)), bad] });
        assert.strictEqual(score.total, 80 - lost, `${c.id} ${step} ${bad}`);
        assert(score.stars < 3);
        bestSoFar = Math.max(bestSoFar, score.stars);
        assert.strictEqual(best(), bestSoFar);
      }
    }

    // Perfect play is reachable within the time limit
    const perfect = playClinic(h, c, right);
    assert.strictEqual(perfect.total, 100, c.id);
    assert.strictEqual(perfect.stars, 3);
    assert.strictEqual(best(), 3);

    // Everything wrong stops at 0, and a worse replay keeps the best stars
    const wrong = (step) => c[step].flatMap((it, i) => (it.ok ? [] : [i]));
    const worst = playClinic(h, c, { test: indexesWith(c, "test", "harm"), dx: [wrong("dx")[0]], tx: wrong("tx") });
    assert(worst.harm > 0);
    assert.strictEqual(worst.total, 0);
    assert.strictEqual(worst.stars, 0);
    assert.strictEqual(peek(h, "clinicSave.run.finished"), true);
    assert.strictEqual(best(), 3);
  }
  assert.strictEqual(h.ctx.clinicRoomStars(h.ctx.shortSubjectName(cases[0].subject)), 6);
  assert.deepStrictEqual(JSON.parse(h.store.get("clinicSave")), peek(h, "clinicSave"));

  // Star thresholds: 40 key questions make every clue worth 1 point
  const flat = { ask: Array(40).fill({ key: true }), test: [], dx: [{ ok: true }], tx: Array(3).fill({ ok: true }) };
  const firstN = (n) => [...Array(n).keys()];
  for (const [clues, tx, total, stars] of [[30, 3, 90, 3], [29, 3, 89, 2], [15, 3, 75, 2], [14, 3, 74, 1], [0, 3, 60, 1], [9, 2, 59, 0]]) {
    const score = h.ctx.clinicScore(flat, { ask: firstN(clues), test: [], dx: [0], tx: firstN(tx) });
    assert.deepStrictEqual([score.total, score.stars], [total, stars]);
  }
}

async function testClinicVisitRules() {
  const c = JSON.parse(fs.readFileSync("data/cases.json", "utf8"))[0];
  const h = await openClinicHarness();
  const done = () => peek(h, "clinicSave.run.done");

  // Out of time or already done -> refused; spending the last minutes exactly is allowed
  for (const [attempts, asks, tests, left] of [
    [[["test", 6], ["ask", 1]], 0, 6, 0],
    [[["test", 5], ["ask", 3]], 2, 5, 1],
    [[["ask", 3], ["test", 5]], 3, 4, 4],
  ]) {
    h.ctx.startClinicCase(c.id);
    for (const [step, n] of attempts) {
      for (let i = 0; i < n; i++) {
        h.ctx.clinicPick(step, i);
        h.ctx.clinicPick(step, i);
      }
    }
    assert.deepStrictEqual([done().ask.length, done().test.length], [asks, tests]);
    assert.strictEqual(h.ctx.clinicMinutesLeft(peek(h, "clinicSave.run")), left);
  }

  // A harmful test warns at once, a safe one does not
  const harmful = indexesWith(c, "test", "harm")[0];
  h.ctx.startClinicCase(c.id);
  h.ctx.hideNotice();
  h.ctx.clinicPick("test", c.test.findIndex((it) => !it.harm));
  assert.strictEqual(h.getEl("noticeBar").hidden, true);
  h.ctx.clinicPick("test", harmful);
  assert.strictEqual(h.getEl("noticeBar").hidden, false);
  assert(h.getEl("noticeBar").innerHTML.includes(h.ctx.esc(c.test[harmful].why)));

  // One dx at a time; a 4th treatment is refused until one is unticked
  h.ctx.clinicPick("dx", 0);
  h.ctx.clinicPick("dx", 1);
  assert.deepStrictEqual(done().dx, [1]);
  for (const [i, expected] of [[0, [0]], [1, [0, 1]], [2, [0, 1, 2]], [3, [0, 1, 2]], [1, [0, 2]], [3, [0, 2, 3]]]) {
    h.ctx.clinicPick("tx", i);
    assert.deepStrictEqual(done().tx, expected);
  }

  // Finishing needs 1 dx and 3 tx
  for (const [dx, tx] of [[[], []], [[0], []], [[0], [0, 1]], [[], [0, 1, 2]]]) {
    playClinic(h, c, { dx, tx });
    assert.strictEqual(peek(h, "clinicSave.run.finished"), false);
    assert.deepStrictEqual(peek(h, "clinicSave.best"), {});
  }

  // Leaving: asks only when there is progress; cancel keeps the run, confirm clears it
  h.ctx.startClinicCase(c.id);
  h.ctx.hideNotice();
  await h.ctx.leaveClinicCase();
  assert.strictEqual(peek(h, "clinicSave.run"), null);
  h.ctx.startClinicCase(c.id);
  h.ctx.clinicPick("ask", 0);
  for (const [button, kept] of [["noticeCancel", true], ["noticeConfirm", false]]) {
    const before = peek(h, "clinicSave.run");
    const leaving = h.ctx.leaveClinicCase();
    assert.deepStrictEqual(peek(h, "clinicSave.run"), before);
    await h.ctx.openClinic(); // coming back to the tab while the question is still open
    h.getEl(button).onclick();
    await leaving;
    assert.deepStrictEqual(peek(h, "clinicSave.run"), kept ? before : null);
    assert.deepStrictEqual(JSON.parse(h.store.get("clinicSave")).run, kept ? before : null);
  }

  // The second tap of a double tap must not press what the new screen put under the finger
  h.ctx.startClinicCase(c.id);
  const { style } = h.ctx.document.body;
  clickClinic(h, { pick: "0" });
  assert(!style.pointerEvents);
  clickClinic(h, { step: "test", key: "next" });
  assert.strictEqual(style.pointerEvents, "none");
  await new Promise((r) => setTimeout(r, 450));
  assert.strictEqual(style.pointerEvents, "");
}

async function testClinicSaveAndBackup() {
  const cases = JSON.parse(fs.readFileSync("data/cases.json", "utf8"));
  const [c, other, third] = cases;
  const h = await openClinicHarness(JSON.stringify({ best: { [other.id]: 2 }, run: null }));
  h.ctx.startClinicCase(c.id);
  h.ctx.clinicPick("ask", 2);
  h.ctx.clinicPick("tx", 1);
  clickClinic(h, { step: "test" });
  h.ctx.clinicPick("test", 3);
  const stored = h.store.get("clinicSave");
  const good = JSON.parse(stored).run;
  assert.strictEqual(good.step, "test");
  assert.deepStrictEqual(good.done, { ask: [2], test: [3], dx: [], tx: [1] });

  // Reopening the page resumes the same step, order and choices
  const shownOrder = (x) => [...x.getEl("clinicBody").innerHTML.matchAll(/data-pick="(\d+)"/g)].map((m) => +m[1]);
  const reopened = await openClinicHarness(stored);
  assert.deepStrictEqual(peek(reopened, "clinicSave"), JSON.parse(stored));
  assert.deepStrictEqual(shownOrder(reopened), good.order.test);

  // Corrupted saves fall back to the patient list and keep valid stars
  const best = { [c.id]: 2, [other.id]: 99, [third.id]: "x" };
  const cleanBest = { [c.id]: 2, [other.id]: 3, [third.id]: 0 };
  const brokenRuns = {
    "unknown id": { ...good, id: "nobody" },
    "unknown step": { ...good, step: "lunch" },
    "inherited step name": { ...good, step: "constructor" },
    "over the time limit": { ...good, done: { ...good.done, ask: good.order.ask, test: good.order.test } },
    "too many dx": { ...good, done: { ...good.done, dx: good.order.dx } },
    "too many tx": { ...good, done: { ...good.done, tx: good.order.tx } },
    "index out of range": { ...good, done: { ...good.done, ask: [c.ask.length] } },
    "repeated index": { ...good, done: { ...good.done, ask: [0, 0] } },
    "order too short": { ...good, order: { ...good.order, tx: good.order.tx.slice(1) } },
    "missing lists": { id: good.id, step: good.step },
  };
  for (const [name, saved, expected] of [
    ["bad JSON", stored.slice(0, -1), {}],
    ["not an object", "7", {}],
    ...Object.entries(brokenRuns).map(([k, run]) => [k, JSON.stringify({ best, run }), cleanBest]),
  ]) {
    const x = await openClinicHarness(saved);
    assert.deepStrictEqual(peek(x, "clinicSave"), { best: expected, run: null }, name);
    assert(cases.every((p) => x.getEl("clinicBody").innerHTML.includes(`data-case="${p.id}"`)), name);
  }

  // Another browser tab saved stars meanwhile: saving here keeps them
  reopened.store.set("clinicSave", JSON.stringify({ best: { [third.id]: 3 }, run: null }));
  reopened.ctx.clinicPick("ask", 0);
  assert.deepStrictEqual(JSON.parse(reopened.store.get("clinicSave")).best, { [other.id]: 2, [third.id]: 3 });

  // Backup carries the clinic; an already open clinic shows the restored progress and does not overwrite it
  const backup = h.ctx.buildStudyBackupPayload();
  assert.strictEqual(backup.data.clinicSave, stored);
  const h2 = await openClinicHarness(JSON.stringify({ best: { [third.id]: 1 }, run: null }));
  h2.ctx.startClinicCase(other.id);
  h2.ctx.restoreStudyBackupPayload(backup);
  await h2.ctx.openClinic();
  assert.strictEqual(h2.store.get("clinicSave"), stored);
  assert.deepStrictEqual(peek(h2, "clinicSave"), JSON.parse(stored));
}

async function testClinicClosingQuiz() {
  const c = JSON.parse(fs.readFileSync("data/cases.json", "utf8"))[0];
  const h = await openClinicHarness();
  playClinic(h, c, perfectPicks(c));
  const draft = JSON.stringify({ items: [{ q: "未完成" }] });
  for (const [button, kept] of [["noticeCancel", true], ["noticeConfirm", false]]) {
    h.store.set("quizDraft", draft);
    const starting = h.ctx.startClinicQuiz();
    h.getEl(button).onclick();
    await starting;
    assert.strictEqual(h.store.get("quizDraft") === draft, kept, button);
  }
  const quiz = vm.runInContext("picked", h.ctx);
  const keys = Array.from(quiz, (q) => h.ctx.getQKey(q));
  assert.deepStrictEqual([...keys].sort(), [...c.exams].sort());
  h.ctx.saveQuizDraft();
  h.ctx.renderResumeDraftCard();
  assert(h.getEl("resumeDraftMeta").textContent.startsWith("病例考題"));

  quiz.forEach((q, i) => { h.getEl(`q${i}`)._checkedIdx = i ? q.answer : (q.answer + 1) % 4; });
  await h.ctx.submit({ preventDefault() {} });
  assert.deepStrictEqual(JSON.parse(h.store.get("wrongBook")).map((q) => h.ctx.getQKey(q)), [keys[0]]);
  const [entry] = JSON.parse(h.store.get("examHistory"));
  assert(entry.subject.startsWith("[病例]"), entry.subject);
  assert.deepStrictEqual([entry.correct, entry.total], [2, 3]);

  // 再抽一次 goes back to a normal quiz with the count from the home page
  h.getEl("retry").onclick();
  while (peek(h, "isLoadingQuiz")) await new Promise((r) => setTimeout(r, 5));
  assert.strictEqual(peek(h, "lastMode"), "normal");
  assert.strictEqual(peek(h, "picked.length"), 5);
}

async function testClinicEscaping() {
  const h = await openClinicHarness();
  const c = vm.runInContext("clinicCases[0]", h.ctx);
  const fields = [];
  const poison = (obj, field, name) => {
    obj[field] = `<b title="${name}">`;
    fields.push(name);
  };
  poison(c, "name", "name");
  poison(c, "chief", "chief");
  for (const step of CLINIC_STEPS) {
    for (const it of c[step]) for (const f of ["t", "a", "why"]) if (it[f]) poison(it, f, `${step}.${f}`);
  }

  let html = "";
  const collect = () => { html += ["clinicBody", "clinicScene", "noticeBar"].map((id) => h.getEl(id).innerHTML).join(""); };
  h.ctx.renderClinic();
  collect();
  h.ctx.startClinicCase(c.id);
  const picks = { ask: [0], test: indexesWith(c, "test", "harm"), dx: [0], tx: [0, 1, 2] };
  for (const step of CLINIC_STEPS) {
    clickClinic(h, { step });
    for (const i of picks[step]) h.ctx.clinicPick(step, i);
    collect();
  }
  h.ctx.finishClinicCase();
  collect();
  assert(!html.includes("<b title="), "patient text reached the page unescaped");
  for (const name of new Set(fields)) assert(html.includes(`&lt;b title=&quot;${name}&quot;&gt;`), `${name} is never shown`);
}

(async () => {
  await testChunksAndDecompression();
  await testServiceWorker();
  await testLazySamplingAndFallbackCap();
  await testBlankSubmitAndRaces();
  await testStatsAndTrends();
  await testPwaAndPopupFallback();
  await testFirstTimeUiDefaults();
  await testInstantExplainMode();
  await testTabLayoutAndSettings();
  await testPowerUpgrades();
  await testNotebook();
  await testClinicCaseData();
  await testClinicScoring();
  await testClinicVisitRules();
  await testClinicSaveAndBackup();
  await testClinicClosingQuiz();
  await testClinicEscaping();
  console.log("All test.js suites passed!");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
