import { groundOf } from "./ground.js";
import { FRAGMENT, HEAD, kitOf, PLACES, SKIN, SOFT, STARS, SWING, TONE } from "./shade.js";

/** The shapes that a spot can have, and the ways in which a line is drawn. */
export const SPOT = { glow: 0, ring: 1, body: 2 };
export const LINE = { steady: 0, comet: 1, dashed: 2, flow: 3, leaves: 4, comes: 5 };
const BENDS = 28, STEPS = 20;
const list = (values) => values.map((v) => (typeof v === "number" ? v.toFixed(3) : v)).join(", ");
const LOOKS = { // how much of a cloud it is, how hollow, how far it shines, how much it stirs, how much of it is gold already
  waiting: [1, 0, 0.08, 0.1, 0], ready: [0, 1, 0.12, 0.2, 0], doing: [0, 0, 1, 1, 0], verify: [0, 0, 0.7, 0.7, 0.5], landing: [0, 0, 0.7, 0.7, 0.8], held: [0.3, 0, 0.6, 0.5, 0], done: [0, 0, 0.34, 0.3, 0], gone: [1, 0, 0, 0, 0], lead: [0, 0, 1.05, 0.55, 0],
};
/** The color of a star by its state, and the one that it turns into. */
export const HUES = { waiting: ["soft", "soft"], ready: ["soft", "ai"], doing: ["ai", "ai"], verify: ["ai", "good"], landing: ["ai", "good"], held: ["bad", "warn"], done: ["good", "warn"], gone: ["soft", "soft"], lead: ["gold", "good"] };

