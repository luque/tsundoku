import { nodoAleatorio, Reloj } from '../../compartido/hlc.ts';
import { clave, Replica } from '../../compartido/replica.ts';
import type { Cambio, Catalogo, EstadoCompletar, PeticionSync, Registro, RespuestaSync } from '../../compartido/tipos.ts';

/**
 * Réplica local del catálogo (docs/diseno-sync.md §9). La interfaz lee y escribe aquí, con o sin
 * conexión; el sincronizador manda los cambios pendientes al servidor y trae los de los demás.
 */

const BASE = 'tsundoku';
const MAX_ENVIO = 2000;
const ESPERA_TRAS_CAMBIO = 500;
const PERIODO = 30_000;
const PERIODO_COMPLETANDO = 2500;

export interface EstadoSync {
  /** Ya se ha leído la réplica local. */
  listo: boolean;
  /** La última petición al servidor ha llegado. */
  conectado: boolean;
  /** Nunca se ha sincronizado y no hay copia local. */
  vacio: boolean;
  pendientes: number;
  intenciones: number;
  /** Error del servidor que no es de conexión (contraseña, fallo interno…). */
  error: string;
  completar: EstadoCompletar | null;
}

export interface Instantanea { catalogo: Catalogo; estado: EstadoSync }

export interface Intencion {
  id?: number;
  tipo: 'estanteria' | 'libro' | 'isbn';
  foto?: Blob;
  isbn?: string;
  fecha: string;
}

// IndexedDB, con promesas

function pedido<T>(p: IDBRequest<T>): Promise<T> {
  return new Promise((ok, mal) => { p.onsuccess = () => ok(p.result); p.onerror = () => mal(p.error); });
}

function abrir(): Promise<IDBDatabase> {
  const p = indexedDB.open(BASE, 1);
  p.onupgradeneeded = () => {
    const db = p.result;
    db.createObjectStore('registros');
    db.createObjectStore('pendientes', { autoIncrement: true });
    db.createObjectStore('meta');
    db.createObjectStore('intenciones', { keyPath: 'id', autoIncrement: true });
  };
  return pedido(p);
}

type Almacenes = 'registros' | 'pendientes' | 'meta' | 'intenciones';

class Datos {
  #db: Promise<IDBDatabase> | null = null;
  #replica = new Replica(new Reloj('x'));
  #dispositivo = '';
  #cursor = 0;
  #servidor = '';
  #instantanea: Instantanea;
  #oyentes = new Set<() => void>();
  #canal: BroadcastChannel | null = null;
  #temporizador = 0;
  #enMarcha: Promise<void> | null = null;
  #otraVez = false;
  /** Avisos para quien usa la aplicación (cambios que el servidor no ha aceptado). */
  alAvisar: (mensaje: string) => void = () => {};

