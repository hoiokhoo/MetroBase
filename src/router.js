'use strict';
/* ================= متروبَس — router: time-dependent Dijkstra ================= */

/* ctx encodings:
   'start'               — initial state at an origin node
   'w:<veh>|<bucket>'    — on foot; <veh> = last vehicle ctx ('null' at the start);
                           <bucket> = metres walked since the last ride ÷ 250 (walk cap)
   'b:<routeIdx>'        — riding bus route
   'm:<lineName>'        — riding metro line (e.g. m:l1)
*/
function vehOf(ctx) {
  if (!ctx || ctx === 'start') return null;
  if (!ctx.startsWith('w:')) return ctx;
  const v = ctx.slice(2).split('|')[0];
  return v === 'null' ? null : v;
}
const walkCtx = (veh, walkM) => 'w:' + (veh || 'null') + '|' + Math.floor(walkM / 250);

/* bus nearby-walk cache (≤260 m) */
const BUS_NEAR = new Map();
function busNear(code) {
  if (BUS_NEAR.has(code)) return BUS_NEAR.get(code);
  const s = B.byCode.get(code);
  const out = s ? nearby(s.lat, s.lon, 260, 'bus').filter(x => x.s.code !== code) : [];
  BUS_NEAR.set(code, out);
  return out;
}

/* metro↔metro walk transfers (≤650 m) for lines that pass near each other
   without a shared station. Built once from station coords (grid query). */
const M2M_WALK = new Map(); // id -> [{id, meters}]
const M2M_MAX = 650;
(function buildM2M() {
  for (const s of M.list) {
    const near = nearby(s.lat, s.lon, M2M_MAX, 'metro')
      .filter(x => x.s.id !== s.id)
      .map(x => ({ id: x.s.id, meters: x.d }));
    if (near.length) M2M_WALK.set(s.id, near);
  }
})();
/* walking A→B is useful only if B offers a line the passenger does not
   already have at A (a real interchange), and never along the same line. */
function m2mUseful(fromId, toId) {
  const a = M.byId.get(fromId), b = M.byId.get(toId);
  if (!a || !b) return false;
  const la = a.lines || [], lb = b.lines || [];
  return lb.some(x => !la.includes(x));
}

/* binary min-heap */
class Heap {
  constructor() { this.a = []; }
  push(g, item) { const a = this.a; a.push([g, item]); let i = a.length - 1;
    while (i > 0) { const p = (i-1) >> 1; if (a[p][0] <= a[i][0]) break;
      [a[p], a[i]] = [a[i], a[p]]; i = p; } }
  pop() { const a = this.a; if (!a.length) return null;
    const top = a[0], last = a.pop();
    if (a.length) { a[0] = last; let i = 0;
      for (;;) { const l = 2*i+1, r = l+1; let m = i;
        if (l < a.length && a[l][0] < a[m][0]) m = l;
        if (r < a.length && a[r][0] < a[m][0]) m = r;
        if (m === i) break; [a[m], a[i]] = [a[i], a[m]]; i = m; } }
    return top; }
  get size() { return this.a.length; }
}

/* next train departing station index ia of (day,key) at time ≥ t → [time, trainIdx] */
function nextTrain(day, key, ia, t) {
  const dep = TT[day] && TT[day][key] && TT[day][key].dep[ia];
  if (!dep || !dep.length) return null;
  let lo = 0, hi = dep.length - 1, res = null;
  while (lo <= hi) { const mid = (lo+hi) >> 1;
    if (dep[mid][0] >= t) { res = dep[mid]; hi = mid - 1; } else lo = mid + 1; }
  return res;
}

const walkMinOf = m => m / (SET.walkMps * 60);

/* ---- realistic bus timing model ----
   departures follow the timetable phase: dep_k = first + k*gap (k≥0).
   tt.first/tt.last are TERMINAL departure times; the caller passes `offs`
   (minutes along the route to this stop, from B.ROFF) so intermediate stops
   get first+offs / last−offs. */
