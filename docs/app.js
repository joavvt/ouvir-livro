import { joinPages, cleanOcr, pieces, cleanMp3, clock } from './lib.js';

const $ = id => document.getElementById(id);
const audio = $('audio');

// ---------- guardado só neste aparelho ----------
const conf = {
  get: k => { try { return localStorage.getItem('ouvir-livro:' + k) || ''; } catch { return ''; } },
  set: (k, v) => { try { v ? localStorage.setItem('ouvir-livro:' + k, v) : localStorage.removeItem('ouvir-livro:' + k); } catch {} },
};
// Áudio e texto ficam aqui apenas até o fim da escuta, para sobreviver se o iPhone fechar o app.
const dbp = new Promise((ok, no) => {
  const r = indexedDB.open('ouvir-livro', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('kv');
  r.onsuccess = () => ok(r.result);
  r.onerror = () => no(r.error);
});
dbp.catch(() => {});
async function kv(mode, fn) {
  const tx = (await dbp).transaction('kv', mode), req = fn(tx.objectStore('kv'));
  return new Promise((ok, no) => {
    tx.oncomplete = () => ok(req.result);
    tx.onerror = tx.onabort = () => no(tx.error);
  });
}
const load = k => kv('readonly', s => s.get(k)).catch(() => undefined);
const save = (k, v) => kv('readwrite', s => s.put(v, k)).catch(() => {});
const drop = k => kv('readwrite', s => s.delete(k));

// ---------- telas ----------
let abort = null, wake = null;
function show(id) {
  for (const s of ['capture', 'review', 'listen', 'busy']) $(s).hidden = s !== id;
  scrollTo(0, 0);
}
function say(t) { $('msg').textContent = t || ''; $('msg').hidden = !t; if (t) scrollTo(0, 0); }
async function busy(title, note, job) {
  say(''); $('busyTitle').textContent = title; $('busyNote').textContent = note; $('bar').value = 0;
  show('busy');
  abort = new AbortController();
  try { wake = await navigator.wakeLock?.request('screen'); } catch {}
  try { return await job(abort.signal, (d, t) => { $('bar').value = d / t; $('busyNote').textContent = `${note} ${d} de ${t}`; }); }
  finally { wake?.release().catch(() => {}); wake = null; abort = null; }
}
$('cancel').onclick = () => abort?.abort();

// Executa em ordem, poucas por vez; na primeira falha para de iniciar novas.
async function pool(items, n, fn) {
  const out = []; let next = 0, failed = false;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length && !failed) {
      const i = next++;
      try { out[i] = await fn(items[i], i); } catch (e) { failed = true; throw e; }
    }
  }));
  return out;
}

// ---------- fotos ----------
let pages = [];
async function shrink(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image(); img.src = url; await img.decode();
    const k = Math.min(1, 2200 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', .88));
    c.width = c.height = 0;                                                     // libera memória no iPhone
    if (!blob) throw new Error();
    return { blob, url: URL.createObjectURL(blob) };
  } finally { URL.revokeObjectURL(url); }
}
$('files').onchange = async e => {
  const files = [...e.target.files]; e.target.value = '';
  say(''); let bad = 0;
  $('read').disabled = true;
  for (const f of files) { try { pages.push(await shrink(f)); } catch { bad++; } drawPages(); }
  $('read').disabled = false;
  if (bad) say(`Não consegui abrir ${bad} foto(s). Tente fotografar de novo.`);
};
function drawPages() {
  $('book').hidden = $('intro').hidden = $('paste').hidden = $('read').hidden = pages.length > 0;
  $('read').hidden = !pages.length;
  $('pages').replaceChildren(...pages.map((p, i) => {
    const li = document.createElement('li'), img = new Image(), n = document.createElement('span'), row = document.createElement('div');
    img.src = p.url; img.alt = `Página ${i + 1}`; n.textContent = `Página ${i + 1}`;
    const b = (t, label, off, fn) => { const x = document.createElement('button'); x.textContent = t; x.ariaLabel = `${label} a página ${i + 1}`; x.disabled = off; x.onclick = () => { fn(); drawPages(); }; return x; };
    const swap = j => [pages[i], pages[j]] = [pages[j], pages[i]];
    row.append(b('‹', 'Mover para antes', i === 0, () => swap(i - 1)),
      b('×', 'Remover', false, () => { URL.revokeObjectURL(p.url); pages.splice(i, 1); }),
      b('›', 'Mover para depois', i === pages.length - 1, () => swap(i + 1)));
    li.append(img, n, row); return li;
  }));
}
function clearPages() { pages.forEach(p => URL.revokeObjectURL(p.url)); pages = []; drawPages(); }

