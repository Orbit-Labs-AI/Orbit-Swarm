import { FRAGMENT, HEAD, LIES, THREADS, TONE, washOf } from "./shade.js";
import { KIND } from "./nebula.js";

const CLOUDS = 512, FINE = { size: 1 / 2, every: 90 }, COARSE = { size: 1 / 3, every: 240 }; // how large the gas is drawn, next to the picture, and ms between two pictures of it while nothing but itself moves
const FULL = `#version 300 es
precision highp float; out vec2 at;
void main() { at = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2.0; gl_Position = vec4(at * 2.0 - 1.0, 0.0, 1.0); }`;
/** Noise that repeats without a seam, reckoned once: two kinds of cloud, threads, and grain. */
const BAKE = `#version 300 es
precision highp float; precision highp int; in vec2 at; out vec4 color;
float angleOf(ivec2 c, int period, uint seed) {
  uvec2 q = uvec2(((c % period) + period) % period) * uvec2(1597334677u, 3812015801u);
  uint n = (q.x ^ q.y ^ (seed * 2246822519u)) * 1597334677u; n ^= n >> 15; n *= 2246822519u; n ^= n >> 13;
  return float(n >> 8) / 16777216.0 * 6.2831853;
}
float noise(vec2 p, int period, uint seed) {
  ivec2 c = ivec2(floor(p)); vec2 f = fract(p), u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  vec4 g; for (int i = 0; i < 4; i++) { ivec2 o = ivec2(i & 1, i >> 1); float a = angleOf(c + o, period, seed); g[i] = dot(vec2(cos(a), sin(a)), f - vec2(o)); }
  return mix(mix(g.x, g.y, u.x), mix(g.z, g.w, u.x), u.y);
}
float cloud(vec2 p, int period, uint seed, int octaves, bool isThread) {
  float sum = 0.0, part = 0.5;
  for (int i = 0; i < octaves; i++) { float n = noise(p * float(period), period, seed + uint(i) * 17u); sum += part * (isThread ? 1.0 - 2.4 * abs(n) : n); part *= 0.52; period *= 2; }
  return sum;
}
void main() {
  color = vec4(0.5 + 0.95 * cloud(at, 4, 3u, 6, false), 0.5 + 0.95 * cloud(at, 5, 71u, 6, false), clamp(cloud(at, 4, 131u, 5, true), 0.0, 1.0), 0.5 + 1.1 * cloud(at, 22, 211u, 3, false));
}`;
/** Where a point of light lies: in the plane of a galaxy, along a road of the web, or far behind everything. */
const POINT = `${LIES}${THREADS}
layout(location = 0) in vec4 a; layout(location = 1) in vec4 b;
uniform float shown, room, calm, lit;
struct Point { vec3 at; float seen, grain, life, old, heat, home, before, out_; };
Point pointOf() {
  Point o;
  o.life = 0.0; o.old = 0.0; o.heat = 0.0; o.home = b.y; o.before = 1.0; o.out_ = 0.0;
  if (b.y >= 0.0) {
    int home = int(b.y);
    vec4 size_ = field(home, 3), work = field(home, 4);
    o.at = lies(home, a.xyz); o.grain = size_.y; o.life = work.x; o.old = work.y;
    o.seen = size_.x * smoothstep(-0.6, 1.4, size_.w - a.w);
    o.out_ = length(a.xy) * size_.y / max(1.0, size_.z); // how far out in its galaxy, one being the edge
    o.before = mix(smoothstep(-0.12, 0.30, (o.at.z - field(home, 0).z) / max(1.0, size_.z)), 1.0, smoothstep(0.3, 0.6, field(home, 1).z)); // of a galaxy from the side: whether it lies before its light or behind it
  } else if (b.y > -900.0) {
    int n = int(-1.0 - b.y);
    vec4 p0 = road(n, 0), p3 = road(n, 3);
    o.at = threadAt(n, clamp(a.x, 0.0, 1.0), a.w) + 1.4 * p3.w * a.y * vec3(cos(a.z), sin(a.z), sin(1.7 * a.z)) * smoothstep(0.0, 0.12, a.x) * smoothstep(0.0, 0.12, 1.0 - a.x);
    o.grain = room; o.seen = p0.w; o.heat = road(n, 1).w;
  } else if (b.y > -1900.0) { o.at = a.xyz; o.grain = 1.0; o.seen = 1.0; }
  else { // faint stars that are there at every distance: as one comes nearer the wide ones give way to finer ones between them, and each stays where it is in space
    float deep = log2(eye.w / (eye.z - ahead.z)) + b.w, step_ = floor(deep), part = deep - step_, wide = 2.6 * eye.w / exp2(step_ - b.w);
    vec3 middle = vec3(eye.xy, ahead.z - 0.25 * wide) / wide;
    o.at = (fract(a.xyz - middle) - 0.5 + middle) * wide;
    vec3 off = abs(o.at / wide - middle);
    o.grain = 1.0; o.seen = smoothstep(0.0, 0.25, part) * smoothstep(1.0, 0.75, part) * smoothstep(0.5, 0.36, max(off.x, max(off.y, off.z))) * smoothstep(0.35, 1.6, deep);
  }
  o.seen *= shown;
  return o;
}
`;
/** One soft cloud. Those of gas shine, those of dust take light away. */
const PUFFS = {
  vertex: `${HEAD}${POINT}
uniform vec2 clear; out vec2 p, plane; flat out vec4 light; flat out vec4 look;
void main() {
  Point o = pointOf();
  int kind = int(b.z);
  float large = largeAt(o.at.z), size_ = b.x * o.grain * large, near = clearly(o.at.z);
  vec2 px = onPage(o.at), behind = 1.0 - smoothstep(clear, clear + 60.0, px);
  o.seen *= near * (1.0 - 0.75 * behind.x * behind.y) * smoothstep(2.4, 1.1, size_ / size.y);
  if (o.seen < 0.004 || eye.z - o.at.z < 0.0) { gl_Position = NOWHERE; return; }
  p = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0;
  vec3 ice = tones[${TONE.ai}], gold = tones[${TONE.good}], amber = tones[${TONE.warn}], deep = mix(ice * vec3(0.26, 0.48, 0.86), ice, 0.16), cream = mix(gold, vec3(1.0, 0.88, 0.70), 0.45), rust = mix(amber, vec3(0.62, 0.30, 0.18), 0.55);
  float far = smoothstep(1.0, 1.7, away(o.at.z));
  light = vec4(0.0);
  if (kind == ${KIND.gas}) light.rgb = mix(deep, ice, 0.18 + 0.34 * o.life) * (0.088 + 0.045 * o.life) + mix(rust, cream, 0.5) * 0.012 * o.old;
  else if (kind == ${KIND.old}) light.rgb = mix(mix(rust, cream, 0.72), mix(cream, ice, 0.35), 0.5 * o.life) * 0.090;
  else if (kind == ${KIND.dust}) light = vec4(rust * 0.006, 0.34 + 0.30 * smoothstep(0.34, 0.2, field(int(max(0.0, b.y)), 1).z)) * o.before;
  else if (kind == ${KIND.knot}) light.rgb = mix(ice, vec3(0.92, 0.96, 1.0), 0.45) * (0.085 + 0.05 * o.life);
  else if (kind == ${KIND.thread}) light.rgb = deep * 0.040 + ice * 0.05 * o.heat;
  else if (kind == ${KIND.haze}) light.rgb = deep * (b.y >= 0.0 ? (0.026 + 0.022 * o.life) * calm * lit : 0.030 + 0.05 * o.heat);
  else light.rgb = mix(deep, cream, 0.45) * 0.050;
  light.rgb = mix(light.rgb, light.rgb * vec3(0.72, 0.88, 1.06), far);
  // on paper it is pigment in water: how much blue, gold and gray
  if (dark < 0.5) light = kind == ${KIND.gas} ? vec4(0.085 + 0.09 * o.life, 0.0, 0.0, 0.0) : kind == ${KIND.old} ? vec4(0.0, 0.034 * smoothstep(0.7, 0.1, o.out_), 0.0, 0.0) : kind == ${KIND.dust} ? vec4(0.0, 0.012, 0.055, 0.0) : kind == ${KIND.knot} ? vec4(0.10, 0.0, 0.0, 0.0) : kind == ${KIND.thread} ? vec4(0.040 + 0.08 * o.heat, 0.0, 0.0, 0.0) : kind == ${KIND.haze} ? vec4(0.034 + 0.03 * o.life, 0.0, 0.0, 0.0) : vec4(0.035, 0.0, 0.0, 0.0);
  if (b.y >= 0.0) {
    float close = o.grain * large;
    light *= dark < 0.5 ? lit : kind == ${KIND.gas} ? mix(1.0, lit, 0.6) : 1.0;
    // from near one wants to tell the stars in the old light from each other
    if (kind == ${KIND.old}) light *= dark < 0.5 ? mix(1.0, 0.45, smoothstep(16.0, 60.0, close)) : mix(1.0, 0.34, smoothstep(5.0, 22.0, close));
    light *= mix(1.0, 0.34, smoothstep(30.0, 130.0, close)); // beside a single star it is only a mist
  }
  if (dark < 0.5 && kind == ${KIND.dust}) light *= o.before;
  light *= o.seen;
  look = vec4(b.w, float(kind), 0.0, 9.0);
  plane = p;
  if (b.y >= 0.0) { // which part of the plane lies under it, so that the threads of its gas run on from one cloud to the next and turn with the galaxy
    int home = int(b.y);
    vec4 tilt = field(home, 1);
    float turn = field(home, 0).w, c = cos(turn), s = sin(turn);
    vec2 to = p * b.x, q = vec2(to.x * tilt.x + to.y * tilt.y, (to.y * tilt.x - to.x * tilt.y) / max(tilt.z, 0.3));
    plane = a.xy + vec2(c * q.x + s * q.y, c * q.y - s * q.x);
    look.zw = field(home, 4).zw;
  }
  gl_Position = screen(px + p * size_);
}`,
  fragment: `${FRAGMENT}
in vec2 p, plane; flat in vec4 light; flat in vec4 look; uniform sampler2D clouds;
void main() {
  float d = dot(p, p);
  if (d > 1.0) discard;
  float soft = exp(-3.0 * d) * (1.0 - d);
  if (look.w > 8.0) { // the web, and what lies far behind
    float n = texture(clouds, p * 0.13 + vec2(look.x * 7.13, look.x * 3.71)).r;
    color = light * soft * mix(1.0, 1.9 * smoothstep(0.28, 0.80, n), 0.6);
    return;
  }
  // threads run along the arms, around a ring, or in all directions where there is neither
  float r = max(length(plane), 0.4), turn = atan(plane.y, plane.x), fine = length(vec2(length(dFdx(plane)), length(dFdy(plane))));
  vec2 way; float dense;
  if (look.w < 0.5) { way = vec2((turn - look.z * log(r)) * 0.4775, 0.62 * log(r)); dense = 0.4775 * sqrt(1.0 + look.z * look.z) / r; }
  else if (look.w < 1.5) { way = vec2(turn * 0.3183, 0.085 * r); dense = 0.10; }
  else { way = plane * 0.055; dense = 0.055; }
  float level = clamp(log2(512.0 * dense * fine) - 0.6, 0.0, 7.0);
  vec4 n = textureLod(clouds, way, level), m = textureLod(clouds, way * vec2(2.0, 1.7) + 0.2 * (n.rg - 0.5) + 0.37, min(7.0, level + 0.9));
  bool isDust = look.y == ${KIND.dust}.0;
  float much = isDust ? smoothstep(0.30, 0.72, 0.62 * m.b + 0.38 * n.b) * 1.7 : (0.22 + 1.5 * smoothstep(0.30, 0.80, n.r * 0.6 + m.g * 0.5)) * (1.0 - 0.45 * smoothstep(0.5, 0.95, m.b));
  color = light * soft * mix(1.0, much, look.w > 1.5 ? 0.6 : 0.9);
}` };
/** One thread of the web: a soft line that is bright here and lost there, never drawn with a ruler. */
const STEPS = 44, STRANDS = {
  vertex: `${HEAD}${LIES}${THREADS}
layout(location = 0) in vec4 a; layout(location = 1) in vec4 b;
uniform float shown, room, pen; uniform vec2 clear; out vec2 v, place; flat out vec4 light; flat out float broad, own;
/** Within a galaxy a thread is lost among the stars: it ends in the tip of an arm and is never a line across the core. */
float outside(int home, vec3 at) { return home < 0 ? 1.0 : smoothstep(0.35, 0.95, length(at - field(home, 0).xyz) / max(1.0, field(home, 3).z)); }
void main() {
  int n = int(a.x);
  float t = float(gl_VertexID >> 1) / ${STEPS}.0, side = float(gl_VertexID & 1) * 2.0 - 1.0;
  vec3 at = threadAt(n, t, a.y), next = threadAt(n, min(1.0, t + 0.012), a.y), before = threadAt(n, max(0.0, t - 0.012), a.y);
  vec2 px = onPage(at), way = onPage(next) - onPage(before), behind = 1.0 - smoothstep(clear, clear + 60.0, px);
  float large = largeAt(at.z), heat = road(n, 1).w, far = smoothstep(1.0, 1.9, away(at.z)), wide = pen > 0.5 ? 0.5 + clamp(0.075 * a.z * sqrt(large), 0.45, 1.3) + 0.6 : max(2.2, a.z * room * mix(large, 1.0, 0.35));
  vec3 ice = tones[${TONE.ai}], deep = mix(ice * vec3(0.26, 0.48, 0.86), ice, 0.22);
  light = dark > 0.5 ? vec4(mix(deep, deep * vec3(0.7, 0.86, 1.05), far) * (0.30 + 0.9 * heat) + ice * 0.16 * heat, 0.0) : vec4(0.34 + 0.5 * heat, 0.0, 0.03, 0.0);
  if (pen > 0.5) light = vec4(mix(tones[${TONE.soft}], ice * 0.72, 0.42), 1.0) * (0.50 + 0.5 * heat) * mix(1.0, 0.55, far);
  broad = wide;
  vec4 ends = road(n, 4);
  light *= a.w * shown * outside(int(ends.x), at) * outside(int(ends.y), at) * clearly(at.z) * (1.0 - 0.75 * behind.x * behind.y) * smoothstep(0.7, 0.3, wide / size.y);
  // its noise lies in space beside it, as fine across as along, also where one is near and the thread is broad, or where it leads into the depth
  vec2 beside = vec2(-way.y, way.x) / max(1e-3, length(way)) * side * wide;
  v = vec2(side, t); own = b.x; place = (at.xy + beside / max(large, 1e-3) - road(n, 0).xy) * largeAt(ahead.z) / 520.0;
  gl_Position = eye.z - at.z < 0.02 * eye.w ? NOWHERE : screen(px + beside);
}`,
  fragment: `${FRAGMENT}
in vec2 v, place; flat in vec4 light; flat in float broad, own; uniform sampler2D clouds; uniform float pen;
void main() {
  float n = texture(clouds, place + own * vec2(7.13, 3.71)).r, m = texture(clouds, place * 3.1 + own * vec2(3.0, 11.0)).b;
  float ends = smoothstep(0.0, 0.10, v.y) * smoothstep(1.0, 0.90, v.y), line = 0.62 * exp(-22.0 * v.x * v.x) + 0.30 * exp(-4.5 * v.x * v.x) * (1.0 - v.x * v.x);
  if (pen > 0.5) { // the pen is pressed harder here and lifted there
    float press = 0.18 + 1.05 * smoothstep(0.32, 0.72, n);
    color = light * ends * press * smoothstep(0.0, 1.0, broad * (1.0 - abs(v.x)) - 0.6 + 0.5 * m) * 0.62;
    return;
  }
  color = light * line * ends * (0.12 + 1.25 * smoothstep(0.30, 0.78, n)) * (0.45 + 0.9 * m);
}` };
/** The picture out of the gas: itself, and around it the haze in which it lies, drawn out by slow streams. */
const LAY = `${FRAGMENT}
in vec2 at; uniform sampler2D gas, clouds; uniform vec2 size; uniform vec4 frame, eye; uniform vec3 ahead; uniform float shown, drift; uniform vec3 deep, blue, gold, gray;
float grainOf(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))) - 0.5; }
void main() {
  vec2 px = vec2(at.x, 1.0 - at.y) * size, slow = drift * vec2(0.0011, -0.0007);
  float back = ahead.z - 0.45 * eye.w, k = eye.w / (eye.z - back);
  vec2 here = (px - ahead.xy) / k + eye.xy;
  vec2 stream = texture(clouds, here / 2300.0 + slow).rg - 0.5, curl = texture(clouds, here.yx / 1050.0 + stream * 0.22 - slow * 1.4).gr - 0.5;
  float cloud = texture(clouds, here / 1450.0 + stream * 0.32 + slow).r, fine = texture(clouds, here / 760.0 + curl * 0.34 - slow).g, lane = texture(clouds, here / 1150.0 + curl * 0.3 + 0.31).b;
  vec3 own = texture(gas, at).rgb, near = textureLod(gas, at + 0.02 * curl, 3.6).rgb, wide = textureLod(gas, at + 0.05 * curl, 5.4).rgb;
  float thread = smoothstep(0.34, 0.86, cloud * 0.6 + fine * 0.5), dim = 1.0 - 0.55 * smoothstep(0.45, 0.9, lane);
  float open = smoothstep(0.0, 240.0, frame.z - px.x) * smoothstep(0.0, 90.0, frame.w - px.y);
  if (dark < 0.5) { // the wash is thin, dries a little darker at its rim, and blooms where the water ran
    vec3 wash = own * (0.75 + 0.5 * fine) + near * (0.30 + 0.75 * thread) + wide * (0.35 + 1.3 * thread * thread), rim = smoothstep(0.02, 0.16, own - near) * 0.35;
    vec3 cover = (1.0 - exp(-1.35 * (wash + rim * own))) * open * shown * vec3(0.62, 0.66, 0.42);
    cover.x *= 1.0 - 0.85 * smoothstep(0.03, 0.22, cover.y); // blue in gold would be green
    float all = min(1.0, cover.x + cover.y + cover.z);
    color = vec4((blue * cover.x + gold * cover.y + gray * cover.z) / max(1e-4, cover.x + cover.y + cover.z) * all, all);
    return;
  }
  // where much shines the gas around it is lit, drawn out by the same streams
  vec3 blue_ = deep * (min(0.15, dot(wide, vec3(0.5, 0.7, 0.9))) * 1.7 + 0.024);
  vec3 light = own + near * (0.15 + 0.50 * thread) * dim + (min(wide, vec3(0.12)) * 0.6 + blue_ * 1.5) * (0.2 + 2.0 * thread * thread) * dim;
  light = 1.0 - exp(-1.25 * light * open);
  color = vec4(light * shown, 0.0);
  color.rgb = max(vec3(0.0), color.rgb + grainOf(gl_FragCoord.xy) / 255.0 * step(0.0005, color.r + color.g + color.b));
}`;
/** The countless small stars: those of the galaxies, the dust that glitters in the threads of the web, and those far behind everything, of which the warm ones are the tasks that were finished in the chapters before. */
const SPECKS = {
  vertex: `${HEAD}${POINT}
uniform float now; uniform vec4 frame; uniform vec2 clear; out vec4 ink; out float soft;
void main() {
  Point o = pointOf();
  if (o.seen < 0.01 || eye.z - o.at.z < 0.0) { gl_Position = NOWHERE; return; }
  int kind = int(b.z);
  bool isFar = b.y < -900.0 && b.y > -1900.0;
  float large = largeAt(o.at.z), bright = b.x * (0.86 + 0.14 * sin(now * (0.4 + 1.4 * b.w) + b.w * 40.0)), near = isFar ? 1.0 : clearly(o.at.z);
  vec2 px = onPage(o.at), behind = 1.0 - smoothstep(clear, clear + 60.0, px);
  vec3 ice = tones[${TONE.ai}], gold = tones[${TONE.good}], cream = mix(gold, vec3(1.0, 0.93, 0.82), 0.6), hue = kind == ${KIND.old} ? cream : kind >= ${KIND.thread} ? mix(ice, vec3(0.8, 0.88, 1.0), 0.35) : mix(ice, vec3(0.90, 0.95, 1.0), 0.32);
  if (dark < 0.5) hue = kind == ${KIND.old} ? mix(tones[${TONE.good}], tones[${TONE.soft}], 0.25) : mix(tones[${TONE.soft}], ice * 0.74, kind >= ${KIND.thread} ? 0.45 : 0.62);
  float close = o.grain * large, strong = b.y < -900.0 ? mix(0.10, 0.85, bright * bright) : kind >= ${KIND.thread} ? 0.15 + 0.5 * bright + 0.5 * o.heat : (0.10 + 0.55 * bright + 0.12 * o.life) * mix(0.42, 1.0, smoothstep(3.0, 9.0, close)) * (kind == ${KIND.old} ? mix(1.0, 0.45, smoothstep(5.0, 14.0, close)) : 1.0); // where they are packed they would add up to white
  if (dark < 0.5) strong = b.y < -900.0 ? 0.5 * strong : kind >= ${KIND.thread} ? 0.7 * strong : 0.20 + 1.15 * strong;
  ink = vec4(hue, strong * o.seen * near * (1.0 - 0.8 * behind.x * behind.y) * smoothstep(0.0, 120.0, frame.z - px.x) * smoothstep(0.0, 60.0, frame.w - px.y));
  float r = (0.40 + 0.75 * bright) * (b.y < -1900.0 ? clamp(1.5 / away(o.at.z), 0.8, 2.6) : clamp(pow(large, 0.3), 0.7, 2.2)) * dots;
  soft = r;
  gl_PointSize = 2.0 * r + 2.0;
  gl_Position = screen(px);
}`,
  fragment: `${FRAGMENT}
in vec4 ink; in float soft;
void main() { float d = length(gl_PointCoord - 0.5) * (2.0 * soft + 2.0), a = ink.a * clamp(soft + 0.5 - d, 0.0, 1.0); color = vec4(ink.rgb * a, dark > 0.5 ? 0.0 : a); }`
};

