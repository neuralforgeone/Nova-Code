// nova-api's dev server: a tiny sign-in page for NovaCode's browser tests.
// No dependencies. `npm run dev` (or `node web/server.mjs`); PORT picks the port.
// Test user (the same as src/users.rs tests): ada@example.com / correct horse.
import http from "node:http";
import { readFileSync } from "node:fs";

const PORT = Number(process.env.PORT ?? 4317);
const USERS = { "ada@example.com": "correct horse" };

const page = (title, body) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · nova-api</title>
<style>
  body{font:16px/1.5 system-ui,sans-serif;background:#f4f2ee;color:#1d1b18;display:grid;place-items:center;min-height:100vh;margin:0}
  *{box-sizing:border-box}
  main{background:#fff;border:1px solid #ddd8cf;border-radius:10px;padding:28px 32px;width:min(340px,90vw);box-shadow:0 8px 30px #0001}
  h1{font-size:20px;margin:0 0 16px}
  label{display:block;font-size:13px;color:#5d574e;margin:12px 0 4px}
  input{width:100%;box-sizing:border-box;padding:9px 10px;border:1px solid #cfc8bc;border-radius:6px;font:inherit}
  button{margin-top:18px;width:100%;padding:10px;border:0;border-radius:6px;background:#e8a33c;color:#1d1b18;font:600 15px system-ui;cursor:pointer}
  .err{color:#b3261e;font-size:14px;margin:10px 0 0}
  .ok{color:#1b6e3a}
</style></head><body><main>${body}</main></body></html>`;

const form = (error = "") =>
  page(
    "Sign in",
    `<h1>Sign in to nova-api</h1>
<form method="post" action="/login">
  <label for="email">Email</label><input id="email" name="email" type="email" autocomplete="username" required>
  <label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password" required>
  <button type="submit">Sign in</button>
  ${error ? `<p class="err" role="alert">${error}</p>` : ""}
</form>
<script>console.log("nova-api: login page ready");${error ? 'console.warn("nova-api: sign-in refused");' : ""}</script>`,
  );

http
  .createServer((req, res) => {
    const url = new URL(req.url ?? "/", `http://localhost:${PORT}`);
    console.log(`${req.method} ${url.pathname}`);
    if (url.pathname === "/") {
      res.writeHead(302, { location: "/login" });
      return res.end();
    }
    if (url.pathname === "/ipc-probe") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      return res.end(readFileSync(new URL("./ipc-probe.html", import.meta.url)));
    }
    if (url.pathname === "/login" && req.method === "GET") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      return res.end(form());
    }
    if (url.pathname === "/login" && req.method === "POST") {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const f = new URLSearchParams(body);
        const email = (f.get("email") ?? "").trim().toLowerCase();
        const ok = USERS[email] !== undefined && USERS[email] === f.get("password");
        res.writeHead(ok ? 200 : 401, { "content-type": "text/html; charset=utf-8" });
        res.end(ok ? page("Signed in", `<h1 class="ok">Signed in</h1><p>Welcome back, ${email}.</p><p><a href="/login">Sign out</a></p>`) : form("Wrong email or password."));
      });
      return;
    }
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found");
  })
  .listen(PORT, "127.0.0.1", () => console.log(`nova-api web: listening on http://127.0.0.1:${PORT}`));
