// 診所：臨床病例推理遊戲。接在 app.js 後面載入，共用它的題庫、測驗與提示函式；全域名稱一律以 clinic 開頭。
const CLINIC_STEPS = { ask: "問診", test: "評估", dx: "判斷", tx: "治療" };
const CLINIC_STEP_KEYS = Object.keys(CLINIC_STEPS);
const CLINIC_COST = { ask: 2, test: 5 }; // 模擬分鐘，不是真的倒數
const CLINIC_MINUTES = 30;
const CLINIC_TX_PICKS = 3;

let clinicCases = null;
let clinicSave = { best: {}, run: null };
let clinicChartOpen = true;
let clinicSceneShown = "";

// ---------- 進度與計分 ----------
function clinicCaseOf(run) {
  return clinicCases.find((c) => c.id === run?.id);
}

function isClinicRunValid(run) {
  const c = clinicCaseOf(run);
  const isIndexList = (list, size) =>
    Array.isArray(list) && new Set(list).size === list.length && list.every((i) => Number.isInteger(i) && i >= 0 && i < size);
  return Boolean(c) && CLINIC_STEP_KEYS.includes(run.step) && CLINIC_STEP_KEYS.every((s) =>
    isIndexList(run.order?.[s], c[s].length) && run.order[s].length === c[s].length && isIndexList(run.done?.[s], c[s].length)) &&
    run.done.dx.length <= 1 && run.done.tx.length <= CLINIC_TX_PICKS && clinicMinutesLeft(run) >= 0;
}

function readClinicSave() {
  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem("clinicSave") || "null");
  } catch {}
  const best = {};
  for (const [id, stars] of Object.entries(saved?.best || {})) {
    best[id] = Math.min(3, Math.max(0, Math.trunc(Number(stars)) || 0));
  }
  return { best, run: isClinicRunValid(saved?.run) ? saved.run : null };
}

function loadClinicSave() {
  clinicSave = readClinicSave();
}

function saveClinic() {
  try {
    // 另一個瀏覽器分頁可能剛拿到星星，合併後再存才不會蓋掉
    for (const [id, stars] of Object.entries(readClinicSave().best)) clinicSave.best[id] = Math.max(clinicSave.best[id] || 0, stars);
    localStorage.setItem("clinicSave", JSON.stringify(clinicSave));
  } catch {}
}

function clinicMinutesLeft(run) {
  return CLINIC_MINUTES - run.done.ask.length * CLINIC_COST.ask - run.done.test.length * CLINIC_COST.test;
}

function clinicScore(c, done) {
  const count = (step, field) => done[step].filter((i) => c[step][i][field]).length;
  const keyTotal = [...c.ask, ...c.test].filter((it) => it.key).length;
  const clue = Math.round((40 * (count("ask", "key") + count("test", "key"))) / keyTotal);
  const dx = 30 * count("dx", "ok");
  const tx = 10 * count("tx", "ok");
  const harm = 20 * (count("test", "harm") + count("tx", "harm"));
  const total = Math.max(0, clue + dx + tx - harm);
  return { clue, dx, tx, harm, total, stars: [60, 75, 90].filter((n) => total >= n).length };
}

function clinicRoomStars(room) {
  return clinicCases
    .filter((c) => shortSubjectName(c.subject) === room)
    .reduce((sum, c) => sum + (clinicSave.best[c.id] || 0), 0);
}

// ---------- 看診流程 ----------
function startClinicCase(id) {
  const c = clinicCases.find((x) => x.id === id);
  if (!c) return;
  clinicSave.run = {
    id,
    step: "ask",
    finished: false,
    order: Object.fromEntries(CLINIC_STEP_KEYS.map((s) => [s, shuffle(c[s].map((_, i) => i))])),
    done: { ask: [], test: [], dx: [], tx: [] },
  };
  clinicChartOpen = true;
  saveClinic();
  renderClinic({ entering: true });
}

function clinicPick(step, i) {
  const { run } = clinicSave;
  const list = run.done[step];
  const chosen = list.includes(i);
  if (step === "dx") {
    run.done.dx = [i];
  } else if (step === "tx") {
    if (chosen) run.done.tx = list.filter((x) => x !== i);
    else if (list.length < CLINIC_TX_PICKS) list.push(i);
  } else {
    if (chosen || clinicMinutesLeft(run) < CLINIC_COST[step]) return;
    list.push(i);
    const item = clinicCaseOf(run)[step][i];
    if (item.harm) showNotice(`這項檢查有危險。${item.why}`, "err");
  }
  saveClinic();
  renderClinic();
}

function finishClinicCase() {
  const { run, best } = clinicSave;
  if (!run.done.dx.length || run.done.tx.length < CLINIC_TX_PICKS) return;
  const c = clinicCaseOf(run);
  const room = shortSubjectName(c.subject);
  run.starsBefore = clinicRoomStars(room);
  best[c.id] = Math.max(best[c.id] || 0, clinicScore(c, run.done).stars);
  run.finished = true;
  saveClinic();
  renderClinic({ toTop: true });
}

