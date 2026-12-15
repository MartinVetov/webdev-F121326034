# Study Groups

<!-- Exercise 2. Write the non-goals first. Every acceptance criterion must be checkable in under a minute.
     Keep these headings exactly as they are: the self-checks look for them by name.
     The full target is on the course site under Resources → The course project. -->

## Project option
Study groups (one of the three course options).

## Goals
- A student can create a study group for a subject, set how many places it has, and tag it with topics.
- A student can browse open groups, filter them by topic, join one with a free place, and leave it again.
- The owner of a group plans its study sessions (when, how long, where), and everyone sees what is coming up: on the group page, and for their own groups under "Your next sessions".
- A student can ask for group suggestions based on their own topic interests, and always gets an answer, even when the model is unavailable.
- Everything a signed-in student can do in the browser, an agent can do through the MCP server with the same rules.

## Non-goals
- No chat, file sharing or video calls inside a group: groups only organise who is in them.
- No calendar export, reminders or recurring sessions: a session is planned one at a time and nobody is notified.
- No administrator role and no moderation tools: the owner of a group is its only authority.
- No approval flow for joining: if there is a free place, joining is immediate.
- No email sending (no verification mail, no password reset).
- No mobile app and no i18n: the interface is English only.

## Constraints
- Node.js 22, Express, server-rendered HTML with a little browser JavaScript; PostgreSQL (Neon in production, a local Postgres in development).
- One public GitHub repository; no secret (API key, client secret, password, token) is ever committed.
- Deployed on Render's free plan, which sleeps after 15 minutes without requests: the first request can take almost a minute.
- Every schema change is a numbered migration in `migrations/`; a migration that has run is never edited.
- Rules live in `src/services/`; route handlers and MCP tools only translate input and output.
- Coverage: 100% of `src/services/`, 80% overall, measured with branches.

## The model feature
- Model: Google Gemini (`gemini-3.5-flash-lite` since 2026-12-15, before that `gemini-3.5-flash`; set by `MODEL_NAME`), text in and text out, through the Gemini API. The provider is named in one file, `src/integrations/gemini.js`. It is the course-recommended model and has a free tier; the free limit is shared by everyone in the room, so the fallback below is a requirement and not a nicety.
- Input: the topic names the signed-in user follows, and a list of open groups the user is not yet in: for each, its id, title, topic names and free places. No email, no display name and no member list leaves the app.
- Output: up to 5 group suggestions, each with a group id and a reason of at most 140 characters. Every id is re-checked against the database before anything is shown: an id that does not exist, is full, or is a group the user already belongs to is dropped, and reasons are cut to length.
- When it fails: the call has a 5 second timeout in all. Inside it, a try that Google answers with 429, 500, 503 or 504, or that takes over 2.3 s, is tried again, up to 3 tries (added 2026-12-15, when about half of the live calls failed with 503 or a timeout while good answers took under 1 s). With no key, a timeout, a 429, a provider error or an answer that is not valid JSON, the app falls back to ranking open groups by how many topics they share with the user. The screen still loads with HTTP 200 and says "Suggested by topic match" instead of "Suggested by AI", so the user can tell a model suggestion from a rule.

## Auth
- Local: sign up and sign in with email and password. The password is stored only as a scrypt hash with a per-user salt, compared with `timingSafeEqual`. A server-side session is kept in the `auth_sessions` table and referenced by an `HttpOnly`, `SameSite=Lax` cookie (`Secure` in production).
- Provider: Google, through the authorization-code flow with `state` and PKCE. The client secret stays on the server. The ID token is checked for signature, audience, issuer and expiry.
- Linking: both ways end in the same kind of session for the same `users` row. A Google sign-in is never linked to an existing account by email, because local sign-up does not prove that the person owns the email: it is refused, and the owner signs in with the password and presses "Connect Google" on the Account page. The connect finishes only in the session that started it. One Google account per user, and one user per Google account. A new Google user with a verified email that matches nobody gets a new `users` row without a password.

## MCP tools
<!-- The two Exercise 1 tools (find_lecture, count_lectures) stay as they are; the four tools below
     are the ones for this project. Every tool calls the same service function as the matching HTTP route.
     The server runs as the ordinary user whose session token is in MCP_TOKEN, never as an administrator. -->
