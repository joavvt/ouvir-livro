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

// ---------- como se fala: números, valores, horas, romanos e abreviações por extenso ----------
const U = ['zero', 'um', 'dois', 'três', 'quatro', 'cinco', 'seis', 'sete', 'oito', 'nove', 'dez', 'onze', 'doze', 'treze', 'quatorze', 'quinze', 'dezesseis', 'dezessete', 'dezoito', 'dezenove'];
const D = ['', '', 'vinte', 'trinta', 'quarenta', 'cinquenta', 'sessenta', 'setenta', 'oitenta', 'noventa'];
const C = ['', 'cento', 'duzentos', 'trezentos', 'quatrocentos', 'quinhentos', 'seiscentos', 'setecentos', 'oitocentos', 'novecentos'];
const O1 = ['', 'primeiro', 'segundo', 'terceiro', 'quarto', 'quinto', 'sexto', 'sétimo', 'oitavo', 'nono'];
const O10 = ['', 'décimo', 'vigésimo', 'trigésimo', 'quadragésimo', 'quinquagésimo', 'sexagésimo', 'septuagésimo', 'octogésimo', 'nonagésimo'];
function small(n, f) {
  if (n === 100) return 'cem';
  const c = Math.floor(n / 100), r = n % 100, out = [];
  if (c) out.push(f && c > 1 ? C[c].replace(/os$/, 'as') : C[c]);
  if (r && r < 20) out.push(f && r < 3 ? ['', 'uma', 'duas'][r] : U[r]);
  else if (r) { out.push(D[Math.floor(r / 10)]); if (r % 10) out.push(f && r % 10 < 3 ? ['', 'uma', 'duas'][r % 10] : U[r % 10]); }
  return out.join(' e ');
}
export function words(n, f = false) {
  if (!n) return U[0];
  if (n >= 1e12) return [...String(n)].map(d => U[d]).join(' ');
  const g = [[1e9, 'bilhão', 'bilhões'], [1e6, 'milhão', 'milhões'], [1e3, 'mil', 'mil'], [1, '', '']].map(([v, one, many]) => {
    const k = Math.floor(n / v) % 1000; return k && { k, v, t: v === 1 ? small(k, f) : v === 1e3 && k === 1 ? 'mil' : `${small(k, v === 1e3 && f)} ${k === 1 ? one : many}` };
  }).filter(Boolean);
  return g.map((x, i) => (i ? i === g.length - 1 && (x.k < 100 || x.k % 100 === 0) ? ' e ' : ' ' : '') + x.t).join('');
}
export function ordinal(n, f) {
  if (n < 1 || n > 99) return words(n, f);
  return [O10[Math.floor(n / 10)], O1[n % 10]].filter(Boolean).map(w => f ? w.replace(/o$/, 'a') : w).join(' ');
}
const roman = s => {
  const v = { I: 1, V: 5, X: 10, L: 50, C: 100 }; let n = 0;
  if (!/^(?:C{0,3})(?:XC|XL|L?X{0,3})(?:IX|IV|V?I{0,3})$/.test(s) || !s) return 0;
  for (let i = 0; i < s.length; i++) n += v[s[i]] < (v[s[i + 1]] || 0) ? -v[s[i]] : v[s[i]];
  return n;
};
const ABBR = { 'Dr': 'doutor', 'Dra': 'doutora', 'Drs': 'doutores', 'Sr': 'senhor', 'Sra': 'senhora', 'Srs': 'senhores', 'Sras': 'senhoras', 'Srta': 'senhorita', 'Prof': 'professor', 'Profa': 'professora',
  'Exmo': 'excelentíssimo', 'Exma': 'excelentíssima', 'Av': 'avenida', 'pág': 'página', 'págs': 'páginas', 'vol': 'volume', 'cap': 'capítulo', 'séc': 'século', 'Sto': 'santo', 'Sta': 'santa', 'Cel': 'coronel', 'Gen': 'general', 'Cia': 'companhia', 'ex': 'exemplo' };
