import { KIND, threadAt } from "./nebula.js";
import { CODE } from "./orbits.js";
import { along, liesAt, seenBy } from "./space.js";
import { HUES, LINE, SPOT } from "./light.js";
import { SOFT, STARS, TONE, washOf } from "./shade.js";

const TURN = 2 * Math.PI, SPRITE = 128, REACH = 4, SOON = 160, SELDOM = 500, SLOW = 12, ROUGH = 5, GLOW = { waiting: 0.1, ready: 0.12, doing: 0.62, verify: 0.45, landing: 0.45, held: 0.45, done: 0.2, lead: 0.6 };

/** The same sky with the plain means of a canvas, for a browser without WebGL: every star is a picture that is made once, and the gas behind them is made anew only when the camera has come to rest elsewhere. */
export function flat(canvas) {
  const ctx = canvas.getContext("2d"), sprites = new Map(), ground = document.createElement("canvas");
  let groundOf = "", leanedTo = "", grownTo = "", changed = 0, painted = 0, took = 0, isRough = false;
  const rgb = (tones, i, alpha = 1) => `rgb(${[0, 1, 2].map((c) => Math.round(255 * tones[3 * i + c])).join(" ")} / ${alpha})`;
  const circle = (to, x, y, r) => { to.beginPath(); to.arc(x, y, Math.max(0, r), 0, TURN); };
  function sprite(name, tones, isDark) {
    const key = [name, isDark, tones[0], tones[3 * TONE.ai], tones[3 * TONE.good]].join();
    if (sprites.has(key)) return sprites.get(key);
    const own = Object.assign(document.createElement("canvas"), { width: SPRITE, height: SPRITE }), to = own.getContext("2d"), mid = SPRITE / 2, r = mid / REACH, [main, next] = HUES[name].map((hue) => TONE[hue]);
    const halo = to.createRadialGradient(mid, mid, 0.6 * r, mid, mid, mid), glow = GLOW[name] * (isDark ? 1 : 0.5);
    for (const [at, part] of [[0, 1], [0.2, 0.55], [0.45, 0.2], [0.75, 0.05], [1, 0]]) halo.addColorStop(at, rgb(tones, main, glow * part));
    to.fillStyle = halo;
    to.fillRect(0, 0, SPRITE, SPRITE);
    if (name === "ready") { circle(to, mid, mid, 0.84 * r); to.lineWidth = 0.32 * r; to.strokeStyle = rgb(tones, main); to.stroke(); }
    else {
      const body = to.createRadialGradient(mid, mid, 0, mid, mid, r * (name === "waiting" ? 1.3 : 1));
      if (isDark && name !== "waiting") body.addColorStop(0, "white");
      if (name === "verify" || name === "landing") body.addColorStop(name === "verify" ? 0.45 : 0.72, rgb(tones, next));
      body.addColorStop(name === "waiting" ? 0 : 0.86, rgb(tones, main, name === "waiting" ? 0.7 : 1));
      body.addColorStop(1, rgb(tones, main, name === "waiting" ? 0 : 0.9));
      circle(to, mid, mid, r * (name === "waiting" ? 1.3 : 1));
      to.fillStyle = body;
      to.fill();
    }
    sprites.set(key, own);
    return own;
  }
  const cloudy = (tones) => "rgb(" + [0, 1, 2].map((c) => Math.round(255 * tones[3 * TONE.ai + c] * [0.4, 0.62, 0.95][c])).join(" ") + ")";
  /** One soft cloud of each kind, made once. */
  function cloud(kind, tones, isDark) {
    const key = ["cloud", kind, isDark, tones[3 * TONE.ai], tones[3 * TONE.good]].join();
    if (sprites.has(key)) return sprites.get(key);
    const own = Object.assign(document.createElement("canvas"), { width: 64, height: 64 }), to = own.getContext("2d"), light = to.createRadialGradient(32, 32, 0, 32, 32, 32), mixed = (tone, other, share) => "rgb(" + [0, 1, 2].map((c) => Math.round(255 * (tones[3 * tone + c] * (1 - share) + other[c] * share))).join(" ") + " / ";
    // blue and gold laid over each other would be green: on a dark ground the blue is deep and the gold rusty
    const hue = kind === KIND.old ? (isDark ? mixed(TONE.good, [0.8, 0.45, 0.25], 0.4) : mixed(TONE.good, [0.95, 0.6, 0.3], 0.4)) : kind === KIND.dust ? (isDark ? mixed(TONE.ground, [0, 0, 0], 0.35) : mixed(TONE.soft, [0.5, 0.35, 0.2], 0.5)) : isDark ? mixed(TONE.ai, [0.05, 0.2, 0.55], 0.62) : "rgb(" + washOf([0, 1, 2].map((c) => 0.9 * tones[3 * TONE.ai + c] + 0.1)).map((c) => Math.round(255 * c)).join(" ") + " / ";
    for (const [at, part] of [[0, 1], [0.35, 0.6], [0.7, 0.14], [1, 0]]) light.addColorStop(at, hue + part + ")");
    to.fillStyle = light;
    to.fillRect(0, 0, 64, 64);
    sprites.set(key, own);
    return own;
  }
  /**
   * The same points of light as in ground.js. Where all of them take long, only some are drawn while the camera flies, and all when it has come to rest; while the eye only leans aside, or a galaxy grows, they are drawn
   * anew now and then, in steps that one doesn't see.
   */
  function gas({ width, height, eye, glow, web, fields, tones, isDark, frame, now, view: { still } }) {
    const large = still.f / (still.z - still.near), steps = (...values) => values.map((value) => Math.round(value / 3)), key = [width, height, isDark, tones[0], glow.count, (100 * Math.log(large)).toFixed(), still.near.toFixed(), ...steps(still.x * large, still.y * large)].join();
    const leans = steps(eye.cx, eye.cy).join(), grown = fields[3].slice(0, 256).map((n) => Math.round(4 * n)).join(), isNew = key !== groundOf, isDue = (now - painted) * 1000 > SELDOM, isSlow = took > SLOW;
    if (isNew) changed = now;
    if (!isNew && !(isRough && (now - changed) * 1000 > SOON) && !(leans !== leanedTo && (isDue || !isSlow)) && !(grown !== grownTo && isDue)) return;
    [groundOf, leanedTo, grownTo, painted, isRough] = [key, leans, grown, now, isNew && isSlow];
    const began = performance.now();
    Object.assign(ground, { width, height });
    const to = ground.getContext("2d"), step = 8 * (isRough ? ROUGH : 1), rows = web.rows, spotOf = (place) => { const [x, y, z, spin] = fields[0].subarray(4 * place, 4 * place + 4), [shown, grain, , count] = fields[3].subarray(4 * place, 4 * place + 4); return { x, y, z, spin, grain, shown, count, lean: fields[1].subarray(4 * place, 4 * place + 4) }; }, spots = new Map();
    const place = (d, i) => {
      const home = d[i + 5];
      if (home >= 0) { if (!spots.has(home)) spots.set(home, spotOf(home)); const spot = spots.get(home); return d[i + 3] > spot.count ? undefined : [...liesAt(spot, [d[i], d[i + 1], d[i + 2]]), spot.grain, spot.shown]; }
      if (home > -900) { const n = 4 * (-1 - home), t = Math.min(1, Math.max(0, d[i])), at = threadAt(rows, n / 4, t, d[i + 3]), wide = 1.4 * rows[3][n + 3] * d[i + 1] * Math.min(1, 8 * t, 8 * (1 - t)); return [at[0] + wide * Math.cos(d[i + 2]), at[1] + wide * Math.sin(d[i + 2]), at[2], 1, rows[0][n + 3]]; }
      return home > -1900 ? [d[i], d[i + 1], d[i + 2], 1, 1] : undefined;
    };
    to.globalCompositeOperation = isDark ? "lighter" : "source-over";
    to.strokeStyle = isDark ? cloudy(tones) : rgb(tones, TONE.soft); // on paper the line of a pen
    for (let i = 0; i < glow.threads.length; i += step) {
      const [n, thread, , bright] = glow.threads.subarray(i, i + 4), points = Array.from({ length: 25 }, (_, k) => seenBy(eye, ...threadAt(rows, n, k / 24, thread)));
      if (points.some(([, , large]) => !large)) continue;
      to.lineWidth = Math.min(3, 1.3 * points[12][2] ** 0.5);
      for (let k = 0; k < 24; k++) { // bright here and lost there, as gas is
        to.globalAlpha = bright * (isDark ? 0.42 : 0.3) * (0.35 + 0.65 * Math.sin(0.7 * k + 9 * glow.threads[i + 4]) ** 2) * Math.min(1, k / 3, (24 - k) / 3);
        to.beginPath();
        to.moveTo(points[k][0], points[k][1]);
        to.lineTo(points[k + 1][0], points[k + 1][1]);
        to.stroke();
      }
    }
    for (let i = 0; i < glow.puffs.length; i += step) {
      const at = place(glow.puffs, i);
      if (!at) continue;
      const [x, y, large] = seenBy(eye, at[0], at[1], at[2]), kind = glow.puffs[i + 6], r = 1.15 * glow.puffs[i + 4] * at[3] * large;
      if (!large || r < 0.7 || r > height || x < -r || y < -r || x > width + r || y > height + r) continue;
      if (kind === KIND.dust && isDark) to.globalCompositeOperation = "source-over";
      const near = Math.min(1, Math.max(0, (at[3] * large - 6) / 60)); // from near the clouds would lie over each other
      to.globalAlpha = Math.min(1, (isRough ? 2 : 1) * at[4] * (1 - 0.7 * near) * (kind === KIND.dust ? (isDark ? 0.16 : 0.045) : kind >= KIND.thread ? 0.05 : isDark ? (kind === KIND.old ? 0.07 : 0.10) : kind === KIND.old ? 0.03 : 0.07));
      to.drawImage(cloud(kind > KIND.dust ? KIND.gas : kind, tones, isDark), x - r, y - r, 2 * r, 2 * r);
      if (kind === KIND.dust && isDark) to.globalCompositeOperation = "lighter";
    }
    const cold = rgb(tones, TONE.ai), warm = rgb(tones, TONE.good);
    for (let i = 0; i < glow.specks.length; i += step) {
      const at = place(glow.specks, i);
      if (!at) continue;
      const [x, y, large] = seenBy(eye, at[0], at[1], at[2]), bright = glow.specks[i + 4], size = 0.6 + 0.8 * bright;
      if (!large || x < 0 || y < 0 || x > width || y > height) continue;
      to.globalAlpha = Math.min(1, at[4]) * (0.14 + 0.6 * bright);
      to.fillStyle = glow.specks[i + 6] === KIND.old ? warm : cold;
      to.fillRect(x, y, size, size);
    }
    // it ends softly where the lists and the band begin
    to.globalAlpha = 1;
    to.globalCompositeOperation = "destination-in";
    for (const [x, y, right, foot] of [...(frame[2] < width ? [[frame[2] - 200, 0, frame[2], 0]] : []), [0, height - 100, 0, height - 4]]) {
      const end = to.createLinearGradient(x, y, right, foot);
      end.addColorStop(0, "#000");
      end.addColorStop(1, "#0000");
      to.fillStyle = end;
      to.fillRect(0, 0, width, height);
    }
    to.globalCompositeOperation = "source-over";
    if (!isRough) took = performance.now() - began;
  }
  const lines = ({ data, length }, tones, { f, cx, cy }) => {
    for (let i = 0; i < length; i += 20) {
      const [from, to, width, tone, kind, alpha, seed, broad] = data.subarray(i + 12, i + 20), way = { points: data.subarray(i, i + 12), seed, broad, f, cx, cy };
      ctx.strokeStyle = rgb(tones, tone);
      ctx.globalAlpha = Math.min(1, alpha * (kind >= LINE.flow ? 0.7 : 1));
      ctx.lineWidth = width;
      ctx.beginPath();
      for (let step = 0; step <= 24; step++) ctx.lineTo(...along(way, from + ((to - from) * step) / 24).slice(0, 2));
      ctx.stroke();
    }
  };
  /** Where the sky ends everything in it fades together, as in light.js. */
  function veil({ width, height, ends: [right, foot, top] }, dots) {
    ctx.setTransform(dots, 0, 0, dots, 0, 0);
    ctx.globalCompositeOperation = "destination-out";
    for (const [x, y, x2, y2, ...box] of [[right - SOFT, 0, right, 0, right - SOFT, 0, width, height], [0, foot - SOFT, 0, foot, 0, foot - SOFT, width, height], [0, top + SOFT, 0, top, 0, 0, width, top + SOFT]]) {
      const end = ctx.createLinearGradient(x, y, x2, y2);
      end.addColorStop(0, "#0000");
      end.addColorStop(1, "#000");
      ctx.fillStyle = end;
      if (box[0] < width && box[1] < height && box[3] > 0) ctx.fillRect(...box);
    }
    ctx.globalCompositeOperation = "source-over";
  }
  return {
    paint(sky) {
      const { width, height, eye, beads, orbits, view, second, tones, isDark, dim, star, planet } = sky, dots = canvas.width / width;
      gas(sky);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(ground, 0, 0, canvas.width, canvas.height);
      ctx.setTransform(dots, 0, 0, dots, 0, 0);
      lines(sky.lines, tones, eye);
      const far = [];
      for (let i = 0; i < beads.count; i++) {
        const alpha = view.shown(beads.placeIn(i)), own = beads.radiusOf(i, view);
        if (own && alpha && STARS[beads.stateOf(i)] !== "gone") far.push([i, alpha, own, ...beads.placeOf(i, view)]);
      }
      if (view.cam.k > 1.5) far.sort((a, b) => a[5] - b[5]); // from near one sees what lies before what
      for (const [i, alpha, own_, sx, sy, sz] of far) {
        const name = STARS[beads.stateOf(i)], [x, y, large] = seenBy(eye, sx, sy, sz), r = own_ * large * REACH;
        if (!large || x < -r || y < -r || x > width + r || y > height + r) continue;
        ctx.globalAlpha = alpha * (beads.isLit(i) ? 1 : 1 - 0.74 * dim) * (name === "done" ? 0.66 + 0.34 * Math.max(0, beads.doneAt(i) / Math.max(1, second)) ** 2 : 1);
        ctx.drawImage(sprite(name, tones, isDark), x - r, y - r, 2 * r, 2 * r);
        const own = r / REACH;
        ctx.strokeStyle = rgb(tones, TONE.raised, 0.55);
        ctx.lineWidth = 0.05 * own;
        if (own > 14) for (let ring = 0; ring < beads.ringsOf(i); ring++) { circle(ctx, x, y, own * (0.87 - 0.115 * ring)); ctx.stroke(); }
        if (i === star) { circle(ctx, x, y, 1.5 * (r / REACH) + 3); ctx.lineWidth = 1.2; ctx.strokeStyle = rgb(tones, TONE.ink); ctx.stroke(); }
      }
      for (const one of orbits.all) {
        if (one.from > second || (one.isShadow && !one.isThere) || (one.task && !view.scene.bodies.has(one.task))) continue;
        const [x, y, large] = seenBy(eye, ...orbits.place(one, view)), row = 16 * one.index, sunny = view.sizes[2] * large, r = 0.6 * Math.max(sunny, 0.6) ** 0.74 * (one.code ? 1.1 : 0.75);
        if (!large) continue;
        ctx.globalAlpha = view.shown(one.place) * (orbits.rows.data[row + 12] ? 1 : 1 - 0.78 * dim) * (one.code ? 1 : 0.65);
        ctx.fillStyle = ctx.strokeStyle = rgb(tones, orbits.rows.data[row + 8]);
        circle(ctx, x, y, r);
        if (one.isShadow) { ctx.lineWidth = 0.35 * r; ctx.stroke(); } else ctx.fill();
        if (one.code !== CODE.rest && one.code !== CODE.idle || one.index === planet) { circle(ctx, x, y, r + 2); ctx.lineWidth = 1.2; ctx.strokeStyle = rgb(tones, one.code === CODE.helps ? TONE.bad : one.code === CODE.waits ? TONE.warn : one.code === CODE.visit ? TONE.good : TONE.ai, 0.7); ctx.stroke(); }
      }
      const { data, length } = sky.spots;
      for (let i = 0; i < length; i += 8) {
        const [x, y, r, kind, tone, alpha, wide] = data.subarray(i, i + 7);
        ctx.fillStyle = ctx.strokeStyle = rgb(tones, tone);
        ctx.globalAlpha = Math.min(1, alpha) * (kind === SPOT.glow ? 0.35 : 1);
        circle(ctx, x, y, kind === SPOT.glow ? 0.5 * r : r);
        if (kind === SPOT.ring) { ctx.lineWidth = 2 * wide; ctx.stroke(); } else ctx.fill();
      }
      ctx.globalAlpha = 1;
      veil(sky, dots);
    },
    end() {},
  };
}