function busDep(tt, t, offs) {
  const o = Math.max(0, offs || 0);
  const first = tt.first + o;
  const last = tt.last - o;
  if (t <= first) return first;
  const k = Math.ceil((t - first) / tt.gap);
  const dep = first + k * tt.gap;
  return dep <= last + tt.gap * 0.5 ? dep : null;
}
function peakFactor(minOfDay) {
  const h = (minOfDay / 60) % 24;
  if ((h >= 7 && h < 9) || (h >= 16 && h < 19)) return 1.35;
  if (h >= 22 || h < 6) return 0.9;
  return 1;
}
/* in-vehicle minutes for a bus edge, incl. dwell at the boarding stop */
function busSegMin(e, t, busKmh) {
  const run = (e.dist / 1000) / busKmh * 60;
  return (run + 0.5) * peakFactor(t);
}
/* metro platform wait for fallback edges without a timetable */
const metroWaitMin = 5;

let PREV = new Map(); // stateKey -> state (reconstruction chain, per run)

function nodeStation(nodeKey) {
  if (!nodeKey) return null;
  return nodeKey[0] === 'm' ? M.byId.get(+nodeKey.slice(1)) :
         nodeKey[0] === 'b' ? B.byCode.get(+nodeKey.slice(1)) : null;
}

/* access stops: nearest stop of every distinct name first (so a cluster of
   same-name/duplicate stops cannot use up the whole budget), then the rest */
function diverseStops(list, cap) {
  const out = [], names = new Set();
  for (const x of list) { if (out.length >= cap) break; if (names.has(x.s.name)) continue; names.add(x.s.name); out.push(x); }
  for (const x of list) { if (out.length >= cap) break; if (!out.includes(x)) out.push(x); }
  return out;
}

