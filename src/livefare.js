'use strict';
/* ================= متروبَس — livefare: تاکسی اینترنتی =================
   - برآورد آفلاین: تقریبی و بدون منبع رسمی (rideHailEstimate در core.js) و فقط به‌صورت بازه.
   - قیمت زندهٔ تپسی: اختیاری و فقط با توکن شخصی خودِ کاربر که خودش در تنظیمات ذخیره
     می‌کند؛ توکن فقط روی همین دستگاه (localStorage) می‌ماند و فقط به api.tapsi.cab می‌رود.
   - اسنپ: قیمت زنده ندارد (نیازمند ورود رسمی به حساب است) — دکمهٔ انتقال به وب‌اپ رسمی. */

const TAPSI = { price: 'https://api.tapsi.cab/api/v2.4/ride/preview' };
const RIDE_KEY = 'ty_ride_tokens';

/* توکن‌های قدیمیِ اسنپ (از نسخه‌های قبلی) دیگر به کار نمی‌روند و باید پاک شوند */
(function dropLegacyTokens() {
  try {
    const t = JSON.parse(localStorage.getItem(RIDE_KEY) || '{}') || {};
    if ('snapp' in t || 'snappRefresh' in t) {
      delete t.snapp; delete t.snappRefresh; delete t.snapp_ts; delete t.snappRefresh_ts;
      localStorage.setItem(RIDE_KEY, JSON.stringify(t));
    }
  } catch (e) { /* ignore */ }
})();

/* ---------- token store (فقط تپسی، فقط توکن خود کاربر) ---------- */
function rideTokens() {
  try { return JSON.parse(localStorage.getItem(RIDE_KEY) || '{}') || {}; }
  catch (e) { return {}; }
}
function saveRideToken(kind, val) {
  const t = rideTokens();
  t[kind] = String(val || '').trim();
  t[kind + '_ts'] = Date.now();
  localStorage.setItem(RIDE_KEY, JSON.stringify(t));
}
function clearRideToken(kind) {
  const t = rideTokens(); delete t[kind]; delete t[kind + '_ts'];
  localStorage.setItem(RIDE_KEY, JSON.stringify(t));
}
const hasRideToken = () => !!rideTokens().tapsi;

/* ---------- deep links to the official web apps ---------- */
const r5d = v => +(Math.round(v * 1e5) / 1e5);
const snappUrl = (oLat, oLng, dLat, dLng) =>
  `https://app.snapp.taxi/?lat=${r5d(oLat)}&lng=${r5d(oLng)}&dlat=${r5d(dLat)}&dlng=${r5d(dLng)}`;
const tapsiUrl = (oLat, oLng, dLat, dLng) =>
  `https://app.tapsi.cab?pickup=${r5d(oLat)},${r5d(oLng)}&drop=${r5d(dLat)},${r5d(dLng)}`;

/* ---------- قیمت زندهٔ تپسی با توکن خود کاربر ---------- */
async function tapsiLiveFare(oLat, oLng, dLat, dLng) {
  const tok = rideTokens().tapsi;
  if (!tok) return { err: 'no-token' };
  const pad = v => Number(v).toFixed(7);
  const body = {
    origin: { latitude: +pad(oLat), longitude: +pad(oLng) },
    destinations: [{ latitude: +pad(dLat), longitude: +pad(dLng) }],
    hasReturn: false, waitingTime: 0, gateway: 'CAB', initiatedVia: 'WEB',
  };
  let r;
  try {
    r = await fetch(TAPSI.price, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-agent': 'v2.2|passenger|WEBAPP|6.1.4||5.0',
        'x-authorization': tok,
      },
      body: JSON.stringify(body),
    });
  } catch (e) { return { err: 'network' }; }
  if (r.status === 401 || r.status === 403) return { err: 'unauthorized' };
  if (!r.ok) return { err: 'http-' + r.status };
  try {
    const j = await r.json();
    const cats = (j.data && j.data.categories) || [];
    const normal = cats.find(c => c.key === 'NORMAL');
    const svc = normal && normal.services && normal.services.find(s => s.key === 'STANDARD');
    if (svc && svc.prices && svc.prices[0] && svc.prices[0].passengerShare != null) {
      const p = svc.prices[0];
      return { toman: Math.round(p.passengerShare) };
    }
    return { err: 'bad-shape' };
  } catch (e) { return { err: 'bad-shape' }; }
}

const faMoney = n => faDigits(Number(n).toLocaleString('en-US')).replace(/,/g, '٬');

/* ---------- ردیف قیمت: بازهٔ برآورد + قیمت زندهٔ اختیاری تپسی + دکمه‌های انتقال ---------- */
function ridePriceRow(container, oLat, oLng, dLat, dLng, est) {
  const row = el('div', 'fare-live-row');
  row.innerHTML =
    `<div class="fl-est"><span class="fl-label">${ic('car')} برآورد تقریبی کرایهٔ تاکسی اینترنتی:</span>
       <b>حدود ${faMoney(est.low)} تا ${faMoney(est.high)} تومان</b>
       <span class="badge b-walk">تقریبی</span></div>
     <div class="fl-live"></div>
     <div class="fl-links">
       <a class="chip" href="${snappUrl(oLat, oLng, dLat, dLng)}" target="_blank" rel="noopener">${ic('external')} قیمت در اسنپ</a>
       <a class="chip" href="${tapsiUrl(oLat, oLng, dLat, dLng)}" target="_blank" rel="noopener">${ic('external')} قیمت در تپسی</a>
     </div>
     <p class="fl-note">قیمت واقعی به ترافیک و تقاضا بستگی دارد و در اپلیکیشن اسنپ یا تپسی نمایش داده می‌شود؛ این برآورد فرمول رسمی ندارد.</p>`;
  const live = row.querySelector('.fl-live');
  if (hasRideToken()) {
    const btn = el('button', 'chip fl-btn', `${ic('refresh')} قیمت زندهٔ تپسی (با توکن شما)`);
    const out = el('span', 'fl-val');
    live.appendChild(btn); live.appendChild(out);
    btn.addEventListener('click', async e => {
      e.stopPropagation();
      btn.disabled = true; out.textContent = 'در حال دریافت…';
      const r = await tapsiLiveFare(oLat, oLng, dLat, dLng);
      btn.disabled = false;
      if (r.toman != null) out.textContent = faMoney(r.toman) + ' تومان';
      else if (r.err === 'unauthorized') out.textContent = 'توکن ذخیره‌شده منقضی شده است — در تنظیمات آن را به‌روز کنید';
      else out.textContent = 'دریافت نشد (اتصال یا سرویس در دسترس نیست)';
    });
  }
  container.appendChild(row);
  return row;
}
