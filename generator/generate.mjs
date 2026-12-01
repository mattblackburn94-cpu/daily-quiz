// Generates today's quiz: 10 general knowledge, 5 picture, 5 music intro questions.
// Usage: node generator/generate.mjs [YYYY-MM-DD] [--force]
// Needs ANTHROPIC_API_KEY (or an `ant auth login` profile).
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { enrichPictures, enrichMusic, shuffleOptions } from "./media.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const QUIZ_DIR = path.join(ROOT, "public", "quizzes");
const HISTORY_FILE = path.join(ROOT, "generator", "history.json");

const GK_COUNT = 10;
const PICTURE_COUNT = 5;
const MUSIC_COUNT = 5;
const HISTORY_DAYS = 120; // don't repeat answers used in this window

const MCQ = z.object({
  question: z.string(),
  answer: z.string(),
  distractors: z.array(z.string()).describe("Exactly 3 plausible wrong answers"),
  category: z.string(),
  fact: z.string().describe("One-sentence fun fact shown after answering"),
});

const QuizSchema = z.object({
  theme: z.string().describe("A light, optional theme or nod to today's date"),
  generalKnowledge: z.array(MCQ),
  picture: z.array(
    z.object({
      wikipediaTitle: z.string().describe("Exact English Wikipedia article title whose lead image shows the subject"),
      prompt: z.string().describe('e.g. "Name this landmark"'),
      answer: z.string(),
      distractors: z.array(z.string()).describe("Exactly 3 plausible wrong answers"),
      fact: z.string(),
    }),
  ),
  music: z.array(
    z.object({
      artist: z.string(),
      title: z.string(),
      year: z.number().int(),
      distractors: z
        .array(z.object({ artist: z.string(), title: z.string() }))
        .describe("Exactly 3 plausible wrong songs of a similar era/genre"),
      fact: z.string(),
    }),
  ),
});

const SYSTEM = `You write a daily pub-style quiz for a UK audience.
Lean British: UK geography, history, politics, sport (football, cricket, rugby, F1, snooker, darts), TV (BBC, ITV, Channel 4 classics and current), food, slang, royalty, and UK chart music — while still including some world knowledge.
Use British spelling and UK units/currency. Questions must be factually certain and unambiguous; avoid anything that may have changed recently unless you are sure.
Mix difficulty: roughly a third easy, a third medium, a third hard, ordered easy to hard.
Distractors must be the same type as the answer and believable. Never put the answer in the question.
Picture round: subjects with a clear, well-known Wikipedia lead image — UK landmarks, famous Britons, British dishes, castles, cathedrals, football grounds, iconic objects. The article title must exist exactly as written. The image must not show the name as text.
Music round: songs that charted in the UK Top 40 with recognisable intros, spread across the 1960s to today.`;

function today() {
  return new Date().toLocaleDateString("en-CA", { timeZone: "Europe/London" });
}

async function readJson(file, fallback) {
  try {
    return JSON.parse(await fs.readFile(file, "utf8"));
  } catch {
    return fallback;
  }
}

async function askClaude(date, recentAnswers) {
  const client = new Anthropic();
  const response = await client.beta.messages.parse({
    model: "claude-opus-5-5",
    max_tokens: 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "medium", format: betaZodOutputFormat(QuizSchema) },
    system: SYSTEM,
    messages: [
      {
        role: "user",
        content: `Write the quiz for ${date}.
- ${GK_COUNT} general knowledge questions
- ${PICTURE_COUNT + 4} picture questions (spares; some images may be unusable)
- ${MUSIC_COUNT + 4} music questions (spares; some tracks may not be found)

Do not reuse any of these recent answers:
${recentAnswers.join("; ") || "(none)"}`,
      },
    ],
  });
  if (response.stop_reason === "refusal") throw new Error("Claude declined to write the quiz");
  if (response.stop_reason === "max_tokens") throw new Error("Quiz output was cut off at max_tokens");
  if (!response.parsed_output) throw new Error("Could not parse quiz output");
  return response.parsed_output;
}

export async function buildQuiz(raw, date) {
  const [pictures, music] = await Promise.all([
    enrichPictures(raw.picture, PICTURE_COUNT),
    enrichMusic(raw.music, MUSIC_COUNT),
  ]);
  if (pictures.length < PICTURE_COUNT) console.warn(`Only ${pictures.length} usable picture questions`);
  if (music.length < MUSIC_COUNT) console.warn(`Only ${music.length} usable music questions`);

  return {
    date,
    theme: raw.theme,
    rounds: [
      {
        id: "general",
        name: "General Knowledge",
        questions: raw.generalKnowledge.slice(0, GK_COUNT).map((q) => ({
          type: "text",
          question: q.question,
          category: q.category,
          fact: q.fact,
          ...shuffleOptions(q.answer, q.distractors),
        })),
      },
      { id: "picture", name: "Picture Round", questions: pictures },
      { id: "music", name: "Name That Intro", questions: music },
    ],
  };
}

async function main() {
  const args = process.argv.slice(2);
  const date = args.find((a) => /^\d{4}-\d{2}-\d{2}$/.test(a)) ?? today();
  const force = args.includes("--force");
  const outFile = path.join(QUIZ_DIR, `${date}.json`);

  if (!force && (await readJson(outFile, null))) {
    console.log(`Quiz for ${date} already exists (use --force to regenerate)`);
    return;
  }

  const history = await readJson(HISTORY_FILE, []);
  const cutoff = new Date(date);
  cutoff.setDate(cutoff.getDate() - HISTORY_DAYS);
  const recent = history.filter((h) => new Date(h.date) >= cutoff && h.date !== date);
  const recentAnswers = recent.flatMap((h) => h.answers);

  const raw = await askClaude(date, recentAnswers);
  const quiz = await buildQuiz(raw, date);

  await fs.mkdir(QUIZ_DIR, { recursive: true });
  await fs.writeFile(outFile, JSON.stringify(quiz, null, 2));

  const answers = quiz.rounds.flatMap((r) => r.questions.map((q) => q.options[q.answerIndex]));
  await fs.writeFile(HISTORY_FILE, JSON.stringify([...recent, { date, answers }], null, 2));

  const index = await readJson(path.join(QUIZ_DIR, "index.json"), { dates: [] });
  index.dates = [...new Set([...index.dates, date])].sort();
  index.latest = index.dates.at(-1);
  await fs.writeFile(path.join(QUIZ_DIR, "index.json"), JSON.stringify(index, null, 2));

  console.log(`Wrote ${path.relative(ROOT, outFile)}: ${quiz.rounds.map((r) => `${r.name} ${r.questions.length}`).join(", ")}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
