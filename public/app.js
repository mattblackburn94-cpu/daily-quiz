import { initAccounts, accountsEnabled, signedIn, onAccountChange, openAccountDialog, submitScore, describeRank } from "./account.js";

// Scoring: every question has a 15-second clock. A correct answer is worth 100 points instantly,
// falling steadily to 10 points at 15 seconds. Wrong answers and running out of time score 0.
const TIME_LIMIT = 15;
const MAX_POINTS = 100;
const MIN_POINTS = 10;
// Joker: played on one question, chosen before seeing it. Correct doubles the points; wrong or out of time loses 100.
const JOKER_PENALTY = 100;
const STATE_VERSION = 2;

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
let countdownTimer, clockTimer;

const londonToday = () => new Date().toLocaleDateString("en-CA", { timeZone: "Europe/London" });
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const store = {
  get(key) { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } },
  set(key, val) { try { localStorage.setItem(key, JSON.stringify(val)); } catch {} },
};

let quiz, state;

async function loadQuiz() {
  const wanted = new URLSearchParams(location.search).get("date") ?? londonToday();
  let res = await fetch(`quizzes/${wanted}.json`, { cache: "no-cache" });
  if (!res.ok) {
    // Today's not generated yet (or a bad date): fall back to the latest available quiz
    const index = await fetch("quizzes/index.json", { cache: "no-cache" }).then((r) => (r.ok ? r.json() : null));
    if (!index?.latest) throw new Error("No quizzes available yet");
    res = await fetch(`quizzes/${index.latest}.json`, { cache: "no-cache" });
  }
  return res.json();
}

const freshState = () => ({ v: STATE_VERSION, round: 0, q: -1, answers: {}, started: {}, joker: null });
function save() { store.set(`quiz:${quiz.date}`, state); }
const line = (r) => LINES[quiz.rounds[r].id] ?? LINES.general;
const keyOf = (r, i) => `${r}:${i}`;
const questionCount = () => quiz.rounds.reduce((n, r) => n + r.questions.length, 0);

function stopAudio() { audio.pause(); }
function stopClock() { clearInterval(clockTimer); clockTimer = null; }

/* ---------- Scoring and history ---------- */

function pointsFor(elapsedSecs) {
  const t = Math.min(Math.max(elapsedSecs, 0), TIME_LIMIT);
  return Math.round(MAX_POINTS - ((MAX_POINTS - MIN_POINTS) * t) / TIME_LIMIT);
}

function roundScore(r) {
  const round = quiz.rounds[r];
  const got = round.questions.reduce((s, _, i) => s + (state.answers[keyOf(r, i)]?.points ?? 0), 0);
  return { got, max: round.questions.length * MAX_POINTS };
}

function totals() {
  const rounds = quiz.rounds.map((_, r) => roundScore(r));
  const got = Math.max(0, rounds.reduce((s, x) => s + x.got, 0));
  const max = rounds.reduce((s, x) => s + x.max, 0);
  return { rounds, got, max };
}

function jokerResult() {
  if (!state.joker) return null;
  const a = state.answers[state.joker];
  if (!a) return null;
  return { won: a.points > 0, points: a.points };
}

const history = () => store.get("history") ?? {};

function recordResult() {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(quiz.date)) return; // the sample quiz doesn't count
  const h = history();
  if (h[quiz.date]) return; // first finished attempt counts
  const { got, max } = totals();
  const j = jokerResult();
  h[quiz.date] = { score: got, max, joker: state.joker, jokerWon: j ? j.won : null };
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

/* ---------- Header toolbar and stats ---------- */

function renderToolbar() {
  const { current } = streaks();
  $toolbar.innerHTML = `
    <span class="streak" title="Days in a row">${current > 0 ? `<b>${current}</b> day streak` : "Start a streak today"}</span>
    <button class="chip" id="open-stats">Your stats</button>`;
  document.getElementById("open-stats").onclick = openStats;
}

