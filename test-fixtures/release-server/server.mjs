#!/usr/bin/env node
// Local update feed and crash-report endpoint for release checks, on 127.0.0.1 only.
// Usage: node test-fixtures/release-server/server.mjs <dir> [port=4330]. <dir> holds
// update.exe, update.exe.sig and version.txt; /bad/latest.json serves a wrong signature.

import { readFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";

const dir = process.argv[2];
const port = Number(process.argv[3] ?? 4330);
if (!dir) {
  console.error("usage: server.mjs <dir> [port]");
  process.exit(2);
}
const reports = [];

const feed = (bad) => {
  const version = readFileSync(path.join(dir, "version.txt"), "utf8").trim();
  let signature = readFileSync(path.join(dir, "update.exe.sig"), "utf8").trim();
  if (bad) signature = readFileSync(path.join(dir, "other.sig"), "utf8").trim();
  return {
    version,
    notes: "Test update from the local fixture.",
    pub_date: new Date().toISOString(),
    platforms: { "windows-x86_64": { signature, url: `http://127.0.0.1:${port}/update.exe` } },
  };
};

http
  .createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    try {
      if (req.method === "GET" && /^\/(stable|beta|bad)\/latest\.json$/.test(u.pathname)) {
        const body = JSON.stringify(feed(u.pathname.startsWith("/bad")));
        return res.writeHead(200, { "content-type": "application/json" }).end(body);
      }
      if (req.method === "GET" && u.pathname === "/update.exe") {
        return res.writeHead(200, { "content-type": "application/octet-stream" }).end(readFileSync(path.join(dir, "update.exe")));
      }
      if (req.method === "POST" && u.pathname === "/reports") {
        let b = "";
        req.on("data", (d) => (b += d));
        req.on("end", () => {
          reports.push(b);
          res.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}');
        });
        return;
      }
      if (req.method === "GET" && u.pathname === "/reports") {
        return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ count: reports.length, reports: reports.map((r) => JSON.parse(r)) }));
      }
      res.writeHead(404).end();
    } catch (e) {
      res.writeHead(500).end(String(e));
    }
  })
  .listen(port, "127.0.0.1", () => console.log(`release fixture on http://127.0.0.1:${port}`));