/*
 planRoute(origin, dest, opts)
   origin/dest: {kind:'point', lat, lon, name?} | {kind:'node', nodeKey, name?}
   opts: { startMin, day, mode, transferPenalty, busKmh, block }
   mode: fastest | least_transfers | least_walk | metro_first
   block: Set of '<veh>@<stop>' keys — boarding that vehicle there is forbidden
          (used to produce genuinely different alternatives)
*/
function planRoute(origin, dest, opts) {
  const startMin = opts.startMin, day = opts.day, mode = opts.mode || 'fastest';
  const leastXfer = mode === 'least_transfers';
  const penalty = leastXfer ? 0 :
    (opts.transferPenalty != null ? opts.transferPenalty : MS.TRANSFER_MIN);
  const walkW = mode === 'least_walk' ? 3 : 1;
  const busKmh = opts.busKmh || MS.BUS_KMH;
  const MAX_MIN = 260, MAX_POPS = 400000;
  const busFactor = mode === 'metro_first' ? 1.8 : 1;
  const block = opts.block || null;
  /* strict walk cap: no walking chain (access / transfer / egress) may exceed it */
  const chainCap = Math.max(M2M_MAX, SET.radius);
  const cost = (dt, kind) => dt * (kind === 'bus' ? busFactor : kind === 'walk' ? walkW : 1);
  /* boarding a new vehicle right where the previous one was left (same stop /
     same station) is a platform change, not a street transfer */
  const boardPenalty = (ctx, veh, nctx) => {
    if (!veh || veh === nctx) return 0;
    if (leastXfer) return 100000 + 2;
    return ctx.startsWith('b:') || ctx.startsWith('m:') ? Math.min(penalty, 3) : penalty;
  };

  PREV = new Map();
  STOP_CLASSES.clear();   // prefs may change between plan runs

  /* ---- access & egress sets ---- */
  function accessSet(pt, cap) {
    const out = [];
    if (RP.metro)
      for (const x of nearby(pt.lat, pt.lon, SET.radius, 'metro'))
        out.push({ key:'m'+x.s.id, walkMin: walkMinOf(x.d), meters: x.d, st: x.s, t:'metro' });
    const busHits = nearby(pt.lat, pt.lon, SET.radius, 'bus')
      .filter(x => stopAllowed(x.s.code));
    for (const x of diverseStops(busHits, cap))
      out.push({ key:'b'+x.s.code, walkMin: walkMinOf(x.d), meters: x.d, st: x.s, t:'bus' });
    return out;
  }
  const destSet = new Map(); // nodeKey -> {walkMin, st, t, meters}
  const originStates = [];
  let oName = origin.name || 'موقعیت شما', dName = dest.name || 'مقصد';
  if (origin.kind === 'node') {
    const stn = nodeStation(origin.nodeKey);
    if (stn) oName = stn.name;
    originStates.push({ key: origin.nodeKey, t: startMin, g: 0, ctx: 'start',
      prev: null, step: null, walkM: 0, tr: 0 });
  } else {
    for (const a of accessSet(origin, 14))
      originStates.push({ key: a.key, t: startMin + a.walkMin, g: cost(a.walkMin, 'walk'),
        ctx: walkCtx(null, a.meters), prev: null, walkM: a.meters, tr: 0,
        step: { mode:'walk', meters: a.meters, min: a.walkMin, toSt: a.st, toT: a.t,
          fromPoint: true } });
  }
  if (dest.kind === 'node') {
    const stn = nodeStation(dest.nodeKey);
    if (stn) dName = stn.name;
    destSet.set(dest.nodeKey, { walkMin: 0, st: null, t: null, meters: 0 });
  } else {
    for (const a of accessSet(dest, 12)) destSet.set(a.key, a);
  }

  /* ---- Dijkstra main ---- */
  const best = new Map();
  const pq = new Heap();
  let pops = 0, fin = null;
  for (const s of originStates) {
    const k = s.key + '|' + s.ctx;
    if (s.g < (best.get(k) ?? Infinity)) { best.set(k, s.g); PREV.set(k, s); pq.push(s.g, k); }
  }

  while (pq.size) {
    const [g, k] = pq.pop();
    if (g > (best.get(k) ?? Infinity)) continue;
    if (++pops > MAX_POPS) break;
    const st = PREV.get(k);
    const t = st.t, ctx = st.ctx, nodeKey = st.key;
    if (t - startMin > MAX_MIN) continue;

    const eg = destSet.get(nodeKey);
    if (eg) {
      const g2 = g + cost(eg.walkMin, 'walk');
      if (!fin || g2 < fin.g)
        fin = { g: g2, stateKey: k, endMin: t + eg.walkMin,
          egress: eg.walkMin > 0.01 ? { min: eg.walkMin, st: eg.st, t: eg.t, meters: eg.meters } : null };
    }
    if (fin && g >= fin.g) break;

    const veh = vehOf(ctx);

    /* ---------- bus node ---------- */
    if (nodeKey[0] === 'b') {
      const code = +nodeKey.slice(1);
      for (const e of B.edges.get(code) || []) {
        if (!vehAllowed('bus', e.routeIdx)) continue;   // prefs: bus/BRT off
        const nctx = 'b:' + e.routeIdx;
        const segMin = busSegMin(e, t, busKmh);
        let newT, depT = null, wait = 0, board = false;
        if (ctx === nctx) { newT = t + segMin; }
        else {
          if (block && block.has('b' + e.routeIdx + '@' + nodeKey)) continue;
          const tt = (BTT.get(e.routeIdx) || {})[day] || BTT_DEFAULT;
          const offs = (B.ROFF.get(e.routeIdx) || new Map()).get(code) || 0;
          depT = busDep(tt, t, offs);
          if (depT == null) continue;             // route done for the day
          wait = depT - t;
          /* allow waiting up to 1.5× the route's own headway — never less
             than 45, at most 75 (max real headway in the dataset is 55) */
          const waitCap = Math.max(45, Math.min(75, Math.round((tt.gap || 20) * 1.5)));
          if (wait > waitCap) continue;
          board = true;
          newT = depT + segMin;
          if (newT > tt.last + tt.gap) continue;  // arrival past service end
        }
        if (newT - startMin > MAX_MIN) continue;
        let g2 = g + cost(newT - t, 'bus') + (board ? boardPenalty(ctx, veh, nctx) : 0);
        const nk = 'b' + e.to + '|' + nctx;
        if (g2 < (best.get(nk) ?? Infinity)) {
          best.set(nk, g2);
          PREV.set(nk, { key:'b'+e.to, t:newT, g:g2, ctx:nctx, prev:k, walkM:0, tr: st.tr + (board ? 1 : 0),
            step: { mode:'bus', routeIdx:e.routeIdx, board, depT, wait, min: newT - t,
              fromCode: code, toCode: e.to } });
          pq.push(g2, nk);
        }
      }
      /* walk out: to metro / nearby bus stops. Walking into a metro station
         normally means boarding a train; with metro switched off it is still
         allowed when that station is itself the destination (e.g. the user
         picked a metro station as the destination and travels by bus). */
      const walkOut = [];
      for (const tr of TR.b2m.get(code) || []) {
        if (!RP.metro && !destSet.has('m' + tr.mid)) continue;
        walkOut.push({ key:'m'+tr.mid, meters: tr.meters, st: M.byId.get(tr.mid), t:'metro' });
      }
      for (const nb of busNear(code))
        if (stopAllowed(nb.s.code))
          walkOut.push({ key:'b'+nb.s.code, meters: nb.d, st: nb.s, t:'bus' });
      for (const w of walkOut) {
        if (!w.st || w.key === nodeKey) continue;
        const wm = walkMinOf(w.meters);
        const nwm = st.walkM + w.meters;
        if (nwm > chainCap) continue;
        const nctx = walkCtx(veh, nwm);
        const nk = w.key + '|' + nctx;
        const g2 = g + cost(wm, 'walk');
        if (g2 < (best.get(nk) ?? Infinity)) {
          best.set(nk, g2);
          PREV.set(nk, { key:w.key, t: t + wm, g:g2, ctx:nctx, prev:k, walkM:nwm, tr: st.tr,
            step: { mode:'walk', meters: w.meters, min: wm, fromCode: code,
              toSt: w.st, toT: w.t } });
          pq.push(g2, nk);
        }
      }
    }

    /* ---------- metro node ---------- */
    else if (nodeKey[0] === 'm') {
      const id = +nodeKey.slice(1);
      if (vehAllowed('metro')) for (const e of MADJ.get(id) || []) {
        const nctx = 'm:' + e.line;
        let newT, depT = t, dirKey = null;
        const bound = e.dir && TT[day] && TT[day][e.dir.key];
        if (bound) {
          if (ctx !== nctx && block && block.has('m' + e.line + '@' + nodeKey)) continue;
          const nt = nextTrain(day, e.dir.key, e.dir.ia, t);
          if (!nt) continue;
          depT = nt[0];
          const arr = TT[day][e.dir.key].trains[nt[1]][e.dir.ib];
          if (arr == null) continue;
          newT = arr;
          dirKey = e.dir.key;
        } else {
          depT = t + metroWaitMin; newT = t + metroWaitMin + e.time;
        }
        if (newT - startMin > MAX_MIN || newT < t) continue;
        const board = ctx !== nctx;
        const wait = board ? depT - t : 0;
        let g2 = g + cost(newT - t, 'metro') + (board ? boardPenalty(ctx, veh, nctx) : 0);
        const nk = 'm' + e.to + '|' + nctx;
        if (g2 < (best.get(nk) ?? Infinity)) {
          best.set(nk, g2);
          PREV.set(nk, { key:'m'+e.to, t:newT, g:g2, ctx:nctx, prev:k, walkM:0, tr: st.tr + (board ? 1 : 0),
            step: { mode:'metro', line: e.line, lineId: e.lineId, board, dirKey, depT: board ? depT : null,
              wait, min: newT - t, fromId: id, toId: e.to } });
          pq.push(g2, nk);
        }
      }
      /* walk out: to bus, and to nearby metro stations of OTHER lines */
      for (const tr of TR.m2b.get(id) || []) {
        const bs = B.byCode.get(tr.bcode);
        if (!bs || !stopAllowed(tr.bcode)) continue;
        const wm = walkMinOf(tr.meters);
        const nwm = st.walkM + tr.meters;
        if (nwm > chainCap) continue;
        const nctx = walkCtx(veh, nwm);
        const nk = 'b' + tr.bcode + '|' + nctx;
        const g2 = g + cost(wm, 'walk');
        if (g2 < (best.get(nk) ?? Infinity)) {
          best.set(nk, g2);
          PREV.set(nk, { key:'b'+tr.bcode, t: t + wm, g:g2, ctx:nctx, prev:k, walkM:nwm, tr: st.tr,
            step: { mode:'walk', meters: tr.meters, min: wm, fromId: id,
              toSt: bs, toT:'bus' } });
          pq.push(g2, nk);
        }
      }
      for (const w of M2M_WALK.get(id) || []) {
        if (!m2mUseful(id, w.id)) continue;
        if (!RP.metro && !destSet.has('m' + w.id)) continue;
        const wm = walkMinOf(w.meters);
        const nwm = st.walkM + w.meters;
        if (nwm > chainCap) continue;
        const nctx = walkCtx(veh, nwm);
        const nk = 'm' + w.id + '|' + nctx;
        const g2 = g + cost(wm, 'walk') + 2;   // walk + station re-entry buffer
        if (g2 < (best.get(nk) ?? Infinity)) {
          best.set(nk, g2);
          PREV.set(nk, { key:'m'+w.id, t: t + wm, g:g2, ctx:nctx, prev:k, walkM:nwm, tr: st.tr,
            step: { mode:'walk', meters: w.meters, min: wm, fromId: id,
              toSt: M.byId.get(w.id), toT:'metro' } });
          pq.push(g2, nk);
        }
      }
    }
  }

  if (!fin) return null;
  return buildRoute(fin, startMin, dest, day, oName, dName);
}

