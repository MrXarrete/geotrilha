// GeoTrilha — gravação de trilha (tracklog)
import * as db from './db.js';
import { state, emit } from './state.js';
import { gps, keepAwake, dist } from './geo.js';
import { newFeature, saveFeature } from './features.js';
import { localStamp } from './util.js';

// rec = { f, paused, lastSave, startedAt, activeMs, resumedAt, lastAlt, gain, loss }
export function isRecording() { return !!state.recording; }

export async function startTrack() {
  const now = new Date();
  const f = newFeature('track', { type: 'LineString', coordinates: [] }, { name: 'Trilha ' + localStamp(now).replace('_', ' ') });
  f.props = { times: [], start: now.toISOString(), duration: 0, gain: 0, loss: 0, recording: true };
  state.recording = { f, paused: false, lastSave: 0, activeMs: 0, resumedAt: Date.now(), lastAlt: null, lastPt: null };
  await saveFeature(f, { silent: true });
  await db.kvSet('recording', f.id);
  const awake = await keepAwake(true);
  onFix(gps.fix);
  emit('recording', state.recording);
  return awake;
}

/** Retoma gravação interrompida (app fechado no meio) */
export async function resumeTrack(id) {
  const f = await db.get('features', id);
  if (!f) { await db.kvSet('recording', null); return false; }
  const c = f.geom.coordinates;
  state.recording = { f, paused: true, lastSave: 0, activeMs: f.props.duration || 0, resumedAt: null, lastAlt: c.length ? c[c.length - 1][2] ?? null : null, lastPt: c.length ? c[c.length - 1] : null };
  emit('recording', state.recording);
  return true;
}

export function pauseTrack(p = true) {
  const r = state.recording;
  if (!r) return;
  if (p && !r.paused) { r.activeMs += Date.now() - r.resumedAt; r.paused = true; keepAwake(false); }
  else if (!p && r.paused) { r.resumedAt = Date.now(); r.paused = false; keepAwake(true); }
  r.f.props.duration = elapsed();
  saveFeature(r.f, { silent: true });
  emit('recording', r);
}

export function elapsed() {
  const r = state.recording;
  if (!r) return 0;
  return r.activeMs + (r.paused || !r.resumedAt ? 0 : Date.now() - r.resumedAt);
}

export async function stopTrack() {
  const r = state.recording;
  if (!r) return null;
  if (!r.paused) r.activeMs += Date.now() - r.resumedAt;
  const f = r.f;
  f.props.duration = r.activeMs;
  f.props.end = new Date().toISOString();
  delete f.props.recording;
  state.recording = null;
  await keepAwake(false);
  await db.kvSet('recording', null);
  if (f.geom.coordinates.length < 2) {
    await db.del('features', f.id);
    state.features.delete(f.id);
    emit('features', null);
    emit('recording', null);
    return null;
  }
  await saveFeature(f);
  emit('recording', null);
  return f;
}

/** Recebe cada posição do GPS */
export function onFix(fix) {
  const r = state.recording;
  if (!r || r.paused || !fix) return;
  const s = state.settings;
  if (fix.acc > s.trackMaxAcc) return;
  const c = r.f.geom.coordinates;
  const last = r.lastPt;
  if (last) {
    const d = dist(last[1], last[0], fix.lat, fix.lon);
    if (d < Math.max(s.trackMinDist, Math.min(fix.acc * 0.5, 15))) return;
  }
  const alt = fix.alt != null ? Math.round(fix.alt * 10) / 10 : null;
  const pt = alt != null ? [+fix.lon.toFixed(7), +fix.lat.toFixed(7), alt] : [+fix.lon.toFixed(7), +fix.lat.toFixed(7)];
  c.push(pt);
  r.f.props.times.push(fix.t);
  r.lastPt = pt;
  // subida/descida com histerese de 4 m (reduz ruído da altitude do GPS)
  if (alt != null) {
    if (r.lastAlt == null) r.lastAlt = alt;
    const dz = alt - r.lastAlt;
    if (dz >= 4) { r.f.props.gain += dz; r.lastAlt = alt; }
    else if (dz <= -4) { r.f.props.loss += -dz; r.lastAlt = alt; }
  }
  r.f.props.duration = elapsed();
  const now = Date.now();
  if (now - r.lastSave > 5000) {
    r.lastSave = now;
    saveFeature(r.f, { silent: true }).catch(() => {});
  }
  emit('trackpoint', r);
}

// grava o que houver ao sair/ocultar o app (evita perder os últimos pontos)
function flush() {
  const r = state.recording;
  if (!r) return;
  r.f.props.duration = elapsed();
  r.lastSave = Date.now();
  saveFeature(r.f, { silent: true }).catch(() => {});
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
window.addEventListener('pagehide', flush);
