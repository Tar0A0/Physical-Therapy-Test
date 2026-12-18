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
          const abs = new URL(u, BASE_URL).href;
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
      body: { appendChild() {}, removeChild() {} },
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

  vm.runInNewContext(fs.readFileSync("app.js", "utf8"), ctx);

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

  const swCtx = {
    URL,
    caches: swCaches,
    self: {
      location: { origin: "https://example.com", href: `${BASE_URL}sw.js` },
      addEventListener: (ev, fn) => { handlers[ev] = fn; },
      skipWaiting: async () => {},
      clients: { claim: async () => {} },
    },
    fetch: async (req) => {
      const u = typeof req === "string" ? req : req.url;
      netFetches.push(u);
      if (!online) throw new Error("offline");
      return { ok: true, status: 200, url: u, body: serverHtml, clone() { return { ...this }; } };
    },
  };
  vm.runInNewContext(fs.readFileSync("sw.js", "utf8"), swCtx);

  let p;
  handlers.install({ waitUntil: (x) => { p = x; } });
  await p;
  assert.strictEqual(swCaches.stores.get("pt-exam-app-v1").size, 8);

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
  for (const tab of ["draw", "wrong", "stats", "settings"]) {
    assert(html.includes(`data-tab="${tab}"`), `missing nav tab ${tab}`);
    assert(html.includes(`data-tab-panel="${tab}"`), `missing tab panel ${tab}`);
  }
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
  console.log("All test.js suites passed!");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
