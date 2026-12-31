import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { join } from "node:path";
import { git } from "./repo-fixture.mjs";

export async function remote(t, root, source) {
  const dir = join(root, "project.git"), token = randomBytes(32).toString("hex");
  git(root, "clone", "-q", "--bare", "--no-local", source, dir);
  const state = { dir, token, calls: [], writes: [], protected: false, permissions: [], checks: [] };
  const server = createServer(async (req, res) => {
    const { pathname: path, searchParams } = new URL(req.url, "http://localhost");
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const input = Buffer.concat(chunks);
    const send = (status, data) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(data)); };
    const service = searchParams.get("service") ?? path.split("/").at(-1);
    const rpc = ["git-upload-pack", "git-receive-pack"].includes(service);
    const secret = rpc ? "Basic " + Buffer.from("x-access-token:" + token).toString("base64") : "Bearer " + token;
    if (req.headers.authorization !== secret) return send(401, {});
    state.calls.push(path);
    if (rpc) {
      const advertise = req.method === "GET";
      if (service === "git-receive-pack" && !advertise) {
        state.writes.push("refs");
        if (state.refuse) {
          const packet = line => (line.length + 4).toString(16).padStart(4, "0") + line;
          res.writeHead(200, { "content-type": "application/x-git-receive-pack-result" });
          return res.end(packet("unpack ok\n") + packet("ng refs/heads/main disallowed\n") + "0000");
        }
        state.before?.();
      }
      const run = spawnSync("git", [service.slice(4), "--stateless-rpc", ...(advertise ? ["--advertise-refs"] : []), dir],
        { env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" }, input, timeout: 4000 });
      if (run.status !== 0) return send(500, {});
      res.writeHead(200, { "content-type": "application/x-" + service + (advertise ? "-advertisement" : "-result") });
      if (advertise) {
        const line = "# service=" + service + "\n";
        res.write((line.length + 4).toString(16).padStart(4, "0") + line + "0000");
      }
      return res.end(run.stdout);
    }
    const route = path.replace(/^\/repos\/org\/project\/?/, "");
    if (state.reply?.({ route, send, req, input })) return;
    if (!route) return send(200, { default_branch: "main", full_name: "org/project" });
    if (route.endsWith("/protection")) return send(200, state.rules);
    if (route.startsWith("branches/")) {
      const name = decodeURIComponent(route.slice(9));
      const head = git(dir, "for-each-ref", "--format=%(objectname)", "refs/heads/" + name);
      return head ? send(200, { name, commit: { sha: head }, protected: state.protected }) : send(404, {});
    }
    if (route === "pulls/12") return send(200, state.pr);
    if (route === "pulls/12/merge") {
      state.writes.push("merge");
      const { sha } = JSON.parse(input), pr = state.pr;
      if (sha !== pr.head.sha || pr.base.sha !== git(dir, "rev-parse", "main")) return send(409, {});
      pr.merged = true;
      pr.state = "closed";
      pr.merge_commit_sha = state.merged;
      git(dir, "update-ref", "refs/heads/main", state.merged, pr.base.sha);
      return send(200, { merged: true, sha: state.merged });
    }
    if (route.includes("/collaborators/") || route.startsWith("collaborators/")) return send(200, { permission: "write" });
    if (route.endsWith("/reviews")) return send(200, []);
    if (route.endsWith("/status")) return send(200, { statuses: state.checks });
    if (route.endsWith("/check-runs")) return send(200, { check_runs: [] });
    send(404, {});
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening", { signal: AbortSignal.timeout(2000) });
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  return Object.assign(state, { endpoint: "http://127.0.0.1:" + server.address().port });
}
