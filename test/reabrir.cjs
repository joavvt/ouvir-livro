const { chromium, devices } = require('playwright'); const http = require('http'), fs = require('fs'), path = require('path'), assert = require('assert');
const root = path.join(__dirname, '../docs'), shots = process.env.SHOTS || '/tmp';
const types = { html:'text/html', js:'text/javascript', mjs:'text/javascript', wasm:'application/wasm', mp3:'audio/mpeg', css:'text/css', png:'image/png', webmanifest:'application/manifest+json', gz:'application/gzip' };
let fails = 0; const srv = http.createServer((q, r) => { if (q.url.includes('vocoder') && fails-- > 0) { r.writeHead(503); return r.end(); } let p = q.url.split('?')[0]; if (!p.startsWith('/ouvir-livro/')) { r.writeHead(404); return r.end(); } p = p.slice(12); if (p === '/') p = '/index.html'; const f = path.join(root, p);
  if (!fs.existsSync(f)) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': types[f.split('.').pop()] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r); });
(async () => {
  // Reabrir a parte durante o preparo não pode falhar, e a segunda narração aproveita a voz já aberta.
  await new Promise(r => srv.listen(8126, r));
  const b = await chromium.launch(), pg = await (await b.newContext({ ...devices['iPhone 13'], defaultBrowserType: undefined })).newPage(), errs = []; pg.on('pageerror', e => errs.push(e.message));
  await pg.goto('http://localhost:8126/ouvir-livro/'); await pg.waitForFunction(() => crossOriginIsolated, null, { timeout: 15000 }); await pg.waitForTimeout(400);
  await pg.click('#paste'); await pg.fill('#text', 'O Dr. Silva chegou às 14h30. ' + 'A casa estava vazia, e ele esperou na porta. '.repeat(9)); await pg.click('#narrate');
  await pg.waitForSelector('#listen:not([hidden])', { timeout: 60000 });
  // entra e sai da parte enquanto os trechos ficam prontos
  let n = 0; while (await pg.evaluate(() => !document.querySelector('#gen').hidden) && n < 60) { await pg.click('#shelfBtn'); await pg.click('.part'); await pg.waitForSelector('#listen:not([hidden])'); assert.equal(await pg.isVisible('#msg') && /Não consegui/.test(await pg.textContent('#msg')), false); await pg.waitForTimeout(120); n++; }
  await pg.waitForFunction(() => document.querySelector('#gen').hidden, null, { timeout: 30000 }); console.log('reaberturas', n, 'erros', errs, await pg.textContent('#left')); assert.deepEqual(errs, []);
  await pg.click('#shelfBtn'); await pg.click('#paste'); await pg.fill('#text', 'Outra página, bem curta. ' + 'O mar estava calmo naquela tarde de domingo. '.repeat(20)); await pg.waitForTimeout(3000);
  let t = Date.now(); await pg.click('#narrate'); await pg.waitForSelector('#listen:not([hidden])', { timeout: 30000 }); console.log('segunda parte: começa a tocar em', Date.now() - t, 'ms');
  await pg.waitForFunction(() => document.querySelector('#gen').hidden, null, { timeout: 60000 }); console.log('tudo pronto em', Date.now() - t, 'ms', await pg.textContent('#left'), await pg.evaluate(() => localStorage.getItem('ouvir-livro:speed')), errs); assert.deepEqual(errs, []);
  await b.close(); srv.close(); console.log('OK');
})().catch(e => { console.error('FALHOU', e); process.exit(1); });
