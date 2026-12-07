// GeoTrilha — modelo digital de elevação (Terrain Tiles / AWS Open Data)
// Usado para: altitude do terreno, relevo sombreado e curvas de nível (tudo offline após baixar a área).
import * as db from './db.js';
import { lat2tile, lon2tile } from './geo.js';

export const DEM_URL = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'; // CORS liberado (AWS Open Data)
export const DEM_MAXZ = 13;
export const DEM_ATTR = 'Relevo: <a href="https://registry.opendata.aws/terrain-tiles/">Terrain Tiles</a> (SRTM)';

const cache = new Map(); // key -> Float32Array | null
const pending = new Map();
const MAX_CACHE = 64;

export const demKey = (z, x, y) => `dem/${z}/${x}/${y}`;

async function decodeTerrarium(buf) {
  const blob = new Blob([buf], { type: 'image/png' });
  let bmp;
  try { bmp = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' }); }
  catch (e) { bmp = await createImageBitmap(blob); }
  const c = document.createElement('canvas');
  c.width = 256; c.height = 256;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0, 256, 256);
  bmp.close && bmp.close();
  const d = ctx.getImageData(0, 0, 256, 256).data;
  const out = new Float32Array(256 * 256);
  for (let i = 0, j = 0; i < out.length; i++, j += 4) out[i] = d[j] * 256 + d[j + 1] + d[j + 2] / 256 - 32768;
  c.width = c.height = 0;
  return out;
}

export async function fetchDemBuffer(z, x, y, signal) {
  const url = DEM_URL.replace('{z}', z).replace('{x}', x).replace('{y}', y);
  const r = await fetch(url, { mode: 'cors', signal });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.arrayBuffer();
}