async function leaveClinicCase() {
  const { run } = clinicSave;
  if (!run.finished && CLINIC_STEP_KEYS.some((s) => run.done[s].length)) {
    const answer = askConfirm("還沒看完這位病人，離開會清掉這次的看診紀錄。", {
      confirmText: "換病人",
      cancelText: "繼續看診",
      danger: true,
    });
    $("noticeCancel").focus();
    const ok = await answer;
    // 提示列收起後焦點會掉到 body，放回按鈕上
    if (document.activeElement === document.body) $("clinicBody").querySelector('[data-key="leave"]')?.focus({ preventScroll: true });
    if (!ok || clinicSave.run?.id !== run.id || clinicSave.run.finished) return;
  }
  clinicSave.run = null;
  saveClinic();
  renderClinic({ toTop: true });
}

async function startClinicQuiz() {
  const { exams } = clinicCaseOf(clinicSave.run);
  if (loadQuizDraft() && !(await askConfirm("你有一份還沒做完的測驗，開始結案考題會清掉它。", {
    confirmText: "開始結案考題",
    cancelText: "先不要",
    danger: true,
  }))) return;
  try {
    if (!manifest) await loadManifest();
    const questions = await Promise.all(exams.map(async (key) => {
      const [exam, subject, num] = key.split("||");
      const list = await loadChunk(chunkByPair.get(`${exam}||${subject}`));
      const found = list.find((q) => q.num === +num);
      if (!found) throw new Error(`題庫裡找不到 ${exam}第 ${num} 題`);
      return found;
    }));
    await startQuiz("case", questions);
  } catch (err) {
    console.error(err);
    showNotice("結案考題載入失敗，請確認網路後再試一次。連線時先到「設定」下載全題庫，之後離線也能做。", "err");
  }
}

