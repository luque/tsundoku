# Diseño: sincronización local-first (`/api/sync`)

Estado: **implementado** · Versión de partida: `v0.1.0`

## 1. Contexto

Hoy Tsundoku es cliente-servidor puro. El servidor (`servidor/almacen.ts`) es el dueño de `libros.csv` y
`bibliotecas.csv`, valida y aplica cada cambio, y el cliente vuelve a pedir el catálogo entero después de cada operación.
El service worker permite *consultar* sin conexión, pero cualquier cambio necesita el servidor.

## 2. Objetivos

- Cada dispositivo (PWA en el móvil, navegador, Electron) tiene una **réplica completa** del catálogo y funciona igual con y
  sin conexión: consultar, dar de alta, editar, mover y borrar libros y bibliotecas.
- Al volver la conexión, los cambios se **sincronizan solos** con el servidor y llegan los del resto de dispositivos.
- Los cambios concurrentes se fusionan **campo a campo**, sin perder ediciones de campos distintos.
- El **CSV sigue siendo editable con Excel**, que pasa a ser una réplica más.
- Una sola petición sustituye al `recargar()` del catálogo completo y al sondeo de `/api/completar`.

### Fuera de alcance

- La sincronización de igual a igual sin servidor.
- Fusionar texto carácter a carácter (las notas se resuelven por LWW, como los demás campos).
- Que funcionen sin conexión el reconocimiento con Claude, las búsquedas de metadatos o portadas y los ficheros digitales
  (ver §9, intenciones encoladas).
- Los ajustes (`config.json`): siguen siendo del servidor.

## 3. Modelo de datos

### 3.1 Registros y campos

Hay dos tipos de registro: `libro` y `biblioteca`. Cada uno tiene un `id` (UUID v4, **lo genera el dispositivo que lo crea**)
y un conjunto de campos. Cada campo guarda su valor y la marca HLC de su última escritura:

```ts
type Hlc = string;                       // ver §4
interface Celda { v: Valor; t: Hlc }
type Valor = string | string[] | boolean;

interface Registro {
  tipo: 'libro' | 'biblioteca';
  id: string;
  campos: Record<string, Celda>;
}
```

| Tipo | Campos sincronizados |
|---|---|
| `libro` | `titulo`, `subtitulo`, `autores`, `editorial`, `anio`, `isbn`, `idioma`, `temas`, `formato`, `biblioteca` (**ID** de la biblioteca), `ubicacion`, `archivo`, `portada`, `notas`, `revisar`, `fechaAlta`, `borrado`, `extra:<columna>` |
| `biblioteca` | `nombre`, `descripcion`, `color`, `borrado`, `extra:<columna>` |

- **`autores` y `temas`** son valores atómicos: la lista entera gana o pierde.
- **`borrado`** es una *tombstone*. Un registro borrado nunca desaparece del estado del servidor: así un dispositivo que
  estuvo semanas sin conexión no lo resucita.
- **`extra:<columna>`** guarda las columnas que el usuario añade a mano en el CSV. Hoy se conservan solo en el servidor;
  con esto se conservan en todas las réplicas, aunque la interfaz no las muestre.
- **Las bibliotecas tienen ID.** El libro apunta a la biblioteca por ID, no por nombre. Renombrar una biblioteca cambia
  un solo campo (`nombre`) en vez de reescribir todos sus libros, y deja de chocar con altas hechas sin conexión.

### 3.2 Cambio

La unidad que viaja es el cambio de **un campo**:

```ts
interface Cambio { tipo: 'libro' | 'biblioteca'; id: string; campo: string; v: Valor; t: Hlc }
```

Aplicar un cambio es idempotente y conmutativo: `aplicar(celda, cambio)` se queda con el de `t` mayor. Da igual el orden en
que lleguen o cuántas veces lleguen.

## 4. Reloj híbrido (HLC)

Cada réplica (cada dispositivo y el propio servidor) tiene un nodo: un identificador aleatorio de 8 caracteres que se crea
la primera vez y se guarda.

Formato textual, ordenable como string:

```
2026-12-15T10:02:03.120Z-0003-movil7f3a
└──────── ms (ISO) ─────┘ └┬─┘ └─nodo──┘
                       contador (base 36, 4 dígitos)
```

Reglas (en `compartido/hlc.ts`, usadas por el cliente y el servidor):

```ts
marcar(): Hlc              // cambio local: ms = max(ms, ahora); si no avanza, contador++
recibir(t: Hlc): void      // cambio ajeno: ms = max(ms, t.ms, ahora); ajustar contador
```

