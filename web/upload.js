import { restAfter } from "./gate.js";
import { state } from "./store.js";

/** Up to WHOLE a file goes in one piece, above that in parts, so that a broken line costs one part and not all of it. MOST is what the hub takes for one entry of the library. */
const WHOLE = 8 << 20, PART = 8 << 20, MOST = 64 << 20;
export const isTooLarge = (file) => file.size > MOST;

const ask = async (address, method, body, more = {}) => {
  const response = await fetch(address, { method, body, headers: { "X-Swarm-Token": state.answerToken, ...more } });
  if (response.ok || (method === "HEAD" && response.status === 404)) return response;
  const { say, error } = await response.json().catch(() => ({}));
  throw Object.assign(new Error(say ?? error ?? String(response.status)), { offset: Number(response.headers.get("Upload-Offset")) || undefined });
};
/** Where an attachment lies in the library: a folder for each content, because every picture that somebody pastes is called image.png. */
export const placeOf = ({ name, digest }, zone) => (zone ?? "swarm") + ":/attached/" + digest.slice(7, 19) + "/" + name.replace(/[\\/\0]/g, " ");
/** Brings a file to the hub by what is in it, and says how a command names it: {name, digest, bytes}. What the hub has of it already isn't sent again. */
export async function bring(file) {
  const all = await file.arrayBuffer(), sum = [...new Uint8Array(await crypto.subtle.digest("SHA-256", all))].map((byte) => byte.toString(16).padStart(2, "0")).join(""), digest = "sha256:" + sum, address = "/object/" + digest, named = { name: file.name, digest, bytes: all.byteLength };
  const there = await ask(address, "HEAD");
  if (there.status === 200) return named;
  if (all.byteLength <= WHOLE) { await ask(address, "PUT", all); return named; }
  for (let at = Number(there.headers.get("Upload-Offset")) || 0, broken = 0; at < all.byteLength;) {
    try { await ask(address, "PATCH", all.slice(at, at + PART), { "Upload-Offset": String(at), "Upload-Length": String(all.byteLength) }); at += PART; broken = 0; }
    catch (error) { if (++broken > 3) throw error; await new Promise((done) => setTimeout(done, restAfter(broken))); at = error.offset ?? (Number((await ask(address, "HEAD")).headers.get("Upload-Offset")) || 0); }
  }
  return named;
}
