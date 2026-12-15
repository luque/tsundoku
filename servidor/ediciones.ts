import { normalizarIsbn, plano } from '../compartido/libros.ts';
import type { Candidato, Libro } from '../compartido/tipos.ts';
import { deGoogle, google, IDIOMAS, pedir, portadaOL } from './metadatos.ts';

export interface Edicion extends Candidato {
  /** Encuadernación y número de edición tal como vienen en el catálogo. */
  detalle: string;
}

type Buscado = Pick<Libro, 'titulo' | 'subtitulo' | 'autores' | 'editorial' | 'anio' | 'idioma' | 'formato'>;
type ConAutor = Pick<Libro, 'titulo' | 'autores'>;

/** Sin subtítulo ni «(2ª edición)», pero distinguiendo C++ de C#. */
export const tituloBase = (t: string) => plano(t.split(/[:(]/)[0]).replace(/[^\p{L}\p{N}+#]+/gu, ' ').trim();
export const palabrasAutores = (autores: string[]) => autores.flatMap((a) => plano(a).split(/[^\p{L}\p{N}]+/u)).filter((p) => p.length > 2);
const compartenAutor = (a: string[], b: string[]) => { const s = new Set(palabrasAutores(b)); return palabrasAutores(a).some((p) => s.has(p)); };
export const tituloContenido = (a: string, b: string) => {
  const [x, y] = [tituloBase(a), tituloBase(b)];
  return x !== '' && y !== '' && (` ${x} `.includes(` ${y} `) || ` ${y} `.includes(` ${x} `));
};

/** Mismo título y algún autor en común: suficiente para decidir sin preguntar. */
export const coincide = (l: ConAutor, o: ConAutor) =>
  tituloBase(l.titulo) !== '' && tituloBase(l.titulo) === tituloBase(o.titulo) && compartenAutor(l.autores, o.autores);

const GENERICAS = new Set(('press editorial editores ediciones edicions editions publishers publisher publishing publications books book media inc '
  + 'the and de del la el co ltd llc incorporated company group grupo verlag university universidad libros sa sl of').split(' '));
const marcas = (editorial: string) => plano(editorial).split('/').map((e) => e.split(/[^\p{L}\p{N}]+/u).filter((p) => p.length > 1 && !GENERICAS.has(p)));

/** «O'Reilly» = «O'Reilly Media, Incorporated»; «GNU Press / FSF» vale por cualquiera de las dos. */
export function mismaEditorial(a: string, b: string): boolean {
  return marcas(a).some((x) => marcas(b).some((y) => {
    const [corta, larga] = x.length <= y.length ? [x, y] : [y, x];
    return corta.length > 0 && corta.every((p) => larga.includes(p));
  }));
}

const ORDINALES: Record<string, number> = {
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, primera: 1, segunda: 2, tercera: 3, cuarta: 4, quinta: 5, sexta: 6,
};
/** «Second Edition», «2nd ed.», «3.ª edición» → número. */
export function numeroEdicion(texto: string): number | null {
  const m = /(?:(\d{1,2})\s*(?:st|nd|rd|th|\.?\s*[ªa])?|\b([a-z]+))\s+ed(?:\.|ition|icion|\b)/.exec(plano(texto).replace(/ª/g, 'a'));
  return m ? (m[1] ? Number(m[1]) : ORDINALES[m[2]] ?? null) : null;
}

const texto = (v: unknown) => (typeof v === 'string' ? v.normalize('NFC').trim() : '');

async function obras(l: ConAutor): Promise<{ key: string; author_name?: string[] }[]> {
  const campos = { fields: 'key,title,author_name', limit: '6' };
  const buscar = async (p: Record<string, string>) => (await pedir(`https://openlibrary.org/search.json?${new URLSearchParams({ ...p, ...campos })}`))?.docs ?? [];
  const autor = l.autores[0] ?? '';
  const suyas = (docs: any[]) => docs.filter((d) => !autor || compartenAutor(l.autores, d.author_name ?? [])).slice(0, 3);
  const directas = suyas(await buscar({ title: l.titulo, ...(autor && { author: autor }) }));
  // Una traducción suele estar archivada bajo la obra original, con otro título.
  return directas.length || !autor ? directas : suyas(await buscar({ q: `${l.titulo} ${autor}` }));
}

/** Ediciones de un libro en todos los catálogos, las más probables primero. */
export async function buscarEdiciones(l: Buscado, claveGoogle: string): Promise<Edicion[]> {
  const [deG, deOL] = await Promise.all([
    google(`intitle:"${l.titulo}"${l.autores[0] ? ` inauthor:"${l.autores[0]}"` : ''}`, claveGoogle, 20),
    obras(l).then(async (os) => {
      const listas = await Promise.all(os.map((o) => pedir(`https://openlibrary.org${o.key}/editions.json?limit=300`)));
      return listas.flatMap((r, i) => (r?.entries ?? []).map((e: any): Edicion => ({
        titulo: texto(e.title), subtitulo: texto(e.subtitle), autores: os[i].author_name ?? [],
        editorial: texto(e.publishers?.[0]), anio: /\d{4}/.exec(texto(e.publish_date))?.[0] ?? '',
        isbn: [...(e.isbn_13 ?? []), ...(e.isbn_10 ?? [])].map(normalizarIsbn).find(Boolean) ?? '',
        idioma: IDIOMAS[e.languages?.[0]?.key?.split('/').pop()] ?? '', portada: portadaOL(e.covers?.[0]),
        detalle: [texto(e.edition_name), texto(e.physical_format)].filter(Boolean).join(', '),
      })));
    }),
  ]);
  const porIsbn = new Map<string, Edicion>();
  const sinIsbn: Edicion[] = [];
  for (const e of [...deG.map((v) => ({ ...deGoogle(v), detalle: v.saleInfo?.isEbook ? 'ebook' : '' })), ...deOL]) {
    if (!tituloContenido(l.titulo, e.titulo)) continue;
    if (!e.isbn) { sinIsbn.push(e); continue; }
    const previa = porIsbn.get(e.isbn);
    // El mismo libro repetido en el catálogo: se juntan sus datos.
    porIsbn.set(e.isbn, previa ? { ...e, ...Object.fromEntries(Object.entries(previa).filter(([, v]) => v)), detalle: previa.detalle || e.detalle } as Edicion : e);
  }
  return [...porIsbn.values(), ...sinIsbn].map((e) => ({ e, p: puntuar(l, e) })).sort((a, b) => b.p - a.p).map(({ e }) => e);
}

const ELECTRONICA = /e-?book|electronic|kindle|epub|pdf|audio|digital/i;

function puntuar(l: Buscado, e: Edicion): number {
  let p = 0;
  if (l.editorial && e.editorial) p += mismaEditorial(l.editorial, e.editorial) ? 8 : -8;
  if (l.editorial && plano(l.editorial) === plano(e.editorial ?? '')) p += 1;
  if (l.idioma && e.idioma) p += l.idioma === e.idioma ? 4 : -10;
  if (l.anio && e.anio) p += l.anio === e.anio ? 5 : -5;
  const [quiere, tiene] = [numeroEdicion(`${l.titulo} ${l.subtitulo}`), numeroEdicion(`${e.titulo} ${e.subtitulo ?? ''} ${e.detalle}`)];
  if (quiere && tiene) p += quiere === tiene ? 6 : -10;
  if (l.formato !== 'Digital') p += ELECTRONICA.test(e.detalle) ? -6 : /hard|paper|rústica|tapa|cover/i.test(e.detalle) ? 2 : 0;
  if (e.isbn) p += 2;
  if (e.portada) p += 1;
  // En España es más probable el ejemplar español que el americano de la misma editorial.
  if (l.idioma === 'Español' && e.isbn?.startsWith('97884')) p += 1;
  return p;
}

/**
 * La edición que más probablemente es la del ejemplar, o null si no hay base para decidir.
 * Sin editorial no se elige: el título solo no distingue entre decenas de ISBN.
 */
export function elegirEdicion(l: Buscado, ordenadas: Edicion[]): Edicion | null {
  if (!l.editorial || !l.autores.length) return null;
  const quiere = numeroEdicion(`${l.titulo} ${l.subtitulo}`);
  // «Para GDB 7.3.1»: si el catálogo no menciona esa versión, probablemente sea otra edición.
  const versiones = `${l.titulo} ${l.subtitulo}`.match(/\d+(?:\.\d+)+/g) ?? [];
  return ordenadas.find((e) => {
    const tiene = numeroEdicion(`${e.titulo} ${e.subtitulo ?? ''} ${e.detalle}`);
    return e.isbn && versiones.every((v) => `${e.titulo} ${e.subtitulo ?? ''} ${e.detalle}`.includes(v)) && coincide({ ...l, titulo: sinEdicion(l.titulo) }, { ...e, titulo: sinEdicion(e.titulo) })
      && mismaEditorial(l.editorial, e.editorial ?? '') && !(l.idioma && e.idioma && l.idioma !== e.idioma)
      && !(l.anio && e.anio && l.anio !== e.anio) && !(quiere && quiere !== (tiene ?? 1))
      && (l.formato === 'Digital' || !ELECTRONICA.test(e.detalle));
  }) ?? null;
}
const sinEdicion = (t: string) => t.replace(/[,.]?\s+[\p{L}\d.ªº]+\s+ed(ition|ición|\.)?\s*$/iu, '');

/** Datos que le faltan a un libro y se pueden deducir. Nunca cambia lo que ya tiene. */
export async function deducir(l: Buscado & Pick<Libro, 'isbn'>, claveGoogle: string): Promise<Partial<Pick<Libro, 'isbn' | 'anio' | 'idioma' | 'revisar'>>> {
  if (l.isbn || !l.editorial || !l.autores.length) return {};
  const e = elegirEdicion(l, await buscarEdiciones(l, claveGoogle));
  if (!e) return {};
  return { isbn: e.isbn!, ...(!l.anio && e.anio && { anio: e.anio }), ...(!l.idioma && e.idioma && { idioma: e.idioma }), revisar: 'Edición' };
}
