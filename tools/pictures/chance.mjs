/** Chance that comes out the same every time, so that two pictures of the same page are equal. */
export function chances(seed) {
  let state = seed;
  const roll = () => (state = state * 16807 % 2147483647) / 2147483647;
  return { roll, pick: (list) => list[Math.floor(roll() * list.length)] };
}
