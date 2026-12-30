const { chromium, devices } = require('playwright'); const http = require('http'), fs = require('fs'), path = require('path'), assert = require('assert');
const { execFileSync } = require('child_process');
const root = path.join(__dirname, '../docs'), shots = process.env.SHOTS || '/tmp';
const types = { html:'text/html', js:'text/javascript', css:'text/css', png:'image/png', webmanifest:'application/manifest+json', gz:'application/gzip' };
const srv = http.createServer((q, r) => { let p = q.url.split('?')[0]; if (!p.startsWith('/ouvir-livro/')) { r.writeHead(404); return r.end(); } p = p.slice(12); if (p === '/') p = '/index.html'; const f = path.join(root, p);
  if (!fs.existsSync(f)) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': types[f.split('.').pop()] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r); });
(async () => {
  await new Promise(r => srv.listen(8123, r));
  const b = await chromium.launch();
  const mk = await b.newPage({ viewport: { width: 900, height: 1200 } });
  const pageShot = async (t, f) => { await mk.setContent(`<body style="margin:90px;font:30px/1.6 Georgia,serif;text-align:justify">${t}`); await mk.screenshot({ path: f }); return f; };
  const p1 = await pageShot('<p>A casa ficava no fim da rua, e ninguém sabia dizer quem morava ali. João parou diante do portão e respirou fundo.</p><p>Quando a porta se abriu, ele já não tinha certeza de querer</p>', shots + '/p1.png');
  const p2 = await pageShot('<p>entrar. A luz do corredor estava acesa.</p>', shots + '/p2.png');
  const mp3 = execFileSync('ffmpeg', ['-v','error','-f','lavfi','-i','sine=d=4','-ar','44100','-b:a','128k','-f','mp3','-']);
  const ctx = await b.newContext({ ...devices['iPhone 13'], defaultBrowserType: undefined });
  const pg = await ctx.newPage(); const errs = []; pg.on('pageerror', e => errs.push(e.message)); pg.on('console', m => m.type() === 'error' && errs.push(m.text()));
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
  let tts = [], deleted = [], failOnce = true, anthropic = 0;
  await ctx.route('https://api.elevenlabs.io/**', async r => { const q = r.request(), u = new URL(q.url()); const j = (o, status = 200) => r.fulfill({ status, headers: cors, json: o });
    if (q.method() === 'OPTIONS') return r.fulfill({ status: 200, headers: cors });
    if (q.headers()['xi-api-key'] !== 'boa') return j({ detail: { status: 'invalid_api_key', message: 'x' } }, 401);
    if (u.pathname === '/v2/voices') return j({ voices: [{ voice_id: 'a', name: 'Adam', labels: { language: 'en' } }, { voice_id: 'n', name: 'Narrador', labels: { language: 'pt' } }], has_more: false });
    if (u.pathname === '/v1/models') return j(['eleven_multilingual_v2', 'eleven_v4'].map(m => ({ model_id: m, name: m, can_do_text_to_speech: true, maximum_text_length_per_request: 10000, languages: [{ language_id: 'pt' }] })));
    if (u.pathname.startsWith('/v1/text-to-speech/')) { const d = q.postDataJSON(); if (d.text.includes('Segundo') && failOnce) { failOnce = false; return j({ detail: { status: 'quota_exceeded', message: '' } }, 401); } tts.push({ ...d, voice: u.pathname }); return r.fulfill({ headers: { ...cors, 'content-type': 'audio/mpeg' }, body: mp3 }); }
    if (u.pathname === '/v1/history') return j({ history: [...tts.map((t, i) => ({ history_item_id: 'h' + i, text: t.text })), { history_item_id: 'outro', text: 'não é meu' }], has_more: false });
    if (q.method() === 'DELETE') { deleted.push(u.pathname); return j({}); }
    return j({}, 404); });
  await ctx.route('https://api.anthropic.com/**', r => { if (r.request().method() === 'OPTIONS') return r.fulfill({ headers: cors }); anthropic++; const d = r.request().postDataJSON(); assert(d.messages[0].content[0].source.data.length > 1000);
    return r.fulfill({ headers: cors, json: { id: 'm', type: 'message', role: 'assistant', model: d.model, stop_reason: 'end_turn', content: [{ type: 'text', text: '<texto>Lido pelo Claude.</texto>' }], usage: {} } }); });
  await pg.goto('http://localhost:8123/ouvir-livro/'); await pg.waitForTimeout(400); await pg.screenshot({ path: shots + '/1-inicio.png' });
  // leitura local real
  await pg.setInputFiles('#files', [p1, p2]); await pg.waitForFunction(() => document.querySelectorAll('#pages li').length === 2 && !document.querySelector('#read').disabled);
  await pg.screenshot({ path: shots + '/2-paginas.png' });
  await pg.click('#read'); await pg.waitForFunction(() => !document.querySelector('#review').hidden || !document.querySelector('#msg').hidden, null, { timeout: 60000 });
  const text = await pg.inputValue('#text'); console.log('OCR:', JSON.stringify(text), await pg.textContent('#msg'));
  assert(/querer entrar\. A luz/.test(text), 'junção de páginas');
  await pg.screenshot({ path: shots + '/3-texto.png' });
  // ajustes
  await pg.click('#narrate'); await pg.fill('#elKey', 'ruim'); await pg.click('#loadVoices'); await pg.waitForFunction(() => /não aceitou/.test(document.querySelector('#setMsg').textContent));
  await pg.fill('#elKey', 'boa'); await pg.click('#loadVoices'); await pg.waitForSelector('#voiceBox:not([hidden])');
  assert.equal(await pg.inputValue('#voice'), 'n'); assert.equal(await pg.inputValue('#model'), 'eleven_v4');
  await pg.screenshot({ path: shots + '/4-ajustes.png' }); await pg.click('#saveSettings');
  // falha no meio e retomada sem cobrar de novo
  await pg.fill('#text', text + '\n\n' + 'Primeiro trecho longo. '.repeat(100) + '\n\n' + 'Segundo trecho. '.repeat(120));
  await pg.click('#narrate'); await pg.waitForFunction(() => /créditos/.test(document.querySelector('#msg').textContent)); await pg.waitForTimeout(500);
  const before = tts.length; await pg.click('#narrate'); await pg.waitForSelector('#listen:not([hidden])');
  console.log('trechos antes/depois', before, tts.length); assert.equal(new Set(tts.map(t => t.text)).size, tts.length, 'cobrou duas vezes');
  await pg.waitForFunction(() => document.querySelector('#audio').duration > 0);
  const dur = await pg.evaluate(() => document.querySelector('#audio').duration); console.log('duração', dur); assert(Math.abs(dur - 4 * tts.length) < .5);
  await pg.click('#play'); await pg.waitForTimeout(1500); await pg.click('#rate'); await pg.waitForTimeout(200); await pg.screenshot({ path: shots + '/5-player.png' });
  await pg.click('#play'); const pos = await pg.evaluate(() => document.querySelector('#audio').currentTime); assert(pos > .8); await pg.waitForTimeout(300);
  // reabrir retoma
  await pg.reload(); await pg.waitForSelector('#listen:not([hidden])'); await pg.waitForFunction(() => document.querySelector('#audio').currentTime > .8);
  // fim apaga tudo
  await pg.evaluate(() => { const a = document.querySelector('#audio'); a.currentTime = a.duration - .4; }); await pg.click('#play');
  await pg.waitForFunction(() => /^Fim/.test(document.querySelector('#msg').textContent)); 
  const left = await pg.evaluate(() => new Promise(r => { const q = indexedDB.open('ouvir-livro', 1); q.onsuccess = () => { const k = q.result.transaction('kv').objectStore('kv').getAllKeys(); k.onsuccess = () => r(k.result); }; }));
  console.log('fim:', await pg.textContent('#msg'), left, deleted); assert.deepEqual(left, []); assert.equal(deleted.length, tts.length); assert(!deleted.some(d => d.includes('outro')));
  // leitura pelo Claude
  await pg.click('#openSettings'); await pg.fill('#anKey', 'k'); await pg.click('#saveSettings');
  await pg.setInputFiles('#files', [p1]); await pg.click('#read'); await pg.waitForSelector('#review:not([hidden])'); assert.equal(await pg.inputValue('#text'), 'Lido pelo Claude.'); assert.equal(anthropic, 1);
  // cancelar volta à tela
  assert.equal(await pg.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  console.log('erros de console:', errs); await b.close(); srv.close(); console.log('OK');
})().catch(e => { console.error('FALHOU', e); process.exit(1); });
