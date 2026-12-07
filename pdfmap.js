// GeoTrilha — PDF georreferenciado (GeoPDF ISO 32000 e OGC LGIDict)
import * as db from './db.js';
import { loadScript, canvasToBlob, uid } from './util.js';
import { resolveCrs, lgiProjToProj4, geogOf } from './crs.js';
import { dist } from './geo.js';

let pdfjsP = null;
export function getPdfjs() {
  if (!pdfjsP) {
    pdfjsP = import('./pdf.min.js').then((m) => {
      m.GlobalWorkerOptions.workerSrc = new URL('./pdf.worker.min.js', import.meta.url).href;
      return m;
    });
  }
  return pdfjsP;
}

export class GeoError extends Error {}

/* ---------------- leitura da georreferência ---------------- */
export async function parseGeoref(bytes) {
  const PDFLib = await loadScript('./pdf-lib.min.js', 'PDFLib');
  const { PDFDocument, PDFName, PDFArray, PDFDict, PDFNumber, PDFString, PDFHexString } = PDFLib;
  let doc;
  try {
    doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: false });
  } catch (e) {
    throw new GeoError('Não consegui ler a estrutura deste PDF (' + e.message + ').');
  }
  const N = (o) => (o instanceof PDFNumber ? o.asNumber() : o instanceof PDFString || o instanceof PDFHexString ? parseFloat(o.decodeText()) : NaN);
  const S = (o) => (o instanceof PDFString || o instanceof PDFHexString ? o.decodeText() : o instanceof PDFName ? o.decodeText() : o instanceof PDFNumber ? String(o.asNumber()) : null);
  const A = (o) => (o instanceof PDFArray ? Array.from({ length: o.size() }, (_, i) => o.lookup(i)) : null);
  const D = (o) => (o instanceof PDFDict ? o : null);
  const get = (d, k) => (d ? d.lookup(PDFName.of(k)) : undefined);
  const isName = (o, v) => o instanceof PDFName && o.decodeText() === v;

  const out = [];
  const pages = doc.getPages();
  for (let pi = 0; pi < pages.length; pi++) {
    const node = pages[pi].node;
    // --- ISO 32000 (Adobe): /VP [ << /BBox /Measure << /Subtype /GEO /GPTS /LPTS /GCS >> >> ]
    const vp = A(get(node, 'VP'));
    let found = false;
    if (vp) {
      let best = null;
      for (const v of vp) {
        const vd = D(v);
        if (!vd) continue;
        const m = D(get(vd, 'Measure'));
        if (!m || !isName(get(m, 'Subtype'), 'GEO')) continue;
        const bb = (A(get(vd, 'BBox')) || []).map(N);
        if (bb.length !== 4 || bb.some(isNaN)) continue;
        const area = Math.abs((bb[2] - bb[0]) * (bb[3] - bb[1]));
        if (!best || area > best.area) best = { vd, m, bb, area };
      }
      if (best) {
        const m = best.m;
        const gpts = (A(get(m, 'lgit:GPTS')) || A(get(m, 'GPTS')) || []).map(N);
        let lpts = (A(get(m, 'lgit:LPTS')) || A(get(m, 'LPTS')) || []).map(N);
        const bounds = (A(get(m, 'lgit:Bounds')) || A(get(m, 'Bounds')) || []).map(N);
        if (lpts.length !== gpts.length && bounds.length === gpts.length) lpts = bounds;
        const gcs = D(get(m, 'GCS'));
        const epsgO = get(gcs, 'EPSG');
        const epsg = epsgO instanceof PDFNumber ? epsgO.asNumber() : null;
        const wkt = S(get(gcs, 'WKT'));
        if (gpts.length >= 6 && gpts.length % 2 === 0 && lpts.length === gpts.length && !gpts.some(isNaN) && !lpts.some(isNaN)) {
          out.push({ pageIndex: pi, kind: 'iso', bbox: best.bb, gpts, lpts, epsg, wkt, name: S(get(best.vd, 'Name')) });
          found = true;
        }
      }
    }
    if (found) continue;
    // --- OGC Best Practice: /LGIDict
    const lo = get(node, 'LGIDict');
    const list = lo instanceof PDFArray ? A(lo) : lo ? [lo] : [];
    let bestL = null;
    for (const l0 of list) {
      const l = D(l0);
      if (!l || !isName(get(l, 'Type'), 'LGIDict')) continue;
      const nl = (A(get(l, 'Neatline')) || []).map(N);
      let area = 0;
      if (nl.length >= 4 && !nl.some(isNaN)) {
        const xs = nl.filter((_, i) => i % 2 === 0), ys = nl.filter((_, i) => i % 2 === 1);
        area = (Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys));
      }
      const ctm = (A(get(l, 'CTM')) || []).map(N);
      const reg = (A(get(l, 'Registration')) || []).map((r) => (A(r) || []).map(N)).filter((r) => r.length === 4 && !r.some(isNaN));
      const pd = D(get(l, 'Projection'));
      if (!pd || !((ctm.length === 6 && !ctm.some(isNaN)) || reg.length >= 2)) continue;
      const datumO = get(pd, 'Datum');
      let datum = null;
      if (datumO instanceof PDFString || datumO instanceof PDFHexString) datum = S(datumO);
      else if (D(datumO)) {
        const eo = get(datumO, 'Ellipsoid');
        let ell = null;
        if (D(eo)) ell = { a: N(get(eo, 'SemiMajorAxis')), rf: N(get(eo, 'InvFlattening')) || 0, b: N(get(eo, 'SemiMinorAxis')) || 0 };
        else if (eo) ell = S(eo);
        const two = D(get(datumO, 'ToWGS84'));
        const tw = two ? ['dx', 'dy', 'dz', 'rx', 'ry', 'rz', 'sf'].map((k) => N(get(two, k))).map((v) => (isNaN(v) ? 0 : v)) : null;
        datum = { ell, tw, desc: S(get(datumO, 'Description')) };
      }
      const p = {};
      for (const k of ['OriginLatitude', 'CentralMeridian', 'ScaleFactor', 'FalseEasting', 'FalseNorthing', 'StandardParallelOne', 'StandardParallelTwo']) {
        const v = N(get(pd, k));
        if (!isNaN(v)) p[k] = v;
      }
      const proj = { type: S(get(pd, 'ProjectionType')), zone: N(get(pd, 'Zone')), hemisphere: S(get(pd, 'Hemisphere')), units: S(get(pd, 'Units')), datum, p };
      if (!bestL || area >= bestL.area) bestL = { area, nl, ctm: ctm.length === 6 && !ctm.some(isNaN) ? ctm : null, reg, proj };
    }
    if (bestL) out.push({ pageIndex: pi, kind: 'lgi', ...bestL });
  }
  return { infos: out, pageCount: pages.length };
}

