# Agent Contract

Rules for any AI agent or LLM driven automation working in this repository. Humans should read it too, since most of it is just the engineering standard.

Read [docs/CONTEXT_MAP.md](docs/CONTEXT_MAP.md) first. It tells you which file owns which question, so you do not infer what is already written down.

## 1. Before writing code

1. There must be a task in Table R1 of [docs/ROADMAP.md](docs/ROADMAP.md) with a problem statement and acceptance criteria. If the work is not there, add the row first. Anything not in Table R1 is not agreed work.
2. Check [docs/LIMITATIONS.md](docs/LIMITATIONS.md). Several behaviours that look like bugs are deliberate. Do not "fix" them.
3. Check [docs/DECISIONS.md](docs/DECISIONS.md). If your approach contradicts an accepted ADR, you need a new ADR that supersedes it by name, not a quiet change.
4. Read [docs/DOMAIN.md](docs/DOMAIN.md) before touching anything involving tabs, windows, groups, ordering or restore. Browser semantics are the main source of defects here.

## 2. Hard rules

These fail review without discussion.

1. **No `browser.*` or `chrome.*` outside `src/core/adapter/`.** Everything else goes through the adapter. Enforced by lint.
2. **No browser sniffing.** Probe for the API in `capabilities.ts`. Never branch on a browser name or user agent string.
3. **No network access, with exactly two exceptions you may not widen.** No `fetch`, no `XMLHttpRequest`, no `EventSource`, no `WebSocket`, no `importScripts`, no remote script, font, stylesheet or image, no analytics SDK, no remote logging. Exactly two files may call `fetch`, each to one fixed origin, and both origins are optional host permissions the browser asks for at the point of use: `src/core/relay.ts`, which carries a support message the user wrote and pressed Send on, to `RELAY_ORIGIN` (ADR-039), and the anonymous usage counts built by `src/core/analytics.ts` from its fixed allow list, to `RELAY_ORIGIN/v1/events`, which needs no host permission because the relay answers CORS, only while the usage counts switch is on (ADR-063); events never carry a URL, title, host, email, account id, device or profile name or free text, and a new event name or property is a change to both allow lists and the privacy policy, not an edit to one, and `src/core/sync/transport.ts`, which carries the encrypted sync record and the sign-in calls after the user signs in, to `SYNC_ORIGIN` (ADR-051, [docs/SYNC.md](docs/SYNC.md)). Every other transport is banned even in those files, and neither file may reach the other's origin. Lint enforces all of it. Adding a third request, a third address or a third file that can make one is an ADR, not an edit. The extension links no counted `/v1/go/` address: the painted door of ADR-050 is retired, and `scripts/lint.mjs` fails any `/v1/go/` link in `src/`.
4. **No new permission** without an ADR and an update to PLAN.md Table P8. Never add a host permission beyond the two optional ones: the relay origin (ADR-039) and the sync origin (ADR-051), which is the one added host permission ADR-051 allows. Neither may become required.
5. **Nothing that could authenticate a user** goes into an export: no cookies, tokens, headers, form values or storage contents.
6. **No new runtime dependency.** `webextension-polyfill` is the only one. Development dependencies need a line in the pull request explaining why.
7. **No silent data loss.** A tab that is skipped, deduplicated, ungrouped or unopenable must appear in the import report. Silence is a defect.
8. **Never hand edit a generated file**, including `schema/tabspack.v1.schema.json`.
9. **Do not change the file format** without following [docs/PLAYBOOK.md](docs/PLAYBOOK.md) section 4. Other people's files depend on it.
10. **Do not commit real browsing data.** Fixtures use `example.com` and well known public sites.

## 3. Coding conventions

- TypeScript, `strict: true`. No `any` without a comment naming the reason.
- Plain ES modules. No framework. No state management library. No CSS framework.
- Pure functions in `src/core/`, side effects only in `src/core/adapter/` and in UI event handlers.
- Errors carry a message a user could act on. A validation error carries the JSON path and a suggested fix.
- Every async browser call is wrapped in the adapter and returns a rejected promise on failure, never a callback with `lastError` left unread.
- Name things as [docs/DOMAIN.md](docs/DOMAIN.md) names them. A group is a group, not a folder or a collection.
- Comment density matches the file you are editing. Explain why, not what.

