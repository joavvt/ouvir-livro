import test from 'node:test'; import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { joinPages, cleanOcr, pieces, cleanMp3 } from '../docs/lib.js';
test('junta páginas', () => {
  assert.equal(joinPages(['Ele cami-', 'nhou até a porta', 'e saiu.', 'Novo dia.']), 'Ele caminhou até a porta e saiu.\n\nNovo dia.');
});
test('limpa OCR', () => assert.equal(cleanOcr('Era uma ca-\nsa velha\nno alto.\n\n42\n\nFim.'), 'Era uma casa velha no alto.\n\nFim.'));
test('divide sem perder texto e dentro do limite', () => {
  const t = Array.from({ length: 40 }, (_, i) => `Frase número ${i} do livro, com vírgula! E outra? `.repeat(i % 7 + 1).trim()).join('\n\n') + '\n\n' + 'palavra '.repeat(900) + '\n\n' + 'x'.repeat(6000);
  const c = pieces(t, 1000).map(x => x.text);
  assert.ok(c.every(x => x.length <= 1000 && x.trim()));
  assert.equal(c.join('').replace(/\s/g, ''), t.replace(/\s/g, ''));
});
test('MP3 emendado tem a duração somada', () => {
  const mk = s => execFileSync('ffmpeg', ['-v','error','-f','lavfi','-i',`sine=d=${s}`,'-ar','44100','-b:a','128k','-f','mp3','-']);
  const a = cleanMp3(mk(3)), b = cleanMp3(mk(5));
  assert.ok(Math.abs(a.secs + b.secs - 8) < .2, String(a.secs + b.secs));
});