// ---------- 場景 ----------
// 診間畫在 170×88 的方格裡，地板在 y=86。該科拿到 2、4、6 顆星時，依序多一樣設備。
const CLINIC_ROOMS = {
  "基礎學": {
    base: `<path class="f0" d="M10 20h40v60H10z"/><path class="thin" d="M10 30h40M10 40h40M10 50h40M10 60h40M10 70h40M20 20v60M30 20v60M40 20v60"/><path class="s3" d="M30 16v66"/>`,
    upgrades: [
      ["骨骼模型", `<path d="M136 34v50M129 86h14"/><circle class="f0" cx="136" cy="39" r="4.8"/><path class="ink" d="M133.4 38.4h1.8v1.8h-1.8zM136.8 38.4h1.8v1.8h-1.8z"/><path d="M130 47h12M136 44v18"/><path class="f0" d="M131 49q5-3 10 0l-1 9q-4 2-8 0z"/><path class="thin" d="M131.4 52h9.2M131.7 55h8.6"/><path class="f0" d="M131.5 62h9l-1.6 5h-5.8z"/><path d="M130 47l-2 9 1 8M142 47l2 9-1 8M133.4 67l-.4 9v8M138.6 67l.4 9v8"/>`],
      ["肌肉掛圖", `<path class="f0" d="M149 20h17v28h-17z"/><path d="M147 20h21"/><circle class="f3" cx="157.5" cy="26" r="2.3"/><path class="f3" d="M153.5 30h8l-1 8h-6zM154.6 38h2.4l-.4 7h-1.6zM158 38h2.4l-.4 7h-1.6z"/>`],
      ["步態攝影機", `<path d="M157 66l-7 20M157 66l7 20M157 66v20"/><path class="f4" d="M150 56h13v9h-13z"/><circle class="f0" cx="149" cy="60.5" r="3"/>`],
    ],
  },
  "概論": {
    base: `<path d="M12 64v22M50 64v22"/><path class="f5" d="M8 60h46v4H8zM33 64h15v12H33z"/><path d="M38.5 70h4"/><path class="f4" d="M16 47h17v12H16z"/><path d="M13 60h23"/><path class="f3" d="M42 55h5v5h-5z"/>`,
    upgrades: [
      ["書櫃", `<path class="f5" d="M142 30h24v56h-24z"/><path class="f0" d="M144 33h20v14h-20zM144 50h20v14h-20zM144 67h20v16h-20z"/><path class="f1" d="M145 36h4v11h-4zM149 52h4v12h-4z"/><path class="f3" d="M149 35h3v12h-3zM158 54h4v10h-4z"/><path class="f2" d="M152 38h4v9h-4zM146 71h5v12h-5z"/><path class="f4" d="M146 53h3v11h-3zM151 70h3v13h-3z"/>`],
      ["執業執照", `<path class="f0" d="M13 19h28v20H13z"/><path class="thin" d="M17 24h20M17 28h20M17 32h10"/><circle class="f3" cx="34" cy="33.5" r="2.6"/>`],
      ["衛教看板", `<path d="M122 78l-3 8M136 78l3 8"/><path class="f1" d="M120 46h18v33h-18z"/><path class="f0" d="M122.5 49h13v13h-13z"/><path class="s3" d="M129 52v7M125.5 55.5h7"/><path class="s0" d="M123 67h12M123 72h8"/>`],
    ],
  },
  "技術學": {
    base: `<path d="M11 72v14M49 72v14M11 80h38"/><path class="f1" d="M6 64h48q2 0 2 2v4q0 2-2 2H6q-2 0-2-2v-4q0-2 2-2z"/><path class="f0" d="M8 58h11q2 0 2 2v4H6v-4q0-2 2-2z"/>`,
    upgrades: [
      ["電療推車", `<path d="M124 62v22M140 62v22"/><path class="f5" d="M121 60h22v3h-22zM121 74h22v3h-22z"/><path class="ink" d="M122.5 84h3v2h-3zM138.5 84h3v2h-3z"/><path class="f4" d="M124 48h16v12h-16z"/><path class="f0" d="M126 50.5h7.5v5H126z"/><circle class="f3" cx="137" cy="53" r="1.6"/><path class="s3" d="M140 56q7 3 4 12"/>`],
      ["毛巾層架", `<path class="f5" d="M10 40h40v3H10z"/><path d="M14 43v4M46 43v4"/><path class="f0" d="M14 34h12v6H14zM30 28h13v6H30z"/><path class="f4" d="M14 28h12v6H14z"/><path class="f2" d="M30 34h13v6H30z"/>`],
      ["短波機", `<path d="M158 46V31q0-6-6-6h-6"/><path class="f1" d="M136 20h10v10h-10z"/><path class="f0" d="M149 46h17v38h-17z"/><path class="ink" d="M150.5 84h3v2h-3zM161.5 84h3v2h-3z"/><circle class="f2" cx="157.5" cy="54.5" r="3.8"/><path d="M157.5 54.5l2-2.2M152.5 64h10M152.5 68h10"/>`],
    ],
  },
  "神經": {
    base: `<path class="f5" d="M7 78h44v8H7z"/><path class="f4" d="M5 70h48q2 0 2 2v4q0 2-2 2H5q-2 0-2-2v-4q0-2 2-2z"/>`,
    upgrades: [
      ["治療球", `<circle class="f3" cx="148" cy="71" r="15"/><path class="thin" d="M134 66q14 9 28 0M137 80q11 6 22 0"/>`],
      ["肋木", `<path d="M12 23h34M12 30h34M12 37h34M12 44h34M12 51h34M12 58h34M12 65h34"/><path class="f5" d="M9 18h3v52H9zM27.5 18h3v52h-3zM46 18h3v52h-3z"/>`],
      ["懸吊軌道", `<path class="f4" d="M64 20h102v3H64z"/><path class="ink" d="M126 23h8v3h-8z"/><path d="M130 26v9l-8 12M130 35l8 12"/><path class="f2" d="M121 47h18v5q-9 5-18 0z"/>`],
    ],
  },
  "骨科": {
    base: `<path d="M14 72v14M44 72v14M10 86h8M40 86h8"/><path class="f3" d="M40 67l8-25q3-1 5 1l-7 26zM8 66h34q2 0 2 2v2q0 2-2 2H8q-2 0-2-2v-2q0-2 2-2z"/>`,
    upgrades: [
      ["啞鈴架", `<path d="M125 66v20M163 66v20"/><path class="f5" d="M122 71h44v3h-44zM122 82h44v3h-44z"/><path class="ink" d="M127 64h3v7h-3zM130 66.5h5v2h-5zM135 64h3v7h-3zM141 64h3v7h-3zM144 66.5h5v2h-5zM149 64h3v7h-3zM129 76h3v6h-3zM132 78h6v2h-6zM138 76h3v6h-3zM147 76h3v6h-3zM150 78h6v2h-6zM156 76h3v6h-3z"/>`],
      ["脊椎模型", `<path d="M150 0v19"/><path class="f0" d="M146 19h8v4h-8zM147.5 24h8v4h-8zM148.5 29h8v4h-8zM148 34h8v4h-8zM146 39h8.6v4H146zM144.6 44h9v4h-9zM145 49h9.4v4H145zM141 54q9-2 17 0l-3 6h-11z"/>`],
      ["滑輪訓練機", `<path class="f0" d="M8 18h11v42H8z"/><path class="f4" d="M10 38h7v20h-7z"/><path class="thin" d="M10 43h7M10 48h7M10 53h7"/><path d="M13.5 38V23h13v20"/><circle class="f0" cx="26.5" cy="23" r="3.2"/><path d="M22 43h9"/>`],
    ],
  },
  "心肺與小兒": {
    base: `<path d="M47 77l7-28M52 57H36l-3 6"/><path class="f4" d="M5 79l45-3v8H7q-4-1-2-5z"/><path class="ink" d="M9 84h6v2H9zM41 84h6v2h-6z"/><path class="f0" d="M46 42h13v8H46z"/><path class="s1" d="M48.5 46.2h2l1-2 1.6 3.8 1.2-1.8h2"/>`,
    upgrades: [
      ["兒童積木", `<path class="f2" d="M119 76h10v10h-10z"/><path class="f3" d="M129 76h10v10h-10z"/><path class="f1" d="M124 66h10v10h-10z"/>`],
      ["心電圖監視器", `<path d="M16 0v18M32 0v18"/><path class="screen" d="M9 18h30v19H9z"/><path class="trace" d="M12 29h5l2-5 3 9 3-7 2 3h9"/>`],
      ["訓練階梯", `<path d="M145 79V60l15-14h8M160 46v19"/><path class="f5" d="M142 86v-7h8v-7h8v-7h10v21z"/><path d="M150 79v7M158 72v14"/>`],
    ],
  },
};

