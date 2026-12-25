const $ = (id) => document.getElementById(id);
let manifest = null;
let chunkByPair = new Map();
const chunkCache = new Map();
const inFlightChunks = new Map();
let customBank = null;
let picked = [];
let lastMode = "normal";
let isLoadingQuiz = false;
let isGrading = false;
let quizInstantExplain = false;
let quizFinalized = false;
let submitToken = 0;
let lastNavIdx = -1;
let noticeTimer = null;
let pendingConfirmResolve = null;
let noticeEscHandler = null;
let quizStartTime = 0;
let quizElapsedOffsetMs = 0;
let quizTimerInterval = null;
let quizReviewFilter = "all";
let quizPrevSeenJson = "{}";
let activeReviewSubTab = "wrong";
let lastSessionWrongRaw = [];

function formatDuration(ms) {
  const totalSec = Math.max(0, Math.floor((ms || 0) / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

function getQuizElapsedMs() {
  if (!quizStartTime) return quizElapsedOffsetMs;
  return quizElapsedOffsetMs + Math.max(0, Date.now() - quizStartTime);
}

function stopQuizTimer() {
  if (quizTimerInterval) {
    clearInterval(quizTimerInterval);
    quizTimerInterval = null;
  }
  if (quizStartTime) {
    quizElapsedOffsetMs += Math.max(0, Date.now() - quizStartTime);
    quizStartTime = 0;
  }
}

function startQuizTimer(initialOffsetMs = 0) {
  stopQuizTimer();
  quizElapsedOffsetMs = Math.max(0, Number(initialOffsetMs) || 0);
  quizStartTime = Date.now();
  const tick = () => {
    const el = $("quizTimer");
    if (el) el.textContent = formatDuration(getQuizElapsedMs());
  };
  tick();
  if (typeof setInterval === "function") {
    quizTimerInterval = setInterval(tick, 1000);
  }
}

function applyTheme(mode) {
  const val = mode === "dark" || mode === "light" ? mode : "auto";
  document.documentElement?.setAttribute?.("data-theme", val);
  if ($("themeMode")) $("themeMode").value = val;
}

function applyFontSize(size) {
  const val = size === "large" || size === "xlarge" ? size : "normal";
  document.documentElement?.setAttribute?.("data-font-size", val);
  if ($("fontSizeMode")) $("fontSizeMode").value = val;
}

function getLocalDateKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function loadDailyLog() {
  try {
    const parsed = JSON.parse(localStorage.getItem("dailyStudyLog") || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function recordDailyActivity(count) {
  if (!count || count <= 0) return;
  const log = loadDailyLog();
  const today = getLocalDateKey();
  log[today] = (Number(log[today]) || 0) + count;
  localStorage.setItem("dailyStudyLog", JSON.stringify(log));
  renderStreakLine();
}

function computeStudyStreak(log = loadDailyLog()) {
  const today = new Date();
  const todayKey = getLocalDateKey(today);
  const todayCount = Number(log[todayKey]) || 0;
  let streakDays = 0;
  const cursor = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  if (todayCount === 0) {
    cursor.setDate(cursor.getDate() - 1);
  }
  while (true) {
    const k = getLocalDateKey(cursor);
    if ((Number(log[k]) || 0) > 0) {
      streakDays++;
      cursor.setDate(cursor.getDate() - 1);
    } else {
      break;
    }
  }
  const totalDays = Object.values(log).filter((v) => Number(v) > 0).length;
  return { todayCount, streakDays, totalDays };
}

function renderStreakLine() {
  const el = $("streakLine");
  if (!el) return;
  const { todayCount, streakDays } = computeStudyStreak();
  if (todayCount === 0 && streakDays === 0) {
    el.hidden = true;
    el.textContent = "";
    return;
  }
  const parts = [];
  if (todayCount > 0) parts.push(`今日已刷 ${todayCount} 題`);
  if (streakDays > 0) parts.push(`連續練習 ${streakDays} 天`);
  el.textContent = parts.join("・");
  el.hidden = false;
}

function loadQuestionNotes() {
  try {
    const parsed = JSON.parse(localStorage.getItem("questionNotes") || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function getQuestionNote(key) {
  return loadQuestionNotes()[key] || "";
}

function saveQuestionNote(key, text) {
  const notes = loadQuestionNotes();
  const clean = String(text || "").trim();
  if (clean) notes[key] = clean;
  else delete notes[key];
  localStorage.setItem("questionNotes", JSON.stringify(notes));
}

function loadBookmarks() {
  try {
    const saved = JSON.parse(localStorage.getItem("bookmarkedQuestions") || "[]");
    if (!Array.isArray(saved)) return [];
    return saved.map((item) => {
      const canon = findLoadedQuestion(item);
      return canon ? { ...canon, savedTime: item.savedTime || "" } : item;
    });
  } catch {
    return [];
  }
}

function isQuestionBookmarked(key) {
  try {
    const saved = JSON.parse(localStorage.getItem("bookmarkedQuestions") || "[]");
    return Array.isArray(saved) && saved.some((item) => getQKey(item) === key);
  } catch {
    return false;
  }
}

function toggleBookmarkQuestion(rawQ) {
  const key = getQKey(rawQ);
  const list = JSON.parse(localStorage.getItem("bookmarkedQuestions") || "[]");
  const idx = list.findIndex((item) => getQKey(item) === key);
  let added = false;
  if (idx >= 0) {
    list.splice(idx, 1);
  } else {
    list.unshift({
      exam: rawQ.exam || "",
      subject: rawQ.subject || "",
      num: rawQ.num || 0,
      q: rawQ.q,
      options: rawQ.options,
      answer: rawQ.answer,
      ...(rawQ.answers ? { answers: rawQ.answers } : {}),
      explain: rawQ.explain || "",
      ...(rawQ.optionExplains ? { optionExplains: rawQ.optionExplains } : {}),
      savedTime: new Date().toLocaleString(),
    });
    added = true;
  }
  localStorage.setItem("bookmarkedQuestions", JSON.stringify(list));
  renderBookmarks();
  return added;
}

function openImgLightbox(src) {
  const box = $("imgLightbox");
  const img = $("imgLightboxImg");
  if (!box || !img || !src) return;
  img.src = src;
  box.hidden = false;
}

function closeImgLightbox() {
  const box = $("imgLightbox");
  const img = $("imgLightboxImg");
  if (!box) return;
  box.hidden = true;
  if (img) img.src = "";
}

function hideNotice(resolveValue = false) {
  if (noticeTimer) {
    clearTimeout(noticeTimer);
    noticeTimer = null;
  }
  if (noticeEscHandler && typeof document.removeEventListener === "function") {
    document.removeEventListener("keydown", noticeEscHandler);
  }
  noticeEscHandler = null;
  const bar = $("noticeBar");
  if (bar) {
    bar.hidden = true;
    bar.innerHTML = "";
  }
  if (pendingConfirmResolve) {
    const resolve = pendingConfirmResolve;
    pendingConfirmResolve = null;
    resolve(resolveValue);
  }
}

function showNotice(message, type = "info", durationMs = type === "err" ? 6000 : 4500, actionLink = null) {
  hideNotice(false);
  const bar = $("noticeBar");
  if (!bar) return;
  bar.className = "notice-bar" + (type && type !== "info" && type !== "ok" ? ` is-${type}` : "");
  bar.setAttribute("role", "status");
  const linkHtml = actionLink?.url
    ? `<a class="notice-link" href="${esc(actionLink.url)}" target="_blank" rel="noopener">${esc(actionLink.text || "開啟連結")}</a>`
    : "";
  bar.innerHTML =
    `<div class="notice-msg">${esc(message)}</div>` +
    linkHtml +
    `<button type="button" id="noticeCloseBtn" class="notice-close" aria-label="關閉提示">✕</button>`;
  bar.hidden = false;
  if ($("noticeCloseBtn")) $("noticeCloseBtn").onclick = () => hideNotice(false);
  if (durationMs > 0) {
    noticeTimer = setTimeout(() => hideNotice(false), durationMs);
  }
}

function askConfirm(message, { confirmText = "確定", cancelText = "取消", danger = false } = {}) {
  hideNotice(false);
  const bar = $("noticeBar");
  if (!bar) return Promise.resolve(false);
  return new Promise((resolve) => {
    pendingConfirmResolve = resolve;
    bar.className = "notice-bar" + (danger ? " is-danger" : " is-warn");
    bar.setAttribute("role", "alertdialog");
    bar.innerHTML =
      `<div class="notice-msg">${esc(message)}</div>` +
      `<div class="notice-actions">` +
      `<button type="button" id="noticeCancel" class="secondary notice-btn">${esc(cancelText)}</button>` +
      `<button type="button" id="noticeConfirm" class="notice-btn${danger ? " danger" : ""}">${esc(confirmText)}</button>` +
      `</div>`;
    bar.hidden = false;
    if ($("noticeConfirm")) $("noticeConfirm").onclick = () => hideNotice(true);
    if ($("noticeCancel")) $("noticeCancel").onclick = () => hideNotice(false);
    if (typeof document.addEventListener === "function") {
      noticeEscHandler = (ev) => {
        if (ev.key === "Escape") hideNotice(false);
      };
      document.addEventListener("keydown", noticeEscHandler);
    }
  });
}

function scrollToQuestion(idx) {
  const box = $(`q${idx}`);
  if (!box) return;
  const navH = $("quizNav")?.offsetHeight || 96;
  box.style.scrollMarginTop = `${navH + 12}px`;
  box.scrollIntoView({ behavior: "smooth", block: "start" });
  const grid = $("quizNumGrid");
  if (grid) {
    grid.querySelectorAll(".q-chip.current").forEach((el) => el.classList.remove("current"));
    grid.querySelector(`.q-chip[data-qidx="${idx}"]`)?.classList.add("current");
  }
  lastNavIdx = idx;
}

function updateQuizProgress() {
  const progressEl = $("quizProgress");
  if (!progressEl || !picked.length) return;
  let answered = 0;
  let rightCount = 0;
  let wrongCount = 0;
  const grid = $("quizNumGrid");
  for (let i = 0; i < picked.length; i++) {
    const q = picked[i];
    const isChecked = Boolean(q?._revealed || $(`q${i}`)?.querySelector("input:checked"));
    if (isChecked) answered++;
    if (q?._revealed) {
      if (q._ok) rightCount++;
      else wrongCount++;
    }
    const chip = grid?.querySelector(`.q-chip[data-qidx="${i}"]`);
    if (chip) {
      if (!q?._revealed) chip.classList.toggle("answered", isChecked);
      chip.classList.toggle("flagged", Boolean(q?._flagged));
    }
  }
  const remaining = picked.length - answered;
  if (quizInstantExplain) {
    progressEl.innerHTML = `作答進度：<strong>${answered} / ${picked.length}</strong>${answered > 0 ? `（答對 ${rightCount}、答錯 ${wrongCount}）` : `（剩 ${remaining} 題）`}`;
  } else {
    progressEl.innerHTML = `作答進度：<strong>${answered} / ${picked.length}</strong>${remaining > 0 ? `（剩 ${remaining} 題）` : "（已全部作答）"}`;
  }
  const fillEl = $("quizProgressFill");
  if (fillEl) fillEl.style.width = `${Math.round((answered / picked.length) * 100)}%`;
  const jumpBtn = $("jumpUnanswered");
  if (jumpBtn) jumpBtn.hidden = answered >= picked.length;
}

async function fetchJsonMaybeGzip(url, fetchOpts = {}) {
  const resp = await fetch(url, fetchOpts);
  if (!resp.ok) throw new Error(`HTTP ${resp.status} 載入失敗：${url}`);
  const bytes = new Uint8Array(await resp.arrayBuffer());
  const isGzip = bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
  if (!isGzip) {
    return JSON.parse(new TextDecoder("utf-8").decode(bytes));
  }
  if (typeof DecompressionStream !== "function") {
    throw new Error("此瀏覽器不支援 gzip 解壓縮（DecompressionStream），請更新瀏覽器後再試。");
  }
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return await new Response(stream).json();
}

async function loadManifest(bustCache = false) {
  const url = bustCache ? `data/manifest.json?t=${Date.now()}` : "data/manifest.json";
  const data = await fetchJsonMaybeGzip(url, { cache: "no-cache" });
  const rawChunks = Array.isArray(data?.chunks) ? data.chunks : [];
  const exams = Array.isArray(data?.exams) ? data.exams : [];
  const subjects = Array.isArray(data?.subjects) ? data.subjects : [];
  chunkByPair = new Map();
  const hydratedChunks = rawChunks.map((c) => {
    const exam = exams[c.e] || "";
    const subject = subjects[c.s] || "";
    const entry = {
      ...c,
      exam,
      subject,
      key: `${exam}||${subject}`,
    };
    chunkByPair.set(entry.key, entry);
    return entry;
  });
  manifest = {
    version: data?.version || 1,
    buildId: data?.buildId || "",
    total: Number(data?.total) || hydratedChunks.reduce((s, c) => s + (c.count || 0), 0),
    exams,
    subjects,
    chunks: hydratedChunks,
  };
  return manifest;
}

const PWA_DATA_CACHE = "pt-exam-data-v1";
let isCachingOffline = false;
let deferredInstallPrompt = null;

function getChunkUrl(chunk) {
  const ver = manifest?.buildId || manifest?.version || "";
  return ver ? `data/chunks/${chunk.file}?v=${encodeURIComponent(ver)}` : `data/chunks/${chunk.file}`;
}

function resolveAppUrl(relUrl) {
  try {
    if (typeof location !== "undefined" && location.href && location.protocol !== "file:") {
      return new URL(relUrl, location.href).href;
    }
  } catch {}
  return relUrl;
}

async function runPool(items, limit, fn) {
  let nextIdx = 0;
  const workers = Math.min(limit, items.length);
  await Promise.all(Array.from({ length: workers }, async () => {
    while (nextIdx < items.length) await fn(items[nextIdx++]);
  }));
}

async function refreshOfflineCacheStatus() {
  const btn = $("offlineCacheBtn");
  if (!btn || !manifest || isCachingOffline) return;
  const total = manifest.chunks.length;
  const isFile = typeof location !== "undefined" && location.protocol === "file:";
  if (isFile || typeof caches === "undefined") {
    btn.textContent = "離線下載全題庫（約 2.4 MB）";
    return;
  }
  try {
    const cache = await caches.open(PWA_DATA_CACHE);
    const keySet = new Set((await cache.keys()).map((r) => r.url || String(r)));
    let cachedCount = 0;
    for (const c of manifest.chunks) {
      const rel = getChunkUrl(c);
      if (keySet.has(resolveAppUrl(rel)) || keySet.has(rel)) cachedCount++;
    }
    if (cachedCount >= total && total > 0) {
      btn.textContent = `離線題庫已就緒（${total}/${total}）`;
    } else if (cachedCount > 0) {
      btn.textContent = `離線下載全題庫（已快取 ${cachedCount}/${total}）`;
    } else {
      btn.textContent = "離線下載全題庫（約 2.4 MB）";
    }
  } catch {}
}

async function downloadAllChunksOffline() {
  if (isCachingOffline) return;
  const isFile = typeof location !== "undefined" && location.protocol === "file:";
  if (isFile) {
    return showNotice("file:// 本機檔案模式無法啟用離線快取，請使用網頁伺服器或 GitHub Pages 開啟。", "warn");
  }
  if (typeof caches === "undefined") {
    return showNotice("此瀏覽器環境不支援離線快取（Cache Storage）。", "err");
  }
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return showNotice("目前處於離線狀態，請連線後再下載全題庫。", "warn");
  }

  const btn = $("offlineCacheBtn");
  isCachingOffline = true;
  if (btn) {
    btn.disabled = true;
    btn.textContent = "準備下載離線題庫…";
  }

  try {
    if (!manifest) await loadManifest();
    const cache = await caches.open(PWA_DATA_CACHE);
    const total = manifest.chunks.length;
    const expectedUrls = new Set();
    const toFetch = [];

    const existingKeys = await cache.keys();
    const keySet = new Set(existingKeys.map((r) => r.url || String(r)));

    for (const c of manifest.chunks) {
      const rel = getChunkUrl(c);
      const abs = resolveAppUrl(rel);
      expectedUrls.add(abs);
      expectedUrls.add(rel);
      if (!keySet.has(abs) && !keySet.has(rel)) toFetch.push({ rel, abs });
    }

    let done = total - toFetch.length;
    if (btn) btn.textContent = `下載離線題庫中 (${done}/${total})…`;

    if (toFetch.length) {
      const hasSwController = typeof navigator !== "undefined" && Boolean(navigator.serviceWorker?.controller);
      await runPool(toFetch, 6, async (item) => {
        const resp = await fetch(item.rel);
        if (!resp.ok) throw new Error(`HTTP ${resp.status} 下載失敗：${item.rel}`);
        if (!hasSwController) {
          await cache.put(item.abs, resp);
        }
        done++;
        if (btn) btn.textContent = `下載離線題庫中 (${done}/${total})…`;
      });
    }

    for (const req of existingKeys) {
      const u = req.url || String(req);
      if (u.includes("/data/chunks/") && !expectedUrls.has(u)) {
        await cache.delete(req);
      }
    }

    showNotice("全題庫離線下載完成（約 2.4 MB），無網路也能完整刷題！", "ok");
  } catch (err) {
    showNotice(`離線題庫下載失敗：${err?.message || err}`, "err");
  } finally {
    isCachingOffline = false;
    if (btn) btn.disabled = false;
    await refreshOfflineCacheStatus();
  }
}

async function loadChunk(chunk) {
  if (!chunk) return [];
  if (chunkCache.has(chunk.file)) return chunkCache.get(chunk.file);
  if (inFlightChunks.has(chunk.file)) return inFlightChunks.get(chunk.file);
  const url = getChunkUrl(chunk);
  const p = fetchJsonMaybeGzip(url)
    .then((arr) => {
      chunkCache.set(chunk.file, arr);
      return arr;
    })
    .finally(() => {
      inFlightChunks.delete(chunk.file);
    });
  inFlightChunks.set(chunk.file, p);
  return p;
}

async function loadChunks(chunks, onProgress) {
  const unique = [];
  const seenFiles = new Set();
  for (const c of chunks) {
    if (c && !seenFiles.has(c.file)) {
      seenFiles.add(c.file);
      unique.push(c);
    }
  }
  const total = unique.length;
  let done = 0;
  const toFetch = [];
  for (const c of unique) {
    if (chunkCache.has(c.file)) done++;
    else toFetch.push(c);
  }
  if (onProgress) onProgress(done, total);
  if (!toFetch.length) return unique.map((c) => chunkCache.get(c.file));

  await runPool(toFetch, 6, async (chunk) => {
    await loadChunk(chunk);
    done++;
    if (onProgress) onProgress(done, total);
  });
  refreshOfflineCacheStatus();
  return unique.map((c) => chunkCache.get(c.file));
}

function getMatchingChunks(exam = $("exam").value || "全部", subject = $("subject").value || "全部") {
  if (!manifest) return [];
  return manifest.chunks.filter(
    (c) => (exam === "全部" || c.exam === exam) && (subject === "全部" || c.subject === subject)
  );
}

function forEachChunkNum(chunk, fn) {
  if (chunk.nums) {
    for (let i = 0; i < chunk.nums.length; i++) fn(chunk.nums[i]);
  } else {
    for (let num = 1; num <= chunk.count; num++) fn(num);
  }
}

function getChunkQuestionKey(chunk, num) {
  return `${chunk.exam}||${chunk.subject}||${num}`;
}

function maybePrefetchSelection() {
  if (customBank || !manifest) return;
  const chunks = getMatchingChunks();
  if (chunks.length === 1) {
    loadChunk(chunks[0]).catch(() => {});
  }
}

// ---------- 題庫：內建（分割 gzip 分塊）or 匯入的 CSV（存在瀏覽器 localStorage） ----------
async function loadBank() {
  const saved = JSON.parse(localStorage.getItem("examBank") || "null");
  if (saved && saved.length) {
    customBank = saved;
    $("bankInfo").textContent = `目前題庫：匯入的 CSV（${customBank.length} 題）`;
    if ($("resetBank")) $("resetBank").hidden = false;
    const exams = ["全部", ...new Set(customBank.map((q) => q.exam).filter(Boolean))];
    $("exam").innerHTML = exams.map((x) => `<option>${esc(x)}</option>`).join("");
    $("exam").closest("label").hidden = exams.length <= 1;
    const subjects = ["全部", ...new Set(customBank.map((q) => q.subject))];
    $("subject").innerHTML = subjects.map((s) => `<option>${esc(s)}</option>`).join("");
    $("start").disabled = false;
    updateRepeatInfo();
    renderWrongBook();
    return;
  }

  customBank = null;
  if ($("resetBank")) $("resetBank").hidden = true;
  if (!manifest) {
    $("bankInfo").textContent = "目前題庫：正在載入題庫索引…";
    $("start").disabled = true;
    try {
      await loadManifest();
    } catch (err) {
      const isFile = typeof location !== "undefined" && location.protocol === "file:";
      $("bankInfo").textContent = isFile
        ? "目前為 file:// 本機檔案模式，瀏覽器安全性限制無法直接讀取分割題庫，請改用 node sync-moex.js --serve 開啟。"
        : `題庫索引載入失敗：${err.message}`;
      $("repeatInfo").textContent = "";
      renderWrongBook();
      return;
    }
  }

  const firstYear = manifest.exams[0]?.match(/^\d+/)?.[0];
  const lastYear = manifest.exams[manifest.exams.length - 1]?.match(/^\d+/)?.[0];
  const rangeText = firstYear && lastYear && firstYear !== lastYear ? `${firstYear}–${lastYear} 年，` : "";
  $("bankInfo").textContent = `歷屆國考題庫（${rangeText}共 ${manifest.total.toLocaleString()} 題）`;
  const exams = ["全部", ...manifest.exams];
  $("exam").innerHTML = exams.map((x) => `<option>${esc(x)}</option>`).join("");
  $("exam").closest("label").hidden = exams.length <= 1;
  const subjects = ["全部", ...manifest.subjects];
  $("subject").innerHTML = subjects.map((s) => `<option>${esc(s)}</option>`).join("");
  $("start").disabled = false;
  updateRepeatInfo();
  maybePrefetchSelection();
  renderWrongBook();
  refreshOfflineCacheStatus();
}

// 簡易 CSV 解析（支援雙引號包住含逗號/換行的欄位）
function parseCSV(text) {
  const rows = [];
  let row = [], field = "", quoted = false;
  text = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((f) => f.trim()));
}

// CSV 欄位：科目,題目,選項A,選項B,選項C,選項D,答案(A~D),解說
function csvToQuestions(text) {
  const rows = parseCSV(text).slice(1); // 跳過標題列
  const letters = "ABCDEFGH";
  const out = [], errors = [];
  rows.forEach((r, idx) => {
    const [subject, q, ...rest] = r.map((f) => f.trim());
    const explain = rest.pop();
    const ans = rest.pop()?.toUpperCase();
    const options = rest.filter(Boolean);
    const answer = letters.indexOf(ans);
    if (!q || options.length < 2 || answer < 0 || answer >= options.length) {
      errors.push(idx + 2); // Excel 列號
    } else {
      out.push({ subject: subject || "未分類", q, options, answer, explain });
    }
  });
  return { out, errors };
}

$("csvFile").onchange = async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const { out, errors } = csvToQuestions(await file.text());
  e.target.value = "";
  if (!out.length) return showNotice("沒有讀到任何題目，請確認 CSV 格式（存成「CSV UTF-8」）。", "err");
  localStorage.setItem("examBank", JSON.stringify(out));
  loadBank();
  showNotice(`已匯入 ${out.length} 題` + (errors.length ? `\n略過格式錯誤的列：${errors.join(", ")}` : ""), "ok");
};

$("resetBank").onclick = () => {
  localStorage.removeItem("examBank");
  loadBank();
};

// ---------- 抽題 ----------
function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function esc(s) {
  return String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

function fmt(s) {
  return esc(s)
    .replace(/(\[IMG:[^\]]+\])(?:\s*\[IMG:[^\]]+\])+/g, "$1")
    .replace(/(?:^|\n)((?:\|[^\n]+\|(?:\n|$))+)/g, (_, block) => {
      const rows = block
        .trim()
        .split("\n")
        .map((r) => "<tr>" + r.slice(1, -1).split("|").map((c) => `<td>${c.trim()}</td>`).join("") + "</tr>")
        .join("");
      return `<table class="q-table"><tbody>${rows}</tbody></table>`;
    })
    .replace(/\n/g, "<br>")
    .replace(/\[IMG:([^\]]+)\]/g, '<img src="img/$1" class="q-img" alt="附圖" />')
    .replace(/\[IMG_INLINE:([^\]]+)\]/g, '<img src="img/$1" class="q-img-inline" alt="符號" />');
}

function loadSeenMap() {
  try {
    return JSON.parse(localStorage.getItem("seenQuestions") || "{}") || {};
  } catch {
    return {};
  }
}

function saveSeenMap(map) {
  localStorage.setItem("seenQuestions", JSON.stringify(map));
}

function getRepeatWindowMs() {
  const mode = $("noRepeatMode")?.value || "paper";
  if (mode === "off") return null;
  if (mode === "paper") return Infinity;
  const table = {
    "1h": 3600e3,
    "6h": 6 * 3600e3,
    "24h": 24 * 3600e3,
    "3d": 3 * 86400e3,
    "7d": 7 * 86400e3,
    "30d": 30 * 86400e3,
  };
  if (table[mode]) return table[mode];
  return Math.max(1, +$("noRepeatHours")?.value || 12) * 3600e3;
}

function isKeySeen(key, seenMap, now, winMs) {
  if (winMs === null) return false;
  const ts = seenMap[key];
  if (!ts) return false;
  if (winMs === Infinity) return true;
  return now - ts < winMs;
}

function isQuestionSeen(q, seenMap, now, winMs) {
  return isKeySeen(getQKey(q), seenMap, now, winMs);
}

function getFilteredCustomPool() {
  if (!customBank) return [];
  const exam = $("exam").value || "全部";
  const subject = $("subject").value || "全部";
  return customBank.filter((q) => (exam === "全部" || q.exam === exam) && (subject === "全部" || q.subject === subject));
}

function updateRepeatInfo() {
  if (!$("noRepeatMode")) return;
  const mode = $("noRepeatMode").value;
  $("customHoursWrap").hidden = mode !== "custom";
  const seenMap = loadSeenMap();
  const now = Date.now();
  const winMs = getRepeatWindowMs();
  let totalCount = 0;
  let seenCount = 0;
  let everSeenCount = 0;

  if (customBank) {
    const basePool = getFilteredCustomPool();
    totalCount = basePool.length;
    for (const q of basePool) {
      const key = getQKey(q);
      if (seenMap[key]) everSeenCount++;
      if (isKeySeen(key, seenMap, now, winMs)) seenCount++;
    }
  } else if (manifest) {
    for (const c of getMatchingChunks()) {
      totalCount += c.count;
      forEachChunkNum(c, (num) => {
        const key = getChunkQuestionKey(c, num);
        if (seenMap[key]) everSeenCount++;
        if (isKeySeen(key, seenMap, now, winMs)) seenCount++;
      });
    }
  } else {
    return;
  }

  const availCount = totalCount - seenCount;
  if (mode === "off") {
    $("repeatInfo").textContent = `目前範圍共 ${totalCount} 題（未限制重複；此範圍曾抽過 ${everSeenCount} 題）`;
  } else if (mode === "paper") {
    $("repeatInfo").textContent = `目前考卷／範圍剩餘未抽：${availCount} / ${totalCount} 題（已抽過 ${seenCount} 題）`;
  } else {
    $("repeatInfo").textContent = `目前範圍於設定時效內可抽：${availCount} / ${totalCount} 題（時效內已抽過 ${seenCount} 題）`;
  }
  $("resetSeen").hidden = (mode === "off" ? everSeenCount : seenCount) === 0;
}

function buildQuestionGroups(questions) {
  const groups = [];
  for (const q of questions) {
    if (
      groups.length &&
      /[承呈同依]上題/.test(q.q) &&
      groups[groups.length - 1][0].subject === q.subject &&
      groups[groups.length - 1][0].exam === q.exam
    ) {
      const grp = groups[groups.length - 1];
      grp.push({ ...q, prevQ: grp.map((p) => p.q).join("\n") });
    } else {
      groups.push([q]);
    }
  }
  return groups;
}

function sampleDistinctIndices(total, k) {
  if (k >= total) return Array.from({ length: total }, (_, i) => i);
  if (k <= total / 2) {
    const used = new Set();
    for (let i = total - k; i < total; i++) {
      const r = Math.floor(Math.random() * (i + 1));
      used.add(used.has(r) ? i : r);
    }
    return [...used];
  }
  const arr = Array.from({ length: total }, (_, i) => i);
  for (let i = 0; i < k; i++) {
    const j = i + Math.floor(Math.random() * (total - i));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr.slice(0, k);
}

function attachPrevStemFromList(q, list) {
  if (!/[承呈同依]上題/.test(q.q) || !list || !list.length) return q;
  const idx = list.findIndex((x) => getQKey(x) === getQKey(q));
  const prev = idx > 0 ? list[idx - 1] : null;
  if (prev && prev.exam === q.exam && prev.subject === q.subject) {
    return { ...q, prevStem: prev.q };
  }
  return q;
}

function parseKeywordTokens(raw) {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .split(/[\s,、，]+/)
    .filter(Boolean);
}

function questionMatchesTokens(q, tokens, notesMap = null) {
  if (!tokens.length) return true;
  const note = notesMap ? (notesMap[getQKey(q)] || "") : "";
  const haystack = [
    q.q || "",
    ...(q.options || []),
    q.explain || "",
    ...(q.optionExplains || []),
    note,
  ]
    .join(" ")
    .toLowerCase();
  return tokens.every((t) => haystack.includes(t));
}

function loadQuizDraft() {
  try {
    const raw = localStorage.getItem("quizDraft");
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.items) || !parsed.items.length) return null;
    return parsed;
  } catch {
    return null;
  }
}

function clearQuizDraft() {
  localStorage.removeItem("quizDraft");
  renderResumeDraftCard();
}

function saveQuizDraft() {
  if (quizFinalized || !picked.length) return;
  const items = picked.map((q, i) => {
    const box = $(`q${i}`);
    const checkedEl = box?.querySelector?.("input:checked");
    const chosen = q._revealed ? q.chosen : (checkedEl ? +checkedEl.value : (q.chosen ?? null));
    return {
      rawQ: q.rawQ || q,
      exam: q.exam || "",
      subject: q.subject || "",
      num: q.num || 0,
      q: q.q,
      options: q.options,
      answer: q.answer,
      ...(q.answers ? { answers: q.answers } : {}),
      explain: q.explain || "",
      ...(q.optionExplains ? { optionExplains: q.optionExplains } : {}),
      ...(q.prevQ ? { prevQ: q.prevQ } : {}),
      ...(q.prevStem ? { prevStem: q.prevStem } : {}),
      chosen,
      _revealed: Boolean(q._revealed),
      _ok: Boolean(q._ok),
      _flagged: Boolean(q._flagged),
      _eliminated: Array.isArray(q._eliminated) ? [...q._eliminated] : [],
    };
  });
  const draft = {
    mode: lastMode,
    instantExplain: quizInstantExplain,
    exam: $("exam")?.value || "全部",
    subject: $("subject")?.value || "全部",
    elapsedMs: getQuizElapsedMs(),
    savedAt: Date.now(),
    prevSeenJson: quizPrevSeenJson,
    items,
  };
  try {
    localStorage.setItem("quizDraft", JSON.stringify(draft));
  } catch {}
}

function renderResumeDraftCard() {
  const card = $("resumeDraftCard");
  const meta = $("resumeDraftMeta");
  if (!card) return;
  const draft = loadQuizDraft();
  if (!draft) {
    card.hidden = true;
    return;
  }
  const answeredCount = draft.items.filter((x) => x._revealed || (x.chosen !== null && x.chosen !== undefined)).length;
  const scopeLabel = { wrong: "錯題測驗", bookmark: "收藏測驗", case: "病例考題" }[draft.mode]
    || (draft.subject && draft.subject !== "全部" ? shortSubjectName(draft.subject) : "全範圍");
  if (meta) {
    meta.textContent = `${scopeLabel}・已答 ${answeredCount} / ${draft.items.length} 題（已用 ${formatDuration(draft.elapsedMs || 0)}）`;
  }
  card.hidden = false;
}

function applyQuizReviewFilter(filter = "all") {
  quizReviewFilter = filter;
  const bar = $("quizFilterBar");
  if (bar && typeof bar.querySelectorAll === "function") {
    bar.querySelectorAll(".q-filter-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.filter === filter);
    });
  }
  for (let i = 0; i < picked.length; i++) {
    const q = picked[i];
    const box = $(`q${i}`);
    if (!box) continue;
    let show = true;
    if (filter === "wrong") show = !q._ok;
    else if (filter === "flagged") show = Boolean(q._flagged);
    box.hidden = !show;
  }
}

function renderQuizDom({ elapsedOffsetMs = 0 } = {}) {
  const notesMap = loadQuestionNotes();
  quizReviewFilter = "all";
  lastNavIdx = -1;
  $("quiz").innerHTML =
    `<div id="quizNav" class="quiz-nav">
      <div class="quiz-nav-head">
        <span id="quizProgress" class="quiz-progress">作答進度：<strong>0 / ${picked.length}</strong>（剩 ${picked.length} 題）</span>
        <div class="quiz-nav-actions">
          <span id="quizTimer" class="quiz-timer" title="本次作答時間">${formatDuration(elapsedOffsetMs)}</span>
          <button type="button" id="jumpUnanswered" class="secondary quiz-nav-btn">跳至未作答</button>
          <button type="button" id="toggleQuizGrid" class="secondary quiz-nav-btn" aria-expanded="false">展開題號</button>
        </div>
      </div>
      <div class="quiz-progress-track"><div id="quizProgressFill" class="quiz-progress-fill"></div></div>
      <div id="quizFilterBar" class="quiz-filter-bar" hidden></div>
      <div id="quizNumGrid" class="quiz-num-grid" hidden>
        ${picked.map((_, i) => `<button type="button" class="q-chip" data-qidx="${i}" title="跳至第 ${i + 1} 題">${i + 1}</button>`).join("")}
      </div>
    </div>` +
    picked.map((q, i) => {
      const qKey = getQKey(q.rawQ || q);
      const savedNote = notesMap[qKey] || "";
      const bookmarked = isQuestionBookmarked(qKey);
      const flagged = Boolean(q._flagged);
      const eliminatedSet = new Set(q._eliminated || []);
      const subTag = [q.exam, q.subject ? shortSubjectName(q.subject) : ""].filter(Boolean).join("・");
      return `
        <fieldset id="q${i}">
          <div class="q-head-bar">
            ${subTag ? `<span class="q-meta-tag">${esc(subTag)}</span>` : "<span></span>"}
            <div class="q-tools">
              <button type="button" class="q-tool-btn${flagged ? " active-flag" : ""}" data-action="flag" data-qidx="${i}" title="標記不確定的題目 (F)">⚑ 標記</button>
              <button type="button" class="q-tool-btn${bookmarked ? " active-star" : ""}" data-action="bookmark" data-qidx="${i}" title="收藏至複習清單 (S)">${bookmarked ? "★ 已收藏" : "☆ 收藏"}</button>
              <button type="button" class="q-tool-btn${savedNote ? " active-note" : ""}" data-action="note" data-qidx="${i}" title="撰寫個人筆記">✎ 筆記</button>
            </div>
          </div>
          <div class="q-title">${i + 1}. ${fmt(q.q)}</div>
          ${q.options.map((opt, j) => `
            <label class="opt-item${eliminatedSet.has(j) ? " opt-eliminated" : ""}" data-qidx="${i}" data-optidx="${j}">
              <div class="opt-line">
                <input type="radio" name="q${i}" value="${j}"${q.chosen === j ? " checked" : ""} />
                <span class="opt-text">(${"ABCDEFGH"[j]}) ${fmt(opt)}</span>
                <button type="button" class="opt-strike-btn" data-action="strike" data-qidx="${i}" data-optidx="${j}" title="刪去法劃掉此選項">✕</button>
              </div>
              <div class="opt-note" hidden></div>
            </label>
          `).join("")}
          <div class="q-note-preview" data-note-preview="${i}"${savedNote ? "" : " hidden"}>✎ ${esc(savedNote)}</div>
          <div class="q-note-box" data-note-box="${i}" hidden>
            <textarea class="q-note-input" data-qidx="${i}" placeholder="記下記憶口訣、關鍵數值或鑑別診斷…">${esc(savedNote)}</textarea>
          </div>
          <p class="explain" hidden></p>
        </fieldset>`;
    }).join("") +
    `<p class="kbd-hint">快捷鍵：<kbd>A</kbd>–<kbd>D</kbd> 或 <kbd>1</kbd>–<kbd>4</kbd> 選答案 · <kbd>J</kbd>/<kbd>K</kbd> 切換題目 · <kbd>F</kbd> 標記 · <kbd>S</kbd> 收藏 · <kbd>U</kbd> 跳至未作答</p>` +
    (quizInstantExplain
      ? `<div class="quiz-actions"><button type="button" id="cancelQuiz" class="secondary">返回重選</button></div>`
      : `<div class="quiz-actions"><button type="submit">交卷</button><button type="button" id="cancelQuiz" class="secondary">返回重選</button></div>`);

  // Restore any already-revealed items (e.g., when resuming a draft in instant-explain mode)
  picked.forEach((q, i) => {
    if (q._revealed) {
      q._revealed = false;
      revealQuestionResult(q, i, q.chosen ?? null);
    }
  });

  updateQuizProgress();
  startQuizTimer(elapsedOffsetMs);
  $("cancelQuiz").onclick = () => {
    submitToken++;
    stopQuizTimer();
    hideNotice(false);
    clearQuizDraft();
    localStorage.setItem("seenQuestions", quizPrevSeenJson);
    updateRepeatInfo();
    $("quiz").hidden = true;
    $("setup").hidden = false;
    window.scrollTo(0, 0);
  };

  $("setup").hidden = true;
  $("result").hidden = true;
  $("quiz").hidden = false;
  window.scrollTo(0, 0);
}

function resumeQuizFromDraft() {
  const draft = loadQuizDraft();
  if (!draft) return;
  lastMode = draft.mode || "normal";
  quizInstantExplain = Boolean(draft.instantExplain);
  quizFinalized = false;
  quizPrevSeenJson = draft.prevSeenJson || localStorage.getItem("seenQuestions") || "{}";
  picked = draft.items.map((item) => ({
    ...item,
    rawQ: item.rawQ || item,
    _eliminated: Array.isArray(item._eliminated) ? [...item._eliminated] : [],
  }));
  renderQuizDom({ elapsedOffsetMs: draft.elapsedMs || 0 });
  showNotice("已恢復上次未完成的測驗進度。", "info", 2800);
}

async function startQuiz(mode = "normal", customRawList = null) {
  if (isLoadingQuiz) return;
  isLoadingQuiz = true;
  lastMode = mode;

  const startBtn = $("start");
  const wrongBtn = $("startWrong");
  const bookmarkBtn = $("startBookmark");
  const retryBtn = $("retry");
  const origStartText = startBtn.textContent;
  const origWrongText = wrongBtn.textContent;
  const origBookmarkText = bookmarkBtn?.textContent || "";
  const origRetryText = retryBtn.textContent;
  const activeBtn = mode === "wrong" ? wrongBtn : (mode === "bookmark" ? bookmarkBtn : startBtn);

  const setLoadingState = (loading, done = 0, total = 0) => {
    startBtn.disabled = loading;
    wrongBtn.disabled = loading || !loadWrongBook().length;
    if (bookmarkBtn) bookmarkBtn.disabled = loading || !loadBookmarks().length;
    retryBtn.disabled = loading;
    if (loading) {
      const msg = total > 1 ? `載入題庫中 (${done}/${total})…` : "載入題庫中…";
      if (activeBtn) activeBtn.textContent = msg;
      if (!$("result").hidden) retryBtn.textContent = msg;
    } else {
      startBtn.textContent = origStartText;
      wrongBtn.textContent = origWrongText;
      if (bookmarkBtn) bookmarkBtn.textContent = origBookmarkText;
      retryBtn.textContent = origRetryText;
    }
  };

  try {
    hideNotice(false);
    if (!customBank && !manifest) {
      await loadBank();
      if (!manifest) return showNotice("題庫尚未載入，請確認網路或使用 node sync-moex.js --serve 開啟。", "err");
    }

    const exam = $("exam").value || "全部";
    const subject = $("subject").value || "全部";
    const mixOptions = $("mixOptions").checked;
    const winMs = getRepeatWindowMs();
    const seenMap = loadSeenMap();
    const now = Date.now();
    const keywordTokens = mode === "normal" ? parseKeywordTokens($("keywordFilter")?.value) : [];
    let rawPicked = [];

    if (Array.isArray(customRawList) && customRawList.length) {
      rawPicked = shuffle(customRawList);
    } else if (mode === "bookmark") {
      const filteredBm = getFilteredBookmarks();
      const bmAll = filteredBm.length ? filteredBm : loadBookmarks();
      if (!bmAll.length) return showNotice("目前收藏清單沒有題目", "warn");
      const n = Math.min(Math.max(1, +$("count").value || bmAll.length), bmAll.length);
      rawPicked = shuffle(bmAll).slice(0, n);
    } else if (mode === "wrong") {
      let wrongAll = loadWrongBook();
      if (!wrongAll.length) return showNotice("目前錯題簿沒有題目", "warn");
      const uiFiltered = getFilteredWrongBook(wrongAll);
      const scopeFiltered = wrongAll.filter(
        (q) => (exam === "全部" || q.exam === exam) && (subject === "全部" || q.subject === subject)
      );
      let chosenWrong = uiFiltered.length && (hasActiveWrongFilter()) ? uiFiltered : (scopeFiltered.length ? scopeFiltered : wrongAll);

      if (!customBank && manifest) {
        const neededChunks = [];
        const seenFiles = new Set();
        for (const q of chosenWrong) {
          const chunk = chunkByPair.get(`${q.exam || ""}||${q.subject || ""}`);
          if (chunk && !seenFiles.has(chunk.file)) {
            seenFiles.add(chunk.file);
            neededChunks.push(chunk);
          }
        }
        if (neededChunks.length) {
          setLoadingState(true, 0, neededChunks.length);
          await loadChunks(neededChunks, (done, total) => setLoadingState(true, done, total));
        }
        wrongAll = loadWrongBook();
        const refreshedUi = getFilteredWrongBook(wrongAll);
        const refreshedScope = wrongAll.filter(
          (q) => (exam === "全部" || q.exam === exam) && (subject === "全部" || q.subject === subject)
        );
        chosenWrong = refreshedUi.length && hasActiveWrongFilter() ? refreshedUi : (refreshedScope.length ? refreshedScope : wrongAll);
      }

      const pool = chosenWrong.map((q) => {
        if (customBank) return attachPrevStemFromList(q, customBank);
        const chunk = chunkByPair.get(`${q.exam || ""}||${q.subject || ""}`);
        return attachPrevStemFromList(q, chunk ? chunkCache.get(chunk.file) : null);
      });

      const n = Math.min(Math.max(1, +$("count").value || 1), pool.length);
      let unseenWrong = winMs === null ? pool : pool.filter((q) => !isQuestionSeen(q, seenMap, now, winMs));
      if (!unseenWrong.length) {
        const resetOk = await askConfirm(
          "錯題簿在此範圍內的題目於目前防重複條件下已全部抽過！是否重置此範圍錯題的已抽紀錄並繼續測驗？",
          { confirmText: "重置並測驗" }
        );
        if (!resetOk) return;
        for (const q of pool) delete seenMap[getQKey(q)];
        saveSeenMap(seenMap);
        updateRepeatInfo();
        unseenWrong = pool;
      }
      rawPicked = shuffle(unseenWrong).slice(0, n);
    } else if (customBank) {
      let pool = getFilteredCustomPool();
      if (keywordTokens.length) {
        const notesMap = loadQuestionNotes();
        pool = pool.filter((q) => questionMatchesTokens(q, keywordTokens, notesMap));
      }
      if (!pool.length) {
        return showNotice(keywordTokens.length ? `找不到包含「${keywordTokens.join(" ")}」的題目` : "此篩選條件下沒有題目", "warn");
      }
      const n = Math.min(Math.max(1, +$("count").value || 1), pool.length);
      const groups = buildQuestionGroups(pool);
      let unseenGroups = winMs === null ? groups : groups.filter((g) => g.some((q) => !isQuestionSeen(q, seenMap, now, winMs)));
      if (!unseenGroups.length) {
        const resetOk = await askConfirm(
          "此考卷／範圍內的題目在目前防重複條件下已全部抽完！是否重置此範圍的已抽紀錄並重新抽題？",
          { confirmText: "重置並抽題" }
        );
        if (!resetOk) return;
        for (const q of pool) delete seenMap[getQKey(q)];
        saveSeenMap(seenMap);
        updateRepeatInfo();
        unseenGroups = groups;
      }
      const shuffledGroups = shuffle(unseenGroups);
      for (const g of shuffledGroups) {
        if (rawPicked.length + g.length <= n) rawPicked.push(...g);
        if (rawPicked.length === n) break;
      }
      if (!rawPicked.length && shuffledGroups.length) rawPicked.push(...shuffledGroups[0]);
    } else if (keywordTokens.length) {
      const matchingChunks = getMatchingChunks(exam, subject);
      if (!matchingChunks.length) return showNotice("此篩選條件下沒有題目", "warn");
      setLoadingState(true, 0, matchingChunks.length);
      await loadChunks(matchingChunks, (done, total) => setLoadingState(true, done, total));
      const notesMap = loadQuestionNotes();
      const matchedGroups = [];
      for (const c of matchingChunks) {
        const qs = chunkCache.get(c.file) || [];
        for (const g of buildQuestionGroups(qs)) {
          if (g.some((q) => questionMatchesTokens(q, keywordTokens, notesMap))) {
            matchedGroups.push(g);
          }
        }
      }
      if (!matchedGroups.length) {
        return showNotice(`在此範圍內找不到包含「${keywordTokens.join(" ")}」的題目，請調整關鍵字或放寬年份／科目。`, "warn");
      }
      const totalMatched = matchedGroups.reduce((s, g) => s + g.length, 0);
      const n = Math.min(Math.max(1, +$("count").value || 1), totalMatched);
      let unseenGroups = winMs === null ? matchedGroups : matchedGroups.filter((g) => g.some((q) => !isQuestionSeen(q, seenMap, now, winMs)));
      if (!unseenGroups.length) unseenGroups = matchedGroups;
      for (const g of shuffle(unseenGroups)) {
        if (rawPicked.length + g.length <= n) rawPicked.push(...g);
        if (rawPicked.length === n) break;
      }
      if (!rawPicked.length && unseenGroups.length) rawPicked.push(...unseenGroups[0]);
      showNotice(`關鍵字「${keywordTokens.join(" ")}」共找到 ${totalMatched} 題，已抽出 ${rawPicked.length} 題。`, "info", 3200);
    } else {
      const matchingChunks = getMatchingChunks(exam, subject);
      if (!matchingChunks.length) return showNotice("此篩選條件下沒有題目", "warn");
      const totalInRange = matchingChunks.reduce((s, c) => s + c.count, 0);
      const n = Math.min(Math.max(1, +$("count").value || 1), totalInRange);

      const chunkUnseen = matchingChunks.map((c) => {
        let unseen = 0;
        forEachChunkNum(c, (num) => {
          if (!isKeySeen(getChunkQuestionKey(c, num), seenMap, now, winMs)) unseen++;
        });
        return { chunk: c, unseen };
      });
      let totalUnseen = chunkUnseen.reduce((s, x) => s + x.unseen, 0);
      if (totalUnseen === 0) {
        const resetOk = await askConfirm(
          "此考卷／範圍內的題目在目前防重複條件下已全部抽完！是否重置此範圍的已抽紀錄並重新抽題？",
          { confirmText: "重置並抽題" }
        );
        if (!resetOk) return;
        for (const c of matchingChunks) {
          forEachChunkNum(c, (num) => { delete seenMap[getChunkQuestionKey(c, num)]; });
        }
        saveSeenMap(seenMap);
        updateRepeatInfo();
        for (const x of chunkUnseen) x.unseen = x.chunk.count;
        totalUnseen = totalInRange;
      }

      const avail = chunkUnseen.filter((x) => x.unseen > 0);
      const drawCount = Math.min(n, totalUnseen);
      const pickedIndices = sampleDistinctIndices(totalUnseen, drawCount).sort((a, b) => a - b);
      const quotaMap = new Map();
      let offset = 0;
      let ptr = 0;
      for (const entry of avail) {
        const end = offset + entry.unseen;
        let qCount = 0;
        while (ptr < pickedIndices.length && pickedIndices[ptr] < end) {
          qCount++;
          ptr++;
        }
        if (qCount > 0) quotaMap.set(entry.chunk.file, qCount);
        offset = end;
      }

      const initialChunks = avail.filter((x) => quotaMap.has(x.chunk.file)).map((x) => x.chunk);
      const remainingPool = shuffle(avail.filter((x) => !quotaMap.has(x.chunk.file)).map((x) => x.chunk));
      setLoadingState(true, 0, initialChunks.length);
      await loadChunks(initialChunks, (done, total) => setLoadingState(true, done, total));

      const selectedGroups = [];
      const spareGroups = [];
      let firstFallbackGroup = null;
      let pickedCount = 0;

      const processChunk = (chunk, targetBudget) => {
        const qs = chunkCache.get(chunk.file) || [];
        const groups = buildQuestionGroups(qs);
        const unseenGroups = winMs === null ? groups : groups.filter((g) => g.some((q) => !isQuestionSeen(q, seenMap, now, winMs)));
        const shuffled = shuffle(unseenGroups);
        let chunkPicked = 0;
        for (const g of shuffled) {
          if (!firstFallbackGroup) firstFallbackGroup = g;
          if (chunkPicked + g.length <= targetBudget && pickedCount + g.length <= n) {
            selectedGroups.push(g);
            chunkPicked += g.length;
            pickedCount += g.length;
          } else {
            spareGroups.push(g);
          }
        }
      };

      for (const chunk of initialChunks) {
        processChunk(chunk, quotaMap.get(chunk.file) || 0);
      }

      if (pickedCount < n && spareGroups.length) {
        for (const g of shuffle(spareGroups)) {
          if (pickedCount + g.length <= n) {
            selectedGroups.push(g);
            pickedCount += g.length;
          }
          if (pickedCount >= n) break;
        }
      }

      let fallbackBatches = 0;
      while (pickedCount < n && remainingPool.length && fallbackBatches < 1 && !(n === 1 && firstFallbackGroup)) {
        fallbackBatches++;
        const batchSize = Math.min(4, Math.max(1, n - pickedCount), remainingPool.length);
        const batch = remainingPool.splice(0, batchSize);
        setLoadingState(true, 0, batch.length);
        await loadChunks(batch, (done, total) => setLoadingState(true, done, total));
        for (const chunk of batch) {
          if (pickedCount >= n) break;
          processChunk(chunk, n - pickedCount);
        }
      }

      if (!selectedGroups.length && firstFallbackGroup) {
        selectedGroups.push(firstFallbackGroup);
      }
      rawPicked = shuffle(selectedGroups).flat();
    }

    quizPrevSeenJson = localStorage.getItem("seenQuestions") || "{}";
    const nextSeenMap = loadSeenMap();
    const markTs = Date.now();
    for (const q of rawPicked) nextSeenMap[getQKey(q.rawQ || q)] = markTs;
    saveSeenMap(nextSeenMap);
    updateRepeatInfo();

    picked = rawPicked.map((q) => {
      const rawQ = q.rawQ || q;
      const displayQ = q.prevStem ? `【前題題幹】${q.prevStem}\n\n${q.q}` : q.q;
      if (!mixOptions) return { ...q, q: displayQ, rawQ, _flagged: false, _eliminated: [] };
      const order = shuffle(q.options.map((_, i) => i));
      const item = { ...q, q: displayQ, rawQ, options: order.map((i) => q.options[i]), answer: order.indexOf(q.answer), _flagged: false, _eliminated: [] };
      if (q.answers) item.answers = q.answers.map((a) => order.indexOf(a));
      if (q.optionExplains) item.optionExplains = order.map((i) => q.optionExplains[i]);
      return item;
    });

    quizInstantExplain = Boolean($("instantExplain")?.checked);
    quizFinalized = false;
    clearQuizDraft();
    renderQuizDom({ elapsedOffsetMs: 0 });
  } catch (err) {
    const offline = typeof navigator !== "undefined" && navigator.onLine === false;
    showNotice(
      offline
        ? "目前處於離線狀態且此範圍尚未快取。請改選已快取的年度／科目，或連線後點選「離線下載全題庫」。"
        : `載入題目失敗：${err?.message || err}`,
      "err"
    );
  } finally {
    isLoadingQuiz = false;
    setLoadingState(false);
  }
}

function stripImgTags(s) {
  return String(s ?? "").replace(/\[IMG(?:_INLINE)?:([^\]]+)\]/g, "（附圖：$1）").trim();
}

