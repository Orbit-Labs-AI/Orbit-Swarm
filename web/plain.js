const GAP = "\u0001", FUNCTION = "at|on|in|onto|into|from|via|to|by|with|of|for|and|or|see|per|under|after|since|until|the|a|its|exact|clean|commits?|sha|revision|head|branch|against|through|than|both|now";
const COMMAND = /^(?:(?:npm|pnpm|yarn|bun|node|npx|git|rex|swarm|bash|zsh|python3?|curl|rg|grep|cd|tsx|tsc|ssh)\s+|(?:\S+\/)?(?:gate|board|land)\s+--|\$ )/;
const FILE = /(?:[\w.@-]+[\\/])*([\w.-]+?)\.(?:(?:test|spec|check|app)\.)*(?:[cm]?[jt]sx?|css|html?|mdx?|jsonl?|txt|log|pdf|svg|png|jpe?g|webp|ya?ml|rs|sh|py|db|go|csv|toml)\b(?::\d+(?:[-,:]\d+)*)?/gi;
const wordsOf = name => name.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[-_.]+/g, " ").toLowerCase().trim();
const gone = () => GAP;

/** What only agents need leaves a gap. The sentence is then mended around it, so that nobody meets half a clause. */
const strip = text => text
  .replace(/\\n/g, "\n")
  .replace(/; last step:\s*(?:\/\/|node |\$|await |(?:const|let) |swarm )[^\n]*/gi, "")
  .replace(/(?:see |with )?['"]swarm [^'"\n]+['"]/gi, gone)
  .replace(/```[^]*?(?:```|$)/g, "")
  .replace(/`([^`\n]+)`/g, (_, code) => COMMAND.test(code.trim()) ? GAP : code)
  .replace(/\[([^\]\n]+)\]\((?:https?:\/\/|[./])[^)\n]*\)/g, "$1")
  .replace(/\[(T\d+)\]/g, "$1")
  .replace(/\[(?:#?\d+|[A-Z]\d+|[\w]+(?:[-.:/][\w-]+)+)\]/g, "")
  .replace(/(?:https?|file):\/\/[^\s)]+/gi, gone)
  .replace(/\b(?:origin\/)?(?:core\/noon-next|origin\/next)\b/g, "the main line")
  .replace(/\b(?:commit|sha|revision|head)?\s*[:=]?\s*(?<![\w-]|\w\.)[/#.]*(?=[a-f\d]{7,64}(?![\w-]))(?=\d*[a-f])(?=[a-f]*\d)[a-f\d]+/gi, " " + GAP)
  .replace(/\bat \d{9,40}(?=\s*$|[.:)])/gi, gone)
  .replace(/(?:^|(?<=\s|\())(?:[~.]?\/|[A-Z]:\\|\$\{?\w+\}?\/)(?=[\w.<>-])/gm, "")
  .replace(/^(?:[\w.-]+\/)+[\w.-]+\.[a-z]+:\d+(?::\d+)?[ \t]+/gm, "")
  .replace(FILE, (_, name) => wordsOf(name) || GAP)
  .replace(/\b((?:is|are|was|were)\s+)?(?:(on|in|into|onto|from|at|of|branch|checkout|checked out)\s*[:=]?\s+)?((?:[\w.@-]+\/)+)([\w.-]*\w)/g, (all, verb = "", before, folders, name) =>
    /^(?:\d+\/\d+|(?:and|or|yes|no)\/\w+|(?:\w{1,3}\/)+\w{1,3})$/.test(folders + name) ? all : before && !verb ? GAP : verb + (before ? before + " " : "") + wordsOf(name))
  .replace(/\b[\w$]*[a-z][A-Z][a-z]\w*(?:\([^()\n]*\))?|\b[\w$.]*[\w$]\([^()\n]*\)/g, all => /^(?:OpenAI|GitHub|DeepSeek|MiniMax|TeamHub|JavaScript|TypeScript|macOS|iPhone|iPad|YouTube|WebKit|LaTeX|PowerPoint)$/.test(all) ? all : GAP)
  .replace(/:?\s*\b(?:swarm (?:task|thread|session|message)|git (?:add|commit|checkout|merge|switch)|npm (?:run|test))\b[^\n]*/gi, "")
  .replace(/\b(?:task|session|hub|repo|run|limit|machine|zone)\.[a-z]+\b/g, gone)
  .replace(/(?<!\w)#\d+(?:\/#?\d+)*\b|\bA\d+\b/g, gone)
  .replace(/[*`]{1,3}/g, "");

