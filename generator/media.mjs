// Looks up images (Wikipedia) and 30s audio previews (Deezer) for generated questions.
const UA = "DailyQuizGenerator/1.0 (quiz generator script)";

export function shuffleOptions(answer, distractors) {
  const options = [answer, ...distractors.slice(0, 3)];
  for (let i = options.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [options[i], options[j]] = [options[j], options[i]];
  }
  return { options, answerIndex: options.indexOf(answer) };
}

async function getJson(url) {
  const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" } });
  if (res.status === 404) throw new Error(`not found: ${url}`);
  if (!res.ok) throw Object.assign(new Error(`${res.status} for ${url}`), { temporary: true });
  const data = await res.json();
  if (data?.error) throw Object.assign(new Error(`API error: ${JSON.stringify(data.error)}`), { temporary: true });
  return data;
}

const norm = (s) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\(.*?\)|\[.*?\]|feat\..*$|ft\..*$/g, "")
    .replace(/^the /, "")
    .replace(/[^a-z0-9]/g, "");

function firstSentence(text = "") {
  const m = text.match(/^.*?[.!?](\s|$)/);
  return (m ? m[0] : text).trim();
}

export async function enrichPictures(items, count, onFail = () => {}) {
  const out = [];
  for (const item of items) {
    if (out.length >= count) break;
    try {
      const title = encodeURIComponent(item.wikipediaTitle.replace(/ /g, "_"));
      const page = await getJson(`https://en.wikipedia.org/api/rest_v1/page/summary/${title}`);
      const img = page.originalimage ?? page.thumbnail;
      if (page.type !== "standard" || !img?.source) throw new Error("no lead image");
      // Prefer a ~800px thumbnail over a huge original
      const src = page.thumbnail?.source?.replace(/\/\d+px-/, "/800px-") ?? img.source;
      out.push({
        type: "picture",
        key: item.key,
        question: item.prompt,
        image: src,
        credit: `Image: Wikipedia — ${page.title}`,
        creditUrl: page.content_urls?.desktop?.page,
        fact: item.fact || firstSentence(page.extract),
        ...shuffleOptions(item.answer, item.distractors),
      });
    } catch (err) {
      // Network problems and rate limits are retried another day; real "not found" results are remembered
      if (!err.temporary && !(err instanceof TypeError)) onFail(item);
      console.warn(`Skipping picture "${item.wikipediaTitle}": ${err.message}`);
    }
  }
  return out;
}

export async function enrichMusic(items, count, onFail = () => {}) {
  const out = [];
  for (const item of items) {
    if (out.length >= count) break;
    try {
      const q = encodeURIComponent(`artist:"${item.artist}" track:"${item.title}"`);
      const res = await getJson(`https://api.deezer.com/search?q=${q}&limit=10`);
      const match = (res.data ?? []).find(
        (t) => t.preview && norm(t.artist.name) === norm(item.artist) && norm(t.title).startsWith(norm(item.title)),
      );
      if (!match) throw new Error("no matching preview");
      const label = (s) => `${s.title} — ${s.artist}`;
      out.push({
        type: "music",
        key: item.key,
        question: "Name that tune",
        audio: match.preview,
        cover: match.album?.cover_medium,
        link: match.link,
        year: item.year,
        fact: item.fact,
        ...shuffleOptions(label(item), item.distractors.map(label)),
      });
    } catch (err) {
      // Network problems and rate limits are retried another day; real "not found" results are remembered
      if (!err.temporary && !(err instanceof TypeError)) onFail(item);
      console.warn(`Skipping song "${item.title}" by ${item.artist}: ${err.message}`);
    }
  }
  return out;
}
