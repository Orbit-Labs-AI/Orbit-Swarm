import "./log-words.js";
import { h, render } from "./dom.js";
import { after } from "./film.js";
import { eventRow, group } from "./parts.js";
import { saidRow } from "./said.js";
import { heard, language, learn, t } from "./say.js";
import { ask, scope, taskAt, taskKnown } from "./store.js";
import { clock, count } from "./words.js";

learn({
  "Messages & log": "消息与日志", "Hold the list to read. Release to catch up.": "悬停可阅读，移开后自动追上进度。",
  "More goes by than anybody can read: all of it is counted, and what matters most is listed. Hold the list to read.": "内容更新过快，来不及逐条阅读：全部计入总数，只列出要紧的内容。悬停可阅读。",
  "Retry loading previews": "重新加载摘要", "No activity yet": "暂无动态", "Preview unavailable": "摘要暂不可用"
});

const PAGE = 256, AHEAD = 512, KEPT = 48;
/** How high a message and a row of the log are at least, in pixels: enough rows for the window are made from that. */
const POST = 48, LOG = 28;
/** So many ms a row takes to come in, and so many a person needs to see what it is about. Where more goes by, a digest is told. */
const SLIDE = 240, GLANCE = 400, FIRST = 24;
/** So much less a kind of row weighs in a digest for each time it was told just before, so that decisions, questions and finished tasks take turns. */
const DULL = 2.5;

/** Position in rows, not pixels. The next arrival always ends the previous slide, even at high speed. */
export class Scroll {
  position = 0;
  catching = false;

  move(stream, { at, speed, moves }, passed, held) {
    if (held) { this.catching = true; return this.position; }
    const due = stream.count(at);
    let target = due;
    if (moves && speed && due) {
      const start = stream.at(due - 1), span = Math.min(SLIDE * speed, (stream.at(due) ?? Infinity) - start);
      target -= Math.max(0, 1 - (at - start) / span) ** 3;
    }
    if (moves && this.catching && target - this.position > 0.01) {
      this.position += (target - this.position) * (1 - Math.exp(-passed / 90));
    } else {
      this.position = target;
      this.catching = false;
    }
    return this.position;
  }
}

/**
 * What is told of a STREAM that goes by faster than anybody can read: of each stretch of WIDE ms the one row that weighs most, at its own time, the kinds taking turns. Where all of them weigh nothing, nothing is told.
 * To whoever reads it it is a stream itself. It begins with the last rows before FROM and is told on as far as one asks.
 */
