# Embedding the Draugh canvas

A minimal host page that mounts the Draugh canvas into a shadow root under its own chrome. It shows the
`mountViewer` entry point (`web/src/embed.tsx`): the canvas is a self-contained engine, and the host owns the
page, the URL, and the branding.

```js
import { mountViewer } from "./draugh-embed.js";

const handle = mountViewer(document.getElementById("mount"), {
  baseUrl: "https://desk.example/u/tri", // API origin + base path; "" for same origin
  router: {
    get: () => ({ boardId: readBoardFromYourUrl() }),
    navigate: ({ boardId }, opts) => writeBoardToYourUrl(boardId, opts),
    subscribe: (cb) => onYourRouteChange(cb),
  },
  readonly: true, // no dock, toolbars, or sidebar; writes are dropped client-side
  hideBrand: true, // the host shows its own wordmark
  liveTransport: "ws", // GET /v1/ws instead of SSE
  onReady: () => hideYourSpinner(),
  onThemeChange: (tokens, { palette }) => paintYourChrome(tokens, palette),
});
// handle.unmount() removes the canvas and resets the engine.
```

Omit the host to run like the self-hosted page: same-origin API, `?board=` routing, live writes. The server
still decides what a visitor may do: `GET /v1/board` answers `readonly: true` for callers without the `write`
scope, and the canvas then hides its edit controls even when the host did not ask for `readonly`.

## Run the local demo

```sh
pnpm web:build                          # builds web/dist and web/dist-embed/draugh-embed.js
pnpm serve                              # Draugh on :4242 (separate shell)
node examples/embed-host/serve.mjs      # demo on http://localhost:5180
```

`serve.mjs` serves `index.html` and the engine bundle (`draugh-embed.js` plus the lazy panels in `chunks/`), and proxies everything else (`/v1`, SSE, the
`/v1/ws` upgrade, `/a`, `/p`) to Draugh (`ORIGIN`, default `http://127.0.0.1:4242`), so the page is
same-origin with the API. Add `?readonly=1` or `?transport=ws` to try those modes. It is a dev rig, not
production code.
