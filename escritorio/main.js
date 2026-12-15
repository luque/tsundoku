// Ventana de escritorio. Arranca el servidor dentro de la propia aplicación, salvo que ya
// haya uno en marcha en este equipo o se haya configurado uno remoto (p. ej. el del NAS).
import { dirname, join } from 'node:path';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, dialog, Menu, shell } from 'electron';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
let ventana;

function servidorRemoto() {
  if (process.env.TSUNDOKU_URL) return process.env.TSUNDOKU_URL;
  try {
    const carpeta = process.env.TSUNDOKU_DATOS || join(homedir(), 'Tsundoku');
    return JSON.parse(readFileSync(join(carpeta, 'config.json'), 'utf8')).servidorRemoto;
  } catch {
    return undefined;
  }
}

async function direccion() {
  const remoto = servidorRemoto();
  if (remoto) return remoto;
  const { iniciar } = await import('../dist/servidor.js');
  try {
    const { puerto } = await iniciar(join(raiz, 'dist', 'web'));
    return `http://localhost:${puerto}`;
  } catch (e) {
    if (e.code !== 'EADDRINUSE') throw e;
    const local = `http://localhost:${Number(process.env.TSUNDOKU_PUERTO) || 4321}`;
    const ajustes = await fetch(`${local}/api/ajustes`).then((r) => r.json()).catch(() => null);
    if (!ajustes?.carpetaDatos) throw new Error(`Otro programa está usando ${local}. Ciérralo y vuelve a abrir Tsundoku.`);
    return local;
  }
}

async function abrir() {
  // Las credenciales se sacan de la dirección: con ellas puestas, Chromium bloquea los fetch de la página.
  const url = new URL(await direccion());
  const { origin: origen, username, password } = url;
  url.username = url.password = '';
  let intentos = 0;
  app.on('login', (evento, _contenido, peticion, _quien, responder) => {
    if (!password || new URL(peticion.url).origin !== origen || intentos++ > 20) return;
    evento.preventDefault();
    responder(decodeURIComponent(username) || 'tsundoku', decodeURIComponent(password));
  });
  ventana = new BrowserWindow({
    width: 1240, height: 860, minWidth: 380, minHeight: 500, title: 'Tsundoku',
    icon: join(raiz, 'dist', 'web', 'icono-512.png'), autoHideMenuBar: true,
  });
  ventana.webContents.setWindowOpenHandler(({ url: destino }) => {
    const u = new URL(destino);
    // Los PDF se ven en una ventana propia; los enlaces de fuera, en el navegador.
    if (u.origin === origen || destino.startsWith(`blob:${origen}/`)) {
      return { action: 'allow', overrideBrowserWindowOptions: { width: 1000, height: 900, autoHideMenuBar: true, webPreferences: { plugins: true } } };
    }
    if (u.protocol === 'https:' || u.protocol === 'http:') shell.openExternal(destino);
    return { action: 'deny' };
  });
  ventana.webContents.on('will-navigate', (e) => { if (new URL(e.url).origin !== origen) e.preventDefault(); });
  await ventana.loadURL(url.href);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (ventana) { if (ventana.isMinimized()) ventana.restore(); ventana.focus(); } });
  app.on('window-all-closed', () => app.quit());
  app.whenReady().then(() => {
    // En Mac hace falta el menú para copiar, pegar y salir con el teclado.
    if (process.platform !== 'darwin') Menu.setApplicationMenu(null);
    return abrir();
  }).catch((e) => {
    dialog.showErrorBox('Tsundoku no se ha podido abrir', e.message);
    app.quit();
  });
}
