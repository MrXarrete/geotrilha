// GeoTrilha — GPS, coordenadas e geometria
import { fmtNum } from './util.js';

const R = 6371008.8;
const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;

/* ---------------- GPS ---------------- */
export const gps = {
  fix: null, // {lat, lon, acc, alt, altAcc, heading, speed, t}
  status: 'off', // off | searching | ok | denied | unavailable
  error: '',
  _watch: null,
  _ls: new Set(),
  on(fn) { this._ls.add(fn); return () => this._ls.delete(fn); },
  _emit() { for (const fn of this._ls) { try { fn(this.fix, this.status); } catch (e) { console.error(e); } } },
  start() {
    if (!('geolocation' in navigator)) { this.status = 'unavailable'; this.error = 'Este navegador não tem GPS.'; this._emit(); return; }
    if (this._watch != null) return;
    if (this.status !== 'ok') this.status = 'searching';
    this._emit();
    this._watch = navigator.geolocation.watchPosition(
      (p) => {
        const c = p.coords;
        this.fix = {
          lat: c.latitude, lon: c.longitude, acc: c.accuracy,
          alt: c.altitude, altAcc: c.altitudeAccuracy,
          heading: c.heading, speed: c.speed, t: p.timestamp || Date.now(),
        };
        this.status = 'ok'; this.error = '';
        this._emit();
      },
      (err) => {
        if (err.code === 1) { this.status = 'denied'; this.error = 'Permissão de localização negada.'; this.stop(); }
        else if (err.code === 2) { this.status = this.fix ? 'ok' : 'unavailable'; this.error = 'Sinal de GPS indisponível.'; }
        else { if (!this.fix) this.status = 'searching'; }
        this._emit();
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 }
    );
  },
  stop() {
    if (this._watch != null) navigator.geolocation.clearWatch(this._watch);
    this._watch = null;
  },
  restart() { this.stop(); this.start(); },
  /** fix recente (idade máx. em ms) */
  fresh(maxAge = 60000) { return this.fix && Date.now() - this.fix.t < maxAge ? this.fix : null; },
};

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && gps.status !== 'denied' && gps._watch != null) {
    // alguns aparelhos param de entregar posições após voltar do segundo plano
    if (!gps.fix || Date.now() - gps.fix.t > 15000) gps.restart();
  }
});

/* ------------- Manter tela ligada ------------- */
let wakeLock = null, wakeWanted = false;
export async function keepAwake(on) {
  wakeWanted = on;
  try {
    if (on && 'wakeLock' in navigator) {
      if (!wakeLock) {
        wakeLock = await navigator.wakeLock.request('screen');
        wakeLock.addEventListener('release', () => { wakeLock = null; });
      }
    } else if (!on && wakeLock) {
      await wakeLock.release(); wakeLock = null;
    }
  } catch (e) { wakeLock = null; }
  return !!wakeLock;
}
document.addEventListener('visibilitychange', () => {
  if (wakeWanted && document.visibilityState === 'visible') keepAwake(true);
});