| Tool | What it does | Who may call it |
| --- | --- | --- |
| list_open_groups | Lists study groups that still have a free place, optionally filtered by one topic name. | Any signed-in user (the token's user) |
| get_group | Returns one study group with its topics, owner name, free places and member count. | Any signed-in user |
| join_group | Joins the token's user to a study group by id; refused with the same message as the web app when the group is full or already joined. | Any signed-in user, only for themselves |
| upcoming_sessions | Lists the next study sessions (up to 10, soonest first) in every group the token's user owns or has joined, with the time in Sofia. | Any signed-in user, only their own groups |

## UI
- Stack: Express with EJS templates (escaped by default), plain CSS built on design tokens (colours, spacing, type scale, radii as CSS custom properties), a little browser JavaScript for the suggestions button and live feedback. English only.
- Screens: (1) Sign in / sign up, with the Google button; (1a) Account, with "Connect Google"; (2) Groups list with a topic filter; (3) Group page with upcoming study sessions, members, join/leave and, for the owner, planning and cancelling sessions, edit and delete; (4) New / edit group form; (5) My groups and topic interests; (6) Suggestions.
- Every screen has loading, empty, error and success states. The graded checklist is `docs/UI.md`.

## Architecture
<!-- Exercise 3. One request traced through every layer, naming the file for each one,
     plus one place where your own code does not match this layering. -->
Planned layout (not yet traced, that is Exercise 3): `src/routes/` (HTTP handlers) → `src/services/` (rules, transactions) → `src/data/` (the only place with SQL) → PostgreSQL; `mcp-server/` calls `src/services/` too.

Tables (migrations `001` to `003`; `study_sessions` belongs to a group and goes with it): `users`, `identities` (provider accounts of a user), `auth_sessions`, `groups`, `topics`, `memberships` (users ↔ groups, many-to-many, with a role), `group_topics` (groups ↔ topics, many-to-many), `user_topics` (users ↔ topics, interests), `study_sessions` (migration `003`). Session times are typed and shown in Europe/Sofia time and stored as `timestamptz`.

## Acceptance criteria
<!-- Every criterion carries an id. A test proves it by naming that id in its title, for example
     test('AC-3 a booking that overlaps another is refused with 409', ...).
     Say who acts, what they see, and what must be true in the database. -->

### Slice 1: sign-in and the groups list
- [AC-1] A visitor who signs up with an email and a password gets a session cookie, and `users.password_hash` holds a scrypt hash that does not contain the password.
- [AC-2] A visitor who signs in with a wrong password sees "Wrong email or password", receives no session cookie, and no row appears in `auth_sessions`.
- [AC-3] A signed-out visitor who opens `/groups/new` is redirected to the sign-in page, and a signed-out `POST /api/groups` returns 401 with no row added to `groups`.
- [AC-4] A signed-in member opens the groups list and sees every group that has a free place; with the topic filter set to "Algebra" only groups tagged "Algebra" are shown.
- [AC-5] A signed-in member creates a group with a title, 4 places and two topics: the list shows it, and the database has one `groups` row, one `memberships` row with role `owner`, and two `group_topics` rows.

### Slice 2: joining, leaving and owning
- [AC-6] A member who joins a group with a free place sees "You joined this group", `memberships` gains one row, and the free places shown go down by 1.
- [AC-7] A member who joins a full group sees "This group is full" (HTTP 409), and no new row appears in `memberships`.
- [AC-8] A member who joins a group they are already in gets HTTP 409, and `memberships` still has exactly one row for that pair.
- [AC-9] A member who is not the owner and tries to edit or delete someone else's group gets HTTP 403, and the `groups` row is unchanged; the check is made in the service layer.
- [AC-10] An owner who deletes their group sees it vanish from the list, and its `groups`, `memberships` and `group_topics` rows are all gone, removed in one transaction.
- [AC-11] The owner of a group cannot leave it (HTTP 409 "Owners must delete the group instead"), and their `memberships` row stays.
- [AC-22] A member who leaves a group they joined sees "You left the group", their `memberships` row is gone, and the free places shown go up by 1.
- [AC-23] When several people try to take the last free place at the same moment, exactly one succeeds, the others get HTTP 409 "This group is full", and `memberships` never holds more rows for the group than its capacity.

### Slice 3: Google sign-in
- [AC-12] A Google sign-in whose email matches an existing account that has no Google link is refused with HTTP 409 and a message that says to sign in with the password and connect Google; no `identities` row and no session are created. A signed-in user who connects Google from the Account page gets one `identities` row for their own user, and a later Google sign-in lands in that same user: `users` count is unchanged.
- [AC-13] A visitor whose Google account reports an unverified email that matches no account is refused with a readable message, and no `users` or `identities` row is created.
- [AC-14] A Google callback whose `state` does not match the one stored in the session is rejected with HTTP 400, and no session is created.

### Slice 4: suggestions from the model
- [AC-15] When the model returns two valid group ids, the suggestions screen shows both, labelled "Suggested by AI", with their reasons.
- [AC-16] When the model returns an id that does not exist, a full group, or a group the user is already in, that id is not shown, and no error is shown to the user.
- [AC-17] When the model times out, returns 429 or invalid JSON, or no key is set, the screen still answers 200 with groups ranked by shared topics, labelled "Suggested by topic match".
- [AC-18] The suggestions request sends the topic names and the groups' ids, titles, topics and free places, and does not send any email or display name (checked on the fake client's recorded input).