const STAR = {
  vertex: `${HEAD}${PLACES}
uniform float cooling, flash, dim, chosen, close;
out vec2 p; flat out vec3 main_, second_; flat out vec4 look, shine, turn; flat out float blur, years;
const vec4 LOOK[${STARS.length}] = vec4[](${STARS.map((name) => `vec4(${list(LOOKS[name].slice(0, 4))})`).join(", ")});
const float RIPE[${STARS.length}] = float[](${list(STARS.map((name) => LOOKS[name][4]))});
const int HUE[${STARS.length}] = int[](${STARS.map((name) => TONE[HUES[name][0]]).join(", ")}), NEXT[${STARS.length}] = int[](${STARS.map((name) => TONE[HUES[name][1]]).join(", ")});
void main() {
  Star s = starOf(gl_InstanceID);
  int before = int(s.what.y), state = int(s.what.z);
  float px = s.radius * s.large * dots;
  if (s.alpha < 0.01 || px < 0.15) { gl_Position = NOWHERE; return; }
  look = mix(LOOK[before], LOOK[state], s.e);
  main_ = mix(tones[HUE[before]], tones[HUE[state]], s.e); second_ = tones[NEXT[state]];
  vec4 wave = field(int(s.what.x), 2);
  float passing = now - wave.w, light = 0.8 * exp(-passing * 1.5) * exp(-pow((length(s.at - wave.xyz) - 90.0 * passing) / 22.0, 2.0));
  float flare = s.time.z > 0.0 ? clamp(1.0 - (now - s.time.z) / 3.2, 0.0, 1.0) * flash : 0.0, breath = sin(now * (0.35 + 0.5 * abs(s.own.x)) + s.own.y);
  float bright = 1.0 + breath * (state == 2 ? 0.16 : state == 5 ? 0.20 : 0.04) + light;
  if (state == 6) { // what was finished last shines most, what is old glows quietly
    float fresh = s.time.w < 0.0 ? 0.0 : exp(-max(0.0, second - s.time.w) / cooling), ripe = clamp(s.time.w / max(second, 1.0), 0.0, 1.0);
    bright *= mix(mix(0.80, 0.94, ripe * ripe), 1.12, max(fresh, light));
    main_ = mix(main_, second_ * vec3(0.92, 0.95, 0.9), 0.34 * (1.0 - ripe) * (1.0 - fresh));
    look.z += 0.45 * fresh;
  }
  look.z *= mix(0.4, 1.0, max(s.room, dim * s.what.w));
  if (state == 5) main_ *= mix(vec3(1.0), vec3(0.94, 0.62, 0.56), s.e); // what is on hold is a deep red, not a pink one
  float mine = float(gl_InstanceID) == chosen ? 1.0 : 0.0;
  look.z += 0.35 * mine * dim * (1.0 - close);
  float seen = s.alpha * mix(1.0, mix(0.26, 1.0, s.what.w), dim), size_ = 1.0 + 0.5 * flare * flare;
  float gone = away(s.at.z); // from near, what one doesn't look at is out of focus, and so is what one flies past
  blur = max(dim * close * (1.0 - s.what.w), smoothstep(0.62, 0.3, gone));
  float reach = 1.5 + 5.6 * sqrt(max(0.0, look.z)) + 7.0 * flare;
  shine = vec4(bright, seen, flare, reach);
  turn = vec4(s.own.y, 0.55 * sin(s.own.y * 5.0), flow * s.own.x * 0.09, RIPE[state] * s.e);
  years = s.own.w;
  look.w = clamp(look.w, 0.0, 1.0);
  p = (vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0) * reach;
  gl_Position = screen(onPage(s.at) + p * s.radius * s.large * size_);
}`,
  fragment: `${FRAGMENT}${SKIN}
in vec2 p; flat in vec3 main_, second_; flat in vec4 look, shine, turn; flat in float blur, years; uniform float flow;
void main() {
  float d = length(p), soft = max(1e-4, fwidth(p.x)), reach = shine.w, seed = turn.x, cover = mix(clamp((1.0 - d) / soft + 0.5, 0.0, 1.0), smoothstep(1.35, 0.35, d), blur);
  if (d > reach) discard;
  float window = 1.0 - (d * d) / (reach * reach); window *= window;
  float detail = smoothstep(0.075, 0.026, soft) * (1.0 - blur), mu = sqrt(max(0.0, 1.0 - d * d));
  // the corona: soft streamers that turn with the star
  float a = atan(p.y, p.x) / 6.2831853 + turn.z * 0.16;
  float rays = texture(clouds, vec2(a * 2.0 + seed, d * 0.075 - flow * 0.006 + seed)).r * 0.65 + texture(clouds, vec2(a * 3.0 - seed, d * 0.05 + seed * 0.3 - flow * 0.004)).g * 0.5;
  rays = mix(1.0, smoothstep(0.25, 0.95, rays) * 1.7, look.w * smoothstep(0.7, 2.2, d));
  // the skin: it streams, and it turns with the ball
  float big = 0.5, fine = 0.5;
  if (detail > 0.0 && d < 1.0) {
    vec3 m = turned(vec3(p.x, -p.y, mu), turn.xyz);
    vec4 one = skin(m, 0.21, vec2(seed * 0.7, flow * 0.0016 * look.w));
    big = one.r;
    fine = skin(m + (one.rgb - 0.5) * 0.22, 0.62, vec2(-flow * 0.0030 * look.w, seed)).b * 0.8 + 0.35 * one.a;
  }
  // fine grain that boils, and over it broad slow weather: a star is light all over, so both only stir it
  float grain = (fine - 0.42) * 0.75 + (big - 0.5) * 0.5;
  // each time that it came back from the test has left a ring in it, as the years do in a tree
  float year = (0.93 - d) / 0.115, mark = detail * step(0.0, year) * step(year, years) * exp(-pow((fract(year) - 0.5) / 0.17, 2.0));
  // a star in the test turns to gold from its heart
  float ripe = turn.w <= 0.0 ? 0.0 : smoothstep(turn.w + 0.38, turn.w - 0.22, d + (big - 0.5) * 0.7 * detail);
  // on the way from one color to the other it is white, as glowing things are, and never gray; what is hottest is only paler, not without color
  vec3 own = mix(mix(main_, second_, ripe), vec3(1.0, 0.97, 0.92), dark * 2.6 * ripe * (1.0 - ripe)), hot = mix(mix(pow(own, vec3(0.56)) * 1.06, second_ * 1.06, 0.9 * ripe), pow(own, vec3(0.62)), detail), rim = mix(own, second_, 0.5 * (1.0 - ripe)) * vec3(0.86, 0.74, 0.70);
  float flare = shine.z, burst = flare * flare, shell = 0.0;
  if (flare > 0.0) { // a finished task throws off a soft shell of light
    float r = 1.0 + (reach - 2.6) * (1.0 - pow(flare, 1.6)), wide = 0.5 + 1.3 * (1.0 - flare);
    shell = exp(-pow((d - r) / wide, 2.0)) * flare * (0.25 + 1.0 * texture(clouds, vec2(a * 3.0, seed)).r);
  }
  float dust = look.x * exp(-d * d * 1.15) * (0.55 + 0.8 * texture(clouds, p * 0.11 + seed + flow * 0.0009).r);
  float wide = max(0.2, 1.5 * soft), ring = clamp((1.0 - d) / soft + 0.5, 0.0, 1.0) * smoothstep(1.0 - wide * 1.7, 1.0 - wide * 0.7, d), lit = 0.62 + 0.38 * dot(p / max(d, 1e-3), vec2(cos(seed), sin(seed)));
  float solid = cover * (1.0 - look.x) * (1.0 - look.y);
  if (dark > 0.5) {
    vec3 body = mix(mix(rim, own, smoothstep(0.0, 0.5, mu)), hot, smoothstep(0.22, 1.0, mu) * (0.92 + 0.7 * grain * detail)) * (1.0 + 0.42 * grain * detail) * (1.0 - 0.42 * mark);
    float glow = look.z * window * (0.40 / (1.0 + 1.1 * d * d) + 0.34 * exp(-1.0 * max(0.0, d - 0.9))) * rays + 0.42 * window * exp(-3.2 * max(0.0, d - 0.96)) * (1.0 - look.x) * (1.0 - 0.8 * look.y);
    glow += 0.55 * dust + burst * window * (1.1 / (1.0 + 0.5 * d * d));
    vec3 light = body * solid * min(mix(1.2, 1.02, detail), shine.x) + own * glow * shine.x * (1.0 - mix(0.6, 1.0, detail) * solid) + mix(own, vec3(1.0), 0.3) * (ring * look.y * lit * 0.95) + mix(own, vec3(1.0), 0.35) * shell * 0.42 * window;
    color = vec4(light, cover * mix(0.85, 0.7, look.y) * (1.0 - 0.8 * look.x)) * shine.y;
  } else { // on paper it is a drop of ink: thin in its middle, rich where it dried at its rim, and it bleeds a little into the sheet
    float thin = 0.50 + 0.44 * smoothstep(0.1, 0.96, d) + 0.30 * grain * detail - 0.30 * mark, drop = solid * clamp(thin, 0.0, 1.0) * min(1.0, 0.45 + 0.55 * shine.x);
    float bleed = look.z * window * (0.30 * exp(-1.15 * max(0.0, d - 0.8)) + 0.06 / (1.0 + 0.3 * d * d)) * rays * (1.0 - solid), blaze = burst * window * 0.42 * exp(-0.35 * d) + shell * 0.30 * window, pale = 0.42 * dust + blaze;
    float all = clamp(drop + bleed + pale + ring * look.y * lit * 0.85, 0.0, 1.0);
    own = mix(own, vec3(0.81, 0.76, 0.63), 0.8 * blaze / max(all, 1e-3) * (1.0 - solid)); // gold in a blue wash would be green: where a task is finished the paper shines through
    color = vec4(min(vec3(1.0), mix(own, rim, 0.3 * smoothstep(0.72, 1.0, d) * solid) * 1.24) * all, all) * shine.y;
  }
}` };

