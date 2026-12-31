# local-review

Code review de tus cambios de git, en tu máquina, antes de pushear. Ves el diff
de todos tus proyectos y worktrees, dejás comentarios, y tu LLM los lee, corrige
y responde desde la terminal. No sube nada a ningún lado.

## Instalar

Necesitás Node 22 o más y git 2.36 o más. Anda en macOS y Linux.

```sh
git clone <este repo> && cd local-review
npm install        # también compila la app
npm install -g .   # deja el comando review disponible
```

La app usa la carpeta clonada, así que no la borres. Para actualizar: `git pull && npm install`.

## Usar

```sh
cd ~/code/mi-api   # cualquier carpeta de un repo o worktree
review
```

Se abre el navegador en ese worktree y el proyecto queda agregado. Los demás
worktrees del repo aparecen solos. Para sumar otro repo, "Agregar proyecto" abre el
selector de carpetas del sistema (en Linux usa zenity o kdialog).

El **+** al lado de cada proyecto abre cualquier rama, aunque no tenga worktree
(se ven sus commits, sin tocar tus carpetas), o crea un worktree para una rama
existente o nueva. Los bordes de los paneles se arrastran para cambiar el ancho;
doble clic lo restablece. `review stop` apaga la app.

- **Qué se compara:** todo lo que no pusheaste, incluso lo que no commiteaste. Si
  la rama no está en el remoto, se compara contra el punto donde salió de la
  principal. Podés elegir otra base arriba.
- **Comentar:** clic en un número de línea. Para varias, arrastrá o usá
  shift+clic. Cmd/Ctrl+Enter guarda.
- **Leído:** marca un archivo como revisado y lo colapsa. Si el archivo cambia
  después, se desmarca solo y te avisa.
- **Overview:** todos los comentarios de la rama. Si el código que comentaste
  cambió, el comentario sale del diff y queda ahí con el código original.

## Conectar tu LLM

Sirve cualquiera que pueda usar la terminal. Agregá las instrucciones a tu repo:

```sh
review instructions >> CLAUDE.md   # o AGENTS.md
```

Después pedile: "revisá mis comentarios". Los comandos que usa:

```sh
review comments [--json] [--all]
review reply <id> "lo moví a api.ts"
echo "texto largo" | review reply <id> -
```

Cada worktree ve solo los comentarios de su rama. Resolver es cosa tuya: no hay
comando para eso. Si tu agente corre en un sandbox, necesita permiso para
escribir en `.git/local-review` del repo principal.

## Dónde se guarda todo

| Qué | Dónde |
|---|---|
| Comentarios, respuestas, borradores y base elegida | `.git/local-review/` del repo (nunca se commitea) |
| Proyectos y preferencias | `~/.config/local-review/` |

Límites conocidos: si renombrás una rama, sus comentarios quedan con el nombre
anterior; y si borrás el repo, se borran con él.

## Desarrollo

```sh
npm test            # usa repos temporales y Chromium (npx playwright install chromium)
npm run typecheck
```
