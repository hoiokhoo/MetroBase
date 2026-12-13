'use strict';
/* ================= متروبَس — main: تنظیمات، تب‌ها، جست‌وجو، مسیریابی و نتایج ================= */

const APP_VERSION = '5.0';

function loadJSON(key, fallback) {
  try {
    const v = JSON.parse(localStorage.getItem(key) || 'null');
    return v && typeof v === 'object' ? v : fallback;
  } catch (e) { return fallback; }
}
function store(key, val) { try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) { /* ignore */ } }

/* ---------- تنظیمات پیشرفته (مدل زمان) ---------- */
const SET = Object.assign({ radius: 800, walkMps: 1.2, transferPenalty: 4, busKmh: MS.BUS_KMH }, loadJSON('ty_settings', {}));
if (![400, 800, 1200].includes(SET.radius)) SET.radius = 800;
if (![1, 1.2, 1.5].includes(SET.walkMps)) SET.walkMps = 1.2;
if (![2, 4, 7].includes(SET.transferPenalty)) SET.transferPenalty = 4;
if (![16, 22, 28].includes(SET.busKmh)) SET.busKmh = MS.BUS_KMH || 22;
const saveSettings = () => store('ty_settings', SET);

/* ---------- ترجیحات مسیریابی (نوع مسیر و وسیله‌ها) ---------- */
const PREFS = Object.assign({ strategy: 'balanced', metro: true, bus: true, brt: true }, loadJSON('ty_prefs', {}));
if (!['fastest', 'balanced', 'shortest'].includes(PREFS.strategy)) PREFS.strategy = 'balanced';
for (const k of ['metro', 'bus', 'brt']) PREFS[k] = !!PREFS[k];
if (!PREFS.metro && !PREFS.bus && !PREFS.brt) { PREFS.metro = PREFS.bus = PREFS.brt = true; }
const savePrefs = () => store('ty_prefs', PREFS);
const prefsOn = () => setPrefs(PREFS);          // push to router module
prefsOn();

/* dep = بر اساس ساعت حرکت | arr = بر اساس ساعت رسیدن */
let TIME_MODE = localStorage.getItem('ty_timemode') === 'arr' ? 'arr' : 'dep';

/* ---------- ابزارهای کوچک DOM ---------- */
const $ = (s, root) => (root || document).querySelector(s);
const el = (tag, cls, html) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html != null) e.innerHTML = html;
  return e;
};
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
/* نام‌های دادهٔ خام گاهی فاصلهٔ اضافه دارند (مثل « بیمارستان … ») */
const tidy = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
let toastTimer = null;
function toast(msg, ms = 2800) {
  const t = $('#toast');
  if (!t) return;
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), ms);
}
/* آیکن‌های ثابت صفحه (<span data-ic="…">) یک بار در شروع پر می‌شوند */
function hydrateIcons(root) {
  (root || document).querySelectorAll('[data-ic]').forEach(s => { s.innerHTML = ic(s.dataset.ic); });
}
/* یک فریم به مرورگر فرصت نقاشی می‌دهد (بین گام‌های مسیریابی) */
const yieldUI = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));

/* ---------- وضعیت ---------- */
const state = {
  origin: null,   // {kind:'point',lat,lon,label} | {kind:'node',nodeKey,label}
  dest: null,
  pick: 'origin', // حالت انتخاب روی نقشه
  options: [], selected: -1,
  gps: null,      // آخرین موقعیت دریافتی {lat,lon}
};

/* ---------- تب‌ها ---------- */
const VIEWS = ['plan', 'map', 'lines', 'news', 'favorites', 'settings'];
let pushingHash = false;
function showView(name, opts) {
  opts = opts || {};
  if (!VIEWS.includes(name)) return;
  const wasActive = isViewActive(name);
  document.querySelectorAll('.tab').forEach(b => {
    const on = b.dataset.view === name;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
    b.tabIndex = on ? 0 : -1;
  });
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + name));
  if (name !== 'map') { closeMapPopup(); toggleLayerPanel(false); }
  else { mapResize(); if (wasActive) updateMapHint(); }
  if (name === 'favorites' && !wasActive && window.__TY.favRefreshIfAuto) window.__TY.favRefreshIfAuto();
  if (!opts.noPush && location.hash !== '#' + name) {
    pushingHash = true;
    try { history.pushState({ view: name }, '', '#' + name); } catch (e) { /* ignore */ }
    pushingHash = false;
  }
}
function initTabs() {
  const tabs = [...document.querySelectorAll('.tab')];
  tabs.forEach((b, i) => b.addEventListener('click', () => showView(b.dataset.view)));
  /* کلیدهای جهت: در چیدمان راست‌به‌چپ، «چپ» یعنی تب بعدی */
  $('#tabs').addEventListener('keydown', e => {
    const i = tabs.indexOf(document.activeElement);
    if (i < 0) return;
    let j = -1;
    if (e.key === 'ArrowLeft') j = (i + 1) % tabs.length;
    else if (e.key === 'ArrowRight') j = (i - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') j = 0;
    else if (e.key === 'End') j = tabs.length - 1;
    else return;
    e.preventDefault();
    tabs[j].focus();
    showView(tabs[j].dataset.view);
  });
  /* دکمهٔ بازگشت گوشی/مرورگر: تاریخچهٔ تب‌ها */
  const applyHash = () => {
    const h = (location.hash || '').replace('#', '');
    showView(VIEWS.includes(h) ? h : 'plan', { noPush: true });
  };
  window.addEventListener('popstate', applyHash);
  window.addEventListener('hashchange', () => { if (!pushingHash) applyHash(); });
  applyHash();
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    closeMapPopup();
    toggleLayerPanel(false);
  });
}