export class Digest {
  #told = [];
  #times = [];
  #lately = [];
  #next;
  constructor(stream, wide, weigh, from) {
    Object.assign(this, { stream, wide, weigh });
    const found = [];
    let end = (this.#next = stream.count(this.#endOf(from)));
    while (end > 0 && found.length < FIRST) {
      const first = Math.min(end - 1, stream.count(this.#endOf(stream.at(end - 1)) - wide));
      found.unshift(...this.#best(first, end));
      end = first;
    }
    this.#tell(found);
  }
  /** Where the stretch ends in which AT lies. */
  #endOf(at) { return Math.max(at, this.wide * Math.ceil(at / this.wide)); }
  #best(first, end) {
    let best, most = -Infinity;
    for (let i = first; i < end; i++) {
      const row = this.stream.row(i), weight = this.weigh(row);
      if (!weight || this.#lately.some((one) => aboutOf(one) === aboutOf(row))) continue;
      const left = weight - DULL * this.#lately.filter((one, n) => n < 4 && one.kind === row.kind).length;
      if (left >= most) [best, most] = [i, left];
    }
    if (best === undefined) return [];
    this.#lately = [this.stream.row(best), ...this.#lately].slice(0, 8);
    return [best];
  }
  #tell(rows) { for (const i of rows) { this.#told.push(i); this.#times.push(this.stream.at(i)); } }
  reach(at) {
    while (this.#next < this.stream.length && this.stream.at(this.#next) <= at) {
      const end = this.stream.count(this.#endOf(this.stream.at(this.#next)));
      this.#tell(this.#best(this.#next, end));
      this.#next = end;
    }
  }
  get length() { return this.#told.length; }
  count(at) { return after(this.#times, 1, at); }
  at(i) { return this.#times[i]; }
  row(i) { return this.stream.row(this.#told[i]); }
}

/** What a row of the log is about: that the same happens to the same again and again is told once. */
const aboutOf = ({ id, kind, ref }) => id ?? kind + " " + ref;
/** The key of a row in the list: the numbers of messages lie below zero. */
const keyOf = (row) => (row.id === undefined ? row.n : -row.id - 1);
/** The task of which a row of the log tells by its title. */
const taskOf = ({ kind, ref }) => (kind?.startsWith("task.") && ref?.startsWith("task/") ? ref.slice(5) : undefined);
/** The rows look as they do in the present. SAID is what the hub knows of a row beyond the record: its text, null when that is held back. */
function entry(row, [text] = [], film) {
  const { id, at } = row, key = keyOf(row), zone = film.zones[film.homeOf(row.zone)], isLost = text instanceof Error, near = { now: at, tell: (when) => clock(when) };
  // the record keeps the words of the log as they were said, in English; whoever reads Chinese gets the sentence that they were made of
  if (id === undefined) { const told = language() === "zh" && typeof text === "string" ? heard(text) : undefined; return eventRow({ ...row, seq: key, zone, text: isLost ? "" : text, held: text === null, ...(told && { data: { ...told.values, say: told.say } }) }, near); }
  return saidRow({ id, key, at, zone, type: row.kind, from: row.sender, to: row.addresses, text: isLost ? t("Preview unavailable") : text, isComing: text === undefined, isLost }, near);
}

/** The timeline is complete in memory. Only the texts are asked for as they are needed, never the clock, the count or the order. */
export class Feed {
  /** What had just happened and been said where the picture stands still; undefined until the first answer. */
  news;
  said;
  active = false;
  #asked;
  #pages = new Map();
  #stream;
  #told;
  #speed = 0;
  #next = 0;
  #scroll;
  #list;
  #high = 0;
  #first = 0;
  #resize;
  #shown = new Map();
  #seek;
  #language;
  #held;
  #focused;
  #cut;
  #counted = 0;

  constructor({ rateNews, weigh, heard, wake }) { Object.assign(this, { rateNews, weigh, heard, wake }); }

  /** The words of ROW and of those around it, or in a digest of those at the same moment. A page of them is a stretch of time, so it begins and ends between two moments. */
  #page(film, row) {
    const part = row.id === undefined ? "event" : "message", n = this.#told === this.#stream ? PAGE : 1, first = n * Math.floor(row.n / n), key = [part, n, first].join();
    let page = this.#pages.get(key);
    if (page) return page;
    const [from, to] = film.stretch(part, first, n);
    page = { from, words: [] };
    this.#pages.set(key, page);
    if (this.#pages.size > KEPT) this.#pages.delete(this.#pages.keys().next().value);
    ask("replay", { ...scope(), part, since: film.at(part, from), until: film.at(part, to - 1) + 1 }, { fresh: true }).then(words => {
      page.words = words;
    }, error => { page.error = error; }).then(() => {
      if (this.#pages.get(key) !== page) return;
      this.#shown.clear();
      if (this.active) this.wake();
    });
    return page;
  }
  #mount(host) {
    this.#resize?.disconnect();
    this.top = undefined;
    this.#language = language();
    this.#held = this.#focused = false;
    this.#shown.clear();
    const release = () => { this.#held = false; this.wake(); };
    const retry = () => {
      for (const [key, page] of this.#pages) if (page.error) this.#pages.delete(key);
      this.#shown.clear();
      this.wake();
    };
    render(host, h("section", { class: "playing-feed", key: "playing-" + this.#language },
      group("Messages & log", null, h("span", { class: "stream-count" })),
      h("button", { type: "button", hidden: true, class: "stream-retry", onclick: retry }, t("Retry loading previews")),
      h("div", { class: "stream-window",
        onpointerenter: e => { this.#held = e.pointerType !== "touch"; }, onpointerleave: release,
        onfocusin: e => { this.#focused = e.target.matches(":focus-visible"); },
        onfocusout: () => { this.#focused = false; this.wake(); }
      }, h("div", { class: "rows roll" }), h("span", { class: "stream-empty" }, t("No activity yet")))));
    this.#list = host.querySelector(".roll");
    this.progress = host.querySelector(".stream-count");
    this.retry = host.querySelector(".stream-retry");
    this.#resize = new ResizeObserver(([box]) => {
      this.#high = box.contentRect.height;
      this.#shown.clear();
      this.wake();
    });
    this.#resize.observe(this.#list.parentNode);
    this.#high = this.#list.parentNode.clientHeight;
  }
  /** Begins anew at another place, or with another speed: with every row, or with a digest where more than one comes in the time that a person needs for it. */
  #begin(stream, { at, from, to, speed }, seek) {
    const isQuick = (stream.count(to) - stream.count(from)) * speed * GLANCE > to - from;
    this.top = undefined;
    this.#told = isQuick ? new Digest(stream, GLANCE * speed, this.weigh, at) : stream;
    [this.#stream, this.#seek, this.#speed, this.#scroll, this.#held, this.#focused] = [stream, seek, speed, new Scroll(), false, false];
    this.#next = Math.max(0, this.#told.count(at) - FIRST);
    this.#shown.clear();
    this.progress.dataset.tip = t(isQuick ? "More goes by than anybody can read: all of it is counted, and what matters most is listed. Hold the list to read." : "Hold the list to read. Release to catch up.");
  }

  follow(host, time, seek, passed) {
    if (!this.#list?.isConnected || this.#language !== language()) { this.#mount(host); this.#stream = undefined; }
    const { film, at, zone, speed } = time, stream = film.timeline(zone);
    if (this.#cut !== film.cut) { this.#pages.clear(); this.#shown.clear(); this.#cut = film.cut; }
    // where the replay is stopped the list stays as it is
    if (this.#stream !== stream || seek !== this.#seek || (speed && speed !== this.#speed)) this.#begin(stream, time, seek);
    const told = this.#told, isDigest = told !== stream;
    if (isDigest) told.reach(at + 4 * GLANCE * speed);
    for (const end = isDigest ? told.length : Math.min(told.length, told.count(at) + AHEAD); this.#next < end; this.#next++) { const row = told.row(this.#next); this.#page(film, row); taskAt(taskOf(row)); }
    const held = this.#held || this.#focused;
    const position = this.#scroll.move(told, time, passed, held), top = Math.ceil(position), now = performance.now();
    if (top !== this.top || !this.#shown.size || this.total !== stream.length) {
      this.top = top;
      this.total = stream.length;
      const rows = new Map();
      let error = false;
      for (let i = top - 1, high = 0; i >= 0 && high < this.#high + 2 * POST; i--) {
        const row = told.row(i), page = this.#page(film, row), key = keyOf(row);
        error ||= Boolean(page.error);
        const task = taskOf(row), isNamed = !task || Boolean(taskKnown(task)), known = this.#shown.get(key);
        rows.set(key, known?.isNamed === isNamed ? known : Object.assign(entry(row, page.error ? [page.error] : page.words[row.n - page.from], film), { isNamed })); // the name of a task may come after its row
        high += row.id === undefined ? LOG : POST;
      }
      render(this.#list, [...rows.values()]);
      this.#first = this.#list.firstElementChild?.offsetHeight ?? 0;
      this.#shown = rows;
      this.retry.hidden = !error;
      this.#counted = 0;
    }
    if (now - this.#counted > 110) {
      this.#counted = now;
      const past = isDigest ? stream.count(held ? told.at(top - 1) ?? at : at) : top;
      this.#list.nextElementSibling.hidden = past > 0;
      this.progress.textContent = count(past + film.missing(zone, film.second(at))) + " / " + count(stream.length + film.missing(zone));
    }
    this.#list.style.transform = "translateY(" + ((position - top) * this.#first).toFixed(1) + "px)";
    return this.#scroll.catching && !held;
  }

  /** Outside playback the Overview keeps separate, short lists of recent messages and activity. */
  settle(at, args, revision) {
    const to = Math.floor(at) + 1, key = JSON.stringify([revision, args]);
    if (this.#asked === key) return;
    this.#asked = key;
    const list = (name, limit, take) => ask(name, { ...args, until: to, limit }).then(data => { if (this.#asked === key) { take(Array.isArray(data) ? data : data.rows ?? []); this.heard(); } }, () => { if (this.#asked === key) this.#asked = undefined; });
    void list("log", 300, rows => { this.news = rows.filter(row => this.rateNews(row) > 0); });
    void list("messages", 16, rows => { this.said = rows; });
  }
  stop() {
    this.active = false;
    this.#resize?.disconnect();
    this.#stream = this.#told = this.#list = this.#resize = null;
    this.#shown.clear();
  }
  clear() {
    this.stop();
    this.#pages.clear();
    this.news = this.said = undefined;
    this.#asked = undefined;
  }
}
