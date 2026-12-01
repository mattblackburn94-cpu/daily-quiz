// Shared helpers for saving quizzes.
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const QUIZ_DIR = path.join(ROOT, "public", "quizzes");

export function today() {
  return new Date().toLocaleDateString("en-CA", { timeZone: "Europe/London" });
}

export async function readJson(file, fallback) {
  try {
    return JSON.parse(await fs.readFile(file, "utf8"));
  } catch {
    return fallback;
  }
}

// Writes public/quizzes/<date>.json and adds the date to index.json
export async function writeQuiz(quiz) {
  await fs.mkdir(QUIZ_DIR, { recursive: true });
  const outFile = path.join(QUIZ_DIR, `${quiz.date}.json`);
  await fs.writeFile(outFile, JSON.stringify(quiz, null, 2));

  const indexFile = path.join(QUIZ_DIR, "index.json");
  const index = await readJson(indexFile, { dates: [] });
  index.dates = [...new Set([...index.dates, quiz.date])].filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
  index.latest = index.dates.at(-1);
  await fs.writeFile(indexFile, JSON.stringify(index, null, 2));

  console.log(`Wrote ${path.relative(ROOT, outFile)}: ${quiz.rounds.map((r) => `${r.name} ${r.questions.length}`).join(", ")}`);
}