/* terminus name of a timetable direction → «به سمت …» */
function towardsOf(dirKey, day, line) {
  const d = dirKey && TT[day] && TT[day][dirKey];
  if (d && d.ids.length) {
    const last = M.byId.get(d.ids[d.ids.length - 1]);
    if (last) return last.name;
  }
  const lbl = LINE_LABEL[line] || '';
  const m = lbl.match(/↔\s*(.+)\)?$/);
  return m ? m[1] : '';
}

/* ---- reconstruct & merge legs ---- */
function buildRoute(fin, startMin, dest, day, oName, dName) {
  const steps = [];
  let k = fin.stateKey;
  while (k) { const st = PREV.get(k); if (!st) break; steps.push(st); k = st.prev; }
  steps.reverse();

  const legs = [];
  let cur = null;
  const sameLeg = (L, s) =>
    s.mode === 'bus' ? (L.type === 'bus' && L.routeIdx === s.routeIdx) :
    s.mode === 'metro' ? (L.type === 'metro' && L.line === s.line && L.dirKey === s.dirKey &&
      /* same line, same direction, continuing from the last station */
      (!L.ids.length || L.ids[L.ids.length-1] === s.fromId)) :
    false;
  const walkFrom = s => {
    if (s.fromPoint) return { name: oName, kind: 'point' };
    if (s.fromCode != null) { const b = B.byCode.get(s.fromCode); return b ? { name: b.name, kind: 'bus', id: b.code } : null; }
    if (s.fromId != null) { const m = M.byId.get(s.fromId); return m ? { name: m.name, kind: 'metro', id: m.id } : null; }
    return null;
  };
  const walkTo = s => {
    if (s.toSt) return { name: s.toSt.name, kind: s.toT, id: s.toT === 'metro' ? s.toSt.id : s.toSt.code };
    return null;
  };
  function appendStop(leg, s) {
    if (s.mode === 'bus') {
      const a = B.byCode.get(s.fromCode), b = B.byCode.get(s.toCode);
      if (a && !leg.codes.length) { leg.codes.push(a.code); leg.stops.push(a.name); }
      if (b) { leg.codes.push(b.code); leg.stops.push(b.name); }
    } else {
      const a = M.byId.get(s.fromId), b = M.byId.get(s.toId);
      if (a && !leg.ids.length) { leg.ids.push(a.id); leg.stops.push(a.name); }
      if (b) { leg.ids.push(b.id); leg.stops.push(b.name); }
    }
  }

  for (const st of steps) {
    const s = st.step;
    if (!s || !s.mode) continue;

    if (s.mode === 'walk') {
      if (cur && cur.type === 'walk') {
        cur.min += s.min; cur.meters += s.meters;
      } else {
        cur = { type:'walk', min: s.min, meters: s.meters, from: walkFrom(s), to: walkTo(s) };
        legs.push(cur);
      }
      cur.to = walkTo(s) || cur.to;
      cur.endMin = st.t;
      continue;
    }
    if (cur && sameLeg(cur, s)) {
      cur.min += s.min; cur.endMin = st.t; cur.ride += s.min - s.wait;
      appendStop(cur, s);
    } else {
      cur = s.mode === 'bus'
        ? { type:'bus', routeIdx: s.routeIdx, min: s.min, depT: s.depT, wait: s.wait, ride: s.min - s.wait,
            stops: [], codes: [] }
        : { type:'metro', line: s.line, lineId: s.lineId, min: s.min, depT: s.depT, wait: s.wait, ride: s.min - s.wait,
            dirKey: s.dirKey, stops: [], ids: [] };
      appendStop(cur, s);
      cur.startMin = st.t - s.min;       // arrival at the boarding stop
      cur.endMin = st.t;
      legs.push(cur);
    }
  }
  /* egress walk to the destination point */
  if (fin.egress) {
    const e = fin.egress;
    if (cur && cur.type === 'walk') {
      cur.min += e.min;
      cur.meters = (cur.meters || 0) + e.meters;
      cur.to = { name: dName, kind: 'dest' };
    }
    else legs.push({ type:'walk', min: e.min, meters: e.meters, startMin: fin.endMin - e.min,
      endMin: fin.endMin,
      from: { name: e.st ? e.st.name : '', kind: e.t, id: e.st ? (e.t === 'metro' ? e.st.id : e.st.code) : null },
      to: { name: dName, kind: 'dest' } });
  }

  const endMin = fin.endMin;
  const totalMin = Math.round(endMin - startMin);
  let walkMeters = 0, walkMin = 0, vehicles = 0;
  for (const L of legs) {
    if (L.type === 'walk') { walkMeters += L.meters || 0; walkMin += L.min; }
    else vehicles++;
  }
  const segs = legs.map(L => ({ type: L.type, min: Math.max(2, Math.round(L.min)),
    color: L.type === 'metro' ? lineColor(L.line) : L.type === 'bus' ? '#f2b837' : '#6b7a9c' }));
  for (const L of legs) if (L.type === 'bus') {
    const r = DATA.bus.routes[L.routeIdx];
    if (r) { L.code = r[1]; L.dir = r[2]; L.orig = r[4]; L.dest = r[5]; L.brt = isBRT(L.routeIdx); }
  }
  for (const L of legs) if (L.type === 'metro') {
    L.color = lineColor(L.line);
    L.label = LINE_LABEL[L.line] || L.line;
    L.towards = towardsOf(L.dirKey, day, L.line);
    L.stations = (L.ids || []).map(id => M.byId.get(id)).filter(Boolean);
  }
  return { totalMin, endMin, startMin, legs, segs, walkMeters: Math.round(walkMeters),
    walkMin: Math.round(walkMin), transfers: Math.max(0, vehicles - 1) };
}

