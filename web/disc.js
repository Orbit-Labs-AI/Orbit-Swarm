/** What every star has from the name of its task, always the same. The same numbers are in the shaders of light.js, which move the stars by themselves. */
const TURN = 2 * Math.PI;

/** The same number between 0 and 1 for the same name, always. */
export function chanceOf(name) {
  let sum = 2166136261;
  for (let i = 0; i < name.length; i++) sum = Math.imul(sum ^ name.charCodeAt(i), 16777619);
  sum = Math.imul(sum ^ (sum >>> 15), 2246822519);
  return ((sum ^ (sum >>> 13)) >>> 0) / 2 ** 32;
}
/** The mark of a name: whoever knows the name finds it again, and nobody can read the name from it. What has its mark already keeps it. */
export const markOf = (name) => (name.startsWith("#") ? name : "#" + (chanceOf(name) * 2 ** 32).toString(36));
/** How much work went into a task, from none to a day and more. */
export const heavy = (seconds) => Math.min(1, Math.log1p(Math.max(0, seconds) / 300) / Math.log1p(200));

const SIZES = { S: 0.74, M: 0.94, L: 1.2, XL: 1.45 };
/** What a star keeps for good, taken from the name of its task: how fast and which way it turns, where its axis points; and how large it is, by the size of the task and the work in it. */
export const natureOf = (id, size, worked = 0) => {
  const pace = 0.45 + 1.1 * chanceOf(id + " pace");
  return [chanceOf(id + " way") < 0.5 ? pace : -pace, TURN * chanceOf(id), (SIZES[size] ?? 0.9) * (0.7 + 0.62 * heavy(worked) ** 1.4)];
};
/** Each star also strays a little around its place, in its own time. The same lines are in the shader. */
export const strayOf = (pace, axis, flow) => [Math.cos(0.31 * pace * flow + axis), Math.sin(0.23 * pace * flow + 1.7 * axis)];
