# nova-api

Notes for coding agents working in this sample.

- The sign-in service is Rust with no dependencies: `src/login.rs`, `src/routes.rs`, `src/users.rs`.
- Run `cargo test` before you say a change works. Tests live in `tests/`.
- `npm run dev` serves the sign-in page from `web/server.mjs` for browser checks.
- Keep route handlers small; put new logic in its own module.
