# Invite a colleague

English | [简体中文](invite.zh-CN.md) | [All tutorials](../README.md#tutorials)

For whoever runs a board and wants somebody else to work on a part of it. Afterwards your colleague works on his own computer, with his own agents and his own account, sees the zone you gave him and nothing else, and you can end it at any time. We have gone through these steps with two Macs on a private network.

## 1. Open a way in

Until now nobody can reach your board from outside. If both computers are in the same network, name the address of yours (the listener binds the port in the `tls://` address by default; pass `--port` only if a router forwards a different local port):

```sh
swarm public on tls://192.168.1.20:4725 --bind 192.168.1.20
```

If they aren't, let a tunnel such as Cloudflare Tunnel or Tailscale Funnel lead to the public entrance port (`127.0.0.1:4725` by default, never the local owner port `SWARM_PORT`), and name the address the tunnel has. Add `--pages` for member browsers and `--from-header cf-connecting-ip` behind Cloudflare Tunnel so rate limits count each visitor separately (on macOS with a TUN proxy, configure `cloudflared` with `protocol: http2` and `edge-ip-version: "4"`):

```sh
swarm public on wss://swarm.example.org/line --pages --from-header cf-connecting-ip
swarm public show
```

```text
Public entrance is open.
Pages: https://swarm.example.org
Address: wss://swarm.example.org/line
pages on · guests off
```

Only invited devices get in on `/line`, each with a key of its own, and what passes is encrypted from end to end; whoever runs the tunnel sees nothing of it. Leave `--pages` off if the page should stay local only. With `--pages`, sign in on a phone using a one-time link valid for five minutes (the resulting session cookie lasts 30 days):

```sh
swarm open --phone
swarm open --phone --svg
```

## 2. Write the invitation

```sh
swarm member invite mara --zone harbour --right work
```

```text
swarm join swarm1-UlteiHjM…
```

Send her this line in a way you trust. It works once and for two days. With `--confirm` her device waits after `swarm join` and prints six digits; confirm them on your server with `swarm member allow mara.laptop 150405` (spaces are accepted too) or under **Team**, **Members and devices**:

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/invited-en-dark.webp">
    <img src="../assets/steps/invited-en-light.webp" alt="The window Invite somebody: the name iris, the zone Step-free paths, the right to work there, two days, and a tick so that the first device waits until six digits have been compared." width="584">
  </picture>
</p>

| Right | What she may do in the zone |
| --- | --- |
| see | look |
| say | also write messages |
| work | also take, add, hand in tasks and decide inside the zone |
| lead | also give out work, decide across zones and change the plan |
| admin | also grant rights and change settings |

## 3. She joins

On her computer, where Orbit Swarm is installed (if she already ran bare `swarm`, stop the untouched board with `swarm down` first; if she already keeps a board of her own, run these commands with a separate `SWARM_ROOT` folder):

```sh
swarm join swarm1-UlteiHjM… --name laptop
swarm up
swarm zone list
```

```text
Joined as mara.laptop. Start with swarm up.
the board: http://127.0.0.1:4724/; sign in with swarm open
harbour  open    0/—  0  Harbour map
```

There is one zone on her board, although yours may have ten. She connects her agents as in [Connect your agents](connect.md) and can cap her own daily spend with `swarm member budget '$20'`. She can check her connection or status anytime with `swarm server show` and `swarm me`. A task that she adds stands on your board at once, is done by her agents on her computer, and is paid from her account. When she needs more rights in a zone she can see, she asks with `swarm member request lead --zone harbour`, which raises a notice in the administrator's **For you** with an **Allow it** or **Don't allow it** button, and sends the answer back privately in her **For you**.

## 4. See who may do what

```sh
swarm member list
swarm member who harbour
swarm member grant mara lead --zone harbour
```

```text
user  owner  user
mara  open  mara  harbour:work
```

Everyone in a zone can run `swarm member list` to see the owner and colleagues sharing that zone. `swarm member who harbour` is available to zone leads (names and levels) and administrators (full grant provenance).

The page shows the same under **Team**, zones and people side by side:

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/rights-en-dark.webp">
    <img src="../assets/steps/rights-en-light.webp" alt="The zones of the project with their coordinators and unfinished tasks, and what Mara Lind and Theo Brandt may do in each: work, speak up, or see nothing." width="788">
  </picture>
</p>

## 5. End it

```sh
swarm member cut mara "The survey is over"
swarm public off
```

The first line cuts her device off within a moment and delivers your reason to her device; her local agents and sign-ins remain on her computer, and she can unlink the board with `swarm down` followed by `swarm server leave` before joining another invitation. What she has already read she has read; what she handed in stays with you. The second closes the way in for everybody. On the page you do it under **Members and devices**:

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/steps/cut-en-dark.webp">
    <img src="../assets/steps/cut-en-light.webp" alt="The members with what each may do in which zone and on how many devices they are signed in; below them the devices of Mara Lind, her laptop with the button Remove beside it, and the button Remove Mara Lind beside her name." width="868">
  </picture>
</p>

[Chapter 7 of the wiki](../wiki/07-people-and-machines.md) explains zones, rights and what goes on when a line breaks.
