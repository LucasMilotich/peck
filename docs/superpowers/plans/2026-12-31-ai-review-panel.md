# AI review panel Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Un panel acoplable donde se configuran varios revisores, con sus skills y agentes, y se lanzan en paralelo sobre los mismos cambios.

**Architecture:** Los revisores se guardan en la config del usuario. Un módulo lista skills, agentes y modelos; otro traduce revisor + elección a un comando con permisos fijados por Peck, o a una llamada HTTP si es local. `AiReviews` pasa de una corrida por rama a una por rama y revisor. La UI reemplaza el diálogo y el aviso por un panel.

**Tech Stack:** El existente. Sin dependencias nuevas.

**Spec:** `docs/superpowers/specs/2026-12-31-ai-review-panel-design.md`

## Global Constraints

- UI, CLI y README en inglés. Código en inglés. Sin dependencias nuevas.
- Ningún revisor edita. Claude Code y OpenCode no ejecutan comandos.
- Listar o lanzar nunca ejecuta código de la rama: las herramientas se consultan con cwd en el home del usuario, y lo del proyecto lo lee Peck como texto.
- No se leen de vuelta ni se guardan claves. De `opencode debug config` solo se usa `agent`.
- Límites actuales sin cambios: 15 min y 5.000.000 caracteres por revisor, `MAX_DIFF` 400.000.
- Panel: 340 px a la derecha (inicial), 280 px abajo.
- Tests con herramientas falsas; nunca gastan una cuenta real.

## Review Focus

1. **Modelo local que tarda más de 5 minutos en contestar:** se espera hasta los 15. `fetch` de Node corta a los 5, por eso se usa `node:http(s)` (Tarea 3).
2. **Skill del proyecto con el mismo nombre que uno propio:** se usa el propio salvo que se marque el otro (Tareas 2 y 3).
3. **`SKILL.md` del proyecto que es un symlink hacia afuera del repo:** no se lista (Tarea 2).
4. **Un revisor se edita o borra mientras corre:** la corrida sigue con lo que tenía; al borrarlo se para (Tarea 4).
5. **Ventana angosta con el panel a la derecha:** el diff sigue siendo usable y el panel no se sale de la pantalla (Tarea 5).

## Estructura

```
src/core/reviewers.ts    tipos, validación y guardado de revisores
src/server/extras.ts     skills, agentes y modelos de cada herramienta
src/server/agents.ts     ubicar herramientas, armar el comando, ejecutarlo
src/server/local-llm.ts  API compatible con OpenAI
src/server/ai-review.ts  corridas por rama y revisor
src/ui/AiPanel.tsx       panel, lista, foco, resultados (reemplaza AiReview.tsx)
src/ui/ReviewerForm.tsx  alta y edición, skills y agentes
src/ui/Resizer.tsx       también borde izquierdo y superior
```

---

### Task 1: Revisores guardados

**Files:** Create `src/core/reviewers.ts`, `tests/reviewers.test.ts`. Modify `src/core/config.ts` (`Config.reviewers?`; exportar lectura y escritura de la config).

**Produces:**
```ts
type ToolId = "claude" | "codex" | "gemini" | "opencode" | "local";
interface Choice { agent: string | null; skills: string[] }
interface Reviewer {
  id: string; name: string; tool: ToolId; model: string; url: string; selected: boolean;
  own: Choice;                       // los del usuario
  project: Record<string, Choice>;   // por id de proyecto; su agent, si hay, gana
}
type ReviewerInput = Omit<Reviewer, "id">;
listReviewers(installed: { id: ToolId; name: string }[]): Promise<Reviewer[]>
addReviewer(input: ReviewerInput): Promise<Reviewer>
updateReviewer(id: string, change: Partial<ReviewerInput>): Promise<Reviewer>   // NotFoundError
removeReviewer(id: string): Promise<void>
```

- [ ] **Step 1: tests que fallan:**
  - sin guardar nada y con Claude y Codex instalados: devuelve y guarda esos dos con `model: ""`, y solo el primero con `selected: true`
  - si no hay nada instalado devuelve `[]` sin guardar; al instalarse algo después, aparece
  - después de borrar todos, la lista sigue vacía aunque haya herramientas
  - rechaza nombre vacío o repetido (sin distinguir mayúsculas), herramienta desconocida, `local` sin modelo y direcciones que no sean `http:`/`https:` o que lleven usuario y clave
  - `updateReviewer(id, { project: { p1: … } })` conserva lo elegido en `p2`
  - los proyectos y preferencias ya guardados no se tocan
