# Agentic Startup Accelerator — Participant Portal

A self-contained, brandable **participant portal** for the DSiloed **orchestration API**.
Founders sign up, pick a **Startup Path** (an agent-driven pipeline), launch a run, approve
milestones, and read the deliverables the agents produce — each founder seeing only their own
and their team's launches.

It's **one HTML page** plus a **tiny zero-dependency Node proxy**. No build step, no framework,
no npm packages. Clone it, point it at a backend, and run — or fork it and make it your own.

```bash
npm start          # → http://localhost:8080   (needs Node 16+)
```

---

## What's in the box

| File | Purpose |
|---|---|
| `index.html` | The entire portal — markup, styles, and app logic in one vanilla-JS file. |
| `server.js` | Zero-dependency Node static server **+ reverse proxy**. This is what runs the app and holds the provisioning key. |
| `package.json` | `npm start` → runs `server.js`. No dependencies to install. |
| `Dockerfile` / `docker-compose.yml` | Containerized run, for hosting a live demo. |
| `.env.example` | Every configuration variable, documented. Copy to `.env`. |
| `INTEGRATION_GUIDE.md` | Full developer guide to the orchestration API (auth, runs, gates, scoping, onboarding). |
| `openapi.json` | Machine-readable API contract (OpenAPI 3.0). |

---

## Quick start

```bash
# Node 16+. No `npm install` — there are no dependencies.
npm start
# → open http://localhost:8080
```

Point it at a backend, tenant, and (optionally) gate signups with an invite code — all via
environment variables (or edit the defaults at the top of `server.js`):

```bash
BACKEND=https://www.dsiloed.com \
TENANT=portablemind \
PROVISIONING_KEY=your-provisioning-key \
INVITE_TOKEN=spring-2026 \
PORT=8080 \
npm start
```

### With Docker

```bash
docker compose up --build          # → http://localhost:8080
```

Configure via a `.env` file (copy `.env.example`) or the same environment variables. Without
Compose:

```bash
docker build -t accelerator-portal .
docker run --rm -p 8080:8080 \
  -e BACKEND=https://dev.dsiloed.com -e TENANT=harmoniq -e PROVISIONING_KEY=orch-demo-key \
  accelerator-portal
```

The container is small (Node + source, no deps) and drops into any container host — Cloud Run,
Fly, Render, or a VM behind a reverse proxy. Just make sure the host's ingress allows
**WebSocket upgrades** (for live run updates); most do by default.

---

## Configuration

All configuration is environment variables on the proxy. Nothing is hard-coded in the page —
`server.js` injects the browser config (`/config.js`) at runtime.

| Variable | Default | Meaning |
|---|---|---|
| `BACKEND` | `https://dev.dsiloed.com` | DSiloed API origin to proxy to (e.g. your local `http://localhost:3000`). No trailing slash. |
| `TENANT` | `harmoniq` | Your accelerator workspace — the tenant enterprise identifier / slug. |
| `PROVISIONING_KEY` | `orch-demo-key` | API key (provisioner role) used to create accounts during signup / add-teammate. **Stays on the server.** |
| `INVITE_TOKEN` | _(empty)_ | If set, visitors must enter this code to sign up. Empty = open signups. **Stays on the server.** |
| `PORT` | `8080` | Port to serve on. |

> **Why a proxy and not a plain static server?** The proxy is required, not optional. It keeps
> all browser traffic same-origin (so there are no CORS problems and live-update WebSockets
> work), it holds the provisioning key and invite code **server-side**, and it follows the
> backend's cross-origin storage redirects so the inline deliverable viewer can read files. A
> bare `python -m http.server` can't do any of that.

---

## How it works

```
  Browser  ──►  server.js (the proxy, same origin)  ──►  DSiloed API (BACKEND)
   page              │
                     ├─ GET  /config.js        → injects { apiOrigin:'', tenant, inviteRequired }
                     ├─ ANY  /api/* /cable /rails → forwarded as-is (the signed-in user's own
                     │                              token rides along; live updates over /cable)
                     └─ ANY  /__provision/*     → forwarded with the PROVISIONING_KEY attached
                                                  server-side; only the signup chain is allowed,
                                                  and (if set) the INVITE_TOKEN is checked first
```

