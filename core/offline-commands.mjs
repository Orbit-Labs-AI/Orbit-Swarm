export const OFFLINE_COMMANDS = {
  join: {
    offline: true, say: "Join a trusted server with a one-time invitation and this device’s own key",
    args: "<code> --name --store:(keychain,file)=keychain", right: "own", eg: ["swarm join CODE --name laptop"]
  },
  version: {
    offline: true, say: "installed version, protocol range, Node version and active channel",
    args: "", right: "see", eg: ["swarm version"]
  },
  update: {
    offline: true, say: "check, stage, verify, trial, switch, roll back or export offline bundle",
    about: {
      to: "Target release version to install",
      from: "Release URL or local mirror directory",
      back: "Roll back to the previously installed version",
      check: "Check whether an update is available without installing",
      all: "Switch all registered boards together"
    },
    args: "--to --channel:(stable,beta) --from:text --back:flag --check:flag --bundle:local --all:flag",
    right: "own", eg: ["swarm update --check", "swarm update --back", "swarm update --bundle ./mirror"]
  },
  uninstall: {
    offline: true, say: "cleanly uninstall owned files or detach a stopped board registration",
    about: {
      "confirm-path": "The exact board path to detach",
      "keep-data": "Keep board data (default)",
      "remove-data": "Also delete board data, worktrees and keychain entries",
      force: "Deprecated; does not bypass the unsaved git work audit"
    },
    args: "--detach:text --confirm-path:text --keep-data:flag --remove-data:flag --force:flag --yes:flag",
    right: "own", eg: ["swarm uninstall", "swarm uninstall --remove-data", "swarm uninstall --detach /path/to/board"]
  },
  service: {
    offline: true, say: "manage user startup service or prepare --boot system commands",
    about: { boot: "Print system boot service commands", control: "Apply the change to the running service", label: "Custom service label (such as org.example.swarm)" },
    args: "[action:(on,off,show)=show] --boot:flag --control? --label:text",
    right: "own", eg: ["swarm service show", "swarm service on", "swarm service on --boot"]
  },
  pi: {
    offline: true, say: "install, inspect, or drop the signed built-in Pi archive",
    about: { from: "Release URL or local mirror directory to install Pi from" },
    args: "<action:(install,show,drop)> --from:text",
    right: "own", eg: ["swarm pi install", "swarm pi show", "swarm pi drop"]
  },
  connect: {
    offline: true, say: "discover local harnesses, run cost-disclosed trial with consent, print next commands",
    about: { try: "Run a live trial call with consent (use --no-try to inspect only)", dir: "Configuration folder as <harness>=<folder> (e.g. claude=/path)" },
    args: "--try? --dir:text",
    right: "own", eg: ["swarm connect", "swarm connect --no-try"]
  },
  demo: {
    offline: true, say: "start an isolated zero-account demo swarm in a temporary folder",
    about: {
      port: "Local port for the demo board (picks a free port if omitted)",
      open: "Open the demo board in your browser (use --no-open to skip)",
      check: "Run the scripted end-to-end demo check without keeping the board open",
      keep: "Keep the temporary demo folder after exit instead of deleting it"
    },
    args: "--port:int --open? --check:flag --keep:flag",
    right: "own", eg: ["swarm demo", "swarm demo --no-open", "swarm demo --check"]
  },
  doctor: {
    offline: true, say: "check this computer, installation, server, board, and backups",
    about: {
      install: "Check only the offline installation files, permissions, and PATH",
      fix: "Apply safe automatic repairs (permissions, missing CLI link, stale backup)",
      drill: "Enable monthly fault drills on an isolated example; --no-drill turns them off",
      agent: "Prepare a masked offline diagnosis case for a registered harness"
    },
    args: "--install:flag --fix:flag --agent:text --drill:flag",
    right: "own", eg: ["swarm doctor", "swarm doctor --install", "swarm doctor --install --fix"]
  },
  top: {
    offline: true, say: "event-driven ANSI terminal dashboard over Unix socket stream",
    args: "--zone:zone --tab:(agents,tasks,mail)=agents",
    right: "see", eg: ["swarm top", "swarm top --zone core --tab tasks"]
  }
};
