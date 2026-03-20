# FE Prototype - Term Sheet Collaboration

This is a lightweight frontend playground for testing term-sheet draft collaboration endpoints
before FlutterFlow integration.

The UI is intentionally focused on a side-by-side collaboration view (Client A + Client B). Most
technical details are logged to browser console.

## What it can test

- Fetch active draft snapshot (`GET /active-draft`)
- Patch draft with optimistic concurrency (`PATCH /draft`)
- Trigger revision conflicts (`409`) with a race action
- Mark draft ready (`POST /draft/ready`)
- Listen to realtime DB events from `term_sheet_edit_events` (Postgres Changes)
- Broadcast collaboration hints (`editor.focus`, `editor.typing`)
- Presence sync (`join/leave/sync`) on one shared term-sheet channel

## Prerequisites

1. Backend is running.
2. Collaboration migration has been applied.
3. You have two valid auth tokens (Client A and Client B) in the same case.
4. You have `caseId`.

## Local env values

The prototype now loads local defaults from:

- `fe-prototype/env.local.js`

This file includes all local values aligned with `api/environments/Local.bru` plus prototype token
placeholders (`TOKEN_A`, `TOKEN_B`). Update those token values before testing.

## Start local backend stack (example)

```bash
supabase start
supabase db reset
deno task app
```

## Serve the prototype

Use any static file server from repo root.

Option A (Deno):

```bash
deno run --allow-net --allow-read https://deno.land/std@0.224.0/http/file_server.ts fe-prototype
```

Option B (Python):

```bash
python3 -m http.server 4173 --directory fe-prototype
```

Then open:

- `http://127.0.0.1:4507` (Deno default), or
- `http://127.0.0.1:4173` (Python example)

## Usage

1. Fill **Shared Config**:
   - App Base URL (`http://127.0.0.1:8000/level-app` for local app)
   - Supabase URL
   - Supabase Anon Key
   - Case ID
   - Term Sheet ID can stay empty (auto-filled after draft load)
2. Paste Client A and Client B tokens.
3. Click **Load Both Drafts**.
4. Click **Connect Both Realtime**.
5. Edit Client A form and click **Save**.
6. Observe Client B panel update when realtime event arrives.
7. Repeat in reverse (edit Client B, observe Client A).
8. Use **Run Conflict Race** to intentionally test stale revision handling.
9. If someone clicks **Mark Ready** accidentally, use **Reopen Draft** (before signing).

Autosave behavior:

- Form changes autosave automatically with a debounce (~450ms for text, faster for select/checkbox).
- Manual **Save** is still available as a fallback.

Realtime behavior:

- Realtime reconnects automatically with exponential backoff when channel drops.
- Manual **Disconnect** disables auto-reconnect for that panel.
- Realtime refresh is coalesced (debounced) to avoid request storms while typing quickly.

## Notes

- The prototype stores config/tokens in localStorage for convenience.
- Realtime DB subscription is table-based (`term_sheet_edit_events`) and uses one shared topic per
  `caseId + termSheetId`.
- Console logs are prefixed with `[Prototype A]` / `[Prototype B]`.
- Keep this as an internal testing utility only.