const PLANET = {
  vertex: `${HEAD}${PLACES}
uniform float pace, dim, chosen; uniform int first;
out vec2 p, behind; flat out vec3 skin_, light_, sun; flat out vec4 look, axis; flat out vec3 birth; flat out float ring;
const float WORKS[6] = float[6](0.0, 1.0, 0.75, 0.85, 0.35, 0.9);
void main() {
  Planet o = planetOf(gl_InstanceID);
  float away_ = max(o.away, 1e-3);
  if (!o.seen || o.alpha < 0.02) { gl_Position = NOWHERE; return; }
  vec3 at = orbit(o, o.angle);
  int code = int(o.mark.y), before = int(o.mark.z);
  float e = clamp((now - o.mark.w) / 0.9, 0.0, 1.0), works = mix(WORKS[before], WORKS[code], e), born = clamp((second - o.home.z) / (1.9 * pace), 0.0, 1.0);
  float sunny = (o.home.x >= 0.0 ? o.sun : 0.9 * sizes[2]) * o.large, r = 0.60 * pow(max(sunny, 0.6), 0.74) * mix(0.70, 1.12, works) * o.own.y * (1.0 + 0.20 * at.z / away_);
  if (code == 2 || code == 3 || code == 5) r = max(r, 2.3); // who waits for an answer, needs help or has a person with him is seen from far too
  ring = code == 5 ? e : 0.0;
  float mine = float(gl_InstanceID) == chosen ? 1.0 : 0.0, seen = o.alpha * mix(1.0, mix(0.22, 1.0, o.own.x), dim) * mix(0.62, 1.0, max(works, mine)) * smoothstep(0.0, 0.5, born);
  int tone = code == 3 ? ${TONE.bad} : code == 2 ? ${TONE.warn} : code == 5 ? ${TONE.good} : ${TONE.ai};
  skin_ = tones[int(o.mark.x)]; light_ = tones[tone];
  float glow = (code == 1 ? 0.62 : code == 2 || code == 3 ? 1.0 + 0.25 * sin(now * 2.2 + o.turn.x) : code == 5 ? 0.35 : 0.0) * e + 0.8 * mine * dim;
  float reach = born < 1.0 ? 9.0 : glow > 0.0 ? 4.6 : 1.4;
  look = vec4(glow, seen, reach, works); axis = vec4(o.own.w * 6.283, 0.5, flow * (0.25 + 0.5 * o.own.w), o.own.w); birth = vec3(born, at.z < 0.0 && o.sun > 0.0 ? 1.0 : 0.0, o.home.w); // the second says that it passes behind its star, the third that it is only the shadow of somebody who is elsewhere
  sun = vec3(-at.xy, -at.z) / away_;
  p = (vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0) * reach;
  vec2 here = onPage(o.star + at) + p * r;
  gl_Position = screen(here);
  behind = (here - onPage(o.star)) / max(o.sun * o.large, 1e-3);
}`,
  fragment: `${FRAGMENT}${SKIN}
in vec2 p, behind; flat in vec3 skin_, light_, sun; flat in vec4 look, axis; flat in vec3 birth; flat in float ring;
float chance(float n) { return fract(sin(n * 91.7) * 43758.5453); }
void main() {
  float d = length(p), soft = max(1e-4, fwidth(p.x)), cover = clamp((1.0 - d) / soft + 0.5, 0.0, 1.0), born = birth.x;
  if (d > look.z) discard;
  float window = 1.0 - (d * d) / (look.z * look.z); window *= window;
  float detail = smoothstep(0.24, 0.1, soft), mu = sqrt(max(0.0, 1.0 - d * d)), band = 0.5;
  if (detail > 0.0 && d < 1.0) {
    vec3 m = turned(vec3(p.x, -p.y, mu), axis.xyz);
    float warp = texture(clouds, m.xy * 0.16 + axis.w).r - 0.5;
    band = mix(texture(clouds, vec2(m.x * 0.05 + axis.w, m.y * 0.34 + warp * 0.35)).g, skin(m, 0.3, vec2(axis.w)).r, 0.35);
  }
  float day = clamp(dot(vec3(p.x, p.y, mu), sun) * 0.75 + 0.35, 0.0, 1.0);
  vec3 body = skin_ * mix(1.0, 0.62 + 0.85 * band, detail) * mix(1.0, dark > 0.5 ? 0.42 + 0.95 * day : 0.72 + 0.40 * day, detail);
  float hidden = birth.y > 0.5 ? smoothstep(0.96, 1.04, length(behind)) : 1.0;
  float solid = cover * smoothstep(0.35, 0.9, born) * mix(1.0, 0.16 + 0.84 * smoothstep(0.52, 0.86, d), birth.z), glow = look.x * window * 0.55 / (1.0 + 1.1 * d * d), hoop = ring * exp(-pow((d - 1.95) / (0.1 + 0.7 * soft), 2.0));
  if (born < 1.0) { // light gathers: specks from all sides fall together, and there he is
    float a = atan(p.y, p.x) / 6.2831853 + 0.5, n = floor(a * 11.0), f = fract(a * 11.0) - 0.5, far = (3.0 + 5.6 * chance(n + axis.w * 31.0)) * (1.0 - pow(clamp(born * 1.35 - 0.3 * chance(n + 5.0), 0.0, 1.0), 1.7));
    float speck = exp(-(pow(f * 6.2831853 * d / 11.0, 2.0) + pow(d - far, 2.0)) * 5.0) * step(0.35, far);
    glow += window * (speck * 0.9 + 1.5 * sin(3.14159 * clamp(born * 1.15 - 0.1, 0.0, 1.0)) * exp(-d * mix(0.5, 1.4, born)) * 0.55);
  }
  if (dark > 0.5) color = vec4(body * solid + (mix(light_, vec3(1.0), 0.25) * glow + 0.8 * light_ * hoop) * (1.0 - 0.7 * solid), solid) * look.y * hidden;
  else { float all = clamp(solid + (0.75 * glow + hoop) * (1.0 - solid), 0.0, 1.0); color = vec4(mix(light_, body, solid) * all, all) * look.y * hidden; }
}` };

