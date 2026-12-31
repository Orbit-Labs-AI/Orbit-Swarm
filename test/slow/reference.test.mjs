import "../home.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CODE } from "../../core/paths.mjs";
import { MODULES } from "../../core/modules.mjs";
import { declared } from "../../core/frame.mjs";
import { moduleMap, reference } from "../../tools/docs.mjs";

// Run at the release cut, after the last contributor has changed the installed table.
test("U7 release reference matches every installed command, path, error and module", () => {
  const table = declared(MODULES);
  const pages = { ...reference(table), "modules.md": moduleMap(MODULES, { version: table.version }) };
  for (const [name, body] of Object.entries(pages)) {
    assert.ok(readFileSync(join(CODE, "docs", name), "utf8") === body,
      name + " is behind the installed table; run node tools/docs.mjs --installed");
  }
});
