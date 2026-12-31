/** Plain-language checks, question completeness validation and the five worth-a-person questions. */
import { fail, parseSpan } from "./types.mjs";

const PRODUCTS = new Set([
  "Node.js", "Vue.js", "Next.js", "Nuxt.js", "React.js", "Three.js", "D3.js", "Chart.js", "Express.js", "Socket.IO",
  "ASP.NET", ".NET", "iPhone", "iPad", "iPadOS", "iOS", "macOS", "watchOS", "tvOS", "visionOS", "iCloud",
  "GitHub", "GitLab", "YouTube", "JavaScript", "TypeScript", "PostgreSQL", "SQLite", "GraphQL", "WebGL", "WebSocket",
  "OpenAI", "ChatGPT", "DeepSeek", "MiniMax", "Anthropic", "FastAPI", "PyTorch", "TensorFlow", "DevOps", "gRPC",
  "LaTeX", "BiBTeX", "eBay", "ePub", "vCard", "kWh", "mRNA", "mAh", "dBm", "pH", "eSIM", "OAuth", "OAuth2",
  "OneDrive", "WeChat", "PayPal", "Bitbucket", "WordPress", "Cloudflare", "Tailwind", "Playwright", "AirPods", "MacBook",
  "AppStore", "TestFlight", "HomeKit", "WebKit", "SwiftUI", "CoreData", "PowerPoint", "SharePoint", "LinkedIn", "WhatsApp"
]);

const PRODUCT_RE = new RegExp(
  "(?<![A-Za-z0-9_])(?:" + [...PRODUCTS].sort((a, b) => b.length - a.length).map(s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") + ")(?![A-Za-z0-9_])",
  "g"
);

// Ordinary slash idioms (ratios, dates, units, two-word pairs) are not file paths.
const SAFE_SLASH = /\b(?:CI\/CD|24\/7|A\/B|B\/C|Q[1-4]\/Q[1-4]|HTTP\/[123]|TCP\/IP|UTF-8|yes\/no|on\/off|and\/or|read\/write|light\/dark|open\/close|start\/stop|min\/max|in\/out|up\/down|true\/false|input\/output|en\/zh|EN\/ZH|iOS\/iPadOS|Mac\/Windows|Mac\/Linux|desktop\/mobile|mobile\/desktop|phone\/desktop|web\/mobile|day\/night|left\/right|top\/bottom|pass\/fail|old\/new|before\/after|\d{1,4}\/\d{1,2}(?:\/\d{1,4})?|\d+(?:\.\d+)?\s*(?:MB|GB|KB|TB|B|ms|s|req|ops|USD|\$|€|¥)\/(?:s|sec|min|hr|hour|day|week|month|year|user|seat|task|item|op|call))\b/gi;

const SAFE_ABBR = /\b(?:e\.g\.|i\.e\.|etc\.|vs\.|a\.m\.|p\.m\.|U\.S\.|U\.K\.|Dr\.|Mr\.|Ms\.|Mrs\.|v\d+(?:\.\d+)+)/gi;
const PLURAL_PAREN = /\b(?:item|file|task|day|hour|minute|week|month|year|user|person|member|agent|option|point|step|device|zone|change|update|error|message|notice|result|version|choice|test|line|word|page|plan|copy|part|round|rule|check)\(s\)/gi;

