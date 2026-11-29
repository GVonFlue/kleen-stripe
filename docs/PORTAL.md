# Client self-edit portal

Phase 0 decisions and the Phase 1 build. Phase 1 is forms only. There is no AI in it, and
nothing here starts Phase 2 or the AI phase.

## Phases

| Phase | What | Status |
|---|---|---|
| 0 | The decisions below | Done |
| 1 | Kleen Stripe renders only from `content/kleen-stripe.json` (Zod-checked). A forms-only portal at `/portal` lets the client change copy, photos and promos. | This branch |
| 2 | Copy the `portal/` module into `proytech-site-starter` so every new site ships with it. Move old sites onto JSON content. | Not started |
| 3 | AI help inside the portal | Not started, not in scope |

## Decisions

1. **The portal lives inside each client site, at `/portal`.** It is one self-contained module:
   `portal/` (logic), `app/portal/` (the page) and `app/api/portal/` (login, save). The module has
   no client-specific code. Everything client-specific is in `content/portal.json`.
   - Why: every client already has their own Vercel project. With the portal inside it, a client's
     portal can only reach that client's repo, with that client's token. There is no central
     server holding every client's keys, so one leak exposes one client, not all of them.
   - Rejected for now: one central portal app for all clients. It needs every client's GitHub
     access in one place.
2. **Shared code, per-client content.** The site code only renders. The content file is the only
   thing that differs per client, and it is checked by the site's own Zod schema
   (`content/schema.ts`). Phase 2 moves the `portal/` module into the starter.
   - Gap: `proytech-site-starter` keeps content in `content/*.ts`, not one JSON file. It has to move
     to JSON before it can take the portal.
3. **The content file in git is the database.** A save is one git commit, made through the GitHub
   API, holding the new JSON and any uploaded photos together. Vercel rebuilds that branch on its
   own. History and undo are the git log. No Supabase table, so no schema change.
4. **A save goes to the branch the deployment was built from, never production.**
   - The target is `PORTAL_BRANCH` if set, otherwise Vercel's `VERCEL_GIT_COMMIT_REF`.
   - Writing to the production branch (`main`, or `PORTAL_PRODUCTION_BRANCH`) is refused unless
     `PORTAL_ALLOW_PRODUCTION=1`. That variable is not set anywhere in Phase 1.
   - So the portal on a branch preview edits that branch's preview. The live site cannot change.
5. **Every save is checked where it is written.** The server applies the edits, then re-parses the
   whole file with the site's schema and doctrine audit. A save that fails writes nothing and shows
   a plain-language error next to the field. The browser form is a convenience; the server is the
   rule.
   - Only paths the portal offers can be written. Anything else in the request is refused.
   - A `{{token}}` in a line (for example `{{city}}`) must still be there after an edit.
6. **What a client can change:**
   - Copy: page text, service and audience pages, the area-page template, button and form labels,
     the free-download copy.
   - Photos: replace, add or hide a gallery photo, its description (alt text) and caption, and which
     photo fills the hero, trust, About and page-header slots.
   - Promos: a new `promos` list. A promo has an on/off switch, a headline, a line of text, an
     optional button and optional start and end dates. It shows as a banner on every page.
7. **What a client cannot change, and why:**
   - Business facts (phone, founding year, owner, licence, address). They carry provenance and gate
     the launch build; a change goes through us.
   - Reviews. A customer's words are never edited (doctrine hard stop 3).
   - Brand colours, routes, slugs, ids, the client list, provenance notes.
8. **Login: one password per client site, held in the host's environment.** A correct password
   sets a signed, httpOnly cookie for 12 hours. If `PORTAL_PASSWORD` or `PORTAL_SESSION_SECRET` is
   unset, the portal is closed. Login is rate limited. Per-person logins are Phase 2.
9. **Photos are resized in the browser** to at most 2000px JPEG before upload. That also strips
   camera data, GPS included. The server checks the file really is a JPEG, PNG or WebP and is under
   4 MB, then stores it in `public/photos/uploads/`.
10. **Two people saving at once:** a save carries the version of the content file it started from.
    If someone saved in between, the second save is refused with "someone else saved, reload".
11. **Promo dates:** the build hides a promo outside its dates, and the page re-checks in the
    browser, so a promo that ends between builds still disappears on time.

## Decision still open (for go-live, not Phase 1)

How a client's edit reaches the live site:

- **A (recommended):** each client project gets a `content-edits` branch. The portal writes there
  (`PORTAL_BRANCH=content-edits`), the client checks the preview, and an owner merges to `main`.
  An owner sees every change before it is public.
- **B:** the portal publishes straight to live (`PORTAL_ALLOW_PRODUCTION=1`). Faster for the
  client, no review.

## Environment

| Variable | Secret | What it does |
|---|---|---|
| `PORTAL_PASSWORD` | yes | The client's portal password. Unset closes the portal. |
| `PORTAL_SESSION_SECRET` | yes | Signs the login cookie. 32+ random characters. Unset closes the portal. |
| `PORTAL_GITHUB_TOKEN` | yes | Fine-grained token, this repo only, Contents read and write. Unset makes the portal read-only. |
| `PORTAL_REPO` | no | `owner/repo`. Defaults to Vercel's `VERCEL_GIT_REPO_OWNER`/`VERCEL_GIT_REPO_SLUG`. |
| `PORTAL_BRANCH` | no | Branch saves go to. Defaults to `VERCEL_GIT_COMMIT_REF`. |
| `PORTAL_PRODUCTION_BRANCH` | no | Defaults to `main`. Saves to it are refused. |
| `PORTAL_ALLOW_PRODUCTION` | no | `1` allows saving to the production branch. Unset in Phase 1. |
| `PORTAL_GITHUB_API` | no | Dev only (`next dev`): a `http://localhost:<port>` stand-in for GitHub, for end-to-end tests. Ignored in every production build. |

## Files

| Path | What |
|---|---|
| `content/portal.json` | What this site's portal may edit, and the labels. The only client-specific part. |
| `portal/core.ts` | Builds the editable list and applies a save. Refuses anything not on the list. |
| `portal/validate.ts` | Runs the site schema and audit; plain-language errors pinned to fields. |
| `portal/save.ts` | The save and load paths, with I/O passed in (tested against a fake GitHub). |
| `portal/github.ts`, `target.ts`, `auth.ts`, `uploads.ts`, `http.ts` | GitHub writes, branch rule, login, photo checks, request checks. |
| `portal/site.ts` | Binds the module to this site's content file and schema. |
| `portal/ui/` | The forms. |
| `app/portal`, `app/api/portal/*` | The page and the login, logout and save routes. |
| `tests/portal.test.ts` | What a save writes, what it refuses, login, branch rule, uploads, the GitHub wire format. |
