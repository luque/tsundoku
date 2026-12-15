// Prueba de extremo a extremo de la sincronización: dos dispositivos (sesiones de Electron con su propio
// IndexedDB) contra un servidor real, que se para y se vuelve a arrancar para simular la falta de conexión.
// Uso: npm run e2e (compila antes). Necesita pantalla; las ventanas no se muestran.
import { app, BrowserWindow, session } from 'electron';
import { spawn } from 'node:child_process';
import { createServer, request } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeBarcode } from 'zxing-wasm/writer';

const PROYECTO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PUERTO = process.env.TSUNDOKU_PUERTO_E2E || '4391';
const BASE = `http://localhost:${PUERTO}`;
const DATOS = await mkdtemp(join(tmpdir(), 'tsundoku-e2e-'));
const pasos = [];
const ok = (m) => { pasos.push(`✔ ${m}`); console.log(`✔ ${m}`); };
const espera = (ms) => new Promise((r) => setTimeout(r, ms));

async function hasta(win, expr, desc, ms = 15000) {
  const fin = Date.now() + ms;
  for (;;) {
    const v = await win.webContents.executeJavaScript(expr).catch((e) => `ERR ${e.message}`);
    if (v && !String(v).startsWith('ERR')) return v;
    if (Date.now() > fin) {
      const texto = await win.webContents.executeJavaScript(`location.hash + ' | ' + document.querySelector('main')?.innerText.slice(0, 600) + ' | franja: ' + document.querySelector('.franja')?.textContent + ' | aviso: ' + document.querySelector('.aviso')?.textContent + ' | avisos vistos: ' + JSON.stringify(window.__avisos)`).catch(() => '');
      throw new Error(`Tiempo agotado esperando: ${desc} (último valor: ${v})\n  Pantalla: ${texto}`);
    }
    await espera(200);
  }
}

const AYUDA = `
window.__poner = (el, v) => {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
  el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
};
window.__boton = (texto) => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === texto);
if (!window.__avisos) {
  window.__avisos = [];
  new MutationObserver(() => { const a = document.querySelector('.aviso, .nota'); if (a && !window.__avisos.includes(a.textContent)) window.__avisos.push(a.textContent); })
    .observe(document.body, { childList: true, subtree: true, characterData: true });
}
window.__titulos = () => [...document.querySelectorAll('.titulo')].map((x) => x.textContent);
true`;

async function ventana(nombre, direccion = BASE) {
  const s = session.fromPartition(`persist:${nombre}-${Date.now()}`);
  const win = new BrowserWindow({ show: false, webPreferences: { session: s } });
  win.webContents.on('console-message', (e) => { if (e.level === 'error' || e.level === 'warning') console.log(`[${nombre}] ${e.message}`); });
  await win.loadURL(direccion);
  await hasta(win, `document.querySelector('.cabecera') !== null`, `${nombre} abre la aplicación`);
  await win.webContents.executeJavaScript(AYUDA);
  return win;
}

async function ir(win, hash) {
  await win.webContents.executeJavaScript(`location.hash = '${hash}'; true`);
  await espera(150);
  await win.webContents.executeJavaScript(AYUDA);
}

