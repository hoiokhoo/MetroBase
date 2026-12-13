'use strict';
/* ================= متروبَس — core: data, indexes, utils ================= */
const RAW = JSON.parse(document.getElementById('app-data').textContent);
const DATA = RAW; // alias

/* ---------- constants ---------- */
const MS = { WALK: 1.2, TRANSFER_MIN: 4, RADIUS: 800, BUS_KMH: RAW.meta.bus_kmh || 22 };
const LINE_NAMES = { 1:'خط ۱', 2:'خط ۲', 3:'خط ۳', 4:'خط ۴', 5:'خط ۵', 6:'خط ۶', 7:'خط ۷' };
const LINE_LABEL = {}; // l1 -> "خط ۱ تجریش ↔ کهریزک"
const BRANCH_LABEL = { l1w:'شاخه باقرشهر/پرند', l4s:'شاخه میدان بیمه', l5w:'شاخه گلشهر' };

/* ---------- utils ---------- */
const faDigits = s => String(s).replace(/\d/g, d => '۰۱۲۳۴۵۶۷۸۹'[d]);
/* convert digits inside mixed text like «بيش از 12 دقيقه» */
const faDigitsIfNum = s => String(s).replace(/\d+/g, d => faDigits(d));
const pad2 = n => String(n).padStart(2, '0');
const fmtHM = m => { m = Math.round(m); const h = Math.floor(m/60)%24, mm = m%60; return faDigits(pad2(h)+':'+pad2(mm)); };
function hav(a, b, c, d) { // (lat1,lon1,lat2,lon2) meters
  const R = 6371000, p1 = a*Math.PI/180, p2 = c*Math.PI/180,
    dp = p2-p1, dl = (d-b)*Math.PI/180;
  return 2*R*Math.asin(Math.sqrt(Math.sin(dp/2)**2 + Math.cos(p1)*Math.cos(p2)*Math.sin(dl/2)**2));
}
function norm(s) {
  return String(s || '')
    .replace(/ي/g,'ی').replace(/ك/g,'ک').replace(/ۀ|ة/g,'ه')
    .replace(/[أإ]/g,'ا').replace(/ؤ/g,'و')
    .replace(/[\u200c\u200f\u200e]/g,'').replace(/\s+/g,' ').trim();
}
/* gregorian (Date) -> jalali [jy,jm,jd] */
function toJalali(dt) {
  const gy = dt.getFullYear(), gm = dt.getMonth()+1, gd = dt.getDate();
  const g_d_m = [0,31,59,90,120,151,181,212,243,273,304,334];
  let jy = gy<=1600 ? 0 : 979, gy2 = gy<=1600 ? gy-621 : gy-1600;
  let gd2 = gm>2 && ((gy%4===0&&gy%100!==0)||(gy%400===0)) ? gd+1 : gd;
  let days = 365*gy2 + Math.floor((gy2+3)/4) - Math.floor((gy2+99)/100) +
    Math.floor((gy2+399)/400) - 80 + gd2 + g_d_m[gm-1];
  jy += 33*Math.floor(days/12053); days %= 12053;
  jy += 4*Math.floor(days/1461); days %= 1461;
  if (days > 365) { jy += Math.floor((days-1)/365); days = (days-1)%365; }
  const jm = days<186 ? 1+Math.floor(days/31) : 7+Math.floor((days-186)/30);
  const jd = 1 + (days<186 ? days%31 : (days-186)%30);
  return [jy, jm, jd];
}
/* day-type from Date: sat_wed | thu | fri */
function dayTypeOf(dt, holidays) {
  /* JS getDay(): 0=Sun,1=Mon,2=Tue,3=Wed,4=Thu(!),5=Fri,6=Sat
     Iranian week: Sat..Wed = normal, Thursday = half-holiday, Friday = holiday.
     NOTE: wd===4 is Thursday — the old code compared against 5 (Friday in JS
     is 5) and never returned 'thu', so ALL Thursdays ran on the Sat-Wed
     timetable (177/275 bus routes have a genuinely different Thu table). */
  const [jy,jm,jd] = toJalali(dt);
  const key = `${jy}/${jm}/${jd}`;
  const wd = dt.getDay();
  if (holidays && holidays.some(h => h.date === key)) return 'fri';
  if (wd === 5) return 'fri';        // Friday
  if (wd === 4) return 'thu';         // Thursday — was missing entirely
  return 'sat_wed';                    // Sat(6), Sun(0)..Wed(3)
}
const DAY_LABEL = { sat_wed:'شنبه تا چهارشنبه', thu:'پنجشنبه', fri:'جمعه / تعطیل' };

