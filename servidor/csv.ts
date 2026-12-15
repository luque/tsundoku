import { parse } from 'csv-parse/sync';
import { stringify } from 'csv-stringify/sync';
import { normalizarIsbn, plano, separar } from '../compartido/libros.ts';
import { PREFIJO_EXTRA } from '../compartido/reglas.ts';
import { FORMATOS } from '../compartido/tipos.ts';
import type { Valor } from '../compartido/tipos.ts';
import { ErrorUsuario } from './errores.ts';

export type Fila = Record<string, string>;

export const COLUMNAS_LIBRO: [string, string][] = [
  ['titulo', 'Título'], ['subtitulo', 'Subtítulo'], ['autores', 'Autores'], ['editorial', 'Editorial'],
  ['anio', 'Año'], ['isbn', 'ISBN'], ['idioma', 'Idioma'], ['temas', 'Temas'], ['formato', 'Formato'],
  ['biblioteca', 'Biblioteca'], ['ubicacion', 'Ubicación'], ['archivo', 'Archivo'], ['portada', 'Portada'],
  ['notas', 'Notas'], ['revisar', 'Por comprobar'], ['fechaAlta', 'Fecha de alta'], ['id', 'ID'],
];
export const COLUMNAS_BIBLIOTECA: [string, string][] = [
  ['nombre', 'Nombre'], ['descripcion', 'Descripción'], ['color', 'Color'], ['id', 'ID'],
];

/** Cómo es cada fichero, para escribirlo igual que estaba: delimitador y columnas añadidas a mano. */
export interface Forma { delimitador: string; extras: string[] }
export interface Tabla extends Forma { filas: Fila[] }
export const FORMA_INICIAL: Forma = { delimitador: ';', extras: [] };

/** Excel puede guardar en UTF-8 o en Windows-1252: se aceptan ambos. */
export function decodificar(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

export function leerTabla(texto: string, columnas: [string, string][], obligatoria: string, archivo: string): Tabla {
  if (!texto.trim()) return { filas: [], ...FORMA_INICIAL };
  const cabecera = texto.split(/\r?\n/, 1)[0];
  const delimitador = [';', ',', '\t'].reduce((a, b) => (cabecera.split(b).length > cabecera.split(a).length ? b : a));
  const claves = new Map(columnas.map(([clave, nombre]) => [plano(nombre), clave]));
  const extras: string[] = [];
  let filas: Fila[];
  try {
    filas = parse(texto, {
      delimiter: delimitador, relax_column_count: true, skip_empty_lines: true, skip_records_with_empty_values: true,
      columns: (nombres: string[]) => nombres.map((n) => {
        const clave = claves.get(plano(n));
        if (clave) return clave;
        if (n.trim()) extras.push(n.trim());
        return n.trim() ? PREFIJO_EXTRA + n.trim() : false;
      }),
    }) as Fila[];
    if (!plano(cabecera).split(delimitador).map((c) => c.replace(/"/g, '').trim()).includes(plano(columnas.find(([c]) => c === obligatoria)![1]))) {
      throw new Error(`falta la columna «${columnas.find(([c]) => c === obligatoria)![1]}»`);
    }
  } catch (e) {
    throw new ErrorUsuario(
      `No se puede leer ${archivo}: ${(e as Error).message}. No se ha modificado; corrígelo o recupera una copia de la carpeta «copias».`, 503);
  }
  // Se deshace la protección contra fórmulas que se añade al escribir.
  for (const fila of filas) for (const c in fila) fila[c] = (fila[c] ?? '').replace(/^'(?=[=+@])/, '').trim();
  return { filas, extras, delimitador };
}

export function escribirTabla(tabla: Tabla, columnas: [string, string][]): string {
  return stringify(tabla.filas, {
    bom: true, header: true, delimiter: tabla.delimitador, record_delimiter: '\r\n',
    columns: [
      ...columnas.map(([key, header]) => ({ key, header })),
      ...tabla.extras.map((e) => ({ key: PREFIJO_EXTRA + e, header: e })),
    ],
    // Sin esto, Excel ejecutaría como fórmula un título que empiece por «=».
    cast: { string: (v) => (/^[=+@]/.test(v) ? `'${v}` : v) },
  });
}

/** Valores de una fila de libros.csv. La biblioteca va por nombre, como está en el fichero. */
export function valoresLibro(f: Fila): Record<string, Valor> {
  const formato = FORMATOS.find((x) => plano(x) === plano(f.formato ?? ''));
  const r: Record<string, Valor> = {};
  for (const [c] of COLUMNAS_LIBRO) if (c !== 'id') r[c] = f[c] ?? '';
  for (const c in f) if (c.startsWith(PREFIJO_EXTRA)) r[c] = f[c];
  r.autores = separar(f.autores ?? '');
  r.temas = separar(f.temas ?? '');
  r.isbn = normalizarIsbn(f.isbn ?? '') ?? f.isbn ?? '';
  r.formato = formato ?? (f.archivo ? (f.biblioteca ? 'Físico y digital' : 'Digital') : 'Físico');
  return r;
}

export function valoresBiblioteca(f: Fila): Record<string, Valor> {
  const r: Record<string, Valor> = { nombre: f.nombre ?? '', descripcion: f.descripcion ?? '' };
  if (/^#[0-9a-f]{6}$/i.test(f.color ?? '')) r.color = f.color;
  for (const c in f) if (c.startsWith(PREFIJO_EXTRA)) r[c] = f[c];
  return r;
}

/** Valor tal como se escribe en el CSV. */
export function aTexto(campo: string, v: Valor | undefined): string {
  if (Array.isArray(v)) return v.join('; ');
  if (typeof v !== 'string') return '';
  // El guion evita que Excel convierta el ISBN en 9,78E+12 y pierda dígitos.
  if (campo === 'isbn' && /^\d{13}$/.test(v)) return `${v.slice(0, 3)}-${v.slice(3)}`;
  return v;
}