// ---------- foto → texto ----------
const PROMPT = `Esta é a foto de uma ou duas páginas de um livro meu, em português. Transcreva o texto para eu ouvir em voz alta.
- Copie fielmente, sem resumir, corrigir o autor nem comentar.
- Se houver duas páginas, leia a da esquerda inteira e depois a da direita.
- Junte as linhas de um mesmo parágrafo e as palavras cortadas por hífen no fim da linha. Separe parágrafos com uma linha em branco.
- Deixe de fora número de página, cabeçalho e rodapé repetidos, e pedaços cortados de outra página. Mantenha títulos de capítulo em parágrafo próprio.
- Texto puro, sem markdown. Se um trecho estiver ilegível, escreva [ilegível].
- Se a última frase continuar na página seguinte, termine onde o texto termina.
Responda dentro de <texto></texto>. Se não houver texto legível, responda <texto></texto>.`;

const b64 = blob => new Promise((ok, no) => {
  const r = new FileReader(); r.onload = () => ok(r.result.split(',')[1]); r.onerror = () => no(r.error); r.readAsDataURL(blob);
});
async function claudeReader(key) {
  const { default: Anthropic } = await import('./vendor/anthropic.js');
  // A chave é da própria pessoa e fica só no aparelho dela, por isso o uso direto no navegador.
  const client = new Anthropic({ apiKey: key, dangerouslyAllowBrowser: true });
  return async (blob, signal) => {
    let r;
    try {
      r = await client.beta.messages.create({
        model: 'claude-opus-5-6', max_tokens: 16000, output_config: { effort: 'low' },
        betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
        messages: [{ role: 'user', content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: await b64(blob) } },
          { type: 'text', text: PROMPT }] }],
      }, { signal });
    } catch (e) {
      if (signal.aborted) throw e;
      if (e instanceof Anthropic.AuthenticationError) throw new Error('A chave da Anthropic não foi aceita. Confira em Ajustes.');
      if (e instanceof Anthropic.RateLimitError) throw new Error('Limite da Anthropic atingido. Espere um minuto e tente de novo.');
      if (e instanceof Anthropic.APIConnectionError) throw new Error('Sem conexão com a Anthropic. Confira a internet.');
      if (e instanceof Anthropic.APIError) throw new Error('A Anthropic recusou o pedido: ' + (e.error?.error?.message || e.message));
      throw e;
    }
    if (r.stop_reason === 'refusal') return null;                              // cai na leitura local
    if (r.stop_reason === 'max_tokens') throw new Error('Uma das fotos tem texto demais. Fotografe uma página por vez.');
    const t = r.content.filter(b => b.type === 'text').map(b => b.text).join('');
    return (t.match(/<texto>([\s\S]*)<\/texto>/)?.[1] ?? t).trim();
  };
}
async function localReader() {
  const { default: T } = await import('./vendor/tess/tesseract.esm.min.js');
  const at = new URL('./vendor/tess/', location.href).href;
  const w = await T.createWorker('por', 1, { workerPath: at + 'worker.min.js', corePath: at, langPath: at, workerBlobURL: false });
  return { read: async blob => cleanOcr((await w.recognize(blob)).data.text), end: () => w.terminate() };
}
$('read').onclick = async () => {
  let local = null, notes = '';
  try {
    const key = conf.get('anKey');
    const texts = await busy('Lendo as páginas', 'Página', async (signal, step) => {
      let done = 0; step(0, pages.length);
      let chain = Promise.resolve();
      const byDevice = blob => (chain = chain.then(async () => {
        signal.throwIfAborted(); local ??= await localReader(); return local.read(blob);
      }));
      const claude = key && await claudeReader(key);
      return pool(pages, claude ? 3 : 1, async p => {
        let t = claude ? await claude(p.blob, signal) : null;
        if (t === null) { if (claude) notes = 'Uma ou mais páginas foram lidas no próprio aparelho. Confira com atenção.'; t = await byDevice(p.blob); }
        signal.throwIfAborted(); step(++done, pages.length); return t;
      });
    });
    const empty = texts.flatMap((t, i) => t ? [] : [i + 1]);
    const text = joinPages(texts);
    if (!text) throw new Error('Não encontrei texto nas fotos. Tente com mais luz e a folha reta.');
    if (empty.length) notes = `Sem texto legível na(s) página(s) ${empty.join(', ')}.`;
    clearPages(); review(text); say(notes);
  } catch (e) { fail(e, 'capture'); }
  finally { local?.end(); }
};
function fail(e, screen) {
  show(screen);
  if (e?.name === 'AbortError' || e?.name === 'APIUserAbortError') return;
  console.error(e);
  say(e instanceof TypeError ? 'Falha de conexão. Confira a internet e tente de novo.' : e.message || 'Algo deu errado. Tente de novo.');
}

