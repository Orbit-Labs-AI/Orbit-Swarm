/** The colors of the page in the order in which the shaders and the lists name them. Behind them there is room for those of so many models, in the order of the film. */
export const TONES = ["ground", "raised", "ink", "soft", "line", "ai", "good", "warn", "bad", "gold", "track"], KINDS = 13;
export const TONE = Object.fromEntries(TONES.map((name, i) => [name, i]));
/** So many zones have a cluster of their own, with the place of the lead behind the last of them. FIELDS counts the modules in them too, each of which has a place for its stars in every zone where it has tasks. */
export const ZONES = 49, FIELDS = 256;
/** The states of a star in the order of the film; behind them the sun of the lead. */
export const STARS = ["waiting", "ready", "doing", "verify", "landing", "held", "done", "gone", "lead"];

/** The blue of a wash on paper out of the color BLUE of the page, a list of three: thinned with water a deep blue would turn violet, so it never has less green in it than the sky has. */
export const washOf = ([r, g, b]) => [r, Math.max(g, 0.58 * b), b];

/** Over so many pixels everything in the sky fades together where it ends. */
export const SOFT = 40;

export const HEAD = `#version 300 es
precision highp float; precision highp int; precision highp sampler2D;
uniform vec4 eye; uniform vec3 ahead; uniform vec2 size; uniform vec3 tones[${TONES.length + KINDS}]; uniform float dark, dots;
const vec4 NOWHERE = vec4(2.0, 2.0, 2.0, 1.0);
/** A point of the screen, in pixels. */
vec4 screen(vec2 px) { vec2 p = px / size * 2.0 - 1.0; return vec4(p.x, -p.y, 0.0, 1.0); }
/** How many times larger something at this depth is seen, and where: the same sums as in space.js. EYE is where it stands and how strongly it sees, AHEAD the point straight before it and the depth at which it looks. */
float largeAt(float z) { return eye.w / max(eye.z - z, 1e-3); }
vec2 onPage(vec3 at) { return (at.xy - eye.xy) * largeAt(at.z) + ahead.xy; }
/** How far away something is, one being where the eye looks. What it has passed is gone, what comes very near grows faint before that, and what is far is dim. */
float away(float z) { return (eye.z - z) / (eye.z - ahead.z); }
float clearly(float z) { float d = away(z); return smoothstep(0.10, 0.34, d) * mix(1.12, 0.52, smoothstep(0.72, 1.62, d)) * mix(1.0, 0.75, smoothstep(1.62, 9.0, d)); }
vec2 lean(vec2 at, vec2 to) { return vec2(at.x * to.x - at.y * to.y, at.x * to.y + at.y * to.x); }
`;
export const FRAGMENT = `#version 300 es
precision highp float; precision highp int; precision highp sampler2D;
uniform float dark; out vec4 color;
`;
/** Of a galaxy: where it is and how far it has turned (0); how it leans, how round it looks, how steeply it goes into the depth (1); the wave that runs through it and since when (2); how bright, how large a grain is, how far it reaches, how many stars are there (3); how much is done there now, how much was (4); where its first arm ends and how many it has, for the threads of the web go over into them (5). */
export const LIES = `
uniform sampler2D fields;
vec4 field(int n, int k) { return texelFetch(fields, ivec2(n, k), 0); }
/** Where a place in the plane of a galaxy lies in space, as liesAt in space.js. */
vec3 lies(int home, vec3 own) {
  vec4 middle = field(home, 0), tilt = field(home, 1);
  float a = cos(middle.w), b = sin(middle.w);
  vec2 p = vec2(a * own.x - b * own.y, b * own.x + a * own.y);
  return middle.xyz + field(home, 3).y * vec3(lean(vec2(p.x, p.y * tilt.z - own.z * tilt.w), tilt.xy), p.y * tilt.w + own.z * tilt.z);
}
`;
/**
 * A road of the web: a curve from galaxy to galaxy that swings to and fro, and around it threads that part from it and join it again at its knots. In the table ROADS: its four points (0 to 3), beside them how strong it is, how much
 * it glows, by which chance it swings and how broad it is; the galaxies at its ends or -1, and how often its threads join (4). The same sums are in nebula.js.
 */