/** Carrega tile de elevação (memória → IndexedDB → rede, guardando no IndexedDB). */
export function getDemTile(z, x, y, { network = true } = {}) {
  const n = 2 ** z;
  if (y < 0 || y >= n) return Promise.resolve(null);
  x = ((x % n) + n) % n;
  const k = demKey(z, x, y);
  if (cache.has(k)) {
    const v = cache.get(k);
    if (v || !network || !navigator.onLine) { cache.delete(k); cache.set(k, v); return Promise.resolve(v); }
  }
  if (pending.has(k)) return pending.get(k);
  const p = (async () => {
    let buf = null;
    try { buf = await db.get('tiles', k); } catch (e) { /* ignore */ }
    if (!buf && network && navigator.onLine) {
      try {
        buf = await fetchDemBuffer(z, x, y);
        db.put('tiles', buf, k).catch(() => {});
      } catch (e) { buf = null; }
    }
    let arr = null;
    if (buf) { try { arr = await decodeTerrarium(buf); } catch (e) { arr = null; } }
    cache.set(k, arr);
    if (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
    pending.delete(k);
    return arr;
  })();
  pending.set(k, p);
  return p;
}

/** Elevação do terreno (m) por interpolação bilinear. null se não houver dado. */
export async function elevationAt(lat, lon) {
  const z = DEM_MAXZ;
  const gx = lon2tile(lon, z) * 256 - 0.5, gy = lat2tile(lat, z) * 256 - 0.5;
  const x0 = Math.floor(gx), y0 = Math.floor(gy);
  const tiles = new Map();
  const need = new Set();
  for (const [px, py] of [[x0, y0], [x0 + 1, y0], [x0, y0 + 1], [x0 + 1, y0 + 1]]) need.add(`${px >> 8},${py >> 8}`);
  for (const t of need) {
    const [tx, ty] = t.split(',').map(Number);
    tiles.set(t, await getDemTile(z, tx, ty));
  }
  const px = (X, Y) => {
    const t = tiles.get(`${X >> 8},${Y >> 8}`);
    if (!t) return NaN;
    return t[(Y & 255) * 256 + (X & 255)];
  };
  const fx = gx - x0, fy = gy - y0;
  const v00 = px(x0, y0), v10 = px(x0 + 1, y0), v01 = px(x0, y0 + 1), v11 = px(x0 + 1, y0 + 1);
  const vals = [v00, v10, v01, v11];
  if (vals.some((v) => isNaN(v))) {
    const ok = vals.filter((v) => !isNaN(v));
    return ok.length ? ok.reduce((a, b) => a + b) / ok.length : null;
  }
  return v00 * (1 - fx) * (1 - fy) + v10 * fx * (1 - fy) + v01 * (1 - fx) * fy + v11 * fx * fy;
}

/* ---------------- Camada de relevo (sombreado + curvas) ---------------- */
function contourInterval(z) {
  if (z >= 15) return 10;
  if (z >= 14) return 20;
  if (z >= 12) return 50;
  if (z >= 10) return 100;
  return 0;
}

export function createReliefLayer(opts) {
  const Relief = L.GridLayer.extend({
    options: { hillshade: true, contours: true, minZoom: 8, maxZoom: 22, opacity: 1, zIndex: 3 },
    createTile(coords, done) {
      const c = document.createElement('canvas');
      c.width = 256; c.height = 256;
      renderReliefTile(c, coords, this.options).then(() => done(null, c), () => done(null, c));
      return c;
    },
  });
  return new Relief(opts);
}

async function renderReliefTile(canvas, { x, y, z }, o) {
  if (z < 8) return;
  const dz = Math.min(z, DEM_MAXZ);
  const k = 2 ** (dz - z); // pixels DEM por pixel exibido (<=1)
  // tiles DEM necessários (com margem)
  const gx0 = (x * 256 - 2) * k, gy0 = (y * 256 - 2) * k, gx1 = ((x + 1) * 256 + 2) * k, gy1 = ((y + 1) * 256 + 2) * k;
  const tx0 = Math.floor(gx0 / 256), tx1 = Math.floor(gx1 / 256), ty0 = Math.floor(gy0 / 256), ty1 = Math.floor(gy1 / 256);
  const tiles = new Map();
  let any = false;
  await Promise.all(
    [...Array((tx1 - tx0 + 1) * (ty1 - ty0 + 1)).keys()].map(async (i) => {
      const tx = tx0 + (i % (tx1 - tx0 + 1)), ty = ty0 + Math.floor(i / (tx1 - tx0 + 1));
      const t = await getDemTile(dz, tx, ty);
      if (t) any = true;
      tiles.set(tx + ',' + ty, t);
    })
  );
  if (!any) return;
  // tile DEM que contém o centro do tile exibido (usado quando falta um vizinho)
  const cTx = Math.floor(((x * 256 + 128) * k) / 256), cTy = Math.floor(((y * 256 + 128) * k) / 256);
  const pix = (X, Y) => {
    let tx = Math.floor(X / 256), ty = Math.floor(Y / 256);
    let t = tiles.get(tx + ',' + ty);
    if (!t) {
      t = tiles.get(cTx + ',' + cTy);
      if (!t) return NaN;
      tx = cTx; ty = cTy;
      X = Math.min(Math.max(X, tx * 256), tx * 256 + 255);
      Y = Math.min(Math.max(Y, ty * 256), ty * 256 + 255);
    }
    return t[(Y - ty * 256) * 256 + (X - tx * 256)];
  };
  const sample = (dxp, dyp) => { // coordenadas em pixels exibidos (globais)
    const gx = (dxp + 0.5) * k - 0.5, gy = (dyp + 0.5) * k - 0.5;
    const X = Math.floor(gx), Y = Math.floor(gy), fx = gx - X, fy = gy - Y;
    const a = pix(X, Y), b = pix(X + 1, Y), c = pix(X, Y + 1), d = pix(X + 1, Y + 1);
    return a * (1 - fx) * (1 - fy) + b * fx * (1 - fy) + c * (1 - fx) * fy + d * fx * fy;
  };
  const ctx = canvas.getContext('2d');
  const latC = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / 2 ** z)));
  const cell = (40075016.686 * Math.cos(latC)) / (256 * 2 ** z); // m por pixel exibido

  if (o.hillshade) {
    const W = 258; // com margem de 1 px
    const E = new Float32Array(W * W);
    for (let j = 0; j < W; j++) for (let i = 0; i < W; i++) E[j * W + i] = sample(x * 256 + i - 1, y * 256 + j - 1);
    const img = ctx.createImageData(256, 256);
    const d = img.data;
    const zen = (45 * Math.PI) / 180, az = (135 * Math.PI) / 180; // luz de NW (315°)
    const zf = 1.2 + Math.max(0, 13 - z) * 0.45;
    const cz = Math.cos(zen), sz = Math.sin(zen);
    for (let j = 0; j < 256; j++) {
      for (let i = 0; i < 256; i++) {
        const p = (j + 1) * W + (i + 1);
        const a = E[p - W - 1], b = E[p - W], c = E[p - W + 1], dd = E[p - 1], f = E[p + 1], g = E[p + W - 1], h = E[p + W], ii = E[p + W + 1];
        const dzdx = (c + 2 * f + ii - (a + 2 * dd + g)) / (8 * cell);
        const dzdy = (g + 2 * h + ii - (a + 2 * b + c)) / (8 * cell);
        if (isNaN(dzdx) || isNaN(dzdy)) continue;
        const slope = Math.atan(zf * Math.hypot(dzdx, dzdy));
        let aspect;
        if (dzdx !== 0) { aspect = Math.atan2(dzdy, -dzdx); if (aspect < 0) aspect += 2 * Math.PI; }
        else aspect = dzdy > 0 ? Math.PI / 2 : dzdy < 0 ? 1.5 * Math.PI : 0;
        const hs = cz * Math.cos(slope) + sz * Math.sin(slope) * Math.cos(az - aspect);
        const q = (j * 256 + i) * 4;
        if (hs < 0.707) { d[q] = 20; d[q + 1] = 24; d[q + 2] = 30; d[q + 3] = Math.min(165, (0.707 - hs) * 330); }
        else { d[q] = 255; d[q + 1] = 252; d[q + 2] = 240; d[q + 3] = Math.min(90, (hs - 0.707) * 260); }
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  const interval = o.contours ? contourInterval(z) : 0;
  if (interval) {
    const N = 64, S = 256 / N;
    const G = new Float32Array((N + 1) * (N + 1));
    let mn = Infinity, mx = -Infinity;
    for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) {
      const v = sample(x * 256 + i * S - 0.5, y * 256 + j * S - 0.5);
      G[j * (N + 1) + i] = v;
      if (!isNaN(v)) { if (v < mn) mn = v; if (v > mx) mx = v; }
    }
    if (mn === Infinity) return;
    const idx = interval * 5;
    const labels = [];
    for (let lev = Math.ceil(mn / interval) * interval; lev <= mx; lev += interval) {
      const major = lev % idx === 0;
      ctx.beginPath();
      let best = null;
      for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
        const tl = G[j * (N + 1) + i], tr = G[j * (N + 1) + i + 1], br = G[(j + 1) * (N + 1) + i + 1], bl = G[(j + 1) * (N + 1) + i];
        if (isNaN(tl) || isNaN(tr) || isNaN(br) || isNaN(bl)) continue;
        const cs = (tl > lev ? 8 : 0) | (tr > lev ? 4 : 0) | (br > lev ? 2 : 0) | (bl > lev ? 1 : 0);
        if (cs === 0 || cs === 15) continue;
        const X = i * S, Y = j * S;
        const top = [X + (S * (lev - tl)) / (tr - tl), Y];
        const right = [X + S, Y + (S * (lev - tr)) / (br - tr)];
        const bottom = [X + (S * (lev - bl)) / (br - bl), Y + S];
        const left = [X, Y + (S * (lev - tl)) / (bl - tl)];
        let segs;
        switch (cs) {
          case 1: case 14: segs = [[left, bottom]]; break;
          case 2: case 13: segs = [[bottom, right]]; break;
          case 3: case 12: segs = [[left, right]]; break;
          case 4: case 11: segs = [[top, right]]; break;
          case 6: case 9: segs = [[top, bottom]]; break;
          case 7: case 8: segs = [[left, top]]; break;
          case 5: segs = [[left, top], [bottom, right]]; break;
          case 10: segs = [[top, right], [left, bottom]]; break;
        }
        for (const [p, q] of segs) {
          ctx.moveTo(p[0], p[1]); ctx.lineTo(q[0], q[1]);
          if (major) {
            const mxp = (p[0] + q[0]) / 2, myp = (p[1] + q[1]) / 2;
            const dc = Math.hypot(mxp - 128, myp - 128);
            if (!best || dc < best.dc) best = { dc, x: mxp, y: myp, ang: Math.atan2(q[1] - p[1], q[0] - p[0]) };
          }
        }
      }
      ctx.strokeStyle = major ? 'rgba(110,60,20,0.9)' : 'rgba(120,70,30,0.6)';
      ctx.lineWidth = major ? 1.6 : 0.8;
      ctx.stroke();
      if (major && best && best.dc < 100) labels.push({ ...best, lev });
    }
    ctx.font = '600 10px system-ui, sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (const l of labels.slice(0, 3)) {
      let a = l.ang;
      if (a > Math.PI / 2) a -= Math.PI; else if (a < -Math.PI / 2) a += Math.PI;
      ctx.save(); ctx.translate(l.x, l.y); ctx.rotate(a);
      ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(255,250,240,0.9)'; ctx.strokeText(String(l.lev), 0, 0);
      ctx.fillStyle = 'rgb(100,52,16)'; ctx.fillText(String(l.lev), 0, 0);
      ctx.restore();
    }
  }
}