function openStats() {
  const games = Object.values(history());
  const { current, best } = streaks();
  const pcts = games.map((g) => Math.round((g.score / g.max) * 100));
  const avg = pcts.length ? Math.round(pcts.reduce((a, b) => a + b, 0) / pcts.length) : 0;
  const top = pcts.length ? Math.max(...pcts) : 0;
  const jokers = games.filter((g) => g.joker != null);
  const jokerWins = jokers.filter((g) => g.jokerWon).length;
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
  stopClock();
  clearInterval(countdownTimer);
  renderToolbar();
  if (state.round >= quiz.rounds.length) return renderResults();
  const round = quiz.rounds[state.round];
  if (state.q === -1) return renderRoundIntro(round);
  renderQuestion(round, round.questions[state.q]);
}

function lineBadge(r) {
  const l = line(r);
  return `<span class="line-badge" style="--line:${l.colour}">${esc(l.name)}</span>`;
}

// The joker box offered before the next question, while the joker is unused
function jokerBox() {
  if (state.joker) return "";
  return `
    <label class="joker-toggle" for="joker">
      <input type="checkbox" id="joker">
      <span><strong>Play my joker on the next question</strong>
      Get it right for double points. Get it wrong, or run out of time, and lose ${JOKER_PENALTY} points. One joker per quiz.</span>
    </label>`;
}
const takeJoker = (r, i) => { if (document.getElementById("joker")?.checked) state.joker = keyOf(r, i); };