/** A short light behind whoever moves: it says which way he goes, and is gone before it could become a ring. */
const TRAIL = {
  vertex: `${HEAD}${PLACES}
uniform float pace, dim, close; out vec2 v, look; flat out vec4 ink;
void main() {
  Planet o = planetOf(gl_InstanceID);
  int code = int(o.mark.y);
  float works = o.home.w > 0.5 || code == 5 ? 0.0 : code == 1 ? 1.0 : code == 0 ? close * 0.4 : 0.45;
  if (!o.seen || o.alpha < 0.02 || works <= 0.0) { gl_Position = NOWHERE; return; }
  float s = float(gl_VertexID >> 1) / ${STEPS}.0, side = float(gl_VertexID & 1) * 2.0 - 1.0, way = sign(o.turn.y), back = s * min(mix(0.5, 1.25, works), 72.0 / (o.away * o.large)), angle = o.angle - way * back;
  vec3 at = orbit(o, angle), next = orbit(o, angle - way * 0.02);
  vec2 along = normalize(next.xy - at.xy + 1e-5);
  float sunny = (o.home.x >= 0.0 ? o.sun : 0.9 * sizes[2]) * o.large, wide = (0.60 * pow(max(sunny, 0.6), 0.74) * 0.62 * (1.0 - s) + 0.25), born = clamp((second - o.home.z) / (1.9 * pace) - 1.0, 0.0, 1.0);
  bool hidden = at.z < 0.0 && length(at.xy) < o.sun;
  ink = vec4(mix(tones[int(o.mark.x)], tones[${TONE.ai}], code == 1 ? 0.65 : 0.1), o.alpha * works * born * mix(1.0, mix(0.2, 1.0, o.own.x), dim) * (dark > 0.5 ? 0.62 : 0.5));
  v = vec2(side * (wide + 0.8), s); look = vec2(wide, hidden ? 0.0 : 1.0);
  gl_Position = screen(onPage(o.star + at) + vec2(-along.y, along.x) * side * (wide + 0.8));
}`,
  fragment: `${FRAGMENT}
in vec2 v, look; flat in vec4 ink;
void main() { float a = ink.a * look.y * (1.0 - v.y) * (1.0 - v.y) * smoothstep(0.8, -0.8, abs(v.x) - look.x); color = vec4(ink.rgb * a, dark > 0.5 ? a * 0.2 : a); }` };