export const SWING = `
vec3 swing(float t, float seed, float broad) {
  float belly = smoothstep(0.0, 0.2, t) * smoothstep(0.0, 0.2, 1.0 - t);
  return broad * belly * vec3(sin(4.7 * t + seed) + 0.45 * sin(11.3 * t + 2.1 * seed), cos(5.3 * t + 1.7 * seed) + 0.45 * cos(12.9 * t + 0.9 * seed), sin(3.9 * t + 2.6 * seed));
}
`;
export const THREADS = `${SWING}
uniform sampler2D roads;
vec4 road(int n, int k) { return texelFetch(roads, ivec2(n, k), 0); }
vec3 tipOf(int home, float thread) { vec4 tip = field(home, 5); float a = tip.y + 6.2831853 * thread / max(1.0, tip.z); return lies(home, tip.x * vec3(cos(a), sin(a), 0.0)) - field(home, 0).xyz; }
vec3 threadAt(int n, float t, float thread) {
  vec4 p0 = road(n, 0), p1 = road(n, 1), p2 = road(n, 2), p3 = road(n, 3), ends = road(n, 4);
  float f = 1.0 - t, seed = p2.w * 6.2831853, broad = p3.w;
  vec3 at = f * f * f * p0.xyz + 3.0 * f * f * t * p1.xyz + 3.0 * f * t * t * p2.xyz + t * t * t * p3.xyz + swing(t, seed, broad);
  if (thread > 0.5) { float turn = 2.1 * thread + seed + 2.6 * t; at += 1.7 * broad * abs(sin(3.14159265 * ends.z * t)) * smoothstep(0.0, 0.1, t) * smoothstep(0.0, 0.1, f) * vec3(cos(turn), sin(turn), 0.9 * sin(1.7 * turn)); }
  if (ends.x >= 0.0) at += tipOf(int(ends.x), thread) * f * f * f * f * f * f;
  if (ends.y >= 0.0) at += tipOf(int(ends.y), thread) * t * t * t * t * t * t;
  return at;
}
`;
/** Where every star and every planet is at this moment: the same sums as in beads.js, space.js and orbits.js, so that nothing has to be sent while they move. */
export const PLACES = `${LIES}
uniform sampler2D stars, planets;
uniform float now, flow, second, sway, sizes[${STARS.length}]; uniform vec2 clear;
/** How much of something is seen at this place: little behind the words in the upper left corner, which reach as far as CLEAR. */
float free(vec3 at) {
  vec2 behind = 1.0 - smoothstep(clear, clear + 40.0, onPage(at));
  return 1.0 - 0.8 * behind.x * behind.y;
}
vec4 cell(sampler2D rows, int n, int k) { return texelFetch(rows, ivec2((n % 64) * 4 + k, n / 64), 0); }
struct Star { vec3 at; float radius, large, alpha, e, room; vec4 time, what, own; };
Star starOf(int index) {
  Star s;
  s.time = cell(stars, index, 1); s.what = cell(stars, index, 2); s.own = cell(stars, index, 3);
  int home = int(s.what.x);
  s.e = 1.0 - pow(1.0 - clamp((now - s.time.x) / s.time.y, 0.0, 1.0), 4.0);
  float own = flow * s.own.x;
  vec4 stand = cell(stars, index, 0);
  s.room = stand.w;
  s.at = lies(home, stand.xyz) + vec3(sway * vec2(cos(0.31 * own + s.own.y), sin(0.23 * own + 1.7 * s.own.y)), 0.0);
  s.radius = mix(sizes[int(s.what.y)], sizes[int(s.what.z)], s.e) * s.own.z;
  s.large = largeAt(s.at.z);
  s.alpha = field(home, 3).x * free(s.at) * clearly(s.at.z);
  return s;
}
struct Planet { vec3 star; float sun, large, away, angle, alpha; bool seen, free; vec4 home, turn, mark, own; };
Planet planetOf(int index) {
  Planet o;
  o.home = cell(planets, index, 0); o.turn = cell(planets, index, 1); o.mark = cell(planets, index, 2); o.own = cell(planets, index, 3);
  o.seen = o.home.z <= second;
  o.angle = o.turn.x + o.turn.y * flow;
  o.free = o.home.x < 0.0;
  if (!o.free) {
    Star s = starOf(int(o.home.x));
    o.star = s.at; o.sun = s.radius; o.large = s.large; o.alpha = s.alpha * min(1.0, 4.0 * s.radius * s.large);
    o.away = s.radius * o.home.y + 1.6 / largeAt(ahead.z);
  } else {
    int home = int(o.own.z); vec4 zone = field(home, 0), size_ = field(home, 3);
    o.star = zone.xyz; o.sun = 0.0; o.large = largeAt(zone.z); o.alpha = size_.x * free(zone.xyz) * clearly(zone.z);
    o.away = max(16.0, size_.z) * o.home.y;
  }
  return o;
}
/** Where on its orbit it is at this ANGLE; what is above zero in the third number lies before its star. */
vec3 orbit(Planet o, float angle) {
  if (o.free) return lies(int(o.own.z), vec3(cos(angle), sin(angle), 0.12 * sin(angle + o.turn.w * 9.0)) * o.away / field(int(o.own.z), 3).y) - o.star; // whoever has no star goes around in the plane of his galaxy
  vec2 at = vec2(cos(angle), sin(angle) * o.turn.z) * o.away;
  return vec3(lean(at, vec2(cos(o.turn.w), sin(o.turn.w))), sin(angle) * sqrt(1.0 - o.turn.z * o.turn.z) * o.away);
}
`;
/** The skin of a ball: noise from the baked clouds, laid on from three sides so that it has neither seam nor poles. */
export const SKIN = `
uniform sampler2D clouds;
vec3 turned(vec3 n, vec3 axis) {
  float a = cos(axis.x), b = sin(axis.x), c = cos(axis.y), s = sin(axis.y), f = cos(axis.z), g = sin(axis.z);
  n = vec3(a * n.x + b * n.y, a * n.y - b * n.x, n.z);
  n = vec3(n.x, c * n.y - s * n.z, s * n.y + c * n.z);
  return vec3(f * n.x + g * n.z, n.y, f * n.z - g * n.x);
}
vec4 skin(vec3 m, float scale, vec2 shift) {
  vec3 w = m * m * m * m; w /= w.x + w.y + w.z;
  return texture(clouds, m.yz * scale + shift) * w.x + texture(clouds, m.zx * scale + shift) * w.y + texture(clouds, m.xy * scale + shift) * w.z;
}
`;

