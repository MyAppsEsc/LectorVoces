/* LectorVoces — cliente. Todo se guarda en este dispositivo (IndexedDB). */
'use strict';
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

if (window.pdfjsLib) pdfjsLib.GlobalWorkerOptions.workerSrc =
  '/vendor/pdf.worker.min.js';

/* ------------------------------------------------------------ IndexedDB */
const DB = {
  db: null,
  open() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('lectorvoces', 1);
      r.onupgradeneeded = () => {
        const d = r.result;
        d.createObjectStore('books', { keyPath: 'id' });
        d.createObjectStore('voices', { keyPath: 'id' });
        d.createObjectStore('pdfs');
        d.createObjectStore('audio');
        d.createObjectStore('kv');
      };
      r.onsuccess = () => { this.db = r.result; res(); };
      r.onerror = () => rej(r.error);
    });
  },
  tx(store, mode, fn) {
    return new Promise((res, rej) => {
      const t = this.db.transaction(store, mode);
      const s = t.objectStore(store);
      const out = fn(s);
      t.oncomplete = () => res(out && 'result' in out ? out.result : out);
      t.onerror = () => rej(t.error);
    });
  },
  get: (st, k) => DB.tx(st, 'readonly', s => s.get(k)),
  all: (st) => DB.tx(st, 'readonly', s => s.getAll()),
  put: (st, v, k) => DB.tx(st, 'readwrite', s => k === undefined ? s.put(v) : s.put(v, k)),
  del: (st, k) => DB.tx(st, 'readwrite', s => s.delete(k)),
  clear: (st) => DB.tx(st, 'readwrite', s => s.clear()),
};

/* ------------------------------------------------------------ API */
let PASS = localStorage.getItem('lv_pass') || '';
let CONFIG = { cloning: false };
async function api(path, opts = {}) {
  const headers = Object.assign({ 'x-app-password': PASS }, opts.headers || {});
  if (opts.json) { headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(opts.json); }
  const r = await fetch(path, { ...opts, headers });
  if (r.status === 401) { showLogin(); throw new Error('Contraseña incorrecta'); }
  if (!r.ok) {
    let msg = r.status + '';
    try { const j = await r.json(); msg = j.detail || msg; } catch { }
    throw new Error(msg);
  }
  return r;
}

/* ------------------------------------------------------------ Texto */
const ABBR = /\b(Sr|Sra|Srta|Sres|D|Dª|Dña|Dr|Dra|Ud|Uds|Vd|Vds|pág|págs|cap|núm|art|etc|vol|S\.M|SS\.MM|EE\.UU|ed|Excmo|Excma|Ilmo|Ilma|Mons|Gral|Cnel|Tte|Sgto|Cmte|Sto|Sta|Fr|Avda|aprox|Cía|ej|vs|St|p|pp|cf|vid|fol|n|a\. ?C|d\. ?C)\.$/i;

