import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { AGENTS, QUOTA as FOLDER } from "../core/paths.mjs";

interface Window { window: string; used: number; resetAt: string }

const when = (seconds: unknown) => new Date(Number(seconds) * 1000).toISOString();
const nameOf = (minutes: number) => (minutes >= 1440 ? `${minutes / 1440}d` : `${minutes / 60}h`);

function fromHeaders(headers: Record<string, string>): Window[] {
  return Object.keys(headers).flatMap((name) => {
    const window = /^anthropic-ratelimit-unified-(\d+[hd])-utilization$/.exec(name)?.[1];
    const reset = headers[`anthropic-ratelimit-unified-${window}-reset`];
    return window ? [{ window, used: Number(headers[name]), resetAt: when(reset) }] : [];
  });
}

function fromCodex({ primary, secondary }: any): Window[] {
  return [primary, secondary].filter(Boolean).map(({ used_percent, window_minutes, reset_at }) => (
    { window: nameOf(window_minutes), used: used_percent / 100, resetAt: when(reset_at) }));
}

/** Loaded only in the sessions of the swarm: notes what a provider tells of its allowance, and thinks as hard as the hub asks. */
export default function swarm(pi: ExtensionAPI): void {
  const note = (windows: Window[], account?: string, success = true) => {
    if (!account || (!windows.length && !success)) return;
    mkdirSync(FOLDER, { recursive: true });
    const file = join(FOLDER, `${account}.json`), next = `${file}.${process.pid}`, at = new Date().toISOString();
    const before = (!success || !windows.length) && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
    if (!windows.length && before?.windows.length) return;
    writeFileSync(next, JSON.stringify({ account, at, okAt: success ? at : before?.okAt ?? null, windows }));
    renameSync(next, file);
  };
  pi.on("after_provider_response", ({ headers, status }, { model }) => note(fromHeaders(headers), model?.provider, status < 400));
  pi.on("provider_stream_event", ({ data }: { data: any }, { model }) => {
    if (data?.type === "codex.rate_limits") note(fromCodex(data.rate_limits), model?.provider);
  });
  const name = process.env.SWARM_SESSION, level = name && join(AGENTS, name, "level");
  pi.on("turn_start", () => {
    const wanted = level && existsSync(level) ? readFileSync(level, "utf8").trim() : "";
    if (wanted && wanted !== pi.getThinkingLevel()) pi.setThinkingLevel(wanted as ReturnType<ExtensionAPI["getThinkingLevel"]>);
  });
}