## 4. Scope discipline

Do exactly the task. Do not refactor adjacent code, rename things, reformat files, upgrade tooling or add abstractions "while you are in there". If you find a real problem outside your task, add it to Table R1 in [docs/ROADMAP.md](docs/ROADMAP.md) or to Table L3 in [docs/LIMITATIONS.md](docs/LIMITATIONS.md) and carry on.

Do not add features that are not in [PLAN.md](PLAN.md) section 7. The out of scope list is a decision, not an oversight. This includes anything AI shaped. Optional encrypted sync, with its email sign-in and end to end encryption approved on a device that already syncs (ADR-053), is in scope under ADR-051 and its contract is [docs/SYNC.md](docs/SYNC.md); accounts and encryption for anything else stay out.

## 5. Verification, and what you may claim

1. `npm run verify` must pass. It runs typecheck, the project lint rules, the schema check, the tests, the contrast contract, the performance budgets, both builds and AMO's own linter.
2. Browser behaviour is not proven by a unit test. If your change touches the adapter, the restore engine, a permission or the UI, run `npm run smoke` and `npm run smoke:firefox`, then load the extension unpacked in Chromium **and** Firefox and exercise the path before you claim it works. [docs/MANUAL-CHECKS.md](docs/MANUAL-CHECKS.md) says which parts no automated run here can reach, and those are the parts that need a person's hands rather than yours. Do not mark a task done because everything automatable passed.
3. Report what you actually ran. If you did not load a browser, say so. If a test fails, show the output. Never describe an untested path as verified.
4. Label anything you inferred rather than verified as inference, including claims about browser API behaviour you did not exercise.

## 6. Documentation duties

A change that alters behaviour updates the docs in the same commit:

### Table G1: What to update

| Change | Also update |
|---|---|
| New or changed behaviour | `CHANGELOG.md` under Unreleased |
| Format field added or changed | `docs/SPEC.md`, the types, the generated schema, a migration fixture if the version bumped |
| Architectural choice | `docs/ARCHITECTURE.md`, and `docs/DECISIONS.md` if it was a real tradeoff |
| New browser constraint discovered | `docs/LIMITATIONS.md` |
| New procedure or a procedure that turned out to be wrong | `docs/PLAYBOOK.md` |
| Task finished | The status column in `docs/ROADMAP.md` Table R1, and its Done section |
| New requirement | `PLAN.md` with a new FR or NFR id |
| A new user facing string | `_locales/en/messages.json`. Nothing in `src/ui/` spells an English sentence, and three lint rules enforce it |
| A user visible feature, or a claim about one | `README.md`, `store_listing.md`, and the site under `scripts/site/` followed by `npm run site`. These say things to people who cannot read the code, so a stale claim in them is a false statement rather than an out of date note |
| Anything the extension reads, stores or sends | `PRIVACY.md`, with its version and date at the top, and the matching page under `scripts/site/pages/` |
| A new attack surface, or one that was closed | `SECURITY.md` |
| Anything the extension and the sync server exchange | `docs/SYNC.md` first, in the same commit as both sides. ADR-051 |
| A check only a person can do | `docs/MANUAL-CHECKS.md`, and the row in `docs/TESTING.md` Table X2 that says why |

## 7. Commits and pull requests

- Conventional commits: `feat:`, `fix:`, `docs:`, `test:`, `refactor:`, `chore:`, `spec:` for format changes.
- Reference the task id: `feat(T-204): restore engine with throttled creation`.
- One logical change per commit. A pull request states what was run, what was verified in which browser, and what was not.
- Do not commit to `main` directly and do not push a tag unless you are performing a release per the playbook.

## 8. When to stop and ask

Stop and ask rather than guessing when: the change would alter the file format, add a permission, add a dependency, contradict an ADR, or touch anything on the out of scope list. Also stop when a requirement is ambiguous in a way that changes the work materially. Otherwise make the routine call yourself and note the assumption in the pull request.