/* ---------- جست‌وجوی مکان ---------- */
let searchTarget = 'origin', searchReturnFocus = null;
function openSearch(target) {
  searchTarget = target;
  searchReturnFocus = document.activeElement;
  $('#search-modal').classList.remove('hidden');
  const inp = $('#search-input');
  inp.value = '';
  renderSearchResults('');
  inp.focus();
}
function closeSearch() {
  const m = $('#search-modal');
  if (m.classList.contains('hidden')) return;
  m.classList.add('hidden');
  if (searchReturnFocus && document.body.contains(searchReturnFocus)) searchReturnFocus.focus();
}
/* حلقهٔ تمرکز داخل یک کادر */
function trapFocus(modal, e) {
  if (e.key !== 'Tab') return;
  const f = [...modal.querySelectorAll('button, input, a[href], summary, [tabindex]:not([tabindex="-1"])')]
    .filter(x => !x.disabled && x.offsetParent !== null);
  if (!f.length) return;
  const first = f[0], last = f[f.length - 1];
  if (e.shiftKey && (document.activeElement === first || !modal.contains(document.activeElement))) {
    e.preventDefault(); last.focus();
  } else if (!e.shiftKey && (document.activeElement === last || !modal.contains(document.activeElement))) {
    e.preventDefault(); first.focus();
  }
}
function chooseItem(it, stop) {
  const name = tidy(it.name);
  if (it.t === 'metro') setOD(searchTarget, { kind: 'node', nodeKey: 'm' + it.id, label: name + ' (مترو)' });
  else if (it.t === 'bus') {
    const s = stop || busStopsOf(it)[0];
    if (!s) return;
    setOD(searchTarget, { kind: 'node', nodeKey: 'b' + s.code,
      label: tidy(s.name) + ' (اتوبوس، کد ' + faDigits(s.code) + ')' });
  } else setOD(searchTarget, { kind: 'point', lat: it.lat, lon: it.lon, label: name });
  closeSearch();
}
const SEARCH_GROUPS = { metro: ['metro', 'ایستگاه‌های مترو'], bus: ['bus', 'ایستگاه‌های اتوبوس'], poi: ['pin', 'مکان‌های مهم'] };
function renderSearchResults(q) {
  const box = $('#search-results');
  box.innerHTML = '';
  const items = searchPlaces(q, 40);
  if (!items.length) {
    box.appendChild(el('div', 'sr-empty', 'چیزی با این نام پیدا نشد — املای دیگری را امتحان کنید (نام انگلیسی ایستگاه هم پذیرفته می‌شود).'));
    return;
  }
  let last = null;
  for (const it of items) {
    if (it.t !== last) {
      const g = SEARCH_GROUPS[it.t];
      box.appendChild(el('div', 'sr-group', `${ic(g[0])}<span>${g[1]}</span>`));
      last = it.t;
    }
    const many = it.t === 'bus' && it.stops.length > 1;
    const row = el('button', 'sr-item k-' + it.t,
      `<span class="icbox">${ic(SEARCH_GROUPS[it.t][0])}</span>
       <span class="tx"><b>${escapeHtml(tidy(it.name))}</b><span>${escapeHtml(tidy(it.sub || ''))}</span></span>` +
      (many ? `<span class="caret">${ic('chevronDown')}</span>` : ''));
    row.type = 'button';
    if (many) row.setAttribute('aria-expanded', 'false');
    row.addEventListener('click', () => {
      if (!many) return chooseItem(it);
      /* چند ایستگاه هم‌نام: فهرست ایستگاه‌ها با کد و خطوط باز می‌شود */
      const open = row.getAttribute('aria-expanded') === 'true';
      row.setAttribute('aria-expanded', String(!open));
      row.classList.toggle('open', !open);
      let sub = row.nextElementSibling;
      if (!open) {
        if (!sub || !sub.classList.contains('sr-sub')) {
          sub = el('div', 'sr-sub');
          sub.setAttribute('role', 'group');
          sub.setAttribute('aria-label', 'ایستگاه‌های هم‌نام');
          for (const s of busStopsOf(it)) {
            const b = el('button', 'sr-item k-bus',
              `<span class="tx"><b>${escapeHtml(tidy(s.name))}</b><span>کد ${faDigits(s.code)} · خطوط ${escapeHtml(routeListText(stopRouteCodes(s.code)))}</span></span>`);
            b.type = 'button';
            b.addEventListener('click', () => chooseItem(it, s));
            sub.appendChild(b);
          }
          row.after(sub);
        }
        sub.classList.remove('hidden');
      } else if (sub) sub.classList.add('hidden');
    });
    box.appendChild(row);
  }
}
function initSearch() {
  $('#field-origin').addEventListener('click', () => openSearch('origin'));
  $('#field-dest').addEventListener('click', () => openSearch('dest'));
  $('#search-close').addEventListener('click', closeSearch);
  const modal = $('#search-modal');
  modal.addEventListener('click', e => { if (e.target === modal) closeSearch(); });
  modal.addEventListener('keydown', e => {
    if (e.key === 'Escape') { e.preventDefault(); closeSearch(); return; }
    trapFocus(modal, e);
    /* پیمایش با کلیدهای بالا/پایین روی نتیجه‌ها */
    const rows = [...modal.querySelectorAll('.sr-item')].filter(x => x.offsetParent !== null);
    const i = rows.indexOf(document.activeElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const j = e.key === 'ArrowDown' ? Math.min(rows.length - 1, i + 1) : Math.max(0, i - 1);
      if (rows[j]) rows[j].focus();
    }
  });
  $('#search-input').addEventListener('input', e => renderSearchResults(e.target.value));
  $('#search-map').addEventListener('click', () => {
    closeSearch();
    showView('map');
    setPickMode(searchTarget);
  });
}

/* ---------- مبدأ و مقصد ---------- */
function setOD(which, val) {
  state[which] = val || null;
  updateODFields();
  placeMarker(which);
  updateMapHint();
  if (which === 'dest') $('#btn-clear-dest').classList.toggle('hidden', !val);
  /* با تغییر مبدأ/مقصد، نتیجهٔ قبلی دیگر معتبر نیست */
  if ($('#results').childElementCount && !setOD.keepResults) clearResults();
}
function updateODFields() {
  const o = $('#origin-label'), d = $('#dest-label');
  o.textContent = state.origin ? state.origin.label : 'انتخاب مبدأ…';
  d.textContent = state.dest ? state.dest.label : 'انتخاب مقصد…';
  o.classList.toggle('empty', !state.origin);
  d.classList.toggle('empty', !state.dest);
  o.parentElement.setAttribute('aria-label', 'مبدأ: ' + o.textContent);
  d.parentElement.setAttribute('aria-label', 'مقصد: ' + d.textContent);
}
function clearResults() {
  $('#results').innerHTML = '';
  if (typeof stopSimulation === 'function') stopSimulation();
  const layer = byId('routeLayer');
  if (layer) layer.innerHTML = '';
}
function samePlace(a, b) {
  if (!a || !b) return false;
  if (a.kind === 'node' && b.kind === 'node') return a.nodeKey === b.nodeKey;
  if (a.kind === 'point' && b.kind === 'point') return hav(a.lat, a.lon, b.lat, b.lon) < 30;
  const ca = nodeCoord(a), cb = nodeCoord(b);
  return !!ca && !!cb && hav(ca[1], ca[0], cb[1], cb[0]) < 30;
}

/* ---------- موقعیت من (GPS) ---------- */
let gpsBusy = false;
function useGPS(which, opts) {
  opts = opts || {};
  if (!navigator.geolocation) return toast('مرورگر شما از موقعیت‌یابی پشتیبانی نمی‌کند');
  if (gpsBusy) return;
  gpsBusy = true;
  navigator.geolocation.getCurrentPosition(pos => {
    gpsBusy = false;
    const lat = pos.coords.latitude, lon = pos.coords.longitude;
    if (lat < 34.4 || lat > 36.6 || lon < 50.3 || lon > 53.0) {
      toast('موقعیت گزارش‌شده خارج از تهران است. اگر اشتباه است، مبدأ را دستی انتخاب کنید.', 4500);
      return;
    }
    state.gps = { lat, lon };
    const near = nearLabel(lat, lon);
    setOD(which, { kind: 'point', lat, lon, gps: true,
      label: 'موقعیت من' + (near.indexOf('نزدیک') === 0 ? ' (' + near + ')' : '') });
    placeUserDot();
    if (opts.pan) {
      if (!isViewActive('map')) showView('map');
      mapResize();
      setView(lon, -lat, 0.1);
    }
    if (typeof opts.after === 'function') opts.after();
  }, err => {
    gpsBusy = false;
    toast(err.code === 1 ? 'دسترسی به موقعیت مجاز نشد — در تنظیمات مرورگر، مجوز موقعیت را روشن کنید.'
      : err.code === 2 ? 'موقعیت در دسترس نیست (موقعیت‌یابی گوشی خاموش است یا سیگنال کافی نیست).'
      : err.code === 3 ? 'دریافت موقعیت بیش از حد طول کشید — دوباره بزنید.'
      : 'دریافت موقعیت ممکن نشد — مبدأ را دستی انتخاب کنید.', 4200);
  }, { enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 });
}

/* ---------- تاریخ و ساعت ---------- */
function initDateTime() {
  const now = new Date();
  /* تاریخ محلی، نه toISOString(): بعد از نیمه‌شبِ تهران رشتهٔ UTC هنوز «دیروز» است */
  $('#inp-date').value = now.getFullYear() + '-' + pad2(now.getMonth() + 1) + '-' + pad2(now.getDate());
  $('#inp-time').value = pad2(now.getHours()) + ':' + pad2(now.getMinutes());
  updateDayBadge();
}
function chosenStart() {
  const [h, m] = ($('#inp-time').value || '').split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}
