#!/usr/bin/env python3
"""Transcribe video (or audio) files to text and subtitles.

Uses ffmpeg to pull the audio track and faster-whisper (OpenAI Whisper,
run locally) to transcribe it. Nothing is uploaded anywhere.

Outputs, next to the video or in --out-dir:
  name.txt   plain transcript, one paragraph per segment
  name.srt   subtitles (YouTube, Premiere, CapCut, Facebook...)
  name.vtt   web subtitles
  name.json  segments + word timings, for your own tooling

Examples:
  python transcribe.py reel.mp4
  python transcribe.py *.mp4 --model medium --language ml
  python transcribe.py interview.mov --translate          # any language -> English
  python transcribe.py reel.mp4 --max-chars 32 --max-lines 1   # short captions for reels
"""
import argparse
import json
import os
import subprocess
import sys
import time


def fmt_ts(sec, sep):
    ms = int(round(sec * 1000))
    h, ms = divmod(ms, 3_600_000)
    m, ms = divmod(ms, 60_000)
    s, ms = divmod(ms, 1000)
    return f"{h:02}:{m:02}:{s:02}{sep}{ms:03}"


def extract_audio(src):
    """Decode the audio track to 16 kHz mono float32, as Whisper expects."""
    import numpy as np
    cmd = ["ffmpeg", "-nostdin", "-loglevel", "error", "-i", src,
           "-vn", "-ac", "1", "-ar", "16000", "-f", "f32le", "-"]
    r = subprocess.run(cmd, capture_output=True)
    if r.returncode != 0:
        raise RuntimeError(f"ffmpeg could not read {src}:\n{r.stderr.decode(errors='replace').strip()}")
    audio = np.frombuffer(r.stdout, dtype=np.float32)
    if audio.size == 0:
        raise RuntimeError(f"{src} has no audio track")
    return audio


def build_cues(segments, max_chars, max_lines):
    """Group words into subtitle cues no longer than max_chars per line."""
    cues = []
    limit = max_chars * max_lines
    for seg in segments:
        words = seg.get("words") or []
        if not words:
            cues.append({"start": seg["start"], "end": seg["end"], "text": seg["text"].strip()})
            continue
        cur, start = [], None
        for w in words:
            token = w["word"].strip()
            if not token:
                continue
            trial = " ".join(cur + [token])
            if cur and len(trial) > limit:
                cues.append({"start": start, "end": prev_end, "text": " ".join(cur)})
                cur, start = [], None
            if start is None:
                start = w["start"]
            cur.append(token)
            prev_end = w["end"]
            # break after sentence-ending punctuation
            if token[-1] in ".?!" and len(" ".join(cur)) > max_chars // 2:
                cues.append({"start": start, "end": prev_end, "text": " ".join(cur)})
                cur, start = [], None
        if cur:
            cues.append({"start": start, "end": prev_end, "text": " ".join(cur)})
    # wrap each cue into lines
    for c in cues:
        c["lines"] = wrap(c["text"], max_chars, max_lines)
    return cues


def wrap(text, max_chars, max_lines):
    if max_lines <= 1 or len(text) <= max_chars:
        return [text]
    words, lines, cur = text.split(), [], ""
    for w in words:
        if cur and len(cur) + 1 + len(w) > max_chars and len(lines) < max_lines - 1:
            lines.append(cur)
            cur = w
        else:
            cur = f"{cur} {w}".strip()
    lines.append(cur)
    return lines


def write_outputs(base, segments, cues, info, formats):
    written = []
    if "txt" in formats:
        with open(base + ".txt", "w", encoding="utf-8") as f:
            f.write("\n".join(s["text"].strip() for s in segments) + "\n")
        written.append(base + ".txt")
    if "srt" in formats:
        with open(base + ".srt", "w", encoding="utf-8") as f:
            for i, c in enumerate(cues, 1):
                f.write(f"{i}\n{fmt_ts(c['start'], ',')} --> {fmt_ts(c['end'], ',')}\n")
                f.write("\n".join(c["lines"]) + "\n\n")
        written.append(base + ".srt")
    if "vtt" in formats:
        with open(base + ".vtt", "w", encoding="utf-8") as f:
            f.write("WEBVTT\n\n")
            for c in cues:
                f.write(f"{fmt_ts(c['start'], '.')} --> {fmt_ts(c['end'], '.')}\n")
                f.write("\n".join(c["lines"]) + "\n\n")
        written.append(base + ".vtt")
    if "json" in formats:
        with open(base + ".json", "w", encoding="utf-8") as f:
            json.dump({"language": info.language,
                       "language_probability": round(info.language_probability, 3),
                       "duration": round(info.duration, 2),
                       "segments": segments}, f, ensure_ascii=False, indent=2)
        written.append(base + ".json")
    return written


