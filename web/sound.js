/**
 * RECORD without the rows that can't be drawn, because they have no time or speak of something that it doesn't bring: one odd row must never take the whole picture away. What is left out is told
 * once, in the console. Tasks and sessions are known by their number in the list, so an odd one stays there and only loses its course.
 */
export function sound(record) {
  const isIn = (list = []) => (n) => Number.isInteger(n) && n >= 0 && n < list.length, isTime = Number.isFinite, found = { ...record }, left = {};
  const [task, session, seat, style, kind, step] = ["tasks", "sessions", "seats", "messageKinds", "kinds", "steps"].map((name) => isIn(record[name]));
  const sift = (name, wide, fits) => {
    const rows = record[name] ?? [], isOdd = (i) => i + wide > rows.length || !fits(rows, i);
    let odd = 0;
    for (let i = 0; i < rows.length; i += wide) if (isOdd(i)) odd++;
    if (!odd) return;
    left[name] = odd;
    found[name] = [];
    for (let i = 0; i < rows.length; i += wide) if (!isOdd(i)) found[name].push(...rows.slice(i, i + wide));
  };
  for (const [name, at] of [["tasks", 3], ["sessions", 4]]) found[name] = (record[name] ?? []).map((row) => {
    if (Array.isArray(row?.[at]) && row[at].every(isTime) && row[at].length % 2 === 0) return row;
    left[name] = (left[name] ?? 0) + 1;
    return Object.assign([...(row ?? []), ...new Array(at + 3)].slice(0, at + 3), { [at]: [] });
  });
  sift("assignments", 3, (r, i) => session(r[i]) && task(r[i + 1]) && isTime(r[i + 2]));
  sift("edges", 2, (r, i) => task(r[i]) && task(r[i + 1]));
  sift("posts", 5, (r, i) => session(r[i]) && isTime(r[i + 3]) && isTime(r[i + 4]));
  sift("rounds", 5, (r, i) => isTime(r[i]) && task(r[i + 1]));
  sift("messages", 7, (r, i) => isTime(r[i]) && style(r[i + 2]) && isTime(r[i + 3]) && seat(r[i + 4]) && isTime(r[i + 6]));
  sift("messageSteps", 3, (r, i) => isTime(r[i]) && step(r[i + 2]));
  sift("hops", 4, (r, i) => isTime(r[i]) && seat(r[i + 2]) && seat(r[i + 3]));
  sift("events", 5, (r, i) => isTime(r[i]) && kind(r[i + 2]));
  sift("trouble", 3, (r, i) => isTime(r[i]) && (r[i + 2] < 0 || session(r[i + 2])));
  // lights come in groups that say themselves how long they are; behind a group that doesn't nothing can be read
  const { deliveries: groups = [] } = record;
  for (let i = 0, last; i < groups.length; i = last) {
    last = i + 5 + groups[i + 4];
    if (!(last <= groups.length) || last < i + 5 || !isTime(groups[i]) || !style(groups[i + 2]) || !groups.slice(i + 5, last).concat(groups[i + 3]).every(seat)) {
      left.deliveries = (left.deliveries ?? 0) + 1;
      found.deliveries = (left.deliveries === 1 ? groups.slice(0, i) : found.deliveries);
      if (!(last <= groups.length) || last < i + 5) break;
    } else if (left.deliveries) found.deliveries.push(...groups.slice(i, last));
  }
  if (Object.keys(left).length) console.error("sky: left out what can't be drawn", left);
  return found;
}