function buildGeminiPrompt(q, chosen) {
  const ansIndices = q.answers || [q.answer];
  const ok = chosen !== undefined && chosen !== null
    ? (q.answers ? q.answers.includes(chosen) : chosen === q.answer)
    : null;
  const source = [q.exam, q.subject, q.num ? `第 ${q.num} 題` : ""].filter(Boolean).join("・");
  const lines = ["【物理治療師國考題請益】"];
  if (source) lines.push(`出處：${source}`);
  if (q.prevQ && !q.q.includes("【前題題幹】")) {
    lines.push(`【前題題幹】\n${stripImgTags(q.prevQ)}`);
  }
  lines.push(`題目：\n${stripImgTags(q.q)}`);
  lines.push(
    "選項：\n" +
      q.options.map((opt, j) => `(${"ABCDEFGH"[j]}) ${stripImgTags(opt)}`).join("\n")
  );
  if (chosen !== undefined && chosen !== null && q.options[chosen] !== undefined) {
    lines.push(`我的作答：(${"ABCDEFGH"[chosen]}) ${stripImgTags(q.options[chosen])}（${ok ? "答對" : "答錯"}）`);
  }
  const ansText = ansIndices.map((a) => `(${"ABCDEFGH"[a]}) ${stripImgTags(q.options[a])}`).join(" 或 ");
  lines.push(`正確答案：${ansText}${q.explain ? `（${q.explain}）` : ""}`);
  lines.push("請幫我詳細解析這題的核心觀念、正確答案的判斷依據，以及各個選項正確或錯誤的原因。");
  return lines.join("\n\n");
}

