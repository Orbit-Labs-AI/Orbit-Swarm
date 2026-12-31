import assert from "node:assert/strict";
import { local } from "../core/rights.mjs";
import { login } from "../core/door.mjs";

/** Changes a code that works once for the cookie of a browser. */
async function enter(origin, code) {
  const response = await fetch(origin + "/enter", {
    method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ code })
  });
  assert.equal(response.status, 200);
  return response.headers.get("set-cookie").split(";")[0];
}
export const signIn = (hub, origin, caller = local) => enter(origin, login(hub, caller));

/** The cookie of the trial at ORIGIN, which lets in whoever opens it on this machine; nothing for a hub that wants a link. One that has just opened copies its database first and takes no login while it does. */
export async function signInAt(origin) {
  for (let left = 50; ; left--) {
    const code = /"\/enter"\+location\.search\+"#([\w-]+)"/.exec(await (await fetch(origin + "/")).text())?.[1];
    if (!code) return undefined;
    try { return await enter(origin, code); }
    catch (error) { if (error.actual !== 503 || !left) throw error; await new Promise((done) => setTimeout(done, 100)); }
  }
}
