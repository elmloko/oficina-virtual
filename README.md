# Oficina virtual · Base Rebelde

Oficina 2D pixel-art (tema Star Wars, arte original) para asignar tareas a los agentes de `~/.claude/agents`.

    npm install
    npm start        # http://127.0.0.1:4000
    npm test         # server + public

- **Oficina**: cada agente en su sala; trabajando / en cola / por revisar / falló. Clic = ver misión o asignarle una.
- **Tablero**: kanban global (arrastra entre Hangar / Por revisar / Completadas).
- **Un agente o un equipo**: todo se pide en «Nueva misión». Con «Un equipo», el coordinador (Claude) la divide en pasos con dependencias; revisas el plan y lo lanzas. El proyecto y los adjuntos que pongas llegan al coordinador y a cada paso. (En la API sigue siendo `/api/objectives`.)
- **Rutinas**: propias (escribes qué hay que hacer; el nombre y el agente se ponen solos) o desde plantillas. Aparte eliges cuándo: todos los días, de lunes a viernes, los días que marques o cada cierto tiempo, y se cambia después con «Horario»; siempre solo lectura, incluido el informe operativo sobre los Excel de `@Descargas`. Solo corren con el servidor encendido. Una misión se puede **convertir en rutina** (botón en su panel) y una rutina **en misión** (en Rutinas o en el panel de una de sus ejecuciones): se conservan instrucciones, agente, sitio, motor, modelo y modo, aunque al correr sola solo lee.
- **Carpetas extra** (`EXTRA_ROOTS`): fuera de htdocs, siempre solo lectura, visibles como `@Nombre`.
- **Uso**: misiones por agente y por día, auditoría. La interfaz ya no muestra dinero: con suscripción de Claude Code el «costo» era solo una cifra de referencia. Los topes de seguridad (diario y por tarea, en Sistema → Ajustes → Misiones y límites) siguen frenando por dentro.
- **Sistema**: salud (servidor, Claude CLI, Ollama, carpetas), cola en vivo con pausa y cancelación total, actividad del día, fallos, próximas rutinas, registro en vivo, ajustes (presupuesto, timeout, concurrencia por motor) y administración de claves de proveedores (se guardan en `.env`, nunca se muestran).

Motores: Claude (`claude -p`, usa tu suscripción, con acceso a archivos), Ollama local y **modelos en internet**
(Anthropic API, OpenAI, Gemini, OpenRouter, Groq, DeepSeek o cualquier API compatible con OpenAI vía `CUSTOM_LLM`).
Los de internet son solo chat: no ven ni editan archivos; reciben únicamente el texto de la misión. Claves solo en `.env`.
Seguridad: solo 127.0.0.1; proyectos solo dentro de `HTDOCS_ROOT`; editar archivos exige confirmación;
agentes de infraestructura (devops, iac, cloud…) fuerzan solo lectura. Variables en `.env.example`.

## Skins

El botón flotante **Skin** (abajo a la izquierda) cambia el tema de toda la app sin recargar: paleta de la interfaz, decorado de las salas, escena animada del ventanal, emblema, nombres de departamentos y atuendo de cada personaje.

Clásico · Imperio (Estrella de la Muerte) · Rebelión (Yavin 4) · Tatooine · Templo Jedi · Hoth · Mandaloriano · Lado Oscuro (Mustafar) · Rogue One (Scarif) · **Auto** (Tatooine de día, Imperio de noche).

La elección se guarda en el navegador de cada equipo; `?skin=sith` fuerza uno por URL. Para crear otro skin, añade una entrada en `public/skins.js` (las pruebas validan contraste, escena, emblema y atuendos).

## Modos de la oficina: Sistemas y Comando Galáctico (Marketing)

El conmutador de la cabecera cambia toda la oficina. Cada modo tiene sus agentes, salas, tablero y bandeja. En Sistemas el skin cambia el escenario completo. Comando Galáctico conserva su puente orbital y adopta los colores, el emblema y los atuendos del skin elegido.

- **Encender y apagar**: **Sistema → Ajustes → General → Modos de la oficina**. Siempre queda al menos uno encendido y apagar no borra nada. Con uno solo encendido, el conmutador desaparece.
- **Agentes de marketing**: la primera vez que entras se crean 51 en tu carpeta de agentes (`AGENTS_DIR`), repartidos en siete salas: dirección, publicidad, contenido, redes, imagen, video y analítica. Si una actualización trae agentes nuevos y el modo está en uso, se crean al iniciar la oficina. Nunca reemplaza uno tuyo; si borras alguno no reaparece, salvo que pulses «Crear los que faltan».
- Las misiones anteriores a esta función son de Sistemas. Lo que está en curso en el otro modo sigue, y sus pendientes se ven como un número en el conmutador.
- **Imágenes y video**: al elegir esos modos en «Nueva misión» se pone el motor Claude Code (puedes cambiarlo). El agente entrega SVG, HTML, guiones y subtítulos; las fotos y los clips reales los genera OpenRouter (ver «Imágenes y videos con IA»).

## Archivos que entregan los agentes