/** What lies behind and between the stars. The noise is reckoned once, the points of light only when a galaxy has grown or the web has changed; the gas is drawn small and soft, and anew only when the eye or a zone moves, otherwise some ten times a second. */
export function groundOf(kit) {
  const { gl } = kit, isFine = Boolean(gl.getExtension("EXT_color_buffer_float") ?? gl.getExtension("EXT_color_buffer_half_float"));
  const bake = kit.program(FULL, BAKE), puffs = kit.program(PUFFS.vertex, PUFFS.fragment), threads = kit.program(STRANDS.vertex, STRANDS.fragment), lay = kit.program(FULL, LAY), specks = kit.program(SPECKS.vertex, SPECKS.fragment);
  let clouds, pool, brewed = "", at = -Infinity;
  const whole = () => gl.drawArrays(gl.TRIANGLES, 0, 3);
  /** A list of points that stays on the card until it changes. */
  function cloudOf(kind, each) {
    const buffer = gl.createBuffer();
    let known;
    return (rows) => {
      gl.bindVertexArray(kind.array);
      if (known !== rows) {
        known = rows;
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.bufferData(gl.ARRAY_BUFFER, rows, gl.STATIC_DRAW);
        for (const p of [0, 1]) { gl.enableVertexAttribArray(p); gl.vertexAttribPointer(p, 4, gl.FLOAT, false, 32, 16 * p); gl.vertexAttribDivisor(p, each); }
      }
      return rows.length / 8;
    };
  }
  const layPuffs = cloudOf(puffs, 1), laySpecks = cloudOf(specks, 0), layThreads = cloudOf(threads, 1);
  return {
    /** The noise, on its own unit of the card: the skins of stars and planets are made of it too. */
    clouds(unit) {
      if (!clouds) {
        gl.disable(gl.BLEND);
        gl.activeTexture(gl.TEXTURE0 + unit);
        clouds = kit.canvas(CLOUDS, CLOUDS, isFine, gl.REPEAT, true);
        gl.viewport(0, 0, CLOUDS, CLOUDS);
        bake.use();
        whole();
        gl.bindTexture(gl.TEXTURE_2D, clouds.texture);
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.enable(gl.BLEND);
      }
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, clouds.texture);
    },
    paint(sky, units, begin) {
      const { width, height, eye, tones, isDark, drift, now, frame, shown, glow, clear, plan } = sky, soft = sky.isSoft ? COARSE : FINE, w = Math.max(2, Math.round(width * soft.size)), h = Math.max(2, Math.round(height * soft.size)), room = Math.min(1.5, Math.max(0.5, width / 1300));
      // the slow leaning of the eye moves the gas by less than one sees between two pictures of it
      const large = eye.f / (eye.z - eye.near), key = [w, h, isDark, glow.count, ...[eye.x * large, eye.y * large, eye.cx, eye.cy].map((value) => Math.round(value / 3)), (100 * Math.log(large)).toFixed(1), eye.near.toFixed(), sky.stir].join(), isNew = pool?.width !== w || pool?.height !== h;
      const ready = (kind) => { begin(kind, sky); for (const name of ["fields", "roads", "clouds"]) gl.uniform1i(kind.at(name), units[name]); kind.set({ shown: 1, room, clear, now, frame, calm: sky.web.calm, lit: sky.web.lit }); };
      gl.activeTexture(gl.TEXTURE0 + units.gas);
      if (isNew) { pool?.end(); pool = kit.canvas(w, h, isFine, gl.CLAMP_TO_EDGE, true); }
      gl.bindTexture(gl.TEXTURE_2D, pool.texture);
      if (isNew || key !== brewed || (now - at) * 1000 >= soft.every || now < at) {
        [brewed, at] = [key, now];
        ready(puffs);
        const many = layPuffs(glow.puffs);
        gl.bindFramebuffer(gl.FRAMEBUFFER, pool.frame);
        gl.viewport(0, 0, w, h);
        gl.clear(gl.COLOR_BUFFER_BIT);
        if (isDark) { ready(threads); threads.set({ pen: 0 }); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 2 * STEPS + 2, layThreads(glow.threads)); }
        ready(puffs);
        gl.bindVertexArray(puffs.array);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, many);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.activeTexture(gl.TEXTURE0 + units.gas);
        gl.generateMipmap(gl.TEXTURE_2D);
      }
      gl.viewport(0, 0, gl.canvas.width, gl.canvas.height);
      gl.disable(gl.BLEND);
      lay.use();
      for (const name of ["gas", "clouds"]) gl.uniform1i(lay.at(name), units[name]);
      const tone = (n) => tones.subarray(3 * n, 3 * n + 3), ice = tone(TONE.ai);
      lay.set({ dark: isDark ? 1 : 0, shown, size: [width, height], frame, eye: [eye.x, eye.y, eye.z, eye.f], ahead: [eye.cx, eye.cy, eye.near], drift, deep: [0.26 * ice[0], 0.48 * ice[1], 0.86 * ice[2]], blue: washOf([...ice].map((c, i) => Math.min(1, c * 1.2 + [0.1, 0.02, 0.05][i]))), gold: tone(TONE.good).map((c, i) => Math.min(1, 0.8 * c + 0.2 * tone(TONE.warn)[i]) * 1.25 + 0.06), gray: tone(TONE.soft) });
      whole();
      gl.enable(gl.BLEND);
      if (!isDark) { ready(threads); threads.set({ shown, pen: 1 }); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 2 * STEPS + 2, layThreads(glow.threads)); }
      ready(specks);
      specks.set({ shown });
      gl.drawArrays(gl.POINTS, 0, laySpecks(glow.specks));
    },
  };
}
