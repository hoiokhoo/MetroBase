'use strict';
/* ================= متروبَس — favorites: ایستگاه‌های علاقه‌مندی =================
   هر ایستگاه دلخواه (مترو، اتوبوس یا تندرو) با یک ضربه به فهرست اضافه می‌شود و
   زمان‌های رسیدن خطوطش از اینجا دیده می‌شود.
   - زمان زنده به اینترنت نیاز دارد؛ بدون اینترنت جدول زمان‌بندی داخلی نمایش داده می‌شود.
   - به‌روزرسانی خودکار فقط وقتی انجام می‌شود که این بخش باز باشد، صفحه در پیش‌زمینه باشد
     و کاربر آن را روشن کرده باشد (صرفه‌جویی در اینترنت و باتری). */

const FAV_KEY = 'ty_favs', FAV_AUTO_KEY = 'ty_favauto';
const FAV_INTERVAL_MS = 2 * 60 * 1000;
const FAV_STATE = { timer: null, boxes: new Map() };   // key → {box, target, btn}

function getFavs() {
  try {
    const v = JSON.parse(localStorage.getItem(FAV_KEY) || '[]');
    return Array.isArray(v) ? v.filter(f => f && f.kind && f.id != null) : [];
  } catch (e) { return []; }
}
function setFavs(a) { try { localStorage.setItem(FAV_KEY, JSON.stringify(a)); } catch (e) { /* ignore */ } }
const favKey = (kind, id) => kind + ':' + id;
function isFav(kind, id) {
  const k = favKey(kind, id);
  return getFavs().some(f => favKey(f.kind, f.id) === k);
}
/* برمی‌گرداند true اگر اکنون علاقه‌مندی است */
function toggleFav(kind, id) {
  const k = favKey(kind, id);
  let a = getFavs();
  if (a.some(f => favKey(f.kind, f.id) === k)) {
    setFavs(a.filter(f => favKey(f.kind, f.id) !== k));
    renderFavs();
    return false;
  }
  const st = kind === 'metro' ? M.byId.get(id) : B.byCode.get(id);
  if (!st) return false;
  a.unshift({ kind, id, name: st.name, added: Date.now() });
  setFavs(a);
  renderFavs();
  return true;
}
function favTargetOf(f) {
  return f.kind === 'metro' ? { kind: 'metro', id: f.id } : { kind: 'bus', code: f.id };
}
function favLabel(f) {
  return f.name + (f.kind === 'metro' ? ' (مترو)' : ' (اتوبوس، کد ' + faDigits(f.id) + ')');
}

