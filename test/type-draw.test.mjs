import "./home.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { board, get, draw, figures, cause } from "../modules/type.mjs";
import { build } from "../modules/type/registry.mjs";
import { table } from "../core/table.mjs";
import { local, through } from "../core/rights.mjs";
import { help as renderHelp } from "../surface/help.mjs";
import { lex, parse } from "../surface/line.mjs";
import { bridge } from "../surface/mcp.mjs";
import { kernel } from "./kernel.mjs";

const builtin = { board: "notice", id: "send", title: "Send externally", zh: "对外发送", about: "Permanently publish a report.", differs: "Sends outside.",
  fields: { what: { type: "text", must: true }, size: { type: "number", min: 1 }, public: { type: "flag" } }, rules: { cause: "report:{what}" } };
const own = { board: "notice", id: "hide", base: "send", title: "Local", about: "Nothing leaves.", differs: "Uses a new name.",
  fields: { what: { zh: "名称" }, version: { type: "text", match: "\\d+", must: true }, colour: { type: "one", choices: ["gold","blue"], value: "blue" } },
  rules: { says: { en: { title: "Nothing leaves", why: "A local report." } }, cause: "report:{what}:{version}", due: "4h" } };
function setup() {
  const h = {};
  board(h, "notice", { builtins: [builtin], keys: {
    cause: { type: "template", order: "finer", about: "binding" }, says: { type: "words", order: "free", about: "words" },
    due: { type: "span", order: "less", about: "deadline" }
  } });
  const parent = get(h, "notice", "send");
  return (file = own) => build(h,file,parent,{ scope: "red", by: "writer" });
}
test("J3 user patterns must not repeat a group of alternatives", () => {
  const make = setup();
  const bad = { ...own, fields: { ...own.fields, version: { type: "text", match: "(a|b)+" } } };
  assert.throws(() => make(bad), { code: "content" });
});

test("J3 own words cannot remove the original act, target or purpose", () => {
  const make = setup(), type = make(), data = { what: "file", size: 7, version: "1" };
  const { fixed, form, schema, help } = draw(type, data);
  assert.equal(fixed.act, builtin.title);
  assert.equal(fixed.purpose, builtin.about);
  assert.deepEqual(fixed.target, { what: "file", size: 7, public: null });
  assert.equal(form.type, "notice/red:hide@1");
  assert.equal(form.fields[0].name, "what");
  assert.equal(form.options.find(x => x.name === "due").max, 14400000);
  assert.equal(schema.additionalProperties,false);
  assert.deepEqual(schema.required, ["what","version"]);
  assert.deepEqual(schema.properties.colour.enum, ["gold","blue"]);
  assert.equal(schema.properties.size.minimum, 1);
  assert.equal(help, undefined);
  assert.deepEqual(figures(type).map(x => x.name).sort(),["colour","public","size"]);
  assert.equal(cause(type, { what: "a:b!/", version: null }), "send:report:a%3Ab%21%2F:!");
  assert.notEqual(cause(type, { ...data, version: "" }), cause(type,{ ...data,version:null }));
  for (const rules of [{ cause: "erase:{what}" },{ cause: "report:{version}" },{ cause: "report:{what}{version}" },{ says: { en: { title: "{hidden}", why: "not here" } } },{ act: "nothing" }])
    assert.throws(() => make({ ...own, rules }), /prefix|keep|separate|hidden|act/);
});

test("J3 Own wording: every board's types appear in help and MCP tools/list, and every type show line parses", async t => {
  const h = kernel(t);
  await h.start();
  await h.do("zone.open", { args: { id: "core", title: "Core" } }, local);
  const examples = [
    ["release", "message", "send", ["send"]],
    ["speedup", "task", "task.add", ["task", "add"]],
    ["flaky", "tag", "task.add", ["task", "add"]],
    ["postmortem", "context", "write", ["write"]],
    ["node-cover", "check", "check.add", ["check", "add"]],
    ["python", "env", "run", ["run"]],
    ["auditor", "role", "agent.start", ["agent", "start"]]
  ];
  for (const [id] of examples) {
    const text = readFileSync(new URL("../examples/types/" + id + ".json", import.meta.url), "utf8");
    await h.do("type.add", { args: { file: { name: id + ".json", text }, zone: "core" } }, local);
  }
  const view = table(h, { visible: () => true, window: through(h, local), schema: true });
  for (const [id, , , cmd] of examples) {
    assert.ok(renderHelp(view, cmd).includes("core:" + id), "help " + cmd.join(" ") + " includes core:" + id);
  }
  assert.ok(renderHelp(view, ["task", "list"]).includes("core:flaky"));
  assert.ok(renderHelp(view, ["file", "list"]).includes("core:postmortem"));
  assert.ok(renderHelp(view, ["run"]).includes("core:node-cover"));

  const sent = [];
  const session = bridge({ version: view.version, describe: async () => view, watch: () => () => {} }, m => sent.push(m));
  await session.receive({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} } } });
  const tools = sent.at(-1).result.tools;
  const text = JSON.stringify(tools);
  assert.ok(Math.ceil(text.length / 3) < 1300);
  for (const [id] of examples) assert.ok(text.includes("core:" + id), "tools/list includes core:" + id);
  session.close();

  const fillOption = line => line
    .replace(/\[--set ([^=]+)=…\]/g, "--set $1=x")
    .replace(/\[--most …\]/g, "--most 2")
    .replace(/\[--(every|wait|due) …\]/g, "--$1 1h")
    .replace(/\[--at …\]/g, "--at 2027-01-01T09:00:00Z");

  for (const [id, boardName, expected] of examples) {
    const shown = h.read("type", { type: boardName + "/core:" + id }, local);
    assert.ok(shown.help, boardName + "/core:" + id + " has help");
    const requiredOnly = shown.help.replace(/\s*\[[^\]]+\]/g, "");
    const parsedReq = parse(view, lex(requiredOnly).slice(1));
    assert.equal(parsedReq.name, expected);
    const parsedAll = parse(view, lex(fillOption(shown.help)).slice(1));
    assert.equal(parsedAll.name, expected);
  }
  for (const nonManual of ["notice/send", "resource/account"]) {
    assert.equal(h.read("type", { type: nonManual }, local).help, undefined);
  }
  const boardCommands = { message: "send", task: "task.add", context: "write", check: "check.add", tag: "task.add", role: "agent.start", env: "run", figure: "stats.show" };
  for (const row of h.read("types", { all: true, limit: 500 }, local).rows) {
    if (row.abstract) continue;
    const shown = h.read("type", { type: row.name }, local);
    const expected = boardCommands[row.board];
    if (!expected) { assert.equal(shown.help, undefined, row.name); continue; }
    assert.equal(parse(view, lex(fillOption(shown.help)).slice(1)).name, expected, row.name);
  }
});
