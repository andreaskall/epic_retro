# IRON KEYS · The Code Typing Tournament

A multiplayer code speed-typing game styled like a late-90s 3D arcade fighter.
Your team fights through rounds of real code (C, Python, TypeScript, SQL, Bash, YAML, Go, Rust…).
Points grow exponentially, so the final rounds decide everything.

## Quick start

```bash
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
python server.py
```

The server prints three URLs:

| Who | URL | What |
|---|---|---|
| Fighters | `http://<your-ip>:5000/` | Pick a fighter, train while waiting, fight |
| Big screen | `http://<your-ip>:5000/arena` | For the projector: QR code to join, live race, banners, results, podium. Click once to enable sound. |
| Game master | `http://<your-ip>:5000/master?key=<key>` | Settings, start, next round (with confirm), end round, kick, cheat alerts |

The master key is random on every start unless you set `MASTER_KEY`. The master page remembers it, so you only need `?key=` once.

## Scoring

```
round points = R × A × P × T × S
```

| Factor | Meaning |
|---|---|
| **R** round value | `100 × growth^(round-1)`; the **final round counts double**. With growth ×2 the final is worth about 2× all earlier rounds combined. |
| **A** accuracy | `(accuracy/100)^4`, and **0 below 50 %** |
| **P** placement | `0.7^(rank-1)` with a floor of 10 %; rank is by net WPM (WPM × A) |
| **T** time | Drains from 100 % to 50 % over the time limit (the "WORTH NOW" counter) |
| **S** streak | Consecutive round wins: ×1.25, ×1.5, then ×2 |

**Double or nothing:** before the final round every fighter can bet 0/25/50/100 % of their points.
You win the bet with at least 90 % accuracy and a top-half finish.

Indentation, trailing spaces and blank lines are never scored. **Enter** auto-indents and **Tab** inserts spaces.

## Game modes (master settings)

- **Rounds / growth / time limit:** 3–15 rounds, ×1.5 / ×2 / ×3 growth, and an auto timer that scales with snippet length.
- **Sudden death:** when the first fighter finishes, everyone else has N seconds left.
- **Special moves:** the round winner earns one of:
  - 💨 Smoke bomb
  - 🪞 Mirror stance
  - 🧊 Ice blast
  - 🛡️ Guard (passive)
  
  Attacks always hit the current race leader.
- **Survival mode:** last place each round is knocked out and becomes a ghost who can 👻 haunt one fighter per round.
- **Tag team:** 2–4 auto-balanced teams with a team scoreboard.
- **Special rounds:**
  - 🙈 Blind: the code vanishes a few seconds after FIGHT.
  - 🐛 Bug hunt: type the fixed version.
  - Regex hell.
- **Snippet packs:** *Classic C & Python*, *Polyglot*, or your own private packs (see below). Snippets are drawn with difficulty increasing by length.

## Everything that makes it stressful

- ROUND N → 3-2-1 → FIGHT!, and a boss intro with a VS screen before the final round.
- Draining points, a burning fuse, a heartbeat vignette and speeding-up music.
- Lava rising as panic builds, and a glitch effect in the last 10 seconds.
- Live race with a ghost cursor for the leader, "overtook you!" alerts and a last-place warning.
- A siren and SUDDEN DEATH banner when someone finishes first.
- Combo counter (`37 HITS · GREAT!`) that shatters on a mistake, screen shake on errors, a speedometer and floating damage numbers.
- K.O. / PERFECT / TIME UP, a drum-roll results reveal, an animated leaderboard, then a podium with confetti, titles and a Hall of Champions.

All sound is synthesized with Web Audio: mechanical key clicks, an arcade announcer via speech synthesis, and techno that speeds up with the panic.
Every screen has toggles for sound, music, key clicks, announcer and **chill mode**. Chill mode turns off shaking, flashing and glitching, and is on by default when the OS asks for reduced motion.

## Custom snippet packs

Drop a JSON file into `snippets/`:

```json
{
  "id": "our-team",
  "name": "Our Team",
  "description": "Code from our own repos",
  "snippets": [
    {"language": "typescript", "code": "export const answer = 42;", "author": "Ada Lovelace"}
  ]
}
```

Rules:
- Use ASCII only and 4-space indentation.
- No blank lines; they are stripped automatically.
- Aim for 50–400 characters per snippet.

`author` is optional. When it is set, the round shows a "✍️ AUTHOR" credit on the player screen and the big screen.

### Private packs (company code)

This repository is public, so never commit code from internal repos. Put such packs in `snippets/private/` instead. That folder is git-ignored and loaded automatically.

When you deploy from GitHub (e.g. Railway), the private folder is not included. Put the pack in the `PRIVATE_SNIPPETS_B64` variable instead. Generate the value with:

```bash
python tools/encode_pack.py snippets/private/mower-g5.json
```

The value is a single gzip+base64 line, so the variable editor cannot mangle it. Raw JSON in `PRIVATE_SNIPPETS_JSON` also works, but editors can break its `\n` and `#` characters. The server log prints `Snippet packs: …` at startup, so you can check that the pack was loaded.

`PRIVATE_SNIPPETS_DIR` can also point at a mounted folder with pack files.

Special rounds live in `snippets/specials.json`. In bug-fix entries, `code` (buggy) and `answer` (fixed) must have identical line lengths.

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `5000` | HTTP port |
| `MASTER_KEY` | random | Key for `/master` (set it in your host's variables, e.g. Railway) |
| `PUBLIC_URL` | auto (LAN IP) | URL shown in the QR code, e.g. when behind a proxy |
| `PRIVATE_SNIPPETS_B64` | – | A private snippet pack, gzip+base64 (from `tools/encode_pack.py`) |
| `PRIVATE_SNIPPETS_JSON` | – | A private snippet pack as raw JSON (one pack or a list of packs) |
| `PRIVATE_SNIPPETS_DIR` | – | Extra folder with private pack files |
| `DATA_DIR` | `./data` | Saved game state and Hall of Champions. The game survives a server restart, and fighters reconnect automatically. |
| `SECRET_KEY` | random | Flask secret |
| `SOCKETIO_DEBUG` | off | Verbose Socket.IO logging |

## Event-day checklist

1. Start the server on a machine everyone can reach, and open `/arena` on the projector (click once for sound).
2. Run a load test with bots:
   - `pip install -r requirements-dev.txt`
   - `python tools/bots.py --bots 20`
   - To have a bot master run a whole tournament: `python tools/bots.py --bots 8 --drive <MASTER_KEY> --rounds 5`
3. Let people join with the QR code and warm up in training mode.
4. In `/master`, pick settings, press **START**, and use **NEXT ROUND** (with a confirm) when everyone has seen the scoreboard.

## Development

```bash
pip install -r requirements-dev.txt
python -m pytest
```

The game rules live in `game_engine.py` and `scoring.py`; `server.py` only wires sockets to the engine.
The frontend is plain ES modules in `static/js/` with no build step.
Socket.IO and the Anton font (SIL OFL) are vendored in `static/` so the game works without internet access.