/* ---------- metro indexes ---------- */
const M = { byId: new Map(), list: [] };
for (const s of RAW.metro.stations) {
  const o = { id:s[0], name:s[1], lat:s[2], lon:s[3], transfer:!!s[4], lines:s[5],
    facilities:s[6]||[], nameEn:s[7]||'', address:s[8]||'', node:'m'+s[0] };
  M.byId.set(o.id, o); M.list.push(o);
}
/* line label from lines.json: "l1" -> خط ۱ (تجریش ↔ کهریزک) using first/last names */
const LINE_BY_NAME = new Map(RAW.metro.lines.map(l => [l.name, l]));
const LID_BY_NAME = new Map(RAW.metro.lines.map(l => [l.name, l.id]));
const LID2LINE = new Map(RAW.metro.lines.map(l => [l.id, l]));
for (const l of RAW.metro.lines) {
  const a = M.byId.get(l.first_station), b = M.byId.get(l.last_station);
  if (a && b) LINE_LABEL[l.name] = `${LINE_NAMES[l.number]||l.name} (${a.name} ↔ ${b.name})`;
  else LINE_LABEL[l.name] = LINE_NAMES[l.number] || l.name;
}
const lineColor = ln => {
  const ln2 = String(ln).replace(/[^0-9]/g,'') || ln;
  return (RAW.metro.colors && (RAW.metro.colors[ln] || RAW.metro.colors[ln2])) || '#9aa5b5';
};
/* timetable: day -> key -> {ids[], trains[][], dep: [ [ [t,trainIdx],... ] per station ]} */
const TT = {};
for (const day of Object.keys(RAW.metro.timetables || {})) {
  TT[day] = {};
  for (const [key, d] of Object.entries(RAW.metro.timetables[day])) {
    const dep = d.ids.map((sid, i) => {
      const arr = [];
      for (let k = 0; k < d.trains.length; k++) {
        const t = d.trains[k][i];
        if (t != null) arr.push([t, k]);
      }
      arr.sort((a,b) => a[0]-b[0]);
      return arr;
    });
    TT[day][key] = { ids: d.ids, trains: d.trains, dep };
  }
}
/* metro edges: "a_b" -> [{line, key, ia, ib, time}] */
const MEDGE = new Map();
const medgeKey = (a,b) => a+'_'+b;
for (const c of RAW.metro.connections) {
  const [line, st1, st2, time] = c;
  for (const [a,b] of [[st1,st2],[st2,st1]]) {
    const k = medgeKey(a,b);
    if (!MEDGE.has(k)) MEDGE.set(k, []);
    MEDGE.get(k).push({ line, time, key: null, ia: -1, ib: -1 });
  }
}
/* bind direction timetable keys to each directed edge */
for (const [day, dirs] of Object.entries(TT)) {
  for (const [key, d] of Object.entries(dirs)) {
    const lineName = key.split('_')[0];
    const lineId = LID_BY_NAME.get(lineName);
    if (lineId == null) continue;
    const pos = new Map(d.ids.map((sid,i)=>[sid,i]));
    for (let i = 0; i < d.ids.length-1; i++) {
      const k = medgeKey(d.ids[i], d.ids[i+1]);
      const arr = MEDGE.get(k);
      if (arr) for (const e of arr) {
        if (e.line == lineId && e.key === null) { e.key = key; e.ia = i; e.ib = i+1; }
      }
    }
  }
}
/* metro adjacency: id -> [{to, line(name), lineId, time, dir(key,ia,ib)}] */
const MADJ = new Map();
for (const [lineId, st1, st2, time] of DATA.metro.connections) {
  const ln = (LID2LINE.get(lineId) || {}).name || ('l'+lineId);
  for (const [a,b] of [[st1,st2],[st2,st1]]) {
    if (!MADJ.has(a)) MADJ.set(a, []);
    let dir = null;
    const arr = MEDGE.get(medgeKey(a,b)) || [];
    for (const e of arr) if (e.line == lineId && e.key) { dir = e; break; }
    MADJ.get(a).push({ to:b, lineId, line:ln, time, dir });
  }
}

/* ---------- bus indexes ---------- */
const B = { list: [], byCode: new Map(), edges: new Map(), routeByRid: new Map(),
  /* routeIdx -> Map(stopCode -> minutes offset from route start) — mid-stop timing */
  ROFF: new Map() };
