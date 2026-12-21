# Contributing to Keelfleet

Thanks for helping. Bug reports, ideas, docs fixes and code are all welcome, and you don't need to be an expert in AI agents to help.

## Ways to help

- **Report a bug**: open an issue with the *Bug report* template. Say which agent CLI and version you used, and what you saw.
- **Suggest a feature**: open an issue with the *Feature request* template. Describe the problem before the solution.
- **Add an engine**: support for another agent CLI is usually a few lines in `lib/engines.js` plus a test. Open an issue first if the CLI needs anything unusual.
- **Improve the docs**: the README is the manual. If something confused you, it will confuse others.
- **Pick an issue**: issues labelled `good first issue` are small and well described.

## Set up

```bash
git clone https://github.com/<you>/keelfleet.git
cd keelfleet
npm install
npm test        # unit tests and the end-to-end suite, three to four minutes
npm start       # run Keelfleet locally
```

You need Node.js 22 or newer and git. The tests use a fake agent CLI (`test/fake-engine.js`), so you don't need Claude Code, Codex or Gemini installed to work on Keelfleet. To try your change against a real CLI, run Keelfleet with a separate data folder so it doesn't touch your own state:

```bash
KEELFLEET_DATA=/tmp/keelfleet-dev KEELFLEET_PORT=4778 npm start
```

### What the tests need

- **Chrome or Chromium** for the browser tests (set `CHROME_PATH` if it isn't found).
- **`ps` and `lsof`**, and a system that allows **Unix sockets**, for some server tests.
- **`bubblewrap`** for the sandbox tests on Linux; macOS needs nothing extra.

A test that lacks one of these is skipped, with the reason. In CI it fails instead.

| Command | Runs |
| --- | --- |
| `npm run test:unit` | Unit and server tests, the sandbox tests included |
| `npm run test:browser` | The dashboard in a real browser |
| `npm run test:sandbox` | Only the sandbox tests |

Some regression tests carry historical IDs from the pre-release security review.

## How the code is organized

- `server.js`: starts the server, and has the crew API, the websocket and closing. The rest of the server is in `lib/server-*.js`, one file per subject; the first lines of each say what it does.
- `public/app.js` and `public/app-*.js`: the dashboard, as ordinary scripts that share their top-level names. `index.html` gives their order: `app.js` comes last.
- `lib/*.js`: small pure modules with no I/O where possible (risk, roles, status, heartbeat, Captain commands, tree, models and others). Several are shared with the browser: they are UMD modules served at `/<name>.js`.
- `public/`: the dashboard. Plain HTML, CSS and JavaScript, no build step and no framework.
- `bin/crew`: the command agents run to talk to Keelfleet.
- `skills/defaults/`: the skills each role starts with; `defaults.json` says who gets which. See below.
- `test/`: one `*.test.js` per module, plus `keelfleet.test.js`, which starts a real server and drives it over HTTP and WebSocket.

## Making a change

1. Open an issue or comment on one first for anything bigger than a small fix, so we can agree on the approach.
2. Branch from `main`. Nobody pushes to `main` directly.
3. Keep the change focused. Put logic in a pure module in `lib/` where you can, and test it there.
4. Add tests: a unit test for the logic, and an end-to-end test in `test/keelfleet.test.js` if the change touches the API or the agent lifecycle.
5. Run `npm test` (unit, server and browser tests; the browser tests need Chrome or Chromium). Every test must pass. If you changed the install steps, the dependencies or how the server starts, also run `npm run install-check`: it follows the README's steps in a temporary folder and needs port 4777 to be free (or set `KEELFLEET_PORT`).
6. Open a pull request and fill in the template. Screenshots help for UI changes.

## Before it is merged

Every pull request needs both:

- **Passing checks**: **CI** (tests on Linux, and on macOS for release tags, with the oldest supported and the current LTS Node, and a secret scan) and **Install check** (the README's install steps on clean machines).
- **A review by the repository owner** (see `.github/CODEOWNERS`).

If the secret scan fails, treat the key as leaked: revoke it first, then take it out of the branch. If it is a made-up value in a test, change it to something plainly fake, like `FAKE-TEST-TOKEN`, and add the finding's exact fingerprint (`<commit>:<file>:<rule>:<line>`) to `.gitleaksignore`, because the scan also reads past commits.

## Releasing (maintainers)

Before the repository or a fork of it goes public, run `scripts/prelaunch-check.sh`. It needs [gitleaks](https://github.com/gitleaks/gitleaks), searches the whole history, and lists private files, personal paths and personal addresses. It changes nothing.

Update `version` in `package.json` through a pull request. Once it is merged, tag that commit on `main` with the same version and push the tag (`git tag v1.2.3 && git push origin v1.2.3`). The release workflow runs every check and then publishes the release with its notes.

## Guidelines

- **No new dependencies** without discussing it in an issue first. Keelfleet stays small and easy to audit.
- **No build step.** The front end is served as written.
- **Never handle credentials.** Keelfleet uses each CLI's own sign-in, and must not ask for, store or log API keys.
- **Keep it local.** Keelfleet binds to localhost and adds no network calls of its own, except fetching a public skill the user asks to import.
- **Write for everyone.** UI text and docs use plain words. The Simple view is for people who don't write code.
- **Accessible by default.** Controls work from the keyboard, have labels, and respect reduced motion.
- **Default skills are code.** Write them yourself, under 150 lines, with no installs and no network, and matching what `crew` and the reviews really do. An idea or text from an MIT or Apache-2.0 skill needs credit, its license notice and the commit it came from. Never copy source-available skills, such as the document skills in anthropics/skills.
- Match the surrounding code style: two-space indent, semicolons, single quotes, small functions.

## Commit messages

Write a short summary line in the imperative ("Add Aider engine"), then a body that explains what changed and why.

## Code of conduct

Be kind and assume good intent. Critique code, not people. Harassment or personal attacks of any kind are not tolerated, and maintainers may remove comments or contributors that break this rule.

## License

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
