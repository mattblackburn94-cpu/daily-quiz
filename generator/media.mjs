// Looks up images (Wikipedia) and 30s audio previews (Apple Music) for each question.
const UA = "DailyQuizGenerator/1.0 (quiz generator script)";

// Mixes the answer in with the wrong answers. The order depends only on the seed and the option text,
// so rebuilding a day's quiz gives the same order and players' saved progress still lines up.
export function shuffleOptions(answer, distractors, seed = "") {
  const hash = (text) => {
    let h = 2166136261;
    for (const c of text) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
    return h >>> 0;
  };
  const options = [answer, ...distractors.slice(0, 3)].sort((a, b) => hash(`${seed}|${a}`) - hash(`${seed}|${b}`));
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

// Checks a media link really loads (first 1KB), so broken links never reach players
async function works(url) {
  try {
    const res = await fetch(url, { headers: { "User-Agent": UA, Range: "bytes=0-1023" } });
    await res.body?.cancel();
    return res.ok;
  } catch {
    return false;
  }
}

// Wikipedia only serves thumbnails at standard widths, so ask for one of those
const STANDARD_WIDTHS = [960, 500, 330];

export async function enrichPictures(items, count, onFail = () => {}) {
  const out = [];
  for (const item of items) {
    if (out.length >= count) break;
    try {
      const title = encodeURIComponent(item.wikipediaTitle.replace(/ /g, "_"));
      const page = await getJson(`https://en.wikipedia.org/api/rest_v1/page/summary/${title}`);
      const original = page.originalimage;
      if (page.type !== "standard" || !original?.source) throw new Error("no lead image");

      const candidates = [];
      if (page.thumbnail?.source) {
        for (const w of STANDARD_WIDTHS) {
          if (original.width >= w) candidates.push(page.thumbnail.source.replace(/\/\d+px-/, `/${w}px-`));
        }
        candidates.push(page.thumbnail.source);
      }
      if (original.width <= 2500) candidates.push(original.source);

      const usable = [];
      for (const url of candidates) {
        if (await works(url)) usable.push(url);
        if (usable.length === 2) break;
      }
      if (!usable.length) throw Object.assign(new Error("image links did not load"), { temporary: true });

      out.push({
        type: "picture",
        key: item.key,
        question: item.prompt,
        image: usable[0],
        imageFallback: usable[1],
        credit: `Image: Wikipedia — ${page.title}`,
        creditUrl: page.content_urls?.desktop?.page,
        fact: item.fact || firstSentence(page.extract),
        alts: item.wikipediaTitle && item.wikipediaTitle !== item.answer ? [item.wikipediaTitle.replace(/\s*\(.*\)$/, "")] : [],
        ...shuffleOptions(item.answer, item.distractors, `${item.seed ?? ""}|${item.key ?? item.answer}`),
      });
    } catch (err) {
      // Network problems and rate limits are retried another day; real "not found" results are remembered
      if (!err.temporary && !(err instanceof TypeError)) onFail(item);
      console.warn(`Skipping picture "${item.wikipediaTitle}": ${err.message}`);
    }
  }
  return out;
}

const matches = (item, artist, title) => norm(artist) === norm(item.artist) && norm(title).startsWith(norm(item.title));

// Apple Music previews: links stay valid, so they're the first choice
async function applePreview(item) {
  const term = encodeURIComponent(`${item.artist} ${item.title}`);
  const res = await getJson(`https://itunes.apple.com/search?term=${term}&media=music&entity=song&country=gb&limit=25`);
  const t = (res.results ?? []).find((r) => r.previewUrl && matches(item, r.artistName, r.trackName));
  if (!t || !(await works(t.previewUrl))) return null;
  return { audio: t.previewUrl, cover: t.artworkUrl100?.replace("100x100", "300x300"), link: t.trackViewUrl };
}

// Deezer previews: links expire after about 15 minutes, so the page fetches a fresh one when played
async function deezerPreview(item) {
  const q = encodeURIComponent(`artist:"${item.artist}" track:"${item.title}"`);
  const res = await getJson(`https://api.deezer.com/search?q=${q}&limit=10`);
  const t = (res.data ?? []).find((r) => r.preview && matches(item, r.artist.name, r.title));
  if (!t) return null;
  return { audio: t.preview, deezerId: t.id, cover: t.album?.cover_medium, link: t.link };
}

export async function enrichMusic(items, count, onFail = () => {}) {
  const out = [];
  for (const item of items) {
    if (out.length >= count) break;
    let temporary = false;
    let found = null;
    // Apple only: Deezer's preview links expire within minutes, which broke songs for players
    for (const source of [applePreview]) {
      try {
        found = await source(item);
      } catch (err) {
        temporary ||= err.temporary || err instanceof TypeError;
        console.warn(`${source.name} failed for "${item.title}": ${err.message}`);
      }
      if (found) break;
    }
    if (!found) {
      if (!temporary) onFail(item);
      console.warn(`Skipping song "${item.title}" by ${item.artist}: no playable preview`);
      continue;
    }
    const label = (s) => `${s.title} — ${s.artist}`;
    out.push({
      type: "music",
      key: item.key,
      question: "Which song is this?",
      ...found,
      year: item.year,
      fact: item.fact,
      ...shuffleOptions(label(item), item.distractors.map(label), `${item.seed ?? ""}|${item.key ?? label(item)}`),
    });
  }
  return out;
}