const CLINIC_HAIR = {
  short: `<path d="M-5.9-39Q-7.2-47.2 0-47.2T5.9-39Q5-42.6 2.8-43.4-1-41.8-4.8-43-5.6-41.6-5.9-39z"/>`,
  side: `<path d="M-5.9-38.5Q-7.4-46.6.4-46.6T5.9-38.5L4.8-41.6Q1.6-43.8-2.6-43.2L-4.9-41.3z"/>`,
  bald: `<path d="M-4.6-42.6Q-7.4-41-6.3-36.6L-4.9-37.4Q-5.3-40.2-4.6-42.6zM4.6-42.6Q7.4-41 6.3-36.6L4.9-37.4Q5.3-40.2 4.6-42.6z"/>`,
  bob: `<path d="M-6.8-34Q-8.8-47.6 0-47.6T6.8-34L4.7-34.6Q5.7-41.4 3.2-43 0-41.4-3.6-43-5.7-41.4-4.7-34.6z"/>`,
  bun: `<circle cy="-48.4" r="2.9"/><path d="M-5.9-38.5Q-7-46.9 0-46.9T5.9-38.5Q4.6-42.6 0-43.2-4.6-42.6-5.9-38.5z"/>`,
  pony: `<path d="M3.5-45.5Q11.5-46 9.6-34 7.4-35.8 6.4-40z"/><path d="M-5.9-38.5Q-7-46.9 0-46.9T5.9-38.5Q4.6-42.6 1-43.4-4.2-42.4-5.9-38.5z"/>`,
  kid: `<path d="M-6-39Q-6.8-46.8 0-46.8T6-39Q4.6-42.6 1.8-42.2 0-44.2-2-42.2-4.8-42.6-6-39z"/><path d="M0-46.8q.4-2.8 2.8-3"/>`,
};

const CLINIC_THERAPIST = { hair: "short", hairColor: "#2F2A27", top: "var(--color-primary)", staff: true };