/* ---------------- álgebra ---------------- */
function solve(A, b) { // eliminação de Gauss com pivotamento parcial
  const n = b.length;
  const M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-14) throw new Error('sistema singular');
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((r, i) => r[n] / r[i]);
}
export function applyH(H, x, y) {
  const w = H[6] * x + H[7] * y + H[8];
  return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
}
export function invH(H) {
  const [a, b, c, d, e, f, g, h, i] = H;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (!det) throw new Error('transformação não inversível');
  return [A, -(b * i - c * h), b * f - c * e, B, a * i - c * g, -(a * f - c * d), C, -(a * h - b * g), a * e - b * d].map((v) => v / det);
}
const mulH = (P, Q) => {
  const R = new Array(9).fill(0);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) for (let k = 0; k < 3; k++) R[r * 3 + c] += P[r * 3 + k] * Q[k * 3 + c];
  return R;
};
/** Ajuste afim por mínimos quadrados (src -> dst). Com 2 pontos, similaridade. */
export function fitAffine(src, dst) {
  const n = src.length;
  const mx = src.reduce((s, p) => s + p[0], 0) / n, my = src.reduce((s, p) => s + p[1], 0) / n;
  const ux = dst.reduce((s, p) => s + p[0], 0) / n, uy = dst.reduce((s, p) => s + p[1], 0) / n;
  if (n === 2) {
    const dx = src[1][0] - src[0][0], dy = src[1][1] - src[0][1];
    const ex = dst[1][0] - dst[0][0], ey = dst[1][1] - dst[0][1];
    const den = dx * dx + dy * dy;
    const a = (dx * ex + dy * ey) / den, b = (dx * ey - dy * ex) / den;
    // [ex,ey] = [[a,-b],[b,a]]·[dx,dy]
    return [a, -b, ux - a * mx + b * my, b, a, uy - b * mx - a * my, 0, 0, 1];
  }
  let sxx = 0, sxy = 0, syy = 0, sxu = 0, syu = 0, sxv = 0, syv = 0;
  for (let i = 0; i < n; i++) {
    const x = src[i][0] - mx, y = src[i][1] - my, u = dst[i][0] - ux, v = dst[i][1] - uy;
    sxx += x * x; sxy += x * y; syy += y * y; sxu += x * u; syu += y * u; sxv += x * v; syv += y * v;
  }
  const [a, c] = solve([[sxx, sxy], [sxy, syy]], [sxu, syu]);
  const [b, d] = solve([[sxx, sxy], [sxy, syy]], [sxv, syv]);
  return [a, c, ux - a * mx - c * my, b, d, uy - b * mx - d * my, 0, 0, 1];
}
/** Homografia (>=4 pontos), com normalização. */
export function fitHomography(src, dst) {
  const nrm = (pts) => {
    const n = pts.length, mx = pts.reduce((s, p) => s + p[0], 0) / n, my = pts.reduce((s, p) => s + p[1], 0) / n;
    const sc = Math.SQRT2 / (pts.reduce((s, p) => s + Math.hypot(p[0] - mx, p[1] - my), 0) / n || 1);
    return { T: [sc, 0, -sc * mx, 0, sc, -sc * my, 0, 0, 1], p: pts.map((p) => [(p[0] - mx) * sc, (p[1] - my) * sc]) };
  };
  const S = nrm(src), Dn = nrm(dst);
  const AtA = Array.from({ length: 8 }, () => new Array(8).fill(0)), Atb = new Array(8).fill(0);
  for (let i = 0; i < src.length; i++) {
    const [x, y] = S.p[i], [u, v] = Dn.p[i];
    const rows = [[x, y, 1, 0, 0, 0, -u * x, -u * y, u], [0, 0, 0, x, y, 1, -v * x, -v * y, v]];
    for (const r of rows) for (let j = 0; j < 8; j++) { Atb[j] += r[j] * r[8]; for (let k = 0; k < 8; k++) AtA[j][k] += r[j] * r[k]; }
  }
  const h = solve(AtA, Atb);
  const Hn = [...h, 1];
  return mulH(invH(Dn.T), mulH(Hn, S.T));
}
function rmsErr(H, src, dst) {
  let s = 0;
  for (let i = 0; i < src.length; i++) { const p = applyH(H, src[i][0], src[i][1]); s += (p[0] - dst[i][0]) ** 2 + (p[1] - dst[i][1]) ** 2; }
  return Math.sqrt(s / src.length);
}