function splitSentences(par) {
  const out = [];
  const re = /[^.!?…]+(?:[.!?…]+["»”’)\]]*|$)/g;
  let buf = '', pos = 0;
  for (const mm of par.matchAll(re)) {
    const m = mm[0]; if (!m) continue;
    buf += m; pos = mm.index + m.length;
    const trimmed = buf.trim();
    const next = par.slice(pos).trimStart();
    if (ABBR.test(trimmed) || /\b[A-ZÁÉÍÓÚ]\.$/.test(trimmed) && trimmed.length < 6) continue;
    if (next && /^[a-záéíóúñ0-9,;ºª°)]/.test(next)) continue;
    if (trimmed) out.push(trimmed);
    buf = '';
  }
  if (buf.trim()) out.push(buf.trim());
  // trocear frases larguísimas a <= 280 caracteres
  const res = [];
  for (const s of out) {
    if (s.length <= 280) { res.push(s); continue; }
    let rest = s;
    while (rest.length > 280) {
      let cut = -1;
      for (const sep of ['; ', ': ', ', ', ' — ', ' ']) {
        const k = rest.lastIndexOf(sep, 270);
        if (k > 80) { cut = k + sep.length - 1; break; }
      }
      if (cut < 0) cut = 270;
      res.push(rest.slice(0, cut + 1).trim());
      rest = rest.slice(cut + 1).trim();
    }
    if (rest) res.push(rest);
  }
  return res;
}

/* Junta líneas en párrafos. lines: [{t, para, title}] → párrafos.
   Los títulos van en párrafo propio y terminan siempre en punto. */
function joinLines(lines) {
  const paras = [];
  let cur = '', curTitle = false;
  const cerrar = () => {
    let p = cur.replace(/\s+/g, ' ').replace(/ ([,.;:!?»)])/g, '$1').trim();
    if (p && curTitle && !/[.!?:;…]["»”)]*$/.test(p)) p += '.';
    if (p) paras.push(p);
    cur = '';
  };
  for (const { t, para, title } of lines) {
    if (cur && (para || !!title !== curTitle)) cerrar();
    if (!cur) curTitle = !!title;
    if (/[A-Za-zÁÉÍÓÚáéíóúñÑ]-$/.test(cur) && /^[a-záéíóúñ]/.test(t)) cur = cur.slice(0, -1) + t;
    else if (cur && title && curTitle && !/[.!?:;…,]["»”)]*$/.test(cur) && /^[\p{Lu}\d¿¡«"]/u.test(t)) cur += '. ' + t;   // dos líneas de título
    else cur += (cur ? ' ' : '') + t;
  }
  cerrar();
  return paras;
}

/* ---------- reconocer lo que no se debe leer ---------- */
// línea de índice: "Capítulo 3 ........ 45", "Introducción 7", "Azaña, Manuel, 23, 45-47"
const RE_LINEA_INDICE = /(\.\s?){3,}\s*\d{1,4}\s*$|…+\s*\d{1,4}\s*$|_{3,}\s*\d{1,4}\s*$|\S\s{2,}\d{1,4}\s*$|,\s*\d{1,4}(\s*[-–]\s*\d{1,4})?(\s*,\s*\d{1,4}(\s*[-–]\s*\d{1,4})?)*\.?\s*$/;
const RE_FIN_NUMERO = /\s(\d{1,4}|[ivxlc]{1,6})\s*$/i;
const RE_TITULO_INDICE = /^(índice|indice|sumario|contenidos?|tabla de contenidos?|índice general|índice onomástico|índice analítico|índice de (nombres|ilustraciones|figuras|fotografías|láminas|mapas)|lista de (ilustraciones|figuras))\.?$/i;
const RE_PIE_FOTO = /^(\(?\s*)(fot(o|os|ografía)|fig(ura)?s?\.?|imagen|ilustraci[oó]n|l[aá]mina|grabado|retrato|mapa|plano|gr[aá]fico|cuadro|tabla|esquema|dibujo|cartel|portada)\s*(n[º.]?\s*)?[\dIVXL]*\s*[.:\-—–)]/i;
const RE_CREDITO = /^(\(?\s*)(©|foto(grafía)?\s*:|fuente\s*:|archivo\s*:|cortesía\s|colecci[oó]n\s|imagen\s*:|cr[eé]dito)/i;
const RE_TITULO_CAP = /^(cap[ií]tulo|parte|libro|tomo|pr[oó]logo|ep[ií]logo|introducci[oó]n|presentaci[oó]n|pre[aá]mbulo|ap[eé]ndice|anexo|conclusi[oó]n(es)?|nota (del|de la) (autor|autora|editor|editora|traductor)|agradecimientos|dedicatoria|bibliograf[ií]a)\b/i;
const esMayusculas = s => { const l = s.replace(/[^A-Za-zÁÉÍÓÚÜÑáéíóúüñ]/g, ''); return l.length >= 3 && l === l.toUpperCase(); };

function paginaEsIndice(textos) {
  const L = textos.filter(t => t.trim().length > 1);
  if (L.length < 4) return false;
  const conNum = L.filter(t => RE_LINEA_INDICE.test(t) || (RE_FIN_NUMERO.test(t) && t.length < 90)).length;
  return conNum >= 4 && conNum / L.length >= 0.5;
}

/* Texto plano (TXT pegado, OCR) → párrafos */
function textToParas(raw, clean = true) {
  const blocks = raw.replace(/\r/g, '').split(/\n\s*\n/);
  const paras = [];
  let enIndice = false;
  for (const b of blocks) {
    let lines = b.split('\n').map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean)
      .filter(l => !/^([0-9]{1,4}|[ivxlcdm]{1,7}|- ?[0-9]+ ?-)$/i.test(l));
    if (!lines.length) continue;
    if (clean) {
      if (lines.length === 1 && RE_TITULO_INDICE.test(lines[0])) { enIndice = true; continue; }
      if (paginaEsIndice(lines) || (enIndice && lines.every(l => RE_LINEA_INDICE.test(l) || RE_FIN_NUMERO.test(l)))) continue;
      enIndice = false;
      lines = lines.filter(l => !RE_LINEA_INDICE.test(l) || l.length > 140);
      if (!lines.length) continue;
      const bloque = lines.join(' ');
      if ((RE_PIE_FOTO.test(bloque) || RE_CREDITO.test(bloque)) && bloque.length < 400) continue;
    }
    // un bloque de una línea corta sin punto final es un título
    const title = lines.length <= 2 && lines.join(' ').length < 90 && !/[.,;:!?…]["»”)]*$/.test(lines[lines.length - 1]) &&
      /^[\p{Lu}\d¿¡«"]/u.test(lines[0]);
    paras.push(...joinLines(lines.map((t, i) => ({ t, para: i === 0, title }))));
  }
  return paras.filter(p => p.length > 1);
}

/* ---------- lectura del PDF: líneas con posición, tamaño y rectángulos de imágenes ---------- */
function mulM(A, B) {
  return [A[0] * B[0] + A[2] * B[1], A[1] * B[0] + A[3] * B[1], A[0] * B[2] + A[2] * B[3],
  A[1] * B[2] + A[3] * B[3], A[0] * B[4] + A[2] * B[5] + A[4], A[1] * B[4] + A[3] * B[5] + A[5]];
}
async function imagenesDePagina(page) {
  const out = [];
  try {
    const O = pdfjsLib.OPS;
    const PINTA = new Set([O.paintImageXObject, O.paintInlineImageXObject, O.paintImageMaskXObject,
      O.paintImageXObjectRepeat, O.paintJpegXObject, O.paintInlineImageXObjectGroup, O.paintImageMaskXObjectGroup].filter(x => x !== undefined));
    const ops = await page.getOperatorList();
    let ctm = [1, 0, 0, 1, 0, 0];
    const pila = [];
    for (let i = 0; i < ops.fnArray.length; i++) {
      const fn = ops.fnArray[i], a = ops.argsArray[i];
      if (fn === O.save) pila.push(ctm);
      else if (fn === O.restore) ctm = pila.pop() || [1, 0, 0, 1, 0, 0];
      else if (fn === O.transform) ctm = mulM(ctm, a);
      else if (fn === O.paintFormXObjectBegin) { pila.push(ctm); if (a && a[0] && a[0].length === 6) ctm = mulM(ctm, a[0]); }
      else if (fn === O.paintFormXObjectEnd) ctm = pila.pop() || [1, 0, 0, 1, 0, 0];
      else if (PINTA.has(fn)) {
        const pts = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => [ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]]);
        const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
        const r = { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
        if (r.x1 - r.x0 > 40 && r.y1 - r.y0 > 40) out.push(r);
      }
    }
  } catch (e) { /* si falla, seguimos sin imágenes */ }
  return out;
}

async function pdfToPages(data, onProgress) {
  const pdf = await pdfjsLib.getDocument({ data }).promise;
  const pages = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    const vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    const lines = [];
    let line = null;
    for (const it of tc.items) {
      if (!('str' in it)) continue;
      const y = Math.round(it.transform[5]);
      const x = it.transform[4];
      const h = Math.abs(it.transform[3]) || it.height || 10;
      if (!line || Math.abs(line.y - y) > h * 0.5) {
        if (line && line.t.trim()) lines.push(line);
        line = { t: '', y, x, x1: x, h };
      }
      line.t += it.str;
      line.x1 = Math.max(line.x1, x + (it.width || 0));
      line.h = Math.max(line.h, h);
      if (it.hasEOL) { if (line.t.trim()) lines.push(line); line = null; }
    }
    if (line && line.t.trim()) lines.push(line);
    lines.forEach(l => l.t = l.t.replace(/\s+/g, ' ').trim());
    const imgs = await imagenesDePagina(page);
    pages.push({ lines, imgs, w: vp.width, hgt: vp.height });
    page.cleanup();
    onProgress && onProgress(n, pdf.numPages);
  }
  return { pages, numPages: pdf.numPages };
}

/* ---------- limpieza: cabeceras, números de página, notas, índices, pies de foto, títulos ---------- */
function cleanPdfPages(pages, clean) {
  pages = pages.map(p => Array.isArray(p) ? { lines: p, imgs: [], w: 600, hgt: 800 } : p);
  const norm = s => s.toLowerCase().replace(/[0-9ivxlcdm]+/gi, '#').replace(/\s+/g, ' ').trim();
  const count = {};
  for (const { lines: ls } of pages) {
    const cand = [ls[0], ls[1], ls[ls.length - 1], ls[ls.length - 2]].filter(Boolean);
    for (const k of new Set(cand.map(l => norm(l.t)))) count[k] = (count[k] || 0) + 1;
  }
  const thr = Math.max(3, pages.length * 0.25);
  // tamaño de letra del cuerpo del libro (ponderado por caracteres)
  const hist = {};
  for (const { lines } of pages) for (const l of lines) { const k = Math.round(l.h * 2) / 2; hist[k] = (hist[k] || 0) + l.t.length; }
  const bodyH = +Object.entries(hist).sort((a, b) => b[1] - a[1])[0]?.[0] || 10;

  const out = [];
  const needsOcr = [];
  let enIndice = false;
  pages.forEach(({ lines: ls, imgs, w: pw, hgt: ph }, pi) => {
    let L = ls.filter(l => !(clean && /^([0-9]{1,4}|[ivxlcdm]{1,7}|- ?[0-9]+ ?-|p[aá]g(ina)?\.? ?\d+)$/i.test(l.t)));
    // cabecera/pie repetido en muchas páginas
    L = L.filter((l, i) => !(clean && (i < 2 || i >= L.length - 2) && count[norm(l.t)] >= thr && l.t.length < 90 &&
      !(L[i + 1] && !/[.!?:;»”"]$/.test(l.t) && /^[a-záéíóúñ]/.test(L[i + 1].t))));

    const chars0 = L.reduce((a, l) => a + l.t.length, 0);
    const paginaFoto = imgs.some(r => (r.x1 - r.x0) * (r.y1 - r.y0) > pw * ph * 0.8);

    if (clean) {
      // índices: página con título "Índice" o con mayoría de líneas acabadas en número de página
      const tieneTitulo = L.slice(0, 3).some(l => RE_TITULO_INDICE.test(l.t.trim()));
      if (tieneTitulo || paginaEsIndice(L.map(l => l.t)) ||
        (enIndice && L.length && L.filter(l => RE_LINEA_INDICE.test(l.t) || RE_FIN_NUMERO.test(l.t)).length / L.length > 0.4)) {
        enIndice = true; out.push([]); return;
      }
      enIndice = false;
      L = L.filter(l => !RE_LINEA_INDICE.test(l.t) || l.t.length > 140);

      // notas al pie: letra más pequeña en la parte baja de la página
      if (L.length > 4) {
        const minY = Math.min(...L.map(l => l.y)), maxY = Math.max(...L.map(z => z.y));
        L = L.filter(l => !(l.h < bodyH * 0.85 && l.y < minY + (maxY - minY) * 0.3));
      }

      // texto dentro de imágenes y pies de foto pegados a ellas
      if (imgs.length && !paginaFoto) {
        const solapa = (l, r) => Math.min(l.x1, r.x1) - Math.max(l.x, r.x0) > Math.min(l.x1 - l.x, r.x1 - r.x0) * 0.5;
        const quitar = new Set();
        const pareceePie = l => l.h < bodyH * 0.95 || RE_PIE_FOTO.test(l.t) || RE_CREDITO.test(l.t);
        for (const r of imgs) {
          L.forEach((l, i) => { if (l.y > r.y0 + 2 && l.y < r.y1 - 2 && solapa(l, r)) quitar.add(i); });   // texto dentro de la imagen
          // línea más cercana por debajo y por encima de la imagen
          let iDeb = -1, iEnc = -1;
          L.forEach((l, i) => {
            if (!solapa(l, r)) return;
            if (l.y < r.y0 && l.y > r.y0 - Math.max(40, bodyH * 4) && (iDeb < 0 || l.y > L[iDeb].y)) iDeb = i;
            if (l.y > r.y1 && l.y < r.y1 + Math.max(28, bodyH * 2.5) && (iEnc < 0 || l.y < L[iEnc].y)) iEnc = i;
          });
          for (const [i0, paso] of [[iDeb, 1], [iEnc, -1]]) {
            if (i0 < 0 || !pareceePie(L[i0])) continue;
            quitar.add(i0);
            // el pie puede seguir en las líneas siguientes (mismo tamaño, muy juntas)
            for (let j = i0 + paso, prev = L[i0], k = 0; j >= 0 && j < L.length && k < 4; j += paso, k++) {
              const s2 = L[j];
              if (Math.abs(prev.y - s2.y) > s2.h * 1.8 || Math.abs(s2.h - L[i0].h) > 0.6 || !solapa(s2, r)) break;
              quitar.add(j); prev = s2;
            }
          }
        }
        L = L.filter((_, i) => !quitar.has(i));
      }
    }

    const chars = L.reduce((a, l) => a + l.t.length, 0);
    if (chars0 < 25 && !paginaFoto) needsOcr.push(pi + 1);
    else if (chars0 < 25 && paginaFoto && (imgs.length === 1)) needsOcr.push(pi + 1); // página escaneada

    // párrafos y títulos
    const gaps = [];
    for (let i = 1; i < L.length; i++) gaps.push(Math.abs(L[i - 1].y - L[i].y));
    const g = gaps.length ? [...gaps].sort((a, b) => a - b)[Math.floor(gaps.length / 2)] : 0;
    const lens = L.map(l => l.t.length).sort((a, b) => a - b);
    const typical = lens.length ? lens[Math.floor(lens.length * 0.75)] : 60;
    const xs = L.map(l => l.x).sort((a, b) => a - b);
    const left = xs.length ? xs[Math.floor(xs.length * 0.2)] : 0;
    const esTitulo = (l, i) => {
      const t = l.t.trim();
      if (t.length > 110 || /[,;]$/.test(t)) return false;
      if (l.h >= bodyH * 1.18) return true;
      if (RE_TITULO_CAP.test(t) && t.length < 80 && !/[.,;:]$/.test(t)) return true;
      if (esMayusculas(t) && t.length < 90) return true;
      // línea corta, centrada y aislada
      const prevGap = i > 0 ? Math.abs(L[i - 1].y - l.y) : 99, nextGap = i < L.length - 1 ? Math.abs(l.y - L[i + 1].y) : 99;
      const centrada = Math.abs((l.x + l.x1) / 2 - pw / 2) < pw * 0.06 && (l.x - left) > 20;
      return centrada && t.length < 70 && g && prevGap > g * 1.6 && nextGap > g * 1.6 && !/[.!?]$/.test(t);
    };
    let marked = L.map((l, i) => {
      const title = esTitulo(l, i);
      if (i === 0) return { t: l.t, para: true, title };
      const prev = L[i - 1];
      const gap = Math.abs(prev.y - l.y);
      const para = (g && gap > g * 1.45) || (l.x > left + 8 && /[.!?:»”"]$/.test(prev.t)) ||
        (prev.t.length < typical * 0.7 && /[.!?:»”"]$/.test(prev.t));
      return { t: l.t, para, title };
    });
    let paras = joinLines(marked);
    if (clean) paras = paras.filter(p => !((RE_PIE_FOTO.test(p) || RE_CREDITO.test(p)) && p.length < 400));
    out.push(paras);
  });
  return { pageParas: out, needsOcr };
}

/* Libro derivado: lista plana de frases */
function buildSentences(book) {
  const S = []; const pageStart = [];
  book.pageParas.forEach((paras, p) => {
    pageStart[p] = S.length;
    for (const par of paras) {
      splitSentences(par).forEach((t, k) => S.push({ t, p, par: k === 0 }));
    }
  });
  pageStart[book.pageParas.length] = S.length;
  return { S, pageStart };
}

/* ------------------------------------------------------------ Estado */
const state = {
  books: [], voices: [], edgeVoices: null,
  book: null, S: [], pageStart: [],
  cur: 0, chunk: null, playing: false, loading: false,
  pending: new Map(), renderFrom: 0, renderTo: 0, lastTouch: 0,
  speed: parseFloat(localStorage.getItem('lv_speed') || '1'),
};
const audio = $('#audio');

const DEFAULT_VOICES = [
  { id: 'v-alvaro', name: 'Álvaro (España)', engine: 'edge', voice: 'es-ES-AlvaroNeural', rate: 0, pitch: 0, vintage: 'no' },
  { id: 'v-elvira', name: 'Elvira (España)', engine: 'edge', voice: 'es-ES-ElviraNeural', rate: 0, pitch: 0, vintage: 'no' },
  { id: 'v-epoca', name: 'Narrador de época', engine: 'edge', voice: 'es-ES-AlvaroNeural', rate: -10, pitch: -6, vintage: 'suave' },
];

/* ------------------------------------------------------------ Arranque */
async function boot() {
  await DB.open();
  const r = await fetch('/api/ping', { headers: { 'x-app-password': PASS } }).then(r => r.json()).catch(() => ({ ok: false }));
  if (r.needsPassword && !r.auth) return showLogin();
  await startApp();
}
function showLogin() {
  $('#app').classList.add('hidden'); $('#login').classList.remove('hidden');
  $('#loginPass').focus();
}
$('#loginBtn').onclick = async () => {
  PASS = $('#loginPass').value;
  const r = await fetch('/api/ping', { headers: { 'x-app-password': PASS } }).then(r => r.json()).catch(() => ({}));
  if (r.auth) { localStorage.setItem('lv_pass', PASS); $('#login').classList.add('hidden'); startApp(); }
  else $('#loginErr').textContent = 'Contraseña incorrecta.';
};
$('#loginPass').onkeydown = e => { if (e.key === 'Enter') $('#loginBtn').click(); };

async function startApp() {
  $('#app').classList.remove('hidden');
  try { CONFIG = await (await api('/api/config')).json(); } catch { }
  state.voices = await DB.all('voices');
  if (!state.voices.length) { for (const v of DEFAULT_VOICES) await DB.put('voices', v); state.voices = await DB.all('voices'); }
  await refreshLibrary();
  renderVoices(); renderSettings();
  const last = localStorage.getItem('lv_lastBook');
  if (last && state.books.find(b => b.id === last)) await openBook(last, false);
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => { });
}

/* ------------------------------------------------------------ Pestañas */
function showTab(name) {
  $$('.tab').forEach(t => t.classList.toggle('active', t.id === 'tab-' + name));
  $$('.tabbar button').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
  if (name === 'reader') scrollToCurrent(true);
  if (name === 'settings') renderSettings();
}
$$('.tabbar button').forEach(b => b.onclick = () => showTab(b.dataset.tab));

/* ------------------------------------------------------------ Hoja inferior */
function openSheet(html, onMount) {
  $('#sheetBody').innerHTML = html;
  $('#sheet').classList.remove('hidden'); $('#sheetBg').classList.remove('hidden');
  onMount && onMount($('#sheetBody'));
}
function closeSheet() {
  $('#sheet').classList.add('hidden'); $('#sheetBg').classList.add('hidden');
  const p = $('#previewAudio'); p.pause();
}
$('#sheetBg').onclick = closeSheet;

/* ------------------------------------------------------------ Biblioteca */
async function refreshLibrary() {
  state.books = (await DB.all('books')).sort((a, b) => (b.opened || b.created) - (a.opened || a.created));
  const ul = $('#bookList');
  $('#emptyLib').classList.toggle('hidden', state.books.length > 0);
  ul.innerHTML = state.books.map(b => {
    const pct = b.total ? Math.round(100 * (b.posIdx || 0) / b.total) : 0;
    return `<li class="book" data-id="${b.id}">
      <div class="spine">${esc((b.title[0] || '?').toUpperCase())}</div>
      <div class="info"><div class="t">${esc(b.title)}</div>
        <div class="muted small">${b.pageParas.length} pág. · ${pct}%${b.needsOcr?.length ? ' · ' + b.needsOcr.length + ' escaneadas' : ''}</div>
        <div class="bar"><div style="width:${pct}%"></div></div></div>
      <button class="icon-btn more" data-id="${b.id}">⋯</button></li>`;
  }).join('');
  $$('.book', ul).forEach(li => li.onclick = e => {
    if (e.target.classList.contains('more')) return bookMenu(li.dataset.id);
    openBook(li.dataset.id, true);
  });
}

function bookMenu(id) {
  const b = state.books.find(x => x.id === id);
  openSheet(`<h2>${esc(b.title)}</h2>
    <button class="menu-item" data-a="rename">Cambiar título</button>
    <button class="menu-item" data-a="delete" style="color:var(--err)">Borrar libro</button>`, el => {
    $('[data-a=rename]', el).onclick = async () => {
      const t = prompt('Nuevo título', b.title); if (!t) return;
      b.title = t; await DB.put('books', b); closeSheet(); refreshLibrary();
      if (state.book?.id === id) { state.book.title = t; $('#rTitle').textContent = t; }
    };
    $('[data-a=delete]', el).onclick = async () => {
      if (!confirm('¿Borrar "' + b.title + '"?')) return;
      await DB.del('books', id); await DB.del('pdfs', id);
      if (state.book?.id === id) { stop(); state.book = null; renderReaderEmpty(); }
      closeSheet(); refreshLibrary();
    };
  });
}

function setImportStatus(msg) {
  const el = $('#importStatus');
  el.classList.toggle('hidden', !msg); el.textContent = msg || '';
}

$('#pdfInput').onchange = async e => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  try {
    const title = f.name.replace(/\.(pdf|txt)$/i, '').replace(/[_]+/g, ' ');
    if (/\.txt$/i.test(f.name) || f.type === 'text/plain') {
      await createTextBook(title, await f.text());
    } else {
      setImportStatus('Leyendo PDF…');
      const buf = await f.arrayBuffer();
      const { pageParas, needsOcr } = await procesarPdf(buf);
      const book = { id: uid(), title, created: Date.now(), pageParas, needsOcr, hasPdf: true, posPage: 0, posK: 0, fonetica: {} };
      await DB.put('pdfs', new Blob([buf], { type: 'application/pdf' }), book.id);
      await saveBookMeta(book);
      await refreshLibrary();
      await openBook(book.id, true);
      await detectarExtranjeras(book.id, (m) => setImportStatus(m));
      setImportStatus(needsOcr.length ? `Listo. ${needsOcr.length} páginas parecen escaneadas: ábrelo y pulsa "Reconocer texto".` : '');
      setTimeout(() => setImportStatus(''), 6000);
    }
  } catch (err) { setImportStatus('Error al leer el archivo: ' + err.message); }
};

async function createTextBook(title, raw) {
  const paras = textToParas(raw);
  // páginas virtuales de ~2500 caracteres
  const pageParas = []; let cur = []; let len = 0;
  for (const p of paras) { cur.push(p); len += p.length; if (len > 2500) { pageParas.push(cur); cur = []; len = 0; } }
  if (cur.length) pageParas.push(cur);
  const book = { id: uid(), title, created: Date.now(), pageParas, needsOcr: [], hasPdf: false, posPage: 0, posK: 0, fonetica: {} };
  await saveBookMeta(book);
  setTimeout(() => detectarExtranjeras(book.id, (m) => setImportStatus(m)).then(() => setTimeout(() => setImportStatus(''), 4000)), 300);
  await refreshLibrary();
  await openBook(book.id, true);
}

$('#pasteBtn').onclick = () => openSheet(`<h2>Pegar texto</h2>
  <div class="field"><label>Título</label><input id="pTitle" type="text" placeholder="Discurso de…"></div>
  <div class="field"><label>Texto</label><textarea id="pText" placeholder="Pega aquí el discurso, artículo o capítulo"></textarea></div>
  <div class="actions-row"><button id="pSave" class="btn primary wide">Guardar</button></div>`, el => {
  $('#pSave', el).onclick = async () => {
    const t = $('#pText', el).value.trim(); if (!t) return;
    closeSheet(); await createTextBook($('#pTitle', el).value.trim() || 'Texto pegado', t);
  };
});

async function saveBookMeta(book) {
  const { S } = buildSentences(book);
  book.total = S.length;
  await DB.put('books', book);
}


/* ------------------------------------------------------------ Procesado del PDF y palabras extranjeras */
async function procesarPdf(buf) {
  const { pages } = await pdfToPages(buf.slice(0), (n, t) => setImportStatus(`Analizando página ${n} de ${t}…`));
  return cleanPdfPages(pages, $('#setClean').checked);
}

async function relimpiarPdf() {
  const b = state.book;
  const pdf = await DB.get('pdfs', b.id);
  if (!pdf) return alert('No está guardado el PDF original de este libro.');
  if (!confirm('Se volverá a extraer el texto del PDF con la limpieza nueva (quita índices, fotos y pies de foto, y pone punto a los títulos). Se perderá el texto reconocido por OCR, si lo hiciste. ¿Seguir?')) return;
  showTab('library');
  try {
    const { pageParas, needsOcr } = await procesarPdf(await pdf.arrayBuffer());
    b.pageParas = pageParas; b.needsOcr = needsOcr;
    await saveBookMeta(b);
    await refreshLibrary();
    await openBook(b.id, true);
    setImportStatus('');
    if (!Object.keys(b.fonetica || {}).length) await detectarExtranjeras(b.id, m => setImportStatus(m));
    setImportStatus('');
  } catch (e) { setImportStatus('Error: ' + e.message); }
}

/* Pide al servidor (Gemini) la lista de palabras extranjeras y su pronunciación en fonética española */
async function detectarExtranjeras(bookId, status, forzar) {
  if (!CONFIG.fonetica) return;
  const b = await DB.get('books', bookId);
  if (!b) return;
  const parrafos = b.pageParas.flat();
  const lotes = []; let cur = '';
  for (const p of parrafos) {
    if (cur.length + p.length > 9000 && cur) { lotes.push(cur); cur = ''; }
    cur += p + '\n';
  }
  if (cur) lotes.push(cur);
  const mapa = forzar ? {} : { ...(b.fonetica || {}) };
  let fallos = 0;
  for (let i = 0; i < lotes.length; i++) {
    status && status(`Buscando palabras en otros idiomas: ${i + 1} de ${lotes.length}…`);
    try {
      const r = await (await api('/api/fonetica', { method: 'POST', json: { texto: lotes[i] } })).json();
      for (const [k, v] of Object.entries(r.mapa || {})) if (k && v && k !== v && !(k in mapa)) mapa[k] = v;
    } catch (e) {
      if (++fallos >= 3) { status && status('No se pudieron revisar las palabras extranjeras: ' + e.message); break; }
    }
  }
  const b2 = await DB.get('books', bookId);
  b2.fonetica = mapa;
  await DB.put('books', b2);
  if (state.book?.id === bookId) state.book.fonetica = mapa;
  status && status(`Listo: ${Object.keys(mapa).length} palabras extranjeras pasadas a fonético.`);
}

function editorFonetica() {
  const b = state.book;
  const lineas = Object.entries(b.fonetica || {}).sort((x, y) => x[0].localeCompare(y[0], 'es')).map(([k, v]) => `${k} = ${v}`).join('\n');
  openSheet(`<h2>Palabras extranjeras</h2>
    <div class="hint">Cada línea: <b>como está escrito = como se lee</b>. Ejemplo: <i>Shakespeare = Chéikspir</i>. Puedes corregir, borrar o añadir líneas.</div>
    <textarea id="fonTxt" style="min-height:280px;font-family:ui-monospace,monospace;font-size:13px">${esc(lineas)}</textarea>
    <div class="actions-row">
      ${CONFIG.fonetica ? '<button id="fonIA" class="btn">Volver a detectar con IA</button>' : ''}
      <button id="fonOk" class="btn primary" style="flex:1">Guardar</button>
    </div>
    ${CONFIG.fonetica ? '' : '<p class="muted small">Para que la app las detecte sola, añade GEMINI_API_KEY en Render (ver Ajustes).</p>'}
    <p id="fonMsg" class="small"></p>`, el => {
    $('#fonOk', el).onclick = async () => {
      const mapa = {};
      for (const l of $('#fonTxt', el).value.split('\n')) {
        const i = l.indexOf('='); if (i < 1) continue;
        const k = l.slice(0, i).trim(), v = l.slice(i + 1).trim();
        if (k && v) mapa[k] = v;
      }
      b.fonetica = mapa; await DB.put('books', b);
      if (state.playing) playFrom(state.cur);
      closeSheet();
    };
    const ia = $('#fonIA', el);
    if (ia) ia.onclick = async () => {
      ia.disabled = true;
      await detectarExtranjeras(b.id, m => $('#fonMsg', el).textContent = m, true);
      closeSheet(); editorFonetica();
    };
  });
}

/* ------------------------------------------------------------ Lector */
function renderReaderEmpty() {
  $('#rTitle').textContent = 'Ningún libro abierto';
  $('#rMeta').textContent = '';
  $('#rText').innerHTML = '<p style="font-family:Inter;color:#8a7d68">Abre un libro desde la Biblioteca.</p>';
  $('#ocrBanner').classList.add('hidden');
}

async function openBook(id, switchTab) {
  stop();
  const book = await DB.get('books', id);
  if (!book) return;
  state.book = book;
  const { S, pageStart } = buildSentences(book);
  state.S = S; state.pageStart = pageStart;
  state.cur = Math.min(S.length - 1, (pageStart[book.posPage || 0] || 0) + (book.posK || 0));
  if (state.cur < 0) state.cur = 0;
  book.opened = Date.now(); DB.put('books', book);
  localStorage.setItem('lv_lastBook', id);
  $('#rTitle').textContent = book.title;
  fillVoiceSelect();
  renderAround(state.cur);
  updateMeta(); updateOcrBanner();
  if (book.ocrJob) pollOcr(book.ocrJob);
  if (switchTab) showTab('reader');
}

function updateMeta() {
  const s = state.S[state.cur];
  const p = s ? s.p + 1 : 1;
  $('#rMeta').textContent = `Página ${p} de ${state.book.pageParas.length}`;
  $('#rProgress').style.width = (state.S.length ? 100 * state.cur / state.S.length : 0) + '%';
}

function renderAround(i) {
  const s = state.S[i];
  const p = s ? s.p : 0;
  const np = state.book.pageParas.length;
  const fromP = Math.max(0, p - 1), toP = Math.min(np - 1, p + 2);
  state.renderFrom = state.pageStart[fromP]; state.renderTo = state.pageStart[toP + 1];
  renderRange();
}

function renderRange() {
  const el = $('#rText');
  let html = '';
  const firstPage = state.S[state.renderFrom]?.p ?? 0;
  if (firstPage > 0) html += `<button class="btn more" data-more="prev">↑ Página anterior</button>`;
  let lastP = -1, open = false;
  for (let i = state.renderFrom; i < state.renderTo; i++) {
    const s = state.S[i];
    if (s.p !== lastP) {
      if (open) { html += '</p>'; open = false; }
      html += `<div class="pg">Página ${s.p + 1}</div>`; lastP = s.p;
    }
    if (s.par || !open) { if (open) html += '</p>'; html += '<p>'; open = true; }
    html += `<span class="s" data-i="${i}">${esc(s.t)}</span> `;
  }
  if (open) html += '</p>';
  if (!state.S.length) html += '<p style="font-family:Inter;color:#8a7d68">Este libro no tiene texto legible todavía.</p>';
  const lastPage = state.S[state.renderTo - 1]?.p ?? 0;
  if (lastPage < state.book.pageParas.length - 1) html += `<button class="btn more" data-more="next">↓ Página siguiente</button>`;
  el.innerHTML = html;
  markCurrent();
}

$('#rText').addEventListener('click', e => {
  const m = e.target.dataset.more;
  if (m === 'prev') {
    const p = state.S[state.renderFrom].p - 1;
    const h = $('#rText').scrollHeight;
    state.renderFrom = state.pageStart[p]; renderRange();
    $('#rText').scrollTop += $('#rText').scrollHeight - h;
    return;
  }
  if (m === 'next') {
    const p = state.S[state.renderTo - 1].p + 1;
    state.renderTo = state.pageStart[Math.min(state.book.pageParas.length, p + 1)]; renderRange(); return;
  }
  const i = e.target.dataset.i;
  if (i !== undefined) {
    const idx = +i;
    if (state.playing || state.loading) playFrom(idx); else { state.cur = idx; savePos(); markCurrent(); }
  }
});
['touchstart', 'wheel'].forEach(ev => $('#rText').addEventListener(ev, () => state.lastTouch = Date.now(), { passive: true }));

function markCurrent() {
  $$('.s.cur', $('#rText')).forEach(x => x.classList.remove('cur'));
  const to = state.chunk && state.chunk.from === state.cur ? state.chunk.to : state.cur;
  for (let i = state.cur; i <= to; i++) { const sp = $(`.s[data-i="${i}"]`); sp && sp.classList.add('cur'); }
  updateMeta();
}
function scrollToCurrent(force) {
  if (!force && Date.now() - state.lastTouch < 5000) return;
  const sp = $(`.s[data-i="${state.cur}"]`);
  if (sp) sp.scrollIntoView({ block: 'center', behavior: force ? 'auto' : 'smooth' });
}
function ensureRendered(i) {
  if (i < state.renderFrom || i >= state.renderTo) renderAround(i);
  else if (state.pageStart[state.S[i].p + 1] >= state.renderTo && state.S[i].p < state.book.pageParas.length - 1) {
    state.renderTo = state.pageStart[Math.min(state.book.pageParas.length, state.S[i].p + 2)]; renderRange();
  }
}

let saveT = 0;
function savePos() {
  if (!state.book) return;
  const s = state.S[state.cur]; if (!s) return;
  state.book.posPage = s.p; state.book.posK = state.cur - state.pageStart[s.p]; state.book.posIdx = state.cur;
  clearTimeout(saveT); saveT = setTimeout(() => DB.put('books', state.book), 400);
}

/* ------------------------------------------------------------ Voces en el lector */
function currentVoice() {
  const id = localStorage.getItem('lv_voice_' + state.book?.id) || localStorage.getItem('lv_voice');
  return state.voices.find(v => v.id === id) || state.voices[0];
}
function fillVoiceSelect() {
  const sel = $('#rVoice'); const cv = currentVoice();
  sel.innerHTML = state.voices.map(v => `<option value="${v.id}" ${v.id === cv?.id ? 'selected' : ''}>${esc(v.name)}${v.engine === 'clone' ? ' ★' : ''}</option>`).join('');
}
$('#rVoice').onchange = e => {
  localStorage.setItem('lv_voice', e.target.value);
  if (state.book) localStorage.setItem('lv_voice_' + state.book.id, e.target.value);
  if (state.playing) playFrom(state.cur);
};
$('#rSpeed').textContent = state.speed.toFixed(2).replace(/0$/, '') + '×';
$('#rSpeed').onclick = () => {
  const steps = [0.8, 0.9, 1, 1.1, 1.2, 1.35, 1.5, 1.75, 2];
  state.speed = steps[(steps.indexOf(state.speed) + 1) % steps.length] || 1;
  localStorage.setItem('lv_speed', state.speed);
  $('#rSpeed').textContent = state.speed.toFixed(2).replace(/0$/, '') + '×';
  audio.playbackRate = state.speed;
};

/* ------------------------------------------------------------ Generación de audio */
async function sha(s) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].slice(0, 12).map(b => b.toString(16).padStart(2, '0')).join('');
}
async function voiceSig(v) {
  const o = { e: v.engine, vt: v.vintage || 'no' };
  if (v.engine === 'clone') Object.assign(o, { r: await sha(v.reference || ''), x: v.exaggeration, c: v.cfg_weight, t: v.temperature, s: v.seed, l: v.language });
  else Object.assign(o, { v: v.voice, r: v.rate, p: v.pitch });
  return JSON.stringify(o);
}
function ttsPayload(v, text) {
  const p = { text, engine: v.engine === 'clone' ? 'clone' : 'edge', vintage: v.vintage || 'no' };
  if (v.engine === 'clone') Object.assign(p, {
    reference: v.reference, exaggeration: +v.exaggeration, cfg_weight: +v.cfg_weight,
    temperature: +v.temperature, seed: +v.seed || 0, language: v.language || 'es'
  });
  else Object.assign(p, { voice: v.voice, rate: +v.rate || 0, pitch: +v.pitch || 0 });
  return p;
}
function prepText(t) {
  // texto escrito → texto para leer (números, ordinales, abreviaturas, palabras extranjeras…)
  try { return Normaliza.normalizar(t, state.book?.fonetica || null); }
  catch (e) { return t.replace(/\s+/g, ' ').trim(); }
}
async function synth(v, text) {
  const key = await sha((await voiceSig(v)) + '|' + text);
  const cached = await DB.get('audio', key);
  if (cached) return cached;
  let last;
  for (let a = 0; a < 3; a++) {
    try {
      const r = await api('/api/tts', { method: 'POST', json: ttsPayload(v, text) });
      const blob = await r.blob();
      DB.put('audio', blob, key).catch(() => { });
      return blob;
    } catch (e) { last = e; if (/Contraseña|REPLICATE|referencia/.test(e.message)) break; await sleep(1500 * (a + 1)); }
  }
  throw last;
}
function chunkAt(from, v) {
  const max = v.engine === 'clone' ? 280 : 900;
  let to = from, text = state.S[from].t;
  while (to + 1 < state.S.length && text.length + state.S[to + 1].t.length + 1 <= max &&
    !(state.S[to + 1].par && text.length > max * 0.5)) { to++; text += ' ' + state.S[to].t; }
  return { from, to, text: prepText(text) };
}
function getChunkAudio(from, v) {
  const k = from + '|' + v.id;
  if (!state.pending.has(k)) {
    const c = chunkAt(from, v);
    const pr = (c.text ? synth(v, c.text) : Promise.resolve(null)).then(blob => ({ ...c, blob }));
    pr.catch(() => state.pending.delete(k));
    state.pending.set(k, pr);
  }
  return state.pending.get(k);
}
function prefetch(after, v, n) {
  let from = after;
  for (let i = 0; i < n && from < state.S.length; i++) {
    const c = chunkAt(from, v);
    getChunkAudio(from, v);
    from = c.to + 1;
  }
}

/* ------------------------------------------------------------ Reproducción */
let playToken = 0;
async function playFrom(i) {
  if (!state.book || !state.S.length) return;
  if (i >= state.S.length) { stop(); setStatus('Fin del libro.'); return; }
  const tok = ++playToken;
  const v = currentVoice();
  if (v.engine === 'clone' && !CONFIG.cloning) { setStatus('Falta configurar Replicate en el servidor para usar voces clonadas.'); return; }
  state.cur = i; state.playing = true; setLoading(true);
  ensureRendered(i); markCurrent(); scrollToCurrent(); savePos();
  try {
    const c = await getChunkAudio(i, v);
    if (tok !== playToken) return;
    state.chunk = c; markCurrent();
    prefetch(c.to + 1, v, v.engine === 'clone' ? 3 : 2);
    if (!c.blob) return playFrom(c.to + 1);
    if (audio.src) URL.revokeObjectURL(audio.src);
    audio.src = URL.createObjectURL(c.blob);
    audio.playbackRate = state.speed; audio.preservesPitch = true;
    await audio.play();
    setLoading(false); setStatus('');
    updateMediaSession();
  } catch (e) {
    if (tok !== playToken) return;
    setLoading(false); state.playing = false; updatePlayBtn();
    setStatus('No se pudo generar el audio: ' + e.message);
  }
}
audio.onended = () => {
  if (!state.playing || !state.chunk) return;
  // limpiar promesas ya usadas
  for (const k of state.pending.keys()) if (+k.split('|')[0] <= state.chunk.from) state.pending.delete(k);
  playFrom(state.chunk.to + 1);
};
audio.onplay = () => { state.playing = true; updatePlayBtn(); };
audio.onpause = () => { if (!audio.ended) { state.playing = false; updatePlayBtn(); } };

function stop() {
  playToken++; state.playing = false; setLoading(false);
  audio.pause(); state.pending.clear(); state.chunk = null; updatePlayBtn();
}
function pause() { playToken++; state.playing = false; audio.pause(); setLoading(false); updatePlayBtn(); }
function resume() {
  if (state.chunk && state.chunk.from === state.cur && audio.src && audio.currentTime > 0 && !audio.ended) {
    state.playing = true; audio.play(); updatePlayBtn();
  } else playFrom(state.cur);
}
function setLoading(b) { state.loading = b; $('#rPlay').classList.toggle('loading', b); updatePlayBtn(); }
function updatePlayBtn() { $('#rPlay').textContent = state.playing || state.loading ? '❚❚' : '▶'; }
function setStatus(m) { $('#rStatus').textContent = m; }

$('#rPlay').onclick = () => (state.playing || state.loading) ? pause() : resume();
$('#rBack').onclick = () => { const i = Math.max(0, state.cur - 1); state.playing ? playFrom(i) : (state.cur = i, ensureRendered(i), markCurrent(), scrollToCurrent(true), savePos()); };
$('#rFwd').onclick = () => { const i = Math.min(state.S.length - 1, (state.chunk?.to ?? state.cur) + 1); state.playing ? playFrom(i) : (state.cur = i, ensureRendered(i), markCurrent(), scrollToCurrent(true), savePos()); };
function gotoPage(p) {
  p = Math.max(0, Math.min(state.book.pageParas.length - 1, p));
  let i = state.pageStart[p];
  while (i >= state.S.length && p > 0) i = state.pageStart[--p];
  i = Math.min(i, state.S.length - 1);
  if (state.playing) playFrom(i); else { state.cur = i; renderAround(i); markCurrent(); scrollToCurrent(true); savePos(); }
}
$('#rPrev').onclick = () => { const s = state.S[state.cur]; if (!s) return; const first = state.pageStart[s.p]; gotoPage(state.cur > first ? s.p : s.p - 1); };
$('#rNext').onclick = () => { const s = state.S[state.cur]; if (s) gotoPage(s.p + 1); };

function updateMediaSession() {
  if (!('mediaSession' in navigator) || !state.book) return;
  const s = state.S[state.cur];
  navigator.mediaSession.metadata = new MediaMetadata({
    title: state.book.title, artist: currentVoice().name, album: `Página ${s ? s.p + 1 : ''}`,
    artwork: [{ src: '/icon-512.png', sizes: '512x512', type: 'image/png' }]
  });
  const ms = navigator.mediaSession;
  ms.setActionHandler('play', resume);
  ms.setActionHandler('pause', pause);
  ms.setActionHandler('previoustrack', () => $('#rBack').click());
  ms.setActionHandler('nexttrack', () => $('#rFwd').click());
}

/* ------------------------------------------------------------ Menú del lector */
$('#rMenuBtn').onclick = () => {
  if (!state.book) return;
  const fs = parseInt(localStorage.getItem('lv_fs') || '18');
  openSheet(`<h2>${esc(state.book.title)}</h2>
    <button class="menu-item" data-a="goto">Ir a página…</button>
    <button class="menu-item" data-a="export">Exportar a MP3…</button>
    <button class="menu-item" data-a="txt">Descargar texto limpio (.txt) para Kaggle</button>
    <button class="menu-item" data-a="fon">Palabras extranjeras (${Object.keys(state.book.fonetica || {}).length})…</button>
    ${state.book.hasPdf ? '<button class="menu-item" data-a="relimpiar">Volver a limpiar el PDF (índices, fotos, títulos)</button>' : ''}
    ${state.book.hasPdf ? '<button class="menu-item" data-a="ocr">Reconocer texto (OCR) de todas las páginas</button>' : ''}
    <div class="field" style="margin-top:12px"><label>Tamaño de letra <span class="val" id="fsv">${fs}</span></label>
      <input id="fs" type="range" min="14" max="26" value="${fs}"></div>
    <button class="menu-item" data-a="delete" style="color:var(--err)">Borrar libro</button>`, el => {
    $('[data-a=goto]', el).onclick = () => {
      const p = parseInt(prompt(`Página (1–${state.book.pageParas.length})`, (state.S[state.cur]?.p || 0) + 1));
      closeSheet(); if (p) gotoPage(p - 1);
    };
    $('[data-a=export]', el).onclick = exportDialog;
    $('[data-a=txt]', el).onclick = () => {
      // texto ya preparado para leer: números en letra, abreviaturas, palabras extranjeras en fonético
      const txt = state.book.pageParas.map(ps => ps.map(p => Normaliza.normalizar(p, state.book.fonetica || null)).join('\n\n'))
        .filter(Boolean).join('\n\n');
      const name = state.book.title.replace(/[^\p{L}\p{N} _-]+/gu, '').trim() || 'libro';
      const blob = new Blob([txt], { type: 'text/plain;charset=utf-8' });
      const file = new File([blob], name + '.txt', { type: 'text/plain' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) navigator.share({ files: [file], title: name }).catch(() => { });
      else { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name + '.txt'; a.click(); }
      closeSheet();
    };
    const o = $('[data-a=ocr]', el); if (o) o.onclick = () => { closeSheet(); startOcr(true); };
    $('[data-a=fon]', el).onclick = () => editorFonetica();
    const rl = $('[data-a=relimpiar]', el); if (rl) rl.onclick = () => { closeSheet(); relimpiarPdf(); };
    $('#fs', el).oninput = e => { $('#fsv').textContent = e.target.value; $('#rText').style.fontSize = e.target.value + 'px'; localStorage.setItem('lv_fs', e.target.value); };
    $('[data-a=delete]', el).onclick = () => { closeSheet(); bookMenu(state.book.id); };
  });
};
$('#rText').style.fontSize = (localStorage.getItem('lv_fs') || '18') + 'px';

/* ------------------------------------------------------------ Exportar */
function exportDialog() {
  const p = (state.S[state.cur]?.p || 0) + 1;
  const np = state.book.pageParas.length;
  openSheet(`<h2>Exportar a MP3</h2>
    <div class="hint">Genera el audio de un rango de páginas con la voz seleccionada (${esc(currentVoice().name)}) y lo une en un solo archivo.</div>
    <div class="actions-row">
      <div class="field" style="flex:1"><label>Desde página</label><input id="eFrom" type="number" min="1" max="${np}" value="${p}"></div>
      <div class="field" style="flex:1"><label>Hasta página</label><input id="eTo" type="number" min="1" max="${np}" value="${Math.min(np, p + 4)}"></div>
    </div>
    <p id="eInfo" class="muted small"></p>
    <button id="eGo" class="btn primary wide">Generar MP3</button>
    <p id="eProg" class="small"></p>`, el => {
    const info = () => {
      const v = currentVoice();
      const a = state.pageStart[Math.max(0, +$('#eFrom', el).value - 1)] ?? 0;
      const b = state.pageStart[Math.min(np, +$('#eTo', el).value)] ?? state.S.length;
      let n = 0, i = a; while (i < b) { i = chunkAt(i, v).to + 1; n++; }
      $('#eInfo', el).textContent = `${n} fragmentos` + (v.engine === 'clone' ? ` · coste máximo ≈ ${(n * 0.006).toFixed(2)} $ (lo ya escuchado no se paga)` : ' · gratis');
    };
    $('#eFrom', el).oninput = info; $('#eTo', el).oninput = info; info();
    $('#eGo', el).onclick = async () => {
      const v = currentVoice();
      const a = state.pageStart[Math.max(0, +$('#eFrom', el).value - 1)];
      const b = state.pageStart[Math.min(np, +$('#eTo', el).value)];
      const btn = $('#eGo', el); btn.disabled = true;
      const parts = []; let i = a;
      try {
        const chunks = []; while (i < b) { const c = chunkAt(i, v); chunks.push(c); i = c.to + 1; }
        let done = 0;
        const worker = async () => {
          while (chunks.length) {
            const c = chunks.shift(); const idx = parts.length; parts.push(null);
            parts[idx] = c.text ? await synth(v, c.text) : null;
            $('#eProg', el).textContent = `Generando ${++done} de ${parts.length + chunks.length}…`;
          }
        };
        await Promise.all([worker(), worker(), worker()]);
        $('#eProg', el).textContent = 'Uniendo audio…';
        const fd = new FormData();
        parts.filter(Boolean).forEach((bl, k) => fd.append('files', bl, `${k}.mp3`));
        const name = `${state.book.title} p${$('#eFrom', el).value}-${$('#eTo', el).value}`;
        fd.append('title', name); fd.append('gap', $('#setGap').value);
        const r = await api('/api/merge', { method: 'POST', body: fd });
        const blob = await r.blob();
        const url = URL.createObjectURL(blob);
        $('#eProg', el).innerHTML = `Listo (${(blob.size / 1048576).toFixed(1)} MB). <a href="${url}" download="${esc(name)}.mp3" style="color:var(--accent)">Descargar MP3</a>`;
        if (navigator.canShare && navigator.canShare({ files: [new File([blob], name + '.mp3', { type: 'audio/mpeg' })] })) {
          const sb = document.createElement('button'); sb.className = 'btn wide'; sb.style.marginTop = '8px'; sb.textContent = 'Compartir / Guardar';
          sb.onclick = () => navigator.share({ files: [new File([blob], name + '.mp3', { type: 'audio/mpeg' })], title: name }).catch(() => { });
          $('#eProg', el).after(sb);
        }
      } catch (e) { $('#eProg', el).textContent = 'Error: ' + e.message; }
      btn.disabled = false;
    };
  });
}

/* ------------------------------------------------------------ OCR */
function updateOcrBanner() {
  const b = state.book; const el = $('#ocrBanner');
  if (b?.ocrJob) { el.classList.remove('hidden'); el.innerHTML = `<span id="ocrMsg">Reconociendo texto…</span>`; return; }
  if (b?.needsOcr?.length && b.hasPdf) {
    el.classList.remove('hidden');
    el.innerHTML = `<span>${b.needsOcr.length} páginas escaneadas sin texto.</span><button class="btn" id="ocrBtn">Reconocer texto</button>`;
    $('#ocrBtn').onclick = () => startOcr(false);
  } else el.classList.add('hidden');
}
async function startOcr(all) {
  const b = state.book;
  const pdf = await DB.get('pdfs', b.id);
  if (!pdf) return alert('No está guardado el PDF original de este libro.');
  if (all && !confirm('Se volverá a leer el texto de TODAS las páginas con OCR (útil si el texto del PDF sale mal). Puede tardar bastante. ¿Seguir?')) return;
  const fd = new FormData();
  fd.append('file', pdf, 'libro.pdf');
  fd.append('pages', all ? '' : b.needsOcr.join(','));
  fd.append('lang', 'spa');
  try {
    $('#ocrBanner').classList.remove('hidden'); $('#ocrBanner').textContent = 'Subiendo PDF…';
    const j = await (await api('/api/ocr', { method: 'POST', body: fd })).json();
    b.ocrJob = j.job; await DB.put('books', b);
    updateOcrBanner(); pollOcr(j.job);
  } catch (e) { $('#ocrBanner').textContent = 'Error de OCR: ' + e.message; }
}
let ocrPolling = null;
async function pollOcr(job) {
  if (ocrPolling === job) return; ocrPolling = job;
  const bookId = state.book.id;
  while (ocrPolling === job) {
    let j;
    try { j = await (await api('/api/ocr/' + job)).json(); }
    catch (e) {
      const b = await DB.get('books', bookId); delete b.ocrJob; await DB.put('books', b);
      if (state.book?.id === bookId) { state.book = b; updateOcrBanner(); $('#ocrBanner').insertAdjacentHTML('afterbegin', '<span>El reconocimiento se interrumpió. </span>'); }
      ocrPolling = null; return;
    }
    const msg = $('#ocrMsg'); if (msg && state.book?.id === bookId) msg.textContent = `Reconociendo texto: ${j.done} de ${j.total} páginas…`;
    if (j.status !== 'running') {
      const b = await DB.get('books', bookId);
      for (const [pg, txt] of Object.entries(j.pages)) {
        const paras = textToParas(txt);
        if (paras.length) b.pageParas[+pg - 1] = paras;
      }
      b.needsOcr = (b.needsOcr || []).filter(pg => !(j.pages[pg] && j.pages[pg].trim().length > 20));
      delete b.ocrJob;
      await saveBookMeta(b);
      ocrPolling = null;
      if (state.book?.id === bookId) await openBook(bookId, false);
      refreshLibrary();
      return;
    }
    await sleep(3000);
  }
}

/* ------------------------------------------------------------ Voces */
function renderVoices() {
  $('#voiceList').innerHTML = state.voices.map(v => `<li class="voice">
    <div class="info"><div class="t">${esc(v.name)}${v.engine === 'clone' ? '<span class="tag clone">clonada</span>' : '<span class="tag">gratis</span>'}${v.vintage && v.vintage !== 'no' ? '<span class="tag">efecto antiguo</span>' : ''}</div>
      <div class="muted small">${v.engine === 'clone' ? esc(v.refName || 'Referencia propia') : esc(v.voice)}</div></div>
    <button class="icon-btn" data-play="${v.id}" aria-label="Escuchar">▶</button>
    <button class="icon-btn" data-edit="${v.id}" aria-label="Editar">✎</button></li>`).join('');
  $$('[data-edit]').forEach(b => b.onclick = () => { const v = state.voices.find(x => x.id === b.dataset.edit); v.engine === 'clone' ? cloneEditor(v) : edgeEditor(v); });
  $$('[data-play]').forEach(b => b.onclick = () => previewVoice(state.voices.find(x => x.id === b.dataset.play), null, b));
  fillVoiceSelect();
}
const SAMPLE = 'Me duele España en el cogollo del corazón. Venceréis, pero no convenceréis.';
async function previewVoice(v, text, btn) {
  const p = $('#previewAudio');
  if (btn) btn.textContent = '…';
  try {
    if (v.engine === 'clone' && !CONFIG.cloning) throw new Error('Replicate no está configurado en el servidor.');
    const blob = await synth(v, text || SAMPLE);
    p.src = URL.createObjectURL(blob); p.playbackRate = 1; await p.play();
  } catch (e) { alert('Error: ' + e.message); }
  if (btn) btn.textContent = '▶';
}
async function saveVoice(v) {
  await DB.put('voices', v);
  state.voices = await DB.all('voices');
  renderVoices(); closeSheet();
}
async function deleteVoice(v) {
  if (state.voices.length <= 1) return alert('Debe quedar al menos una voz.');
  if (!confirm('¿Borrar la voz "' + v.name + '"?')) return;
  await DB.del('voices', v.id); state.voices = await DB.all('voices'); renderVoices(); closeSheet();
}
function vintageSelect(val) {
  return `<select id="vVintage"><option value="no" ${val === 'no' ? 'selected' : ''}>Sin efecto</option>
    <option value="suave" ${val === 'suave' ? 'selected' : ''}>Radio antigua (suave)</option>
    <option value="fuerte" ${val === 'fuerte' ? 'selected' : ''}>Gramófono (fuerte)</option></select>`;
}
function rangeField(id, label, min, max, step, val, fmt = x => x) {
  return `<div class="field"><label>${label} <span class="val" id="${id}V">${fmt(val)}</span></label>
    <input id="${id}" type="range" min="${min}" max="${max}" step="${step}" value="${val}"></div>`;
}
function bindRange(el, id, fmt = x => x) { $('#' + id, el).oninput = e => $('#' + id + 'V', el).textContent = fmt(e.target.value); }

async function loadEdgeVoices() {
  if (state.edgeVoices) return state.edgeVoices;
  state.edgeVoices = await (await api('/api/voices')).json();
  return state.edgeVoices;
}

async function edgeEditor(v) {
  const isNew = !v;
  v = v || { id: uid(), name: 'Nueva voz', engine: 'edge', voice: 'es-ES-AlvaroNeural', rate: 0, pitch: 0, vintage: 'no' };
  openSheet(`<h2>${isNew ? 'Nueva voz natural' : 'Editar voz'}</h2>
    <div class="field"><label>Nombre</label><input id="vName" type="text" value="${esc(v.name)}"></div>
    <div class="field"><label>Voz base</label><select id="vVoice"><option>${esc(v.voice)}</option></select></div>
    ${rangeField('vRate', 'Velocidad', -50, 50, 1, v.rate, x => (x > 0 ? '+' : '') + x + '%')}
    ${rangeField('vPitch', 'Tono (más grave ← → más agudo)', -40, 40, 1, v.pitch, x => (x > 0 ? '+' : '') + x)}
    <div class="field"><label>Sonido</label>${vintageSelect(v.vintage)}</div>
    <div class="field"><label>Texto de prueba</label><input id="vTest" type="text" value="${esc(SAMPLE)}"></div>
    <div class="actions-row"><button id="vTry" class="btn">▶ Probar</button><button id="vSave" class="btn primary" style="flex:1">Guardar</button></div>
    ${isNew ? '' : '<button id="vDel" class="btn danger wide">Borrar voz</button>'}`, async el => {
    bindRange(el, 'vRate', x => (x > 0 ? '+' : '') + x + '%'); bindRange(el, 'vPitch', x => (x > 0 ? '+' : '') + x);
    const read = () => ({ ...v, name: $('#vName', el).value.trim() || 'Voz', voice: $('#vVoice', el).value, rate: +$('#vRate', el).value, pitch: +$('#vPitch', el).value, vintage: $('#vVintage', el).value });
    $('#vTry', el).onclick = e => previewVoice(read(), $('#vTest', el).value, e.target);
    $('#vSave', el).onclick = () => saveVoice(read());
    const d = $('#vDel', el); if (d) d.onclick = () => deleteVoice(v);
    try {
      const list = await loadEdgeVoices();
      const groups = {};
      list.forEach(x => (groups[x.locale] = groups[x.locale] || []).push(x));
      $('#vVoice', el).innerHTML = Object.entries(groups).map(([loc, vs]) => `<optgroup label="${loc}">${vs.map(x =>
        `<option value="${x.id}" ${x.id === v.voice ? 'selected' : ''}>${esc(x.id.split('-').slice(2).join('-').replace('Neural', ''))} (${x.gender === 'Male' ? 'hombre' : 'mujer'})</option>`).join('')}</optgroup>`).join('');
    } catch (e) { /* se queda con la voz actual */ }
  });
}

$('#newEdgeVoice').onclick = () => edgeEditor(null);
$('#newCloneVoice').onclick = () => cloneEditor(null);

function cloneEditor(v) {
  const isNew = !v;
  v = v || { id: uid(), name: '', engine: 'clone', reference: null, refName: '', exaggeration: 0.5, cfg_weight: 0.5, temperature: 0.8, seed: 42, language: 'es', vintage: 'no' };
  let fileObj = null, fileUrl = null, fileDur = 0;
  openSheet(`<h2>${isNew ? 'Clonar una voz' : 'Editar voz clonada'}</h2>
    ${CONFIG.cloning ? '' : '<div class="hint" style="border-color:var(--err)">El servidor aún no tiene la clave de Replicate. Puedes preparar la voz, pero no generar audio hasta configurarla.</div>'}
    <div class="hint">Sube una grabación (audio o vídeo) donde hable <b>solo esa persona</b>, sin música. Bastan 10–20 segundos. Para grabaciones de hace 100 años usa limpieza “fuerte”.</div>
    <div class="field"><label>Nombre</label><input id="cName" type="text" value="${esc(v.name)}" placeholder="Ej.: Unamuno"></div>
    <div class="field"><label>Grabación de referencia ${v.reference ? '(ya preparada: ' + esc(v.refName) + ')' : ''}</label>
      <label class="btn wide"><input id="cFile" type="file" accept="audio/*,video/*" hidden>Elegir archivo de audio o vídeo</label>
      <div id="cFileInfo" class="muted small" style="margin-top:6px"></div></div>
    <div id="cTrim" class="hidden">
      ${rangeField('cStart', 'Empieza en (s)', 0, 10, 0.5, 0, x => (+x).toFixed(1))}
      ${rangeField('cDur', 'Duración (s)', 5, 30, 1, 15)}
      <div class="field"><label>Limpieza del audio</label><select id="cClean">
        <option value="no">Sin limpiar (grabación moderna)</option><option value="normal" selected>Normal</option>
        <option value="fuerte">Fuerte (disco, noticiario antiguo)</option></select></div>
      <div class="actions-row"><button id="cOrig" class="btn">▶ Original</button><button id="cPrep" class="btn primary" style="flex:1">Preparar referencia</button></div>
    </div>
    <div id="cRefRow" class="actions-row ${v.reference ? '' : 'hidden'}"><button id="cRefPlay" class="btn wide">▶ Escuchar referencia limpia</button></div>
    <div class="field"><label>Idioma del texto</label><select id="cLang">
      ${[['es', 'Español'], ['en', 'Inglés'], ['fr', 'Francés'], ['it', 'Italiano'], ['pt', 'Portugués'], ['de', 'Alemán']].map(([k, n]) => `<option value="${k}" ${v.language === k ? 'selected' : ''}>${n}</option>`).join('')}</select></div>
    ${rangeField('cExag', 'Expresividad', 0.25, 1.5, 0.05, v.exaggeration)}
    ${rangeField('cCfg', 'Fidelidad / ritmo (bajo = más pausado)', 0.1, 1, 0.05, v.cfg_weight)}
    ${rangeField('cTemp', 'Variación', 0.4, 1.3, 0.05, v.temperature)}
    <div class="field"><label>Semilla (mismo número = voz más estable entre frases; 0 = aleatoria)</label><input id="cSeed" type="number" value="${v.seed}"></div>
    <div class="field"><label>Sonido</label>${vintageSelect(v.vintage)}</div>
    <div class="field"><label>Texto de prueba (~0,006 $ por prueba)</label><input id="cTest" type="text" value="${esc(SAMPLE)}"></div>
    <div class="actions-row"><button id="cTry" class="btn">▶ Probar</button><button id="cSave" class="btn primary" style="flex:1">Guardar voz</button></div>
    ${isNew ? '' : '<button id="cDel" class="btn danger wide">Borrar voz</button>'}
    <p id="cMsg" class="small"></p>`, el => {
    ['cExag', 'cCfg', 'cTemp'].forEach(id => bindRange(el, id));
    bindRange(el, 'cStart', x => (+x).toFixed(1)); bindRange(el, 'cDur');
    const msg = t => $('#cMsg', el).textContent = t;
    const prev = $('#previewAudio');
    $('#cFile', el).onchange = async e => {
      fileObj = e.target.files[0]; if (!fileObj) return;
      fileUrl && URL.revokeObjectURL(fileUrl); fileUrl = URL.createObjectURL(fileObj);
      $('#cFileInfo', el).textContent = fileObj.name + ' · leyendo duración…';
      fileDur = await new Promise(res => {
        const a = document.createElement(fileObj.type.startsWith('video') ? 'video' : 'audio');
        a.preload = 'metadata'; a.onloadedmetadata = () => res(a.duration); a.onerror = () => res(0); a.src = fileUrl;
      });
      if (!fileDur || !isFinite(fileDur)) {
        try { const fd = new FormData(); fd.append('file', fileObj); fileDur = (await (await api('/api/voice/probe', { method: 'POST', body: fd })).json()).duration; }
        catch { fileDur = 60; }
      }
      $('#cFileInfo', el).textContent = `${fileObj.name} · ${Math.round(fileDur)} s`;
      $('#cStart', el).max = Math.max(0, fileDur - 3);
      $('#cTrim', el).classList.remove('hidden');
      if (!$('#cName', el).value) $('#cName', el).value = fileObj.name.replace(/\.[^.]+$/, '');
    };
    $('#cOrig', el).onclick = () => {
      if (!fileUrl) return;
      prev.src = fileUrl; prev.currentTime = +$('#cStart', el).value; prev.play();
      const end = +$('#cStart', el).value + +$('#cDur', el).value;
      prev.ontimeupdate = () => { if (prev.currentTime >= end) prev.pause(); };
    };
    $('#cPrep', el).onclick = async e => {
      if (!fileObj) return;
      e.target.disabled = true; msg('Recortando y limpiando…');
      try {
        const fd = new FormData();
        fd.append('file', fileObj); fd.append('start', $('#cStart', el).value);
        fd.append('duration', $('#cDur', el).value); fd.append('clean', $('#cClean', el).value);
        const j = await (await api('/api/voice/prepare', { method: 'POST', body: fd })).json();
        v.reference = j.dataUri; v.refName = `${fileObj.name} (${$('#cStart', el).value}s, ${$('#cDur', el).value}s, ${$('#cClean', el).value})`;
        $('#cRefRow', el).classList.remove('hidden');
        msg('Referencia lista. Escúchala: debe oírse solo la voz, clara.');
        prev.ontimeupdate = null; prev.src = j.dataUri; prev.play();
      } catch (err) { msg('Error: ' + err.message); }
      e.target.disabled = false;
    };
    $('#cRefPlay', el).onclick = () => { if (v.reference) { prev.ontimeupdate = null; prev.src = v.reference; prev.play(); } };
    const read = () => ({
      ...v, name: $('#cName', el).value.trim() || 'Voz clonada', language: $('#cLang', el).value,
      exaggeration: +$('#cExag', el).value, cfg_weight: +$('#cCfg', el).value, temperature: +$('#cTemp', el).value,
      seed: parseInt($('#cSeed', el).value) || 0, vintage: $('#vVintage', el).value
    });
    $('#cTry', el).onclick = e => { if (!v.reference) return msg('Primero prepara la referencia.'); previewVoice(read(), $('#cTest', el).value, e.target); };
    $('#cSave', el).onclick = () => { if (!v.reference) return msg('Primero prepara la referencia.'); saveVoice(read()); };
    const d = $('#cDel', el); if (d) d.onclick = () => deleteVoice(v);
  });
}

/* ------------------------------------------------------------ Ajustes */
async function renderSettings() {
  $('#cloneStatus').innerHTML = CONFIG.cloning
    ? '<span style="color:var(--ok)">● Activada</span> con Replicate (Chatterbox multilingüe).'
    : '<span style="color:var(--err)">● Sin configurar.</span> Añade REPLICATE_API_TOKEN en Render → Environment.';
  $('#fonStatus').innerHTML = CONFIG.fonetica
    ? '<span style="color:var(--ok)">● Activado</span> con Gemini (gratis).'
    : '<span style="color:var(--err)">● Sin configurar.</span> Crea una clave gratis en aistudio.google.com y añádela en Render → Environment como GEMINI_API_KEY.';
  if (navigator.storage?.estimate) {
    const e = await navigator.storage.estimate();
    $('#storageInfo').textContent = `Usado en este móvil: ${(e.usage / 1048576).toFixed(1)} MB (libros, voces y audio ya generado).`;
  }
  if (navigator.storage?.persist) navigator.storage.persist().catch(() => { });
}
$('#setClean').checked = localStorage.getItem('lv_clean') !== '0';
$('#setClean').onchange = e => localStorage.setItem('lv_clean', e.target.checked ? '1' : '0');
$('#setGap').value = localStorage.getItem('lv_gap') || '0.4';
$('#setGap').onchange = e => localStorage.setItem('lv_gap', e.target.value);
$('#clearCache').onclick = async () => { if (confirm('¿Borrar todo el audio guardado? Las voces clonadas tendrán que volver a generarse (y pagarse).')) { await DB.clear('audio'); renderSettings(); } };
$('#exportVoices').onclick = async () => {
  const blob = new Blob([JSON.stringify(await DB.all('voices'))], { type: 'application/json' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'voces-lectorvoces.json'; a.click();
};
$('#importVoices').onchange = async e => {
  const f = e.target.files[0]; if (!f) return;
  try { for (const v of JSON.parse(await f.text())) if (v.id && v.engine) await DB.put('voices', v); state.voices = await DB.all('voices'); renderVoices(); alert('Voces restauradas.'); }
  catch { alert('Archivo no válido.'); }
};
$('#logout').onclick = () => { localStorage.removeItem('lv_pass'); location.reload(); };

boot();