/* latest start time that still catches every vehicle of a fixed plan */
function latestDepartureOf(o) {
  let walkBefore = 0, rideBefore = 0, latest = Infinity, any = false;
  for (const L of o.legs) {
    if (L.type === 'walk') walkBefore += L.min;
    else {
      any = true;
      latest = Math.min(latest, L.depT - walkBefore - rideBefore);
      rideBefore += L.endMin - L.depT;
    }
  }
  return any ? Math.floor(latest) : Math.ceil(o.startMin);
}

/* every "<vehicle>@<stop>" a plan boards or passes while riding */
function vehSpans(o) {
  const out = [];
  for (const L of o.legs) {
    if (L.type === 'bus') {
      const vk = 'b' + L.routeIdx;
      for (let i = 0; i + 1 < L.codes.length; i++) out.push(vk + '@b' + L.codes[i]);
    } else if (L.type === 'metro') {
      const vk = 'm' + L.line;
      for (let i = 0; i + 1 < L.ids.length; i++) out.push(vk + '@m' + L.ids[i]);
    }
  }
  return out;
}

/* ---- user routing preferences (Settings view) ----
   strategy: 'fastest' | 'balanced' | 'shortest' (= least walking)
   modes:   { metro, bus, brt } booleans — vehicle filters.
   The PREFS object lives in main.js (persisted in localStorage); the router
   only mirrors it (setPrefs). NOTE: must stay `let RP` — main.js owns PREFS. */
