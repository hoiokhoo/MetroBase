'use strict';
/* ================= متروبَس — lines: چارت شبکهٔ خطوط =================
   نمودار شبکه در #lines-svg با همان تصویر نقشه (lon, -lat):
   - مترو: همهٔ خطوط با رنگ خودشان
   - اتوبوس: یک خط انتخابی (با جست‌وجو بر اساس شماره، نام یا مقصد)
   - ترکیبی: مترو + همهٔ خطوط اتوبوس
   ضربه روی هر ایستگاه، مشخصات همان ایستگاه را در نمای نقشه باز می‌کند. */

const LINES_VIEW = { mode: 'metro', busIdx: -1, filter: '' };

/* زنجیرهٔ ایستگاه‌های هر مسیر اتوبوس: RAW.bus.seq = [[rid, [codes…]], …] */
const BUS_SEQ_BY_RID = new Map();
for (const item of RAW.bus.seq) {
  if (!Array.isArray(item)) continue;
  const rid = item[0], codes = item[1];
  if (!BUS_SEQ_BY_RID.has(rid)) BUS_SEQ_BY_RID.set(rid, codes);
}
function busRouteChain(routeIdx) {
  const route = DATA.bus.routes[routeIdx];
  if (!route) return null;
  const codes = BUS_SEQ_BY_RID.get(route[0]) || [];
  return codes.map(c => B.byCode.get(c)).filter(Boolean);
}

/* باز کردن مشخصات ایستگاه در نمای نقشه (پاپ‌آپ داخل نقشه است) */
function openStationFromChart(kind, s) {
  if (!s) return;
  ensureMapView(s.lon, s.lat);
  if (kind === 'metro') showStationPopup(s); else showBusStationPopup(s);
}
/* نماد SVG قابل تمرکز: با Enter یا Space باز می‌شود */
function makeChartStation(node, label, fn) {
  node.setAttribute('tabindex', '0');
  node.setAttribute('role', 'button');
  node.setAttribute('aria-label', 'مشخصات ' + label);
  node.addEventListener('click', e => { e.stopPropagation(); fn(); });
  node.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fn(); }
  });
  return node;
}

/* ---- چارت مترو (همهٔ خطوط، رنگی) ---- */
function renderMetroChart(svg) {
  for (const L of DATA.metro.lines) {
    const edges = DATA.metro.connections.filter(c => c[0] === L.id);
    if (!edges.length) continue;
    const adj = new Map(), deg = new Map();
    for (const [, a, b] of edges) {
      if (!adj.has(a)) adj.set(a, []); adj.get(a).push(b);
      if (!adj.has(b)) adj.set(b, []); adj.get(b).push(a);
      deg.set(a, (deg.get(a) || 0) + 1); deg.set(b, (deg.get(b) || 0) + 1);
    }
    const used = new Set(), chains = [];
    const walk = n => { const ch = [n]; used.add(n); let cur = n;
      for (;;) { const nxt = (adj.get(cur) || []).filter(x => !used.has(x));
        if (!nxt.length) break; const pick = nxt.find(x => (deg.get(x) || 9) > 2 ? false : true) || nxt[0];
        ch.push(pick); used.add(pick); cur = pick; } return ch; };
    for (const [n, d] of deg) if (d === 1 && !used.has(n)) chains.push(walk(n));
    for (const n of adj.keys()) if (!used.has(n)) chains.push(walk(n));
    const color = lineColor(L.name);
    for (const chain of chains) {
      if (chain.length < 2) continue;
      const p = svgEl('polyline');
      p.setAttribute('points', chain.map(id => {
        const s = M.byId.get(id); return s ? `${s.lon},${-s.lat}` : '';
      }).filter(Boolean).join(' '));
      p.setAttribute('fill', 'none'); p.setAttribute('stroke', color);
      p.setAttribute('stroke-width', 0.0055); p.setAttribute('stroke-opacity', '0.9');
      p.setAttribute('stroke-linecap', 'round'); p.setAttribute('stroke-linejoin', 'round');
      svg.appendChild(p);
    }
  }
  /* ایستگاه‌های مترو (قابل انتخاب) */
  const layer = svgEl('g');
  for (const s of M.list) {
    const main = (s.lines || [])[0];
    const L = LID2LINE.get(main);
    const color = L ? lineColor(L.name) : '#9aa5b5';
    const g = svgEl('g'); g.classList.add('lg-station');
    const c = svgEl('circle');
    c.setAttribute('cx', s.lon); c.setAttribute('cy', -s.lat);
    c.setAttribute('r', s.transfer ? 0.008 : 0.0048);
    c.setAttribute('fill', s.transfer ? '#e8eefc' : color);
    c.setAttribute('stroke', color); c.setAttribute('stroke-width', 0.0028);
    g.appendChild(c);
    const linesTxt = (s.lines || []).map(lid => { const x = LID2LINE.get(lid); return x ? faDigits(x.number) : ''; }).filter(Boolean).join('، ');
    makeChartStation(g, 'ایستگاه مترو ' + s.name + (linesTxt ? '، خط ' + linesTxt : ''), () => openStationFromChart('metro', s));
    layer.appendChild(g);
  }
  svg.appendChild(layer);
}