/* ---------------- cálculo da georreferência ---------------- */
/** viewport: PageViewport do pdf.js na escala de renderização máxima */
export function computeGeoref(info, viewport) {
  const V = viewport.transform; // [a b c d e f]: px = a*x + c*y + e ; py = b*x + d*y + f
  const VH = [V[0], V[2], V[4], V[1], V[3], V[5], 0, 0, 1];
  const toPx = (x, y) => applyH(VH, x, y);
  let crs, H, src = [], dst = [], neat = [], note = '';
  if (info.kind === 'iso') {
    crs = resolveCrs(info.epsg, info.wkt);
    const [x1, y1, x2, y2] = info.bbox;
    const n = info.gpts.length / 2;
    let northEast = false;
    if (crs && !crs.geog) for (let i = 0; i < n; i++) if (Math.abs(info.gpts[2 * i]) > 91 || Math.abs(info.gpts[2 * i + 1]) > 361) northEast = true;
    let fwd = null;
    if (crs && !crs.geog && !northEast) fwd = proj4(geogOf(crs.def), crs.def);
    for (let i = 0; i < n; i++) {
      const lat = info.gpts[2 * i], lon = info.gpts[2 * i + 1];
      const u = info.lpts[2 * i], v = info.lpts[2 * i + 1];
      dst.push(toPx(x1 + u * (x2 - x1), y1 + v * (y2 - y1)));
      if (!crs) src.push([lon, lat]);
      else if (crs.geog) src.push([lon, lat]);
      else if (northEast) src.push([lon, lat]); // já em (norte, leste)
      else src.push(fwd.forward([lon, lat]));
    }
    neat = [[x1, y1], [x2, y1], [x2, y2], [x1, y2]].map(([x, y]) => toPx(x, y));
    if (!crs) {
      crs = { def: 'WGS84', label: 'Sem CRS declarado (assumido WGS 84)', geog: true };
      note = 'CRS não identificado; usei as coordenadas geográficas dos cantos.';
    }
    H = src.length >= 4 ? fitAffine(src, dst) : fitAffine(src, dst);
    if (src.length >= 4 && rmsErr(H, src, dst) > 1.5) {
      const Hh = fitHomography(src, dst);
      if (rmsErr(Hh, src, dst) < rmsErr(H, src, dst)) H = Hh;
    }
  } else if (info.kind === 'lgi') {
    crs = lgiProjToProj4(info.proj);
    if (!crs) throw new GeoError('Projeção do PDF não suportada: ' + (info.proj.type || '?'));
    if (info.ctm) {
      const C = info.ctm; // usuário PDF -> coordenadas do mapa
      const CH = [C[0], C[2], C[4], C[1], C[3], C[5], 0, 0, 1];
      H = mulH(VH, invH(CH));
      const iC = invH(CH);
      for (const [x, y] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
        const e = applyH(CH, x * 1000, y * 1000);
        src.push(e); dst.push(toPx(...applyH(iC, e[0], e[1])));
      }
    } else {
      for (const r of info.reg) { dst.push(toPx(r[0], r[1])); src.push([r[2], r[3]]); }
      H = fitAffine(src, dst);
    }
    const nl = info.nl || [];
    if (nl.length >= 8) for (let i = 0; i < nl.length; i += 2) neat.push(toPx(nl[i], nl[i + 1]));
    else if (nl.length === 4) neat = [[nl[0], nl[1]], [nl[2], nl[1]], [nl[2], nl[3]], [nl[0], nl[3]]].map(([x, y]) => toPx(x, y));
  } else throw new GeoError('Tipo de georreferência desconhecido.');
  const Hi = invH(H);
  const rms = rmsErr(H, src, dst);
  return { def: crs.def, label: crs.label, geog: !!crs.geog, kind: info.kind, H, Hi, rms, neat, note };
}

