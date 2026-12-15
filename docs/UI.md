# UI checklist

<!-- Exercise 4 hands this in. Tick an item only when you have checked it, and replace
     the "how I checked" line with what you actually did. An unticked box is not a
     failure: it is a gap you then write into READINESS.md. A ticked box you cannot
     demonstrate at the defence is worse than an unticked one. -->

"Modern" is not a style. It is a short list of things a user notices when they are
missing: the screen tells you what is happening, you can get through it with a keyboard,
the text is readable, and nothing jumps around while it loads.

## Layout and typography

- [x] **One spacing scale and one type scale.** Sizes come from a small set of design tokens, not from numbers typed where they were needed.
  - how I checked: `public/tokens.css` defines the spacing, type, radius and colour tokens and `public/styles.css` uses them (`var(--space-*)`, `var(--target-min)`). On 2026-11-19 I searched `styles.css` for `px`: the only raw values are 1 to 3 px borders and outlines and the 1 px visually-hidden box.
- [x] **Responsive at 380, 768 and 1280 pixels wide.** No horizontal scrollbar, no text running under another element.
  - how I checked: headless Chrome 153 over the DevTools protocol, 6 screens (sign in, sign up, groups, one group, new group, suggestions) at the 3 widths = 18 pages: `scrollWidth` equals the viewport width on all 18 and no element ends past the right edge. The test data had a 75-character title with no spaces and a 61-character title; both wrap. Screenshots in `docs/screens/`.
- [x] **Nothing jumps while the page loads.** Images and cards reserve their space before their content arrives.
  - how I checked: in Chrome at 380 px, a `layout-shift` PerformanceObserver (buffered, 1.2 s after load) reported a cumulative layout shift of 0 on all 6 screens. The pages have no images and no web fonts (system font stack), and the CSS is in the `<head>`.

## The four states, on every screen

A screen that only handles "it worked" is a screen that lies to the user on the day it matters.

- [x] **Loading.** Something tells the user the app is working, within about 100 ms.
  - how I checked: headless Chrome, 2026-11-20: clicking "Join this group" changed the button to "Joining…", disabled it and set `aria-busy` 4 ms after the click (measured in the page). Screenshot `docs/screens/state-loading-join.png`. Every form button has a `data-busy-label`.
- [x] **Empty.** The screen says what this list is for and what to do next, instead of showing nothing.
  - how I checked: signed in as a new user with no groups: the groups page says "No open study groups yet", "Groups with a free place show up here. Start the first one." and has a "Create a group" button (`state-empty-and-welcome.png`).
- [x] **Error.** A sentence a person can read. Never a raw JSON body, never a stack trace, never just "Error".
  - how I checked: three cases in Chrome: wrong password shows "Wrong email or password" in a `role=alert` line on the sign-in page; an unknown URL shows "Something went wrong / That page does not exist."; joining a group that filled up while the page was open shows "This group is full". None contained JSON or a stack trace (`state-error-404.png`, `state-error-full-group.png`).
- [x] **Success.** The user can see that what they did took effect, without reloading the page to find out.
  - how I checked: after joining a group the page shows "You joined this group." in a `role=status` line, the button becomes "Leave this group" and the places read "2 of 2 places taken (0 free)" without a manual reload (`state-success-joined.png`).

## Keyboard and accessibility

- [x] **The main flow works with the keyboard alone.** Sign in, do the core action, sign out, without touching the mouse.
  - how I checked: in Chrome I used only Tab, typing and Enter (no mouse events): sign in (email, password, Enter), reached the group link in the list and opened it, reached "Join this group" and pressed Enter, then reached "Sign out" and pressed Enter and landed on the sign-in page with "You have signed out." Creating a group by keyboard was not part of this run.
- [x] **The focused element is visible.** A `:focus-visible` outline that is not switched off.
  - how I checked: pressed Tab 8 times on `/groups` in Chrome: every focused element (skip link, nav links, sign-out, filter input and button) matched `:focus-visible` and had a solid 3 px outline in `#1a1f2b`.
- [x] **Text contrast is at least 4.5:1.** Name the tool you measured with.
  - how I checked: `test/contrast.test.js` computes the WCAG 2.x ratio (relative-luminance formula) for every text/background pair the styles use, reading the colours straight from `public/tokens.css`, and fails below 4.5:1 for text and 3:1 for borders and focus. After the 2026-12-08 redesign the lowest text pair is muted on page at 6.34:1, buttons are 7.52:1, and the input border is 3.08:1.
- [x] **Every input has a label** a screen reader reads, not just placeholder text.
  - how I checked: in Chrome at 380 px on all 6 screens, every visible `input`, `select` and `textarea` has an associated `<label>` (checked with `element.labels`); none relies on a placeholder.
- [x] **The page has a correct `<title>` and `lang`.**
  - how I checked: in Chrome on all 6 screens: `<html lang="en">` and a title of the form "Page · Study Groups" (for example "Sign in · Study Groups").
- [x] **Touch targets are at least 44 pixels.**
  - how I checked: in Chrome at 380 px on all 6 screens I listed every link, button, input and summary with its height. The skip link was 40 px; it is now 44 (`min-height: var(--target-min)`) and no target is under 44 px.