for (const s of RAW.bus.stations) {
  const o = { code:s[0], name:s[1], lat:s[2], lon:s[3], node:'b'+s[0] };
  B.list.push(o); B.byCode.set(o.code, o);
}
for (let i = 0; i < RAW.bus.routes.length; i++) {
  const r = RAW.bus.routes[i];
  /* Audit fix: 17 records carry RouteID=0 with no origin/destination and no
     stop chain in bus.seq — they are placeholders, not routable services.
     Skip them at index time so the planner never considers them, while
     keeping their records in DATA for transparency (busTimetableRows etc.
     look routes up by idx and simply never hit a seq chain for them). */
  if (!r[0]) continue;
  B.routeByRid.set(r[0], { idx:i, rid:r[0], code:r[1], dir:r[2], type:r[3], orig:r[4], dest:r[5] });
}
for (const [rid, codes] of RAW.bus.seq) {
  const route = B.routeByRid.get(rid);
  if (!route) continue;
  /* Audit fix (mid-stop timing): offset in minutes from the route start to
     every stop, used by busDep so intermediate stops get first+Δ / last−Δ
     instead of the terminal's own times. Estimated from cumulative
     inter-stop distance at the calibrated bus speed (meta.bus_kmh), with a
     0.5-min dwell per intermediate stop — the same model busSegMin uses. */
  let cumM = 0, hops = 0;
  for (let i = 0; i < codes.length; i++) {
    const a = B.byCode.get(codes[i]);
    if (i > 0) {
      const prev = B.byCode.get(codes[i-1]);
      if (a && prev) { cumM += hav(prev.lat, prev.lon, a.lat, a.lon); hops++; }
    }
    if (a) {
      const offs = ((cumM / 1000) / MS.BUS_KMH * 60) + hops * 0.5;
      if (!B.ROFF.has(route.idx)) B.ROFF.set(route.idx, new Map());
      B.ROFF.get(route.idx).set(a.code, Math.round(offs * 2) / 2);
    }
    if (i + 1 < codes.length) {
      const b = B.byCode.get(codes[i+1]);
      if (a && b) {
        const dist = hav(a.lat, a.lon, b.lat, b.lon);
        if (!B.edges.has(a.code)) B.edges.set(a.code, []);
        B.edges.get(a.code).push({ to: b.code, dist, routeIdx: route.idx, order: i });
      }
    }
  }
}
/* bus service window per routeIdx: from tt {rid:{normal:[first,last,gap],...}} */
const BTT = new Map(); // routeIdx -> {day:[first,last,gap]} — day mapped to sat_wed|thu|fri
const BUS_DAY_MAP = { normal:'sat_wed', half_holiday:'thu', holiday:'fri' };
for (const [rid, v] of Object.entries(RAW.bus.tt || {})) {
  const route = B.routeByRid.get(+rid || rid);
  if (!route) continue;
  const o = {};
  for (const [day, arr] of Object.entries(v))
    o[BUS_DAY_MAP[day] || day] = { first:arr[0], last:arr[1], gap:arr[2] };
  BTT.set(route.idx, o);
}
const BTT_DEFAULT = { first: 5*60+30, last: 21*60, gap: 15 };
/* bus service class: route[3] === 1 → BRT/تندرو (corridors 903..910) */
const busType = routeIdx => (DATA.bus.routes[routeIdx] || [])[3];
const isBRT = routeIdx => busType(routeIdx) === 1;

/* ---------- transfer edges ---------- */
const TR = { b2m: new Map(), m2b: new Map() };
for (const [bcode, mid, meters] of RAW.transfers) {
  if (!TR.b2m.has(bcode)) TR.b2m.set(bcode, []);
  TR.b2m.get(bcode).push({ mid, meters });
  if (!TR.m2b.has(mid)) TR.m2b.set(mid, []);
  TR.m2b.get(mid).push({ bcode, meters });
}