/* ---------------- Coordenadas ---------------- */
export function utmZone(lon) { return Math.min(60, Math.max(1, Math.floor((lon + 180) / 6) + 1)); }
const utmDefs = {};
function utmDef(zone, south) {
  const k = zone + (south ? 'S' : 'N');
  return (utmDefs[k] ||= `+proj=utm +zone=${zone}${south ? ' +south' : ''} +datum=WGS84 +units=m +no_defs`);
}
export function toUTM(lat, lon, forceZone) {
  const zone = forceZone || utmZone(lon);
  const south = lat < 0;
  const [E, N] = proj4('WGS84', utmDef(zone, south), [lon, lat]);
  return { zone, south, E, N };
}
export function fromUTM(zone, south, E, N) {
  const [lon, lat] = proj4(utmDef(zone, south), 'WGS84', [E, N]);
  return { lat, lon };
}
function dms(v, pos, neg) {
  const h = v < 0 ? neg : pos;
  v = Math.abs(v);
  let d = Math.floor(v), m = Math.floor((v - d) * 60), s = ((v - d) * 60 - m) * 60;
  if (s >= 59.95) { s = 0; m += 1; }
  if (m >= 60) { m = 0; d += 1; }
  return `${d}°${String(m).padStart(2, '0')}'${fmtNum(s, 1).padStart(4, '0')}"${h}`;
}
export function fmtCoord(lat, lon, mode = 'dd') {
  if (lat == null || lon == null) return '–';
  if (mode === 'dms') return `${dms(lat, 'N', 'S')} ${dms(lon, 'E', 'W')}`;
  if (mode === 'utm') {
    const u = toUTM(lat, lon);
    return `${u.zone}${u.south ? 'S' : 'N'} ${Math.round(u.E)} E ${Math.round(u.N)} N`;
  }
  return `${lat.toFixed(6)}, ${lon.toFixed(6)}`;
}
/** Interpreta texto digitado: "-22.5, -45.1", "22°30'10\"S 45°05'W" ou "23S 456789 7512345" */
export function parseCoord(text) {
  const t = String(text).trim().toUpperCase().replace(/,(\d)/g, '.$1');
  const utm = t.match(/^(\d{1,2})\s*([A-Z])?\s+(\d{5,7}(?:\.\d+)?)\s*E?\s+(\d{6,8}(?:\.\d+)?)\s*N?$/);
  if (utm) {
    const zone = +utm[1];
    const band = utm[2] || 'S';
    const south = band === 'S' ? true : band === 'N' ? false : band < 'N';
    return fromUTM(zone, south, +utm[3], +utm[4]);
  }
  const dmsRe = /(\d+(?:\.\d+)?)\s*[°º]\s*(?:(\d+(?:\.\d+)?)\s*['’′])?\s*(?:(\d+(?:\.\d+)?)\s*(?:"|''|”|″))?\s*([NSEWLO])/g;
  const parts = [...t.matchAll(dmsRe)];
  if (parts.length === 2) {
    const val = (p) => {
      let v = +p[1] + (p[2] ? +p[2] / 60 : 0) + (p[3] ? +p[3] / 3600 : 0);
      if ('SWO'.includes(p[4])) v = -v;
      return { v, ax: 'NS'.includes(p[4]) ? 'lat' : 'lon' };
    };
    const a = val(parts[0]), b = val(parts[1]);
    const lat = a.ax === 'lat' ? a.v : b.v, lon = a.ax === 'lat' ? b.v : a.v;
    return { lat, lon };
  }
  const nums = t.match(/-?\d+(?:\.\d+)?/g);
  if (nums && nums.length === 2) {
    const lat = +nums[0], lon = +nums[1];
    if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) return { lat, lon };
  }
  return null;
}

/* ---------------- Geometria ---------------- */
export function dist(lat1, lon1, lat2, lon2) {
  const dLat = rad(lat2 - lat1), dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}
export function bearing(lat1, lon1, lat2, lon2) {
  const y = Math.sin(rad(lon2 - lon1)) * Math.cos(rad(lat2));
  const x = Math.cos(rad(lat1)) * Math.sin(rad(lat2)) - Math.sin(rad(lat1)) * Math.cos(rad(lat2)) * Math.cos(rad(lon2 - lon1));
  return (deg(Math.atan2(y, x)) + 360) % 360;
}
export function cardinal(b) {
  return ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(b / 45) % 8];
}
/** coords: [[lon,lat],...] */
export function lineLength(coords) {
  let s = 0;
  for (let i = 1; i < coords.length; i++) s += dist(coords[i - 1][1], coords[i - 1][0], coords[i][1], coords[i][0]);
  return s;
}
/** Área geodésica (m²) de um anel [[lon,lat],...] */
export function ringArea(ring) {
  if (!ring || ring.length < 3) return 0;
  let a = 0;
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const p1 = ring[i], p2 = ring[(i + 1) % n];
    a += rad(p2[0] - p1[0]) * (2 + Math.sin(rad(p1[1])) + Math.sin(rad(p2[1])));
  }
  return Math.abs((a * R * R) / 2);
}
export function centroid(coords) {
  let x = 0, y = 0;
  for (const c of coords) { x += c[0]; y += c[1]; }
  return [x / coords.length, y / coords.length];
}
/** Ponto deslocado d metros no azimute b */
export function offsetPoint(lat, lon, d, b) {
  const dr = d / R, br = rad(b), la = rad(lat), lo = rad(lon);
  const la2 = Math.asin(Math.sin(la) * Math.cos(dr) + Math.cos(la) * Math.sin(dr) * Math.cos(br));
  const lo2 = lo + Math.atan2(Math.sin(br) * Math.sin(dr) * Math.cos(la), Math.cos(dr) - Math.sin(la) * Math.sin(la2));
  return { lat: deg(la2), lon: ((deg(lo2) + 540) % 360) - 180 };
}

/* ------------- Tiles Web Mercator ------------- */
export function lon2tile(lon, z) { return ((lon + 180) / 360) * 2 ** z; }
export function lat2tile(lat, z) {
  const l = rad(Math.max(-85.05112878, Math.min(85.05112878, lat)));
  return ((1 - Math.log(Math.tan(l) + 1 / Math.cos(l)) / Math.PI) / 2) * 2 ** z;
}
export function tile2lon(x, z) { return (x / 2 ** z) * 360 - 180; }
export function tile2lat(y, z) {
  const n = Math.PI - (2 * Math.PI * y) / 2 ** z;
  return deg(Math.atan(0.5 * (Math.exp(n) - Math.exp(-n))));
}
/** faixa de tiles [x0,x1]x[y0,y1] (inclusive) que cobre bounds {s,w,n,e} no zoom z */
export function tileRange(b, z) {
  const max = 2 ** z - 1;
  const x0 = Math.max(0, Math.floor(lon2tile(b.w, z))), x1 = Math.min(max, Math.floor(lon2tile(b.e, z)));
  const y0 = Math.max(0, Math.floor(lat2tile(b.n, z))), y1 = Math.min(max, Math.floor(lat2tile(b.s, z)));
  return { x0, x1, y0, y1, n: Math.max(0, x1 - x0 + 1) * Math.max(0, y1 - y0 + 1) };
}

/* ------------- Medidas estruturais ------------- */
export const PLANAR = ['Foliação (Sn)', 'Acamamento (S0)', 'Bandamento', 'Xistosidade', 'Clivagem', 'Fratura / junta', 'Falha', 'Veio / dique', 'Contato', 'Plano axial', 'Outro plano'];
export const LINEAR = ['Lineação mineral', 'Lineação de estiramento', 'Eixo de dobra', 'Estria de falha', 'Lineação de interseção', 'Outra linha'];
export const isLinear = (t) => LINEAR.includes(t);
/** a = direção do mergulho (ou rumo), b = mergulho (ou caimento) */
export function fmtMeasure(m, notation = 'clar') {
  if (!m || m.a == null || m.b == null || m.a === '' || m.b === '') return '–';
  const a = Math.round(+m.a), b = Math.round(+m.b);
  if (isLinear(m.t)) return `${String(b).padStart(2, '0')}→${String(a).padStart(3, '0')}`;
  if (notation === 'rhr') return `${String((a + 270) % 360).padStart(3, '0')}/${String(b).padStart(2, '0')}`;
  return `${String(a).padStart(3, '0')}/${String(b).padStart(2, '0')}`;
}