- [ ] **Step 2:** `npx vitest run tests/reviewers.test.ts` falla porque no existe el módulo.
- [ ] **Step 3:** implementar con `updateJson`, como `addProject`.
- [ ] **Step 4:** el mismo comando pasa, y también `tests/config.test.ts`.
- [ ] **Step 5:** commit `Save the reviewers of the AI review`.

### Task 2: Listar skills, agentes y modelos

**Files:** Create `src/server/extras.ts`, `tests/extras.test.ts`. Modify `src/server/agents.ts` (exportar `locate`; sumar OpenCode), `tests/helpers/agent.ts` (varios comandos falsos con respuestas según los argumentos).

**Produces:**
```ts
interface Extra {
  name: string; description: string; origin: "own" | "project";
  text: string;            // lo que muestra "ver"
  path: string | null;     // archivo del que salió
}
interface AgentExtra extends Extra { model: string | null; options: Record<string, unknown> }
interface Extras {
  agents: AgentExtra[] | null;   // null: la herramienta no permite elegir
  skills: Extra[] | null;
  canPickSkills: boolean;        // false en Gemini
  models: string[];              // vacío: texto libre
}
listExtras(tool: ToolId, projectDir: string | null): Promise<Extras>   // null: rama sin worktree
```

De dónde sale cada uno (`~` es el home, `.` es `projectDir`):

| | propios | del proyecto |
|---|---|---|
| Claude skills | `~/.claude/skills/*/SKILL.md` | `./.claude/skills/*/SKILL.md` |
| Claude agentes | `~/.claude/agents/**/*.md` | `./.claude/agents/**/*.md` |
| Codex skills | `~/.codex/skills`, `~/.agents/skills` | `./.agents/skills`, `./.codex/skills` |
| Gemini skills | `~/.gemini/skills`, `~/.agents/skills` | no se ofrecen |
| OpenCode skills | `opencode debug skill` | `./.opencode/{skill,skills}`, `./.claude/skills`, `./.agents/skills` |
| OpenCode agentes | `opencode debug config`, clave `agent` | `./.opencode/{agent,agents}/*.md` |
| OpenCode modelos | `opencode models` | — |

`CODEX_HOME` y `CLAUDE_CONFIG_DIR` se respetan. Los comandos corren con cwd en el home, `OPENCODE_DISABLE_PROJECT_CONFIG=1`, `OPENCODE_DISABLE_AUTOUPDATE=1` y 20 s de límite.

- [ ] **Step 1: tests que fallan:**
  - cada fila de la tabla aparece con nombre, descripción, origen y texto
  - frontmatter: con comillas, bloques `>` y `|`, CRLF, y sin frontmatter (el nombre sale de la carpeta o archivo)
  - un `SKILL.md` del proyecto cuyo destino real está fuera de `projectDir` no aparece
  - propio y del proyecto con el mismo nombre: aparecen los dos, cada uno con su origen
  - con `projectDir: null` no hay nada del proyecto
  - si `opencode debug config` trae `provider.x.options.apiKey`, esa clave no está en `JSON.stringify(extras)`
  - si OpenCode falla, el error lleva su mensaje; no se devuelve una lista vacía
  - se omiten los agentes de OpenCode con `disable: true`
- [ ] **Step 2:** `npx vitest run tests/extras.test.ts` falla.
- [ ] **Step 3:** implementar. El lector de frontmatter cubre solo claves de primer nivel con texto; el resto se ignora.
- [ ] **Step 4:** pasa.
- [ ] **Step 5:** commit `List the skills, agents and models of each tool`.

### Task 3: Ejecutar un revisor con permisos de Peck

**Files:** Modify `src/server/agents.ts`. Create `src/server/local-llm.ts`, `tests/agents.test.ts`, `tests/local-llm.test.ts`.

**Consumes:** `Reviewer`, `listExtras`.

**Produces:**
```ts
interface Setup { agent: AgentExtra | null; skills: Extra[]; missing: string[] }
resolveSetup(r: Reviewer, extras: Extras, projectId: string): Setup
askReviewer(r: Reviewer, setup: Setup, extras: Extras, prompt: string, cwd: string, signal: AbortSignal): Promise<string>
askLocal(url: string, model: string, prompt: string, signal: AbortSignal): Promise<string>
```

Comandos. El pedido va siempre por stdin; si hay modelo se agrega `--model <m>` (`-m` en OpenCode):

- **Claude:** `-p --tools Read,Grep,Glob[,Skill] --setting-sources user --strict-mcp-config --settings <json>`. `Skill` solo si hay skills elegidos.
  - settings: `disableAllHooks: true`, `disableSkillShellExecution: true`, `skillOverrides` en `"off"` para cada skill propio no elegido, y `enabledPlugins` en `false` para cada plugin de la configuración del usuario.
  - agente: `--agents {"peck-reviewer":{description,prompt,model?}} --agent peck-reviewer`. No se pasan `tools`, `hooks`, `mcpServers` ni `permissionMode`.
  - skills del proyecto: se copian a un plugin temporal llamado `peck` (`--plugin-dir`), sin seguir symlinks, y se borran al terminar. Se nombran `peck:<skill>`.