## The model feature

- [x] **It shows that it is thinking.** A model call is slow and a free service may have been asleep; a frozen button is the worst possible answer.
  - how I checked: with a fake model that takes 2.5 s, a real mouse click on "Suggest groups" and a screenshot 600 ms later shows the button as "Asking for suggestions…" and disabled (`state-model-thinking.png`). Not tried with the real Gemini, whose answer time is unknown.
- [x] **It shows when it failed,** and the rest of the screen still works.
  - how I checked: with a fake model that throws a 429 error, the page still showed the suggestion list with the label "Suggested by topic match", no error box, and the navigation worked (`state-model-fallback.png`). Not tried with the real Gemini.
- [x] **The user can tell the model's suggestion from a fact.** It is labelled as a suggestion, not presented as data the app knows.
  - how I checked: with the fake model working, each card carries "Suggested by AI" and the model's reason; the fallback cards carry "Suggested by topic match" (`state-model-ai.png`, `state-model-fallback.png`).
  - changed 2026-12-15: the label is now shown once above the list instead of on every card, and the note that the AI did not answer is a quiet grey line with an "i" mark instead of a yellow warning box, because the topic match is still a useful answer, not an error (`suggestions-quiet-fallback.png`).

## Messages and form errors (2026-12-15)

- [x] **No browser pop-ups for form errors.** With JavaScript on, forms are checked by the page itself: each problem is written under its field in the page's words ("Enter your email address"), the field gets a red border and `aria-invalid`, the error is linked with `aria-describedby`, and the cursor goes to the first one. The error goes away as soon as the field is fixed. Without JavaScript the browser's own checks still apply, and the server checks everything again in any case.
  - how I checked: headless Chrome, empty sign-up form: three messages, focus on Name, the button did not switch to "Creating…" (`form-inline-errors.png`). A server error ("Places must be from 2 to 50") is shown under its field in the same way; only errors that are about no single field (wrong password) stay as a box above the form.
- [x] **Confirmations do not push the page down.** "Session planned." and the like appear as a small toast in the bottom corner, read out by screen readers (`role="status"`), with a close button; they go by themselves after 6 seconds and stay while the mouse or keyboard is on them. No animation when the system asks for reduced motion. The "Welcome to Study Groups." banner after sign-up is gone: landing on the groups list says enough.
  - how I checked: headless Chrome, planned a 50-minute session through the form: the toast showed at the bottom right and was gone after 6.6 s (`toast.png`). The `step="15"` on the length field was removed, so 50 minutes is no longer rejected by the browser.

## Decisions

- [x] **Dark mode, or a written decision not to have one.**
  - what I decided and why: no dark mode in this version (decided 2026-11-29). The colour pairs in `public/tokens.css` were measured for one light theme; a dark theme would need every pair measured again, and the time is better spent on the deployment. `public/tokens.css` declares `color-scheme: light`, so the browser does not half-darken form controls for people who use a dark system theme. Adding it later means a `prefers-color-scheme: dark` block that overrides the colour tokens.

## Evidence

Screenshots retaken with headless Chrome on 2026-12-08 after the redesign (first taken 2026-11-19), with test data (a long title, a title with no spaces):

![Groups at 380 px](screens/groups-380.png)
![Groups at 768 px](screens/groups-768.png)
![Groups at 1280 px](screens/groups-1280.png)
![One group at 380 px](screens/group-380.png)
![Sign in at 380 px](screens/signin-380.png)
![Suggestions at 380 px](screens/suggestions-380.png)

More screenshots from 2026-11-20 (the four states, the model feature thinking and falling back):

![Empty list and welcome notice](screens/state-empty-and-welcome.png)
![Loading: button after a click](screens/state-loading-join.png)
![Success after joining](screens/state-success-joined.png)
![Error: the group filled up](screens/state-error-full-group.png)
![Error: unknown page](screens/state-error-404.png)
![Model thinking](screens/state-model-thinking.png)
![Model answer, labelled](screens/state-model-ai.png)
![Model failed, fallback](screens/state-model-fallback.png)

Study sessions (added 2026-12-12), checked in Chrome at 380 and 1280 px as owner and as member: no overflow, no target under 44 px, every field labelled, and a session planned through the real form appears in time order with "Session planned.":

![Group page with sessions, as the owner](screens/sessions-owner-1280.png)
![Your next sessions on a phone](screens/sessions-member-380.png)

Usability fixes (2026-12-15), checked in Chrome at 380 px: after a form error the cursor is in the field the error is about, which is marked `aria-invalid`, has a red border and is described by the error sentence (and its hint); leaving a group and cancelling a session ask first (a second button inside a `<details>`, no browser dialog); error pages say what happened ("Page not found", "You cannot do that"); the site has an icon. Tested in `test/forms.web.test.js`.

![The field with the error has the cursor](screens/invalid-field-380.png)
![Leaving asks first](screens/confirm-leave-380.png)

All checks used a fake model, not Gemini. Only dark mode is left unticked: it needs a decision from the project owner.

<!-- Screenshots of at least the four states of one screen, and of the model feature
     thinking and failing. A link to them is enough; they do not have to be in the repo. -->
