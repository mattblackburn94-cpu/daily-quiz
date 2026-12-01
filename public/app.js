import { initAccounts, accountsEnabled, signedIn, onAccountChange, openAccountDialog, submitScore, describeRank } from "./account.js";

const CLIP_STEPS = [2, 5, 10, 30]; // seconds of audio unlocked at each step
const MUSIC_POINTS = [3, 2, 1, 1];
const PICTURE_POINTS = { blurred: 2, revealed: 1 };
// Each round is a Tube line
const LINES = {
  general: { name: "General Knowledge line", colour: "var(--central)" },
  picture: { name: "Picture line", colour: "var(--piccadilly)" },
  music: { name: "Song line", colour: "var(--elizabeth)" },
};

const $screen = document.getElementById("screen");
const $dateLine = document.getElementById("date-line");
const $toolbar = document.getElementById("toolbar");
const audio = new Audio();
let stopTimer, countdownTimer;

const londonToday = () => new Date().toLocaleDateString("en-CA", { timeZone: "Europe/London" });
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const store = {
  get(key) { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } },
  set(key, val) { try { localStorage.setItem(key, JSON.stringify(val)); } catch {} },
};

let quiz, state;

async function loadQuiz() {
  const wanted = new URLSearchParams(location.search).get("date") ?? londonToday();
  let res = await fetch(`quizzes/${wanted}.json`);
  if (!res.ok) {
    // Today's not generated yet (or a bad date): fall back to the latest available quiz
    const index = await fetch("quizzes/index.json").then((r) => (r.ok ? r.json() : null));
    if (!index?.latest) throw new Error("No quizzes available yet");
    res = await fetch(`quizzes/${index.latest}.json`);
  }
  return res.json();
}

function save() { store.set(`quiz:${quiz.date}`, state); }
const line = (r) => LINES[quiz.rounds[r].id] ?? LINES.general;

function maxPoints(q) {
  return q.type === "music" ? MUSIC_POINTS[0] : q.type === "picture" ? PICTURE_POINTS.blurred : 1;
}

function stopAudio() { clearTimeout(stopTimer); audio.pause(); }

/* ---------- Scoring, joker and history ---------- */

// Joker: all or nothing on one round, chosen before the quiz starts.
// Answer every question in that round correctly to double its points; one wrong answer and it scores zero.
function roundScore(r) {
  const round = quiz.rounds[r];
  const raw = round.questions.reduce((s, _, i) => s + (state.answers[`${r}:${i}`]?.points ?? 0), 0);
  const max = round.questions.reduce((s, q) => s + maxPoints(q), 0);
  const joker = state.joker === r;
  const anyWrong = round.questions.some((_, i) => state.answers[`${r}:${i}`] && state.answers[`${r}:${i}`].points === 0);
  const allAnswered = round.questions.every((_, i) => state.answers[`${r}:${i}`]);
  const won = joker && allAnswered && !anyWrong;
  return { raw, max, joker, won, anyWrong, got: joker ? (won ? raw * 2 : 0) : raw };
}

function totals() {
  const rounds = quiz.rounds.map((_, r) => roundScore(r));
  const got = rounds.reduce((s, x) => s + x.got, 0);
  const max = rounds.reduce((s, x) => s + x.max, 0);
  return { rounds, got, max };
}

const history = () => store.get("history") ?? {};

function recordResult() {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(quiz.date)) return; // the sample quiz doesn't count
  const h = history();
  if (h[quiz.date]) return; // first finished attempt counts
  const { got, max, rounds } = totals();
  h[quiz.date] = { score: got, max, joker: state.joker ?? null, jokerWon: state.joker != null ? rounds[state.joker].won : null };
  store.set("history", h);
}