let RP = { strategy: 'balanced', metro: true, bus: true, brt: true };
function setPrefs(p) {
  RP = p;
  STOP_CLASSES.clear();   // boardability of a stop depends on the mode switches
}
window.__TY.setPrefs = setPrefs;

/* filter gate: can the rider board this vehicle at all? */
function vehAllowed(kind, routeIdx) {
  if (kind === 'metro') return RP.metro;
  if (kind === 'bus') return routeIdx != null ? (isBRT(routeIdx) ? RP.brt : RP.bus) : (RP.bus || RP.brt);
  return true;
}
/* stop → route classes: a stop is boardable when ANY route through it is allowed */
const STOP_CLASSES = new Map();
function stopAllowed(code) {
  if (STOP_CLASSES.has(code)) return STOP_CLASSES.get(code);
  const es = B.edges.get(code) || [];
  const ok = es.some(e => vehAllowed('bus', e.routeIdx));
  STOP_CLASSES.set(code, ok);
  return ok;
}

/* strategy → planner passes (mode + transferPenalty). The first pass is the
   strategy's own recommendation; the rest supply alternatives. */
function strategyModes() {
  switch (RP.strategy) {
    case 'fastest':
      return [ { key:'fastest' }, { key:'fastest', penalty: 14 }, { key:'least_transfers' } ];
    case 'shortest':      /* کمترین پیاده‌روی */
      return [ { key:'least_walk' }, { key:'least_transfers' }, { key:'fastest' } ];
    default:              /* بهینه */
      return [ { key:'fastest' }, { key:'least_transfers' }, { key:'metro_first' },
               { key:'least_walk' }, { key:'fastest', penalty: 26 } ];
  }
}