**Relojes adelantados.** Si un cambio recibido trae una marca más de 5 minutos por delante de la hora del servidor, el
servidor no la acepta tal cual: la **vuelve a sellar** con su propio `marcar()` (el valor se aplica igual) y devuelve la
marca nueva. Así un dispositivo con la fecha mal puesta no arrastra al resto ni gana todos los conflictos futuros.

## 5. Estado y persistencia en el servidor

El servidor guarda el estado completo, no un registro de operaciones: con miles de libros cabe de sobra en memoria y en
disco.

```
~/Tsundoku/.sync/
  estado.json       { nodo, hlc, secuencia, registros: { "<tipo>:<id>": { campos: { campo: { v, t, n } } } } }
  escritos/         últimas 20 versiones de los CSV que escribió el servidor, como JSON con el texto de cada uno (§7.2)
```

- **`n`** es el número de secuencia del servidor en el que esa celda cambió por última vez. `secuencia` aumenta en 1 con
  cada cambio que gana.
- El *cursor* de un cliente es el último `n` que ha recibido. Lo que hay que mandarle son todas las celdas con
  `n > cursor`: no hace falta registro ni compactación.
- Se escribe de forma atómica (temporal + `rename`) en la misma cola que hoy usa `Almacen`, que pasa a construirse sobre
  este estado.

## 6. El endpoint

`POST /api/sync`, con la misma autenticación (Basic + CSRF) que el resto de la API.

### Petición

```json
{
  "nodo": "movil7f3a",
  "cursor": 1834,
  "cambios": [
    { "tipo": "libro", "id": "6f0c…", "campo": "ubicacion", "v": "Salón, estante 3", "t": "2026-12-15T10:02:03.120Z-0000-movil7f3a" },
    { "tipo": "libro", "id": "6f0c…", "campo": "biblioteca", "v": "b81e…", "t": "2026-12-15T10:02:03.120Z-0001-movil7f3a" }
  ]
}
```

- `cursor: 0` pide el catálogo entero (primera sincronización o réplica borrada).
- Máximo 2000 cambios por petición. Si el cliente tiene más, hace varias.

### Respuesta `200`

```json
{
  "servidor": "k3v9q0aa",
  "cursor": 1840,
  "hayMas": false,
  "cambios": [ { "tipo": "libro", "id": "…", "campo": "portada", "v": "portadas/ab12….jpg", "t": "…-servidor" } ],
  "rechazados": [ { "tipo": "libro", "id": "…", "campo": "titulo", "motivo": "El título es obligatorio.", "actual": { "v": "Rayuela", "t": "…" } } ],
  "completar": { "pendientes": 3, "completados": 12 }
}
```

- **`cambios`** contiene todas las celdas con `n > cursor`, también las que acaba de mandar el propio cliente cuando
  ganaron (sirve de confirmación). Como mucho 5000 por respuesta. Si `hayMas`, el cliente repite con el cursor nuevo.
- **`servidor`** es el nodo del servidor. Si un cliente ve uno distinto del que tenía (estado borrado o restaurado de una
  copia), tira su réplica, conserva sus pendientes y vuelve a pedir todo con `cursor: 0`.
- **`rechazados`** son los cambios que no pasan la validación por campo (§8.1). No se aplican. `actual` es la celda vigente
  (o `null`), y el cliente la pone en lugar de la suya.
- **`completar`** sustituye a `GET /api/completar`.

### Algoritmo en el servidor

1. `recibir(t)` de cada cambio. Las marcas adelantadas se vuelven a sellar (§4).
2. Validar cada cambio con su esquema de campo (zod). Si no pasa, va a `rechazados`.
3. Aplicar con LWW. Si gana, `n = ++secuencia`.
4. Comprobar las **invariantes** (§8.2) sobre los registros tocados y generar con el reloj del servidor los cambios que
   las restablezcan.
5. Guardar `estado.json` y programar la proyección a CSV (§7.1).
6. Responder con las celdas `n > cursor`.

Reintentar la misma petición es inofensivo: el LWW con la misma marca no cambia nada.

## 7. El CSV como réplica

### 7.1 Del estado al CSV

Un segundo después del último cambio (agrupando ráfagas), `libros.csv` y `bibliotecas.csv` se regeneran a partir del estado,
igual que hoy: BOM, delimitador original, protección contra fórmulas, ISBN con guion y copia diaria en `copias/`.

- Se omiten los registros borrados.
- En `libros.csv` la columna `Biblioteca` sigue llevando el **nombre**, que es lo legible. Se traduce del ID al escribir.
- `bibliotecas.csv` gana una columna `ID`.
- Cada versión escrita se guarda en `.sync/escritos/` con su huella.

### 7.2 Del CSV al estado (ediciones con Excel)

Cuando la huella del fichero (`mtime:size:ino`) no es la de la última escritura propia, el servidor lo vuelve a leer y lo
convierte en cambios sellados con su reloj:

1. **Elegir la base:** de `.sync/escritos/`, la versión con menos diferencias respecto al fichero nuevo. Es,
   aproximadamente, la que el usuario abrió en Excel.
2. **Diferencia a tres bandas:** solo se generan cambios para las celdas en las que el fichero nuevo **difiere de la
   base**. Así, si Excel guarda una copia antigua encima, no deshace los cambios que llegaron por sync mientras tanto. Era
   el problema que hoy avisa el README («Excel pisaría el fichero entero»).
3. Una fila sin ID es un libro nuevo (ID y `fechaAlta` nuevos). Un ID repetido por copiar y pegar, también.
4. Una fila que estaba en la base y ya no está es un **borrado**.
5. Un nombre de biblioteca desconocido en la columna `Biblioteca` crea esa biblioteca.
6. Si el CSV no se puede leer, se hace como hoy: error 503 para la parte que depende de él, sin tocar nada.

## 8. Validación e invariantes

### 8.1 Por campo (en el cliente antes de crear el cambio, y en el servidor al recibirlo)

Son las reglas de `limpiar()` que hoy están en `almacen.ts` y pasan a `compartido/reglas.ts`: NFC, sin saltos de línea
(salvo en `notas`), `;` prohibido dentro de un autor o tema, ISBN normalizado, `titulo` no vacío, `formato` dentro de
`FORMATOS`, `color` `#rrggbb`, `portada` http(s) o `portadas/…` y límites de longitud.

### 8.2 Invariantes que se restablecen después de fusionar

| Situación (posible por concurrencia) | Resolución determinista en el servidor |
|---|---|
| Un libro apunta a una biblioteca borrada | Se **resucita** la biblioteca (`borrado = false`). Perder una biblioteca vacía es menos grave que descolocar libros. |
| Un libro apunta a un ID de biblioteca que no existe | `biblioteca = ''` (sin colocar). |
| Dos bibliotecas vivas con el mismo `plano(nombre)` (creadas sin conexión en dos sitios) | Se **fusionan**: sobrevive la de ID menor, sus libros pasan a ella y la otra se marca borrada. |
| `formato = 'Digital'` con `biblioteca` puesta | `formato = 'Físico y digital'`, igual que hace hoy `mover`. |
| Libro sin `titulo` (alta incompleta) | No puede pasar: el alta manda todos los campos en la misma petición y el título se valida. |

El cliente aplica las mismas comprobaciones antes de crear un cambio, con los mismos mensajes que hoy (por ejemplo, «todavía
tiene 3 libros»), para que el caso normal no llegue a necesitar la resolución del servidor.

### 8.3 Escrituras automáticas

El completador y las búsquedas de portadas escriben con el nodo del servidor usando una **escritura condicional**: solo si
la celda conserva la marca `t` que tenía cuando se leyó. Es la regla actual de `rellenar()` y garantiza que un dato
completado nunca pisa una edición manual, ni siquiera una que llegue después por sync con una marca anterior.

## 9. Cliente

### 9.1 Almacenamiento (IndexedDB, base `tsundoku`)

| Almacén | Contenido |
|---|---|
| `registros` | `Registro` por `tipo:id`, con sus celdas. |
| `pendientes` | Cambios locales aún no confirmados, en orden. |
| `meta` | `nodo`, `hlc`, `cursor`. |
| `intenciones` | Fotos e ISBN capturados sin conexión (§9.4). |

Al arrancar se llama a `navigator.storage.persist()` (Safari en iOS borra el almacenamiento de las webs no instaladas). Si
la réplica desaparece, se rehace con `cursor: 0`. Lo único que se puede perder son los pendientes sin enviar.

### 9.2 API de la interfaz

`web/src/api.ts` conserva sus funciones (`alta`, `editar`, `borrar`, `mover`, `altaBiblioteca`…), pero ya no hacen
`fetch`: validan, crean cambios con `marcar()`, los aplican a la réplica, los añaden a `pendientes` y avisan al
sincronizador. La interfaz se suscribe a la réplica, así que desaparecen los `await recargar()`.

Equivalencias:

| Operación | Cambios |
|---|---|
| `alta(datos)` | Todos los campos del libro nuevo + `fechaAlta` + `borrado: false`, con ID generado en el cliente |
| `editar(id, datos)` | Solo los campos cuyo valor ha cambiado |
| `borrar(id)` | `borrado: true` |
| `mover(ids, bib, ubic)` | `biblioteca` y `ubicacion` de cada libro (y `formato` si era digital) |
| `altaBiblioteca` / `editarBiblioteca` | Campos de la biblioteca; renombrar = un cambio |
| `borrarBiblioteca` | `borrado: true` (solo si no tiene libros vivos en la réplica) |