En los dos modos, cada archivo aparece en el chat debajo de la respuesta que lo trajo, en el panel de la misión y en la vista **Archivos** (con filtros por modo, tipo y agente).

- Llegan de tres formas: escritos en la respuesta (cualquier motor, solo texto: md, csv, html, svg, srt…), guardados en la carpeta de la misión, o creados en el proyecto por un agente que edita.
- La oficina guarda una copia en `data/entregas/<misión>/` (`DELIVERABLES_DIR` para cambiarlo), hasta 50 MB por archivo. Si el agente lo corrige, se guarda como versión nueva. Quitar un archivo borra solo esa copia.
- Nunca se copian archivos ocultos, `.env`, claves ni certificados. Las páginas HTML se ven aisladas y sin ejecutar scripts.

## Responder a un agente

Al tocar un avatar se abre su panel: misión actual con registro en vivo, **última respuesta** y historial. Bajo la última respuesta (y dentro de cada misión terminada del historial) hay un campo para contestarle (Enter envía, Shift+Enter hace salto de línea): la misma misión se vuelve a ejecutar y el agente continúa con la conversación como contexto (`POST /api/tasks/:id/reply`).

- Cada ejecución es independiente (`--no-session-persistence`): la conversación viaja en el prompt (respuesta anterior del agente + mensaje del usuario, últimos 12 mensajes), por eso funciona igual con Claude, Ollama y proveedores en internet. No hay sesión viva a la que inyectar texto: mientras una misión corre, la respuesta se habilita cuando termina.
- Si la misión edita archivos, pide la misma confirmación que al ejecutarla. Respetan los mismos topes de presupuesto, cola y modo de solo lectura de infraestructura.
- No aplica a las misiones en equipo (planes); sí a sus pasos.
- **Detener y editar:** mientras el agente trabaja en una respuesta, la ✕ de «Ahora» la detiene y la **deshace**: la misión vuelve a su estado anterior (con su resultado previo) y tu mensaje reaparece en el campo para corregirlo y reenviarlo; el mensaje equivocado nunca llega al agente. Cancelar una ejecución normal (no una respuesta) la devuelve al Hangar como antes. Lo que ya gastó la ejecución cancelada no se suma (no hay costo parcial); al completar una respuesta, su costo se suma al de la misión.

## Avisos y bandeja de atención

- **Campana «Avisos»** (cabecera): sonido (con timbre propio por skin) y notificación del navegador cuando una misión termina, falla, te hace una pregunta o un plan queda listo. La notificación de escritorio solo sale con la pestaña oculta y hay que dejar la pestaña abierta; el permiso se pide al activar la campana.
- El título de la pestaña muestra `(n)` con lo que espera tu atención.
- **Pestaña «Atención»**: preguntas del agente (heurística: la respuesta termina en pregunta), fallidas, planes por lanzar y resultados por revisar, con responder, aprobar, reintentar, «Al Hangar» y acciones en lote.

## Cambios aislados en una rama git (misiones que editan)

Cuando una misión en modo edición corre en un proyecto git con commits, **no toca el proyecto**: trabaja en una copia aislada (`git worktree` en `data/worktrees/<id>`, rama `oficina/m<id>`; configurable con `WORKTREES_DIR`). Al terminar, sus cambios quedan en un commit de esa rama y el panel muestra «Cambios en archivos» con el diff.

- **Aplicar a mi proyecto**: hace `git merge --no-ff` de la rama en la rama actual del proyecto. Pide confirmación (`confirm:true` en la API); se rechaza si el proyecto tiene cambios sin guardar o está en HEAD desacoplado, y ante un conflicto se aborta el merge sin dejar nada a medias.
- **Descartar**: borra la rama y la copia; el proyecto no se toca. También ocurre al borrar la misión.
- Responder al agente (o reintentar) continúa en la misma rama. Cancelar una ejecución a medias devuelve la copia a su último commit. Si la misión no modificó archivos no queda rama.
- La copia solo trae lo versionado: no incluye `vendor/`, `node_modules/` ni `.env` (lo ignorado por git). Proyectos sin git (o sin commits) se editan en su sitio, y la misión lo avisa porque no se podrá revertir.
- API: `GET /api/tasks/:id/changes`, `POST /api/tasks/:id/apply`, `POST /api/tasks/:id/discard`.

## Revisión cruzada automática

Al crear una misión puedes marcar **revisores** (`reviewer`, `security`, `tester`). Cuando la misión termina bien, se crean y lanzan solas una misión de solo lectura por revisor (`review_of`, dependen de la original):

- Reciben el resultado de la misión original y, si editó archivos en una rama, el **diff** (hasta 20 KB) y leen el código en esa copia aislada.
- Su veredicto llega a la bandeja de atención y se enlaza desde el panel de la misión original («Revisiones automáticas»).
- Se lanzan **una sola vez** (responder o reintentar después no las repite) y solo si la misión original terminó bien. Un revisor que no pueda lanzarse (p. ej. presupuesto diario agotado) deja un aviso en el registro pero nunca marca fallida a la misión original.
- Máximo 4 revisores, sin repetir y sin el propio autor. Cada revisión cuenta para el presupuesto diario.

