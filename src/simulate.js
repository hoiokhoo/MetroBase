'use strict';
/* ================= متروبَس — simulate: شبیه‌سازی حرکت سفر =================
   مرور مرحله‌به‌مرحله مسیر + حرکت انیمیشنیِ مسافر روی مسیرِ رسم‌شده روی نقشه.
   - یک مارکر متحرک (هالهٔ رنگ خط + نقطهٔ روشن) روی خط هر مرحله حرکت می‌کند.
   - پیاده‌روی هم به‌صورت نقطهٔ متحرک (با سرعت پیاده‌روی) دنبال می‌شود.
   - کنترل‌ها: پخش/توقف · سرعت ×۱ ×۲ ×۴ ×۸ · مرحلهٔ قبل/بعد · دنبال‌کردن روی نقشه · بستن
   - نوار پیشرفت + ساعت شبیه‌سازی در طول سفر.
   همه‌چیز آفلاین است؛ ساعت‌های نمایش‌داده‌شده همان برآورد مسیریاب است، نه زمان واقعی. */

const SIM = {
  active: false, playing: false, timer: null, done: false,
  route: null,           // option object
  geoms: [], legIdx: 0, segT: 0,
  speedX: 1,             // 1|2|4|8
  simMin: 0,             // دقیقهٔ گذشته از شروع سفر
  marker: null, follow: true,
};
const SIM_COLORS = { metro: '#37c9f0', bus: '#f2b837', walk: '#7ee0a4' };

/* ---- هندسهٔ هر مرحله در مختصات نقشه ([lon, lat]) ---- */
function legGeom(o) {
  const out = [];
  let acc = 0;
  for (const L of o.legs) {
    let pts = [];
    if (L.type === 'walk') {
      const cf = legEndpointCoord(o, L, 'from'), ct = legEndpointCoord(o, L, 'to');
      if (cf && ct) pts = [cf, ct];
    } else pts = legPoints(L);
    const min = Math.max(0.2, L.min || 1);
    out.push({
      type: L.type, pts, min, acc,
      color: L.type === 'metro' ? (L.color || SIM_COLORS.metro) : L.type === 'bus' ? SIM_COLORS.bus : SIM_COLORS.walk,
      label: legLabelOf(L),
      leg: L,
    });
    acc += min;
  }
  return out;
}
function legLabelOf(L) {
  if (L.type === 'metro') return 'مترو ' + (L.label || '');
  if (L.type === 'bus') return 'اتوبوس ' + faDigits(L.code || '') + (isBRT(L.routeIdx) ? ' (تندرو)' : '');
  return 'پیاده‌روی';
}
/* نقطهٔ روی چندخطی در کسر f (۰ تا ۱) از طول */
function interpSeg(pts, f) {
  if (!pts || !pts.length) return null;
  if (pts.length < 2) return pts[0];
  const total = pts.slice(1).reduce((a, _, i) =>
    a + Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]), 0);
  if (!total) return pts[0];
  let d = Math.max(0, Math.min(1, f)) * total;
  for (let i = 0; i < pts.length - 1; i++) {
    const seg = Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
    if (d <= seg || i === pts.length - 2) {
      const t = seg ? d / seg : 0;
      return [pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t,
              pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t];
    }
    d -= seg;
  }
  return pts[pts.length - 1];
}

/* ---- مارکر مسافر (اندازه‌اش در map.js/rescaleMarkers برحسب پیکسل تنظیم می‌شود) ---- */
function placeSimMarker(lon, lat, kind) {
  let m = document.getElementById('sim-marker');
  if (m) m.remove();
  const layer = document.getElementById('markerLayer'); if (!layer) return;
  const color = SIM_COLORS[kind] || SIM_COLORS.walk;
  m = svgNode('g', { id: 'sim-marker', class: 'mk sim-marker' });
  m.appendChild(svgNode('circle', { class: 'sim-pulse', fill: 'none', stroke: color }));
  m.appendChild(svgNode('circle', { class: 'sim-halo', fill: color, 'fill-opacity': '.28', stroke: color }));
  m.appendChild(svgNode('circle', { class: 'sim-dot', fill: '#ffffff', stroke: color }));
  layer.appendChild(m);
  m.setAttribute('transform', `translate(${lon} ${-lat})`);
  rescaleMarkers();
}

