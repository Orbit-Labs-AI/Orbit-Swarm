const HOUR = 3600000;
const FORMATTERS = new Map();

export function validateTz(tz = "UTC") {
  if (FORMATTERS.has(tz)) return tz;
  try {
    const fmt = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
      weekday: "short", hourCycle: "h23"
    });
    FORMATTERS.set(tz, fmt);
    return tz;
  } catch {
    throw Object.assign(new Error(`unknown time zone: ${tz}`), { code: "unknown" });
  }
}

const WEEKDAYS = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

export function localParts(ms, tz = "UTC") {
  validateTz(tz);
  const parts = FORMATTERS.get(tz).formatToParts(new Date(ms));
  const out = {};
  for (const p of parts) {
    if (p.type === "weekday") out.weekday = WEEKDAYS[p.value];
    else if (p.type !== "literal") out[p.type] = Number(p.value);
  }
  if (out.hour === 24) out.hour = 0;
  return out;
}

const dateKey = (y, m, d) => y * 10000 + m * 100 + d;

/**
 * Exact UTC millisecond instant at which local calendar date (y, m, d) begins in tz.
 * Handles half-hour/quarter-hour offsets, spring-forward (even at midnight) and fall-back repeated hours.
 */
export function localDateStartUtc(year, month, day, tz = "UTC") {
  if (tz === "UTC" || tz === "Etc/UTC") return Date.UTC(year, month - 1, day);
  validateTz(tz);
  const target = dateKey(year, month, day);
  const approx = Date.UTC(year, month - 1, day);
  // Bracket within [-18h, +18h] around UTC midnight, which covers all IANA offsets (-12..+14) plus DST.
  let lo = approx - 18 * HOUR, hi = approx + 18 * HOUR;
  const keyAt = ms => { const p = localParts(ms, tz); return dateKey(p.year, p.month, p.day); };
  while (keyAt(lo) >= target) lo -= 6 * HOUR;
  while (keyAt(hi) < target) hi += 6 * HOUR;
  let loSec = Math.floor(lo / 1000), hiSec = Math.ceil(hi / 1000);
  while (loSec < hiSec) {
    const mid = Math.floor((loSec + hiSec) / 2);
    if (keyAt(mid * 1000) < target) loSec = mid + 1;
    else hiSec = mid;
  }
  return loSec * 1000;
}

