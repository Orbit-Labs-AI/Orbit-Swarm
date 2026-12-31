export function interval(yes, n) {
  if (!n) return { yes, n, sampled: false };
  if (n < 5) return { yes, n };
  const z = 1.959963984540054, rate = yes / n, d = 1 + z * z / n;
  const middle = (rate + z * z / (2 * n)) / d;
  const margin = z * Math.sqrt(rate * (1 - rate) / n + z * z / (4 * n * n)) / d;
  return { yes, n, rate, low: yes ? middle - margin : 0, high: yes === n ? 1 : middle + margin };
}
