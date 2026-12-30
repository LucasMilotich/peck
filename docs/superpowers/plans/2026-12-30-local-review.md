# local-review Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** App web local para revisar cambios de git en varios proyectos y worktrees, con comentarios que un LLM lee y responde por CLI.

**Architecture:** Un núcleo (`src/core`) habla con git y guarda las reviews en disco. Lo usan dos entradas: la CLI y un servidor HTTP local que sirve la UI en React. La UI consulta una huella (`version`) cada 1,5 s y recarga solo si cambió.

**Tech Stack:** TypeScript, Node 22, `node:http`, Shiki, React, Vite (UI), esbuild (CLI y servidor), Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-30-local-review-design.md`

## Global Constraints

- Node >= 22; macOS y Linux. Paquete `local-review`, binario `review`.
- Sin internet en ejecución: nada de CDN, fuentes remotas ni telemetría.
- Nunca modificar index, working tree ni ramas del repo revisado.
- Git siempre con `execFile` y argumentos separados, nunca con shell.
- El servidor escucha solo en `127.0.0.1`.
- Textos de la UI y la CLI en español. Código e identificadores en inglés.
- Tests contra repos git reales en directorios temporales, con `LOCAL_REVIEW_HOME` apuntando a un temporal.

## Review Focus

1. **Rebase en curso:** git informa detached HEAD; los comentarios de la rama deben seguir visibles (Tarea 1).
2. **Rutas con espacios, acentos, comillas o saltos de línea:** se listan y abren bien (Tarea 2).
3. **Config de git del usuario** (`color.ui=always`, `diff.noprefix`, `diff.external`): no altera el diff (Tarea 2).
4. **Archivos CRLF o sin salto final:** el diff y los comentarios apuntan a la línea correcta (Tareas 2 y 3).
5. **Comentario en un archivo que ya no está en el diff** (el LLM revirtió el cambio, o ya se pusheó): el archivo sale del diff y el comentario queda en el Overview (Tarea 8).

## Estructura

```
src/core/git.ts        ejecutar git
src/core/worktrees.ts  repo, worktrees, clave de review
src/core/diff.ts       base, lista de archivos, hunks y contenido
src/core/json-store.ts JSON atómico con lock
src/core/anchor.ts     reubicar comentarios
src/core/reviews.ts    comentarios, hilos, borradores, leídos, base
src/core/config.ts     proyectos, preferencias, token
src/highlight.ts       Shiki
src/server/{http,api,lifecycle}.ts
src/cli.ts
src/ui/                App, Sidebar, FileList, DiffList, FileDiff, Thread, Overview, api, rows
tests/helpers/repo.ts  repos temporales
```

---

### Task 1: Base del proyecto, git y worktrees

**Files:** Create `package.json`, `tsconfig.json`, `vitest.config.ts`, `.gitignore`, `src/core/git.ts`, `src/core/worktrees.ts`, `tests/helpers/repo.ts`, `tests/worktrees.test.ts`

**Interfaces — Produces:**
```ts
class GitError extends Error { code: number | null; stderr: string }
git(cwd: string, args: string[], opts?: { okCodes?: number[] }): Promise<Buffer>
interface Repo { id: string; commonDir: string; name: string }        // id = sha256(commonDir)[0..16]
interface Worktree { id: string; path: string; gitDir: string; branch: string | null; head: string | null; missing: boolean }
findRepo(path: string): Promise<Repo>                                 // GitError si no es un repo
listWorktrees(repo: Repo): Promise<Worktree[]>
currentWorktree(cwd: string): Promise<{ repo: Repo; worktree: Worktree }>
reviewKey(wt: Worktree): string                                       // "branch:<n>" | "worktree:<gitDir>"
// tests/helpers/repo.ts
makeRepo(): Promise<{ dir: string; git(...a: string[]): Promise<string>; write(p: string, s: string | Buffer): Promise<void>; commit(msg: string): Promise<void>; cleanup(): Promise<void> }>
```

- [ ] **Step 1:** Crear el andamiaje con scripts `build`, `typecheck` y `test`. Fijar `playwright` en la versión preinstalada.
- [ ] **Step 2: Tests que fallan:**
  - `findRepo` desde la raíz, una subcarpeta y un worktree vinculado devuelve el mismo `id`.
  - `name` es la carpeta del worktree principal; en un repo bare, el nombre sin `.git`.
  - `listWorktrees` devuelve los dos con su rama, y excluye la entrada bare.
  - Un worktree borrado con `rm -rf` vuelve con `missing: true`.
  - Detached HEAD: `branch === null` y `reviewKey` empieza con `worktree:`.
  - Rebase detenido por conflicto en `feat`: `branch === "feat"`.
  - Con `GIT_DIR` y `GIT_INDEX_FILE` de otro repo en el entorno, `findRepo(dir)` devuelve el repo de `dir`.
  - Repo sin commits: `head === null`, sin error.
- [ ] **Step 3:** `npx vitest run tests/worktrees.test.ts` → FAIL.
- [ ] **Step 4: Implementar.** `git()` quita del entorno las variables `GIT_*` de ubicación, y define `GIT_OPTIONAL_LOCKS=0` y `LC_ALL=C`. Usar `worktree list --porcelain -z`. Durante un rebase, leer la rama de `rebase-merge/head-name` o `rebase-apply/head-name` dentro de `gitDir`. Rutas normalizadas con `realpath`.
- [ ] **Step 5:** Mismo comando → PASS; `npm run typecheck` sin errores.
- [ ] **Step 6:** Commit `feat: discover repos and worktrees`.

### Task 2: Base y diff

**Files:** Create `src/core/diff.ts`, `tests/diff.test.ts`

**Interfaces — Consumes:** Tarea 1. **Produces:**
```ts
interface Base { ref: string | null; commit: string; reason: "chosen" | "upstream" | "main" | "empty" }
resolveBase(wt: Worktree, chosen: string | null): Promise<Base>       // error si chosen no existe
listBranches(wt: Worktree): Promise<string[]>
type FileStatus = "added" | "modified" | "deleted" | "renamed"
interface ChangedFile { path: string; oldPath: string | null; status: FileStatus; additions: number; deletions: number; binary: boolean }
listFiles(wt: Worktree, base: Base): Promise<ChangedFile[]>
interface Hunk { oldStart: number; oldLines: number; newStart: number; newLines: number }
interface FileContent { file: ChangedFile; hunks: Hunk[]; oldText: string | null; newText: string | null; omitted: "binary" | "large" | "submodule" | null }
readFile(wt: Worktree, base: Base, path: string): Promise<FileContent>
splitLines(text: string): string[]                                    // separa por \n, quita \r final; "" => []
MAX_BYTES = 1_048_576
```

- [ ] **Step 1: Tests que fallan:**
  - Orden de base: `chosen`, upstream, `origin/HEAD`, `main`, `master`, árbol vacío. `commit` es el merge-base con HEAD.
  - Rama sin upstream con dos commits propios: se listan los cambios de ambos, y no los commits posteriores de `main`.
  - Se combinan commit local, cambio staged, cambio sin stage y archivo nuevo. Un archivo ignorado no aparece.
  - Archivo borrado, renombrado (con `oldPath`) y nuevo vacío.
  - Repo sin commits: todos los archivos salen como `added`.
  - `"con espacio ñ.ts"`, `'a"b.ts'` y `"a\nb.ts"` se listan y leen.
  - Con `color.ui=always`, `diff.noprefix=true` y `diff.external=/bin/false`, los hunks son iguales a los de un repo limpio.
  - CRLF y sin salto final: `splitLines("a\r\nb") ` da `["a","b"]` y los hunks tienen los números correctos.
  - Binario, archivo mayor a `MAX_BYTES` y submódulo: `omitted` correcto y textos `null`.
  - Symlink a `/etc/passwd`: `newText` es el destino del link, no el contenido.
  - `readFile` con `../x` o con una ruta fuera de `listFiles` falla.
  - Tras `listFiles` y `readFile`, el hash de `.git/index` no cambió.
- [ ] **Step 2:** `npx vitest run tests/diff.test.ts` → FAIL.
- [ ] **Step 3: Implementar.** `git diff --no-color --no-ext-diff --no-textconv -M` contra `base.commit`: `--raw --numstat -z` para la lista y `-U3` por archivo para los hunks. Los archivos nuevos salen de `ls-files --others --exclude-standard -z`, con un único hunk sintético.
- [ ] **Step 4:** Mismo comando → PASS.
- [ ] **Step 5:** Commit `feat: compute diff against review base`.

### Task 3: Comentarios persistentes

**Files:** Create `src/core/json-store.ts`, `src/core/anchor.ts`, `src/core/reviews.ts`, `tests/json-store.test.ts`, `tests/anchor.test.ts`, `tests/reviews.test.ts`

**Interfaces — Consumes:** Tareas 1 y 2. **Produces:**
```ts
readJson<T>(file: string, fallback: T): Promise<T>                    // CorruptFileError si no parsea
updateJson<T>(file: string, fallback: T, fn: (v: T) => T): Promise<T>
type Side = "old" | "new"
interface Anchor { path: string; side: Side; startLine: number; endLine: number; code: string[]; before: string[]; after: string[] } // líneas desde 1; contexto <= 3
makeAnchor(path: string, side: Side, start: number, end: number, lines: string[]): Anchor
relocate(a: Anchor, lines: string[]): { startLine: number; endLine: number } | null
interface Message { id: string; author: "user" | "llm"; body: string; createdAt: string; editedAt: string | null }
interface Comment { id: string; anchor: Anchor; status: "open" | "resolved"; messages: Message[]; readCount: number }
interface Draft { key: string; body: string; anchor: Anchor | null }  // key: "new:<path>:<side>:<start>-<end>" | "reply:<commentId>"
interface Review { version: 1; key: string; base: string | null; comments: Comment[]; drafts: Draft[] }
interface LocatedComment extends Comment { path: string; startLine: number | null; endLine: number | null; outdated: boolean }
class ReviewStore {
  constructor(repo: Repo, wt: Worktree)
  file: string
  load(): Promise<Review>
  setBase(ref: string | null): Promise<void>
  addComment(anchor: Anchor, body: string): Promise<Comment>
  reply(commentId: string, author: "user" | "llm", body: string): Promise<Comment>
  editMessage(commentId: string, messageId: string, body: string): Promise<Comment>  // solo mensajes "user"
  setStatus(commentId: string, status: "open" | "resolved"): Promise<Comment>
  deleteComment(commentId: string): Promise<void>
  markRead(commentId: string): Promise<void>
  saveDraft(d: Draft): Promise<void>                                  // body vacío lo borra
}
locateComments(wt: Worktree, base: Base, comments: Comment[]): Promise<LocatedComment[]>
```

- [ ] **Step 1: Tests que fallan de `json-store`:**
  - 20 `updateJson` concurrentes desde 4 procesos dejan el contador en 80.
  - JSON corrupto: `updateJson` lanza `CorruptFileError` con la ruta y no modifica el archivo.
  - Un lock de un proceso muerto se recupera; uno de un proceso vivo hace esperar hasta 5 s y después falla con un mensaje claro.
- [ ] **Step 2: Tests que fallan de `relocate`:**
  - Insertar 2 líneas arriba desplaza el rango 2 líneas.
  - Código modificado o borrado da `null`.
  - Dos coincidencias: gana la que tiene más contexto igual; si empatan, la más cercana.
  - Un `}` cuyo contexto desapareció da `null`, aunque haya otros `}`.
  - Un archivo de una sola línea sin cambios se ubica bien.
  - Pasar el archivo de LF a CRLF no cambia el resultado.
- [ ] **Step 3: Tests que fallan de `ReviewStore`:**
  - Los datos persisten en una instancia nueva, incluidos borradores y base.
  - Dos ramas no comparten comentarios. Tras `git worktree remove` y volver a agregar la rama, siguen ahí.
  - `git status --porcelain` queda vacío después de comentar.
  - `reply` acepta un prefijo único del id (mínimo 4 caracteres) y falla si es ambiguo o no existe.
  - Cuerpo vacío falla. `editMessage` sobre un mensaje `llm` falla.
  - `locateComments` sigue un archivo renombrado y marca `outdated` si el archivo ya no existe.
- [ ] **Step 4:** `npx vitest run tests/json-store.test.ts tests/anchor.test.ts tests/reviews.test.ts` → FAIL.
- [ ] **Step 5: Implementar.** Archivo: `<commonDir>/local-review/reviews/<sha256(key)[0..16]>.json`. Lock con `open(file + ".lock", "wx")` y el pid adentro; escritura en temporal más `rename`. Ids de 8 hex. `relocate` busca coincidencias exactas de `code` y puntúa las líneas de contexto iguales. Acepta la mejor si tiene puntaje >= 1, si el ancla no tenía contexto, o si es única y `code` suma al menos 4 caracteres sin espacios. No reescribe el ancla original.
- [ ] **Step 6:** Mismo comando → PASS.
- [ ] **Step 7:** Commit `feat: persist and relocate review comments`.

### Task 4: CLI para el LLM

**Files:** Create `src/cli.ts`, `tests/cli.test.ts`; Modify `package.json` (bin y build)

**Interfaces — Consumes:** Tareas 1 a 3. **Produces:** `main(argv: string[], io: { cwd: string; stdin: NodeJS.ReadableStream; out(s: string): void; err(s: string): void }): Promise<number>`

- [ ] **Step 1: Tests que fallan:**
  - `comments` imprime esta forma, con ruta y línea vigentes:
    ```
    [a1b2c3d4] src/api.ts:42-43
    > const x = load()
    > return x
    usuario: falta manejar el error
    llm: listo, agregué el catch
    ```
    Suma ` (desactualizado)`, ` (lado viejo)` y ` (resuelto)` al encabezado cuando corresponde. Sin comentarios: `No hay comentarios abiertos.`
  - `comments --json` devuelve `{ worktree, branch, comments: LocatedComment[] }`. `--all` incluye resueltos.
  - Desde el worktree A no aparecen los comentarios de B.
  - `reply a1b2 "texto"` guarda con autor `llm`; `reply a1b2 -` conserva las líneas de stdin.
  - Fuera de un repo, id inexistente y comando desconocido: código 1 y error en stderr.
  - Si `.git` no se puede escribir (sandbox del agente), el error nombra la ruta que necesita permiso.
  - `instructions` menciona `review comments` y `review reply`, y pide no marcar nada como resuelto.
- [ ] **Step 2:** `npx vitest run tests/cli.test.ts` → FAIL.
- [ ] **Step 3: Implementar** con `node:util.parseArgs`.
- [ ] **Step 4:** Mismo comando → PASS; `npm run build && node dist/cli.js instructions` imprime el texto.
- [ ] **Step 5:** Commit `feat: expose comments to LLMs through the CLI`.

### Task 5: Proyectos, highlight y API

**Files:** Create `src/core/config.ts`, `src/highlight.ts`, `src/server/http.ts`, `src/server/api.ts`, `tests/config.test.ts`, `tests/highlight.test.ts`, `tests/server.test.ts`

**Interfaces — Consumes:** Tareas 1 a 3. **Produces:**
```ts
configDir(): string                                                   // LOCAL_REVIEW_HOME o ~/.config/local-review
interface Prefs { view: "unified" | "split" }                         // por defecto "unified"
listProjects(): Promise<{ id: string; commonDir: string; name: string; available: boolean }[]>
addProject(path: string): Promise<Repo>
removeProject(id: string): Promise<void>
getPrefs(): Promise<Prefs>;  setPrefs(p: Prefs): Promise<void>
getToken(): Promise<string>                                           // 32 bytes hex, archivo 0600
type Token = [text: string, light: string, dark: string]
highlight(path: string, text: string): Promise<Token[][]>             // una entrada por línea de splitLines
createServer(opts: { token: string; uiDir: string; version: string }): http.Server
```

API (JSON; `:wt` = `Worktree.id`, resuelto solo entre proyectos agregados):

| Método y ruta | Respuesta o cuerpo |
|---|---|
| GET `/api/health` | `{ version }` |
| GET `/api/projects` | proyectos con `worktrees: { ...Worktree, files, openComments, unread, error }[]` |
| POST `/api/projects`, DELETE `/api/projects/:id` | `{ path }` |
| GET, PUT `/api/prefs` | `Prefs` |
| GET `/api/wt/:wt` | `{ worktree, base, chosenBase, branches, files, comments, drafts, version }` |
| GET `/api/wt/:wt/version` | `{ version }` |
| GET `/api/wt/:wt/file?path=` | `FileContent` más `oldTokens` y `newTokens` |
| PUT `/api/wt/:wt/base` | `{ ref }` |
| POST `/api/wt/:wt/comments` | `{ path, side, startLine, endLine, body, expectedCode }` |
| POST `.../comments/:id/replies`, PATCH `.../comments/:id/messages/:mid` | `{ body }` |
| PATCH, DELETE `.../comments/:id` | `{ status }` |
| POST `.../comments/:id/read` | vacío |
| PUT `/api/wt/:wt/drafts` | `Draft` |

- [ ] **Step 1: Tests que fallan:**
  - Config: agregar dos worktrees del mismo repo deja un proyecto; quitarlo conserva los comentarios; una ruta borrada da `available: false`; `~/x` se expande.
  - Highlight: `.ts`, `Dockerfile` y `.py` dan más de un color; una extensión desconocida da texto plano; un comentario multilínea mantiene su color en la segunda línea; más de 10.000 líneas da texto plano; unir los tokens reproduce cada línea exacta.
  - Seguridad: sin token, 401; `Host: evil.com`, 403; `Origin: http://evil.com`, 403; `:wt` desconocido, 404; ruta estática con `..`, 404.
  - Flujo completo de un comentario por la API. `expectedCode` distinto al código actual da 409.
  - `version` cambia al editar un archivo ya modificado, al responder por CLI, al commitear y al cambiar de rama; sin cambios, es estable.
  - Un worktree roto informa `error` sin impedir que se listen los demás.
