# Panel de AI review con varios revisores: diseño

Estado: pendiente de aprobación (2026-12-31).

## Intención

Comparar lo que opinan distintos modelos sobre el mismo cambio sin perder de
vista el código. (El porqué es una lectura nuestra, no lo dijo el usuario.)
Hoy la AI review es un diálogo que tapa el diff, con tres herramientas fijas,
sin elegir modelo y de a una por rama.

## Objetivos

Pedido por el usuario:

- Un panel a la derecha o abajo, intercambiable.
- Configurar ahí distintos LLM: Claude Code, Codex, OpenCode (varios modelos),
  LLM local, etc.
- Ver los skills y agentes de cada revisor.
- Correr varios revisores en paralelo.

Propuesto por nosotros: además de verlos, elegir cuáles se usan.

## Fuera de alcance

Chat con el revisor, crear o editar skills y agentes, guardar claves, unir
comentarios repetidos entre revisores, historial de reviews.

**No puede pasar:** que un revisor modifique archivos, o que una rama en review
logre ejecutar algo en la máquina.

## Enfoques

1. **Peck inyecta las instrucciones.** Lee el skill o agente y lo suma al
   pedido. Igual en todas las herramientas, pero ignora su modelo, sus
   herramientas y sus archivos.
2. **Cada herramienta carga los suyos (elegido por el usuario).** Se comportan
   como en la terminal. A cambio, no todas ofrecen lo mismo y hay que limitar
   los permisos en cada una.

## Panel

- El botón "AI review" lo abre y lo cierra. Reemplaza al diálogo y al aviso.
- Va a la derecha (340 px) o abajo (280 px). Un botón lo cambia de lado y el
  borde ajusta el tamaño, también con teclado. Se recuerdan lado, los dos
  tamaños y si estaba abierto, como las otras preferencias.
- Está disponible en Files y en Overview.
- Con el panel cerrado, el botón indica si hay reviews corriendo o si alguna
  terminó y todavía no se vio.
- La interfaz está en inglés, como el resto de la app.

```
┌ AI review                      [⬓] [×] ┐
│ ☑ Claude · Opus           3 comments ✎ │
│ ☑ OpenCode · GLM   reviewing…   [Stop] │
│ ☐ Ollama · Qwen                      ✎ │
│ + Add reviewer                         │
│ Focus (optional) [___________________] │
│ [Review with 2]                        │
└────────────────────────────────────────┘
```

## Revisores

- Campos: nombre, herramienta, modelo (opcional: vacío usa el de la
  herramienta), agente (opcional), skills elegidos. El servidor local lleva
  dirección y modelo, ambos obligatorios.
- Se guardan en la configuración del usuario y sirven para todos los proyectos.
  Los que están tildados también se recuerdan.
- La primera vez, la lista se arma con las herramientas instaladas. Después
  manda lo que el usuario deje. Si no hay ninguna instalada no se guarda nada,
  y el panel ofrece agregar un servidor local.
- Un revisor cuya herramienta ya no está se muestra deshabilitado, con el motivo.
- Modelo: con OpenCode, lista de `opencode models`. En las demás, texto libre.
- Dos revisores no pueden tener el mismo nombre: con él firman los comentarios.

## Skills y agentes

- Al editar un revisor se listan los suyos con nombre, descripción, origen
  (tuyo / del proyecto) y un "ver" que muestra el texto del archivo.
- El listado depende del worktree abierto. Un skill o agente elegido que no
  existe en otro proyecto se saltea y el resultado lo avisa.
- Los del proyecto arrancan desmarcados y se guardan por proyecto: marcar
  "convenciones" en uno no lo activa en otro. Vienen de la rama en review y
  pueden traer instrucciones para que el revisor la apruebe.
- Solo están disponibles los skills marcados; el pedido los nombra e indica
  usarlos.

| Herramienta | Agente | Skills |
|---|---|---|
| Claude Code | sí | sí |
| OpenCode | sí | sí |
| Codex | no: solo tiene subagentes | sí |
| Gemini CLI | no: no se elige por corrida | sí |
| Servidor local | no | no |

El panel lo aclara en las herramientas que no los ofrecen.

## Ejecución en paralelo

- Cada revisor corre por separado, con su estado, resumen, error, tiempo máximo
  (15 min) y botón para parar. Que uno falle no afecta a los otros.
- El mismo revisor no puede correr dos veces a la vez en la misma rama. Se
  pueden lanzar otros mientras hay uno corriendo.
- Todos reciben los mismos cambios y los comentarios que ya había al lanzarlos.
  No ven los de los otros, así que puede haber repetidos.
- Los comentarios se validan, guardan y firman como hoy.
- Los resultados viven en memoria; cerrar la app corta las reviews.

## Seguridad

Ninguno puede editar. Claude Code y OpenCode tampoco ejecutan comandos. Codex sí
puede ejecutarlos, dentro de su sandbox de solo lectura, como hoy.

Probado el 2026-12-31:

- **OpenCode 1.19.6:** restringir permisos en general NO alcanza: un agente con
  `bash: allow` lo recupera. Repetir la restricción sobre ese agente sí lo
  bloquea. Se lanza siempre con un agente explícito y restringido (`plan` si no
  se eligió ninguno).
- **OpenCode:** desactivar la configuración del proyecto saca sus agentes, pero
  no los skills de `.claude/skills`. Por eso los skills van con lista permitida.
- **Claude Code 2.1.358:** `--tools` limita incluso a un agente que pide `Bash`
  y `bypassPermissions`.
- **Codex:** `skills.config` permite apagar un skill para una corrida.

A comprobar antes de programar cada parte, con una prueba automática cuando se
pueda. Si no se cumple, esa opción no se ofrece:

- Claude Code: que los hooks y los comandos embebidos de skills y agentes no se
  ejecuten.
- Claude Code: cargar un skill o agente del proyecto sin cargar el resto de su
  configuración, que puede traer comandos propios.
- OpenCode: usar un agente del proyecto sin cargar sus plugins, que son código.
- Gemini: apagar skills por corrida sin tocar la configuración del usuario.

Servidor local: `http` o `https`, API compatible con OpenAI
(`/v1/chat/completions`), sin clave. La consulta sale del servidor de Peck. El
modelo ve solo los cambios. El panel muestra la dirección a la que va el código.

## Decisiones menores (nuestras)

- Las llamadas de la app pasan de una review a una lista por rama.
- Borrar un revisor que está corriendo primero lo para.
- Si los cambios no entran en el contexto del modelo local, se muestra el error
  del servidor; no se parten en pedazos.
- README y el texto que nombra las herramientas soportadas se actualizan.

## Pruebas

- Con herramientas falsas, como hoy: argumentos exactos de cada una, dos
  revisores en paralelo, parar uno sin afectar al otro, y uno que falla.
- Un agente que pide permisos de edición no los obtiene.
- Un skill del proyecto no se usa si no se marcó en ese proyecto.
- Servidor local falso: respuesta válida, error y caído.
- En el navegador: abrir, cambiar de lado, ajustar tamaño, recargar y que se
  conserve; agregar, editar y borrar un revisor; lanzar dos.
- Sin cuentas reales, la calidad de las respuestas la comprueba el usuario.

## Queda para quien lo construya

Estructura del código, formato guardado y aspecto fino, siguiendo lo existente.