async function copyTextToClipboard(text) {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {}
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.position = "fixed";
  ta.style.top = "-9999px";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {}
  document.body.removeChild(ta);
  return ok;
}

async function askGeminiWithQuestion(q, chosen, btnEl, target = "aiMode") {
  const promptText = buildGeminiPrompt(q, chosen);
  const copied = await copyTextToClipboard(promptText);
  const url = target === "geminiApp"
    ? `https://gemini.google.com/app?q=${encodeURIComponent(promptText)}`
    : `https://www.google.com/search?udm=50&q=${encodeURIComponent(promptText)}`;
  if (btnEl) {
    const orig = btnEl.dataset.origLabel || btnEl.textContent;
    btnEl.dataset.origLabel = orig;
    if (target === "geminiApp") {
      btnEl.textContent = copied ? "✔ 已複製題目！請於 Gemini 按 Ctrl+V 貼上" : "⚠ 自動複製失敗，請手動複製題目";
    } else {
      btnEl.textContent = copied ? "✔ 已自動帶入題目詢問 Gemini！（亦已複製至剪貼簿）" : "✔ 已自動帶入題目詢問 Gemini！";
    }
    btnEl.classList.add("copied");
    clearTimeout(btnEl._timer);
    btnEl._timer = setTimeout(() => {
      btnEl.textContent = orig;
      btnEl.classList.remove("copied");
    }, 3000);
  }
  const win = window.open(url, "_blank", "noopener");
  if (!win) {
    showNotice("瀏覽器封鎖了新分頁，請點擊右側連結開啟 Gemini（題目已複製到剪貼簿）。", "warn", 8000, {
      url,
      text: "開啟 Gemini ↗",
    });
  }
}