/* labels come from measured properties of the options, never from the pass name.
   Exactly one option is «the recommendation»: the best product of the strategy's
   own (first) pass. Each descriptive label is used once; the rest are numbered
   alternatives so two chips can never read the same. */
function labelOptions(options, primaryTag) {
  const opts = options.filter(o => o.tag !== 'walk');
  if (!opts.length) {
    for (const o of options) { o.label = 'پیاده‌روی مستقیم'; o.recommended = false; }
    return;
  }
  const best = f => opts.reduce((a, o) => (!a || f(o) < f(a) ? o : a), null);
  const fastest = best(o => o.totalMin);
  const pickIf = (f, ok) => best(o => f(o) + (ok(o) ? 0 : 1e9));
  const lessWalk = o => o.walkMeters <= fastest.walkMeters - 100;
  const fewerXfer = o => o.transfers < fastest.transfers;
  const metroOnly = o => o.legs.every(l => l.type !== 'bus');
  const anyBus = opts.some(o => o.legs.some(l => l.type === 'bus'));
  const leastWalk = pickIf(o => o.walkMeters, lessWalk);
  const leastXfer = pickIf(o => o.transfers, fewerXfer);
  const used = new Set();
  let alt = 0;
  const altLabel = () => { alt++; return alt === 1 ? 'مسیر جایگزین' : 'مسیر جایگزین ' + alt; };
  for (const o of options) {
    if (o.tag === 'walk') { o.label = 'پیاده‌روی مستقیم'; o.recommended = false; continue; }
    let label;
    if (o === fastest) label = 'سریع‌ترین';
    else if (o === leastWalk && lessWalk(o)) label = 'کمترین پیاده‌روی';
    else if (o === leastXfer && fewerXfer(o)) label = 'کمترین تعویض';
    else if (metroOnly(o) && anyBus) label = 'فقط مترو';
    else label = altLabel();
    if (used.has(label)) label = altLabel();
    used.add(label);
    o.label = label;
    o.recommended = false;
  }
  const own = opts.filter(o => o.tag === primaryTag);
  (own[0] || opts[0]).recommended = true;
}

/* ---- multi-option planning ---- */
function walkOption(origin, dest, startMin) {
  const d = hav(origin.lat, origin.lon, dest.lat, dest.lon);
  const wm = walkMinOf(d);
  return { tag:'walk', label:'پیاده‌روی مستقیم', totalMin: Math.round(wm),
    endMin: startMin + wm, startMin, transfers: 0, walkMeters: Math.round(d),
    walkMin: Math.round(wm), legs: [{ type:'walk', min: wm, meters: d, startMin, endMin: startMin + wm,
      from: { name: origin.name || 'موقعیت شما', kind:'point' }, to: { name: dest.name || 'مقصد', kind:'dest' } }],
    segs: [{ type:'walk', min: Math.round(wm), color:'#6b7a9c' }] };
}

/* اجرای مرحله‌به‌مرحلهٔ همهٔ گذرها: هر بار step() یک گذار Dijkstra انجام می‌دهد. رابط کاربری
   بین دو گام به مرورگر فرصت نقاشی می‌دهد (دکمهٔ «در حال محاسبه» و اسکرول روان می‌ماند). */
