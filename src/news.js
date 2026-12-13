'use strict';
/* ================= متروبَس — news & remote tariffs =================
   Reads a remote status file (news + tariff status) from GitHub raw.
   - On load (when online): fetch, cache, notify of new items.
   - Every 30 min while open: re-check.
   - Manual refresh button in the view.
   - If tariff.free → fares show «رایگان»; if tariff has new rates → they
     replace the embedded ones automatically. */

/* آدرس فایل راه دور — raw.githubusercontent.com کار می‌کند چون CORS * دارد */
const NEWS_REMOTE_URL = 'https://raw.githubusercontent.com/hoiokhoo/MetroBase/main/public/status.json';
const NEWS_CACHE_KEY = 'ty_news_cache';
const NEWS_SEEN_KEY = 'ty_news_seen';
const NEWS_CHECK_INTERVAL = 30 * 60 * 1000;   /* 30 دقیقه */

/* وضعیت پیش‌فرض — همین‌ها تا رسیدن نسخهٔ راه دور به‌عنوان پشتیبان نمایش داده می‌شوند */
const NEWS_DEFAULT = {
  version: 1,
  generated: '2026-12-13',
  tariff: {
    free: true,
    note: 'بر اساس مصوبهٔ شورای اسلامی شهر تهران، استفاده از مترو و اتوبوس‌های تندرو (BRT) تهران رایگان است و طرح تا پایان سال ۱۴۰۵ تمدید شده است.',
    until: 'پایان سال ۱۴۰۵ (اسفند)',
    source: 'مصوبات شورای شهر تهران — آبان‌ماه ۱۴۰۵',
  },
  news: [
    { id: 'n-free-1405-11', date: '1405-09-14', type: 'tariff', title: 'حمل‌ونقل عمومی تهران تا پایان سال رایگان ماند',
      body: 'شورای اسلامی شهر تهران با تصویب یک فوریت لایحه، استفاده رایگان شهروندان از مترو و اتوبوس‌های بی‌آرتی را تا پایان سال ۱۴۰۵ تمدید کرد.', url: 'https://www.yjc.ir/fa/news/9153531' },
    { id: 'n-free-1405-08', date: '1405-08-24', type: 'tariff', title: 'تمدید ۲ ماهه حمل و نقل رایگان پایتخت',
      body: 'با تصمیم شورای شهر، استفاده از مترو و اتوبوس در تهران تا پایان مهرماه ۱۴۰۵ همچنان رایگان است.', url: 'https://jamejamonline.ir/fa/news/1566483' },
  ],
};

/* ---------- state ---------- */
let NEWS_DATA = null;         /* آخرین دادهٔ معتبر */
let NEWS_TIMER = null;
let NEWS_FETCHING = false;
const TARIFF_REMOTE = { active: null, free: false };   /* active = شیء tariff راه دور */

function newsGetCache() {
  try { return JSON.parse(localStorage.getItem(NEWS_CACHE_KEY)); } catch (e) { return null; }
}
function newsSetCache(d) {
  try { localStorage.setItem(NEWS_CACHE_KEY, JSON.stringify(d)); } catch (e) { /* ignore */ }
}
function newsSeenIds() {
  try { return new Set(JSON.parse(localStorage.getItem(NEWS_SEEN_KEY)) || []); } catch (e) { return new Set(); }
}
function newsMarkSeen(ids) {
  try { localStorage.setItem(NEWS_SEEN_KEY, JSON.stringify([...ids].slice(-30))); } catch (e) { /* ignore */ }
}

/* ---------- fetch & apply ---------- */
async function newsFetch(verbose) {
  if (NEWS_FETCHING) return;
  NEWS_FETCHING = true;
  const btn = document.querySelector('#news-refresh');
  if (btn) { btn.disabled = true; btn.setAttribute('aria-busy', 'true'); }
  try {
    const ctl = new AbortController();
    const to = setTimeout(() => ctl.abort(), 7000);
    const resp = await fetch(NEWS_REMOTE_URL, { signal: ctl.signal, cache: 'no-store' });
    clearTimeout(to);
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    const data = await resp.json();
    if (data && data.version != null) {
      NEWS_DATA = data;
      newsSetCache(data);
      newsApplyTariff(data.tariff);
      const fresh = newsNotifyNew(data);
      if (verbose) toast(fresh ? 'اخبار جدید دریافت شد' : 'اخبار به‌روز است', 2200);
    }
  } catch (e) {
    /* آفلاین یا خطای شبکه: از حافظهٔ محلی یا پیش‌فرض استفاده می‌کنیم */
    const c = newsGetCache();
    if (c) { NEWS_DATA = c; newsApplyTariff(c.tariff); }
    if (verbose) toast('بررسی آنلاین ممکن نشد — دادهٔ ذخیره‌شده نمایش داده می‌شود', 2600);
  } finally {
    NEWS_FETCHING = false;
    if (btn) { btn.disabled = false; btn.removeAttribute('aria-busy'); }
    newsRender();
    const s = document.querySelector('#news-status');
    if (s) s.textContent = NEWS_DATA && NEWS_DATA.version > 1 ? 'آخرین بررسی: همین حالا (نسخهٔ ' + faDigits(NEWS_DATA.version) + ')' : 'بررسی شد — آفلاین یا نسخهٔ اول';
  }
}

