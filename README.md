# Agentic Startup Accelerator — Participant Portal

A self-contained, single-page portal for the DSiloed **orchestration API**. Founders sign up,
pick a **Startup Path** (an agent-driven pipeline), launch a run, approve milestones, and watch
deliverables get produced — seeing only their own and their team's launches.

It's one HTML page served by a tiny Node script. No build step, no framework, no npm
dependencies — just Node.

| File | Purpose |
|---|---|
| `index.html` | The portal (single-page app). |
| `server.js` | Zero-dependency Node static server **+ API/WebSocket proxy** — this is what runs the app. |
| `package.json` | `npm start` → runs `server.js`. |
| `Dockerfile` / `docker-compose.yml` | Run it in a container (for hosting a live demo). |
| `INTEGRATION_GUIDE.md` | Full developer guide for building on the orchestration API. |
| `openapi.json` | Machine-readable API contract (OpenAPI 3.0). |

---

## Run it

```bash
# Requires Node.js 16+ (no `npm install` needed — zero dependencies)
npm start
# → open http://localhost:8080
```

`server.js` serves the page **and** proxies every API, WebSocket, and file-download request
to the backend. Running through this proxy is **required**, not optional: it keeps all traffic
same-origin, which avoids browser CORS restrictions, makes live updates work, and lets the
**inline deliverable viewer** read files from cloud storage (the backend redirects downloads to
a signed storage URL on another host that a browser can't fetch cross-origin — the proxy
follows that redirect server-side and streams the bytes back). A plain static file server
(e.g. `python -m http.server`) is **not** enough for the full experience.

### Pointing it at a backend / tenant

Configure via environment variables (or edit the constants at the top of `server.js`):

```bash
BACKEND=https://www.dsiloed.com \
TENANT=portablemind \
PROVISIONING_KEY=your-provisioning-key \
PORT=8080 \
npm start
```

| Variable | Default | Meaning |
|---|---|---|
| `BACKEND` | `https://dev.dsiloed.com` | The DSiloed API origin to proxy to (e.g. your local `http://localhost:3000`). |
| `TENANT` | `harmoniq` | Your accelerator workspace (tenant enterprise identifier / slug). |
| `PROVISIONING_KEY` | `orch-demo-key` | Provisioning API key used for signup / add-teammate. |
| `PORT` | `8080` | Local port to serve on. |

The server injects the browser config (`/config.js`) from these values at runtime, so there's
nothing else to edit.

### Run with Docker

The image is tiny (Node + the source, no dependencies) and is the easiest way to host a live
demo:

```bash
docker compose up --build        # → http://localhost:8080
```

Configure via a `.env` file (copy `.env.example`) or environment variables — the same
`BACKEND` / `TENANT` / `PROVISIONING_KEY` / `PORT` as above. Without Compose:

```bash
docker build -t accelerator-portal .
docker run --rm -p 8080:8080 \
  -e BACKEND=https://dev.dsiloed.com -e TENANT=harmoniq -e PROVISIONING_KEY=orch-demo-key \
  accelerator-portal
```

The container listens on `8080` and serves the app + proxy, so it drops straight into any
container host (Cloud Run, Fly, Render, a VM behind a reverse proxy, etc.). For WebSocket live
updates to work through a managed platform, make sure its ingress allows WebSocket upgrades
(most do by default).

---

## Using the portal

1. Open the local URL in your browser.
2. **Sign up** to create a founder account (optionally name your startup/org — that creates
   your team).
3. Pick a **Startup Path** and launch it.
4. Approve milestones, watch progress live, and **open deliverables** inline — markdown and
   text render in a reader dialog with a Download button; other files download directly.
5. **＋ Add teammate** (top right) creates a login for a colleague on your team so they can
   collaborate on your launches. (No email is sent — share the credentials yourself.)

### Developer activity log

Append `?debug=1` to the URL (or run `localStorage.setItem('orch_debug','1')` in the browser
console) to reveal the **Activity** panel — a live event feed useful for debugging. It is
hidden for end users; events always go to the browser console regardless.

---

## Security note

The provisioning key in the proxy env is a **demo convenience** so the portal
can self-serve signups from the browser. In a production customer portal the provisioning key
must live in **your** backend and never be shipped to the browser; the page would call your
backend's signup endpoint instead. A signed-in founder only ever uses their own per-user login
token, scoped to their own launches. Use a rotatable demo key here, and never commit a
production key to this repo.

---

## Building on the API

See **[INTEGRATION_GUIDE.md](./INTEGRATION_GUIDE.md)** for a complete, copy-pasteable guide to
the orchestration API (auth, launching runs, approval gates, file inputs, live progress,
per-customer scoping, and onboarding). The contract is also in
[`openapi.json`](./openapi.json). `index.html` is a working reference implementation of
everything in the guide.