/* ---------- spatial grid (for access & nearby) ---------- */
const GRID = { cell: 0.006, bus: new Map(), metro: new Map() };
const gkey = (lat,lon) => Math.round(lat/GRID.cell)+'_'+Math.round(lon/GRID.cell);
function gpush(map, k, v) { if (map.has(k)) map.get(k).push(v); else map.set(k, [v]); }
for (const s of B.list) gpush(GRID.bus, gkey(s.lat,s.lon), s);
for (const s of M.list) gpush(GRID.metro, gkey(s.lat,s.lon), s);
function nearby(lat, lon, maxM, kind) { // kind: bus|metro
  const g = kind === 'bus' ? GRID.bus : GRID.metro;
  const cg = Math.max(1, Math.ceil(maxM / 111320 / GRID.cell) + 1);
  const [cy, cx] = gkey(lat,lon).split('_').map(Number);
  const out = [];
  for (let dy = -cg; dy <= cg; dy++) for (let dx = -cg; dx <= cg; dx++) {
    for (const s of g.get((cy+dy)+'_'+(cx+dx)) || []) {
      const d = hav(lat, lon, s.lat, s.lon);
      if (d <= maxM) out.push({ s, d });
    }
  }
  return out.sort((a,b) => a.d-b.d);
}

/* ---------- search index ---------- */
/* خطوط گذرنده از هر ایستگاه اتوبوس (برای متن کمکی و تفکیک ایستگاه‌های هم‌نام) */
const STOP_ROUTES = new Map();        // stop code -> [routeIdx, …]
for (const [rid, codes] of RAW.bus.seq) {
  const route = B.routeByRid.get(rid);
  if (!route || !Array.isArray(codes)) continue;
  for (const c of codes) {
    if (!STOP_ROUTES.has(c)) STOP_ROUTES.set(c, []);
    const a = STOP_ROUTES.get(c);
    if (!a.includes(route.idx)) a.push(route.idx);
  }
}
const routeCodeOf = idx => (DATA.bus.routes[idx] || [])[1];
function stopRouteCodes(code) {
  return (STOP_ROUTES.get(code) || []).map(routeCodeOf).filter(c => c != null)
    .sort((a, b) => a - b);
}
/* «۲۱۰، ۲۲۰، ۲۲۲…» — بیش از ۶ خط فقط ۶ خط اول نمایش داده می‌شود */
function routeListText(codes) {
  const uniq = [...new Set(codes.map(Number).filter(n => !isNaN(n)))].sort((a, b) => a - b);
  return faDigits(uniq.length ? uniq.slice(0, 6).join('، ') + (uniq.length > 6 ? '…' : '') : '—');
}

/* هر نام یک ردیف است: ایستگاه‌های اتوبوس هم‌نام (۷۹۷ نام تکراری، برخی تا ۵۵ ایستگاه)
   در یک ردیف جمع می‌شوند و شمارهٔ خطوطشان نشان داده می‌شود؛ انتخاب دقیق ایستگاه در
   گام بعد انجام می‌شود. */
const SEARCH = [];
for (const s of M.list) {
  const nums = (s.lines || []).map(lid => (LID2LINE.get(lid) || {}).number).filter(n => n != null);
  SEARCH.push({ t:'metro', id:s.id, name:s.name, en:s.nameEn || '', s,
    sub: 'مترو' + (nums.length ? ' · خط ' + faDigits(nums.join('، ')) : '') +
         (s.nameEn ? ' · ' + s.nameEn : '') });
}
const BUS_BY_NAME = new Map();
for (const s of B.list) {
  const k = norm(s.name);
  let it = BUS_BY_NAME.get(k);
  if (!it) {
    it = { t:'bus', id:s.code, name:s.name, stops:[], codes:[], routes:[] };
    BUS_BY_NAME.set(k, it);
    SEARCH.push(it);
  }
  it.stops.push(s);
  if (!it.codes.includes(s.code)) it.codes.push(s.code);
}
for (const it of SEARCH) if (it.t === 'bus') {
  const codes = new Set();
  for (const s of it.stops) for (const c of stopRouteCodes(s.code)) codes.add(c);
  it.routes = [...codes].sort((a, b) => a - b);
  it.sub = 'ایستگاه اتوبوس · ' + (it.routes.length ? 'خطوط ' + routeListText(it.routes) : 'بدون خط') +
    (it.stops.length > 1 ? ' · ' + faDigits(it.stops.length) + ' ایستگاه هم‌نام' : '');
}
for (const [name, cat, lat, lon] of RAW.poi)
  SEARCH.push({ t:'poi', id:'poi' + name + cat, name, sub: cat + ' — مکان مهم', lat, lon });

