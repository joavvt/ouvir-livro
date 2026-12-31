import test from 'node:test'; import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { joinPages, cleanOcr, cleanPaste, pieces, cleanMp3 } from '../docs/lib.js';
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
test('arruma texto colado', () => {
  const t = 'CAPÍTULO 3\nA casa ficava no fim da rua, e ninguém sabia di-\nzer quem morava ali. João parou diante do portão e\nrespirou fundo.\n“Você demorou”, disse ela. ‘’Achei que não viria.‘’\n""Eu prometi"", respondeu.\n— E veio.\n\n42\n\nA chuva caía, e a gota d’água batia no telhado velho.';
  const r = cleanPaste(t);
  assert.equal(r, 'CAPÍTULO 3\n\nA casa ficava no fim da rua, e ninguém sabia dizer quem morava ali. João parou diante do portão e respirou fundo.\n\n"Você demorou", disse ela. "Achei que não viria."\n\n"Eu prometi", respondeu.\n\n— E veio.\n\nA chuva caía, e a gota d\'água batia no telhado velho.');
  assert.equal(cleanPaste(r), r);
});
test('colar mantém parágrafos inteiros e junta frase cortada por linha vazia', () => {
  const a = 'Frase longa de um parágrafo inteiro que veio sem quebras no meio dela. '.repeat(4).trim();
  assert.equal(cleanPaste(a + '\n' + a), a + '\n\n' + a);
  assert.equal(cleanPaste('Ele saiu de casa\n\ne foi embora.'), 'Ele saiu de casa e foi embora.');
});