function renderRoundIntro(round) {
  const r = state.round;
  const blurb = {
    general: "Ten questions, easy to start and tougher as you go.",
    picture: "Five pictures. The clock starts once each picture appears.",
    music: "Five songs. Tap play to start the song, and the clock.",
  }[round.id];
  $screen.innerHTML = `
    <div class="card round-intro" style="--line:${line(r).colour}">
      <p class="eyebrow">Round ${r + 1} of ${quiz.rounds.length}</p>
      ${lineBadge(r)}
      <h2>${esc(round.name)}</h2>
      <p>${blurb}</p>
      <p class="rules"><strong>${TIME_LIMIT} seconds a question.</strong> Answer instantly for ${MAX_POINTS} points. The points fall as the clock runs down, to ${MIN_POINTS} at the buzzer.</p>
      ${jokerBox()}
      <button class="primary" id="go">Start round</button>
    </div>`;
  document.getElementById("go").onclick = () => {
    takeJoker(r, 0);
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
    <div class="stops"><span>${esc(quiz.rounds[r].name)}</span><span>Score ${quiz.rounds.reduce((s, _, i) => s + roundScore(i).got, 0)}</span><span>Stop ${state.q + 1} of ${total}</span></div>`;
}

function renderQuestion(round, q) {
  const r = state.round;
  const key = keyOf(r, state.q);
  const done = state.answers[key];
  const isJoker = state.joker === key;
  const started = state.started[key];
  const total = round.questions.length;
  const lastInRound = state.q + 1 >= total;
  const lastOverall = lastInRound && r + 1 >= quiz.rounds.length;

  let media = "";
  if (q.type === "picture") {
    media = `
      <div class="frame"><img class="picture" id="pic" src="${esc(q.image)}" alt="Mystery picture"></div>
      ${done ? `<p class="credit muted">${q.creditUrl ? `<a href="${esc(q.creditUrl)}" target="_blank" rel="noopener">${esc(q.credit)}</a>` : esc(q.credit ?? "")}</p>` : ""}`;
  } else if (q.type === "music") {
    media = `
      <div class="player">
        <button class="secondary play-btn" id="play">${done ? "▶ Play again" : started ? "▶ Play the song" : "▶ Play the song and start the clock"}</button>
      </div>`;
  }

  // The clock is waiting until a song is played or a picture has loaded
  const waiting = !done && !started;
  let verdict = "";
  if (done) {
    const timedOut = done.choice === -1;
    verdict = done.points > 0
      ? `Correct, +${done.points}${isJoker ? " (joker doubled)" : ""} in ${done.secs.toFixed(1)}s.`
      : isJoker
        ? `${timedOut ? "Out of time" : "Not quite"}. Joker lost: −${JOKER_PENALTY}.`
        : timedOut ? "Out of time." : "Not quite.";
  }

  $screen.innerHTML = `
    ${stations(r, done)}
    <div class="card" style="--line:${line(r).colour}">
      <div class="q-head">
        ${q.category ? `<span class="category">${esc(q.category)}</span>` : `<span></span>`}
        ${isJoker ? `<span class="joker-pill${done && done.points <= 0 ? " lost" : ""}">Joker</span>` : ""}
      </div>
      ${done ? "" : `
        <div class="clock ${waiting ? "waiting" : ""}" role="timer" aria-live="off">
          <div class="clock-track"><div class="clock-fill" id="clock-fill"></div></div>
          <div class="clock-text"><span id="clock-secs">${TIME_LIMIT}s</span><span id="clock-points">${MAX_POINTS * (isJoker ? 2 : 1)} pts</span></div>
        </div>`}
      ${done && q.cover ? `<img class="cover" src="${esc(q.cover)}" alt="">` : ""}
      <div class="question">${esc(q.question)}</div>
      ${media}
      <div class="options">
        ${q.options.map((o, i) => {
          const cls = done ? (i === q.answerIndex ? "correct" : i === done.choice ? "wrong" : "") : "";
          return `<button class="opt ${cls}" data-i="${i}" ${done || waiting ? "disabled" : ""}>${esc(o)}</button>`;
        }).join("")}
      </div>
      ${done ? `
        <div class="fact"><strong>${verdict}</strong>
          ${q.year ? ` (${q.year})` : ""} ${esc(q.fact ?? "")}</div>
        ${!lastInRound ? jokerBox() : ""}
        <button class="primary" id="next">${!lastInRound ? "Next stop" : !lastOverall ? "Change for the next line" : "End of the line: see results"}</button>` : ""}
    </div>`;

  $screen.querySelectorAll(".opt").forEach((b) => (b.onclick = () => answer(q, key, Number(b.dataset.i))));
  const on = (id, fn) => { const el = document.getElementById(id); if (el) el.onclick = fn; };
  on("next", () => {
    if (!lastInRound) takeJoker(r, state.q + 1);
    next();
  });

  if (q.type === "music") {
    if (audio.src !== q.audio) { audio.src = q.audio; audio.load(); }
    on("play", () => {
      audio.currentTime = 0;
      const p = audio.play();
      if (!done && !state.started[key]) beginClock(q, key);
      p?.catch(() => {
        // The song didn't play, so don't charge time for it: stop the clock and let them try again
        if (!state.answers[key]) { delete state.started[key]; save(); }
        render();
        document.querySelector(".player")?.insertAdjacentHTML("beforeend", `<p class="notice">Couldn't play the song. Check your connection and tap play again.</p>`);
      });
    });
  }

  const pic = document.getElementById("pic");
  if (pic) {
    const ready = () => { if (!state.answers[key] && !state.started[key]) beginClock(q, key); };
    pic.addEventListener("load", ready);
    pic.addEventListener("error", () => {
      if (q.imageFallback && pic.src !== q.imageFallback) pic.src = q.imageFallback;
      else { pic.insertAdjacentHTML("afterend", `<p class="notice">This picture didn't load. Try refreshing the page.</p>`); ready(); }
    });
    if (pic.complete && pic.naturalWidth) ready();
  }

  if (!done && q.type === "text" && !started) beginClock(q, key);
  else if (!done && started) runClock(q, key); // carries on after a refresh, without restarting
}

function beginClock(q, key) {
  state.started[key] = Date.now();
  save();
  $screen.querySelector(".clock")?.classList.remove("waiting");
  $screen.querySelectorAll(".opt").forEach((b) => (b.disabled = false));
  const btn = document.getElementById("play");
  if (btn) btn.textContent = "▶ Play the song";
  runClock(q, key);
}

function runClock(q, key) {
  stopClock();
  const fill = document.getElementById("clock-fill");
  const secsEl = document.getElementById("clock-secs");
  const ptsEl = document.getElementById("clock-points");
  const clock = $screen.querySelector(".clock");
  const multiplier = state.joker === key ? 2 : 1;
  const tick = () => {
    const elapsed = (Date.now() - state.started[key]) / 1000;
    const left = Math.max(0, TIME_LIMIT - elapsed);
    if (fill) fill.style.width = `${(left / TIME_LIMIT) * 100}%`;
    if (secsEl) secsEl.textContent = `${Math.ceil(left)}s`;
    if (ptsEl) ptsEl.textContent = `${pointsFor(elapsed) * multiplier} pts`;
    clock?.classList.toggle("urgent", left <= 5);
    if (left <= 0) { stopClock(); answer(q, key, -1); }
  };
  tick();
  clockTimer = setInterval(tick, 100);
}

