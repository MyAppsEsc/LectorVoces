/* normaliza.js — convierte texto escrito en texto "para leer en voz alta" (español de España).
   1.º → primero · XIII → trece · 1936 → mil novecientos treinta y seis · Sr. → señor · 25 % → veinticinco por ciento
   Funciona en el navegador (window.Normaliza) y en Node (module.exports) para las pruebas. */
(function (root) {
  'use strict';

  /* ---------------- números ---------------- */
  const U = ['cero', 'uno', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve', 'diez',
    'once', 'doce', 'trece', 'catorce', 'quince', 'dieciséis', 'diecisiete', 'dieciocho', 'diecinueve',
    'veinte', 'veintiuno', 'veintidós', 'veintitrés', 'veinticuatro', 'veinticinco', 'veintiséis',
    'veintisiete', 'veintiocho', 'veintinueve'];
  const D = ['', '', 'veinte', 'treinta', 'cuarenta', 'cincuenta', 'sesenta', 'setenta', 'ochenta', 'noventa'];
  const C = ['', 'ciento', 'doscientos', 'trescientos', 'cuatrocientos', 'quinientos', 'seiscientos',
    'setecientos', 'ochocientos', 'novecientos'];

  function menorMil(n) {
    if (n === 0) return '';
    if (n === 100) return 'cien';
    const c = Math.floor(n / 100), r = n % 100;
    let s = C[c];
    if (r) {
      const t = r < 30 ? U[r] : D[Math.floor(r / 10)] + (r % 10 ? ' y ' + U[r % 10] : '');
      s = (s ? s + ' ' : '') + t;
    }
    return s;
  }
  // "uno" → "un" delante de mil, millón o de un sustantivo
  const apocope = s => s.replace(/veintiuno$/, 'veintiún').replace(/(^| )uno$/, '$1un');

  function cardinal(n) {
    if (!Number.isFinite(n) || n < 0 || n >= 1e12) return null;
    n = Math.floor(n);
    if (n === 0) return 'cero';
    const mill = Math.floor(n / 1e6), miles = Math.floor((n % 1e6) / 1000), resto = n % 1000;
    const p = [];
    if (mill) p.push(mill === 1 ? 'un millón' : apocope(cardinal(mill)) + ' millones');
    if (miles) p.push(miles === 1 ? 'mil' : apocope(menorMil(miles)) + ' mil');
    if (resto) p.push(menorMil(resto));
    return p.join(' ');
  }

  const ORD1 = ['', 'primero', 'segundo', 'tercero', 'cuarto', 'quinto', 'sexto', 'séptimo', 'octavo', 'noveno'];
  const ORD10 = ['', 'décimo', 'vigésimo', 'trigésimo', 'cuadragésimo', 'quincuagésimo', 'sexagésimo',
    'septuagésimo', 'octogésimo', 'nonagésimo'];
  const ORD_ESP = { 11: 'undécimo', 12: 'duodécimo', 13: 'decimotercero', 14: 'decimocuarto', 15: 'decimoquinto',
    16: 'decimosexto', 17: 'decimoséptimo', 18: 'decimoctavo', 19: 'decimonoveno', 100: 'centésimo' };

  function ordinal(n, fem, apoc) {
    let s;
    if (ORD_ESP[n]) s = ORD_ESP[n];
    else if (n >= 1 && n < 10) s = ORD1[n];
    else if (n >= 10 && n < 100) s = ORD10[Math.floor(n / 10)] + (n % 10 ? ' ' + ORD1[n % 10] : '');
    else return cardinal(n);
    if (fem) return s.split(' ').map(w => w.replace(/o$/, 'a')).join(' ');
    if (apoc) s = s.replace(/(primero|tercero)$/, m => m.slice(0, -1));
    return s;
  }

  /* ---------------- números romanos ---------------- */
  const ROMANO_OK = /^M{0,3}(CM|CD|D?C{0,3})(XC|XL|L?X{0,3})(IX|IV|V?I{0,3})$/;
  function romano(r) {
    if (!r || !ROMANO_OK.test(r)) return null;
    const v = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };
    let t = 0;
    for (let i = 0; i < r.length; i++) {
      const a = v[r[i]], b = v[r[i + 1]] || 0;
      t += a < b ? -a : a;
    }
    return t || null;
  }

  /* ---------------- tablas ---------------- */
  const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre',
    'octubre', 'noviembre', 'diciembre'];

  // [expresión, sustitución]. Se aplican en orden.
  const ABREV = [
    [/\bEE\.\s?UU\./g, 'Estados Unidos'], [/\bEE\.\s?UU\b/g, 'Estados Unidos'],
    [/\bSS\.\s?MM\./g, 'sus majestades'], [/\bS\.\s?A\.\s?R\./g, 'su alteza real'],
    [/\bS\.\s?M\./g, 'su majestad'], [/\bS\.\s?S\.(?=\s+[A-ZÁÉÍÓÚ])/g, 'su santidad'],
    [/\bp\.\s?ej\./g, 'por ejemplo'], [/\ba\.\s?C\./g, 'antes de Cristo'], [/\bd\.\s?C\./g, 'después de Cristo'],
    [/\bn\.\s?º|\bnº|\bNº|\bN\.º/g, 'número'], [/\bnúms?\./gi, 'número'],
    [/\bD\.ª|\bDña\./g, 'doña'], [/\bSra\./g, 'señora'], [/\bSrta\./g, 'señorita'], [/\bSres\./g, 'señores'],
    [/\bSr\./g, 'señor'], [/\bDra\./g, 'doctora'], [/\bDr\./g, 'doctor'],
    [/\bD\.(?=\s+[A-ZÁÉÍÓÚ])/g, 'don'],
    [/\bExcma\./g, 'excelentísima'], [/\bExcmo\./g, 'excelentísimo'], [/\bIlma\./g, 'ilustrísima'], [/\bIlmo\./g, 'ilustrísimo'],
    [/\bGral\./g, 'general'], [/\bCnel\./g, 'coronel'], [/\bTte\./g, 'teniente'], [/\bSgto\./g, 'sargento'],
    [/\bCmte\./g, 'comandante'], [/\bCap\.(?=\s+[A-ZÁÉÍÓÚ][a-z])/g, 'capitán'],
    [/\bSta\./g, 'santa'], [/\bSto\./g, 'santo'], [/\bMons\./g, 'monseñor'], [/\bFr\.(?=\s+[A-ZÁÉÍÓÚ])/g, 'fray'],
    [/\bUd\./g, 'usted'], [/\bUds\./g, 'ustedes'], [/\bVd\./g, 'usted'], [/\bVds\./g, 'ustedes'],
    [/\bpágs\./gi, 'páginas'], [/\bpág\./gi, 'página'], [/\bpp\.(?=\s*\d)/g, 'páginas'], [/\bp\.(?=\s*\d)/g, 'página'],
    [/\bcaps?\.(?=\s*[\dIVXLC])/gi, 'capítulo'], [/\bvols?\./gi, 'volumen'], [/\barts?\.(?=\s*\d)/gi, 'artículo'],
    [/\baprox\./gi, 'aproximadamente'], [/\bAvda\./g, 'avenida'], [/\bavda\./g, 'avenida'], [/\bc\/(?=\s*[A-ZÁÉÍÓÚ])/g, 'calle '],
    [/\bCía\./g, 'compañía'], [/\bvs\./g, 'contra'], [/\bej\./g, 'ejemplo'], [/\bcf\./gi, 'compárese'],
    [/\bS\.\s?A\.(?=[\s,.;:]|$)/g, 'sociedad anónima'], [/\bS\.\s?L\.(?=[\s,.;:]|$)/g, 'sociedad limitada'],
  ];
  const FEM_NOMBRES = /^(Isabel|Juana|María|Cristina|Victoria|Catalina|Leonor|Urraca|Berenguela|Mariana|Ana|Blanca|Margarita|Teresa|Sancha|Elvira|Constanza|Beatriz)$/;
  const NO_NOMBRE = /^(El|La|Los|Las|Un|Una|En|De|Del|Y|O|A|Al|Por|Para|Con|Sin|Se|Su|Sus|Es|Lo|Que|Si|No|Mi|Tu|Ya|Le|Les)$/;
  const CTX_CARDINAL = 'siglos?|tomos?|vol(?:umen)?|cap[ií]tulos?|partes?|libros?|actos?|escenas?|cantos?|lecci[oó]n|temas?|apartados?|anexos?|t[ií]tulos?|art[ií]culos?|legislaturas?|milenios?|dinast[ií]as?|ap[eé]ndices?|secci[oó]n|cuadernos?|fasc[ií]culos?|jornadas?|n[uú]mero';
  const PRE_ORDINAL = 'Guerra|Rep[uú]blica|Internacional|Cruzada|Concilio|Congreso|Edici[oó]n|Plan|Asamblea|Conferencia|Bienal|Encuentro|Festival|Centenario|Premio|Reich|Imperio|Divisi[oó]n|Brigada|Cuerpo|Ej[eé]rcito|Batall[oó]n|Regimiento|Bandera|Tercio|Mundial';

  const UNIDADES = [
    ['km/h', 'kilómetros por hora'], ['km²', 'kilómetros cuadrados'], ['m²', 'metros cuadrados'], ['m³', 'metros cúbicos'],
    ['km', 'kilómetros'], ['kg', 'kilos'], ['cm', 'centímetros'], ['mm', 'milímetros'], ['ha', 'hectáreas'],
    ['m', 'metros'], ['g', 'gramos'], ['l', 'litros'], ['t', 'toneladas'], ['h', 'horas'], ['min', 'minutos'],
    ['€', 'euros'], ['$', 'dólares'], ['£', 'libras'], ['pts', 'pesetas'], ['ptas', 'pesetas'], ['pta', 'pesetas'],
    ['%', 'por ciento'], ['‰', 'por mil'],
  ];
  const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const UNI_RE = new RegExp('(\\d[\\d.,]*)\\s?(' + UNIDADES.map(u => escRe(u[0])).sort((a, b) => b.length - a.length).join('|') +
    ')(?![A-Za-zÁÉÍÓÚáéíóúñÑ0-9])', 'g');
  const UNI_MAP = Object.fromEntries(UNIDADES);

  // ¿el sustantivo que sigue es femenino? (pesetas, cartas, fotos, naciones, ciudades…)
  const FEM_EXC = /^(fotos?|manos?|motos?|radios?|veces|vez|imágenes|imagen|mujer(es)?|noches?|calles?|muertes?|leyes|ley|cárcel(es)?|clases?|fuentes?|partes?|redes|gentes?|carnes?|torres?|naves?|llaves?|suertes?|sedes?|frases?)$/i;
  const MASC_EXC = /^(días?|mapas?|problemas?|temas?|sistemas?|programas?|idiomas?|planetas?|poemas?|clima|telegramas?|dramas?|panoramas?|papas?|guardias?|policías?|tranvías?)$/i;
  function esFemenino(w) {
    if (!w) return false;
    w = w.replace(/[^\p{L}]/gu, '').toLowerCase();
    if (MASC_EXC.test(w)) return false;
    return FEM_EXC.test(w) || /as$|a$|i[oó]n(es)?$|dad(es)?$|tad(es)?$|tud(es)?$|umbre(s)?$/.test(w);
  }
  function feminizar(w) {
    // solo la parte que no va delante de "millón/millones" (que es masculino)
    const i = Math.max(w.lastIndexOf('millón'), w.lastIndexOf('millones'));
    const cab = i >= 0 ? w.slice(0, w.indexOf(' ', i) + 1) : '';
    let cola = i >= 0 ? w.slice(cab.length) : w;
    cola = cola.replace(/ientos\b/g, 'ientas').replace(/veintiún$|veintiuno$/, 'veintiuna').replace(/(^| )(un|uno)$/, '$1una');
    return cab + cola;
  }

  /* número escrito ("2.500", "3,75", "1936") → palabras */
  function numeroEscrito(s, apoc, fem) {
    const neg = s.startsWith('-') || s.startsWith('−');
    s = s.replace(/^[-−]/, '');
    let ent = s, dec = '';
    if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(s)) { [ent, dec = ''] = s.replace(/\./g, '').split(','); }
    else if (/^\d+,\d+$/.test(s)) { [ent, dec] = s.split(','); }
    else if (/^\d{1,3}( \d{3})+$/.test(s)) { ent = s.replace(/ /g, ''); }
    else if (!/^\d+$/.test(s)) return null;
    const n = parseInt(ent, 10);
    let w = cardinal(n);
    if (w == null) return null;
    if (fem && !dec) w = feminizar(w);
    else if (apoc && !dec) w = apocope(w);
    if (dec) {
      const d = dec.length <= 2 && !dec.startsWith('0') ? cardinal(parseInt(dec, 10)) : dec.split('').map(x => U[+x]).join(' ');
      w += ' coma ' + d;
    }
    return (neg ? 'menos ' : '') + w;
  }

  /* ---------------- normalizar ---------------- */
  function normalizar(texto, fonetica) {
    const finPunto = /[.!?…]["»”)]*\s*$/.test(texto);
    let t = ' ' + texto + ' ';

    // 0 · palabras extranjeras → fonética (lista del libro)
    if (fonetica) {
      const claves = Object.keys(fonetica).filter(k => k && fonetica[k]).sort((a, b) => b.length - a.length);
      for (const k of claves) {
        const re = new RegExp('(^|[^\\p{L}\\p{N}])' + escRe(k) + '(?=$|[^\\p{L}\\p{N}])', 'gu');
        t = t.replace(re, (m, pre) => pre + fonetica[k]);
      }
    }

    // 1 · marcas de nota al pie pegadas a palabras: "palabra12." "texto[3]" "(4)"
    t = t.replace(/\[\d{1,3}\]|\(\d{1,3}\)(?=[\s.,;:])/g, '')
      .replace(/([a-záéíóúñ»”"\)])\d{1,3}(?=[\s.,;:])/g, '$1')
      .replace(/([a-záéíóúñ])[¹²³⁴⁵⁶⁷⁸⁹⁰]+/g, '$1');

    // 2 · abreviaturas
    for (const [re, sub] of ABREV) t = t.replace(re, sub);
    t = t.replace(/\betc\.(?=\s*$)/g, 'etcétera.').replace(/\betc\./g, 'etcétera');

    // 3 · fechas 14/04/1931, 14-4-1931
    t = t.replace(/\b(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})\b/g, (m, d, mo, a) => {
      d = +d; mo = +mo;
      if (d < 1 || d > 31 || mo < 1 || mo > 12) return m;
      return `${d === 1 ? 'uno' : cardinal(d)} de ${MESES[mo - 1]} de ${a}`;
    });

    // 4 · grados y ordinales: 20 °C · 1.º · 1ª · 3er · 2.ª
    t = t.replace(/(\d+(?:,\d+)?)\s?°\s?([CF])\b/g, (m, n, u) => `${n} grados ${u === 'C' ? 'centígrados' : 'Fahrenheit'}`);
    t = t.replace(/\b(\d{1,3})\s?\.?\s?(º|°|ª|o\.|a\.|er|ero|era)(?![\p{L}])\s*(\S*)/gu, (m, n, suf, sig) => {
      n = +n;
      if (suf === '°' && n > 50) return `${n} grados ${sig}`;
      if ((suf === 'o.' || suf === 'a.') && !/^[a-záéíóúñ]/.test(sig)) return m; // "1 o. ..." no es ordinal
      const fem = suf === 'ª' || suf === 'a.' || suf === 'era';
      const apoc = suf === 'er' || (!fem && sig && /^[a-záéíóúñA-ZÁÉÍÓÚ]/.test(sig) && !/^(de|del|y|o|a|en)$/i.test(sig));
      return ordinal(n, fem, apoc) + (sig ? ' ' + sig : '');
    });

    // 5 · números romanos
    const R = '([IVXLCDM]{1,7})';
    t = t.replace(new RegExp(`\\b(${CTX_CARDINAL})\\s+${R}\\b`, 'giu'), (m, w, r) => {
      const n = romano(r); return n ? `${w} ${cardinal(n)}` : m;
    });
    t = t.replace(new RegExp(`\\b${R}\\s+(${PRE_ORDINAL})\\b`, 'gu'), (m, r, w) => {
      const n = romano(r); if (!n || n > 100) return m;
      const fem = /a$|ón$|ión$/i.test(w) && !/^(Plan|Reich|Imperio|Concilio|Congreso|Encuentro|Festival|Centenario|Premio|Cuerpo|Ejército|Batallón|Regimiento|Tercio|Mundial)$/i.test(w);
      return `${ordinal(n, fem, !fem)} ${w}`;
    });
    t = t.replace(new RegExp(`\\b([A-ZÁÉÍÓÚ][a-záéíóúñ]+)\\s+${R}(?![\\p{L}\\d])`, 'gu'), (m, nom, r) => {
      if (NO_NOMBRE.test(nom)) return m;
      const n = romano(r); if (!n) return m;
      return `${nom} ${n <= 10 ? ordinal(n, FEM_NOMBRES.test(nom), false) : cardinal(n)}`;
    });
    // romano al principio de un título: "IV. La guerra" → "Cuatro. La guerra"
    t = t.replace(new RegExp(`^(\\s*)${R}([.:\\-—]\\s)`, 'u'), (m, sp, r, rest) => {
      const n = romano(r); if (!n) return m;
      const w = cardinal(n); return sp + w[0].toUpperCase() + w.slice(1) + rest;
    });

    // 6 · horas "8:30 h", "a las 20.15 horas"
    t = t.replace(/\b(\d{1,2})[:.](\d{2})\s?(h\b|horas\b)/g, (m, h, mi) => {
      h = +h; mi = +mi; if (h > 24 || mi > 59) return m;
      return `${cardinal(h)}${mi ? ' y ' + cardinal(mi) : ''} horas`;
    });

    // 7 · intervalos 1936-1939 → 1936 a 1939
    t = t.replace(/\b(entre\s+(?:los\s+años\s+|el\s+|los\s+)?)(\d{1,4})\s?[-–]\s?(\d{1,4})\b/gi, '$1$2 y $3');
    t = t.replace(/\b(\d{1,4})\s?[-–]\s?(\d{1,4})\b/g, '$1 a $2');

    // 8 · unidades y monedas tras números
    t = t.replace(UNI_RE, (m, n, u) => `${n} ${UNI_MAP[u]}`);
    t = t.replace(/([€$£])\s?(\d[\d.,]*)/g, (m, s, n) => `${n} ${UNI_MAP[s]}`);

    // 9 · números sueltos
    t = t.replace(/(^|[^\p{L}\d.,])([-−]?\d{1,3}(?:\.\d{3})+(?:,\d+)?|[-−]?\d+(?:,\d+)?)(?![\p{L}\d])(\s*)(\S*)/gu, (m, pre, num, sp, sig) => {
      const apoc = sig && /^[a-záéíóúñ]/.test(sig) && !/^(de|del|por|y|o|a|en|coma|que|mil|millones?)$/.test(sig);
      const w = numeroEscrito(num, apoc, apoc && esFemenino(sig));
      return w == null ? m : pre + w + sp + sig;
    });

    // 10 · símbolos
    t = t.replace(/\s&\s/g, ' y ').replace(/§\s?/g, 'sección ').replace(/\s\+\s/g, ' más ')
      .replace(/(\p{L})\/(\p{L})/gu, '$1 o $2').replace(/[*#†‡¶•▪■◆]/g, '')
      .replace(/_{2,}|\.{4,}|…{2,}/g, ' ');

    // 11 · frases enteras en MAYÚSCULAS (títulos): pasarlas a minúsculas para que no se deletreen
    t = t.replace(/[A-ZÁÉÍÓÚÜÑ][A-ZÁÉÍÓÚÜÑ ,.;:'"«»\-—¿?¡!]{12,}/g, m => {
      if ((m.match(/[A-ZÁÉÍÓÚÜÑ]/g) || []).length < 8) return m;
      const low = m.toLowerCase();
      return low[0].toUpperCase() + low.slice(1);
    });

    // palabras sueltas en MAYÚSCULAS de 6 letras o más (CAPÍTULO, PRÓLOGO): no son siglas
    t = t.replace(/\b[A-ZÁÉÍÓÚÜÑ]{6,}\b/g, m => m[0] + m.slice(1).toLowerCase());
    // dos pasadas para números seguidos ("23 45")
    t = t.replace(/(^|[^\p{L}\d.,])(\d+)(?![\p{L}\d])/gu, (m, pre, num) => { const w = numeroEscrito(num); return w == null ? m : pre + w; });
    t = t.replace(/\s+/g, ' ').replace(/ ([,.;:!?»)])/g, '$1').trim();
    if (finPunto && !/[.!?…]["»”)]*$/.test(t)) t += '.';
    return t;
  }

  const api = { normalizar, cardinal, ordinal, romano };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Normaliza = api;
})(typeof window !== 'undefined' ? window : globalThis);
