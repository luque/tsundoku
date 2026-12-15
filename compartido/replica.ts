import { ErrorUsuario } from './errores.ts';
import type { Reloj } from './hlc.ts';
import { plano } from './libros.ts';
import { limpiar, limpiarBiblioteca, nuevoId } from './reglas.ts';
import { LIBRO_VACIO } from './tipos.ts';
import type { Biblioteca, Cambio, Catalogo, Celda, DatosLibro, Formato, Libro, Registro, TipoRegistro, Valor } from './tipos.ts';

export const COLORES = ['#2f6fed', '#e0a100', '#c8372d', '#2b8a57', '#8a4fc4', '#d9642b', '#12808c', '#b83a78'];

export const hoy = () => new Date().toLocaleDateString('sv-SE');
export const clave = (tipo: TipoRegistro, id: string) => `${tipo}:${id}`;
const igual = (a: Valor | undefined, b: Valor) => JSON.stringify(a) === JSON.stringify(b);
const cotejo = new Intl.Collator('es', { numeric: true, sensitivity: 'base' });

export type Escritura = [TipoRegistro, string, string, Valor];

/**
 * Copia completa del catálogo como celdas con marca HLC. La usan igual el servidor y cada
 * dispositivo: las operaciones validan, escriben celdas nuevas y devuelven los cambios que
 * hay que enviar a las demás réplicas.
 */
export class Replica {
  readonly registros = new Map<string, Registro>();
  reloj: Reloj;
  #version = 0;
  #cache: { version: number; catalogo: Catalogo } | null = null;

  constructor(reloj: Reloj, registros: Iterable<Registro> = []) {
    this.reloj = reloj;
    for (const r of registros) this.registros.set(clave(r.tipo, r.id), r);
  }

  /** Aumenta con cada cambio aplicado. */
  get version() { return this.#version; }

  celda(tipo: TipoRegistro, id: string, campo: string): Celda | undefined {
    return this.registros.get(clave(tipo, id))?.campos[campo];
  }

  /** Last-writer-wins. Con `forzar`, se pone aunque la marca sea anterior (lo manda el servidor). Devuelve si ha cambiado algo. */
  aplicar(c: Cambio, forzar = false): boolean {
    const k = clave(c.tipo, c.id);
    let r = this.registros.get(k);
    const actual = r?.campos[c.campo];
    if (actual && (forzar ? actual.t === c.t && igual(actual.v, c.v) : actual.t >= c.t)) return false;
    if (!r) this.registros.set(k, (r = { tipo: c.tipo, id: c.id, campos: {} }));
    r.campos[c.campo] = { v: c.v, t: c.t };
    this.#version++;
    return true;
  }

  /** Quita una celda (un cambio local que el servidor ha rechazado y que él no tiene). */
  quitar(tipo: TipoRegistro, id: string, campo: string) {
    const r = this.registros.get(clave(tipo, id));
    if (!r?.campos[campo]) return;
    delete r.campos[campo];
    if (!Object.keys(r.campos).length) this.registros.delete(clave(tipo, id));
    this.#version++;
  }

  // Lectura

  #vivo(r: Registro | undefined, obligatorio: string): r is Registro {
    return !!r && r.campos.borrado?.v !== true && !!r.campos[obligatorio]?.v;
  }

