# The project map

NovaCode keeps a map of your project: what each file does, which files use it, and the notes you and the agent saved about it. The agent gets the part that fits your message, so it searches less. You can look at the whole map in the **Map** tab.

The map is made on your computer, without a model. Nothing is written into your project. Files that usually hold keys, such as `.env` or private keys, are left out.

## Open it

- Press **alt m**.
- Click the map button at the right end of the tab bar, or the one above the file list.
- Click the sky above the chat. Every star there is a file of the project.

## Read it

Each dot is a file. Folders are circles around their files, and a line means that one file uses another. The colors show what happened in this session:

| On the map | Meaning |
| --- | --- |
| changed | the agent edited or wrote the file |
| opened | the agent read it |
| told to the agent | it was part of a message, but the agent did not open it |
| has a note | a note is saved about it |
| A, B, C | another open session changed it |

Below the map is the agent's route: its steps in order. Click a step to see the map as it was then, or replay the route.

## Move around

| Do this | To |
| --- | --- |
| hold and drag | move the map |
| scroll | zoom in and out |
| ctrl and scroll | zoom faster |
| shift and scroll | move sideways |
| alt and scroll | move up and down |
| click | open the file's card |
| double click | open the file in the editor, or go back to the whole map |
| arrow keys | go to the next file, and enter keeps its card open |
| esc | go one step back |

The list **controls** on the map shows all of them, also the three below.

- **shift and click** several files to write one note for all of them.
- **ctrl and click** a file to send it with your message, or to leave it out.
- **alt and click** a file to see what a change to it can break.

## What a change can break

**alt and click** a file. Files marked 1 use it, files marked 2 use one of those, and so on. Files marked T are tests that use it directly. **run its tests** puts a message in the chat box that asks the agent to run them.

## Notes

A note tells the agent something it cannot see in the code: why a file is the way it is, or what not to touch. Click a file, then **add note**. Notes about the whole project are under **notes** on the map.

The agent gets a note when a message is about that file. When the file changes a lot after the note was written, the note says so. Notes are memories, so you also find them in **Settings › Memory**.

## When two sessions meet

If this session and another open one change the same file, or files that use each other, the map marks the place. Git merges different files without a conflict, but the code can still break. **tell the agent** puts a message in the chat box that asks it to check.

## What goes with a message

Above the chat box you see what goes along, for example "5 files, 2 notes". Open it to leave files out, or choose **send without the map** for one message. To turn it off for good, use **Send the project map with messages** in the agent settings.
