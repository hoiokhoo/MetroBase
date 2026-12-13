'use strict';
/* ================= متروبَس — eta: زمان‌های رسیدن زنده و جدول زمان‌بندی =================
   - منبع زنده: سرویس irantracking (PublicTransport) — سرویسی شخص‌ثالث است، نه سرویس رسمی شهرداری.
   - بدون اینترنت یا بدون پوشش: جدول زمان‌بندیِ داخل خود برنامه نمایش داده می‌شود.
   - هر بلوک زمان زنده در حالت باز، هر ۳۰ ثانیه خودکار به‌روز می‌شود و با بسته‌شدن متوقف می‌شود. */

const ETA_API = 'https://application2.irantracking.com/modsapi/api/PublicTransport';
const ETA_SOURCE = 'زنده از سرویس irantracking';
const ETA_REFRESH_MS = 30000;
const ETA_TIMERS = new Map();        // بلوک زمان -> شناسهٔ تایمر

const etaNorm = s => faDigitsIfNum(String(s == null ? '' : s)
  .replace(/ي/g, 'ی').replace(/ك/g, 'ک').replace(/\s+/g, ' ').trim());

/* شمارهٔ خط مترو از نام داخلی آن (l1 -> 1) */
function lineNumber(lineName) {
  const id = LID_BY_NAME.get(lineName);
  const L = id != null ? LID2LINE.get(id) : null;
  return L ? L.number : '';
}

/* «مبدأ|مقصد» هر جهت زندهٔ مترو -> نام خط، از جدول‌های زمان‌بندی داخلی */
const LIVE_LINE_BY_DIR = new Map();
(function buildLiveLineDirs() {
  const day = TT.sat_wed || Object.values(TT)[0];
  if (!day) return;
  for (const key of Object.keys(day)) {
    const d = day[key];
    const a = M.byId.get(d.ids[0]), b = M.byId.get(d.ids[d.ids.length - 1]);
    if (a && b) LIVE_LINE_BY_DIR.set(norm(a.name) + '|' + norm(b.name), key.split('_')[0]);
  }
})();

/* کلید عددی مرتب‌سازی: دقیقهٔ رسیدن؛ متن‌های ساعت‌دار («شروع سرویس از ۵:۴۵») در انتها */
function etaSortKey(det) {
  if (det.ETAValue != null) return +det.ETAValue;
  const t = faToEnDigits(String(det.ETA || ''));
  const hm = t.match(/(\d{1,2}):(\d{2})/);
  if (hm) return 5000 + (+hm[1]) * 60 + (+hm[2]);
  const n = t.match(/\d+/);
  return n ? +n[0] + 0.5 : 9999;
}
/* متن فارسی و خوانا برای یک زمان رسیدن */
function etaTextOf(det) {
  if (det.ETAValue != null) return +det.ETAValue < 1 ? 'همین حالا' : faDigits(det.ETAValue) + ' دقیقه';
  const t = etaNorm(det.ETA);
  if (!t || t.indexOf('--') >= 0) return '';
  const hm = t.match(/(\d{1,2}):(\d{2})/);
  if (hm && /سرویس|سرويس/.test(t)) return 'سرویس از ' + faDigits(pad2(+faToEnDigits(hm[1])) + ':' + hm[2]) + ' آغاز می‌شود';
  if (/تاخیر|تأخیر/.test(t)) return 'تأخیر در سرویس';
  return t;
}

