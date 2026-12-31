import { fail } from "../../core/answer.mjs";
import { chiefOf } from "../../core/address.mjs";
import { local, personCaller } from "../../core/rights.mjs";
import { trialResults } from "./skill.mjs";
import { hash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { guide as sourceOf, skills } from "../../surface/guides.mjs";
import { AGENTS, guide } from "../../core/paths.mjs";
import { compile } from "../../core/rule.mjs";
import { KIT_PROMPT_MAX, KIT_SKILL_DESC_MAX, KIT_SKILL_INDEX_MAX, promptSize, serverDigest, serverSecrets, skillIndexSize, validateKitSizes } from "../../harness/kit.mjs";
import { briefing, packOf } from "../task.mjs";
import { MODELS, offeredModels } from "../session/models.mjs";
import { knowledge } from "./skill.mjs";
import { manifest, allowed, preview, consent } from "./consent.mjs";
import { address, cohort, fold } from "./version.mjs";
import { atPlace, boundary, resolve, version, where, may, absent } from "./read.mjs";
import { textOf } from "./capture.mjs";

const sum = data => hash("sha256", JSON.stringify(data));
const defaults = ["read", "edit", "shell", "web", "browser", "agents", "swarm"];
const types = { prompt: "prompt", instruction: "instructions", skill: "skills", server: "servers", plugin: "plugins" };
const slotOf = place => fold(place).slice(5).replace(/\/skill\.md$|\.(md|json)$/, "");
const order = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const isDraft = Symbol("kit draft");

export function fixed(hub, row) {
  const zones = [null, ...hub.modules.zone.chain(row.zone)];
  for (const zone of zones.slice(0, -1)) {
    const earlier = atPlace(hub, { zone, fold: row.fold });
    if (earlier?.version && earlier.data?.fixed) fail("content", where(earlier) + " is fixed and cannot be replaced");
  }
}

function factRule(text) {
  const rule = compile(text);
  const names = new Set(["role", "roles", "zone", "type", "tags", "class", "harness", "model"]);
  for (const name of rule.names.keys()) if (!names.has(name)) fail("content", "there is no kit fact " + name);
  return rule;
}

export function kitFields(type, row, values) {
  const { env, headers, ...given } = values;
  const data = type.fill(given);
  if (data.when) factRule(data.when);
  if (type.is("server")) {
    for (const [key, group] of Object.entries({ env, headers })) {
      if (group == null) continue;
      if (typeof group !== "object" || Array.isArray(group)) fail("content", key + " needs names");
      for (const [name, value] of Object.entries(group))
        if (typeof value !== "string" || !/^secret:[\w.-]+$/.test(value)) fail("content", name + " needs a secret reference");
      data[key] = group;
    }
    if (!data.off && !!data.command === !!data.url) fail("content", "give a server command or its URL");
    if (data.url) {
      let url;
      try { url = new URL(data.url); } catch { fail("content", "give a plain HTTPS server URL"); }
      if (url.protocol !== "https:" || url.username || url.password || url.search) fail("content", "give a plain HTTPS server URL");
    }
  } else if (env != null || headers != null) fail("content", "only a server has env or headers");
  if (type.is("plugin") && !data.off && !/^[\da-f]{12,64}$/i.test(data.commit ?? data.digest ?? "")) fail("content", "pin the plugin to a commit or digest");
  if (data.name && !type.is("skill") && fold(data.name) !== slotOf(row.place).split("/").at(-1)) fail("content", "use the part name as its filename");
  return data;
}

const plain = text => text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
function selected(hub, a, root) {
  const head = version(hub, a.id, a.version);
  return head?.share && !cohort(root, head.share) ? version(hub, a.id, head.previous) : head;
}
function layer(hub, zone, root) {
  const entries = hub.tables.artifact.all("WHERE zone IS ? AND fold>='/kit/' AND fold<'/kit0' AND era IS NULL AND gone IS NULL AND NOT coalesce(held,0) AND version>0 ORDER BY fold", zone);
  const files = new Map(), items = [];
  for (const a of entries) {
    const v = selected(hub, a, root);
    if (!v) continue;
    const [, , kind, name] = a.fold.split("/");
    const author = v.origin === 0 ? null : v.by;
    if (kind === "skill") {
      const slot = "skill/" + name;
      if (!files.has(slot)) files.set(slot, { author, files: [] });
      const folder = files.get(slot);
      if (folder.author !== author) folder.author = null;
      folder.files.push({ path: a.place.split("/").slice(4).join("/"), digest: v.digest, bytes: v.bytes });
      if (a.fold !== "/kit/" + slot + "/skill.md") continue;
    }
    const slot = slotOf(a.place);
    const part = { ...Object.fromEntries(Object.entries(v.data).filter(([,x]) => x != null)),
      slot, kind, name: v.data.name ?? slot.slice(kind.length + 1), from: where(a) + "@" + v.n,
      id: a.id, version: v.n, author, digest: v.digest };
    if (kind === "prompt" || kind === "instruction") part.text = plain((hub.objects.review(v.digest) ?? hub.objects.inline(v.digest)).toString());
    items.push(part);
  }
  for (const part of items) if (part.kind === "skill") {
    Object.assign(part, files.get(part.slot));
    part.digest = manifest(part.files);
    part.runs = part.files.some(f => /^(?:scripts|bin)\//i.test(f.path) || !/\.(?:md|txt|json|ya?ml|toml|csv|png|jpe?g|webp)$/i.test(f.path));
  }
  return items;
}

export function install(hub) {
  const holder = "program/skills";
  hub.live.contextSkills = hub.store.tx(() => {
    hub.objects.free(holder);
    return skills().map(info => {
      const { name } = info, body = sourceOf(name);
      const digest = hub.objects.now(body, { holder });
      return { ...info, kind: "skill", slot: "skill/" + name, from: "program:/kit/skill/" + name + "/SKILL.md",
        author: "program", digest, files: [{ path: "SKILL.md", digest, bytes: Buffer.byteLength(body) }] };
    });
  });
}

function program(hub, role) {
  const base = role && !["program", "user", "person"].includes(role)
    ? (hub.modules.post?.baseRole ? hub.modules.post.baseRole(hub, role) : role) : null;
  return [...new Set(["common", base].filter(Boolean))].map(name => {
    const text = guide(name);
    return { name, slot: "instruction/" + name, kind: "instruction", text, digest: sum(text),
      from: "program:/kit/instruction/" + name + ".md", author: "program" };
  });
}
function posts(hub, s) {
  const all = hub.modules.post.posts(hub, s);
  if (!all.length && (s.zone || s.role)) all.push({ zone: s.zone, role: s.role, main: true });
  return all.sort((a, b) => +(!!a.main) - +(!!b.main) || order(fold(a.zone ?? ""), fold(b.zone ?? "")) || order(a.role, b.role));
}

function activePost(hub, s, roles, task, { zoneOverride, roleOverride } = {}) {
  if (zoneOverride !== undefined || roleOverride !== undefined)
    return { zone: zoneOverride ?? s.zone, role: roleOverride ?? s.role };
  if (task && s.name) {
    if (task.state === "verify" && task.verifier === s.name) {
      const seat = roles.find(p => p.zone === task.zone && hub.modules.post.baseRole(hub, p.role) === "verify")
        ?? roles.find(p => hub.modules.post.baseRole(hub, p.role) === "verify");
      return { zone: task.zone, role: seat?.role ?? "verify" };
    }
    if (task.state === "doing" && task.owner === s.name) {
      const seat = roles.find(p => p.zone === task.zone && p.main)
        ?? roles.find(p => p.zone === task.zone && hub.modules.post.baseRole(hub, p.role) !== "verify")
        ?? roles.find(p => p.zone === task.zone);
      return { zone: task.zone, role: seat?.role ?? s.role };
    }
  }
  return { zone: s.zone, role: s.role };
}

function whenValues(expr, keys) {
  if (!expr) return [];
  try {
    const rule = factRule(expr);
    if (!keys.some(k => rule.names.has(k))) return [];
  } catch { return []; }
  return [...expr.matchAll(/["']([^"'\\]+)["']/g)].map(m => m[1]);
}

function kitZones(hub, zone, draftWhen) {
  const open = hub.tables.zone.all("WHERE state IS NOT 'closed' ORDER BY id");
  const under = z => zone == null || z === zone || z?.startsWith(zone + ".");
  const descendants = open.map(z => z.id).filter(id => id !== zone && under(id));
  if (descendants.length <= 50) return [zone ?? null, ...descendants];
  const interesting = new Set([zone ?? null]);
  for (const z of open) if (under(z.id) && z.goal) interesting.add(z.id);
  for (const z of whenValues(draftWhen, ["zone"])) if (under(z) && open.some(o => o.id === z)) interesting.add(z);
  for (const r of hub.store.all("SELECT DISTINCT zone FROM artifact WHERE fold>='/kit/' AND fold<'/kit0' AND era IS NULL AND gone IS NULL AND NOT coalesce(held,0) AND version>0"))
    if (under(r.zone)) interesting.add(r.zone ?? null);
  for (const r of hub.store.all("SELECT DISTINCT zone FROM session WHERE ended IS NULL"))
    if (under(r.zone)) interesting.add(r.zone ?? null);
  return [...interesting];
}

function kitRoles(hub, zone, draftWhen) {
  const roles = new Set(["common", ...(hub.modules.post?.BUILTIN_ROLES ?? ["lead", "coord", "plan", "design", "build", "fix", "verify", "docs", "research", "reader"])]);
  if (hub.modules.type?.board?.(hub, "role")) {
    for (const t of hub.modules.type.list(hub, "role", { zone: zone ?? undefined })) {
      roles.add(t.scope ? t.scope + ":" + t.id : t.id);
      roles.add(t.id);
    }
  }
  for (const r of whenValues(draftWhen, ["role", "roles"])) roles.add(r);
  const chain = zone == null ? [null] : [null, ...hub.modules.zone.chain(zone)];
  for (const z of chain) {
    for (const item of layer(hub, z, "preview")) {
      if (item.kind === "prompt" || item.kind === "instruction" || item.kind === "skill") {
        for (const r of whenValues(item.when, ["role", "roles"])) roles.add(r);
      }
    }
  }
  return [...roles];
}

export function checkKitText(hub, row, text, values = {}, versionN = null) {
  const slot = slotOf(row.place), kind = slot.split("/")[0], zone = row.zone ?? null;
  const ref = where(row);
  const draft = kind === "skill"
    ? { ...values, name: values.name ?? slot.slice(kind.length + 1), description: values.description ?? "", zone, slot, kind, from: ref + "@" + (versionN ?? 1), [isDraft]: true }
    : { ...values, zone, slot, kind, from: ref, text: plain(text), [isDraft]: true };
  for (const z of kitZones(hub, zone, draft.when)) {
    for (const role of kitRoles(hub, z, draft.when)) {
      of(hub, { name: "preview", zone: z, role }, { draft });
    }
  }
  const sessions = zone == null
    ? hub.tables.session.all("WHERE ended IS NULL AND role IS NOT 'program'")
    : hub.tables.session.all(`WHERE ended IS NULL AND role IS NOT 'program' AND
      (zone=? OR zone LIKE ? OR name IN (SELECT session FROM post WHERE ended IS NULL AND (zone=? OR zone LIKE ?)))`, zone, zone + ".%", zone, zone + ".%");
  for (const s of sessions) of(hub, s, { draft });
}

function fitText(hub, kit, draft) {
  if (promptSize(kit) <= KIT_PROMPT_MAX) return;
  const zh = hub.setting("userLanguage") === "zh";
  const parts = [...kit.prompt, ...kit.instructions];
  const candidate = draft && parts.find(p => p[isDraft]);
  if (candidate) {
    const otherSize = () => promptSize({
      prompt: kit.prompt.filter(p => p !== candidate),
      instructions: kit.instructions.filter(p => p !== candidate)
    });
    // Legacy boards may already exceed the limit without this draft; isolate only those existing parts first.
    for (const part of parts.filter(p => p.id && p !== candidate).sort((a, b) => b.text.length - a.text.length || a.id - b.id)) {
      if (otherSize() <= KIT_PROMPT_MAX) break;
      const list = kit[types[part.kind]];
      list.splice(list.indexOf(part), 1);
    }
    const total = promptSize(kit);
    if (total <= KIT_PROMPT_MAX) return;
    const n = kit.prompt.length + kit.instructions.length - 1;
    fail("content", zh
      ? `${candidate.from} 有 ${candidate.text.length} 字符，加上其他 ${n} 项共 ${total} 字符，超过上限 ${KIT_PROMPT_MAX}。`
      : `${candidate.from} has ${candidate.text.length} characters; with ${n} other parts the kit would hold ${total} of ${KIT_PROMPT_MAX}.`);
  }
  // Older boards may already exceed the limit. Keep the built-in instructions intact.
  for (const part of parts.filter(p => p.id).sort((a, b) => b.text.length - a.text.length || a.id - b.id)) {
    const list = kit[types[part.kind]];
    list.splice(list.indexOf(part), 1);
    kit.waits.push({ name: part.slot, digest: part.digest, from: part.from,
      say: zh ? `内容过长：${part.from}，整套上限为 ${KIT_PROMPT_MAX} 字符。` : `too long: ${part.from}; the kit limit is ${KIT_PROMPT_MAX} characters.` });
    if (promptSize(kit) <= KIT_PROMPT_MAX) break;
  }
}

const skillLine = p => `${p.name ?? ""}: ${p.description ?? ""} ${p.from ?? p.folder ?? ""}`;

function fitSkills(hub, kit, draft) {
  const zh = hub.setting("userLanguage") === "zh";
  const candidate = draft && kit.skills.find(p => p[isDraft]);
  if (candidate) {
    if (skillIndexSize(kit.skills) <= KIT_SKILL_INDEX_MAX) return;
    const otherSize = () => skillIndexSize(kit.skills.filter(p => p !== candidate));
    // Legacy boards may already exceed the limit without this draft; isolate only those existing custom skills first.
    for (const part of kit.skills.filter(p => p.id && p !== candidate)
      .sort((a, b) => skillLine(b).length - skillLine(a).length || a.id - b.id)) {
      if (otherSize() <= KIT_SKILL_INDEX_MAX) break;
      kit.skills.splice(kit.skills.indexOf(part), 1);
    }
    const total = skillIndexSize(kit.skills);
    if (total <= KIT_SKILL_INDEX_MAX) return;
    const own = skillLine(candidate).length;
    fail("large", zh
      ? `${candidate.from} 的清单项有 ${own} 字符，技能清单将达到 ${total} 字符，超过上限 ${KIT_SKILL_INDEX_MAX}：请缩短说明或限制加载角色。`
      : `${candidate.from} (${own} characters) would put the skill list at ${total} of ${KIT_SKILL_INDEX_MAX} characters: shorten descriptions or restrict the roles that load it.`);
  }
  // Older boards or multi-post combinations may already exceed the limit. Keep shipped skills intact.
  for (const part of [...kit.skills].filter(p => p.id && String(p.description ?? "").length > KIT_SKILL_DESC_MAX)) {
    kit.skills.splice(kit.skills.indexOf(part), 1);
    kit.waits.push({ name: part.slot, digest: part.digest, from: part.from,
      say: zh ? `说明过长：${part.from}，上限为 ${KIT_SKILL_DESC_MAX} 字符。` : `description too long: ${part.from}; the limit is ${KIT_SKILL_DESC_MAX} characters.` });
  }
  if (skillIndexSize(kit.skills) <= KIT_SKILL_INDEX_MAX) return;
  for (const part of kit.skills.filter(p => p.id)
    .sort((a, b) => skillLine(b).length - skillLine(a).length || a.id - b.id)) {
    kit.skills.splice(kit.skills.indexOf(part), 1);
    kit.waits.push({ name: part.slot, digest: part.digest, from: part.from,
      say: zh ? `技能清单过长：${part.from}，上限为 ${KIT_SKILL_INDEX_MAX} 字符。` : `skill list too long: ${part.from}; the limit is ${KIT_SKILL_INDEX_MAX} characters.` });
    if (skillIndexSize(kit.skills) <= KIT_SKILL_INDEX_MAX) break;
  }
}

function kitViewer(hub, s, viewer, zone) {
  if (s.name && s.name !== "preview") {
    const live = hub.tables.session?.get(s.name);
    if (live && live.ended == null && live.state !== "closed") {
      const hasPost = hub.tables.post?.first("WHERE session=? AND ended IS NULL AND state='held'", live.name);
      if (hasPost) return personCaller(hub, live.person || "user", live.end, live.name);
    }
  }
  if (viewer) return viewer;
  const person = s.person || "user";
  if (person === "user") return { ...local, zone: zone ?? s.zone ?? null };
  return { name: person, person, role: "member", trust: "member", zone: zone ?? s.zone ?? null };
}

export function of(hub, session, { show, paths = true, zoneOverride, roleOverride, taskOverride, draft, required, viewer } = {}) {
  const s = typeof session === "string" ? hub.tables.session.get(session) : session;
  const roles = s.name === "preview" ? (s.zone || s.role ? [{ zone: s.zone, role: s.role, main: true }] : []) : posts(hub, s);
  const root = s.root ?? s.name ?? "preview";
  const taskId = taskOverride !== undefined ? taskOverride : s.task;
  const task = taskId && hub.tables.task.get(taskId);
  const active = activePost(hub, s, roles, task, { zoneOverride, roleOverride });
  const facts = { role: active.role, roles: roles.map(p => p.role), zone: active.zone, type: task?.kind,
    tags: task?.spec?.tags, class: task?.class, harness: s.harness, model: s.model };
  const zoneIds = [...roles.map(p => p.zone), active.zone].filter(Boolean);
  const zones = [...new Set(zoneIds.flatMap(z => hub.modules.zone.chain(z)))].sort((a, b) => a.split(".").length - b.split(".").length);
  const fromZone = z => {
    const list = layer(hub, z, root);
    if (!draft || draft.zone !== z) return list;
    return [...list.filter(p => p.slot !== draft.slot), draft];
  };
  if (!hub.live.contextSkills && hub.objects && !hub.store.readOnly) install(hub);
  const items = [...program(hub, active.role), ...(hub.live.contextSkills ?? []), ...[null, ...zones].flatMap(fromZone)];
  if (task?.spec?.kit?.length) {
    const refZone = active.zone ?? task.zone ?? s.zone ?? null;
    const refBoundary = boundary(hub, refZone);
    if (active.zone && task.zone && boundary(hub, task.zone) !== refBoundary)
      fail("missing", "there is no such task kit part");
    const actor = kitViewer(hub, s, viewer, refZone);
    for (const ref of task.spec.kit) {
      const key = address(ref, refZone);
      const a = resolve(hub, actor, key);
      if (!a || (viewer && viewer !== actor && !resolve(hub, viewer, key)) || boundary(hub, a.zone) !== refBoundary)
        fail("missing", "there is no such task kit part");
      const item = layer(hub, a.zone, root).find(p => p.id === a.id);
      if (!item) fail("content", "the task does not name a kit part");
      items.push(item);
    }
  }
  const result = { session: s.name, posts: roles.map(r => [r.zone, r.role].join("/")),
    prompt: [], instructions: [], skills: [], servers: [], plugins: [], waits: [], away: [] };
  const effective = new Map(), denied = new Set(), sources = [];
  let must = false;
  for (const item of items) {
    if (item.when && factRule(item.when).run(facts) !== true) continue;
    const prior = effective.get(item.slot);
    if (prior?.fixed && prior.from !== item.from) fail("content", prior.from + " is fixed");
    if (prior?.from === item.from && !item.off) continue;
    if (item.kind === "tools") {
      for (const tool of item.deny ?? []) denied.add(tool);
      must ||= !!item.must;
    }
    sources.push([item.slot, item.from, item.digest]);
    if (item.off) {
      effective.delete(item.slot);
      result.away.push({ name: item.slot, by: item.from, from: prior?.from });
    } else effective.set(item.slot, prior ? { ...item, replaces: prior.from } : item);
  }
  const tools = [];
  for (const [slot, part] of effective) {
    if (part.kind === "tools") { tools.push(part); continue; }
    const runs = part.runs || part.kind === "server" || part.kind === "plugin";
    if (runs) {
      const secrets = serverSecrets(part);
      if (show === slot) return { name: slot, digest: part.digest, secrets, from: part.from, command: part.command, args: part.args,
        ...(part.kind === "server" && secrets.length && { for: "server/" + serverDigest(part) }) };
      const person = s.person ?? "user";
      if (part.author !== person && !part.from.startsWith("program:/")) {
        if (!allowed(hub, person, part.digest, secrets)) {
          const say = hub.setting("userLanguage") === "zh"
            ? "未获本机许可，暂未提供：请在本机运行 swarm kit allow " + slot
            : "Not delivered until allowed locally. Review it with swarm kit allow " + slot;
          result.waits.push({ name: slot, digest: part.digest, from: part.from, secrets, say });
          continue;
        }
        required?.push({ digest: part.digest, secrets });
      }
    }
    result[types[part.kind]].push({ ...part, runs: !!runs });
  }
  if (show) fail("missing", hub.setting("userLanguage") === "zh"
    ? "没有这个可执行组件。请用 swarm kit show 查看可用组件。" : "There is no executable part with that name. Run swarm kit show to see available parts.");
  const allow = [...new Set(tools.some(t => t.allow) ? tools.flatMap(t => t.allow ?? []) : defaults)].filter(t => !denied.has(t));
  const code = [...new Set(tools.flatMap(t => t.code ?? []))].filter(t => allow.includes(t));
  if (tools.some(t => t.allow) && !allow.length) fail("content", "the required tool set is empty");
  result.tools = { allow, deny: [...denied], code, must, from: tools.map(t => t.from) };
  const zone = active.zone && hub.tables.zone.get(active.zone);
  const target = zone?.chief === s.name ? zone.parent : active.zone;
  const contact = boundary(hub, target) === boundary(hub, active.zone) && chiefOf(hub, target);
  const goal = (active.zone && hub.modules.zone.goalOf?.(hub, active.zone, { owner: false })) ?? zone?.goal ?? "";
  const taskRow = s.task && hub.tables.task?.get(s.task);
  const taskRef = taskRow?.number ? "T" + taskRow.number : null;
  const proofRef = taskRow?.spec?.proof ? "P" + taskRow.spec.proof : null;
  const chiefName = contact && contact.name !== s.name ? contact.name : s.person ?? "user";
  const hasGit = Boolean(s.branch || s.cwd && fs.existsSync(path.join(s.cwd, ".git")));
  const branchText = !paths ? "" : s.branch === false ? "detached checkout"
    : s.branch ?? (s.cwd && !hasGit ? "none (no git repository; deliver with swarm write or message and hand in without a commit)" : "not assigned");
  const values = {
    NAME: s.name ?? "preview", ROLE: active.role ?? "common",
    ZONE: zone ? active.zone + ", " + zone.title : "the whole swarm", GOAL: goal,
    TASK: taskRef ?? "none (run swarm next)",
    FOLDER: paths && s.name ? path.join(AGENTS, s.name) : "",
    CHECKOUT: paths ? s.cwd ?? "" : "",
    BRANCH: branchText,
    CHIEF: chiefName
  };
  for (const part of [...result.prompt, ...result.instructions]) {
    part.text = personalize(fill(part.text, values), { taskRef, proofRef, chiefName });
  }
  fitText(hub, result, draft);
  fitSkills(hub, result, draft);
  validateKitSizes(result);
  const indexLen = skillIndexSize(result.skills);
  result.size = indexLen + [...result.prompt, ...result.instructions].map(p => p.text).join("\n\n").length;
  result.sources = sources;
  result.digest = sum([sources, result.tools, result.waits.map(w => w.digest)]);
  return result;
}

export function authorize(hub, session, slot, caller, response = {}) {
  const part = { ...of(hub, session, { show: fold(slot) }), no: !!response.no };
  if (!response.ticket) return { ...part, ...preview(hub, caller, part) };
  const result = consent(hub, caller, { ...part, ticket: response.ticket, confirmed: response.confirmed });
  hub.emit("kit.allowed", { by: caller.name, data: result });
  return { ...result, secrets: part.secrets };
}
export function refresh(hub, s) {
  const session = typeof s === "string" ? hub.tables.session.get(s) : s;
  const kit = of(hub, session);
  if (session.task) for (const part of kit.instructions) {
    if (!part.id || hub.store.value("SELECT 1 FROM used WHERE task=? AND entry=?", session.task, part.id)) continue;
    const entry = hub.tables.artifact.get(part.id), head = version(hub, entry.id, entry.version);
    if (head.previous && head.share < 100) hub.emit("kit.tried", { ref: "artifact/" + part.id, zone: session.zone, by: session.name,
      data: { entry: part.id, n: part.version, task: session.task } });
  }
  if (session.kit !== kit.digest) {
    hub.store.run("INSERT OR IGNORE INTO kit VALUES (?,?,?)", kit.digest, JSON.stringify(kit.sources), hub.now());
    hub.store.run("DELETE FROM kit_use WHERE session=?", session.name);
    for (const [, ref] of kit.sources) {
      if (ref.startsWith("program:")) continue;
      const key = address(ref), row = atPlace(hub, key);
      if (row) hub.store.run("INSERT OR REPLACE INTO kit_use VALUES(?,?,?)", session.name, row.id, key.n);
    }
    hub.tables.session.set(session.name, { kit: kit.digest });
    hub.emit("kit.changed", { by: "hub", ref: "session/" + session.name, zone: session.zone,
      data: { session: session.name, digest: kit.digest, waits: kit.waits.map(w => w.name) } });
  }
  return kit;
}

export function kitWords(kit) {
  if (Array.isArray(kit)) return kit.join("\n") || "All sessions have the current kit.";
  if (kit.text) return kit.trial ? kit.text + "\n\n" + kit.trial.say : kit.text;
  if (kit.description) return kit.name + ": " + kit.description;
  if (!kit.sources) return [kit.name, kit.from].filter(Boolean).join("  ");
  const lines = kit.sources.map(([name, from]) => name + "  " + from);
  for (const part of kit.instructions) if (part.trial) lines.push(part.name + ": " + part.trial.say);
  if (kit.tools.deny.length) lines.push("Not allowed: " + kit.tools.deny.join(", "));
  for (const part of kit.waits) lines.push(part.name + ": " + part.say);
  return lines.join("\n") || "No parts apply to this session.";
}
export function show(hub, { agent, role, zone, task, part, behind }, caller) {
  const session = agent ? hub.tables.session.get(agent.replace(/^@/, "")) ?? absent()
    : { name: caller.name, person: caller.person, role: role ?? (caller.name === caller.person ? "common" : caller.role), zone: zone ?? caller.zone, task };
  if (session.name !== caller.name && !may(hub, caller, "lead", session.zone) ||
      session.zone && !may(hub, caller, "see", session.zone) ||
      zone && !may(hub, caller, "see", zone)) absent();
  if (behind) {
    const rows = (zone ?? session.zone) != null
      ? hub.tables.session.all("WHERE zone IS ? AND ended IS NULL", zone ?? session.zone)
      : hub.tables.session.all("WHERE ended IS NULL");
    return rows
      .filter(s => s.role !== "program" && s.origin !== "program" && (s.name === caller.name || may(hub, caller, "lead", s.zone)) && s.kit !== of(hub, s).digest)
      .map(s => s.name);
  }
  const kit = of(hub, session, {
    paths: caller.proof === "terminal" || caller.name === session.name && !caller.remote,
    viewer: caller,
    ...(agent && zone !== undefined && { zoneOverride: zone }),
    ...(agent && role !== undefined && { roleOverride: role }),
    ...(agent && task !== undefined && { taskOverride: task })
  });
  for (const instruction of kit.instructions) {
    if (!instruction.id) continue;
    const trial = trialResults(hub, instruction.id);
    if (!trial) continue;
    const { now, before } = trial;
    trial.say = hub.setting("userLanguage") === "zh"
      ? `一次通过：第 ${now.version} 版 ${now.good}/${now.n}，第 ${before.version} 版 ${before.good}/${before.n}。`
      : `Passed on the first attempt: ${now.good} of ${now.n} on version ${now.version}, ${before.good} of ${before.n} on version ${before.version}.`;
    instruction.trial = trial;
  }
  if (!part) return kit;
  return [...kit.prompt, ...kit.instructions, ...kit.skills, ...kit.servers, ...kit.plugins].find(p => p.slot === fold(part)) ?? absent();
}

const fill = (text, values) => text.replace(/\{([A-Z]+)\}/g, (all, key) => values[key] ?? all);
function personalize(text, { taskRef, proofRef, chiefName }) {
  let out = text.replace(/@ben\b/g, "@" + chiefName).replace(/swarm answer 58 /g, "swarm answer <id> ");
  if (taskRef) {
    out = out
      .replace(/\bT12\b/g, taskRef)
      .replace(/--request T5\b/g, "--request " + taskRef)
      .replace(/--task T5\b/g, "--task " + taskRef);
  } else {
    out = out
      .replace(/swarm task show T12\b/g, "swarm next")
      .replace(/\bT12\b/g, "<task>")
      .replace(/--request T5\b/g, "--request <request>")
      .replace(/--task T5\b/g, "--task <request>");
  }
  if (proofRef) out = out.replace(/\bP8\b/g, proofRef);
  return out;
}
export function waitsNote(kit, zh = false) {
  if (!kit?.waits?.length) return "";
  const title = zh ? "# 未提供的工具配置" : "# Kit parts not delivered";
  return title + "\n\n" + kit.waits.map(w => "- " + w.name + ": " + w.say).join("\n");
}
export function brief(hub, s, text, { skills: installedSkills } = {}) {
  const kit = of(hub, s);
  const work = s.task ? packOf(hub, hub.tables.task.get(s.task)) : [];
  const about = briefing(hub, work, s);
  const available = s.role === "plan" && [...new Set([...offeredModels(hub, s), ...Object.keys(MODELS).filter(model => hub.modules.dispatch.account(hub, model))])];
  const hasGround = kit.instructions.some(p => p.slot === "instruction/ground");
  const base = hasGround || boundary(hub, s.zone) ? null : hub.store.value("SELECT base FROM period ORDER BY end DESC, name DESC LIMIT 1");
  const from = s.before && hub.tables.session.get(s.before)?.era === s.era && textOf(path.join(AGENTS, s.before, "handover.md"));
  const primarySkills = [];
  const bodies = [...kit.prompt, ...kit.instructions].map(p => {
    return p.text.replace(/^Skills:\s*([^\n]+)$/gm, (_, list) => {
      for (const m of list.matchAll(/\bswarm-[a-z0-9-]+\b/g)) if (!primarySkills.includes(m[0])) primarySkills.push(m[0]);
      return "";
    }).replace(/\n{3,}/g, "\n\n").trim();
  }).filter(Boolean);
  const skillLines = [];
  if (primarySkills.length) skillLines.push("Skills (primary): " + primarySkills.join(", ") + " (`swarm help`, `swarm guide <name>`).");
  if (installedSkills?.length) {
    skillLines.push("Available skills:\n" + installedSkills.map(k => "- " + k.name + ": " + k.folder).join("\n"));
  }
  const closing = s.role === "plan"
    ? "Start with the order itself. Ask for any required human decision first; otherwise write and load the task book."
    : "For an unclear detail choose the sensible option and mention it in your report.";
  return [
    ...bodies, skillLines.join("\n"), base && "# New ground\n\n" + base,
    waitsNote(kit, hub.setting("userLanguage") === "zh"),
    available && "Models available now: " + (available.join(", ") || "none") + ". Leave model unset for automatic selection.",
    knowledge(hub, s.zone),
    s.parent && "You are helping @" + s.parent + ". Your final answer goes back automatically. Work on the part they described.",
    about && "# Your work\n\n" + about, text && "# What you were told\n\n" + text,
    from && "# Handover of " + s.before + "\n\nYou take over from " + s.before + "; its conversation: swarm talk find --agent " + s.before + " words.\n\n" + from,
    closing
  ].filter(Boolean).join("\n\n");
}
