import { joinPages, cleanOcr, cleanPaste, pieces, speakable, cleanMp3, clock } from './lib.js';

const $ = id => document.getElementById(id);
const audio = $('audio');

// ---------- guardado só neste aparelho ----------
const conf = {
  get: k => { try { return localStorage.getItem('ouvir-livro:' + k) || ''; } catch { return ''; } },
  set: (k, v) => { try { v ? localStorage.setItem('ouvir-livro:' + k, v) : localStorage.removeItem('ouvir-livro:' + k); } catch {} },
};
// Até 5 partes: `p:<id>` tem o texto e a posição, `c:<id>:<n>` cada trecho de áudio. Ficam até a pessoa apagar.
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
const put = (k, v) => kv('readwrite', s => s.put(v, k));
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
  finally { wake?.release().catch(() => {}); wake = null; abort = null; awake(); }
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
let pages = [], recs = [];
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
  $('intro').hidden = $('paste').hidden = $('shelf').hidden = pages.length > 0;
  $('book').hidden = pages.length > 0 || recs.length > 0;
  $('shelf').hidden ||= !recs.length; $('resume').hidden = pages.length > 0 || !$('text').value.trim(); $('paste').hidden ||= !$('resume').hidden;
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
$('resume').onclick = () => { say(''); review($('text').value); };
$('text').addEventListener('paste', e => {
  const t = e.clipboardData?.getData('text/plain'); if (!t) return;
  e.preventDefault();
  const x = $('text'); x.setRangeText(cleanPaste(t), x.selectionStart, x.selectionEnd, 'end'); x.oninput();
});
$('back').onclick = async () => {
  if ($('text').value.trim() && !armed($('back'), 'Toque de novo para descartar')) return;
  clearTimeout(typing); $('text').value = ''; await drop('draft').catch(() => {}); say(''); home();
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
function stopVoice(err) { conf.set('abrindo', ''); worker?.terminate(); worker = null; for (const w of waiting.values()) w.no(err); waiting.clear(); }
function speak(job) {
  if (!worker) {
    const gpu = conf.get('turbo') === '1';
    conf.set('abrindo', gpu ? 'gpu' : 'cpu');                                  // se o iPhone fechar o app aqui, não insiste sozinho
    worker = new Worker('./voice-worker.js', { type: 'module', name: gpu ? 'gpu' : 'cpu' });
    worker.onmessage = ({ data }) => {
      if (data.load !== undefined) return onLoad?.(data);
      if (data.mp3) conf.set('abrindo', '');
      const w = waiting.get(data.id); waiting.delete(data.id);
      data.error ? w?.no(new Error('A narração falhou: ' + data.error)) : w?.ok(data);
    };
    worker.onerror = () => stopVoice(new Error('A voz não abriu neste aparelho. Feche outros apps e tente de novo.'));
  }
  return new Promise((ok, no) => { const id = ++seq; waiting.set(id, { ok, no }); worker.postMessage({ ...job, id }); });
}
// ---------- partes guardadas ----------
const MAX = 5;
const isDone = r => r.secs.length === r.list.length;
const sum = a => a.reduce((x, y) => x + y, 0);
const share = r => Math.floor(100 * sum(r.list.slice(0, r.secs.length).map(p => p.text.length)) / sum(r.list.map(p => p.text.length)));
const keepRec = r => recs.includes(r) ? save('p:' + r.id, r) : null;
const range = id => IDBKeyRange.bound(`c:${id}:`, `c:${id};`);
const chunkKey = (id, i) => `c:${id}:${String(i).padStart(5, '0')}`;
async function removeRec(r) {
  if (job?.rec === r) stopJob();
  if (cur?.rec === r) closePlayer();
  recs = recs.filter(x => x !== r);
  if (conf.get('last') === r.id) conf.set('last', '');
  await kv('readwrite', s => { s.delete(range(r.id)); return s.delete('p:' + r.id); });
}
function home() { closePlayer(); conf.set('last', ''); drawShelf(); show('capture'); }
function drawShelf() {
  drawPages();
  $('count').textContent = `Partes guardadas: ${recs.length} de ${MAX}`;
  $('recs').replaceChildren(...recs.map(r => {
    const li = document.createElement('li'), go = document.createElement('button'), t = document.createElement('b'), n = document.createElement('span'), x = document.createElement('button');
    t.textContent = r.list[0].text; n.dataset.id = r.id; n.textContent = isDone(r) ? clock(sum(r.secs)) + (r.pos > 1 ? `, parou em ${clock(r.pos)}` : '') : job?.rec === r ? `Preparando: ${share(r)}%` : `Falta preparar ${100 - share(r)}%`;
    go.className = 'part'; go.append(t, n); go.onclick = () => open(r);
    x.className = 'quiet'; x.textContent = 'Apagar'; x.ariaLabel = 'Apagar: ' + r.list[0].text.slice(0, 40);
    x.onclick = async () => { if (!armed(x, 'Apagar mesmo?')) return; try { await removeRec(r); say(''); } catch { say('Não consegui apagar. Feche e abra o app e tente de novo.'); } drawShelf(); };
    li.append(go, x); return li;
  }));
}
$('narrate').onclick = async () => {
  clearTimeout(typing);
  const text = cleanPaste($('text').value); $('text').value = text; await save('draft', text);
  const list = pieces(text);
  if (!list.length) { say('Não há texto para narrar.'); return; }
  if (recs.length >= MAX) { home(); say(`Você já tem ${MAX} partes guardadas. Apague uma e toque em “Continuar o texto”.`); return; }
  const rec = { id: Date.now().toString(36), src: text, list, voice: Number(conf.get('voice') || 5), steps: conf.get('turbo') === '1' ? 8 : Number(conf.get('steps') || 5), secs: [], pos: 0 };
  recs.push(rec); await keepRec(rec); open(rec);
};

// ---------- preparo, um trecho por vez; dá para ouvir enquanto isso ----------
let job = null;
const awake = async () => { if (job && !document.hidden && !wake) try { wake = await navigator.wakeLock?.request('screen'); wake?.addEventListener('release', () => { wake = null; }); } catch {} };
function endJob() { job = null; onLoad = null; stopVoice(new DOMException('fim', 'AbortError')); wake?.release().catch(() => {}); wake = null; }
const stopJob = () => { if (job) endJob(); };
async function prepare(rec) {
  if (isDone(rec) || job?.rec === rec) return;
  // Sem isto a narração usaria um núcleo só; o sw.js libera os outros ao recarregar.
  if (!crossOriginIsolated && navigator.serviceWorker?.controller && !sessionStorage.getItem('ouvir-livro:nucleos')) {
    sessionStorage.setItem('ouvir-livro:nucleos', '1'); location.reload(); return;
  }
  stopJob();
  const me = job = { rec, gpu: conf.get('turbo') === '1' }; awake();
  onLoad = d => { me.alive = Date.now(); me.note = d.mb ? `Baixando a voz, só desta vez: ${Math.floor(d.load * 100)}% de ${d.mb} MB.` : 'Abrindo a voz.'; $('bar').value = d.load; progress(); };
  let spent = 0, made = 0;
  try {
    while (!isDone(rec)) {
      const i = rec.secs.length, p = rec.list[i], t = Date.now();
      let out;
      try {
        me.alive = Date.now();                                                 // placa gráfica travada não avisa: desiste após 90 s parada
        const dog = me.gpu && setInterval(() => { if (Date.now() - me.alive > 90000) stopVoice(new Error('o turbo parou de responder')); }, 5000);
        try { out = await speak({ text: speakable(p.text), pause: p.pause, voice: rec.voice, steps: rec.steps }); }
        finally { clearInterval(dog); }
      }
      catch (e) {
        if (job !== me || !me.gpu || /baixar/.test(e.message)) throw e;
        console.warn('turbo', e); conf.set('turbo', ''); stopVoice(e); me.gpu = false; me.off = true; rec.steps = Number(conf.get('steps') || 5); continue;   // volta ao modo normal e segue
      }
      if (job !== me) return;
      const m = cleanMp3(out.mp3);
      await put(chunkKey(rec.id, i), m.bytes);
      if (job !== me) return;
      rec.secs.push(m.secs); await keepRec(rec); me.note = '';
      if (job !== me) return;
      if (i === 0 && $('text').value === rec.src) { $('text').value = ''; await drop('draft').catch(() => {}); }
      if (made++) { spent += Date.now() - t; me.audio = (me.audio || 0) + m.secs; conf.set('speed', `${Math.round(spent / 1000)} s de preparo para ${Math.round(me.audio)} s de áudio, ${out.how}`); }
      if (cur?.rec === rec) grew(m.bytes);
      progress();
    }
    if (job === me) endJob();
    if (me.off && !$('listen').hidden) say('O turbo não funcionou neste aparelho. Voltei ao modo normal.');
  } catch (e) {
    if (job !== me) return;
    endJob(); console.error(e);
    const why = e?.name === 'QuotaExceededError' ? 'O iPhone está sem espaço para guardar o áudio.' : e.message || 'O preparo parou.';
    if (cur?.rec === rec && !rec.secs.length) { await removeRec(rec).catch(() => {}); review(rec.src || $('text').value); }
    say(why);
  }
  progress();
}
function progress() {
  if (!$('capture').hidden) { const n = job && $('recs').querySelector(`[data-id="${job.rec.id}"]`); if (n) n.textContent = `Preparando: ${share(job.rec)}%`; else if (!$('recs').querySelector('[data-t]')) drawShelf(); return; }
  if (!cur || cur.loading) return;
  const r = cur.rec, on = job?.rec === r;
  if (!r.secs.length) { $('busyNote').textContent = job?.note || 'Deixe o app aberto e a tela ligada.'; return; }
  $('gen').hidden = isDone(r); $('more').hidden = isDone(r) || on;
  $('genNote').textContent = on ? (cur.hungry ? 'Preparando o próximo trecho. ' : '') + (job.note || `Preparado: ${share(r)}%. Pode ir ouvindo com o app aberto.`) : `Falta preparar ${100 - share(r)}%.`;
  tick();
}
$('more').onclick = () => { say(''); prepare(cur.rec); progress(); };

// ---------- escuta ----------
// O áudio cresce enquanto é preparado: ao fim do que já foi carregado, troca por um arquivo maior e segue do mesmo ponto.
let cur = null, src = '', swap = null;
const total = () => sum(cur.rec.secs);
const loaded = () => sum(cur.rec.secs.slice(0, cur.n));
const where = () => swap ? swap.at : cur.n ? audio.currentTime : cur.rec.pos;
async function open(rec) {
  closePlayer(); say('');
  const me = cur = { rec, bufs: [], n: 0, marks: [], hungry: false };
  conf.set('last', rec.id);
  if (!rec.secs.length) {
    $('busyTitle').textContent = 'Preparando a narração'; $('busyNote').textContent = 'Deixe o app aberto e a tela ligada.'; $('bar').value = 0; show('busy');
    abort = { abort: async () => { abort = null; await removeRec(rec).catch(() => {}); review(rec.src || $('text').value); } };
    prepare(rec); return;
  }
  me.loading = true;                                                           // um trecho pode ficar pronto durante a leitura
  let bufs = [];
  for (let i = 0; i < 3 && bufs.length < rec.secs.length; i++) {
    bufs = await kv('readonly', s => s.getAll(range(rec.id))).catch(() => []);
    if (cur !== me) return;
  }
  me.loading = false;
  if (bufs.length < rec.secs.length) { say('Não consegui abrir o áudio desta parte. Tente de novo.'); cur = null; conf.set('last', ''); drawShelf(); show('capture'); return; }
  me.bufs = bufs.slice(0, rec.secs.length); ready();
  prepare(rec); progress();
}
function ready() {
  abort = null; const r = cur.rec, pars = [];
  r.list.forEach((p, i) => { const q = pars[p.par] ??= { text: '', i }; q.text += (q.text && ' ') + p.text; });
  cur.marks = pars.map(p => { const el = document.createElement('p'); el.textContent = p.text; return { i: p.i, el }; });
  $('script').replaceChildren(...cur.marks.map(m => m.el)); $('script').scrollTop = 0;
  audio.defaultPlaybackRate = Number(conf.get('rate')) || 1;
  if ('mediaSession' in navigator) navigator.mediaSession.metadata = new MediaMetadata({
    title: r.list[0].text.slice(0, 60), artist: 'Ouvir livro', artwork: [{ src: new URL('./icon-512.png', location.href).href, sizes: '512x512', type: 'image/png' }] });
  show('listen'); fill(r.pos, false); setRate(audio.defaultPlaybackRate);
}
function fill(at, play) {
  const old = src, me = swap = { at };
  cur.hungry = false; cur.n = cur.bufs.length;
  audio.src = src = URL.createObjectURL(new Blob(cur.bufs, { type: 'audio/mpeg' }));
  audio.addEventListener('loadedmetadata', () => { if (swap !== me) return; if (at) audio.currentTime = at; swap = null; tick(); }, { once: true });
  audio.load(); if (play) start();
  if (old) URL.revokeObjectURL(old);
}
function grew(bytes) {
  if (cur.loading) return;                                                     // open() já vai ler este trecho
  cur.bufs.push(bytes);
  if (!cur.n) return ready();
  if (cur.hungry && (isDone(cur.rec) || cur.bufs.length > cur.n + 1)) fill(loaded(), true);
}
function closePlayer() {
  if (cur && cur.n) { cur.rec.pos = where(); keepRec(cur.rec); }
  cur = swap = abort = null; audio.pause(); audio.removeAttribute('src'); audio.load();
  if (src) { URL.revokeObjectURL(src); src = ''; }
  $('script').replaceChildren();
  if ('mediaSession' in navigator) navigator.mediaSession.metadata = null;
}
function tick() {
  if (!cur?.n) return;
  const d = total(), t = where();
  $('seek').max = Math.floor(d); if (!seeking) $('seek').value = t;
  $('seek').ariaValueText = `${clock(t)} de ${clock(d)}`;
  $('now').textContent = clock(t); $('left').textContent = '−' + clock(d - t) + (isDone(cur.rec) ? '' : ' até agora');
  let at = 0, i = 0; while (i < cur.rec.secs.length - 1 && at + cur.rec.secs[i] <= t + .2) at += cur.rec.secs[i++];
  const m = cur.marks.findLast(x => x.i <= i) || cur.marks[0];
  if (m && !m.el.classList.contains('on')) {
    cur.marks.forEach(x => x.el.classList.toggle('on', x === m));
    $('script').scrollTo({ top: m.el.offsetTop - 40, behavior: 'smooth' });
  }
}
let seeking = false, saved = 0;
function go(t) {
  if (!cur?.n) return;
  t = Math.min(Math.max(0, t), Math.max(0, total() - 1));
  if (t < loaded() - .3 && !swap) audio.currentTime = t; else fill(t, !audio.paused || cur.hungry);
}
const jump = d => go(where() + d);
const keep = () => { if (cur?.n && !swap) { cur.rec.pos = audio.currentTime; keepRec(cur.rec); saved = Date.now(); } };
const start = () => audio.play().catch(e => { if (e.name !== 'AbortError') say('Toque em play para continuar.'); });
const play = () => {
  if (!cur?.n) return;
  say(''); if (cur.bufs.length > cur.n) fill(where(), true); else start();
};
$('play').onclick = () => audio.paused ? play() : audio.pause();
$('rew').onclick = () => jump(-15);
$('fwd').onclick = () => jump(15);
$('seek').oninput = e => { seeking = true; $('now').textContent = clock(e.target.value); };
$('seek').onchange = e => { seeking = false; go(Number(e.target.value)); keep(); };
const RATES = [.75, .85, .9, 1, 1.1, 1.15, 1.2, 1.3, 1.4, 1.5, 1.75, 2, 2.5];
$('rate').append(...RATES.map(r => new Option(`${String(r).replace('.', ',')}×`, r)));
function setRate(r) { audio.defaultPlaybackRate = audio.playbackRate = r; $('rate').value = r; conf.set('rate', String(r)); }
$('rate').onchange = () => setRate(Number($('rate').value));
audio.ontimeupdate = () => { if (swap) return; tick(); if (!audio.paused && Date.now() - saved > 10000) keep(); };
audio.onplay = audio.onpause = () => {
  const p = audio.paused;
  $('playIcon').setAttribute('d', p ? 'M7 4l13 8-13 8z' : 'M6 4h4v16H6zM14 4h4v16h-4z');
  $('play').ariaLabel = p ? 'Tocar' : 'Pausar';
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = p ? 'paused' : 'playing';
  if (p && !audio.ended) keep();
};
audio.onended = () => {
  if (!cur) return;
  if (cur.bufs.length > cur.n) return fill(loaded(), true);
  if (!isDone(cur.rec)) { cur.rec.pos = loaded(); keepRec(cur.rec); cur.hungry = true; prepare(cur.rec); return progress(); }
  fill(0, false); cur.rec.pos = 0; keepRec(cur.rec); say('Fim desta parte. Ela continua guardada até você apagar.');
};
if ('mediaSession' in navigator) for (const [a, fn] of [['play', play], ['pause', () => audio.pause()],
  ['seekbackward', () => jump(-15)], ['seekforward', () => jump(15)], ['seekto', d => go(d.seekTime)]])
  try { navigator.mediaSession.setActionHandler(a, fn); } catch {}
document.addEventListener('visibilitychange', () => { if (document.hidden) { if (!audio.ended) keep(); } else awake(); });
$('shelfBtn').onclick = () => { say(''); home(); };
$('wipe').onclick = async () => {
  if (!armed($('wipe'), 'Apagar mesmo?')) return;
  try { await removeRec(cur.rec); say('Parte apagada deste aparelho.'); } catch { say('Não consegui apagar. Feche e abra o app e tente de novo.'); }
  home();
};
// ---------- ajustes ----------
const sample = new Audio();
$('voice').append(...Array.from({ length: 10 }, (_, i) => new Option(`Voz ${i < 5 ? 'feminina' : 'masculina'} ${i % 5 + 1}`, i)));
$('voice').value = conf.get('voice') || '5';
$('steps').value = conf.get('steps') || '5';
$('voice').onchange = () => { sample.pause(); conf.set('voice', $('voice').value); };
// O turbo só aparece onde a placa gráfica aceita o modelo.
navigator.gpu?.requestAdapter().then(a => { $('turboBox').hidden = !a?.features.has('shader-f16'); }).catch(() => {});
$('turbo').checked = conf.get('turbo') === '1';
$('turbo').onchange = () => conf.set('turbo', $('turbo').checked ? '1' : '');
$('steps').onchange = () => conf.set('steps', $('steps').value);
$('preview').onclick = () => { audio.pause(); sample.src = `./amostras/${$('voice').value}.mp3`; sample.play().catch(e => { if (e.name !== 'AbortError') $('setMsg').textContent = 'Não consegui tocar a amostra.'; }); };
$('openSettings').onclick = () => { $('turbo').checked = conf.get('turbo') === '1'; $('anKey').value = conf.get('anKey'); $('setMsg').textContent = conf.get('speed') && `Último preparo: ${conf.get('speed')}.`; $('settings').showModal(); };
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
  const [all, draft, old] = await Promise.all([kv('readonly', s => s.getAll(IDBKeyRange.bound('p:', 'p;'))).catch(() => []), load('draft'), load('audio')]);
  recs = all.sort((a, b) => a.id < b.id ? -1 : 1);
  if (old?.blob && old.pars) try {                                             // áudio feito na versão anterior
    const r = { id: Date.now().toString(36), list: old.pars.map((p, par) => ({ text: p.text, par, pause: 0 })), voice: 5, steps: 5, secs: old.pars.map(p => p.secs), pos: old.pos || 0 };
    const bytes = new Uint8Array(await old.blob.arrayBuffer());
    for (let i = 0; i < r.list.length; i++) await put(chunkKey(r.id, i), i ? new Uint8Array() : bytes);
    await put('p:' + r.id, r); recs.push(r); await drop('audio');
  } catch (e) { console.error(e); }
  drop('parts').catch(() => {});
  $('text').value = draft || '';
  const last = recs.find(r => r.id === conf.get('last'));
  const crashed = conf.get('abrindo');
  conf.set('abrindo', ''); if (crashed === 'gpu') conf.set('turbo', '');
  if (crashed && last) { home(); } else if (last) open(last); else if (draft && recs.length < MAX) review(draft); else home();
  if (crashed) say(crashed === 'gpu' ? 'O app fechou enquanto abria o turbo, então voltei ao modo normal. Toque na parte para continuar.' : 'O app fechou enquanto abria a voz. Feche outros apps e toque na parte para continuar.');
}