**En equipo**, las «Opciones avanzadas» valen para todos: el motor y el modelo los usan los pasos (el plan lo hace siempre Claude Code) y cada revisor entra como paso final del plan, con el resultado y los cambios de todos los pasos. Si un paso falla, no se revisa.

**¿Cómo se organiza?** Al elegir «Un equipo» decides quién reparte: un coordinador (solo los agentes necesarios), el líder del mapa (más agentes y un único resultado final) o solo tus super agentes. Se recuerda lo último que usaste. Los super agentes se crean en Sistema → Super agentes.

**Sistema → Agentes**: todos tus agentes por modo (Sistemas y Marketing) y por sala, con buscador y filtros (pueden editar, solo lectura, super agentes, con misiones hechas), cómo les ha ido y «Dar misión» directa. El nombre abre sus misiones. Marca de 2 a 8 y «Crear super agente con ellos» abre el constructor ya relleno; importar y exportar están en su desplegable. Los botones Todos / Sistemas / Marketing muestran solo un modo; quien trabaja en los dos lleva la marca «ambos modos». Si das una misión a un agente del otro modo, la oficina cambia a ese modo y abre allí el formulario.

**Sistema → Super agentes**: primero los tuyos, con «Dar misión», editar, duplicar y borrar; «Misión en equipo con ellos» abre el formulario con el equipo ya elegido, y «Nuevo super agente» despliega el constructor. Puedes mezclar personalidades de Sistemas y de Marketing: el super agente trabaja en el modo donde lo creas (o en el otro, si todas sus personalidades son de allí), y un equipo «solo mis super agentes» usa únicamente los de ese modo.

**Por turnos**: en un equipo los pasos corren **de uno en uno**, en el orden del plan. Cada agente recibe lo que hicieron los anteriores (completo si lo necesita, lo principal si no) y ve sus archivos: el que edita parte de la rama del paso anterior, el que solo lee mira esa copia y, en Documentos, comparten carpeta. Si un paso falla no siguen los que lo necesitan ni los que editan el mismo proyecto; los demás continúan sabiendo que falló. Al aplicar los cambios de un paso entran también los de los pasos sobre los que continúa, así que basta con aplicar el último. Los revisores del final pueden ir a la vez, porque no cambian nada.

**En equipo sobre un servidor**: los pasos que entran al servidor van **de uno en uno**; cada uno espera a los anteriores y recibe lo que hicieron, y si uno falla los siguientes no siguen. Mientras un paso trabaja, ninguna otra misión entra a ese servidor. El plan nunca se lanza solo, los permisos por comando son los de siempre, y ni el coordinador, ni los revisores, ni los colegas consultados tienen acceso al servidor.

## Buscar, exportar y métricas

- **Tablero**: barra de búsqueda (título, descripción, resultado, error, agente, proyecto; sin distinguir acentos; `#12` busca por número) y filtros por agente, proyecto y estado. Muestra «N de M». «⭳ Exportar .md» descarga las misiones filtradas en un solo documento.
- **Una misión**: en su panel, «⭳ .md» (Markdown con metadatos, conversación y resultado) y «⭳ PDF» (abre una versión imprimible; elige «Guardar como PDF»). El contenido se escapa: nunca se interpreta como HTML.
- **Métricas por agente**: pestaña Costos (misiones, tasa de éxito, fallidas, aprobadas, tiempo medio, costo total y por misión) y una línea resumen en el panel de cada agente. Se calculan con las misiones que siguen en el tablero; las eliminadas dejan de contar.

## Adjuntos

- En «Nueva misión» y en el campo de respuesta al agente: botón «📎 Adjuntar» o pega una captura con Ctrl+V. En el panel de una misión se listan (con miniatura si es imagen), se pueden quitar o añadir más.
- Permitidos: imágenes (png, jpg, gif, webp), PDF y texto/código (txt, md, csv, json, log, xml, yml, sql, php, js, ts, css, html). Se comprueba que el contenido coincida con la extensión; SVG y ejecutables se rechazan. Máx. 8 MB por archivo, 10 por misión y 25 MB en total.
- **Claude** recibe la ruta de cada archivo (y `--add-dir` de su carpeta) y los lee con sus herramientas, imágenes y PDF incluidos. **Ollama y proveedores** solo reciben el texto de los archivos de texto (recortado); imágenes y PDF se avisan como no legibles.
- Se guardan en `data/attachments/<misión>/` (`ATTACHMENTS_DIR` para cambiarlo) con nombre generado por el servidor; al eliminar la misión se borran. Se descargan con `nosniff` y CSP `sandbox`, y solo las imágenes se muestran en línea.

## Reuniones: transcribir y saber quién habla

El botón **🎙 Reunión** (cabecera) abre `/reunion.html` en otra pestaña: escucha el micrófono, escribe lo que se dice y separa las voces («Persona 1», «Persona 2»…).

