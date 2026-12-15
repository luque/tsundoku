import { constants, copyFile, mkdir, open, readFile, readdir, rename, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { leer as leerHlc, nodoAleatorio, Reloj } from '../compartido/hlc.ts';
import { plano } from '../compartido/libros.ts';
import { clave, COLORES, hoy, Replica } from '../compartido/replica.ts';
import type { Escritura } from '../compartido/replica.ts';
import { motivoRechazo, normalizar, nuevoId, PREFIJO_EXTRA } from '../compartido/reglas.ts';
import type {
  Biblioteca, Cambio, Catalogo, Celda, DatosLibro, Libro, PeticionSync, Rechazo, Registro, RespuestaSync, TipoRegistro, Valor,
} from '../compartido/tipos.ts';
import {
  aTexto, COLUMNAS_BIBLIOTECA, COLUMNAS_LIBRO, decodificar, escribirTabla, FORMA_INICIAL, leerTabla, valoresBiblioteca, valoresLibro,
} from './csv.ts';
import type { Fila, Forma, Tabla } from './csv.ts';
import { ErrorUsuario } from './errores.ts';

export { COLORES };

const COPIAS_A_CONSERVAR = 30;
/** Versiones escritas del CSV que se guardan para reconocer sobre cuál ha trabajado Excel. */
const ESCRITOS_A_CONSERVAR = 20;
/** Una marca más adelantada que esto respecto al reloj del servidor se vuelve a sellar. */
const DESFASE_MAXIMO = 5 * 60_000;
const MAX_RESPUESTA = 5000;

interface EstadoGuardado {
  version: 1;
  nodo: string;
  hlc: string;
  secuencia: number;
  huella: string;
  formas: { libros: Forma; bibliotecas: Forma };
  registros: Registro[];
}

/** Contenido de los CSV como valores por ID. La biblioteca de cada libro va por nombre. */
interface Foto { libros: Map<string, Record<string, Valor>>; bibliotecas: Map<string, Record<string, Valor>> }

export interface ResultadoSync {
  respuesta: Omit<RespuestaSync, 'completar'>;
  /** Libros que acaban de aparecer o cuya portada ha cambiado: el completador los mira. */
  nuevos: Libro[];
  conPortada: Libro[];
}

const igual = (a: Valor | undefined, b: Valor | undefined) => JSON.stringify(a ?? '') === JSON.stringify(b ?? '');

/** Valores normalizados; los que no son válidos se quedan como vienen y luego se descartan. */
function normalizados(tipo: TipoRegistro, valores: Record<string, Valor>): Record<string, Valor> {
  const r: Record<string, Valor> = {};
  for (const [c, v] of Object.entries(valores)) {
    try {
      r[c] = c === 'biblioteca' || c === 'fechaAlta' ? String(v).trim() : normalizar(tipo, c, v);
    } catch {
      r[c] = v;
    }
  }
  return r;
}

function foto(libros: Tabla, bibliotecas: Tabla): Foto & { sinId: { libros: Record<string, Valor>[]; bibliotecas: Record<string, Valor>[] } } {
  const f: Foto = { libros: new Map(), bibliotecas: new Map() };
  const sinId = { libros: [] as Record<string, Valor>[], bibliotecas: [] as Record<string, Valor>[] };
  const poner = (mapa: Map<string, Record<string, Valor>>, lista: Record<string, Valor>[], fila: Fila, v: Record<string, Valor>) => {
    // Filas escritas a mano (sin ID) o duplicadas con copiar y pegar en Excel.
    if (!fila.id || mapa.has(fila.id)) lista.push(v); else mapa.set(fila.id, v);
  };
  for (const fila of bibliotecas.filas) poner(f.bibliotecas, sinId.bibliotecas, fila, normalizados('biblioteca', valoresBiblioteca(fila)));
  for (const fila of libros.filas) poner(f.libros, sinId.libros, fila, normalizados('libro', valoresLibro(fila)));
  return { ...f, sinId };
}

function diferencias(a: Foto, b: Foto): number {
  let n = 0;
  for (const tipo of ['libros', 'bibliotecas'] as const) {
    for (const [id, va] of a[tipo]) {
      const vb = b[tipo].get(id);
      if (!vb) { n += 10; continue; }
      for (const c of new Set([...Object.keys(va), ...Object.keys(vb)])) if (!igual(va[c], vb[c])) n++;
    }
    for (const id of b[tipo].keys()) if (!a[tipo].has(id)) n += 10;
  }
  return n;
}

/**
 * El estado completo vive en `.sync/estado.json`, como celdas con marca HLC y número de secuencia.
 * Los CSV son una réplica más: se reescriben tras cada cambio y lo que se edite en ellos con Excel
 * se convierte en cambios (docs/diseno-sync.md §7).
 */
export class Almacen {
  readonly rutaLibros: string;
  readonly rutaBibliotecas: string;
  #carpeta: string;
  #rutaEstado: string;
  #carpetaEscritos: string;
  #replica = new Replica(new Reloj('x'));
  #cargado = false;
  #secuencia = 0;
  #huella = '';
  #formas = { libros: FORMA_INICIAL, bibliotecas: FORMA_INICIAL };
  #cola: Promise<unknown> = Promise.resolve();

  constructor(carpeta: string) {
    this.#carpeta = carpeta;
    this.rutaLibros = join(carpeta, 'libros.csv');
    this.rutaBibliotecas = join(carpeta, 'bibliotecas.csv');
    this.#rutaEstado = join(carpeta, '.sync', 'estado.json');
    this.#carpetaEscritos = join(carpeta, '.sync', 'escritos');
  }

  get nodo() { return this.#replica.reloj.nodo; }

  #enCola<T>(tarea: () => Promise<T>): Promise<T> {
    const r = this.#cola.then(tarea);
    this.#cola = r.catch(() => {});
    return r;
  }

  // Disco

  async #calcularHuella(): Promise<string> {
    const partes = await Promise.all([this.rutaLibros, this.rutaBibliotecas].map((r) =>
      stat(r).then((s) => `${s.mtimeMs}:${s.size}:${s.ino}`, (e) => {
        if (e.code === 'ENOENT') return '-';
        throw e;
      })));
    return partes.join('|');
  }

  async #escribirArchivo(ruta: string, texto: string): Promise<void> {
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

  async #leerTexto(ruta: string): Promise<string | null> {
    try {
      return decodificar(await readFile(ruta));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw e;
    }
  }

  async #cargar(): Promise<void> {
    if (this.#cargado) return;
    const texto = await this.#leerTexto(this.#rutaEstado);
    if (texto !== null) {
      const e = JSON.parse(texto) as EstadoGuardado;
      this.#replica = new Replica(new Reloj(e.nodo, e.hlc), e.registros);
      this.#secuencia = e.secuencia;
      this.#huella = e.huella;
      this.#formas = e.formas;
    } else {
      // Primer arranque con sincronización: lo que haya en los CSV se importa en #recargar.
      this.#replica = new Replica(new Reloj(nodoAleatorio()));
    }
    this.#cargado = true;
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

  /** Los CSV a partir del estado. */
  #proyectar(): { libros: string; bibliotecas: string } {
    const r = this.#replica;
    const { libros, bibliotecas } = r.catalogo();
    const extras = (tipo: TipoRegistro, forma: Forma) => {
      const vistos = new Set(forma.extras);
      for (const reg of r.registros.values()) {
        if (reg.tipo !== tipo) continue;
        for (const c in reg.campos) if (c.startsWith(PREFIJO_EXTRA) && reg.campos[c].v !== '') vistos.add(c.slice(PREFIJO_EXTRA.length));
      }
      return [...vistos];
    };
    this.#formas = {
      libros: { ...this.#formas.libros, extras: extras('libro', this.#formas.libros) },
      bibliotecas: { ...this.#formas.bibliotecas, extras: extras('biblioteca', this.#formas.bibliotecas) },
    };
    const fila = (tipo: TipoRegistro, id: string, columnas: [string, string][], forma: Forma): Fila => {
      const campos = r.registros.get(clave(tipo, id))!.campos;
      const f: Fila = { id };
      for (const [c] of columnas) if (c !== 'id') f[c] = aTexto(c, campos[c]?.v);
      for (const e of forma.extras) f[PREFIJO_EXTRA + e] = aTexto('', campos[PREFIJO_EXTRA + e]?.v);
      if (tipo === 'libro' && f.biblioteca) f.biblioteca = String(r.celda('biblioteca', f.biblioteca, 'nombre')?.v ?? '');
      return f;
    };
    const { libros: fl, bibliotecas: fb } = this.#formas;
    return {
      libros: escribirTabla({ ...fl, filas: libros.map((l) => fila('libro', l.id, COLUMNAS_LIBRO, fl)) }, COLUMNAS_LIBRO),
      bibliotecas: escribirTabla({ ...fb, filas: bibliotecas.map((b) => fila('biblioteca', b.id, COLUMNAS_BIBLIOTECA, fb)) }, COLUMNAS_BIBLIOTECA),
    };
  }

  /** Da número de secuencia a las celdas ganadoras y guarda el estado y, si hace falta, los CSV. */
  async #guardar(ganadores: Cambio[], forzarCsv = false): Promise<void> {
    const vistos = new Set<string>();
    for (const c of ganadores) {
      const k = `${clave(c.tipo, c.id)}|${c.campo}`;
      if (vistos.has(k)) continue;
      vistos.add(k);
      this.#replica.celda(c.tipo, c.id, c.campo)!.n = ++this.#secuencia;
    }
    await mkdir(this.#carpetaEscritos, { recursive: true });
    if (ganadores.length || forzarCsv) {
      const { libros, bibliotecas } = this.#proyectar();
      await this.#copiaDiaria();
      await this.#escribirArchivo(this.rutaBibliotecas, bibliotecas);
      await this.#escribirArchivo(this.rutaLibros, libros);
      this.#huella = await this.#calcularHuella();
      await this.#escribirArchivo(join(this.#carpetaEscritos, `${String(this.#secuencia).padStart(10, '0')}.json`), JSON.stringify({ libros, bibliotecas }));
      const escritos = (await readdir(this.#carpetaEscritos)).filter((n) => /^\d+\.json$/.test(n)).sort();
      for (const viejo of escritos.slice(0, -ESCRITOS_A_CONSERVAR)) await unlink(join(this.#carpetaEscritos, viejo));
    }
    const estado: EstadoGuardado = {
      version: 1, nodo: this.#replica.reloj.nodo, hlc: this.#replica.reloj.ultima, secuencia: this.#secuencia,
      huella: this.#huella, formas: this.#formas, registros: [...this.#replica.registros.values()],
    };
    await this.#escribirArchivo(this.#rutaEstado, JSON.stringify(estado));
  }

  // Ediciones externas

  /** Antes de cada operación: si los CSV han cambiado fuera (Excel), se importan. */
  async #recargar(): Promise<void> {
    await this.#cargar();
    const huella = await this.#calcularHuella();
    if (huella === this.#huella) return;
    const [textoL, textoB] = await Promise.all([this.#leerTexto(this.rutaLibros), this.#leerTexto(this.rutaBibliotecas)]);
    const tl = leerTabla(textoL ?? '', COLUMNAS_LIBRO, 'titulo', 'libros.csv');
    const tb = leerTabla(textoB ?? '', COLUMNAS_BIBLIOTECA, 'nombre', 'bibliotecas.csv');
    // Un fichero que falta no significa que se haya borrado todo: se vuelve a escribir.
    const cambios = this.#importar(textoL === null ? null : tl, textoB === null ? null : tb, await this.#escritos());
    if (textoL !== null) this.#formas.libros = { delimitador: tl.delimitador, extras: tl.extras };
    if (textoB !== null) this.#formas.bibliotecas = { delimitador: tb.delimitador, extras: tb.extras };
    const faltanIds = tl.filas.some((f) => !f.id) || tb.filas.some((f) => !f.id) || textoL === null || textoB === null;
    this.#huella = huella;
    await this.#guardar(cambios, faltanIds && this.#replica.registros.size > 0);
  }

  async #escritos(): Promise<Foto[]> {
    let nombres: string[];
    try {
      nombres = (await readdir(this.#carpetaEscritos)).filter((n) => /^\d+\.json$/.test(n)).sort().reverse();
    } catch {
      return [];
    }
    const fotos: Foto[] = [];
    for (const n of nombres) {
      try {
        const { libros, bibliotecas } = JSON.parse(await readFile(join(this.#carpetaEscritos, n), 'utf8'));
        fotos.push(foto(leerTabla(libros, COLUMNAS_LIBRO, 'titulo', n), leerTabla(bibliotecas, COLUMNAS_BIBLIOTECA, 'nombre', n)));
      } catch {
        // Una versión ilegible no sirve de base: se ignora.
      }
    }
    return fotos;
  }

  /** Lo que hay ahora en el estado, con la misma forma que una foto de los CSV. */
  #fotoActual(): Foto {
    const p = this.#proyectar();
    return foto(leerTabla(p.libros, COLUMNAS_LIBRO, 'titulo', 'estado'), leerTabla(p.bibliotecas, COLUMNAS_BIBLIOTECA, 'nombre', 'estado'));
  }

  /**
   * Diferencia a tres bandas: la base es la versión escrita más parecida al fichero, que es la que
   * abrió el usuario. Solo cuenta lo que difiere de ella, así que guardar desde Excel una copia antigua
   * no deshace lo que haya llegado después por sincronización.
   */
  #importar(tl: Tabla | null, tb: Tabla | null, escritos: Foto[]): Cambio[] {
    const r = this.#replica;
    const actual = this.#fotoActual();
    const fichero = foto(tl ?? { filas: [], ...FORMA_INICIAL }, tb ?? { filas: [], ...FORMA_INICIAL });
    if (!tl) fichero.libros = actual.libros;
    if (!tb) fichero.bibliotecas = actual.bibliotecas;
    const base = [...escritos, actual].reduce((a, b) => (diferencias(fichero, b) < diferencias(fichero, a) ? b : a));
    const escrituras: Escritura[] = [];
    const cambios: Cambio[] = [];
    const escribir = () => { cambios.push(...r.escribir(escrituras.splice(0))); };
    const validos = (tipo: TipoRegistro, v: Record<string, Valor>) =>
      Object.entries(v).filter(([c, x]) => c === 'biblioteca' || c === 'fechaAlta' || motivoRechazo(tipo, c, x) === null);

    // Bibliotecas
    const porNombre = () => new Map(r.catalogo().bibliotecas.map((b) => [plano(b.nombre), b.id]));
    const crearBiblioteca = (id: string, v: Record<string, Valor>) => {
      // Una fila sin ID con el nombre de una que ya existe es esa misma.
      if (!v.nombre || porNombre().has(plano(String(v.nombre)))) return;
      const usados = r.catalogo().bibliotecas.map((b) => b.color);
      const color = v.color || COLORES.find((c) => !usados.includes(c)) || COLORES[usados.length % COLORES.length];
      for (const [c, x] of validos('biblioteca', { ...v, color })) escrituras.push(['biblioteca', id, c, x]);
      escrituras.push(['biblioteca', id, 'borrado', false]);
      escribir();
    };
    const editar = (tipo: TipoRegistro, id: string, v: Record<string, Valor>, antes: Record<string, Valor>) => {
      for (const [c, x] of validos(tipo, v)) {
        if (igual(x, antes[c])) continue;
        if (tipo === 'libro' && c === 'biblioteca') escrituras.push(['libro', id, c, idBiblioteca(String(x))]);
        else escrituras.push([tipo, id, c, x]);
      }
      escribir();
    };
    for (const [id, v] of fichero.bibliotecas) {
      const antes = base.bibliotecas.get(id) ?? (r.biblioteca(id) ? actual.bibliotecas.get(id) : undefined);
      if (antes) editar('biblioteca', id, v, antes);
      else if (!r.registros.has(clave('biblioteca', id))) crearBiblioteca(id, v);
    }
    for (const v of fichero.sinId.bibliotecas) crearBiblioteca(nuevoId(), v);
    for (const id of base.bibliotecas.keys()) {
      if (tb && !fichero.bibliotecas.has(id) && r.biblioteca(id)) escrituras.push(['biblioteca', id, 'borrado', true]);
    }
    escribir();

    // Libros. Una biblioteca que solo aparece en libros.csv existe aunque nadie la haya dado de alta.
    function idBiblioteca(nombre: string): string {
      if (!nombre) return '';
      const id = porNombre().get(plano(nombre));
      if (id) return id;
      const nueva = nuevoId();
      const pendientes = escrituras.splice(0);
      crearBiblioteca(nueva, { nombre: nombre.normalize('NFC').trim(), descripcion: '' });
      escrituras.push(...pendientes);
      return nueva;
    }
    const crearLibro = (id: string, v: Record<string, Valor>) => {
      if (!v.titulo || motivoRechazo('libro', 'titulo', v.titulo)) return;
      for (const [c, x] of validos('libro', v)) escrituras.push(['libro', id, c, c === 'biblioteca' ? idBiblioteca(String(x)) : x]);
      escrituras.push(['libro', id, 'fechaAlta', String(v.fechaAlta || hoy())], ['libro', id, 'borrado', false]);
      escribir();
    };
    for (const [id, v] of fichero.libros) {
      const antes = base.libros.get(id) ?? (r.libro(id) ? actual.libros.get(id) : undefined);
      if (antes) editar('libro', id, v, antes);
      else if (!r.registros.has(clave('libro', id))) crearLibro(id, v);
    }
    for (const v of fichero.sinId.libros) crearLibro(nuevoId(), v);
    for (const id of base.libros.keys()) {
      if (tl && !fichero.libros.has(id) && r.libro(id)) escrituras.push(['libro', id, 'borrado', true]);
    }
    escribir();
    return [...cambios, ...r.restablecer()];
  }

  // Operaciones

  #modificar<T>(cambio: (r: Replica) => { resultado: T; cambios: Cambio[] }): Promise<T> {
    return this.#enCola(async () => {
      await this.#recargar();
      const { resultado, cambios } = cambio(this.#replica);
      await this.#guardar([...cambios, ...this.#replica.restablecer()]);
      return structuredClone(resultado);
    });
  }

  catalogo(): Promise<Catalogo> {
    return this.#enCola(async () => {
      await this.#recargar();
      return structuredClone(this.#replica.catalogo());
    });
  }

  async libro(id: string): Promise<Libro> {
    const l = (await this.catalogo()).libros.find((x) => x.id === id);
    if (!l) throw new ErrorUsuario('Ese libro ya no está en el catálogo.', 404);
    return l;
  }

  alta(datos: DatosLibro[]): Promise<Libro[]> {
    return this.#modificar((r) => { const { libros, cambios } = r.alta(datos); return { resultado: libros, cambios }; });
  }

  editar(id: string, datos: DatosLibro): Promise<Libro> {
    return this.#modificar((r) => { const { libro, cambios } = r.editar(id, datos); return { resultado: libro, cambios }; });
  }

  borrar(id: string): Promise<void> {
    return this.#modificar((r) => ({ resultado: undefined, cambios: r.borrar(id) }));
  }

  /** Pone unos datos solo si nadie los ha tocado desde que se leyó `visto`. Devuelve si se han puesto. */
  rellenar(visto: Libro, cambios: Partial<DatosLibro>): Promise<boolean> {
    return this.#modificar((r) => {
      const c = r.rellenar(visto, cambios);
      return { resultado: c !== null, cambios: c ?? [] };
    });
  }

  mover(ids: string[], biblioteca: string, ubicacion: string): Promise<void> {
    return this.#modificar((r) => ({ resultado: undefined, cambios: r.mover(ids, biblioteca, ubicacion) }));
  }

  altaBiblioteca(b: { nombre: string; descripcion: string; color?: string }): Promise<Biblioteca> {
    return this.#modificar((r) => { const { biblioteca, cambios } = r.altaBiblioteca(b); return { resultado: biblioteca, cambios }; });
  }

  editarBiblioteca(id: string, b: Omit<Biblioteca, 'id'>): Promise<Biblioteca> {
    return this.#modificar((r) => { const { biblioteca, cambios } = r.editarBiblioteca(id, b); return { resultado: biblioteca, cambios }; });
  }

  borrarBiblioteca(id: string): Promise<void> {
    return this.#modificar((r) => ({ resultado: undefined, cambios: r.borrarBiblioteca(id) }));
  }

  // Sincronización

  sincronizar(p: PeticionSync): Promise<ResultadoSync> {
    return this.#enCola(async () => {
      await this.#recargar();
      const r = this.#replica;
      const ganadores: Cambio[] = [];
      const rechazados: Rechazo[] = [];
      const tocados = new Set(p.cambios.filter((c) => c.tipo === 'libro').map((c) => c.id));
      const antes = new Map([...tocados].map((id) => [id, r.libro(id)]));
      const limite = Date.now() + DESFASE_MAXIMO;

      for (const c of p.cambios) {
        const marca = leerHlc(c.t);
        const motivo = !marca ? 'La marca de tiempo no es válida.' : motivoRechazo(c.tipo, c.campo, c.v);
        if (motivo) {
          const actual = r.celda(c.tipo, c.id, c.campo);
          rechazados.push({ tipo: c.tipo, id: c.id, campo: c.campo, motivo, actual: actual ? { v: actual.v, t: actual.t } : null });
          continue;
        }
        // Un dispositivo con la fecha adelantada no puede ganar todos los conflictos futuros.
        let t = c.t;
        if (marca!.ms > limite) {
          // Reenviada: ya tiene ese valor, y volver a sellarla solo generaría escrituras.
          const actual = r.celda(c.tipo, c.id, c.campo);
          if (actual && igual(actual.v, c.v)) continue;
          t = r.reloj.marcar();
        } else r.reloj.recibir(t);
        const cambio = { tipo: c.tipo, id: c.id, campo: c.campo, v: c.v, t };
        if (r.aplicar(cambio)) ganadores.push(cambio);
      }
      ganadores.push(...r.restablecer());
      if (ganadores.length) await this.#guardar(ganadores);

      const nuevos: Libro[] = [];
      const conPortada: Libro[] = [];
      for (const [id, previo] of antes) {
        const l = r.libro(id);
        if (!l) continue;
        if (!previo) nuevos.push(l);
        else if (l.portada !== previo.portada) conPortada.push(l);
      }

      // Un cursor que el servidor no ha dado nunca: se manda todo.
      const cursor = p.cursor > this.#secuencia ? 0 : p.cursor;
      const salida: (Cambio & { n: number })[] = [];
      for (const reg of r.registros.values()) {
        for (const [campo, celda] of Object.entries(reg.campos) as [string, Celda][]) {
          if ((celda.n ?? 0) > cursor) salida.push({ tipo: reg.tipo, id: reg.id, campo, v: celda.v, t: celda.t, n: celda.n! });
        }
      }
      salida.sort((a, b) => a.n - b.n);
      const hayMas = salida.length > MAX_RESPUESTA;
      const enviados = salida.slice(0, MAX_RESPUESTA);
      return {
        respuesta: {
          servidor: r.reloj.nodo,
          cursor: hayMas ? enviados.at(-1)!.n : this.#secuencia,
          hayMas,
          cambios: enviados.map(({ n: _, ...c }) => c),
          rechazados,
        },
        nuevos: structuredClone(nuevos),
        conPortada: structuredClone(conPortada),
      };
    });
  }
}
