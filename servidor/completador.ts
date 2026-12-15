import type { EstadoCompletar, Libro } from '../compartido/tipos.ts';
import type { Almacen } from './almacen.ts';
import type { Config } from './config.ts';
import { deducir } from './ediciones.ts';
import { ErrorUsuario } from './errores.ts';
import type { Portadas } from './portadas.ts';
import { clasificar } from './reconocer.ts';

const LIBROS_POR_CONSULTA = 80;

/** Rellena en segundo plano lo que les falta a los libros: ISBN, año, temas y portada. */
export class Completador {
  #config: Config;
  #almacen: Almacen;
  #portadas: Portadas;
  #cola: { id: string; soloPortada: boolean }[] = [];
  #activo = false;
  #completados = 0;

  constructor(config: Config, almacen: Almacen, portadas: Portadas) {
    this.#config = config;
    this.#almacen = almacen;
    this.#portadas = portadas;
  }

  estado(): EstadoCompletar {
    return { pendientes: this.#cola.length, completados: this.#completados };
  }

  encolar(libros: Libro[], soloPortada = false): EstadoCompletar {
    if (!this.#activo) this.#completados = 0;
    for (const l of libros) {
      if (!this.#cola.some((x) => x.id === l.id) && (this.#portadas.falta(l) || (!soloPortada && (!l.isbn || !l.anio)))) this.#cola.push({ id: l.id, soloPortada });
    }
    if (!this.#activo && this.#cola.length) void this.#procesar();
    return this.estado();
  }

  /** Temas de los libros que no tienen. Es una consulta de pago: solo cuando se pide expresamente. */
  async ponerTemas(libros: Libro[]): Promise<void> {
    const sin = libros.filter((l) => !l.temas.length);
    if (!this.#config.claveClaude || !sin.length) return;
    for (let i = 0; i < sin.length; i += LIBROS_POR_CONSULTA) {
      const grupo = sin.slice(i, i + LIBROS_POR_CONSULTA);
      const temas = await clasificar(grupo, this.#config.claveClaude);
      for (const [j, l] of grupo.entries()) if (temas[j]?.length) await this.#almacen.rellenar(l, { temas: temas[j] });
    }
  }

  async #uno(id: string, soloPortada: boolean): Promise<boolean> {
    let libro = await this.#almacen.libro(id);
    let cambiado = false;
    const rellenar = async (cambios: Partial<Libro>) => {
      if (!Object.keys(cambios).length || !(await this.#almacen.rellenar(libro, cambios))) return;
      cambiado = true;
      libro = await this.#almacen.libro(id);
    };
    if (!soloPortada) await rellenar(await deducir(libro, this.#config.claveGoogle));
    // Después del ISBN, para que la portada sea la de esa edición.
    if (this.#portadas.falta(libro)) {
      const portada = await this.#portadas.automatica(libro);
      if (portada) await rellenar({ portada });
    }
    return cambiado;
  }

  async #procesar() {
    this.#activo = true;
    while (this.#cola.length) {
      const { id, soloPortada } = this.#cola[0];
      try {
        if (await this.#uno(id, soloPortada)) this.#completados++;
      } catch (e) {
        if (!(e instanceof ErrorUsuario)) console.error('[completar]', e);
      }
      this.#cola.shift();
      await new Promise((ok) => setTimeout(ok, 300)); // Sin prisa, para no saturar los catálogos.
    }
    this.#activo = false;
  }
}