- [ ] **Step 2:** `npx vitest run tests/config.test.ts tests/highlight.test.ts tests/server.test.ts` → FAIL.
- [ ] **Step 3: Implementar.** `version` = hash de HEAD, `reviewKey`, commit base, `git status --porcelain=v2 -z`, `mtime` y tamaño de cada archivo cambiado, y `mtime` de la review. El token viaja en el header `X-Review-Token` y se compara en tiempo constante. Temas `github-light` y `github-dark`. Cuerpos de hasta 1 MiB.
- [ ] **Step 4:** Mismo comando → PASS.
- [ ] **Step 5:** Commit `feat: add local API with syntax highlighting`.

### Task 6: Comando `review`

**Files:** Create `src/server/lifecycle.ts`, `tests/lifecycle.test.ts`; Modify `src/cli.ts`

**Interfaces — Consumes:** `createServer`, `getToken`, `addProject`, `currentWorktree`. **Produces:** `ensureServer(): Promise<{ port: number }>`, `stopServer(): Promise<boolean>`; URL `http://127.0.0.1:<port>/#token=<t>&wt=<id>`.

- [ ] **Step 1: Tests que fallan:**
  - Dos `ensureServer()` simultáneos terminan en un solo servidor.
  - Con el puerto 7357 ocupado, usa uno libre.
  - Un `server.json` viejo con pid muerto se ignora; si la versión del servidor no coincide, se reinicia.
  - `review --no-open` dentro de un worktree lo agrega e imprime la URL con su `wt`; fuera de un repo, la imprime sin `wt`.
  - `review stop` lo apaga. Solo mata el pid si `/api/health` respondió con nuestro token.