// 人物正面站在 (0,0)，約 48 單位高；look 來自 cases.json
function clinicPerson({ hair, hairColor, top, aid = "", lean = 0, small = false, flush = false, staff = false }, mood = "") {
  const seated = aid === "wheelchair";
  const sleeve = `<path style="fill:${top}" d="M-6.8-31q-3.6 1-3.9 6l-.3 8h3.2l1.6-8z"/><circle class="skin" cx="-9.3" cy="-16" r="1.8"/>`;
  const face = {
    ouch: `<path class="face" d="M-3.6-40.9l2.2-1M3.6-40.9l-2.2-1M-1.8-35.3q1.8-1.8 3.6 0"/>`,
    smile: `<path class="face" d="M-2.3-36.7q2.3 2.4 4.6 0"/>`,
  }[mood] || `<path class="face" d="M-1.5-36h3"/>`;
  const legs = seated
    ? `<path class="pants" d="M-6.6-13.5H6.6V-9.5L5.4-3.6H1.7L1.1-8H-1.1L-1.7-3.6H-5.4L-6.6-9.5z"/><path class="thin" d="M-5.4-9.3q2.1 1.5 4.2 0M1.2-9.3q2.1 1.5 4.2 0"/>`
    : `<path class="pants" d="M-6.2-17H6.2L5.2-1.5H1.3L0-11.5-1.3-1.5H-5.2z"/>`;
  const upper = `
    ${aid === "pack" ? `<rect class="f5" x="-10" y="-34" width="20" height="20" rx="5"/>` : ""}
    ${sleeve}<g transform="scale(-1 1)">${sleeve}</g>
    <path class="skin" d="M-1.9-35h3.8v4h-3.8z"/>
    <path style="fill:${top}" d="M-7-28.5Q-7-31.8-3.4-31.8H3.4Q7-31.8 7-28.5L6.3-15.5H-6.3z"/>
    ${aid === "pack" ? `<path class="strap" d="M-4.5-31.5v12M4.5-31.5v12"/>` : ""}
    ${staff ? `<path class="s0" d="M-2.6-31.6L0-28l2.6-3.6"/><path class="f0" d="M2-25.5h3.2v4H2z"/>` : ""}
    ${aid === "brace" ? `<path class="wrap" d="M-11.7-22.6h4.6v4.8h-4.6z"/>` : ""}
    <circle class="skin" cx="-5.5" cy="-38.5" r="1.2"/><circle class="skin" cx="5.5" cy="-38.5" r="1.2"/>
    <ellipse class="skin" cy="-39" rx="5.5" ry="6"/>
    ${flush ? `<circle class="flush" cx="-3.3" cy="-37" r="1.5"/><circle class="flush" cx="3.3" cy="-37" r="1.5"/>` : ""}
    <g style="fill:${hairColor}">${CLINIC_HAIR[hair] || CLINIC_HAIR.short}</g>
    <circle class="eye" cx="-2.1" cy="-38.7" r=".8"/><circle class="eye" cx="2.1" cy="-38.7" r=".8"/>${face}`;
  const behind = {
    wheelchair: `<path class="f4" d="M-9.5-29h19v19h-19z"/><path class="stick" d="M-12-28h2.5M9.5-28H12"/><ellipse class="tyre" cx="-11.9" cy="-9" rx="1.7" ry="9"/><ellipse class="tyre" cx="11.9" cy="-9" rx="1.7" ry="9"/>`,
    crutches: `<path class="stick" d="M-12.8-27h4M-12.2-27l-1 18-.8 8.4M-9.2-27l-4 18M-12.6-16h3M12.8-27h-4M12.2-27l1 18 .8 8.4M9.2-27l4 18M12.6-16h-3"/>`,
  }[aid] || "";
  const front = {
    wheelchair: `<path class="f4" d="M-11.6-9.6h4.6v1.9h-4.6zM7-9.6h4.6v1.9H7z"/><path d="M-7.4-1.2h6.4M1-1.2h6.4"/>`,
    crutches: `<path class="wrap" d="M-5.6-5h4.3v3.2h-4.3z"/>`,
    walker: `<path class="stick green" d="M-11 0v-19h22V0M-11-9h22"/>`,
    ball: `<circle class="wrap" cx="-12.4" cy="-4.2" r="4.2"/><path class="face" d="M-16.2-5.8q4.2.8 7.1-.8M-12.4-8.4q-1.7 4.2.8 8.4"/>`,
  }[aid] || "";
  return `<g${small ? ` transform="scale(.76)"` : ""}>${behind}${legs}
    <path class="shoe" d="${seated ? "M-5.8-3.8h4.4v1.9h-5.2zM5.8-3.8H1.4v1.9h5.2z" : "M-5.6-1.7h4.5V0H-6.8zM5.6-1.7H1.1V0H6.8z"}"/>
    <g transform="translate(0 ${seated ? 5 : 0}) rotate(${lean} 0 -16)">${upper}</g>${front}</g>`;
}

function clinicAvatar(look) {
  return `<svg class="clinic-avatar clinic-art" viewBox="-13 -53 26 26" aria-hidden="true">${clinicPerson({ ...look, aid: "", lean: 0, small: false })}</svg>`;
}

