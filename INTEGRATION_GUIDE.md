# Building a Bespoke UI on the Orchestration API

A complete, copy-pasteable guide for a coding agent (or developer) building a custom
front-end on top of the model_api **Orchestration API**. The reference app in this
directory (`index.html`) is a working, dependency-free implementation of everything
below — read it alongside this guide; every endpoint here is exercised there.

- **Reference app:** [`index.html`](./index.html) in this repo (~1 file, vanilla JS) — run it
  with `npm start` (see [`README.md`](./README.md))
- **Machine-readable contract:** [`openapi.json`](./openapi.json) (OpenAPI 3.0)

---

## 1. The model

An **orchestration** is a multi-stage pipeline (analysis → work → review → …). A
customer:

1. picks a **published template** (the curated subset a tenant exposes),
2. fills the template's **required inputs** (rendered from a schema),
3. **launches** a run (an *execution*),
4. watches **stages** advance live,
5. acts on **approval gates** — approve/reject, and (when a stage declares it) submit
   **structured inputs / file uploads** that feed downstream stages,
6. downloads **artifacts** the run produced.

Everything is **tenant-scoped** and authenticated per request.

---

## 2. Authentication

Every request needs a **tenant** + a **credential**. Two credential types:

| Credential | Header | Use |
|---|---|---|
| **API key** | `API-KEY: <key>` (or `X-API-KEY`) | Service/integration auth, or a single-tenant customer UI. Tenant-locked. |
| **JWT (user)** | `Authorization: Bearer <jwt>` | Per-user auth — required when different end-users must see **only their own** runs (see §10). |

**Tenant** is always sent as the tenant **slug** (its `enterprise_identifier`, e.g.
`harmoniq`), NOT the numeric id:

```
Tenant-Id: <tenant-slug>
```

Minimal authenticated `fetch`:

```js
const res = await fetch('/api/v1/orchestration_templates', {
  headers: { 'Content-Type': 'application/json', 'API-KEY': KEY, 'Tenant-Id': TENANT_SLUG }
});
```

**WebSockets can't set headers** — pass the credential as a query param: an API key as
`apikey`, or a JWT as `token` (this is what `OrchestrationProgressChannel` reads). The
tenant rides as `tenant_id`.

> ⚠️ **Query-param auth differs between the WebSocket and the HTTP API.** The HTTP layer
> reads a JWT from `?jwt=` (or the `Authorization` header) and an API key from `?apikey=`
> — it does **not** read `?token=`. Only the ActionCable connection reads `?token=`. So a
> plain `<a href="…/download?token=<jwt>">` link **401/403s** (the JWT is never seen). For
> JWT-authenticated downloads, either use `?jwt=<jwt>` in the link, or — better — fetch the
> download endpoint with the `Authorization: Bearer` header and render/save the result
> client-side (no credential in any URL). The reference app does the latter (§9).

A customer UI served from the same origin as the API (e.g. `public/apps/...`) needs **no
CORS** config. Cross-origin callers must be on the CORS allowlist — `http://localhost:*`
and `http://127.0.0.1:*` are allowed out of the box (handy for a standalone build, §13),
and additional origins can be added at runtime via the `CORS_ALLOWED_ORIGINS` env var.

---

## 3. Endpoint reference

Base path: `/api/v1`. Full schemas in [`openapi.json`](./openapi.json).

### List runnable orchestrations
```
GET /orchestration_templates
→ { success, total_count, orchestration_templates: [ { id, name, description, domain, published, private, ... } ] }
```
A **participant** (a JWT user with a scoped role, §10/§11) sees only **published + public**
templates (the curated catalog). **Staff** (admin / unscoped cap) see every installed template.

### Template detail + input form schema
```
GET /orchestration_templates/:id/details
→ { success, orchestration_template_detail: {
     id, name, domain, stage_details, requirements,
     input_schema: [ { key, label, type, required, default, options } ],   // per-run fields
     request_field: { hidden, required, label }                            // free-text intent
   } }
```
Render a launch form from `input_schema` + `request_field` (see §5).