function optionRunner(origin, dest, opts) {
  opts = opts || {};
  const options = [], seen = new Set();
  let walkOnly = null;
  if (origin.kind === 'point' && dest.kind === 'point') {
    const d = hav(origin.lat, origin.lon, dest.lat, dest.lon);
    if (d <= 2600) { walkOnly = walkOption(origin, dest, opts.startMin); options.push(walkOnly); }
  }
  const modes = strategyModes();
  const runPass = (m, block) => {
    const o2 = Object.assign({}, opts, { mode: m.key });
    if (m.penalty != null) o2.transferPenalty = m.penalty;
    if (block) o2.block = block;
    const r = planRoute(origin, dest, o2);
    if (!r) return null;
    const sig = r.legs.filter(l => l.type !== 'walk')
      .map(l => l.type + ':' + (l.type === 'bus' ? l.routeIdx : l.line)).join('>');
    if (!sig) {                      // no vehicle at all → genuine walk-only route
      if (!walkOnly) {
        walkOnly = r; walkOnly.tag = 'walk'; walkOnly.label = 'پیاده‌روی مستقیم';
        options.push(walkOnly);
      }
      return null;
    }
    if (seen.has(sig)) return null;
    seen.add(sig);
    r.tag = m.key;
    options.push(r);
    return r;
  };
  let pass = 0, extra = 0, extraOpen = true, primaryFailed = false;
  return {
    /* true = گام دیگری باقی است */
    step() {
      if (pass < modes.length) {
        if (!runPass(modes[pass]) && pass === 0) primaryFailed = true;
        pass++;
        return true;
      }
      /* کمتر از سه گزینهٔ وسیله‌دار → مسیرهایی که وسیلهٔ دیگری سوار می‌شوند */
      if (extraOpen && options.filter(o => o.tag !== 'walk').length < 3 && extra < 2) {
        const block = new Set();
        for (const o of options) for (const s of vehSpans(o)) block.add(s);
        if (!block.size || !runPass({ key: 'fastest' }, block)) extraOpen = false;
        else extra++;
        return extraOpen;
      }
      return false;
    },
    finish() {
      labelOptions(options, modes[0].key);
      /* an alternative far slower than the best trip is noise, not a choice */
      const veh = options.filter(o => o.tag !== 'walk');
      if (veh.length > 1) {
        const best = Math.min(...veh.map(o => o.totalMin));
        const kept = veh.filter(o => o.recommended || o.totalMin <= best * 1.5 + 10);
        for (let i = options.length - 1; i >= 0; i--)
          if (options[i].tag !== 'walk' && !kept.includes(options[i])) options.splice(i, 1);
      }
      options.sort((a, b) => (b.recommended ? 1 : 0) - (a.recommended ? 1 : 0) || a.totalMin - b.totalMin);
      const hasVehicle = options.some(o => o.tag !== 'walk');
      return { options: options.slice(0, 5), noService: primaryFailed && !hasVehicle };
    },
  };
}

function planAll(origin, dest, opts) {
  const r = optionRunner(origin, dest, opts);
  while (r.step()) { /* run synchronously */ }
  return r.finish();
}

/* timetable direction keys of a metro line (cached per day) */
const DIR_KEYS = {};
function dirKeysOf(lineName, day) {
  const ck = day + '|' + lineName;
  if (DIR_KEYS[ck]) return DIR_KEYS[ck];
  const pre = lineName + '_', out = [];
  for (const key in (TT[day] || {})) if (key.startsWith(pre)) out.push(key);
  DIR_KEYS[ck] = out;
  return out;
}

/* first and last boarding time of any allowed vehicle near a point (minutes of day) */
function serviceWindowNear(pt, day) {
  let first = Infinity, last = -Infinity;
  if (RP.metro) for (const x of nearby(pt.lat, pt.lon, SET.radius, 'metro')) {
    for (const lid of x.s.lines || []) {
      const line = LID2LINE.get(lid);
      if (!line) continue;
      for (const key of dirKeysOf(line.name, day)) {
        const d = TT[day][key], ia = d.ids.indexOf(x.s.id), dep = d.dep[ia];
        if (ia < 0 || !dep || !dep.length) continue;
        first = Math.min(first, dep[0][0]);
        last = Math.max(last, dep[dep.length - 1][0]);
      }
    }
  }
  if (RP.bus || RP.brt) for (const x of nearby(pt.lat, pt.lon, SET.radius, 'bus')) {
    for (const e of B.edges.get(x.s.code) || []) {
      if (!vehAllowed('bus', e.routeIdx)) continue;
      const tt = (BTT.get(e.routeIdx) || {})[day] || BTT_DEFAULT;
      const offs = (B.ROFF.get(e.routeIdx) || new Map()).get(x.s.code) || 0;
      first = Math.min(first, tt.first + offs);
      last = Math.max(last, tt.last - offs);
    }
  }
  return first === Infinity ? null : { first: Math.round(first), last: Math.round(last) };
}

window.__TY.planRoute = planRoute;
window.__TY.planAll = planAll;
window.__TY.optionRunner = optionRunner;
window.__TY.latestDepartureOf = latestDepartureOf;
window.__TY.vehSpans = vehSpans;
window.__TY.serviceWindowNear = serviceWindowNear;
window.__TY.strategyModes = strategyModes;
window.__TY.getPREFS = () => Object.assign({}, PREFS);
