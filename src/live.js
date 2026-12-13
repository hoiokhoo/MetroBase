'use strict';
/* ================= متروبَس — live: سفر زنده با پایش GPS =================
   «سفر زنده» = همراهی با مسیرِ برنامه‌ریزی‌شده بر اساس موقعیت واقعی کاربر:
   - موقعیت کاربر (watchPosition) روی نقشه نشان داده می‌شود.
   - بر اساس نزدیک شدن به ایستگاه‌های سوار/پیاده شدن، مرحلهٔ فعال جلو می‌رود و
     راهنمای بعدی («اینجا سوار شوید / پیاده شوید») در نوار پایین نقشه نمایش داده می‌شود.
   - پس از پیاده شدن از آخرین وسیله، اگر هنوز فاصله‌ای مانده باشد، پیوند اسنپ/تپسی
     از همان نقطه تا مقصد پیشنهاد می‌شود.
   همه‌چیز اختیاری و محلی است؛ مختصات فقط در همین صفحه استفاده می‌شود.
   محدودیت: داخل تونل مترو سیگنال GPS قطع می‌شود و موقعیت تا خروج از تونل به‌روز نمی‌شود. */

const LIVE = {
  active: false,
  watchId: null,
  route: null,            // option در حال سفر
  legIdx: 0,              // مرحلهٔ جاری
  onBoard: false,         // مسافر سوار وسیلهٔ این مرحله شده است
  pos: null,              // [lon, lat] آخرین موقعیت
  bar: null,
  follow: true,
  offered: false,         // پیوند «تا مقصد» یک‌بار پیشنهاد شده است
};

const LIVE_NEAR_M = 120;      // شعاع «رسیدن به ایستگاه»

function liveStart(o) {
  if (!o || !o.legs || !o.legs.length) return toast('اول یک مسیر بزنید');
  if (!navigator.geolocation) return toast('مرورگر شما موقعیت‌یابی ندارد');
  if (window.__TY.sim && SIM.active) simStop();
  LIVE.active = true; LIVE.route = o;
  LIVE.legIdx = 0; LIVE.onBoard = false; LIVE.offered = false; LIVE.follow = true;
  if (LIVE.watchId != null) navigator.geolocation.clearWatch(LIVE.watchId);
  navigator.geolocation.getCurrentPosition(p => {
    if (!LIVE.active) return;
    liveOnPosition(p);
  }, err => {
    liveStop();
    toast(err.code === 1 ? 'دسترسی به موقعیت مجاز نشد — سفر زنده بدون GPS کار نمی‌کند.'
      : 'موقعیت در دسترس نیست — سفر زنده بدون GPS کار نمی‌کند.', 4200);
  }, { enableHighAccuracy: true, timeout: 10000, maximumAge: 5000 });
  LIVE.watchId = navigator.geolocation.watchPosition(liveOnPosition, () => {}, { enableHighAccuracy: true, maximumAge: 3000 });
  liveRender();
}
function liveStop() {
  LIVE.active = false;
  if (LIVE.watchId != null && navigator.geolocation) { navigator.geolocation.clearWatch(LIVE.watchId); LIVE.watchId = null; }
  const m = document.getElementById('live-marker'); if (m) m.remove();
  if (LIVE.bar) { LIVE.bar.remove(); LIVE.bar = null; }
  const hint = document.getElementById('map-hint');
  if (hint) hint.classList.remove('hidden');
}

/* مختصات ایستگاه سوار شدن و پیاده شدن یک مرحلهٔ وسیله */
function liveStopCoord(L, which) {
  const first = L.type === 'bus' ? (L.codes || [])[0] : (L.ids || [])[0];
  const last = L.type === 'bus' ? (L.codes || [])[L.codes.length - 1] : (L.ids || [])[L.ids.length - 1];
  const key = which === 'board' ? first : last;
  const s = L.type === 'bus' ? B.byCode.get(key) : M.byId.get(key);
  return s ? [s.lon, s.lat] : null;
}
function liveDist(c) {
  return (c && LIVE.pos) ? hav(LIVE.pos[1], LIVE.pos[0], c[1], c[0]) : Infinity;
}

/* هر موقعیت تازه: مرحلهٔ فعال و راهنما را به‌روز می‌کند */
function liveOnPosition(p) {
  if (!LIVE.active || !LIVE.route) return;
  const lat = p.coords.latitude, lon = p.coords.longitude;
  if (lat < 34.2 || lat > 36.8 || lon < 50.2 || lon > 53.0) return;    // موقعیت نادرست (GPS اولیه)
  LIVE.pos = [lon, lat];
  state.gps = { lat, lon };
  placeUserDot();
  const legs = LIVE.route.legs;
  /* مرحلهٔ فعال را جلو می‌بریم تا وقتی که راهنمای آن هنوز انجام نشده است */
  for (let guard = 0; guard < legs.length + 1; guard++) {
    const L = legs[LIVE.legIdx];
    if (!L) break;
    if (L.type === 'walk') {
      const c = legEndpointCoord(LIVE.route, L, 'to');
      if (liveDist(c) <= LIVE_NEAR_M) { LIVE.legIdx++; continue; }      // به انتهای پیاده‌روی رسید
      break;
    }
    const board = liveStopCoord(L, 'board'), alight = liveStopCoord(L, 'alight');
    if (!LIVE.onBoard) {
      if (liveDist(board) <= LIVE_NEAR_M) { LIVE.onBoard = true; toast('به ایستگاه سوار شدن رسیدید', 2400); break; }
      /* اگر کاربر از ایستگاه پیاده شدن هم گذشته باشد، مرحله را می‌بندیم */
      if (liveDist(alight) <= LIVE_NEAR_M) { LIVE.legIdx++; LIVE.onBoard = false; continue; }
      break;
    }
    if (liveDist(alight) <= LIVE_NEAR_M) { LIVE.legIdx++; LIVE.onBoard = false; toast('ایستگاه پیاده شدن — پیاده شوید', 3000); continue; }
    break;
  }
  if (LIVE.legIdx >= legs.length && !LIVE.offered) { LIVE.offered = true; liveArrived(); }
  liveRender();
}