function chosenDate() {
  const d = new Date(($('#inp-date').value || '') + 'T12:00:00');
  return isNaN(d.getTime()) ? new Date() : d;
}
function chosenDay() { return dayTypeOf(chosenDate(), DATA.metro.holidays); }
function jalaliText(dt) {
  const [jy, jm, jd] = toJalali(dt);
  return faDigits(jy) + '/' + faDigits(pad2(jm)) + '/' + faDigits(pad2(jd));
}
function updateDayBadge() {
  const badge = $('#daytype-badge');
  badge.textContent = jalaliText(chosenDate()) + ' — ' + DAY_LABEL[chosenDay()];
}
function syncTimeMode() {
  document.querySelectorAll('#set-timemode button').forEach(b =>
    b.setAttribute('aria-pressed', String(b.dataset.v === TIME_MODE)));
  $('#time-label').textContent = TIME_MODE === 'arr' ? 'ساعت رسیدن (مطلوب)' : 'زمان حرکت';
}
function setTimeMode(mode) {
  if (mode !== 'arr' && mode !== 'dep') return;
  TIME_MODE = mode;
  try { localStorage.setItem('ty_timemode', TIME_MODE); } catch (err) { /* ignore */ }
  syncTimeMode();
}
function initDateTimeUI() {
  ['#inp-date', '#inp-time'].forEach(s => $(s).addEventListener('change', updateDayBadge));
  $('#btn-now').addEventListener('click', () => { initDateTime(); toast('زمان روی «الان» تنظیم شد', 1400); });
  $('#set-timemode').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b || b.dataset.v === TIME_MODE) return;
    setTimeMode(b.dataset.v);
  });
}

/* ---------- مسیریابی ---------- */
let planSeq = 0;
function planCommon() { return { transferPenalty: SET.transferPenalty, busKmh: SET.busKmh }; }
async function planTrip() {
  if (!state.origin) { toast('ابتدا مبدأ را انتخاب کنید'); $('#field-origin').focus(); return false; }
  if (!state.dest) { toast('ابتدا مقصد را انتخاب کنید'); $('#field-dest').focus(); return false; }
  if (samePlace(state.origin, state.dest)) { toast('مبدأ و مقصد یکسان‌اند — مقصد دیگری انتخاب کنید'); return false; }
  const seq = ++planSeq;
  const day = chosenDay(), start = chosenStart(), mode = TIME_MODE;
  const btn = $('#btn-plan');
  btn.disabled = true;
  btn.setAttribute('aria-busy', 'true');
  const idle = btn.innerHTML;
  btn.innerHTML = `${ic('clock')}در حال محاسبه…`;
  const res = $('#results');
  res.innerHTML = `<div class="computing">${ic('refresh')}در حال محاسبهٔ مسیرها…</div>`;
  res.querySelector('.ic').classList.add('spin');
  $('#plan-status').textContent = 'در حال محاسبهٔ مسیر…';
  await yieldUI();
  const t0 = performance.now();
  let options = [], note = null, arrive = null, firstService = null;
  const stale = () => seq !== planSeq;
  try {
    if (mode === 'arr') {
      arrive = await planArriveAsync(state.origin, state.dest, start, day, planCommon(), stale);
      options = arrive.options;
      if (!options.length) note = 'no_service';
    } else {
      /* قبل از آغاز سرویس: انتظارِ چندساعته در ایستگاه «مسیر» نیست؛ مسیرها برای
         نخستین سرویس محاسبه می‌شوند و همین موضوع به کاربر اعلام می‌شود. */
      let eff = start;
      const oPt = nodeCoord(state.origin);
      const win = oPt ? serviceWindowNear({ lat: oPt[1], lon: oPt[0] }, day) : null;
      if (win && start < win.first - 0.5) { eff = win.first; firstService = win.first; }
      const r = optionRunner(state.origin, state.dest, Object.assign({ startMin: eff, day }, planCommon()));
      while (r.step()) { await yieldUI(); if (stale()) return false; }
      const out = r.finish();
      options = out.options;
      if (out.noService) note = 'no_service';
      /* پیاده‌روی به سرویس وابسته نیست: زمانش با ساعت درخواستی کاربر می‌ماند */
      if (firstService != null) {
        const d = start - eff;
        for (const o of options) if (o.tag === 'walk') {
          o.startMin += d; o.endMin += d;
          for (const L of o.legs) { if (L.startMin != null) L.startMin += d; if (L.endMin != null) L.endMin += d; }
        }
      }
    }
  } catch (err) {
    console.error(err);
    options = []; note = 'error';
  }
  if (stale()) return false;
  const ms = Math.round(performance.now() - t0);
  state.options = options;
  state.selected = options.length ? 0 : -1;
  btn.disabled = false;
  btn.removeAttribute('aria-busy');
  btn.innerHTML = idle;
  renderResults(ms, note, arrive, { day, start: firstService != null ? firstService : start, mode,
    requested: firstService != null ? start : null });
  return true;
}

/* «ساعت رسیدن»: دیرترین زمان حرکتی که تا ساعت خواسته‌شده به مقصد می‌رسد.
   ۱) یک سفر شدنی پیدا می‌شود (تک‌گذارِ سریع‌ترین از چند ساعت قبل از مقصد).
   ۲) برنامه‌ریز کامل از نزدیک‌ترین زمان حرکتِ همان وسیله‌ها اجرا می‌شود.
   ۳) هر گزینه تا دیرترین حرکت ممکن (گرفتن همان وسیله‌ها) جلو می‌رود. */
function shiftOption(o, delta) {
  if (!(delta > 0)) return o;
  for (const L of o.legs) {
    if (L.type === 'walk') {
      if (L.endMin != null) L.endMin += delta;
      if (L.startMin != null) L.startMin += delta;
      continue;
    }
    /* حرکت خودِ وسیله ثابت است؛ فقط رسیدن مسافر به ایستگاه عقب می‌افتد و انتظار کم می‌شود */
    if (L.startMin != null) L.startMin += delta;
    L.wait = Math.max(0, (L.wait || 0) - delta);
    L.min = Math.max(0.5, L.min - delta);
    break;            // مراحل بعدی به وقتِ همین وسیله گره خورده‌اند و تغییر نمی‌کنند
  }
  o.startMin += delta;
  o.totalMin = Math.max(0, Math.round(o.endMin - o.startMin));
  return o;
}
async function planArriveAsync(origin, dest, target, day, common, stale) {
  const single = dep => planRoute(origin, dest, Object.assign({}, common, { startMin: dep, day, mode: 'fastest' }));
  let anchor = null;
  for (const off of [90, 150, 240, 330, 45]) {
    const dep = target - off;
    if (dep < 0) continue;
    const o = single(dep);
    if (o && o.endMin <= target) { anchor = { dep, o }; break; }
    if (stale()) return { options: [] };
  }
  if (!anchor) return { options: [] };
  const latest = Math.min(latestDepartureOf(anchor.o), target - anchor.o.totalMin);
  const s = Math.max(anchor.dep, Math.floor(latest) - 1);
  let options = [];
  if (s > anchor.dep) {
    await yieldUI();
    const r = optionRunner(origin, dest, Object.assign({}, common, { startMin: s, day }));
    while (r.step()) { await yieldUI(); if (stale()) return { options: [] }; }
    options = r.finish().options.filter(o => o.endMin <= target);
  }
  if (!options.length) {
    options = [Object.assign({}, anchor.o, { legs: anchor.o.legs.map(L => Object.assign({}, L)) })];
  }
  for (const o of options) {
    if (o.tag === 'walk') { shiftOption(o, target - o.walkMin - o.startMin); continue; }
    shiftOption(o, Math.min(latestDepartureOf(o), target - o.totalMin) - o.startMin);
  }
  options.sort((a, b) => a.totalMin - b.totalMin);
  labelOptions(options, 'fastest');
  const keep = options.slice(0, 5);
  return { options: keep, departMin: keep.length ? Math.max(...keep.map(o => o.startMin)) : null };
}

/* ---------- کرایهٔ حمل‌ونقل عمومی ----------
   مترو به ازای هر «ورود» به محدودهٔ بلیت حساب می‌شود، نه هر مرحله: تعویض خط در ایستگاه تبادل یا
   پیاده‌روی کوتاه درون محدوده بلیت همان بلیت را ادامه می‌دهد. ورود جدید بعد از اتوبوس یا
   پیاده‌روی بیش از ۴۰۰ متر. مسافت از فاصلهٔ هوایی ایستگاه‌های طی‌شده به‌دست می‌آید. */
