'use strict';
/* ================= متروبَس — basemap: تایل رستری زیر لایه‌ها =================
   نقشهٔ شهر تهران (خیابان‌ها، بزرگراه‌ها، بافت شهر) از تایل‌سرور Carto Dark
   (هماهنگ با تم تیره اپ) به‌صورت <image> داخل همان world SVG می‌آید.
   مختصات: همان فضای نقشهٔ اپ (x=lon, y=-lat) — تایل‌ها در جای دقیق lon/lat‌شان
   جای‌گذاری می‌شوند (Web-Mercator، در مقیاس شهر تهران خطای تراز < ~۲px).
   - فقط تایل‌های داخل نما لود می‌شود (visible range در zoom فعلی)
   - با zoom دو سطح تایل (parent/child) تا لبه‌ها پر شود
   - آفلاین/قطع اینترنت: بدون تایل، همان نقشهٔ وکتوری قبلی (fail-open)
   - لایهٔ «نقشهٔ شهر» در پنل لایه‌ها، روشن به‌صورت پیش‌فرض */

const TILE = {
  url: 'https://basemaps.cartocdn.com/dark_all/{z}/{x}/{y}.png',
  zMin: 10, zMax: 19,
  on: true,
  layer: null,
  cache: new Set(),
};

/* Web-Mercator tile math */
function lon2tx(lon, z) { return (lon + 180) / 360 * Math.pow(2, z); }
function lat2ty(lat, z) {
  const rad = lat * Math.PI / 180;
  return (1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2 * Math.pow(2, z);
}
function tx2lon(tx, z) { return tx / Math.pow(2, z) * 360 - 180; }
function ty2lat(ty, z) {
  const n = Math.PI - 2 * Math.PI * ty / Math.pow(2, z);
  return 180 / Math.PI * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
}
/* tile bounds in map space (lon, -lat) */
function tileBounds(x, y, z) {
  const lon0 = tx2lon(x, z), lon1 = tx2lon(x + 1, z);
  const lat0 = ty2lat(y, z), lat1 = ty2lat(y + 1, z);
  return { x0: lon0, x1: lon1, y0: -lat0, y1: -lat1 }; /* y0 < y1 (lat0 > lat1) */
}

/* build the base layer once, after world exists */
function initBasemap() {
  const world = document.getElementById('world');
  if (!world || document.getElementById('basemapLayer')) return;
  const layer = document.createElementNS('http://www.w3.org/2000/svg', 'g');
  layer.id = 'basemapLayer';
  /* prepend: below ALL vector layers */
  world.insertBefore(layer, world.firstChild);
  TILE.layer = layer;
  refreshBasemap();
}

/* pick zoom by TARGET PIXEL DENSITY: a tile should occupy ~140–280 screen px.
   Screen px per degree lon = svgRect.width / visibleDegLon. Tile spans
   360/2^z degrees → tilePx = svgRect.width * tileDeg / visibleDeg. */
function basemapZoom() {
  const svg = map.svg;
  if (!svg || !map.vb) return TILE.zMin;
  const rect = svg.getBoundingClientRect();
  const visW = Math.max(1e-6, map.vb.w / map.scale);   /* visible degrees lon */
  const pxPerDeg = rect.width / visW;
  let best = TILE.zMin;
  for (let z = TILE.zMin; z <= TILE.zMax; z++) {
    const tilePx = pxPerDeg * 360 / Math.pow(2, z);
    if (tilePx >= 130) best = z; else break;
  }
  return Math.min(best, 17);
}

function refreshBasemap() {
  const layer = TILE.layer;
  if (!layer || !map.vb) return;
  if (!TILE.on) { layer.innerHTML = ''; return; }
  /* visible world-window (world→screen: screen_x = tx + wx/scale) */
  const s = map.scale;
  const wx0 = (map.vb.x - map.tx) * s, wx1 = (map.vb.x + map.vb.w - map.tx) * s;
  const wy0 = (map.vb.y - map.ty) * s, wy1 = (map.vb.y + map.vb.h - map.ty) * s;
  const lonMin = wx0, lonMax = wx1, latMax = -wy0, latMin = -wy1;
  let z = Math.max(TILE.zMin, Math.min(TILE.zMax, basemapZoom()));
  /* cap tile count per refresh (mobile safety): shrink z until ≤ 64 tiles */
  const MAXT = 64;
  for (; z > TILE.zMin; z--) {
    const n = (Math.floor(lon2tx(lonMax, z)) - Math.floor(lon2tx(lonMin, z)) + 1) *
              (Math.floor(lat2ty(latMin, z)) - Math.floor(lat2ty(latMax, z)) + 1);
    if (n <= MAXT) break;
  }
  const tx0 = Math.floor(lon2tx(lonMin, z)), tx1 = Math.floor(lon2tx(lonMax, z));
  const ty0 = Math.floor(lat2ty(latMax, z)), ty1 = Math.floor(lat2ty(latMin, z));
  const want = [];
  for (let x = tx0; x <= tx1; x++)
    for (let y = ty0; y <= ty1; y++)
      want.push([x, y, z]);
  const layer2 = layer;
  layer2.innerHTML = '';
  for (const [x, y, zz] of want.slice(0, MAXT)) {
    const b = tileBounds(x, y, zz);
    const img = document.createElementNS('http://www.w3.org/2000/svg', 'image');
    img.setAttribute('href',
      TILE.url.replace('{z}', zz).replace('{x}', ((x % Math.pow(2, zz)) + Math.pow(2, zz)) % Math.pow(2, zz)).replace('{y}', y));
    img.setAttribute('x', b.x0); img.setAttribute('y', b.y0);
    img.setAttribute('width', b.x1 - b.x0); img.setAttribute('height', b.y1 - b.y0);
    img.setAttribute('preserveAspectRatio', 'none');
    img.dataset.tile = `${zz}/${x}/${y}`;
    layer2.appendChild(img);
  }
}

/* refresh on pan/zoom — throttled */
let bmPending = null;
function scheduleBasemap() {
  if (bmPending) return;
  bmPending = setTimeout(() => { bmPending = null; refreshBasemap(); }, 140);
}

/* expose for tests + layer panel */
window.__TY.basemap = {
  TILE, refreshBasemap, basemapZoom,
  lon2tx, lat2ty, tx2lon, ty2lat, tileBounds,
};