- **OpenCode:** `run --agent peck-reviewer`, con las dos variables de la Tarea 2 más `OPENCODE_DISABLE_EXTERNAL_SKILLS=1` y `OPENCODE_CONFIG_CONTENT`:
  - `agent.peck-reviewer`: `mode: "primary"`, `prompt`, `model` y opciones del agente elegido, y `permission: {"*":"deny",read,grep,glob,list:"allow",skill:{"*":"deny",<elegidos>:"allow"}}`
  - `skills.paths`: carpetas de los skills elegidos
- **Codex:** `exec --sandbox read-only -c skills.config=[{path,enabled=false},…] -`, con la ruta de cada skill listado y no elegido.
- **Gemini:** como hoy.
- **Prioridad del modelo:** el del revisor gana al del agente.
- **Con skills elegidos,** el pedido empieza con `Use these skills for this review: a, b.`

- [ ] **Step 1: tests que fallan** (la herramienta falsa guarda argumentos, entorno y stdin):
  - Claude, OpenCode y Codex: argumentos y entorno exactos con y sin modelo, agente y skills
  - un agente de OpenCode con `permission: {"*":"allow",bash:"allow"}` y uno de Claude con `tools: Bash`, `hooks` y `permissionMode: bypassPermissions`: nada de eso llega al comando
  - propio y del proyecto con el mismo nombre: se pasa la ruta del elegido
  - un elegido que ya no existe queda en `missing` y la corrida sigue
  - un agente del proyecto elegido en `p1` no se usa en `p2`
  - el plugin temporal no queda en disco, ni al terminar ni al parar
  - `askLocal`: acepta la dirección con o sin `/v1` y barra final; manda `{model, messages, stream: false}` y devuelve `choices[0].message.content`
  - `askLocal`: ante 404 muestra el mensaje del servidor; apagado dice `Could not reach <url>`; no sigue redirecciones; corta al abortar y a los 5.000.000 caracteres; usa el límite de 15 min
- [ ] **Step 2:** `npx vitest run tests/agents.test.ts tests/local-llm.test.ts` falla.
- [ ] **Step 3:** implementar.
- [ ] **Step 4:** pasa.
- [ ] **Step 5: comprobar con las herramientas reales**, en una carpeta temporal y contra un modelo falso en `127.0.0.1`: a OpenCode se le ofrecen solo `glob, grep, read, skill`, y el plugin del proyecto no corre. Claude Code con un skill que hace `touch` no crea el archivo.
- [ ] **Step 6: proyectos en los que el usuario confió.** Probar si un servidor MCP en `.codex/config.toml` y en `.gemini/settings.json` arranca durante la review. Si arranca, forzar la carpeta como no confiable en esa corrida (`-c projects."<ruta>".trust_level="untrusted"`, `GEMINI_CLI_TRUST_WORKSPACE=false`) y sumar un test del argumento. Si ni así se evita, avisar al usuario antes de seguir.
- [ ] **Step 7:** commit `Run each reviewer with the permissions of Peck`.

### Task 4: Varias corridas y API

**Files:** Modify `src/server/ai-review.ts`, `src/server/api.ts`, `src/core/prefs.ts`, `tests/ai-review.test.ts`, `tests/server.test.ts`.

**Produces:**
```ts
interface AiReview { id: string; reviewer: string; name: string; status: "running" | "done" | "failed"; startedAt: string;
  added: number; skipped: number; omitted: string[]; missing: string[]; summary: string; error: string | null }
class AiReviews {
  list(store): AiReview[]
  start(target, reviewer: Reviewer, focus: string): void
  clear(store, reviewerId: string): void
  forget(reviewerId: string): void     // en todas las ramas
  stopAll(): void
}
Prefs += { aiOpen: boolean; aiSide: "right" | "bottom"; aiWidth: number; aiHeight: number }
```

| Ruta | |
|---|---|
| `GET /reviewers` | `{ reviewers: (Reviewer & { problem: string \| null })[], tools: { id, name, installed }[] }` |
| `POST /reviewers`, `PUT /reviewers/:id`, `DELETE /reviewers/:id` | borrar llama a `forget` |
| `GET /wt/:id/extras?tool=` | `Extras` |
| `POST /wt/:id/ai` | `{ reviewers: string[], focus }` |
| `DELETE /wt/:id/ai/:reviewer` | para u olvida esa corrida |