/* ---- پخش ---- */
function simStart(o) {
  simStop();
  SIM.route = o;
  SIM.geoms = legGeom(o);
  if (!SIM.geoms.length) return;
  SIM.active = true; SIM.done = false;
  SIM.legIdx = 0; SIM.segT = 0; SIM.simMin = 0;
  simRenderBar();
  simUpdateMarker(true);
}
function simStop() {
  SIM.active = false; SIM.playing = false;
  if (SIM.timer) { clearInterval(SIM.timer); SIM.timer = null; }
  const m = document.getElementById('sim-marker'); if (m) m.remove();
  const bar = document.getElementById('sim-bar'); if (bar) bar.remove();
  SIM.route = null; SIM.geoms = [];
}
const stopSimulation = simStop;
function simToggle() {
  if (!SIM.active) return;
  if (SIM.playing) simPause(); else simPlay();
}
function simPlay() {
  if (!SIM.active) return;
  if (SIM.done) { SIM.done = false; SIM.legIdx = 0; SIM.segT = 0; SIM.simMin = 0; }
  if (SIM.playing) return;
  SIM.playing = true;
  SIM.timer = setInterval(simTick, 90);
  simRenderBar();
}
function simPause() {
  SIM.playing = false;
  if (SIM.timer) { clearInterval(SIM.timer); SIM.timer = null; }
  simRenderBar();
}
function simTick() {
  if (!SIM.active) return simPause();
  simAdvance(0.9 * SIM.speedX);       // دقیقهٔ سفر در هر گام
}
function simAdvance(dtMin) {
  let dt = dtMin;
  while (dt > 0 && !SIM.done) {
    const g = SIM.geoms[SIM.legIdx];
    const remaining = g.min - SIM.segT;
    if (dt < remaining) { SIM.segT += dt; SIM.simMin += dt; dt = 0; }
    else {
      dt -= remaining; SIM.simMin += remaining;
      SIM.legIdx++; SIM.segT = 0;
      if (SIM.legIdx >= SIM.geoms.length) {
        SIM.legIdx = SIM.geoms.length - 1; SIM.segT = SIM.geoms[SIM.legIdx].min;
        SIM.done = true; simPause();
        break;
      }
    }
  }
  simUpdateMarker();
  simRenderBar();
}
function simStep(dir) {
  if (!SIM.active) return;
  const n = SIM.geoms.length;
  SIM.done = false;
  if (dir > 0) SIM.legIdx = Math.min(n - 1, SIM.done ? SIM.legIdx : SIM.legIdx + 1);
  else SIM.legIdx = Math.max(0, SIM.legIdx - 1);
  SIM.segT = 0;
  SIM.simMin = SIM.geoms[SIM.legIdx].acc;
  simUpdateMarker(true);
  simRenderBar();
}
function simUpdateMarker(force) {
  if (!SIM.active) return;
  const g = SIM.geoms[SIM.legIdx]; if (!g) return;
  const f = g.min ? SIM.segT / g.min : 0;
  const pos = interpSeg(g.pts, f);
  if (pos) placeSimMarker(pos[0], pos[1], g.type);
  if (SIM.follow || force) setView(pos[0], -pos[1], map.scale);
}
function simTotalMin() {
  return SIM.geoms.reduce((a, g) => a + g.min, 0) || 1;
}

/* ---- نوار کنترل (داخل نمای نقشه) ---- */
function simRenderBar() {
  let bar = document.getElementById('sim-bar');
  if (!SIM.active) { if (bar) bar.remove(); return; }
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'sim-bar'; bar.className = 'sim-bar';
    bar.setAttribute('role', 'region');
    bar.setAttribute('aria-label', 'شبیه‌سازی حرکت روی مسیر');
    document.getElementById('map-wrap').appendChild(bar);
  }
  const g = SIM.geoms[SIM.legIdx] || { label: '', color: '#fff', type: 'walk' };
  const total = simTotalMin();
  const pct = Math.min(100, (SIM.simMin / total) * 100);
  const clock = fmtHM((SIM.route && SIM.route.startMin || 0) + SIM.simMin);
  const ico = g.type === 'bus' ? 'bus' : g.type === 'metro' ? 'metro' : 'walk';
  bar.innerHTML = `
    <div class="sim-head">
      <span class="sim-mode">${ic(ico)}${SIM.done ? 'به مقصد رسیدید' : escapeHtml(g.label)}</span>
      <span class="sim-clock">${ic('clock')}${clock}</span>
      <span class="sim-left">${faDigits(Math.max(0, Math.round(total - SIM.simMin)))} دقیقه مانده</span>
    </div>
    <div class="sim-track" role="progressbar" aria-label="پیشرفت سفر" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(pct)}">
      <div class="sim-fill" style="width:${pct}%;background:${g.color}"></div></div>
    <div class="sim-ctrls">
      <button type="button" class="chip" data-sim="prev" aria-label="مرحلهٔ قبل">${ic('skipB')}</button>
      <button type="button" class="chip" data-sim="play">${SIM.playing ? ic('pause') + 'توقف' : ic('play') + (SIM.done ? 'از ابتدا' : 'پخش')}</button>
      <button type="button" class="chip" data-sim="next" aria-label="مرحلهٔ بعد">${ic('skipF')}</button>
      <button type="button" class="chip" data-sim="spd" aria-label="سرعت پخش">×${faDigits(SIM.speedX)}</button>
      <button type="button" class="chip" data-sim="follow" aria-pressed="${SIM.follow}">${ic('target')}${SIM.follow ? 'دنبال‌کردن' : 'نمای آزاد'}</button>
      <button type="button" class="chip" data-sim="exit">${ic('close')}بستن</button>
    </div>`;
  bar.querySelectorAll('[data-sim]').forEach(b => {
    b.addEventListener('click', ev => {
      ev.stopPropagation();
      const act = b.dataset.sim;
      if (act === 'play') simToggle();
      else if (act === 'prev') simStep(-1);
      else if (act === 'next') simStep(+1);
      else if (act === 'spd') { SIM.speedX = SIM.speedX >= 8 ? 1 : SIM.speedX * 2; simRenderBar(); }
      else if (act === 'follow') { SIM.follow = !SIM.follow; simRenderBar(); }
      else if (act === 'exit') simStop();
    });
  });
}

/* ---- ورودی از رابط: مسیر را روی نقشه نشان بده و پخش را شروع کن ---- */
function startSimulation(o) {
  if (!o || !o.legs || !o.legs.length) return toast('مسیری برای شبیه‌سازی نیست');
  if (window.__TY.live && LIVE.active) liveStop();      // هر دو هم‌زمان معنا ندارد
  showView('map');
  mapResize();
  drawRouteOnMap(o);
  fitMapToRoute(o);
  simStart(o);
  simPlay();
}

window.__TY.sim = {
  start: o => { startSimulation(o); },
  stop: simStop,
  state: SIM,
  legGeom, interpSeg,
  advance: simAdvance,
  step: simStep,
};
