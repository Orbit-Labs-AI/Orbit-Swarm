import { own, refuse } from "./fields.mjs";

const patterns = {
  span: "^\\d+(?:ms|s|m|min|h|d|w)$", count: "^(?:all|[1-9]\\d*|(?:[1-9]\\d?|100)%)$",
  address: "^@[\\w.*-]+(?:/[\\w*-]+)?$", ref: "^(?:[TMRC#]\\d+|A\\d+(?:@\\d+)?|[a-z]+/(?:[\\w.-]*:)?[a-z][\\w-]*(?:@\\d+)?)$"
};
function property(f) {
  const out = {};
  if (f.about) out.description = f.about;
  if (f.value !== undefined) out.default = f.value;
  if (f.choices) out.enum = f.choices;
  switch (f.type) {
    case "number": out.type = "number"; break;
    case "flag": out.type = "boolean"; break;
    case "list": out.type = "array"; out.items = property(f.each ?? { type: "text" }); break;
    default: out.type = "string";
  }
  if (f.type === "time") out.format = "date-time";
  if (patterns[f.type]) out.pattern = patterns[f.type];
  if (f.match?.length) {
    const patterns = f.match.map(m => ({ pattern: "^(?:" + m + ")$" }));
    if (patterns.length === 1) out.pattern = patterns[0].pattern;
    else out.allOf = patterns;
  }
  const bounds = { text: ["minLength","maxLength"], list: ["minItems","maxItems"], number: ["minimum","maximum"] }[f.type];
  if (bounds && f.min !== undefined) out[bounds[0]] = f.min;
  if (bounds && f.max !== undefined) out[bounds[1]] = f.max;
  return out;
}

function field(name, spec) {
  const result = { name, kind: spec.type };
  for (const k of ["zh","about","min","max","must","value","choices","match","kinds","of","each","from"])
    if (own(spec,k)) result[k] = spec[k];
  return result;
}

function fixed(type, data) {
  const base = type.program;
  const target = Object.fromEntries(Object.keys(base.fields).map(k => [k, own(data,k) ? data[k] : null]));
  return { act: type.act?.(base, data) ?? base.title, target, purpose: base.about, origin: { id: type.id, based: base.id, by: type.by } };
}

export function cause(type, data) {
  const template = type.take("cause");
  if (!template) refuse(type.id + " needs a cause");
  return type.program.id + ":" + template.replace(/\{([^{}]+)\}/g, (_, key) => {
    if (!own(data,key) || data[key] === undefined) refuse("missing " + key);
    if (data[key] === null) return "!";
    return encodeURIComponent(typeof data[key] === "object" ? JSON.stringify(data[key]) : String(data[key])).replaceAll("!", "%21");
  });
}

// How a type of each board is used from the command line. Notices and resources are not created by hand.
const lines = {
  message: (name, set) => ["swarm send", name, '"TEXT"', "--to @NAME", ...set],
  task: (name, set) => ["swarm task add", '"TITLE"', "--zone ZONE", "--type", name, ...set],
  context: (name, set) => ["swarm write", name, "FILE", '--title "TITLE"', ...set],
  check: name => ["swarm check add", "'NAME: `COMMAND` (read " + name + ")'", "--zone ZONE"],
  tag: name => ["swarm task add", '"TITLE"', "--zone ZONE", "--tags", name],
  role: name => ["swarm agent start", '"WHAT TO DO"', "--zone ZONE", "--role", name],
  env: name => ["swarm run", "'COMMAND'", "--zone ZONE", "--env", name],
  figure: name => ["swarm stats show", name]
};
const sendOptions = new Set(["at", "every", "most", "wait", "due"]);

export function draw(type, data = {}) {
  const name = (type.scope ? type.scope + ":" : "") + type.id;
  const order = type.chain.map(link => link.split(":").at(-1).split("@")[0]).reverse();
  const entries = Object.entries(type.fields).sort(([,a],[,b]) => order.indexOf(a.from) - order.indexOf(b.from));
  const fields = entries.map(([k,f]) => field(k,f)), options = [];
  for (const [k,d] of Object.entries(type.rules)) {
    if (d.fixed || d.onlyNone || d.starts || d.choices?.length === 1 && d.type !== "list" || d.min != null && d.min === d.max) continue;
    if (!["flag","one","time","span","number","text","list"].includes(d.type) || ["adds","fixed"].includes(d.order)) continue;
    options.push(field(k,d));
  }
  const form = { type: type.board + "/" + name + "@" + type.v, title: type.title, zh: type.zh, fields, options };
  if (type.rules.to?.value) form.to = type.rules.to.value;
  const required = fields.filter(f => f.must).map(f => f.name);
  const properties = Object.fromEntries(entries.map(([k,f]) => [k, property(f)]));
  const schema = { $schema: "https://json-schema.org/draft/2020-12/schema", type: "object", properties, required, additionalProperties: false };
  const set = [...required.map(k => "--set " + k + "=…"), ...fields.filter(f => !f.must).map(f => "[--set " + f.name + "=…]"),
    ...(type.board === "message" ? options.filter(f => sendOptions.has(f.name)).map(f => "[--" + f.name + " …]") : [])];
  return { form, schema, help: lines[type.board]?.(name, set).join(" "), fixed: fixed(type, data) };
}

export function figures(type) {
  const columns = [];
  for (const [name,field] of Object.entries(type.fields)) {
    if (["one","flag"].includes(field.type)) columns.push({ name, kind: "group" });
    if (["number","span"].includes(field.type)) columns.push({ name, kind: "distribution", measures: ["median","max"] });
  }
  for (const name of Object.keys(type.rules.result?.value ?? {}))
    if (type.rule("result",name).kind === "flag") columns.push({ name: "result." + name, kind: "rate" });
  return columns;
}