- [ ] **Step 2:** `npx vitest run tests/lifecycle.test.ts` → FAIL.
- [ ] **Step 3: Implementar.** Proceso separado en segundo plano, con log en `<configDir>/server.log`. Navegador con `open` o `xdg-open`; si falla, basta con la URL impresa.
- [ ] **Step 4:** Mismo comando → PASS.
- [ ] **Step 5:** Commit `feat: launch review app from any folder`.

### Task 7: UI de navegación y diff

**Files:** Create `vite.config.ts`, `src/ui/{index.html,main.tsx,App.tsx,Sidebar.tsx,FileList.tsx,DiffList.tsx,FileDiff.tsx,api.ts,rows.ts,styles.css}`, `tests/rows.test.ts`, `tests/e2e/diff.test.ts`

**Interfaces — Consumes:** API de la Tarea 5. **Produces:**
```ts
type Row = { kind: "line"; type: "ctx" | "add" | "del"; oldLine: number | null; newLine: number | null }
         | { kind: "gap"; id: string; oldStart: number; newStart: number; count: number }
buildRows(c: FileContent, expanded: Record<string, { top: number; bottom: number }>, full: boolean): Row[]
pairRows(rows: Row[]): { left: Row | null; right: Row | null }[]
```

- [ ] **Step 1: Tests que fallan de `rows`:** números correctos en contexto, agregado y borrado; huecos al inicio, entre hunks y al final; expandir 20 líneas achica el hueco; `full` no deja huecos; `pairRows` alinea 2 borradas con 3 agregadas y deja un `null`.
- [ ] **Step 2: Tests e2e que fallan** (Playwright, repo real con dos worktrees):
  - La barra lateral muestra el proyecto, las dos ramas y la cantidad de archivos.
  - Se ven todos los archivos cambiados, uno debajo del otro, con líneas agregadas y borradas y al menos dos colores de texto.
  - Elegir un archivo en la lista lleva a su diff. Al scrollear, la lista marca el archivo visible.
  - Colapsar un archivo oculta su diff. Uno con más de 1.500 líneas cambiadas empieza colapsado con "Mostrar diff".
  - Con 200 archivos cambiados, abrir la review pide como máximo 20 archivos al servidor, y elegir el último lleva a él.
  - Un archivo que deja de tener cambios desaparece de la lista y del diff.
  - Cambiar a lado a lado persiste al recargar. Expandir contexto y "Archivo completo" funcionan.
  - Agregar un proyecto por ruta funciona; una ruta inválida muestra el error.
  - Cambiar la base actualiza la lista.
  - Código con `<img src=x onerror=...>` se ve como texto.
  - Editar un archivo en disco actualiza el diff en menos de 5 s, y el archivo que se está mirando no se mueve de lugar.
  - Ninguna solicitud sale de `127.0.0.1`.
