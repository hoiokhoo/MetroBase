'use strict';
/* ================= متروبَس — map: نقشهٔ SVG، پن/زوم، لایه‌ها، پاپ‌آپ ایستگاه =================
   فضای نقشه: x = طول جغرافیایی، y = − عرض جغرافیایی (درجه). کل شبکه در viewBox جا می‌گیرد و
   pan/zoom با یک transform روی گروهٔ world انجام می‌شود (world→screen: x = tx + x_w / scale).
   اندازهٔ نمادها (ایستگاه، ضخامت خط، مارکر) با بزرگ‌نمایی تنظیم می‌شود تا روی صفحه همیشه
   ثابت و قابل لمس بماند. ضربه روی نقشه با «نزدیک‌ترین نماد در شعاع لمس» تشخیص داده می‌شود. */

const SVG_NS = 'http://www.w3.org/2000/svg';
function svgNode(tag, attrs) {
  const n = document.createElementNS(SVG_NS, tag);
  if (attrs) for (const k in attrs) n.setAttribute(k, attrs[k]);
  return n;
}
const byId = id => document.getElementById(id);

const MAP_SCALE_MIN = 0.014, MAP_SCALE_MAX = 1.5;
const map = { svg: null, world: null, city: null, vb: { x: 0, y: 0, w: 1, h: 1 },
  scale: 1, tx: 0, ty: 0, k1: 500 /* پیکسل بر واحد در نمای کل شهر */, built: false, sized: false };
const clampScale = s => Math.max(MAP_SCALE_MIN, Math.min(MAP_SCALE_MAX, s));

/* ---------- لایه‌ها ---------- */
const MAP_LAYERS = [
  { id: 'city',  label: 'نقشهٔ شهر (خیابان‌ها)',   icon: 'map',   on: true  },
  { id: 'metro', label: 'خطوط و ایستگاه‌های مترو', icon: 'metro', on: true  },
  { id: 'bus',   label: 'ایستگاه‌های اتوبوس',      icon: 'bus',   on: false },
  { id: 'brt',   label: 'ایستگاه‌های تندرو (BRT)', icon: 'brt',   on: false },
  { id: 'route', label: 'مسیر پیدا‌شده',           icon: 'route', on: true  },
];
const LAYER_KEY = 'ty_maplayers';
(function loadLayerPrefs() {
  try {
    const s = JSON.parse(localStorage.getItem(LAYER_KEY) || '{}');
    for (const L of MAP_LAYERS) if (typeof s[L.id] === 'boolean') L.on = s[L.id];
  } catch (e) { /* ignore */ }
})();
function layerOn(id) { const L = MAP_LAYERS.find(x => x.id === id); return !L || L.on; }

/* ---------- امکانات ایستگاه: پاک‌سازی، حذف تکراری، دسته‌بندی ----------
   متن خام شبکه یکدست نیست («پله برقی: 12 عدد»، «آسانسور: 4دستگاه (… غیر فعال است)»،
   «رمپ: ویژه روشندلان»). هر ردیف به {label, full, cat, off} تبدیل می‌شود:
   cat 0 = دسترس‌پذیری، 1 = خدمات مسافر، 2 = ایمنی و تجهیزات فنی. off = گزارش «غیرفعال». */
const FAC_ACCESS = /پله برقی|آسانسور|رمپ|نابینایان|روشندلان|هندریل|در برقی|علامت دهی|اعتبار کارت/;
const FAC_TECH = /دوربین|روشنایی اضطراری|اطفاء|اعلام حریق|تجهیزات ایمنی|دکمه توقف|سوخت رسانی|صندوق انتقادات|خروجی/;
function parseFacility(raw) {
  let t = String(raw || '').replace(/ي/g, 'ی').replace(/ك/g, 'ک')
    .replace(/[\u200e\u200f]/g, '').replace(/\s+/g, ' ').trim();
  if (!t) return null;
  t = faDigitsIfNum(t);
  let note = '';
  const pm = t.match(/^(.*?)\s*\(([^()]*)\)\s*$/);
  if (pm) { t = pm[1].trim(); note = pm[2].trim(); }
  const ci = t.indexOf(':');
  const base = (ci >= 0 ? t.slice(0, ci) : t).trim();
  const rest = ci >= 0 ? t.slice(ci + 1).trim() : '';
  let count = null, variant = '';
  if (rest) {
    const cm = faToEnDigits(rest).match(/^(?:تعداد\s*)?(\d+)\s*(?:عدد|دستگاه)?$/);
    if (cm) count = +cm[1]; else variant = rest;
  }
  const off = /غیر\s?فعال/.test(note);
  let label = base + (count != null ? ' ' + faDigits(count) : variant ? ' (' + variant + ')' : '');
  if (label.length > 42) label = label.slice(0, 40).trim() + '…';
  const cat = FAC_ACCESS.test(base) ? 0 : FAC_TECH.test(base) ? 2 : 1;
  return { label, full: String(raw), cat, off, key: norm(base) + (variant ? '|' + norm(variant) : '') };
}
function cleanFacilities(list) {
  const by = new Map();
  for (const raw of list || []) {
    const f = parseFacility(raw);
    if (!f || !f.label) continue;
    const prev = by.get(f.key);
    /* از مدخل‌های هم‌نام، کامل‌ترین متن (دارای تعداد یا یادداشت) نگه داشته می‌شود */
    if (!prev || f.full.length > prev.full.length) by.set(f.key, f);
  }
  return [...by.values()].sort((a, b) => a.cat - b.cat || a.label.localeCompare(b.label, 'fa'));
}