### Start a run
```
POST /orchestration_executions
body: {
  orchestration_template_id: <id>,
  name?: "...",
  cost_limit?: <dollars>,
  owning_team_id?: <team party id>,        // ownership / scoping (see §10)
  context: {
    request?: "free-text intent",
    inputs: { <key>: <value>, ... }        // keyed by the template input_schema
  }
}
→ 201 { success, orchestration_execution: { id, name, status, stages, ... } }
→ 422 { success:false, error:"missing_required_inputs", missing_fields:[ {key,label} ] }
```

### Full run detail (stages + artifacts + inputs)
```
GET /orchestration_executions/:id
→ { success, orchestration_execution: {
     id, name, status, current_stage_name, awaiting_approval, cost_spent, cost_limit,
     stages: [ { stage_name, label, status, approval_status, requires_approval,
                 input_schema, collected_inputs, ... } ],
     artifacts: [ { id, key, artifact_type, llm_file_id, produced_by_stage } ],
     inputs, traceability
   } }
```

### Lightweight progress (poll-friendly)
```
GET /orchestration_executions/:id/status
→ { success, orchestration_execution: {
     id, status, current_stage_name, awaiting_approval, cost_spent, cost_limit, updated_at,
     stages: [ { stage_name, label, requires_approval, status, approval_status,
                 input_schema, collected_inputs } ]
   } }
```
Cheap; poll this (or use the WebSocket in §6) instead of the heavy `#show`.

### List runs (for a "my runs" view)
```
GET /orchestration_executions
→ { success, total_count, orchestration_executions: [ { id, name, status, awaiting_approval, ... } ] }
```

### Approve / reject a gate
```
POST /orchestration_executions/:id/approve_stage
body: { notes?: "...", inputs?: { <gate field key>: <value> } }   // inputs only if the stage declares input_schema
→ 200 { success, orchestration_execution }
→ 422 { success:false, error:"missing_required_inputs", missing_fields:[...] }   // missing required gate input
→ 403 { success:false, message:"Only the designated approver may approve this gate." }

POST /orchestration_executions/:id/reject_stage
body: { reason: "..." }
→ 200 { success, orchestration_execution }
```

### Download an artifact
```
GET /orchestration_executions/:id/artifacts/:artifact_id/download
    auth: Authorization: Bearer <jwt>  (or ?apikey=&tenant_id= , or ?jwt= for a link)
→ 302 redirect to the file's storage URL (or external_url)
```
Authorized as `:view` through the execution boundary. **Do not** use `?token=` here — that
is the WebSocket param; the HTTP layer won't read it (see §2). Prefer an authenticated
`fetch` (§9).

### Hub conversation (optional — watch/chat with the run's coordinator)
```
GET  /orchestration_executions/:id/hub_messages
POST /orchestration_executions/:id/hub_messages   body: { message }
```

### Admin: publish / visibility (controls the customer catalog)
```
PATCH  /orchestration_templates/:id/publish      → publish to the customer API
DELETE /orchestration_templates/:id/publish      → unpublish
PATCH  /orchestration_templates/:id/visibility   body: { private: true|false }
```

---

## 4. The reference app as a template

`index.html` is intentionally one self-contained file (no build step) so it's easy to
read and port. Structure:

- **`api(path, opts)`** — the fetch wrapper that injects `API-KEY` + `Tenant-Id` and
  unwraps `{ success, ... }` / throws on non-2xx with the server message.
- **`renderTemplates()`** — the catalog list.
- **`selectTemplate()` / `renderForm()` / `field()`** — fetch details, render the dynamic
  launch form from `input_schema` + `request_field`.
- **`uploadFile(file)`** — multipart upload to `/llm_files`, returns the new file id.
- **launch handler** — validates required, uploads file inputs, POSTs the run.
- **`openRun()` / `renderRun()` / `renderStepper()`** — the run view + stage stepper.
- **`subscribeCable()`** — live progress over WebSocket (raw ActionCable protocol).
- **`gateBox()` / `decideGate()`** — the approval gate, incl. gate-input form + uploads.
- **`collectedInputsHtml()`** — per-gate traceability display.
- **`loadRuns()` / `openRunById()`** — the "recent runs" list + resume-after-reload.
- **`loadArtifacts()` / `openArtifact()` / `mdToHtml()`** — artifact list + the inline
  deliverable viewer (authenticated fetch → render markdown/text in a dialog, or download).
