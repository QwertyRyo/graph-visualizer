# Graph theory playground: step-by-step build guide

## Context
You asked for a step-by-step process. The decisions haven't changed: Firebase (Firestore + Auth) for the backend, Firebase Hosting, React + TypeScript + Vite, sign in to save, and you write the code yourself.

- Steps are numbered straight through, so you can say "I'm stuck on step 23".
- Each ✅ line is how you confirm the step worked before moving on.
- Code details the steps point to are in **Reference** at the bottom.
- Library versions checked on npm today: firebase 13, react-router 8, tailwindcss 4, vitest 5, zod 4, cytoscape 3.34, Firebase CLI 15 (yours is 14.9).

## Part 0: Clean up your machine (once)
1. **Move the home-folder git repo aside.**
   - Run `cd ~ && git log --oneline && git remote -v`. It should show only the cs449 README commit.
   - Then run `mv ~/.git ~/cs449-git-backup`. This can be undone; delete the backup once you're sure you don't need it.
   ✅ `cd ~ && git status` says "not a git repository".
2. **Move the leftover Firebase files aside:** `mv ~/firebase.json ~/firebase.json.bak && mv ~/.firebaserc ~/.firebaserc.bak`
3. **Update the Firebase CLI:** `npm install -g firebase-tools@latest` (your CLI was installed with npm, not Homebrew)
   ✅ `firebase --version` shows 15.x, and `firebase login:list` shows the Google account you'll use in the Firebase console.

## Part A: Project setup and first deploy
4. **GitHub repo:** at github.com/new, create `graph-visualizer` as **Public**, with **no** README, .gitignore or license.
5. **Local repo:** `cd ~/graph-visualizer && git init -b main`
   ✅ `git rev-parse --show-toplevel` prints `/Users/ryanshensmacbook/graph-visualizer`.
6. **Scaffold the app:** `npm create vite@latest . -- --template react-ts`
   - Say no to any experimental options.
   - If it doesn't offer to install and start the app, run `npm install && npm run dev`.
   ✅ http://localhost:5173 shows the Vite + React starter page.
7. **Add libraries:**
   - `npm install react-router zustand zod nanoid firebase cytoscape cytoscape-edgehandles`
   - `npm install -D @types/cytoscape-edgehandles tailwindcss @tailwindcss/vite` (Cytoscape ships its own types).
   - In `vite.config.ts`, add `tailwindcss()` to `plugins`.
   - Replace the contents of `src/index.css` with `@import "tailwindcss";`
   ✅ A heading with `className="text-3xl font-bold"` renders large and bold.
8. **First push:**
   - `git add -A && git commit -m "Scaffold Vite + React + TS"`
   - `git remote add origin https://github.com/<your-username>/graph-visualizer.git`
   - `git push -u origin main`
   ✅ Your code shows up on GitHub.
9. **Firebase project** at console.firebase.google.com, using the same Google account as step 3:
   1. Create a project named `graph-visualizer` and write down its **project ID** (e.g. `graph-visualizer-a1b2c`). Analytics can stay off.
   2. Build → **Firestore Database** → Create database:
      - Choose Standard edition if asked.
      - Pick a location near you, e.g. `nam5`. **You can't change the location later.**
      - Start in **production mode**.
   3. Build → **Authentication** → Get started → Sign-in method → **Google** → Enable → Save.
   4. Sign-in method → **GitHub** → Enable, and copy the callback URL it shows. Then, in another tab:
      - GitHub → Settings → Developer settings → OAuth Apps → New OAuth App.
      - Homepage: `https://<project-id>.web.app`. Callback: the URL you copied.
      - Register, then generate a client secret.
      - Paste the Client ID and secret into Firebase and save.
   5. Project settings (gear icon) → Your apps → **Web** (`</>`) → register, then copy the `firebaseConfig` object.
   ✅ Authentication shows Google and GitHub as enabled, and Firestore shows an empty database.
