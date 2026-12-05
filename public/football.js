import { isCorrect } from "./match.js";

// Career Line: one footballer a day, guessed from their club career.
// - The career is a Tube line and each club is a stop. Only the first stops are shown at the start.
// - Six guesses. Each wrong guess (or skip) opens more of the line; once the whole line is open,
//   the position and nationality appear, then the year of birth and initials.
// - Fewer guesses is better. Results, streaks and stats are saved on this device.
const MAX_GUESSES = 6;
const CLUB_STAGES = 4;             // the whole career is showing by the 4th guess
const EPOCH = Date.UTC(2026, 11, 5); // day 1 is the first player in players.txt
const STATS_KEY = "career:stats";

const $screen = document.getElementById("screen");
const $dateLine = document.getElementById("date-line");
let countdownTimer;

const londonToday = () => new Date().toLocaleDateString("en-CA", { timeZone: "Europe/London" });
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const store = {
  get(key) { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } },
  set(key, val) { try { localStorage.setItem(key, JSON.stringify(val)); } catch {} },
};

/* ---------- The player list ---------- */

function parseClub(text) {
  const m = text.match(/^(\d{4}(?:\s*[–-]\s*\d{4})?)\s+(.+?)\s*(\(loan\))?$/i);
  if (!m) throw new Error(`Can't read the club "${text}"`);
  return { years: m[1].replace(/\s*[–-]\s*/, "–"), name: m[2], loan: Boolean(m[3]) };
}

function parsePlayers(text) {
  return text.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#")).map((line) => {
    const [name, alts, nation, position, born, clubs] = line.split("|").map((s) => s.trim());
    return {
      name, nation, position, born,
      alts: (alts ?? "").split(",").map((s) => s.trim()).filter(Boolean),
      clubs: (clubs ?? "").split(";").map((s) => s.trim()).filter(Boolean).map(parseClub),
    };
  });
}

const dayNumber = (iso) => {
  const [y, m, d] = iso.split("-").map(Number);
  return Math.round((Date.UTC(y, m - 1, d) - EPOCH) / 86400000) + 1;
};

/* ---------- State ---------- */

let date, day, player, state;
const stateKey = () => `career:${date}`;
const save = () => store.set(stateKey(), state);
const wrongCount = () => state.guesses.length - (state.won ? 1 : 0);
const finished = () => state.won || state.guesses.length >= MAX_GUESSES;

// How much is showing: stage 1 at the start, one more per wrong guess, everything once finished
const stage = () => (finished() ? MAX_GUESSES + 1 : Math.min(wrongCount() + 1, MAX_GUESSES));
const clubsShown = () => {
  const n = player.clubs.length;
  return Math.min(n, Math.max(1, Math.ceil((n * stage()) / CLUB_STAGES)));
};
const initials = (name) => name.split(/\s+/).map((w) => w[0].toUpperCase() + ".").join(" ");

/* ---------- Stats ---------- */

function stats() {
  return store.get(STATS_KEY) ?? { played: 0, won: 0, streak: 0, best: 0, last: null, dist: [0, 0, 0, 0, 0, 0, 0] };
}

function recordResult() {
  if (state.counted) return;
  const s = stats();
  const [y, m, d] = date.split("-").map(Number);
  const yesterday = new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
  s.played += 1;
  if (state.won) {
    s.won += 1;
    s.streak = s.last === yesterday ? s.streak + 1 : 1;
    s.best = Math.max(s.best, s.streak);
    s.last = date;
    s.dist[state.guesses.length - 1] += 1;
  } else {
    s.streak = 0;
    s.dist[MAX_GUESSES] += 1;
  }
  store.set(STATS_KEY, s);
  state.counted = true;
  save();
}

/* ---------- Screens ---------- */

function careerHtml() {
  const shown = clubsShown();
  const stops = player.clubs.map((c, i) => i < shown
    ? `<li class="stop${c.loan ? " loan" : ""}"><span class="years">${esc(c.years)}</span><span class="club">${esc(c.name)}${c.loan ? ` <span class="loan-tag">Loan</span>` : ""}</span></li>`
    : `<li class="stop hidden"><span class="years">····</span><span class="club">Next stop hidden</span></li>`);
  return `<ol class="career" aria-label="Club career">${stops.join("")}</ol>`;
}

function cluesHtml() {
  const s = stage();
  const clue = (label, value, opensAt) => s >= opensAt
    ? `<div class="clue"><span>${label}</span><b>${esc(value)}</b></div>`
    : `<div class="clue locked"><span>${label}</span><b>After guess ${opensAt - 1}</b></div>`;
  return `<div class="clues">
    ${clue("Position", player.position, CLUB_STAGES + 1)}
    ${clue("Nationality", player.nation, CLUB_STAGES + 1)}
    ${clue("Born", player.born, CLUB_STAGES + 2)}
    ${clue("Initials", initials(player.name), CLUB_STAGES + 2)}
  </div>`;
}

function pipsHtml() {
  return `<div class="pips" aria-label="${state.guesses.length} of ${MAX_GUESSES} guesses used">${Array.from({ length: MAX_GUESSES }, (_, i) => {
    const g = state.guesses[i];
    const cls = g === undefined ? "" : (state.won && i === state.guesses.length - 1) ? "right" : "wrong";
    return `<span class="${cls}"></span>`;
  }).join("")}</div>`;
}

function guessesHtml() {
  const wrong = state.guesses.slice(0, wrongCount());
  if (!wrong.length) return "";
  return `<ul class="guess-list">${wrong.map((g) => `<li>${g === null ? "<i>Skipped</i>" : esc(g)}</li>`).join("")}</ul>`;
}