// ---------- revisão ----------
function review(text) { $('text').value = text; save('draft', text); count(); show('review'); }
function count() {
  const n = $('text').value.trim().length;
  $('cost').textContent = n ? `${n.toLocaleString('pt-BR')} caracteres, cerca de ${Math.max(1, Math.round(n / 900))} min de áudio.` : 'Cole ou escreva o texto aqui.';
  $('narrate').disabled = !n;
}
let typing;
$('text').oninput = () => { count(); clearTimeout(typing); typing = setTimeout(() => save('draft', $('text').value), 400); };
$('paste').onclick = () => { say(''); review(''); $('text').focus(); };
$('back').onclick = async () => {
  if ($('text').value.trim() && !armed($('back'), 'Toque de novo para descartar')) return;
  clearTimeout(typing); $('text').value = ''; await forget(); say(''); show('capture');
};
function armed(btn, ask) {                                                     // confirmação em dois toques
  if (btn.dataset.t) { btn.textContent = btn.dataset.t; delete btn.dataset.t; return true; }
  btn.dataset.t = btn.textContent; btn.textContent = ask;
  setTimeout(() => { if (btn.dataset.t) { btn.textContent = btn.dataset.t; delete btn.dataset.t; } }, 3500);
  return false;
}

// ---------- texto → voz, no próprio aparelho ----------
let worker = null, seq = 0, onLoad = null;
const waiting = new Map();
function stopVoice(err) { worker?.terminate(); worker = null; for (const w of waiting.values()) w.no(err); waiting.clear(); }
function speak(job) {
  if (!worker) {
    worker = new Worker('./voice-worker.js', { type: 'module' });
    worker.onmessage = ({ data }) => {
      if (data.load !== undefined) return onLoad?.(data);
      const w = waiting.get(data.id); waiting.delete(data.id);
      data.error ? w?.no(new Error('A narração falhou: ' + data.error)) : w?.ok(data.mp3);
    };
    worker.onerror = () => stopVoice(new Error('A voz não abriu neste aparelho. Feche outros apps e tente de novo.'));
  }
  return new Promise((ok, no) => { const id = ++seq; waiting.set(id, { ok, no }); worker.postMessage({ ...job, id }); });
}
$('narrate').onclick = async () => {
  const text = $('text').value.trim();
  clearTimeout(typing); await save('draft', text);
  const voice = Number(conf.get('voice') || 5), steps = Number(conf.get('steps') || 8);
  const list = pieces(text);
  if (!list.length) { say('Não há texto para narrar.'); return; }
  // Trechos prontos ficam guardados: se algo interromper, continua de onde parou.
  const old = await load('parts') || {};
  const id = p => `${voice}|${steps}|${p.pause}|${p.text}`;
  const parts = Object.fromEntries(list.filter(p => old[id(p)]).map(p => [id(p), old[id(p)]]));
  try {
    await busy('Preparando a narração', 'Deixe o app aberto e a tela ligada.', async signal => {
      signal.addEventListener('abort', () => stopVoice(signal.reason), { once: true });
      onLoad = d => { $('bar').value = d.load; $('busyNote').textContent = d.first ? `Baixando a voz, só desta vez: ${Math.floor(d.load * 100)}% de 145 MB.` : 'Abrindo a voz.'; };
      const size = list.reduce((n, p) => n + p.text.length, 0);
      let done = 0, fresh = 0, t0 = 0, kept = Date.now();
      for (const p of list) {
        signal.throwIfAborted();
        if (!parts[id(p)]) {
          const began = Date.now();
          parts[id(p)] = cleanMp3(await speak({ text: p.text, pause: p.pause, voice, steps }));
          if (t0) fresh += p.text.length; else t0 = Date.now();                // o primeiro inclui abrir a voz, não entra na conta
          if (Date.now() - kept > 15000 || began === kept) { await save('parts', parts); kept = Date.now(); }
        }
        done += p.text.length; $('bar').value = done / size;
        const left = fresh ? (Date.now() - t0) / fresh * (size - done) / 60000 : 0;
        $('busyNote').textContent = 'Deixe o app aberto e a tela ligada.' + (fresh ? left < 1 ? ' Falta menos de 1 min.' : ` Faltam cerca de ${Math.ceil(left)} min.` : '');
      }
    });
    const made = list.map(p => parts[id(p)]), pars = [];
    list.forEach((p, i) => { const q = pars[p.par] ??= { text: '', secs: 0 }; q.text += (q.text && ' ') + p.text; q.secs += made[i].secs; });
    const rec = { blob: new Blob(made.map(p => p.bytes), { type: 'audio/mpeg' }), pars, pos: 0 };
    await save('audio', rec);
    await drop('parts').catch(() => {}); await drop('draft').catch(() => {});
    $('text').value = '';
    open(rec);
  } catch (e) { await save('parts', parts); fail(e, 'review'); }
  finally { onLoad = null; stopVoice(new Error('fim')); }                       // devolve a memória ao iPhone
};