- **`provisionParticipant()` / `ensureTeam()` / add-teammate dialog** — a signed-in founder
  provisioning a colleague onto their team (the §11 chain, reused for an existing team).
- **`window.ORCH_CONFIG`** — runtime config (`apiOrigin`, `tenant`, `key`) read at startup;
  the bundled `server.js` proxy supplies it (`/config.js`) from its env vars so `index.html`
  runs unchanged against any backend (§13).
- **`DEBUG` / Activity panel** — a developer-only event feed, hidden from end users (§13).

Port these to your framework of choice — the API contract is identical.

---

## 5. Rendering the launch form from `input_schema`

`input_schema` is an array of field descriptors. Map each `type` to a control:

| `type` | Control | Notes |
|---|---|---|
| `text`, `money`, `percent`, `url` | text input | |
| `textarea` | multiline | |
| `number` | numeric input | sent as a string; the backend stores as-is |
| `select` | dropdown | uses `options: []` |
| `llm_file` / `file` | file picker | **upload first**, send the returned **file id** as the value |
| `boolean` | checkbox | |

Plus `request_field` → a free-text "what do you want done?" box (unless `hidden`),
sent as `context.request`.

On submit: validate `required`, upload any file fields (§7), then POST with the values
under `context.inputs`. A missing required field comes back as a structured `422` with
`missing_fields` — surface it inline.

---

## 6. Live progress (ActionCable, with poll fallback)

Real-time stage updates are pushed over a WebSocket. The reference app speaks the raw
ActionCable wire protocol (no client lib needed):

