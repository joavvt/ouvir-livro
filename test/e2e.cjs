const { chromium, devices } = require('playwright'); const http = require('http'), fs = require('fs'), path = require('path'), assert = require('assert');
const root = path.join(__dirname, '../docs'), shots = process.env.SHOTS || '/tmp';
const types = { html:'text/html', js:'text/javascript', mjs:'text/javascript', wasm:'application/wasm', mp3:'audio/mpeg', css:'text/css', png:'image/png', webmanifest:'application/manifest+json', gz:'application/gzip' };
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
  const ctx = await b.newContext({ ...devices['iPhone 13'], defaultBrowserType: undefined });
  const pg = await ctx.newPage(); const errs = []; pg.on('pageerror', e => errs.push(e.message)); pg.on('console', m => m.type() === 'error' && errs.push(m.text()));
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
  let anthropic = 0; const outside = []; pg.on('request', r => { if (!/^(blob:|data:|http:\/\/localhost)/.test(r.url())) outside.push(r.url()); });
  await ctx.route('https://api.anthropic.com/**', r => { if (r.request().method() === 'OPTIONS') return r.fulfill({ headers: cors }); anthropic++; const d = r.request().postDataJSON(); assert(d.messages[0].content[0].source.data.length > 1000);
    return r.fulfill({ headers: cors, json: { id: 'm', type: 'message', role: 'assistant', model: d.model, stop_reason: 'end_turn', content: [{ type: 'text', text: '<texto>Lido pelo Claude.</texto>' }], usage: {} } }); });
  await pg.goto('http://localhost:8123/ouvir-livro/'); await pg.waitForFunction(() => crossOriginIsolated, null, { timeout: 15000 }); await pg.waitForTimeout(500); await pg.screenshot({ path: shots + '/1-inicio.png' });
  // leitura local real
  await pg.setInputFiles('#files', [p1, p2]); await pg.waitForFunction(() => document.querySelectorAll('#pages li').length === 2 && !document.querySelector('#read').disabled);
  await pg.screenshot({ path: shots + '/2-paginas.png' });
  await pg.click('#read'); await pg.waitForFunction(() => !document.querySelector('#review').hidden || !document.querySelector('#msg').hidden, null, { timeout: 60000 });
  const text = await pg.inputValue('#text'); console.log('OCR:', JSON.stringify(text), await pg.textContent('#msg'));
  assert(/querer entrar\. A luz/.test(text), 'junção de páginas');
  await pg.screenshot({ path: shots + '/3-texto.png' });
  // ajustes
  await pg.click('#openSettings'); await pg.selectOption('#voice', '6'); await pg.click('#preview'); await pg.waitForTimeout(400); assert.equal(await pg.textContent('#setMsg'), '');
  await pg.selectOption('#steps', '5'); await pg.screenshot({ path: shots + '/4-ajustes.png' }); await pg.click('#saveSettings');
  assert.equal(await pg.evaluate(() => crossOriginIsolated), true, 'vários núcleos');
  assert.deepEqual(outside, [], 'nada saiu do aparelho');
  await pg.click('#back'); await pg.click('#back');
  // leitura pelo Claude
  await pg.click('#openSettings'); await pg.click('summary'); await pg.fill('#anKey', 'k'); await pg.click('#saveSettings');
  await pg.setInputFiles('#files', [p1]); await pg.click('#read'); await pg.waitForSelector('#review:not([hidden])'); assert.equal(await pg.inputValue('#text'), 'Lido pelo Claude.'); assert.equal(anthropic, 1);
  // cancelar volta à tela
  assert.equal(await pg.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  console.log('erros de console:', errs); await b.close(); srv.close(); console.log('OK');
})().catch(e => { console.error('FALHOU', e); process.exit(1); });
