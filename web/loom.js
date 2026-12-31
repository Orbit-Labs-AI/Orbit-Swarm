import { HASTE } from "./streams.js";
import { secondAt } from "./course.js";

export const LANES = 64;
export const COLORS = ["ink", "soft", "ai", "good", "warn", "bad", "gold", "line", "ground"];
const SLOTS = 40, ARC = 12, FINE = [10, 9], ROUGH = [3, 2], LONG = [8, 24], RECENT = 6000;

/** Time and place as in course.js. */
const HEAD = `#version 300 es
precision highp float;
uniform vec2 size; uniform float reed, rate, now, end, dots, thick; uniform float laneAt[${LANES}]; uniform bool isNear; uniform vec4 slots[${SLOTS}]; uniform vec3 colors[${COLORS.length}];
float along(float t) { return reed - rate * (now - t); }
float timeAt(float x) { return now - (reed - x) / rate; }
vec2 place(float x, float slot, float off, float lane) { vec4 s = slots[int(slot)]; return vec2(x, s.x + (isNear ? laneAt[int(lane)] : off) * s.y); }
vec4 onto(vec2 p) { return vec4(p.x / size.x * 2.0 - 1.0, 1.0 - p.y / size.y * 2.0, 0.0, 1.0); }
const vec4 NOWHERE = vec4(2.0, 2.0, 0.0, 1.0);`;
const STROKE = `#version 300 es
precision highp float;
in float side; in float half_; in vec4 tint; out vec4 color;
void main() {
  float a = tint.a * clamp(half_ + 0.5 - abs(side), 0.0, 1.0); color = vec4(tint.rgb * a, a);
}`;
/** Widens a line to both sides; what is thinner than a dot gets paler instead. */
const WIDEN = `
out float side; out float half_; out vec4 tint;
void stroke(vec2 p, vec2 ahead, float width, vec4 paint) {
  vec2 way = ahead - p; float length_ = max(1e-4, length(way)); vec2 across = vec2(-way.y, way.x) / length_;
  float w = width * dots, edge = float(gl_VertexID % 2) * 2.0 - 1.0; half_ = max(1.0, w) * 0.5;
  side = edge * (half_ + 1.0); tint = vec4(paint.rgb, paint.a * min(1.0, w));
  gl_Position = onto(p + across * side / dots);
}`;
const PROGRAMS = {
  threads: [`${HEAD}${WIDEN}
layout(location=0) in vec4 span; layout(location=1) in vec4 look; layout(location=2) in float lane;
uniform float lit, chosen[32]; uniform int count; uniform ivec2 steps;
vec2 at(float x) { float past = max(0.0, timeAt(x) - span.x), away = span.z - span.w; return place(x, look.x, span.w + (away + (look.w + ${HASTE.toFixed(6)} * away) * past) * exp(-${HASTE.toFixed(6)} * past), lane); }
void main() {
  float until = min(span.y, end), first = along(span.x), last = along(until); vec4 own = slots[int(look.x)];
  if (span.x >= until || last < -8.0 || own.z < 0.01) { gl_Position = NOWHERE; return; }
  int i = gl_VertexID / 2; float turn = along(min(span.x + 420.0, until));
  float x = i <= steps.x ? mix(first, turn, float(i) / float(steps.x)) : mix(turn, last, float(i - steps.x) / float(steps.y));
  bool works = look.y < 0.5, matches = look.z == lit;
  for (int j = 1; j < count; ++j) if (chosen[j] == look.z) matches = true;
  vec3 base = look.y > 3.5 ? colors[3] : look.y > 2.5 ? colors[5] : look.y > 1.5 ? colors[4] : works ? (look.x < 0.5 ? colors[6] : colors[0]) : colors[1];
  float a = works ? 0.35 : 0.285, w = (works ? 1.23 : 0.725) * thick;
  if (look.y > 3.5) { a = look.y > 4.5 ? 1.0 : 0.75; w = 1.23 * thick; }
  if (matches) { a = 1.0; w = max(w * 1.8, 2.6); base = colors[2]; } else if (lit >= 0.0) a *= 0.33;
  stroke(at(x), at(x + 0.6), w, vec4(base, a * own.z));
}`, STROKE],
  /** How wide a bundle is, as a shape of its own: where threads are finer than a dot it says what they can't. */
  swell: [`${HEAD}
layout(location=0) in vec4 part; layout(location=1) in float slot;
uniform float solid; out float across_; out vec4 tint;
void main() {
  bool isEnd = gl_VertexID > 1; vec4 own = slots[int(slot)]; float x = along(isEnd ? part.y : part.x), n = isEnd ? part.w : part.z; across_ = (float(gl_VertexID % 2) * 2.0 - 1.0) * 2.6;
  float wide = 0.6 + n * own.y * 0.5, much = n / (n + 5.0); tint = vec4(slot < 0.5 ? colors[6] : mix(colors[2], colors[0], 0.62), solid * own.z * (0.1 + 1.1 * much) * min(1.0, n * 2.0));
  gl_Position = onto(place(x, slot, 0.0, 0.0) + vec2(0.0, across_ * wide));
}`, `#version 300 es
precision highp float; uniform float shine; in float across_; in vec4 tint; out vec4 color;
void main() { float a = tint.a * (0.72 * exp(-1.1 * across_ * across_) + 0.28 * exp(-9.0 * across_ * across_)); color = vec4(tint.rgb * a, a * (1.0 - shine)); }`],
  weft: [`${HEAD}${WIDEN}
layout(location=0) in vec4 from; layout(location=1) in vec4 to; layout(location=2) in vec2 lane;
uniform float lit; uniform float faint;
void main() {
  float x = along(from.x); vec4 a = slots[int(from.y)], b = slots[int(to.x)];
  if (from.x > now || x < -4.0 || max(a.z, b.z) < 0.01) { gl_Position = NOWHERE; return; }
  vec2 p = place(x, from.y, from.z, lane.x), q = place(x, to.x, to.y, lane.y); float away = to.x < from.y ? -10.0 : 10.0;
  if (isNear && b.z < 0.5) q = p + vec2(0.0, away); else if (isNear && a.z < 0.5) p = q - vec2(0.0, away);
  vec2 m = vec2(x - min(10.0, abs(p.y - q.y) * 0.05), (p.y + q.y) * 0.5);
  float e = float(gl_VertexID / 2) / ${ARC}.0, f = e + 0.02;
  vec2 c = mix(mix(p, m, e), mix(m, q, e), e), d = mix(mix(p, m, f), mix(m, q, f), f);
  float kind = to.z; vec3 base = kind > 1.5 ? colors[6] : kind > 0.5 ? colors[4] : colors[1];
  float seen = 0.1 * faint;
  if (lit >= 0.0) seen = (abs(from.w - lit) < 0.5 || abs(to.w - lit) < 0.5) ? 0.75 : seen * 0.3;
  stroke(c, d, lit >= 0.0 && seen > 0.7 ? 1.1 : 0.7, vec4(base, seen * max(a.z, b.z)));
}`, STROKE],
  knots: [`${HEAD}
layout(location=0) in vec4 knot; layout(location=1) in vec2 look;
out vec2 spot; out float r; out vec4 tint; flat out int shape;
void main() {
  float x = along(knot.x); vec4 own = slots[int(knot.y)]; bool broke = look.x == 1.0;
  if (knot.x > now || x < -4.0 || own.z < 0.01 || look.x > 1.5 || (knot.w < 0.0 && isNear)) { gl_Position = NOWHERE; return; }
  vec2 corner = vec2(float(gl_VertexID % 2), float(gl_VertexID / 2)) * 2.0 - 1.0;
  r = 1.385 * mix(1.0, thick, 0.55) * dots * (broke ? 1.2 : 2.3 * look.y); shape = broke ? 3 : 4;
  spot = corner * (r + 1.5); tint = vec4(colors[broke ? 5 : 3], 0.8 * own.z);
  gl_Position = onto(place(x, knot.y, knot.z, knot.w) + spot / dots);
}`, null],
  dots: [`${HEAD}
layout(location=0) in vec4 dot_; layout(location=1) in vec2 paint;
out vec2 spot; out float r; out vec4 tint; flat out int shape;
void main() {
  vec2 corner = vec2(float(gl_VertexID % 2), float(gl_VertexID / 2)) * 2.0 - 1.0; r = dot_.z * dots; shape = int(dot_.w);
  spot = corner * (r + 1.5); tint = vec4(colors[int(paint.x)], paint.y); gl_Position = onto(dot_.xy + spot / dots);
}`, null],
};
/** A disc (0), a glow (1), a diamond (3) or a star (4), which has a halo at night. Light adds up on a dark ground. */
const SPOT = `#version 300 es
precision highp float;
uniform float shine; uniform float dots; in vec2 spot; in float r; in vec4 tint; flat in int shape; out vec4 color;
void main() {
  float d = length(spot), a = tint.a;
  if (shape == 1) { float e = clamp(1.0 - d / r, 0.0, 1.0); a *= e * e * e; color = vec4(tint.rgb * a, a * (1.0 - shine)); return; }
  if (shape == 4) {
    float core = clamp(r * 0.4 - d + 0.5, 0.0, 1.0), e = clamp(1.0 - d / r, 0.0, 1.0), halo = shine * 0.4 * e * e * e;
    vec3 light_ = mix(tint.rgb, vec3(1.0), 0.45 * core * shine); a *= max(core, halo); color = vec4(light_ * a, a * (1.0 - 0.8 * shine)); return;
  }
  if (shape == 3) a *= clamp(r - abs(spot.x) - abs(spot.y) + 0.5, 0.0, 1.0); else a *= clamp(r - d + 0.5, 0.0, 1.0);
  color = vec4(tint.rgb * a, a);
}`;
PROGRAMS.knots[1] = PROGRAMS.dots[1] = SPOT;
const WHOLE = [`#version 300 es
out vec2 at; void main() { at = vec2(float(gl_VertexID % 2), float(gl_VertexID / 2)) * 2.0; gl_Position = vec4(at * 2.0 - 1.0, 0.0, 1.0); }`, `#version 300 es
precision highp float; uniform sampler2D cloth; uniform float hand; in vec2 at; out vec4 color; void main() { color = texture(cloth, at) * (at.x > hand ? 0.34 : 1.0); }`];

