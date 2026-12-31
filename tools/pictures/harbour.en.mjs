// The harbour map in English: every word that the pictures show and the program doesn't say itself. harbour.zh.mjs says the same in Chinese, under the same names.
import { BEGAN, scene } from "./harbour.mjs";

export const words = {
  language: "en",
  board: { title: "Harbour map", about: "A map that takes everybody from the ferry into town, also on wheels and without a network." },
  zones: { map: "Map and tiles", paths: "Step-free paths", ferry: "Ferry times", app: "The app", "app.offline": "Without a network", words: "Guide and languages", speed: "Tests and speed" },
  people: { mara: "Mara Lind", theo: "Theo Brandt", noor: "Noor Haddad" },
  requests: {
    ashore: "1. Show a step-free way at both piers.\n2. Show the first and the last ferry, also when times change.\n3. Keep the map on the phone when there is no network.",
    quick: "1. Find a route in the blink of an eye, also on an old phone.\n2. No test may fail at random.",
    clear: "1. The map can be read in bright sunlight and at night.\n2. A place is found by its name, even with a wrong letter.\n3. Publish the guide in English and Chinese."
  },
  modules: {
    ashore: ["Ashore without a step", "Whoever comes on wheels has to know before the ferry lands which way to take.", "Both piers have a way without a step", "The map says how steep each ramp is"],
    sailings: ["Ferries on the map", "The last boat home is what visitors ask for most.", "Each pier shows its first and its last ferry", "A changed timetable is on the map within a minute"],
    offline: ["The map without a network", "Behind the lighthouse no phone has a signal.", "The map opens in airplane mode", "The harbour takes less than 60 MB"],
    fast: ["A route within 200 ms", "People walk on when the map lags behind their finger."],
    trust: ["Tests one can rely on", "A test that fails at random hides the one that fails for a reason.", "A hundred runs in a row give the same result"],
    drawing: ["A map one can read", "Most people look at it standing on the quay in the sun.", "Every street name can be read at arm's length", "The colors hold in bright sunlight"],
    barriers: ["Nothing in the way", "One high kerb is enough to turn somebody back.", "Every kerb, door and stairway of the survey is on the map", "Each gate says how wide it is"],
    shore: ["What one sees from the ferry", "Whoever steps ashore looks for what stands before him.", "Quays, buoys and buildings can be told apart", "What is in sight comes first"],
    colors: ["Colors for sun and night", "At noon and after dark the same map is hard to read.", "Each color can be told apart in sunlight and in the dark", "The printed page keeps them"],
    find: ["Find a place by its name", "Nobody knows how the café by the slipway is spelled.", "A place is found with one wrong letter", "What is near comes first"],
    guide: ["A guide that reads well", "It is the page that gets printed and pinned to the wall.", "Every sign on the map is explained", "Both languages say the same"]
  },
  tasks: {
    ramps: "Work out how steep both ramps are", steps: "Mark every step along the shore", way: "Draw the step-free way at both piers", slope: "Say how steep the ramp is at low tide",
    lift: "Warn when the lift at Cove stands still", detour: "Lead around the lift at Cove", bench: "Show benches along the way", gravel: "Tell gravel from paved paths",
    kerbs: "Find the lowered kerbs in the survey", doors: "Mark doors that open by themselves", toilets: "Show toilets without a step", gates: "Say how wide each gate is", stairs: "Count the steps of every stairway",
    read: "Read the timetable of the harbour office", ends: "Show the first and the last ferry at each pier", changed: "Take over a changed timetable within a minute", clocks: "Keep sailings right when the clocks change",
    wind: "Say when wind stops the ferry", fares: "Print the fares for visitors", next: "Say when the next ferry leaves",
    berth: "Show the name of the boat and its berth", holidays: "Mark sailings on public holidays", bikes: "Say which boats take bicycles", local: "Turn harbour time into local time", crossing: "Show how long the crossing takes",
    pack: "Pack the harbour into one file", delta: "Load only what has changed", age: "Show how old the map is", plane: "Open the map in airplane mode", room: "Ask before the map takes much space", broken: "Mend a file that broke off halfway", verify: "Check the file before it is opened", forget: "Delete the map with one touch", last: "Remember the last place",
    measure: "Measure 500 routes on an old phone", both: "Search from both ends at once", memory: "Keep the streets in memory", drop: "Drop a search nobody waits for", again: "Measure again after each change", shortcuts: "Remember the shortcuts between piers", method: "Write down how speed is measured", parts: "Read the streets in parts",
    machines: "Run the tests on both machines", clock: "Stop the tests from reading the clock", replay: "Replay a day of changed sailings", shaky: "Find the test that fails at random", dots: "Compare map pictures dot by dot", slow: "Run the slow tests at night", folder: "Give every test a folder of its own", plant: "Plant a fault and see it found", keep: "Keep the last ten measurements",
    names: "Keep street names apart", sun: "Raise the contrast of paths in sunlight", depth: "Draw the depth of the water", night: "Choose the colors for the night", zoom: "Keep the scale while zooming", tiles: "Cut the map into tiles", print: "Print one page for the notice board", pins: "Label both piers", contour: "Smooth the shoreline", lights: "Draw the lighthouse and the buoys", quays: "Tell buildings from quays", turn: "Turn the map with the phone", oneway: "Draw one-way streets", order: "Load first what one sees",
    list: "List places while one types", typo: "Forgive a wrong letter", near: "Put what is near first", voice: "Read the directions aloud", big: "Follow the phone's larger letters", thumb: "Reach every button with one thumb", back: "Go back to where one was", kiosk: "Add the opening hours of the kiosks", recent: "Show the last ten searches", number: "Find a place by its house number", link: "Open a place from a link", nothing: "Say why nothing was found",
    boarding: "Publish the step-free boarding guide", signs: "Describe the signs on the map", chinese: "Translate the guide into Chinese", alt: "Describe every picture in words", help: "Put the emergency numbers on one page", match: "Compare the guide with the map", short: "Shorten the guide to one page", ticket: "Explain how one gets a ticket", glossary: "List the words of the harbour", large: "Set the guide in large print", spoken: "Describe the way for screen readers"
  },
  notes: { slope: "Compares the ramp at both tides", wind: "Reads the wind limits of both boats", delta: "Splits the harbour into 64 parts", shortcuts: "Tries the pairs of piers with the most routes", shaky: "Runs the ferry tests a hundred times", night: "Measures the contrast of every color", voice: "Shortens what is said at each turn", chinese: "Checks the names of the piers", way: "Compares the way at Bay with the survey", plane: "Opens the map with the network switched off", changed: "Moves a sailing and waits for the map",
    lead: "Decides what comes after the ferry times", map: "Reads the measurements of the night colors", ferry: "Compares two boats that share a number", app: "Settles how the map lies on the phone" },
  hand: {
    ends: ["First and last ferry stand beside each pier.", "Friday has its own last ferry now."], zoom: ["The scale follows the zoom.", "Multiplies by the new scale instead of adding it."], way: ["The way leads from both piers to the market without a step."], both: ["Searches from both ends and meets in the middle."], pack: ["The harbour is one file of 58 MB."], gravel: ["Three kinds of ground, each with its own line.", "The path behind the kiosk counts as gravel now."],
    any: ["It works, with tests for the usual and the odd case.", "Done as described; the numbers are in the report.", "Finished. One question is in the notes."]
  },
  returned: { ends: "On Friday the last ferry leaves at 23:40; the map says 22:10.", zoom: "After zooming twice the scale is off by a factor of four.", gravel: "The survey says gravel behind the kiosk; the map says paved.", typo: "“Lighthose” finds nothing." },
  passed: ["Compared the map with the survey of both piers; they agree.", "Tried it with odd input too. Nothing broke.", "The numbers hold on the old phone."],
  checks: { unit: "Unit tests", fast: { speed: "Speed", memory: "Memory" }, sheet: { ends: ["A visitor finds the last ferry without scrolling", "Both languages show the same times"] }, found: { ends: ["It stands in the first line at both piers, also on a small phone.", "All 42 sailings compared; they agree."] } },
  asks: {
    lift: { title: "What does the map show when the lift at Cove stands still?", why: "Two tasks wait for this. The lift stood still on nine days this year.", options: ["around|The way around by Bay|Twelve minutes longer, without a step. It is right every time.", "warn|The usual way with a warning|Short, but it ends at a lift that doesn't run.", "none|No way at all|Nobody is led astray, but Cove looks closed."], recommend: "around", because: "whoever comes on wheels needs a way, not a warning." },
    signin: { title: "Codex on the mini has to sign in again", why: "Two steps, about a minute. The other accounts go on working.", steps: [["Open a terminal", "On the mini, run:", "codex login", "The browser opens the page for signing in.", "Check the network and try again."], ["Confirm", "Sign in with your account.", null, "The terminal says that you are logged in.", "Repeat the first step."]] },
    delete: { text: "May I delete the old timetable reader? Six files go; Git keeps them.", because: "Nothing uses it any more." },
    fridays: { title: "Does “the last ferry” include the night boat on Fridays?", why: "Point 2 says the last ferry, and on Fridays one more boat leaves at 23:40.", propose: "Yes, marked as Fridays only." },
    news: { title: "Routes are found twice as fast", why: "On the old phone a route takes 230 ms instead of 410 ms.", detail: "The search starts from both ends now and meets in the middle." }
  },
  talk: {
    midnight: ["question", "The harbour office sends 24:10 for sailings after midnight. Do we show 00:10?", "Yes, 00:10, in the list of the evening before."],
    ground: ["question", "Which ground do you count as step-free: gravel too?", "Paved and planks. Gravel only below four percent."],
    store: { text: "How does the map lie on the phone?", options: ["One file", "A folder of tiles"], votes: [["One file", "It arrives whole or not at all."], ["One file", "One thing to delete when space runs out."], ["A folder of tiles", "A single tile can be renewed."], ["One file", "Opens twice as fast on the old phone."], ["One file", "The tests need one checksum instead of 900."]] },
    friday: "Until Friday the main line takes only repairs.",
    walk: { text: "Walk from Bay to Cove. Each of you adds his landmark and passes the way on.", steps: ["From Bay follow the blue rail along the water.", "At the old crane turn left; the kerb is lowered there.", "Behind the boathouse the ramp of Cove begins."] },
    split: { text: "How do we split loading and drawing?", turns: ["One part reads the file, the other draws. What passes between them?", "Only the tiles one can see, the nearest first.", "Then drawing never waits for the network. Agreed."] },
    lift: ["Is the lift at Cove running again?", "Not yet. The harbour office expects it at four."],
    field: "The time of arrival has a new name in the timetable; the app has to follow.",
    ready: "The night colors are on the main line; the app can use them.",
    thanks: "The file takes 58 MB, two below the limit.",
    mine: "When can I try the way at both piers on my phone?"
  },
  files: {
    timetable: { title: "How the timetable is read", by: ["Says what a sailing is", "Asks more often in the evening", "Several boats in one line", "One boat for each line"],
      body: (who, when) => `# How the timetable is read

The harbour office sends one line for each sailing: pier, time, days and boat. Times after midnight belong to the evening before.

## One sailing, one line

${who}

## When it changes

${when}

| Pier | First ferry | Last ferry | Fridays |
| --- | --- | --- | --- |
| Bay | 06:20 | 22:10 | 23:40 |
| Cove | 06:45 | 21:50 | 23:15 |
`,
      who: ["Each line names one boat.", "Each line names one boat. Two boats at the same time get two lines.", "A line can name several boats, with commas between them."], when: ["The app asks every ten minutes.", "The app asks every ten minutes, and every minute in the last hour before a sailing."] },
    ramps: { title: "Ramps at Bay and Cove", body: "# Ramps at Bay and Cove\n\nWorked out from the survey of the harbour office, for high and for low tide.\n\n| Ramp | High tide | Low tide |\n| --- | --- | --- |\n| Bay, west side | 3 % | 5 % |\n| Cove, east side | 4 % | 9 % |\n\nAt low tide the ramp of Cove is steeper than the six percent a wheelchair climbs without help. The map has to say so.\n" },
    boarding: { title: "Step-free boarding", body: "# Step-free boarding\n\nBoth piers offer a way without a step. At Cove follow the ramp on the east side.\n" },
    speed: { title: "500 routes on an old phone", body: "# 500 routes on an old phone\n\nHalf of them were found within 90 ms, 95 of 100 within 230 ms. The slowest led around the harbour basin.\n" },
    decision: { title: "The map lies on the phone as one file", body: "# The map lies on the phone as one file\n\nIt arrives whole or not at all, opens twice as fast as a folder of tiles, and one checksum proves it.\n" }
  },
  trouble: { what: "The ferry tests fail about once in twenty runs" },
  runs: { ferry: "Ferry times", app: "The app", map: "Map pictures", paths: "Paths", speed: "500 routes" }
};
export const play = scene(words);
export { BEGAN };
