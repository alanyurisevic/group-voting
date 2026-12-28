# Group Vote

A host starts a session and gets a 4-letter room code (like Jackbox). Anyone opens the site in a
browser, types the code and a name, and votes on the polls the host runs. Results update live.

## Run it

    npm install
    HOST_CODES=pick-a-secret npm start      # http://localhost:3000

## Test it

    npm test

## Settings (environment variables)

| Variable | Default | What it does |
|---|---|---|
| `HOST_CODES` | random, printed at startup | Comma-separated codes; one is needed to start a session |
| `OPEN_HOSTING` | off | Set to `1` to let anyone start a session with no code (rate limits still apply) |
| `PORT` | 3000 | Port to listen on |
| `TRUST_PROXY` | off | Set to `1` behind one proxy (Render, Fly, Railway, nginx) so rate limits see real IPs. Uses Cloudflare's address header on Render, and the last `X-Forwarded-For` entry elsewhere |
| `SESSION_IDLE_HOURS` | 4 | Sessions with no activity are deleted after this |
| `MAX_SESSIONS` / `MAX_SESSIONS_PER_IP` / `MAX_PLAYERS` | 100 / 3 / 200 | Caps |
| `MAX_SOCKETS` / `MAX_SOCKETS_PER_IP` | 1000 / 250 | Open connections, in total and per IP |

## Anti-spam

- Starting a session needs a host code (wrong guesses are limited to 10 per 15 minutes per IP).
- Each IP can start 5 sessions an hour and run 3 at once; the server holds at most 100.
- Joining is limited to 30 attempts a minute per IP; each socket to 20 messages a second.
- A connection that hasn't joined a session within 10 seconds is closed.
- Idle sessions expire; the host can remove people and end the session.

## Known limits of this first version

- State lives in memory: restarting the server ends every session.
- One vote per browser, not per person: someone can join twice from a private window.
- Single server process (fine for hundreds of people; not built to scale out).

## Deploy on Render (free)

1. In Render, choose **New > Blueprint** and pick this repository. It reads `render.yaml`.
2. When asked for `HOST_CODES`, enter the code(s) hosts will use, separated by commas.
3. Open the `onrender.com` link it gives you. Share it with players; hosts use the code.

The free plan sleeps after 15 minutes without traffic, so the first visit can take about a minute,
and a restart or sleep ends any running sessions.