/** Rows of numbers for the graphics card, WIDE numbers each. They are written on at their end, and only what is new is sent. */
class Store {
  constructor(gl, parts) { const wide = parts.reduce((a, b) => a + b, 0); Object.assign(this, { gl, parts, wide, n: 0, rows: new Float32Array(64 * wide), buffer: gl.createBuffer(), form: gl.createVertexArray() }); gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer); gl.bufferData(gl.ARRAY_BUFFER, this.rows, gl.DYNAMIC_DRAW); }
  /** DATA are the rows from the row FROM to the end. */
  put(data, from = 0) {
    const { gl, wide } = this, n = from + data.length / wide;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    if (n * wide > this.rows.length) {
      const more = new Float32Array(Math.ceil(n * 1.5) * wide);
      more.set(this.rows.subarray(0, from * wide));
      more.set(data, from * wide);
      this.rows = more;
      gl.bufferData(gl.ARRAY_BUFFER, more, gl.DYNAMIC_DRAW);
    } else { this.rows.set(data, from * wide); gl.bufferSubData(gl.ARRAY_BUFFER, from * wide * 4, this.rows, from * wide, data.length); }
    this.n = n;
  }
  set(row, place, value) { const { gl } = this, i = row * this.wide + place; this.rows[i] = value; gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer); gl.bufferSubData(gl.ARRAY_BUFFER, i * 4, this.rows, i, 1); }
  /** The first row that begins after SECOND, the rows being in the order of their first number. */
  after(second) { let low = 0, high = this.n; while (low < high) { const middle = (low + high) >> 1; if (this.rows[middle * this.wide] <= second) low = middle + 1; else high = middle; } return low; }
  /** The rows from FROM to TO, each of them or only every EACH-th one. */
  draw(vertices, from = 0, to = this.n, each = 1) {
    const { gl, wide } = this;
    if (to <= from) return;
    gl.bindVertexArray(this.form);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    let at = from * wide * 4;
    this.parts.forEach((size, i) => { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, size, gl.FLOAT, false, wide * 4 * each, at); gl.vertexAttribDivisor(i, 1); at += size * 4; });
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, vertices, Math.floor((to - from) / each));
  }
}

