// Builds today's quiz from the question bank in /bank (no API key needed).
// Usage: node generator/from-bank.mjs [YYYY-MM-DD] [--force]
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { enrichPictures, enrichMusic, shuffleOptions } from "./media.mjs";
import { writeQuiz, readJson, today, ROOT, QUIZ_DIR } from "./store.mjs";

const BANK = path.join(ROOT, "bank");
const USED_FILE = path.join(ROOT, "generator", "bank-used.json");
const PLAN = { easy: 3, medium: 4, hard: 3, picture: 5, music: 5 };
const SPARES = 6; // extra candidates in case a picture or song can't be found

async function readLines(file) {
  const text = await fs.readFile(path.join(BANK, file), "utf8");
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"))
    .map((l) => l.split("|").map((s) => s.trim()));
}

// Deterministic random numbers per date, so re-running a day gives the same quiz
function seeded(seedText) {
  let h = 1779033703;
  for (const c of seedText) h = Math.imul(h ^ c.charCodeAt(0), 3432918353);
  return () => {
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return ((h ^= h >>> 16) >>> 0) / 4294967296;
  };
}

function shuffle(arr, rand) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Unused items first; if a pool runs low, start reusing its oldest items
function fresh(pool, used, needed, label) {
  const unused = pool.filter((x) => !used.has(x.key));
  if (unused.length >= needed) return unused;
  console.warn(`Bank running out for ${label}: recycling old questions. Add more to /bank.`);
  pool.forEach((x) => used.delete(x.key));
  return pool;
}

export async function loadBank() {
  const gk = {};
  for (const level of ["easy", "medium", "hard"]) {
    gk[level] = (await readLines(`general-${level}.txt`)).map(([category, question, answer, d1, d2, d3, fact]) => ({
      key: `gk:${question}`, category, question, answer, distractors: [d1, d2, d3], fact: fact ?? "",
    }));
  }
  const pictures = (await readLines("pictures.txt")).map(([group, title, answer]) => ({
    key: `pic:${title}`, group, wikipediaTitle: title, answer: answer || title,
  }));
  const music = (await readLines("music.txt")).map(([artist, title, year]) => ({
    key: `music:${artist}|${title}`, artist, title, year: Number(year),
  }));
  return { gk, pictures, music };
}

const PICTURE_PROMPTS = {
  landmark: "Name this landmark",
  castle: "Name this castle",
  cathedral: "Name this cathedral or abbey",
  stadium: "Name this stadium",
  dish: "Name this dish",
  animal: "Name this animal",
  object: "Name this British icon",
  natural: "Name this natural landmark",
};

export async function buildFromBank(date, bank, used) {
  const rand = seeded(date);

  const general = [];
  for (const level of ["easy", "medium", "hard"]) {
    const pool = shuffle(fresh(bank.gk[level], used, PLAN[level], `${level} questions`), rand);
    // Prefer a spread of categories within the day
    const picked = [];
    for (const q of pool) {
      if (picked.length === PLAN[level]) break;
      if (!general.concat(picked).some((p) => p.category === q.category)) picked.push(q);
    }
    for (const q of pool) if (picked.length < PLAN[level] && !picked.includes(q)) picked.push(q);
    general.push(...picked);
  }

  // Pictures: one per group where possible, wrong answers from the same group
  const picPool = shuffle(fresh(bank.pictures, used, PLAN.picture + SPARES, "pictures"), rand);
  const picCandidates = [];
  for (const p of picPool) {
    if (picCandidates.length === PLAN.picture + SPARES) break;
    const groupsToday = picCandidates.map((c) => c.group);
    if (picCandidates.length < 8 && groupsToday.includes(p.group)) continue;
    picCandidates.push(p);
  }
  const pictureItems = picCandidates.map((p) => ({
    ...p,
    seed: date,
    prompt: PICTURE_PROMPTS[p.group] ?? (p.group.startsWith("person") ? "Who is this?" : "What is this?"),
    distractors: shuffle(bank.pictures.filter((o) => o.group === p.group && o.answer !== p.answer), rand)
      .slice(0, 3)
      .map((o) => o.answer),
    fact: "",
  }));

  // Music: wrong answers from other artists of a similar era
  const musicPool = shuffle(fresh(bank.music, used, PLAN.music + SPARES, "songs"), rand).slice(0, PLAN.music + SPARES);
  const musicItems = musicPool.map((s) => {
    let window = 5;
    let others = [];
    while (others.length < 3 && window < 60) {
      others = bank.music.filter((o) => o.artist !== s.artist && Math.abs(o.year - s.year) <= window);
      window += 5;
    }
    return { ...s, seed: date, distractors: shuffle(others, rand).slice(0, 3), fact: "" };
  });

  const failed = [];
  const [pictures, music] = await Promise.all([
    enrichPictures(pictureItems, PLAN.picture, (item) => failed.push(item.key)),
    enrichMusic(musicItems, PLAN.music, (item) => failed.push(item.key)),
  ]);

  const quiz = {
    date,
    theme: "",
    rounds: [
      {
        id: "general",
        name: "General Knowledge",
        questions: general.map((q) => ({ type: "text", key: q.key, question: q.question, category: q.category, fact: q.fact, ...shuffleOptions(q.answer, q.distractors, `${date}|${q.key}`) })),
      },
      { id: "picture", name: "Picture Round", questions: pictures },
      { id: "music", name: "Guess the Song", questions: music },
    ],
  };
  return { quiz, failed };
}

async function main() {
  const args = process.argv.slice(2);
  const date = args.find((a) => /^\d{4}-\d{2}-\d{2}$/.test(a)) ?? today();
  const force = args.includes("--force");
  if (!force && (await readJson(path.join(QUIZ_DIR, `${date}.json`), null))) {
    console.log(`Quiz for ${date} already exists (use --force to regenerate)`);
    return;
  }

  const bank = await loadBank();
  const usedLog = await readJson(USED_FILE, { used: {}, broken: [] });
  // Items used on other days count as used; a forced re-run of the same day can reuse its own
  const used = new Set(Object.entries(usedLog.used).filter(([, d]) => d !== date).map(([k]) => k));
  usedLog.broken.forEach((k) => used.add(k));

  const { quiz, failed } = await buildFromBank(date, bank, used);

  for (const round of quiz.rounds) {
    for (const q of round.questions) {
      usedLog.used[q.key] = date;
      delete q.key;
    }
  }
  usedLog.broken = [...new Set([...usedLog.broken, ...failed])];
  await fs.writeFile(USED_FILE, JSON.stringify(usedLog, null, 2));
  await writeQuiz(quiz);

  if (quiz.rounds.some((r) => r.questions.length === 0)) {
    throw new Error("A round came out empty, so the quiz was saved but needs checking");
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
