# Battle Map — The Artist Alliance

A live, shared battle map for D&D and other tabletop games. Start a table, send the link, and everyone sees token moves, dice rolls and turn order as they happen. No accounts needed.

**Features:** a whiteboard-style table where you can place several maps side by side (move, resize, stack, lock), six ready-made maps (tavern, forest, dungeon, cave, crossroads, village — most can be reshuffled), upload your own maps, character tokens made from your own images (transparent PNGs stand on the map as-is) or simple round tokens, HP / AC / conditions / notes per token, optional accounts (username + password, recovery code) with a personal library of characters, tokens and spells that follows you across tables and devices; spells you create and cast on tokens, counting down with the rounds; a DM table backup (download/restore); drawing on the map (pen, line, box, circle; ink, bushes, trees, water, grass, dirt, sand, stone and wooden walls), animated environment painting (fire, ice, snow, smoke, poison gas, lightning; brush, circle in feet, eraser), spells cast from your character (bolts, lines, cones, explosions, bursts that everyone sees animate), players sign in and pick a character to join, riding and carrying (drop a character on a horse or boat and they move together), a shared measuring ruler, token effects (glow, auras, orbiting orbs, light) that move with the token, fog of war (grid-square or soft round brush with adjustable size, or a box;  hidden monsters stay invisible to players, DM can see through), automatic or draw-a-box grid alignment for uploaded maps, shared dice roller with advantage/disadvantage, initiative tracker with rounds, first-person play (walk with a thumbstick or WASD, look to aim spells, look speed in Settings › Display), pings (long-press or double-click), a per-device "Graphics" setting (auto, full, light, fastest; auto guesses from the graphics chip and eases off if the device can't keep up) and a "Trees, grass & water" setting (moving, still, simple) for older computers, invite links; character sheets (abilities, saves, skills, attacks, spells and slots, resources, gear and treasure, companions that act right after you) — tap anything to roll it, the DM asks for saves and applies damage, print a clean sheet any time, kept with the character in your library.

## How it runs

- `public/index.html` — the whole front end (one file).
- `src/worker.js` — a Cloudflare Worker that serves the page and routes each table to its own **Durable Object**, which stores the table (tokens, map, rolls, uploaded images) and relays live moves over WebSockets.
- `src/room.js` — the table's game logic, shared with the local test server.
- `src/accounts.js` — accounts and personal libraries (an `Accounts` Durable Object), also shared with the test server.
- `test/server.mjs` — a local stand-in for Cloudflare (`node test/server.mjs`, then open http://localhost:8787).

All of this fits within Cloudflare's free Workers plan.

## Deploying (one-time setup in the Cloudflare dashboard)

1. Go to **Workers & Pages → Create application → Import a repository**.
2. Connect GitHub if asked, then pick **atrueelderemo/theartistalliance**.
3. Keep the project name **theartistalliance** (it must match `name` in `wrangler.jsonc`) and the default deploy command `npx wrangler deploy`. Select **Save and Deploy**.
4. When it finishes, open the Worker → **Settings → Domains & Routes → Add → Custom domain**, and enter `theartistalliance.co` (or a subdomain such as `map.theartistalliance.co`). Cloudflare sets up the DNS record for you. If the domain already has a DNS record for that exact name, delete it first.

After that, every push to `main` redeploys automatically.

## Playing

Open the site, enter your name, and tap **Start a new table**. Use **Invite** to copy the table link and send it to your party.

**DM and players.** Whoever starts a table is its DM. The DM controls the maps, fog and turn order and can move every token; players control only their own tokens (a token a player adds is theirs, and the DM can assign any token to a player). The DM can hand the DM role to another player once (Invite → Players & DM); that hand-off is permanent and can't be changed again. These rules are enforced by the server. Each browser gets its own player key (kept in that browser), so opening the table on a new device or browser joins as a new player — so the DM gets a secret **DM code** (Invite panel) to unlock DM on other devices or after losing it. Tables created before roles existed start with no DM and show a **Claim DM** button.

## Casting spells

The Cast tab shows only the spells on a character's sheet, by level, with slots left. `public/spells.json` is the rulebook (SRD 5.2.1, CC-BY-4.0, via open5e), built by `tools/build-spells.py`; a character's own changes live on its sheet as `o` on each spell. Casting sends `spell` to the table; `src/room.js` holds it as `spell:<id>` until every `spellroll` is in, applies the damage once, and broadcasts `spellgo`, which every screen plays (with a camera that follows leveled spells and critical hits). The DM can undo with `spellundo`. Card pictures in `public/spells` are the map's own effects.

## Third-party code

- Spell rules: System Reference Document 5.2.1 by Wizards of the Coast LLC, [CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/legalcode).
- [three.js](https://threejs.org) r170 (MIT license, see `public/vendor/three.LICENSE`) powers the 3D view.