const SPOTS = {
  vertex: `${HEAD}
layout(location = 0) in vec4 a; layout(location = 1) in vec4 b;
out vec2 p; flat out vec4 ink; flat out vec3 look;
void main() {
  p = (vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0) * 1.25; ink = vec4(tones[int(b.x)], b.y); look = vec3(a.w, 1.0 / max(0.5, a.z), b.z);
  gl_Position = screen(a.xy + p * a.z);
}`,
  fragment: `${FRAGMENT}
in vec2 p; flat in vec4 ink; flat in vec3 look;
void main() {
  float d = length(p), soft = look.y * 0.75, cover;
  bool isGlow = look.x == ${SPOT.glow}.0;
  if (isGlow) { float far = max(0.0, 1.0 - d); cover = far * far * (0.35 + 0.65 * far); }
  else if (look.x == ${SPOT.ring}.0) cover = smoothstep(soft, -soft, abs(d - 1.0) - look.z * look.y);
  else cover = smoothstep(soft, -soft, d - 0.94);
  cover *= ink.a;
  color = vec4(ink.rgb * cover, isGlow && dark > 0.5 ? 0.0 : cover);
}` };

/** A line along a way (space.js): of each of its four points how far aside and how far away it is, from where to where the line goes on it, how wide and in which color, how it is drawn, how strongly, and how the way swings. */
const LINES = {
  vertex: `${HEAD}${SWING}
layout(location = 0) in vec4 a; layout(location = 1) in vec4 b; layout(location = 2) in vec4 c; layout(location = 3) in vec4 d; layout(location = 4) in vec4 e;
uniform vec2 clear; out vec3 v; flat out vec4 ink; flat out vec2 look;
vec3 along(float u) {
  float f = 1.0 - u;
  vec3 aside = e.w == 0.0 ? vec3(0.0) : swing(e.w < 0.0 ? f : u, e.z, abs(e.w));
  return f * f * f * a.xyz + 3.0 * f * f * u * vec3(a.w, b.xy) + 3.0 * f * u * u * vec3(b.zw, c.x) + u * u * u * c.yzw + vec3(eye.w * aside.xy, -aside.z);
}
vec2 seen(vec3 at) { return at.xy / max(at.z, 1e-3) + ahead.xy; }
void main() {
  float s = float(gl_VertexID >> 1) / ${BENDS}.0, side = float(gl_VertexID & 1) * 2.0 - 1.0, u = mix(d.x, d.y, s);
  vec3 at = along(u);
  if (at.z < 0.02 * eye.w) { gl_Position = NOWHERE; return; }
  vec2 px = seen(at), way = seen(along(min(1.0, u + 0.004))) - seen(along(max(0.0, u - 0.004))), behind = 1.0 - smoothstep(clear, clear + 40.0, px);
  way = length(way) > 0.001 ? normalize(way) : vec2(1.0, 0.0);
  float width = e.x == ${LINE.comet}.0 ? d.z * (0.08 + 0.92 * s * s) : d.z, wide = width * 0.5 + 0.8;
  v = vec3(side * wide, width * 0.5, s); ink = vec4(tones[int(d.w)], e.y * clearly(eye.z - at.z) * (1.0 - 0.8 * behind.x * behind.y)); look = vec2(e.x, length(seen(c.yzw) - seen(a.xyz)) * abs(d.y - d.x));
  gl_Position = screen(px + vec2(-way.y, way.x) * side * wide);
}`,
  fragment: `${FRAGMENT}
in vec3 v; flat in vec4 ink; flat in vec2 look; uniform float now;
void main() {
  float cover = smoothstep(0.75, -0.75, abs(v.x) - v.y) * ink.a, white = 0.0;
  if (look.x == ${LINE.comet}.0) { cover *= v.z * v.z; white = 0.8 * dark * pow(v.z, 10.0); }
  else cover *= smoothstep(0.0, 0.12, v.z) * smoothstep(1.0, 0.88, v.z); // it neither begins nor ends with an edge
  if (look.x == ${LINE.dashed}.0) { float along = fract(v.z * look.y / 7.0); cover *= smoothstep(0.0, 0.16, along) * smoothstep(0.62, 0.46, along); }
  if (look.x >= ${LINE.flow}.0) { float e = fract(v.z - now * 0.16), light = exp(-pow((e - 0.5) / 0.16, 2.0)); cover *= 0.42 + 0.75 * light; white = 0.35 * dark * light; }
  if (look.x == ${LINE.leaves}.0) cover *= (1.0 - v.z) * (1.0 - v.z); else if (look.x == ${LINE.comes}.0) cover *= v.z * v.z;
  color = vec4(mix(ink.rgb, vec3(1.0), white) * cover, dark > 0.5 ? cover * 0.35 : cover);
}` };

