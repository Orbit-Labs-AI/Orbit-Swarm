/** How much the page holds, draws and asks for at once. The first answer keeps to the same numbers (modules/board.mjs); the rest comes from the lists as soon as somebody looks there. */
export const LIMITS = {
  tasks: 1000, // unfinished ones at hand
  latest: 60, // messages and events at hand
  part: 60, // rows that a list brings at a time
  names: 200, // names asked for in one question
  known: 5000, // names of what isn't at hand
  views: 80, // answers that stand in some place of the page
  answers: 40, // answers that are kept
  cards: 300, // tasks in one picture
  again: 1500, // ms until the same question is asked anew
  quiet: 10_000, // ms until a page that nobody sees gives its line back
  beat: 15_000, // ms between two words of a line on which nothing happens (core/stream.mjs)
  silence: 35_000, // ms without a word until a line is begun anew: two beats that didn't come, and a little for their way
  gap: 8000, // ms that somebody looks at a page without a line, while its tries fail, until that is called a cut
  asks: 10_000, // ms between two questions for what is new, where a line doesn't get through
  patience: 20_000, // ms until an act without an answer counts as one that was never answered
  undo: 8000, // ms during which what was done can be taken back with one press
  receipt: 2000 // ms until a page asks for the receipt that its stream didn't bring
};