/* ---------------- transformação em uso ---------------- */
const convCache = new Map();
function conv(def) {
  if (def === 'WGS84') return null;
  if (!convCache.has(def)) convCache.set(def, proj4('WGS84', def));
  return convCache.get(def);
}
export function makeTransform(rec) {
  const g = rec.georef;
  const c = conv(g.def);
  const t = {
    W: rec.W, H: rec.H, Z: rec.Z,
    toPx(lat, lon) {
      const [E, N] = c ? c.forward([lon, lat]) : [lon, lat];
      return applyH(g.H, E, N);
    },
    fromPx(x, y) {
      const [E, N] = applyH(g.Hi, x, y);
      const [lon, lat] = c ? c.inverse([E, N]) : [E, N];
      return { lat, lon };
    },
    mPerPx(x, y) {
      const a = t.fromPx(x, y), b = t.fromPx(x + 20, y);
      return dist(a.lat, a.lon, b.lat, b.lon) / 20;
    },
    /** ângulo (graus, horário) do "para cima" da tela até o norte */
    northAngle(x, y) {
      const p = t.fromPx(x, y);
      const q = t.toPx(p.lat + 0.001, p.lon);
      return (Math.atan2(q[0] - x, -(q[1] - y)) * 180) / Math.PI;
    },
    inside(x, y, m = 0) { return x >= -m && y >= -m && x <= rec.W + m && y <= rec.H + m; },
  };
  return t;
}