- [ ] **Step 3:** `npx vitest run tests/rows.test.ts tests/e2e/diff.test.ts` → FAIL.
- [ ] **Step 4: Implementar.** `DiffList` muestra todos los archivos en scroll continuo, con encabezado fijo por archivo. Cada `FileDiff` se carga con `IntersectionObserver` al acercarse a la pantalla; antes ocupa una altura estimada según sus líneas cambiadas. Al recargar, solo se vuelven a pedir los archivos ya cargados. El token pasa del hash a `localStorage` y se borra de la URL. `version` cada 1,5 s y proyectos cada 5 s, solo con la pestaña visible. Estados vacíos: sin proyectos, sin cambios, binario, archivo grande. Claro y oscuro por `prefers-color-scheme`.
- [ ] **Step 5:** Mismo comando → PASS. Revisar capturas en ambos temas.
- [ ] **Step 6:** Commit `feat: browse worktrees and diffs`.

### Task 8: UI de comentarios

**Files:** Create `src/ui/Thread.tsx`, `src/ui/Overview.tsx`, `tests/e2e/comments.test.ts`; Modify `src/ui/App.tsx`, `src/ui/FileDiff.tsx`, `src/ui/styles.css`

**Interfaces — Consumes:** API de la Tarea 5 y `Row` de la Tarea 7.