10. **Connect the CLI:** in `~/graph-visualizer`, run `firebase init` and choose:
    - Features: **Firestore**, **Hosting** (the classic one, not App Hosting), **Emulators**. Project: use the existing one you just created.
    - Firestore: accept the default files, `firestore.rules` and `firestore.indexes.json`.
    - Hosting:
      - Public directory: `dist`. Single-page app: **yes**.
      - Automatic GitHub builds and deploys: **yes**. Repo: `<your-username>/graph-visualizer`. Build script: `npm ci && npm run build`. Deploy when a PR merges into `main`: **yes**.
      - If it asks to overwrite `dist/index.html`, answer no.
    - Emulators: **Authentication** and **Firestore** only, with default ports and the Emulator UI turned on. Skip the Hosting emulator: Vite serves the app, and macOS already uses port 5000.
    ✅ New files exist: `firebase.json`, `.firebaserc`, `firestore.rules`, `firestore.indexes.json`, and two workflow files in `.github/workflows/`.
11. **Wire Firebase into the app:**
    - `src/data/firebaseConfig.ts` exports the config from step 9.5. It's meant to be public, so commit it.
    - `src/data/firebase.ts` initializes Firebase and exports `auth` and `db`. In dev (`import.meta.env.DEV`):
      - Set `projectId` to `'demo-graph-visualizer'`.
      - Call `connectAuthEmulator(auth, 'http://127.0.0.1:9099')` and `connectFirestoreEmulator(db, '127.0.0.1', 8080)`.
      - Why: a project whose ID starts with `demo-` can only talk to the emulators. Local dev and tests can't touch real data, and CI needs no Firebase credentials.
    - Add a script: `"emulators": "firebase emulators:start --project demo-graph-visualizer --only auth,firestore"`
    ✅ With `npm run emulators` in one terminal and `npm run dev` in another, the app loads with no console errors, and the Emulator UI opens at http://127.0.0.1:4000.