function revealQuestionResult(q, i, chosen) {
  if (q._revealed) return Boolean(q._ok);
  const ok = chosen !== null && (q.answers ? q.answers.includes(chosen) : chosen === q.answer);
  q.chosen = chosen;
  q._ok = ok;
  q._revealed = true;

  const box = $(`q${i}`);
  if (box) {
    box.className = ok ? "right" : "wrong";
    box.querySelectorAll("input").forEach((el) => (el.disabled = true));
    const ex = box.querySelector(".explain");
    const ansIndices = q.answers || [q.answer];
    const ansLabel = ansIndices.map((a) => `(${"ABCDEFGH"[a]}) ${fmt(q.options[a])}`).join(" 或 ");
    const source = [q.exam, q.subject, q.num ? `第 ${q.num} 題` : ""].filter(Boolean).join("・");

    box.querySelectorAll("label.opt-item").forEach((labelEl, j) => {
      const isAns = ansIndices.includes(j);
      const isChosenWrong = chosen !== null && j === chosen && !isAns;
      if (isAns) labelEl.classList.add("opt-correct");
      else if (isChosenWrong) labelEl.classList.add("opt-wrong");
      const noteEl = labelEl.querySelector(".opt-note");
      const noteText = q.optionExplains?.[j];
      if (noteEl && noteText) {
        noteEl.innerHTML = `<span class="opt-tag ${isAns ? "tag-right" : "tag-wrong"}">${isAns ? "✔ 正解選項" : "✘ 選項解析"}</span> ${fmt(noteText)}`;
        noteEl.hidden = false;
      }
    });

    if (ex) {
      const statusText = ok
        ? "✔ 答對"
        : `${chosen === null ? "✘ 未作答" : "✘ 答錯"}，正確答案：${ansLabel}`;
      ex.innerHTML = `${statusText}${q.explain ? "｜" + esc(q.explain) : ""}` +
        (source ? `<div class="q-source">出處：${esc(source)}</div>` : "") +
        `<div class="gemini-bar">` +
        `<button type="button" class="gemini-btn" data-qidx="${i}" data-target="aiMode">問問 Gemini（網頁搜尋）</button>` +
        `<button type="button" class="gemini-btn secondary" data-qidx="${i}" data-target="geminiApp">複製題目到 Gemini App</button>` +
        `</div>`;
      ex.hidden = false;
    }
  }

  const chip = $("quizNumGrid")?.querySelector(`.q-chip[data-qidx="${i}"]`);
  if (chip) {
    chip.classList.remove("answered");
    chip.classList.add(ok ? "right" : "wrong");
    chip.title = `第 ${i + 1} 題：${ok ? "答對" : (chosen === null ? "未作答" : "答錯")}`;
  }
  return ok;
}

