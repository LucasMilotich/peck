# Peck (antes local-review): diseño

Estado: aprobado en conversación (2026-12-30).

## Intención

Revisar los cambios propios antes de pushear, como en un PR pero 100% local, y
que el LLM que escribió el código pueda leer los comentarios, corregir y
responder sin copiar y pegar. El usuario trabaja con muchos git worktrees.

## Objetivos

- Una sola app para varios proyectos; no vive dentro de ningún repo revisado.
- Diff con syntax highlight, unificado o lado a lado, contexto expandible y
  archivo completo.
- Comentarios en una línea o un rango, con hilos.
- El LLM lee y responde por CLI; el usuario resuelve.
- Todo persiste entre reinicios.

## Fuera de alcance

Editar código, hacer push, integrarse con GitHub, crear o borrar worktrees,
sincronizar entre máquinas.

## Anti-objetivos

- Enviar código o comentarios fuera de la máquina. Debe andar sin internet.
- Que los comentarios aparezcan en `git status` o se commiteen.
- Modificar el index, el working tree o las ramas del repo revisado.

## Enfoques

1. **App web local + CLI (elegido).** Un proceso Node sirve la UI y la CLI usa
   el mismo núcleo. Sirve con cualquier LLM que use la terminal.
2. **App de escritorio (Electron/Tauri).** Ventana propia, pero suma empaquetado
   por plataforma sin mejorar la review.
3. **Extensión de VS Code.** Reusa el editor, pero ata al usuario a ese editor y
   complica ver varios proyectos y worktrees juntos.

## Comportamiento

### Proyectos y worktrees

- Proyecto = repo, identificado por su `git-common-dir`. Agregar cualquiera de
  sus carpetas agrega el repo una sola vez.
- Los worktrees se descubren con `git worktree list --porcelain` y se refrescan
  solos. La barra lateral muestra rama, ruta, archivos cambiados, comentarios
  abiertos y respuestas nuevas (no leídas).
- `review` abre la app; dentro de un worktree va directo a él y agrega el repo
  si faltaba. Si el servidor ya corre, lo reutiliza.
- También se agregan proyectos desde la UI con el selector de carpetas del
  sistema; si no hay uno, escribiendo la ruta. Quitar un proyecto
  no borra sus comentarios. Una ruta inexistente se muestra como no disponible.

### Agregados después del primer uso

- El + del proyecto abre una rama sin worktree (solo sus commits, no toca
  carpetas) o crea un worktree para una rama existente, nueva o remota. La app
  nunca borra ramas ni worktrees.
- Los paneles de proyectos y archivos se redimensionan; el ancho persiste.
- Un archivo marcado como leído se colapsa. La marca guarda la huella de lo que
  estaba en pantalla: si cambia cualquiera de los dos lados, se desmarca.

- Los dos paneles se minimizan a una tira; persiste. "Terminal" abre la terminal
  del sistema en la carpeta del worktree (no hay una embebida en la página).
- App de escritorio con Electron: una sola ventana sobre el mismo servidor local.
  `review` la abre (`--browser` usa el navegador, que también es el respaldo si
  la ventana no arranca). Cerrar la ventana apaga el servidor. `review
  install-app` arma la app en la máquina del usuario, así macOS no la bloquea.
- La app, la CLI y las instrucciones para el LLM están en inglés.
- El panel izquierdo filtra proyectos, ramas y worktrees; la lista de archivos
  filtra por nombre o ruta sin sacar archivos del diff.

### Qué se compara

- Del lado nuevo: el working tree, incluidos cambios sin commitear y archivos
  nuevos no ignorados.
- Del lado viejo, el merge-base de HEAD con, en orden: la base elegida para la
  rama; su upstream; la rama principal (`origin/HEAD`, `main`, `master`). Si no
  hay ninguna, o el repo no tiene commits, el árbol vacío.
- Binarios y archivos muy grandes se listan sin mostrar el contenido.

### Pantalla

- El diff muestra todos los archivos cambiados, uno debajo del otro. La lista de
  la izquierda salta a cada uno. Cada archivo se puede colapsar.
- Un archivo que deja de tener cambios sale de la lista y del diff, aunque tenga
  comentarios.
- El Overview reúne todos los hilos de la review, incluidos los que ya no tienen
  lugar en el diff.

### Comentarios

- Atados a la rama. En detached HEAD, atados al worktree.
- Guardan archivo, lado, rango, texto del código y contexto cercano. Al cambiar
  el archivo se reubican buscando ese texto; si no está, quedan
  "desactualizados": salen del diff y se ven solo en el Overview, con el código
  original guardado.
- Estados: abierto y resuelto. Desde la UI se crean, editan, responden,
  resuelven, reabren y borran. Los borradores persisten.

### LLM

- `review comments [--json] [--all]`: comentarios abiertos del worktree actual,
  con id, archivo, línea vigente, código e hilo. `--all` suma los resueltos.
- `review reply <id> <texto>`: responde como LLM; `-` lee de stdin.
- No hay comando para resolver: eso lo hace el usuario.
- Funcionan sin el servidor abierto. Con la UI abierta, las respuestas y los
  cambios de código aparecen solos.
- `review instructions` imprime un texto para CLAUDE.md o AGENTS.md.

### Persistencia

| Qué | Dónde |
|---|---|
| Comentarios, hilos, base por rama, borradores, leídos | `<git-common-dir>/local-review/` |
| Proyectos y preferencias de vista | `~/.config/local-review/` |

Escritura atómica y con lock: UI y CLI pueden escribir a la vez. Un archivo
corrupto nunca se pisa en silencio: se conserva y se informa el error.

### Seguridad

El servidor escucha solo en 127.0.0.1, valida Host y Origin y exige un token
por instalación, para que otra página web no pueda leer el código. Solo se leen
archivos dentro del worktree, sin seguir symlinks hacia afuera.

## Restricciones y decisiones técnicas

TypeScript sobre Node 22; Shiki para el highlight, incluido en el paquete;
macOS y Linux. Git se invoca con argumentos separados, nunca con shell.

## A criterio de quien implementa

Framework de UI, estructura de módulos, formato interno de los datos, umbral de
archivo grande y aspecto visual (claro y oscuro según el sistema).

## Review con IA (0.7)

La app corre la herramienta que ya tiene el usuario (Claude Code, Codex o Gemini
CLI) en modo solo lectura, le pasa el diff numerado por la entrada estándar y
recibe un JSON. La app valida cada comentario y lo guarda: el LLM nunca escribe.
Sus hilos son sugerencias: el LLM que programa solo actúa si el usuario respondió
("Ask to fix"). El estado vive en memoria; cerrar la app corta la review.