function clinicSceneSvg() {
  const { run, best } = clinicSave;
  const visiting = clinicCaseOf(run);
  let view = [0, 0, 360, 390];
  const rooms = Object.entries(CLINIC_ROOMS).map(([name, room], i) => {
    const x = i % 2 ? 182 : 8;
    const y = 24 + 92 * Math.floor(i / 2);
    const stars = clinicRoomStars(name);
    let people = "";
    if (visiting && shortSubjectName(visiting.subject) === name) {
      view = [x, y, 170, 88];
      const hurt = ["test", "tx"].some((s) => (s === "test" || run.finished) && run.done[s].some((n) => visiting[s][n].harm));
      const mood = hurt ? "ouch" : (run.finished && clinicScore(visiting, run.done).stars ? "smile" : "");
      people = `<g transform="translate(76 85)">${clinicPerson(visiting.look, mood)}</g>
        <g transform="translate(106 85)"><g class="clinic-therapist">${clinicPerson(CLINIC_THERAPIST, mood === "smile" ? "smile" : "")}</g></g>`;
    }
    return `<g transform="translate(${x} ${y})"><path class="room" d="M0 0h170v88H0z"/><path class="floor" d="M0 81h170v7H0z"/>
      <text x="85" y="13">${name}</text>${room.base}${room.upgrades.filter((_, n) => stars >= (n + 1) * 2).map(([, svg]) => svg).join("")}${people}</g>`;
  }).join("");
  const queue = clinicCases.filter((c) => !best[c.id] && c !== visiting).map((c, i) =>
    `<g transform="translate(${66 + i * 24.6} 382)"><g class="clinic-queue" data-case="${esc(c.id)}"><title>${esc(c.name)}（${c.age} 歲）</title><path class="hit" d="M-12-50h24V2h-24z"/>${clinicPerson(c.look)}</g></g>`).join("");
  const reception = visiting ? "" : `<g transform="translate(30 382)">${clinicPerson(CLINIC_THERAPIST, "smile")}</g>`;
  return `<svg class="clinic-art" viewBox="${view.join(" ")}"><g class="clinic-zoom" style="transform-origin:${view[0] + view[2] / 2}px ${view[1] + view[3] / 2}px">
    <path class="poche" d="M0 23L13 9h334l13 14h-4v365H4V23z"/>
    <rect class="f1" x="120" y="1" width="120" height="20" rx="2"/><text class="sign" x="180" y="15.5">物治小診所</text>
    ${rooms}
    <g transform="translate(8 300)"><path class="room" d="M0 0h344v84H0z"/><path class="floor" d="M0 77h344v7H0z"/><text x="172" y="14">候診區</text><path d="M78 72v12M182 72v12M214 72v12M318 72v12"/><path class="f5" d="M70 68h120v4H70zM206 68h120v4H206z"/></g>
    ${reception}<path class="f5" d="M12 363h36v21H12z"/><path class="f0" d="M9 359h42v4H9z"/>${queue}
  </g></svg>`;
}

// ---------- 畫面 ----------
function clinicStarsHtml(stars) {
  return `<span class="clinic-stars" role="img" aria-label="${stars} 顆星">${"★".repeat(stars)}${"☆".repeat(3 - stars)}</span>`;
}

function clinicLobbyHtml() {
  return Object.keys(CLINIC_ROOMS).map((room) => {
    const list = clinicCases.filter((c) => shortSubjectName(c.subject) === room);
    return `<section class="clinic-room"><h3>${room}<span>${clinicRoomStars(room)} / ${list.length * 3} 顆星</span></h3>${list.map((c) => `
      <button type="button" class="clinic-patient" data-case="${esc(c.id)}" data-key="${esc(c.id)}">
        ${clinicAvatar(c.look)}
        <span class="clinic-patient-text"><strong>${esc(c.name)}（${c.age} 歲）</strong><span>${esc(c.chief)}</span></span>
        ${c.id in clinicSave.best ? clinicStarsHtml(clinicSave.best[c.id]) : `<span class="clinic-new">未看診</span>`}
      </button>`).join("")}</section>`;
  }).join("");
}

function clinicChartHtml(c, run) {
  const rows = ["ask", "test"].flatMap((s) => run.done[s].map((i) => `<dt>${esc(c[s][i].t)}</dt><dd>${esc(c[s][i].a)}</dd>`));
  return `<details class="clinic-chart"${clinicChartOpen ? " open" : ""}><summary>病歷（${rows.length} 項）</summary>${
    rows.length ? `<dl>${rows.join("")}</dl>` : `<p>還沒有資料，先回到問診和評估。</p>`}</details>`;
}

function clinicStepHtml(c, run) {
  const step = run.step;
  const done = run.done[step];
  if (step === "ask" || step === "test") {
    const cost = CLINIC_COST[step];
    const short = clinicMinutesLeft(run) < cost;
    return run.order[step].map((i) => {
      const it = c[step][i];
      const seen = done.includes(i);
      return `<div class="clinic-item">
        <button type="button" class="clinic-ask" data-pick="${i}" data-key="${step}-${i}"${seen ? ` aria-disabled="true" aria-describedby="clinicAns${i}"` : ""}${!seen && short ? " disabled" : ""}>${esc(it.t)}<span>${seen ? "✓" : `${cost} 分鐘`}</span></button>
        ${seen ? `<p id="clinicAns${i}" class="clinic-answer${it.harm ? " is-harm" : ""}">${step === "ask" ? `「${esc(it.a)}」` : esc(it.a)}</p>` : ""}
      </div>`;
    }).join("") + (short ? `<p class="tab-footnote">剩下的時間不夠再${step === "ask" ? "問一句" : "做一項檢查"}了。</p>` : "");
  }
  const multi = step === "tx";
  const full = multi && done.length >= CLINIC_TX_PICKS;
  return clinicChartHtml(c, run) + `<div role="${multi ? "group" : "radiogroup"}" aria-label="${multi ? "選 3 項治療" : "最可能的判斷"}">${run.order[step].map((i) => `
    <label class="opt-item"><span class="opt-line">
      <input type="${multi ? "checkbox" : "radio"}" name="clinic-${step}" value="${i}" data-key="${step}-${i}"${done.includes(i) ? " checked" : ""}${full && !done.includes(i) ? " disabled" : ""} />
      <span class="opt-text">${esc(c[step][i].t)}</span></span></label>`).join("")}</div>` +
    (multi ? `<p class="tab-footnote">已選 ${done.length} / ${CLINIC_TX_PICKS} 項${full ? "，要換的話先取消一項" : ""}。</p>` : `<p class="tab-footnote">選 1 個最可能的判斷。</p>`);
}

