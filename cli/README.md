# Video transcriber

Turns any video or audio file into a transcript (`.txt`) and subtitles (`.srt`, `.vtt`), plus a `.json` file with timing for every word. It runs on your own machine with Whisper, so nothing is uploaded.

## Setup (one time)

1. Install ffmpeg: `brew install ffmpeg` (Mac), `winget install ffmpeg` (Windows), `sudo apt install ffmpeg` (Linux).
2. Install Python 3.9+ and then: `pip install -r requirements.txt`

The first run downloads the chosen model (small ≈ 500 MB, large-v3 ≈ 3 GB).

## Use

```bash
python transcribe.py reel.mp4                       # auto-detect language
python transcribe.py *.mp4 --out-dir transcripts    # a whole folder
python transcribe.py ad.mov --model large-v3 --language ml   # Malayalam, best accuracy
python transcribe.py ad.mov --translate             # any language -> English subtitles
python transcribe.py reel.mp4 --max-chars 20 --max-lines 1   # short punchy captions for Reels/Shorts
python transcribe.py vlog.mp4 --prompt "Stark, Technopark, Kochi"  # help it spell names
```

| Option | What it does |
|---|---|
| `-m, --model` | `tiny`, `base`, `small` (default), `medium`, `large-v3`, `turbo`. Bigger means more accurate and slower. Use `medium` or `large-v3` for Indian languages. |
| `-l, --language` | `en`, `ml`, `hi`, `ta`, … (default: detect) |
| `-t, --translate` | Output English, whatever is spoken |
| `-o, --out-dir` | Where to save (default: next to the video) |
| `-f, --formats` | Any of `txt,srt,vtt,json` |
| `--max-chars` / `--max-lines` | Caption line length and lines per caption |
| `--prompt` | Brand names and jargon, to help with spelling |
| `--device` | `cuda` to use an NVIDIA GPU |

On a typical laptop CPU, the `small` model takes about 1 minute for each 3–5 minutes of video.