def main():
    p = argparse.ArgumentParser(description="Transcribe video/audio to TXT, SRT, VTT and JSON.")
    p.add_argument("inputs", nargs="+", help="video or audio files (mp4, mov, mkv, webm, mp3, wav...)")
    p.add_argument("-m", "--model", default="small",
                   help="tiny | base | small | medium | large-v3 | turbo (default: small). "
                        "Bigger = more accurate, slower. Use medium or large-v3 for Malayalam/Tamil/Hindi.")
    p.add_argument("-l", "--language", default=None,
                   help="language code, e.g. en, ml, hi, ta (default: auto-detect)")
    p.add_argument("-t", "--translate", action="store_true", help="translate speech to English")
    p.add_argument("-o", "--out-dir", default=None, help="folder for outputs (default: next to each input)")
    p.add_argument("-f", "--formats", default="txt,srt,vtt,json", help="comma list of txt,srt,vtt,json")
    p.add_argument("--max-chars", type=int, default=42, help="max characters per subtitle line (default 42)")
    p.add_argument("--max-lines", type=int, default=2, help="max lines per subtitle (default 2)")
    p.add_argument("--prompt", default=None,
                   help="names/jargon to help spelling, e.g. 'Stark, Instagram Reels, Kochi'")
    p.add_argument("--device", default="auto", help="auto | cpu | cuda")
    a = p.parse_args()

    formats = {x.strip().lower() for x in a.formats.split(",") if x.strip()}
    bad = formats - {"txt", "srt", "vtt", "json"}
    if bad:
        p.error(f"unknown format(s): {', '.join(sorted(bad))}")

    from faster_whisper import WhisperModel  # imported late so --help is instant

    compute = "int8" if a.device in ("auto", "cpu") else "float16"
    print(f"Loading model '{a.model}' (first run downloads it)...", file=sys.stderr)
    model = WhisperModel(a.model, device=a.device, compute_type=compute)

    failures = 0
    for src in a.inputs:
        if not os.path.isfile(src):
            print(f"✗ not found: {src}", file=sys.stderr)
            failures += 1
            continue
        out_dir = a.out_dir or os.path.dirname(os.path.abspath(src))
        os.makedirs(out_dir, exist_ok=True)
        base = os.path.join(out_dir, os.path.splitext(os.path.basename(src))[0])
        t0 = time.time()
        try:
            audio = extract_audio(src)
            seg_iter, info = model.transcribe(
                audio, language=a.language,
                task="translate" if a.translate else "transcribe",
                word_timestamps=True, vad_filter=True, beam_size=5,
                initial_prompt=a.prompt)
            print(f"→ {os.path.basename(src)}: language={info.language} "
                  f"({info.language_probability:.0%}), {info.duration:.0f}s", file=sys.stderr)
            segments = []
            for s in seg_iter:
                segments.append({
                    "start": round(s.start, 3), "end": round(s.end, 3), "text": s.text.strip(),
                    "words": [{"start": round(w.start, 3), "end": round(w.end, 3),
                               "word": w.word} for w in (s.words or [])]})
                pct = min(100, s.end / max(info.duration, 1) * 100)
                print(f"\r  {pct:5.1f}%  {s.text.strip()[:60]:<60}", end="", file=sys.stderr)
            print(file=sys.stderr)
            cues = build_cues(segments, a.max_chars, a.max_lines)
            for path in write_outputs(base, segments, cues, info, formats):
                print(f"  ✓ {path}", file=sys.stderr)
            print(f"  done in {time.time() - t0:.0f}s", file=sys.stderr)
        except Exception as e:  # keep going with the other files
            print(f"✗ {src}: {e}", file=sys.stderr)
            failures += 1
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