12. **Deploy:** make sure `.gitignore` includes `.firebase/` (Vite's template already ignores `node_modules`, `dist` and `*.log`), then commit and push to `main`.
    ✅ GitHub → Actions shows a green "Deploy to Firebase Hosting on merge" run, and `https://<project-id>.web.app` shows your app. If the build fails because of the Node version, add an `actions/setup-node` step (Node 24) to both generated workflows.
13. **CI workflow:** create `.github/workflows/ci.yml`. It runs on pull requests and on pushes to `main`: checkout → set up Node 24 with npm caching → `npm ci` → `npm run lint` → `npm run build`. You'll add test steps in steps 17, 26 and 32.
14. **From now on, work in branches:** `git switch -c <part-name>` → commit → push → open a PR → merge once CI is green.
    ✅ Your first PR gets a bot comment with a preview URL, and CI passes.

## Part B: Graph model (pure TypeScript, no UI)
15. `npm install -D vitest`, then add the script `"test": "vitest run src"`.
16. `src/domain/graph/schema.ts`: the Zod schema for GraphDoc (see Reference), types derived with `z.infer`, `emptyGraph()` and `parseGraphDoc(data: unknown)`.
17. `src/domain/graph/ops.ts` and `ops.test.ts`. Write a test first, then the function, one function at a time. Every function returns a **new** GraphDoc and never changes its input.
    - `addNode(doc, {x, y})` (labels A–Z, then AA…), `moveNode`, `relabelNode`, and `removeNode` (which also removes the node's edges).
    - `addEdge(doc, source, target)`: ignores duplicates; in an undirected graph u–v is the same edge as v–u; self-loops are allowed.
    - `removeEdge`, `setWeight`, and `setDirected`. Switching to undirected merges u→v and v→u into one edge.
    - `neighbors(doc, id)`: sorted by label, and follows edge direction.
    - Add `npm test` to CI.
    ✅ `npm test` passes, including tests for self-loops, duplicate edges, deleting a connected node, and toggling directed. Merge the PR.

## Part C: Editor (local only, no database yet)
18. **Routing:** create `src/router.tsx` with `createBrowserRouter` and placeholder pages in `src/pages/` for `/`, `/editor`, `/g/:id` and `/graphs`. Render it with `RouterProvider` in `main.tsx`, following React Router 8's docs.
    ✅ Typing each URL directly into the address bar works, both locally and on a PR preview.
19. **Store** `src/editor/store.ts` (Zustand):
    - State: `doc`, `title`, `tool` (`'select' | 'node' | 'edge'`), `selection`, `dirty`, and `past` / `future` arrays.
    - Each action calls an op from step 17, pushes the old doc onto `past` (keep at most 100) and clears `future`.
    - `undo` and `redo` move docs between the two arrays.
20. **Canvas** `src/editor/GraphCanvas.tsx`:
    - Call `cytoscape.use(edgehandles)` once, at module level.
    - Create Cytoscape inside a `useEffect` on a div ref, and call `cy.destroy()` in the cleanup. React StrictMode mounts components twice in dev, so without the cleanup you'd get two canvases.
    - Store → canvas: whenever the store changes, compare elements by id and add, remove or update them.
    - Canvas → store:
      - `tap` on the background with the Node tool → `addNode`.
      - `dragfree` → `moveNode`.
      - With the Edge tool, call `eh.enableDrawMode()`. On `ehcomplete`, remove the temporary edge and call `addEdge`.
      - Delete/Backspace → remove the selection.
    - Event handlers are registered only once, so React state captured inside them goes stale. Read current state with `useEditorStore.getState()` instead.
    - `src/editor/cyStyle.ts`: arrows only when the graph is directed, weight labels only when it's weighted, and a style for selected elements.
    ✅ You can add, drag, connect and delete nodes.
21. **Toolbar** `src/editor/Toolbar.tsx`:
    - Tool buttons with V/N/E shortcuts, and undo/redo (⌘Z/⇧⌘Z).
    - Directed and weighted toggles, title, clear, and |V| / |E| counters.
    - Layout buttons (circle, grid, cose).
    - Ignore keyboard shortcuts while the user is typing in an input.
    - When a layout finishes (`layoutstop`), write all the new positions to the store as **one** undo step. Otherwise what you save won't match what you see.
22. **Inline editing:** on `dbltap`, show a small input over the node or edge, positioned with `renderedPosition()` / `renderedMidpoint()`. Pressing Enter saves the label or weight.
23. **Local draft:** whenever the store changes, save `{title, doc}` to localStorage, debounced to about 500 ms. On load, run the saved draft through `parseGraphDoc`, and fall back to an empty graph if it fails.
24. **Export/Import JSON:** export downloads the GraphDoc as a `.json` file. Import reads a file, validates it with Zod, and loads it as one undo step.
    ✅ Every tool works, undo/redo works, the draft survives a page refresh, and exporting then importing gives back the same graph. Merge the PR.

## Part D: Accounts and saving
25. **Sign-in** `src/data/auth.ts`:
    - `signInWithPopup` with `GithubAuthProvider` or `GoogleAuthProvider`, and `signOut`.
    - A `useAuth()` hook built on `onAuthStateChanged`.
    - The header shows sign-in buttons when signed out, and your name plus a sign-out button when signed in.
    ✅ Locally, the emulator's fake account picker opens and the user appears in the Emulator UI. On the live `web.app` site, real GitHub login works. PR preview URLs aren't authorized for login, so test login locally or on the live site.
26. **Security rules and their tests, before writing any saving code:**
    - Copy the rules from Reference into `firestore.rules`. The emulator reloads them automatically.
    - `npm install -D @firebase/rules-unit-testing`, then add the script `"test:rules": "vitest run tests/rules"`.
    - In `tests/rules/graphs.test.ts`, use `initializeTestEnvironment` with project ID `demo-graph-visualizer`; contexts from `authenticatedContext('alice')`, `authenticatedContext('bob')` and `unauthenticatedContext()`; `assertSucceeds` / `assertFails`; and `clearFirestore()` between tests. Cover these cases:
      - The owner can create, read, update and delete their graph.
      - A stranger can't read a private graph, and can't update or delete anyone else's graph.
      - Anyone can read a public graph, even when signed out.
      - Nobody can fake `ownerId`, change `createdAt`, add extra fields, or go over 500 nodes or 2,000 edges.
    - Run them with `firebase emulators:exec --project demo-graph-visualizer --only firestore "npm run test:rules"`. Stop `npm run emulators` first, because both use the same ports.
    - In CI: set up Java 21 or newer (Temurin), run `npm i -g firebase-tools`, then run the same command.
    ✅ The rules tests pass locally and in CI.
27. **Indexes:** in `firestore.indexes.json`, add the composite index and the `graph` field override from Reference.
28. **Deploy the rules and indexes:** `firebase deploy --only firestore`. GitHub Actions deploys the website, but rules and indexes only go live when you run this command.
    ✅ In the Firebase console, Firestore's Rules tab shows your rules and its Indexes tab shows the composite index.
29. **Repository** `src/data/graphRepo.ts`:
    - `createGraph(uid, title, doc)`: `addDoc` with `ownerId`, `title`, `isPublic: false`, `graph`, and `createdAt` / `updatedAt` set to `serverTimestamp()`. Returns the new document's id.
    - `updateGraph(id, changes)`: **every** update must include `updatedAt: serverTimestamp()`, or the rules reject it.
    - `getGraph(id)` (validated with Zod), `listMyGraphs(uid)` (`where('ownerId','==',uid)`, `orderBy('updatedAt','desc')`, `limit(50)`), and `deleteGraph(id)`.
    - Show "Not found" both for `permission-denied` errors and for documents that don't exist.
30. **Saving:** a Save button and ⌘S.
    - If the user is signed out, show the sign-in popup first.
    - First save: call `createGraph`, then `navigate('/g/' + id, { replace: true })`. Later saves call `updateGraph`.
    - Show "Saved" or "Unsaved changes", and warn before leaving the page with unsaved changes (`beforeunload`).
31. **Pages:**
    - `/g/:id`: the owner sees the editor. Anyone else can view a public graph read-only (tools off, `cy.autoungrabify(true)`) with a "Make a copy" button, which signs them in, calls `createGraph` with a copy of the graph, and navigates to the new copy. Anything else shows "Not found".
    - `/graphs`: each graph's title, |V|, |E| and last-updated time, with Open, Delete and a Public toggle. If the list is empty, show a "New graph" button.
    ✅ On the live site: sign in, save, open `/g/:id` in another browser signed into the same account, and see the same graph. In an incognito window with a second account, a private graph shows "Not found", and a public one opens read-only with a working "Make a copy". Merge the PR.

## Part E: End-to-end test, README and launch
32. **End-to-end test:**
    - Run `npm init playwright@latest`: TypeScript, tests in `e2e`, no GitHub workflow, install browsers. Then exclude `e2e/**` in Vitest's config so Vitest never picks up Playwright files.
    - `e2e/editor.spec.ts`:
      - Open `/editor`, click the canvas 3 times with the Node tool, and drag 2 edges with the Edge tool.
      - Check the counters read |V| = 3 and |E| = 2.
      - Sign in through the emulator popup, save, reload, and check the counters again.
    - Run it with `firebase emulators:exec --project demo-graph-visualizer --only auth,firestore "npx playwright test"`. In CI, run `npx playwright install --with-deps chromium` first.
    ✅ The end-to-end test passes locally and in CI.
33. **README:**
    - The live link, a short GIF, the features and the tech stack.
    - An architecture diagram (GitHub renders Mermaid code blocks) and the **Design decisions** from Reference.
    - How to run it locally (`npm install`, `npm run emulators`, `npm run dev`) and how to run the tests.
    - A CI badge.
34. **Polish:**
    - Loading, empty and error states.
    - A help panel listing the keyboard shortcuts.
    - Dark mode, and a check that touch works on your phone.
    - A favicon and page titles, plus a Lighthouse run.
    - Optional: App Check (reCAPTCHA) to block scripted abuse.
35. **Custom domain (optional):**
    - Buy a domain, then in Firebase go to Hosting → Add custom domain.
    - Add the DNS records it gives you, and wait for HTTPS to be set up.
    - Add the domain under Authentication → Settings → Authorized domains.
    - Update the homepage URL in your GitHub OAuth App.
    ✅ **Phase 1 is done when** CI is green (lint, build, unit, rules and end-to-end tests), the live site works end to end, and the README is complete.

## Part F: After launch
**Phase 2: BFS/DFS step-through**
36. `src/domain/algorithms/bfs.ts` and `dfs.ts`: generator functions that yield TraceEvents (see Reference) and use `neighbors()` from step 17. Test them on small textbook graphs and against Cytoscape's built-in `bfs` and `dfs`.
37. **Player:** a start-node picker, play/pause, step forward and back, and a speed slider. To step back to event k, rebuild the view from events 0 through k.
38. **Side panel:** the queue or stack, the visit order, BFS distances, and DFS discovery/finish times and edge types (tree, back, forward, cross).

**Phase 3: your own code, and complexity estimates**
39. A Monaco code editor, with Python running through Pyodide in a Web Worker.
    - The code gets a `graph` object whose `neighbors(v)` and `visit(v)` emit TraceEvents and count operations.
    - Stop runaway code with `worker.terminate()`.
40. **Complexity estimate:**
    - Run the code on generated graphs with growing V and E.
    - Record operation counts (through `sys.settrace` and the instrumented `graph` object) and peak memory (`tracemalloc`).
    - Fit the counts against O(V+E), O(V log V), O(V²) and so on, and show a chart with the best fit.
    - Count operations instead of timing the code.
41. **Saving runs:** a `submissions` collection (owner, graphId, language, source, results), with rules and rules tests like step 26. If people can run code that someone else shared, run it in a sandboxed iframe so it can't use the viewer's login.

## Reference
**GraphDoc.** Define it with Zod and get the TypeScript type from `z.infer`:
```ts
type GraphDoc = {
  version: 1; directed: boolean; weighted: boolean;
  nodes: { id: string; label: string; x: number; y: number }[];
  edges: { id: string; source: string; target: string; weight: number }[]; // default 1; Firestore rejects undefined
};
```
**TraceEvent** (Phase 2):
```ts
type TraceEvent =
  | { type: 'discover'; node: string; from?: string }   // pushed onto queue/stack
  | { type: 'visit'; node: string }                     // popped and processed
  | { type: 'finish'; node: string }                    // DFS: all neighbors done
  | { type: 'edge'; edge: string; kind: 'tree' | 'back' | 'forward' | 'cross' | 'examined' }
  | { type: 'frontier'; nodes: string[] };              // queue/stack snapshot
```
**Firestore document** `graphs/{id}`: `{ ownerId, title, isPublic, graph: GraphDoc, createdAt, updatedAt }`

**firestore.rules**
```
rules_version = '2';
service cloud.firestore {
  match /databases/{db}/documents {
    match /graphs/{graphId} {
      function signedIn() { return request.auth != null; }
      function isOwner() { return signedIn() && resource.data.ownerId == request.auth.uid; }
      function valid(d) {
        return d.keys().hasOnly(['ownerId','title','isPublic','graph','createdAt','updatedAt'])
          && d.title is string && d.title.size() <= 120 && d.isPublic is bool
          && d.graph.nodes is list && d.graph.nodes.size() <= 500
          && d.graph.edges is list && d.graph.edges.size() <= 2000
          && d.updatedAt == request.time;
      }
      allow read: if resource.data.isPublic == true || isOwner();
      allow create: if signedIn() && request.resource.data.ownerId == request.auth.uid
        && request.resource.data.createdAt == request.time && valid(request.resource.data);
      allow update: if isOwner() && request.resource.data.ownerId == resource.data.ownerId
        && request.resource.data.createdAt == resource.data.createdAt && valid(request.resource.data);
      allow delete: if isOwner();
    }
  }
}
```
**firestore.indexes.json**
```json
{
  "indexes": [{
    "collectionGroup": "graphs", "queryScope": "COLLECTION",
    "fields": [{ "fieldPath": "ownerId", "order": "ASCENDING" }, { "fieldPath": "updatedAt", "order": "DESCENDING" }]
  }],
  "fieldOverrides": [{ "collectionGroup": "graphs", "fieldPath": "graph", "indexes": [] }]
}
```
**Folder layout**
```
src/
  domain/   graph/ (schema, ops + tests) · algorithms/ (Phase 2)   ← no React or Firebase imports
  editor/   store.ts · GraphCanvas.tsx · Toolbar.tsx · cyStyle.ts
  data/     firebaseConfig.ts · firebase.ts · auth.ts · graphRepo.ts
  pages/    Home · EditorPage · GraphPage · MyGraphs
tests/rules/  e2e/  firestore.rules  firestore.indexes.json  firebase.json  .github/workflows/
```
**Design decisions** (reuse these in your README):
- **One Firestore document per graph.** The editor always loads and saves whole graphs, graphs are small, and nothing queries individual edges.
- **A single-page app on Firebase Hosting.** All the work happens in the browser, so server rendering would add complexity for no benefit.
- **Security rules are the backend.** The browser talks to Firestore directly, so the rules get tested like code.
- **A `demo-` project for local dev and CI.** Tests can never touch real data, and CI needs no credentials.
- **Algorithms emit traces.** Built-in BFS/DFS and user-written code share one animation player.
- **Complexity is estimated by counting operations.** Counts come out the same every run, while browser timings are noisy.

## Verification
- Don't move to the next step until the current step's ✅ check passes.
- Each part ends with a merged PR and green CI. Ask me to review any PR before you merge it.
- Final check on the live site:
  - GitHub login works.
  - Saving and reloading keeps the graph.
  - A second account can't see your private graphs.
  - Public graphs open read-only with "Make a copy".
