import test from 'node:test'; import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { joinPages, cleanOcr, cleanPaste, pieces, speakable, words, cleanMp3 } from '../docs/lib.js';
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
test('lê por extenso', () => {
  for (const [a, b] of Object.entries({
    'Em 1984, com 23 anos, chegou às 14h30.': 'Em mil novecentos e oitenta e quatro, com vinte e três anos, chegou às quatorze horas e trinta.',
    'O Dr. Silva pagou R$ 1.250,00 no 2º andar.': 'O doutor Silva pagou mil duzentos e cinquenta reais no segundo andar.',
    'CAPÍTULO XII': 'Capítulo doze', 'No século XX, Dom Pedro II e D. Pedro I.': 'No século vinte, Dom Pedro segundo e Dom Pedro primeiro.',
    'A Sra. Lima trouxe pão, leite etc. e saiu.': 'A senhora Lima trouxe pão, leite etcétera e saiu.',
    'Leu 2 páginas em 2 dias.': 'Leu duas páginas em dois dias.', 'Subiu 3,5% e andou 10 km.': 'Subiu três vírgula cinco por cento e andou dez quilômetros.',
    'Em 12/03/2001 fez 1 ano.': 'Em doze de março de dois mil e um fez um ano.', 'Eram 200 mulheres.': 'Eram duzentas mulheres.', 'A guerra (1914-1918) acabou.': 'A guerra (mil novecentos e quatorze a mil novecentos e dezoito) acabou.',
    'Ele vive em mil lugares; a ONU riu.': 'Ele vive em mil lugares; a ONU riu.', 'Custou R$ 0,50.': 'Custou cinquenta centavos.', 'Ela chegou à 1h.': 'Ela chegou à uma hora.', 'Luís XIV e Maria I.': 'Luís quatorze e Maria I.',
    'Eram 1.000.000 de pessoas, 100 delas ali.': 'Eram um milhão de pessoas, cem delas ali.', 'O agente 007 riu.': 'O agente zero zero sete riu.' }))
    assert.equal(speakable(a), b);
  assert.equal(words(2_345_678), 'dois milhões trezentos e quarenta e cinco mil seiscentos e setenta e oito');
});
test('não corta em Dr. nem em 1.250', () => {
  const t = ('O Dr. Silva pagou 1.250 moedas ao Sr. Lima ' .repeat(12)).trim() + '.';
  assert.ok(pieces(t, 60).every(p => !/(Dr|Sr|1)\.$/.test(p.text)));
});