/* ---------- ساخت نقشه ---------- */
function mapRect() { return map.svg ? map.svg.getBoundingClientRect() : { width: 0, height: 0, left: 0, top: 0 }; }
function metresPerPx() {
  const r = mapRect();
  if (!r.height) return 1;
  return (map.vb.h / map.scale / r.height) * 111320;
}
function mapUnitsPerPx() { return map.scale / map.k1; }

function buildMapBase() {
  if (map.built) return;
  const svg = byId('map'); if (!svg) return;
  map.svg = svg;
  let minLon = Infinity, maxLon = -Infinity, minLat = Infinity, maxLat = -Infinity;
  for (const s of M.list) {
    minLon = Math.min(minLon, s.lon); maxLon = Math.max(maxLon, s.lon);
    minLat = Math.min(minLat, s.lat); maxLat = Math.max(maxLat, s.lat);
  }
  const pad = 0.02;
  map.city = { x: minLon - pad, y: -(maxLat + pad), w: maxLon - minLon + pad * 2, h: maxLat - minLat + pad * 2 };
  map.vb = { x: map.city.x, y: map.city.y, w: map.city.w, h: map.city.h };
  svg.innerHTML = '';
  const world = svgNode('g', { id: 'world' });
  map.world = world;
  svg.appendChild(world);

  /* ایستگاه‌های اتوبوس و تندرو: دو لایهٔ جدا. ایستگاه تندرو = همهٔ خطوط گذرنده از آن تندرو باشند */
  const busLayer = svgNode('g', { id: 'busLayer' });
  const brtLayer = svgNode('g', { id: 'brtLayer' });
  busLayer.style.display = brtLayer.style.display = 'none';
  const routesAtStop = new Map();
  for (const [code, es] of B.edges) {
    const set = new Set();
    for (const e of es) set.add(e.routeIdx);
    routesAtStop.set(code, set);
  }
  for (const s of B.list) {
    const rs = routesAtStop.get(s.code);
    const brt = !!rs && rs.size > 0 && [...rs].every(isBRT);
    const c = svgNode('circle', { cx: s.lon, cy: -s.lat, 'data-b': brt ? 0.0056 : 0.0036, 'data-px': brt ? 7 : 5,
      fill: brt ? '#1fc2b0' : '#9aa8c4', 'fill-opacity': brt ? '0.95' : '0.8' });
    c.dataset.bcode = s.code;
    (brt ? brtLayer : busLayer).appendChild(c);
  }
  world.appendChild(busLayer); world.appendChild(brtLayer);

  /* خطوط مترو: زنجیره‌های پیوستهٔ ایستگاه‌های هر خط */
  const lineLayer = svgNode('g', { id: 'metroLinesLayer', fill: 'none', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
  for (const L of DATA.metro.lines) {
    const edges = DATA.metro.connections.filter(c => c[0] === L.id);
    if (!edges.length) continue;
    const adj = new Map(), deg = new Map();
    for (const [, a, b] of edges) {
      if (!adj.has(a)) adj.set(a, []);
      if (!adj.has(b)) adj.set(b, []);
      adj.get(a).push(b); adj.get(b).push(a);
      deg.set(a, (deg.get(a) || 0) + 1); deg.set(b, (deg.get(b) || 0) + 1);
    }
    const used = new Set(), chains = [];
    const walk = n => {
      const chain = [n]; used.add(n);
      let cur = n;
      for (;;) {
        const nxt = (adj.get(cur) || []).filter(x => !used.has(x));
        if (!nxt.length) break;
        const pick = nxt.find(x => (deg.get(x) || 9) <= 2) || nxt[0];
        chain.push(pick); used.add(pick); cur = pick;
      }
      return chain;
    };
    for (const [n, d] of deg) if (d === 1 && !used.has(n)) chains.push(walk(n));
    for (const n of adj.keys()) if (!used.has(n)) chains.push(walk(n));
    const color = lineColor(L.name);
    for (const chain of chains) {
      const pts = chain.map(id => { const s = M.byId.get(id); return s ? s.lon + ',' + (-s.lat) : ''; }).filter(Boolean);
      if (pts.length < 2) continue;
      lineLayer.appendChild(svgNode('polyline', { points: pts.join(' '), stroke: color, 'stroke-opacity': '0.92',
        'data-b': 0.0062, 'data-px': 3 }));
    }
  }
  world.appendChild(lineLayer);

  const routeLayer = svgNode('g', { id: 'routeLayer', fill: 'none', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
  world.appendChild(routeLayer);

  /* ایستگاه‌های مترو: ایستگاه تبادل خط بزرگ‌تر و روشن */
  const stLayer = svgNode('g', { id: 'metroStationsLayer' });
  for (const s of M.list) {
    const L = LID2LINE.get((s.lines || [])[0]);
    const color = L ? lineColor(L.name) : '#9aa5b5';
    stLayer.appendChild(svgNode('circle', { cx: s.lon, cy: -s.lat,
      'data-b': s.transfer ? 0.0092 : 0.0052, 'data-px': s.transfer ? 8.5 : 6,
      fill: s.transfer ? '#ffffff' : color, stroke: color, 'data-sb': 0.0028, 'data-spx': 1.6, 'data-sid': s.id }));
  }
  world.appendChild(stLayer);

  world.appendChild(svgNode('g', { id: 'markerLayer' }));

  initBasemap();            /* تایل‌های رستری زیر همهٔ لایه‌های وکتوری */
  initPanZoom();
  initLayerPanel();
  applyMapLayers();
  map.built = true;
  mapResize(true);
}

/* viewBox هم‌نسبت با کادر نقشه و در بر گیرندهٔ کل شبکه (بدون برش و بدون نوار خالی) */
function mapFitBase() {
  const svg = map.svg, c = map.city;
  if (!svg || !c) return false;
  const r = svg.getBoundingClientRect();
  if (r.width < 40 || r.height < 40) return false;
  const asp = r.width / r.height;
  let w = c.w, h = c.h;
  if (c.w / c.h > asp) h = c.w / asp; else w = c.h * asp;
  const cx = c.x + c.w / 2, cy = c.y + c.h / 2;
  map.vb = { x: cx - w / 2, y: cy - h / 2, w, h };
  map.k1 = r.width / w;
  svg.setAttribute('viewBox', `${map.vb.x} ${map.vb.y} ${w} ${h}`);
  return true;
}
/* مرکز و بزرگ‌نمایی نما را تعیین می‌کند (cx, cy در فضای world؛ scale کوچک‌تر = بزرگ‌نمایی بیشتر) */
function setView(cx, cy, scale) {
  map.scale = clampScale(scale);
  map.tx = map.vb.x + map.vb.w / 2 - cx * map.scale;
  map.ty = map.vb.y + map.vb.h / 2 - cy * map.scale;
  applyTransform();
}
/* نقطهٔ وسط نما در فضای world */
function viewCentre() {
  return { x: (map.vb.x + map.vb.w / 2 - map.tx) / map.scale,
           y: (map.vb.y + map.vb.h / 2 - map.ty) / map.scale };
}
function resetMapView() {
  if (!map.city) return;
  setView(map.city.x + map.city.w / 2, map.city.y + map.city.h / 2, 1);
}
/* بزرگ‌نمایی حول یک نقطهٔ ثابت از نقشه (زیر نشانگر ماوس یا وسط دو انگشت) */
function zoomAtWorld(wx, wy, s) {
  const vx = map.tx + wx / map.scale, vy = map.ty + wy / map.scale;
  map.scale = clampScale(s);
  map.tx = vx - wx * map.scale;
  map.ty = vy - wy * map.scale;
  applyTransform();
}
/* با تغییر اندازهٔ کادر (چرخش گوشی، تغییر پنجره): همان مرکز و همان مقیاس پیکسلی حفظ می‌شود */
function mapResize(force) {
  if (!map.built || !map.svg) return;
  const r = map.svg.getBoundingClientRect();
  if (r.width < 40 || r.height < 40) return;
  if (!map.sized || force) {
    map.sized = true;
    mapFitBase();
    resetMapView();
    return;
  }
  const asp = r.width / r.height, old = map.vb.w / map.vb.h;
  if (Math.abs(asp - old) / old < 0.02) return;
  const c = viewCentre(), kpx = map.k1 / map.scale;    /* پیکسل بر واحد روی صفحه */
  if (!mapFitBase()) return;
  map.scale = clampScale(map.k1 / kpx);
  map.tx = map.vb.x + map.vb.w / 2 - c.x * map.scale;
  map.ty = map.vb.y + map.vb.h / 2 - c.y * map.scale;
  applyTransform();
}

/* ---------- اندازهٔ نمادها ----------
   در نمای کل شهر: اندازهٔ پایه (data-b). با بزرگ‌نمایی: حداقلِ پیکسلی (data-px) رعایت می‌شود. */
let symRaf = 0;
function rescaleMapSymbols() {
  symRaf = 0;
  if (!map.built) return;
  const s = map.scale, upp = s / map.k1;
  const size = n => Math.max(+n.dataset.b * s, +n.dataset.px * upp).toFixed(5);
  const each = (id, fn) => {
    const g = byId(id);
    if (!g || g.style.display === 'none') return;
    for (const n of g.children) fn(n);
  };
  each('busLayer', n => n.setAttribute('r', size(n)));
  each('brtLayer', n => n.setAttribute('r', size(n)));
  each('metroLinesLayer', n => n.setAttribute('stroke-width', size(n)));
  each('metroStationsLayer', n => {
    n.setAttribute('r', size(n));
    n.setAttribute('stroke-width', Math.max(+n.dataset.sb * s, +n.dataset.spx * upp).toFixed(5));
  });
  each('routeLayer', n => {
    n.setAttribute('stroke-width', size(n));
    if (n.dataset.dash) {
      const d = Math.max(+n.dataset.dash * s, 5 * upp);
      n.setAttribute('stroke-dasharray', d.toFixed(5) + ' ' + (d * 0.75).toFixed(5));
    }
  });
  rescaleMarkers();
}
function scheduleRescale() { if (!symRaf) symRaf = requestAnimationFrame(rescaleMapSymbols); }

function applyTransform() {
  if (!map.world) return;
  map.world.setAttribute('transform', `translate(${map.tx} ${map.ty}) scale(${1 / map.scale})`);
  scheduleRescale();
  scheduleBasemap();
}

/* ---------- مارکرها ---------- */
const MK_COLOR = { origin: '#7ee0a4', dest: '#f27b63' };
function rescaleMarkers() {
  const layer = byId('markerLayer');
  if (!layer) return;
  const upp = mapUnitsPerPx();
  const px = v => (v * upp).toFixed(5);
  for (const g of layer.children) for (const c of g.children) {
    const k = c.getAttribute('class') || '';
    if (k === 'mk-halo') { c.setAttribute('r', px(16)); c.setAttribute('fill-opacity', '0.2'); }
    else if (k === 'mk-ring') { c.setAttribute('r', px(7.5)); c.setAttribute('stroke-width', px(3.5)); }
    else if (k === 'gps-ring') { c.setAttribute('r', px(17)); c.setAttribute('stroke-width', px(2)); }
    else if (k === 'gps-dot') { c.setAttribute('r', px(6)); c.setAttribute('stroke-width', px(2)); }
    /* مارکر شبیه‌سازی (simulate.js) */
    else if (k === 'sim-halo') { c.setAttribute('r', px(12)); c.setAttribute('stroke-width', px(2.5)); }
    else if (k === 'sim-dot') { c.setAttribute('r', px(5.5)); c.setAttribute('stroke-width', px(2)); }
    else if (k === 'sim-pulse') { c.setAttribute('r', px(17)); c.setAttribute('stroke-width', px(2)); }
  }
}
function placeMarker(which) {
  const layer = byId('markerLayer'); if (!layer) return;
  const old = byId('marker-' + which); if (old) old.remove();
  const v = state[which]; if (!v) return;
  const c = nodeCoord(v); if (!c) return;
  const g = svgNode('g', { id: 'marker-' + which, class: 'mk' });
  const col = MK_COLOR[which] || MK_COLOR.origin;
  g.appendChild(svgNode('circle', { cx: c[0], cy: -c[1], class: 'mk-halo', fill: col }));
  g.appendChild(svgNode('circle', { cx: c[0], cy: -c[1], class: 'mk-ring', fill: '#ffffff', stroke: col }));
  layer.appendChild(g);
  rescaleMarkers();
}
/* نقطهٔ آبی موقعیت کاربر (فقط وقتی مبدأ یا مقصد با GPS گرفته شده باشد) */
function placeUserDot() {
  const layer = byId('markerLayer'); if (!layer) return;
  const old = byId('marker-gps'); if (old) old.remove();
  if (!state.gps) return;
  const x = state.gps.lon, y = -state.gps.lat;
  const g = svgNode('g', { id: 'marker-gps', class: 'mk mk-gps' });
  g.appendChild(svgNode('circle', { cx: x, cy: y, class: 'gps-ring', fill: 'rgba(90,170,255,.16)', stroke: 'rgba(130,195,255,.8)' }));
  g.appendChild(svgNode('circle', { cx: x, cy: y, class: 'gps-dot', fill: '#3ea1ff', stroke: '#ffffff' }));
  layer.appendChild(g);
  rescaleMarkers();
}

/* ---------- مختصات و رسم مسیر ---------- */
/* [lon, lat] یک مبدأ/مقصد انتخاب‌شده */
function nodeCoord(v) {
  if (!v) return null;
  if (v.kind === 'point') return [v.lon, v.lat];
  const k = v.nodeKey;
  if (k[0] === 'm') { const s = M.byId.get(+k.slice(1)); return s ? [s.lon, s.lat] : null; }
  const s = B.byCode.get(+k.slice(1));
  return s ? [s.lon, s.lat] : null;
}
function legPoints(L) {
  if (L.type === 'walk') return [];
  if (L.type === 'bus') return (L.codes || []).map(c => B.byCode.get(c)).filter(Boolean).map(s => [s.lon, s.lat]);
  return (L.ids || []).map(id => M.byId.get(id)).filter(Boolean).map(s => [s.lon, s.lat]);
}
function stationOfKind(kind, id, name) {
  if (kind === 'metro') {
    if (id != null && M.byId.has(id)) return M.byId.get(id);
    return M.list.find(x => x.name === name) || null;
  }
  if (kind === 'bus') {
    if (id != null && B.byCode.has(id)) return B.byCode.get(id);
    return null;              /* ایستگاه‌های اتوبوس هم‌نام زیادند: بدون کد، نام کافی نیست */
  }
  return null;
}
function epCoord(w) {
  if (!w) return null;
  if (w.kind === 'point') return nodeCoord(state.origin);
  if (w.kind === 'dest') return nodeCoord(state.dest);
  const s = stationOfKind(w.kind, w.id, w.name);
  return s ? [s.lon, s.lat] : null;
}
/* مختصات ابتدا/انتهای یک مرحله؛ بر پایهٔ کد ایستگاه، با جایگزین‌های مرحلهٔ مجاور */
function legEndpointCoord(o, L, which) {
  const idx = o.legs.indexOf(L);
  const direct = epCoord(L[which]);
  if (direct) return direct;
  if (which === 'from') {
    if (idx > 0) {
      const prev = o.legs[idx - 1], pl = prev.stops;
      const pc = prev.type === 'bus' ? prev.codes && prev.codes[prev.codes.length - 1] : prev.ids && prev.ids[prev.ids.length - 1];
      const st = stationOfKind(prev.type, pc, pl && pl[pl.length - 1]);
      if (st) return [st.lon, st.lat];
    }
    const st = stationOfKind(L.type, (L.ids || L.codes || [])[0], L.stops && L.stops[0]);
    return st ? [st.lon, st.lat] : nodeCoord(state.origin);
  }
  if (idx < o.legs.length - 1) {
    const nx = o.legs[idx + 1];
    const st = stationOfKind(nx.type, (nx.ids || nx.codes || [])[0], nx.stops && nx.stops[0]);
    if (st) return [st.lon, st.lat];
  }
  const st = stationOfKind(L.type, (L.ids || L.codes || []).slice(-1)[0], L.stops && L.stops[L.stops.length - 1]);
  return st ? [st.lon, st.lat] : nodeCoord(state.dest);
}
function drawRouteOnMap(o) {
  if (!o) return;
  buildMapBase();
  placeMarker('origin'); placeMarker('dest');
  const layer = byId('routeLayer'); if (!layer) return;
  layer.innerHTML = '';
  for (const L of o.legs) {
    let pts = [], b = 0.006, px = 5, color = '#9db3d8', dash = null;
    if (L.type === 'walk') {
      const cf = legEndpointCoord(o, L, 'from'), ct = legEndpointCoord(o, L, 'to');
      if (cf && ct) pts = [cf, ct];
      b = 0.0038; px = 3; dash = 0.009;
    } else {
      pts = legPoints(L);
      color = L.type === 'metro' ? (L.color || '#37c9f0') : '#f2b837';
      if (L.type === 'bus') { b = 0.0048; px = 4; }
    }
    if (pts.length < 2) continue;
    const p = svgNode('polyline', { points: pts.map(x => `${x[0]},${-x[1]}`).join(' '), stroke: color,
      'stroke-opacity': '0.95', 'data-b': b, 'data-px': px });
    if (dash) p.dataset.dash = dash;
    layer.appendChild(p);
  }
  scheduleRescale();
}
function routeBounds(o) {
  const pts = [];
  for (const L of o.legs) {
    for (const p of legPoints(L)) pts.push(p);
    for (const w of ['from', 'to']) { const c = legEndpointCoord(o, L, w); if (c) pts.push(c); }
  }
  return pts;
}
/* نمای کل مسیر با حاشیهٔ امن (نوار بالا و دکمه‌های پایین روی مسیر نیفتند) */
function fitMapToRoute(o) {
  const pts = routeBounds(o);
  if (!pts.length || !map.sized) return;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const [lon, lat] of pts) {
    x0 = Math.min(x0, lon); x1 = Math.max(x1, lon);
    y0 = Math.min(y0, -lat); y1 = Math.max(y1, -lat);
  }
  let w = (x1 - x0) * 1.36 || 0.05, h = (y1 - y0) * 1.36 || 0.035;
  const asp = map.vb.w / map.vb.h;
  if (w / h > asp) h = w / asp; else w = h * asp;
  setView((x0 + x1) / 2, (y0 + y1) / 2, Math.max(w, 0.07) / map.vb.w);
}
function centerMapOn(lon, lat, scale) {
  setView(lon, -lat, Math.min(map.scale, scale || 0.12));
}
function isViewActive(name) {
  const v = byId('view-' + name);
  return !!v && v.classList.contains('active');
}
/* باز کردن پاپ‌آپ ایستگاه حتی وقتی نمای نقشه فعال نیست */
function ensureMapView(lon, lat) {
  if (!isViewActive('map')) showView('map');
  mapResize();
  if (lon != null) centerMapOn(lon, lat);
}

/* ---------- پن / زوم ---------- */
function clientToVb(cx, cy) {
  const r = mapRect();
  return { x: map.vb.x + (cx - r.left) / r.width * map.vb.w,
           y: map.vb.y + (cy - r.top) / r.height * map.vb.h };
}
function panBy(dxPx, dyPx) {
  const r = mapRect();
  if (!r.width) return;
  map.tx += dxPx * map.vb.w / r.width / map.scale;
  map.ty += dyPx * map.vb.h / r.height / map.scale;
  applyTransform();
}
function initPanZoom() {
  const svg = map.svg;
  const ptrs = new Map();
  let drag = null, pinch = null;

  svg.addEventListener('pointerdown', e => {
    if (e.button != null && e.button !== 0) return;
    try { svg.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (ptrs.size === 1) {
      drag = { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, moved: false, t: performance.now() };
      pinch = null;
    } else if (ptrs.size === 2) {
      const [a, b] = [...ptrs.values()];
      const mid = clientToVb((a.x + b.x) / 2, (a.y + b.y) / 2);
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, scale: map.scale,
        wx: (mid.x - map.tx) * map.scale, wy: (mid.y - map.ty) * map.scale };
      drag = null;
    }
  });
  svg.addEventListener('pointermove', e => {
    const p = ptrs.get(e.pointerId); if (!p) return;
    p.x = e.clientX; p.y = e.clientY;
    if (ptrs.size >= 2 && pinch) {
      /* پینچ: بزرگ‌نمایی حول نقطهٔ زیر وسط دو انگشت */
      const [a, b] = [...ptrs.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      const mid = clientToVb((a.x + b.x) / 2, (a.y + b.y) / 2);
      const s = clampScale(pinch.scale * pinch.d / d);
      map.scale = s;
      map.tx = mid.x - pinch.wx * s;
      map.ty = mid.y - pinch.wy * s;
      applyTransform();
    } else if (drag) {
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      drag.x = e.clientX; drag.y = e.clientY;
      if (Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > 8) drag.moved = true;
      if (dx || dy) panBy(dx, dy);
    }
  });
  const end = e => {
    if (!ptrs.delete(e.pointerId)) return;
    if (drag && !drag.moved && performance.now() - drag.t < 600) onMapTap(e);
    if (ptrs.size < 2) pinch = null;
    if (ptrs.size === 1) {
      /* پس از پایان پینچ، انگشت باقی‌مانده فقط drag می‌کند و ضربه حساب نمی‌شود */
      const p = [...ptrs.values()][0];
      drag = { x: p.x, y: p.y, sx: p.x, sy: p.y, moved: true, t: performance.now() };
    } else if (!ptrs.size) drag = null;
  };
  svg.addEventListener('pointerup', end);
  svg.addEventListener('pointercancel', e => { ptrs.delete(e.pointerId); if (ptrs.size < 2) pinch = null; if (!ptrs.size) drag = null; });

  /* چرخ ماوس / پد لمسی: بزرگ‌نمایی حول نشانگر */
  svg.addEventListener('wheel', e => {
    e.preventDefault();
    const v = clientToVb(e.clientX, e.clientY);
    zoomAtWorld((v.x - map.tx) * map.scale, (v.y - map.ty) * map.scale,
      map.scale * (e.deltaY < 0 ? 1 / 1.22 : 1.22));
  }, { passive: false });

  byId('map-zin').addEventListener('click', () => zoomCentre(1 / 1.6));
  byId('map-zout').addEventListener('click', () => zoomCentre(1.6));
  byId('map-reset').addEventListener('click', () => { resetMapView(); closeMapPopup(); });

  /* صفحه‌کلید روی نقشه: جهت‌ها = جابه‌جایی نما، +/- = بزرگ‌نمایی، 0 = کل شبکه */
  svg.addEventListener('keydown', e => {
    const step = e.shiftKey ? 260 : 80;
    const k = e.key;
    if (k === 'ArrowRight') panBy(-step, 0);
    else if (k === 'ArrowLeft') panBy(step, 0);
    else if (k === 'ArrowUp') panBy(0, step);
    else if (k === 'ArrowDown') panBy(0, -step);
    else if (k === '+' || k === '=') zoomCentre(1 / 1.5);
    else if (k === '-' || k === '_') zoomCentre(1.5);
    else if (k === '0' || k === 'Home') resetMapView();
    else return;
    e.preventDefault();
  });
}
function zoomCentre(f) {
  const c = viewCentre();
  zoomAtWorld(c.x, c.y, map.scale * f);
}

/* ---------- ضربه روی نقشه ---------- */
/* نزدیک‌ترین ایستگاه در شعاع لمس (۲۶ پیکسل، حداکثر ۳۵۰ متر) */
function mapHitTest(lon, lat) {
  const tol = m => Math.min(Math.max(26 * metresPerPx(), 45), m);
  if (layerOn('metro')) {
    const tm = tol(350);
    const m = nearby(lat, lon, tm, 'metro')[0];
    if (m) return { kind: 'metro', s: m.s };
  }
  const busOn = layerOn('bus'), brtOn = layerOn('brt');
  if (busOn || brtOn) {
    const tb = tol(260);
    for (const h of nearby(lat, lon, tb, 'bus')) {
      const rs = (B.edges.get(h.s.code) || []).map(e => e.routeIdx);
      const brt = rs.length > 0 && rs.every(isBRT);
      if (brt ? brtOn : busOn) return { kind: 'bus', s: h.s };
    }
  }
  return null;
}
/* برچسب خوانا برای یک نقطهٔ دلخواه: «نزدیک …» به‌جای مختصات خام */
function nearLabel(lat, lon) {
  const m = nearby(lat, lon, 600, 'metro')[0];
  if (m) return 'نزدیک ایستگاه مترو ' + m.s.name;
  const b = nearby(lat, lon, 300, 'bus')[0];
  if (b) return 'نزدیک ایستگاه اتوبوس ' + b.s.name;
  let best = null;
  for (const [name, cat, plat, plon] of DATA.poi) {
    const d = hav(lat, lon, plat, plon);
    if (d <= 300 && (!best || d < best.d)) best = { name, d };
  }
  if (best) return 'نزدیک ' + best.name;
  return 'نقطهٔ انتخابی روی نقشه';
}
function onMapTap(e) {
  const v = clientToVb(e.clientX, e.clientY);
  const lon = v.x, lat = -v.y;
  toggleLayerPanel(false);
  const hit = mapHitTest(lon, lat);
  if (hit) {
    if (hit.kind === 'metro') showStationPopup(hit.s); else showBusStationPopup(hit.s);
    return;
  }
  closeMapPopup();
  if (state.pick === 'query') return mapPickToQuery(lat, lon);
  setOD(state.pick, { kind: 'point', lat, lon, label: nearLabel(lat, lon) });
  placeMarker(state.pick);
  /* اگر طرف دیگر مسیر هنوز خالی است، حالت انتخاب به آن می‌رود */
  const other = state.pick === 'origin' ? 'dest' : 'origin';
  if (!state[other]) setPickMode(other); else updateMapHint();
}
function setPickMode(which) {
  state.pick = which;
  document.querySelectorAll('#pick-mode .chip').forEach(c =>
    c.setAttribute('aria-pressed', String(c.dataset.pick === which)));
  updateMapHint();
}
function updateMapHint() {
  const hint = byId('map-hint'); if (!hint) return;
  const both = !!state.origin && !!state.dest;
  hint.classList.toggle('go', both);
  hint.setAttribute('role', both ? 'button' : 'status');
  hint.tabIndex = both ? 0 : -1;
  let text;
  if (state.pick === 'query') text = 'ایستگاه اتوبوس را روی نقشه بزنید تا زمان رسیدن استعلام شود';
  else if (state.pick === 'origin') text = state.dest ? 'مبدأ را روی نقشه بزنید' : 'مقصد انتخاب شد — حالا مبدأ را روی نقشه بزنید';
  else text = state.origin ? 'مقصد را روی نقشه بزنید' : 'مبدأ انتخاب شد — حالا مقصد را روی نقشه بزنید';
  hint.textContent = both ? 'نمایش مسیر از مبدأ به مقصد' : text;
}
function initMapHint() {
  const hint = byId('map-hint'); if (!hint) return;
  const go = () => {
    if (!state.origin || !state.dest) return;
    showView('plan');
    planTrip();
  };
  hint.addEventListener('click', () => { if (hint.classList.contains('go')) go(); });
  hint.addEventListener('keydown', e => {
    if ((e.key === 'Enter' || e.key === ' ') && hint.classList.contains('go')) { e.preventDefault(); go(); }
  });
  document.querySelectorAll('#pick-mode .chip').forEach(c =>
    c.addEventListener('click', () => setPickMode(c.dataset.pick)));
  byId('map-gps').addEventListener('click', () => useGPS(state.pick === 'dest' ? 'dest' : 'origin', { pan: true }));
}

/* ---------- پنل لایه‌ها ---------- */
function initLayerPanel() {
  const panel = byId('layer-panel'), btn = byId('btn-layers');
  if (!panel || !btn) return;
  panel.innerHTML = '';
  for (const L of MAP_LAYERS) {
    const row = el('button', 'layer-row',
      `${ic(L.icon)}<span class="ly-sw" aria-hidden="true"></span><span class="ly-label">${escapeHtml(L.label)}</span>`);
    row.type = 'button';
    row.setAttribute('aria-pressed', String(L.on));
    row.addEventListener('click', ev => {
      ev.stopPropagation();
      L.on = !L.on;
      row.setAttribute('aria-pressed', String(L.on));
      try {
        const s = {};
        MAP_LAYERS.forEach(x => { s[x.id] = x.on; });
        localStorage.setItem(LAYER_KEY, JSON.stringify(s));
      } catch (err) { /* ignore */ }
      applyMapLayers();
    });
    panel.appendChild(row);
  }
  btn.addEventListener('click', e => { e.stopPropagation(); toggleLayerPanel(); });
}
function toggleLayerPanel(force) {
  const panel = byId('layer-panel'), btn = byId('btn-layers');
  if (!panel || !btn) return;
  const show = force != null ? force : panel.classList.contains('hidden');
  if (show) closeMapPopup();
  panel.classList.toggle('hidden', !show);
  btn.setAttribute('aria-expanded', String(show));
}
function applyMapLayers() {
  const vis = (id, on) => { const g = byId(id); if (g) g.style.display = on ? '' : 'none'; };
  vis('busLayer', layerOn('bus'));
  vis('brtLayer', layerOn('brt'));
  vis('metroLinesLayer', layerOn('metro'));
  vis('metroStationsLayer', layerOn('metro'));
  vis('routeLayer', layerOn('route'));
  TILE.on = layerOn('city');
  vis('basemapLayer', TILE.on);
  const at = byId('map-attribution');
  if (at) at.style.display = TILE.on ? '' : 'none';
  scheduleRescale();
  scheduleBasemap();
}

/* ---------- پاپ‌آپ ایستگاه ---------- */
let popupETA = null, popupReturnFocus = null;
function closeMapPopup() {
  const pop = byId('map-popup'); if (!pop) return;
  const wrap = byId('map-wrap');
  const wasOpen = !pop.classList.contains('hidden');
  if (popupETA) { stopETARefresh(popupETA.box); popupETA = null; }
  pop.classList.add('hidden');
  if (wrap) wrap.classList.remove('has-popup');
  /* تمرکز صفحه‌کلید به عنصری برمی‌گردد که پاپ‌آپ را باز کرده بود */
  if (wasOpen) {
    const target = popupReturnFocus && document.body.contains(popupReturnFocus) ? popupReturnFocus : map.svg;
    if (target && target.focus) target.focus({ preventScroll: true });
  }
  popupReturnFocus = null;
}
function openMapPopup(html) {
  const pop = byId('map-popup'), wrap = byId('map-wrap');
  if (!pop) return;
  if (pop.classList.contains('hidden')) popupReturnFocus = document.activeElement;
  else if (popupETA) { stopETARefresh(popupETA.box); popupETA = null; }
  toggleLayerPanel(false);
  pop.innerHTML = html;
  pop.classList.remove('hidden');
  if (wrap) wrap.classList.add('has-popup');
  const c = pop.querySelector('.pop-close');
  if (c) c.focus({ preventScroll: true });
}
function facilityHtml(list) {
  const facs = cleanFacilities(list);
  if (!facs.length) return '';
  const chip = f => `<span${f.full.length > f.label.length ? ` title="${escapeHtml(f.full)}"` : ''}>${escapeHtml(f.label)}</span>`;
  const main = facs.filter(f => f.cat < 2), tech = facs.filter(f => f.cat === 2);
  const shown = main.slice(0, 10), more = main.slice(10);
  /* «غیرفعال بودن آسانسور/پله برقی» برای کاربر ویلچر حیاتی است و برجسته نمایش داده می‌شود */
  const off = facs.filter(f => f.off);
  let h = '';
  if (off.length) h += `<div class="fac-off">${off.map(f => `${ic('warning')}<span>${escapeHtml(f.label)}: ${escapeHtml(f.full)}</span>`).join('')}</div>`;
  if (shown.length) h += `<div class="fac">${shown.map(chip).join('')}</div>`;
  const rest = more.concat(tech);
  if (rest.length) {
    h += `<details class="pop-more"><summary>${faDigits(rest.length)} مورد دیگر (ایمنی و تجهیزات)</summary>
      <div class="fac">${rest.map(chip).join('')}</div></details>`;
  }
  return h;
}
function popupActions(pop, target) {
  pop.querySelector('[data-act="origin"]').addEventListener('click', () => {
    setOD('origin', target); closeMapPopup(); placeMarker('origin'); showView('plan');
    const b = byId('btn-plan'); if (b) b.focus({ preventScroll: true });
  });
  pop.querySelector('[data-act="dest"]').addEventListener('click', () => {
    setOD('dest', target); closeMapPopup(); placeMarker('dest'); showView('plan');
    const b = byId('btn-plan'); if (b) b.focus({ preventScroll: true });
  });
}
function showStationPopup(s) {
  ensureMapView(s.lon, s.lat);
  const badges = (s.lines || []).map(lid => LID2LINE.get(lid)).filter(Boolean)
    .map(L => `<span class="linebadge" style="background:${lineColor(L.name)}">${faDigits(L.number)}</span>`).join(' ');
  const fav = window.__TY.isFav ? window.__TY.isFav('metro', s.id) : false;
  openMapPopup(`
    <button type="button" class="pop-close" aria-label="بستن">${ic('close')}</button>
    <h3>${ic('metro')}${escapeHtml(s.name)}</h3>
    <div class="sub">${badges}${s.nameEn ? ` <span class="en">${escapeHtml(s.nameEn)}</span>` : ''}</div>
    ${s.address ? `<div class="sub addr">${ic('pin')}${escapeHtml(s.address)}</div>` : ''}
    ${facilityHtml(s.facilities)}
    <div class="pop-eta"></div>
    <div class="row">
      <button type="button" class="chip" data-act="origin">${ic('target')}مبدأ</button>
      <button type="button" class="chip" data-act="dest">${ic('flag')}مقصد</button>
      <button type="button" class="chip" data-act="fav" aria-pressed="${fav}">${ic('star')}${fav ? 'در علاقه‌مندی‌ها' : 'افزودن به علاقه‌مندی‌ها'}</button>
    </div>`);
  const pop = byId('map-popup');
  popupActions(pop, { kind: 'node', nodeKey: 'm' + s.id, label: s.name + ' (مترو)' });
  popupETA = mountETABox(pop.querySelector('.pop-eta'), { kind: 'metro', id: s.id },
    'زمان‌های رسیدن قطارها', { open: true });
  const fb = pop.querySelector('[data-act="fav"]');
  fb.addEventListener('click', () => {
    const added = window.__TY.toggleFav ? window.__TY.toggleFav('metro', s.id) : !fav;
    fb.setAttribute('aria-pressed', String(added));
    fb.innerHTML = `${ic('star')}${added ? 'در علاقه‌مندی‌ها' : 'افزودن به علاقه‌مندی‌ها'}`;
  });
}
function showBusStationPopup(s) {
  ensureMapView(s.lon, s.lat);
  const routes = stopRouteCodes(s.code);
  const fav = window.__TY.isFav ? window.__TY.isFav('bus', s.code) : false;
  openMapPopup(`
    <button type="button" class="pop-close" aria-label="بستن">${ic('close')}</button>
    <h3>${ic('bus')}${escapeHtml(s.name)}</h3>
    <div class="sub">${ic('route')}خطوط گذرنده: ${routes.length ? escapeHtml(routeListText(routes)) : 'ثبت نشده'}</div>
    <div class="sub">${ic('hash')}کد ایستگاه: ${faDigits(s.code)}</div>
    <div class="pop-eta"></div>
    <div class="row">
      <button type="button" class="chip" data-act="origin">${ic('target')}مبدأ</button>
      <button type="button" class="chip" data-act="dest">${ic('flag')}مقصد</button>
      <button type="button" class="chip" data-act="query">${ic('clock')}استعلام زمان رسیدن</button>
      <button type="button" class="chip" data-act="fav" aria-pressed="${fav}">${ic('star')}${fav ? 'در علاقه‌مندی‌ها' : 'افزودن به علاقه‌مندی‌ها'}</button>
    </div>`);
  const pop = byId('map-popup');
  popupActions(pop, { kind: 'node', nodeKey: 'b' + s.code, label: s.name + ' (اتوبوس)' });
  popupETA = mountETABox(pop.querySelector('.pop-eta'), { kind: 'bus', code: s.code },
    'زمان‌های رسیدن اتوبوس‌ها', { open: true });
  pop.querySelector('[data-act="query"]').addEventListener('click', () => {
    closeMapPopup(); showView('plan'); openQueryPanel(s.code);
  });
  const fb = pop.querySelector('[data-act="fav"]');
  fb.addEventListener('click', () => {
    const added = window.__TY.toggleFav ? window.__TY.toggleFav('bus', s.code) : !fav;
    fb.setAttribute('aria-pressed', String(added));
    fb.innerHTML = `${ic('star')}${added ? 'در علاقه‌مندی‌ها' : 'افزودن به علاقه‌مندی‌ها'}`;
  });
}

/* ---------- هم‌ترازی عناصر روی نقشه ----------
   وقتی نوار شبیه‌سازی / سفر زنده پایین نقشه می‌نشیند، دکمه‌ها و پنل لایه‌ها بالاتر می‌روند. */
function initMapChrome() {
  const wrap = byId('map-wrap'); if (!wrap) return;
  const sync = () => {
    const bar = wrap.querySelector('.sim-bar:not(.hidden), .live-bar:not(.hidden)');
    wrap.classList.toggle('has-bar', !!bar);
  };
  sync();
  if (window.MutationObserver) {
    new MutationObserver(sync).observe(wrap, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
  }
  window.addEventListener('resize', () => mapResize());
  document.addEventListener('visibilitychange', () => { if (!document.hidden) mapResize(); });
}

window.__TY = window.__TY || {};
window.__TY.map = { map, MAP_LAYERS, buildMapBase, mapResize, setView, resetMapView, fitMapToRoute,
  centerMapOn, showStationPopup, showBusStationPopup, closeMapPopup, nearLabel, cleanFacilities, mapHitTest };