/* یک درخواست زنده: { error, rows } — rows المان‌های آمادهٔ نمایش، مرتب از نزدیک‌ترین */
async function fetchLiveETA(target) {
  const supported = target.kind === 'bus'
    ? !!(target.code && B.byCode.get(+target.code))
    : !!(target.id != null && DATA.metro.eta && DATA.metro.eta[target.id] != null);
  if (!supported) return { error: 'unsupported', rows: [] };
  const bus = target.kind === 'bus';
  const body = bus ? { BusStopCode: String(target.code) } : { StationID: DATA.metro.eta[target.id] };
  let r;
  try {
    r = await fetch(ETA_API + (bus ? '/BusStopETA' : '/SubwayStationETA'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify(body) });
  } catch (e) { return { error: 'network', rows: [] }; }
  if (!r.ok) return { error: 'http', rows: [] };
  let data;
  try { data = await r.json(); } catch (e) { return { error: 'http', rows: [] }; }
  if (!Array.isArray(data)) return { error: 'empty', rows: [] };

  const items = [];
  for (const item of data) {
    if (item && item.ErrorText) continue;
    const dets = (item.Details || []).filter(d => d && (
      (d.ETAValue != null && d.ETAValue >= 0) ||
      (d.ETA && String(d.ETA).trim() && String(d.ETA).indexOf('--') < 0)));
    if (!dets.length) continue;
    const det = dets.slice().sort((a, b) => etaSortKey(a) - etaSortKey(b))[0];
    const text = etaTextOf(det);
    if (!text) continue;
    items.push({ item, text, key: etaSortKey(det) });
  }
  items.sort((a, b) => a.key - b.key);
  const rows = items.map(({ item, text }) => {
    const row = el('div', 'eta-row');
    if (bus) {
      row.innerHTML = `<span class="linebadge" style="background:${item.RouteType === 1 ? '#0A7D7B' : '#8a5a13'}">${ic('bus')}${escapeHtml(faDigits(item.RouteCode || ''))}</span>
        <span class="eta-dir">${escapeHtml(etaNorm(item.DestinationName || ''))}</span>
        <b class="eta-min">${escapeHtml(text)}</b>`;
    } else {
      const line = LIVE_LINE_BY_DIR.get(norm(item.OriginationName || '') + '|' + norm(item.DestinationName || ''));
      const num = line ? lineNumber(line) : '';
      row.innerHTML = `<span class="linebadge" style="background:${line ? lineColor(line) : '#0A7D7B'}">${num ? faDigits(num) : ic('metro')}</span>
        <span class="eta-dir">به سمت ${escapeHtml(etaNorm(item.DestinationName || ''))}</span>
        <b class="eta-min">${escapeHtml(text)}</b>`;
    }
    return row;
  });
  if (!rows.length) return { error: 'empty', rows: [] };
  return { error: null, rows };
}
/* شکل پیشین برای فراخوان‌هایی که فقط ردیف‌ها را می‌خواهند (null = خطا) */
async function fetchLiveRows(target) {
  const res = await fetchLiveETA(target);
  return res.error ? null : res.rows;
}