- **Todo es local**: corre en la CPU con `sherpa-onnx-node` (Parakeet v3 para el texto, Silero para detectar voz y WeSpeaker para distinguir personas). La primera vez en cada equipo la página pide descargar los modelos (~700 MB, en `data/modelos-voz`; `VOICE_MODELS_DIR` para cambiarlo); después funciona sin internet.
- **Inicio**: empieza a escuchar con un clic, importa una grabación (mp3, m4a, wav, ogg, webm, mp4; también soltando el archivo) y reúne las **tareas pendientes de todas las reuniones**, filtrables por responsable. El botón 🤖 de una tarea abre «Nueva misión» en la oficina ya escrita (la tarea y el resumen, no la transcripción): no se lanza hasta que la confirmes.
- **Durante la reunión**: el texto aparece en gris mientras se habla y queda fijo, con su voz, al terminar la frase. La barra roja sigue visible en cualquier vista; «⧉ Flotante» abre una ventanita con lo último que se dijo (y su traducción) por encima de Zoom o de cualquier programa. Pon nombres en «Voces»; haz clic en una frase para corregir el texto o quién la dijo. Deja la pestaña abierta: al cerrarla deja de escuchar (se puede continuar con «Seguir escuchando»).
- **Al terminar** se repasan las voces con toda la reunión a la vista. Si salen personas de más o de menos, indica cuántas eran y pulsa «Separar de nuevo»; lo corregido a mano no cambia. Se puede copiar o descargar en `.md`.
- **Audio**: se guarda en `data/reuniones` (~115 MB por hora; `MEETINGS_DIR` para cambiarlo) y se oye en la misma página: al pulsar una marca de tiempo suena desde ahí y la frase que suena se resalta. El reproductor muestra una fila de color por voz y, con líneas punteadas, dónde salieron las tareas; tiene velocidad de 1× a 2×. En «⋯» se descarga en `.wav` o se borra solo la grabación.
- **Tripulación**: cada voz tiene un personaje de la Nave Concordia (`public/meeting-crew.js`, doce diseños originales en pixel-art) que sale en la transcripción, en las tarjetas y en la sala animada, donde mueve la boca quien está hablando. Pulsa el retrato en «Voces» para cambiarlo; si la persona tiene nombre, lo conserva en todas las reuniones. La elección se guarda en el navegador. Los colores siguen al skin y, con «reducir movimiento» activado en el sistema, la escena queda quieta.
- **Atajos** (sin estar escribiendo): espacio reproduce o pausa, ← y → saltan 10 segundos, `M` marca el momento mientras grabas y `/` va a la búsqueda.
- **Nombres propuestos**: si una voz se parece a la de alguien ya nombrado en otra reunión, o si en la conversación queda claro cómo se llama, aparece «¿Es Ana? Sí». Nunca se pone solo. La comparación de voces se hace en este equipo; al borrar una reunión se olvidan sus voces.
- **Resumen y tareas**: «Crear resumen y tareas» saca de la transcripción el resumen, las tareas (con responsable y fecha si se dijeron), lo importante, las decisiones, lo pendiente y los temas, cada punto con su minuto. Se elige el motor: **Claude** recibe el texto por internet (nunca el audio); **LM Studio** lo hace en este equipo, más lento y menos preciso; también valen los proveedores con clave. El **tipo de reunión** (cliente, seguimiento, proyecto, entrevista, clase) añade apartados propios, y puedes escribir qué te interesa destacar. Si no cambiaste el título, se pone uno que dice de qué trató. «Crear el resumen y las tareas al terminar» lo hace solo. Al volver a crear se conservan las tareas hechas y las que escribiste o cambiaste.
- **Mis apuntes**: se guardan solos y la IA los tiene en cuenta; «★ Marcar» anota el minuto mientras grabas.
- **Qué se guarda** (en este equipo): audio, texto, notas y una huella numérica de la voz de cada frase, necesaria para separar de nuevo. «Borrar» elimina todo.
- **Audio de la PC**: con «Oír también la PC» capta a los demás en Zoom, Meet, Teams o un video, aunque uses audífonos. Chrome pide qué compartir: pantalla completa con «Compartir también el audio del sistema», o solo la pestaña de la llamada (una ventana suelta no da sonido). La imagen se descarta. Lo que llega por la PC y por el micrófono nunca se mezcla como una misma persona; si por el micrófono habló solo una, se la nombra «Yo». Se puede añadir a mitad de la reunión con «+ Oír la PC». Suena todo lo del equipo: silencia música y avisos.
- **Reuniones en otro idioma**: la transcripción reconoce sola 25 idiomas europeos (inglés, español, portugués, francés…), aunque se mezclen. Con «Traducir al español» se detecta el idioma de cada frase y se muestra la traducción con el original debajo. Usa el traductor de Chrome (138 o posterior, en computadora): trabaja en el equipo y nada sale a internet. La primera vez descarga cada idioma, y Chrome exige un clic: el inglés se prepara al marcar la casilla y para los demás aparece un botón «Activar…». También traduce reuniones ya grabadas, y las traducciones entran en la búsqueda y en el `.md`.
- **Preguntar**: en una reunión (pestaña «Preguntar», también mientras grabas), en una carpeta o en todas («💬 Preguntar a mis reuniones»). Hay preguntas rápidas (correo de seguimiento, «ponme al día» si te distrajiste…). Las respuestas citan el minuto; al pulsarlo se abre esa frase. La conversación se guarda. Usa el mismo motor que el resumen: con Claude, el texto de esas reuniones sale a internet. Si no cabe todo, se envían las notas y los fragmentos más relacionados con la pregunta, y la respuesta lo avisa.
- **Carpetas y búsqueda**: escribe un nombre en «Carpeta» para crearla o mover la reunión (una carpeta sin reuniones desaparece). «Buscar en todo» mira títulos, transcripciones, notas, tareas y apuntes, sin distinguir acentos, y no usa IA.
- **Límites**: si dos hablan a la vez, la frase queda a nombre de uno; frases de menos de ~1 segundo pueden asignarse mal.
- El proceso de voz va aparte del servidor (`server/voice-worker.js`) y se cierra a los 2 minutos sin uso para devolver la memoria. En Docker hay que reconstruir la imagen (`docker compose up -d --build`).