function finalizeQuiz({ scrollToResult = true } = {}) {
  if (isGrading || quizFinalized || !picked.length) return;
  isGrading = true;
  quizFinalized = true;
  stopQuizTimer();
  const elapsedMs = getQuizElapsedMs();
  clearQuizDraft();
  try {
    let correct = 0;
    let actualUnanswered = 0;
    let flaggedCount = 0;
    lastSessionWrongRaw = [];
    const perSubject = new Map();
    const autoRemove = $("autoRemoveWrong").checked;
    picked.forEach((q, i) => {
      const box = $(`q${i}`);
      const checkedEl = box.querySelector("input:checked");
      const chosen = q._revealed ? q.chosen : (checkedEl ? +checkedEl.value : null);
      if (chosen === null) actualUnanswered++;
      if (q._flagged) flaggedCount++;
      const ok = revealQuestionResult(q, i, chosen);
      if (ok) correct++;
      const subName = q.subject || "未分類";
      const subStat = perSubject.get(subName) || { c: 0, t: 0 };
      if (ok) subStat.c++;
      subStat.t++;
      perSubject.set(subName, subStat);
      const rawQ = q.rawQ || q;
      if (!ok) {
        addWrongQuestion(rawQ);
        lastSessionWrongRaw.push(rawQ);
      } else if (autoRemove) {
        removeWrongQuestion(getQKey(rawQ));
      }
    });
    renderWrongBook();
    const seenMap = loadSeenMap();
    const submitTs = Date.now();
    for (const q of picked) seenMap[getQKey(q.rawQ || q)] = submitTs;
    saveSeenMap(seenMap);
    updateRepeatInfo();
    $("quiz").querySelector(".quiz-actions")?.remove();
    const pct = Math.round((correct / picked.length) * 100);
    const wrongCount = picked.length - correct;
    if ($("jumpUnanswered")) $("jumpUnanswered").hidden = true;
    if ($("quizProgress")) {
      $("quizProgress").innerHTML = `批改結果：<strong>${correct} / ${picked.length}</strong>（答對 ${correct}、答錯 ${wrongCount}）`;
    }
    if ($("quizProgressFill")) $("quizProgressFill").style.width = `${pct}%`;

    const filterBar = $("quizFilterBar");
    if (filterBar && (wrongCount > 0 || flaggedCount > 0)) {
      filterBar.innerHTML =
        `<button type="button" class="q-filter-btn active" data-filter="all">全部 (${picked.length})</button>` +
        (wrongCount > 0 ? `<button type="button" class="q-filter-btn" data-filter="wrong">只看錯題 (${wrongCount})</button>` : "") +
        (flaggedCount > 0 ? `<button type="button" class="q-filter-btn" data-filter="flagged">只看標記 (${flaggedCount})</button>` : "");
      filterBar.hidden = false;
    }

    const unansweredNote = actualUnanswered ? `，未作答 ${actualUnanswered} 題` : "";
    $("score").textContent = `得分：${correct} / ${picked.length}（${pct} 分${unansweredNote}）`;
    const scoreMeta = $("scoreMeta");
    if (scoreMeta) {
      if (elapsedMs >= 1000) {
        const avgSec = (elapsedMs / 1000 / picked.length).toFixed(1);
        scoreMeta.textContent = `作答耗時 ${formatDuration(elapsedMs)}・平均每題 ${avgSec} 秒`;
        scoreMeta.hidden = false;
      } else {
        scoreMeta.hidden = true;
      }
    }
    const retryWrongBtn = $("retryWrongOnly");
    if (retryWrongBtn) {
      retryWrongBtn.hidden = wrongCount === 0;
      if (wrongCount > 0) retryWrongBtn.textContent = `重練本次錯題（${wrongCount} 題）`;
    }
    $("result").hidden = false;
    if (scrollToResult) $("result").scrollIntoView({ behavior: "smooth" });
    const exam = $("exam").value;
    const baseLabel = exam && exam !== "全部" ? `${exam}・${$("subject").value}` : $("subject").value;
    const label = {
      wrong: `[錯題] ${baseLabel}`,
      bookmark: `[收藏] ${baseLabel}`,
      case: `[病例] ${picked[0].subject}`,
    }[lastMode] || baseLabel;
    recordSubjectStats(perSubject, submitTs);
    recordDailyActivity(picked.length);
    saveHistory({ time: new Date().toLocaleString(), subject: label, correct, total: picked.length, pct });
  } finally {
    isGrading = false;
  }
}

async function submit(e) {
  e.preventDefault();
  if (quizInstantExplain || isGrading || quizFinalized) return;
  const myToken = ++submitToken;
  const unansweredNums = [];
  picked.forEach((q, i) => {
    if (!q._revealed && !$(`q${i}`).querySelector("input:checked")) unansweredNums.push(i + 1);
  });
  if (unansweredNums.length) {
    const previewList = unansweredNums.slice(0, 10).map((n) => `第 ${n} 題`).join("、");
    const suffix = unansweredNums.length > 10 ? " 等" : "";
    const preview = `（${previewList}${suffix}）`;
    const proceed = await askConfirm(
      `還有 ${unansweredNums.length} 題未作答${preview}，未作答將以答錯計分。確定要交卷嗎？`,
      {
        confirmText: "仍要交卷",
        cancelText: `前往第 ${unansweredNums[0]} 題`,
        danger: true,
      }
    );
    if (myToken !== submitToken) return;
    if (!proceed) {
      scrollToQuestion(unansweredNums[0] - 1);
      return;
    }
  } else {
    hideNotice(false);
  }

  finalizeQuiz({ scrollToResult: true });
}

// ---------- 錯題簿 ----------
function getQKey(q) {
  return `${q.exam || ""}||${q.subject || ""}||${q.num || q.q}`;
}

function findLoadedQuestion(item) {
  const key = getQKey(item);
  if (customBank) return customBank.find((q) => getQKey(q) === key) || null;
  const chunk = chunkByPair.get(`${item.exam || ""}||${item.subject || ""}`);
  if (!chunk || !chunkCache.has(chunk.file)) return null;
  return chunkCache.get(chunk.file).find((q) => getQKey(q) === key) || null;
}

function loadWrongBook() {
  const saved = JSON.parse(localStorage.getItem("wrongBook") || "[]");
  return saved.map((item) => {
    const canon = findLoadedQuestion(item);
    return canon ? { ...canon, wrongCount: item.wrongCount || 1, lastTime: item.lastTime || "" } : item;
  });
}

function saveWrongBook(list) {
  localStorage.setItem("wrongBook", JSON.stringify(list));
  renderWrongBook();
}

function addWrongQuestion(rawQ) {
  const key = getQKey(rawQ);
  const list = JSON.parse(localStorage.getItem("wrongBook") || "[]");
  const idx = list.findIndex((item) => getQKey(item) === key);
  const count = idx >= 0 ? (list[idx].wrongCount || 1) + 1 : 1;
  if (idx >= 0) list.splice(idx, 1);
  list.unshift({
    exam: rawQ.exam || "",
    subject: rawQ.subject || "",
    num: rawQ.num || 0,
    q: rawQ.q,
    options: rawQ.options,
    answer: rawQ.answer,
    ...(rawQ.answers ? { answers: rawQ.answers } : {}),
    explain: rawQ.explain || "",
    ...(rawQ.optionExplains ? { optionExplains: rawQ.optionExplains } : {}),
    wrongCount: count,
    lastTime: new Date().toLocaleString(),
  });
  localStorage.setItem("wrongBook", JSON.stringify(list));
}

function removeWrongQuestion(key) {
  const list = JSON.parse(localStorage.getItem("wrongBook") || "[]").filter((item) => getQKey(item) !== key);
  localStorage.setItem("wrongBook", JSON.stringify(list));
}

function hasActiveWrongFilter() {
  const kw = String($("wrongSearch")?.value || "").trim();
  const sub = $("wrongSubjectFilter")?.value || "全部";
  return Boolean(kw || (sub && sub !== "全部"));
}

function getFilteredWrongBook(list = loadWrongBook()) {
  const tokens = parseKeywordTokens($("wrongSearch")?.value);
  const sub = $("wrongSubjectFilter")?.value || "全部";
  const sortMode = $("wrongSort")?.value || "recent";
  const notesMap = loadQuestionNotes();
  let out = list.filter((q) => {
    if (sub !== "全部" && (q.subject || "未分類") !== sub) return false;
    if (tokens.length && !questionMatchesTokens(q, tokens, notesMap)) return false;
    return true;
  });
  if (sortMode === "count") {
    out = [...out].sort((a, b) => (b.wrongCount || 1) - (a.wrongCount || 1));
  }
  return out;
}

function getFilteredBookmarks(list = loadBookmarks()) {
  const tokens = parseKeywordTokens($("bookmarkSearch")?.value);
  const sub = $("bookmarkSubjectFilter")?.value || "全部";
  const notesMap = loadQuestionNotes();
  return list.filter((q) => {
    if (sub !== "全部" && (q.subject || "未分類") !== sub) return false;
    if (tokens.length && !questionMatchesTokens(q, tokens, notesMap)) return false;
    return true;
  });
}

function syncSubjectFilterOptions(selectEl, list) {
  if (!selectEl) return;
  const prev = selectEl.value || "全部";
  const subs = ["全部", ...new Set(list.map((q) => q.subject || "未分類"))];
  selectEl.innerHTML = subs.map((s) => `<option value="${esc(s)}">${esc(s === "全部" ? "全部科目" : shortSubjectName(s))}</option>`).join("");
  selectEl.value = subs.includes(prev) ? prev : "全部";
}

function renderReviewCardHtml(q, { isBookmark = false } = {}) {
  const key = getQKey(q);
  const source = [q.exam, shortSubjectName(q.subject || "未分類"), q.num ? `第 ${q.num} 題` : ""].filter(Boolean).join("・") || "自訂題庫";
  const ansIndices = q.answers || [q.answer];
  const note = getQuestionNote(key);
  const metaRight = isBookmark ? (q.savedTime ? `收藏於 ${q.savedTime}` : "已收藏") : `錯 ${q.wrongCount || 1} 次`;
  return `
    <details class="wrong-card">
      <summary class="wrong-summary">
        <div class="wrong-meta">
          <span>${esc(source)}｜${esc(metaRight)}${note ? "｜✎ 有筆記" : ""}</span>
        </div>
        <div class="wrong-stem">${fmt(q.q)}</div>
      </summary>
      <div class="wrong-detail">
        <div class="wrong-meta-actions">
          <button type="button" class="gemini-btn ${isBookmark ? "bm-gemini" : "wrong-gemini"}" data-key="${esc(key)}" data-target="aiMode">問問 Gemini（網頁搜尋）</button>
          <button type="button" class="gemini-btn secondary ${isBookmark ? "bm-gemini" : "wrong-gemini"}" data-key="${esc(key)}" data-target="geminiApp">複製題目到 Gemini App</button>
          <button type="button" class="secondary ${isBookmark ? "bm-remove" : "wrong-remove"}" data-key="${esc(key)}">${isBookmark ? "取消收藏" : "移出"}</button>
        </div>
        ${q.options.map((opt, j) => {
          const isAns = ansIndices.includes(j);
          const noteText = q.optionExplains?.[j];
          return `
            <div class="wrong-opt ${isAns ? "opt-correct" : ""}">
              <span class="opt-text">(${"ABCDEFGH"[j]}) ${fmt(opt)}</span>
              ${noteText ? `<div class="opt-note"><span class="opt-tag ${isAns ? "tag-right" : "tag-wrong"}">${isAns ? "✔ 正解選項" : "✘ 選項解析"}</span> ${fmt(noteText)}</div>` : ""}
            </div>`;
        }).join("")}
        ${q.explain ? `<p class="explain">${esc(q.explain)}</p>` : ""}
        <div class="q-note-box">
          <textarea class="review-note-input" data-key="${esc(key)}" placeholder="為這題寫下個人記憶筆記…">${esc(note)}</textarea>
        </div>
      </div>
    </details>`;
}

function updateReviewHeaderInfo() {
  const wrongLen = loadWrongBook().length;
  const bmLen = loadBookmarks().length;
  if ($("wrongTabCount")) $("wrongTabCount").textContent = String(wrongLen);
  if ($("bookmarkTabCount")) $("bookmarkTabCount").textContent = String(bmLen);
  const badge = $("wrongNavBadge");
  if (badge) {
    badge.hidden = wrongLen === 0;
    badge.textContent = wrongLen > 99 ? "99+" : String(wrongLen);
  }
  if ($("wrongInfo")) {
    if (activeReviewSubTab === "bookmarks") {
      $("wrongInfo").textContent = bmLen ? `已收藏 ${bmLen} 題` : "尚無收藏題目";
    } else {
      $("wrongInfo").textContent = wrongLen ? `共 ${wrongLen} 題` : "尚無錯題";
    }
  }
}

function renderWrongBook() {
  const list = loadWrongBook();
  $("wrongSection")?.classList.toggle("is-empty", !list.length);
  if ($("wrongActions")) $("wrongActions").hidden = !list.length;
  if ($("wrongFilterBar")) $("wrongFilterBar").hidden = !list.length;
  $("startWrong").disabled = !list.length;
  if ($("toggleWrongList")) $("toggleWrongList").hidden = !list.length;
  $("clearWrong").hidden = !list.length;
  updateReviewHeaderInfo();
  if (!list.length) {
    $("wrongList").hidden = true;
    $("wrongList").innerHTML = "";
    if ($("toggleWrongList")) $("toggleWrongList").textContent = "檢視錯題清單";
    return;
  }
  syncSubjectFilterOptions($("wrongSubjectFilter"), list);
  const filtered = getFilteredWrongBook(list);
  $("wrongList").hidden = false;
  if (!filtered.length) {
    $("wrongList").innerHTML = `<div class="review-empty-filter">沒有符合篩選條件的錯題。</div>`;
    return;
  }
  $("wrongList").innerHTML = filtered.map((q) => renderReviewCardHtml(q, { isBookmark: false })).join("");
}

function renderBookmarks() {
  const list = loadBookmarks();
  $("bookmarkSection")?.classList.toggle("is-empty", !list.length);
  if ($("bookmarkActions")) $("bookmarkActions").hidden = !list.length;
  if ($("bookmarkFilterBar")) $("bookmarkFilterBar").hidden = !list.length;
  if ($("startBookmark")) $("startBookmark").disabled = !list.length;
  if ($("clearBookmarks")) $("clearBookmarks").hidden = !list.length;
  updateReviewHeaderInfo();
  const listEl = $("bookmarkList");
  if (!listEl) return;
  if (!list.length) {
    listEl.hidden = true;
    listEl.innerHTML = "";
    return;
  }
  syncSubjectFilterOptions($("bookmarkSubjectFilter"), list);
  const filtered = getFilteredBookmarks(list);
  listEl.hidden = false;
  if (!filtered.length) {
    listEl.innerHTML = `<div class="review-empty-filter">沒有符合篩選條件的收藏題目。</div>`;
    return;
  }
  listEl.innerHTML = filtered.map((q) => renderReviewCardHtml(q, { isBookmark: true })).join("");
}

function switchReviewSubTab(subTab) {
  activeReviewSubTab = subTab === "bookmarks" ? "bookmarks" : "wrong";
  if ($("wrongSection")) $("wrongSection").hidden = activeReviewSubTab !== "wrong";
  if ($("bookmarkSection")) $("bookmarkSection").hidden = activeReviewSubTab !== "bookmarks";
  const bar = $("reviewSubTabs");
  if (bar && typeof bar.querySelectorAll === "function") {
    bar.querySelectorAll(".sub-tab").forEach((btn) => {
      const active = btn.dataset.subtab === activeReviewSubTab;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-selected", String(active));
    });
  }
  updateReviewHeaderInfo();
}

// ---------- 成績紀錄與各科統計 ----------
const SHORT_SUBJECT_MAP = {
  "物理治療基礎學": "基礎學",
  "物理治療學概論": "概論",
  "物理治療技術學": "技術學",
  "神經疾病物理治療學": "神經",
  "骨科疾病物理治療學": "骨科",
  "心肺疾病與小兒疾病物理治療學": "心肺與小兒",
};

function shortSubjectName(name) {
  const base = String(name || "未分類").replace(/（[^）]*）$/, "");
  return SHORT_SUBJECT_MAP[base] || base;
}

// ---------- 筆記本（題庫以外的內容，六科分開） ----------
// shortcut: 文字存在 localStorage，全站共用約 5 MB；筆記多到存不下時改放 IndexedDB
const NOTE_SUBJECTS = Object.keys(SHORT_SUBJECT_MAP);
const NOTE_IMAGE_MAX = 1600;
let noteSubject = NOTE_SUBJECTS[0];
let noteImageTarget = null;

function loadNotebook() {
  try {
    const saved = JSON.parse(localStorage.getItem("notebook") || "[]");
    return saved
      .filter((n) => n?.id && typeof n.text === "string" && NOTE_SUBJECTS.includes(n.subject))
      .map((n) => ({ ...n, imgs: Array.isArray(n.imgs) ? n.imgs : [] }));
  } catch {
    return [];
  }
}

function saveNotebook(list) {
  try {
    localStorage.setItem("notebook", JSON.stringify(list));
  } catch {
    showNotice("筆記沒有存到，瀏覽器的儲存空間可能滿了。請先把這則內容複製到別的地方。", "err", 0);
  }
}