```js
const ws = new WebSocket(`wss://${host}/cable?apikey=${KEY}&tenant_id=${SLUG}`);
const id = JSON.stringify({ channel: 'OrchestrationProgressChannel', execution_id: EXEC_ID });
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.type === 'welcome')              ws.send(JSON.stringify({ command: 'subscribe', identifier: id }));
  else if (m.type === 'confirm_subscription') { /* live */ }
  else if (m.type === 'ping')            { /* ignore */ }
  else if (m.message) {
    // progress event: { type, execution_id, status, current_stage_name, awaiting_approval, stage_name, cost_spent }
    refreshStatus();   // re-read GET /:id/status for full per-stage detail
  }
};
```

The push carries a **summary**; re-read `/status` on each event for the full stage list.
**Fallback:** if the socket can't connect (e.g. an API-key caller behind a proxy that
strips WS), poll `GET /:id/status` every few seconds instead. The reference app does
push-primary with a poll fallback.

> ActionCable connections accept the same API-key or JWT credential (as query params).

---

## 7. File uploads (launch inputs and gate inputs)

A `file`/`llm_file` field value is an **uploaded LlmFile id**. Upload first, then send the id:

```js
async function uploadFile(file) {
  const fd = new FormData();
  fd.append('llm_file[file]', file);
  fd.append('llm_file[title]', file.name);
  // NB: omit directory_path — uploading to root avoids a shared-directory resolution
  // path that assumes a logged-in user (an API key has no party).
  const res = await fetch('/api/v1/llm_files', {
    method: 'POST', headers: { 'API-KEY': KEY, 'Tenant-Id': SLUG }, body: fd
  });
  const body = await res.json();
  return body.llm_file.id;   // → send as the field value in context.inputs / approve inputs
}
```

Uploaded gate files are auto-registered as run **artifacts** under the field's
`artifact_key`, so downstream stages that list that key as a required input receive them.

---

## 8. Approval gates + gate inputs

When a stage is awaiting approval, `stage.approval_status === 'pending'`. The stage may
declare `input_schema` — render those fields in the approve dialog (same renderer as the
launch form, §5), upload file fields, and submit:

```js
await api(`/orchestration_executions/${id}/approve_stage`, {
  method: 'POST',
  body: JSON.stringify({ notes, inputs })   // inputs keyed by the stage's input_schema
});
```

This is how a pipeline collects a completed questionnaire / form / deck mid-run: a stage
emits a blank template as an artifact, the next gate's `input_schema` has a `file` field,
the human uploads the completed version, and it re-enters the run context for downstream
agents. Reject with `{ reason }` to send it back for revision.

**Traceability:** what was entered at each gate is returned on the stage as
`collected_inputs: [ { key, label, type, value, file } ]` (file fields resolved to
`{ id, title }`) — render it under the stage so reviewers see who entered what.

---

## 9. Artifacts

Produced files/projects/links a run created. From `GET /:id`, each artifact has
`{ id, key, artifact_type, llm_file_id, produced_by_stage }`.

**For an API-key UI**, a plain `<a href>` works (the HTTP layer reads `?apikey=`):

```
/api/v1/orchestration_executions/<id>/artifacts/<artifact_id>/download?apikey=<key>&tenant_id=<slug>
```

**For a JWT (per-user) UI**, do **not** put the JWT in the link as `?token=` — the HTTP
layer ignores it (§2) and the download 401/403s. Instead fetch with the `Authorization`
header and render or save the result client-side — no credential in any URL:

```js
async function openArtifact(execId, artId) {
  const res = await fetch(
    `/api/v1/orchestration_executions/${execId}/artifacts/${artId}/download`,
    { headers: { 'Authorization': `Bearer ${jwt}`, 'Tenant-Id': SLUG } }
  );                                  // 302 → file URL, fetch follows it automatically
  const blob = await res.blob();
  const ct = res.headers.get('content-type') || '';
  if (/text|json|markdown/.test(ct)) showInline(await blob.text());   // render in a dialog
  else saveBlob(blob);                                                // URL.createObjectURL → <a download>
}
```

The reference app's **`openArtifact()` / `mdToHtml()`** do exactly this: a markdown/text
deliverable is parsed and rendered **inline in a dialog** (with a Download button); a binary
one offers a direct download; an `external_url` artifact resolves (via the redirect) to its
live link. This both fixes the `?token=` 403 and gives participants a read-in-place
experience. The dialog saves files via `URL.createObjectURL`, so the credential never
appears in a URL or a new tab.

---

## 10. Per-customer scoping (each end-customer sees only their own runs)

This is **domain-neutral** — an "end-customer" is whatever your orchestrations are for:
an RFP vendor, an insurance applicant, a clinic, an accelerator startup, etc. To let
each one see only their own runs, **do not create a tenant per customer.** Use one
tenant + Teams + per-user login:

1. End-users are **onboarded** (chained generic User/role/Team APIs under a provisioning
   key, §11) — creating Users in your tenant, optionally grouped into a **Team** (their
   organization), so colleagues share visibility.
2. **Authenticate end-users with JWT** (not a shared API key) so the backend knows who is
   calling — a shared API key is a tenant-level service credential and can't distinguish
   customers (it has no party to scope to).
3. On launch the run's **`owner_party_id`** is set automatically — to the submitter's
   first Team if they have one (so co-members share it), else the submitter's own party.
   You can also pass `owner_party_id` explicitly.
4. Scoping is done with **scoped capabilities**, not controller code. The role you give a
   participant (§11) holds *scoped* capabilities:
   - `view OrchestrationExecutions` scoped to `owner_party_id IN current_party_and_team_ids`
     → they see only runs owned by their party or one of their teams.
   - `view OrchestrationTemplates` scoped to `published = true, private = false`
     → they see only the published catalog.

   `Service::Security.apply_scope` applies these to **both** the index and member reads
   (a foreign run id 404s). **Staff** — admins, or anyone holding an *unscoped* `view`
   capability — see everything.

This reuses Teams + run ownership, keeps one clean tenant, and avoids a per-customer
tenant explosion. (Gate actions a customer must perform are wired by designating that
customer's party as the gate's approver — Pillar P2.)

> ⚠️ **The linchpin: remove the `basic` role.** Every new user is auto-assigned the
> `basic` role, which grants the **full, *unscoped*** orchestration capability set. The
> capability resolver *prefers an unscoped capability over a scoped one*, so as long as
> `basic` is attached, the participant's scoped caps are ignored and **they see
> everything**. Onboarding (§11) therefore **deletes the `basic` assignment** so the
> scoped role is the only one in effect. Scoping is enforced from the JWT identity's
> capabilities, never the client.

## 11. Onboarding participants — chain the generic APIs (no bespoke endpoint)

There is **no special "signup" endpoint** — onboarding a participant is just the generic
platform APIs, chained by a **provisioning credential** (an API key granted the specific
capabilities, held by your portal's backend). This keeps the platform domain-neutral and
lets you decide exactly which role each participant gets.

Provision a **provisioning API key** with the `provisioner` role (or grant the
capabilities directly):

```
create / destroy            Users
create / destroy / add_member   Teams
view                        SecurityRoles
create / view / destroy     SecurityRoleAssignments    ← view+destroy needed to remove `basic`
```

Then chain (with rollback):

1. **Create the user** — `POST /users` with
   `{ user: { email, password, first_name, last_name, skip_activation_needed_email: true } }`
   → auto-activated, **no activation email**. Returns the user's `id` + `party_id`.
2. **Remove the auto-assigned `basic` role** (the linchpin — see §10). Find the assignment
   and delete it:
   ```
   GET    /security_role_assignments?search_query={"where":{"accessor_record_id":<id>,"accessor_record_type":"User"}}
   DELETE /security_role_assignments/<id-of-the-basic-assignment>
   ```
   (resolve the `basic` role id via `GET /security_roles`).
3. **Assign the scoped role** — `POST /security_role_assignments` with
   `{ security_role_assignment: { accessor_record_type: "User", accessor_record_id, security_role_id } }`.
   You pick the role (the generic `applicant`, or any custom scoped role like `rfp_vendor`) —
   resolve its id via `GET /security_roles`.
4. **Organization team** (optional, so colleagues share visibility) — `POST /teams { name }`,
   then `POST /teams/:id/members { party_id }`.
5. **Log them in** — `POST /authenticate { email, password }` → a JWT for the new user.

On any failure, roll back what you created (`DELETE /teams/:id`, `DELETE /users/:id`).

**Where the key lives.** This is exactly why the reference app is a page **plus a proxy**: the
browser runs the chain, but each call goes to the bundled proxy's `/__provision/<path>`
namespace, and **`server.js` attaches the provisioning key server-side** — the key is never in
the page. The proxy allows only the operations above and (optionally) checks an invite code
first (see §15). This is the production-shaped pattern: **the provisioning key lives in your
backend, never in the browser.** If you build your own UI, do the same — proxy the chain (or a
bespoke signup endpoint) through your server.

- The generic **`applicant`** role holds *scoped* capabilities: `view OrchestrationExecutions`
  (own party/teams), `view OrchestrationTemplates` (published+public), plus `create`
  (launch), `approve_stage`/`reject_stage` (its own runs' gates), and `create`/`view LlmFiles`
  (uploads) — no broad update/admin. Define a different/custom scoped role to brand or
  re-scope per domain (see `Service::TenantBuilder.setup_applicant_security_role` for the pattern).
- Onboarded users show in Administration → User Management with a distinct badge (the
  role's display name) so they're clearly external, while still manageable there
  (password resets, etc.).
- Prefer invitations over auto-activation? Use `POST /users` without
  `skip_activation_needed_email` (+ a custom activation template) and the public
  `accept_invite`/`activate` endpoints. Scoping (§10) works the same either way.

---

## 12. Gotchas checklist

- **Tenant = slug, not numeric id** (`Tenant-Id: harmoniq`).
- **Query-param auth is not uniform:** the WebSocket reads a JWT from `?token=`; the **HTTP
  API** reads a JWT from `?jwt=` (or `Authorization`) and an API key from `?apikey=`. A
  `<a href="…/download?token=<jwt>">` link 401/403s — use `?jwt=`, or fetch with the
  `Authorization` header and render/save client-side (§9).
- **File uploads:** send the **file id** as the field value, not the file; upload to root
  (no `directory_path`) for API-key callers.
- **Number/money/percent** values are stored as strings — coerce client-side if you need
  numeric display.
- **Required gate inputs** come back as a structured `422 missing_fields` — handle it like
  the launch form.
- **Publish before customers see it:** a template is invisible to participants until an
  admin publishes it.
- **Remove `basic` at signup:** the #1 scoping bug — an unscoped cap from the auto-assigned
  `basic` role overrides the participant's scoped role, leaking *all* runs (§10/§11).

---

## 13. Running the reference app standalone (zip-and-send)

This repo *is* a self-contained bundle — `index.html` + `server.js` + `package.json`. Hand
someone the repo (or a GitLab download zip) and they run it against a hosted backend with no
platform deploy:

```bash
# Requires Node.js 16+ (no npm install — zero dependencies)
BACKEND=https://www.dsiloed.com TENANT=portablemind PROVISIONING_KEY=xxxx PORT=8080 npm start
# → open http://localhost:8080
```

**Running through `server.js` is required**, not one option among several. It's a
zero-dependency Node static server + reverse proxy: it serves `index.html`, forwards `/api`,
`/cable`, and `/rails` to `BACKEND`, holds the provisioning key, and injects the browser config
(`/config.js`) from its env vars (`BACKEND` / `TENANT` / `PROVISIONING_KEY` / `INVITE_TOKEN` /
`PORT`). Keeping all traffic same-origin is what makes it work end-to-end:

- **No browser CORS restrictions** — the page only ever talks to the local proxy.
- **Live updates** ride a proxied WebSocket.
- **The provisioning key stays server-side** — see §15.
- **The inline deliverable viewer can read cloud-stored files.** The download endpoint
  redirects to a signed storage URL on a different host (e.g. cloud storage), which a browser
  `fetch` can't read cross-origin. The proxy follows that redirect server-side and streams the
  bytes back same-origin (see §9).

A plain static file server (`python -m http.server`, etc.) serving the page directly against a
remote backend is **not** sufficient — cross-origin downloads to cloud storage fail, and the
provisioning key would have to live in the page. Use the Node proxy.

## 14. Founder-facing extras in the reference app

Beyond the core API flows, the reference app includes two participant-facing conveniences
worth porting:

- **Add a teammate.** A signed-in founder can provision a colleague onto their own team via
  the **＋ Add teammate** dialog: it runs the §11 chain (create user → drop `basic` → scoped
  `applicant`) under the provisioning key, then `POST /teams/:id/members`. The new login
  shares the team's launch visibility (§10). The founder's team is the one created at signup
  (or created lazily on first add); no email is sent — credentials are shared directly. In a
  production portal this runs in your backend, gated to team owners.

- **Developer Activity panel (hidden by default).** The app logs lifecycle events
  (launch, stage updates, approvals, errors). For end users this panel is **hidden** — events
  go only to the browser console. To reveal the on-page **Activity** feed while debugging,
  append `?debug=1` to the URL or run `localStorage.setItem('orch_debug','1')` in the console.
  Keep it off for participants; it exposes internal event names, not customer-facing copy.

---

## 15. How the bundled proxy keeps the key server-side (and gates signups)

The reference app already implements the production-shaped credential pattern, so you can ship
it (or copy the approach). Two request lanes through `server.js`:

- **`/api/*`, `/cable`, `/rails`** — forwarded as-is. These carry the **signed-in founder's own
  JWT**, which is meant to be in the browser. The proxy doesn't touch the credential.
- **`/__provision/*`** — the signup / add-teammate chain (§11). The browser sends **no
  credential**; the proxy attaches `PROVISIONING_KEY` server-side, so the key never reaches the
  page. To stop this open endpoint from becoming a general provisioning gateway, the proxy
  **allowlists** exactly the operations the chain needs (create/delete user, read roles,
  add/remove role assignment, create/delete team, add team member) and 403s everything else.

`/config.js` (also injected by the proxy) carries only `{ apiOrigin, tenant, inviteRequired }` —
never the key or the invite code.

**Invite gate (`INVITE_TOKEN`).** Set it to require an invitation code before any account is
created. The page learns *that* a code is required (`inviteRequired:true`) and shows a field on
signup and add-teammate; the value is sent as an `X-Invite-Token` header **only on account
creation**, which the proxy validates against `INVITE_TOKEN` and then strips before forwarding.
A wrong/missing code 403s at the proxy — no user is created. Empty `INVITE_TOKEN` = open signups.

**If you build your own front end / backend**, mirror this: keep the provisioning key in your
server, expose only the signup operations you need, and gate account creation however you like
(invite code, email allowlist, OAuth, payment, etc.). The participant's per-user JWT and the
backend's scoped `applicant` role (§10–§11) do the rest.