Three things the proxy does that matter when you modify it:

1. **Per-user calls** (everything the signed-in founder does) go through `/api/*` carrying that
   founder's own JWT. The proxy just forwards them. Each founder is scoped by the backend to
   their own runs (see the [integration guide](./INTEGRATION_GUIDE.md) §10).
2. **Account creation** (signup, add-teammate) goes through `/__provision/*`. The browser sends
   **no credential**; the proxy attaches the `PROVISIONING_KEY` and enforces an allowlist of
   exactly the operations the signup chain needs — so the open endpoint can't be abused as a
   general provisioning gateway. If `INVITE_TOKEN` is set, account creation requires it.
3. **Downloads** redirect to signed cloud-storage URLs on another host; the proxy follows that
   redirect server-side and streams the bytes back, so the inline viewer works.

The page (`index.html`) reads `window.ORCH_CONFIG` (served by the proxy) for `apiOrigin`,
`tenant`, and whether an invite code is required — and never sees the key or the invite code.

---

## Make it your own

This is meant to be forked. The common changes:

- **Point it at your workspace.** Set `BACKEND`, `TENANT`, and `PROVISIONING_KEY` (a key with
  the `provisioner` role on your tenant — see [integration guide](./INTEGRATION_GUIDE.md) §11).
- **Choose what founders can launch.** The catalog shows your tenant's **published** templates.
  Publish a Startup Path and it appears; until then the list is empty by design
  (guide §3 / §10).
- **Rebrand.** All markup and styles live at the top of `index.html` — the CSS variables in
  `:root` (colors, radius, the brand gradient), the product name in the landing/header, and the
  hero copy. No build step; edit and reload.
- **Gate access.** Set `INVITE_TOKEN` to require an invitation code at signup. Share the code
  with the people you want in.
- **Change the participant experience / scoping.** Roles and per-customer scoping are
  backend-side. The guide's §10–§11 explain the `applicant` role and how onboarding assigns it.
- **Build a different UI entirely.** `index.html` is a reference implementation; the API
  contract is the same. Use the [integration guide](./INTEGRATION_GUIDE.md) + `openapi.json`.

---

## Using the portal

1. Open the local URL.
2. **Sign up** to create a founder account (optionally name your startup/org — that creates your
   team). If an invitation code is required, enter it here.
3. Pick a **Startup Path** and launch it.
4. Approve milestones, watch progress live, and **open deliverables** inline — markdown and text
   render in a reader dialog with a Download button; other files download directly.
5. **＋ Add teammate** (top right) creates a login for a colleague on your team so they can
   collaborate on your launches. (No email is sent — share the credentials yourself.)

**Developer activity log.** Append `?debug=1` to the URL (or run
`localStorage.setItem('orch_debug','1')` in the console) to reveal the **Activity** panel — a
live event feed for debugging. It's hidden from end users; events always go to the console.

---

## Security model

- **The provisioning key never reaches the browser.** It lives in the proxy's environment and is
  attached server-side to `/__provision` calls. Browser code holds only the signed-in user's own
  token.
- **The `/__provision` endpoint is allowlisted** to the exact signup/add-teammate operations, so
  it can't be used to perform arbitrary provisioning.
- **`INVITE_TOKEN` gates account creation** and is validated server-side; the page only learns
  *whether* a code is required, never its value.
- **It's still a demo-grade self-serve portal.** Anyone who can reach a public deployment can
  attempt signups (subject to the invite code) and launch real, cost-incurring agent runs. For a
  public demo, point it at a controlled tenant, use a rotatable key + an invite code, set the
  template's `cost_limit`, and consider rate-limiting at your ingress.
- **Never commit a production key** to this repo. Use a dedicated, rotatable key; rotate it if it
  is ever exposed.

---

## Building on the API

See **[INTEGRATION_GUIDE.md](./INTEGRATION_GUIDE.md)** for the complete, copy-pasteable guide to
the orchestration API — auth, launching runs, approval gates and file inputs, live progress,
per-customer scoping, and onboarding. The contract is also in [`openapi.json`](./openapi.json),
and `index.html` is a working reference implementation of all of it.
