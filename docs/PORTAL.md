# Client self-edit portal

Phase 0 decisions and the Phase 1 build. Phase 1 is forms only. There is no AI in it, and
nothing here starts Phase 2 or the AI phase.

## Phases

| Phase | What | Status |
|---|---|---|
| 0 | The decisions below | Done |
| 1 | Kleen Stripe renders only from `content/kleen-stripe.json` (Zod-checked). A forms-only portal at `/portal` lets the client change copy, photos and promos. Owner approval before anything is public. Proven on a second site (Level Up). | This branch |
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
4. **A save goes to the edits branch, never production.**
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
8. **Login: a client password and an owner password, held in the host's environment.** A correct
   password sets a signed, httpOnly cookie for 12 hours carrying the role. Without
   `PORTAL_SESSION_SECRET` the portal is closed. Login is rate limited. Per-person logins are Phase 2.
9. **Photos are shrunk in the browser** before upload so phones send less. The server checks the
   file really is a JPEG, PNG or WebP and is under 4 MB, then makes the site's files (decision 14).
10. **Two people saving at once:** a save carries the version of the content file it started from.
    If someone saved in between, the second save is refused with "someone else saved, reload".
11. **Promo dates:** the build hides a promo outside its dates, and the page re-checks in the
    browser, so a promo that ends between builds still disappears on time.

12. **Owner approval (decided 2026-11-29, option A).** The client edits a separate copy and an
    owner approves before anything is public.
    - Saves go to the edits branch (`PORTAL_BRANCH`, for example `content-edits`). Vercel builds
      it as its own preview. The live branch never changes on a save.
    - Before every load and save the edits branch is brought up to date with the live branch, so
      a developer's change on live is never undone by approving. If the two clash, saving stops
      with a plain message until a developer sorts it out.
    - The owner signs in with `PORTAL_OWNER_PASSWORD` and gets a **Review and publish** tab: every
      difference between live and the edits copy in the client's own labels (anything the portal
      cannot label is listed by path, never hidden), before and after photos, and the preview link
      Vercel reports to GitHub.
    - **Publish** merges the exact commit the owner reviewed into `PORTAL_PUBLISH_BRANCH`. If the
      client saved again in between, it is refused and the owner reviews again. The edited copy is
      re-checked against the site's rules first, so nothing reaches live that the build would
      refuse. **Discard** puts the edits copy back to match live.
    - A client sees the same list read-only ("Waiting for approval") and can keep editing.
    - `PORTAL_NOTIFY_WEBHOOK` (optional, Discord or Slack incoming webhook) gets a one-line message
      when a client saves.
    - Approval is off until `PORTAL_PUBLISH_BRANCH` is set, and it can never equal the edits branch.
13. **Photos show straight away.** The editor shows a just-uploaded photo from the edits branch on
    GitHub (`/api/portal/photo`, signed-in only, upload folder only) until Vercel has built it, so
    there is no broken image. On the site preview the photo ships in the same commit as the content,
    so it appears with the same build.
14. **Photos are made in the site's own format.** The server makes the files with sharp (installed
    with Next.js): the format and sizes in `content/portal.json` `upload` (one 2000px JPEG here;
    WebP `-full` and `-720` on Level Up), rotated upright, camera data removed.
15. **One module, any content layout.** `content/portal.json` `files` lists the content files: one
    file (this site) or one per page (Level Up). The portal edits them as one object and writes back
    only the files that changed. `portal/` and `tests/portal-module.test.ts` are identical on every
    site that carries the portal.

## Go-live setup (per client)

1. Create nothing by hand: the portal creates the edits branch from live on first open.
2. On the Vercel project, Production environment: `PORTAL_BRANCH=content-edits`,
   `PORTAL_PUBLISH_BRANCH=<the live branch>` (`main` here), `PORTAL_PRODUCTION_BRANCH=<same>`, the
   two passwords, the session secret and the GitHub token.
3. The client opens `<live site>/portal/`, edits, and sees their changes on the `content-edits`
   preview. An owner opens the same page with the owner password and publishes.
4. Preview deployments need the same variables only if you want to try it on a preview.

## Environment

| Variable | Secret | What it does |
|---|---|---|
| `PORTAL_PASSWORD` | yes | The client's portal password. |
| `PORTAL_OWNER_PASSWORD` | yes | The owner's password: edit, review, publish, discard. Unset (or equal to the client's) means no owner and nothing can be published. |
| `PORTAL_SESSION_SECRET` | yes | Signs the login cookie, role included. 32+ random characters. Unset closes the portal. |
| `PORTAL_GITHUB_TOKEN` | yes | Fine-grained token, this repo only, Contents read and write. Unset makes the portal read-only. |
| `PORTAL_REPO` | no | `owner/repo`. Defaults to Vercel's `VERCEL_GIT_REPO_OWNER`/`VERCEL_GIT_REPO_SLUG`. |
| `PORTAL_BRANCH` | no | The edits branch saves go to. Defaults to `VERCEL_GIT_COMMIT_REF`. Created from the publish branch if missing. |
| `PORTAL_PUBLISH_BRANCH` | no | Where **Publish** merges the edits branch. Unset: approval is off. Can never be the edits branch. |
| `PORTAL_NOTIFY_WEBHOOK` | no | https webhook told when a client saves. |
| `PORTAL_PRODUCTION_BRANCH` | no | Defaults to `main`. Saves straight to it are refused. |
| `PORTAL_ALLOW_PRODUCTION` | no | `1` lets saves go straight to production (option B, no review). Off everywhere. |
| `PORTAL_GITHUB_API` | no | Dev only (`next dev`): a `http://localhost:<port>` stand-in for GitHub, for end-to-end tests. Ignored in every production build. |

## Files

| Path | What |
|---|---|
| `content/portal.json` | What this site's portal may edit, and the labels. The only client-specific part. |
| `portal/core.ts` | Builds the editable list and applies a save. Refuses anything not on the list. |
| `portal/validate.ts` | Runs the site schema and audit; plain-language errors pinned to fields. |
| `portal/save.ts` | Load, save, approve, discard, with GitHub passed in (tested against a fake GitHub). |
| `portal/server.ts` | Builds those dependencies from the environment for the page and routes. |
| `portal/github.ts`, `target.ts`, `auth.ts`, `uploads.ts`, `http.ts` | GitHub writes, branch rule, login, photo checks, request checks. |
| `portal/site.ts` | Binds the module to this site's content file and schema. |
| `portal/ui/` | The forms, and `Review.tsx` (review and publish). |
| `app/portal`, `app/api/portal/*` | The page and the login, logout, save, approve, discard and photo routes. |
| `tests/portal-module.test.ts` | The module on a made-up two-file site: the approval flow end to end, login roles, branch rules, uploads, diff, GitHub wire format. Same file on every site. |
| `tests/portal.test.ts` | This site: what is editable, its copy rules, approval on the real content file. |
| `tests/fake-github.ts` | The in-memory GitHub the tests use. |
