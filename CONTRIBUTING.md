# Contributing

Thanks for improving `proxy-router`.

## Requirements

- Node.js >= 20 for `npm run check`, `npm run icons` and `npm run pack`.
- No package installation is required: the extension is plain ES modules and the scripts
  only use Node built-ins.
- Chrome or Edge 120+ for manual checks.

## Checks

```powershell
npm run check   # syntax-check every JavaScript file under extension/ and scripts/
npm run pack    # build dist/proxy-router-extension-v<version>/
```

Run both before opening a pull request. CI runs the same steps and additionally
syntax-checks the Python server and the shell installer, builds the extension, and verifies
that the packaged directory contains every runtime file.

## Style

- ES modules and Node built-ins only; the extension itself has no runtime dependencies.
- Keep `extension/src/lib/` free of `chrome.*` calls (except the small load/save helpers in
  `state.js`). Those modules are pure functions and easy to reason about.
- The service worker is the only writer of configuration state, `chrome.storage` and
  `chrome.proxy`. New UI features talk to it through the message API in
  `extension/src/background.js`; do not write `chrome.storage` or `chrome.proxy` from the
  popup or the options page. (The interface language preference is the one allowed
  `localStorage` entry, and its toolbar mirror is stored through `SET_UI_LOCALE`.)
- Every write that can race with the service worker wake-up must go through the serial
  queue. Do not bypass `commit()` / `commitDraft()`.
- Keep the PAC output pure ASCII. Non-ASCII rules must be normalized to Punycode or dropped,
  never emitted as-is.
- UI copy is bilingual (English and Simplified Chinese). Keep Simplified Chinese as the
  source string and add its English translation in `extension/src/shared/i18n-messages-*.js`
  (or `extension/_locales/` for manifest strings). Use `t()` for dynamic strings and keep
  both languages in sync; static HTML strings are matched by the normalized Chinese source
  in `i18n-messages-static.js`.
- Update `docs/DETAIL.md` and `CHANGELOG.md` when behavior, the message API or the storage
  schema changes.
- Keep the extension version in `extension/manifest.json` and `package.json` in sync;
  `npm run pack` refuses to build otherwise.

## Pull requests

- Keep changes focused and describe the user-visible effect.
- The matching and routing code is the highest-risk area: a bug silently sends traffic
  through the wrong route. Describe the scenario you checked manually in the pull request.
- Mention the commands you ran and their result in the pull request description.
- Do not change `.github/workflows/ci.yml` or the supported browser requirements casually.

## Security

See [SECURITY.md](SECURITY.md). Do not report vulnerabilities in public issues.
