const { chromium, devices } = require('playwright'); const http = require('http'), fs = require('fs'), path = require('path'), assert = require('assert');
const root = path.join(__dirname, '../docs'), shots = process.env.SHOTS || '/tmp';
const types = { html:'text/html', js:'text/javascript', mjs:'text/javascript', wasm:'application/wasm', mp3:'audio/mpeg', css:'text/css', png:'image/png', webmanifest:'application/manifest+json', gz:'application/gzip' };
let fails = 2; const srv = http.createServer((q, r) => { if (q.url.includes('vocoder') && fails-- > 0) { r.writeHead(503); return r.end(); } let p = q.url.split('?')[0]; if (!p.startsWith('/ouvir-livro/')) { r.writeHead(404); return r.end(); } p = p.slice(12); if (p === '/') p = '/index.html'; const f = path.join(root, p);
  if (!fs.existsSync(f)) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': types[f.split('.').pop()] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r); });
(async () => {
  await new Promise(r => srv.listen(8124, r));
  const b = await chromium.launch(), ctx = await b.newContext({ ...devices['iPhone 13'], defaultBrowserType: undefined });
  const pg = await ctx.newPage(), errs = [], outside = []; pg.on('pageerror', e => errs.push(e.message)); pg.on('console', m => m.type() === 'error' && errs.push(m.text()));
  pg.on('request', r => { if (!/^(blob:|data:|http:\/\/localhost)/.test(r.url())) outside.push(r.url()); });
  const shot = n => pg.screenshot({ path: `${shots}/${n}.png` }), T0 = Date.now(), log = (...a) => console.log(((Date.now() - T0) / 1000).toFixed(1) + 's', ...a);
  const db = (mode, fn) => pg.evaluate(`new Promise((ok, no) => { const q = indexedDB.open('ouvir-livro', 1); q.onsuccess = () => { const t = q.result.transaction('kv', '${mode}'), r = (${fn})(t.objectStore('kv')); t.oncomplete = () => { q.result.close(); ok(Array.isArray(r?.result) ? r.result.map(x => x instanceof Uint8Array ? [...x] : x) : 0); }; t.onerror = () => no(t.error); }; })`);
  await pg.goto('http://localhost:8124/ouvir-livro/'); await pg.waitForFunction(() => crossOriginIsolated, null, { timeout: 15000 }); await pg.waitForTimeout(400);
  // colar arruma o texto
  await pg.click('#paste');
  const raw = 'A casa ficava no fim da rua, e ninguém sabia di-\nzer quem morava ali. João parou diante do portão e\nrespirou fundo.\n“Você demorou”, disse ela, com 23 anos de atraso.\n""Eu prometi"", respondeu ele, e entrou.\nA luz do corredor estava acesa, e o silêncio pare-\ncia esperar por ele. Lá fora, a chuva começava a cair\nsobre os telhados, e ninguém saberia explicar por\nque aquele som trazia tanta saudade.';
  await pg.evaluate(t => { const d = new DataTransfer(); d.setData('text/plain', t); document.querySelector('#text').dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true })); }, raw);
  const text = await pg.inputValue('#text'); log(JSON.stringify(text)); assert(/dizer quem/.test(text) && /\n\n"Eu prometi", respondeu/.test(text) && !/""/.test(text)); await shot('b1-colado');
  // toca antes de terminar o preparo
  const st = () => pg.evaluate(() => { const a = document.querySelector('#audio'); return { t: a.currentTime, d: a.duration, p: a.paused, gen: !document.querySelector('#gen').hidden, note: document.querySelector('#genNote').textContent, now: document.querySelector('#now').textContent }; });
  await pg.click('#narrate'); await pg.waitForSelector('#listen:not([hidden])', { timeout: 60000 }); await pg.waitForFunction(() => document.querySelector('#audio').duration > 0);
  let s = await st(); log('1º trecho pronto', s); assert(s.gen, 'ainda preparando ao começar'); await pg.click('#play'); await pg.waitForTimeout(700); await shot('b2-ouvindo');
  // força chegar ao fim do que está carregado: deve seguir sozinho no trecho seguinte
  const first = s.d; await pg.evaluate(() => { const a = document.querySelector('#audio'); a.currentTime = a.duration - .3; });
  await pg.waitForFunction(d => { const a = document.querySelector('#audio'); return a.duration > d + 1 && a.currentTime > d && !a.paused; }, first, { timeout: 40000 }); log('seguiu sozinho', await st());
  // sair no meio e reabrir continua do mesmo ponto
  await pg.click('#shelfBtn'); await pg.waitForTimeout(200); await shot('b3-partes'); assert.equal(await pg.locator('#recs li').count(), 1);
  await pg.reload(); await pg.waitForSelector('#capture:not([hidden])'); await pg.click('.part'); await pg.waitForSelector('#listen:not([hidden])');
  await pg.waitForFunction(d => document.querySelector('#audio').currentTime > d - .5, first); await pg.waitForFunction(() => document.querySelector('#gen').hidden, null, { timeout: 40000 }); log('preparo completo', await st());
  await pg.click('#play'); await pg.waitForTimeout(500);
  const bytes = await db('readonly', s => s.getAll(IDBKeyRange.bound('c:', 'c;'))); log('trechos', bytes.length);
  fs.writeFileSync(shots + '/final.mp3', Buffer.concat(bytes.map(x => Buffer.from(x))));
  // fim: continua guardada
  await pg.evaluate(() => { const a = document.querySelector('#audio'); a.currentTime = a.duration - .3; }); await pg.waitForFunction(() => /^Fim/.test(document.querySelector('#msg').textContent)); await shot('b4-fim');
  s = await st(); assert(s.p && s.now === '0:00', 'volta ao começo');
  // limite de 5 e texto que não se perde
  await pg.click('#shelfBtn');
  await db('readwrite', s => { for (let i = 0; i < 4; i++) s.put({ id: 'a' + i, list: [{ text: `Parte antiga ${i}, com um começo de frase comprido`, par: 0, pause: 0 }], voice: 5, steps: 5, secs: [2], pos: 0 }, 'p:a' + i); for (let i = 0; i < 4; i++) s.put(new Uint8Array(9), `c:a${i}:00000`); });
  await pg.reload(); await pg.waitForFunction(() => document.querySelectorAll('#recs li').length === 5);
  await pg.click('#paste'); await pg.fill('#text', 'Um texto novo.'); await pg.click('#narrate'); await pg.waitForSelector('#resume:not([hidden])'); log(await pg.textContent('#msg')); await shot('b5-limite');
  await pg.locator('#recs li').first().locator('.quiet').click(); await pg.locator('#recs li').first().locator('.quiet').click(); await pg.waitForFunction(() => document.querySelectorAll('#recs li').length === 4);
  assert(!(await db('readonly', s => s.getAllKeys())).some(k => k.includes('a0')), 'apagou o áudio também');
  await pg.click('#resume'); assert.equal(await pg.inputValue('#text'), 'Um texto novo.');
  // cancelar devolve o texto
  await pg.click('#narrate'); await pg.waitForSelector('#busy:not([hidden])'); await pg.click('#cancel'); await pg.waitForSelector('#review:not([hidden])'); assert.equal(await pg.inputValue('#text'), 'Um texto novo.');
  await pg.click('#back'); await pg.click('#back'); await pg.waitForSelector('#capture:not([hidden])'); assert.equal(await pg.locator('#recs li').count(), 4);
  // reabrir uma parte que nem começou não apaga outro texto em andamento
  await db('readwrite', s => { s.put({ id: 'z', src: 'Oi, tudo bem?', list: [{ text: 'Oi, tudo bem?', par: 0, pause: 0 }], voice: 5, steps: 5, secs: [], pos: 0 }, 'p:z'); s.put('Rascunho importante.', 'draft'); });
  await pg.reload(); await pg.waitForSelector('#capture:not([hidden])'); await pg.locator('.part').last().click(); await pg.waitForSelector('#listen:not([hidden])', { timeout: 30000 });
  await pg.selectOption('#rate', '1.4'); assert.equal(await pg.evaluate(() => document.querySelector('#audio').playbackRate), 1.4); await shot('b6-velocidade');
  await pg.click('#shelfBtn'); await pg.click('#resume'); assert.equal(await pg.inputValue('#text'), 'Rascunho importante.'); await pg.click('#back'); await pg.click('#back');
  await pg.locator('#recs li').last().locator('.quiet').click(); await pg.locator('#recs li').last().locator('.quiet').click(); await pg.waitForFunction(() => document.querySelectorAll('#recs li').length === 4);
  // áudio da versão anterior é aproveitado
  await db('readwrite', s => { s.put({ blob: new Blob([new Uint8Array(20)], { type: 'audio/mpeg' }), pars: [{ text: 'Áudio antigo.', secs: 3 }, { text: 'Fim.', secs: 1 }], pos: 0 }, 'audio'); });
  await pg.reload(); await pg.waitForFunction(() => document.querySelectorAll('#recs li').length === 5); assert(!(await db('readonly', s => s.getAllKeys())).includes('audio'));
  assert(fails < 0, 'tentou de novo'); assert.deepEqual(outside, [], 'nada saiu do aparelho'); assert.equal(await pg.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await pg.addInitScript(() => { if (!sessionStorage.getItem('queda')) { sessionStorage.setItem('queda', '1'); localStorage.setItem('ouvir-livro:abrindo', '1'); } }); await pg.reload(); await pg.waitForFunction(() => /fechou enquanto/.test(document.querySelector('#msg').textContent)); assert.equal(await pg.evaluate(() => localStorage.getItem('ouvir-livro:abrindo')), null);
  await pg.click('#openSettings'); log(await pg.textContent('#setMsg')); log('erros de console:', errs.filter(e => !/503/.test(e))); await b.close(); srv.close(); console.log('OK');
})().catch(e => { console.error('FALHOU', e); process.exit(1); });
