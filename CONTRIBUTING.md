# Contributing to NovaCode

Thanks for taking the time. This page covers how to set up the project, what a good pull request looks like, and what we will not merge.

## Setup

Follow "Build from source" in the [README](README.md). Run the app with `pnpm tauri dev`. To try the agent without an API key, connect the "Scripted demo" provider in Settings › Providers and open the sample project from the welcome steps.

## Before you open a pull request

- Open an issue first for anything bigger than a small fix, so we can agree on the approach before you write the code.
- Keep each pull request to one change. Refactors go in their own pull request.
- Add or update tests for what you change. All of these must pass:

  ```sh
  pnpm test
  pnpm typecheck
  pnpm build
  cd src-tauri && cargo test && cargo clippy --all-targets -- -D warnings
  ```

- New user-facing text goes through `t()` and needs a Turkish string in `src/i18n/`. If you do not speak Turkish, say so in the pull request and we will add it.
- Write comments only where the code cannot explain itself: why something is done, a constraint, a workaround. Do not narrate what the next line does.

## Commit messages

Use a short subject in the imperative mood, at most 72 characters, with an optional scope: `fix(git): keep staged hunks after a rebase`. Put the reason in the body if it is not obvious.

## Security and secrets

- API keys and tokens belong in the system keychain through the existing commands in `src-tauri/src/secrets.rs`. Never write them to a file, a log or the settings store.
- Tests must not call real model providers, GitHub or any other outside service. Use the fixtures in `test-fixtures/`.
- Report vulnerabilities as described in [SECURITY.md](SECURITY.md), not in a public issue.

## Branding

NovaCode is independent. Do not use another product's name, logo or styling in the app, and do not add sign-in with consumer chat subscriptions.

## License

By contributing, you agree that your contribution is licensed under the [Apache License 2.0](LICENSE).