/* نرمال‌سازی جست‌وجو: فارسی/عربی یکسان، «آ» = «ا»، ارقام فارسی، بدون فاصله */
const faToEnDigits = s => String(s).replace(/[۰-۹]/g, d => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d));
const searchKey = s => norm(faToEnDigits(s)).replace(/آ/g, 'ا').toLowerCase();
const compactKey = s => s.replace(/[\s\-‐‐–—.()«»،,]+/g, '');
/* فاصلهٔ ویرایش حداکثر ۱ (با جابه‌جایی دو حرف مجاور) برای غلط‌های املایی رایج */
function within1(a, b) {
  if (a === b) return true;
  const la = a.length, lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  let i = 0;
  while (i < la && i < lb && a[i] === b[i]) i++;
  if (la === lb) {
    if (a.slice(i + 1) === b.slice(i + 1)) return true;
    return i + 1 < la && a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2);
  }
  return la > lb ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}
const SEARCH_N = SEARCH.map(x => {
  const n = searchKey(x.name), en = searchKey(x.en || '');
  return { x, n, c: compactKey(n), w: n.split(' ').filter(Boolean), en, enc: compactKey(en) };
});
/* امتیاز کمتر = بهتر؛ null = بدون تطابق. ترتیب تقدم: برابر کامل، از ابتدا، ابتدای یک واژه،
   بخشی از نام، بدون فاصله، غلط املایی، نام انگلیسی. داخل هر سطح: مترو، مکان، ایستگاه اتوبوس. */
function matchScore(it, q, qc) {
  const kind = it.x.t === 'metro' ? 0 : it.x.t === 'poi' ? 1 : 2;
  const n = it.n;
  if (n === q) return kind;
  if (it.en && (it.en === q || it.enc === qc)) return 5 + kind;
  if (n.startsWith(q)) return 10 + kind;
  if (it.en && (it.en.startsWith(q) || it.enc.startsWith(qc))) return 15 + kind;
  if (n.includes(' ' + q)) return 20 + kind;
  const ix = n.indexOf(q);
  if (ix >= 0) return 30 + kind + Math.min(9, ix * 0.1);
  if (it.c.includes(qc)) return 40 + kind;
  if (it.enc && it.enc.includes(qc)) return 45 + kind;
  if (q.length >= 3) {
    for (const w of it.w) if (w.length >= 3 && within1(w, q)) return 50 + kind;
    if (q.length >= 5 && within1(it.c, qc)) return 55 + kind;
  }
  return null;
}
function searchPlaces(q, limit = 30) {
  q = searchKey(q);
  if (!q) {
    /* بدون عبارت: ایستگاه‌های تبادل خط (پرتقاضا) پیشنهاد می‌شوند */
    return M.list.filter(s => (s.lines || []).length > 1)
      .sort((a, b) => b.lines.length - a.lines.length || a.id - b.id)
      .map(s => SEARCH.find(x => x.t === 'metro' && x.id === s.id)).filter(Boolean).slice(0, limit);
  }
  const qc = compactKey(q);
  const scored = [];
  for (const it of SEARCH_N) {
    const w = matchScore(it, q, qc);
    if (w !== null) scored.push({ it: it.x, w });
  }
  scored.sort((a, b) => a.w - b.w);
  return scored.slice(0, limit).map(s => s.it);
}
/* ایستگاه‌های هم‌نام یک ردیف اتوبوس، مرتب بر اساس تعداد خطوط سپس کد */
function busStopsOf(it) {
  return (it.stops || []).slice().sort((a, b) =>
    stopRouteCodes(b.code).length - stopRouteCodes(a.code).length || a.code - b.code);
}
function stationLabel(node) {
  if (!node) return '';
  if (node.t === 'metro') return node.s.name + ' (مترو)';
  if (node.t === 'bus') return node.s.name + ' (اتوبوس)';
  return node.name || 'نقطه انتخابی';
}

/* export internals for tests */
window.__TY = { DATA, M, B, TT, MEDGE, TR, BTT, BTT_DEFAULT, isBRT, nearby, searchPlaces, dayTypeOf, toJalali, LINE_LABEL };

/* ---------- استعلام زمان رسیدن اتوبوس ----------
   کد دستوری *137*22# : شمارهٔ ایستگاه را در میانهٔ تماس وارد می‌کنید و زمان رسیدن
   با پیامک اعلام می‌شود (جایگزین سرویس پیامکی ۲۰۰۰۱۱۱). همان شمارهٔ ایستگاه
   در سرویس آنلاین irantracking هم پذیرفته می‌شود. */
const BUS_QUERY_USSD = '*137*22#';
const BUS_QUERY_USSD_LINK = () => `tel:${encodeURIComponent(BUS_QUERY_USSD)}`;