/* ---------------- renderização em pirâmide de tiles ---------------- */
let tileFmt = null;
function tileFormat() {
  if (tileFmt) return tileFmt;
  const c = document.createElement('canvas');
  c.width = c.height = 2;
  tileFmt = c.toDataURL('image/webp').startsWith('data:image/webp') ? { type: 'image/webp', q: 0.82 } : { type: 'image/jpeg', q: 0.86 };
  return tileFmt;
}
export const PDF_BG = '#e7eae6';
export const QUALITY = { normal: 24e6, alta: 48e6, maxima: 96e6 };

export async function importPdf(file, { quality = 'alta', pageIndex = null, onProgress = () => {}, signal } = {}) {
  onProgress({ msg: 'Lendo o arquivo…', p: 0.01 });
  const buf = await file.arrayBuffer();
  onProgress({ msg: 'Procurando georreferência…', p: 0.03 });
  const { infos, pageCount } = await parseGeoref(new Uint8Array(buf));
  if (!infos.length) {
    throw new GeoError('Este PDF não tem georreferência. No QGIS, exporte o layout com a opção "Criar PDF geoespacial (GeoPDF)" marcada; no ArcGIS, marque "Exportar informações de georreferência".');
  }
  const info = pageIndex != null ? infos.find((i) => i.pageIndex === pageIndex) || infos[0] : infos[0];
  const pdfjs = await getPdfjs();
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buf), isEvalSupported: false, useSystemFonts: true }).promise;
  const id = uid('pdf_');
  try {
    const page = await doc.getPage(info.pageIndex + 1);
    const vp1 = page.getViewport({ scale: 1 });
    const maxPx = QUALITY[quality] || QUALITY.alta;
    const scale = Math.min(5, Math.sqrt(maxPx / (vp1.width * vp1.height)));
    const vpFull = page.getViewport({ scale });
    const W = Math.ceil(vpFull.width), H = Math.ceil(vpFull.height);
    const Z = Math.max(0, Math.ceil(Math.log2(Math.max(W, H) / 256)));
    const geo = computeGeoref(info, vpFull);
    const rec = { id, name: file.name.replace(/\.pdf$/i, ''), created: new Date().toISOString(), W, H, Z, scale, pageIndex: info.pageIndex, pageCount, georef: geo, fileSize: file.size };
    const tr = makeTransform(rec);
    // validação
    const c = tr.fromPx(W / 2, H / 2), mpp = tr.mPerPx(W / 2, H / 2);
    if (!isFinite(c.lat) || !isFinite(c.lon) || Math.abs(c.lat) > 90 || !(mpp > 1e-4 && mpp < 1e5)) {
      throw new GeoError('A georreferência deste PDF parece inválida (coordenadas fora do esperado).');
    }
    const ring = (geo.neat.length >= 3 ? geo.neat : [[0, 0], [W, 0], [W, H], [0, H]]).map(([x, y]) => { const p = tr.fromPx(x, y); return [p.lon, p.lat]; });
    rec.footprint = ring;
    rec.center = c;
    rec.mPerPx = mpp;
    const fmt = tileFormat();
    rec.tileType = fmt.type;
    rec.bytes = await renderPyramid(page, id, scale, W, H, Z, fmt, onProgress, signal);
    await db.put('pdfmaps', rec);
    return rec;
  } catch (e) {
    await db.delRange('pdftiles', db.prefixRange(id + '/')).catch(() => {});
    throw e;
  } finally {
    doc.destroy();
  }
}

