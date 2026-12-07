// GeoTrilha — mapas base, cache offline de tiles e download de áreas
import * as db from './db.js';
import { tileRange } from './geo.js';
import { DEM_MAXZ, demKey, fetchDemBuffer } from './dem.js';
import { canvasToBlob, uid, sleep } from './util.js';

export const SOURCES = {
  s2: {
    id: 's2', name: 'Sentinel-2 · 10 m', offline: true, maxNative: 14, mime: 'image/jpeg',
    url: 'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2025_3857/default/g/{z}/{y}/{x}.jpg',
    attr: '<a href="https://cloudless.eox.at">EOxCloudless 2025</a> © EOX (dados Copernicus Sentinel modificados)',
  },
  esri: {
    id: 'esri', name: 'Esri World Imagery', offline: false, maxNative: 19,
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    attr: 'Powered by <a href="https://www.esri.com">Esri</a> · Esri, Maxar, Earthstar Geographics',
  },
  otm: {
    id: 'otm', name: 'OpenTopoMap', offline: false, maxNative: 17, subdomains: 'abc',
    url: 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
    attr: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>, SRTM · <a href="https://opentopomap.org">OpenTopoMap</a> (CC-BY-SA)',
  },
  osm: {
    id: 'osm', name: 'OpenStreetMap', offline: false, maxNative: 19,
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    attr: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  },
};

/** Modos de mapa base mostrados ao usuário */
export const BASEMAPS = [
  { id: 'sat', name: 'Satélite', desc: 'Alta resolução com internet (Esri). Sem internet, mostra o Sentinel-2 das áreas baixadas.', layers: [['s2', 'cache'], ['esri', 'net']] },
  { id: 's2', name: 'Sentinel-2 (10 m)', desc: 'Imagem que pode ser baixada para uso offline.', layers: [['s2', 'cache+net']] },
  { id: 'otm', name: 'Topográfico', desc: 'OpenTopoMap, com curvas de nível. Só com internet.', layers: [['otm', 'net']] },
  { id: 'osm', name: 'Ruas e trilhas', desc: 'OpenStreetMap. Só com internet.', layers: [['osm', 'net']] },
  { id: 'none', name: 'Sem fundo', desc: 'Só os seus dados e o relevo.', layers: [] },
];

export const BLANK = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const tkey = (src, z, x, y) => `${src}/${z}/${x}/${y}`;

function showBuffer(img, buf, mime, done) {
  const url = URL.createObjectURL(new Blob([buf], { type: mime || 'image/jpeg' }));
  img.onload = () => { URL.revokeObjectURL(url); done(null, img); };
  img.onerror = () => { URL.revokeObjectURL(url); img.src = BLANK; done(null, img); };
  img.src = url;
}

/** Camada de tiles com leitura do cache offline (IndexedDB) e "overzoom" a partir de tiles ancestrais. */
export function createTileLayer(srcId, mode, extra = {}) {
  const S = SOURCES[srcId];
  const Layer = L.TileLayer.extend({
    createTile(coords, done) {
      const img = document.createElement('img');
      img.alt = '';
      img.setAttribute('role', 'presentation');
      const { x, y, z } = coords;
      const net = () => {
        if (mode === 'cache' || !navigator.onLine) return fallback();
        img.onload = () => done(null, img);
        img.onerror = () => fallback();
        img.src = this.getTileUrl(coords);
      };
      const fallback = async () => {
        if (mode !== 'net' && S.offline) {
          for (let d = 1; d <= 10 && z - d >= 0; d++) {
            const az = z - d, ax = x >> d, ay = y >> d;
            let buf = null;
            try { buf = await db.get('tiles', tkey(srcId, az, ax, ay)); } catch (e) { buf = null; }
            if (buf) {
              try {
                const bmp = await createImageBitmap(new Blob([buf], { type: S.mime }));
                const n = 2 ** d, size = bmp.width / n;
                const c = document.createElement('canvas');
                c.width = c.height = 256;
                const ctx = c.getContext('2d');
                ctx.imageSmoothingQuality = 'high';
                ctx.drawImage(bmp, (x - ax * n) * size, (y - ay * n) * size, size, size, 0, 0, 256, 256);
                bmp.close && bmp.close();
                const blob = await canvasToBlob(c, 'image/jpeg', 0.9);
                c.width = c.height = 0;
                return showBuffer(img, await blob.arrayBuffer(), 'image/jpeg', done);
              } catch (e) { break; }
            }
          }
        }
        img.src = BLANK;
        done(null, img);
      };
      if (mode === 'net' || !S.offline) { net(); return img; }
      db.get('tiles', tkey(srcId, z, x, y)).then((buf) => (buf ? showBuffer(img, buf, S.mime, done) : net()), net);
      return img;
    },
  });
  return new Layer(S.url, {
    subdomains: S.subdomains || 'abc', maxNativeZoom: S.maxNative, maxZoom: 21,
    attribution: S.attr, keepBuffer: 2, crossOrigin: false, ...extra,
  });
}

