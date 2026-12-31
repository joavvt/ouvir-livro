// Narração no próprio aparelho com a Supertonic 3. O texto não sai daqui.
import * as ort from './vendor/ort.wasm.min.mjs';
import { Mp3Encoder } from './vendor/lame.js';

const SR = 44100, HOP = 512 * 6, DIM = 144, GAIN = 1.5;
const CACHE = 'ouvir-livro-voz-1';
const FILES = { 'unicode_indexer.bin': 262144, 'voice.bin': 517168, 'duration_predictor.int8.onnx': 3700147,
  'text_encoder.int8.onnx': 36416150, 'vocoder.int8.onnx': 25991073, 'vector_estimator.int8.onnx': 78400833 };
const TOTAL = Object.values(FILES).reduce((a, b) => a + b);
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;   // vários núcleos: ver sw.js
ort.env.wasm.wasmPaths = new URL('./vendor/', import.meta.url).href;

let ready = null, got = 0;
async function file(name) {
  const url = new URL('./voz/' + name, import.meta.url).href, size = FILES[name];
  const cache = await caches.open(CACHE).catch(() => null);
  const hit = await cache?.match(url);
  if (hit) { const b = await hit.arrayBuffer(); if (b.byteLength === size) { got += size; postMessage({ load: got / TOTAL }); return new Uint8Array(b); } }
  const r = await fetch(url);
  if (!r.ok) throw new Error(`Não consegui baixar a voz (erro ${r.status}).`);
  const out = new Uint8Array(size); let n = 0;
  for (const rd = r.body.getReader(); ;) {
    const { done, value } = await rd.read(); if (done) break;
    if (n + value.length > size) throw new Error('O arquivo da voz veio diferente do esperado.');
    out.set(value, n); n += value.length; got += value.length; postMessage({ load: got / TOTAL, first: true });
  }
  if (n !== size) throw new Error('O download da voz foi interrompido. Tente de novo.');
  await cache?.put(url, new Response(out)).catch(() => {});                     // sem espaço: só baixa de novo depois
  return out;
}
async function setup() {
  got = 0;
  const model = async n => ort.InferenceSession.create(await file(n + '.int8.onnx'), { executionProviders: ['wasm'] });
  const idx = new Int32Array((await file('unicode_indexer.bin')).buffer), voices = new Float32Array((await file('voice.bin')).buffer, 48);
  return { idx, voices, dp: await model('duration_predictor'), enc: await model('text_encoder'), voc: await model('vocoder'), vec: await model('vector_estimator') };
}
const T = (d, dims) => new ort.Tensor(d instanceof BigInt64Array ? 'int64' : 'float32', d, dims);
const ones = n => new Float32Array(n).fill(1);

function encode(text, idx) {
  let t = text.normalize('NFKD').replace(/\p{Extended_Pictographic}/gu, '').replace(/[–‑—]/g, '-').replace(/[“”«»]/g, '"').replace(/[‘’´`]/g, "'")
    .replace(/[_[\]|/#*\\]/g, ' ').replace(/^\s*-+\s*/, '').replace(/ +([,.!?;:])/g, '$1').replace(/\s+/g, ' ').trim();
  if (!/[.!?;:,'")\]}…]$/.test(t)) t += '.';
  return [...`<pt>${t}</pt>`].map(c => idx[c.codePointAt(0)] ?? -1).filter(i => i >= 0);
}
async function speak({ text, voice, steps, pause }) {
  const m = await (ready ??= setup().catch(e => { ready = null; throw e; }));
  const ids = encode(text, m.idx), n = ids.length, tmask = T(ones(n), [1, 1, n]);
  const text_ids = T(BigInt64Array.from(ids, BigInt), [1, n]);
  const ttl = T(m.voices.slice(voice * 12800, (voice + 1) * 12800), [1, 50, 256]);
  const dpAt = 128000 + voice * 128, style_dp = T(m.voices.slice(dpAt, dpAt + 128), [1, 8, 16]);
  const secs = (await m.dp.run({ text_ids, style_dp, text_mask: tmask })).duration.data[0];
  const { text_emb } = await m.enc.run({ text_ids, style_ttl: ttl, text_mask: tmask });
  const samples = Math.floor(secs * SR), len = Math.ceil(samples / HOP), mask = T(ones(len), [1, 1, len]);
  let x = Float32Array.from({ length: DIM * len }, () => Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random()));
  for (let s = 0; s < steps; s++) x = (await m.vec.run({ noisy_latent: T(x, [1, DIM, len]), text_emb, style_ttl: ttl, latent_mask: mask,
    text_mask: tmask, current_step: T(new Float32Array([s]), [1]), total_step: T(new Float32Array([steps]), [1]) })).denoised_latent.data;
  const wav = (await m.voc.run({ latent: T(x, [1, DIM, len]) })).wav_tts.data;
  const pcm = new Int16Array(samples + Math.floor(pause * SR));
  for (let i = 0; i < samples; i++) pcm[i] = Math.max(-1, Math.min(1, wav[i] * GAIN)) * 32767;
  const mp3 = new Mp3Encoder(1, SR, 96), parts = [];
  for (let i = 0; i < pcm.length; i += 1152) parts.push(mp3.encodeBuffer(pcm.subarray(i, i + 1152)));
  parts.push(mp3.flush());
  return new Uint8Array(await new Blob(parts).arrayBuffer());
}
let chain = Promise.resolve();
onmessage = ({ data }) => { chain = chain.then(async () => {
  try { const b = await speak(data); postMessage({ id: data.id, mp3: b.buffer, cores: ort.env.wasm.numThreads }, [b.buffer]); }
  catch (e) { postMessage({ id: data.id, error: e?.message || String(e) }); }
}); };