function busLegKm(L) {
  let d = 0, prev = null;
  for (const c of (L.codes || [])) {
    const s = B.byCode.get(c);
    if (!s) continue;
    if (prev && hav(prev[1], prev[0], s.lat, s.lon) < 5000) d += hav(prev[1], prev[0], s.lat, s.lon);
    prev = [s.lat, s.lon];
  }
  return d > 0 ? d / 1000 : Math.max(1, (L.codes || []).length - 1) * 0.45;
}
let FAR_IDS = null, AIRPORT_ID = null;
function initFareIds() {
  if (FAR_IDS) return;
  const byName = n => { const s = M.list.find(x => norm(x.name) === norm(n)); return s ? s.id : null; };
  FAR_IDS = new Set([byName('شهر پرند'), byName('شهید سپهبد قاسم سلیمانی')].filter(x => x != null));
  AIRPORT_ID = byName('فرودگاه امام خمینی (ره)');
}
function transitFareOf(o) {
  initFareIds();
  /* طرح رایگان: کل کرایهٔ حمل‌ونقل عمومی صفر می‌شود */
  const freeNow = typeof TARIFF_REMOTE !== 'undefined' && TARIFF_REMOTE.free;
  if (freeNow && o.legs.some(l => l.type === 'metro' || l.type === 'bus')) {
    const t = TARIFF_REMOTE.active || {};
    return { total: 0, approx: false, free: true, parts: [{
      label: 'مترو و اتوبوس تهران — طبق مصوبهٔ شورای شهر', toman: 0, approx: false,
      src: t.source || 'اعلام راه‌دور (GitHub)' } ] };
  }
  const parts = [];
  let entry = null;       // ورود جاری به مترو: {km, l5, far, airport}
  const flush = () => {
    if (!entry) return;
    let toman, label;
    if (entry.far) { toman = FARES.metroFar.card; label = 'مترو — مسیر پرند / هشتگرد'; }
    else if (entry.l5) { toman = FARES.metro5.card; label = 'مترو — خط ۵'; }
    else { toman = metroCardFare(entry.km); label = 'مترو — ' + faDigits(entry.km.toFixed(1)) + ' کیلومتر'; }
    if (entry.airport) { toman += FARES.airportExtra; label += ' + مابه‌التفاوت فرودگاه'; }
    parts.push({ label, toman, approx: false, src: FARES_META.metro.label });
    entry = null;
  };
  for (const L of o.legs) {
    if (L.type === 'metro') {
      if (!entry) entry = { km: 0, l5: false, far: false, airport: false };
      if (L.line === 'l5') entry.l5 = true;
      const ids = L.ids || [];
      for (let i = 0; i < ids.length; i++) {
        if (FAR_IDS.has(ids[i])) entry.far = true;
        if (ids[i] === AIRPORT_ID) entry.airport = true;
        if (i) {
          const a = M.byId.get(ids[i - 1]), b = M.byId.get(ids[i]);
          if (a && b) entry.km += hav(a.lat, a.lon, b.lat, b.lon) / 1000;
        }
      }
    } else if (L.type === 'bus') {
      flush();
      const brt = isBRT(L.routeIdx), km = busLegKm(L);
      parts.push({ label: (brt ? 'اتوبوس تندرو' : 'اتوبوس') + ' — ' + faDigits(km.toFixed(1)) + ' کیلومتر',
        toman: busCardFare(km, brt), approx: true, src: (brt ? FARES_META.brt : FARES_META.bus).label });
    } else if ((L.meters || 0) > 400) flush();      // خروج از محدودهٔ بلیت
  }
  flush();
  const total = parts.reduce((a, p) => a + p.toman, 0);
  return parts.length ? { total, approx: parts.some(p => p.approx), parts } : null;
}
/* faMoney و ridePriceRow در livefare.js تعریف شده‌اند */

/* ---------- تاکسی اینترنتی (برآورد تقریبی) ---------- */
function roadEstimate(a, b) {
  const d = hav(a[1], a[0], b[1], b[0]);
  const roadKm = d * 1.35 / 1000;
  return { d, roadKm, min: Math.max(3, Math.round(roadKm / 25 * 60 + 3)), est: rideHailEstimate(roadKm, Math.round(roadKm / 25 * 60 + 3)) };
}
function taxiCard(o) {
  const c1 = nodeCoord(state.origin), c2 = nodeCoord(state.dest);
  if (!c1 || !c2) return null;
  const r = roadEstimate(c1, c2);
  if (r.d < 800) return null;
  const fare = o.tag !== 'walk' ? transitFareOf(o) : null;
  const card = el('div', 'taxi-card');
  card.innerHTML = `<div class="taxi-head">${ic('car')}<span class="t">تاکسی اینترنتی برای تمام مسیر</span></div>
    <div class="taxi-meta">مسافت جاده‌ای حدود ${faDigits(r.roadKm.toFixed(1))} کیلومتر · حدود ${faDigits(r.min)} دقیقه بدون ترافیک سنگین</div>
    <div class="fm-compare"><div class="fm-row">${ic(o.tag === 'walk' ? 'walk' : 'route')}<span>حمل‌ونقل عمومی: حدود <b>${faDigits(o.totalMin)} دقیقه</b>${fare ? ' · کرایه <b>' + faMoney(fare.total) + ' تومان</b>' : ''}</span></div></div>`;
  ridePriceRow(card, c1[1], c1[0], c2[1], c2[0], r.est);
  return card;
}
/* کارت «تا ایستگاه / از ایستگاه»: وقتی پیاده‌روی اول یا آخر مسیر طولانی است */
function mileCard(o, which) {
  const vehIdx = o.legs.map(L => L.type !== 'walk').lastIndexOf(true);
  const firstIdx = o.legs.findIndex(L => L.type !== 'walk');
  const idx = which === 'first' ? firstIdx : vehIdx;
  if (idx < 0) return null;
  const veh = o.legs[idx];
  const walk = which === 'first' ? (idx > 0 ? o.legs[idx - 1] : null) : (idx + 1 < o.legs.length ? o.legs[idx + 1] : null);
  if (!walk || walk.type !== 'walk' || (walk.meters || 0) < 500) return null;
  const stops = veh.type === 'bus' ? veh.codes : veh.ids;
  const code = which === 'first' ? stops[0] : stops[stops.length - 1];
  const st = veh.type === 'bus' ? B.byCode.get(code) : M.byId.get(code);
  const user = nodeCoord(which === 'first' ? state.origin : state.dest);
  if (!st || !user) return null;
  const r = roadEstimate(user, [st.lon, st.lat]);
  const a = which === 'first' ? user : [st.lon, st.lat];
  const b = which === 'first' ? [st.lon, st.lat] : user;
  const card = el('div', 'taxi-card');
  card.innerHTML = `<div class="taxi-head">${ic('car')}<span class="t">${which === 'first' ? 'تاکسی تا اولین ایستگاه مسیر' : 'تاکسی از آخرین ایستگاه تا مقصد'}</span></div>
    <div class="taxi-meta">${veh.type === 'bus' ? 'ایستگاه اتوبوس' : 'ایستگاه مترو'}: <b>${escapeHtml(tidy(st.name))}</b></div>
    <div class="fm-compare">
      <div class="fm-row">${ic('walk')}<span>پیاده‌روی: <b>${faDigits(Math.round(walk.meters))} متر</b> · ${faDigits(Math.round(walk.min))} دقیقه</span></div>
      <div class="fm-row">${ic('car')}<span>تاکسی اینترنتی: حدود <b>${faDigits(r.min)} دقیقه</b></span></div>
    </div>`;
  ridePriceRow(card, a[1], a[0], b[1], b[0], r.est);
  return card;
}
/* ساعت پیک ترافیک تهران در روزهای کاری: ۷ تا ۹ و ۱۶ تا ۱۹ */
function peakRisk(day, startMin, totalMin) {
  if (day === 'fri') return false;
  const b = startMin + totalMin;
  return (startMin < 9 * 60 && 7 * 60 < b) || (startMin < 19 * 60 && 16 * 60 < b);
}