  constructor() {
    this.#instantanea = {
      catalogo: { libros: [], bibliotecas: [] },
      estado: { listo: false, conectado: true, vacio: false, pendientes: 0, intenciones: 0, error: '', completar: null },
    };
  }

  // Suscripción para useSyncExternalStore
  suscribir = (fn: () => void) => { this.#oyentes.add(fn); return () => { this.#oyentes.delete(fn); }; };
  instantanea = () => this.#instantanea;

  #avisar(estado: Partial<EstadoSync> = {}) {
    this.#instantanea = { catalogo: this.#replica.catalogo(), estado: { ...this.#instantanea.estado, ...estado } };
    for (const fn of this.#oyentes) fn();
  }

  async #transaccion<T>(almacenes: Almacenes[], modo: IDBTransactionMode, hacer: (t: IDBTransaction) => T): Promise<T> {
    this.#db ??= abrir();
    const t = (await this.#db).transaction(almacenes, modo);
    const r = hacer(t);
    await new Promise<void>((ok, mal) => { t.oncomplete = () => ok(); t.onerror = () => mal(t.error); t.onabort = () => mal(t.error); });
    return r;
  }

  async #leerTodo(): Promise<void> {
    const [registros, pendientes, intenciones, meta] = await this.#transaccion(['registros', 'pendientes', 'intenciones', 'meta'], 'readonly', (t) => [
      pedido(t.objectStore('registros').getAll() as IDBRequest<Registro[]>),
      pedido(t.objectStore('pendientes').count()),
      pedido(t.objectStore('intenciones').count()),
      Promise.all(['dispositivo', 'hlc', 'cursor', 'servidor'].map((k) => pedido(t.objectStore('meta').get(k)))),
    ] as const);
    const [dispositivo, hlc, cursor, servidor] = await meta;
    this.#dispositivo = (dispositivo as string) || nodoAleatorio(6);
    // Cada pestaña es un nodo distinto: dos pestañas nunca generan la misma marca.
    const reloj = new Reloj(`${this.#dispositivo}${nodoAleatorio(3)}`, (hlc as string) || undefined);
    this.#replica = new Replica(reloj, await registros);
    this.#cursor = (cursor as number) || 0;
    this.#servidor = (servidor as string) || '';
    this.#avisar({ listo: true, pendientes: await pendientes, intenciones: await intenciones, vacio: !this.#cursor && !this.#replica.registros.size });
    if (!dispositivo) await this.#transaccion(['meta'], 'readwrite', (t) => { t.objectStore('meta').put(this.#dispositivo, 'dispositivo'); });
  }

  async iniciar(): Promise<void> {
    await this.#leerTodo();
    navigator.storage?.persist?.().catch(() => {});
    if (typeof BroadcastChannel === 'function') {
      this.#canal = new BroadcastChannel(BASE);
      this.#canal.onmessage = () => { this.#leerTodo().catch(console.error); };
    }
    addEventListener('online', () => this.sincronizar());
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') this.sincronizar(); });
    setInterval(() => { if (document.visibilityState === 'visible') this.sincronizar(); }, PERIODO);
    this.sincronizar();
  }

  /** Guarda los registros tocados y, si son cambios locales, los apunta como pendientes. */
  async #guardar(cambios: Cambio[], pendientes: boolean, extra?: (t: IDBTransaction) => void) {
    const claves = new Set(cambios.map((c) => clave(c.tipo, c.id)));
    await this.#transaccion(['registros', 'pendientes', 'meta'], 'readwrite', (t) => {
      const registros = t.objectStore('registros');
      for (const k of claves) {
        const r = this.#replica.registros.get(k);
        if (r) registros.put(r, k); else registros.delete(k);
      }
      if (pendientes) for (const c of cambios) t.objectStore('pendientes').add(c);
      t.objectStore('meta').put(this.#replica.reloj.ultima, 'hlc');
      extra?.(t);
    });
  }

  #avisarPestanas() { this.#canal?.postMessage('cambios'); }

  /** Ejecuta una operación sobre la réplica local. Si no es válida, lanza el error sin tocar nada. */
  async hacer<T>(operacion: (r: Replica) => { resultado: T; cambios: Cambio[] }): Promise<T> {
    const { resultado, cambios } = operacion(this.#replica);
    if (cambios.length) {
      await this.#guardar(cambios, true);
      this.#avisar({ pendientes: this.#instantanea.estado.pendientes + cambios.length });
      this.#avisarPestanas();
      this.programar(ESPERA_TRAS_CAMBIO);
    }
    return resultado;
  }

  programar(ms: number) {
    clearTimeout(this.#temporizador);
    this.#temporizador = window.setTimeout(() => this.sincronizar(), ms);
  }

  /** Lanza una sincronización; si ya hay una en marcha, se repite al acabar. */
  sincronizar(): Promise<void> {
    if (this.#enMarcha) { this.#otraVez = true; return this.#enMarcha; }
    const tarea = async () => {
      do {
        this.#otraVez = false;
        // Con varias pestañas abiertas, solo una habla con el servidor a la vez.
        if (navigator.locks) await navigator.locks.request('tsundoku-sync', () => this.#sincronizar());
        else await this.#sincronizar();
      } while (this.#otraVez);
    };
    this.#enMarcha = tarea().finally(() => { this.#enMarcha = null; });
    return this.#enMarcha;
  }

  async #sincronizar(): Promise<void> {
    for (let vuelta = 0; vuelta < 50; vuelta++) {
      const [claves, cambios] = await this.#transaccion(['pendientes'], 'readonly', (t) => Promise.all([
        pedido(t.objectStore('pendientes').getAllKeys(IDBKeyRange.lowerBound(0), MAX_ENVIO)),
        pedido(t.objectStore('pendientes').getAll(IDBKeyRange.lowerBound(0), MAX_ENVIO) as IDBRequest<Cambio[]>),
      ]));
      const peticion: PeticionSync = { nodo: this.#replica.reloj.nodo, cursor: this.#cursor, cambios };
      let r: Response;
      try {
        r = await fetch('/api/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(peticion) });
      } catch {
        this.#avisar({ conectado: false });
        return;
      }
      if (!r.ok) {
        const error = await r.json().then((d) => d.error, () => null);
        // Sin servidor de Tsundoku detrás (proxy caído, página sin conexión): se trata como desconexión.
        if (r.status >= 500 && !error) { this.#avisar({ conectado: false }); return; }
        this.#avisar({
          conectado: true,
          error: error ?? (r.status === 401 ? 'Hace falta la contraseña de Tsundoku: recarga la página para escribirla.' : `El servidor ha respondido con un error (${r.status}).`),
        });
        return;
      }
      const respuesta = (await r.json()) as RespuestaSync;
      const restantes = await this.#aplicar(respuesta, claves as number[]);
      this.#avisar({ conectado: true, error: '', vacio: false, pendientes: restantes, completar: respuesta.completar.pendientes ? respuesta.completar : null });
      if (!respuesta.hayMas && !restantes && this.#cursor === respuesta.cursor) break;
    }
    if (this.#instantanea.estado.completar) this.programar(PERIODO_COMPLETANDO);
  }

  /** Aplica una respuesta del servidor. Devuelve cuántos pendientes quedan por enviar. */
  async #aplicar(respuesta: RespuestaSync, enviados: number[]): Promise<number> {
    const r = this.#replica;
    let tocados: Cambio[] = [];
    let reiniciar = false;
    if (this.#servidor && respuesta.servidor !== this.#servidor) {
      // Otro servidor, o el mismo con el estado restaurado: se rehace la réplica desde cero.
      reiniciar = true;
      this.#replica = new Replica(r.reloj);
      this.#cursor = 0;
    }
    const restantes = await this.#transaccion(['pendientes'], 'readonly', (t) => pedido(t.objectStore('pendientes').getAll() as IDBRequest<Cambio[]>));
    const enVuelo = new Set((await restantes).filter((_, i) => i >= enviados.length).map((c) => `${clave(c.tipo, c.id)}|${c.campo}`));
    if (!reiniciar) {
      for (const c of respuesta.cambios) {
        this.#replica.reloj.recibir(c.t);
        // El servidor manda, salvo en lo que se ha cambiado aquí mientras tanto (que irá en el siguiente envío).
        if (this.#replica.aplicar(c, !enVuelo.has(`${clave(c.tipo, c.id)}|${c.campo}`))) tocados.push(c);
      }
      for (const x of respuesta.rechazados) {
        if (x.actual) this.#replica.aplicar({ tipo: x.tipo, id: x.id, campo: x.campo, ...x.actual }, true);
        else this.#replica.quitar(x.tipo, x.id, x.campo);
        tocados.push({ tipo: x.tipo, id: x.id, campo: x.campo, v: '', t: '' });
      }
      if (respuesta.rechazados.length) this.alAvisar(`El servidor no ha aceptado un cambio: ${respuesta.rechazados[0].motivo}`);
      this.#cursor = respuesta.cursor;
    } else tocados = [];
    this.#servidor = respuesta.servidor;
    const cursor = this.#cursor;
    const servidor = this.#servidor;
    await this.#transaccion(['registros', 'pendientes', 'meta'], 'readwrite', (t) => {
      if (reiniciar) t.objectStore('registros').clear();
      for (const k of new Set(tocados.map((c) => clave(c.tipo, c.id)))) {
        const reg = this.#replica.registros.get(k);
        if (reg) t.objectStore('registros').put(reg, k); else t.objectStore('registros').delete(k);
      }
      for (const k of enviados) t.objectStore('pendientes').delete(k);
      const meta = t.objectStore('meta');
      meta.put(cursor, 'cursor');
      meta.put(servidor, 'servidor');
      meta.put(this.#replica.reloj.ultima, 'hlc');
    });
    if (tocados.length || reiniciar) this.#avisarPestanas();
    return (await restantes).length - enviados.length;
  }

  // Intenciones: fotos e ISBN capturados sin conexión.

  async guardarIntencion(i: Intencion) {
    await this.#transaccion(['intenciones'], 'readwrite', (t) => { t.objectStore('intenciones').add(i); });
    this.#avisar({ intenciones: this.#instantanea.estado.intenciones + 1 });
  }

  async intenciones(): Promise<Intencion[]> {
    return await this.#transaccion(['intenciones'], 'readonly', (t) => pedido(t.objectStore('intenciones').getAll() as IDBRequest<Intencion[]>));
  }

  async borrarIntencion(id: number) {
    await this.#transaccion(['intenciones'], 'readwrite', (t) => { t.objectStore('intenciones').delete(id); });
    this.#avisar({ intenciones: Math.max(0, this.#instantanea.estado.intenciones - 1) });
  }
}

export const datos = new Datos();