  libro(id: string): Libro | null {
    const r = this.registros.get(clave('libro', id));
    if (!this.#vivo(r, 'titulo')) return null;
    const l = { ...LIBRO_VACIO, id, fechaAlta: '' } as Libro & Record<string, Valor>;
    for (const c of [...Object.keys(LIBRO_VACIO), 'fechaAlta']) if (r.campos[c]) (l as Record<string, Valor>)[c] = r.campos[c].v;
    return l;
  }

  biblioteca(id: string): Biblioteca | null {
    const r = this.registros.get(clave('biblioteca', id));
    if (!this.#vivo(r, 'nombre')) return null;
    const v = (c: string) => String(r.campos[c]?.v ?? '');
    return { id, nombre: v('nombre'), descripcion: v('descripcion'), color: v('color') || COLORES[0] };
  }

  /** Libros en orden de alta y bibliotecas por nombre. */
  catalogo(): Catalogo {
    if (this.#cache?.version === this.#version) return this.#cache.catalogo;
    const libros: [string, Libro][] = [];
    const bibliotecas: Biblioteca[] = [];
    for (const r of this.registros.values()) {
      if (r.tipo === 'libro') {
        const l = this.libro(r.id);
        if (l) libros.push([r.campos.fechaAlta?.t ?? r.campos.titulo.t, l]);
      } else {
        const b = this.biblioteca(r.id);
        if (b) bibliotecas.push(b);
      }
    }
    libros.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    bibliotecas.sort((a, b) => cotejo.compare(a.nombre, b.nombre));
    const catalogo = { libros: libros.map(([, l]) => l), bibliotecas };
    this.#cache = { version: this.#version, catalogo };
    return catalogo;
  }

  // Escritura local

  /** Escribe solo lo que cambia, con marcas nuevas. Los valores tienen que venir ya normalizados. */
  escribir(lista: Escritura[]): Cambio[] {
    const cambios: Cambio[] = [];
    for (const [tipo, id, campo, v] of lista) {
      if (igual(this.celda(tipo, id, campo)?.v, v)) continue;
      const c = { tipo, id, campo, v, t: this.reloj.marcar() };
      this.aplicar(c);
      cambios.push(c);
    }
    return cambios;
  }

  #libroExistente(id: string): Libro {
    const l = this.libro(id);
    if (!l) throw new ErrorUsuario('Ese libro ya no está en el catálogo.', 404);
    return l;
  }

  #exigirBiblioteca(id: string) {
    if (id && !this.biblioteca(id)) throw new ErrorUsuario('Esa biblioteca ya no existe.');
  }

  #camposLibro(id: string, d: DatosLibro): Escritura[] {
    return (Object.keys(LIBRO_VACIO) as (keyof DatosLibro)[]).map((c) => ['libro', id, c, d[c]]);
  }

  alta(datos: (DatosLibro & { id?: string; fechaAlta?: string })[]): { libros: Libro[]; cambios: Cambio[] } {
    // Primero se valida todo: un alta con un error no deja libros a medias.
    const limpios = datos.map((d) => {
      const l = limpiar(d);
      this.#exigirBiblioteca(l.biblioteca);
      return { l, id: d.id || nuevoId(), fechaAlta: d.fechaAlta || hoy() };
    });
    const cambios = limpios.flatMap(({ l, id, fechaAlta }) => this.escribir([
      ...this.#camposLibro(id, l), ['libro', id, 'fechaAlta', fechaAlta], ['libro', id, 'borrado', false],
    ]));
    return { libros: limpios.map(({ id }) => this.libro(id)!), cambios };
  }

  editar(id: string, datos: DatosLibro): { libro: Libro; cambios: Cambio[] } {
    this.#libroExistente(id);
    const l = limpiar(datos);
    if (l.biblioteca !== this.libro(id)!.biblioteca) this.#exigirBiblioteca(l.biblioteca);
    const cambios = this.escribir(this.#camposLibro(id, l));
    return { libro: this.libro(id)!, cambios };
  }

  borrar(id: string): Cambio[] {
    this.#libroExistente(id);
    return this.escribir([['libro', id, 'borrado', true]]);
  }

  /** Cambia de sitio varios libros. Un libro solo digital pasa a tener también copia física. */
  mover(ids: string[], biblioteca: string, ubicacion: string): Cambio[] {
    this.#exigirBiblioteca(biblioteca);
    const libros = ids.map((id) => this.#libroExistente(id));
    const sitio = ubicacion.normalize('NFC').replace(/\s*\r?\n\s*/g, ' ').trim();
    return this.escribir(libros.flatMap((l): Escritura[] => [
      ['libro', l.id, 'biblioteca', biblioteca], ['libro', l.id, 'ubicacion', sitio],
      ...(biblioteca && l.formato === 'Digital' ? [['libro', l.id, 'formato', 'Físico y digital' satisfies Formato] as Escritura] : []),
    ]));
  }

  /** Pone unos datos solo si nadie los ha tocado desde que se leyó `visto`. */
  rellenar(visto: Libro, cambios: Partial<DatosLibro>): Cambio[] | null {
    const actual = this.libro(visto.id);
    const claves = Object.keys(cambios) as (keyof DatosLibro)[];
    if (!actual || !claves.every((c) => igual(actual[c], visto[c]))) return null;
    const l = limpiar({ ...actual, ...cambios });
    return this.escribir(claves.map((c) => ['libro', visto.id, c, l[c]]));
  }

  #colorLibre(): string {
    const { bibliotecas } = this.catalogo();
    const usados = bibliotecas.map((b) => b.color);
    return COLORES.find((c) => !usados.includes(c)) ?? COLORES[bibliotecas.length % COLORES.length];
  }

  #nombreLibre(nombre: string, salvo?: string) {
    if (this.catalogo().bibliotecas.some((b) => b.id !== salvo && plano(b.nombre) === plano(nombre))) {
      throw new ErrorUsuario(`Ya existe una biblioteca llamada «${nombre}».`, 409);
    }
  }