/* ---- چارت یک خط اتوبوس (زنجیرهٔ ایستگاه‌ها) ---- */
function renderBusChart(svg, routeIdx) {
  const chain = busRouteChain(routeIdx);
  if (!chain || chain.length < 2) return false;
  const p = svgEl('polyline');
  p.setAttribute('points', chain.map(s => `${s.lon},${-s.lat}`).join(' '));
  p.setAttribute('fill', 'none'); p.setAttribute('stroke', '#f2b837');
  p.setAttribute('stroke-width', 0.006); p.setAttribute('stroke-opacity', '0.95');
  p.setAttribute('stroke-linecap', 'round'); p.setAttribute('stroke-linejoin', 'round');
  svg.appendChild(p);
  const layer = svgEl('g');
  for (const s of chain) {
    const g = svgEl('g'); g.classList.add('lg-station');
    const c = svgEl('circle');
    c.setAttribute('cx', s.lon); c.setAttribute('cy', -s.lat);
    c.setAttribute('r', 0.0042); c.setAttribute('fill', '#f2b837');
    c.setAttribute('stroke', '#08131f'); c.setAttribute('stroke-width', 0.0018);
    g.appendChild(c);
    makeChartStation(g, 'ایستگاه اتوبوس ' + s.name + '، کد ' + faDigits(s.code), () => openStationFromChart('bus', s));
    layer.appendChild(g);
  }
  svg.appendChild(layer);
  return true;
}

/* ---- ترکیبی: مترو + همهٔ خطوط اتوبوس ---- */
function renderCombinedChart(svg) {
  const busLayer = svgEl('g'); busLayer.setAttribute('aria-hidden', 'true');
  for (let i = 0; i < DATA.bus.routes.length; i++) {
    const chain = busRouteChain(i);
    if (!chain || chain.length < 2) continue;
    const p = svgEl('polyline');
    p.setAttribute('points', chain.map(s => `${s.lon},${-s.lat}`).join(' '));
    p.setAttribute('fill', 'none'); p.setAttribute('stroke', '#f2b837');
    p.setAttribute('stroke-width', 0.0028); p.setAttribute('stroke-opacity', '0.6');
    p.setAttribute('stroke-linecap', 'round');
    busLayer.appendChild(p);
  }
  svg.appendChild(busLayer);
  renderMetroChart(svg);
}

