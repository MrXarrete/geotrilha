// GeoTrilha — elementos do usuário (pontos, afloramentos, linhas, polígonos, trilhas)
import * as db from './db.js';
import { state, emit, toMap } from './state.js';
import { esc, uid } from './util.js';
import { isLinear, lineLength, ringArea } from './geo.js';

export const KIND_LABEL = { point: 'Ponto', outcrop: 'Afloramento', line: 'Linha', polygon: 'Polígono', track: 'Trilha' };

export const POINT_CATS = [
  { v: 'Geral', c: '#2563eb' },
  { v: 'Água / nascente', c: '#0891b2' },
  { v: 'Mirante', c: '#7c3aed' },
  { v: 'Acampamento', c: '#16a34a' },
  { v: 'Trilha / bifurcação', c: '#ca8a04' },
  { v: 'Perigo', c: '#dc2626' },
  { v: 'Amostra', c: '#9a3412' },
];
export const catColor = (c) => (POINT_CATS.find((x) => x.v === c) || POINT_CATS[0]).c;
export const OUTCROP_COLOR = '#8a4b1f';
export const TRACK_COLOR = '#e4572e';

export async function loadAll() {
  const [feats, pdfs, areas, layers] = await Promise.all([db.all('features'), db.all('pdfmaps'), db.all('areas'), db.all('layers')]);
  state.features = new Map(feats.map((f) => [f.id, f]));
  state.pdfmaps = pdfs.sort((a, b) => (a.created < b.created ? 1 : -1));
  state.areas = areas.sort((a, b) => (a.created < b.created ? 1 : -1));
  state.layers = layers;
}

export function newFeature(kind, geom, extra = {}) {
  const now = new Date().toISOString();
  return { id: uid('f_'), kind, name: '', desc: '', geom, props: {}, photos: [], color: '', created: now, updated: now, ...extra };
}

export async function saveFeature(f, { silent = false } = {}) {
  f.updated = new Date().toISOString();
  await db.put('features', f);
  state.features.set(f.id, f);
  if (!silent) emit('features', f);
  return f;
}

export async function deleteFeature(id) {
  const f = state.features.get(id);
  if (!f) return;
  for (const pid of f.photos || []) await db.del('photos', pid).catch(() => {});
  await db.del('features', id);
  state.features.delete(id);
  emit('features', null);
}