/** Every message that is on its way, and every line of the log at the moment it is written: where they are follows from the clock alone. Between two galaxies it follows the road that joins them, in one it rises in a bow over its plane. */
const FLIGHTS = {
  vertex: `${HEAD}${PLACES}${SWING}
layout(location = 0) in vec4 flight; layout(location = 1) in vec4 style;
uniform sampler2D seats, ways; uniform vec4 windowTime; uniform float lead; uniform int pass;
out vec4 ink; out vec2 brush; flat out float ring;
float eased(float x) { x = clamp(x, 0.0, 1.0); return x * x * x * (x * (6.0 * x - 15.0) + 10.0); }
vec3 address(int id, out int place, out float alpha, out bool ghost) {
  vec4 ref = cell(seats, id, 0);
  place = int(ref.z < 0.0 ? lead : ref.z);
  vec3 mark = field(place, 0).xyz;
  alpha = field(place, 3).x;
  ghost = true;
  if (ref.y == 1.0) { Star s = starOf(int(ref.x)); if (s.radius > 0.0) { mark = s.at; ghost = false; } }
  if (ref.y == 2.0) { Planet o = planetOf(int(ref.x)); if (o.seen) { mark = o.star + orbit(o, o.angle); ghost = false; } }
  if (ghost) mark += vec3(cos(ref.w), sin(ref.w), 0.0) * 13.0;
  return mark;
}
void main() {
  gl_Position = NOWHERE; gl_PointSize = 1.0;
  int from, to;
  float shownA, shownB;
  bool ghostA, ghostB;
  vec3 a = address(int(flight.z), from, shownA, ghostA), b = address(int(flight.w), to, shownB, ghostB);
  float e = ((windowTime.x - flight.x) + (windowTime.y - flight.y)) / windowTime.z, gain = windowTime.w * max(shownA, shownB), whole = style.z > 0.0 ? style.z : 1.0;
  if (gain < 0.02) return;
  ink = vec4(tones[int(style.x)], gain); ring = 0.0; brush = vec2(0.0);
  if (pass == 2) {
    float t = clamp(e / 0.56, 0.0, 0.94);
    gl_Position = screen(onPage(a));
    gl_PointSize = dots * (6.0 + 12.0 * t);
    ring = 1.0;
    ink.a *= (0.7 - 0.7 * t) * (style.y > 1.0 ? 1.0 : 0.4) * clearly(a.z);
    return;
  }
  if (pass == 1 && gl_VertexID != 0) {
    bool first = gl_VertexID == 1;
    if (first ? !ghostA : !ghostB) return;
    vec3 here = first ? a : b;
    gl_Position = screen(onPage(here));
    gl_PointSize = 9.0 * dots;
    ink = vec4(tones[${TONE.soft}], 0.8 * gain * clearly(here.z));
    return;
  }
  vec3 c, d;
  vec2 bent = vec2(0.0);
  if (from == to) {
    vec4 tilt = field(from, 1);
    vec3 up = vec3(lean(vec2(0.0, -tilt.w), tilt.xy), tilt.z) * length(b - a) * 0.42;
    c = mix(a, b, 0.28) + up; d = mix(a, b, 0.72) + up;
  } else {
    vec3 one = field(from, 0).xyz, two = field(to, 0).xyz;
    vec4 first = texelFetch(ways, ivec2(2 * to, from), 0), second_ = texelFetch(ways, ivec2(2 * to + 1, from), 0);
    c = mix(one, two, 0.3333) + first.xyz; d = mix(one, two, 0.6667) + second_.xyz; bent = vec2(first.w * 6.2831853, second_.w);
  }
  if (flight.z == flight.w || e >= 1.0 && pass == 1) { // it has come: a soft ring, and whoever got it lights up for a moment
    if (pass == 0) return;
    float t = clamp(flight.z == flight.w ? e / 1.5 : (e - 1.0) * 2.0, 0.0, 0.94), left = 1.0 - whole;
    vec3 here = left * left * left * a + 3.0 * left * left * whole * c + 3.0 * left * whole * whole * d + whole * whole * whole * b;
    gl_Position = screen(onPage(here));
    gl_PointSize = (13.0 + 15.0 * t) * dots;
    ink.a *= (1.0 - t) * (1.0 - t) * clearly(here.z);
    ring = 1.0;
    return;
  }
  float head = eased(e) * whole, tail = eased(e - 0.24) * whole, share = pass == 1 ? 1.0 : float(gl_VertexID / 2) / 20.0, u = mix(tail, head, share), v = 1.0 - u;
  vec3 at = v * v * v * a + 3.0 * v * v * u * c + 3.0 * v * u * u * d + u * u * u * b + swing(bent.y < 0.0 ? v : u, bent.x, abs(bent.y));
  float near = clamp(largeAt(at.z) / largeAt(ahead.z), 0.3, 2.4);
  ink.a *= clearly(at.z);
  if (pass == 1) { gl_Position = screen(onPage(at)); gl_PointSize = (19.0 + 2.0 * style.w) * sqrt(near) * dots; }
  else {
    if (tail >= whole) return;
    vec3 on = 3.0 * v * v * (c - a) + 6.0 * v * u * (d - c) + 3.0 * u * u * (b - d);
    if (bent.y != 0.0) { float w = u + 0.01; on += (swing(bent.y < 0.0 ? 1.0 - w : w, bent.x, abs(bent.y)) - swing(bent.y < 0.0 ? v : u, bent.x, abs(bent.y))) * 100.0; }
    vec2 here = onPage(at), next = onPage(at + on * 0.01) - here;
    float side = float(gl_VertexID & 1) * 2.0 - 1.0, half_ = (0.12 + 1.45 * share * share) * (1.0 + 0.4 * style.w) * sqrt(near);
    brush = vec2(side * (half_ + 0.8), half_);
    ink.a *= share * share * mix(1.0, 0.6, share);
    gl_Position = screen(here + vec2(-next.y, next.x) / max(0.0001, length(next)) * brush.x);
  }
}`,
  fragment: `${FRAGMENT}
uniform highp int pass; in vec4 ink; in vec2 brush; flat in float ring;
void main() {
  float a, white = 0.0;
  if (pass == 0) a = 1.0 - smoothstep(-0.7, 0.7, abs(brush.x) - brush.y);
  else {
    float d = length(gl_PointCoord * 2.0 - 1.0);
    if (ring > 0.5) a = exp(-pow((d - 0.72) / 0.13, 2.0)) * step(d, 1.0) + 0.5 * exp(-5.0 * d * d);
    else { float core = smoothstep(0.24, 0.13, d), far = max(0.0, 1.0 - d); a = core + 0.75 * far * far * far; white = 0.8 * core * dark; }
  }
  a *= ink.a;
  color = vec4(mix(ink.rgb, vec3(1.0), white) * a, dark > 0.5 && ring < 0.5 ? 0.3 * a : a);
}` };

