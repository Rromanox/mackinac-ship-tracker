# Clip Poster — Setup (Phase 1: capture + render)

This runs on the **same machine as OBS**. When a ship passes the bridge it saves an
OBS replay, checks it isn't dark, and renders a vertical Short (name + fact burned in,
narration ducked over the live sound) into the `clips/` folder. **Nothing posts yet** —
Phase 1 is about getting great clips on disk so you can eyeball the quality.

## 1. Install the two tools

- **Node.js 18+** — https://nodejs.org (LTS). Check: `node -v`
- **ffmpeg** — the render engine. Easiest on Windows:
  ```
  winget install Gyan.FFmpeg
  ```
  Then **close and reopen** the terminal and check: `ffmpeg -version` and `ffprobe -version`.

## 2. Turn on two things in OBS

**a) WebSocket server** (lets the script talk to OBS)
- OBS ▸ **Tools ▸ WebSocket Server Settings**
- ✅ Enable WebSocket server → **Show Connect Info** → note the **Port** (4455) and **Password**.

**b) Replay Buffer** (the rolling recording we clip from)
- OBS ▸ **Settings ▸ Output ▸ Replay Buffer** → ✅ Enable
- **Maximum Replay Time: 75 seconds.** The narration starts about 40 seconds before a ship crosses, and the clip is saved a few
  seconds after, so the buffer has to hold all of that. Each clip starts 2 seconds before the narration (`NARRATION_LEAD_S` in `.env`)
  and ends a few seconds after the crossing. If the buffer is ever too short, the window says so and how long to make it.
- Also check **Settings ▸ Output ▸ Recording ▸ Recording Format = mp4** (not mkv) so clips are upload-ready.
- Click **Start Replay Buffer** (the script also starts it automatically, but do it once to confirm it works).

## 3. Configure

```bash
cd clip-poster
npm install
copy .env.example .env
```
Open `.env` and fill in:
- `OBS_PASSWORD` — from step 2a
- `ANTHROPIC_API_KEY` — the same key the server uses (for Haiku-written titles). *Optional* — without it you still get clips, just with a simple templated title.

Everything else has working defaults.

## 4. Test it right now (no boat needed)

With OBS running and the replay buffer started:
```bash
npm run test-clip
```
It saves the **current** buffer and renders one clip immediately. Look in `clips/` — you
should get a vertical `.mp4` plus a `.json` with the title/description. **Send me that clip**
and I'll help tune the framing, caption size, and audio balance.

## 5. Run it for real

```bash
npm start
```
Leave it running. Next time a ship crosses the bridge you'll get a finished Short in `clips/`.
It skips clips that are too dark (night/fog) automatically.

## Tuning knobs (in `.env`)
- `CLIP_SECONDS` — Short length (keep ≤ your replay buffer time)
- `SAVE_DELAY_MS` — how long after the crossing to grab the clip (so the boat sits nicely in frame)
- `QUALITY_MIN_BRIGHTNESS` — raise to reject more marginal (dim) clips
- `AMBIENT_VOLUME` / `NARRATION_VOLUME` — the mix between live sound and the AI voice

## Members videos (full pass, 16:9)

With `MEMBERS=1` in `.env`, every ship also gets a **horizontal video of the whole pass**: from
`MEMBERS_BEFORE_S` (4 min) before it crosses to `MEMBERS_AFTER_S` (2 min) after: a 6-minute video. It comes from
the **Axis OBS** (the camera that follows the ship), as a straight copy of that stream (no re-render), so it has
the full Axis picture and sound. The file lands in `clips/members/` and uploads to YouTube as **private**.
The Shorts keep coming from the main OBS.

**One step by hand:** YouTube doesn't let a program set "Members only". In **YouTube Studio ▸ Content**, open the
new video ▸ **Visibility ▸ Members only** ▸ Save. (Channel memberships must be turned on first.)

Setup:
1. In the **Axis OBS** ("OBS Studio AXIS" shortcut):
   - **Tools ▸ WebSocket Server Settings**: Enable, port **4456**, **Show Connect Info** ▸ copy the password.
   - **Settings ▸ Output ▸ Replay Buffer**: ✅ Enable, **Maximum Replay Time 390 seconds**, Maximum Memory about
     **600 MB** if it shows one (390 s at 7 Mbps needs about 350 MB).
   - **Settings ▸ Output ▸ Recording ▸ Recording Format = mp4**.
   - The main OBS doesn't change (its 75 s buffer is for the Shorts).
2. In `.env`: `MEMBERS=1`, `MEMBERS_OBS_PASSWORD=` (the password from step 1), and optionally `MEMBERS_PLAYLIST`.
   Add `SHORTS=0` if you want only the members videos and no Shorts.
   `MEMBERS_OBS_URL` defaults to the Axis OBS (`ws://127.0.0.1:4456`); `MEMBERS_OBS_URL=main` takes them from the
   main OBS instead.
3. The Axis OBS must be running for members videos (the window says "members OBS connect failed" if it isn't; the
   Shorts keep working).

If YouTube's daily upload limit is reached, the video waits in `clips/members/` and uploads on a later try
(every 30 min). Local copies are deleted `MEMBERS_KEEP_DAYS` (7) days after they upload.

**Titles and descriptions** are written by Claude (`MEMBERS_MODEL`, needs `ANTHROPIC_API_KEY`):
- The first time a ship gets a members video, Claude researches it on the web (builder, owner, cargo, history,
  fun facts) and keeps the verified facts in `clips/members/research.json` for 120 days. About $0.25 the first
  time, about $0.03 for later passes.
- Any other moving ship within `MEMBERS_OTHERS_MI` (1 mi) of the bridge during the 6 minutes is named too.
- Every title and description is kept in `clips/members/history.json`, so none repeats, even for the same ship.
- The code adds the pass details plus links to `MOTEL_URL` (shadowofthebridge.com), `SHIPS_URL`
  (ships.shadowofthebridge.com) and `LIVE_URL`.
- If Claude fails, a plain title and description are used, and the video still uploads.

**The red LIVE badge:** it's part of the Axis OBS picture. `MEMBERS_LIVE_BADGE=replay` draws a red REPLAY badge
over it, and `=remove` blurs it away. Both re-encode the video (`MEMBERS_ENCODER`: Intel QSV first, then NVIDIA NVENC, then the CPU; below-normal priority); if
that fails, the video is kept with the badge as before. To check the look first, run
`node clip-poster.js --badge-test clips\members\<some video>.mp4`, then open `clips\badge-test.png`.

## What's next (Phase 2)
Once the clips look good, I add the **auto-post half**: a scored daily pool that picks the
**best morning + best evening clip** and uploads them to YouTube Shorts. That needs a one-time
Google sign-in — I'll walk you through it then.