/* ---------- جدول داخلی ---------- */
function clockRow(num, color, dirText, timeText) {
  const row = el('div', 'eta-row');
  row.innerHTML = `<span class="linebadge" style="background:${color}">${num ? faDigits(num) : ic('metro')}</span>
    <span class="eta-dir">${escapeHtml(dirText)}</span><b class="eta-min">${escapeHtml(timeText)}</b>`;
  return row;
}
/* حرکت‌های بعدی قطار از یک ایستگاه مترو، طبق جدول داخلی */
function scheduledNextTrains(s, nowMin, day) {
  const out = [];
  for (const key of Object.keys(TT[day] || {})) {
    const d = TT[day][key];
    const ia = d.ids.indexOf(s.id);
    if (ia < 0) continue;
    const dest = M.byId.get(d.ids[d.ids.length - 1]);
    let shown = 0;
    for (const dep of d.dep[ia] || []) {
      if (dep[0] < nowMin - 1) continue;
      out.push({ t: dep[0], key, dest: dest ? dest.name : '' });
      if (++shown >= 2) break;
    }
  }
  out.sort((a, b) => a.t - b.t || (a.key < b.key ? -1 : 1));
  return out.slice(0, 5).map(x => {
    const line = x.key.split('_')[0];
    const left = x.t - nowMin;
    const time = left <= 0 ? 'همین حالا' : fmtHM(x.t) + (left <= 90 ? ' · ' + faDigits(left) + ' دقیقه دیگر' : '');
    return clockRow(lineNumber(line), lineColor(line), 'به سمت ' + x.dest, time);
  });
}
/* برآورد آفلاین برای اتوبوس: هر خط گذرنده از ایستگاه، نیمِ سرفاصله (یا شروع سرویس) */
function busTimetableRows(code, nowMin, day) {
  const rows = [], seen = new Set();
  for (const e of (B.edges.get(code) || [])) {
    if (seen.has(e.routeIdx)) continue;
    seen.add(e.routeIdx);
    const tt = (BTT.get(e.routeIdx) || {})[day] || BTT_DEFAULT;
    const r = DATA.bus.routes[e.routeIdx] || [];
    const offs = (B.ROFF.get(e.routeIdx) || new Map()).get(code) || 0;
    const first = tt.first + offs, last = tt.last - offs;
    if (nowMin > last) continue;
    const inService = nowMin >= first;
    const wait = inService ? Math.max(1, Math.round(tt.gap / 2)) : Math.max(1, Math.round(first - nowMin));
    rows.push({ routeCode: r[1], dest: r[5], wait, first, last, inService, brt: isBRT(e.routeIdx) });
  }
  return rows.sort((a, b) => a.wait - b.wait);
}
function offlineBusRows(code, nowMin, day) {
  return busTimetableRows(code, nowMin, day).slice(0, 8).map(r => {
    const row = el('div', 'eta-row');
    row.innerHTML = `<span class="linebadge" style="background:${r.brt ? '#0A7D7B' : '#8a5a13'}">${ic('bus')}${escapeHtml(faDigits(r.routeCode || ''))}</span>
      <span class="eta-dir">${escapeHtml(r.dest || '')}</span>
      <b class="eta-min">${r.inService ? 'حدود ' + faDigits(r.wait) + ' دقیقه' : 'شروع سرویس ' + fmtHM(r.first)}</b>`;
    return row;
  });
}
function etaNowMin() { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); }

function etaFoot(text) {
  const f = el('div', 'eta-foot');
  f.innerHTML = `${ic('wifi')}<span>${escapeHtml(text)}</span>`;
  return f;
}

/* نمایش نتیجهٔ یک دریافت در بلوک؛ در نبودِ پاسخ زنده، جایگزین آفلاین همان ایستگاه */
async function refreshETAInto(box, target, opts) {
  opts = opts || {};
  if (!box.classList.contains('hidden') && !opts.quiet) box.innerHTML = '<div class="eta-loading">در حال دریافت…</div>';
  const res = await fetchLiveETA(target);
  if (!document.body.contains(box)) return res;
  box.innerHTML = '';
  const now = new Date();
  const stamp = faDigits(pad2(now.getHours()) + ':' + pad2(now.getMinutes()));
  if (!res.error) {
    res.rows.slice(0, 6).forEach(r => box.appendChild(r));
    box.appendChild(etaFoot(ETA_SOURCE + ' · به‌روزرسانی ' + stamp));
    return res;
  }
  if (target.kind === 'metro') {
    const s = M.byId.get(target.id);
    if (s) {
      const rows = scheduledNextTrains(s, etaNowMin(), dayTypeOf(now, DATA.metro.holidays));
      if (rows.length) {
        box.appendChild(el('div', 'eta-loading', res.error === 'network'
          ? 'اینترنت در دسترس نیست — جدول زمان‌بندی امروز:' : 'زمان زنده گزارش نشد — جدول زمان‌بندی امروز:'));
        rows.forEach(r => box.appendChild(r));
        return res;
      }
    }
  } else {
    const rows = offlineBusRows(target.code, etaNowMin(), dayTypeOf(now, DATA.metro.holidays));
    if (rows.length) {
      box.appendChild(el('div', 'eta-loading', res.error === 'network'
        ? 'اینترنت در دسترس نیست — برآورد از جدول خطوط:' : 'زمان زنده گزارش نشد — برآورد از جدول خطوط:'));
      rows.forEach(r => box.appendChild(r));
      return res;
    }
  }
  box.innerHTML = `<div class="eta-loading">${res.error === 'network'
    ? 'اینترنت در دسترس نیست و جدولی برای این ایستگاه موجود نیست.'
    : 'زمان زنده‌ای گزارش نشد (خارج از ساعات سرویس؟)'}</div>`;
  return res;
}
function stopETARefresh(box) {
  const t = ETA_TIMERS.get(box);
  if (t) { clearInterval(t); ETA_TIMERS.delete(box); }
}
function startETARefresh(box, target) {
  stopETARefresh(box);
  ETA_TIMERS.set(box, setInterval(() => {
    if (!document.body.contains(box) || box.classList.contains('hidden')) return stopETARefresh(box);
    if (!document.hidden) refreshETAInto(box, target, { quiet: true });
  }, ETA_REFRESH_MS));
}

