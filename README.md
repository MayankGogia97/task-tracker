# Task Tracker for Obsidian

Count how often you do things. Task Tracker adds a small calendar popup to Obsidian where you log how many times you did each task on each day, plus full-page views for stats, graphs and notes. It works on desktop and on mobile, and all of your data stays in your vault.

> **Status:** personal project, in daily use. It is not published to the Obsidian community plugin store, so it is installed manually (see [Install](#install)).

<!--
Add screenshots here, for example:
![Calendar popup](docs/images/popup.png)
![Stats page](docs/images/stats.png)
![Graph page](docs/images/graph.png)
-->

## Contents

- [Features](#features)
- [Install](#install)
- [Using it](#using-it)
- [How the numbers are calculated](#how-the-numbers-are-calculated)
- [Data and sync](#data-and-sync)
- [Development](#development)
- [Project structure](#project-structure)
- [Troubleshooting](#troubleshooting)
- [License](#license)

## Features

### Calendar popup

- A compact month calendar that opens beside the ribbon icon (centred on mobile). Click the year or the month to jump with a year or month picker.
- Any number of tasks, each with its own colour. Add, rename, recolour and delete tasks from the popup itself. Deleting asks you to type `Delete <task name>`, and a deleted task's history stays in the data files.
- Log counts with the `+` and `-` buttons, by clicking the number and typing, or by scrolling over it.
- Count changes are drafts. Click outside the popup to save them, or press `Esc` to discard them. Undo the last 5 changes with the Undo link or `Ctrl/Cmd+Z`. A burst of scrolling counts as one step.
- Day markers show what happened on each day: a dot for a count, a ring for a note, and a dot inside a ring for both.
- A multi-select task filter, shared by every page. With exactly one task selected, the dots turn into a bubble heatmap, where the size of each bubble is the count relative to the month's busiest day.
- Two size presets, **Compact** (default) and **Comfortable**. On desktop you can also drag the popup's right, top and bottom edges to resize it, and a reset button restores the default. Your size is remembered per device.

### Notes

- One Markdown note per task per day, edited in place with a live preview that floats beside the popup while you type.
- Save with the check button, `Ctrl/Cmd+Enter`, or by clicking away. Discard with the red X or `Esc`.
- Hover a day (or press and hold on mobile) to preview its notes.
- A **Notes** page lists every note, newest first, grouped by month and day, with period tabs, search, in-place editing, and an action that opens a note's day on the calendar.

### Stats page

- Tabs for **All**, **Week**, **Month** and **Year**, with arrows to move between periods. The arrows stop at your first entry and at the current period.
- One card per task (or a table, with an animated grid/table toggle): total, days active, averages per day, week and month, the busiest day, week and month with every tie shown, and daily and weekly streaks.
- Averages are shown to one decimal, and the exact value appears on hover or press-and-hold. Hovering a streak shows the date ranges of your longest streaks.
- Tied dates are links that open that day on the calendar.

### Graph page

- One shared chart with a line (or bars) per selected task, by day, week, month or year, over a range you choose, with arrows to move the window back in time.
- Options: straight or smooth lines, **Normalize** (each task scaled to its own busiest period), and markers for days with notes.
- **Milestones**: dotted lines where a task's running total passes each multiple of a number you pick (100 by default). Click a line to open the day it was reached.
- Zoom with `Ctrl/Cmd+scroll`, a trackpad pinch, the zoom buttons, or a pinch on mobile. The zoom keeps the point under your cursor fixed, and it never zooms out past the full window. Drag to move once zoomed.
- Hover (or tap on mobile) for a tooltip with each task's value. Click a point to open that day on the calendar.
- Chart changes are animated, and you can export the chart as PNG or SVG into a `Task Tracker exports` folder in your vault.

### Everything is remembered

Tabs, periods, search text, filters, toggles and graph options are saved between sessions. A period that is the current one is stored as "follow today", so a page left on "this month" never goes stale.

## Install

There is no release yet, so install from source.

1. Clone the repo and build it (see [Development](#development)):

    ```bash
    git clone https://github.com/YOUR-USERNAME/YOUR-REPO.git
    cd YOUR-REPO
    npm install
    npm run build
    ```

2. Copy these three files into `<your vault>/.obsidian/plugins/<plugin-id>/`, where `<plugin-id>` is the `id` in `manifest.json`:
    - `main.js`
    - `manifest.json`
    - `styles.css`

3. In Obsidian, go to **Settings → Community plugins**, turn off Restricted mode, click the refresh icon, and enable the plugin.

**Android and other devices:** the plugin works on mobile (`isDesktopOnly` is `false`). Get the same three files into the vault's plugin folder with whatever syncs your vault, make sure hidden folders are included, and fully restart Obsidian on the device after the files arrive.

> **Keep the plugin `id` unique.** If it matches a plugin in the community store, "Check for updates" can replace your copy with the store's.

## Using it

| Action              | Desktop                                                                                        | Mobile                              |
| ------------------- | ---------------------------------------------------------------------------------------------- | ----------------------------------- |
| Open the calendar   | Ribbon icon, or the **Open Task Tracker** command                                              | Ribbon menu, or the command palette |
| Open other pages    | Header buttons in the popup, or the **Open stats**, **Open notes** and **Open graph** commands | Header buttons in the popup         |
| Save changes        | Click outside the popup                                                                        | Tap outside the popup               |
| Discard changes     | `Esc` or the Discard link                                                                      | The Discard link                    |
| Undo a count change | Undo link or `Ctrl/Cmd+Z`                                                                      | Undo link                           |
| Save a note         | Check button or `Ctrl/Cmd+Enter`                                                               | Check button                        |
| Zoom the graph      | `Ctrl/Cmd+scroll`, trackpad pinch, or buttons                                                  | Pinch                               |
| See a tooltip       | Hover                                                                                          | Press and hold (tap on the graph)   |

**Settings** (Settings → Task Tracker):

| Setting        | Options                          |
| -------------- | -------------------------------- |
| Week starts on | Monday (default) or Sunday       |
| Calendar size  | Compact (default) or Comfortable |

## How the numbers are calculated

- **Dates** are local `YYYY-MM-DD` days, so something logged at 11 pm stays on that day.
- **The averaging window** for a period runs from the later of the period's start and the task's first entry, to the earlier of the period's end and today. The current week or month divides by the days so far, and days before a task's first entry never pull its average down.
- **Per week and per month** averages never divide by less than one whole week or month, so a short window shows the plain total rather than a projection. Each comes in an "all periods" and an "active periods only" version.
- **Streaks** count consecutive days (or weeks) with at least one completion. A streak is still alive if you haven't logged today yet but did yesterday (or last week).
- **Maxes** list every tied day, week or month, not just one.
- **Tasks are independent.** Counts of different tasks are never added together.
- **Task start dates** are tracked per task and move earlier if you later log older days.

## Data and sync

Your counts and notes are plain JSON files, kept in a hidden folder inside `.obsidian` (outside the plugin's own folder, so reinstalling the plugin never touches them). The folder name is set by `NEW_FOLDER_NAME` in `src/storage.ts`.

```text
.obsidian/
├── <data folder>/
│   ├── 2026-10.json          counts for one month
│   ├── notes-2026-10.json    notes for one month
│   └── ...
└── plugins/<plugin-id>/
    ├── main.js               the built plugin
    ├── manifest.json
    ├── styles.css
    └── data.json             settings and the task list
```

```jsonc
// 2026-10.json
{ "version": 1, "entries": [{ "taskId": "lx3k9a", "date": "2026-10-24", "count": 3 }] }

// notes-2026-10.json
{ "version": 1, "notes": [{ "taskId": "lx3k9a", "date": "2026-10-24", "text": "Felt strong", "updatedAt": 1793000000000 }] }
```

- **No network access and no telemetry.** Nothing leaves your vault. Chart exports are written to a `Task Tracker exports` folder in the vault.
- Task IDs, not names, link counts to tasks, so renaming a task never touches its history.
- One file per month keeps sync conflicts small. A shared in-memory cache is cleared each time a view opens, so changes synced from another device show up.
- Syncing is up to you. If you sync with a tool that mirrors folders, make sure it includes `.obsidian`. `data.json` is last write wins, so avoid editing tasks on two devices at once between syncs.
- Updating the plugin only replaces the three code files. Your data and `data.json` are never overwritten.

## Development

**Requirements:** Node.js (LTS) and an Obsidian vault to test in. Use a separate test vault while developing.

```bash
npm install
npm run dev     # rebuild main.js on every save
npm run build   # type-check and produce a production main.js
```

The repo lives **outside** any vault. You build here and copy the built files into a vault, so Obsidian never loads a half-built plugin from a vault.

`deploy.mjs` does the copy. Set your vault paths at the top of the file (forward slashes, even on Windows):

```bash
npm run deploy:test            # build, then copy to the test vault
node deploy.mjs test --watch   # copy after every rebuild (run alongside npm run dev)
npm run deploy:main            # build, then copy to your real vault
```

The target names and npm script names come from `deploy.mjs` and `package.json`. The script only copies `main.js`, `manifest.json` and `styles.css`, so `data.json` and your data folder are never touched. For the test vault it also writes a `.hotreload` marker, so the community **Hot Reload** plugin reloads the plugin after each copy.

Handy extras:

```bash
node find-unused-css.mjs   # lists tt- CSS classes that no file in src/ uses (read-only)
```

**Releasing an update:** bump `version` in `manifest.json`, deploy to the test vault and try it against a copy of your real data, then deploy to your real vault. Keep data changes additive (new fields get defaults in `loadSettings`) so old data always loads.

**Debugging on Android:** connect the phone by USB and use `chrome://inspect` on the desktop to see the console.

## Project structure

```text
.
├── manifest.json            plugin id, name, version, minAppVersion
├── styles.css               all styling (classes are prefixed tt-)
├── deploy.mjs               copies the built files into a vault
├── find-unused-css.mjs      finds CSS classes nothing uses
├── esbuild.config.mjs       bundler config (from the sample plugin)
└── src/
    ├── main.ts              plugin entry: settings, commands, ribbon icon, opening pages
    ├── types.ts             data shapes and default settings
    ├── storage.ts           reads and writes the monthly JSON files, with a shared cache
    ├── stats.ts             pure functions: periods, averages, maxes, streaks, buckets
    ├── view.ts              the calendar popup
    ├── stats-view.ts        the Stats page
    ├── graph-view.ts        the Graph page (hand-drawn SVG, zoom, export)
    ├── notes-view.ts        the Notes page
    ├── notes.ts             note helpers and the shared "notes" icon
    ├── filter.ts            the task filter dropdown shared by every page
    ├── tooltip.ts           themed hover and press-and-hold tooltips
    ├── keys.ts              Ctrl/Cmd+Enter handling that wins over Obsidian's own hotkey
    ├── size.ts              per-device popup size (browser storage)
    └── settings.ts          the settings tab
```

Design notes:

- The stats functions in `stats.ts` have no Obsidian code in them, so they are easy to reason about and test.
- The graph is plain SVG with no chart library, so it follows your theme and is included in exports.
- Everything uses Obsidian theme variables, so it works with any theme in light or dark mode.
- It avoids Node and Electron APIs, so the same code runs on desktop and mobile.

## Troubleshooting

| Problem                                          | Likely cause and fix                                                                                                     |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| My changes don't show up                         | `npm run dev` only rebuilds in the repo. Copy the built files into the vault (use `deploy.mjs`), then reload the plugin. |
| The calendar is empty but my data exists         | The plugin is looking in a different data folder. Check `NEW_FOLDER_NAME` in `src/storage.ts`.                           |
| The plugin vanished or became a different plugin | Its `id` matches a store plugin. Give it a unique `id` and rename the plugin folder to match.                            |
| It works on desktop but not on my phone          | Check that the sync includes hidden folders, that `main.js` finished syncing, and fully restart Obsidian on the phone.   |
| A build error about possibly `undefined` values  | `noUncheckedIndexedAccess` is on. Add a fallback such as `?? default` to array lookups.                                  |
| The graph or popup looks broken after a change   | Check the developer console (`Ctrl+Shift+I`) for the first red error.                                                    |

## License

<!-- Choose a license and add a LICENSE file, then name it here. -->

No license has been chosen yet.
