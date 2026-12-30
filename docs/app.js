import { joinPages, cleanOcr, chunkText, cleanMp3, clock } from './lib.js';

const $ = id => document.getElementById(id);
const audio = $('audio');
const EL = 'https://api.elevenlabs.io';
const PARALLEL = 2;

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

// ---------- texto → voz ----------
const sleep = (ms, signal) => new Promise((ok, no) => {
  const t = setTimeout(ok, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); no(signal.reason); }, { once: true });
});
async function eleven(path, opt = {}, key = conf.get('elKey')) {
  for (let i = 0; ; i++) {
    const r = await fetch(EL + path, { ...opt, headers: { 'xi-api-key': key, ...(opt.body && { 'content-type': 'application/json' }) } });
    if (r.ok) return r;
    const d = (await r.json().catch(() => ({}))).detail, code = d?.status || d?.code || '';
    if ((r.status === 429 || r.status >= 500) && i < 3) { await sleep(1500 * 2 ** i, opt.signal); continue; }
    const why = d?.message || (typeof d === 'string' ? d : '');
    if (/quota/.test(code)) throw new Error('Seus créditos da ElevenLabs não bastam para este texto. O que já foi narrado fica guardado para continuar depois.');
    if (r.status === 401) throw new Error('A ElevenLabs não aceitou a chave ou falta uma permissão nela. ' + why);
    if (r.status === 429) throw new Error('A ElevenLabs está ocupada agora. Tente de novo em um minuto.');
    throw new Error(`A ElevenLabs respondeu com erro ${r.status}. ${why}`);
  }
}
$('narrate').onclick = async () => {
  const text = $('text').value.trim();
  if (!conf.get('elKey') || !conf.get('voice')) { openSettings('Conecte a ElevenLabs e escolha uma voz para narrar.'); return; }
  clearTimeout(typing); await save('draft', text);
  const voice = conf.get('voice'), model = conf.get('model') || 'eleven_v4';
  const limit = Number(conf.get('modelMax')) || 5000;
  const chunks = chunkText(text, Math.min(2500, limit));
  // Trechos prontos ficam guardados: se algo falhar, a nova tentativa não cobra de novo.
  const old = await load('parts') || {};
  const id = c => `${voice}|${model}|${c}`;
  const parts = Object.fromEntries(chunks.filter(c => old[id(c)]).map(c => [id(c), old[id(c)]]));
  const purge = await load('purge') || { since: Math.floor(Date.now() / 1000) - 120, texts: [] };
  purge.texts = [...new Set([...purge.texts, ...chunks])];
  await save('purge', purge);
  try {
    await busy('Preparando a narração', 'Trecho', async (signal, step) => {
      let done = 0; step(0, chunks.length);
      await pool(chunks, PARALLEL, async c => {
        if (!parts[id(c)]) {
          const r = await eleven(`/v1/text-to-speech/${encodeURIComponent(voice)}?output_format=mp3_44100_128`,
            { method: 'POST', signal, body: JSON.stringify({ text: c, model_id: model, ...(model !== 'eleven_multilingual_v2' && { language_code: 'pt' }) }) });
          const { bytes, secs } = cleanMp3(await r.arrayBuffer());
          parts[id(c)] = { bytes, secs };
          await save('parts', parts);
        }
        step(++done, chunks.length);
      });
    });
    const list = chunks.map(c => parts[id(c)]);
    const rec = { blob: new Blob(list.map(p => p.bytes), { type: 'audio/mpeg' }), chunks, secs: list.map(p => p.secs), pos: 0 };
    await save('audio', rec);
    await drop('parts').catch(() => {}); await drop('draft').catch(() => {});
    $('text').value = '';
    open(rec);
  } catch (e) { fail(e, 'review'); }
};

// ---------- escuta ----------
let cur = null, marks = [], src = '';
function open(rec) {
  cur = rec; marks = [];
  let t = 0; const nodes = [];
  rec.chunks.forEach((c, i) => {
    const pars = c.split('\n\n');
    for (const p of pars) {                                                    // início de cada parágrafo, estimado pelo tamanho
      const el = document.createElement('p'); el.textContent = p; nodes.push(el);
      marks.push({ at: t, el }); t += rec.secs[i] * p.length / pars.reduce((a, x) => a + x.length, 0);
    }
  });
  $('script').replaceChildren(...nodes);
  if (src) URL.revokeObjectURL(src);
  audio.src = src = URL.createObjectURL(rec.blob);
  audio.addEventListener('loadedmetadata', () => { if (rec.pos) audio.currentTime = rec.pos; tick(); }, { once: true });
  audio.load(); setRate(Number(conf.get('rate')) || 1);
  if ('mediaSession' in navigator) navigator.mediaSession.metadata = new MediaMetadata({
    title: rec.chunks[0].slice(0, 60), artist: 'Ouvir livro', artwork: [{ src: new URL('./icon-512.png', location.href).href, sizes: '512x512', type: 'image/png' }] });
  say(''); show('listen'); tick();
}
const total = () => Number.isFinite(audio.duration) ? audio.duration : cur.secs.reduce((a, b) => a + b, 0);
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
async function forget() {
  await Promise.all(['draft', 'parts', 'audio'].map(drop));
  return purgeRemote();
}
async function finish(done) {
  cur = null; audio.pause(); audio.removeAttribute('src'); audio.load();
  if (src) { URL.revokeObjectURL(src); src = ''; }
  $('script').replaceChildren(); marks = [];
  if ('mediaSession' in navigator) navigator.mediaSession.metadata = null;
  show('capture');
  let remote;
  try { remote = await forget(); } catch { say('Não consegui apagar o áudio deste aparelho. Feche e abra o app e toque em “Apagar agora”.'); return; }
  say(done + (remote ? '' : ' Ainda falta apagar a cópia no histórico da ElevenLabs. Tento de novo quando você abrir o app.'));
}
// Apaga do histórico da ElevenLabs apenas os trechos criados por este app.
async function purgeRemote() {
  const p = await load('purge');
  if (!p) return true;
  try {
    const mine = new Set(p.texts); let after = '', more = true;
    const ids = [];
    while (more) {
      const h = await (await eleven(`/v1/history?page_size=100&date_after_unix=${p.since}` + (after && `&start_after_history_item_id=${encodeURIComponent(after)}`))).json();
      ids.push(...h.history.filter(x => mine.has(x.text)).map(x => x.history_item_id));
      after = h.last_history_item_id; more = h.has_more && !!after;
    }
    for (const id of ids) await eleven(`/v1/history/${encodeURIComponent(id)}`, { method: 'DELETE' });
    await drop('purge'); return true;
  } catch (e) { console.warn('histórico', e); return false; }
}

