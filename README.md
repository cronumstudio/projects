# Projects

Projects is project management with a **Gantt chart**: a project is broken into phases and
tasks with dates, linked by dependencies, scheduled with a critical path, and drawn on a chart
you change by dragging. It comes with a board, a dashboard and a public page per project, it is
an installable web app (PWA) for phones and desktops, and it has an **MCP server**, so an
assistant such as Claude can ask what to do next, why something can't start, or move a project
along. It is written in plain Node.js with no npm dependencies and no build step.

## Part of Cronum Work

Projects is one of the four modules of [Cronum Work](https://github.com/cronumstudio/work),
next to Tasks, Notes and Next. Inside Cronum Work it is mounted at `/projects/` and shares the
host's accounts and sign-in, database, notices, administration panel and MCP connection;
the links between a project's tasks and the other modules (a task in Tasks done together with
one here, the calendar, the daily summary) only exist there.

The code every module shares — database and migrations, sessions and accounts, the MCP
transport and its OAuth, push notices, uploads, the web kit — is
[suite-core](https://github.com/cronumstudio/suite-core), a git submodule in `server/suite`.

Projects still runs on its own, which is how it is developed and tested.

## Self-hosting

To self-host, run [Cronum Work](https://github.com/cronumstudio/work), which includes this
module. The `Dockerfile` and `docker-compose.dev.yml` in this repository are development tools
for working on Projects on its own, not a way to run it for real.

## Status

Projects is at version 0.x (the number is in `package.json` and `server/version.js`): its API,
its MCP tools and its configuration can still change between versions. Changes to the database
are numbered migrations that run when the server starts, and they only go forward: once a newer
version has migrated a database, an older version can't open it.

## What it does

- **Projects, phases and tasks.** Tasks break down into up to three levels; a phase takes its
  dates, state and progress from its parts. Tasks have dates, a priority, an assignee, a status
  (to do, in progress, waiting, done) and can be milestones. Rows are reorganised by dragging:
  changing their order or putting tasks inside others.
- **Dependencies and scheduling.** Four kinds (finish-to-start, start-to-start,
  finish-to-finish, start-to-finish) with lag; cycles are rejected; the critical path and slack
  are computed, conflicts are flagged, and "Reschedule" shows what it would move before moving
  it.
- **Gantt chart** with draggable bars (a phase takes its parts along), a today line, day, week
  and month scales, and the date in view while dragging. An overview puts every project on the
  same timeline.
- **The Next view**: what is pending across every project, grouped by urgency (overdue, blocked,
  for today, this week, later, no dates) and sorted by priority within each group.
- **Board (Kanban)**: the tasks without a breakdown as cards in one column per status, moved by
  dragging, with an optional limit of tasks per column.
- **Dashboard**: progress, a burndown rebuilt from the real history, the breakdown by state and
  the load per person.
- **Teams**: a project is shared by offering someone a place in its team, which they accept or
  decline; roles decide who manages, who edits and who only reads.
- **Photos and PDFs on tasks**, up to ten per task, those in the project's trash included.
  Photos are reduced in the browser before they are uploaded.
- **A public page per project**, turned on by its owner: a read-only roadmap (progress, target
  date, phases and their tasks) that anyone with the link can open, never notes, files or
  people. Turned off, the link stops working. A plan can allow embedding it in another website.
- **Archive and trash**: an archived project leaves the workspace but can be opened and brought
  back, and what is deleted goes to the project's trash first.
- **Live and offline**: changes made by someone else appear without reloading, and without a
  connection the app opens and shows what was last downloaded.
- **Notices on phones and desktops** (Web Push): a task assigned to you, a task you can start
  because what it depended on is finished, and a morning summary of what is due. On iPhone and
  iPad they only arrive with the app added to the home screen.
- **Five languages**: the interface comes in English, Spanish, French, German and Italian; each
  person picks theirs in Settings. What people write is never translated.
- **Accounts** come from suite-core: two-step verification for whoever turns it on, an activity
  log and an administration panel at `/admin`.

## Connecting an assistant (MCP)

The server is also a **remote MCP server** at `/mcp`. In Claude (or another MCP client), add a
custom connector with that URL: the client discovers the built-in OAuth, opens a window to sign
in and allow it, and gets its own tokens. Each connection shows in Settings → Your AI and can
be revoked on its own. `MCP_OAUTH=off` turns OAuth off and leaves only manual tokens, created in
Settings → Your AI (the value is shown once; the database keeps its hash). `/mcp-info` lists the
endpoint and the tools.

There are 17 tools (`server/mcp-tools.js`): `list_projects`, `get_project`, `create_project`,
`update_project`, `add_task`, `add_tasks`, `update_task`, `complete_task`, `delete_task`,
`add_dependency`, `remove_dependency`, `next_tasks`, `project_status`, `whats_blocking`,
`reschedule`, `list_people` and `share_project`. Inside Cronum Work they are part of Work's one
MCP server, with the `projects_` prefix. The three that make it worth asking instead of looking:

| Tool | What for |
| --- | --- |
| `next_tasks` | "What do I do now?": what is pending grouped by urgency, overdue and blocked first |
| `project_status` | "How is the refurbishment going?": progress, slip, risks, critical path and breakdown |
| `whats_blocking` | "Why can't I start the assembly?": the chain backwards to what has to be finished first |

Names can be said approximately ("the refurbishment" finds "Shop refurbishment"); when several
match, the tool returns the options instead of choosing. Names and dates in natural language
("tomorrow", "mañana", "demain", "morgen") are understood in English, Spanish, French and
German. Tools, parameters and results are in English; the assistant talks to the person in
their own language.

## Development

You need Node.js 24 or newer and git.

```bash
git clone --recurse-submodules https://github.com/cronumstudio/projects.git
cd projects
npm test
```

`server/suite` is a submodule: without `--recurse-submodules`, run
`git submodule update --init` after cloning (GitHub's *Download ZIP* leaves that folder empty).
There is nothing to install: `"dependencies": {}` stays empty, so there is no lockfile and
`npm ci` isn't needed. SQLite is `node:sqlite`, the server is `node:http`, cryptography is
`node:crypto`, and the browser loads native ES modules without a bundler.

### Running it

```bash
npm run dev
```

It starts on port 3457 with the user `admin` and the password `desarrollo`, and keeps its data
in `data-dev/`, which can be deleted at any time. `node scripts/as-module.js` runs Projects as a
module of a bare host at `/projects/`, the way Cronum Work does (see the script's header for its
variables).

### With Docker

```bash
cp .env.example .env    # optional: every value has a default
docker compose -f docker-compose.dev.yml up -d --build
```

The development compose mounts `server/`, `public/`, `scripts/` and `package.json` from this
folder into the container, so nothing is rebuilt for a change:

| What you changed | What to do |
| --- | --- |
| `public/` (web, styles, icons) | Reload the page |
| `server/` (API, MCP) | Nothing: with `HOT_RELOAD=true` the server restarts on its own (about 2 s) |
| `.env` | `docker compose -f docker-compose.dev.yml up -d` (the container is recreated) |
| `Dockerfile` or the compose file | `docker compose -f docker-compose.dev.yml up -d --build` |

Hot reload polls `server/` (suite-core included) every two seconds instead of using
`node --watch`: inotify doesn't reach the container when the code is edited over a network
share, and a few `stat` calls cost nothing. To see that it happened, `uptime` in `/health` goes
back to zero. The data is in `data/` (`DATA_PATH`), the database in `data/proyectos.db` and the
tasks' files in `data/uploads/`. Don't point `npm run dev` at the same `data/` while the
container is running: two processes on one SQLite file can corrupt it.

On the first start, without `ADMIN_PASSWORD`, the administrator's password is generated and
printed once in the log.

`scripts/data.js` exports and imports an account's data, or the whole install's, from the
command line (its header has the options).

### Tests

```bash
npm test
```

It runs the `node --test` files in `test/` and then `scripts/smoke-test.js`: a temporary
database, a port the OS gives, the real server, and checks of the app's behaviour
(authentication, isolation between users, permissions, the task tree with inherited dates,
dependencies and scheduling, the Gantt's geometry, the public page, the PWA's files, Projects as
a module of a host). It also runs the suite's checks of the texts (`npm run i18n`). No test
writes into the repository, and no test needs a network service or a secret. The Gantt's and
the board's geometry live in modules without DOM (`gantt-model.js`, `board-model.js`,
`tree-model.js`), so they are tested from Node directly.

### Benchmarks (optional)

Not part of `npm test`, for measuring a change:

- `node scripts/measure-queries.js`: SQL statements and milliseconds of the heavy reads, on a
  large synthetic install in a temporary database.
- `node scripts/measure-usage.js`: the same for what a host's user list in `/admin` asks
  Projects about every account.
- `node scripts/drop-bytes.mjs <checkout> <label> <port>`: what a drop on the Gantt costs on the
  wire.
- `node scripts/gantt-drop-bench.mjs <checkout> <label> <port> [touch]`: drops and drags in a
  real browser over the DevTools protocol. It needs Edge or Chrome: set `EDGE` to the browser's
  executable (the default is Edge's usual path on Windows).

The last two keep their data (and the browser profile) in `BENCH_DIR`, the system's temp folder
by default.

## Configuration

Environment variables describe one install; `server/suite.config.js` describes the product (its
id, languages, modules and what a plan may limit). These matter when developing Projects on its
own:

| Variable | Default | What for |
| --- | --- | --- |
| `PORT` | `3457` | Listening port |
| `HOST` | `0.0.0.0` | Interface to listen on |
| `BASE_URL` | `http://localhost:PORT` | Public URL; turns on `Secure` cookies if it is https |
| `DATA_DIR` | `./data` | Folder of the database and uploads (`/data` inside the container) |
| `ADMIN_USER` / `ADMIN_PASSWORD` | `admin` / random | First administrator (first start only); without a password, one is generated and printed once in the log |
| `SESSION_SECRET` | generated | Signs the session identifiers; empty, it is generated and kept in the database |
| `SECURE_COOKIES` | from `BASE_URL` | Forces `Secure` cookies on or off |
| `TZ` | `UTC` | Time zone for "today", due dates and the hour of the daily summary |
| `DEFAULT_LANGUAGE` | `en` | `en`, `es`, `fr`, `de` or `it`: the language of notices for someone whose language the server doesn't know yet |
| `DIGEST_HOUR` | `8` | Hour from which the daily summary of due dates goes out (never after 21) |
| `HOT_RELOAD` | off (`true` in the compose) | Restart when `server/` changes |
| `PLANS` / `DEFAULT_PLAN` | empty | Plan catalog: empty, nothing is limited; `cronum-work` names the hosted suite's, or a JSON of your own |
| `MCP_OAUTH` | on | `off` leaves only manual MCP tokens |
| `SIGNUP` | `admin` | Who creates accounts: `admin`, `invite` or `open` |
| `MAIL_PROVIDER` | `log` | Outgoing mail; with `log` it only goes to the server's log |

Only for the compose file: `HOST_PORT` (published port, `3457`) and `DATA_PATH` and
`PROJECT_PATH` (host folders to mount, `./data` and `.`). Only for the container: `PUID`/`PGID`
(owner of the data folder, when the container can't write to it). The development compose
passes on to the container the variables in `.env.example`; to try another one there (`SIGNUP`,
`MCP_OAUTH`, `MAIL_PROVIDER`…), add it to the compose file's `environment`. The keys for Web
Push are generated on the first start and kept in the database. The variables every app of the
suite shares (sign-in providers, mail, trusted proxies and more) are listed in suite-core's
[CONVENTIONS.md, section 5](https://github.com/cronumstudio/suite-core/blob/main/CONVENTIONS.md#5-configuration).

## How the code is organised

```
docker-entrypoint.sh  fixes the permissions of /data and drops privileges
server/
  index.js         the server: suite-core's createApp with what module.js gives
  module.js        createModule(): pages, routes, MCP, data and timers, for index.js and for a host
  suite.config.js  Projects as a product for suite-core: id, languages, modules, plan features
  platform.js      creates suite-core's services from that file and the environment, or joins a host's
  migrations.js    the schema as numbered migrations (the suite's own run after them)
  db.js, auth.js   the database, sessions and tokens (suite-core's), and access checks
  store.js         domain logic: permissions, inherited dates and states, links with other modules
  schedule.js      dependencies, critical path and rescheduling (pure)
  team.js          a project's team: members, offers and roles
  stats.js         what feeds the dashboard, burndown included
  events.js        live notices over SSE
  mcp.js           what is Projects' own in the MCP (instructions, errors); the transport is suite-core's
  mcp-tools.js     the tools an assistant sees
  resolve.js       "the refurbishment" → the project it means
  notices.js       what the notices say and to whom, in each recipient's language
  attachments.js   photos and PDFs on tasks (storing and serving them is suite-core's)
  public-page.js   a project's public page: its link, and what anyone with it sees
  portable.js      what Projects' data is, for copies of an account or of the whole install
  cards.js         what Projects shows of a task or a project to the other modules of Cronum Work
  calendar.js, day.js, whose.js   Cronum Work's calendar and daily summary
  api.js           REST API
  suite/           suite-core (git submodule)
public/
  index.html, sw.js, manifest.webmanifest, css/, icons/
  shared.html, js/shared-page.js, css/shared.css   a project's public page
  i18n/            one catalog per language: en, es, fr, de, it
  js/              the app: main.js, store.js, views.js, gantt.js and gantt-model.js, board.js,
                   dashboard.js, overview.js, row-drag.js and tree-model.js, among others
scripts/           dev.js, as-module.js, data.js, smoke-test.js and the benchmarks
test/              node --test files
```

The app icons in `public/icons/` are Cronum Studio's own artwork and brand files, not under the
AGPL: see [License](#license) and [NOTICE.md](NOTICE.md).

## Languages

The interface comes in English (the base), Spanish, French, German and Italian, and each person
chooses theirs in Settings (`Automatic` follows the browser). The rules are the same in every
app of the suite
([suite-core's `CONVENTIONS.md`](https://github.com/cronumstudio/suite-core/blob/main/CONVENTIONS.md),
section 1).

- **English is the base.** The other languages are translations of the English text, written
  to the same register as the suite's own catalogs (`server/suite/i18n/`). No `TODO`
  placeholders, ever.
- **No visible text in the code or the HTML.** Everything a person reads comes from the
  catalogs: in the browser through `t('key', { vars })` from the kit, in `index.html` through
  `data-i18n="key"` and `data-i18n-attr="aria-label:key;title:key"`, and on the server through
  `translator(lang)` (`server/i18n.js`). Use a static key string in `t('…')` so the checker can
  find it; for a value picked from a map, write the full keys in the map.
- **Catalogs are flat files of dotted keys**, one per language in `public/i18n/`
  (`gantt.zoom.week`). A value is a text with `{placeholders}` or a plural object
  (`{ "one": "…", "other": "…" }`, plus exact forms such as `"=0"`) picked with the `n`
  variable. A key missing in a language shows the English one. The suite's own catalogs are
  merged underneath, and Projects' text wins when it gives one.
- **A new key goes into every catalog**, with the same placeholders and plural forms. The tests
  fail if one language misses a key.
- **The API answers error codes, not sentences.** `badRequest('field_too_long', { field:
  'title', max: 200 })` is sent as `{ "error": "field_too_long", "field": "title", "max": 200 }`,
  and the browser writes the sentence from `errors.<code>` and `fields.<field>`. Reuse the
  suite's codes before inventing one; where the browser can't write the sentence (what an
  assistant reads in an MCP error), the server does, with `errorSentence()`.
- **Dates and numbers are written by `Intl`**, in the chosen language. Never a hand-written
  array of names, and never a date built by concatenating pieces.
- **Where the language comes from.** `prefs.lang` is `auto` or a language code, saved through
  `PATCH /api/me`. On the server, `languageFor(req, user)` takes the saved choice, then
  `Accept-Language`, then the language the person's browser last resolved, then the account's
  locale, then `DEFAULT_LANGUAGE`. That is what writes each recipient's push notice, the daily
  summary and the OAuth consent screen.
- **A new file** in `public/js/` or `public/i18n/` goes into `shell` in `public/sw.js` too, or
  the app will not start offline; raise the cache name there (`version`) so installed apps pick
  it up.

```bash
npm run i18n    # node server/suite/tools/i18n.mjs app .
```

## Security model

What Projects adds on top of suite-core's accounts, sessions, tokens and brute-force brake:

- **Authorisation on every request.** Whoever doesn't take part in a project gets a 404, not a
  403: they have no reason to find out it exists.
- **Attachments** are typed by their content (images and PDFs, never SVG), stored outside
  `public/`, and served with `nosniff` only to the people in the project of their task.
- **The public page** shows a project's progress, dates, phases and tasks, never notes, files,
  people or other projects; `test/public-page.test.js` says what must never be in its answer.
  It is the one page another site may frame, and only when the owner's plan allows embedding.
- **No raw HTML in the client**: text is rendered with `textContent`, so a project called
  `<script>…` shows up literally like that.
- **Parameterised queries**, and no code execution (`child_process`, `eval`, `Function`).
- **The container doesn't run as root**, and the development compose mounts the code
  read-only.

There is no encryption at rest: whoever can read the data folder reads the database and the
attachments. To report a vulnerability, see the security policy below.

## Contributing

Contributions are welcome. Read the organisation's
[contributing guide](https://github.com/cronumstudio/.github/blob/main/CONTRIBUTING.md) first.
Pull requests can only be merged once their authors have signed the
[Contributor License Agreement](https://github.com/cronumstudio/.github/blob/main/CLA.md); the
CLA bot asks for it on the pull request. Please report security problems privately, as the
[security policy](https://github.com/cronumstudio/.github/blob/main/SECURITY.md) explains, never
in a public issue.

A change that touches what every module shares (accounts, sessions, MCP transport, web kit)
belongs in [suite-core](https://github.com/cronumstudio/suite-core); one that is about how the
modules work together belongs in [Cronum Work](https://github.com/cronumstudio/work).

## License

Copyright (C) 2026 Martin Andersen (Cronum Studio).

The code of Projects is free software: you can use, study, change and share it under the
GNU Affero General Public License, version 3 only (AGPL-3.0-only), as published by the Free
Software Foundation. The full text is in [LICENSE](LICENSE). It comes without any warranty and
without liability for damages, to the extent the law allows (sections 15 and 16 of the licence).

In short, if you share it, changed or not, the licence asks you to pass it on under the same terms
with its source code; and if you run a changed version for other people over a network, to offer
them the source code of that version (section 13). The licence itself is what counts.

This repository includes no third-party code, icons or fonts; what the interface shares with
the other modules comes from suite-core, with its notices ([THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)).

**Names and logos.** The AGPL covers the code, not Cronum Studio's names and logos. As
[NOTICE.md](NOTICE.md) sets out under section 7 of the licence, it grants no trademark rights in
them, and a version that you change and make available to others needs its own name and logos. The
app icons in `public/icons/` aren't under the AGPL either: keep them in unmodified copies, and
replace them in a changed version that you make available to others. How you may use the names and
logos is explained in our
[trademark policy](https://github.com/cronumstudio/.github/blob/main/TRADEMARKS.md). Other product
names mentioned here are trademarks of their respective owners.

Contributions are accepted under the
[Contributor License Agreement](https://github.com/cronumstudio/.github/blob/main/CLA.md).