## Imágenes y videos con IA

Los agentes de marketing pueden pedir fotos, ilustraciones y clips reales (Sistema → Ajustes → **Imágenes y videos con IA**). Usa solo `OPENROUTER_API_KEY`, con saldo en la cuenta: OpenRouter cobra por pieza.

- El agente escribe un bloque `<<<IMAGEN nombre.png 4:5 … IMAGEN>>>` o `<<<VIDEO nombre.mp4 9:16 8s … VIDEO>>>`; en el chat (y en Telegram) aparece un botón «Generar» con el precio aproximado. Nada se paga sin pulsarlo, salvo que enciendas «Imágenes sin preguntar». Los videos siempre se preguntan.
- Tope diario propio (2 USD por defecto), aparte del tope de las misiones. Los precios mostrados son de referencia (diciembre de 2026); el gasto se anota con lo que informa OpenRouter.
- Los videos son clips de 4 a 10 segundos. Con dos o más en una misión aparece «🎬 Unir videos en uno»: eliges el orden y se crea `video-unido.mp4` en tu PC, sin costo. Usa ffmpeg (`FFMPEG_BIN`, el del PATH, el de winget o el que trae Hermes; si no hay, `winget install Gyan.FFmpeg`). En Docker no viene incluido. Si se reinicia a mitad de un video, lo retoma sin volver a pagarlo.
- El agente nunca ve la clave. El prompt sí sale a OpenRouter y al proveedor del modelo.

## Copias de seguridad

Se hacen cuando pulsas «Copiar ahora» (Sistema → Ajustes → **Copias de seguridad**). El interruptor de esa tarjeta, apagado de fábrica, activa además una al día mientras la oficina esté abierta. Se guardan en `D:\Respaldos\oficina-virtual` si existe el disco D:, o en `data/respaldos`; se cambia ahí mismo o con `BACKUP_DIR`.

- Cada copia es un archivo `.zip` completo (`oficina-AAAA-MM-DD_HHMMSS.zip`) que se abre con cualquier programa. Las copias en carpeta de versiones anteriores se siguen listando y restaurando.
- Incluye base de datos, adjuntos, archivos entregados, reuniones, agentes y el `.env` con tus claves y contraseñas, **sin cifrar**: no uses una carpeta compartida ni sincronizada con la nube. **No incluye** las copias de trabajo de git sin aplicar ni los modelos de voz.
- Conserva 7 automáticas, 5 manuales y 3 previas a una restauración; las más viejas se borran solas.
- «Restaurar» reinicia la oficina y antes guarda una copia de lo que tienes. No reemplaza los agentes que ya existen ni cambia los celulares vinculados. Del `.env` solo vuelven las claves que falten: las actuales, las rutas y los puertos no cambian.

## Mandar misiones desde el celular (Telegram)

Un bot de Telegram que hace *long polling*: el PC solo abre conexiones de salida, **no se expone la oficina a internet** (no hay puertos abiertos, túnel ni login que mantener).

1. En Telegram, habla con @BotFather, envía `/newbot` y copia el token.
2. En la oficina, abre Sistema → Ajustes → **Telegram**, pega el token y pulsa «Conectar» (se guarda en `.env`; no hace falta reiniciar).
3. Pulsa «Vincular celular» y envíale al bot, desde tu celular, el código de 6 cifras (un solo uso, 10 minutos, se anula tras 5 intentos fallidos). Ahí mismo se desvincula.

Uso: escribe lo que necesitas y pulsa «Lanzar»; para contestarle a un agente, responde a su mensaje. Los avisos traen botones para ver el resultado, aprobar y recibir los archivos entregados (hasta 50 MB). Comandos: `/estado`, `/pendientes`, `/modo`, `/agentes`, `/nueva [agente] [@proyecto]: título`, `/editar [agente] [@proyecto]: título`, `/cambios 12`, `/ver 12`, `/archivos [12]`, `/responder 12 texto`, `/aprobar 12`, `/cancelar 12`.

