import fs from "node:fs";
import path from "node:path";
import { MAX_TELEMETRY_BYTES, REPORTED_KEY, crashKey, loadTelemetryManifest, ownKey, utcDayFromMs,
  validateTelemetryPayload } from "./telemetry-wire.mjs";

export const TELEMETRY_PER_IP_DAY = 10;
export const TELEMETRY_PER_SOURCE_DAY = 5;
export const TELEMETRY_PER_HOUR = 1000;
export const DEFAULT_COLLECT_DISK_MB = 512;

export function dbFileBytes(file) {
  if (!file || file === ":memory:") return 0;
  return (fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0)
    + (fs.statSync(file + "-wal", { throwIfNoEntry: false })?.size ?? 0);
}

/** Shared disk pressure & database ceiling check for public collector intake routes. */
export function collectorDiskState(hub) {
  const maxMb = hub.settings?.has("collectDisk") ? Number(hub.setting("collectDisk")) : DEFAULT_COLLECT_DISK_MB;
  const maxDbBytes = Number.isFinite(maxMb) && maxMb > 0 ? Math.round(maxMb * 1024 * 1024) : 0;
  const file = hub.store?.file;
  const now = hub.now();
  const cache = hub.live.collectDiskCache ??= { at: -Infinity, dbBytes: 0, freeGb: null };
  if (file && file !== ":memory:" && now - cache.at >= 5000) {
    cache.at = now;
    cache.dbBytes = dbFileBytes(file);
    if (hub.live.watch?.disk?.freeGb == null) {
      try {
        const st = fs.statfsSync(path.dirname(file));
        cache.freeGb = (st.bavail * st.bsize) / (2 ** 30);
      } catch { cache.freeGb = null; }
    }
  }
  const watchDisk = hub.live.watch?.disk;
  const marks = hub.settings?.has("diskMarks") ? hub.setting("diskMarks") : null;
  const lowFree = watchDisk?.stopUploadsRuns || watchDisk?.blockWrites
    || (watchDisk?.freeGb == null && cache.freeGb != null && Array.isArray(marks) && marks[1] != null && cache.freeGb <= marks[1]);
  return {
    diskFull: Boolean(hub.readOnly || lowFree),
    dbBytes: file && file !== ":memory:" ? cache.dbBytes : 0,
    maxDbBytes
  };
}

export class TelemetryReceiver {
  #addresses = new Map();
  #sources = new Map();
  #day;
  #hour;
  #requests = 0;

  constructor(store, {
    manifest = loadTelemetryManifest(),
    perIpDay = TELEMETRY_PER_IP_DAY,
    perSourceDay = TELEMETRY_PER_SOURCE_DAY,
    perHour = TELEMETRY_PER_HOUR,
    maxDbBytes = null
  } = {}) {
    this.store = store;
    this.manifest = manifest;
    this.perIpDay = perIpDay;
    this.perSourceDay = perSourceDay;
    this.perHour = perHour;
    this.maxDbBytes = maxDbBytes;
  }

  #roll(now) {
    const day = utcDayFromMs(now), hour = Math.floor(now / 3_600_000);
    if (day !== this.#day) {
      this.#day = day;
      this.#addresses.clear();
      this.#sources.clear();
    }
    if (hour !== this.#hour) {
      this.#hour = hour;
      this.#requests = 0;
    }
  }

  #admitIp(ip, now) {
    this.#roll(now);
    const n = this.#addresses.get(ip) ?? 0;
    if (this.#requests >= this.perHour || n >= this.perIpDay) return false;
    this.#addresses.set(ip, n + 1);
    this.#requests++;
    return true;
  }

  #admitSource(source, now) {
    this.#roll(now);
    const n = this.#sources.get(source) ?? 0;
    if (n >= this.perSourceDay) return false;
    this.#sources.set(source, n + 1);
    return true;
  }

  accept({
    collect = false,
    rawBody,
    remoteAddress,
    now = Date.now(),
    diskFull = false,
    maxDbBytes = this.maxDbBytes,
    dbBytes = null
  }) {
    if (!collect) return { status: 404, error: "telemetry collection is disabled" };
    if (Buffer.byteLength(rawBody ?? "") > MAX_TELEMETRY_BYTES) return { status: 413, error: "payload exceeds 32 KiB" };
    const usedBytes = dbBytes ?? dbFileBytes(this.store.file);
    if (diskFull || (maxDbBytes > 0 && usedBytes >= maxDbBytes)) {
      return { status: 507, error: "collector disk limit reached" };
    }
    if (!this.#admitIp(remoteAddress, now)) return { status: 429, error: "rate limit exceeded" };
    const valid = validateTelemetryPayload(rawBody, { manifest: this.manifest, now,
      sealedWeeks: week => !!this.store.value("SELECT 1 FROM fleet_seal WHERE week=?", week) });
    if (!valid.ok) return { status: valid.status, error: valid.error };
    const { dayInt: day, payload } = valid;
    const { source, version, system, age, count, own, crash } = payload;
    if (!this.#admitSource(source, now)) return { status: 429, error: "source rate limit exceeded" };
    const duplicate = this.store.tx(() => {
      const insert = (name, n) => this.store.run(`INSERT INTO figure(day,source,name,step,version,system,age)
        VALUES(?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`, day, source, name, n, version, system, age);
      if (!insert(REPORTED_KEY, 1).changes) return true;
      for (const [k, v] of Object.entries(count)) insert(k, v);
      for (const type of own) insert(ownKey(type), type.used);
      for (const fault of crash) insert(crashKey(fault.site, fault.code), fault.n);
      return false;
    });
    return { status: 204, duplicate, day, source };
  }
}
