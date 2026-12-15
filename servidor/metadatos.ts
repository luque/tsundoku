import { plano } from '../compartido/libros.ts';
import type { Candidato } from '../compartido/tipos.ts';

export const IDIOMAS: Record<string, string> = {
  spa: 'Español', es: 'Español', eng: 'Inglés', en: 'Inglés', cat: 'Catalán', ca: 'Catalán', glg: 'Gallego', gl: 'Gallego',
  baq: 'Euskera', eus: 'Euskera', eu: 'Euskera', fre: 'Francés', fra: 'Francés', fr: 'Francés', ger: 'Alemán', deu: 'Alemán',
  de: 'Alemán', ita: 'Italiano', it: 'Italiano', por: 'Portugués', pt: 'Portugués', lat: 'Latín', la: 'Latín',
  jpn: 'Japonés', ja: 'Japonés',
};

export async function pedir(url: string): Promise<any | null> {
  try {
    const r = await fetch(url, { headers: { 'User-Agent': 'tsundoku/0.1' }, signal: AbortSignal.timeout(12_000) });
    if (!r.ok) {
      if (r.status !== 404) console.warn(`[metadatos] ${new URL(url).host} respondió ${r.status}`);
      return null;
    }
    return await r.json();
  } catch (e) {
    console.warn(`[metadatos] ${new URL(url).host}: ${(e as Error).message}`);
    return null;
  }
}

const texto = (v: unknown) => (typeof v === 'string' ? v.normalize('NFC').trim() : '');
const anio = (v: unknown) => /\d{4}/.exec(texto(v))?.[0] ?? '';
export const portadaOL = (id: unknown) => (typeof id === 'number' && id > 0 ? `https://covers.openlibrary.org/b/id/${id}-L.jpg` : '');

async function openLibraryIsbn(isbn: string): Promise<Candidato | null> {
  const [ed, busqueda] = await Promise.all([
    pedir(`https://openlibrary.org/isbn/${isbn}.json`),
    pedir(`https://openlibrary.org/search.json?q=isbn:${isbn}&fields=title,author_name,cover_i&limit=1`),
  ]);
  const obra = busqueda?.docs?.[0];
  if (!ed && !obra) return null;
  return {
    titulo: texto(ed?.title) || texto(obra?.title), subtitulo: texto(ed?.subtitle),
    autores: (obra?.author_name ?? []).map(texto), editorial: texto(ed?.publishers?.[0]), anio: anio(ed?.publish_date),
    idioma: IDIOMAS[ed?.languages?.[0]?.key?.split('/').pop()] ?? '', isbn,
    portada: portadaOL(ed?.covers?.[0]) || portadaOL(obra?.cover_i),
  };
}

export function deGoogle(v: any): Candidato {
  const i = v.volumeInfo ?? {};
  return {
    titulo: texto(i.title), subtitulo: texto(i.subtitle), autores: (i.authors ?? []).map(texto), editorial: texto(i.publisher),
    anio: anio(i.publishedDate), idioma: IDIOMAS[i.language] ?? '', temas: (i.categories ?? []).map(texto),
    isbn: i.industryIdentifiers?.find((x: any) => x.type === 'ISBN_13')?.identifier ?? '',
    portada: texto(i.imageLinks?.thumbnail).replace(/^http:/, 'https:'),
  };
}

export async function google(consulta: string, clave: string, n: number): Promise<any[]> {
  if (!clave) return [];
  const p = new URLSearchParams({ q: consulta, maxResults: String(n), key: clave });
  return ((await pedir(`https://www.googleapis.com/books/v1/volumes?${p}`))?.items ?? []);
}

/** Datos de una edición concreta, combinando fuentes (Google manda, Open Library completa). */
export async function porIsbn(isbn: string, claveGoogle: string): Promise<Candidato | null> {
  const [[g], ol] = await Promise.all([google(`isbn:${isbn}`, claveGoogle, 1).then((v) => v.map(deGoogle)), openLibraryIsbn(isbn)]);
  if (!g || !ol) return (g && { ...g, isbn }) || ol;
  const llenos = Object.fromEntries(Object.entries(g).filter(([, v]) => (Array.isArray(v) ? v.length : v)));
  return { ...ol, ...llenos, isbn };
}

/** Candidatos por título y autor. Open Library devuelve obras, no ediciones. */
export async function porTexto(titulo: string, autor: string, claveGoogle: string): Promise<Candidato[]> {
  const p = new URLSearchParams({ title: titulo, fields: 'title,author_name,first_publish_year,cover_i', limit: '6' });
  if (autor) p.set('author', autor);
  const [g, ol] = await Promise.all([
    google(`intitle:"${titulo}"${autor ? ` inauthor:"${autor}"` : ''}`, claveGoogle, 8).then((v) => v.map(deGoogle)),
    pedir(`https://openlibrary.org/search.json?${p}`),
  ]);
  const obras: Candidato[] = (ol?.docs ?? []).map((d: any) => ({
    titulo: texto(d.title), autores: (d.author_name ?? []).map(texto),
    anio: d.first_publish_year ? String(d.first_publish_year) : '', portada: portadaOL(d.cover_i),
  }));
  const vistos = new Set<string>();
  return [...g, ...obras].filter((c) => {
    const k = plano([c.titulo, c.autores[0], c.editorial, c.anio].join('|'));
    return c.titulo && !vistos.has(k) && vistos.add(k);
  });
}