`state.ai` pasa a `AiReview[]`. Se quita `GET /agents`.

- [ ] **Step 1: tests que fallan** (y adaptar los actuales):
  - dos revisores corren a la vez y cada comentario lleva el nombre del suyo
  - parar uno no corta al otro; que uno falle no cambia al otro
  - lanzar uno que ya corre da 409 y no arranca ninguno del pedido; lanzar otro distinto funciona
  - lista vacía o revisor desconocido: 400, sin arrancar nada
  - todos reciben los comentarios que había al lanzarlos
  - `version` cambia cuando cambia cualquiera de las corridas
  - editar un revisor que corre no cambia el nombre con el que firma; borrarlo termina su proceso
  - un revisor con la herramienta desinstalada trae `problem`
  - `aiSide: "left"` y `aiWidth: 5` dan 400
- [ ] **Step 2:** `npx vitest run tests/ai-review.test.ts tests/server.test.ts` falla.
- [ ] **Step 3:** implementar. La lectura del diff se hace una vez por pedido y se comparte.
- [ ] **Step 4:** pasa.
- [ ] **Step 5:** commit `Run several AI reviews at the same time`.

### Task 5: Panel

**Files:** Create `src/ui/AiPanel.tsx`, `tests/e2e/ai-panel.test.ts`. Delete `src/ui/AiReview.tsx`. Modify `src/ui/App.tsx`, `src/ui/Resizer.tsx`, `src/ui/styles.css`, `tests/e2e/comments.test.ts`.

**Produces:** `Resizer` suma `edge: "right" | "left" | "top"`; las flechas siguen la dirección visual. `AiPanel({ state, prefs, onPrefs, onSee })`.

Textos: botón `AI review` (con `aria-expanded`), `Move to bottom` / `Move to right`, `Close AI review`, `Add reviewer`, `Focus (optional)`, `Review with N`, `Stop`, `See comments`. Con el panel cerrado, el botón dice `AI review · N running` o `AI review · done` hasta que se abra.

- [ ] **Step 1: tests que fallan** en el navegador:
  - abrir, mover abajo, ajustar con el teclado y recargar: se conservan lado, tamaño y abierto
  - lanzar dos y ver los dos estados; parar uno; el otro termina y `See comments` lleva al Overview
  - uno que falla muestra su error y se puede cerrar
  - con el panel cerrado, el botón muestra que corre y que terminó
  - lo tildado se conserva al recargar; con nada tildado o sin cambios no se puede lanzar
  - a 900 px de ancho, el panel entra en la ventana y el diff mide al menos 200 px
  - se ve en Files y en Overview
- [ ] **Step 2:** `npx vitest run tests/e2e/ai-panel.test.ts` falla.
- [ ] **Step 3:** implementar.
- [ ] **Step 4:** pasa, y también `tests/e2e/comments.test.ts` y `tests/e2e/diff.test.ts`.
- [ ] **Step 5:** commit `Show the AI review in a panel`.

### Task 6: Alta y edición de revisores

**Files:** Create `src/ui/ReviewerForm.tsx`. Modify `src/ui/AiPanel.tsx`, `src/ui/styles.css`, `tests/e2e/ai-panel.test.ts`, `README.md`, `package.json` (0.8.0), `package-lock.json`.

**Consumes:** rutas de la Tarea 4. El formulario se abre dentro del panel, en lugar de la lista.

- [ ] **Step 1: tests que fallan** en el navegador:
  - agregar uno de OpenCode eligiendo modelo de la lista, agente y un skill; al lanzarlo, el comando falso los recibe
  - los skills del proyecto arrancan destildados, con la etiqueta `from this project`, y `View` muestra su texto como texto, no como HTML
  - Gemini muestra sus skills sin casillas y con `Gemini CLI decides which ones to use.`; Codex dice `Codex does not let you choose an agent.`
  - servidor local: pide dirección y modelo, muestra `Your code will be sent to <dirección>`, y el error de validación aparece sin perder lo escrito
  - cambiar de herramienta limpia modelo, agente y skills
  - editar y borrar; el borrado pide confirmación
- [ ] **Step 2:** `npx vitest run tests/e2e/ai-panel.test.ts` falla.
- [ ] **Step 3:** implementar.
- [ ] **Step 4:** pasa.
- [ ] **Step 5:** actualizar la sección AI review del README: herramientas, tabla de skills y agentes, y que cada revisor manda el código a su proveedor.
- [ ] **Step 6:** `npm run typecheck`, `npx vitest run` y `npm run build` sin errores. Capturas del panel a la derecha, abajo y del formulario, en claro y oscuro.
- [ ] **Step 7:** commit `Set up reviewers from the panel`, push, y actualizar la descripción del PR.