const AB = new RegExp(`(?<![\\p{L}\\p{N}])(${Object.keys(ABBR).filter(k => k !== 'ex').join('|')})\\.(?=\\s*[\\p{L}\\p{N}])`, 'gu');
const UNIT = { km: ['quilômetro', 'quilômetros'], kg: ['quilo', 'quilos'], cm: ['centímetro', 'centímetros'], mm: ['milímetro', 'milímetros'], m: ['metro', 'metros'], g: ['grama', 'gramas'], l: ['litro', 'litros'], ml: ['mililitro', 'mililitros'], min: ['minuto', 'minutos'] };
const MONTH = ['', 'janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const num = s => Number(s.replace(/\./g, ''));
const N = '\\d{1,3}(?:\\.\\d{3})+|\\d+';
const re = (s, f = 'gu') => new RegExp(s, f);
// A palavra seguinte decide entre "dois" e "duas".
const fem = w => !!w && /(?:as|a|ções|sões|dades|agens|vezes|mulheres|mães|noites|tardes|partes|flores|vozes|luzes)$/i.test(w) && !/^(?:dias?|mapas?|problemas?|sistemas?|temas?|poemas?|planetas?|gramas?|quilogramas?|para|pela|pelas|a|as|da|das|na|nas|à|às|ela|elas|era|mas|cada|toda|todas|estava|tinha|havia|ficava)$/i.test(w);
export function speakable(text) {
  let t = text;
  t = t.replace(/(?<!\p{L})cap\.(?=\s+[IVXLC\d])/giu, 'Capítulo').replace(/(?<!\p{L})(cap[ií]tulo|parte|livro|volume|tomo|ato|cena|canto|s[ée]culo|s[ée]c\.|cap\.|vol\.)\s+([IVXLC]+)(?!\p{L})/giu, (m, k, r) => { const n = r === r.toUpperCase() && roman(r); return n ? `${k} ${/^s/i.test(k) && n < 10 ? ordinal(n) : words(n)}` : m; });
  t = t.replace(/(?<!\p{L})(\p{Lu}\p{Ll}{2,})\s+([IVX]{2,})(?!\p{L})/gu, (m, k, r) => { const n = roman(r); return n ? `${k} ${n <= 10 ? ordinal(n, /a$/.test(k)) : words(n)}` : m; });
  t = t.replace(/(?<!\p{L})(D\.|Dom|Dona|Papa|Rei|Rainha)\s+(\p{Lu}\p{Ll}+)\s+([IVX])(?!\p{L})/gu, (m, a, k, r) => `${a} ${k} ${ordinal(roman(r), /a$/.test(k))}`);
  const caps = text.replace(/[^\p{L}]/gu, '');                                     // título todo em maiúsculas seria soletrado
  if (caps.length > 5 && text.match(/\p{Lu}/gu)?.length > caps.length * .7) t = t.toLowerCase().replace(/(^|[.!?]\s+)(\p{L})/gu, (m, a, b) => a + b.toUpperCase());
  t = t.replace(/(?<!\p{L})p\.\s*ex\./giu, 'por exemplo').replace(/(?<!\p{L})etc\.?(?=$|\s*["')\]]*$|\s+["']?\p{Lu})/gu, 'etcétera.').replace(/(?<!\p{L})etc\.?(?!\p{L})/gu, 'etcétera')
    .replace(/(?<!\p{L})a\.\s?C\./gu, 'antes de Cristo').replace(/(?<!\p{L})d\.\s?C\./gu, 'depois de Cristo').replace(/(?<!\p{L})D\.\s(?=(\p{Lu}\p{L}*))/gu, (m, w) => /a$/.test(w) ? 'Dona ' : 'Dom ')
    .replace(/(?<!\p{L})n[º°]\.?\s*(?=\d)/gu, 'número ').replace(/(?<!\p{L})p\.\s*(?=\d)/gu, 'página ').replace(AB, (m, k) => ABBR[k] + ' ').replace(/ {2,}/g, ' ');
  t = t.replace(re(`R\\$\\s*(${N})(?:,(\\d{2}))?(?:\\s+(mil|milhão|milhões|bilhão|bilhões))?(?!\\p{L})`), (m, a, c, big) => {
    const n = num(a), k = Number(c || 0); if (big) return `${words(n)}${c ? ' vírgula ' + words(k) : ''} ${big}${big === 'mil' ? ' reais' : ' de reais'}`;
    const real = n ? `${words(n)} ${n >= 1e6 && n % 1e6 === 0 ? 'de ' : ''}${n === 1 ? 'real' : 'reais'}` : '', cent = k ? `${words(k)} ${k === 1 ? 'centavo' : 'centavos'}` : '';
    return [real, cent].filter(Boolean).join(' e ') || 'zero reais'; });
  t = t.replace(/(?<![\d/])(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})(?![\d/])/g, (m, d, mo, y) => +mo > 0 && +mo < 13 && +d > 0 && +d < 32 ? `${+d === 1 ? 'primeiro' : words(+d)} de ${MONTH[+mo]} de ${words(+y)}` : m);
  t = t.replace(/(?<![\d.,])([01]?\d|2[0-3])(?:h|:)([0-5]\d)(?:min)?(?![\d\p{L}])/gu, (m, h, i) => `${words(+h, true)} ${+h === 1 ? 'hora' : 'horas'}${+i ? ' e ' + words(+i) : ''}`)
    .replace(/(?<![\d.,])([01]?\d|2[0-3])h(?!\p{L})/gu, (m, h) => `${words(+h, true)} ${+h === 1 ? 'hora' : 'horas'}`);
  t = t.replace(/(\d+)\s?([ºª°])(?!\s?C)/g, (m, n, g) => ordinal(+n, g === 'ª')).replace(/(\d)\s?°\s?C(?!\p{L})/gu, '$1 graus');
  t = t.replace(/(?<!\d)(1\d{3}|20\d{2})\s?[-–]\s?(1\d{3}|20\d{2})(?!\d)/g, '$1 a $2');
  t = t.replace(re(`(?<![\\d\\p{L}])(${N})(?:,(\\d+))?(\\s?%)?(?:(\\s?)(km|kg|cm|mm|ml|min|m|g|l)(?![\\p{L}\\d]))?(?![\\d])(?=(?:\\s+(\\p{L}+))?)`), (m, a, dec, pct, sp, unit, next) => {
    const n = num(a); if (a.length > 1 && a[0] === '0') return [...a].map(d => U[d]).join(' ') + (unit ? sp + unit : '');
    let w = words(n, !dec && !pct && !unit && fem(next));
    if (dec) w += ' vírgula ' + (dec[0] === '0' || dec.length > 2 ? [...dec].map(d => U[d]).join(' ') : words(+dec));
    return w + (pct ? ' por cento' : '') + (unit ? ' ' + UNIT[unit][n === 1 && !dec ? 0 : 1] : ''); });
  return t.replace(/\s*&\s*/g, ' e ').replace(/ {2,}/g, ' ').trim();
}

// Pontos que não terminam frase (Dr., 1.250) não podem virar corte.
const guard = s => s.replace(AB, m => m.replace('.', '\u0001')).replace(/(\d)\.(?=\d)/g, '$1\u0001').replace(/(?<!\p{L})(D|p|a|d)\.(?=\s?\p{Lu}|\s?\d|\s?ex)/gu, '$1\u0001').replace(/\u0001 /g, '\u0001\u0002');
const splitLong = (s, max) => cutLong(guard(s), max).map(x => x.replace(/\u0001/g, '.').replace(/\u0002/g, ' '));
function cutLong(s, max) {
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
