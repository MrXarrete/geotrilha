// GeoTrilha — estado compartilhado
import * as db from './db.js';

export const DEFAULT_SETTINGS = {
  author: '',
  pointPrefix: 'P-',
  outcropPrefix: 'AF-',
  coordFmt: 'dd', // dd | dms | utm
  notation: 'clar', // clar (dir. mergulho/mergulho) | rhr (strike/dip regra da mão direita)
  photoQuality: 'alta', // alta (2560 px) | original
  base: 'sat',
  hillshade: true,
  contours: false,
  showStructures: true,
  showLabels: true,
  showFootprints: true,
  trackMinDist: 5,
  trackMaxAcc: 30,
  csvStyle: 'br', // br (; e vírgula decimal) | intl (, e ponto)
  lastProject: '',
  pdfQuality: 'alta',
};

export const state = {
  settings: { ...DEFAULT_SETTINGS },
  features: new Map(),
  pdfmaps: [],
  areas: [],
  layers: [],
  view: { type: 'general' },
  map: null,
  tr: null, // transformação do PDF aberto (null no mapa geral)
  pdfRec: null,
  follow: false,
  recording: null,
  nav: null,
  mode: null, // modo de interação ativo (posicionar, desenhar...)
};

const listeners = {};
export function on(ev, fn) { (listeners[ev] ||= new Set()).add(fn); return () => listeners[ev].delete(fn); }
export function emit(ev, data) { for (const fn of listeners[ev] || []) { try { fn(data); } catch (e) { console.error(e); } } }

export async function loadSettings() {
  const s = await db.kvGet('settings');
  state.settings = { ...DEFAULT_SETTINGS, ...(s || {}) };
}
export async function saveSettings(patch = {}) {
  Object.assign(state.settings, patch);
  await db.kvSet('settings', state.settings);
  emit('settings', state.settings);
}

/** Converte lat/lon (WGS84) para coordenadas do mapa ativo (geral ou PDF). */
export function toMap(lat, lon) {
  if (state.tr) { const [x, y] = state.tr.toPx(lat, lon); return L.latLng(y, x); }
  return L.latLng(lat, lon);
}
export function fromMap(ll) {
  if (state.tr) return state.tr.fromPx(ll.lng, ll.lat);
  let lon = ll.lng;
  while (lon > 180) lon -= 360;
  while (lon < -180) lon += 360;
  return { lat: ll.lat, lon };
}
/** metros por pixel de tela no centro do mapa */
export function metersPerScreenPx() {
  const m = state.map;
  if (!m) return 1;
  const sz = m.getSize();
  const a = fromMap(m.containerPointToLatLng([sz.x / 2 - 50, sz.y / 2]));
  const b = fromMap(m.containerPointToLatLng([sz.x / 2 + 50, sz.y / 2]));
  const R = 6371008.8, rad = Math.PI / 180;
  const d = 2 * R * Math.asin(Math.sqrt(Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lon - a.lon) * rad) / 2) ** 2));
  return d / 100;
}
