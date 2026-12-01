import { initAccounts, accountsEnabled, signedIn, onAccountChange, openAccountDialog, submitScore, describeRank } from "./account.js";

const CLIP_STEPS = [2, 5, 10, 30]; // seconds of audio unlocked at each step
const MUSIC_POINTS = [3, 2, 1, 1];
const PICTURE_POINTS = { blurred: 2, revealed: 1 };

const $screen = document.getElementById("screen");
const $dateLine = document.getElementById("date-line");
const audio = new Audio();
let stopTimer;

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

function maxPoints(q) {
  return q.type === "music" ? MUSIC_POINTS[0] : q.type === "picture" ? PICTURE_POINTS.blurred : 1;
}

function stopAudio() { clearTimeout(stopTimer); audio.pause(); }

function render() {
  stopAudio();
  if (state.round >= quiz.rounds.length) return renderResults();
  const round = quiz.rounds[state.round];
  if (state.q === -1) return renderRoundIntro(round);
  renderQuestion(round, round.questions[state.q]);
}

function renderRoundIntro(round) {
  const blurb = {
    general: "Ten questions, a point each. Easy to start, tougher as you go.",
    picture: "Name what's in the picture. Answer while it's blurred for 2 points, or reveal it for 1.",
    music: "Hear the first 2 seconds. Need more? Each extra listen costs a point (3, 2, 1).",
  }[round.id];
  $screen.innerHTML = `
    <div class="card round-intro">
      <p class="category">Round ${state.round + 1} of ${quiz.rounds.length}</p>
      <h2>${esc(round.name)}</h2>
      <p>${blurb}</p>
      <button class="primary" id="go">Start round</button>
    </div>`;
  document.getElementById("go").onclick = () => { state.q = 0; save(); render(); };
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
      <img class="picture" id="pic" src="${esc(q.image)}" alt="Mystery picture" style="filter:${blurred ? "blur(18px)" : "none"}">
      ${done ? `<p class="credit muted">${q.creditUrl ? `<a href="${esc(q.creditUrl)}" target="_blank" rel="noopener">${esc(q.credit)}</a>` : esc(q.credit ?? "")}</p>` : ""}
      ${!done && stage === 0 ? `<button id="reveal">Reveal picture (worth 1 point)</button>` : ""}`;
  } else if (q.type === "music") {
    const secs = done ? CLIP_STEPS.at(-1) : CLIP_STEPS[stage];
    media = `
      <div class="player">
        <div class="clip-steps">${CLIP_STEPS.map((_, i) => `<span class="${i <= (done ? CLIP_STEPS.length - 1 : stage) ? "on" : ""}"></span>`).join("")}</div>
        <div class="player-row">
          <button id="play">▶ Play ${secs}s</button>
          ${!done && stage < CLIP_STEPS.length - 1 ? `<button id="more">More (+${CLIP_STEPS[stage + 1] - secs}s, −1 pt)</button>` : ""}
        </div>
      </div>`;
  }

  $screen.innerHTML = `
    <div class="progress"><span>${esc(round.name)}</span><span>${state.q + 1} / ${total}</span></div>
    <div class="bar"><div style="width:${((state.q + (done ? 1 : 0)) / total) * 100}%"></div></div>
    <div class="card">
      ${q.category ? `<div class="category">${esc(q.category)}</div>` : ""}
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
        <div class="fact"><strong>${done.points > 0 ? `Correct! +${done.points}` : "Not quite."}</strong>
          ${q.year ? ` (${q.year})` : ""} ${esc(q.fact ?? "")}</div>
        <button class="primary" id="next">${state.q + 1 < total ? "Next question" : state.round + 1 < quiz.rounds.length ? "Next round" : "See results"}</button>` : ""}
    </div>`;

  $screen.querySelectorAll(".opt").forEach((b) => (b.onclick = () => answer(q, key, Number(b.dataset.i))));
  const on = (id, fn) => { const el = document.getElementById(id); if (el) el.onclick = fn; };
  on("reveal", () => { state.stage[key] = 1; save(); render(); });
  on("more", () => { state.stage[key] = stage + 1; save(); render(); play(q, CLIP_STEPS[stage + 1]); });
  on("play", () => play(q, done ? CLIP_STEPS.at(-1) : CLIP_STEPS[stage]));

  const pic = document.getElementById("pic");
  if (pic) pic.onerror = () => {
    if (q.imageFallback && pic.src !== q.imageFallback) pic.src = q.imageFallback;
    else pic.insertAdjacentHTML("afterend", `<p class="notice">This picture didn't load. Try refreshing the page.</p>`);
  };
  if (q.type === "music") prepareAudio(q);
  on("next", next);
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
  state.answers[key] = { choice, points };
  save();
  render();
}