### Slice 5: the MCP server
- [AC-19] `tools/list` shows `list_open_groups`, `get_group` and `join_group` (plus the two Exercise 1 tools), each with a description of at least 20 characters.
- [AC-20] `join_group` on a full group returns a tool result with `isError: true` and the same message as the web app, and no row is added to `memberships`; an unknown tool name is a protocol error, not a tool error.
- [AC-21] `join_group` always joins the token's own user; a call with an invalid or missing `MCP_TOKEN` is refused and changes nothing.

### Slice 6: study sessions (added 2026-12-12; the course's description of this topic includes them)
- [AC-24] The owner plans a session with a future date and time (Sofia time), a length of 15 to 480 minutes and a place: one `study_sessions` row is added, and every signed-in user sees it on the group page under "Upcoming sessions", soonest first; members of the group also see it under "Your next sessions" on the groups page.
- [AC-25] A signed-in user who is not the owner and tries to plan or cancel a session gets HTTP 403 "Only the owner can plan sessions for this group", and no `study_sessions` row is added or removed.
- [AC-26] A session with no time, a date or time that does not exist, a time in the past or more than a year ahead, a length outside 15 to 480 minutes or an empty place is refused with HTTP 400 and a sentence that says what to fix; no row is added, and on the page the form stays open with what was typed.
- [AC-27] A session that has ended is no longer listed; the owner can cancel a session and its row is gone; deleting the group deletes its sessions.
- [AC-28] The MCP tool `upcoming_sessions` returns only sessions of groups the token's user owns or has joined, soonest first, each with its group, the time in Sofia, the length and the place; with an invalid token it is refused like the other tools.