Seguridad: solo responde a chats privados vinculados, o listados en `TELEGRAM_ALLOWED_CHATS` (los demás se ignoran sin contestar); las misiones son de **solo lectura** salvo que elijas «Que edite archivos» (máx. 5 nuevas cada 10 min). Editar, contestar a una misión que edita, aplicar y descartar cambios piden confirmar con un botón, y si los cambios ya no son los que viste no se aplican. En proyectos con git se trabaja en una copia hasta que pulses «Aplicar»; sin git se edita directamente y el bot lo avisa antes. Todo eso se apaga en Ajustes → Telegram → «Editar y aplicar desde el celular». Operar servidores, el control total y borrar misiones no se pueden desde Telegram. Los mensajes que escribiste con el PC apagado se descartan al arrancar. Los avisos (terminó, falló, te pregunta) solo llevan el título; el resultado sale de tu PC únicamente cuando lo pides, igual que los archivos (o la pregunta del agente, para poder contestarla). Todo viaja por los servidores de Telegram, así que no lo uses con misiones cuyo contenido sea confidencial.

No implementado a propósito: abrir la propia oficina desde fuera de casa. Exigiría login, HTTPS y un túnel (Cloudflare Tunnel/Tailscale), y hoy la oficina confía en que solo se accede desde `localhost`. Si lo necesitas, lo recomendable es Tailscale (acceso privado entre tus dispositivos) más un login; además habría que permitir su dirección, porque el servidor rechaza todo lo que no llegue como `localhost`.

## Agente automático y pantalla completa

- **Cambiar el título**: ✎ en el panel de la misión, también después de lanzarla (las instrucciones no cambian).
- **Un solo texto**: en «Nueva misión» cuentas qué quieres lograr y el título se pone solo. Sale al instante de tu primera frase (en local); si además se consulta a Claude para elegir agente o para planificar el trabajo del equipo, se usa el nombre corto que él proponga, sin llamadas extra. Por la API, `title` sigue siendo válido y, si lo envías, se respeta.
- **Nueva misión**: el agente por defecto es «🤖 Automático». Primero se decide en local por palabras clave y descripciones (instantáneo y gratis); si hay duda se consulta a Claude (modelo rápido, ~20-30 s, el botón muestra «Procesando…»); solo si ningún agente existente encaja se **crea uno nuevo** (archivo `.md` en la carpeta de agentes, nombre validado, **solo lectura** salvo que la misión edite, sin pisar agentes existentes). Si falla la consulta, se usa la mejor coincidencia local o el agente general `claude`. La decisión queda en el registro de la misión y en la auditoría. Si eliges tú un agente, se respeta. Desde Telegram: `/nueva auto [@proyecto]: título`.
- **Pantalla**: la oficina se escala para que todo el mapa y sus ocho salas quepan en la ventana sin scroll (proporción ~2.2:1); el resto de pestañas se desplazan dentro de su propia área.

## Comunicación entre agentes

- **Cómo funciona**: un agente que necesita la opinión de otro especialista termina su respuesta con `[[CONSULTAR nombre-del-agente: pregunta]]` (el prompt le explica el formato y la lista de agentes). El sistema crea una misión **de solo lectura** para cada colega (`consult_of` apunta a la misión original), y cuando todos responden se las devuelve al agente original, que continúa y entrega el resultado final. La misión original queda «en misión» mientras espera, **sin ocupar cupo** de concurrencia (así no hay bloqueos aunque solo haya 1 Claude a la vez).
- **Límites**: máximo 3 consultas por misión, una sola ronda (en la segunda fase no puede volver a consultar), los colegas consultados, las revisiones automáticas y las rutinas no pueden consultar a otros, y no se puede consultar a un agente inexistente ni a uno mismo. Cancelar la misión original cancela las consultas pendientes. Cada consulta gasta como una misión normal (presupuesto diario y tope por tarea incluidos).
- **Ver cómo interactúan**: en la **Oficina**, un arco punteado une a los dos agentes mientras la consulta está en curso (globo «¿?» en quien pregunta, «…» en quien responde) y un sobre vuela de uno a otro con cada mensaje; bajo el mapa aparece el último mensaje. La pestaña **Comunicaciones** (con contador de consultas en curso) muestra cada conversación como chat; el panel de una misión muestra su conversación y el tablero marca las tarjetas «🤝 consulta de #N».
- **Apagarlo**: botón «Colaboración» en la pestaña Comunicaciones o ajuste `collab` (0/1) en Sistema → Ajustes → Misiones y límites.

## Trabajar y guardar archivos en Documentos