/* ---- محدودهٔ نمایش ---- */
function linesBounds(mode, routeIdx) {
  let mnLon = Infinity, mxLon = -Infinity, mnLat = Infinity, mxLat = -Infinity;
  const acc = (lat, lon) => { mnLon = Math.min(mnLon, lon); mxLon = Math.max(mxLon, lon);
    mnLat = Math.min(mnLat, lat); mxLat = Math.max(mxLat, lat); };
  if (mode === 'bus' && routeIdx >= 0) {
    for (const s of (busRouteChain(routeIdx) || [])) acc(s.lat, s.lon);
  } else { for (const s of M.list) acc(s.lat, s.lon); }
  if (mnLon === Infinity) { mnLon = 51.0; mxLon = 51.6; mnLat = 35.6; mxLat = 35.85; }
  return [mnLon, mxLon, mnLat, mxLat];
}
function svgEl(tag) { return document.createElementNS('http://www.w3.org/2000/svg', tag); }

/* ---- رسم ---- */
function renderLinesView() {
  const svg = $('#lines-svg'); if (!svg) return;
  const mode = LINES_VIEW.mode;
  svg.innerHTML = '';
  const [mnL, mxL, mnA, mxA] = linesBounds(mode, LINES_VIEW.busIdx);
  const pad = (mode === 'bus') ? 0.01 : 0.02;
  const x0 = mnL - pad, x1 = mxL + pad, y0 = -(mxA + pad), y1 = -(mnA - pad);
  svg.setAttribute('viewBox', `${x0} ${y0} ${x1 - x0} ${y1 - y0}`);
  if (mode === 'metro') renderMetroChart(svg);
  else if (mode === 'bus') {
    /* اگر خط انتخاب‌شده با فیلتر جاری نمی‌خواند، نخستین خطِ منطبق انتخاب می‌شود */
    let idx = LINES_VIEW.busIdx;
    if (idx < 0 || !busLineMatches(idx)) idx = filteredBusLines()[0];
    if (idx == null || !renderBusChart(svg, idx)) {
      $('#lines-legend').innerHTML = '';
      $('#lines-info').textContent = 'خطی برای نمایش نیست — عبارت جست‌وجو را عوض کنید.';
      return;
    }
    LINES_VIEW.busIdx = idx;
  } else renderCombinedChart(svg);

  /* راهنما و توضیح */
  const lg = $('#lines-legend'), info = $('#lines-info');
  lg.innerHTML = '';
  if (mode === 'metro' || mode === 'combined') {
    for (const L of DATA.metro.lines) {
      const it = el('span', 'lg');
      it.innerHTML = `<span class="sw" style="background:${lineColor(L.name)}"></span>خط ${faDigits(L.number)}`;
      lg.appendChild(it);
    }
    if (mode === 'combined') lg.appendChild(el('span', 'lg',
      '<span class="sw" style="background:#f2b837"></span>خطوط اتوبوس و تندرو'));
    info.textContent = mode === 'metro'
      ? 'چارت خطوط مترو تهران. روی هر ایستگاه بزنید تا امکانات، خطوط و زمان‌های رسیدنش را ببینید.'
      : 'چارت ترکیبی: مترو + همهٔ خطوط اتوبوس و تندرو. روی ایستگاه مترو بزنید تا مشخصاتش باز شود؛ برای دیدن یک خط اتوبوس، حالت «اتوبوس» را انتخاب کنید.';
  } else {
    const r = DATA.bus.routes[LINES_VIEW.busIdx];
    if (r) {
      const tt = (BTT.get(LINES_VIEW.busIdx) || {}).sat_wed || BTT_DEFAULT;
      lg.appendChild(el('span', 'lg',
        `<span class="sw" style="background:#f2b837"></span>${r[3] === 1 ? 'خط تندرو' : 'خط اتوبوس'} ${faDigits(String(r[1]))} (${r[2] === 'B' ? 'دوطرفه' : 'یک‌طرفه / حلقه‌ای'})`));
      info.textContent = `${r[4]} ← ${r[5]} · ${faDigits(busRouteChain(LINES_VIEW.busIdx).length)} ایستگاه · سرویس شنبه تا چهارشنبه ${linesFmtHM(tt.first)} تا ${linesFmtHM(tt.last)} · حدود هر ${faDigits(tt.gap)} دقیقه. روی هر ایستگاه بزنید تا مشخصاتش باز شود.`;
    }
  }
}
function linesFmtHM(min) {
  const h = Math.floor(min / 60) % 24, m = Math.round(min % 60);
  return faDigits(String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0'));
}

/* ---- انتخاب خط اتوبوس با جست‌وجو ---- */
function busLineMatches(routeIdx, q) {
  q = q == null ? LINES_VIEW.filter : q;
  if (!q) return true;
  const r = DATA.bus.routes[routeIdx];
  if (!r) return false;
  return [String(r[1]), r[4], r[5]].some(x => norm(String(x)).indexOf(q) >= 0);
}
function filteredBusLines() {
  const out = [];
  for (let i = 0; i < DATA.bus.routes.length; i++) if (busLineMatches(i)) out.push(i);
  /* تندروها (نوع ۱) اول، سپس بر اساس شمارهٔ خط */
  return out.sort((a, b) => {
    const ra = DATA.bus.routes[a], rb = DATA.bus.routes[b];
    if ((rb[3] === 1) - (ra[3] === 1)) return (rb[3] === 1) - (ra[3] === 1);
    return (Number(ra[1]) || 0) - (Number(rb[1]) || 0) || a - b;
  });
}
function syncLinesModeUI() {
  document.querySelectorAll('#lines-mode button').forEach(b =>
    b.setAttribute('aria-pressed', String(b.dataset.v === LINES_VIEW.mode)));
  $('#bus-line-picker').classList.toggle('hidden', LINES_VIEW.mode !== 'bus');
}
function buildBusLineChips() {
  const box = $('#bus-line-chips'); if (!box) return;
  box.innerHTML = '';
  const list = filteredBusLines();
  $('#bus-line-none').classList.toggle('hidden', !!list.length || LINES_VIEW.mode !== 'bus');
  let lastBrt = null;
  for (const i of list) {
    const r = DATA.bus.routes[i];
    const brt = r[3] === 1;
    if (brt !== lastBrt) {
      box.appendChild(el('span', 'bl-group', brt ? 'خطوط تندرو (BRT)' : 'خطوط معمولی'));
      lastBrt = brt;
    }
    const chip = el('button', 'bl-chip', faDigits(String(r[1])));
    chip.type = 'button';
    chip.dataset.idx = i;
    chip.title = `${r[4]} ← ${r[5]}`;
    chip.setAttribute('aria-label', 'خط ' + faDigits(String(r[1])) + ': ' + r[4] + ' تا ' + r[5]);
    chip.addEventListener('click', () => {
      LINES_VIEW.busIdx = i;
      document.querySelectorAll('.bl-chip').forEach(c => c.setAttribute('aria-pressed', String(c === chip)));
      renderLinesView();
      $('#lines-canvas-wrap').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
    box.appendChild(chip);
  }
}
function initLinesView() {
  if (!document.getElementById('lines-svg')) return;
  document.querySelectorAll('#lines-mode button').forEach(b =>
    b.addEventListener('click', () => {
      LINES_VIEW.mode = b.dataset.v;
      syncLinesModeUI(); renderLinesView();
    }));
  const inp = $('#bus-line-filter');
  inp.addEventListener('input', () => {
    LINES_VIEW.filter = norm(faToEnDigits(inp.value || '').trim());
    if (LINES_VIEW.busIdx >= 0 && !busLineMatches(LINES_VIEW.busIdx)) LINES_VIEW.busIdx = -1;
    buildBusLineChips();
    renderLinesView();
    document.querySelectorAll('.bl-chip').forEach(c => c.setAttribute('aria-pressed', String(+c.dataset.idx === LINES_VIEW.busIdx)));
  });
  buildBusLineChips();
  LINES_VIEW.busIdx = filteredBusLines()[0];
  if (LINES_VIEW.busIdx != null) {
    const first = document.querySelector(`.bl-chip[data-idx="${LINES_VIEW.busIdx}"]`);
    if (first) first.setAttribute('aria-pressed', 'true');
  }
  syncLinesModeUI();
  renderLinesView();
}

window.__TY.initLinesView = initLinesView;
