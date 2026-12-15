import { randomUUID } from 'node:crypto';
import { constants, copyFile, mkdir, open, readFile, readdir, rename, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { parse } from 'csv-parse/sync';
import { stringify } from 'csv-stringify/sync';
import { normalizarIsbn, plano, separar } from '../compartido/libros.ts';
import { FORMATOS, LIBRO_VACIO } from '../compartido/tipos.ts';
import type { Biblioteca, Catalogo, DatosLibro, Formato, Libro } from '../compartido/tipos.ts';
import { ErrorUsuario } from './errores.ts';

type Fila = Record<string, string>;

const COLUMNAS_LIBRO: [keyof Libro, string][] = [
  ['titulo', 'Título'], ['subtitulo', 'Subtítulo'], ['autores', 'Autores'], ['editorial', 'Editorial'],
  ['anio', 'Año'], ['isbn', 'ISBN'], ['idioma', 'Idioma'], ['temas', 'Temas'], ['formato', 'Formato'],
  ['biblioteca', 'Biblioteca'], ['ubicacion', 'Ubicación'], ['archivo', 'Archivo'], ['portada', 'Portada'],
  ['notas', 'Notas'], ['revisar', 'Por comprobar'], ['fechaAlta', 'Fecha de alta'], ['id', 'ID'],
];
const COLUMNAS_BIBLIOTECA: [keyof Biblioteca, string][] = [
  ['nombre', 'Nombre'], ['descripcion', 'Descripción'], ['color', 'Color'],
];

export const COLORES = ['#2f6fed', '#e0a100', '#c8372d', '#2b8a57', '#8a4fc4', '#d9642b', '#12808c', '#b83a78'];
const COPIAS_A_CONSERVAR = 30;

interface Tabla { filas: Fila[]; extras: string[]; delimitador: string }

/** Excel puede guardar en UTF-8 o en Windows-1252: se aceptan ambos. */
function decodificar(bytes: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

function leerTabla(texto: string, columnas: [string, string][], obligatoria: string, archivo: string): Tabla {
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
        if (n.trim()) extras.push(n);
        return n.trim() ? n : false;
      }),
    }) as Fila[];
    if (!plano(cabecera).split(delimitador).map((c) => c.replace(/"/g, '').trim()).includes(obligatoria)) {
      throw new Error(`falta la columna «${obligatoria}»`);
    }
  } catch (e) {
    throw new ErrorUsuario(
      `No se puede leer ${archivo}: ${(e as Error).message}. No se ha modificado; corrígelo o recupera una copia de la carpeta «copias».`, 503);
  }
  // Se deshace la protección contra fórmulas que se añade al escribir.
  for (const fila of filas) for (const c in fila) fila[c] = fila[c].replace(/^'(?=[=+@])/, '').trim();
  return { filas, extras, delimitador };
}

function escribirTabla(tabla: Tabla, columnas: [string, string][]): string {
  return stringify(tabla.filas, {
    bom: true, header: true, delimiter: tabla.delimitador, record_delimiter: '\r\n',
    columns: [
      ...columnas.map(([key, header]) => ({ key, header })),
      ...tabla.extras.map((e) => ({ key: e, header: e })),
    ],
    // Sin esto, Excel ejecutaría como fórmula un título que empiece por «=».
    cast: { string: (v) => (/^[=+@]/.test(v) ? `'${v}` : v) },
  });
}

function filaALibro(f: Fila): Libro {
  const formato = FORMATOS.find((x) => plano(x) === plano(f.formato ?? ''));
  return {
    ...LIBRO_VACIO, ...Object.fromEntries(COLUMNAS_LIBRO.map(([c]) => [c, f[c] ?? ''])),
    autores: separar(f.autores ?? ''), temas: separar(f.temas ?? ''),
    isbn: normalizarIsbn(f.isbn ?? '') ?? f.isbn ?? '',
    formato: formato ?? (f.archivo ? (f.biblioteca ? 'Físico y digital' : 'Digital') : 'Físico'),
  } as Libro;
}

function libroAFila(l: Libro): Fila {
  return {
    ...l, autores: l.autores.join('; '), temas: l.temas.join('; '),
    // El guion evita que Excel convierta el ISBN en 9,78E+12 y pierda dígitos.
    isbn: /^\d{13}$/.test(l.isbn) ? `${l.isbn.slice(0, 3)}-${l.isbn.slice(3)}` : l.isbn,
  };
}

function limpiar(d: DatosLibro): DatosLibro {
  const r = { ...d };
  for (const c of Object.keys(LIBRO_VACIO) as (keyof DatosLibro)[]) {
    const v = r[c];
    if (typeof v === 'string') (r[c] as string) = v.normalize('NFC').replace(/\s*\r?\n\s*/g, c === 'notas' ? '\n' : ' ').trim();
  }
  // El «;» separa autores en el CSV, así que no puede formar parte de un nombre.
  r.autores = d.autores.flatMap((a) => separar(a.normalize('NFC')));
  r.temas = d.temas.flatMap((t) => separar(t.normalize('NFC')));
  r.isbn = normalizarIsbn(r.isbn) ?? r.isbn;
  if (!r.titulo) throw new ErrorUsuario('El título es obligatorio.');
  if (r.formato === 'Digital') { r.biblioteca = ''; r.ubicacion = ''; }
  return r;
}

const hoy = () => new Date().toLocaleDateString('sv-SE');

/**
 * Los CSV son la única fuente de verdad. Antes de cada operación se comprueba si han
 * cambiado en disco (p. ej. editados con Excel) y se vuelven a leer.
 */
export class Almacen {
  readonly rutaLibros: string;
  readonly rutaBibliotecas: string;
  #carpeta: string;
  #huella = '';
  #libros: Libro[] = [];
  #bibliotecas: Biblioteca[] = [];
  /** Columnas añadidas a mano por el usuario, que se conservan al guardar. */
  #filasOriginales = new Map<string, Fila>();
  #tablaLibros: Tabla = { filas: [], extras: [], delimitador: ';' };
  #tablaBibliotecas: Tabla = { filas: [], extras: [], delimitador: ';' };
  #filasBibliotecas = new Map<string, Fila>();
  #cola: Promise<unknown> = Promise.resolve();

  constructor(carpeta: string) {
    this.#carpeta = carpeta;
    this.rutaLibros = join(carpeta, 'libros.csv');
    this.rutaBibliotecas = join(carpeta, 'bibliotecas.csv');
  }

  #enCola<T>(tarea: () => Promise<T>): Promise<T> {
    const r = this.#cola.then(tarea);
    this.#cola = r.catch(() => {});
    return r;
  }

  async #calcularHuella(): Promise<string> {
    const partes = await Promise.all([this.rutaLibros, this.rutaBibliotecas].map((r) =>
      stat(r).then((s) => `${s.mtimeMs}:${s.size}:${s.ino}`, (e) => {
        if (e.code === 'ENOENT') return '-';
        throw e;
      })));
    return partes.join('|');
  }

  async #recargar(): Promise<void> {
    const huella = await this.#calcularHuella();
    if (huella === this.#huella) return;
    const leer = async (ruta: string) => {
      try {
        return decodificar(await readFile(ruta));
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return '';
        throw e;
      }
    };
    const [textoL, textoB] = await Promise.all([leer(this.rutaLibros), leer(this.rutaBibliotecas)]);
    const vacia = (): Tabla => ({ filas: [], extras: [], delimitador: ';' });
    const tl = textoL.trim() ? leerTabla(textoL, COLUMNAS_LIBRO, 'titulo', 'libros.csv') : vacia();
    const tb = textoB.trim() ? leerTabla(textoB, COLUMNAS_BIBLIOTECA, 'nombre', 'bibliotecas.csv') : vacia();

    const vistos = new Set<string>();
    let faltabanIds = false;
    this.#filasOriginales = new Map();
    this.#libros = tl.filas.map((f) => {
      const libro = filaALibro(f);
      // Filas escritas a mano (sin ID) o duplicadas con copiar y pegar en Excel.
      if (!libro.id || vistos.has(libro.id)) {
        libro.id = randomUUID();
        libro.fechaAlta ||= hoy();
        faltabanIds = true;
      }
      vistos.add(libro.id);
      this.#filasOriginales.set(libro.id, f);
      return libro;
    });
    this.#tablaLibros = tl;
    this.#tablaBibliotecas = tb;
    this.#filasBibliotecas = new Map(tb.filas.map((f) => [f.nombre, f]));
    this.#bibliotecas = tb.filas.filter((f) => f.nombre).map((f, i) => ({
      nombre: f.nombre, descripcion: f.descripcion ?? '',
      color: /^#[0-9a-f]{6}$/i.test(f.color ?? '') ? f.color : COLORES[i % COLORES.length],
    }));
    // Una biblioteca mencionada en los libros existe aunque nadie la haya dado de alta.
    for (const { biblioteca } of this.#libros) {
      if (biblioteca && !this.#bibliotecas.some((b) => b.nombre === biblioteca)) {
        this.#bibliotecas.push({ nombre: biblioteca, descripcion: '', color: this.#colorLibre() });
      }
    }
    this.#huella = huella;
    // Los identificadores nuevos tienen que sobrevivir a un reinicio.
    if (faltabanIds) await this.#guardar();
  }

  #colorLibre(): string {
    const usados = this.#bibliotecas.map((b) => b.color);
    return COLORES.find((c) => !usados.includes(c)) ?? COLORES[this.#bibliotecas.length % COLORES.length];
  }

  async #escribir(ruta: string, texto: string): Promise<void> {
    const temporal = `${ruta}.tmp`;
    const f = await open(temporal, 'w');
    try {
      await f.writeFile(texto);
      await f.sync();
    } finally {
      await f.close();
    }
    await rename(temporal, ruta);
  }

  /** La primera escritura de cada día guarda cómo estaban los ficheros antes. */
  async #copiaDiaria(): Promise<void> {
    const carpeta = join(this.#carpeta, 'copias');
    await mkdir(carpeta, { recursive: true });
    for (const [nombre, ruta] of [['libros', this.rutaLibros], ['bibliotecas', this.rutaBibliotecas]]) {
      try {
        await copyFile(ruta, join(carpeta, `${nombre}-${hoy()}.csv`), constants.COPYFILE_EXCL);
      } catch (e) {
        const { code } = e as NodeJS.ErrnoException;
        if (code === 'EEXIST' || code === 'ENOENT') continue;
        throw e;
      }
      const copias = (await readdir(carpeta)).filter((n) => new RegExp(`^${nombre}-\\d{4}-\\d\\d-\\d\\d\\.csv$`).test(n)).sort();
      for (const vieja of copias.slice(0, -COPIAS_A_CONSERVAR)) await unlink(join(carpeta, vieja));
    }
  }

  async #guardar(): Promise<void> {
    await mkdir(this.#carpeta, { recursive: true });
    await this.#copiaDiaria();
    this.#tablaLibros.filas = this.#libros.map((l) => ({ ...this.#filasOriginales.get(l.id), ...libroAFila(l) }));
    this.#tablaBibliotecas.filas = this.#bibliotecas.map((b) => ({ ...this.#filasBibliotecas.get(b.nombre), ...b }));
    await this.#escribir(this.rutaBibliotecas, escribirTabla(this.#tablaBibliotecas, COLUMNAS_BIBLIOTECA));
    await this.#escribir(this.rutaLibros, escribirTabla(this.#tablaLibros, COLUMNAS_LIBRO));
    this.#huella = await this.#calcularHuella();
  }

  #modificar<T>(cambio: () => T): Promise<T> {
    return this.#enCola(async () => {
      await this.#recargar();
      const antes = [structuredClone(this.#libros), structuredClone(this.#bibliotecas)] as const;
      try {
        const r = cambio();
        await this.#guardar();
        return structuredClone(r);
      } catch (e) {
        [this.#libros, this.#bibliotecas] = antes;
        throw e;
      }
    });
  }

  #indice(id: string): number {
    const i = this.#libros.findIndex((l) => l.id === id);
    if (i < 0) throw new ErrorUsuario('Ese libro ya no está en el catálogo.', 404);
    return i;
  }

  #exigirBiblioteca(nombre: string) {
    if (nombre && !this.#bibliotecas.some((b) => b.nombre === nombre)) {
      throw new ErrorUsuario(`No existe la biblioteca «${nombre}».`);
    }
  }

  catalogo(): Promise<Catalogo> {
    return this.#enCola(async () => {
      await this.#recargar();
      return structuredClone({ libros: this.#libros, bibliotecas: this.#bibliotecas });
    });
  }

  async libro(id: string): Promise<Libro> {
    const l = (await this.catalogo()).libros.find((x) => x.id === id);
    if (!l) throw new ErrorUsuario('Ese libro ya no está en el catálogo.', 404);
    return l;
  }

  alta(datos: DatosLibro[]): Promise<Libro[]> {
    return this.#modificar(() => {
      const nuevos = datos.map((d) => {
        const l = limpiar(d);
        this.#exigirBiblioteca(l.biblioteca);
        return { ...l, id: randomUUID() as string, fechaAlta: hoy() };
      });
      this.#libros.push(...nuevos);
      return nuevos;
    });
  }

  editar(id: string, datos: DatosLibro): Promise<Libro> {
    return this.#modificar(() => {
      const i = this.#indice(id);
      const l = limpiar(datos);
      this.#exigirBiblioteca(l.biblioteca);
      return (this.#libros[i] = { ...this.#libros[i], ...l });
    });
  }

  borrar(id: string): Promise<void> {
    return this.#modificar(() => { this.#libros.splice(this.#indice(id), 1); });
  }

  /** Pone unos datos solo si nadie los ha tocado desde que se leyó `visto`. Devuelve si se han puesto. */
  async rellenar(visto: Libro, cambios: Partial<DatosLibro>): Promise<boolean> {
    const claves = Object.keys(cambios) as (keyof DatosLibro)[];
    const intacto = (l: Libro) => claves.every((c) => String(l[c]) === String(visto[c]));
    if (!intacto(await this.libro(visto.id))) return false;
    return this.#modificar(() => {
      const l = this.#libros[this.#indice(visto.id)];
      if (!intacto(l)) return false;
      Object.assign(l, cambios);
      return true;
    });
  }

  /** Cambia de sitio varios libros. Un libro solo digital pasa a tener también copia física. */
  mover(ids: string[], biblioteca: string, ubicacion: string): Promise<void> {
    return this.#modificar(() => {
      this.#exigirBiblioteca(biblioteca);
      for (const id of ids) {
        const l = this.#libros[this.#indice(id)];
        Object.assign(l, { biblioteca, ubicacion: ubicacion.trim() });
        if (biblioteca && l.formato === 'Digital') l.formato = 'Físico y digital' satisfies Formato;
      }
    });
  }

  #nombreLibre(nombre: string, salvo?: string): string {
    const n = nombre.normalize('NFC').trim();
    if (!n) throw new ErrorUsuario('La biblioteca necesita un nombre.');
    if (this.#bibliotecas.some((b) => b.nombre !== salvo && plano(b.nombre) === plano(n))) {
      throw new ErrorUsuario(`Ya existe una biblioteca llamada «${n}».`, 409);
    }
    return n;
  }

  altaBiblioteca(b: Omit<Biblioteca, 'color'> & { color?: string }): Promise<Biblioteca> {
    return this.#modificar(() => {
      const nueva = { nombre: this.#nombreLibre(b.nombre), descripcion: b.descripcion.trim(), color: b.color || this.#colorLibre() };
      this.#bibliotecas.push(nueva);
      return nueva;
    });
  }

  editarBiblioteca(nombre: string, b: Biblioteca): Promise<Biblioteca> {
    return this.#modificar(() => {
      const actual = this.#bibliotecas.find((x) => x.nombre === nombre);
      if (!actual) throw new ErrorUsuario('Esa biblioteca ya no existe.', 404);
      const nuevo = this.#nombreLibre(b.nombre, nombre);
      const original = this.#filasBibliotecas.get(nombre);
      if (original) this.#filasBibliotecas.set(nuevo, original);
      Object.assign(actual, { nombre: nuevo, descripcion: b.descripcion.trim(), color: b.color });
      for (const l of this.#libros) if (l.biblioteca === nombre) l.biblioteca = nuevo;
      return actual;
    });
  }

  borrarBiblioteca(nombre: string): Promise<void> {
    return this.#modificar(() => {
      const n = this.#libros.filter((l) => l.biblioteca === nombre).length;
      if (n) throw new ErrorUsuario(`«${nombre}» todavía tiene ${n} ${n === 1 ? 'libro' : 'libros'}. Muévelos antes de borrarla.`, 409);
      this.#bibliotecas = this.#bibliotecas.filter((b) => b.nombre !== nombre);
    });
  }
}
