import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Libro, OpcionPortada } from '../compartido/tipos.ts';
import type { Config } from './config.ts';
import { coincide, palabrasAutores, tituloContenido } from './ediciones.ts';
import { ErrorUsuario } from './errores.ts';
import { pedir, porTexto } from './metadatos.ts';

type Buscado = Pick<Libro, 'titulo' | 'autores' | 'isbn' | 'idioma'>;

/** Únicos sitios de los que el servidor descarga: nunca una dirección cualquiera que llegue en una petición. */
const FUENTES = /^https:\/\/(covers\.openlibrary\.org|books\.google\.com|[\w-]+\.mzstatic\.com)\//;
const MAXIMO = 8 * 1024 * 1024;
/** Apple admite unas 20 consultas por minuto. */
const PAUSA_APPLE = 3200;

function extension(b: Uint8Array): 'jpg' | 'png' | 'webp' | null {
  if (b[0] === 0xff && b[1] === 0xd8) return 'jpg';
  if (b[0] === 0x89 && b[1] === 0x50) return 'png';
  if (Buffer.from(b.subarray(8, 12)).toString() === 'WEBP') return 'webp';
  return null;
}

/** Para ofrecerla basta con que se parezcan: un título contiene al otro, o coincide el nombre completo del autor. */
function seParece(l: Pick<Libro, 'titulo' | 'autores'>, o: Pick<Libro, 'titulo' | 'autores'>): boolean {
  const suyas = new Set(palabrasAutores(o.autores));
  return tituloContenido(l.titulo, o.titulo) || new Set(palabrasAutores(l.autores).filter((p) => suyas.has(p))).size >= 2;
}

export class Portadas {
  #carpeta: string;
  #config: Config;
  #turnoApple: Promise<unknown> = Promise.resolve();

  constructor(config: Config) {
    this.#config = config;
    this.#carpeta = join(config.carpetaDatos, 'portadas');
  }

  async #apple(l: Buscado): Promise<OpcionPortada[]> {
    const turno = this.#turnoApple;
    let soltar!: () => void;
    this.#turnoApple = new Promise<void>((ok) => { soltar = ok; });
    await turno;
    const p = new URLSearchParams({ term: `${l.titulo} ${l.autores[0] ?? ''}`.trim(), country: 'ES', media: 'ebook', limit: '8' });
    const r = await pedir(`https://itunes.apple.com/search?${p}`);
    setTimeout(soltar, PAUSA_APPLE);
    return (r?.results ?? []).filter((x: any) => x.artworkUrl100).map((x: any) => ({
      url: x.artworkUrl100.replace(/\/\d+x\d+bb\./, '/600x600bb.'), fuente: 'Apple Books',
      titulo: x.trackName ?? '', autores: String(x.artistName ?? '').split(/\s*[&,]\s*/),
    }));
  }

  async #catalogos(l: Buscado): Promise<OpcionPortada[]> {
    const fichas = await porTexto(l.titulo, l.autores[0] ?? '', this.#config.claveGoogle);
    return fichas.filter((f) => f.portada).map((f) => ({
      url: f.portada!, fuente: f.portada!.includes('google') ? 'Google Books' : 'Open Library', titulo: f.titulo, autores: f.autores,
    }));
  }

  #porIsbn(l: Buscado): OpcionPortada[] {
    return /^\d{13}$/.test(l.isbn)
      ? [{ url: `https://covers.openlibrary.org/b/isbn/${l.isbn}-L.jpg?default=false`, fuente: 'Por su ISBN', titulo: l.titulo, autores: l.autores }] : [];
  }

  /** Más tolerante que la búsqueda automática: aquí elige una persona. */
  async opciones(l: Buscado): Promise<OpcionPortada[]> {
    const [catalogos, apple] = await Promise.all([this.#catalogos(l), this.#apple(l)]);
    const vistas = new Set<string>();
    return [...this.#porIsbn(l), ...catalogos, ...apple]
      .filter((o) => seParece(l, o) && !vistas.has(o.url) && vistas.add(o.url))
      .sort((a, b) => Number(coincide(l, b)) - Number(coincide(l, a)));
  }

  async guardar(bytes: Uint8Array): Promise<string> {
    const ext = extension(bytes);
    if (!ext || bytes.length > MAXIMO) throw new ErrorUsuario('La portada tiene que ser una imagen JPEG, PNG o WebP de menos de 8 MB.');
    const nombre = `${createHash('sha256').update(bytes).digest('hex').slice(0, 24)}.${ext}`;
    await mkdir(this.#carpeta, { recursive: true });
    await writeFile(join(this.#carpeta, nombre), bytes);
    return `portadas/${nombre}`;
  }

  async descargar(url: string): Promise<string> {
    if (!FUENTES.test(url)) throw new ErrorUsuario('Esa portada no viene de un catálogo conocido.');
    const r = await fetch(url, { headers: { 'User-Agent': 'tsundoku/0.1' }, signal: AbortSignal.timeout(20_000) }).catch(() => null);
    if (!r?.ok) throw new ErrorUsuario('No se ha podido descargar esa portada. Prueba con otra.', 502);
    return this.guardar(new Uint8Array(await r.arrayBuffer()));
  }

  async leer(nombre: string): Promise<Response> {
    if (!/^[0-9a-f]{24}\.(jpg|png|webp)$/.test(nombre)) throw new ErrorUsuario('No existe esa portada.', 404);
    const datos = await readFile(join(this.#carpeta, nombre)).catch(() => { throw new ErrorUsuario('No existe esa portada.', 404); });
    return new Response(new Uint8Array(datos), {
      headers: {
        'Content-Type': `image/${nombre.endsWith('jpg') ? 'jpeg' : nombre.split('.')[1]}`, 'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, max-age=31536000, immutable', // El nombre depende del contenido.
      },
    });
  }

  /** No tiene, o la que tiene es la dirección de un catálogo y falta la copia propia. */
  falta(l: Libro): boolean {
    return !l.portada || FUENTES.test(l.portada);
  }

  async automatica(l: Libro): Promise<string | null> {
    const probar = async (opciones: OpcionPortada[]) => {
      for (const o of opciones) {
        const portada = await this.descargar(o.url).catch(() => null);
        if (portada) return portada;
      }
      return null;
    };
    // Ya tenía la de un catálogo (alta por código de barras): solo falta la copia propia.
    if (l.portada) return probar([{ url: l.portada, fuente: '', titulo: '', autores: [] }]);
    const exacta = await probar(this.#porIsbn(l));
    if (exacta) return exacta;
    const fuentes = [() => this.#catalogos(l), () => this.#apple(l)];
    // Open Library suele dar la edición original; para libros en español acierta más la tienda española.
    if (l.idioma === 'Español') fuentes.reverse();
    for (const f of fuentes) {
      const p = await probar((await f()).filter((o) => coincide(l, o)).slice(0, 3));
      if (p) return p;
    }
    return null;
  }
}