/** Próximo código livre, ex.: AF-007 */
export function nextCode(prefix) {
  let max = 0;
  const re = new RegExp('^' + prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(\\d+)$');
  for (const f of state.features.values()) {
    const m = String(f.name || '').match(re);
    if (m) max = Math.max(max, +m[1]);
  }
  return prefix + String(max + 1).padStart(3, '0');
}

export function featureMetrics(f) {
  const g = f.geom;
  if (g.type === 'LineString') return { length: lineLength(g.coordinates) };
  if (g.type === 'Polygon') {
    const r = g.coordinates[0];
    return { area: ringArea(r), perimeter: lineLength(r) };
  }
  return {};
}

/* ---------------- símbolos ---------------- */
function pinIcon(color, label, sel) {
  const html = `<svg width="28" height="36" viewBox="0 0 28 36" aria-hidden="true"><path d="M14 35s11-10.2 11-19.5A11 11 0 0 0 3 15.5C3 24.8 14 35 14 35z" fill="${color}" stroke="#fff" stroke-width="2.2"/><circle cx="14" cy="15" r="4.2" fill="#fff"/></svg>${label ? `<span class="fl">${esc(label)}</span>` : ''}`;
  return L.divIcon({ className: 'fi pin' + (sel ? ' sel' : ''), html, iconSize: [28, 36], iconAnchor: [14, 35] });
}

function outcropIcon(f, northDeg, showStruct) {
  const m = showStruct ? (f.props.measures || []).find((x) => !isLinear(x.t) && x.a !== '' && x.b !== '' && x.a != null && x.b != null) : null;
  let sym = '';
  if (m) {
    const rot = (+m.a + northDeg) % 360;
    const rr = (rot * Math.PI) / 180;
    const tx = 25 + Math.sin(rr) * 19, ty = 25 - Math.cos(rr) * 19;
    sym = `<g transform="rotate(${rot.toFixed(1)} 25 25)" stroke-linecap="round"><path d="M4 25H46M25 25V12" stroke="#fff" stroke-width="5"/><path d="M4 25H46M25 25V12" stroke="#111" stroke-width="2.4"/></g>
      <text x="${tx.toFixed(1)}" y="${ty.toFixed(1)}" class="dipt" text-anchor="middle" dominant-baseline="central">${Math.round(+m.b)}</text>`;
  }
  const html = `<svg width="50" height="50" viewBox="0 0 50 50" aria-hidden="true">${sym}<circle cx="25" cy="25" r="7.5" fill="${OUTCROP_COLOR}" stroke="#fff" stroke-width="2.4"/><path d="M21 25h8M25 21v8" stroke="#fff" stroke-width="1.8"/></svg>${f.name ? `<span class="fl fl-o">${esc(f.name)}</span>` : ''}`;
  return L.divIcon({ className: 'fi outcrop', html, iconSize: [50, 50], iconAnchor: [25, 25] });
}

function northAt(lat, lon) {
  if (!state.tr) return 0;
  const [x, y] = state.tr.toPx(lat, lon);
  return state.tr.northAngle(x, y);
}

/** Cria a camada Leaflet de um elemento, projetada no mapa ativo. */
export function featureToLayer(f, onClick) {
  const g = f.geom;
  let layer = null;
  if (g.type === 'Point') {
    const [lon, lat] = g.coordinates;
    const icon = f.kind === 'outcrop' ? outcropIcon(f, northAt(lat, lon), state.settings.showStructures) : pinIcon(f.color || catColor(f.props.category), f.name);
    layer = L.marker(toMap(lat, lon), { icon, keyboard: false, riseOnHover: true });
  } else if (g.type === 'LineString') {
    const ll = g.coordinates.map((c) => toMap(c[1], c[0]));
    if (f.kind === 'track') {
      layer = L.layerGroup([
        L.polyline(ll, { color: '#fff', weight: 7, opacity: 0.85, interactive: false }),
        L.polyline(ll, { color: f.color || TRACK_COLOR, weight: 4, opacity: 0.95 }),
      ]);
    } else layer = L.polyline(ll, { color: f.color || '#f59e0b', weight: 4, opacity: 0.95 });
  } else if (g.type === 'Polygon') {
    const ll = g.coordinates[0].map((c) => toMap(c[1], c[0]));
    layer = L.polygon(ll, { color: f.color || '#22c55e', weight: 3, fillOpacity: 0.18 });
  }
  if (layer && onClick) {
    const h = (e) => { L.DomEvent.stop(e); onClick(f); };
    if (layer.eachLayer && !layer.setLatLng) layer.eachLayer((l) => l.on('click', h)); else layer.on('click', h);
  }
  return layer;
}

/** Desenha todos os elementos no grupo informado. */
export function renderFeatures(group, onClick, filter = null) {
  group.clearLayers();
  const list = [...state.features.values()].filter((f) => (filter ? filter(f) : true));
  // linhas/polígonos primeiro, pontos por cima
  list.sort((a, b) => (a.geom.type === 'Point') - (b.geom.type === 'Point'));
  for (const f of list) {
    try {
      const l = featureToLayer(f, onClick);
      if (l) group.addLayer(l);
    } catch (e) { console.warn('falha ao desenhar', f.id, e); }
  }
}

/** Camadas importadas (GeoJSON) projetadas no mapa ativo */
export function importedToLayer(layer, onClick) {
  const color = layer.color || '#0ea5e9';
  return L.geoJSON(layer.geojson, {
    coordsToLatLng: (c) => toMap(c[1], c[0]),
    style: () => ({ color, weight: 3, opacity: 0.9, fillOpacity: 0.12 }),
    pointToLayer: (feat, ll) => L.circleMarker(ll, { radius: 6, color: '#fff', weight: 2, fillColor: color, fillOpacity: 1 }),
    onEachFeature: (feat, l) => { if (onClick) l.on('click', (e) => { L.DomEvent.stop(e); onClick(layer, feat); }); },
  });
}
