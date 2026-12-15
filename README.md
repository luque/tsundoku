# Tsundoku

Gestor de bibliotecas personales. Los datos viven en un CSV tuyo, que puedes abrir con Excel o LibreOffice.

## Empezar

Hace falta Node 24 o posterior.

```bash
npm install
npm run escritorio      # ventana de escritorio
```

O solo el servidor, para usarlo desde el navegador en <http://localhost:4321>:

```bash
npm run build && npm start
```

`npm run empaquetar` crea en `instaladores/` un AppImage (en Linux) o un DMG (hay que ejecutarlo en un Mac).

## Dónde está cada cosa

Todo se guarda en `~/Tsundoku`:

| | |
|---|---|
| `libros.csv` | Un libro por fila. Se puede editar a mano: los cambios se recogen solos y las columnas que añadas se conservan. Una fila sin ID es un libro nuevo. |
| `bibliotecas.csv` | Nombre, descripción y color de cada biblioteca. |
| `copias/` | Cómo estaban los CSV antes del primer cambio de cada día (los últimos 30 días con cambios). |
| `digitales/` | PDF, EPUB, etc. La carpeta se cambia en Ajustes. |
| `portadas/` | Las imágenes de portada. |
| `config.json` | Claves y ajustes. No lo compartas. |
| `.sync/` | El estado de la sincronización con los dispositivos. No lo edites ni lo borres. |

Puedes tener el CSV abierto en Excel mientras usas la aplicación. Al guardar, solo cuenta lo que hayas cambiado tú en Excel: lo que
llegue mientras tanto desde la aplicación o desde otros dispositivos se conserva.

## Sin conexión

Cada dispositivo guarda una copia completa del catálogo y funciona igual sin conexión: puedes consultar, añadir, editar, mover y
borrar libros y bibliotecas. Al volver la conexión, los cambios se envían al servidor y llegan los de los demás dispositivos. Si
dos dispositivos cambian el mismo libro, se conservan los cambios de los dos, campo a campo; si cambian el mismo campo, gana el
último.

Sin conexión no se pueden leer cubiertas ni estanterías, ni buscar datos o portadas. Las fotos y los ISBN se guardan en el
dispositivo y, al volver la conexión, en «Añadir» aparece un botón para procesarlos. El código de barras sí se lee sin conexión,
en el propio dispositivo. El diseño completo está en [`docs/diseno-sync.md`](docs/diseno-sync.md).

## Añadir libros

- **Estantería**: una foto por balda. Claude lee los lomos y propone una lista que revisas antes de guardar. Los que ya tienes salen desmarcados.
- **Un libro**: foto del código de barras, foto de la cubierta, ISBN escrito o formulario a mano.
- **Digitales**: lista los archivos de la carpeta que aún no están catalogados, y permite subir otros.

El código de barras se lee en tu equipo y los datos salen de Open Library, sin clave. Para leer cubiertas y estanterías hace falta
acceso a la API de Claude: `ant auth login` (inicio de sesión en la Claude Console, sin crear clave) o una clave de
<https://platform.claude.com> puesta en Ajustes. Las fotos se envían a Anthropic y cada una se cobra aparte.

El ISBN no se ve en un lomo: se deduce buscando la edición de esa editorial e idioma en los catálogos. Sin editorial no se intenta. Lo deducido queda
marcado en la columna «Por comprobar» hasta que lo confirmes en la ficha; «Ver ediciones» permite elegir otra.

Las portadas se buscan solas al añadir libros, en Open Library, Apple Books y, si hay clave, Google Books. Desde la ficha se puede elegir otra,
hacerle una foto o pegar la dirección de una imagen. En Ajustes se completan los libros a los que les falte algo.

## Móvil y televisor

1. En Ajustes, activa «Permitir el acceso desde otros dispositivos», pon una contraseña y reinicia Tsundoku.
2. Abre en el móvil la dirección que aparece en Ajustes. La cámara funciona directamente.
3. En la Samsung TV, abre esa misma dirección con su navegador.

Para instalarla en el móvil como aplicación y abrirla sin conexión hace falta HTTPS (con HTTP, la copia local solo funciona mientras
la página siga abierta). Lo más sencillo es
[Tailscale](https://tailscale.com/kb/1312/serve) (`tailscale serve 4321`), que además permite usarla fuera de casa.

## Servidor siempre encendido (Docker)

En un Linux:

```bash
mkdir -p ~/Tsundoku
printf 'TSUNDOKU_UID=%s\nTSUNDOKU_GID=%s\nTSUNDOKU_DATOS=%s\n' "$(id -u)" "$(id -g)" "$HOME/Tsundoku" > .env
docker compose up -d --build
```

Arranca solo con el equipo. Abre <http://localhost:4321>, pon una contraseña en Ajustes y, si quieres entrar desde fuera, ejecuta
`tailscale serve --bg 4321`. La aplicación de escritorio del mismo equipo usa este servidor automáticamente.
Tras cambiar en Ajustes el acceso desde la red: `docker compose restart`. Para actualizar: `docker compose up -d --build`.

### Pasar al NAS

1. En el equipo antiguo, `docker compose down`.
2. Copia al NAS el proyecto y la carpeta `~/Tsundoku` entera.
3. Escribe allí un `.env` a partir de `.env.ejemplo`, con `TSUNDOKU_HOST=0.0.0.0` y una contraseña.
4. `docker compose up -d --build` y `tailscale serve --bg 4321`.
5. Si los digitales van en otra carpeta, descomenta su línea en `docker-compose.yml` y elígela en Ajustes. Las rutas del CSV son
   relativas: basta con conservar las subcarpetas. Si en Ajustes ya había una carpeta propia elegida, cámbiala por la nueva.

Para que la aplicación de escritorio use ese servidor, añade a `~/Tsundoku/config.json`:
`"servidorRemoto": "http://usuario:contraseña@nas:4321"`.

Un solo servidor debe ser el dueño del CSV: los demás equipos usan la aplicación (que ya se sincroniza sola), no otra copia de la
carpeta `~/Tsundoku` sincronizada con Dropbox o similar.

## Variables de entorno

Mandan sobre lo puesto en Ajustes: `TSUNDOKU_DATOS`, `TSUNDOKU_DIGITALES`, `TSUNDOKU_PUERTO`, `TSUNDOKU_HOST`, `TSUNDOKU_CONTRASENA`,
`ANTHROPIC_API_KEY`, `GOOGLE_BOOKS_API_KEY`.

## Desarrollo

`npm run dev` (servidor y Vite con recarga) y `npm test`. El código está en `servidor/` (Hono), `web/` (React), `escritorio/` (Electron) y `compartido/`.
