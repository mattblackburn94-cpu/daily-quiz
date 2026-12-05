// Copies public/ to _site/ and adds a version tag to the game's own files (app.js?v=abc123),
// so phones load each new version straight away instead of a cached old one.
import fs from "node:fs/promises";
import path from "node:path";
import { ROOT } from "./store.mjs";

const SRC = path.join(ROOT, "public");
const OUT = path.join(ROOT, "_site");
const version = (process.env.GITHUB_SHA ?? Date.now().toString(36)).slice(0, 10);

await fs.rm(OUT, { recursive: true, force: true });
await fs.cp(SRC, OUT, { recursive: true });

const stamp = async (file, pairs) => {
  const p = path.join(OUT, file);
  let text = await fs.readFile(p, "utf8");
  for (const [from, to] of pairs) {
    if (!text.includes(from)) throw new Error(`${file}: expected to find ${from}`);
    text = text.replaceAll(from, to);
  }
  await fs.writeFile(p, text);
};

await stamp("index.html", [
  ['href="style.css"', `href="style.css?v=${version}"`],
  ['src="app.js"', `src="app.js?v=${version}"`],
]);
await stamp("app.js", [
  ['from "./account.js"', `from "./account.js?v=${version}"`],
  ['from "./match.js"', `from "./match.js?v=${version}"`],
]);
await stamp("football.html", [
  ['href="style.css"', `href="style.css?v=${version}"`],
  ['src="football.js"', `src="football.js?v=${version}"`],
]);
await stamp("football.js", [['from "./match.js"', `from "./match.js?v=${version}"`]]);
await stamp("account.js", [['from "./config.js"', `from "./config.js?v=${version}"`]]);
console.log(`Built _site (version ${version})`);
