// GeoTrilha — fotos georreferenciadas (EXIF GPS gravado no JPEG)
import * as db from './db.js';
import { bufToBin, binToBuf, canvasToBlob, uid } from './util.js';

const MAX_SIDE = 2560;

function loadImg(url) {
  return new Promise((res, rej) => {
    const im = new Image();
    im.onload = () => res(im);
    im.onerror = () => rej(new Error('Não consegui abrir esta imagem.'));
    im.src = url;
  });
}
const rat = (v, d = 100) => [Math.round(v * d), d];
function dmsRat(deg) {
  deg = Math.abs(deg);
  const d = Math.floor(deg), m = Math.floor((deg - d) * 60), s = (deg - d - m / 60) * 3600;
  return [[d, 1], [m, 1], [Math.round(s * 10000), 10000]];
}
function exifDate(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}:${p(d.getMonth() + 1)}:${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function gpsIfd(loc, when) {
  const P = piexif.GPSIFD;
  const g = {};
  if (!loc || loc.lat == null) return g;
  g[P.GPSVersionID] = [2, 3, 0, 0];
  g[P.GPSLatitudeRef] = loc.lat < 0 ? 'S' : 'N';
  g[P.GPSLatitude] = dmsRat(loc.lat);
  g[P.GPSLongitudeRef] = loc.lon < 0 ? 'W' : 'E';
  g[P.GPSLongitude] = dmsRat(loc.lon);
  if (loc.alt != null && isFinite(loc.alt)) {
    g[P.GPSAltitudeRef] = loc.alt < 0 ? 1 : 0;
    g[P.GPSAltitude] = rat(Math.abs(loc.alt));
  }
  g[P.GPSMapDatum] = 'WGS-84';
  const u = when || new Date();
  const p = (n) => String(n).padStart(2, '0');
  g[P.GPSDateStamp] = `${u.getUTCFullYear()}:${p(u.getUTCMonth() + 1)}:${p(u.getUTCDate())}`;
  g[P.GPSTimeStamp] = [[u.getUTCHours(), 1], [u.getUTCMinutes(), 1], [u.getUTCSeconds(), 1]];
  if (loc.acc != null && isFinite(loc.acc) && P.GPSDOP != null) g[P.GPSDOP] = rat(Math.min(99, loc.acc / 5), 10);
  return g;
}
function readGps(ex) {
  try {
    const G = ex && ex.GPS, P = piexif.GPSIFD;
    if (!G || !G[P.GPSLatitude] || !G[P.GPSLongitude]) return null;
    const dec = (r) => r[0][0] / r[0][1] + r[1][0] / r[1][1] / 60 + r[2][0] / r[2][1] / 3600;
    let lat = dec(G[P.GPSLatitude]), lon = dec(G[P.GPSLongitude]);
    if (String(G[P.GPSLatitudeRef]).toUpperCase() === 'S') lat = -lat;
    if (String(G[P.GPSLongitudeRef]).toUpperCase() === 'W') lon = -lon;
    let alt = null;
    if (G[P.GPSAltitude]) { alt = G[P.GPSAltitude][0] / G[P.GPSAltitude][1]; if (G[P.GPSAltitudeRef] === 1) alt = -alt; }
    if (!isFinite(lat) || !isFinite(lon) || (lat === 0 && lon === 0)) return null;
    return { lat, lon, alt, acc: null, src: 'arquivo' };
  } catch (e) { return null; }
}
function readDate(ex) {
  try {
    const s = ex && ex.Exif && ex.Exif[piexif.ExifIFD.DateTimeOriginal];
    const m = s && String(s).match(/(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/);
    return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : null;
  } catch (e) { return null; }
}

/**
 * Processa uma foto: reduz (opcional), grava EXIF GPS e gera miniatura.
 * loc = posição a gravar se o arquivo não tiver GPS próprio: {lat, lon, alt, acc, src}
 */
export async function processPhoto(file, loc, quality = 'alta') {
  const origBuf = await file.arrayBuffer();
  const u8 = new Uint8Array(origBuf, 0, Math.min(4, origBuf.byteLength));
  const isJpeg = u8[0] === 0xff && u8[1] === 0xd8;
  let origEx = null;
  if (isJpeg) { try { origEx = piexif.load(bufToBin(origBuf)); } catch (e) { origEx = null; } }
  const fileGps = readGps(origEx);
  const when = readDate(origEx) || new Date(file.lastModified || Date.now());
  const L = fileGps || loc || null;

  const url = URL.createObjectURL(new Blob([origBuf], { type: file.type || 'image/jpeg' }));
  let img;
  try { img = await loadImg(url); } finally { URL.revokeObjectURL(url); }
  const nw = img.naturalWidth, nh = img.naturalHeight;
  let data, w = nw, h = nh;

  const I = piexif.ImageIFD, E = piexif.ExifIFD;
  if (quality === 'original' && isJpeg) {
    const ex = origEx || { '0th': {}, Exif: {}, GPS: {}, Interop: {}, '1st': {}, thumbnail: null };
    ex['0th'] = ex['0th'] || {};
    ex.Exif = ex.Exif || {};
    ex['0th'][I.Software] = 'GeoTrilha';
    if (!ex.Exif[E.DateTimeOriginal]) ex.Exif[E.DateTimeOriginal] = exifDate(when);
    ex.GPS = fileGps ? ex.GPS : gpsIfd(L, when);
    try { data = binToBuf(piexif.insert(piexif.dump(ex), bufToBin(origBuf))); } catch (e) { data = null; }
  }
  if (!data) {
    const sc = Math.min(1, MAX_SIDE / Math.max(nw, nh));
    w = Math.round(nw * sc); h = Math.round(nh * sc);
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, w, h);
    const blob = await canvasToBlob(c, 'image/jpeg', 0.88);
    c.width = c.height = 0;
    const jpg = await blob.arrayBuffer();
    const z = { [I.Software]: 'GeoTrilha', [I.Orientation]: 1, [I.DateTime]: exifDate(new Date()) };
    if (origEx && origEx['0th']) { if (origEx['0th'][I.Make]) z[I.Make] = origEx['0th'][I.Make]; if (origEx['0th'][I.Model]) z[I.Model] = origEx['0th'][I.Model]; }
    const ex = { '0th': z, Exif: { [E.DateTimeOriginal]: exifDate(when) }, GPS: gpsIfd(L, when), Interop: {}, '1st': {}, thumbnail: null };
    try { data = binToBuf(piexif.insert(piexif.dump(ex), bufToBin(jpg))); } catch (e) { data = jpg; }
  }
  // miniatura
  const ts = Math.min(1, 360 / Math.max(nw, nh));
  const tc = document.createElement('canvas');
  tc.width = Math.max(1, Math.round(nw * ts)); tc.height = Math.max(1, Math.round(nh * ts));
  tc.getContext('2d').drawImage(img, 0, 0, tc.width, tc.height);
  const thumb = await (await canvasToBlob(tc, 'image/jpeg', 0.75)).arrayBuffer();
  tc.width = tc.height = 0;
  return {
    id: uid('ph_'), featureId: null, mime: 'image/jpeg', data, thumb, w, h,
    lat: L ? L.lat : null, lon: L ? L.lon : null, alt: L ? L.alt : null, acc: L ? L.acc : null,
    gpsSrc: L ? L.src || 'gps' : null, time: when.toISOString(), caption: '', srcName: file.name || '',
  };
}

const thumbCache = new Map();
export function thumbURL(p) {
  if (thumbCache.has(p.id)) return thumbCache.get(p.id);
  const u = URL.createObjectURL(new Blob([p.thumb || p.data], { type: 'image/jpeg' }));
  thumbCache.set(p.id, u);
  return u;
}
export const getPhoto = (id) => db.get('photos', id);
export const savePhoto = (p) => db.put('photos', p);
export const deletePhoto = (id) => { const u = thumbCache.get(id); if (u) { URL.revokeObjectURL(u); thumbCache.delete(id); } return db.del('photos', id); };
export async function photosOf(f) {
  const out = [];
  for (const id of f.photos || []) { const p = await db.get('photos', id); if (p) out.push(p); }
  return out;
}