// ---------- ajustes ----------
let voices = [], models = [];
const sample = new Audio();
function openSettings(why = '') {
  $('elKey').value = conf.get('elKey'); $('anKey').value = conf.get('anKey');
  $('setMsg').textContent = why;
  if (!$('settings').open) $('settings').showModal();
  if (conf.get('elKey') && !voices.length) loadVoices();
}
$('openSettings').onclick = () => openSettings();
const isPt = v => /^(pt|portug)/i.test(v.labels?.language || '') || (v.verified_languages || []).some(l => /^pt/i.test(l.language));
async function loadVoices() {
  const key = $('elKey').value.trim();
  if (!key) { $('setMsg').textContent = 'Cole a chave primeiro.'; return; }
  $('setMsg').textContent = 'Conectando…'; $('loadVoices').disabled = true;
  try {
    const all = []; let token = '';
    do {
      const r = await (await eleven('/v2/voices?page_size=100' + (token && `&next_page_token=${encodeURIComponent(token)}`), {}, key)).json();
      all.push(...r.voices); token = r.has_more ? r.next_page_token : '';
    } while (token);
    const m = await (await eleven('/v1/models', {}, key)).json();
    voices = [...new Map(all.map(v => [v.voice_id, v])).values()].sort((a, b) => isPt(b) - isPt(a) || a.name.localeCompare(b.name));
    models = m.filter(x => x.can_do_text_to_speech && (x.languages || []).some(l => /^pt/i.test(l.language_id)));
    if (!voices.length || !models.length) throw new Error('A conta não tem nenhuma voz disponível para português.');
    conf.set('elKey', key);
    const pick = (sel, list, val, text, want) => {
      sel.replaceChildren(...list.map(x => new Option(text(x), val(x))));
      if (list.some(x => val(x) === want)) sel.value = want;
    };
    pick($('voice'), voices, v => v.voice_id, v => v.name + (isPt(v) ? ' (português)' : ''), conf.get('voice'));
    const best = ['eleven_v4', 'eleven_v3', 'eleven_multilingual_v2'].find(i => models.some(x => x.model_id === i));
    pick($('model'), models, x => x.model_id, x => x.name || x.model_id, conf.get('model') || best);
    keepVoice(); $('voiceBox').hidden = false;
    $('setMsg').textContent = voices.some(isPt) ? 'Conectado.' :
      'Conectado, mas nenhuma voz sua é de português. Adicione um narrador brasileiro na Voice Library da ElevenLabs e toque em Conectar de novo.';
  } catch (e) { $('setMsg').textContent = e instanceof TypeError ? 'Sem conexão com a ElevenLabs. Confira a internet.' : e.message; }
  finally { $('loadVoices').disabled = false; }
}
function keepVoice() {
  conf.set('voice', $('voice').value); conf.set('model', $('model').value);
  conf.set('modelMax', String(models.find(m => m.model_id === $('model').value)?.maximum_text_length_per_request || ''));
}
$('loadVoices').onclick = loadVoices;
$('voice').onchange = $('model').onchange = () => { sample.pause(); keepVoice(); };
$('preview').onclick = () => {
  const v = voices.find(x => x.voice_id === $('voice').value);
  const u = (v?.verified_languages || []).find(l => /^pt/i.test(l.language) && l.preview_url)?.preview_url || v?.preview_url;
  if (!u) { $('setMsg').textContent = 'Esta voz não tem amostra.'; return; }
  audio.pause(); sample.src = u; sample.play().catch(() => { $('setMsg').textContent = 'Não consegui tocar a amostra.'; });
};
$('settings').onclose = () => {
  sample.pause(); conf.set('anKey', $('anKey').value.trim());
  const k = $('elKey').value.trim();
  if (!k) { ['elKey', 'voice', 'model', 'modelMax'].forEach(x => conf.set(x, '')); voices = []; $('voiceBox').hidden = true; }
  else if (k !== conf.get('elKey')) say('A nova chave da ElevenLabs não foi testada. Abra Ajustes e toque em “Conectar e ver vozes”.');
};

// ---------- início ----------
navigator.storage?.persist?.().catch(() => {});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
{
  const [rec, draft, purge] = await Promise.all([load('audio'), load('draft'), load('purge')]);
  if (rec) open(rec);
  else if (draft) review(draft);
  else if (purge) purgeRemote();
}