function renderFavs() {
  const list = document.getElementById('fav-list'), empty = document.getElementById('fav-empty');
  if (!list || !empty) return;
  /* ایستگاه‌هایی که دیگر در داده‌ها نیستند حذف می‌شوند */
  const items = getFavs().filter(f => f.kind === 'metro' ? M.byId.has(f.id) : B.byCode.has(f.id));
  empty.classList.toggle('hidden', !!items.length);
  list.innerHTML = '';
  FAV_STATE.boxes.clear();
  for (const f of items) {
    const st = f.kind === 'metro' ? M.byId.get(f.id) : B.byCode.get(f.id);
    const card = el('div', 'fav-item');
    const head = el('div', 'fav-head');
    const codes = f.kind === 'metro' ? null : stopRouteCodes(f.id);
    const linesSub = f.kind === 'metro' && st.lines && st.lines.length
      ? st.lines.map(lid => { const L = LID2LINE.get(lid); return L ? 'خط ' + faDigits(L.number) : ''; }).filter(Boolean).join('، ')
      : (codes && codes.length ? 'خطوط: ' + routeListText(codes) : 'ایستگاه اتوبوس');
    head.innerHTML = `<div class="fx"><b>${ic(f.kind === 'metro' ? 'metro' : 'bus')}${escapeHtml(f.name || '')}</b>
      <div class="sub">${escapeHtml(linesSub)}</div></div>`;
    const del = el('button', 'chip fav-del', ic('trash'));
    del.type = 'button';
    del.setAttribute('aria-label', 'حذف ' + favLabel(f) + ' از علاقه‌مندی‌ها');
    del.title = 'حذف از علاقه‌مندی‌ها';
    del.addEventListener('click', () => { toggleFav(f.kind, f.id); toast('از علاقه‌مندی‌ها حذف شد'); });
    head.appendChild(del);
    card.appendChild(head);

    /* امکانات (مترو): متن خام پاک‌سازی می‌شود؛ غیرفعال‌ها جدا هشدار می‌دهند */
    if (f.kind === 'metro' && st.facilities && st.facilities.length) {
      const fac = cleanFacilities(st.facilities);
      const on = fac.filter(x => !x.off);
      const off = fac.filter(x => x.off);
      const box = el('div', 'fav-fac');
      on.forEach(x => box.appendChild(el('span', null, escapeHtml(x.label))));
      if (on.length > 8) {
        const more = el('span', 'fav-more', '+' + faDigits(on.length - 8) + ' مورد دیگر');
        more.title = on.slice(8).map(x => x.label).join('، ');
        box.appendChild(more);
      }
      card.appendChild(box);
      if (off.length) {
        card.appendChild(el('div', 'fac-off', off.map(x => `${ic('warning')}<span>${escapeHtml(x.label)}: غیرفعال</span>`).join('')));
      }
    }

    const btns = el('div', 'fav-btns');
    const mk = (iconName, label, fn) => {
      const b = el('button', 'chip', ic(iconName) + label);
      b.type = 'button';
      b.addEventListener('click', fn);
      btns.appendChild(b);
    };
    const nodeOf = () => ({ kind: 'node', nodeKey: (f.kind === 'metro' ? 'm' : 'b') + f.id, label: favLabel(f) });
    mk('target', 'مبدأ', () => { setOD('origin', nodeOf()); showView('plan'); $('#field-dest').focus(); });
    mk('flag', 'مقصد', () => { setOD('dest', nodeOf()); showView('plan'); });
    card.appendChild(btns);
    /* زمان‌های رسیدن */
    const holder = el('div', 'fav-eta');
    card.appendChild(holder);
    const eta = mountETABox(holder, favTargetOf(f), 'زمان‌های رسیدن', {});
    FAV_STATE.boxes.set(favKey(f.kind, f.id), { box: eta.box, target: favTargetOf(f), btn: eta.btn });
    list.appendChild(card);
  }
}

function favAutoOn() {
  const chk = document.getElementById('fav-auto');
  return !!(chk && chk.checked);
}
function favViewActive() {
  const v = document.getElementById('view-favorites');
  return !!(v && v.classList.contains('active'));
}
/* کادرهای بازِ همهٔ علاقه‌مندی‌ها را به‌روز می‌کند */
function favRefreshOnce() {
  for (const [, it] of FAV_STATE.boxes) {
    if (it.box.isConnected && !it.box.classList.contains('hidden')) refreshETAInto(it.box, it.target);
  }
}
/* وقتی کاربر وارد این بخش می‌شود: یک بار تازه کن (اگر خودکار روشن است) */
function favRefreshIfAuto() {
  if (favAutoOn() && !document.hidden) favRefreshOnce();
}
function favSyncTimer() {
  if (FAV_STATE.timer) { clearInterval(FAV_STATE.timer); FAV_STATE.timer = null; }
  /* تایمر همیشه روشن می‌ماند ولی کار فقط در بخش باز و صفحهٔ پیش‌زمینه انجام می‌شود */
  FAV_STATE.timer = setInterval(() => { if (favAutoOn() && favViewActive() && !document.hidden) favRefreshOnce(); }, FAV_INTERVAL_MS);
}
function initFavs() {
  if (!document.getElementById('fav-list')) return;
  const chk = document.getElementById('fav-auto');
  try { chk.checked = localStorage.getItem(FAV_AUTO_KEY) !== '0'; } catch (e) { /* ignore */ }
  renderFavs();
  chk.addEventListener('change', () => {
    try { localStorage.setItem(FAV_AUTO_KEY, chk.checked ? '1' : '0'); } catch (e) { /* ignore */ }
    if (chk.checked) favRefreshOnce();
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) favRefreshIfAuto(); });
  favSyncTimer();
}
window.__TY.initFavs = initFavs;
window.__TY.toggleFav = toggleFav;
window.__TY.isFav = isFav;
window.__TY.favRefreshIfAuto = favRefreshIfAuto;
