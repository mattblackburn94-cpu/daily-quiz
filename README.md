# The Daily Quiz

A UK-leaning daily quiz in three rounds:

1. **General Knowledge**: 10 multiple-choice questions, easy to hard (1 pt each)
2. **Picture Round**: 5 images, starting blurred (2 pts blurred, 1 pt after revealing)
3. **Name That Intro**: 5 songs, heard in growing clips of 2s → 5s → 10s → 30s (3 / 2 / 1 pts)

Everyone gets the same quiz each day. Progress is saved in the browser, and the results screen has a shareable emoji grid.

## How it works

```
GitHub Actions (daily, ~00:17 UK)
  └─ generator/from-bank.mjs
       ├─ picks 10 general knowledge questions (3 easy, 4 medium, 3 hard) from /bank
       ├─ picks 5 picture subjects → Wikipedia lead image for each
       ├─ picks 5 songs → 30s Deezer preview for each
       └─ writes public/quizzes/YYYY-MM-DD.json
  └─ deploys public/ to GitHub Pages
```

No API key is needed. Run `npm run check` to see how many days the bank covers.

### The question bank (`/bank`)

Plain text files, one question per line, with fields separated by `|`. Lines starting with `#` are ignored.

| File | Format |
|---|---|
| `general-easy.txt`, `general-medium.txt`, `general-hard.txt` | `category\|question\|answer\|wrong 1\|wrong 2\|wrong 3\|fact (optional)` |
| `pictures.txt` | `group\|Wikipedia article title\|answer to show (optional)` |
| `music.txt` | `artist\|song title\|year` |

- Picture and music wrong answers are chosen automatically: other subjects from the same group, or songs from a similar year.
- `generator/bank-used.json` records what has been used, so nothing repeats until the bank runs out. When a section runs out, its questions start being reused.
- Pictures without a usable Wikipedia image, and songs Deezer can't find, are skipped automatically and remembered.
- To add questions, edit the text files on GitHub (open the file, then the pencil icon) and commit. Run `npm run check` to catch formatting mistakes.

### Switching to Claude-written questions later

`generator/generate.mjs` asks Claude (Opus 5.5) to write a fresh UK-leaning quiz each day. To use it:
1. Add an `ANTHROPIC_API_KEY` repository secret.
2. In `.github/workflows/daily-quiz.yml`, change `npm run generate` to `npm run generate:ai` and add the key as an `env:` value on that step.

It costs roughly 15–25p a day.

## Running it locally

```bash
npm install
npm run generate             # today's quiz from the bank
npm run generate 2026-12-25  # a specific date (add --force to rebuild it)
npm run serve                # http://localhost:8080
```

To try it offline: `npm run sample`, then open `http://localhost:8080/?date=sample`.

## Deploying

1. Push to GitHub.
2. Settings → Pages → Source: **GitHub Actions**.
3. Actions → **Daily quiz** → **Run workflow**, to make the first quiz.

## Known limitations

- **"Intro" clips aren't always the intro.** Free preview APIs (Deezer, Apple) give a 30-second excerpt that is often taken from the middle of the track. Playing true intros needs a licensed full-track source, such as the Spotify Web Playback SDK, which requires each player to log in with Spotify Premium.
- **Rights.** Wikipedia images are mostly CC-licensed and credited on screen. Deezer previews are meant to be streamed from their CDN, not re-hosted. Check both sites' terms before using this commercially.
- **Facts.** Claude can occasionally get a fact wrong. For a public game, consider a second "fact-check" pass, or a quick human review of each day's file before it goes live.
