import type { Libro } from './tipos.ts';

/** Minúsculas y sin tildes, para comparar y buscar. */
export function plano(texto: string): string {
  return texto.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
}

const soloLetras = (texto: string) => plano(texto).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function controlIsbn13(doce: string): string {
  const suma = [...doce].reduce((s, d, i) => s + Number(d) * (i % 2 ? 3 : 1), 0);
  return String((10 - (suma % 10)) % 10);
}

/** Devuelve el ISBN-13 sin guiones, o null si no es un ISBN válido. */
export function normalizarIsbn(texto: string): string | null {
  const s = texto.replace(/[\s\-–.]/g, '').toUpperCase();
  if (/^97[89]\d{10}$/.test(s)) return controlIsbn13(s.slice(0, 12)) === s[12] ? s : null;
  if (/^\d{9}[\dX]$/.test(s)) {
    const suma = [...s].reduce((t, d, i) => t + (d === 'X' ? 10 : Number(d)) * (10 - i), 0);
    if (suma % 11) return null;
    const doce = '978' + s.slice(0, 9);
    return doce + controlIsbn13(doce);
  }
  return null;
}

/** Separa una lista escrita a mano: «Ana Pérez; Luis Gil». */
export function separar(texto: string): string[] {
  return texto.split(';').map((t) => t.trim()).filter(Boolean);
}

/** Palabras del nombre de un autor, sin importar el orden («García, Ana» = «Ana García»). */
const palabrasAutor = (autor: string) => soloLetras(autor).split(' ').filter((p) => p.length > 1);

type Comparable = Pick<Libro, 'titulo' | 'autores'> & { isbn?: string };

/** ¿Parecen el mismo libro? Mismo ISBN, o mismo título con algún autor en común. */
export function mismoLibro(a: Comparable, b: Comparable): boolean {
  if (a.isbn && a.isbn === b.isbn) return true;
  const titulo = soloLetras(a.titulo);
  if (!titulo || titulo !== soloLetras(b.titulo)) return false;
  if (!a.autores.length || !b.autores.length) return true;
  const deB = new Set(b.autores.flatMap(palabrasAutor));
  return a.autores.flatMap(palabrasAutor).some((p) => deB.has(p));
}