function findNote(id) {
  return loadNotebook().find((n) => n.id === id);
}

// 最近編輯的排最前面；文字清空又沒有圖片等於刪除
function saveNote(id, subject, changes) {
  const note = { id, subject, text: "", imgs: [], ...findNote(id), ...changes, at: Date.now() };
  const rest = loadNotebook().filter((n) => n.id !== id);
  saveNotebook(note.text.trim() || note.imgs.length ? [note, ...rest] : rest);
  renderNoteCounts();
}

// 圖片放 IndexedDB（localStorage 放不下），存縮小後的 data URL，備份時可以直接寫進 JSON
function withNoteImages(mode, run) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("notebook", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("images");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction("images", mode);
      const out = run(tx.objectStore("images"));
      tx.oncomplete = () => { db.close(); resolve(out); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    };
  });
}

async function readNoteImages(ids) {
  if (!ids.length) return {};
  const reqs = await withNoteImages("readonly", (store) => ids.map((id) => store.get(id)));
  return Object.fromEntries(ids.map((id, i) => [id, reqs[i].result]));
}

function putNoteImages(images) {
  const list = Object.entries(images || {}).filter(([, src]) => String(src).startsWith("data:image/"));
  return list.length ? withNoteImages("readwrite", (store) => list.forEach(([id, src]) => store.put(src, id))) : undefined;
}

// 清掉已經沒有筆記在用的圖片
function pruneNoteImages() {
  return withNoteImages("readwrite", (store) => {
    store.getAllKeys().onsuccess = (e) => {
      const used = new Set(loadNotebook().flatMap((n) => n.imgs));
      e.target.result.filter((id) => !used.has(id)).forEach((id) => store.delete(id));
    };
  }).catch(() => {});
}

async function shrinkNoteImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, NOTE_IMAGE_MAX / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    const g = canvas.getContext("2d");
    g.fillStyle = "#fff"; // JPEG 沒有透明，不補底色會變黑
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.drawImage(img, 0, 0, canvas.width, canvas.height);
    const src = canvas.toDataURL("image/jpeg", 0.85);
    if (!src.startsWith("data:image/")) throw new Error("empty image");
    return src;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function addNoteImages({ id, subject }, files) {
  navigator.storage?.persist?.().catch(() => {}); // 請瀏覽器空間不足時不要自動清掉
  for (const file of files) {
    try {
      const imgId = `i${Date.now()}${Math.random().toString(36).slice(2, 8)}`;
      await putNoteImages({ [imgId]: await shrinkNoteImage(file) });
      saveNote(id, subject, { imgs: [...(findNote(id)?.imgs || []), imgId] });
    } catch {
      showNotice(`「${file.name}」沒有加進去，可能是瀏覽器讀不了這種檔案，或儲存空間滿了。`, "err", 0);
    }
    await showNoteImages(id);
  }
}

async function showNoteImages(id) {
  const note = findNote(id);
  const imgs = note?.imgs || [];
  const srcs = await readNoteImages(imgs).catch(() => ({}));
  const card = [...$("noteList").querySelectorAll(".note-card")].find((c) => c.dataset.id === id);
  if (!card) return;
  card.querySelector(".wrong-meta").textContent = noteMeta(note);
  card.querySelector(".note-imgs").innerHTML = imgs.map((imgId, i) => `
    <div class="note-img">
      <button type="button" class="note-img-open" aria-label="放大圖片 ${i + 1}">${srcs[imgId] ? `<img src="${esc(srcs[imgId])}" alt="" />` : "圖片讀不到"}</button>
      <button type="button" class="note-img-remove" data-img="${esc(imgId)}" aria-label="移除圖片 ${i + 1}">✕</button>
    </div>`).join("");
}

function searchNotebook(tokens) {
  return loadNotebook().filter((n) => tokens.every((t) => n.text.toLowerCase().includes(t)));
}

function noteTitle(text) {
  return text.trim().split("\n")[0].replace(/\s+/g, " ") || "未命名筆記";
}

function noteMeta(n) {
  return n?.at ? `${getLocalDateKey(new Date(n.at))} 編輯${n.imgs.length ? `・${n.imgs.length} 張圖` : ""}` : "剛新增";
}

function renderNoteCardHtml(n, tokens) {
  const flat = n.text.trim().replace(/\s+/g, " ");
  // 搜尋時顯示關鍵字附近的文字，平常顯示標題後面的內容
  const from = tokens.length ? Math.max(0, flat.toLowerCase().indexOf(tokens[0]) - 10) : noteTitle(n.text).length;
  return `
    <details class="wrong-card note-card" data-id="${esc(n.id)}"${n.at ? "" : " open"}>
      <summary class="wrong-summary">
        <div class="wrong-meta">${noteMeta(n)}</div>
        <div class="wrong-stem">${esc(noteTitle(n.text))}</div>
        <div class="note-snippet">${esc(flat.slice(from, from + 80))}</div>
      </summary>
      <div class="q-note-box">
        <textarea class="note-text" rows="8" aria-label="筆記內容" placeholder="第一行是標題，下面寫內容…">\n${esc(n.text)}</textarea>
      </div>
      <div class="note-imgs"></div>
      <div class="note-foot">
        <button type="button" class="secondary note-add-img">加圖片</button>
        <button type="button" class="link-btn note-delete">刪除這則筆記</button>
      </div>
    </details>`;
}

function renderNoteCounts(hits = searchNotebook(parseKeywordTokens($("noteSearch").value))) {
  $("noteSubjectTabs").querySelectorAll(".sub-tab").forEach((btn) => {
    const active = btn.dataset.subject === noteSubject;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", String(active));
    btn.querySelector(".sub-tab-count").textContent = hits.filter((n) => n.subject === btn.dataset.subject).length;
  });
}

function renderNotebook({ draft = null } = {}) {
  const tokens = parseKeywordTokens($("noteSearch").value);
  const hits = searchNotebook(tokens);
  const shown = hits.filter((n) => n.subject === noteSubject);
  if (draft) shown.unshift(draft);
  renderNoteCounts(hits);
  const name = shortSubjectName(noteSubject);
  const empty = !tokens.length
    ? `「${name}」還沒有筆記。`
    : `「${name}」沒有符合的筆記${hits.length ? `，其他科有 ${hits.length} 則` : ""}。`;
  $("noteList").innerHTML = shown.length
    ? shown.map((n) => renderNoteCardHtml(n, tokens)).join("")
    : `<div class="review-empty-filter">${empty}</div>`;
}

function loadSubjectStats() {
  const raw = localStorage.getItem("subjectStats");
  if (raw !== null) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    } catch {}
  }

  const stats = {};
  let migrated = false;
  try {
    const h = JSON.parse(localStorage.getItem("examHistory") || "[]");
    for (const r of [...h].reverse()) {
      const clean = String(r?.subject || "").replace(/^\[錯題\]\s*/, "").trim();
      const parts = clean.split("・");
      const sub = parts[parts.length - 1]?.trim();
      if (!sub || sub === "全部" || !r.total) continue;
      if (!stats[sub]) stats[sub] = { correct: 0, total: 0, recent: [] };
      stats[sub].correct += Number(r.correct) || 0;
      stats[sub].total += Number(r.total) || 0;
      stats[sub].recent.push({ c: Number(r.correct) || 0, t: Number(r.total) || 0, ts: 0 });
      stats[sub].recent = stats[sub].recent.slice(-20);
      migrated = true;
    }
  } catch {}
  if (migrated) {
    localStorage.setItem("subjectStats", JSON.stringify(stats));
  }
  return stats;
}

function recordSubjectStats(perSubject, ts = Date.now()) {
  if (!perSubject || !perSubject.size) return;
  const stats = loadSubjectStats();
  for (const [sub, { c, t }] of perSubject.entries()) {
    if (!t) continue;
    if (!stats[sub]) stats[sub] = { correct: 0, total: 0, recent: [] };
    stats[sub].correct += c;
    stats[sub].total += t;
    stats[sub].recent = [...(stats[sub].recent || []), { c, t, ts }].slice(-20);
  }
  localStorage.setItem("subjectStats", JSON.stringify(stats));
}

function computeSubjectTrend(recent) {
  const list = (recent || []).filter((x) => x && x.t > 0);
  if (list.length < 2) {
    return {
      cls: "trend-flat",
      label: list.length === 1 ? "首次作答" : "—",
      title: "作答達 2 次以上即可計算近期趨勢",
    };
  }
  const win = list.slice(-10);
  const mid = Math.floor(win.length / 2);
  const prevSlice = win.slice(0, mid);
  const currSlice = win.slice(mid);
  const calcPct = (arr) => {
    const tot = arr.reduce((s, x) => s + x.t, 0);
    const cor = arr.reduce((s, x) => s + x.c, 0);
    return tot ? Math.round((cor / tot) * 100) : 0;
  };
  const prevPct = calcPct(prevSlice);
  const currPct = calcPct(currSlice);
  const diff = currPct - prevPct;
  const title = `近期 ${currPct}% vs 前期 ${prevPct}%（近 ${win.length} 次）`;
  if (diff >= 3) return { cls: "trend-up", label: `▲ +${diff}%`, title };
  if (diff <= -3) return { cls: "trend-down", label: `▼ ${diff}%`, title };
  return { cls: "trend-flat", label: `→ 持平（${currPct}%）`, title };
}

function saveHistory(entry) {
  const h = JSON.parse(localStorage.getItem("examHistory") || "[]");
  h.unshift(entry);
  localStorage.setItem("examHistory", JSON.stringify(h.slice(0, 20)));
  renderHistory();
}

function drillSubject(subjectName) {
  if (!subjectName) return;
  if ($("exam")) $("exam").value = "全部";
  if ($("subject")) $("subject").value = subjectName;
  if ($("keywordFilter")) {
    $("keywordFilter").value = "";
    if ($("clearKeyword")) $("clearKeyword").hidden = true;
  }
  if (+($("count")?.value || 0) < 10) {
    $("count").value = "10";
    syncCountPresetUI();
  }
  onScopeChange();
  switchTab("draw");
  startQuiz("normal");
}

function renderHistory() {
  const stats = loadSubjectStats();
  const h = JSON.parse(localStorage.getItem("examHistory") || "[]");
  const entries = Object.entries(stats)
    .filter(([, s]) => s && s.total > 0)
    .map(([subject, s]) => ({
      subject,
      correct: s.correct,
      total: s.total,
      pct: Math.round((s.correct / s.total) * 100),
      ratio: s.correct / s.total,
      recent: s.recent || [],
    }))
    .sort((a, b) => a.pct - b.pct || a.ratio - b.ratio || b.total - a.total);

  const hasData = Boolean(entries.length || h.length);
  $("history").hidden = !hasData;
  if ($("statsEmpty")) $("statsEmpty").hidden = hasData;

  const sumTotal = entries.reduce((s, e) => s + e.total, 0);
  const metricsEl = $("studyMetrics");
  if (metricsEl) {
    if (hasData) {
      const { todayCount, streakDays } = computeStudyStreak();
      metricsEl.innerHTML =
        `<div class="metric-card"><div class="metric-val">${todayCount}</div><div class="metric-label">今日已刷題</div></div>` +
        `<div class="metric-card"><div class="metric-val">${streakDays} 天</div><div class="metric-label">連續練習</div></div>` +
        `<div class="metric-card"><div class="metric-val">${sumTotal}</div><div class="metric-label">累計作答題</div></div>`;
      metricsEl.hidden = false;
    } else {
      metricsEl.hidden = true;
    }
  }

  if ($("statsSummary")) {
    if (entries.length) {
      const sumCorrect = entries.reduce((s, e) => s + e.correct, 0);
      const avgPct = Math.round((sumCorrect / sumTotal) * 100);
      const weakList = entries.filter((e) => e.pct < 60);
      const weakNote = weakList.length
        ? `・弱科：${weakList.map((e) => `${shortSubjectName(e.subject)} ${e.pct}%`).join("、")}`
        : "";
      $("statsSummary").textContent = `平均正確率 ${avgPct}%・累計作答 ${sumTotal} 題${weakNote}`;
    } else {
      $("statsSummary").textContent = "完成一次測驗後，依作答紀錄即時計算。";
    }
  }

  const weakBtn = $("practiceWeakBtn");
  if (weakBtn) {
    if (entries.length) {
      weakBtn.hidden = false;
      weakBtn.dataset.subject = entries[0].subject;
      weakBtn.textContent = `特訓最弱科：${shortSubjectName(entries[0].subject)} (${entries[0].pct}%)`;
    } else {
      weakBtn.hidden = true;
    }
  }

  if ($("subjectStatsList")) {
    $("subjectStatsList").innerHTML = entries.map((e) => {
      const tierCls = e.pct < 60 ? " is-weak" : (e.pct < 80 ? " is-mid" : "");
      const trend = computeSubjectTrend(e.recent);
      const titleText = `${e.subject}：${e.correct} / ${e.total} 題（${trend.label}）`;
      return `
        <div class="stat-row${tierCls}" title="${esc(titleText)}">
          <span class="stat-name" title="${esc(e.subject)}">${esc(shortSubjectName(e.subject))}</span>
          <div class="stat-bar-track">
            <div class="stat-bar-fill" style="width:${e.pct}%"></div>
          </div>
          <div class="stat-meta-col">
            <span class="stat-pct">${e.pct}%</span>
            <span class="stat-sub-count ${trend.cls}">${e.correct}/${e.total}</span>
          </div>
          <button type="button" class="secondary stat-drill-btn" data-drill-subject="${esc(e.subject)}">練習</button>
        </div>`;
    }).join("");
  }

  $("historyList").innerHTML = h
    .map((r) => `<tr><td>${esc(r.time)}</td><td>${esc(r.subject)}</td><td>${r.correct}/${r.total}</td><td>${r.pct}</td></tr>`)
    .join("");
  if ($("toggleRecentHistory")) {
    $("toggleRecentHistory").hidden = !h.length;
    if (!h.length && $("recentHistoryWrap")) {
      $("recentHistoryWrap").hidden = true;
      $("toggleRecentHistory").textContent = "檢視最近紀錄";
    }
  }
}

if ($("subjectStatsList")) {
  $("subjectStatsList").onclick = (e) => {
    const btn = e.target.closest("[data-drill-subject]");
    if (btn) drillSubject(btn.dataset.drillSubject);
  };
}

if ($("practiceWeakBtn")) {
  $("practiceWeakBtn").onclick = () => {
    const sub = $("practiceWeakBtn").dataset.subject;
    if (sub) drillSubject(sub);
  };
}

if ($("toggleRecentHistory")) {
  $("toggleRecentHistory").onclick = () => {
    const wrap = $("recentHistoryWrap");
    if (!wrap) return;
    const willShow = wrap.hidden;
    wrap.hidden = !willShow;
    $("toggleRecentHistory").textContent = willShow ? "隱藏最近紀錄" : "檢視最近紀錄";
  };
}

$("clearHistory").onclick = async () => {
  if (!(await askConfirm("確定要清除所有各科統計與最近成績紀錄嗎？", { confirmText: "確認清除", danger: true }))) return;
  localStorage.removeItem("subjectStats");
  localStorage.removeItem("examHistory");
  localStorage.removeItem("dailyStudyLog");
  if ($("recentHistoryWrap")) $("recentHistoryWrap").hidden = true;
  if ($("toggleRecentHistory")) $("toggleRecentHistory").textContent = "檢視最近紀錄";
  renderStreakLine();
  renderHistory();
  showNotice("已清除所有統計與成績紀錄", "info");
};

