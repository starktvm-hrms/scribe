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
| `server/` | Scribe API for the Stark team AI (DeepSeek): runs on the VPS behind nginx at `scribe-api.starkpeople.in` |
| `cli/` | Command-line version for batch jobs and long videos (Python + faster-whisper) |

## Deploying

GitHub Pages serves the `main` branch root. Any push to `main` goes live within about a minute.

DNS (Hostinger): `CNAME  scribe  ->  starktvm-hrms.github.io`

## Run locally

```bash
python3 -m http.server 8000
```

Then open http://localhost:8000.

## Stark team AI (DeepSeek minutes)

Minutes can be written by DeepSeek using Stark's shared key, for anyone with the team code. The key sits on the VPS, never in the web page.

**Install or update on the VPS** (Ubuntu with nginx and certbot), over SSH:

```bash
curl -fsSL https://raw.githubusercontent.com/starktvm-hrms/scribe/main/server/install.sh -o /tmp/scribe-install.sh && sudo bash /tmp/scribe-install.sh
```

The first run asks you to choose an admin password and a team code. It then sets up the `scribe-api` service on a free port (8787 by default), the nginx site and the HTTPS certificate. Running it again updates the code and keeps your settings.

**Upload the DeepSeek key:** open https://scribe.starkpeople.in/#admin, enter the admin password, paste the key and click Save. The same screen changes the model, the team code or the admin password.

**Logs:** `sudo journalctl -u scribe-api -f`. Settings are stored in `/var/lib/scribe-api/config.json` (only the service user can read it; passwords are stored as hashes).

Limits: 30 minutes-of-meeting per hour per network, and 20 wrong team-code or 10 wrong admin-password attempts per hour.