// ---------- escuta ----------
let cur = null, marks = [], src = '';
function open(rec) {
  cur = rec; marks = [];
  let t = 0; const nodes = rec.pars.map(p => {
    const el = document.createElement('p'); el.textContent = p.text;
    marks.push({ at: t, el }); t += p.secs; return el;
  });
  $('script').replaceChildren(...nodes);
  if (src) URL.revokeObjectURL(src);
  audio.src = src = URL.createObjectURL(rec.blob);
  audio.addEventListener('loadedmetadata', () => { if (rec.pos) audio.currentTime = rec.pos; tick(); }, { once: true });
  audio.load(); setRate(Number(conf.get('rate')) || 1);
  if ('mediaSession' in navigator) navigator.mediaSession.metadata = new MediaMetadata({
    title: rec.pars[0].text.slice(0, 60), artist: 'Ouvir livro', artwork: [{ src: new URL('./icon-512.png', location.href).href, sizes: '512x512', type: 'image/png' }] });
  say(''); show('listen'); tick();
}
const total = () => Number.isFinite(audio.duration) ? audio.duration : cur.pars.reduce((a, p) => a + p.secs, 0);
function tick() {
  if (!cur) return;
  const d = total(), t = audio.currentTime;
  $('seek').max = Math.floor(d); if (!seeking) $('seek').value = t;
  $('seek').ariaValueText = `${clock(t)} de ${clock(d)}`;
  $('now').textContent = clock(t); $('left').textContent = '−' + clock(d - t);
  const m = marks.findLast(x => x.at <= t + .2) || marks[0];
  if (m && !m.el.classList.contains('on')) {
    marks.forEach(x => x.el.classList.toggle('on', x === m));
    $('script').scrollTo({ top: m.el.offsetTop - 40, behavior: 'smooth' });
  }
}
let seeking = false, saved = 0;
const jump = d => { audio.currentTime = Math.min(Math.max(0, audio.currentTime + d), Math.max(0, total() - 1)); };
const keep = () => { if (cur) { cur.pos = audio.currentTime; save('audio', cur); saved = Date.now(); } };
const start = () => audio.play().catch(e => { if (e.name !== 'AbortError') say('Não consegui tocar o áudio. Toque de novo.'); });
$('play').onclick = () => audio.paused ? start() : audio.pause();
$('rew').onclick = () => jump(-15);
$('fwd').onclick = () => jump(15);
$('seek').oninput = e => { seeking = true; $('now').textContent = clock(e.target.value); };
$('seek').onchange = e => { seeking = false; audio.currentTime = Math.min(e.target.value, total() - 1); keep(); };
const RATES = [1, 1.15, 1.3, 1.5, 1.75, 2, .85];
function setRate(r) { audio.defaultPlaybackRate = audio.playbackRate = r; $('rate').textContent = `${String(r).replace('.', ',')}×`; conf.set('rate', String(r)); }
$('rate').onclick = () => setRate(RATES[(RATES.indexOf(audio.playbackRate) + 1) % RATES.length]);
audio.ontimeupdate = () => { tick(); if (!audio.paused && Date.now() - saved > 10000) keep(); };
audio.onplay = audio.onpause = () => {
  const p = audio.paused;
  $('playIcon').setAttribute('d', p ? 'M7 4l13 8-13 8z' : 'M6 4h4v16H6zM14 4h4v16h-4z');
  $('play').ariaLabel = p ? 'Tocar' : 'Pausar';
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = p ? 'paused' : 'playing';
  if (p && !audio.ended) keep();
};
audio.onended = () => finish('Fim. O texto e o áudio foram apagados deste aparelho.');
if ('mediaSession' in navigator) for (const [a, fn] of [['play', start], ['pause', () => audio.pause()],
  ['seekbackward', () => jump(-15)], ['seekforward', () => jump(15)], ['seekto', d => { audio.currentTime = d.seekTime; }]])
  try { navigator.mediaSession.setActionHandler(a, fn); } catch {}
