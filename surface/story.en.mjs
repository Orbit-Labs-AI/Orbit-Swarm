// The story of swarm demo in English: every sentence that is written beforehand. story.zh.mjs says the same in Chinese, under the same names.
// In the task books the names of zones, tasks and conditions are the same in both languages, and so is what stands in English before a colon or in brackets: the server reads it.
export const words = {
  language: "en",
  board: { title: "Harbour map", about: "We are charting two piers, their ferry times and a step-free walk along the shore." },
  zones: { core: "Map", atlas: "Atlas", quay: "Harbour walk", tides: "Ferry timetable" },
  piers: ["Bay", "Cove"],
  told: {
    open: "Orbit Swarm · Harbour map: {url}",
    ssh: "SSH port forward: {command}",
    top: "Watch in terminal: {command}",
    attach: "Step into an agent: {command}",
    gone: "No keys or accounts. Press Ctrl-C to stop the example and remove its temporary board.",
    kept: "No keys or accounts. Ctrl-C stops the example. Files stay in {dir}",
    stopped: "The story stopped here: {why}\nThe board stays open. Press Ctrl-C to remove it."
  },
  order: "1. Double the map scale.\n2. Label the markers.\n3. Explain the legend.",
  book: `# Harbour map
## core: Map
### coastline: Print the harbour map
why: Keep map distances and labels in step.
done: chart: Both piers can be located without a key.
#### zoom: Double the scale
priority: 0
areas: map.mjs
class: open
tags: feature
budget: 200k tokens, 2 h
why: Make nearby piers easier to tell apart.
covers: 1
done when:
- check: unit
- clear: A reader can tell how distances are converted.
#### pins: Label the piers
priority: 0
areas: pins.mjs
class: open
why: Give every marker a short, distinct label.
covers: 2, 3
done when:
- names: Each pier name appears in full.
- labels: The legend explains the prefix beside each pier name.
## atlas: Atlas
### key: Explain the legend
type: research
why: Describe what the two symbols mean.
covers: 3
done: meaning: A newcomer can tell a pier from a route.
### route: Check the route
type: research
after: key (use the new legend)
why: Test the legend on a real route.
done: path: Directions from Bay to Cove use the legend.
### index: Make a pocket index
type: research
after: route (include both ends of the route)
why: Find a pier by name.
done: names: Both piers appear in alphabetical order.
`,
  plan: {
    gap: "The draft left point 3 without an owner. The atlas team will write the legend.",
    whole: "The plan covers the map, the markers and the legend.",
    same: "The plan is current.",
    prefix: "Use the word Pier followed by its full name."
  },
  repo: {
    first: "Start a map",
    pair: "Land the scale and pier labels as a pair.",
    back: "Confirm the original scale is recoverable.",
    clash: "The trunk changed. I left the new scale in place pending review."
  },
  zoom: {
    unit: "Three grid squares must span three map units.",
    first: "Double the grid spacing.",
    again: "Multiply by the new scale instead of adding it.",
    lost: "I cannot see the submitted scale in this checkout.",
    seen: "Three grid squares now span six map units; the multiplier reads directly as the scale."
  },
  pins: {
    prefix: "Pier: ",
    legend: "Pier: a place to dock.",
    hands: ["Shorten each pier to its initial.", "Keep the whole pier name.", "Define the pier prefix and print each name in full."],
    ask: "Which word should precede a marker name?",
    asked: "I asked the planner how to prefix a pier.",
    initial: "An initial is ambiguous. Use Bay and Cove in full.",
    unsaid: "Explain the pier prefix so readers can distinguish docks from routes.",
    seen: "The prefix leaves Bay and Cove intact, so the map reader can distinguish them."
  },
  chart: {
    lost: "The chart is missing a dock or its label.",
    seen: "Both docks on the joined chart have full names, Pier: Bay and Pier: Cove. The legend defines the prefix."
  },
  legend: {
    key: "A circle is a pier; a line is the route between piers.",
    route: "From the circle at Bay follow the line east to the circle at Cove.",
    index: "Bay: west pier; Cove: east pier.",
    seen: "I followed the route against the legend: {what}"
  },
  survey: {
    ask: "Check which stops have piers.",
    asked: "The surveyor is checking the two stops.",
    found: "Bay and Cove both have piers",
    so: ". Mark them with one symbol."
  },
  vote: {
    ask: "Which symbol should stand for a pier?",
    circle: "circle",
    square: "square",
    grid: "The straight edges line up with the grid.",
    clear: "The circle remains clear at both scales.",
    room: "A circle leaves room for both full names.",
    call: "Check how the label fits beside a circle for vote #{n}."
  },
  handed: "The work is on the board.",
  patience: "I will wait for evidence before changing the program.",
  crew: {
    ada: "Publish the step-free boarding guide",
    ben: "Identify the rail at the west pier",
    cora: "Check the ramp at the east pier",
    pilot: "Coordinate the two dock reports and ask where to depart"
  },
  quay: {
    may: "May I publish the step-free boarding directions in this example?",
    boarding: "Both piers offer step-free boarding. At Cove follow the ramp on the east side.",
    guide: "# Harbour walk\n\nBay: look for the rail.\n\nFollow the water east.\n\nCove: use the side entrance.\n",
    relay: "Walk from Bay to Cove. Each station should add its landmark to the guide and pass the directions on.",
    where: "Where should the afternoon walk start, Bay or Cove?",
    propose: "Start at Bay for the step-free ramp.",
    choices: [
      ["Start at Bay", "Level path beside the blue rail with no steps; slightly farther from the ferry ticket office."],
      ["Start at Cove", "Right next to the ferry ticket office; takes the east ramp before reaching the level shore."]
    ],
    because: "Bay opens straight onto the level shore path, making the group easier to gather.",
    asked: "The route is with both piers. I am waiting for a starting point.",
    walk: "Afternoon walk: meet at {pier}. Follow the rail to the water.",
    known: "Both stations have the walking directions.",
    ben: { from: "the rail", to: "the blue rail", hint: "Bay: the blue rail marks the west pier.", first: "The blue rail at Bay is easy to see from the water." },
    cora: { from: "the side entrance", to: "the ramp beside the ticket office", hint: "Cove: take the ramp beside the ticket office.", first: "The ramp at Cove is beside the ticket office." },
    still: "The guide still lists both pier entrances.",
    again: "Check that both entrances still appear in the guide."
  },
  tides: {
    order: "1. Show the two sailing times and the pier at each end.\n2. Print the fares and the waiting area.",
    book: `# First and last ferry
## tides: Sailings
### crossings: Make the departure board readable at a glance
why: Passengers have to choose a pier before the ferry arrives.
until: score >= 90%
most: 3
done: clarity: A passenger knows when and where to board. (agent, scale 5, at least 3)
#### windows: List the two sailings
type: research
why: Put the morning and afternoon boats in order.
covers: 1
done: hours: Both departures have a time.
### fares: Print the fares
type: research
why: Let a visitor bring exact change.
after: crossings (use the final departures)
covers: 2
done: ticket: Both fare categories are named.
### shelter: Describe where to wait
type: research
why: The last boat often leaves in the rain.
after: crossings (check the departure pier)
covers: 2
done: covered: The shelter can be found from the departure board.
`,
    planned: "The departure board needs a clarity score of at least 90% before we print the fares.",
    windows: ["09:00 · Outbound\n16:00 · Return", "09:00 · Bay to Cove\n16:00 · Cove to Bay"],
    vague: "Both times are right, but the departure piers are missing.",
    clear: "Both times now name a pier. A passenger can board without asking.",
    hours: "The first boat leaves at 09:00 and the return at 16:00.",
    fares: "A single crossing costs three tokens for an adult and one for a child.",
    shelter: "At Bay, the covered bench is directly below the departure board.",
    handed: "The sailing notes are on the board."
  },
  desks: {
    core: [
      ["Name the chart", "Harbour map: Bay and Cove on foot or by ferry."],
      ["Mark north on the chart", "North is at the top of the map."],
      ["Describe the shoreline", "The walking path follows the shore between the two piers."],
      ["Write the print caption", "Harbour map. The west pier is Bay; the east pier is Cove."],
      ["Check the east arrow", "With north at the top, the arrow towards Cove points right."],
      ["Add a text alternative", "The shore path links Bay on the left with Cove on the right."],
      ["Credit the field team", "Harbour map. Surveyed on foot by the two pier teams."]
    ],
    atlas: [
      ["Translate the map key", "Map key · 图例"],
      ["Name the west trail", "Blue Rail Walk runs east from Bay."],
      ["Locate the ticket office", "The ticket office stands beside the ramp at Cove."],
      ["Translate the trail label", "Blue Rail Walk · 蓝栏步道"],
      ["Explain the line style", "A solid line marks the walk along the shore."],
      ["Check the office entry", "Look under Cove for the ticket office and its ramp."],
      ["Make a bilingual pocket key", "Map key · 图例: Pier · 码头, Walk · 步道."]
    ],
    quay: [
      ["Translate the boarding sign", "Board here · 登船处"],
      ["Note the ramp surface", "The ramp beside the ticket office has a ribbed surface."],
      ["Check the rail colour", "Follow the blue rail from Bay to the water."],
      ["Translate the exit sign", "Exit to the shore · 海岸出口"],
      ["Mark the boarding queue", "Queue behind the sign marked Board here · 登船处."],
      ["Describe the level entrance", "Take the ribbed ramp to reach Cove without steps."],
      ["Trace the walk back", "Leaving the water at Bay, follow the blue rail back to shore."]
    ],
    tides: [
      ["Translate the departures heading", "Departures · 离港时刻"],
      ["Check the fare units", "Fares are listed in tokens per passenger."],
      ["Locate the covered bench", "At Bay the bench is under the departure board."],
      ["Write a last boat reminder", "Check the afternoon departure before walking to the other pier."],
      ["Translate the fares heading", "Fare in tokens · 票价（代币）"],
      ["Explain the waiting point", "Wait on the covered bench at Bay until boarding begins."],
      ["Label the morning column", "Morning departures · 上午离港时刻"]
    ]
  },
  proof: { pocket: "Which labels and directions should go in the pocket key?", boarding: "Which signs and travel tips should go in the boarding guide?", match: "I matched the final wording to the field note: {copy}", differs: "The submitted copy does not match the field note: {title}" }
};
