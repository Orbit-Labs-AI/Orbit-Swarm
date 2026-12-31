# Invite a colleague

English | [简体中文](invite.zh-CN.md) | [All tutorials](../README.md)

This tutorial exposes your board safely over a LAN or tunnel, issues a single-use scoped invitation, joins from a second machine with its own agents and accounts, adjusts zone permissions, and revokes access cleanly. Every step has been tested across two Macs on a private network.

| Item | Details |
| --- | --- |
| Time | ~15 minutes |
| Prerequisites | A running owner board, plus a second machine with Orbit Swarm installed |
| Previous / Next | [Answer and decide](answer.md) / [Look after the server](server.md) |

## 1. Open the public entrance

By default, your board accepts only local connections. On a shared LAN, bind directly to your host address (the listener binds the port from the `tls://` URL unless you override it with `--port` for router forwarding):

```sh
swarm public on tls://192.168.1.20:4725 --bind 192.168.1.20
```

Across separate networks, point a tunnel such as Cloudflare Tunnel or Tailscale Funnel at the public entrance port (`127.0.0.1:4725` by default, never the local owner port `SWARM_PORT`). Add `--pages` for member browser access and `--from-header cf-connecting-ip` behind Cloudflare Tunnel so rate limits apply per visitor (on macOS with a TUN proxy, configure `cloudflared` with `protocol: http2` and `edge-ip-version: "4"`):

```sh
swarm public on wss://swarm.example.org/line --pages --from-header cf-connecting-ip
swarm public show
```

Expected output:

```text
Public entrance is open.
Pages: https://swarm.example.org
Address: wss://swarm.example.org/line
pages on · guests off
```

> **Under the hood:** One multiplexed TCP listener serves both transports by peeking the first byte (`0x16` for mutual TLS peer links, or HTTP/1.1 with WebSocket upgrade strictly on `/line` for tunnels). Pending handshakes are capped at 16 per address and 128 globally with a 4-second timeout. Traffic on `/line` is encrypted end-to-end with pinned device keys, so tunnel operators cannot inspect payloads.

Omit `--pages` to keep the web UI local only. With `--pages` enabled, generate a five-minute one-time phone sign-in link (producing a 30-day session cookie):

```sh
swarm open --phone
swarm open --phone --svg
```

## 2. Issue a single-use invitation

Create an invitation scoped to one zone and permission level:

```sh
swarm member invite mara --zone harbour --right work
```

Expected output:

```text
swarm join swarm1-UlteiHjM…
```

Send this line over a trusted channel. It is single-use and expires after two days.

> **Under the hood:** Each `swarm1-` code packs the server's 32-byte SHA-256 certificate pin, a 16-byte one-time secret, and the server URL. Joining peers pin the server directly without relying on an external certificate authority.

Pass `--confirm` to pause the join until you verify six digits shown on the colleague's terminal via `swarm member allow mara.laptop 150405` (spaces optional) or under **Team**, **Members and devices**:

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/invited-en-dark.webp">
    <img src="../assets/steps/invited-en-light.webp" alt="The window Invite somebody: the name iris, the zone Step-free paths, the right to work there, two days, and a tick so that the first device waits until six digits have been compared." width="584">
  </picture>
</p>

| Right | Allowed actions in the zone |
| --- | --- |
| `see` | Read-only visibility |
| `say` | Read and send messages |
| `work` | Claim, add, and hand in tasks; decide within the zone |
| `lead` | Assign work, decide across zones, and edit plans |
| `admin` | Grant rights and change settings |

## 3. Join from the colleague's machine

On the colleague's computer (if bare `swarm` was previously run, stop the untouched board with `swarm down` first; if the colleague runs a separate personal board, pass a dedicated `SWARM_ROOT`):

```sh
swarm join swarm1-UlteiHjM… --name laptop
swarm up
swarm zone list
```

Expected output:

```text
Joined as mara.laptop. Start with swarm up.
the board: http://127.0.0.1:4724/; sign in with swarm open
harbour  open    0/—  0  Harbour map
```

Only `harbour` appears on her board even if your server holds ten zones. She connects her own agents as in [Connect your agents](connect.md), caps her daily spend with `swarm member budget '$20'`, and checks status anytime with `swarm server show` and `swarm me`. Tasks she adds sync to your board immediately, run on her machine, and bill her accounts.

To request higher permissions in a visible zone, she runs `swarm member request lead --zone harbour`. That raises a notice in the administrator's **For you** with an **Allow it** or **Don't allow it** button, returning the decision privately in her **For you**.

## 4. Inspect and change permissions

List members, inspect zone access, and promote a member:

```sh
swarm member list
swarm member who harbour
swarm member grant mara lead --zone harbour
```

Expected output:

```text
user  owner  user
mara  open  mara  harbour:work
```

Any member in a zone can run `swarm member list` to see the owner and peers sharing that zone. `swarm member who harbour` shows names and levels to zone leads, and full grant provenance to administrators. The web UI displays the same matrix under **Team**:

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/rights-en-dark.webp">
    <img src="../assets/steps/rights-en-light.webp" alt="The zones of the project with their coordinators and unfinished tasks, and what Mara Lind and Theo Brandt may do in each: work, speak up, or see nothing." width="788">
  </picture>
</p>

## 5. Revoke access and close the entrance

Remove a member's access immediately, and close the public entrance when no external peers need access:

```sh
swarm member cut mara "The survey is over"
swarm public off
```

Cutting a member disconnects her device immediately and delivers the revocation reason. Her local agent configs and logins stay untouched; she can run `swarm down` followed by `swarm server leave` to unlink before accepting a new invitation. Previously viewed content cannot be retracted; submitted work stays on the board. Perform the same actions in the web UI under **Members and devices**:

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/cut-en-dark.webp">
    <img src="../assets/steps/cut-en-light.webp" alt="The members with what each may do in which zone and on how many devices they are signed in; below them the devices of Mara Lind, her laptop with the button Remove beside it, and the button Remove Mara Lind beside her name." width="868">
  </picture>
</p>

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| `swarm join` hangs waiting for confirmation | Invitation was created with `--confirm` | Run `swarm member allow <member.device> <6-digit-code>` on the owner server |
| Tunnel exposes web UI unexpectedly | `--pages` was enabled or tunnel pointed at owner port | Point the tunnel at port `4725` (not `SWARM_PORT`) and omit `--pages` |
| Colleague cannot join due to existing board | Default `SWARM_ROOT` already hosts an active board | Stop an unused board with `swarm down`, or set a separate `SWARM_ROOT` |
| Rate limits group all visitors together | Reverse proxy hides source IPs | Pass `--from-header cf-connecting-ip` (or matching trusted proxy header) |

## Next steps

- **Previous / Next:** [Answer and decide](answer.md) / [Look after the server](server.md).
- **Architecture:** [Chapter 7: People and machines](../wiki/07-people-and-machines.md) details zone isolation, replication, and disconnect recovery.
- **API reference:** [Commands](../commands.md) and [HTTP addresses](../http.md).
