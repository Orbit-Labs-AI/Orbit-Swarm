// What each plate shows: which windows of the board stand beside and above each other, how large each is, and what is open in it. All of them are windows of one swarm at one moment.
// A window is as large as here, neither scaled nor cut. A plate is 960 px wide, so its words are read in a README almost as large as on the page.
import { shown } from "./terminal.mjs";

export const WIDTH = 960, EDGE = 12, GAP = 16, INNER = WIDTH - 2 * EDGE;

const beside = (...parts) => ({ beside: parts }), above = (...parts) => ({ above: parts });
/** A window: AT is its address, given the names that the scene has for its tasks and sessions; ACT is what a person would do in it before the picture is taken. */
const window = (name, width, height, at, more = {}) => ({ name, width, height, at, ...more });
/** Only the place itself, without the navigation: one window of a plate shows where one is, the others needn't repeat it. */
const plain = ":root { --thumb: 0px !important; } nav { display: none !important; } #app { grid-template-columns: minmax(0, 1fr) !important; } :is(.pane, .alone) { margin: 0 !important; border: 0 !important; border-radius: 0 !important; box-shadow: none !important; height: 100dvh !important; }";
/** Without the head of a page, where the window beside it has the same one. */
const few = "main > .views, .headline > .wider, .compose .kind-line { display: none !important; }"; // the ways to choose, where nothing is chosen
const bare = ".sheet > header, .stage > .head { display: none !important; }";
/** Without what one can do there, where the window is small and shows how something went. */
const quiet = ".acts { display: none !important; }";
const task = (key) => (names) => "#/task/" + encodeURIComponent(names[key]), session = (key) => (names) => "#/session/" + names["at " + key];

const notice = (key) => (names) => "#/notices?item=" + names[key], message = (key) => (names) => "#/message/" + names[key];

/** What a person does to see the view NAME of a place, and what he does there. */
const view = (name, more) => async (page, words) => { await page.press("main button, main a", name); await more?.(page, words); };

export const plates = {
  sky: {
    grounds: ["dark"],
    layout: above(
      window("overview", INNER, 840, () => ""),
      window("zone", INNER, 480, () => "", { css: plain + bare, act: near })
    )
  },
  way: {
    grounds: ["light", "dark"],
    layout: above(
      beside(
        above(window("order", 472, 490, () => "", { css: plain + few, act: paste }), window("checks", 472, 306, task("ends"), { css: plain + bare, act: (page) => page.reach("Done when") })),
        window("plan", 448, 812, (names) => "#/tasks?of=" + names.ashore, { css: plain + few + ".node .why { display: none !important; }" })),
      window("task", INNER, 424, task("ends"), { css: plain + quiet })
    )
  },
  asks: {
    grounds: ["light", "dark"],
    layout: above(
      window("question", INNER, 710, notice("lift?")),
      beside(window("permission", 560, 740, () => "#/notices", { css: plain, act: (page) => page.press("main a, main button", "pmtiles") }), window("phone", 360, 740, () => "#/notices", { touch: true, act: decide }))
    )
  },
  messages: {
    grounds: ["light", "dark"],
    layout: above(
      window("list", INNER, 520, () => "#/messages"),
      beside(window("vote", 460, 500, message("store"), { css: plain + quiet }), window("relay", 460, 500, message("walk"), { css: plain + quiet }))
    )
  },
  library: {
    grounds: ["light", "dark"],
    layout: above(window("file", INNER, 558, () => "#/artifact/2"), window("list", INNER, 420, () => "#/library"))
  },
  team: {
    grounds: ["light", "dark"],
    layout: above(window("zones", INNER, 590, () => "#/team", { act: view("Zones and rights") }), window("members", INNER, 372, () => "#/team", { css: plain, act: view("Members and devices") }))
  },
  operations: {
    grounds: ["light", "dark"],
    layout: above(window("connections", INNER, 804, () => "#/operations", { css: plain }), window("trouble", INNER, 560, () => "#/trouble/1", { css: plain }))
  },
  figures: {
    grounds: ["light", "dark"],
    layout: above(window("flow", INNER, 428, () => "#/stats"), beside(window("target", 460, 712, task("module fast"), { css: plain + quiet }), window("models", 460, 712, () => "#/stats", { css: plain + few, act: view("Models") })))
  },
  terminal: {
    grounds: ["light", "dark"],
    layout: above(
      { ...window("top", INNER, 556), draw: ({ terminal }) => shown("swarm top", terminal.top) },
      beside({ ...window("lines", 560, 320), draw: ({ terminal }) => shown("harbour-map", terminal.said.slice(0, 1)) }, window("page", 360, 320, task("ends"), { css: plain + quiet }))
    )
  },
  everywhere: {
    grounds: ["light", "dark"],
    layout: beside(window("tablet", 560, 720, () => "#/messages", { touch: true }), window("phone", 360, 720, () => "#/notices", { touch: true, act: decide }))
  }
};