/** Where the sky ends, to the right at the lists, at its foot above the band, and at its top below a title that stands over it: whatever is in it fades there together. ENDS are these three borders. */
const VEIL = {
  vertex: `${HEAD}
uniform vec3 ends; out vec2 px; flat out int side;
void main() {
  vec2 p = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));
  side = gl_InstanceID;
  px = side == 0 ? vec2(mix(ends.x - ${SOFT}.0, max(ends.x, size.x), p.x), p.y * size.y) : vec2(p.x * size.x, side == 1 ? size.y - (${SOFT}.0 + size.y - ends.y) * p.y : (${SOFT}.0 + ends.z) * p.y);
  gl_Position = vec4(px.x / size.x * 2.0 - 1.0, 1.0 - px.y / size.y * 2.0, 0.0, 1.0);
}`,
  fragment: `${FRAGMENT}
in vec2 px; flat in int side; uniform vec3 ends;
void main() { color = vec4(smoothstep(0.0, ${SOFT}.0, side == 0 ? ends.x - px.x : side == 1 ? ends.y - px.y : px.y - ends.z)); }` };

const UNITS = { stars: 0, planets: 1, seats: 2, clouds: 3, gas: 4, fields: 5, ways: 6, roads: 7 };
/** The picture drawn by the graphics chip: stars and planets are two tables in which only those rows change that begin something new, everything else follows from the clock. Nothing where there is no WebGL. */
export function light(canvas) {
  const gl = canvas.getContext("webgl2", { alpha: true, antialias: false, depth: false, stencil: false, powerPreference: "low-power" });
  if (!gl) return null;
  const kit = kitOf(gl), [star, planet, trail, spot, line, ray, veil] = [STAR, PLANET, TRAIL, SPOTS, LINES, FLIGHTS, VEIL].map(({ vertex, fragment }) => kit.program(vertex, fragment)), ground = groundOf(kit);
  const tables = Object.fromEntries(["stars", "planets", "seats"].map((name) => [name, kit.table(UNITS[name])])), [fields, ways, roads] = ["fields", "ways", "roads"].map((name) => kit.lines(UNITS[name]));
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.clearColor(0, 0, 0, 0);

  const begin = (kind, { width, height, eye, tones, isDark, dots }) => {
    kind.use();
    gl.uniform3fv(kind.at("tones"), tones);
    kind.set({ eye: [eye.x, eye.y, eye.z, eye.f], ahead: [eye.cx, eye.cy, eye.near], size: [width, height], dark: isDark ? 1 : 0, dots });
  };
  /** What a program needs that reckons where stars and planets are. */
  const field = (kind, sky) => {
    begin(kind, sky);
    for (const name of ["stars", "planets", "clouds", "fields"]) gl.uniform1i(kind.at(name), UNITS[name]);
    gl.uniform1fv(kind.at("sizes"), sky.sizes);
    const { now, flow, second, sway, dim, pace, clear } = sky;
    kind.set({ now, flow, second, sway, dim, pace, clear });
  };
  const lists = new Map();
  /** A short list that is written anew for each picture: PARTS times four numbers for each. */
  const list = (kind, rows, sky, parts, vertices) => {
    if (!rows.length) return;
    begin(kind, sky);
    if (!lists.has(rows)) lists.set(rows, { buffer: gl.createBuffer(), array: gl.createVertexArray(), size: 0 });
    const own = lists.get(rows);
    gl.bindVertexArray(own.array);
    gl.bindBuffer(gl.ARRAY_BUFFER, own.buffer);
    if (own.size !== rows.data.length) {
      gl.bufferData(gl.ARRAY_BUFFER, rows.data, gl.DYNAMIC_DRAW);
      own.size = rows.data.length;
      for (let p = 0; p < parts; p++) { gl.enableVertexAttribArray(p); gl.vertexAttribPointer(p, 4, gl.FLOAT, false, 16 * parts, 16 * p); gl.vertexAttribDivisor(p, 1); }
    } else gl.bufferSubData(gl.ARRAY_BUFFER, 0, rows.data, 0, rows.length);
    kind.set({ now: sky.now, clear: sky.clear });
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, vertices, rows.length / (4 * parts));
  };
  const mails = new Map();
  const inFlight = (data, sky, isLog) => {
    const { start, end, rows } = data;
    if (end <= start) return;
    field(ray, sky);
    const { flights, lead } = sky;
    if (!mails.has(isLog)) mails.set(isLog, { buffer: gl.createBuffer(), array: gl.createVertexArray() });
    const own = mails.get(isLog);
    gl.bindVertexArray(own.array);
    gl.bindBuffer(gl.ARRAY_BUFFER, own.buffer);
    if (own.data !== rows.data) gl.bufferData(gl.ARRAY_BUFFER, rows.data, gl.DYNAMIC_DRAW);
    else if (own.length !== rows.length) gl.bufferSubData(gl.ARRAY_BUFFER, 4 * own.length, rows.data, own.length, rows.length - own.length);
    Object.assign(own, { data: rows.data, length: rows.length });
    for (const p of [0, 1]) { gl.enableVertexAttribArray(p); gl.vertexAttribPointer(p, 4, gl.FLOAT, false, 32, start * 32 + 16 * p); gl.vertexAttribDivisor(p, 1); }
    const whole = Math.floor(flights.second), density = Math.min(1, Math.sqrt((isLog ? 8 : 36) / (end - start)));
    ray.set({ windowTime: [whole, flights.second - whole, flights.duration, density], lead });
    for (const name of ["seats", "ways"]) gl.uniform1i(ray.at(name), UNITS[name]);
    if (!isLog) { gl.uniform1i(ray.at("pass"), 0); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 42, end - start); }
    gl.uniform1i(ray.at("pass"), isLog ? 2 : 1);
    gl.drawArraysInstanced(gl.POINTS, 0, isLog ? 1 : 3, end - start);
  };
  let painted = -1, turned = -1;
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  return {
    gpu: true, card: gl.getParameter(info?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER),
    paint(sky) {
      const { beads, orbits, flights } = sky;
      ground.clouds(UNITS.clouds);
      fields(sky.fields);
      if (painted !== sky.web.count) ways(sky.web.ways);
      painted = sky.web.count;
      if (turned !== sky.web.turned) roads(sky.web.rows);
      turned = sky.web.turned;
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clear(gl.COLOR_BUFFER_BIT);
      ground.paint(sky, UNITS, begin);
      ground.clouds(UNITS.clouds);
      tables.stars(beads.rows, ...beads.fresh());
      tables.planets(orbits.rows, ...orbits.fresh());
      list(line, sky.lines, sky, 5, 2 * BENDS + 2);
      if (beads.count) {
        field(star, sky);
        star.set({ cooling: sky.cooling, flash: sky.flash, chosen: sky.star, close: sky.close });
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, beads.count);
      }
      if (orbits.count) {
        field(trail, sky);
        trail.set({ close: sky.close });
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 2 * STEPS + 2, orbits.count);
        field(planet, sky);
        planet.set({ chosen: sky.planet });
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, orbits.count);
      }
      list(spot, sky.spots, sky, 2, 4);
      if (flights && (flights.mail.start < flights.mail.end || flights.log.start < flights.log.end)) {
        tables.seats(flights.seats, 0, flights.seats.length);
        inFlight(flights.log, sky, true);
        inFlight(flights.mail, sky, false);
      }
      begin(veil, sky);
      veil.set({ ends: sky.ends });
      gl.blendFunc(gl.ZERO, gl.SRC_ALPHA);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, 3);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    },
    end() { gl.getExtension("WEBGL_lose_context")?.loseContext(); },
  };
}