function answer(q, key, choice) {
  if (state.answers[key]) return;
  stopClock();
  const secs = Math.min(TIME_LIMIT, (Date.now() - (state.started[key] ?? Date.now())) / 1000);
  const correct = choice === q.answerIndex;
  let points = correct ? pointsFor(secs) : 0;
  if (state.joker === key) points = correct ? points * 2 : -JOKER_PENALTY;
  state.answers[key] = { choice, text: q.options[choice] ?? null, points, secs };
  save();
  const keepPlaying = q.type === "music" && !audio.paused;
  render();
  if (keepPlaying) audio.play().catch(() => {});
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
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", hour: "numeric", minute: "numeric", second: "numeric", hourCycle: "h23" })
    .formatToParts(new Date()).map((p) => [p.type, Number(p.value)]));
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
  const j = jokerResult();
  const answered = Object.values(state.answers).filter((a) => a.points > 0);
  const avgSecs = answered.length ? answered.reduce((s, a) => s + a.secs, 0) / answered.length : 0;
  // Green: quick and right (70+ points). Yellow: right but slower. Red: wrong or out of time.
  const grid = quiz.rounds
    .map((round, r) => round.questions.map((_, i) => {
      const a = state.answers[keyOf(r, i)];
      const base = a ? (state.joker === keyOf(r, i) ? a.points / 2 : a.points) : 0;
      return !a || a.points <= 0 ? "🟥" : base >= 70 ? "🟩" : "🟨";
    }).join(""))
    .join("\n");
  const jokerLine = j ? `🃏 Joker ${j.won ? `+${j.points}` : `−${JOKER_PENALTY}`}` : "";
  const shortDate = new Date(quiz.date + "T12:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  const link = location.origin + location.pathname;
  const share = [`The Daily Quiz · ${shortDate}`, `${got} points${current > 1 ? ` · 🔥 ${current}-day streak` : ""}`, grid, jokerLine, link].filter(Boolean).join("\n");

  $screen.innerHTML = `
    <div class="card results">
      <p class="eyebrow">End of the line</p>
      <div class="score-big">${got}<small> / ${max}</small></div>
      <p class="muted small">${answered.length} of ${questionCount()} right${answered.length ? `, average ${avgSecs.toFixed(1)}s per correct answer` : ""}.</p>
      <ul class="round-scores">
        ${quiz.rounds.map((round, r) => `<li style="--line:${line(r).colour}"><span class="dot"></span><span class="name">${esc(round.name)}</span><strong>${rounds[r].got} / ${rounds[r].max}</strong></li>`).join("")}
        ${j ? `<li><span class="joker-pill${j.won ? "" : " lost"}">Joker</span><span class="name">${j.won ? "Doubled" : "Lost"}</span><strong>${j.won ? `+${j.points}` : `−${JOKER_PENALTY}`}</strong></li>` : ""}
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
    const ceiling = max + MAX_POINTS; // the joker can add up to one extra question's worth
    const detail = quiz.rounds.map((r, i) => ({ id: r.id, score: rounds[i].got, max: rounds[i].max }));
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
    if (ans.choice === -1) continue; // timed out
    const idx = q.options.indexOf(ans.text);
    if (idx === -1) { delete state.answers[key]; delete state.started[key]; }
    else ans.choice = idx;
  }
  // Don't leave the player past a question that now needs answering
  if (state.round < quiz.rounds.length && state.q > -1) {
    const round = quiz.rounds[state.round];
    const firstOpen = round.questions.findIndex((_, i) => !state.answers[keyOf(state.round, i)]);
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
  state = store.get(`quiz:${quiz.date}`);
  // Progress saved by the older, untimed version of the game can't carry over
  if (state?.v !== STATE_VERSION) state = freshState();
  realignAnswers();
  render();
} catch (err) {
  $screen.innerHTML = `<div class="card"><p>Today's quiz isn't ready yet. Try again in a few minutes.</p></div>`;
  console.error(err);
}