function clinicVisitHtml(c, run) {
  const left = clinicMinutesLeft(run);
  const next = CLINIC_STEP_KEYS[CLINIC_STEP_KEYS.indexOf(run.step) + 1];
  const missing = [
    run.done.dx.length ? "" : "1 個判斷",
    run.done.tx.length < CLINIC_TX_PICKS ? `${CLINIC_TX_PICKS - run.done.tx.length} 項治療` : "",
  ].filter(Boolean).join("和 ");
  return `
    <header class="clinic-visit-head">
      <h2>${esc(c.name)}<span>${c.age} 歲</span></h2>
      <blockquote>「${esc(c.chief)}」</blockquote>
      <p class="clinic-time">看診時間還剩 <strong>${left}</strong> 分鐘</p>
      <div class="quiz-progress-track"><div class="quiz-progress-fill" style="width:${(left / CLINIC_MINUTES) * 100}%"></div></div>
    </header>
    <div class="sub-tabs clinic-steps" role="tablist" aria-label="看診步驟">${CLINIC_STEP_KEYS.map((s) => `
      <button type="button" class="sub-tab${s === run.step ? " active" : ""}" role="tab" aria-selected="${s === run.step}" data-step="${s}" data-key="step-${s}">${CLINIC_STEPS[s]}${run.done[s].length ? `<span class="sub-tab-count">${run.done[s].length}</span>` : ""}</button>`).join("")}
    </div>
    <div role="tabpanel" aria-label="${CLINIC_STEPS[run.step]}">${clinicStepHtml(c, run)}</div>
    <div class="clinic-actions">
      ${next
        ? `<button type="button" class="start-cta" data-step="${next}" data-key="next">下一步：${CLINIC_STEPS[next]}</button>`
        : `<button type="button" class="start-cta" data-act="finish" data-key="next"${missing ? " disabled" : ""}>完成看診</button>`}
      ${!next && missing ? `<p class="tab-footnote">還要選 ${missing}才能完成。</p>` : ""}
      <button type="button" class="link-btn" data-act="leave" data-key="leave">換病人</button>
    </div>`;
}

function clinicReviewHtml(c, run) {
  const score = clinicScore(c, run.done);
  const room = shortSubjectName(c.subject);
  const starsNow = clinicRoomStars(room);
  const gained = CLINIC_ROOMS[room].upgrades.filter((_, n) => (n + 1) * 2 > (run.starsBefore ?? starsNow) && (n + 1) * 2 <= starsNow).map(([name]) => name);
  const row = (it, tag, cls, mine) => `
    <li class="${cls}"><p><span class="clinic-tag">${tag}</span>${esc(it.t)}${mine ? `<span class="clinic-mine">你選的</span>` : ""}</p>
      ${it.a ? `<p class="clinic-review-a">${esc(it.a)}</p>` : ""}<p class="clinic-review-why">${esc(it.why)}</p></li>`;
  const choices = (step, okTag, noTag) => `<ul class="clinic-review">${run.order[step].map((i) => {
    const it = c[step][i];
    return row(it, it.ok ? okTag : (it.harm ? "危險" : noTag), it.ok ? "is-ok" : (it.harm ? "is-harm" : ""), run.done[step].includes(i));
  }).join("")}</ul>`;
  const clues = (step) => {
    const missed = run.order[step].filter((i) => c[step][i].key && !run.done[step].includes(i));
    const rows = [
      ...run.done[step].map((i) => {
        const it = c[step][i];
        return row(it, it.harm ? "危險" : (it.key ? "關鍵" : "參考"), it.harm ? "is-harm" : (it.key ? "is-ok" : ""));
      }),
      ...missed.map((i) => row(c[step][i], "漏掉", "is-missed")),
    ];
    return `<ul class="clinic-review">${rows.join("")}</ul>`;
  };
  return `
    <header class="clinic-result">
      <h2 tabindex="-1" data-key="result">${esc(c.name)}看診結果：${score.total} 分</h2>
      ${clinicStarsHtml(score.stars)}
      <dl>
        <div><dt>關鍵線索</dt><dd>${score.clue} / 40</dd></div>
        <div><dt>判斷</dt><dd>${score.dx} / 30</dd></div>
        <div><dt>治療</dt><dd>${score.tx} / 30</dd></div>
        <div class="${score.harm ? "is-harm" : ""}"><dt>危險處置</dt><dd>${score.harm ? `−${score.harm}` : "沒有"}</dd></div>
      </dl>
      <p>${gained.length ? `${room}診間多了${gained.join("和")}。` : ""}${score.stars ? "" : (clinicSave.best[c.id] ? "這次不到 60 分，之前拿到的星星會保留。" : "60 分以上病人才會康復，看完說明再試一次。")}</p>
    </header>
    <div class="clinic-actions">
      <button type="button" class="start-cta" data-act="quiz" data-key="quiz">做 3 題結案考題</button>
      <button type="button" class="secondary" data-act="leave" data-key="leave">回候診區</button>
    </div>
    <h3>判斷</h3>${choices("dx", "正解", "不符合")}
    <h3>治療</h3>${choices("tx", "正解", "不適合")}
    <h3>問診</h3>${clues("ask")}
    <h3>評估</h3>${clues("test")}`;
}

