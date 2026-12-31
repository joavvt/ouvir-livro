// Narração no próprio aparelho com a Supertonic 3. O texto não sai daqui.
import { Mp3Encoder } from './vendor/lame.js';

// Turbo: usa a placa gráfica (WebGPU) com o modelo fp16. Normal: processador, com o vetor em int8.
const GPU = self.name === 'gpu';
let ort;                                                                       // carrega em setup(): um await aqui perderia a primeira mensagem
const SR = 44100, HOP = 512 * 6, DIM = 144;
const CACHE = 'ouvir-livro-voz-1';
const FILES = { 'unicode_indexer.bin': 262144, 'voice.bin': 517168, 'duration_predictor.int8.onnx': 3700147, 'text_encoder.int8.onnx': 36416150, 'vocoder.fp16.onnx': 50747682,
  'vector_estimator.int8.onnx': 78400833, 'vector_estimator.fp16.0.bin': 64186884, 'vector_estimator.fp16.1.bin': 64186885 };
const VEC = GPU ? ['vector_estimator.fp16.0.bin', 'vector_estimator.fp16.1.bin'] : ['vector_estimator.int8.onnx'];
const NEED = ['unicode_indexer.bin', 'voice.bin', 'duration_predictor.int8.onnx', 'text_encoder.int8.onnx', 'vocoder.fp16.onnx', ...VEC];
let ready = null, got = 0, todo = 0;
const at = name => new URL('./voz/' + name, import.meta.url).href;
const pause = ms => new Promise(r => setTimeout(r, ms));
async function download(name, out) {
  const r = await fetch(at(name));
  if (!r.ok) throw new Error(`erro ${r.status}`);
  let n = 0;
  try {
    for (const rd = r.body.getReader(); ;) {
      const { done, value } = await rd.read(); if (done) break;
      if (n + value.length > out.length) throw new Error('arquivo diferente do esperado');
      out.set(value, n); n += value.length; got += value.length; postMessage({ load: got / todo, mb: Math.round(todo / 1e6) });
    }
    if (n !== out.length) throw new Error('download interrompido');
  } catch (e) { got -= n; throw e; }
}
async function file(name, out = new Uint8Array(FILES[name])) {
  const cache = await caches.open(CACHE).catch(() => null), hit = await cache?.match(at(name));
  if (hit) { const b = await hit.arrayBuffer(); if (b.byteLength === out.length) { out.set(new Uint8Array(b)); return out; } }
  for (let i = 0; ; i++) {                                                     // o GitHub às vezes recusa por instantes
    try { await download(name, out); break; }
    catch (e) { if (i === 3) throw new Error(`Não consegui baixar a voz (${e.message}). Confira a internet e tente de novo.`); await pause(1500 * 2 ** i); }
  }
  await cache?.put(at(name), new Response(out)).catch(() => {});               // sem espaço: só baixa de novo depois
  return out;
}
async function setup() {
  ort = await import(GPU ? './vendor/ort.webgpu.min.mjs' : './vendor/ort.wasm.min.mjs');
  ort.env.logLevel = 'error';
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;   // vários núcleos: ver sw.js
  ort.env.wasm.wasmPaths = new URL('./vendor/', import.meta.url).href;
  const cache = await caches.open(CACHE).catch(() => null), have = new Set((await cache?.keys() || []).map(r => r.url));
  for (const u of have) if (!Object.keys(FILES).some(n => at(n) === u)) await cache.delete(u);   // peças de versões antigas
  got = 0; todo = NEED.filter(n => !have.has(at(n))).reduce((a, n) => a + FILES[n], 0);
  postMessage({ load: 0 });
  const model = (data, ep) => ort.InferenceSession.create(data, { executionProviders: [ep] }), heavy = GPU ? 'webgpu' : 'wasm';
  const vector = async () => {
    const all = new Uint8Array(VEC.reduce((a, n) => a + FILES[n], 0)); let o = 0;
    for (const n of VEC) { await file(n, all.subarray(o, o + FILES[n])); o += FILES[n]; }
    return all;
  };
  const idx = new Int32Array((await file('unicode_indexer.bin')).buffer), voices = new Float32Array((await file('voice.bin')).buffer, 48);
  return { idx, voices, dp: await model(await file('duration_predictor.int8.onnx'), 'wasm'), enc: await model(await file('text_encoder.int8.onnx'), 'wasm'),
    voc: await model(await file('vocoder.fp16.onnx'), heavy), vec: await model(await vector(), heavy) };
}
const T = (d, dims) => new ort.Tensor(d instanceof BigInt64Array ? 'int64' : 'float32', d, dims);
const ones = n => new Float32Array(n).fill(1);

function encode(text, idx) {
  let t = text.normalize('NFKD').replace(/\p{Extended_Pictographic}/gu, '').replace(/[–‑—]/g, '-').replace(/[“”«»]/g, '"').replace(/[‘’´`]/g, "'")
    .replace(/[_[\]|/#*\\]/g, ' ').replace(/^\s*-+\s*/, '').replace(/ +([,.!?;:])/g, '$1').replace(/\s+/g, ' ').trim();
  if (!/[.!?;:,'")\]}…]$/.test(t)) t += '.';
  return [...`<pt>${t}</pt>`].map(c => idx[c.codePointAt(0)] ?? -1).filter(i => i >= 0);
}
async function speak({ text, voice, steps, pause: gap }) {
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
  // Volume igual entre os trechos, sem estourar.
  let peak = 0, sum = 0, loud = 0;
  for (let i = 0; i < samples; i++) { const a = Math.abs(wav[i]); if (a > peak) peak = a; if (a > .01) { sum += a * a; loud++; } }
  if (!(peak > .02 && peak < 50)) throw new Error('a voz saiu vazia');
  const gain = Math.min(.12 / Math.sqrt(sum / loud), .97 / peak, 3);
  const pcm = new Int16Array(samples + Math.floor(gap * SR));
  for (let i = 0; i < samples; i++) pcm[i] = wav[i] * gain * 32767;
  const mp3 = new Mp3Encoder(1, SR, 96), parts = [];
  for (let i = 0; i < pcm.length; i += 1152) parts.push(mp3.encodeBuffer(pcm.subarray(i, i + 1152)));
  parts.push(mp3.flush());
  return new Uint8Array(await new Blob(parts).arrayBuffer());
}
let chain = Promise.resolve();
onmessage = ({ data }) => { chain = chain.then(async () => {
  try { const b = await speak(data); postMessage({ id: data.id, mp3: b.buffer, how: GPU ? 'turbo' : `${ort.env.wasm.numThreads} núcleo(s)` }, [b.buffer]); }
  catch (e) { postMessage({ id: data.id, error: e?.message || String(e) }); }
}); };
