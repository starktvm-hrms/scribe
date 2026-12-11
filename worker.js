// Runs Whisper in the browser. Audio never leaves the device.
import { pipeline, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2';

env.allowLocalModels = false;

let asr = null;
let loadedKey = '';

function dtypeFor(model, device, f16) {
  if (device === 'wasm') return 'q8';
  if (model.includes('large')) return { encoder_model: 'fp16', decoder_model_merged: 'q4' };
  return { encoder_model: f16 ? 'fp16' : 'fp32', decoder_model_merged: 'q4' };
}

async function load({ model, device, f16 }) {
  const key = `${model}|${device}`;
  if (asr && loadedKey === key) return;
  if (asr) { try { await asr.dispose(); } catch {} asr = null; }
  const files = {};
  asr = await pipeline('automatic-speech-recognition', model, {
    device,
    dtype: dtypeFor(model, device, f16),
    progress_callback: (p) => {
      if (p.status === 'progress' && p.total) {
        files[p.file] = [p.loaded, p.total];
        let l = 0, t = 0;
        for (const [a, b] of Object.values(files)) { l += a; t += b; }
        self.postMessage({ type: 'download', loaded: l, total: t });
      }
    },
  });
  loadedKey = key;
}

self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'load') {
      await load(data);
      self.postMessage({ type: 'ready' });
    } else if (data.type === 'chunk') {
      const { audio, offset, language, task, id } = data;
      const out = await asr(audio, {
        language: language || null,
        task,
        return_timestamps: 'word',
      });
      const words = (out.chunks || [])
        .filter((c) => c.text && c.text.trim())
        .map((c) => ({
          w: c.text.trim(),
          s: +(offset + (c.timestamp[0] ?? 0)).toFixed(3),
          e: +(offset + (c.timestamp[1] ?? c.timestamp[0] ?? 0)).toFixed(3),
        }));
      self.postMessage({ type: 'words', id, words, text: out.text });
    }
  } catch (err) {
    self.postMessage({ type: 'error', message: String(err && err.message || err) });
  }
};