$("autoRemoveWrong").checked = localStorage.getItem("autoRemoveWrong") === "1";
$("autoRemoveWrong").onchange = () => {
  localStorage.setItem("autoRemoveWrong", $("autoRemoveWrong").checked ? "1" : "0");
};

if ($("toggleWrongList")) {
  $("toggleWrongList").onclick = () => {
    const willShow = $("wrongList").hidden;
    $("wrongList").hidden = !willShow;
    $("toggleWrongList").textContent = willShow ? "隱藏錯題清單" : "檢視錯題清單";
  };
}

$("clearWrong").onclick = async () => {
  if (!(await askConfirm("確定要清空所有錯題嗎？", { confirmText: "確認清空", danger: true }))) return;
  saveWrongBook([]);
  showNotice("已清空錯題簿", "info");
};

if ($("clearBookmarks")) {
  $("clearBookmarks").onclick = async () => {
    if (!(await askConfirm("確定要清空所有收藏題目嗎？", { confirmText: "確認清空", danger: true }))) return;
    localStorage.setItem("bookmarkedQuestions", "[]");
    renderBookmarks();
    showNotice("已清空收藏清單", "info");
  };
}

if ($("reviewSubTabs")) {
  $("reviewSubTabs").onclick = (e) => {
    const btn = e.target.closest("[data-subtab]");
    if (btn) switchReviewSubTab(btn.dataset.subtab);
  };
}

if ($("wrongSearch")) $("wrongSearch").oninput = () => renderWrongBook();
if ($("wrongSubjectFilter")) $("wrongSubjectFilter").onchange = () => renderWrongBook();
if ($("wrongSort")) $("wrongSort").onchange = () => renderWrongBook();
if ($("bookmarkSearch")) $("bookmarkSearch").oninput = () => renderBookmarks();
if ($("bookmarkSubjectFilter")) $("bookmarkSubjectFilter").onchange = () => renderBookmarks();

$("noteSubjectTabs").innerHTML = NOTE_SUBJECTS.map(
  (s) => `<button type="button" class="sub-tab" data-subject="${s}" role="tab">${SHORT_SUBJECT_MAP[s]} <span class="sub-tab-count"></span></button>`
).join("");
$("noteSubjectTabs").onclick = (e) => {
  const btn = e.target.closest("[data-subject]");
  if (!btn) return;
  noteSubject = btn.dataset.subject;
  renderNotebook();
};
$("noteSearch").oninput = () => renderNotebook();
$("addNote").onclick = () => {
  $("noteSearch").value = "";
  renderNotebook({ draft: { id: `n${Date.now()}`, text: "" } });
  $("noteList").querySelector(".note-text")?.focus();
};
$("noteList").oninput = (e) => {
  const card = e.target.closest(".note-card");
  saveNote(card.dataset.id, noteSubject, { text: e.target.value });
  card.querySelector(".wrong-stem").textContent = noteTitle(e.target.value);
};
// 展開時才讀圖片；toggle 事件不會冒泡，要在捕獲階段接
$("noteList").addEventListener("toggle", (e) => {
  if (e.target.open) showNoteImages(e.target.dataset.id);
}, true);
$("noteList").onclick = async (e) => {
  const id = e.target.closest(".note-card")?.dataset.id;
  const subject = noteSubject;
  const imgId = e.target.closest(".note-img-remove")?.dataset.img;
  if (e.target.closest(".note-img-open")) {
    openImgLightbox(e.target.closest(".note-img-open").querySelector("img")?.src);
  } else if (e.target.closest(".note-add-img")) {
    noteImageTarget = { id, subject };
    $("noteImageFile").click();
  } else if (imgId) {
    if (!(await askConfirm("確定要移除這張圖片嗎？移除後無法復原。", { confirmText: "移除", danger: true }))) return;
    saveNote(id, subject, { imgs: (findNote(id)?.imgs || []).filter((x) => x !== imgId) });
    await pruneNoteImages();
    await showNoteImages(id);
  } else if (e.target.closest(".note-delete")) {
    const note = findNote(id);
    if (note && !(await askConfirm(`確定要刪除「${noteTitle(note.text).slice(0, 30)}」${note.imgs.length ? "和裡面的圖片" : ""}嗎？刪除後無法復原。`, { confirmText: "刪除", danger: true }))) return;
    saveNotebook(loadNotebook().filter((n) => n.id !== id));
    renderNotebook();
    $("addNote").focus();
    if (note?.imgs.length) await pruneNoteImages();
  }
};
$("noteImageFile").onchange = (e) => {
  const files = [...e.target.files];
  e.target.value = "";
  return addNoteImages(noteImageTarget, files);
};
// 另一個瀏覽器分頁改了筆記就重畫，才不會拿舊內容蓋掉新的
window.addEventListener("storage", (e) => {
  if (e.key === "notebook") renderNotebook();
});

async function handleReviewListClick(e, sourceListFn, isBookmark) {
  const img = e.target.closest?.("img.q-img");
  if (img && img.src) {
    openImgLightbox(img.src);
    return;
  }
  const gemBtn = e.target.closest(isBookmark ? ".bm-gemini" : ".wrong-gemini");
  if (gemBtn) {
    let q = sourceListFn().find((item) => getQKey(item) === gemBtn.dataset.key);
    if (q && /[承呈同依]上題/.test(q.q) && !q.prevQ && !q.q.includes("【前題題幹】")) {
      let list = customBank;
      if (!list && manifest) {
        const chunk = chunkByPair.get(`${q.exam || ""}||${q.subject || ""}`);
        if (chunk) list = await loadChunk(chunk).catch(() => null);
      }
      if (list) {
        const idx = list.findIndex((x) => getQKey(x) === getQKey(q));
        const prev = idx > 0 ? list[idx - 1] : null;
        if (prev && prev.exam === q.exam && prev.subject === q.subject) q = { ...q, prevQ: prev.q };
      }
    }
    if (q) askGeminiWithQuestion(q, null, gemBtn, gemBtn.dataset.target || "aiMode");
    return;
  }
  const rmBtn = e.target.closest(isBookmark ? ".bm-remove" : ".wrong-remove");
  if (!rmBtn) return;
  if (isBookmark) {
    const next = JSON.parse(localStorage.getItem("bookmarkedQuestions") || "[]").filter((item) => getQKey(item) !== rmBtn.dataset.key);
    localStorage.setItem("bookmarkedQuestions", JSON.stringify(next));
    renderBookmarks();
  } else {
    removeWrongQuestion(rmBtn.dataset.key);
    renderWrongBook();
  }
}

function handleReviewNoteInput(e) {
  const ta = e.target.closest?.(".review-note-input");
  if (!ta || !ta.dataset.key) return;
  saveQuestionNote(ta.dataset.key, ta.value);
}

$("wrongList").onclick = (e) => handleReviewListClick(e, loadWrongBook, false);
$("wrongList").oninput = handleReviewNoteInput;
if ($("bookmarkList")) {
  $("bookmarkList").onclick = (e) => handleReviewListClick(e, loadBookmarks, true);
  $("bookmarkList").oninput = handleReviewNoteInput;
}

function toggleOptionEliminated(qIdx, optIdx) {
  const q = picked[qIdx];
  if (!q || q._revealed) return;
  if (!Array.isArray(q._eliminated)) q._eliminated = [];
  const pos = q._eliminated.indexOf(optIdx);
  const eliminated = pos < 0;
  if (eliminated) q._eliminated.push(optIdx);
  else q._eliminated.splice(pos, 1);
  const labelEl = $(`q${qIdx}`)?.querySelector?.(`label.opt-item[data-optidx="${optIdx}"]`);
  if (labelEl) labelEl.classList.toggle("opt-eliminated", eliminated);
  saveQuizDraft();
}

function toggleQuestionFlag(qIdx) {
  const q = picked[qIdx];
  if (!q) return;
  q._flagged = !q._flagged;
  const btn = $(`q${qIdx}`)?.querySelector?.('button[data-action="flag"]');
  if (btn) btn.classList.toggle("active-flag", q._flagged);
  const chip = $("quizNumGrid")?.querySelector(`.q-chip[data-qidx="${qIdx}"]`);
  if (chip) chip.classList.toggle("flagged", q._flagged);
  saveQuizDraft();
}

function toggleQuestionBookmarkInQuiz(qIdx) {
  const q = picked[qIdx];
  if (!q) return;
  const added = toggleBookmarkQuestion(q.rawQ || q);
  const btn = $(`q${qIdx}`)?.querySelector?.('button[data-action="bookmark"]');
  if (btn) {
    btn.classList.toggle("active-star", added);
    btn.textContent = added ? "★ 已收藏" : "☆ 收藏";
  }
}

$("start").onclick = () => startQuiz("normal");
$("startWrong").onclick = () => startQuiz("wrong");
if ($("startBookmark")) $("startBookmark").onclick = () => startQuiz("bookmark");
if ($("resumeDraftBtn")) $("resumeDraftBtn").onclick = () => resumeQuizFromDraft();
if ($("discardDraftBtn")) {
  $("discardDraftBtn").onclick = () => {
    clearQuizDraft();
    showNotice("已捨棄上次未完成的測驗。", "info", 2500);
  };
}
if ($("retryWrongOnly")) {
  $("retryWrongOnly").onclick = () => {
    if (!lastSessionWrongRaw.length) return;
    startQuiz("wrong", [...lastSessionWrongRaw]);
  };
}

$("quiz").onsubmit = submit;
$("quiz").onchange = (e) => {
  if (!e.target.matches('input[type="radio"]')) return;
  const m = String(e.target.name || "").match(/^q(\d+)$/);
  if (m) {
    const idx = +m[1];
    lastNavIdx = idx;
    const rawVal = e.target.value ?? $(`q${idx}`)?.querySelector("input:checked")?.value;
    const chosen = rawVal !== undefined && rawVal !== null && rawVal !== "" ? +rawVal : null;
    if (picked[idx] && !Number.isNaN(chosen)) {
      picked[idx].chosen = chosen;
    }
    if (quizInstantExplain && picked[idx] && !picked[idx]._revealed) {
      revealQuestionResult(picked[idx], idx, Number.isNaN(chosen) ? null : chosen);
    }
  }
  updateQuizProgress();
  if (quizInstantExplain && !quizFinalized && picked.length && picked.every((q) => q._revealed)) {
    hideNotice(false);
    finalizeQuiz({ scrollToResult: false });
  } else {
    saveQuizDraft();
  }
};
$("quiz").oninput = (e) => {
  const ta = e.target.closest?.(".q-note-input");
  if (!ta) return;
  const idx = +ta.dataset.qidx;
  const q = picked[idx];
  if (!q) return;
  saveQuestionNote(getQKey(q.rawQ || q), ta.value);
  const clean = String(ta.value || "").trim();
  const box = $(`q${idx}`);
  const preview = box?.querySelector?.(`[data-note-preview="${idx}"]`);
  if (preview) {
    preview.textContent = clean ? `✎ ${clean}` : "";
    preview.hidden = !clean;
  }
  const btn = box?.querySelector?.('button[data-action="note"]');
  if (btn) btn.classList.toggle("active-note", Boolean(clean));
};
$("quiz").oncontextmenu = (e) => {
  const optEl = e.target.closest?.("label.opt-item[data-qidx][data-optidx]");
  if (!optEl) return;
  const qIdx = +optEl.dataset.qidx;
  const optIdx = +optEl.dataset.optidx;
  if (picked[qIdx] && !picked[qIdx]._revealed) {
    e.preventDefault();
    toggleOptionEliminated(qIdx, optIdx);
  }
};
$("quiz").onclick = (e) => {
  const img = e.target.closest?.("img.q-img");
  if (img && img.src) {
    openImgLightbox(img.src);
    return;
  }
  const strikeBtn = e.target.closest?.('button[data-action="strike"]');
  if (strikeBtn) {
    e.preventDefault();
    e.stopPropagation();
    toggleOptionEliminated(+strikeBtn.dataset.qidx, +strikeBtn.dataset.optidx);
    return;
  }
  const toolBtn = e.target.closest?.("button.q-tool-btn[data-action]");
  if (toolBtn) {
    const idx = +toolBtn.dataset.qidx;
    const action = toolBtn.dataset.action;
    if (action === "flag") toggleQuestionFlag(idx);
    else if (action === "bookmark") toggleQuestionBookmarkInQuiz(idx);
    else if (action === "note") {
      const noteBox = $(`q${idx}`)?.querySelector?.(`[data-note-box="${idx}"]`);
      if (noteBox) {
        noteBox.hidden = !noteBox.hidden;
        if (!noteBox.hidden) noteBox.querySelector?.("textarea")?.focus?.();
      }
    }
    return;
  }
  const filterBtn = e.target.closest?.(".q-filter-btn[data-filter]");
  if (filterBtn) {
    applyQuizReviewFilter(filterBtn.dataset.filter);
    return;
  }
  const chip = e.target.closest(".q-chip");
  if (chip) {
    scrollToQuestion(+chip.dataset.qidx);
    return;
  }
  if (e.target.closest("#jumpUnanswered")) {
    if (!picked.length) return;
    const start = (lastNavIdx + 1) % picked.length;
    for (let step = 0; step < picked.length; step++) {
      const idx = (start + step) % picked.length;
      if (!$(`q${idx}`)?.querySelector("input:checked")) {
        scrollToQuestion(idx);
        break;
      }
    }
    return;
  }
  const toggleBtn = e.target.closest("#toggleQuizGrid");
  if (toggleBtn && $("quizNumGrid")) {
    const willHide = !$("quizNumGrid").hidden;
    $("quizNumGrid").hidden = willHide;
    toggleBtn.textContent = willHide ? "展開題號" : "收合題號";
    toggleBtn.setAttribute("aria-expanded", String(!willHide));
    return;
  }
  const btn = e.target.closest(".gemini-btn");
  if (!btn) return;
  const q = picked[+btn.dataset.qidx];
  if (q) askGeminiWithQuestion(q, q.chosen, btn, btn.dataset.target || "aiMode");
};

$("retry").onclick = () => {
  if (lastMode === "wrong" && !loadWrongBook().length) {
    showNotice("錯題已全部移出錯題簿！", "ok");
    $("quiz").hidden = true;
    $("result").hidden = true;
    $("setup").hidden = false;
    window.scrollTo(0, 0);
    return;
  }
  startQuiz(lastMode === "case" ? "normal" : lastMode);
};
$("backHome").onclick = () => {
  submitToken++;
  stopQuizTimer();
  hideNotice(false);
  $("quiz").hidden = true;
  $("result").hidden = true;
  $("setup").hidden = false;
  renderResumeDraftCard();
  window.scrollTo(0, 0);
};