  altaBiblioteca(b: { nombre: string; descripcion: string; color?: string; id?: string }): { biblioteca: Biblioteca; cambios: Cambio[] } {
    const limpia = limpiarBiblioteca({ ...b, color: b.color || this.#colorLibre() });
    this.#nombreLibre(limpia.nombre);
    const id = b.id || nuevoId();
    const cambios = this.escribir([
      ['biblioteca', id, 'nombre', limpia.nombre], ['biblioteca', id, 'descripcion', limpia.descripcion],
      ['biblioteca', id, 'color', limpia.color], ['biblioteca', id, 'borrado', false],
    ]);
    return { biblioteca: this.biblioteca(id)!, cambios };
  }

  editarBiblioteca(id: string, b: Omit<Biblioteca, 'id'>): { biblioteca: Biblioteca; cambios: Cambio[] } {
    if (!this.biblioteca(id)) throw new ErrorUsuario('Esa biblioteca ya no existe.', 404);
    const limpia = limpiarBiblioteca(b);
    this.#nombreLibre(limpia.nombre, id);
    const cambios = this.escribir([
      ['biblioteca', id, 'nombre', limpia.nombre], ['biblioteca', id, 'descripcion', limpia.descripcion], ['biblioteca', id, 'color', limpia.color],
    ]);
    return { biblioteca: this.biblioteca(id)!, cambios };
  }

  borrarBiblioteca(id: string): Cambio[] {
    const b = this.biblioteca(id);
    if (!b) throw new ErrorUsuario('Esa biblioteca ya no existe.', 404);
    const n = this.catalogo().libros.filter((l) => l.biblioteca === id).length;
    if (n) throw new ErrorUsuario(`«${b.nombre}» todavía tiene ${n} ${n === 1 ? 'libro' : 'libros'}. Muévelos antes de borrarla.`, 409);
    return this.escribir([['biblioteca', id, 'borrado', true]]);
  }

  // Invariantes

  /**
   * Corrige lo que la concurrencia puede dejar mal (docs/diseno-sync.md §8.2). Solo lo hace el
   * servidor, para que cada corrección se genere una única vez.
   */
  restablecer(): Cambio[] {
    const cambios: Cambio[] = [];
    for (let vuelta = 0; vuelta < 5; vuelta++) {
      const antes = cambios.length;
      const { libros, bibliotecas } = this.catalogo();

      // Dos bibliotecas vivas con el mismo nombre: se queda la de ID menor.
      const porNombre = new Map<string, Biblioteca[]>();
      for (const b of bibliotecas) porNombre.set(plano(b.nombre), [...porNombre.get(plano(b.nombre)) ?? [], b]);
      const destino = new Map<string, string>();
      for (const grupo of porNombre.values()) {
        if (grupo.length < 2) continue;
        const [queda, ...sobran] = grupo.sort((a, b) => (a.id < b.id ? -1 : 1));
        for (const s of sobran) {
          destino.set(s.id, queda.id);
          cambios.push(...this.escribir([['biblioteca', s.id, 'borrado', true]]));
        }
      }

      for (const l of libros) {
        const escrituras: Escritura[] = [];
        let biblioteca = destino.get(l.biblioteca) ?? l.biblioteca;
        if (biblioteca !== l.biblioteca) escrituras.push(['libro', l.id, 'biblioteca', biblioteca]);
        if (biblioteca && !this.biblioteca(biblioteca)) {
          const r = this.registros.get(clave('biblioteca', biblioteca));
          // Borrada pero con libros: se recupera. Si nunca existió, el libro queda sin colocar.
          if (r?.campos.nombre?.v) escrituras.push(['biblioteca', biblioteca, 'borrado', false]);
          else { biblioteca = ''; escrituras.push(['libro', l.id, 'biblioteca', '']); }
        }
        if (biblioteca && l.formato === 'Digital') escrituras.push(['libro', l.id, 'formato', 'Físico y digital']);
        cambios.push(...this.escribir(escrituras));
      }
      if (cambios.length === antes) break;
    }
    return cambios;
  }
}