## Traceability
<!-- Filled in from Exercise 3 onward: each AC id, and the test that names it. -->
| Criterion | Test |
| --- | --- |
| AC-1 | `test/auth.service.test.js`, `test/web.test.js` ("AC-1 …") |
| AC-2 | `test/auth.service.test.js`, `test/web.test.js` ("AC-2 …") |
| AC-3 | `test/groups.service.test.js`, `test/web.test.js` ("AC-3 …") |
| AC-4 | `test/groups.service.test.js`, `test/web.test.js` ("AC-4 …") |
| AC-5 | `test/groups.service.test.js`, `test/web.test.js` ("AC-5 …") |
| AC-6 | `test/membership.service.test.js`, `test/membership.web.test.js` ("AC-6 …") |
| AC-7 | `test/membership.service.test.js`, `test/membership.web.test.js` ("AC-7 …") |
| AC-8 | `test/membership.service.test.js`, `test/membership.web.test.js` ("AC-8 …") |
| AC-9 | `test/membership.service.test.js`, `test/membership.web.test.js` ("AC-9 …") |
| AC-10 | `test/membership.service.test.js`, `test/membership.web.test.js` ("AC-10 …") |
| AC-11 | `test/membership.service.test.js`, `test/membership.web.test.js` ("AC-11 …") |
| AC-12 | `test/google-signin.service.test.js`, `test/google-signin.web.test.js` ("AC-12 …") |
| AC-13 | `test/google-signin.service.test.js`, `test/google-signin.web.test.js` ("AC-13 …") |
| AC-14 | `test/google-signin.service.test.js`, `test/google-signin.web.test.js` ("AC-14 …") |
| AC-15 | `test/suggestions.service.test.js`, `test/suggestions.web.test.js` ("AC-15 …") |
| AC-16 | `test/suggestions.service.test.js`, `test/suggestions.web.test.js` ("AC-16 …") |
| AC-17 | `test/suggestions.service.test.js`, `test/suggestions.web.test.js` ("AC-17 …") |
| AC-18 | `test/suggestions.service.test.js`, `test/suggestions.web.test.js` ("AC-18 …") |
| AC-19 | `test/mcp.tools.test.js`, `test/mcp.server.test.js` ("AC-19 …") |
| AC-20 | `test/mcp.tools.test.js`, `test/mcp.server.test.js` ("AC-20 …") |
| AC-21 | `test/mcp.tools.test.js`, `test/mcp.server.test.js` ("AC-21 …") |
| AC-22 | `test/membership.service.test.js`, `test/membership.web.test.js` ("AC-22 …") |
| AC-23 | `test/membership.service.test.js` ("AC-23 …") |
| AC-24 | `test/study-sessions.service.test.js`, `test/study-sessions.web.test.js` ("AC-24 …") |
| AC-25 | `test/study-sessions.service.test.js`, `test/study-sessions.web.test.js` ("AC-25 …") |
| AC-26 | `test/study-sessions.service.test.js`, `test/study-sessions.web.test.js` ("AC-26 …") |
| AC-27 | `test/study-sessions.service.test.js`, `test/study-sessions.web.test.js` ("AC-27 …") |
| AC-28 | `test/mcp.tools.test.js` ("AC-28 …") |

## Spec vs result
<!-- After the agent builds the slice: which criteria passed, which it missed or reinterpreted, and what you changed in this spec because of it. -->
All six slices are built (AC-1 to AC-28) and their 199 tests pass against a local Postgres. Slices 3 and 4 have only been run against fakes: no real Google client id and secret and no real Gemini key have been used, so the live Google sign-in and the live model call are untested.