function dayBefore(date) {
  const d = new Date(date + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

function streaks() {
  const h = history();
  const dates = Object.keys(h).sort();
  let best = 0, run = 0, prev = null;
  for (const d of dates) {
    run = prev && dayBefore(d) === prev ? run + 1 : 1;
    best = Math.max(best, run);
    prev = d;
  }
  // The current streak survives until the end of today, so count back from today or yesterday
  let day = h[londonToday()] ? londonToday() : dayBefore(londonToday());
  let current = 0;
  while (h[day]) { current++; day = dayBefore(day); }
  return { current, best };
}

/* ---------- Header toolbar ---------- */

function renderToolbar() {
  const { current } = streaks();
  $toolbar.innerHTML = `
    <span class="streak" title="Days in a row">${current > 0 ? `<b>${current}</b> day streak` : "Start a streak today"}</span>
    <button class="chip" id="open-stats">Your stats</button>`;
  document.getElementById("open-stats").onclick = openStats;
}

function openStats() {
  const h = history();
  const games = Object.values(h);
  const { current, best } = streaks();
  const pcts = games.map((g) => Math.round((g.score / g.max) * 100));
  const avg = pcts.length ? Math.round(pcts.reduce((a, b) => a + b, 0) / pcts.length) : 0;
  const top = pcts.length ? Math.max(...pcts) : 0;
  const jokers = games.filter((g) => g.joker != null);
  const jokerWins = jokers.filter((g) => g.jokerWon).length;
  // Score distribution in 20% bands (scores above 100% thanks to the joker go in the top band)
  const bands = ["0–19%", "20–39%", "40–59%", "60–79%", "80%+"];
  const counts = bands.map((_, i) => pcts.filter((p) => Math.min(4, Math.floor(p / 20)) === i).length);
  const biggest = Math.max(1, ...counts);

  let dialog = document.getElementById("stats-dialog");
  if (!dialog) { dialog = document.createElement("dialog"); dialog.id = "stats-dialog"; document.body.appendChild(dialog); }
  dialog.innerHTML = `
    <div class="stats">
      <h2>Your journey so far</h2>
      <div class="stat-grid">
        <div><b>${games.length}</b><span>Played</span></div>
        <div><b>${avg}%</b><span>Average</span></div>
        <div><b>${current}</b><span>Streak</span></div>
        <div><b>${best}</b><span>Best streak</span></div>
      </div>
      <h3>Scores</h3>
      ${games.length ? `<div class="bars">${bands.map((b, i) => `
        <div class="bar-row"><span>${b}</span><div class="bar-track"><div class="bar-fill" style="width:${(counts[i] / biggest) * 100}%"></div></div><b>${counts[i]}</b></div>`).join("")}</div>`
        : `<p class="muted">Finish today's quiz to start your stats.</p>`}
      <p class="muted">Best score: ${top}%. Joker: ${jokers.length ? `won ${jokerWins} of ${jokers.length}` : "not played yet"}.</p>
      <p class="muted small">Stats are saved on this device.</p>
      <button class="primary" id="close-stats">Close</button>
    </div>`;
  dialog.querySelector("#close-stats").onclick = () => dialog.close();
  dialog.showModal();
}

/* ---------- Screens ---------- */

function render() {
  stopAudio();
  clearInterval(countdownTimer);
  renderToolbar();
  if (state.round >= quiz.rounds.length) return renderResults();
  // Quizzes started before the joker screen existed skip it
  if (state.jokerDecided === undefined) state.jokerDecided = state.round > 0 || state.q > -1 || state.joker != null;
  if (!state.jokerDecided) return renderJokerPick();
  const round = quiz.rounds[state.round];
  if (state.q === -1) return renderRoundIntro(round);
  renderQuestion(round, round.questions[state.q]);
}

function lineBadge(r) {
  const l = line(r);
  return `<span class="line-badge" style="--line:${l.colour}">${esc(l.name)}</span>`;
}

function renderJokerPick() {
  const blurb = { general: "10 questions", picture: "5 pictures", music: "5 songs" };
  $screen.innerHTML = `
    <div class="card joker-pick">
      <p class="eyebrow">Before you set off</p>
      <h2>Play your joker?</h2>
      <p>Pick one round to play your joker on. It's all or nothing: <strong>answer every question in that round correctly and its points are doubled</strong>. Get even one wrong and the whole round scores nothing.</p>
      <fieldset class="joker-options">
        <legend class="visually-hidden">Choose a round for your joker</legend>
        ${quiz.rounds.map((round, r) => `
          <label class="joker-option" style="--line:${line(r).colour}">
            <input type="radio" name="joker" value="${r}">
            <span class="dot"></span>
            <span class="label"><strong>${esc(round.name)}</strong><span class="muted">${blurb[round.id] ?? ""}</span></span>
          </label>`).join("")}
        <label class="joker-option none">
          <input type="radio" name="joker" value="none" checked>
          <span class="dot"></span>
          <span class="label"><strong>No joker today</strong><span class="muted">Play it safe</span></span>
        </label>
      </fieldset>
      <button class="primary" id="start-quiz">Start the quiz</button>
    </div>`;
  document.getElementById("start-quiz").onclick = () => {
    const pick = document.querySelector('input[name="joker"]:checked')?.value;
    state.joker = pick && pick !== "none" ? Number(pick) : null;
    state.jokerDecided = true;
    save();
    render();
  };
}

function renderRoundIntro(round) {
  const r = state.round;
  const blurb = {
    general: "Ten questions, a point each. Easy to start, tougher as you go.",
    picture: "Name what's in the picture. Answer while it's blurred for 2 points, or reveal it for 1.",
    music: "Hear 2 seconds of a song. Need more? Each extra listen costs a point (3, 2, 1).",
  }[round.id];
  $screen.innerHTML = `
    <div class="card round-intro" style="--line:${line(r).colour}">
      <p class="eyebrow">Round ${r + 1} of ${quiz.rounds.length}</p>
      ${lineBadge(r)}
      <h2>${esc(round.name)}</h2>
      <p>${blurb}</p>
      ${state.joker === r ? `<p class="joker-note"><span class="joker-pill">Joker</span> All or nothing: get every question right to double this round.</p>` : ""}
      <button class="primary" id="go">Start round</button>
    </div>`;
  document.getElementById("go").onclick = () => {
    state.q = 0;
    save();
    render();
  };
}

function stations(r, done) {
  const total = quiz.rounds[r].questions.length;
  const passed = state.q + (done ? 1 : 0);
  const dots = Array.from({ length: total }, (_, i) => {
    const left = total === 1 ? 50 : (i / (total - 1)) * 100;
    const cls = i < passed ? "on" : i === state.q ? "here" : "";
    return `<span class="${cls}" style="left:${left}%"></span>`;
  }).join("");
  return `
    <div class="tube-line" style="--line:${line(r).colour}" role="img" aria-label="Question ${state.q + 1} of ${total}">
      <div class="track" style="--done:${(Math.max(0, passed - 1) / Math.max(1, total - 1)) * 100}%"></div>${dots}
    </div>
    <div class="stops"><span>${esc(quiz.rounds[r].name)}</span><span>Stop ${state.q + 1} of ${total}</span></div>`;
}

function renderQuestion(round, q) {
  const key = `${state.round}:${state.q}`;
  const done = state.answers[key];
  const stage = state.stage[key] ?? 0;
  const total = round.questions.length;

  let media = "";
  if (q.type === "picture") {
    const blurred = stage === 0 && !done;
    media = `
      <div class="frame"><img class="picture" id="pic" src="${esc(q.image)}" alt="Mystery picture" style="filter:${blurred ? "blur(18px)" : "none"}"></div>
      ${done ? `<p class="credit muted">${q.creditUrl ? `<a href="${esc(q.creditUrl)}" target="_blank" rel="noopener">${esc(q.credit)}</a>` : esc(q.credit ?? "")}</p>` : ""}
      ${!done && stage === 0 ? `<button class="secondary" id="reveal">Reveal picture (worth 1 point)</button>` : ""}`;
  } else if (q.type === "music") {
    const secs = done ? CLIP_STEPS.at(-1) : CLIP_STEPS[stage];
    media = `
      <div class="player">
        <div class="clip-steps" aria-label="Clip length">${CLIP_STEPS.map((s, i) => `<span class="${i <= (done ? CLIP_STEPS.length - 1 : stage) ? "on" : ""}">${s}s</span>`).join("")}</div>
        <div class="player-row">
          <button class="secondary" id="play">▶ Play ${secs}s</button>
          ${!done && stage < CLIP_STEPS.length - 1 ? `<button class="secondary" id="more">Longer clip (−1 pt)</button>` : ""}
        </div>
      </div>`;
  }

  const isLast = state.q + 1 >= total;
  $screen.innerHTML = `
    ${stations(state.round, done)}
    <div class="card" style="--line:${line(state.round).colour}">
      <div class="q-head">
        ${q.category ? `<span class="category">${esc(q.category)}</span>` : `<span></span>`}
        ${state.joker === state.round ? (roundScore(state.round).anyWrong ? `<span class="joker-pill lost">Joker lost</span>` : `<span class="joker-pill">Joker</span>`) : ""}
      </div>
      ${done && q.cover ? `<img class="cover" src="${esc(q.cover)}" alt="">` : ""}
      <div class="question">${esc(q.question)}</div>
      ${media}
      <div class="options">
        ${q.options.map((o, i) => {
          const cls = done ? (i === q.answerIndex ? "correct" : i === done.choice ? "wrong" : "") : "";
          return `<button class="opt ${cls}" data-i="${i}" ${done ? "disabled" : ""}>${esc(o)}</button>`;
        }).join("")}
      </div>
      ${done ? `
        <div class="fact"><strong>${done.points > 0 ? `Correct, +${done.points}` : "Not quite."}</strong>
          ${q.year ? ` (${q.year})` : ""} ${esc(q.fact ?? "")}</div>
        <button class="primary" id="next">${!isLast ? "Next stop" : state.round + 1 < quiz.rounds.length ? "Change for the next line" : "End of the line: see results"}</button>` : ""}
    </div>`;

  $screen.querySelectorAll(".opt").forEach((b) => (b.onclick = () => answer(q, key, Number(b.dataset.i))));
  const on = (id, fn) => { const el = document.getElementById(id); if (el) el.onclick = fn; };
  on("reveal", () => { state.stage[key] = 1; save(); render(); });
  on("more", () => { state.stage[key] = stage + 1; save(); render(); play(q, CLIP_STEPS[stage + 1]); });
  on("play", () => play(q, done ? CLIP_STEPS.at(-1) : CLIP_STEPS[stage]));
  on("next", next);

  const pic = document.getElementById("pic");
  if (pic) pic.onerror = () => {
    if (q.imageFallback && pic.src !== q.imageFallback) pic.src = q.imageFallback;
    else pic.insertAdjacentHTML("afterend", `<p class="notice">This picture didn't load. Try refreshing the page.</p>`);
  };
  if (q.type === "music") prepareAudio(q);
}

// Deezer preview links expire after about 15 minutes, so fetch a fresh one when the song comes up.
// Deezer's API has no CORS support, so this uses its JSONP output.
const freshLinks = {};
function refreshDeezer(id) {
  return (freshLinks[id] ??= new Promise((resolve) => {
    const cb = `dz${id}_${Date.now()}`;
    const s = document.createElement("script");
    const done = (url) => { delete window[cb]; s.remove(); resolve(url); };
    window[cb] = (data) => done(data?.preview || null);
    s.onerror = () => done(null);
    setTimeout(() => done(null), 8000);
    s.src = `https://api.deezer.com/track/${encodeURIComponent(id)}?output=jsonp&callback=${cb}`;
    document.head.appendChild(s);
  }));
}

async function prepareAudio(q) {
  if (q.deezerId) {
    const url = await refreshDeezer(q.deezerId);
    if (url) q.audio = url;
  }
  if (audio.src !== q.audio && audio.paused) { audio.src = q.audio; audio.load(); }
}

function play(q, secs) {
  stopAudio();
  if (audio.src !== q.audio) audio.src = q.audio;
  audio.currentTime = 0;
  audio.play().catch(() => {
    const n = document.querySelector(".player");
    if (n && !n.querySelector(".notice")) n.insertAdjacentHTML("beforeend", `<p class="notice">Couldn't play the clip. Check your connection and try again.</p>`);
  });
  stopTimer = setTimeout(() => audio.pause(), secs * 1000);
}

function answer(q, key, choice) {
  const stage = state.stage[key] ?? 0;
  let points = 0;
  if (choice === q.answerIndex) {
    points = q.type === "music" ? MUSIC_POINTS[stage] : q.type === "picture" ? (stage ? PICTURE_POINTS.revealed : PICTURE_POINTS.blurred) : 1;
  }
  state.answers[key] = { choice, text: q.options[choice], points };
  save();
  render();
}

function next() {
  const round = quiz.rounds[state.round];
  if (state.q + 1 < round.questions.length) state.q++;
  else { state.round++; state.q = -1; }
  if (state.round >= quiz.rounds.length) recordResult();
  save();
  render();
}

/* ---------- Results ---------- */

// Time until the next quiz at midnight UK time
function untilMidnightUK() {
  const now = new Date();
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", hour: "numeric", minute: "numeric", second: "numeric", hourCycle: "h23" })
    .formatToParts(now).map((p) => [p.type, Number(p.value)]));
  const secs = 86400 - (parts.hour * 3600 + parts.minute * 60 + parts.second);
  return { h: Math.floor(secs / 3600), m: Math.floor((secs % 3600) / 60), s: secs % 60 };
}