/**
 * Weaves the record on the graphics card. Every thread, message and knot lies there once, with its times; where it stands follows from the
 * present second alone, so a record that plays costs no more than one that stands. The cloth is kept as a picture, and only what moves is
 * drawn upon it.
 */
export class Loom {
  static make(canvas) { const gl = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, powerPreference: "low-power" }); return gl && new Loom(gl); }
  constructor(gl) {
    this.gl = gl;
    this.programs = Object.fromEntries(Object.entries({ ...PROGRAMS, whole: WHOLE }).map(([name, parts]) => [name, this.#build(parts)]));
    this.stores = { threads: new Store(gl, [4, 4, 1]), open: new Store(gl, [4, 4, 1]), stages: new Store(gl, [4, 4, 1]), weft: new Store(gl, [4, 4, 2]), knots: new Store(gl, [4, 2]), dots: new Store(gl, [4, 2]), grains: new Store(gl, [4, 2]), swell: new Store(gl, [4, 1]) };
    this.cloth = gl.createTexture();
    this.frame = gl.createFramebuffer();
    this.nothing = gl.createVertexArray();
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }
  #build([vertex, fragment]) {
    const { gl } = this, program = gl.createProgram();
    for (const [kind, text] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
      const shader = gl.createShader(kind);
      gl.shaderSource(shader, text);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(shader));
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    const places = new Map();
    return { program, place: (name) => { if (!places.has(name)) places.set(name, gl.getUniformLocation(program, name)); return places.get(name); } };
  }
  size(width, height, dots) {
    const { gl } = this, w = Math.round(width * dots), h = Math.round(height * dots);
    Object.assign(gl.canvas, { width: w, height: h });
    gl.bindTexture(gl.TEXTURE_2D, this.cloth);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    for (const [name, value] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, name, value);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.frame);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.cloth, 0);
    Object.assign(this, { width, height, dots });
  }
  put(name, data, from) { this.stores[name].put(data, from); }
  set(name, row, place, value) { this.stores[name].set(row, place, value); }
  paint(colors, isDark) {
    const { gl } = this, list = new Float32Array(COLORS.flatMap((name) => colors[name].map((c) => c / 255)));
    for (const { program, place } of Object.values(this.programs)) { gl.useProgram(program); gl.uniform3fv(place("colors"), list); gl.uniform1f(place("shine"), isDark ? 1 : 0); }
  }

  /** Turns to a program. Only those that place something in time need to know the bundles. */
  #use(name, view, isInTime = true) {
    const { gl } = this, { program, place } = this.programs[name];
    gl.useProgram(program);
    gl.uniform2f(place("size"), this.width, this.height);
    gl.uniform1f(place("dots"), this.dots);
    if (!isInTime) return;
    for (const key of ["reed", "rate", "now", "end", "thick", "solid", "lit", "faint"]) gl.uniform1f(place(key), view[key]);
    gl.uniform1i(place("isNear"), view.isNear ? 1 : 0);
    if (view.isNear) gl.uniform1fv(place("laneAt"), view.laneAt);
    gl.uniform4fv(place("slots"), view.slots.slice(0, SLOTS).flatMap((s) => [s.y, s.pitch, s.alpha, 0]));
  }
  /** The record up to now, kept as a picture. */
  weave(view) {
    const { gl, stores } = this;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.frame);
    gl.viewport(0, 0, gl.canvas.width, gl.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const first = secondAt(view, -6), until = (store) => store.after(view.now);
    if (view.solid) { this.#use("swell", view); stores.swell.draw(4); }
    this.#use("weft", view);
    stores.weft.draw(2 * (ARC + 1), stores.weft.after(first), until(stores.weft), view.each ?? 1);
    this.#use("threads", view);
    const selected = view.choice?.ids, count = Math.min(32, selected?.length ?? 0);
    gl.uniform1i(this.programs.threads.place("count"), count);
    if (count > 1) gl.uniform1fv(this.programs.threads.place("chosen"), selected, 0, count);
    const recent = stores.threads.after(view.now - RECENT), { place } = this.programs.threads, parts = [[stores.threads, ROUGH, 0, recent], [stores.threads, FINE, recent, until(stores.threads)], [stores.open, LONG, 0, stores.open.n], [stores.stages, FINE, 0, stores.stages.n]];
    const lay = (list) => { for (const [store, [turn, rest], a, b] of list) { gl.uniform2i(place("steps"), turn, rest); store.draw(2 * (turn + rest + 1), a, b); } };
    lay(parts);
    this.#use("knots", view);
    stores.knots.draw(4, stores.knots.after(first), until(stores.knots));
    this.#use("dots", view, false);
    stores.grains.draw(4);
  }
  /** The kept picture and upon it what moves: DOTS in places of the picture. What lies behind HAND, a share of the width, is still to come. */
  show(view, dots, hand) {
    const { gl, stores } = this;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, gl.canvas.width, gl.canvas.height);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.programs.whole.program);
    gl.uniform1f(this.programs.whole.place("hand"), hand);
    gl.bindVertexArray(this.nothing);
    gl.bindTexture(gl.TEXTURE_2D, this.cloth);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 3);
    if (dots.length) { stores.dots.put(dots); this.#use("dots", view, false); stores.dots.draw(4); }
  }
}