- **Passed:** every built criterion has at least one test whose title starts with its id. The service layer is at 100% of lines, functions and branches; `src` is at about 98% of lines in the files the tests load.
- **Reinterpreted:** AC-4 says "a signed-in member opens the groups list"; listing and viewing a group both require a session in the service, so a signed-out visitor is redirected to sign-in (pages) or gets 401 (API). The spec did not say what a signed-out visitor sees. AC-10 says "in one transaction": the delete is one `DELETE` inside a transaction and the rest goes by `ON DELETE CASCADE`; there is no test that forces a rollback of a delete.
- **Added to the spec because of the build:** AC-22 (leaving) and AC-23 (the last place, taken by several people at once). The build also added things the spec never named: an owner can edit a group but not set its places below its member count; input limits (title 3 to 100 characters, 2 to 50 places, at most 8 topics of up to 40 characters, password 8 to 128 characters); a 404 page and a generic error page. They have tests but no AC id.
- **What the first AC-23 test got wrong:** it passed even with the row lock removed, because a cold connection pool made the requests run one after another. It now opens the connections first; with `FOR UPDATE` removed it fails 3 times out of 3, and with it present it passes 3 times out of 3.
- **Slice 3 (Google):** the ID token check (RS256 signature, issuer, audience, expiry, nonce) is tested with a key pair made in the test and a fake `fetch`, not with a real token from Google. AC-14 says the state is "stored in the session"; it is kept in a short-lived cookie signed with `SESSION_SECRET` (HttpOnly, SameSite=Lax, ten minutes), because the person has no session yet at that point. To check that the tests can fail, I removed the `state` comparison and then the verified-email check, one at a time: three tests failed each time, and all pass again with the code restored.
- **Slice 4 (suggestions):** the Gemini request follows the REST shape in Google's documentation (key in the `x-goog-api-key` header, text in `candidates[0].content.parts[0].text`) but has never been sent to Google. The first real call will show whether 5 seconds is enough: the model may "think" before answering, and a slow answer is treated as a failure and falls back to topic matching. The model name in this spec was `gemini-2.5-flash`; Google's deprecation page lists it with a shutdown date of 16 October 2026 (other copies of that page say no date is announced), so the default is now `gemini-3.5-flash`, still set by `MODEL_NAME`. Reasons from the model are cut to 140 characters and escaped in the page; group titles go to the model as data and the prompt tells it not to treat them as instructions, which reduces but does not remove prompt injection, so every id is re-checked in the database. To check the tests, I leaked the owner's name to the model, removed the time limit, and removed the id check, one at a time: each broke tests, and all pass with the code restored. The suggestions page needs the person to save topics first (the spec did not say where interests come from); a "Suggest groups" click is a POST so that a link or prefetch cannot spend model quota.
- **Slice 5 (MCP):** the three tools call `listOpenGroups`, `getGroup` and `joinGroup` in the service layer; a tool error uses the same sentence as the web app ("This group is full"), and an unknown tool name stays a protocol error (-32602). The token is an ordinary 7-day session: `npm run mcp:token -- you@example.com` signs in (password typed hidden, or piped) and prints it for `MCP_TOKEN`. People who only use Google have no password and cannot make a token this way. `join_group` has no user argument, and a test passes a `userId` to show it is ignored. Because the services are async, the Exercise 1 `mcp-server/server.js` was changed minimally (the handler is awaited and lines are handled one after another, so answers keep their order; the pool closes when input ends); the database is opened only on the first project tool call, so the Exercise 1 tools and `check.mjs` work without it. The tools and the change were the agent's proposal and were approved by the project owner on 2026-11-29. To check the tests, I made `join_group` trust a `userId` argument (1 test failed) and skipped the token check (2 failed). The first `issue-token.js` read an empty password from piped input; a test found it.
- **Slice 6 (study sessions, 2026-12-12):** the course describes this topic as groups for a course in which the owner plans study sessions and members see what is coming; the first version of this spec had left sessions out as a non-goal. They were added as migration `003`, `src/services/study-sessions.js`, a section on the group page, "Your next sessions" on the groups page, four `/api` routes and the MCP tool `upcoming_sessions` (approved by the project owner). Decisions: a time is typed and shown in Europe/Sofia time, because the server on Render runs in UTC; anyone signed in sees a group's sessions, like its description, so a student can decide whether to join; only the owner plans and cancels, checked in the service with the group's row locked. To check the tests, I removed the owner check and then the "time in the future" check: 2 tests failed each time; all pass with the code restored. Not built: reminders, recurring sessions, editing a session (cancel and plan again). The topic's "courses" entity is covered by groups and their topics.
- **Decision on account linking (2026-11-29):** local sign-up does not verify email ownership, so automatic linking by email let someone who registered `victim@example.com` with a password first keep access after the real owner signed in with Google (pre-account hijacking). The project owner chose to stop linking by email: AC-12 and AC-13 were rewritten, a signed-in user connects Google from a new Account page (`POST /auth/google/connect`; the signed `g_tx` cookie carries the user id and the callback checks it against the session), and migration `002` adds `UNIQUE (user_id, provider)`. To check the tests, I removed the same-session check and then put back the old automatic linking: 2 tests failed each time; all pass with the code restored. Remaining limit: if someone squats an email with a password, the real owner cannot use Google sign-in under that email, and there is no password reset (no emails are sent, see the non-goals).
- **Missed or open:** `server.js` is not loaded by any test, so the coverage number does not describe it. The tests need a running Postgres (`DATABASE_URL_TEST`); the CI workflow has none yet, so `npm test` fails there until a Postgres service is added to `.github/workflows/ci.yml`. Nothing has been checked in a browser at 380, 768 and 1280 px.
- **Focus ring:** changed from a light amber (2.15:1) to the ink colour after measuring it.