// «Sin conexión» de verdad: el servidor se para (la emulación de Electron no corta localhost).
let servidor = null;
async function arrancar() {
  servidor = spawn('node', ['dist/index.js'], { cwd: PROYECTO, env: { ...process.env, TSUNDOKU_DATOS: DATOS, TSUNDOKU_PUERTO: PUERTO, TSUNDOKU_HOST: '127.0.0.1' }, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) { if (await fetch(`${BASE}/api/ajustes`).then(() => true, () => false)) return; await espera(100); }
  throw new Error('el servidor no arranca');
}
async function parar() {
  const fin = new Promise((r) => servidor.once('exit', r));
  servidor.kill();
  await fin;
}

// Proxy delante, como tailscale serve: si Tsundoku está parado, responde 502.
const PUERTO_PROXY = Number(PUERTO) + 1;
const proxy = createServer((pet, res) => {
  const ida = request({ host: '127.0.0.1', port: PUERTO, path: pet.url, method: pet.method, headers: pet.headers }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
  ida.on('error', () => { res.writeHead(502, { 'Content-Type': 'text/plain' }); res.end('Bad Gateway'); });
  pet.pipe(ida);
});

const catalogoServidor = async () => (await fetch(`${BASE}/api/catalogo`)).json();

async function principal() {
  await arrancar();
  const a = await ventana('movil');
  const b = await ventana('portatil');
  ok('los dos dispositivos abren la aplicación con el catálogo vacío');

  // 1. Con conexión, el móvil crea una biblioteca.
  await ir(a, '#/bibliotecas');
  await a.webContents.executeJavaScript(`__poner(document.querySelector('.nueva input'), 'Salón'); __boton('Crear biblioteca').click(); true`);
  await hasta(a, `[...document.querySelectorAll('.bibliotecas h2')].some((h) => h.textContent === 'Salón')`, 'la biblioteca aparece en el móvil');
  const salon = await (async () => { for (let i = 0; i < 40; i++) { const c = await catalogoServidor(); if (c.bibliotecas.length) return c.bibliotecas[0]; await espera(200); } throw new Error('el servidor no recibe la biblioteca'); })();
  ok(`la biblioteca llega al servidor (id ${salon.id.slice(0, 8)}…)`);
  if (!(await readFile(join(DATOS, 'bibliotecas.csv'), 'utf8')).includes('Salón')) throw new Error('no está en bibliotecas.csv');
  ok('y se escribe en bibliotecas.csv');

  // 2. El portátil la recibe al sincronizar.
  await b.reload();
  await hasta(b, `document.querySelector('.cabecera') !== null`, 'recarga');
  await b.webContents.executeJavaScript(AYUDA);
  await ir(b, '#/bibliotecas');
  await hasta(b, `[...document.querySelectorAll('.bibliotecas h2')].some((h) => h.textContent === 'Salón')`, 'el portátil ve la biblioteca');
  ok('el portátil recibe la biblioteca');

  // 3. El móvil se queda sin conexión: recarga la aplicación (service worker) y añade un libro.
  await a.reload();
  await hasta(a, `navigator.serviceWorker.controller !== null`, 'service worker activo');
  await parar();
  await a.reload();
  await hasta(a, `document.querySelector('.cabecera') !== null`, 'la aplicación abre sin conexión');
  await a.webContents.executeJavaScript(AYUDA);
  ok('sin conexión, la aplicación se abre desde la caché del service worker');

  await ir(a, '#/anadir');
  await a.webContents.executeJavaScript(`__boton('Un libro').click(); true`);
  await espera(200);
  await a.webContents.executeJavaScript(`
    const f = document.querySelector('.formulario');
    __poner(f.querySelector('input[required]'), 'Rayuela');
    __poner(f.querySelectorAll('.campo input')[2], 'Julio Cortázar');
    true`);
  await espera(100);
  // El selector de biblioteca es el segundo select (el primero es el formato).
  await a.webContents.executeJavaScript(`__poner(document.querySelectorAll('.formulario select')[1], ${JSON.stringify(salon.id)}); true`);
  await espera(100);
  await a.webContents.executeJavaScript(`__boton('Añadir libro').click(); true`);
  await hasta(a, `document.querySelector('.franja')?.textContent.includes('Tus cambios están guardados')`, 'franja con el cambio pendiente');
  const franja = await a.webContents.executeJavaScript(`document.querySelector('.franja').textContent`);
  ok(`aviso: «${franja}»`);
  await ir(a, '#/libros');
  await hasta(a, `__titulos().includes('Rayuela')`, 'el libro aparece en el móvil sin conexión');
  ok('el libro se guarda en el móvil aunque el servidor esté apagado');

  // 4. Sigue sin conexión tras recargar: los pendientes sobreviven.
  await a.reload();
  await hasta(a, `document.querySelector('.cabecera') !== null`, 'recarga sin conexión');
  await a.webContents.executeJavaScript(AYUDA);
  await hasta(a, `__titulos().includes('Rayuela')`, 'el libro sigue tras recargar sin conexión');
  ok('tras recargar sin conexión el libro sigue ahí (IndexedDB)');

  // 5. Mientras, el portátil (en casa, con el servidor) edita la descripción de la biblioteca.
  //    Para que el móvil siga sin conexión, en este paso se le cortan sus peticiones a la API.
  a.webContents.session.webRequest.onBeforeRequest({ urls: ['*://*/api/*'] }, (_d, cb) => cb({ cancel: true }));
  await arrancar();
  if ((await catalogoServidor()).libros.length) throw new Error('el servidor no debería tener aún el libro del móvil');
  await ir(b, '#/bibliotecas');
  await b.webContents.executeJavaScript(`__boton('Editar').click(); true`);
  await espera(150);
  await b.webContents.executeJavaScript(`__poner(document.querySelectorAll('.bibliotecas form input')[2], 'La de casa'); __boton('Guardar').click(); true`);
  for (let i = 0; i < 40 && (await catalogoServidor()).bibliotecas[0].descripcion !== 'La de casa'; i++) await espera(200);
  ok('el portátil cambia la descripción de la biblioteca');

  // 6. Vuelve la conexión: el móvil envía su libro y recibe el cambio del portátil.
  a.webContents.session.webRequest.onBeforeRequest(null);
  await a.webContents.executeJavaScript(`dispatchEvent(new Event('online')); true`);
  for (let i = 0; i < 50 && !(await catalogoServidor()).libros.length; i++) await espera(200);
  const c = await catalogoServidor();
  if (c.libros[0]?.titulo !== 'Rayuela' || c.libros[0].biblioteca !== salon.id) throw new Error(`el servidor no tiene bien el libro: ${JSON.stringify(c.libros)}`);
  ok('al volver la conexión, el libro llega al servidor con su biblioteca');
  await ir(a, '#/bibliotecas');
  await hasta(a, `document.querySelector('.bibliotecas')?.textContent.includes('La de casa')`, 'el móvil recibe la descripción');
  await hasta(a, `!document.querySelector('.franja')`, 'desaparece la franja');
  ok('y el móvil recibe la descripción del portátil; desaparece el aviso');
  const csv = await readFile(join(DATOS, 'libros.csv'), 'utf8');
  if (!/Rayuela;;Julio Cortázar;.*;Salón;/.test(csv)) throw new Error(`libros.csv inesperado:\n${csv}`);
  ok('libros.csv tiene el libro con el nombre de la biblioteca');

  // 7. Edición con Excel: se añade una fila sin ID y llega a los dispositivos.
  await writeFile(join(DATOS, 'libros.csv'), csv.trimEnd() + '\r\nFicciones;;Jorge Luis Borges;;;;;;;Salón;;;;;;;\r\n');
  await b.reload();
  await hasta(b, `document.querySelector('.cabecera') !== null`, 'recarga');
  await b.webContents.executeJavaScript(AYUDA);
  await ir(b, '#/libros');
  await hasta(b, `__titulos().includes('Ficciones') && __titulos().includes('Rayuela')`, 'el portátil ve el libro añadido en el CSV');
  ok('una fila añadida a mano en libros.csv aparece en el portátil');

  // 8. Validación local: no se puede borrar una biblioteca con libros.
  await ir(b, '#/bibliotecas');
  const borrar = await b.webContents.executeJavaScript(`!!__boton('Borrar')`);
  if (borrar) throw new Error('no debería poder borrarse una biblioteca con libros');
  ok('no se ofrece borrar una biblioteca con libros');

  // 9. A través de un proxy que da 502 con Tsundoku parado, la aplicación también se abre desde la caché.
  await new Promise((r) => proxy.listen(PUERTO_PROXY, '127.0.0.1', r));
  const tablet = await ventana('tablet', `http://localhost:${PUERTO_PROXY}`);
  await tablet.reload();
  await hasta(tablet, `navigator.serviceWorker.controller !== null`, 'service worker activo tras el proxy');
  await parar();
  if ((await fetch(`http://localhost:${PUERTO_PROXY}/`)).status !== 502) throw new Error('el proxy debería dar 502');
  await tablet.reload();
  await hasta(tablet, `document.querySelector('.cabecera') !== null && document.querySelector('.franja')?.textContent.includes('Sin conexión')`, 'abre con el proxy dando 502');
  await tablet.webContents.executeJavaScript(AYUDA);
  await ir(tablet, '#/libros');
  await hasta(tablet, `__titulos().includes('Rayuela')`, 'el catálogo está detrás del 502');
  ok('con un proxy que responde 502 (tailscale serve) la aplicación se abre igual y avisa de que no hay conexión');
  await arrancar();

  // 10. Sin conexión, una foto con código de barras: el ISBN se lee en el dispositivo y se guarda.
  // La precarga del lector de códigos empieza 3 s después de abrir la página.
  await espera(4000);
  await parar();
  await ir(b, '#/anadir');
  await b.webContents.executeJavaScript(`__boton('Un libro').click(); true`);
  await espera(200);
  const dbg = b.webContents.debugger;
  dbg.attach('1.3');
  const { root } = await dbg.sendCommand('DOM.getDocument');
  const { nodeId } = await dbg.sendCommand('DOM.querySelector', { nodeId: root.nodeId, selector: 'label.foto input[type=file]' });
  const { image } = await writeBarcode('9788437604947', { format: 'EAN13', scale: 4 });
  const foto = join(DATOS, 'codigo.png');
  await writeFile(foto, new Uint8Array(await image.arrayBuffer()));
  await dbg.sendCommand('DOM.setFileInputFiles', { nodeId, files: [foto] });
  dbg.detach();
  await hasta(b, `document.querySelector('main').innerText.includes('Se ha leído el ISBN 9788437604947')`, 'el ISBN se lee sin conexión', 30000);
  ok('sin conexión, el código de barras se lee en el navegador y el ISBN queda guardado');
  await hasta(b, `document.querySelector('main').innerText.includes('Hay 1 libro guardado')`, 'aviso de libros guardados');
  await arrancar();
  await b.webContents.executeJavaScript(`dispatchEvent(new Event('online')); true`);
  await hasta(b, `!!__boton('Buscarlos ahora')`, 'botón para buscarlos al volver la conexión');
  ok('al volver la conexión se ofrece buscar sus datos');
}

const acabar = async (codigo) => { servidor?.kill(); proxy.close(); await rm(DATOS, { recursive: true, force: true }); app.exit(codigo); };
// Que nunca se quede colgada esperando.
setTimeout(() => { console.error('✖ La prueba no ha acabado en 4 minutos'); acabar(1); }, 240_000).unref();
app.whenReady().then(principal).then(() => { console.log(`\n${pasos.length} pasos correctos`); acabar(0); }, (e) => { console.error(`✖ ${e.message}`); acabar(1); });
