# Scribe

**Live at https://scribe.starkpeople.in**

Turn a video into a transcript and subtitles (SRT, VTT, TXT, JSON). It runs [OpenAI Whisper](https://github.com/openai/whisper) inside the browser with [Transformers.js](https://github.com/huggingface/transformers.js), so videos are never uploaded and there is no server to pay for.

- **Models:** Fast (whisper-base, 77 MB), Accurate (whisper-small, 250 MB), Best (whisper-large-v3-turbo, 1.6 GB, needs a GPU with WebGPU). Each one downloads once and is then cached by the browser.
- **Languages:** detects the language automatically, or you can pick one (English, Malayalam, Hindi, Tamil and more). It can also translate the speech to English.
- **Caption styles:** standard 2-line subtitles, single-line captions, or punchy Reels captions.
- **Minutes of meeting (M.O.M.):** after transcribing, Claude (Opus 5.5) writes a summary, discussion points, decisions, action items with owners and due dates, and open questions. You can edit everything, then copy it or download it as Markdown, Word or PDF. Each person uses their own Anthropic API key, which is stored only in their browser and sent only to Anthropic. Only the transcript text leaves the browser, never the video.
- **Editing:** correct any line in the page before downloading. The video plays with the captions on top.

Chrome or Edge on a laptop is fastest (WebGPU). Other browsers fall back to the CPU, which is slower.

## Files

| Path | What |
|---|---|
| `index.html` | The whole web app (one page) |
| `worker.js` | Runs Whisper in a background thread |
| `CNAME` | Custom domain for GitHub Pages |
| `cli/` | Command-line version for batch jobs and long videos (Python + faster-whisper) |

## Deploying

GitHub Pages serves the `main` branch root. Any push to `main` goes live within about a minute.

DNS (Hostinger): `CNAME  scribe  ->  starktvm-hrms.github.io`

## Run locally

```bash
python3 -m http.server 8000
```

Then open http://localhost:8000.