/* ---------- بدون مسیر: دلیل و کار بعدی ---------- */
function actionButton(label, fn, iconName) {
  const b = el('button', 'chip', `${ic(iconName || 'navigate')}${label}`);
  b.type = 'button';
  b.addEventListener('click', fn);
  return b;
}
function renderNoRoute(note, ctx) {
  const box = $('#results');
  box.innerHTML = '';
  const card = el('div', 'res-empty');
  const oPt = nodeCoord(state.origin), dPt = nodeCoord(state.dest);
  const win = oPt ? serviceWindowNear({ lat: oPt[1], lon: oPt[0] }, ctx.day) : null;
  let title, body = '', act = null;
  if (note === 'no_service' && ctx.mode === 'arr') {
    title = 'با حمل‌ونقل عمومی نمی‌توان تا این ساعت به مقصد رسید.';
    body = 'ساعت رسیدن دیرتری را امتحان کنید، یا همین مسیر را با «ساعت حرکت» ببینید.';
  } else if (!PREFS.metro && !PREFS.bus && !PREFS.brt) {
    title = 'همهٔ وسیله‌های نقلیه خاموش هستند.';
    body = 'در بخش «تنظیمات» دست‌کم یکی از وسیله‌ها را روشن کنید.';
    act = ['باز کردن تنظیمات', () => showView('settings'), 'sliders'];
  } else if (note === 'error') {
    title = 'در محاسبهٔ مسیر خطایی رخ داد.';
    body = 'دوباره تلاش کنید؛ اگر ادامه داشت، برنامه را ببندید و از نو باز کنید.';
    act = ['تلاش دوباره', () => planTrip(), 'refresh'];
  } else if (!win) {
    title = 'در شعاع ' + faDigits(SET.radius) + ' متری مبدأ هیچ ایستگاهی نیست.';
    body = 'شعاع دسترسی را بیشتر کنید یا مبدأ را به ایستگاه نزدیک‌تری منتقل کنید.';
    if (SET.radius < 1200) act = ['افزودن شعاع به ۱۲۰۰ متر', () => { SET.radius = 1200; saveSettings(); syncSettingsUI(); planTrip(); }, 'search'];
  } else if (ctx.start < win.first) {
    title = 'سرویس حمل‌ونقل اطراف مبدأ هنوز آغاز نشده است.';
    body = 'بر اساس جدول زمان‌بندی، نخستین حرکت از ایستگاه‌های اطراف مبدأ حدود ساعت <b>' + fmtHM(win.first) + '</b> است.';
    act = ['مسیریابی از ساعت ' + fmtHM(win.first), () => { $('#inp-time').value = pad2(Math.floor(win.first / 60)) + ':' + pad2(win.first % 60); planTrip(); }, 'clock'];
  } else if (ctx.start > win.last) {
    title = 'سرویس خطوط اطراف مبدأ برای امروز تمام شده است.';
    body = 'آخرین حرکت از ایستگاه‌های اطراف مبدأ حدود ساعت <b>' + fmtHM(win.last) + '</b> است.';
    act = ['مسیریابی برای فردا صبح', () => {
      const d = chosenDate(); d.setDate(d.getDate() + 1);
      $('#inp-date').value = d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
      $('#inp-time').value = '07:00';
      updateDayBadge();
      planTrip();
    }, 'calendar'];
  } else {
    title = 'مسیری با وسیلهٔ عمومی پیدا نشد.';
    body = 'ممکن است سرویس در این ساعت فعال نباشد یا مقصد خارج از پوشش شبکه باشد. ساعت دیگری را امتحان کنید' +
      (SET.radius < 1200 ? ' یا شعاع دسترسی را بیشتر کنید.' : '.');
    if (SET.radius < 1200) act = ['افزودن شعاع به ۱۲۰۰ متر', () => { SET.radius = 1200; saveSettings(); syncSettingsUI(); planTrip(); }, 'search'];
  }
  card.innerHTML = `<b>${title}</b><br>${body}`;
  if (act) {
    const row = el('div', 'res-actions');
    row.appendChild(actionButton(act[0], act[1], act[2]));
    card.appendChild(row);
  }
  box.appendChild(card);
  const alt = noRouteAltCard();
  if (alt) box.appendChild(alt);
}
function noRouteAltCard() {
  const c1 = nodeCoord(state.origin), c2 = nodeCoord(state.dest);
  if (!c1 || !c2) return null;
  const r = roadEstimate(c1, c2);
  if (r.d < 300) return null;
  const card = el('div', 'taxi-card');
  card.innerHTML = `<div class="taxi-head">${ic('car')}<span class="t">جایگزین: تاکسی اینترنتی</span></div>
    <div class="taxi-meta">مسافت جاده‌ای حدود ${faDigits(r.roadKm.toFixed(1))} کیلومتر · حدود ${faDigits(r.min)} دقیقه</div>`;
  ridePriceRow(card, c1[1], c1[0], c2[1], c2[0], r.est);
  return card;
}