async function renderPyramid(page, id, fullScale, W, H, Z, fmt, onProgress, signal) {
  const CH = 2048;
  const levels = [];
  for (let z = Z; z >= 0; z--) {
    const f = 2 ** (Z - z);
    levels.push({ z, f, w: Math.ceil(W / f), h: Math.ceil(H / f), s: fullScale / f });
  }
  const total = levels.reduce((s, l) => s + l.w * l.h, 0);
  let doneArea = 0, bytes = 0;
  const chunk = document.createElement('canvas');
  const tile = document.createElement('canvas');
  tile.width = tile.height = 256;
  const tctx = tile.getContext('2d');
  for (const L of levels) {
    const vp = page.getViewport({ scale: L.s });
    for (let cy = 0; cy * CH < L.h; cy++) {
      for (let cx = 0; cx * CH < L.w; cx++) {
        if (signal && signal.aborted) throw new DOMException('Cancelado', 'AbortError');
        const cw = Math.min(CH, L.w - cx * CH), chh = Math.min(CH, L.h - cy * CH);
        chunk.width = cw; chunk.height = chh;
        const ctx = chunk.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, cw, chh);
        await page.render({ canvasContext: ctx, viewport: vp, transform: [1, 0, 0, 1, -cx * CH, -cy * CH], background: '#ffffff' }).promise;
        const entries = [];
        for (let ty = 0; ty * 256 < chh; ty++) {
          for (let tx = 0; tx * 256 < cw; tx++) {
            const sw = Math.min(256, cw - tx * 256), sh = Math.min(256, chh - ty * 256);
            tctx.fillStyle = PDF_BG;
            tctx.fillRect(0, 0, 256, 256);
            tctx.drawImage(chunk, tx * 256, ty * 256, sw, sh, 0, 0, sw, sh);
            const blob = await canvasToBlob(tile, fmt.type, fmt.q);
            const ab = await blob.arrayBuffer();
            bytes += ab.byteLength;
            const gx = (cx * CH) / 256 + tx, gy = (cy * CH) / 256 + ty;
            entries.push([`${id}/${L.z}/${gx}/${gy}`, ab]);
          }
        }
        await db.putMany('pdftiles', entries);
        doneArea += cw * chh;
        onProgress({ msg: `Gerando mapa offline (nível ${Z - L.z + 1} de ${Z + 1})…`, p: 0.05 + 0.95 * (doneArea / total) });
      }
    }
  }
  chunk.width = chunk.height = 0;
  return bytes;
}

export async function deletePdf(id) {
  await db.delRange('pdftiles', db.prefixRange(id + '/'));
  await db.del('pdfmaps', id);
}

/* ---------------- camada Leaflet ---------------- */
export function pdfCRS(rec) {
  const s = 1 / 2 ** rec.Z;
  return L.extend({}, L.CRS.Simple, { transformation: new L.Transformation(s, 0, s, 0) });
}
const BLANK = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
export function pdfLayer(rec) {
  const Layer = L.TileLayer.extend({
    createTile(coords, done) {
      const img = document.createElement('img');
      img.alt = '';
      const { x, y, z } = coords;
      const f = 2 ** (rec.Z - z);
      if (x < 0 || y < 0 || x * 256 >= rec.W / f || y * 256 >= rec.H / f) { img.src = BLANK; setTimeout(() => done(null, img)); return img; }
      db.get('pdftiles', `${rec.id}/${z}/${x}/${y}`).then((buf) => {
        if (!buf) { img.src = BLANK; done(null, img); return; }
        const url = URL.createObjectURL(new Blob([buf], { type: rec.tileType }));
        img.onload = () => { URL.revokeObjectURL(url); done(null, img); };
        img.onerror = () => { URL.revokeObjectURL(url); done(null, img); };
        img.src = url;
      }, () => { img.src = BLANK; done(null, img); });
      return img;
    },
  });
  return new Layer('', {
    tileSize: 256, minZoom: -2, maxNativeZoom: rec.Z, maxZoom: rec.Z + 3, noWrap: true,
    bounds: L.latLngBounds([0, 0], [rec.H, rec.W]), keepBuffer: 3,
  });
}