function next() {
  const round = quiz.rounds[state.round];
  if (state.q + 1 < round.questions.length) state.q++;
  else { state.round++; state.q = -1; }
  save();
  render();
}

function roundScore(r) {
  const round = quiz.rounds[r];
  const got = round.questions.reduce((s, _, i) => s + (state.answers[`${r}:${i}`]?.points ?? 0), 0);
  const max = round.questions.reduce((s, q) => s + maxPoints(q), 0);
  return { got, max };
}

function renderResults() {
  const scores = quiz.rounds.map((_, r) => roundScore(r));
  const got = scores.reduce((s, x) => s + x.got, 0);
  const max = scores.reduce((s, x) => s + x.max, 0);
  const emoji = { 0: "⬛", 1: "🟨", 2: "🟩", 3: "🟩" };
  const grid = quiz.rounds
    .map((round, r) => round.questions.map((q, i) => {
      const p = state.answers[`${r}:${i}`]?.points ?? 0;
      return p === 0 ? "🟥" : p === maxPoints(q) ? "🟩" : emoji[1];
    }).join(""))
    .join("\n");
  const share = `The Daily Quiz ${quiz.date}\n${got}/${max}\n${grid}`;

  $screen.innerHTML = `
    <div class="card">
      <p class="category">Final score</p>
      <div class="score-big">${got} / ${max}</div>
      <ul class="round-scores">
        ${quiz.rounds.map((round, r) => `<li><span>${esc(round.name)}</span><strong>${scores[r].got} / ${scores[r].max}</strong></li>`).join("")}
      </ul>
      <div class="grid">${grid}</div>
      <div class="rank" id="rank" ${accountsEnabled() ? "" : "hidden"}></div>
      <button class="primary" id="share">Share result</button>
      <p class="muted" style="text-align:center">New quiz every day at midnight (UK time).</p>
    </div>`;
  showRank(got, max, scores);
  document.getElementById("share").onclick = async () => {
    const btn = document.getElementById("share");
    try { await navigator.share({ text: share }); return; } catch (e) { if (e?.name === "AbortError") return; }
    try { await navigator.clipboard.writeText(share); btn.textContent = "Copied to clipboard"; }
    catch { btn.insertAdjacentHTML("afterend", `<pre class="grid" style="user-select:all">${esc(share)}</pre>`); btn.remove(); }
  };
}

async function showRank(got, max, scores) {
  const box = document.getElementById("rank");
  if (!box || !accountsEnabled()) return;
  if (!signedIn()) {
    box.innerHTML = `<p>See how you rank against everyone else who played today.</p>
      <button id="rank-signup">Create a free account</button>`;
    document.getElementById("rank-signup").onclick = () => openAccountDialog("signup");
    return;
  }
  box.innerHTML = `<p class="muted">Saving your score…</p>`;
  try {
    const rounds = quiz.rounds.map((r, i) => ({ id: r.id, score: scores[i].got, max: scores[i].max }));
    const rank = await submitScore(quiz.date, got, max, rounds);
    box.innerHTML = describeRank(rank, got);
  } catch (err) {
    box.innerHTML = `<p class="notice">Couldn't save your score: ${esc(err.message)}</p>`;
  }
}

// Re-draw when someone signs in or out, e.g. so the results screen shows their ranking
onAccountChange(() => { if (quiz && state) render(); });

try {
  await initAccounts().catch((err) => console.error("Accounts unavailable", err));
  quiz = await loadQuiz();
  $dateLine.textContent = new Date(quiz.date + "T12:00:00").toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" }) + (quiz.theme ? ` · ${quiz.theme}` : "");
  state = store.get(`quiz:${quiz.date}`) ?? { round: 0, q: -1, answers: {}, stage: {} };
  render();
} catch (err) {
  $screen.innerHTML = `<div class="card"><p>Sorry, today's quiz isn't ready yet. Please try again shortly.</p></div>`;
  console.error(err);
}