// 桌機鍵盤快捷鍵與附圖燈箱關閉
if (typeof document.addEventListener === "function") {
  document.addEventListener("keydown", (e) => {
    const lb = $("imgLightbox");
    if (lb && !lb.hidden) {
      if (e.key === "Escape") closeImgLightbox();
      return;
    }
    if ($("quiz")?.hidden || !picked.length) return;
    const tag = String(document.activeElement?.tagName || "").toUpperCase();
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
      if (tag === "INPUT" && document.activeElement?.type === "radio") {
        // allow shortcuts when focus is on a radio button
      } else {
        return;
      }
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const key = String(e.key || "");
    const lower = key.toLowerCase();
    const curIdx = lastNavIdx >= 0 && lastNavIdx < picked.length ? lastNavIdx : 0;

    if (lower === "j" || key === "ArrowDown") {
      if (curIdx + 1 < picked.length) {
        e.preventDefault();
        scrollToQuestion(curIdx + 1);
      }
      return;
    }
    if (lower === "k" || key === "ArrowUp") {
      if (curIdx > 0) {
        e.preventDefault();
        scrollToQuestion(curIdx - 1);
      }
      return;
    }
    if (lower === "f") {
      e.preventDefault();
      toggleQuestionFlag(curIdx);
      return;
    }
    if (lower === "s") {
      e.preventDefault();
      toggleQuestionBookmarkInQuiz(curIdx);
      return;
    }
    if (lower === "u") {
      e.preventDefault();
      $("jumpUnanswered")?.click?.();
      return;
    }
    const optMap = { "1": 0, "2": 1, "3": 2, "4": 3, a: 0, b: 1, c: 2, d: 3 };
    if (Object.prototype.hasOwnProperty.call(optMap, lower)) {
      const optIdx = optMap[lower];
      const q = picked[curIdx];
      if (!q || q._revealed || optIdx >= (q.options?.length || 0)) return;
      const radio = $(`q${curIdx}`)?.querySelector?.(`input[type="radio"][value="${optIdx}"]`);
      if (radio && !radio.disabled) {
        e.preventDefault();
        radio.checked = true;
        radio.dispatchEvent?.(new Event("change", { bubbles: true }));
      }
    }
  });
}

if ($("imgLightbox")) {
  $("imgLightbox").onclick = (e) => {
    if (e.target === $("imgLightbox") || e.target.closest?.("#imgLightboxClose")) {
      closeImgLightbox();
    }
  };
}

// 關鍵字專題輸入框
if ($("keywordFilter")) {
  $("keywordFilter").oninput = () => {
    if ($("clearKeyword")) $("clearKeyword").hidden = !$("keywordFilter").value.trim();
  };
}
if ($("clearKeyword")) {
  $("clearKeyword").onclick = () => {
    if ($("keywordFilter")) $("keywordFilter").value = "";
    $("clearKeyword").hidden = true;
    $("keywordFilter")?.focus?.();
  };
}

// 外觀主題與字體大小
applyTheme(localStorage.getItem("themeMode") || "auto");
applyFontSize(localStorage.getItem("fontSizeMode") || "normal");
if ($("themeMode")) {
  $("themeMode").onchange = () => {
    const val = $("themeMode").value;
    localStorage.setItem("themeMode", val);
    applyTheme(val);
  };
}
if ($("fontSizeMode")) {
  $("fontSizeMode").onchange = () => {
    const val = $("fontSizeMode").value;
    localStorage.setItem("fontSizeMode", val);
    applyFontSize(val);
  };
}

// 學習紀錄 JSON 備份與還原
const BACKUP_KEYS = [
  "wrongBook",
  "bookmarkedQuestions",
  "questionNotes",
  "subjectStats",
  "examHistory",
  "seenQuestions",
  "dailyStudyLog",
  "clinicSave",
  "notebook",
  "instantExplain",
  "autoRemoveWrong",
  "noRepeatMode",
  "noRepeatHours",
  "themeMode",
  "fontSizeMode",
];

function buildStudyBackupPayload() {
  const data = {};
  for (const k of BACKUP_KEYS) {
    const v = localStorage.getItem(k);
    if (v !== null) data[k] = v;
  }
  return {
    app: "Physical-Therapy-Test",
    version: 1,
    exportedAt: new Date().toISOString(),
    data,
  };
}

function restoreStudyBackupPayload(payload) {
  if (!payload || typeof payload !== "object" || !payload.data || typeof payload.data !== "object") {
    throw new Error("備份檔格式不正確");
  }
  for (const k of BACKUP_KEYS) {
    if (Object.prototype.hasOwnProperty.call(payload.data, k)) {
      localStorage.setItem(k, String(payload.data[k]));
    }
  }
  applyTheme(localStorage.getItem("themeMode") || "auto");
  applyFontSize(localStorage.getItem("fontSizeMode") || "normal");
  if ($("instantExplain")) $("instantExplain").checked = localStorage.getItem("instantExplain") !== "0";
  if ($("autoRemoveWrong")) $("autoRemoveWrong").checked = localStorage.getItem("autoRemoveWrong") === "1";
  if ($("noRepeatMode")) $("noRepeatMode").value = localStorage.getItem("noRepeatMode") || "paper";
  if ($("noRepeatHours")) $("noRepeatHours").value = localStorage.getItem("noRepeatHours") || "12";
  syncNoRepeatToggleUI();
  updateRepeatInfo();
  renderStreakLine();
  renderWrongBook();
  renderBookmarks();
  renderNotebook();
  renderHistory();
}

if ($("exportDataBtn")) {
  $("exportDataBtn").onclick = async () => {
    try {
      const payload = buildStudyBackupPayload();
      payload.noteImages = await readNoteImages(loadNotebook().flatMap((n) => n.imgs));
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `pt-exam-backup-${getLocalDateKey()}.json`;
      document.body.appendChild(a);
      a.click?.();
      document.body.removeChild(a);
      URL.revokeObjectURL?.(url);
      showNotice("已匯出學習紀錄備份（JSON）。", "ok");
    } catch (err) {
      showNotice(`匯出失敗：${err?.message || err}`, "err");
    }
  };
}

if ($("importDataFile")) {
  $("importDataFile").onchange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      e.target.value = "";
      const ok = await askConfirm("匯入備份將會覆寫目前的錯題簿、收藏、題目筆記、筆記本（含圖片）、統計與診所進度，確定要繼續嗎？", {
        confirmText: "確認匯入",
        danger: true,
      });
      if (!ok) return;
      // 先放圖片、再換筆記、最後才清舊圖，中途失敗時原本的圖片還在
      await putNoteImages(parsed?.noteImages);
      restoreStudyBackupPayload(parsed);
      await pruneNoteImages();
      showNotice("已成功還原學習紀錄備份！", "ok");
    } catch (err) {
      e.target.value = "";
      showNotice(`匯入備份失敗：${err?.message || err}`, "err");
    }
  };
}

$("noRepeatMode").value = localStorage.getItem("noRepeatMode") || "paper";
$("noRepeatHours").value = localStorage.getItem("noRepeatHours") || "12";
let lastActiveRepeatMode = $("noRepeatMode").value !== "off" ? $("noRepeatMode").value : "paper";
function syncNoRepeatToggleUI() {
  const isOn = $("noRepeatMode").value !== "off";
  if (isOn) lastActiveRepeatMode = $("noRepeatMode").value;
  if ($("noRepeatToggle")) $("noRepeatToggle").checked = isOn;
  if ($("noRepeatPeriodWrap")) $("noRepeatPeriodWrap").hidden = !isOn;
}
syncNoRepeatToggleUI();
if ($("noRepeatToggle")) {
  $("noRepeatToggle").onchange = () => {
    $("noRepeatMode").value = $("noRepeatToggle").checked ? lastActiveRepeatMode : "off";
    localStorage.setItem("noRepeatMode", $("noRepeatMode").value);
    syncNoRepeatToggleUI();
    updateRepeatInfo();
  };
}
if ($("instantExplain")) {
  $("instantExplain").checked = localStorage.getItem("instantExplain") !== "0";
  $("instantExplain").onchange = () => {
    localStorage.setItem("instantExplain", $("instantExplain").checked ? "1" : "0");
  };
}
$("noRepeatMode").onchange = () => {
  localStorage.setItem("noRepeatMode", $("noRepeatMode").value);
  syncNoRepeatToggleUI();
  updateRepeatInfo();
};
$("noRepeatHours").onchange = () => {
  const val = String(Math.max(1, +$("noRepeatHours").value || 12));
  $("noRepeatHours").value = val;
  localStorage.setItem("noRepeatHours", val);
  updateRepeatInfo();
};
function onScopeChange() {
  updateRepeatInfo();
  maybePrefetchSelection();
}
$("exam").onchange = onScopeChange;
$("subject").onchange = onScopeChange;
$("resetSeen").onclick = () => {
  const seenMap = loadSeenMap();
  if (customBank) {
    for (const q of getFilteredCustomPool()) delete seenMap[getQKey(q)];
  } else if (manifest) {
    for (const c of getMatchingChunks()) {
      forEachChunkNum(c, (num) => { delete seenMap[getChunkQuestionKey(c, num)]; });
    }
  }
  saveSeenMap(seenMap);
  updateRepeatInfo();
};

localStorage.removeItem("examApiKey");

function buildMoexSyncCommand(input) {
  const val = String(input || "").trim() || "https://wwwq.moex.gov.tw/exam/wFrmExamQandASearch.aspx?y=2025&e=114090";
  if (val === "--opendata" || val.toLowerCase() === "opendata") return "node sync-moex.js --opendata";
  if (/^\d{2,4}$/.test(val)) return `node sync-moex.js --year ${val}`;
  return `node sync-moex.js "${val}"`;
}

async function reloadBuiltinBank() {
  chunkCache.clear();
  inFlightChunks.clear();
  localStorage.removeItem("examBank");
  customBank = null;
  await loadManifest(true);
  await loadBank();
}

function setMoexStatus(msg, cls = "") {
  const el = $("moexSyncStatus");
  if (!el) return;
  el.textContent = msg;
  el.className = "moex-status" + (cls ? ` ${cls}` : "");
}

if ($("toggleMoexSync")) {
  $("toggleMoexSync").onclick = () => {
    $("moexSyncPanel").hidden = !$("moexSyncPanel").hidden;
  };
}

if ($("moexCopyCmdBtn")) {
  $("moexCopyCmdBtn").onclick = async () => {
    const cmd = buildMoexSyncCommand($("moexUrlInput").value);
    const ok = await copyTextToClipboard(cmd);
    setMoexStatus(ok ? `已複製同步指令到剪貼簿：${cmd}` : `請於終端機執行：${cmd}`, ok ? "ok" : "");
  };
}

if ($("moexSyncBtn")) {
  $("moexSyncBtn").onclick = async () => {
    const input = String($("moexUrlInput").value || "").trim() || "https://wwwq.moex.gov.tw/exam/wFrmExamQandASearch.aspx?y=2025&e=114090";
    const cmd = buildMoexSyncCommand(input);
    const btn = $("moexSyncBtn");
    const isFile = typeof location !== "undefined" && location.protocol === "file:";

    if (!isFile && typeof fetch === "function") {
      btn.disabled = true;
      setMoexStatus("正在連線考選部考畢試題平臺下載試題、答案與更正答案並更新題庫，請稍候…");
      try {
        const payload = input === "--opendata" || input.toLowerCase() === "opendata"
          ? { opendata: true }
          : (/^\d{2,4}$/.test(input) ? { year: input } : { url: input });
        const resp = await fetch("/api/sync-moex", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const contentType = resp.headers?.get?.("content-type") || "";
        if (resp.ok && contentType.includes("application/json")) {
          const data = await resp.json();
          if (!data.ok) throw new Error(data.error || "同步失敗");
          await reloadBuiltinBank();
          const summaryText = (data.results || [])
            .map((r) => `${r.examCode}(${r.subjectCount}科・新下載${r.downloadedCount}檔)`)
            .join("、");
          setMoexStatus(
            `同步成功！${summaryText}，目前內建題庫共 ${manifest?.total || 0} 題。`,
            "ok"
          );
          btn.disabled = false;
          return;
        }
        if (resp.status === 400 && contentType.includes("application/json")) {
          const data = await resp.json();
          throw new Error(data.error || "輸入格式或同步參數錯誤");
        }
      } catch (err) {
        if (err && /輸入格式|不支援|考選部|找不到|HTTP/.test(err.message)) {
          setMoexStatus(`同步失敗：${err.message}`, "err");
          btn.disabled = false;
          return;
        }
      } finally {
        btn.disabled = false;
      }
    }

    const copied = await copyTextToClipboard(cmd);
    setMoexStatus(
      (copied ? "目前為靜態網頁模式（瀏覽器跨網域限制無法直接抓取考選部 PDF），已自動複製指令：" : "請先於專案資料夾執行：") +
        `${cmd}（若要在網頁內一鍵同步，請改用 node sync-moex.js --serve 開啟）`,
      ""
    );
  };
}

function syncCountPresetUI() {
  const presets = $("countPresets");
  if (!presets) return;
  const cur = String(+$("count")?.value || "");
  presets.querySelectorAll(".preset-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.count === cur);
  });
}

if ($("countPresets")) {
  $("countPresets").onclick = (e) => {
    const btn = e.target.closest(".preset-btn");
    if (!btn) return;
    $("count").value = btn.dataset.count;
    syncCountPresetUI();
  };
}
if ($("count")) {
  $("count").oninput = syncCountPresetUI;
  $("count").onchange = syncCountPresetUI;
}
syncCountPresetUI();

function initPwa() {
  const offlineBtn = $("offlineCacheBtn");
  if (offlineBtn) offlineBtn.onclick = downloadAllChunksOffline;

  const iosHint = $("iosInstallHint");
  if (iosHint && typeof navigator !== "undefined") {
    const isIos = /iPad|iPhone|iPod/.test(navigator.userAgent || "");
    const isStandalone = Boolean(navigator.standalone) || Boolean(window.matchMedia?.("(display-mode: standalone)")?.matches);
    iosHint.hidden = !(isIos && !isStandalone);
  }

  const installBtn = $("installPwaBtn");
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("beforeinstallprompt", (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
      if (installBtn) installBtn.hidden = false;
    });
    window.addEventListener("appinstalled", () => {
      deferredInstallPrompt = null;
      if (installBtn) installBtn.hidden = true;
      showNotice("已安裝至主畫面！之後可直接從桌面離線刷題。", "ok");
    });
    window.addEventListener("offline", () => {
      showNotice("目前已離線，已快取的題庫與錯題簿仍可繼續練習。", "warn");
    });
    window.addEventListener("online", () => {
      showNotice("已恢復網路連線。", "ok", 2500);
    });
  }

  if (installBtn) {
    installBtn.onclick = async () => {
      if (!deferredInstallPrompt) return;
      deferredInstallPrompt.prompt();
      try {
        await deferredInstallPrompt.userChoice;
      } catch {}
      deferredInstallPrompt = null;
      installBtn.hidden = true;
    };
  }

  const isFile = typeof location !== "undefined" && location.protocol === "file:";
  if (!isFile && typeof navigator !== "undefined" && navigator.serviceWorker?.register) {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }
}

function switchTab(tabName) {
  if (typeof document.querySelectorAll !== "function") return;
  document.querySelectorAll("#bottomNav .nav-tab").forEach((btn) => {
    const active = btn.dataset.tab === tabName;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", String(active));
  });
  document.querySelectorAll("#setup .tab-panel").forEach((panel) => {
    panel.hidden = panel.dataset.tabPanel !== tabName;
  });
  window.scrollTo(0, 0);
}

if ($("bottomNav")) {
  $("bottomNav").onclick = (e) => {
    const btn = e.target.closest("[data-tab]");
    if (btn) switchTab(btn.dataset.tab);
  };
}

initPwa();
loadBank();
renderStreakLine();
renderResumeDraftCard();
renderWrongBook();
renderBookmarks();
renderNotebook();
renderHistory();