### 9.3 Sincronizador

- Se lanza: 500 ms después de un cambio local, con el evento `online`, al volver a la pestaña (`visibilitychange`) y cada
  30 s mientras la pestaña está visible.
- Si hay varias pestañas, solo una sincroniza (Web Locks API), y las demás se enteran por `BroadcastChannel`.
- Envía hasta 2000 pendientes. Con la respuesta `200`, los borra, aplica `cambios`, deshace los `rechazados` y avisa de
  ellos, y guarda el cursor.
- Muestra el estado en la interfaz con una franja de «Sin conexión» que dice si hay cambios guardados por enviar. No da un
  número: los pendientes son cambios de campo, y «17 cambios» por un solo libro confundiría.
- El cliente aplica lo que llega del servidor **reemplazando** su celda, salvo en las celdas con un cambio local aún sin enviar,
  donde usa LWW. Así, si el servidor vuelve a sellar una marca adelantada (§4), el cliente adopta la marca nueva.
- Cada pestaña es un nodo distinto (ID del dispositivo + 3 caracteres al azar), para que dos pestañas nunca generen la misma
  marca.

### 9.4 Lo que sigue necesitando red

Siguen siendo peticiones normales `reconocer`, `metadatos`, `ediciones`, `portadas/*`, `digitales` y `ajustes`. Sin
conexión:

- **Código de barras:** se lee en el navegador (`BarcodeDetector` o zxing-wasm, que ya es dependencia). El libro se da de
  alta con el ISBN y `revisar = 'Datos'`, y el completador lo rellena al sincronizar.
- **Foto de cubierta o estantería:** se guarda en `intenciones` y se envía a `reconocer` al volver la conexión. La lista
  de candidatos se revisa entonces, como hoy.
- **Portadas:** el service worker las guarda en caché como ahora. Sus nombres son por hash, así que se pueden cachear sin
  caducidad.

## 10. Migración y compatibilidad

1. **Primer arranque del servidor nuevo:** si no existe `.sync/estado.json`, se importan los CSV. Cada celda se sella con
   el reloj del servidor, las bibliotecas reciben un ID (que se escribe en `bibliotecas.csv`) y los libros pasan a
   apuntar a él.
2. **Clientes antiguos:** al final no se han mantenido los endpoints de escritura (`/api/libros`, `/api/bibliotecas`…). La
   página se sirve desde el servidor y el service worker busca primero en la red, así que un cliente antiguo se actualiza al
   abrirlo con conexión, y sin conexión tampoco podía escribir. Se conserva `GET /api/catalogo` para consultas y depuración.
3. **Electron** carga la página del servidor (el propio o el remoto) y usa la misma réplica web. Para abrirla sin conexión
   con un `servidorRemoto`, este tiene que ser HTTPS (Tailscale), igual que en un navegador.

## 11. Pruebas

- **Convergencia:** varios nodos simulados con relojes desfasados generan cambios aleatorios y los sincronizan en órdenes
  aleatorios. Al final, todas las réplicas y el servidor son idénticos.
- **HLC:** monotonía con el reloj hacia atrás, y que las marcas adelantadas se vuelvan a sellar.
- **CSV:** ida y vuelta sin pérdidas (incluidas las columnas extra), y diferencia a tres bandas con Excel guardando
  encima de una versión antigua.
- **Invariantes:** cada fila de la tabla de §8.2.
- **Endpoint:** idempotencia (la misma petición dos veces), paginación con `hayMas` y rechazos.

## 12. Fases

1. **Preparación:** `compartido/hlc.ts` y `compartido/reglas.ts` (reglas sacadas de `limpiar`), ID de bibliotecas, ID de
   libros generados en el cliente. No cambia ningún comportamiento.
2. **Servidor:** `estado.json`, `POST /api/sync`, proyección a CSV y lectura con diferencia a tres bandas. Los endpoints
   antiguos pasan a construirse sobre el estado.
3. **Cliente:** réplica en IndexedDB, sincronizador, `api.ts` local y fin de `recargar()` y del sondeo.
4. **Sin conexión total:** intenciones, código de barras en el navegador y estado de sincronización en la interfaz.
5. **Limpieza:** quitar los endpoints antiguos y actualizar el README (desaparece el aviso de Excel y el de «un solo
   servidor»).

## 13. Preguntas abiertas

- ¿Vale la pena guardar la versión perdedora de `notas` cuando hay conflicto, para poder recuperarla desde la ficha?
- Que una edición en otro dispositivo resucite un libro borrado (hoy gana el borrado si su marca es posterior): ¿se
  prefiere que el borrado gane siempre?
- ¿Cuánto tiempo se guardan las *tombstones*? Propuesta: siempre; ocupan poco.