/* پایان بخش حمل‌ونقل: اگر پیاده‌روی پایانی طولانی است، جایگزین تاکسی پیشنهاد می‌شود */
function liveArrived() {
  const c2 = nodeCoord(state.dest);
  if (!c2 || !LIVE.pos) return;
  const walkLeft = hav(LIVE.pos[1], LIVE.pos[0], c2[1], c2[0]);
  LIVE.links = walkLeft > 400 ? {
    snapp: snappUrl(LIVE.pos[1], LIVE.pos[0], c2[1], c2[0]),
    tapsi: tapsiUrl(LIVE.pos[1], LIVE.pos[0], c2[1], c2[0]),
    walkLeft,
  } : null;
  if (LIVE.links) toast('به انتهای بخش حمل‌ونقل رسیدید — تاکسی تا مقصد در نوار سفر زنده', 4200);
}

/* راهنمای مرحلهٔ فعال */
function liveGuide() {
  const legs = LIVE.route ? LIVE.route.legs : [];
  const L = legs[LIVE.legIdx];
  if (!L) return { icon: 'check', text: 'به مقصد رسیده‌اید.' };
  if (L.type === 'walk') {
    const c = legEndpointCoord(LIVE.route, L, 'to');
    const d = liveDist(c);
    const nx = legs[LIVE.legIdx + 1];
    const what = nx ? ' به ایستگاه «' + (nx.stops && nx.stops[0] || '') + '» برسید.' : ' به مقصد برسید.';
    return { icon: 'walk', text: 'پیاده‌روی' + (isFinite(d) ? ' — حدود ' + faDigits(Math.round(d)) + ' متر مانده' : '') + what };
  }
  const alight = L.stops && L.stops[L.stops.length - 1];
  if (!LIVE.onBoard) {
    const d = liveDist(liveStopCoord(L, 'board'));
    return { icon: L.type === 'bus' ? 'bus' : 'metro',
      text: 'اینجا سوار شوید: ' + legLabelOf(L) + (L.type === 'metro' && L.towards ? ' به سمت ' + L.towards : '') + (isFinite(d) ? ' — حدود ' + faDigits(Math.round(d)) + ' متر' : '') };
  }
  return { icon: L.type === 'bus' ? 'bus' : 'metro', text: 'داخل ' + legLabelOf(L) + ' — در «' + (alight || '') + '» پیاده شوید.' };
}

function liveRender() {
  if (!LIVE.active) return;
  let bar = document.getElementById('live-bar');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'live-bar'; bar.className = 'sim-bar live-bar';
    bar.setAttribute('role', 'region');
    bar.setAttribute('aria-label', 'سفر زنده');
    document.getElementById('map-wrap').appendChild(bar);
    LIVE.bar = bar;
  }
  const legs = LIVE.route.legs, n = legs.length;
  const g = liveGuide();
  const step = Math.min(LIVE.legIdx + 1, n);
  bar.innerHTML = `
    <div class="sim-head">
      <span class="sim-mode">${ic('locate')}سفر زنده — مرحلهٔ ${faDigits(step)} از ${faDigits(n)}</span>
    </div>
    <div class="live-guide">${ic(g.icon)}<span>${escapeHtml(g.text)}</span></div>
    ${LIVE.links ? `
    <div class="live-links">
      <a class="chip" href="${LIVE.links.snapp}" target="_blank" rel="noopener">${ic('external')}اسنپ تا مقصد</a>
      <a class="chip" href="${LIVE.links.tapsi}" target="_blank" rel="noopener">${ic('external')}تپسی تا مقصد</a>
    </div>` : ''}
    <div class="sim-ctrls">
      <button type="button" class="chip" data-live="follow" aria-pressed="${LIVE.follow}">${ic('target')}${LIVE.follow ? 'دنبال‌کردن' : 'نمای آزاد'}</button>
      <button type="button" class="chip" data-live="stop">${ic('close')}پایان سفر زنده</button>
    </div>`;
  bar.querySelectorAll('[data-live]').forEach(b => b.addEventListener('click', e => {
    e.preventDefault();
    if (b.dataset.live === 'stop') liveStop();
    else { LIVE.follow = !LIVE.follow; liveRender(); }
  }));
  const hint = document.getElementById('map-hint');
  if (hint) hint.classList.add('hidden');
  if (LIVE.pos && LIVE.follow) setView(LIVE.pos[0], -LIVE.pos[1], Math.max(map.scale, 0.09));
}

window.__TY.live = { start: liveStart, stop: liveStop, state: LIVE, onPos: liveOnPosition };
