import { existsSync, readFileSync } from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

interface Window { window: string; used: number; resetAt: string | null }

const when = (seconds: unknown) => {
  const time = new Date(Number(seconds) * 1000);
  return seconds != null && Number.isFinite(time.getTime()) ? time.toISOString() : null;
};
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
    { window: nameOf(window_minutes), used: used_percent / 100, resetAt: when(reset_at) }
  ));
}

/**
 * Loaded only in swarm sessions via -e; never modifies the user's Pi settings or config files.
 * Registers kit MCP servers and reports provider rate-limit headers over RPC status messages.
 */
export default function swarm(pi: ExtensionAPI): void {
  const servers = process.env.SWARM_MCP;
  if (servers && existsSync(servers)) {
    for (const [id, config] of Object.entries(JSON.parse(readFileSync(servers, "utf8")))) {
      pi.registerMcpServer(id, config as Parameters<ExtensionAPI["registerMcpServer"]>[1]);
    }
  }
  pi.on("after_provider_response", ({ headers }, { ui }) => {
    const windows = fromHeaders(headers);
    if (windows.length) ui.setStatus("swarm.limit", JSON.stringify(windows));
  });
  pi.on("provider_stream_event", ({ data }: { data: any }, { ui }) => {
    if (data?.type !== "codex.rate_limits") return;
    const windows = fromCodex(data.rate_limits);
    ui.setStatus("swarm.limit", JSON.stringify(windows));
  });
}
