// Runs before the first paint, so that nobody sees the wrong theme, colors or language for a moment.
{
  const root = document.documentElement, theme = localStorage.getItem("swarm theme"), look = localStorage.getItem("swarm look"), language = localStorage.getItem("swarm language") ?? (root.lang.startsWith("zh") ? "zh" : "en"); // the page comes in the language of its board, which holds until somebody chooses another on this device
  if (theme) root.dataset.theme = theme;
  if (look) root.dataset.look = look;
  if ((localStorage.getItem("swarm motion") ?? (matchMedia("(prefers-reduced-motion: reduce)").matches ? "off" : "on")) === "off") root.dataset.still = ""; // the styles go by this, whoever has wanted it (say.js)
  root.lang = language === "zh" ? "zh-CN" : "en";
  // The page rests on these; the iterator helpers came last, with Safari 18.4, Chrome 122 and Firefox 131. A browser without them gets a sentence instead of an empty page: behind the last tag nothing is read as a page any more, so no other script begins.
  if (!(window.Iterator && Iterator.prototype.filter && Map.groupBy && Set.prototype.union && HTMLElement.prototype.togglePopover)) document.write(`<body style="display: grid; place-content: center; box-sizing: border-box; min-height: 100vh; margin: 0; padding: 24px; font: 16px/1.6 system-ui, sans-serif; text-align: center"><p style="max-width: 420px; text-wrap: balance">${language === "zh"
    ? "这个浏览器版本过旧，无法显示看板。请更新到 Safari 18.4（iPhone 为 iOS 18.4）、Chrome 或 Edge 122、Firefox 131 及以上版本。"
    : "This browser is too old for the board. It needs Safari 18.4 (on an iPhone iOS 18.4), Chrome or Edge 122, Firefox 131, or anything newer."}</p><plaintext hidden>`);
  // The server doesn't see what stands behind the #. What this address needs beyond the first scripts, a place or the page of a single thing (part.js), is sent for here, before one script asks after the other.
  const parts = JSON.parse(document.querySelector("meta[name=parts]").content), [, view = "overview", isAlone] = /^#\/([\w-]+)(\/)?/.exec(location.hash) ?? [], wanted = [...(isAlone ? [] : parts[view] ?? parts.overview), ...(isAlone || /[?&]open=/.test(location.hash) ? parts.pages : [])];
  for (const name of new Set(wanted)) document.head.append(Object.assign(document.createElement("link"), { rel: "modulepreload", href: new URL(name + ".js", document.currentScript.src) }));
}