/* اعمال وضعیت نرخ: رایگان یا نرخ‌های جدید */
function newsApplyTariff(t) {
  if (!t) return;
  TARIFF_REMOTE.active = t;
  TARIFF_REMOTE.free = !!t.free;
  if (t.fares && t.fares.version > 1) {
    /* نرخ‌های جدید راه دور به‌طور خودکار جای نرخ‌های داخل برنامه را می‌گیرند */
    const f = t.fares;
    if (f.metro) Object.assign(FARES.metro, f.metro);
    if (f.metro5) Object.assign(FARES.metro5, f.metro5);
    if (f.metroFar) Object.assign(FARES.metroFar, f.metroFar);
    if (f.brt) Object.assign(FARES.brt, f.brt);
    if (f.bus) Object.assign(FARES.bus, f.bus);
    if (f.airportExtra != null) FARES.airportExtra = f.airportExtra;
    if (f.meta) Object.assign(FARES_META, f.meta);
  }
}

/* اعلان اقلام جدید: خروجی تعداد اقلام تازه است */
function newsNotifyNew(data) {
  if (!data || !data.news || !data.news.length) return 0;
  const seen = newsSeenIds();
  const fresh = data.news.filter(n => !seen.has(n.id));
  if (fresh.length) {
    const last = fresh[0];
    toast('خبر جدید حمل‌ونقل: ' + (last.title || '').slice(0, 60) + '…', 4000);
    for (const n of data.news) seen.add(n.id);
    newsMarkSeen(seen);
    newsSetBadge(fresh.length);
  } else newsSetBadge(0);
  return fresh.length;
}

/* نشان تعداد خبرهای خوانده‌نشده روی تب */
function newsSetBadge(n) {
  const tab = document.querySelector('#tab-news');
  if (!tab) return;
  let b = tab.querySelector('.news-dot');
  if (n > 0) {
    if (!b) { b = document.createElement('span'); b.className = 'news-dot'; tab.appendChild(b); }
    b.textContent = faDigits(n);
  } else if (b) b.remove();
}

/* ---------- render ---------- */
function newsTypeIcon(type) {
  return type === 'tariff' ? 'ticket' : type === 'line' ? 'route' : type === 'station' ? 'metro' : 'info';
}
function newsTypeLabel(type) {
  return type === 'tariff' ? 'نرخ و کرایه' : type === 'line' ? 'خط جدید' :
         type === 'station' ? 'ایستگاه' : type === 'service' ? 'سرویس' : 'اطلاعیه';
}
function newsRender() {
  const box = document.querySelector('#news-list');
  if (!box) return;
  const d = NEWS_DATA || NEWS_DEFAULT;
  NEWS_DATA = d;
  box.innerHTML = '';
  /* بنر وضعیت فعلی کرایه */
  const t = d.tariff || {};
  const banner = el('div', 'news-banner' + (t.free ? ' news-free' : ''));
  banner.innerHTML = `<div class="nb-head">${ic(t.free ? 'check' : 'ticket')}<span class="t">${t.free ? 'در حال حاضر سفر با مترو و اتوبوس تهران رایگان است' : 'سرویس پولی است — نرخ‌های فعلی اعمال شده'}</span></div>` +
    (t.note ? `<p class="nb-body">${escapeHtml(t.note)}</p>` : '') +
    (t.until ? `<p class="nb-until"><b>اعتبار:</b> ${escapeHtml(t.until)}</p>` : '') +
    (t.source ? `<p class="nb-src">${escapeHtml(t.source)}</p>` : '');
  box.appendChild(banner);
  /* اقلام خبر */
  const items = d.news || [];
  if (!items.length) {
    box.appendChild(el('p', 'muted small', 'هنوز خبری ثبت نشده است.'));
    return;
  }
  for (const n of items) {
    const item = el('article', 'news-item nt-' + (n.type || 'info'));
    item.innerHTML =
      `<div class="ni-head">
         <span class="ni-date">${escapeHtml(n.date || '')}</span>
         <span class="badge b-walk">${escapeHtml(newsTypeLabel(n.type))}</span>
       </div>
       <h3 class="ni-title">${escapeHtml(n.title || '')}</h3>
       ${n.body ? `<p class="ni-body">${escapeHtml(n.body)}</p>` : ''}
       ${n.url ? `<a href="${escapeHtml(n.url)}" target="_blank" rel="noopener noreferrer">متن کامل خبر ↗</a>` : ''}`;
    box.appendChild(item);
  }
  /* پانویس منبع راه دور */
  const foot = el('p', 'muted small news-foot',
    `منبع به‌روزشدن: فایل راه دور روی GitHub — در صورت اتصال اینترنت، هنگام باز شدن برنامه و هر ${faDigits(30)} دقیقه یک‌بار بررسی می‌شود.`);
  box.appendChild(foot);
}

/* ---------- init ---------- */
function initNews() {
  NEWS_DATA = newsGetCache() || NEWS_DEFAULT;
  newsApplyTariff(NEWS_DATA.tariff);
  newsRender();
  newsNotifyNew(NEWS_DATA);
  if (navigator.onLine) newsFetch(false);
  window.addEventListener('online', () => newsFetch(false));
  if (NEWS_TIMER) clearInterval(NEWS_TIMER);
  NEWS_TIMER = setInterval(() => {
    if (document.visibilityState === 'visible' && navigator.onLine) newsFetch(false);
  }, NEWS_CHECK_INTERVAL);
  const btn = document.querySelector('#news-refresh');
  if (btn) btn.addEventListener('click', () => newsFetch(true));
}

/* ---------- خروجی برای تست ---------- */
window.__TY.news = {
  fetch: newsFetch, render: newsRender, applyTariff: newsApplyTariff,
  get data() { return NEWS_DATA; },
  get tariff() { return TARIFF_REMOTE; },
  get url() { return NEWS_REMOTE_URL; },
};