/* ---------------- áreas offline ---------------- */
export const S2_MAXZ = 14;
export const AVG_TILE_BYTES = { s2: 22000, dem: 60000 };
export const MAX_TILES = 30000;

export function planArea(bounds, minZ, maxZ) {
  const jobs = [];
  for (let z = minZ; z <= Math.min(maxZ, S2_MAXZ); z++) {
    const r = tileRange(bounds, z);
    for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) jobs.push({ src: 's2', z, x, y });
  }
  const demMin = Math.max(8, Math.min(minZ, DEM_MAXZ));
  for (let z = demMin; z <= DEM_MAXZ; z++) {
    const r = tileRange(bounds, z);
    for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) jobs.push({ src: 'dem', z, x, y });
  }
  const nS2 = jobs.filter((j) => j.src === 's2').length, nDem = jobs.length - nS2;
  return { jobs, nS2, nDem, demMin, bytes: nS2 * AVG_TILE_BYTES.s2 + nDem * AVG_TILE_BYTES.dem };
}

async function fetchTile(job, signal) {
  if (job.src === 'dem') return fetchDemBuffer(job.z, job.x, job.y, signal);
  const S = SOURCES[job.src];
  const url = S.url.replace('{z}', job.z).replace('{x}', job.x).replace('{y}', job.y);
  for (let attempt = 0; attempt < 3; attempt++) {
    const ctl = new AbortController();
    const to = setTimeout(() => ctl.abort(), 25000);
    const onAbort = () => ctl.abort();
    signal && signal.addEventListener('abort', onAbort);
    try {
      const r = await fetch(url, { mode: 'cors', signal: ctl.signal });
      if (r.status === 404) return null; // sem dado nesse tile
      if (r.status === 429 || r.status >= 500) throw new Error('HTTP ' + r.status);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.arrayBuffer();
    } catch (e) {
      if (signal && signal.aborted) throw e;
      if (attempt === 2) throw e;
      await sleep(800 * (attempt + 1));
    } finally {
      clearTimeout(to);
      signal && signal.removeEventListener('abort', onAbort);
    }
  }
}

export async function downloadArea({ name, bounds, minZ, maxZ, onProgress = () => {}, signal }) {
  const plan = planArea(bounds, minZ, maxZ);
  const keyOf = (j) => (j.src === 'dem' ? demKey(j.z, j.x, j.y) : tkey(j.src, j.z, j.x, j.y));
  // pula o que já existe
  const existing = new Set(await db.allKeys('tiles'));
  const todo = plan.jobs.filter((j) => !existing.has(keyOf(j)));
  const total = plan.jobs.length;
  let done = total - todo.length, failed = 0, bytes = 0, firstError = '';
  let batch = [];
  const flush = async () => { const b = batch; batch = []; if (b.length) await db.putMany('tiles', b); };
  let i = 0;
  const worker = async () => {
    while (i < todo.length) {
      if (signal && signal.aborted) return;
      const j = todo[i++];
      try {
        const buf = await fetchTile(j, signal);
        if (buf && buf.byteLength) { batch.push([keyOf(j), buf]); bytes += buf.byteLength; }
        if (batch.length >= 25) await flush();
      } catch (e) {
        if (signal && signal.aborted) return;
        failed++;
        if (!firstError) firstError = e && e.message ? e.message : String(e);
      }
      done++;
      onProgress({ done, total, failed, bytes });
    }
  };
  onProgress({ done, total, failed, bytes });
  await Promise.all([worker(), worker(), worker(), worker()]);
  await flush();
  if (signal && signal.aborted) throw new DOMException('Cancelado', 'AbortError');
  const rec = {
    id: uid('area_'), name, bounds, minZ, maxZ: Math.min(maxZ, S2_MAXZ), demMin: plan.demMin,
    created: new Date().toISOString(), tiles: total, failed, bytes: bytes || plan.bytes,
  };
  if (failed < total) await db.put('areas', rec);
  return { rec, failed, total, firstError };
}

function covers(a, src, z, x, y) {
  if (src === 's2' && (z < a.minZ || z > a.maxZ)) return false;
  if (src === 'dem' && (z < a.demMin || z > DEM_MAXZ)) return false;
  const r = tileRange(a.bounds, z);
  return x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1;
}

export async function deleteArea(id) {
  const areas = await db.all('areas');
  const a = areas.find((x) => x.id === id);
  if (!a) return;
  const others = areas.filter((x) => x.id !== id);
  const keys = [];
  for (const j of planArea(a.bounds, a.minZ, a.maxZ).jobs) {
    if (others.some((o) => covers(o, j.src, j.z, j.x, j.y))) continue;
    keys.push(j.src === 'dem' ? demKey(j.z, j.x, j.y) : tkey(j.src, j.z, j.x, j.y));
  }
  for (let k = 0; k < keys.length; k += 500) await db.delMany('tiles', keys.slice(k, k + 500));
  await db.del('areas', id);
}
