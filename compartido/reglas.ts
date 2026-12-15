import { ErrorUsuario } from './errores.ts';
import { normalizarIsbn, separar } from './libros.ts';
import { FORMATOS, LIBRO_VACIO } from './tipos.ts';
import type { Biblioteca, DatosLibro, TipoRegistro, Valor } from './tipos.ts';

/** Campos que se sincronizan además de las columnas «extra:…» que el usuario añada al CSV. */
export const CAMPOS: Record<TipoRegistro, readonly string[]> = {
  libro: [...Object.keys(LIBRO_VACIO), 'fechaAlta', 'borrado'],
  biblioteca: ['nombre', 'descripcion', 'color', 'borrado'],
};
export const PREFIJO_EXTRA = 'extra:';

const LISTAS = new Set(['autores', 'temas']);
const MAX_CORTO = 1000;
const MAX_NOTAS = 20_000;

const linea = (v: string) => v.normalize('NFC').replace(/\s*\r?\n\s*/g, ' ').trim();
const lista = (v: string[]) => v.flatMap((x) => separar(x.normalize('NFC').replace(/\s*\r?\n\s*/g, ' ')));

/** Forma canónica de un valor. Lanza un ErrorUsuario si no se puede guardar. */
export function normalizar(tipo: TipoRegistro, campo: string, v: Valor): Valor {
  const esCampo = CAMPOS[tipo].includes(campo) || (campo.startsWith(PREFIJO_EXTRA) && campo.length > PREFIJO_EXTRA.length && campo.length <= 200);
  if (!esCampo) throw new ErrorUsuario(`Campo desconocido: ${campo}`);
  if (campo === 'borrado') {
    if (typeof v !== 'boolean') throw new ErrorUsuario('«borrado» tiene que ser verdadero o falso.');
    return v;
  }
  if (tipo === 'libro' && LISTAS.has(campo)) {
    if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || x.length > MAX_CORTO)) throw new ErrorUsuario(`«${campo}» tiene que ser una lista de textos.`);
    return lista(v);
  }
  if (typeof v !== 'string') throw new ErrorUsuario(`«${campo}» tiene que ser un texto.`);
  if (v.length > (campo === 'notas' ? MAX_NOTAS : MAX_CORTO)) throw new ErrorUsuario(`«${campo}» es demasiado largo.`);
  if (campo === 'notas') return v.normalize('NFC').replace(/\s*\r?\n\s*/g, '\n').trim();
  const t = linea(v);
  if (tipo === 'libro') {
    if (campo === 'titulo' && !t) throw new ErrorUsuario('El título es obligatorio.');
    if (campo === 'isbn') return normalizarIsbn(t) ?? t;
    if (campo === 'formato' && !(FORMATOS as readonly string[]).includes(t)) throw new ErrorUsuario(`Formato desconocido: ${t}`);
    if (campo === 'portada' && t && !/^(https?:\/\/|portadas\/[\w.]+$)/i.test(t)) throw new ErrorUsuario('La portada tiene que ser una dirección http(s).');
  } else {
    if (campo === 'nombre' && !t) throw new ErrorUsuario('La biblioteca necesita un nombre.');
    if (campo === 'color' && !/^#[0-9a-f]{6}$/i.test(t)) throw new ErrorUsuario('El color tiene que ser #rrggbb.');
  }
  return t;
}

const igual = (a: Valor, b: Valor) => JSON.stringify(a) === JSON.stringify(b);

/** Motivo por el que no se acepta un valor llegado de otra réplica, o null si vale tal cual. */
export function motivoRechazo(tipo: TipoRegistro, campo: string, v: Valor): string | null {
  try {
    return igual(normalizar(tipo, campo, v), v) ? null : `«${campo}» no viene normalizado.`;
  } catch (e) {
    return (e as Error).message;
  }
}

/** Deja los datos de un libro en su forma canónica y aplica las reglas entre campos. */
export function limpiar(d: DatosLibro): DatosLibro {
  const r = { ...LIBRO_VACIO, ...d } as DatosLibro & Record<string, Valor>;
  for (const c of Object.keys(LIBRO_VACIO)) (r as Record<string, Valor>)[c] = normalizar('libro', c, r[c]);
  if (r.formato === 'Digital') { r.biblioteca = ''; r.ubicacion = ''; }
  return r;
}

export function limpiarBiblioteca(b: Omit<Biblioteca, 'id'>): Omit<Biblioteca, 'id'> {
  return {
    nombre: normalizar('biblioteca', 'nombre', b.nombre) as string,
    descripcion: normalizar('biblioteca', 'descripcion', b.descripcion) as string,
    color: normalizar('biblioteca', 'color', b.color) as string,
  };
}

/** UUID v4 también donde no hay crypto.randomUUID (Chrome antiguo, o HTTP fuera de localhost). */
export function nuevoId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