- En **Nueva misión**, el proyecto «📄 Documentos — carpeta nueva por tema» (`+Documentos`) sirve para trabajos que no son código: informes, manuales, tablas, textos… Con «puede editar» (pide confirmación como cualquier edición), la misión crea una **carpeta nueva dentro de Documentos con el nombre de su tema** (el título de la misión; si ya existe otra igual añade `(2)`, `(3)`… y nunca reutiliza ni pisa una existente). El agente solo trabaja dentro de esa carpeta; no ve el resto de Documentos.
- Al terminar, el registro de la misión lista los archivos guardados y el panel de la misión tiene el botón **📂 Abrir carpeta** (abre el Explorador). Si la misión no guardó nada o falló sin crear archivos, la carpeta vacía se retira. Una respuesta posterior sigue en la misma carpeta.
- En solo lectura no se crea carpeta ni se da acceso a Documentos (si necesita un archivo, adjúntalo a la misión).
- La ruta se detecta sola (`OneDrive\Documentos`, `Documents`…); se puede fijar con `DOCS_ROOT` en `.env`.

## Activar / desactivar motores y proveedores

La pestaña **Sistema** se divide en **Resumen** (estado, cola en vivo, actividad, próximas rutinas), **Motores y modelos**, **Ajustes**, **Agentes**, **Super agentes**, **Comunicaciones** y **Registro**. Recuerda la última que usaste.

**Ajustes** tiene un menú por temas: **General** (modos de la oficina y avisos), **Misiones y límites** (topes, cuántas a la vez por motor, colaboración), **Secretos** (cómo usan los agentes tus contraseñas y las guardadas), **Servidores**, **Telegram**, **Imágenes y videos** y **Copias de seguridad**. Las rutinas se gestionan en su propia pestaña, **Rutinas**.

En **Sistema → Motores y modelos** (una tabla: motor · estado · modelo · acciones, en tres grupos: suscripción, en este equipo, internet) puedes apagar con el **interruptor** también **Claude Code** y **Ollama** (pide confirmación para Claude Code), y verás **LM Studio** (servidor local en `http://127.0.0.1:1234/v1`, sin clave; modelo con `LMSTUDIO_MODEL`, o redefínelo con `CUSTOM_LLM`). Un motor apagado desaparece del selector, el modo automático lo esquiva si el otro puede hacer el trabajo, y las misiones que lo exigen se rechazan con un aviso claro (ajuste `engines_off`). La **Cola en vivo** muestra Claude Code, Ollama y otros modelos con su ocupación y las misiones en curso/espera etiquetadas por motor.

**Codex** (el CLI de OpenAI, `codex exec`) es otro motor con su ⏻, su medidor en la Cola en vivo y su cupo («Codex a la vez», 1 por defecto). Usa tu sesión de ChatGPT ya iniciada en esta PC, y sus permisos dependen del modo de la misión: solo lectura (`-s read-only`), editar solo la carpeta de trabajo (`workspace-write`) o control total, sin sandbox. Se elige a mano en «Motor → Codex» (el modo Auto no lo usa). Lo encuentra solo en `~/.codex/packages/app-server-daemon` o en el PATH; si no, define `CODEX_BIN` en `.env`.

**Modelo de Codex no válido:** si el modelo que usaría Codex (el elegido aquí o el de `~/.codex/config.toml`) ya no está en el catálogo de tu cuenta, se avisa en esta tabla y en «Nueva misión» antes de lanzar.

**La especialidad del agente vale con cualquier motor:** Claude Code carga el archivo del agente (`--agent`); a Codex, Ollama, LM Studio y los proveedores de internet la oficina les envía sus instrucciones (hasta 12 000 caracteres, 4000 en los modelos de este equipo). Con un proveedor de internet, ese texto sale de tu PC junto con la misión.

**Modelo de Claude Code y de Codex:** en cada uno de esos dos motores hay un selector «Modelo que usa». La primera opción es siempre **Predeterminado** (no se pasa nada: manda el de tu sesión; para Claude Code indica «hoy: …» con el que usó la última vez). Las otras son Sonnet / Opus / Haiku (Claude Code, alias `--model`) y el catálogo real de Codex (`codex debug models`). La elección vale para las misiones nuevas; en **Nueva misión** puedes elegir otro solo para esa misión. **Ollama y LM Studio** tienen el mismo selector, con la lista de modelos que tengas instalados (sin los de embeddings). El predeterminado de Ollama para el día a día es **gemma3:4b** (★ recomendado): lo probé en esta PC sin GPU y responde directo, en buen español y sin «pensar» largo; antes era llama3.2:3b / qwen3:4b. LM Studio solo lista modelos si su servidor local está encendido; si no, usa el que tengas cargado. Cada misión guarda el modelo con el que corrió de verdad (se ve en su tarjeta y en el panel).

**Llevar el proyecto a otra computadora (modelos de Ollama distintos):** el predeterminado de Ollama ya no está fijo. Si el modelo pedido no está instalado, la misión usa el mejor que haya (el recomendado por la última medición, o el primero instalado de esta lista de preferencia: gemma3:4b, llama3.2:3b, phi4-mini, qwen3:4b, gemma3:1b, llama3.2:1b, o el más liviano) y lo anota en la misión. Para elegir con datos, en **Sistema → Motores y modelos → Ollama → Medir modelos**: hace la misma pregunta en español a cada modelo de chat instalado (de uno en uno, sin los de embeddings, código, visión o razonamiento, y sin los que no caben en la RAM libre), mide tokens por segundo y tiempo, y marca con ★ el **más grande que responde a 4 tok/s o más** (si ninguno llega, el más rápido). Muestra un fragmento de cada respuesta para que juzgues la calidad y un botón «Usar este». El resultado se guarda. No descarga nada: si no tienes modelos, avisa de usar `ollama pull gemma3:4b`.

