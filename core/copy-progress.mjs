const minute = 60_000;
const lagKey = id => "copy lag/" + id;
const gapKey = id => "ledger gap/" + id;

export class CopyProgress {
  #waiting = new Map();
  #missing = new Map();

  constructor(hub) {
    this.hub = hub;
    this.off = hub.listen(({ entry }) => {
      if (!entry) return;
      for (const [id, gap] of this.#missing) {
        gap.progress = true;
        this.#checkGap(id, gap);
      }
      this.refresh();
    });
    this.refresh();
  }

  stop() {
    this.off();
    for (const id of this.#waiting.keys()) this.hub.at(lagKey(id));
    for (const id of this.#missing.keys()) this.hub.at(gapKey(id));
    this.#waiting.clear();
    this.#missing.clear();
  }

  get delayed() { return [...this.#waiting.values()].some(wait => wait.level); }

  #known(id, name) {
    const live = this.hub.ledger.acked(id, name);
    if (live) return live;
    const row = this.hub.store.get("SELECT n, sum FROM bookmark WHERE peer=? AND name=?", id, name);
    if (!row) return 0;
    const sum = this.hub.ledger.sumAt(name, row.n);
    return sum && sum !== row.sum ? 0 : row.n;
  }

  behind(id, heads = this.hub.ledger.vector()) {
    const lines = Object.entries(heads).reduce((n, [k, v]) => n + Math.max(0, v - this.#known(id, k)), 0);
    const since = this.#waiting.get(id)?.since;
    return { lines, seconds: since == null ? 0 : Math.max(0, Math.floor((this.hub.now() - since) / 1000)) };
  }

  #oldest(id, heads, since = 0) {
    let oldest = this.hub.now();
    for (const [name, n] of Object.entries(heads)) {
      const next = this.#known(id, name) + 1;
      if (next > n) continue;
      const at = this.hub.store.value("SELECT at FROM ledger WHERE name=? AND n>=? ORDER BY n LIMIT 1", name, next)
        ?? this.hub.store.value("SELECT at FROM head WHERE name=?", name);
      if (at == null) return since || this.hub.now();
      oldest = Math.min(oldest, Math.floor(at / 1000));
    }
    return Math.max(since, oldest);
  }

  refresh(acked) {
    const { hub } = this;
    if (hub.closing) return;
    const copies = acked ? [acked] : hub.peer.copies(), heads = hub.ledger.vector();
    for (const id of acked ? copies : new Set([...copies, ...this.#waiting.keys()])) {
      if (id === hub.ledger.id) continue;
      const data = this.behind(id, heads), prior = this.#waiting.get(id);
      const fields = { by: "hub", ref: "machine/" + id, thing: "copy/" + id, data };
      if (!data.lines || !copies.includes(id)) {
        if (!prior) continue;
        this.#waiting.delete(id);
        hub.at(lagKey(id));
        if (prior.notified && !data.lines) hub.emit("machine.level", fields);
        continue;
      }
      const since = prior ? (acked ? this.#oldest(id, heads, prior.since) : prior.since) : this.#oldest(id, heads);
      data.seconds = Math.max(0, Math.floor((hub.now() - since) / 1000));
      const level = data.seconds >= 3600 ? 2 : data.seconds >= 300 ? 1 : 0;
      if (prior?.level === level && prior.since === since) continue;
      const notified = prior?.notified ?? 0;
      this.#waiting.set(id, { since, level, notified: Math.max(notified, level) });
      if (level < 2) hub.at(lagKey(id), since + (level ? 60 : 5) * minute, () => this.refresh());
      if (level > notified) hub.emit("machine.behind", { ...fields, level, class: "network", code: "copy.behind" });
    }
  }

  missing(id, n, failed = true) {
    let gap = this.#missing.get(id);
    if (!gap || gap.n !== n) {
      gap = { n, tries: 0, due: this.hub.now() + minute };
      this.#missing.set(id, gap);
      this.hub.at(gapKey(id), gap.due, () => this.#checkGap(id, gap));
    }
    if (failed) gap.tries++;
    this.#checkGap(id, gap);
  }

  #checkGap(id, gap) {
    const { hub } = this, thing = "ledger/" + id;
    if (hub.ledger.seq(id) >= gap.n) {
      this.#missing.delete(id);
      hub.at(gapKey(id));
      if (gap.open) hub.emit("peer.filled", { by: "hub", thing, data: { name: id, n: gap.n } });
    } else if (!gap.open && (gap.tries >= 3 || gap.progress && hub.now() >= gap.due)) {
      gap.open = true;
      hub.emit("peer.gap", { by: "hub", level: 2, class: "data", code: "ledger.gap", thing, data: { name: id, n: gap.n } });
    }
  }
}
