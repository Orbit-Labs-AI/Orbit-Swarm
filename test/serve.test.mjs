import "./home.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import { once } from "node:events";
import net from "node:net";
import { proxy, services, servicePlans } from "../modules/env/serve.mjs";
import { environment } from "../modules/env/types.mjs";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";

test("C10 clean setup can CONNECT to npm and PyPI but not new, private, mixed or withdrawn hosts", async t => {
  const sites = environment({}, "clean").sources;
  const origin = net.createServer(s => s.end("fixture"));
  origin.listen(0, "127.0.0.1");
  await once(origin, "listening");
  t.after(() => origin.close());
  const requests = [];
  let privateAddress = false;
  const access = await proxy(sites, {
    lookup: async () => privateAddress ? [{ address: "169.254.1.1" }, { address: "192.0.2.1" }] : [{ address: "8.8.8.8" }],
    connect: ({ host }) => { requests.push(host); return net.connect(origin.address().port, "127.0.0.1"); }
  });
  t.after(() => access.close());
  const ask = async host => {
    const req = request({ host: "127.0.0.1", port: access.port, method: "CONNECT", path: host, agent: false, timeout: 2000 });
    req.end();
    const [res, socket] = await once(req, "connect");
    socket.destroy();
    return res.statusCode;
  };
  for (const site of ["registry.npmjs.org", "pypi.org", "files.pythonhosted.org"]) assert.equal(await ask(site + ":443"), 200);
  for (const site of ["other.invalid:443", "pypi.org:22", "pypi.org.evil:443", "user@pypi.org:443"]) assert.equal(await ask(site), 403);
  privateAddress = true;
  assert.equal(await ask("pypi.org:443"), 403);
  assert.deepEqual(requests, Array(3).fill("8.8.8.8"));
  await access.close();
  assert.equal(access.listening, false);
});

test("C10 command services get dedicated leased ports and stop before evidence; missing readiness is unknown", async t => {
  const handles = [], binds = [];
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "services-"));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const launch = { folder, signal: new AbortController().signal, onClose(fn) { handles.push(fn); },
    exec: async (place, argv, { signal, output }) => {
      if (argv.at(-1) === "ready") return { code: 0 };
      output?.("stderr", Buffer.from("service diagnostic"));
      binds.push(place.vars.PORT);
      await once(signal, "abort");
      binds.pop();
      throw signal.reason;
    } };
  const hub = { now: () => 0, later() {} };
  const place = { vars: {} };
  const rules = { net: "local", services: { db: { command: "db", ready: "ready", port: 5432 } } };
  const spec = { launch, ports: [...Array.from({ length: 10 }, (_, i) => 40000 + i), 40101] };
  await assert.rejects(services(hub, { ...spec, ports: [] }, rules, place), /port/);
  await assert.rejects(services(hub, spec, { ...rules, net: "none" }, place), /local/);
  if (process.platform !== "darwin") return;
  const plans = await servicePlans(spec, rules, { cores: 1, memory: 1 });
  await services(hub, spec, rules, place, plans);
  assert.deepEqual(binds, ["40101"]);
  assert.equal(place.vars.SWARM_DB_PORT, "40101");
  await handles.pop()();
  assert.deepEqual(binds, []);
  hub.later = (id, at, fn) => { if (at === 30000) fn(); };
  await assert.rejects(services(hub, spec, rules, place, plans), error => {
    assert.match(error.message, /not ready/);
    assert.equal(error.lines, "service diagnostic");
    return true;
  });
  await handles.pop()();
  assert.deepEqual(binds, []);
});