/** The few things that every program and every table of numbers needs from the graphics card. */
export function kitOf(gl) {
  const made = [];
  return {
    gl,
    /** A program of two shaders. Whether it is sound is asked only when it is first used, so that the card can prepare several at a time. */
    program(vertex, fragment) {
      const program = gl.createProgram(), places = new Map();
      for (const [type, text] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
        const shader = gl.createShader(type);
        gl.shaderSource(shader, text);
        gl.compileShader(shader);
        gl.attachShader(program, shader);
      }
      gl.linkProgram(program);
      const own = {
        program, array: gl.createVertexArray(),
        at(name) { if (!places.has(name)) places.set(name, gl.getUniformLocation(program, name)); return places.get(name); },
        use() {
          if (!own.isSound) {
            if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error("the picture could not be prepared: " + gl.getAttachedShaders(program).map((shader) => gl.getShaderInfoLog(shader)).join(" ") + gl.getProgramInfoLog(program));
            own.isSound = true;
          }
          gl.useProgram(program);
          gl.bindVertexArray(own.array);
        },
        /** Numbers by their name: one, or a list of up to four. */
        set(values) {
          for (const [name, value] of Object.entries(values)) {
            const place = own.at(name);
            if (place === null) continue;
            if (typeof value === "number") gl.uniform1f(place, value); else gl["uniform" + value.length + "f"](place, ...value);
          }
        },
      };
      made.push(own);
      return own;
    },
    /** A table of rows of sixteen numbers, 64 of them in a line of the texture. It grows by doubling. */
    table(unit) {
      const texture = gl.createTexture();
      let capacity = 0;
      return ({ data }, from, to) => {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        if (capacity !== data.length) {
          capacity = data.length;
          for (const name of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, name, gl.NEAREST);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 256, capacity / 1024, 0, gl.RGBA, gl.FLOAT, data);
        } else if (to > from) {
          const y = Math.floor(from / 1024);
          gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, y, 256, Math.ceil(to / 1024) - y, gl.RGBA, gl.FLOAT, data, y * 1024);
        }
      };
    },
    /** A table with a line for each of the lists it is given, all of them of the same length, four numbers to a cell. */
    lines(unit) {
      const texture = gl.createTexture();
      let size = "";
      return (lists) => {
        const wide = lists[0].length / 4;
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        if (size !== (size = wide + " " + lists.length)) {
          for (const name of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, name, gl.NEAREST);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, wide, lists.length, 0, gl.RGBA, gl.FLOAT, null);
        }
        lists.forEach((list, y) => gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, y, wide, 1, gl.RGBA, gl.FLOAT, list));
      };
    },
    /** A picture to draw into and to read from again. */
    canvas(width, height, isFine, wrap, isDeep = false) {
      const texture = gl.createTexture(), frame = gl.createFramebuffer();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, isFine ? gl.RGBA16F : gl.RGBA8, width, height, 0, gl.RGBA, isFine ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE, null);
      for (const [name, value] of [[gl.TEXTURE_MIN_FILTER, isDeep ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, wrap], [gl.TEXTURE_WRAP_T, wrap]]) gl.texParameteri(gl.TEXTURE_2D, name, value);
      gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      return { texture, frame, width, height, isWhole: gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE, end() { gl.deleteTexture(texture); gl.deleteFramebuffer(frame); } };
    },
  };
}