/* دکمه + بلوک زمان رسیدن برای یک ایستگاه (یک بار در هر مرحلهٔ مسیر / پاپ‌آپ).
   opts.open: بلوک از همان ابتدا باز و در حال به‌روزرسانی باشد (پاپ‌آپ ایستگاه). */
function mountETABox(container, target, label, opts) {
  opts = opts || {};
  const btn = el('button', 'chip eta-btn', `${ic('clock')}<span>${label || 'زمان‌های رسیدن این ایستگاه'}</span>`);
  btn.setAttribute('aria-expanded', 'false');
  btn.type = 'button';
  const box = el('div', 'eta-box hidden');
  const show = on => {
    box.classList.toggle('hidden', !on);
    btn.setAttribute('aria-expanded', String(on));
    if (!on) return stopETARefresh(box);
    refreshETAInto(box, target);
    startETARefresh(box, target);
  };
  btn.addEventListener('click', () => show(box.classList.contains('hidden')));
  container.appendChild(btn);
  container.appendChild(box);
  if (opts.open) show(true);
  return { btn, box, show };
}

/* ================= استعلام زمان رسیدن اتوبوس =================
   یک پنل، سه کانال: آنلاین (زنده) · جدول آفلاین · کد دستوری *137*22# */
function initQueryPanel() {
  const panel = $('#query-panel');
  if (!panel) return;
  panel.innerHTML = `
    <h2>${ic('bus')}استعلام زمان رسیدن اتوبوس</h2>
    <div class="q-input-row">
      <input id="q-code" type="tel" inputmode="numeric" placeholder="کد ایستگاه (مثال ۱۴۶۹)" aria-label="کد ایستگاه اتوبوس" autocomplete="off">
      <button type="button" class="chip" id="q-map">${ic('map')}از نقشه</button>
    </div>
    <div id="q-result" aria-live="polite"></div>
    <div class="seg q-modes" id="q-mode" role="group" aria-label="کانال استعلام">
      <button type="button" data-v="online" aria-pressed="true">آنلاین (زنده)</button>
      <button type="button" data-v="offline" aria-pressed="false">جدول آفلاین</button>
      <button type="button" data-v="ussd" aria-pressed="false">کد دستوری</button>
    </div>
    <p class="q-hint small muted">کد ایستگاه همان عددی است که روی تابلوی ایستگاه نوشته شده است. حالت آنلاین به اینترنت نیاز دارد؛ جدول آفلاین برآوردی از سرفاصلهٔ خطوط است و زمان دقیق نیست.</p>`;
  const input = $('#q-code', panel), box = $('#q-result', panel);
  let mode = 'online';
  const syncMode = () => panel.querySelectorAll('#q-mode button').forEach(b =>
    b.setAttribute('aria-pressed', String(b.dataset.v === mode)));
  const run = async () => {
    const code = faToEnDigits(input.value).replace(/\D/g, '');
    syncMode();
    if (!code) { box.innerHTML = '<div class="eta-loading">کد ایستگاه را وارد کنید یا از نقشه انتخاب کنید.</div>'; return; }
    const stop = B.byCode.get(+code);
    if (!stop) { box.innerHTML = '<div class="eta-loading">این کد در داده‌های برنامه نیست — کد روی تابلوی ایستگاه را بررسی کنید.</div>'; return; }
    if (mode === 'ussd') {
      box.innerHTML = `<div class="q-src sms">${ic('hash')}کانال رسمی شهرداری تهران</div>
        <div class="eta-row"><span class="eta-dir">در تماس با <b>${BUS_QUERY_USSD}</b>، کد ایستگاه <b>${faDigits(code)}</b> را وارد کنید. پاسخ با پیامک برایتان می‌آید.</span></div>
        <a class="chip q-dial" href="${BUS_QUERY_USSD_LINK()}">${ic('phone')}شماره‌گیری ${BUS_QUERY_USSD}</a>`;
      return;
    }
    if (mode === 'offline') {
      const rows = offlineBusRows(+code, etaNowMin(), dayTypeOf(new Date(), DATA.metro.holidays));
      box.innerHTML = '';
      box.appendChild(el('div', 'q-src off', `${ic('table')}برآورد از جدول خطوط داخل برنامه`));
      if (rows.length) rows.forEach(r => box.appendChild(r));
      else box.appendChild(el('div', 'eta-loading', 'سرویس خطوط گذرنده از این ایستگاه در این ساعت تمام شده است.'));
      return;
    }
    box.innerHTML = '<div class="eta-loading">در حال دریافت…</div>';
    const res = await fetchLiveETA({ kind: 'bus', code: +code });
    if (faToEnDigits(input.value).replace(/\D/g, '') !== code || mode !== 'online') return res;
    box.innerHTML = '';
    if (!res.error) {
      box.appendChild(el('div', 'q-src on', `${ic('wifi')}${ETA_SOURCE}`));
      res.rows.slice(0, 8).forEach(r => box.appendChild(r));
    } else {
      box.appendChild(el('div', 'eta-loading', res.error === 'network'
        ? 'اتصال برقرار نشد — اینترنت در دسترس نیست. حالت «جدول آفلاین» یا «کد دستوری» را استفاده کنید.'
        : 'سرویس زنده برای این ایستگاه زمانی گزارش نکرد. حالت «جدول آفلاین» یا «کد دستوری» را امتحان کنید.'));
    }
    return res;
  };
  panel.addEventListener('click', e => {
    const b = e.target.closest('#q-mode button');
    if (b) { mode = b.dataset.v; run(); return; }
    if (e.target.closest('#q-map')) {
      closeQueryPanel();
      showView('map');
      setPickMode('query');
    }
  });
  panel.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.id === 'q-code') { e.preventDefault(); run(); } });
  panel._open = seed => {
    panel.classList.remove('hidden');
    if (seed != null) input.value = faDigits(String(seed));
    panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    input.focus();
    mode = 'online'; run();
  };
  panel._close = () => panel.classList.add('hidden');
}
function openQueryPanel(seedCode) {
  const p = $('#query-panel');
  if (!p || !p._open) return;
  p._open(seedCode);
}
function closeQueryPanel() {
  const p = $('#query-panel');
  if (p && p._close) p._close();
}
/* انتخاب از نقشه: نزدیک‌ترین ایستگاه اتوبوس در ۴۰۰ متری نقطهٔ لمس‌شده */
function mapPickToQuery(lat, lon) {
  const best = nearby(lat, lon, 400, 'bus')[0];
  if (!best) return toast('ایستگاه اتوبوسی در ۴۰۰ متری این نقطه نیست');
  showView('plan');
  openQueryPanel(best.s.code);
}

window.__TY = window.__TY || {};
window.__TY.eta = { fetchLiveETA, scheduledNextTrains, busTimetableRows, ETA_API };
