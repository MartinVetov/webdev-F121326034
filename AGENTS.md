# Instructions for the agent

Read this file at the start of every session. Keep it short and correct; update it when the project changes.

## Project
Study Groups: students create and join study groups for a subject, and get group suggestions from a model (with a rule-based fallback). Server-rendered Node.js/Express app over PostgreSQL, plus an MCP server over the same data. See `SPEC.md` for goals, non-goals and acceptance criteria.

## Commands
<!-- Keep these exact and working. They are the planned scripts; update this block if package.json changes. -->
- Install: `npm install`
- Run: `npm start` (needs `DATABASE_URL`; runs pending migrations first)
- Test: `npm test` (needs `DATABASE_URL_TEST`, a separate empty Postgres database)
- Coverage: `npm run coverage` (100% of `src/services/`, 80% of `src/`, branches counted)
- MCP server: `npm run mcp` (needs `MCP_TOKEN` and `DATABASE_URL`)

## Conventions
- Language: JavaScript (CommonJS, Node 22). No TypeScript, no build step. UI text is English.
- Layout: `src/routes/` HTTP handlers, `src/services/` rules and transactions, `src/data/` SQL (the only place with SQL), `src/integrations/` third-party providers (`gemini.js`), `src/views/` EJS templates, `public/` CSS (design tokens in `public/tokens.css`) and browser JS, `migrations/` numbered SQL files (`001_init.sql`, `002_...`), `test/`, `mcp-server/`.
- Files are `kebab-case.js`; one service per concept (`groups.js`, `memberships.js`, `auth.js`, `suggestions.js`).
- Rules live in services. A service throws an `AppError` with a `code` (`not_found`, `forbidden`, `conflict`, `invalid`, `unauthenticated`); the route handler maps it to a status (404, 403, 409, 400, 401). The MCP server maps the same codes to a tool result with `isError: true`.
- Errors shown to people are one readable sentence ("This group is full"), never a stack trace or a raw JSON body.
- SQL is always parameterised (`$1, $2`), never built by joining strings. Multi-step writes run in one transaction.
- Every schema change is a new numbered migration. Never edit one that has run.
- Secrets come from environment variables only (see `.env.example`).

## Layers
<!-- Fill in the file or folder for each layer. -->
Requests arrive two ways and both end in the same place:

- HTTP route handler → service → data access → database
- MCP tool → **the same service** → data access → database

A route handler reads the request and turns a result into a status code. A service holds the
rules and knows nothing about HTTP or about MCP. Only the data layer writes SQL. An MCP tool
that talks to the database directly is a second, unguarded way into your data: never add one.

## The model feature
<!-- Provider, env var, and the call site. -->
- The provider is named in exactly one file: `src/integrations/gemini.js` (env vars `GEMINI_API_KEY`, `MODEL_NAME`). `src/services/suggestions.js` receives a client object as an argument and never imports the provider.
- The timeout is 5 seconds. The fallback is ranking open groups by topics shared with the user.
- Only topic names and groups' id, title, topics and free places are sent to the model: never an email or a display name.
- The key comes from an environment variable and is never committed or logged.
- Every call has a timeout and a deterministic fallback, so the app still works when the provider is down or rate-limited.
- The model's output is re-checked against real data before anything is saved or shown.
- Tests never call the provider: they pass in a fake client.

## The MCP server
<!-- Where it lives and how it authenticates. -->
- Lives in `mcp-server/`, grew out of Exercise 1.
- Every tool calls a service function; none touches the data layer or the database directly.
- It carries a user, and enforces exactly the same authorization rules as the HTTP API.
- Authenticates with `MCP_TOKEN`, a session token made by `npm run mcp:token -- you@example.com`; tools never accept a user id.
- Adding a tool means adding a row to the table in `SPEC.md` too.

## Tests and coverage
- Every acceptance criterion in `SPEC.md` has an id like `AC-3`, and a test whose title contains that id.
- The coverage gate runs in CI: 100% of the service layer, 80% overall.
- A test is evidence. Changing a test so the code passes destroys the evidence.

## Always ask before
- deleting files or folders
- editing a migration that has already run
- installing or removing dependencies
- pushing, tagging or changing CI
- anything that touches secrets or `.env`
- changing an authentication or authorization rule
- adding, renaming or removing an MCP tool
- changing a coverage threshold
- sending user data to a third-party model

## Never
- commit secrets, passwords, API keys or an OAuth client secret
- weaken or delete a test to make it pass
- lower a coverage threshold or switch off a CI job to make the build green
- add an MCP tool that reaches past the service layer
- log a prompt that contains somebody's personal data
