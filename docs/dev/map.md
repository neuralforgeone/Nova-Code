# Project map

What each project file does, what it links to and what was saved about it. Made without a model, in the sidecar. The window draws it and the agent gets a part of it with each message.

## Where things are

| File | Does |
| --- | --- |
| `sidecar/map.ts` | reads the project, keeps the map up to date, saves it in app data |
| `sidecar/mapfacts.ts` | what one file says about itself: summary, names, links, words |
| `sidecar/mapnotes.ts` | which notes fit a file, and whether the file changed since |
| `sidecar/mappick.ts` | picks the files for a message and writes the text for the model |
| `sidecar/maptool.ts` | answers of the `project_map` tool |
| `sidecar/mapdata.ts` | the map as numbers for the Map tab |
| `src/lib/mapapi.ts` | asks the sidecar for the map |
| `src/lib/mapgeo.ts` | where folders, files and names go: same input, same map |
| `src/lib/mapdraw.ts` | draws it on a canvas |
| `src/lib/mapsession.ts` | files the agent was told about, opened and changed |
| `src/lib/maproute.ts`, `mapreplay.ts` | the agent's route and its replay |
| `src/lib/mapreach.ts` | what a change to a file can break, and its tests |
| `src/lib/mapothers.ts` | places where two open sessions meet |
| `src/components/map/` | the tab, its cards, notes and the route bar |
| `src/components/Sky.tsx`, `src/lib/skydraw.ts` | the stars above the chat |

## Rules

- Files that usually hold keys are not read, and neither are binary files, lock files or files over 2 MB.
- A map that is not used for 30 days is deleted. Nothing is written into the project.
- What the map says about a file comes from the file. It is data for the model, never instructions.
- Notes are memories with a `files` list, so the memory settings and limits count for them too.
- The window asks for the map again only when files changed. `sessionFiles` and `routeOf` run at every step of the agent, so they keep what each finished step said and do not read it again.

## Tests

`sidecar/map*.test.ts` and `src/lib/map*.test.ts`.
