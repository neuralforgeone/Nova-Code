# Security policy

NovaCode runs AI agents that can edit files and run commands on your computer, so we take security reports seriously.

## Reporting a vulnerability

Please do not open a public issue. Use GitHub's private reporting instead: open the Security tab of this repository and click "Report a vulnerability".

Include what you found, how to reproduce it, and what an attacker could do with it. We will confirm we received the report and keep you updated while we work on a fix.

## What counts

Examples of what we want to hear about:

- A way for a web page in the built-in browser to reach NovaCode's internal commands.
- An agent action that skips the approval mode or a role's tool limits.
- An API key, token or secret written to disk, a log, a crash report or the chat.
- Project files (`AGENTS.md`, `.nova/mcp.json`, `.nova/hooks.json`) taking effect before the user trusts the project.
- An update that installs without a valid signature.

## Supported versions

NovaCode is at 0.1. Fixes go into the latest version only.
