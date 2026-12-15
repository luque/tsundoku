import { timingSafeEqual, createHash } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { isAbsolute } from 'node:path';
import { serveStatic } from '@hono/node-server/serve-static';
import type { HttpBindings } from '@hono/node-server';
import { Hono } from 'hono';
import type { Context } from 'hono';
import { csrf } from 'hono/csrf';
import { z } from 'zod';
import { normalizarIsbn } from '../compartido/libros.ts';
import { FORMATOS, LIBRO_VACIO } from '../compartido/tipos.ts';
import type { Ajustes } from '../compartido/tipos.ts';
import { Almacen } from './almacen.ts';
import { Completador } from './completador.ts';
import type { Config } from './config.ts';
import * as digitales from './digitales.ts';
import { buscarEdiciones } from './ediciones.ts';
import { ErrorUsuario } from './errores.ts';
import { porIsbn } from './metadatos.ts';
import { Portadas } from './portadas.ts';
import { reconocer } from './reconocer.ts';

const corto = z.string().max(1000);
const urlOVacio = corto.refine((v) => !v || /^(https?:\/\/|portadas\/[\w.]+$)/i.test(v), 'La portada tiene que ser una dirección http(s).');
const EsquemaLibro = z.object({
  titulo: corto, subtitulo: corto, autores: z.array(corto), editorial: corto, anio: corto, isbn: corto, idioma: corto,
  temas: z.array(corto), formato: z.enum(FORMATOS), biblioteca: corto, ubicacion: corto, archivo: corto, portada: urlOVacio,
  notas: z.string().max(20_000), revisar: corto.default(''),
});
const EsquemaBiblioteca = z.object({ nombre: corto, descripcion: corto, color: z.string().regex(/^#[0-9a-f]{6}$/i) });
const EsquemaAjustes = z.object({
  claveClaude: corto, claveGoogle: corto, contrasena: corto, carpetaDigitales: corto, accesoRed: z.boolean(),
}).partial();

const MAX_FOTO = 12 * 1024 * 1024;
type Entorno = { Bindings: HttpBindings };
type Ctx = Context<Entorno>;

/** Petición hecha en este mismo equipo, sin pasar por un proxy ni por un dominio ajeno. */
function esLocal(c: Ctx): boolean {
  const ip = c.env.incoming.socket.remoteAddress ?? '';
  const host = (c.req.header('host') ?? '').replace(/:\d+$/, '');
  return /^(::ffff:)?127\.|^::1$/.test(ip) && ['localhost', '127.0.0.1', '[::1]'].includes(host)
    && !c.req.header('x-forwarded-for') && !c.req.header('forwarded');
}

const resumen = (t: string) => createHash('sha256').update(t).digest();

function contrasenaCorrecta(cabecera: string | undefined, esperada: string): boolean {
  if (!cabecera?.startsWith('Basic ')) return false;
  const dato = Buffer.from(cabecera.slice(6), 'base64').toString('utf8');
  return timingSafeEqual(resumen(dato.slice(dato.indexOf(':') + 1)), resumen(esperada));
}

function direcciones(puerto: number): string[] {
  return Object.entries(networkInterfaces())
    .filter(([nombre]) => !/^(docker|br-|veth|virbr)/.test(nombre))
    .flatMap(([, ifs]) => ifs ?? [])
    .filter((i) => i.family === 'IPv4' && !i.internal)
    .map((i) => `http://${i.address}:${puerto}`);
}

async function cuerpo<T>(c: Ctx, esquema: z.ZodType<T>): Promise<T> {
  const r = esquema.safeParse(await c.req.json().catch(() => null));
  if (!r.success) throw new ErrorUsuario(`Datos no válidos: ${r.error.issues[0].path.join('.')} ${r.error.issues[0].message}`);
  return r.data;
}

export function crearApp(config: Config, carpetaWeb: string, almacen = new Almacen(config.carpetaDatos)) {
  const app = new Hono<Entorno>();
  const portadas = new Portadas(config);
  const completador = new Completador(config, almacen, portadas);

  app.onError((e, c) => {
    if (e instanceof ErrorUsuario) return c.json({ error: e.message }, e.estado);
    if ('getResponse' in e && typeof e.getResponse === 'function') return e.getResponse() as Response;
    console.error(e);
    return c.json({ error: 'Algo ha fallado en el servidor. El detalle está en su registro.' }, 500);
  });

  app.use(csrf());
  app.use(async (c, next) => {
    if (config.contrasena && !esLocal(c) && !contrasenaCorrecta(c.req.header('authorization'), config.contrasena)) {
      return c.text('Hace falta la contraseña de Tsundoku.', 401, { 'WWW-Authenticate': 'Basic realm="Tsundoku", charset="UTF-8"' });
    }
    await next();
  });

  const api = new Hono<Entorno>();

  api.get('/catalogo', async (c) => c.json(await almacen.catalogo()));
  api.get('/exportar', async (c) => {
    await almacen.catalogo();
    const { readFile } = await import('node:fs/promises');
    const datos = await readFile(almacen.rutaLibros).catch(() => { throw new ErrorUsuario('Todavía no hay libros que exportar.', 404); });
    return c.body(new Uint8Array(datos), 200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="libros.csv"' });
  });

  api.post('/libros', async (c) => {
    const nuevos = await almacen.alta(await cuerpo(c, z.array(EsquemaLibro).min(1).max(500)));
    completador.encolar(nuevos);
    return c.json(nuevos, 201);
  });
  api.put('/libros/:id', async (c) => {
    const libro = await almacen.editar(c.req.param('id'), await cuerpo(c, EsquemaLibro));
    if (libro.portada) completador.encolar([libro], true); // Guarda una copia si viene de un catálogo.
    return c.json(libro);
  });
  api.delete('/libros/:id', async (c) => { await almacen.borrar(c.req.param('id')); return c.body(null, 204); });
  api.post('/libros/mover', async (c) => {
    const d = await cuerpo(c, z.object({ ids: z.array(z.string()).min(1), biblioteca: corto, ubicacion: corto }));
    await almacen.mover(d.ids, d.biblioteca, d.ubicacion);
    return c.body(null, 204);
  });
  api.get('/libros/:id/archivo', async (c) => {
    const { archivo } = await almacen.libro(c.req.param('id'));
    if (!archivo) throw new ErrorUsuario('Este libro no tiene ningún archivo asociado.', 404);
    if (/^https?:\/\//i.test(archivo)) return c.redirect(archivo);
    return digitales.servir(config.carpetaDigitales, archivo, c.req.header('range'));
  });

  api.post('/bibliotecas', async (c) => c.json(await almacen.altaBiblioteca(await cuerpo(c, EsquemaBiblioteca.partial({ color: true }))), 201));
  api.put('/bibliotecas/:nombre', async (c) => c.json(await almacen.editarBiblioteca(c.req.param('nombre'), await cuerpo(c, EsquemaBiblioteca))));
  api.delete('/bibliotecas/:nombre', async (c) => { await almacen.borrarBiblioteca(c.req.param('nombre')); return c.body(null, 204); });

  api.post('/reconocer/:modo', async (c) => {
    const modo = z.enum(['libro', 'estanteria']).safeParse(c.req.param('modo'));
    if (!modo.success) return c.notFound();
    if (Number(c.req.header('content-length') ?? 0) > MAX_FOTO) throw new ErrorUsuario('La foto es demasiado grande.');
    const foto = new Uint8Array(await c.req.arrayBuffer());
    if (foto.length > MAX_FOTO) throw new ErrorUsuario('La foto es demasiado grande.');
    return c.json(await reconocer(foto, modo.data, { claude: config.claveClaude, google: config.claveGoogle }));
  });

  api.get('/completar', (c) => c.json(completador.estado()));
  api.post('/completar', async (c) => {
    const { libros } = await almacen.catalogo();
    const estado = completador.encolar(libros);
    await completador.ponerTemas(libros);
    return c.json(estado);
  });
  api.post('/ediciones', async (c) => c.json((await buscarEdiciones({ ...LIBRO_VACIO, ...await cuerpo(c, EsquemaLibro.partial()) }, config.claveGoogle)).slice(0, 40)));

  api.get('/portadas/opciones', async (c) => {
    const { titulo = '', autor = '', isbn = '' } = c.req.query();
    return c.json(await portadas.opciones({ titulo, autores: autor ? [autor] : [], isbn: normalizarIsbn(isbn) ?? '', idioma: '' }));
  });
  api.post('/portadas/descargar', async (c) => c.json({ portada: await portadas.descargar((await cuerpo(c, z.object({ url: corto }))).url) }, 201));
  api.post('/portadas/subir', async (c) => {
    if (Number(c.req.header('content-length') ?? 0) > MAX_FOTO) throw new ErrorUsuario('La foto es demasiado grande.');
    return c.json({ portada: await portadas.guardar(new Uint8Array(await c.req.arrayBuffer())) }, 201);
  });
  api.get('/portadas/:nombre', (c) => portadas.leer(c.req.param('nombre')));

  api.get('/metadatos', async (c) => {
    const valido = normalizarIsbn(c.req.query('isbn') ?? '');
    if (!valido) throw new ErrorUsuario('Ese ISBN no es correcto. Comprueba que no falte ningún dígito.');
    const ficha = await porIsbn(valido, config.claveGoogle);
    return c.json(ficha ? [ficha] : []);
  });

  api.get('/digitales', async (c) => {
    const [archivos, { libros }] = await Promise.all([digitales.listar(config.carpetaDigitales), almacen.catalogo()]);
    const usados = new Set(libros.map((l) => l.archivo.normalize('NFC')));
    return c.json(archivos.filter((a) => !usados.has(a.ruta.normalize('NFC'))));
  });
  api.post('/digitales/:nombre', async (c) => {
    if (!c.req.raw.body) throw new ErrorUsuario('No ha llegado ningún archivo.');
    return c.json({ ruta: await digitales.subir(config.carpetaDigitales, c.req.param('nombre'), c.req.raw.body) }, 201);
  });

  const puedeAjustar = (c: Ctx) => esLocal(c) || config.contrasena !== '';
  const ajustes = async (c: Ctx): Promise<Ajustes> => ({
    carpetaDatos: config.carpetaDatos, carpetaDigitales: config.carpetaDigitales,
    digitalesAccesible: await digitales.accesible(config.carpetaDigitales),
    tieneClaveClaude: config.claveClaude !== '', tieneClaveGoogle: config.claveGoogle !== '', tieneContrasena: config.contrasena !== '',
    accesoRed: config.accesoRed, direcciones: direcciones(config.puerto), editable: puedeAjustar(c),
    // Si se ha entrado por Tailscale, esa misma dirección es la que hay que dar.
    direccionTailscale: config.direccionTailscale || (/^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/i.test(c.req.header('host') ?? '') ? `https://${c.req.header('host')}` : ''),
  });
  api.get('/ajustes', async (c) => c.json(await ajustes(c)));
  api.put('/ajustes', async (c) => {
    if (!puedeAjustar(c)) throw new ErrorUsuario('Los ajustes solo se cambian desde el equipo donde corre Tsundoku, o poniéndole antes una contraseña.', 403);
    const d = await cuerpo(c, EsquemaAjustes);
    if (d.carpetaDigitales) {
      if (!isAbsolute(d.carpetaDigitales)) throw new ErrorUsuario('Escribe la ruta completa de la carpeta, empezando por «/».');
      if (!(await digitales.accesible(d.carpetaDigitales))) throw new ErrorUsuario(`No existe la carpeta ${d.carpetaDigitales}, o no está montada.`);
    }
    for (const k of ['claveClaude', 'claveGoogle', 'contrasena', 'carpetaDigitales'] as const) if (d[k] !== undefined) d[k] = d[k].trim();
    config.guardar(d);
    return c.json(await ajustes(c));
  });
  api.all('*', (c) => c.json({ error: 'No existe.' }, 404));

  app.route('/api', api);
  app.use(serveStatic({
    root: carpetaWeb,
    onFound: (ruta, c) => c.header('Cache-Control', /[\\/]assets[\\/]/.test(ruta) ? 'public, max-age=31536000, immutable' : 'no-cache'),
  }));
  return app;
}