function renderClinic({ entering = false, toTop = false } = {}) {
  const { run } = clinicSave;
  const c = clinicCaseOf(run);
  const body = $("clinicBody");
  const scene = $("clinicScene");
  const focusKey = document.activeElement?.closest?.("#clinicBody") ? document.activeElement.dataset.key : "";

  const svg = clinicSceneSvg();
  if (svg !== clinicSceneShown) scene.innerHTML = clinicSceneShown = svg;
  scene.className = `clinic-scene${c ? " is-visit" : ""}${entering ? " is-entering" : ""}`;
  scene.dataset.step = c && !run.finished ? run.step : "";

  $("clinicHead").hidden = Boolean(c);
  const waiting = clinicCases.filter((x) => !clinicSave.best[x.id]).length;
  const stars = clinicCases.reduce((sum, x) => sum + (clinicSave.best[x.id] || 0), 0);
  $("clinicInfo").textContent = `${waiting ? `${waiting} 位病人候診中` : `${clinicCases.length} 位病人都康復了`}，已拿到 ${stars} / ${clinicCases.length * 3} 顆星。`;

  body.innerHTML = !c ? clinicLobbyHtml() : (run.finished ? clinicReviewHtml(c, run) : clinicVisitHtml(c, run));
  if (entering || toTop) window.scrollTo(0, 0);
  if (focusKey) {
    const target = body.querySelector(`[data-key="${focusKey}"]`) || body.querySelector("[data-key]");
    target?.focus({ preventScroll: true });
  }
}

async function openClinic() {
  if (!clinicCases) {
    $("clinicBody").innerHTML = `<p class="tab-footnote">載入病例中…</p>`;
    try {
      clinicCases = await fetchJsonMaybeGzip("data/cases.json");
    } catch {
      $("clinicBody").innerHTML = `<p class="tab-footnote">病例載入失敗，請確認網路後再試一次。</p><button type="button" class="secondary" data-act="reload">重新載入</button>`;
      return;
    }
  }
  loadClinicSave(); // 每次打開都重讀，匯入備份後才不會被舊進度蓋掉
  renderClinic();
}

$("clinicBody").onclick = $("clinicScene").onclick = (e) => {
  const el = e.target.closest("[data-case], [data-pick], [data-step], [data-act], summary");
  if (!el) return;
  const { run } = clinicSave;
  if (el.dataset.case || el.dataset.act || el.dataset.key === "next") {
    // 這些按鈕會換畫面，連點的第二下會按到新出現的按鈕，所以先擋 0.4 秒
    document.body.style.pointerEvents = "none";
    setTimeout(() => { document.body.style.pointerEvents = ""; }, 400);
  }
  if (el.tagName === "SUMMARY") {
    clinicChartOpen = !el.parentElement.open; // 這時還沒切換，所以取反
  } else if (el.dataset.case) {
    if (!run) startClinicCase(el.dataset.case);
  } else if (el.dataset.pick) {
    clinicPick(run.step, +el.dataset.pick);
  } else if (el.dataset.act === "finish") {
    finishClinicCase();
  } else if (el.dataset.act === "leave") {
    leaveClinicCase();
  } else if (el.dataset.act === "quiz") {
    startClinicQuiz();
  } else if (el.dataset.act === "reload") {
    openClinic();
  } else if (el.dataset.step && run && el.dataset.step !== run.step) {
    run.step = el.dataset.step;
    saveClinic();
    renderClinic({ toTop: el.dataset.key === "next" });
  }
};

$("clinicBody").onchange = (e) => clinicPick(clinicSave.run.step, +e.target.value);

$("clinicNavBtn").onclick = openClinic; // 切換分頁仍由 bottomNav 處理