document.addEventListener('visibilitychange', () => { if (document.hidden && cur && !audio.ended) keep(); });

// ---------- apagar ----------
$('wipe').onclick = () => { if (armed($('wipe'), 'Toque de novo para apagar')) finish('Texto e áudio apagados deste aparelho.'); };
const forget = () => Promise.all(['draft', 'parts', 'audio'].map(drop));
async function finish(done) {
  cur = null; audio.pause(); audio.removeAttribute('src'); audio.load();
  if (src) { URL.revokeObjectURL(src); src = ''; }
  $('script').replaceChildren(); marks = [];
  if ('mediaSession' in navigator) navigator.mediaSession.metadata = null;
  show('capture');
  try { await forget(); } catch { say('Não consegui apagar o áudio deste aparelho. Feche e abra o app e toque em “Apagar agora”.'); return; }
  say(done);
}
// ---------- ajustes ----------
const sample = new Audio();
$('voice').append(...Array.from({ length: 10 }, (_, i) => new Option(`Voz ${i < 5 ? 'feminina' : 'masculina'} ${i % 5 + 1}`, i)));
$('voice').value = conf.get('voice') || '5';
$('steps').value = conf.get('steps') || '8';
$('voice').onchange = () => { sample.pause(); conf.set('voice', $('voice').value); };
$('steps').onchange = () => conf.set('steps', $('steps').value);
$('preview').onclick = () => { audio.pause(); sample.src = `./amostras/${$('voice').value}.mp3`; sample.play().catch(e => { if (e.name !== 'AbortError') $('setMsg').textContent = 'Não consegui tocar a amostra.'; }); };
$('openSettings').onclick = () => { $('anKey').value = conf.get('anKey'); $('setMsg').textContent = ''; $('settings').showModal(); };
$('settings').onclose = () => { sample.pause(); conf.set('anKey', $('anKey').value.trim()); };

// ---------- início ----------
navigator.storage?.persist?.().catch(() => {});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').then(() => navigator.serviceWorker.ready).then(() => {
  // Na primeira visita, recarrega uma vez para o sw.js liberar os vários núcleos.
  if (crossOriginIsolated || sessionStorage.getItem('ouvir-livro:recarregou')) return;
  sessionStorage.setItem('ouvir-livro:recarregou', '1');
  if (!$('capture').hidden && !pages.length && !$('settings').open) location.reload();
}).catch(() => {});
{
  const [rec, draft] = await Promise.all([load('audio'), load('draft')]);
  if (rec) open(rec);
  else if (draft) review(draft);
}