/** Goes near one zone, and back to the top of the page, which has moved to where its name stood. */
async function near(page, words) {
  await page.press("button.zone", words.zones.paths);
  await page.ask("document.querySelector('.pane').scrollTop = 0");
}
/** Opens the question about the lift. */
async function decide(page, words) { await page.press("main a, main button", words.asks.lift.title); }
/**
 * What one has before him after a step of a tutorial: a part of one window, from the first to the last thing that PARTS names. A part is a selector, the heading of a section,
 * or a selector UNTIL which it goes. Without PARTS it is the whole window with its navigation. A board on which work goes on MOVES.
 */
const step = (width, height, at, parts, act) => ({ on: "harbour", name: "step", width, height, at, css: parts && plain, parts, act, grounds: ["light", "dark"] });
/** The same on the board that the reader has started himself with swarm demo, when the story has come so far: SINCE is "begun" or "finished". */
const told = (since, ...more) => ({ ...step(...more), on: "demo", since });
const asked = [".notice-row:has(+ .reader)", ".reader"];
export const steps = {
  // The first ten minutes
  began: { ...told("begun", 960, 840, () => ""), moves: true },
  waits: told("begun", 780, 760, () => "#/notices", [".headline", ".notice-row:first-of-type", ".notice-row:has(+ .reader)", ".reader"], (page, { quay }) => page.press(".notice-row", quay.where.slice(0, -1))),
  failed: told("begun", 860, 1500, () => "#/task/coastline%2Fzoom", [{ heading: "How it went" }]),
  // Give a request and follow it
  points: step(780, 760, () => "", ["dialog[open]"], paste),
  plan: step(960, 760, (names) => "#/tasks?of=" + names.ashore, [".headline", ".views", { until: ".graph h3:nth-of-type(2)" }]),
  proved: step(780, 1400, task("ends"), [{ heading: "Done when" }]),
  changed: step(860, 900, task("ashore"), [{ heading: "Asked for" }]),
  joined: told("finished", 780, 900, () => "#/operations", ["main section", { heading: "Joined the main line" }], view("Repositories")),
  accepted: told("finished", 780, 1100, () => "#/notices", asked, (page, { order }) => page.press("main a, main button", order.split("\n")[0].slice(3))),
  // Answer and decide
  chosen: step(780, 1100, notice("lift?"), asked),
  allowed: step(780, 1100, () => "#/notices", asked, (page) => page.press("main a, main button", "npm install")),
  written: { ...step(780, 760, () => "#/messages", [".compose"], write), css: plain + ".headline > h1 { display: none !important; }" },
  stopped: step(780, 760, () => "#/operations", ["dialog[open]"], view("Server", (page) => page.press("main button", "Stop everything"))),
  called: step(780, 760, () => "#/notices", ["dialog[open]"], view("When it calls you", (page) => page.press("dialog button", "Only urgent"))),
  // Connect your agents
  tried: step(1080, 760, () => "#/operations", [".trials table"]),
  limits: step(1080, 760, () => "#/operations", [".limits table"], view("Allowances")),
  agent: step(860, 900, session("slope"), [".story-facts", ".standing", { heading: "What it built" }, { heading: "What it was given" }]),
  // Invite a colleague
  invited: step(780, 760, () => "#/team", ["dialog[open]"], view("Members and devices", invite)),
  rights: step(780, 900, () => "#/team", [".wide-table.zones table"], view("Zones and rights")),
  cut: step(860, 760, () => "#/team", [".wide-table", ".halves section"], view("Members and devices")),
  // Look after the server
  server: step(860, 760, () => "#/operations", [".care"], view("Server")),
  // Write a type of your own
  kinds: { ...step(860, 900, () => "#/library?show=types&kind=message", [".types section"]), css: plain + ".type:nth-last-child(n+5) { display: none !important; }" },
  own: { ...told("begun", 940, 760, () => "#/messages", [".compose"], own), css: plain + ".headline > h1 { display: none !important; }" }
};

