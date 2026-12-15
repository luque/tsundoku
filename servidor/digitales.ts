import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, realpath, stat, unlink } from 'node:fs/promises';
import { basename, extname, join, relative, sep } from 'node:path';
import { Readable } from 'node:stream';
import type { ReadableStream as StreamWeb } from 'node:stream/web';
import { pipeline } from 'node:stream/promises';
import type { ArchivoDigital } from '../compartido/tipos.ts';
import { ErrorUsuario } from './errores.ts';

/** Solo se sirven y se listan estos tipos, esté donde esté la carpeta. */
const TIPOS: Record<string, string> = {
  '.pdf': 'application/pdf', '.epub': 'application/epub+zip', '.mobi': 'application/x-mobipocket-ebook',
  '.azw3': 'application/vnd.amazon.ebook', '.djvu': 'image/vnd.djvu', '.cbz': 'application/vnd.comicbook+zip', '.cbr': 'application/vnd.comicbook-rar',
};
const tipoDe = (ruta: string) => TIPOS[extname(ruta).toLowerCase()];

export async function accesible(carpeta: string): Promise<boolean> {
  return stat(carpeta).then((s) => s.isDirectory(), () => false);
}

export async function listar(carpeta: string): Promise<ArchivoDigital[]> {
  if (!(await accesible(carpeta))) {
    throw new ErrorUsuario(`No se puede acceder a la carpeta de digitales (${carpeta}). ¿Está el NAS encendido y montado?`, 503);
  }
  const salida: ArchivoDigital[] = [];
  const pendientes = [''];
  while (pendientes.length) {
    const dir = pendientes.pop()!;
    const entradas = await readdir(join(carpeta, dir), { withFileTypes: true }).catch((e) => {
      console.warn(`[digitales] se salta «${dir}»: ${e.message}`);
      return [];
    });
    for (const e of entradas) {
      // Ocultos y carpetas internas de Synology y QNAP (@eaDir, #recycle…).
      if (/^[.@#]/.test(e.name)) continue;
      const ruta = join(dir, e.name);
      if (e.isDirectory()) pendientes.push(ruta);
      else if (e.isFile() && tipoDe(e.name)) {
        salida.push({ ruta: ruta.split(sep).join('/'), bytes: (await stat(join(carpeta, ruta))).size });
      }
    }
  }
  return salida.sort((a, b) => a.ruta.localeCompare(b.ruta, 'es'));
}

async function resolverDentro(carpeta: string, ruta: string): Promise<string> {
  if (!tipoDe(ruta)) throw new ErrorUsuario('Ese tipo de archivo no se puede abrir.');
  let raiz: string;
  let real: string;
  try {
    raiz = await realpath(carpeta);
  } catch {
    throw new ErrorUsuario(`No se puede acceder a la carpeta de digitales (${carpeta}). ¿Está el NAS encendido y montado?`, 503);
  }
  try {
    real = await realpath(join(raiz, ruta));
  } catch {
    throw new ErrorUsuario(`No se encuentra «${ruta}» en la carpeta de digitales.`, 404);
  }
  const rel = relative(raiz, real);
  if (rel.startsWith('..') || rel === '' || !tipoDe(real)) throw new ErrorUsuario('Esa ruta está fuera de la carpeta de digitales.', 403);
  return real;
}

/** Sirve el archivo admitiendo rangos, para que los PDF grandes se abran sin bajarlos enteros. */
export async function servir(carpeta: string, ruta: string, rango?: string): Promise<Response> {
  const real = await resolverDentro(carpeta, ruta);
  const { size } = await stat(real);
  const tipo = tipoDe(real);
  const cabeceras: Record<string, string> = {
    'Content-Type': tipo, 'Accept-Ranges': 'bytes', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-cache',
    'Content-Disposition': `${tipo === 'application/pdf' ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(basename(real)).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16))}`,
  };
  const flujo = (start?: number, end?: number) => Readable.toWeb(createReadStream(real, { start, end })) as ReadableStream;
  const m = /^bytes=(\d*)-(\d*)$/.exec(rango ?? '');
  if (m && (m[1] || m[2])) {
    const inicio = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
    const fin = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (inicio > fin) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
    return new Response(flujo(inicio, fin), {
      status: 206, headers: { ...cabeceras, 'Content-Range': `bytes ${inicio}-${fin}/${size}`, 'Content-Length': String(fin - inicio + 1) },
    });
  }
  return new Response(flujo(), { headers: { ...cabeceras, 'Content-Length': String(size) } });
}

/** Guarda un archivo subido desde el navegador, sin pisar ninguno existente. */
export async function subir(carpeta: string, nombre: string, cuerpo: ReadableStream): Promise<string> {
  const limpio = basename(nombre.normalize('NFC').replace(/\\/g, '/')).replace(/[\x00-\x1f<>:"|?*]/g, '').replace(/^[.@#]+/, '');
  if (!tipoDe(limpio)) throw new ErrorUsuario('Solo se admiten PDF, EPUB, MOBI, AZW3, DJVU, CBZ y CBR.');
  if (!(await accesible(carpeta))) {
    throw new ErrorUsuario(`No se puede acceder a la carpeta de digitales (${carpeta}). ¿Está el NAS encendido y montado?`, 503);
  }
  const ext = extname(limpio);
  const base = limpio.slice(0, -ext.length);
  for (let n = 1; ; n++) {
    const final = n === 1 ? limpio : `${base} (${n})${ext}`;
    const destino = join(carpeta, final);
    if (await stat(destino).then(() => true, () => false)) continue;
    try {
      await pipeline(Readable.fromWeb(cuerpo as StreamWeb), createWriteStream(destino, { flags: 'wx' }));
      return final;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') await unlink(destino).catch(() => {});
      throw e;
    }
  }
}

export async function prepararCarpetaPropia(carpetaDatos: string, carpeta: string): Promise<void> {
  // Solo se crea la carpeta por defecto: crear la del NAS sin montar ocultaría el problema.
  if (carpeta === join(carpetaDatos, 'digitales')) await mkdir(carpeta, { recursive: true });
}