export function addCalendarDays(year, month, day, deltaDays) {
  const d = new Date(Date.UTC(year, month - 1, day + deltaDays));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

export function localDayBounds(at, tz = "UTC") {
  const p = localParts(at, tz);
  const next = addCalendarDays(p.year, p.month, p.day, 1);
  return {
    since: localDateStartUtc(p.year, p.month, p.day, tz),
    until: localDateStartUtc(next.year, next.month, next.day, tz)
  };
}

export function dayOf(hub, at = hub.now()) {
  return localDayBounds(at, hub.setting("tz"));
}

const LONGEST = 2 ** 31 - 1;
const BEAT = 10000;

export class Clock {
  #timers = new Map();
  #last;
  #beat;
  #night;
  #offset;
  constructor(hub, steady, call) {
    this.hub = hub;
    this.steady = steady;
    this.call = call;
  }

  start() {
    if (this.#last) return;
    this.#last = { wall: this.hub.now(), steady: this.steady() };
    if (!this.hub.rest && !this.hub.store.readOnly) {
      const db = this.hub.store;
      db.run("INSERT OR IGNORE INTO reader(name,seq,at) VALUES ('thin night',0,?)", this.#last.wall);
      this.#night = db.value("SELECT at FROM reader WHERE name='thin night'") + 86400000;
    }
    this.#beat = setInterval(() => this.pulse(), BEAT);
  }

  sync() {
    if (this.#last) this.#last = { wall: this.hub.now(), steady: this.steady() };
  }

  pulse(settle = false) {
    const h = this.hub;
    if (h.closing || h.store.failure) return;
    const wall = h.now(), steady = this.steady();
    const spent = steady - this.#last.steady, jump = wall - this.#last.wall - spent;
    this.#last = { wall, steady };
    if (!h.rest) {
      const away = spent > BEAT + 5000;
      if (away || Math.abs(jump) >= 2000) {
        this.call("beat", () => {
          this.rearm(away);
          const machine = h.ledger?.id ?? "here";
          h.emit(away ? "hub.away" : "hub.clock", away
            ? { by: "hub", level: 1, class: "machine", code: "slept", thing: "machine/" + machine,
                ref: "machine/" + machine, data: { by: Math.round(spent - BEAT), code: "slept", thing: "machine/" + machine } }
            : { by: "hub", level: 2, class: "machine", code: "clock.jump", thing: "clock/" + machine,
                ref: "machine/" + machine, data: { by: Math.round(jump), code: "clock.jump", thing: "clock/" + machine } });
          h.reactions.settle();
        });
        settle = false;
      } else if (settle) {
        this.call("beat", () => h.reactions.settle());
      }
      h.objects.flushUsed();
      if (wall >= this.#night) {
        this.#night = wall + 86400000;
        this.call("nightly retention", () => h.maintain());
      }
    }
    if (h.closing || h.store.failure) return;
    return h.beat?.();
  }

  get offset() { return this.#offset?.wall ?? 0; }
  realNow() { return this.hub.now() - this.offset; }

  advance(ms, jump = false, { quiet = false } = {}) {
    if (ms < 0) jump = true;
    if (!this.#last) this.start();
    if (!this.#offset) {
      const { now } = this.hub, { steady } = this;
      this.#offset = { wall: 0, steady: 0 };
      this.hub.now = () => now() + this.#offset.wall;
      this.steady = () => steady() + this.#offset.steady;
    }
    this.#offset.wall += ms;
    if (!jump) {
      this.#last.wall += ms;
      if (!quiet) {
        this.#offset.steady += ms;
        // Virtual elapsed time is not sleep: do not restart the silence timers.
        this.#last.steady += ms;
      }
    }
    const wall = this.hub.now(), steady = this.steady();
    const due = [...this.#timers].sort((a, b) => a[1].at - b[1].at);
    for (const [key, item] of due) {
      if (this.#timers.get(key) !== item || (jump || quiet) && item.ms != null) continue;
      if (item.at > (item.ms == null ? wall : steady)) this.#replace(key, item);
      else {
        this.#replace(key, null);
        this.call(key, item.task);
      }
    }
    this.pulse(true);
    return { wall, steady };
  }

  at(key, at, task) { this.#replace(key, at == null ? null : { at, task }); }
  later(key, ms, task, silence = true) {
    this.#replace(key, ms == null ? null : { ms, at: this.steady() + ms, task, silence });
  }

  dueAt(key) {
    const item = this.#timers.get(key);
    if (!item) return;
    return item.ms == null ? item.at : this.hub.now() + Math.ceil(item.at - this.steady());
  }

  #replace(key, item) {
    clearTimeout(this.#timers.get(key)?.timer);
    this.#timers.delete(key);
    if (!item || this.hub.rest || this.hub.closing) return;
    const left = () => item.at - (item.ms == null ? this.hub.now() : this.steady());
    item.timer = setTimeout(() => {
      this.#timers.delete(key);
      const remaining = left();
      if (remaining > 0) return this.#replace(key, item);
      if (item.silence && remaining < -5000) return this.later(key, item.ms, item.task);
      this.call(key, item.task);
    }, Math.min(LONGEST, Math.max(0, Math.ceil(left()))));
    this.#timers.set(key, item);
  }

  rearm(away = false) {
    for (const [key, item] of [...this.#timers]) {
      if (item.ms == null) this.#replace(key, item);
      else if (away && item.silence) this.later(key, item.ms, item.task);
    }
  }

  close() {
    clearInterval(this.#beat);
    for (const { timer } of this.#timers.values()) clearTimeout(timer);
    this.#timers.clear();
  }
}