/** Writes a question to the lead, as far as the button that sends it. */
async function write(page, words) {
  await page.press("main button, main [role=button]", "Write a message");
  await page.press(".kinds button", "Question");
  await page.ask("document.querySelector('#new-to').focus(), 0");
  await page.write("pilot");
  await page.press("#new-to-list button", "pilot");
  await page.ask("document.querySelector('#new-to').focus(), document.querySelector('#new-text').focus(), 0"); // the list goes when one leaves the field
  await page.write(words.talk.mine);
}

/** Fills in an invitation, as far as the button that makes it. */
async function invite(page, words) {
  await page.press("main button", "Invite");
  await page.ask("document.querySelector('dialog[open] input').focus(), 0");
  await page.write("iris");
  await page.press("[popovertarget=pick-zone]");
  await page.press("#pick-zone button", words.zones.paths);
}

/** Chooses the type of one's own, which stands behind all other kinds of messages. */
async function own(page) {
  await page.press("main button, main [role=button]", "Write a message");
  await page.ask("[...document.querySelectorAll('.kinds button')].at(-1).click(), 0");
}

/** Opens the window for a new request and pastes three points into it. */
async function paste(page, words) {
  await page.press(".new-request");
  await page.press(".kinds button", "Request");
  await page.ask("document.querySelector('.compose textarea').focus(), 0");
  await page.write(words.requests.ashore);
  await page.until(".points-read li"); // what the board makes of it
  await page.ask("document.querySelectorAll('dialog, .compose, .compose *').forEach((one) => { one.scrollTop = 0; }), 0");
}

/** What GitHub and others show for a link to the repository: the sky alone, with the mark, the name and one sentence. */
export const social = {
  width: 1280, height: 640,
  css: "nav, .stage > :not(.picture, .seat), main > :not(.stage), .zone { display: none !important; } #app { grid-template-columns: minmax(0, 1fr) !important; } .pane, main { margin: 0 !important; padding: 0 !important; border: 0 !important; border-radius: 0 !important; max-width: none !important; } .stage, .picture { position: absolute !important; inset: 0 !important; width: 1280px !important; height: 640px !important; margin: 0 !important; }",
  words: { en: "Claude Code, Codex, Pi and other coding agents plan, build and check one project together.", zh: "让 Claude Code、Codex、Pi 等编程 Agent 一起规划、开发和检查同一个项目。" }
};

export const windowsOf = (part) => part.name ? [part] : (part.beside ?? part.above).flatMap(windowsOf);

/** Where each window stands. What stands beside each other is equally high, what stands above each other equally wide; otherwise the plate is refused. */
export function place(layout) {
  const size = (part) => {
    if (part.name) return part;
    const parts = (part.beside ?? part.above).map(size), [along, across] = part.beside ? ["width", "height"] : ["height", "width"];
    if (new Set(parts.map((one) => one[across])).size > 1) throw Error(windowsOf(part).map((one) => one.name).join(", ") + " need the same " + across);
    return { [across]: parts[0][across], [along]: parts.reduce((sum, one) => sum + one[along], GAP * (parts.length - 1)) };
  };
  const placed = [], put = (part, x, y) => {
    if (part.name) return placed.push({ ...part, x, y });
    for (const one of part.beside ?? part.above) { put(one, x, y); if (part.beside) x += size(one).width + GAP; else y += size(one).height + GAP; }
  };
  const { width, height } = size(layout);
  if (width !== INNER) throw Error("A plate is " + INNER + " px wide inside, this one " + width);
  put(layout, EDGE, EDGE);
  return { height: height + 2 * EDGE, windows: placed };
}
