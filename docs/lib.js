// Funções puras: texto e MP3. Sem rede e sem tela, para poder testar.

export function joinPages(pages) {
  let out = '';
  for (const raw of pages) {
    const p = raw.trim();
    if (!p) continue;
    if (!out) { out = p; continue; }
    const lower = /^\p{Ll}/u.test(p);
    if (lower && /\p{L}[-\u00AD]$/u.test(out)) out = out.slice(0, -1) + p;       // palavra cortada na virada
    else if (/[.!?…:;"”»)]$/.test(out) && !lower) out += '\n\n' + p;
    else out += ' ' + p;                                                         // frase continua na outra página
  }
  return out;
}

// O Tesseract devolve uma quebra por linha impressa; aqui viram parágrafos.
export function cleanOcr(text) {
  return text.replace(/\r/g, '').split(/\n\s*\n/).map(par => {
    const lines = par.split('\n').map(l => l.trim()).filter(Boolean);
    return lines.reduce((a, l) =>
      !a ? l : /\p{L}[-\u00AD]$/u.test(a) && /^\p{Ll}/u.test(l) ? a.slice(0, -1) + l : a + ' ' + l, '');
  }).filter(p => p && !/^\d{1,4}$/.test(p)).join('\n\n');
}

// Texto colado (do iPhone, por exemplo) costuma vir com uma quebra por linha impressa e aspas repetidas.
// Aqui as linhas voltam a ser parágrafos e cada fala fica no seu.
export function cleanPaste(text) {
  const t = text.replace(/\r\n?|[\u2028\u2029]/g, '\n').replace(/[\u00a0\u2000-\u200a\t]/g, ' ').replace(/[\u200b-\u200f\ufeff]/g, '')
    .replace(/[“”„‟«»″]/g, '"').replace(/[‘’‚‛′´`]/g, "'").replace(/'*"["']*|'{2,}/g, '"');
  const lines = t.split('\n').map(l => l.replace(/ +/g, ' ').trim());
  const sizes = lines.filter(Boolean).map(l => l.length).sort((a, b) => a - b), width = sizes[Math.floor(sizes.length * .8)] || 0;
  const out = []; let gap = false, last = '';
  for (const l of lines) {
    if (!l || /^[-–—\s]*\d{1,4}[-–—\s]*$/.test(l)) { gap = true; continue; }    // vazia ou número de página
    const lower = /^\p{Ll}/u.test(l), ended = /[.!?…:]["')\]]*$/.test(last);
    const title = /\p{L}/u.test(last) && last.length < 60 && last === last.toUpperCase() || /^cap[ií]tulo\b.{0,40}$/i.test(last);
    const cut = /\p{L}[-\u00ad]$/u.test(last) && lower;
    const fresh = !last || !cut && (title || (gap ? !lower || ended : ended && (/^[-–—"]/.test(l) || width > 140 || last.length < width * .8)));
    if (fresh) out.push(l); else out[out.length - 1] = cut ? out.at(-1).slice(0, -1) + l : out.at(-1) + ' ' + l;
    last = l; gap = false;
  }
  return out.join('\n\n').replace(/\u00ad/g, '');
}

function splitLong(s, max) {
  if (s.length <= max) return [s];
  const out = [];
  let cur = '';
  for (let piece of s.match(/[^.!?…]+[.!?…]*["”»)]*\s*|[.!?…]+\s*/g) || [s]) {
    while (piece.length > max) {                                                 // frase maior que o limite
      if (cur) { out.push(cur.trim()); cur = ''; }
      let cut = piece.lastIndexOf(' ', max);
      if (cut < max / 2) cut = max;
      out.push(piece.slice(0, cut).trim());
      piece = piece.slice(cut).trimStart();
    }
    if (cur.length + piece.length > max) { out.push(cur.trim()); cur = ''; }
    cur += piece;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

// Pedaços curtos para a voz (os primeiros ainda menores, para começar a tocar logo), com a pausa que vem depois de cada um. `par` é o número do parágrafo.
export function pieces(text, max = 300) {
  return text.split(/\n\s*\n/).map(p => p.replace(/\s+/g, ' ').trim()).filter(p => /[\p{L}\p{N}]/u.test(p)).flatMap((p, par) => {
    const s = splitLong(p, par ? max : Math.min(max, 140)).filter(x => /[\p{L}\p{N}]/u.test(x));
    return s.map((t, i) => ({ text: t, par, pause: i === s.length - 1 ? .65 : .25 }));
  });
}

const RATES = { 3: [0,32,40,48,56,64,80,96,112,128,160,192,224,256,320], 2: [0,8,16,24,32,40,48,56,64,80,96,112,128,144,160] };
const HZ = { 3: [44100,48000,32000], 2: [22050,24000,16000], 0: [11025,12000,8000] };

function frame(b, i) {
  if (b[i] !== 0xff || (b[i + 1] & 0xe0) !== 0xe0) return null;
  const v = (b[i + 1] >> 3) & 3, layer = (b[i + 1] >> 1) & 3;
  if (v === 1 || layer !== 1) return null;
  const kbps = RATES[v === 3 ? 3 : 2][b[i + 2] >> 4], hz = HZ[v][(b[i + 2] >> 2) & 3];
  if (!kbps || !hz) return null;
  const samples = v === 3 ? 1152 : 576;
  return { size: Math.floor(samples / 8 * kbps * 1000 / hz) + ((b[i + 2] >> 1) & 1), secs: samples / hz };
}

// Tira etiquetas e o quadro "Xing/Info" (que informa a duração só daquele trecho),
// para os trechos virarem um único MP3 com duração e avanço corretos.
export function cleanMp3(buf) {
  const b = new Uint8Array(buf);
  let i = 0, end = b.length, secs = 0;
  if (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) i = 10 + (b[6] << 21 | b[7] << 14 | b[8] << 7 | b[9]);
  if (end > 128 && b[end - 128] === 0x54 && b[end - 127] === 0x41 && b[end - 126] === 0x47) end -= 128;
  while (i < end && !frame(b, i)) i++;
  const first = frame(b, i);
  if (!first) throw new Error('O serviço de voz não devolveu um MP3 válido.');
  const head = String.fromCharCode(...b.subarray(i, i + 48));
  if (/Xing|Info/.test(head)) i += first.size;
  for (let j = i, f; j < end && (f = frame(b, j)); j += f.size) secs += f.secs;
  return { bytes: b.slice(i, end), secs };
}

export const clock = s => {
  s = Math.max(0, Math.floor(s || 0));
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`;
};