function render() {
  clearInterval(countdownTimer);
  if (finished()) return renderResult();
  const left = MAX_GUESSES - state.guesses.length;
  $screen.innerHTML = `
    <div class="card career-card">
      <div class="q-head"><span class="category">Day ${day}</span>${pipsHtml()}</div>
      <p class="question">Whose career is this?</p>
      ${careerHtml()}
      ${cluesHtml()}
      <form class="type-form" id="guess-form" autocomplete="off">
        <input id="guess" type="text" placeholder="Type a footballer" aria-label="Your guess" autocapitalize="words" spellcheck="false" enterkeyhint="go">
        <button class="primary" type="submit">Guess</button>
      </form>
      <button class="link show-options" id="skip" type="button">${left > 1 ? "Skip and show more" : "Give up"}</button>
      ${guessesHtml()}
      <p class="muted small rules-note">${left} ${left === 1 ? "guess" : "guesses"} left. Each wrong guess opens more of the line.</p>
    </div>`;
  const $input = document.getElementById("guess");
  if (matchMedia("(hover: hover)").matches) $input.focus();
  document.getElementById("guess-form").onsubmit = (e) => {
    e.preventDefault();
    const typed = $input.value.trim();
    if (!typed) return;
    if (state.guesses.some((g) => g && g.toLowerCase() === typed.toLowerCase())) {
      $input.classList.remove("shake"); void $input.offsetWidth; $input.classList.add("shake");
      return;
    }
    state.guesses.push(typed);
    state.won = isCorrect(typed, player.name, [], player.alts);
    save();
    if (!state.won) {
      $input.classList.add("shake");
      setTimeout(render, 350);
    } else render();
  };
  document.getElementById("skip").onclick = () => { state.guesses.push(null); save(); render(); };
}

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

function statsHtml() {
  const s = stats();
  const most = Math.max(1, ...s.dist);
  const rows = s.dist.map((n, i) => {
    const label = i < MAX_GUESSES ? `${i + 1}` : "✗";
    const mine = finished() && (state.won ? i === state.guesses.length - 1 : i === MAX_GUESSES);
    return `<div class="bar-row"><span>${label}</span><div class="bar-track"><div class="bar-fill${mine ? " mine" : ""}" style="width:${(n / most) * 100}%"></div></div><b>${n}</b></div>`;
  }).join("");
  return `
    <div class="stat-grid">
      <div><b>${s.played}</b><span>Played</span></div>
      <div><b>${s.played ? Math.round((s.won / s.played) * 100) : 0}%</b><span>Won</span></div>
      <div><b>${s.streak}</b><span>Streak</span></div>
      <div><b>${s.best}</b><span>Best streak</span></div>
    </div>
    <h3 class="zones-title">Guesses needed</h3>
    <div class="bars">${rows}</div>`;
}

function renderResult() {
  recordResult();
  const used = state.guesses.length;
  const grid = Array.from({ length: MAX_GUESSES }, (_, i) =>
    i >= used ? "⬜" : (state.won && i === used - 1) ? "⚽" : "🟥").join("");
  const scoreLine = state.won ? `${used}/${MAX_GUESSES}` : `X/${MAX_GUESSES}`;
  const share = `Career Line · Day ${day} · ${scoreLine}\n${grid}\n${location.origin}${location.pathname}`;
  const heading = state.won
    ? (used === 1 ? "First time. Superb." : used <= 3 ? "Back of the net!" : "Got there in the end!")
    : "Not this time";
  $screen.innerHTML = `
    <div class="card career-card">
      <p class="eyebrow">Day ${day} · ${scoreLine}</p>
      <h2 class="result-head">${heading}</h2>
      <p class="answer-name">${esc(player.name)}</p>
      <p class="grid">${grid}</p>
      ${careerHtml()}
      ${cluesHtml()}
      ${guessesHtml()}
      <div class="next-quiz">Next footballer in <span id="countdown"></span></div>
      <button class="primary" id="share">Share result</button>
      <a class="secondary back-link" href="./">Play today's Daily Quiz</a>
    </div>
    <div class="card stats career-stats">${statsHtml()}</div>`;
  renderCountdown();
  countdownTimer = setInterval(renderCountdown, 1000);
  document.getElementById("share").onclick = async () => {
    const btn = document.getElementById("share");
    try { await navigator.share({ text: share }); return; } catch (e) { if (e?.name === "AbortError") return; }
    try { await navigator.clipboard.writeText(share); btn.textContent = "Copied to clipboard"; }
    catch { btn.insertAdjacentHTML("afterend", `<pre class="grid" style="user-select:all">${esc(share)}</pre>`); btn.remove(); }
  };
}

/* ---------- Start ---------- */

async function start() {
  const params = new URLSearchParams(location.search);
  date = /^\d{4}-\d{2}-\d{2}$/.test(params.get("date") ?? "") ? params.get("date") : londonToday();
  const res = await fetch("football/players.txt", { cache: "no-cache" });
  if (!res.ok) throw new Error("Couldn't load the player list");
  const players = parsePlayers(await res.text());
  day = dayNumber(date);
  player = players[(((day - 1) % players.length) + players.length) % players.length];
  if (params.has("reset")) localStorage.removeItem(stateKey());
  state = store.get(stateKey());
  if (!state || state.player !== player.name) state = { player: player.name, guesses: [], won: false, counted: false };
  $dateLine.textContent = new Date(`${date}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  render();
}

start().catch((err) => {
  console.error(err);
  $screen.innerHTML = `<div class="card"><p class="notice">Sorry, today's footballer didn't load. Please try again later.</p></div>`;
});