function renderCountdown() {
  const el = document.getElementById("countdown");
  if (!el) return clearInterval(countdownTimer);
  const { h, m, s } = untilMidnightUK();
  el.textContent = `${h}h ${String(m).padStart(2, "0")}m ${String(s).padStart(2, "0")}s`;
}

function renderResults() {
  recordResult();
  const { rounds, got, max } = totals();
  const { current } = streaks();
  const grid = quiz.rounds
    .map((round, r) => round.questions.map((q, i) => {
      const p = state.answers[`${r}:${i}`]?.points ?? 0;
      return p === 0 ? "🟥" : p === maxPoints(q) ? "🟩" : "🟨";
    }).join("") + (rounds[r].joker ? (rounds[r].won ? " 🃏✅" : " 🃏❌") : ""))
    .join("\n");
  const shortDate = new Date(quiz.date + "T12:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  const link = location.origin + location.pathname;
  const share = [`The Daily Quiz · ${shortDate}`, `${got}/${max}${current > 1 ? ` · 🔥 ${current}-day streak` : ""}`, grid, link].join("\n");

  $screen.innerHTML = `
    <div class="card results">
      <p class="eyebrow">End of the line</p>
      <div class="score-big">${got}<small> / ${max}</small></div>
      <ul class="round-scores">
        ${quiz.rounds.map((round, r) => {
          const x = rounds[r];
          const jokerNote = x.joker ? `<span class="joker-pill ${x.won ? "won" : "lost"}">${x.won ? "Joker ×2" : "Joker lost"}</span>` : "";
          return `<li style="--line:${line(r).colour}"><span class="dot"></span><span class="name">${esc(round.name)} ${jokerNote}</span><strong>${x.got} / ${x.max}</strong></li>`;
        }).join("")}
      </ul>
      <div class="grid">${grid}</div>
      <div class="rank" id="rank" ${accountsEnabled() ? "" : "hidden"}></div>
      <div class="streak-box">${current > 0 ? `<b>${current}</b> day streak. Come back tomorrow to keep it going.` : ""}</div>
      <div class="next-quiz">Next quiz in <span id="countdown"></span></div>
      <button class="primary" id="share">Share result</button>
    </div>`;
  renderCountdown();
  countdownTimer = setInterval(renderCountdown, 1000);
  showRank(got, max, rounds);
  document.getElementById("share").onclick = async () => {
    const btn = document.getElementById("share");
    try { await navigator.share({ text: share }); return; } catch (e) { if (e?.name === "AbortError") return; }
    try { await navigator.clipboard.writeText(share); btn.textContent = "Copied to clipboard"; }
    catch { btn.insertAdjacentHTML("afterend", `<pre class="grid" style="user-select:all">${esc(share)}</pre>`); btn.remove(); }
  };
}

async function showRank(got, max, rounds) {
  const box = document.getElementById("rank");
  if (!box || !accountsEnabled()) return;
  if (!signedIn()) {
    box.innerHTML = `<p>See how you rank against everyone else who played today.</p>
      <button class="secondary" id="rank-signup">Create a free account</button>`;
    document.getElementById("rank-signup").onclick = () => openAccountDialog("signup");
    return;
  }
  box.innerHTML = `<p class="muted">Saving your score…</p>`;
  try {
    // With the joker, a score can exceed the base maximum by that round's points
    const ceiling = max + (state.joker != null ? rounds[state.joker].max : 0);
    const detail = quiz.rounds.map((r, i) => ({ id: r.id, score: rounds[i].got, max: rounds[i].max, joker: rounds[i].joker }));
    const rank = await submitScore(quiz.date, got, ceiling, detail);
    box.innerHTML = describeRank(rank, got);
  } catch (err) {
    box.innerHTML = `<p class="notice">Couldn't save your score: ${esc(err.message)}</p>`;
  }
}

// If the day's quiz was rebuilt, match saved answers to the options by their text.
// An answer whose option no longer exists (the question changed) is cleared so it can be answered again.
function realignAnswers() {
  for (const [key, ans] of Object.entries(state.answers)) {
    const [r, i] = key.split(":").map(Number);
    const q = quiz.rounds[r]?.questions[i];
    if (!q) { delete state.answers[key]; continue; }
    if (!ans.text) continue; // saved before answer text was recorded
    const idx = q.options.indexOf(ans.text);
    if (idx === -1) delete state.answers[key];
    else ans.choice = idx;
  }
  // Don't leave the player past a question that now needs answering
  if (state.round < quiz.rounds.length && state.q > -1) {
    const round = quiz.rounds[state.round];
    const firstOpen = round.questions.findIndex((_, i) => !state.answers[`${state.round}:${i}`]);
    if (firstOpen !== -1 && firstOpen < state.q) state.q = firstOpen;
  }
}

// Re-draw when someone signs in or out, e.g. so the results screen shows their ranking
onAccountChange(() => { if (quiz && state) render(); });

try {
  await initAccounts().catch((err) => console.error("Accounts unavailable", err));
  quiz = await loadQuiz();
  $dateLine.textContent = new Date(quiz.date + "T12:00:00").toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" }) + (quiz.theme ? ` · ${quiz.theme}` : "");
  // Testing: add ?reset to the address to restart today's quiz. Stats and streaks are kept.
  const params = new URLSearchParams(location.search);
  if (params.has("reset")) {
    try { localStorage.removeItem(`quiz:${quiz.date}`); } catch {}
    params.delete("reset");
    window.history.replaceState(null, "", location.pathname + (params.size ? `?${params}` : "") + location.hash);
  }
  state = store.get(`quiz:${quiz.date}`) ?? { round: 0, q: -1, answers: {}, stage: {}, joker: null, jokerDecided: false };
  realignAnswers();
  render();
} catch (err) {
  $screen.innerHTML = `<div class="card"><p>Today's quiz isn't ready yet. Try again in a few minutes.</p></div>`;
  console.error(err);
}