- [ ] **Step 1: Tests e2e que fallan:**
  - Clic en un número de línea abre el editor; arrastrar o shift+clic marca un rango. Guardar muestra el hilo debajo de la última línea, en ambas vistas.
  - Un comentario en una línea borrada queda del lado viejo.
  - Editar, responder, resolver, reabrir y borrar (con confirmación) persisten al recargar.
  - Un borrador sobrevive a recargar la página.
  - `review reply` por CLI aparece en menos de 5 s, sin perder el texto que se está escribiendo, y suma "respuesta nueva" en la barra lateral hasta que se ve el hilo.
  - Revertir el archivo comentado lo saca de la lista y del diff; el comentario queda en el Overview, con su código original.
  - Cambiar el código comentado en un archivo que sigue en el diff saca el hilo del diff y lo deja en el Overview como desactualizado. Un cambio en otra parte del archivo lo deja junto a su línea.
  - En el Overview se puede responder, resolver y reabrir cualquier hilo, también los desactualizados.
  - Ante un 409 se avisa que el código cambió y se conserva el texto.
- [ ] **Step 2:** `npx vitest run tests/e2e/comments.test.ts` → FAIL.
- [ ] **Step 3: Implementar.** Cmd/Ctrl+Enter guarda y Esc cierra conservando el borrador. Borradores con espera de 400 ms. El Overview es una pestaña junto a "Archivos", con la cantidad de abiertos. Lista todos los hilos, con filtro abiertos/todos; los que tienen lugar en el diff llevan a su línea. Los mensajes son texto plano con saltos de línea.
- [ ] **Step 4:** Mismo comando → PASS. Revisar capturas en ambos temas.
- [ ] **Step 5:** Commit `feat: comment on diffs`.

### Task 9: Instalación y documentación

**Files:** Create `README.md`, `tests/package.test.ts`; Modify `package.json` (`files`, `engines`)

- [ ] **Step 1: Test que falla:** `npm pack`, instalar el `.tgz` en un prefijo temporal y, desde un worktree temporal, correr `review --no-open`, pedir la UI y `/api/health`, `review comments` y `review stop`.
- [ ] **Step 2:** `npx vitest run tests/package.test.ts` → FAIL.
- [ ] **Step 3:** Completar el empaquetado y escribir el README: instalación, uso, conexión con el LLM (`review instructions >> CLAUDE.md`), dónde se guardan los datos y límites conocidos (renombrar una rama deja sus comentarios bajo el nombre anterior).
- [ ] **Step 4:** `npm run typecheck && npm run build && npx vitest run` → todo PASS.
- [ ] **Step 5:** Commit `docs: add installation and usage guide`.