/* ---------- نمایش نتیجه ---------- */
function legTimes(L) {
  const end = L.endMin;
  const start = L.startMin != null ? L.startMin : end - (L.min || 0);
  return { start, end };
}
function stationButton(label, num, fn) {
  const li = el('li');
  const b = el('button', null, `<span class="num">${num}</span><span>${escapeHtml(label)}</span>`);
  b.type = 'button';
  b.setAttribute('aria-label', 'جزئیات ایستگاه ' + label);
  b.addEventListener('click', fn);
  li.appendChild(b);
  return li;
}
function renderTimeline(o, ctx) {
  const wrap = el('div', 'opt-detail');
  /* کارت خلاصه */
  const card = el('div', 'opt-card selected');
  const seg = el('div', 'opt-seg');
  seg.setAttribute('aria-hidden', 'true');
  const tot = o.segs.reduce((a, s) => a + s.min, 0) || 1;
  for (const s of o.segs) {
    const i = el('i');
    i.style.flex = s.min;
    i.style.background = s.color;
    seg.appendChild(i);
  }
  const fare = o.tag === 'walk' ? null : transitFareOf(o);
  card.appendChild(el('div', 'opt-head',
    `<div class="opt-total">${faDigits(o.totalMin)} <small>دقیقه</small></div>
     <div class="opt-when"><div>حرکت: <b>${fmtHM(o.startMin)}</b></div><div>رسیدن: <b>${fmtHM(o.endMin)}</b></div>
       <div class="sub">${faDigits(o.transfers)} تعویض · ${faDigits(Math.round(o.walkMeters))} متر پیاده‌روی</div></div>`));
  card.appendChild(seg);
  card.appendChild(el('div', 'opt-badges',
    `<span class="badge">${escapeHtml(o.label)}</span>` +
    (o.recommended && o.tag !== 'walk' ? '<span class="badge b-brt">پیشنهاد متروبَس</span>' : '') +
    `<span class="badge">${ic('calendar')}${escapeHtml(DAY_LABEL[ctx.day])}</span>`));
  if (fare) {
    const line = el('div', 'fare-line');
    line.innerHTML = `${ic('ticket')}<span>کرایه با کارت: <b>${faMoney(fare.total)} تومان</b></span>` +
      (fare.approx ? '<span class="badge b-walk">تقریبی</span>' : '');
    if (fare.parts.length > 1 || fare.approx) {
      const det = el('details', 'fare-detail');
      det.innerHTML = `<summary>جزئیات کرایه</summary><ul>${fare.parts.map(p =>
        `<li><span>${escapeHtml(p.label)}</span><b>${faMoney(p.toman)} تومان</b>${p.approx ? ' <span class="badge b-walk">تقریبی</span>' : ''}</li>`).join('')}</ul>
        <p>${fare.parts.map(p => escapeHtml(p.src)).filter((v, i, a) => a.indexOf(v) === i).join(' · ')}</p>`;
      line.appendChild(det);
    }
    card.appendChild(line);
  }
  if (peakRisk(ctx.day, o.startMin, o.totalMin)) {
    card.appendChild(el('div', 'peak-warn', `${ic('warning')}<span>بخشی از این سفر در ساعات اوج ترافیک (۷ تا ۹ و ۱۶ تا ۱۹) است؛ اتوبوس‌ها ممکن است دیرتر برسند. چند دقیقه زودتر به ایستگاه بروید.</span>`));
  }
  wrap.appendChild(card);

  /* مراحل مسیر */
  const tl = el('div', 'timeline');
  for (const L of o.legs) {
    const g = el('div', 'leg' + (L.type === 'walk' ? ' leg-walk' : ''));
    const rail = el('div', 'leg-rail');
    const color = L.type === 'metro' ? (L.color || '#37c9f0') : L.type === 'bus' ? '#f2b837' : 'var(--muted2)';
    const node = el('div', 'leg-node');
    node.style.borderColor = color;
    rail.appendChild(node);
    const line = el('div', 'leg-line');
    if (L.type !== 'walk') line.style.background = color;
    rail.appendChild(line);
    const body = el('div', 'leg-body');
    const t = legTimes(L);
    const nameOf = w => tidy((w && w.name) || '');
    let title = '', times = '';
    const nm = s => escapeHtml(tidy(s || ''));
    if (L.type === 'walk') {
      title = `<span class="leg-mode">${ic('walk')}</span><span class="t">پیاده‌روی</span>
        <span class="badge b-walk">${faDigits(Math.round(L.meters || 0))} متر · ${faDigits(Math.round(L.min))} دقیقه</span>`;
      times = `از <b>${escapeHtml(nameOf(L.from))}</b> به <b>${escapeHtml(nameOf(L.to))}</b> · ${fmtHM(t.start)} تا ${fmtHM(t.end)}`;
    } else {
      const board = L.stops && L.stops[0], alight = L.stops && L.stops[L.stops.length - 1];
      const nStops = Math.max(0, (L.stops ? L.stops.length : 0) - 1);
      const leave = L.depT != null ? `حرکت <b>${fmtHM(L.depT)}</b>` : '';
      if (L.type === 'metro') {
        const num = lineNumber(L.line);
        title = `<span class="linebadge" style="background:${color}">${faDigits(num)}</span><span class="t">مترو</span>` +
          (L.towards ? `<span class="toward">به سمت ${nm(L.towards)}</span>` : '');
      } else {
        title = `<span class="linebadge" style="background:#8a5a13">${ic('bus')}${escapeHtml(faDigits(L.code || ''))}</span>` +
          `<span class="t">اتوبوس</span>${isBRT(L.routeIdx) ? '<span class="badge b-brt">تندرو</span>' : ''}` +
          (L.dest ? `<span class="toward">به سمت ${nm(L.dest)}</span>` : '');
      }
      times = `سوار شدن: <b>${nm(board)}</b>${leave ? ' · ' + leave : ''}<br>` +
        `پیاده شدن: <b>${nm(alight)}</b> · رسیدن <b>${fmtHM(t.end)}</b> · ${faDigits(nStops)} ایستگاه`;
      if (L.type === 'bus') {
        const tt = (BTT.get(L.routeIdx) || {})[ctx.day] || BTT_DEFAULT;
        const offs = (B.ROFF.get(L.routeIdx) || new Map()).get(L.codes && L.codes[0]) || 0;
        times += `<div class="svc-info">${ic('info')}<span>سرویس از این ایستگاه حدود ${fmtHM(tt.first + offs)} تا ${fmtHM(tt.last - offs)} · حدود هر ${faDigits(tt.gap)} دقیقه</span></div>`;
      }
    }
    body.appendChild(el('div', 'leg-title', title));
    body.appendChild(el('div', 'leg-time', times));
    /* فهرست ایستگاه‌های میانی: هر ایستگاه با ضربه، مشخصاتش را باز می‌کند */
    const mid = L.type === 'metro' ? (L.stations || []).slice(1, -1) : [];
    if (L.type === 'bus' && L.codes) {
      const det = el('details', 'leg-stations');
      det.innerHTML = `<summary>${faDigits(L.codes.length)} ایستگاه این مسیر</summary>`;
      const ol = el('ol');
      L.codes.forEach((c, i) => {
        const s = B.byCode.get(c);
        if (s) ol.appendChild(stationButton(s.name, faDigits(i + 1), () => showBusStationPopup(s)));
      });
      det.appendChild(ol);
      body.appendChild(det);
    } else if (L.type === 'metro' && mid.length) {
      const all = L.stations || [];
      if (all.length > 2) {
        const det = el('details', 'leg-stations');
        det.innerHTML = `<summary>${faDigits(all.length)} ایستگاه این مسیر</summary>`;
        const ol = el('ol');
        all.forEach((s, i) => {
          if (s) ol.appendChild(stationButton(s.name, faDigits(i + 1), () => showStationPopup(s)));
        });
        det.appendChild(ol);
        body.appendChild(det);
      }
    }
    if (L.type !== 'walk') {
      const target = L.type === 'bus' ? { kind: 'bus', code: L.codes && L.codes[0] } : { kind: 'metro', id: L.ids && L.ids[0] };
      mountETABox(body, target, L.type === 'bus' ? 'زمان‌های رسیدن اتوبوس‌ها به ایستگاه سوار شدن' : 'زمان‌های رسیدن قطارها به ایستگاه سوار شدن');
    }
    g.appendChild(rail);
    g.appendChild(body);
    tl.appendChild(g);
  }
  wrap.appendChild(tl);
  /* کارت‌های جایگزین: تا ایستگاه / از ایستگاه (وقتی پیاده‌روی طولانی است) و تاکسی برای تمام مسیر */
  function altCards(o) {
    const box = el('div', 'opt-alts');
    if (o.tag !== 'walk') {
      const fm = mileCard(o, 'first'); if (fm) box.appendChild(fm);
      const lm = mileCard(o, 'last'); if (lm) box.appendChild(lm);
    }
    const tx = taxiCard(o); if (tx) box.appendChild(tx);
    return box;
  }
  wrap.appendChild(altCards(o));
  return wrap;
}