const TECH_PATTERNS = [
  { kind: "code", re: /`[^`]+`/ },
  { kind: "trace", re: /\b(?:Type|Reference|Syntax|Range|URI|Eval|Aggregate|Assertion|System)?Error:\s*\S|\bException:\s*\S|\bTraceback\b|\bat\s+[\w$.<>]+\s+\([^)]*:\d+/ },
  { kind: "errno", re: /\bE(?:NOENT|ACCES|PERM|EXIST|CONNREFUSED|CONNRESET|TIMEDOUT|PIPE|NOSPC|INVAL|ISDIR|NOTDIR|BUSY|AGAIN)\b/ },
  { kind: "uuid", re: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i },
  { kind: "hash", re: /\b0x[0-9a-f]{4,}\b|\b(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{7,64}\b|\b[0-9a-f]{32,64}\b/i },
  { kind: "path", re: /(?:^|[\s(「（"'])(?:\/(?:home|etc|var|tmp|opt|usr|srv|bin|dev|proc|sys|lib|mnt|root|app|src|[A-Z][a-z]+)\/[\w./-]+|(?:\.\.?|~)\/[\w./-]+)|\b[A-Za-z]:\\[\w.\\-]+|\\[\w.-]+\\[\w.-]+/ },
  { kind: "path", re: /(?<![\w/])(?:src|lib|core|modules|test|tests|pkg|cmd|app|web|dist|build|scripts|bin|config|types|host|docs|components|pages|utils|hooks|api|server|client|routes|models|views|services)\/[\w.-]+(?:\/[\w.-]+)*/ },
  { kind: "path", re: /(?<![\w/:])[A-Za-z_][\w.-]*\/[\w.-]+\/[\w.-]+/ },
  { kind: "file", re: /\b[\w-]+\.(?:[cm]?[jt]sx?|css|scss|less|html?|md|jsonl?|ndjson|log|txt|py|rb|go|rs|java|kt|swift|cpp|cc|cxx|hpp|cs|php|sh|bash|zsh|sql|sqlite|db|ya?ml|toml|ini|env|lock|wasm)\b/i },
  { kind: "call", re: /(?<![A-Za-z0-9_])[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*\([^)\n]*\)/ },
  { kind: "member", re: /\b[a-z_][\w]*\.[a-z_][\w]*(?:\.[a-z_][\w]*)*\b/ },
  { kind: "snake", re: /\b[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)+\b/ },
  { kind: "camel", re: /\b[a-z]+[A-Z][a-zA-Z0-9]*\b/ },
  { kind: "command", re: /\b(?:git\s+(?:pull|push|commit|merge|rebase|checkout|switch|reset|cherry-pick|diff|log|status|clone|fetch|branch|stash|tag|revert|worktree)|npm\s+(?:run|install|ci|test|publish|exec|init|build|audit)|pnpm\s+[a-z-]+|yarn\s+[a-z-]+|bun\s+(?:run|test|install|build|x)|node\s+(?:--[a-z-]+|\S+\.[cm]?js|-e)|python3?\s+(?:-m|\S+\.py)|cargo\s+[a-z-]+|docker\s+[a-z-]+|kubectl\s+[a-z-]+|curl\s+-|ssh\s+\S+|sudo\s+\S+|chmod\s+\S+|rm\s+-[a-z]+|kill\s+-|swarm\s+[a-z][a-z.-]*)\b/i },
  { kind: "flag", re: /(?:^|\s)--[a-z][a-z0-9-]*\b|(?:^|\s)\$\s+\S+/ },
  { kind: "sql", re: /\b(?:SELECT\s+\S+\s+FROM|INSERT\s+INTO|CREATE\s+TABLE|ALTER\s+TABLE)\b|\$\{[A-Za-z_]\w*\}|\$[A-Z][A-Z0-9_]{2,}/ }
];

export const QUESTIONS_PER_NOTICE = 7;
export const normalizeSpaces = text => typeof text === "string" ? text.trim().replace(/\s+/g, " ") : "";

/** Find the first technical token in prose, or null if the text is plain language. */
export function findTechnical(text, { sessions } = {}) {
  if (typeof text !== "string" || !text.trim()) return null;

  // Mask allowlisted products, abbreviations, units and plural(s) without shifting word boundaries.
  const masked = text
    .replace(PRODUCT_RE, m => " ".repeat(m.length))
    .replace(SAFE_SLASH, m => " ".repeat(m.length))
    .replace(SAFE_ABBR, m => " ".repeat(m.length))
    .replace(PLURAL_PAREN, m => " ".repeat(m.length));

  for (const { kind, re } of TECH_PATTERNS) {
    const match = re.exec(masked);
    if (match) return { kind, word: match[0].trim() };
  }

  if (sessions) {

    for (const match of text.matchAll(/[a-z][\w-]*/gi)) {
      const name = match[0], session = sessions.get(name);
      if (!session) continue;
      const before = text.slice(0, match.index);
      const isNamed = !session.ended || name === text.trim() || /[-\d]/.test(name)
        || /(?:agent|session|ask|by|tell|from|to)\s+$/i.test(before);
      if (isNamed) return { kind: "session", word: name, session };
    }
  }
  return null;
}

/** Replace session identifiers with role and task description. */
export function replaceSessionNames(text, sessions, lang = "en") {
  if (typeof text !== "string" || !sessions) return text;

  const zh = lang === "zh";
  return text.replace(/\b([a-z][\w-]*)\b/gi, (full, name, offset) => {
    const session = sessions.get(name);
    if (!session) return full;
    const before = text.slice(0, offset);
    const isNamed = !session.ended || /[-\d]/.test(name) || /(?:agent|session|ask|by|tell|from|to)\s+$/i.test(before);
    if (!isNamed) return full;
    const role = session.role ?? (zh ? "成员" : "agent");
    if (session.task) return zh ? `负责 ${session.task} 的${role}` : `the ${role} on ${session.task}`;
    return zh ? `${role}` : `the ${role}`;
  });
}

export function checkLanguage(text, lang, recipient = "the recipient") {
  if (!lang || !text) return;
  if (lang === "zh" && !/\p{Script=Han}/u.test(text)) {
    throw fail("usage", `${recipient} reads Chinese: write title, why and choices in Chinese`);
  }
  if (lang === "en" && /\p{Script=Han}/u.test(text) && !/[A-Za-z]{2,}/.test(text)) {
    throw fail("usage", `${recipient} reads English: write title, why and choices in English`);
  }
}

export function checkPlainSentence(key, raw, { max = 280, lang, recipient = "the recipient", sessions } = {}) {
  const value = normalizeSpaces(raw);
  if (!value) throw fail("usage", `include ${key}`);
  if ([...value].length > max) throw fail("usage", `shorten ${key} to ${max} characters`);
  const hit = findTechnical(value, { sessions });
  if (hit) {
    throw fail("usage", `"${hit.word}" tells ${recipient} nothing: say what the thing does, and put the path into --detail`);
  }
  checkLanguage(value, lang, recipient);
  return value;
}

export function validateLink(link) {
  if (link == null || link === "") return undefined;
  if (typeof link !== "string") throw fail("usage", "use a board or HTTPS link to the work");
  const trimmed = link.trim();
  if (/^#\/[a-z][\w-]*(?:\?\S+)?$/i.test(trimmed)) return trimmed;
  if (/^https:\/\//i.test(trimmed) && URL.canParse(trimmed)) return trimmed;
  throw fail("usage", "use a board or HTTPS link to the work");
}

export function parseOptions(rawOptions, { vote = false, lang, recipient, sessions } = {}) {
  if (!Array.isArray(rawOptions) || !rawOptions.length) return [];
  const min = 2, max = vote ? 9 : 4;
  if (rawOptions.length < min || rawOptions.length > max) {
    throw fail("usage", `give ${min} to ${max} options: key|choice|what follows`);
  }
  const seen = new Set();
  return rawOptions.map(item => {
    let key, text, then;
    if (typeof item === "string") {
      const parts = item.split("|").map(normalizeSpaces);
      if (parts.length > 3) throw fail("usage", "give each option as key|choice|what follows");
      [key, text, then] = parts;
    } else if (item && typeof item === "object") {
      key = normalizeSpaces(item.key);
      text = normalizeSpaces(item.text);
      then = normalizeSpaces(item.then ?? item.note ?? "");
    }
    if (!key || !/^[\w-]{1,24}$/.test(key) || seen.has(key)) {
      throw fail("usage", "give each option its own short key");
    }
    seen.add(key);
    if (vote && !text && !then) return { key, text: key, then: "" };
    if (!then && !vote) {
      throw fail("usage", 'say what follows from each choice: --option "small|Keep the small one|Half the code, a tenth slower"');
    }
    return {
      key,
      text: checkPlainSentence("choice", text || key, { max: 60, lang, recipient, sessions }),
      then: then ? checkPlainSentence("what follows", then, { max: 280, lang, recipient, sessions }) : ""
    };
  });
}

export function normalizeSteps(steps, ctx) {
  if (!steps) return undefined;
  if (!Array.isArray(steps)) return parseStepsMarkdown(steps, ctx);
  return steps.map((step, i) => {
    if (typeof step === "string") return { n: i + 1, do: normalizeSpaces(step) };
    if (step && typeof step === "object") return { n: step.n ?? i + 1, ...step };
    return { n: i + 1, do: normalizeSpaces(String(step ?? "")) };
  });
}

export function parseStepsMarkdown(markdown, { lang, recipient } = {}) {
  if (typeof markdown !== "string" || !markdown.trim()) throw fail("usage", "steps must be non-empty Markdown");
  if (Buffer.byteLength(markdown, "utf8") > 64 * 1024) throw fail("usage", "choose a short Markdown file for --steps");
  const parts = markdown.trim().split(/^##\s+(\d+)[.、]\s+/m);
  if (parts.length < 3) throw fail("usage", "number the steps, starting with ## 1. Title");
  const labels = {
    Do: "do", "操作": "do",
    Expect: "expect", "应看到": "expect",
    "If not": "otherwise", "否则": "otherwise",
    Picture: "picture", "图片": "picture",
    Check: "check", "检查": "check"
  };
  const steps = [];
  for (let i = 1; i < parts.length; i += 2) {
    const n = steps.length + 1;
    if (Number(parts[i]) !== n) throw fail("usage", "number the steps in order, starting with 1");
    const step = { n };
    const body = parts[i + 1].replace(/^\x60{3}(?:sh|bash|zsh)?\s*\n([\s\S]+?)^\x60{3}\s*$/gm, (_, cmd) => {
      if (step.command) throw fail("usage", `give step ${n} just one command block`);
      step.command = cmd.trim();
      return "";
    });
    const [heading, ...lines] = body.split(/\r?\n/);
    step.title = normalizeSpaces(heading);
    for (const line of lines.filter(s => s.trim())) {
      const m = /^([^:：]+)[:：]\s*(.+)$/.exec(line.trim());
      const key = m && Object.hasOwn(labels, m[1].trim()) ? labels[m[1].trim()] : null;
      if (!key || step[key]) throw fail("usage", "use Do, Expect and If not once per step");
      step[key] = m[2].trim();
    }
    for (const req of ["title", "do", "expect", "otherwise"]) {
      if (!step[req]) throw fail("usage", `step ${n} needs ${req}`);
      checkLanguage(step[req], lang, recipient);
    }
    steps.push(step);
  }
  return steps;
}

/** Validate a full question/notice payload written by an agent against S/human.md §3.3. */
export function validateQuestion(input, { form = "decide", vote = false, lang, recipient = "the recipient", sessions } = {}) {
  const ctx = { lang, recipient, sessions };
  const title = checkPlainSentence("title", input.title, { ...ctx, max: 90 });
  const why = checkPlainSentence("why", input.why, { ...ctx, max: 280 });
  const link = validateLink(input.link);

  if (input.detail !== undefined && input.detail !== null) {
    if (typeof input.detail !== "string" || [...input.detail].length > 4000) {
      throw fail("usage", "detail must be at most 4,000 characters");
    }
  }
  if (input.files !== undefined) {
    if (!Array.isArray(input.files) || input.files.length > 3) {
      throw fail("usage", "attach at most 3 files");
    }
  }

  let options = [];
  let recommend = input.recommend ? normalizeSpaces(input.recommend) : undefined;
  let because = input.because ? normalizeSpaces(input.because) : undefined;
  let propose = input.propose ? normalizeSpaces(input.propose) : undefined;
  let parts;

  if (input.parts !== undefined) {
    if (!Array.isArray(input.parts) || input.parts.length < 1 || input.parts.length > QUESTIONS_PER_NOTICE) {
      throw fail("usage", "parts must hold 1 to 7 questions");
    }
    parts = input.parts.map((p, idx) => validateQuestion(p, { form, vote, lang, recipient, sessions, _part: idx }));
  }

  if (form === "decide" && !parts) {
    if (input.options?.length) {
      options = parseOptions(input.options, { vote, ...ctx });
      if (!vote) {
        if (!recommend || !options.some(o => o.key === recommend) || !because) {
          throw fail("usage", 'recommend one of them: --recommend small --because "…"');
        }
        because = checkPlainSentence("because", because, { ...ctx, max: 140 });
      } else if (recommend && !options.some(o => o.key === recommend)) {
        throw fail("usage", 'recommend one of them: --recommend small --because "…"');
      }
    } else if (propose) {
      propose = checkPlainSentence("propose", propose, { ...ctx, max: 280 });
    } else {
      throw fail("usage", "give 2 to 4 options with --recommend and --because, or --propose for an open question");
    }
  } else if (form === "read") {
    if (input.for?.length || input.urgent) throw fail("usage", "a reading item cannot block work or be urgent");
  }

  // Silence and due validation
  const silence = input.silence ?? (form === "allow" ? "no" : "wait");
  if (form === "allow") {
    if (silence !== "no") throw fail("usage", "silence can only be no for an approval");
  } else if (form === "review" || form === "act" || form === "read") {
    if (silence !== "wait" && silence !== "no") {
      throw fail("usage", "silence can be wait for this form; it is never a yes");
    }
  } else {
    const allowed = new Set(["wait", "drop", ...(recommend ? [recommend] : [])]);
    if (!allowed.has(silence)) {
      throw fail("usage", "silence can be the recommended choice, wait or drop; it is never a yes to something else");
    }
  }

  const due = input.due != null ? (typeof input.due === "number" ? input.due : parseSpan(input.due)) : null;
  if (silence !== "wait" && form === "decide" && due == null) {
    throw fail("usage", "set --due when silence takes an action");
  }

  const steps = normalizeSteps(input.steps, ctx);

  return {
    title, why, options, recommend, because, propose, silence, due, parts, steps, link,
    files: input.files ?? [], detail: input.detail ?? null
  };
}

/**
 * The five questions that decide whether a matter is worth a person's attention (B/26-human.md §7.1, S/human.md §4.1):
 *   1. Is it still true / inhibited by a larger open notice?
 *   2. Is it only a person's, or can a leader below handle it?
 *   3. Was it already answered (standing answer or settled within 30 days without --again)?
 *   4. Is it complete and in plain language?
 *   5. Are there too many open/daily questions from this zone/agent?
 * Returns a pure decision object: { action: "drop"|"join"|"standing"|"refuse"|"below"|"open", ... }.
 */
export function worthPerson({
  type,
  fromAgent = false,
  stillValid = true,
  inhibitedBy = null,
  exactOpen = null,
  standingMatch = null,
  priorSettled = null,
  again = null,
  hasLeaderAbove = false,
  askerLeadsSwarm = false,
  zoneClimbsManualOnly = false,
  quotaExceeded = false,
  isVoteAsPerson = false,
  questionInput = null,
  questionContext = {}
}) {
  // Q5 (first check in §4.1 step 1): still true?
  if (!stillValid) {
    return { action: "drop", question: 5, reason: "source is no longer valid" };
  }

  // Q4: complete & plain (for agent-written texts)
  let validated = null;
  if (fromAgent && questionInput) {
    try {
      validated = validateQuestion(questionInput, {
        form: type.form,
        vote: isVoteAsPerson,
        ...questionContext
      });
    } catch (err) {
      return { action: "refuse", question: 4, code: err.code ?? "usage", say: err.message };
    }
  }

  // Deduplicate exact open notice on this hub
  if (exactOpen) {
    return { action: "join", question: 5, target: exactOpen.id, reason: "exact open cause" };
  }

  // Inhibition: hangs on a larger open notice (e.g. account waiting for signin)
  if (inhibitedBy) {
    return { action: "join", question: 5, target: inhibitedBy.id, inhibited: true, reason: "covered by larger open notice" };
  }

  // Q3: answered already?
  if (standingMatch) {
    return { action: "standing", question: 3, standing: standingMatch, validated };
  }
  if (fromAgent && priorSettled && !again) {
    return {
      action: "refuse",
      question: 3,
      code: "again",
      prior: priorSettled,
      say: `${priorSettled.by ?? "a person"} settled this earlier (N${priorSettled.id}: ${priorSettled.summary ?? priorSettled.choice ?? ""}). What is new? --again "…"`
    };
  }

  // Q1 & Q2: only a person's, or asked below first?
  const canClimb = Boolean(type.rules?.climbs) && type.form === "decide" && !isVoteAsPerson && !type.is("plan");
  if (canClimb && hasLeaderAbove && !askerLeadsSwarm) {
    const autoClimb = !(quotaExceeded || zoneClimbsManualOnly);
    return {
      action: "below",
      question: 2,
      autoClimb,
      reason: quotaExceeded ? "quota" : zoneClimbsManualOnly ? "manual-only" : "normal",
      validated
    };
  }

  return { action: "open", question: 1, validated };
}

/** Parse "small but keep the tests" against notice options. */
export function parseAnswerInput(raw, options = []) {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (!trimmed) return { choice: null, text: "" };
  const keys = new Set(options.map(o => o.key));
  const match = /^([^\s]+)(?:\s+([\s\S]+))?$/.exec(trimmed);
  if (match && keys.has(match[1])) {
    return { choice: match[1], text: (match[2] ?? "").trim() };
  }
  return { choice: null, text: trimmed };
}