/* ---------- کرایهٔ حمل‌ونقل عمومی تهران (تومان) ----------
   مترو: مصوبهٔ شورای شهر تهران، لازم‌الاجرا از ۱ اردیبهشت ۱۴۰۵ (۲۵٪ افزایش).
     کارت = نرخ مسافتی؛ درون‌شهری ۵٬۱۶۰ تا ۶٬۰۸۴، خط ۵ = ۷٬۴۴۰،
     پرند / شهید سلیمانی (هشتگرد) = ۱۶٬۶۵۰، فرودگاه امام خمینی = مابه‌التفاوت ۱۲٬۷۰۰.
   اتوبوس معمولی: آخرین نرخ منتشرشده (۱۴۰۴): ۳٬۰۰۰ تا ۲٫۵ کیلومتر + ۷۶۶ هر ۲٫۵ کیلومتر.
   اتوبوس تندرو: نرخ ۱۴۰۴ به‌علاوهٔ ۲۵٪ افزایش مصوب ۱۴۰۵ — عدد نهایی منتشر نشده،
     پس «تقریبی» نمایش داده می‌شود. */
const FARES = {
  metro: { base: 5160, freeKm: 2, perKm: 33, cap: 6084,
           bounds: [2, 4, 6, 8, 10, 12, 15, 18, 22, 26, 30],
           single: 7300, cash: 10000 },            // بلیت تک‌سفره: کارت شتابی / نقدی
  metro5: { card: 7440, single: 9000, cash: 15000 },
  metroFar: { card: 16650, single: 20000, cash: 25000 },   // پرند، شهید سلیمانی (هشتگرد)
  airportExtra: 12700,                                    // فرودگاه امام خمینی
  brt: { base: Math.round(2750 * 1.25 / 10) * 10, per: Math.round(600 * 1.25 / 10) * 10,
         includeKm: 5, stepKm: 5, approx: true },
  bus: { base: 3000, per: 766, includeKm: 2.5, stepKm: 2.5, approx: true },
};
/* کرایهٔ کارت مترو بر اساس سقف بازهٔ مسافت (کیلومتر) */
function metroCardFare(km) {
  const f = FARES.metro;
  const upper = f.bounds.find(x => km <= x) || f.bounds[f.bounds.length - 1];
  return Math.min(f.cap, f.base + f.perKm * Math.max(0, upper - f.freeKm));
}
/* کرایهٔ کارت اتوبوس / تندرو بر اساس کیلومتر */
function busCardFare(km, brt) {
  const f = brt ? FARES.brt : FARES.bus;
  if (km <= f.includeKm) return f.base;
  return f.base + Math.ceil((km - f.includeKm) / f.stepKm) * f.per;
}
/* توضیح منبع و تاریخ هر نرخ — هرچه «تقریبی» است باید در رابط کاربری هم برچسب بخورد */
const FARES_META = {
  metro: { approx: false, label: 'مصوبهٔ ۱۴۰۵ شورای شهر تهران — از ۱ اردیبهشت ۱۴۰۵' },
  bus:  { approx: true,  label: 'آخرین نرخ منتشرشده (۱۴۰۴) — نرخ ۱۴۰۵ هنوز منتشر نشده' },
  brt:  { approx: true,  label: 'تقریبی: نرخ ۱۴۰۴ + ۲۵٪ افزایش مصوب ۱۴۰۵' },
  taxi: { approx: true,  label: 'برآورد تقریبی و بدون منبع رسمی — قیمت واقعی را در اپلیکیشن اسنپ یا تپسی ببینید' },
};
/* برآورد خیلی خام کرایهٔ تاکسی اینترنتی: (ورود + هر کیلومتر + هر دقیقه) با ضریب ترافیک.
   فرمول رسمی اسنپ/تپسی عمومی نیست؛ این اعداد فقط حدس نویسنده هستند و باید در رابط
   کاربری «تقریبی» و به‌صورت بازه نمایش داده شوند، نه به‌عنوان نرخ رسمی. */
function rideHailEstimate(roadKm, min) {
  const base = 28000, perKm = 6500, perMin = 550;
  const mid = base + perKm * roadKm + perMin * min;
  return { low: Math.round(mid * .65 / 1000) * 1000,
           mid: Math.round(mid / 1000) * 1000,
           high: Math.round(mid * 1.4 / 1000) * 1000 };
}
window.__TY = Object.assign(window.__TY, { FARES, FARES_META, metroCardFare, busCardFare,
  rideHailEstimate, busStopsOf, stopRouteCodes, routeListText, BUS_QUERY_USSD });
