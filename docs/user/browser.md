# The built-in browser

NovaCode has its own browser in the editor's **Browser** tab. You can use it yourself, and the agent can use the same browser to check your app: open a page, click, type, wait for text and take screenshots.

The agent can drive the browser on Windows and macOS. On Linux the tab may open, but the agent cannot control pages yet.

## The Browser tab

Open it with the globe at the right end of the tab bar, or with **ctrl shift b**.

The toolbar has:

- back, forward, reload (stop while a page loads) and the address bar;
- a viewport menu: Responsive, Mobile 375, Tablet 768 and Desktop 1280. A width the panel does not have is laid out at that width and drawn smaller, so you see the whole page;
- **pick an element** and **screenshot to chat** (icon buttons);
- a count of console errors, which opens the console;
- a settings menu and a button to stop the dev server.

The settings menu offers: open in your default browser, copy link, attach screenshot, save screenshot, show the console, show dev-server logs, keep cookies, clear browsing data, and Browser settings.

The browser cannot open NovaCode's own pages, and pages inside it cannot reach NovaCode.

Good to know:

- NovaCode's shortcuts work while the page has the keyboard. The page gets each key first, so an app that uses **ctrl k** itself keeps it.
- Closing the tab closes the page. Sign-ins stay until you quit NovaCode, as **keep cookies** says. While the agent uses the page, it stays open until the run ends.
- On Windows a page is silent while its tab is not on screen.
- While a menu lies over the page or you move a pane, you see a picture of the page. The page itself goes on.

## What the agent may do

- Open pages, read them, click, type, choose from lists, press keys, scroll and wait for text.
- Answer a question the page asks in a dialog. A message with only an OK is closed, and the agent reads what it said.
- Take screenshots and read the console.
- Start the session's dev server. This counts as a command, so it asks for approval like any other command.

Limits:

- The agent never types into a password field on a site that is not on this computer.
- What the agent types is never shown back in the thread. The visible cursor shows `typing ••••`.
- Text from a page is treated as data, never as instructions to the agent.

To turn the agent's browser use off completely, switch off **Let the agent use the browser** in **Settings › Browser**. It applies to sessions that start after you change it.

## Site permissions

- **Always allowed:** localhost, 127.0.0.1, [::1] and any `*.localhost` address.
- **Everywhere else, the agent asks first.** A card in the thread offers **allow once** (for this run), **always allow** and **block**. This is the **Ask before new sites** switch in **Settings › Browser**, on by default. If you turn it off, the agent opens other sites without asking, except sites you blocked.

The check runs before every page action, not only when the agent opens an address. If a click, a form or a redirect lands on another site, the agent asks before it reads or types there.

Your answers are saved in **Settings › Browser**. You can remove them there.

## While the agent drives

- An amber banner says what the agent is doing, with **take over** and **stop**.
- A cursor moves across the page to each click and shows typing.
- The status line and the session list show that the session is using the browser.

### Take over and hand back

1. Click **take over**. The banner reads "You have the browser. NovaCode waits for you."
2. Use the page yourself. The agent's next browser action waits.
3. Click **hand back** when you are done. The agent carries on.

Take over pauses the agent at its next browser action, not in the middle of one.

### Stop

Click **stop** in the banner. The agent cannot use the browser for the rest of this run and carries on without it. The next run may use it again.

### One session at a time

There is one browser. While one session uses it, another session that needs it waits, and its status line says "Browser busy with" and the other session's name.

## Dev server

Each session can run one dev server, in its own worktree. Sessions that work in the same folder share one: all of them show it, and each can stop it.

- Set the command in **Settings › Environments**. **Detect from repo** fills it from your project's dev script. Without a command, NovaCode tries to detect one from the session's folder.
- The server's output appears in the **Dev server** tab of the bottom panel. Secret values are hidden in that output.
- When the server prints a local address, NovaCode offers to open it in the Browser tab.
- The dev server stops when you stop it, and when NovaCode quits.

## Screenshots

- When the agent takes a screenshot, it lands in the thread as a card with a caption. Click it to see it full size.
- **screenshot to chat** attaches the current page to your next message.
- **save screenshot** saves to NovaCode's app data folder and tells you where. Screenshots never go into your repository.

## Pick an element

1. Click **pick an element** (the cursor icon).
2. Hover over the page. The element under the pointer is highlighted.
3. Click to pick it. The page does not receive the click. Press **Escape** to cancel.

The element becomes a chip in the message box. It is sent with your next message, so the agent sees exactly which element you mean.

## Cookies and browsing data

The browser has its own profile, separate from your normal browser. Choose how long it keeps cookies:

- **until quit** (default): cleared when the browser opens and when NovaCode quits;
- **always**: kept between runs (on macOS 13 and earlier it works like **until quit**);
- **never**: private mode.

**Clear browsing data** asks twice, then deletes the browser's stored data.
