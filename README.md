<div align="center">

<img src="public/brand/vaubango.png" alt="Vauban GO logo" width="96">

# Vauban GO

A participatory map of the Vauban-Esquermes neighbourhood in Lille.<br>
People mark places and say how they feel there: how pleasant, how busy, and what they notice.

[Open the live app](https://vaubango.netlify.app) · [Quick start](#quick-start-local-mode) · [Use your own database](#use-your-own-database) · [AI assistant](#ai-assistant-optional)

![Vite](https://img.shields.io/badge/Vite-5-646CFF?logo=vite&logoColor=white)
![MapLibre](https://img.shields.io/badge/MapLibre_GL-4-396CB2?logo=maplibre&logoColor=white)
![Supabase](https://img.shields.io/badge/Supabase-PostGIS-3FCF8E?logo=supabase&logoColor=white)
![Python](https://img.shields.io/badge/Assistant-FastAPI-009688?logo=fastapi&logoColor=white)
![Netlify](https://img.shields.io/badge/Hosted_on-Netlify-00C7B7?logo=netlify&logoColor=white)

</div>

<table>
  <tr>
    <td align="center"><img src="docs/images/map.png" width="200" alt="Map with report squares and a pop-up"><br><sub>The map</sub></td>
    <td align="center"><img src="docs/images/report.png" width="200" alt="Choosing how to report a place"><br><sub>Report a place</sub></td>
    <td align="center"><img src="docs/images/time-machine.png" width="200" alt="Time machine with a date and an hour slider"><br><sub>Time machine</sub></td>
    <td align="center"><img src="docs/images/tour.png" width="200" alt="Guided tour"><br><sub>Guided tour</sub></td>
  </tr>
</table>

<p align="center"><img src="docs/images/chat.png" width="640" alt="The AI assistant answering a question and highlighting places on the map"><br><sub>Ask the map (AI assistant)</sub></p>

Vauban GO is a student project at JUNIA for NextGenMobility, a research project on how young people get around the city. The app is phone-first, in French by default with an English switch, and needs no account. The public version runs at [vaubango.netlify.app](https://vaubango.netlify.app).

## Contents

- [Features](#features)
- [How it works](#how-it-works)
- [Quick start (local mode)](#quick-start-local-mode)
- [Local mode or database mode](#local-mode-or-database-mode)
- [Use your own database](#use-your-own-database)
- [AI assistant (optional)](#ai-assistant-optional)
- [Admin view](#admin-view)
- [Map data](#map-data)
- [Deploy](#deploy)
- [Privacy](#privacy)
- [Project structure](#project-structure)
- [Commands](#commands)
- [Troubleshooting](#troubleshooting)
- [More documentation](#more-documentation)

## Features

| | |
|---|---|
| Three topics | Safety (Unpleasant, Neutral, Pleasant and what you notice), Crowd (Quiet, Moderate, Very busy) and Spots (an emoji on a place) |
| Two ways to report | "I am here now" uses your GPS. "I remember a place" lets you drop a pin and say when it was |
| Grouped public map | Reports are shown as 50 m squares, never one by one. A pop-up gives the date and time of the latest report |
| Still there? | Anyone can answer Yes or No on a pop-up. A No hides the older reports of that place |
| Time machine | Pick a date and an hour range to see the map as it was |
| 3D view and map layers | Buildings with heights, trees, street lamps, crossings, traffic lights, benches, bus stops and parking, from the city's GIS data |
| AI assistant | Ask "which places feel unpleasant at night?" and it answers from the public data, then highlights the places |
| Admin view | Delete reports and draw blocked areas where nobody can report |
| Guided tour | A short tour on first visit, in French or English |

## How it works

```mermaid
flowchart LR
    phone["Phone or browser<br/>Vite + MapLibre"]
    netlify["Netlify<br/>the website + map layers"]
    db[("Supabase<br/>PostgreSQL + PostGIS")]
    local[("Local mode<br/>browser storage")]
    agent["AI assistant<br/>Python, FastAPI"]
    llm["LLM API<br/>Groq by default"]

    netlify -->|page and map layers| phone
    phone -->|reports in, squares out| db
    phone -.->|no database set| local
    phone -->|chat question| agent
    agent -->|public squares only| db
    agent -->|tool calling| llm
```

The map layers come from QGIS shapefiles that a script turns into small GeoJSON files (see [Map data](#map-data)).

## Quick start (local mode)

You need [Node.js](https://nodejs.org) 20 or newer and [Git](https://git-scm.com).

```bash
git clone https://github.com/Borshon1017/vauban-cim-app.git
cd vauban-cim-app
npm install
npm run dev
```

Open the address it prints (usually http://localhost:5173). To try it on your phone, open the "Network" address while the phone is on the same Wi-Fi.

That's all. With no config file the app starts in local mode, with demo reports already on the map.

## Local mode or database mode

By default the app downloaded from GitHub runs in local mode. It switches to your database as soon as the config file holds a database address and key.

| | Local mode (default) | Database mode |
|---|---|---|
| When | No `.env` file, or the database lines are empty | `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` are filled in |
| Where reports go | Your browser only (IndexedDB) | Your Supabase database |
| Who sees them | Only you, on this browser | Everyone who opens the app |
| Demo data | Built in, dated from the start of data collection to today | Optional SQL file |
| Account needed | None | A free Supabase account |

In database mode you can still switch back to local mode in Settings. Settings also lets you export, import and reset the local data as one JSON file ([format](docs/local-data-format.md)).

### The config file

Everything you can change lives in one file, `.env`, at the root of the project. Make it from the example:

```bash
cp .env.example .env
```

```ini
# 1. Database (Supabase): leave empty to stay in local mode
VITE_SUPABASE_URL=https://your-project-id.supabase.co
VITE_SUPABASE_ANON_KEY=your-anon-key

# 2. AI assistant (optional)
LLM_API_KEY=your-groq-key
VITE_AGENT_URL=http://localhost:8000
```

Restart `npm run dev` after you change it. The file is in `.gitignore`, so your keys stay on your computer.

Two rules:

- Use the Supabase anon (publishable) key only. Never the service_role or secret key: anything starting with `VITE_` ends up in the public website.
- That is also why the AI key is called `LLM_API_KEY` and not `VITE_...`: only the assistant server reads it.

## Use your own database

About 10 minutes, all in the browser.

1. Create a free project on [supabase.com](https://supabase.com). Pick an EU region and keep the database password somewhere safe.
2. Turn on anonymous sign-ins: Authentication → Sign In / Providers → Allow anonymous sign-ins.
3. Open the SQL Editor. For each file below, paste its content and click Run, in this order:

   | Order | File | What it does |
   |---|---|---|
   | 1 | [`supabase/01_schema.sql`](supabase/01_schema.sql) | Tables, privacy rules and the functions the app calls |
   | 2 | [`supabase/02_study_area.sql`](supabase/02_study_area.sql) | The Vauban-Esquermes boundary. Reports outside it are refused |
   | 3 | [`supabase/11_neutral_spots.sql`](supabase/11_neutral_spots.sql) | Neutral item names and the emoji list for Spots |
   | 4 | [`supabase/12_feeling_slider.sql`](supabase/12_feeling_slider.sql) | The current Safety questions |
   | 5 | [`supabase/13_emoji_allow_all.sql`](supabase/13_emoji_allow_all.sql) | The full emoji list for Spots |
   | 6 | [`supabase/14_admin.sql`](supabase/14_admin.sql) | Admin view and blocked areas (see [Admin view](#admin-view)) |
   | 7 | [`supabase/15_time_machine_votes.sql`](supabase/15_time_machine_votes.sql) | Time machine and "Still there?" votes |

   All of them are safe to run again. The other files in `supabase/` are helpers you run only when needed: [`05_moderate_comments.sql`](supabase/05_moderate_comments.sql) to review comments, [`16_demo_presentation.sql`](supabase/16_demo_presentation.sql) to add demo reports for a presentation.

4. Copy the Project URL and the anon key from Project Settings → API.
5. Paste them into `.env` (see [The config file](#the-config-file)) and restart `npm run dev`. New reports now go to your database.

If many phones will use the app on the same Wi-Fi (a class, a presentation), raise the anonymous sign-in limit under Authentication → Rate Limits, or people get blocked.

> [!TIP]
> Demo reports added with `16_demo_presentation.sql` show on the public map. Remove them afterwards with
> `delete from private.feedback where is_demo and consent_version = 'demo';` and the same line for `private.obstacles`.

## AI assistant (optional)

The chat button opens an assistant that answers questions about the neighbourhood from the public map data and highlights the places it talks about. It is a small Python server in [`agent/`](agent/) that calls an LLM with tool calling. By default it uses Groq's free tier (`openai/gpt-oss-120b`).

1. Get a free key at [console.groq.com/keys](https://console.groq.com/keys).
2. Put it in `.env` as `LLM_API_KEY`, and set `VITE_AGENT_URL=http://localhost:8000`.
3. Install [uv](https://docs.astral.sh/uv/) (`brew install uv` on a Mac, or see its site) and start the assistant in a second terminal:

   ```bash
   cd agent
   uv sync
   uv run uvicorn vauban_agent.api:app --port 8000
   ```

4. Restart `npm run dev`. The chat button appears at the top of the map.

The assistant reads the same `.env` as the app. It reads the report squares from the Supabase database, so in local mode it can answer about the map layers (lamps, crossings, bus stops) but not about the reports. Visitors can also paste their own AI key in Settings → AI assistant.

Other providers (Mistral, Cerebras, OpenAI, OpenRouter), limits and tests are described in [`agent/README.md`](agent/README.md). Advanced settings go in `agent/.env` ([example](agent/.env.example)).

## Admin view

The admin view lets the team delete single reports and draw blocked areas, for example a private courtyard where nobody should report. It needs database mode.

1. In Supabase, create the admin account: Authentication → Users → Add user, with an email and a password, and tick Auto confirm.
2. Open [`supabase/14_admin.sql`](supabase/14_admin.sql), replace `YOUR_ADMIN_EMAIL@example.com` with that email, and run it.
3. In the app, type `/adminview` in the search box and press Enter, then log in.

Drawing a blocked area deletes the reports already inside it, and new reports there are refused.

## Map data

The layers in `public/data/` (buildings, trees, lamps, crossings, traffic lights, benches, bus stops, parking) are already in the repo, so you only need this step to rebuild them from new GIS files.

They come from QGIS shapefiles that are too big for GitHub (about 280 MB). The script reprojects them to WGS84, keeps only Vauban and the few columns the map needs, and writes small GeoJSON files.

1. Get the shapefile export from the team. In this project's case it was `vauban_webdata.zip`.
2. Unzip it next to the project folder, so you have:

   ```
   your-folder/
   ├── vauban-cim-app/      this repo
   └── Vauban_Webdata/      the .shp, .dbf and .prj files
   ```

3. Run:

   ```bash
   npm run data
   ```

   It prints one line per layer, for example `buildings  4164 features  1116 KB`.

If the folder is somewhere else, run `VAUBAN_DATA=/path/to/Vauban_Webdata npm run data`. The step-by-step guide is in [docs/HOW-THE-DATA-PIPELINE-WORKS.md](docs/HOW-THE-DATA-PIPELINE-WORKS.md).

## Deploy

### The website (Netlify)

The app is hosted on Netlify at [vaubango.netlify.app](https://vaubango.netlify.app).

1. On Netlify: Add new site → Import an existing project → pick this GitHub repo.
2. The build command and output folder are already in [`netlify.toml`](netlify.toml), so leave them as they are.
3. Under Site configuration → Environment variables, add `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` and, if you run the assistant, `VITE_AGENT_URL`.
4. Deploy. Each push to GitHub then deploys again.

Without the two Supabase variables the deployed site also runs in local mode.

For a quick one-off without Git: fill in `.env`, run `npm run build` and drag the `dist` folder onto [app.netlify.com/drop](https://app.netlify.com/drop).

### The assistant

The assistant runs as a Docker container (see [`agent/Dockerfile`](agent/Dockerfile)). Ours runs on Google Cloud Run, built with [`cloudbuild.agent.yaml`](cloudbuild.agent.yaml). On the server, set `LLM_API_KEY`, `SUPABASE_URL`, `SUPABASE_ANON_KEY` and `ALLOWED_ORIGINS` (the website's address) as environment variables.

## Privacy

- Reports sit in a `private` schema that the public API can't read.
- The app can only write through two checked functions. They verify the consent, the study area, the answers and a limit of 20 reports an hour.
- The public map shows 50 m squares, never single reports or exact positions. Spots are rounded to 10 m.
- Free-text comments reach the map only after the team approves them.
- No name, email or phone number is collected. A random ID in the browser links one person's reports so spam can be spotted.
- The assistant only sees the same public squares as the map.

The rules can be changed in SQL, for example:

```sql
update private.settings set value = 5   where key = 'k_threshold';    -- a square needs 5 different people
update private.settings set value = 100 where key = 'grid_m';         -- 100 m squares instead of 50 m
update private.settings set value = 1   where key = 'map_today_only'; -- the map shows only today's reports
```

If you change the consent or privacy text, raise `CONSENT_VERSION` in `src/main.js` so everyone is asked again. Changes to the questionnaires over time are listed in [docs/RESEARCH-NOTES.md](docs/RESEARCH-NOTES.md).

## Project structure

```
vauban-cim-app/
├── index.html            the page
├── src/                  the app: map, reports, translations (i18n.js), local database (localdb.js)
├── public/
│   ├── data/             map layers (GeoJSON) and the local demo data (demo-db.json)
│   └── brand/            logos
├── supabase/             SQL files for the database
├── agent/                the AI assistant (Python, FastAPI, tests)
├── tools/                map data script, emoji list, tutorial video recorder
├── docs/                 guides, screenshots, diagrams
├── .env.example          the config file template
└── netlify.toml          Netlify build settings
```

## Commands

| Command | What it does |
|---|---|
| `npm install` | Install the app's libraries (once) |
| `npm run dev` | Start the app on your computer |
| `npm run build` | Build the website into `dist/` |
| `npm run preview` | Serve the built website to check it |
| `npm run data` | Rebuild the map layers from the shapefiles |
| `npm run video` | Record the tutorial video from the running app |
| `cd agent && uv run pytest -q` | Run the assistant's tests (no key needed) |

## Troubleshooting

| Problem | Fix |
|---|---|
| The app still shows demo data after I filled in `.env` | Restart `npm run dev`. Then check Settings: the source switch may be on local |
| "I am here now" finds no position on a phone | Phones only give GPS over HTTPS, not on a `http://192.168...` address. Test it on the deployed site, or use "I remember a place" |
| Reports are refused with "outside the Vauban area" | The point is outside the boundary from `02_study_area.sql` |
| Sign-in errors when many people test at once | Raise the anonymous sign-in limit in Supabase → Authentication → Rate Limits |
| No chat button | `VITE_AGENT_URL` is empty, or `npm run dev` was not restarted |
| The chat says the assistant is not answering | The assistant server is not running, or `LLM_API_KEY` is missing |

## More documentation

- [docs/HOW-THE-DATA-PIPELINE-WORKS.md](docs/HOW-THE-DATA-PIPELINE-WORKS.md): from shapefiles to map layers, for beginners
- [docs/MAP-DATA-AND-API.md](docs/MAP-DATA-AND-API.md): the 3D rules and the database calls
- [docs/local-data-format.md](docs/local-data-format.md): the JSON format of local mode
- [docs/RESEARCH-NOTES.md](docs/RESEARCH-NOTES.md): questionnaire changes, for the people analysing the data
- [agent/README.md](agent/README.md): how the assistant works, its tools, tests and evaluations

---

<div align="center">
<img src="public/brand/junia.png" alt="JUNIA" height="40"><br>
<sub>A student project at JUNIA, Lille, for the NextGenMobility research project.</sub>
</div>