**Encender servidor:** si Ollama o LM Studio están apagados, su fila en Sistema muestra el botón «Encender servidor» (lanza `ollama serve` o `lms server start --port 1234` sin abrir terminal, espera a que responda y queda anotado en la auditoría). Si los programas no están en su ruta habitual, define `OLLAMA_BIN` / `LMS_BIN` en `.env`.

**LM Studio** tiene el mismo botón «Medir modelos» (aparece cuando su servidor local está encendido: en la app, pestaña *Developer* → *Start Server*). Usa la API nativa de LM Studio (`/api/v0`) para leer los tokens por segundo reales; en versiones que no la tienen mide con el reloj y marca la velocidad con «~» (incluye cargar el modelo). LM Studio no informa el tamaño en disco, así que se estima por el nombre (`7b` ≈ 3.9 GB) y se marca «~». Si el modelo elegido no existe en esa computadora, la misión usa el recomendado por la medición, o el que ya esté cargado, o el primero. Con varios modelos en memoria, LM Studio los carga y descarga solo (auto-evict): la medición puede tardar más en el primer uso de cada uno.

Cada proveedor con clave tiene un botón **⏻ Desactivar / Activar**. Desactivarlo deja de ofrecerlo como motor (selector de misiones y rutinas) y rechaza nuevas misiones con él, **sin borrar la clave** del `.env`; al activarlo vuelve al instante, sin reiniciar. La opción se guarda en la base de datos (ajuste `providers_off`) y queda anotada en la auditoría. «Probar» sigue funcionando con un proveedor desactivado, para comprobar su clave.

## Iniciar en Windows

Doble clic en `iniciar-oficina.cmd` (o `npm start` en una cmd) y entra en http://localhost:4000. Así la oficina usa el Claude Code, Codex y Ollama de tu PC. No la abras a la vez que la de Docker: las dos usan el puerto 4000 (`docker compose stop` para parar la de Docker).

### Reiniciar y detener desde la web

En **Sistema → Resumen → Servidor de la oficina** están los botones **Reiniciar**, **Recargar página** y **Detener**; no hace falta abrir una consola.

- Si cambia el código de `server/`, la web avisa sola con un botón «Reiniciar ahora». Al terminar, la página se recarga.
- Si hay misiones en curso o en espera, pide confirmación: se cancelan y vuelven al Hangar.
- Con la oficina detenida, la misma dirección muestra un botón **Encender oficina**. Si el servidor no logra arrancar, ahí se ve el error.
- Funciona porque `iniciar-oficina.cmd`, `iniciar-oficina-oculto.vbs` y `npm start` abren `server/launcher.js`, que lanza el servidor y espera. Con `npm run dev` o `node server/index.js` los botones salen desactivados.
- Para cerrarla del todo (también la pantalla de «Oficina detenida») usa `detener-oficina.cmd`.
- En Docker solo está «Reiniciar»; para detenerla usa Docker Desktop.

## Ejecutar en Docker (con los modelos de tu PC)

Los modelos no se copian al contenedor: la oficina les habla a Ollama y LM Studio de tu PC por `host.docker.internal`.

1. Abre Docker Desktop y deja encendido Ollama y/o el servidor local de LM Studio.
2. `docker compose up -d --build` y entra en http://localhost:4000 (otro puerto: `OFICINA_PORT=4100 docker compose up -d`).
3. Claves de API (opcional): `docker cp .env oficina-virtual:/app/data/.env` y `docker compose restart`, o ponlas desde Sistema.
4. Claude Code viene instalado. Inicia sesión **una vez**: `docker exec -it oficina-virtual claude auth login`. La sesión queda en el volumen `claude-home` (separada de la de tu PC) y sobrevive a reinicios y `--build`.

Arranca sola al abrir Docker Desktop (`restart: unless-stopped`). Si Docker Desktop se abre al iniciar Windows, la oficina queda lista al encender el PC.

Monta `C:\xampp\htdocs` (proyectos), `OneDrive\Documentos`, `Descargas` (solo lectura) y `~/.claude/agents` (con escritura, para importar agentes). La base de datos es propia del contenedor (volumen `oficina-data`), no la del PC.

El código de la oficina también está montado en vivo: lo que cambies en `public/` se ve al recargar la página, y un cambio en `server/` reinicia el servidor solo (`server/watch-poll.js`, unos 2 s). Solo hace falta `docker compose up -d --build` si cambias `package.json` o el `Dockerfile`.

Limitaciones dentro del contenedor: Codex no está instalado, el contenedor corre como el usuario `node` (no root), el modo «Control total» ejecuta `sh` de Linux en vez de PowerShell y no ve tu Windows, y los botones «Encender servidor» no pueden arrancar Ollama ni LM Studio del PC.