const SMALL = new RegExp(`^(?:${FUNCTION})$`, "i"), mend = new RegExp(`(?<![\\w-])(?:${FUNCTION})\\s*[:=]?\\s*${GAP}`, "gi");
const VERBS = "is|are|was|were|has|had|will|can|must|came|comes|passed|passes|landed|lands|contains|includes|holds|took|takes|says|needs|requires|waits|fixes|fixed|adds|added|removes|keeps|stays|goes|fails|failed|replaces|supersedes|authorizes|resolves|merges|makes|gives|shows|asks|closes|brings";
const subject = new RegExp(`(^|[.!?:;]\\s+|\\bVerified\\s+|\\bthat\\s+|\\b(?:and|but|or|when|while|because|once|if|after)\\s+)${GAP}\\s+(?=(?:${VERBS})\\b)`, "gi");
function mended(line) {
  let text = line.replace(/\([^()]*\)/g, all => !all.includes(GAP) || all.replaceAll(GAP, " ").match(/[\p{L}\d]{2,}/gu)?.filter(one => !SMALL.test(one)).length > 3 ? all : "");
  for (let before; before !== text;) { before = text; text = text.replace(mend, GAP).replace(/\u0001(?:[\s,;+/]*\u0001)+/g, GAP); }
  return text
    .replaceAll(GAP, " ")
    .replace(/\(\s*[,;:]?\s*/g, "(").replace(/[,;:\s]*\s\)/g, ")").replace(/\(\s*\)|\[\s*\]/g, "")
    .replace(/[ \t]+/g, " ").replace(/ +([,.:;!?。，：；！？])/g, "$1").replace(/([,;:])(?:\s*[,;:])+/g, "$1").replace(/[,;:]\s*\./g, ".").replace(/(?<!\.)\.\.(?!\.)/g, "")
    .replace(/^\s*\(([^()]{4,})\)\s*:\s*/, "$1: ").replace(/^[\s,.:;，。：；)+-]+(?=\s|\p{L})|[,;，；:\s]+$/gu, "").replace(/^[^\p{L}\d]+$/u, "").trim();
}
/** A sentence of which hardly anything is left goes as a whole. */
const whole = sentence => { const gaps = sentence.split(GAP).length - 1; return !gaps || (sentence.match(/[\p{L}]{3,}/gu)?.length ?? 0) >= Math.min(4, 2 + gaps); };
const clean = text => strip(text).split(/\r?\n/).map(line => {
  if (COMMAND.test(line.trim()) || /^\s*(?:\/\/ @options:|(?:const|let|var|return|await|import)\s.*[={])/.test(line)) return "";
  const sentences = line.replace(subject, (_, lead) => lead + (/\w\s+$/.test(lead) ? "it " : "It ")).split(/(?<=[.!?。！？])(?=\s)/), left = sentences.filter(whole);
  return mended((left.length ? left : sentences).join(""));
}).filter(Boolean).join("\n");

const quoted = title => "“" + title + "”";
/** References are data, not markup. Resolve a title once; its own references must not recurse. FIND takes a number, or an id such as core-12. */
export function partsOf(text, find) {
  const parts = [], source = clean(String(text ?? ""));
  let start = 0;
  for (const hit of source.matchAll(/(?<![\w/])(?:T(\d+)\b|@([\w-]*\w))|(?<![\w/.@-])[a-z][a-z\d]*(?:-[a-z\d]+)+(?![\w/-])/g)) {
    const [id, n, name] = hit, task = !name && find?.(n ? Number(n) : id);
    if (!n && !name && !task) continue;
    const label = name || (task?.title && quoted(clean(task.title)));
    if (hit.index > start) parts.push({ text: source.slice(start, hit.index) });
    if (label) parts.push({ text: label, ref: name ? "session/" + name : "task/" + task.id });
    start = hit.index + hit[0].length;
    if (!name && label && source.slice(start).startsWith(" " + label)) start += label.length + 1;
  }
  if (start < source.length) parts.push({ text: source.slice(start) });
  return parts;
}

export const plain = (text, find) => partsOf(text, find).map(p => p.text).join("").replace(/\s*[(（][\s,，、]*[)）]/g, "").replace(/ +/g, " ").replace(/ ([.,。])/g, "$1").trim();

/** A document for reading: the text of its lines mended, its headings, lists, tables and code as they are. */
export function readable(source, find) {
  let fence = null;
  /** A name set as code belongs to its sentence: it stays, without the folders before it. Only the number of a commit goes. */
  const cell = text => {
    const names = [], said = plain(text.replace(/`([^`\n]+)`/g, (_, code) => { names.push(/^(?=.*\d)[a-f\d]{7,64}$/i.test(code) ? "" : code.replace(/^(?:~?\/|[A-Z]:\\)?(?:[\w.@-]+\/)+(?=[\w.@-]+$)/, "")); return `\uE000${names.length - 1}\uE001`; }), find);
    return said.replace(/( ?)\uE000(\d+)\uE001/g, (_, blank, i) => names[i] && blank + "`" + names[i] + "`");
  };
  return String(source ?? "").split("\n").map(line => {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) { if (mark?.startsWith(fence)) fence = null; return line; }
    if (mark) { fence = mark; return line; }
    if (/^\s*\|/.test(line)) return /^\s*\|?[\s:|-]+$/.test(line) ? line : "| " + line.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map(cell).join(" | ") + " |";
    const [, lead, text] = /^(\s*(?:#{1,6}\s+|>\s?|(?:[-*+]|\d+[.)])\s+(?:\[[ x]\]\s+)?)?)(.*)$/i.exec(line), said = cell(text);
    return said || !text.trim() ? lead + said : null;
  }).filter(line => line !== null).join("\n");
}

const STOP = /[。！？]+|(?<!\b(?:e\.g|i\.e|incl|vs|cf|approx|etc))[.!?]+(?=\s|$)|\n/g;
export function firstSentence(text) {
  STOP.lastIndex = 0;
  const stop = STOP.exec(text), at = stop ? stop.index + stop[0].length : text.length;
  return [text.slice(0, at).trim(), text.slice(at).trim()];
}

/** Too little is left to say anything: "Good.", "On with", "PASS", "Thank you, I did not know." */
export const isHollow = text => (text.match(/\p{Script=Han}/gu)?.length ?? 0) < 4 && ((text.match(/[\p{L}]{3,}/gu)?.length ?? 0) < 3 || (text.length < 44 && /^(?:thank|ok|good|great|yes|no|understood|ack|agreed|noted)\b/i.test(text)));
/** Where the first sentence begins that says something; at the beginning when none does. */
function beginOf(text) {
  let at = 0;
  for (const stop of text.matchAll(STOP)) {
    const end = stop.index + stop[0].length;
    if (!isHollow(text.slice(at, end))) return at;
    at = end;
  }
  return isHollow(text.slice(at)) ? 0 : at;
}

/** Where a text can be cut so that what stands before says something by itself: whole sentences while there is ROOM, at least one. */
export function cutOf(text, room = 170) {
  let at = 0;
  for (const stop of text.matchAll(STOP)) {
    const end = stop.index + stop[0].length, isLine = stop[0] === "\n";
    if (at && end > room) break;
    at = end;
    if (end > room || (isLine && end > 24)) break;
  }
  if (!at || (text.length <= room * 1.25 && !text.includes("\n"))) at = text.length;
  if (at <= room * 1.7) return at;
  const clause = Math.max(...[";", ":", ",", "；", "：", "，"].map(mark => text.lastIndexOf(mark, room)));
  return clause > room / 2 ? clause : Math.max(room, text.indexOf(" ", room));
}
/** A text cut there: what stands first, and the rest. */
export const cutAt = (text, room) => { const at = cutOf(text, room); return [text.slice(0, at).trim(), text.slice(at).trim()]; };
const trimmed = text => { let now = text.trim().replace(/(?<=[.!?。！？])\s+[^.!?。！？]{0,40}…$/, "").replace(/\s*…$/, ""), before; do { before = now; now = now.replace(/[\s,;:(]+[\w-]+$/, all => SMALL.test(all.replace(/^[\s,;:(]+/, "")) ? "" : all); } while (now !== before); return now; };
/** The point of a text in a line or two, without the names it is addressed to, and what is left of it. */
export function gist(text, { room, find } = {}) {
  const all = plain(String(text ?? "").replace(/^\s*(?:@[\w-]+[,:]?\s+)+/, ""), find), words = all.slice(beginOf(all)).trim().replace(/^[a-z]+(?=[\s,:])/, first => first[0].toUpperCase() + first.slice(1)), at = cutOf(words, room);
  const lead = trimmed(words.slice(0, at)), isCut = !/[.!?。！？”")]$/.test(lead) && (at < words.length || /…$/.test(words));
  return [lead + (isCut ? "…" : ""), words.slice(at).replace(/^[;:,；：，]\s*/, "").trim()];
}

const bare = (text) => String(text ?? "").toLowerCase().replace(/^(?:please|请)/, "").replace(/[\s\p{P}]+/gu, "");
/** Whether two texts say the same but for a point, a space or a please: then one of them is enough. */
export function isSame(a, b) {
  const [short, long] = [bare(a), bare(b)].sort((x, y) => x.length - y.length);
  return short.length > 0 && long.includes(short) && short.length > 0.8 * long.length;
}

const STEPS = [
  [/node --test|npm (?:run )?test|vitest|playwright/, "Runs tests", "Ran tests"], [/\bboard post|swarm (?:say|ask|answer|note)/, "Writes a message", "Wrote a message"], [/\bland\b|git (?:merge|rebase)/, "Joins its work with that of others", "Joined its work with that of others"], [/git (?:commit|add)/, "Saves its work", "Saved its work"],
  [/^(?:read|cat|sed|rg|grep|ls|find|head)\b|tools\.read|git (?:log|show|diff|status)/, "Reads", "Looked something up"], [/^(?:edit|write)\b|tools\.(?:edit|write)|apply_patch/, "Writes to a file", "Changed a file"], [/look|shot|screenshot|chrome/i, "Looks at the result", "Looked at the result"], [/\b(?:task_)?wait\b/i, "Waits for a result", "Waited for a result"]
];
/** What an agent is doing, told from its last step without a line of code. */
export const inWords = (step, t) => step ? t(STEPS.find(([shape]) => shape.test(step))?.[1] ?? "Works on a step") : "";
const FOLDER = /(?<![\w./-])(?:~|\/(?:Users|home|private|tmp|var|opt|root|mnt|Volumes))(?:\/[^\s"'`:;|&<>()/]+){3,}/g;
/** A step that is over: {what} in words, and {of}, the command or the file, without the way to its folder and what an agent only wraps around it. */
export function stepOf(step) {
  const own = step.replace(/^\{.*?"\s*:\s*"((?:[^"\\]|\\.)*).*$/s, "$1").replace(/^(?:cd\s+\S+\s*(?:&&|;)\s*)+/, "").replace(FOLDER, (way) => way.split("/").slice(-2).join("/")).replace(/\s+/g, " ").trim(), isFile = /^[^\s"'|&;<>()]+(?:\/|\.\w{1,6}$)/.test(own) && !/^https?:/.test(own);
  return { what: isFile ? "File" : STEPS.find(([shape]) => shape.test(own))?.[2] ?? "Command", of: /^[{[]/.test(own) ? "" : own };
}

const actions = {
  "task.added": "Task added", "task.waiting": "Waiting for other work", "task.ready": "Ready to begin", "task.doing": "Began work",
  "task.verify": "Ready for testing", "task.landing": "Joining the main line", "task.done": "Finished", "task.held": "Put on hold",
  "task.dropped": "Dropped", "task.changed": "Task updated", "task.orphaned": "A dependency was dropped", "repo.landed": "Joined the main line",
  "session.blocked": "Needs a person", "session.lost": "Pane lost", "session.waiting": "Waiting for its model",
  "run.passed": "Passed the test", "run.failed": "Failed", "run.lost": "Interrupted", "run.running": "Running",
  "repo.conflict": "Conflicting changes", "repo.failed": "The changes could not land", "limit.hit": "Allowance used up",
  "machine.cleaned": "Space freed", "decision.made": "Decision", "zone.opened": "Opened", "zone.closed": "Closed",
  "hub.fault": "The hub could not finish an operation"
};
const sessionSteps = {
  starting: "Opened", working: "Resumed work", idle: "Paused", asked: "Asked for help", closed: "Stopped", context: "Context updated",
  compacted: "Context summarized", reopened: "Tried again", failed: "Could not start", refused: "Model declined", still: "No progress",
  interrupted: "Session interrupted", effort: "Thinking effort changed", loop: "Repeated a step", silent: "No report", stuck: "No progress"
};

/** What happened, in two or three words; nothing where only the whole sentence says it. */
export const actionOf = (kind = "") => actions[kind] || (kind.startsWith("session.") && sessionSteps[kind.slice(8)]) || "";

const routineKind = /^(?:session\.(?:starting|working|idle|closed)|task\.(?:added|waiting|ready|doing|verify|landing|done)|run\.running|zone\.(open|clos)ed|limit\.(sample|observed)|machine\.cleaned)$/;
const status = /^(?:handed in|judges it|no judge needed|passed|landed in \S+|[\w-]+ is (?:working|idle|closed)|T\d+ [^:]+ goes to [\w-]+)$/i;
export function routine(row) {
  if (row.held || row.more || row.level >= 2) return false;
  if (row.data?.say) return row.data.routine === true;
  if (row.kind === "machine.cleaned") return !row.level;
  return !row.level && routineKind.test(row.kind) && (!row.text || status.test(row.text));
}

export const duration = (text, t) => {
  const units = /^([\d.]+) (ms|s|min|h|days)$/.exec(text);
  return units ? t("{n} " + units[2], { n: units[1] }) : text;
};

/** What the old engine wrote for itself, as a sentence. New records bring their own. */
function archived({ kind, text }, t) {
  text ??= "";
  const stalled = /^no progress for (\d+) minutes?; last step:/.exec(text);
  if (stalled) return t("No progress for {n} minutes.", { n: stalled[1] });
  const leadless = /^nobody leads ([\w ,-]+): start a coordinator/.exec(text);
  if (leadless) return t("{zones} need a coordinator.", { zones: leadless[1] });
  if (kind === "machine.cleaned" && /^retired branch snapshot .* removed$/.test(text)) return t("An unused workspace was removed.");
  if (kind === "machine.cleaned" && /^stale gate lease .* released$/.test(text)) return t("An unused reservation was released.");
  if (kind === "session.stuck" && /^it stopped 3 times without a report/.test(text)) return t("Stopped three times without a report.");
  if (kind === "session.refused") return t("The model declined the work");
  if (kind === "session.asked" && /^it waits for a person/.test(text)) return t("Waiting for you");
  if (kind === "repo.failed" && /^a group of the line ended without landing: landing interrupted by SIGTERM/.test(text)) {
    return t("Integration was interrupted; the changes kept their place in line.");
  }
  if (kind !== "hub.fault") return;
  const delay = /^talk: (well again )?pickup (.+?) median, (.+?) max; to pane (.+?) median, ([\d.]+ (?:ms|s)) max/.exec(text);
  if (delay) {
    const [, recovered, pickup, peak, delivery, longest] = delay;
    const what = t(recovered ? "Message delivery recovered" : "Message delivery");
    return t("{what}: pickup {pickup} median, {peak} max; delivery {delivery} median, {longest} max.", {
      what, pickup: duration(pickup, t), peak: duration(peak, t), delivery: duration(delivery, t), longest: duration(longest, t)
    });
  }
  const silent = /^talk: the engine has written nothing for ([\d.]+ (?:s|min))/.exec(text);
  if (silent) return t("The engine has been silent for {time}.", { time: duration(silent[1], t) });
  if (/^probe unavailable pause new jobs/.test(text)) return t("New jobs paused until the machine responds.");
}

export function localTitle(value, t) {
  if (!value) return "";
  const parts = value.split(": "), title = t(parts.pop());
  return parts.reduceRight((what, key) => {
    const name = t(key);
    return name === key ? key + ": " + what : t("{name}: {what}", { name, what });
  }, title);
}

/** The facts of a sentence of the hub, each in the language of the reader. */
export function valuesOf(data, t) {
  const values = { ...data };
  for (const key of ["who", "other", "title", "what"]) if (typeof values[key] === "string") values[key] = localTitle(values[key], t);
  for (const key of ["time", "most"]) values[key] = duration(values[key], t);
  if (typeof values.what === "string") values.what = values.what.replace(/\b([\d,]+) (passed|failed|skipped)\b/g, (_, n, status) => t("{n} " + status, { n }));
  return values;
}

/** A sentence of the hub as far as its VALUES go. Where one is missing it ends before the colon, or it isn't said at all: nobody meets one with a hole. */
export function filled(say, values) {
  const isWhole = one => [...one.matchAll(/\{(\w+)\}/g)].every(([, key]) => ![undefined, null, ""].includes(values[key]));
  return [say, say.replace(/: \{\w+\}[.。]?$/, ".")].find(isWhole);
}

export function sentence(row, t, find) {
  if (row.held) return t("Held back");
  const values = row.data?.say && valuesOf(row.data, t), template = values && filled(row.data.say, values), historical = !values && archived(row, t);
  if (historical) return historical;
  const words = template ? t(template, values) : status.test(row.text) ? "" : row.text, [lead] = firstSentence(plain(words, find));
  if (lead) return t(lead);
  const who = row.by || (row.ref?.startsWith("session/") && row.ref.slice(8)), name = ["engine", "hub", "swarm"].includes(who) ? t("The hub") : who === "user" ? t("The user") : who, what = t(actionOf(row.kind) || "Something was recorded.");
  return name && actionOf(row.kind) ? t("{name}: {what}", { name, what }) : what;
}
