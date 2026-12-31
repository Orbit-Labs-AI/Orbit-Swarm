import http from "node:http";
import https from "node:https";

const url = new URL(process.argv[2]);
const collectOnly = process.argv.includes("--collect");
const secure = ["https:", "wss:"].includes(url.protocol);
const client = secure ? https : http;
const host = url.hostname.replace(/^\[|\]$/g, "");
const probePath = collectOnly ? "/telemetry" : "/healthz";
const request = client.get({ host, port: url.port || undefined, path: probePath, agent: false }, response => {
  const expires = response.socket.getPeerCertificate?.().valid_to;
  const certDays = expires ? Math.floor((Date.parse(expires) - Date.now()) / 86400000) : null;
  const status = response.statusCode;
  const ok = collectOnly ? status === 404 : status === 200;
  const stage = status >= 500 ? "tunnel" : ok ? "ok" : "handshake";
  response.destroy();
  console.log(JSON.stringify({ ok, stage, certDays, error: ok ? null : "HTTP " + status }));
});
request.on("error", error => {
  const code = error.code ?? "unavailable";
  const stage = /ENOTFOUND|EAI_AGAIN/.test(code) ? "dns" : /CERT|VERIFY|HOSTNAME/.test(code) ? "cert"
    : /TLS|SSL|EPROTO/.test(code) ? "tls" : "tunnel";
  console.log(JSON.stringify({ ok: false, stage, error: code }));
});
