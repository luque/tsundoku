/**
 * Reloj lógico híbrido (HLC). Cada marca se parece a la hora real, pero nunca queda por detrás
 * de nada que su réplica haya visto: un cambio hecho después de recibir otro siempre le gana.
 *
 * Formato ordenable como texto: «2026-12-15T10:02:03.120Z-0003-movil7f3a».
 */
export type Hlc = string;

const ANCHO_CONTADOR = 4;
const MAX_CONTADOR = 36 ** ANCHO_CONTADOR - 1;
const FORMATO = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z)-([0-9a-z]{4})-([0-9a-z]{1,24})$/;

export interface PartesHlc { ms: number; contador: number; nodo: string }

export function formatear({ ms, contador, nodo }: PartesHlc): Hlc {
  return `${new Date(ms).toISOString()}-${contador.toString(36).padStart(ANCHO_CONTADOR, '0')}-${nodo}`;
}

export function leer(t: Hlc): PartesHlc | null {
  const m = FORMATO.exec(t);
  if (!m) return null;
  const ms = Date.parse(m[1]);
  return Number.isFinite(ms) ? { ms, contador: parseInt(m[2], 36), nodo: m[3] } : null;
}

export const esNodo = (n: string) => /^[0-9a-z]{1,24}$/.test(n);

/** Identificador aleatorio de réplica: letras y cifras, sin depender de crypto.randomUUID. */
export function nodoAleatorio(largo = 8): string {
  const bytes = crypto.getRandomValues(new Uint8Array(largo));
  return [...bytes].map((b) => '0123456789abcdefghijklmnopqrstuvwxyz'[b % 36]).join('');
}

export class Reloj {
  readonly nodo: string;
  #ms: number;
  #contador: number;
  #ahora: () => number;

  constructor(nodo: string, ultima?: Hlc, ahora: () => number = Date.now) {
    if (!esNodo(nodo)) throw new Error(`Nodo no válido: ${nodo}`);
    this.nodo = nodo;
    this.#ahora = ahora;
    const p = ultima ? leer(ultima) : null;
    this.#ms = p?.ms ?? 0;
    this.#contador = p?.contador ?? 0;
  }

  /** Marca para un cambio hecho en esta réplica. */
  marcar(): Hlc {
    const ahora = this.#ahora();
    if (ahora > this.#ms) { this.#ms = ahora; this.#contador = 0; } else this.#avanzar(this.#contador + 1);
    return this.ultima;
  }

  /** Se adelanta hasta una marca recibida de otra réplica. */
  recibir(t: Hlc): void {
    const r = leer(t);
    if (!r) return;
    const ahora = this.#ahora();
    const ms = Math.max(this.#ms, r.ms, ahora);
    const contador = ms === this.#ms && ms === r.ms ? Math.max(this.#contador, r.contador) + 1
      : ms === this.#ms ? this.#contador + 1
        : ms === r.ms ? r.contador + 1 : 0;
    this.#ms = ms;
    this.#avanzar(contador);
  }

  /** Última marca dada o vista, para guardarla y seguir desde ahí tras reiniciar. */
  get ultima(): Hlc {
    return formatear({ ms: this.#ms, contador: this.#contador, nodo: this.nodo });
  }

  #avanzar(contador: number) {
    // Más de 1,6 millones de cambios en el mismo milisegundo: se pasa al siguiente.
    if (contador > MAX_CONTADOR) { this.#ms++; this.#contador = 0; } else this.#contador = contador;
  }
}