function renderResults(ms, note, arrive, ctx) {
  const box = $('#results');
  box.innerHTML = '';
  const n = state.options.length;
  if (!n) {
    renderNoRoute(note, ctx);
    $('#plan-status').textContent = 'مسیری پیدا نشد.';
    box.focus({ preventScroll: true });
    box.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }
  state.resultsCtx = ctx;
  if (ctx.requested != null && ctx.requested !== ctx.start) {
    box.appendChild(el('div', 'arrive-note', `${ic('hourglass')}<span>در ساعت <b>${fmtHM(ctx.requested)}</b> هنوز سرویسی از ایستگاه‌های اطراف مبدأ حرکت نمی‌کند. نخستین سرویس حدود ساعت <b>${fmtHM(ctx.start)}</b> است و مسیرها برای همان ساعت محاسبه شده‌اند.</span>`));
  }
  if (arrive && arrive.departMin != null) {
    box.appendChild(el('div', 'arrive-note', `${ic('hourglass')}<span>برای رسیدن تا ساعت <b>${fmtHM(ctx.start)}</b>، حدود ساعت <b>${fmtHM(arrive.departMin)}</b> حرکت کنید. این زمان تخمینی است؛ چند دقیقه زودتر راه بیفتید.</span>`));
  }
  /* نوار گزینه‌ها */
  const tabs = el('div', 'opt-tabs');
  tabs.setAttribute('role', 'group');
  tabs.setAttribute('aria-label', 'گزینه‌های مسیر');
  state.options.forEach((o, i) => {
    const chip = el('button', 'chip', `${escapeHtml(o.label)} · ${faDigits(o.totalMin)} دقیقه`);
    chip.type = 'button';
    chip.setAttribute('aria-pressed', String(i === 0));
    chip.addEventListener('click', () => selectOption(i));
    tabs.appendChild(chip);
  });
  box.appendChild(tabs);
  /* کارهای مسیر */
  const actions = el('div', 'opt-actions');
  const mk = (iconName, label, fn) => {
    const b = el('button', 'chip', `${ic(iconName)}${label}`);
    b.type = 'button';
    b.addEventListener('click', fn);
    actions.appendChild(b);
  };
  const cur = () => state.options[state.selected];
  mk('map', 'روی نقشه', () => { const o = cur(); if (!o) return; showView('map'); mapResize(); drawRouteOnMap(o); fitMapToRoute(o); });
  mk('star', 'ذخیره مسیر', openSaveDialog);
  mk('play', 'شبیه‌سازی حرکت', () => { const o = cur(); if (o && o.tag !== 'walk') { showView('map'); mapResize(); startSimulation(o); } });
  mk('navigate', 'سفر زنده', () => { const o = cur(); if (o && o.tag !== 'walk') { showView('map'); mapResize(); liveStart(o); } });
  box.appendChild(actions);
  const holder = el('div', 'opt-body');
  box.appendChild(holder);
  renderSelected(holder, ctx);
  const o0 = state.options[0];
  $('#plan-status').textContent = n + ' مسیر پیدا شد؛ ' + (o0.tag === 'walk' ? 'مسیر پیاده' : 'سریع‌ترین ' + faDigits(o0.totalMin) + ' دقیقه') + '.';
  box.focus({ preventScroll: true });
  box.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function renderSelected(holder, ctx) {
  holder.innerHTML = '';
  const o = state.options[state.selected];
  if (o) holder.appendChild(renderTimeline(o, ctx));
}
function selectOption(i) {
  if (i < 0 || i >= state.options.length) return;
  state.selected = i;
  const tabs = $('#results .opt-tabs');
  if (tabs) [...tabs.children].forEach((c, j) => c.setAttribute('aria-pressed', String(j === i)));
  const holder = $('#results .opt-body');
  if (holder) renderSelected(holder, state.resultsCtx);
  const o = state.options[i];
  /* روی نقشه، همان گزینهٔ انتخاب‌شده رسم می‌شود */
  if (isViewActive('map')) drawRouteOnMap(o);
  else state.mapRoute = o;
}

/* ---------- مسیرهای ذخیره‌شده (مبدأ، مقصد و ساعت) ---------- */
const SAVED_KEY = 'ty_saved', SAVED_MAX = 12;
function getSaved() {
  try {
    const a = JSON.parse(localStorage.getItem(SAVED_KEY) || '[]');
    return Array.isArray(a) ? a.filter(x => x && x.origin && x.dest && x.origin.label && x.dest.label) : [];
  } catch (e) { return []; }
}
function odKey(v) {
  if (!v) return '';
  return v.kind === 'node' ? 'n:' + v.nodeKey : 'p:' + v.lat.toFixed(4) + ',' + v.lon.toFixed(4);
}
const packOD = v => v.kind === 'node'
  ? { kind: 'node', nodeKey: v.nodeKey, label: v.label }
  : { kind: 'point', lat: v.lat, lon: v.lon, label: v.label, gps: !!v.gps };
function unpackOD(v) {
  if (v.kind === 'node') return { kind: 'node', nodeKey: v.nodeKey, label: v.label };
  /* مبدأ مبتنی بر موقعیت: مختصات ذخیره‌شده نقطهٔ شروع است و با GPS تازه جایگزین می‌شود */
  return { kind: 'point', lat: v.lat, lon: v.lon, gps: !!v.gps, label: v.gps ? 'موقعیت من' : v.label };
}
function renderSaved() {
  const card = $('#saved-card'), list = $('#saved-list');
  const items = getSaved();
  card.classList.toggle('hidden', !items.length);
  list.innerHTML = '';
  for (const s of items) {
    const row = el('div', 'saved-item');
    const go = el('button', 'si-tx', `<b>${escapeHtml(s.title)}</b>
      <span>از ${escapeHtml(s.origin.label)} تا ${escapeHtml(s.dest.label)} · ${s.timemode === 'arr' ? 'رسیدن تا' : 'حرکت در'} ${escapeHtml(faDigits(s.time || ''))}</span>`);
    go.type = 'button';
    go.setAttribute('aria-label', 'مسیریابی مسیر ذخیره‌شده ' + s.title);
    go.addEventListener('click', () => applySaved(s));
    row.appendChild(go);
    const btns = el('div', 'si-btns');
    const del = el('button', 'chip si-del', ic('trash'));
    del.type = 'button';
    del.setAttribute('aria-label', 'حذف مسیر ذخیره‌شده ' + s.title);
    del.title = 'حذف';
    del.addEventListener('click', () => {
      try { localStorage.setItem(SAVED_KEY, JSON.stringify(getSaved().filter(x => x !== s))); } catch (e) { /* ignore */ }
      renderSaved();
      toast('مسیر ذخیره‌شده حذف شد');
    });
    btns.appendChild(del);
    row.appendChild(btns);
    list.appendChild(row);
  }
}
function applySaved(s) {
  setOD.keepResults = true;
  setOD('origin', unpackOD(s.origin));
  setOD('dest', unpackOD(s.dest));
  setOD.keepResults = false;
  clearResults();
  $('#inp-time').value = s.time || '08:00';
  setTimeMode(s.timemode === 'arr' ? 'arr' : 'dep');
  updateDayBadge();
  showView('plan');
  if (s.origin.gps && navigator.geolocation) useGPS('origin', { after: () => planTrip() });
  else planTrip();
}
let nameReturnFocus = null;
function openSaveDialog() {
  if (!state.origin || !state.dest) return toast('برای ذخیره، اول مبدأ و مقصد را انتخاب کنید');
  nameReturnFocus = document.activeElement;
  const inp = $('#name-input');
  inp.value = state.origin.label + ' ← ' + state.dest.label;
  $('#name-modal').classList.remove('hidden');
  inp.focus();
  inp.select();
}
function closeNameModal() {
  const m = $('#name-modal');
  if (m.classList.contains('hidden')) return;
  m.classList.add('hidden');
  if (nameReturnFocus && document.body.contains(nameReturnFocus)) nameReturnFocus.focus();
}
function saveCurrentRoute() {
  const title = ($('#name-input').value || '').trim() || 'مسیر بدون عنوان';
  const item = { title, origin: packOD(state.origin), dest: packOD(state.dest),
    time: $('#inp-time').value, timemode: TIME_MODE, at: Date.now() };
  const rest = getSaved().filter(x => !(odKey(x.origin) === odKey(item.origin) && odKey(x.dest) === odKey(item.dest)));
  try { localStorage.setItem(SAVED_KEY, JSON.stringify([item, ...rest].slice(0, SAVED_MAX))); }
  catch (e) { return toast('ذخیره انجام نشد (حافظهٔ مرورگر در دسترس نیست)'); }
  renderSaved();
  closeNameModal();
  toast('مسیر ذخیره شد');
}
function initSavedUI() {
  $('#name-cancel').addEventListener('click', closeNameModal);
  $('#name-save').addEventListener('click', saveCurrentRoute);
  const modal = $('#name-modal');
  modal.addEventListener('click', e => { if (e.target === modal) closeNameModal(); });
  modal.addEventListener('keydown', e => {
    if (e.key === 'Escape') { e.preventDefault(); closeNameModal(); return; }
    if (e.key === 'Enter' && e.target === $('#name-input')) { e.preventDefault(); saveCurrentRoute(); return; }
    trapFocus(modal, e);
  });
}

/* ---------- تنظیمات ---------- */
const STRATEGY_HINTS = {
  fastest: 'کمترین زمان سفر — حتی با تعویض بیشتر.',
  balanced: 'تعادل میان زمان و تعداد تعویض؛ انتخاب پیشنهادی برای سفرهای روزمره.',
  shortest: 'کمترین پیاده‌روی — مسیر ممکن است چند دقیقه طولانی‌تر شود.',
};
const DEFAULT_SET = { radius: 800, walkMps: 1.2, transferPenalty: 4, busKmh: MS.BUS_KMH || 22 };
function syncSettingsUI() {
  const mark = (id, val) => document.querySelectorAll('#' + id + ' button').forEach(b =>
    b.setAttribute('aria-pressed', String(Number(b.dataset.v) === Number(val))));
  document.querySelectorAll('#set-strategy button').forEach(b =>
    b.setAttribute('aria-pressed', String(b.dataset.v === PREFS.strategy)));
  document.querySelectorAll('#set-modes button').forEach(b =>
    b.setAttribute('aria-pressed', String(!!PREFS[b.dataset.v])));
  mark('set-radius', SET.radius); mark('set-walk', SET.walkMps);
  mark('set-penalty', SET.transferPenalty); mark('set-busspeed', SET.busKmh);
  $('#strategy-hint').textContent = STRATEGY_HINTS[PREFS.strategy] || '';
}
function initSettingsUI() {
  const bind = (id, apply) => $(id).addEventListener('click', e => {
    const b = e.target.closest('button');
    if (b) apply(b.dataset.v);
  });
  bind('#set-strategy', v => {
    if (!STRATEGY_HINTS[v]) return;
    PREFS.strategy = v; savePrefs(); prefsOn(); syncSettingsUI();
  });
  bind('#set-modes', v => {
    if (!(v in PREFS)) return;
    const next = Object.assign({}, PREFS);
    next[v] = !next[v];
    if (!next.metro && !next.bus && !next.brt) return toast('حداقل یک وسیله باید روشن باشد');
    PREFS[v] = next[v]; savePrefs(); prefsOn(); syncSettingsUI();
  });
  bind('#set-radius', v => { SET.radius = +v; saveSettings(); syncSettingsUI(); });
  bind('#set-walk', v => { SET.walkMps = +v; saveSettings(); syncSettingsUI(); });
  bind('#set-penalty', v => { SET.transferPenalty = +v; saveSettings(); syncSettingsUI(); });
  bind('#set-busspeed', v => { SET.busKmh = +v; saveSettings(); syncSettingsUI(); });
  $('#btn-reset-settings').addEventListener('click', resetSettings);
}
let resetArmedAt = 0, resetTimer = null;
function resetSettings() {
  const btn = $('#btn-reset-settings');
  const idleText = 'بازنشانی تنظیمات';
  if (Date.now() - resetArmedAt > 4000) {
    /* تأیید دو مرحله‌ای بدون پنجرهٔ confirm مرورگر */
    resetArmedAt = Date.now();
    btn.textContent = 'مطمئنید؟ برای تأیید دوباره بزنید';
    clearTimeout(resetTimer);
    resetTimer = setTimeout(() => { btn.textContent = idleText; resetArmedAt = 0; }, 4000);
    return;
  }
  clearTimeout(resetTimer); resetArmedAt = 0;
  Object.assign(SET, DEFAULT_SET); saveSettings();
  Object.assign(PREFS, { strategy: 'balanced', metro: true, bus: true, brt: true }); savePrefs(); prefsOn();
  setTimeMode('dep');
  syncSettingsUI();
  btn.textContent = idleText;
  toast('تنظیمات به حالت پیش‌فرض برگشت. مسیرهای ذخیره‌شده و علاقه‌مندی‌ها دست‌نخورده ماندند.');
}

/* ---------- توکن تپسی (اختیاری) ---------- */
function initTokenUI() {
  const inp = $('#tok-tapsi'), status = $('#tok-status'), del = $('#btn-tok-tapsi-del'), save = $('#btn-tok-tapsi');
  const sync = () => {
    const on = hasRideToken();
    inp.value = '';
    inp.placeholder = on ? 'توکن ذخیره شده است — برای جایگزینی، توکن تازه را وارد کنید' : 'توکن — از app.tapsi.cab';
    del.classList.toggle('hidden', !on);
  };
  save.addEventListener('click', () => {
    const v = inp.value.trim();
    if (!v) return;
    try { saveRideToken('tapsi', v); } catch (e) { status.textContent = 'ذخیره انجام نشد (حافظهٔ مرورگر در دسترس نیست).'; return; }
    sync();
    status.textContent = 'توکن ذخیره شد. دکمهٔ «قیمت زندهٔ تپسی» روی کارت‌های کرایه نمایش داده می‌شود.';
  });
  inp.addEventListener('keydown', e => { if (e.key === 'Enter') save.click(); });
  del.addEventListener('click', () => {
    try { clearRideToken('tapsi'); } catch (e) { /* ignore */ }
    sync();
    status.textContent = 'توکن حذف شد.';
  });
  sync();
}

/* ---------- دربارهٔ داده‌ها ---------- */
function renderAbout() {
  const meta = RAW.meta || {}, src = Array.isArray(meta.sources) ? meta.sources : [];
  const n = x => faDigits(x);
  $('#data-info').textContent =
    'شبکهٔ مترو: ' + n(DATA.metro.lines.length) + ' خط و ' + n(M.list.length) + ' ایستگاه. ' +
    'اتوبوس و تندرو: ' + n(DATA.bus.routes.length) + ' مسیر و ' + n(B.list.length) + ' ایستگاه. ' +
    'مکان‌های مهم: ' + n((RAW.poi || []).length) + ' مورد. ' +
    'همهٔ این داده‌ها داخل خود برنامه است و مسیریابی بدون اینترنت انجام می‌شود.';
  const gen = meta.generated ? new Date(meta.generated + 'T12:00:00') : null;
  const genTxt = gen && !isNaN(gen.getTime()) ? jalaliText(gen) : '';
  const parts = [
    'زمان‌بندی مترو: ' + (src[0] || '—'),
    'شبکهٔ اتوبوس و تندرو: ' + (src[1] || '—'),
    'مکان‌های مهم: ' + (src[2] || '—'),
    'زمان‌های رسیدن زنده: سرویس irantracking (غیررسمی؛ به اینترنت نیاز دارد)',
  ];
  $('#data-sources').textContent = 'منابع داده' + (genTxt ? ' (به‌روزرسانی داده‌ها: ' + genTxt + ')' : '') + ': ' + parts.join(' · ') + '.';
  $('#fare-sources').textContent = 'کرایه‌ها — مترو: ' + FARES_META.metro.label + '؛ اتوبوس: ' + FARES_META.bus.label +
    '؛ تندرو: ' + FARES_META.brt.label + '؛ تاکسی اینترنتی: ' + FARES_META.taxi.label + '.';
  $('#app-version').textContent = faDigits(APP_VERSION);
}

/* ---------- شروع ---------- */
function swapOD() {
  const o = state.origin, d = state.dest;
  setOD.keepResults = true;
  setOD('origin', d);
  setOD('dest', o);
  setOD.keepResults = false;
  clearResults();
}
function init() {
  hydrateIcons();
  initDateTime();
  updateODFields();
  buildMapBase();
  setPickMode('origin');
  syncTimeMode();
  syncSettingsUI();
  renderSaved();
  initTabs();
  initSearch();
  initDateTimeUI();
  initSettingsUI();
  initTokenUI();
  initSavedUI();
  initNews();
  $('#btn-gps').addEventListener('click', () => useGPS('origin'));
  $('#btn-clear-dest').addEventListener('click', () => { setOD('dest', null); $('#field-dest').focus(); });
  $('#btn-swap').addEventListener('click', swapOD);
  $('#btn-plan').addEventListener('click', planTrip);
  $('#inp-time').addEventListener('keydown', e => { if (e.key === 'Enter') planTrip(); });
  initQueryPanel();
  initMapHint();
  initMapChrome();
  if (window.__TY.initLinesView) window.__TY.initLinesView();
  if (window.__TY.initFavs) window.__TY.initFavs();
  renderAbout();
}
init();

/* ---------- قلاب‌های آزمون (برای بازبینی خودکار) ---------- */
window.__TY.app = { showView, planTrip, setOD, useGPS, selectOption, applySaved, resetSettings, state, SET, PREFS, transitFareOf, planArriveAsync };
window.__TY.test = {
  state, SET, PREFS, TIME: () => TIME_MODE,
  setTime(hhmm) { $('#inp-time').value = hhmm; },
  setDate(ymd) { $('#inp-date').value = ymd; updateDayBadge(); },
  setTimemode: m => setTimeMode(m),
  /* setODByName('origin', 'تجریش') → اولین نتیجهٔ جست‌وجو (یا نتیجهٔ index ام) */
  setODByName(which, q, index) {
    const items = searchPlaces(q, 12);
    if (!items.length) return null;
    const it = items[Math.min(index || 0, items.length - 1)];
    chooseItem(it);
    return Object.assign({}, state[which]);
  },
  async plan() { return planTrip(); },
  showView,
};
