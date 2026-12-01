# The Daily Quiz

A UK-leaning daily quiz in three rounds:

1. **General Knowledge**: 10 multiple-choice questions, easy to hard (1 pt each)
2. **Picture Round**: 5 images, starting blurred (2 pts blurred, 1 pt after revealing)
3. **Name That Intro**: 5 songs, heard in growing clips of 2s → 5s → 10s → 30s (3 / 2 / 1 pts)

Everyone gets the same quiz each day. Progress is saved in the browser, and the results screen has a shareable emoji grid.

## How it works

```
GitHub Actions (daily, ~00:17 UK)
  └─ generator/generate.mjs
       ├─ Claude (claude-opus-5-5, structured JSON output) writes the questions
       ├─ Wikipedia REST API → lead image for each picture question
       ├─ Deezer search API  → 30s preview MP3 for each song
       └─ writes public/quizzes/YYYY-MM-DD.json + updates history.json
  └─ deploys public/ to GitHub Pages
```

- **UK bias** comes from the system prompt in `generator/generate.mjs` (`SYSTEM`). Edit it to change the mix.
- **No repeats**: answers from the last 120 days go into the prompt (`generator/history.json`).
- **Spares**: Claude writes 9 picture and 9 music candidates. Any without a usable image or audio preview are dropped, and the first 5 that work are kept.
- **Refusal fallback** is turned on (`fallbacks: "default"`). If the main model declines a request, the API retries it on a fallback model.
- The front end is plain HTML/CSS/JS with no build step. It loads today's file (UK date) and falls back to the latest quiz if today's isn't ready yet.

## Running it

```bash
npm install
export ANTHROPIC_API_KEY=sk-ant-...
npm run generate             # today's quiz
npm run generate 2026-12-25  # a specific date (add --force to overwrite)
npm run serve                # http://localhost:8080
```

To try it without an API key: `npm run sample`, then open `http://localhost:8080/?date=sample`. The sample uses placeholder images and tones.

## Deploying

1. Push to GitHub.
2. Settings → Secrets → Actions: add `ANTHROPIC_API_KEY`.
3. Settings → Pages → Source: **GitHub Actions**.
4. Run the "Daily quiz" workflow once by hand to check it, then leave it to the schedule.

## Known limitations

- **"Intro" clips aren't always the intro.** Free preview APIs (Deezer, Apple) give a 30-second excerpt that is often taken from the middle of the track. Playing true intros needs a licensed full-track source, such as the Spotify Web Playback SDK, which requires each player to log in with Spotify Premium.
- **Rights.** Wikipedia images are mostly CC-licensed and credited on screen. Deezer previews are meant to be streamed from their CDN, not re-hosted. Check both sites' terms before using this commercially.
- **Facts.** Claude can occasionally get a fact wrong. For a public game, consider a second "fact-check" pass, or a quick human review of each day's file before it goes live.
- Cost is one Claude call per day, roughly a few pence.
