import type {
  Ajustes, ArchivoDigital, Biblioteca, Candidato, Catalogo, DatosLibro, EstadoCompletar, Libro, OpcionPortada, Reconocimiento,
} from '../../compartido/tipos.ts';

async function pedir(ruta: string, opciones?: RequestInit): Promise<Response> {
  let r: Response;
  try {
    r = await fetch(`/api${ruta}`, opciones);
  } catch {
    throw new Error('No hay conexión con Tsundoku. Comprueba que el servidor está encendido.');
  }
  if (!r.ok) {
    const error = await r.json().then((d) => d.error, () => null);
    throw new Error(error ?? `El servidor ha respondido con un error (${r.status}).`);
  }
  return r;
}

const leer = <T,>(ruta: string) => pedir(ruta).then((r) => r.json() as Promise<T>);
const enviar = (metodo: string, ruta: string, datos?: unknown) =>
  pedir(ruta, { method: metodo, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(datos ?? {}) });
const id = encodeURIComponent;

export const api = {
  catalogo: async (): Promise<{ catalogo: Catalogo; sinConexion: boolean }> => {
    const r = await pedir('/catalogo');
    return { catalogo: await r.json(), sinConexion: r.headers.has('X-Sin-Conexion') };
  },
  alta: (libros: DatosLibro[]): Promise<Libro[]> => enviar('POST', '/libros', libros).then((r) => r.json()),
  editar: (libro: string, datos: DatosLibro) => enviar('PUT', `/libros/${id(libro)}`, datos),
  borrar: (libro: string) => enviar('DELETE', `/libros/${id(libro)}`),
  mover: (ids: string[], biblioteca: string, ubicacion: string) => enviar('POST', '/libros/mover', { ids, biblioteca, ubicacion }),
  altaBiblioteca: (b: { nombre: string; descripcion: string }): Promise<Biblioteca> => enviar('POST', '/bibliotecas', b).then((r) => r.json()),
  editarBiblioteca: (nombre: string, b: Biblioteca) => enviar('PUT', `/bibliotecas/${id(nombre)}`, b),
  borrarBiblioteca: (nombre: string) => enviar('DELETE', `/bibliotecas/${id(nombre)}`),
  porIsbn: (isbn: string) => leer<Candidato[]>(`/metadatos?isbn=${id(isbn)}`),
  ediciones: (l: DatosLibro): Promise<(Candidato & { detalle: string })[]> => enviar('POST', '/ediciones', l).then((r) => r.json()),
  estadoCompletar: () => leer<EstadoCompletar>('/completar'),
  completar: (): Promise<EstadoCompletar> => enviar('POST', '/completar').then((r) => r.json()),
  reconocer: (modo: 'libro' | 'estanteria', foto: Blob): Promise<Reconocimiento> =>
    pedir(`/reconocer/${modo}`, { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: foto }).then((r) => r.json()),
  portadas: {
    opciones: (l: { titulo: string; autor: string; isbn: string }) => leer<OpcionPortada[]>(`/portadas/opciones?${new URLSearchParams(l)}`),
    descargar: (url: string): Promise<{ portada: string }> => enviar('POST', '/portadas/descargar', { url }).then((r) => r.json()),
    subir: (foto: Blob): Promise<{ portada: string }> =>
      pedir('/portadas/subir', { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: foto }).then((r) => r.json()),
  },
  digitales: () => leer<ArchivoDigital[]>('/digitales'),
  subirDigital: (f: File): Promise<{ ruta: string }> =>
    pedir(`/digitales/${id(f.name)}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: f }).then((r) => r.json()),
  ajustes: () => leer<Ajustes>('/ajustes'),
  guardarAjustes: (d: object): Promise<Ajustes> => enviar('PUT', '/ajustes', d).then((r) => r.json()),
};

/** 2576 px es el lado mayor que aprovecha el modelo: más solo gasta subida. */
const LADO_MAXIMO = 2576;

/** Reduce la foto, endereza la orientación y la pasa a JPEG (también HEIC, donde el navegador lo lea). */
export async function prepararFoto(archivo: File, lado = LADO_MAXIMO): Promise<Blob> {
  const url = URL.createObjectURL(archivo);
  try {
    const img = new Image();
    img.src = url;
    await img.decode().catch(() => { throw new Error(`No se puede leer «${archivo.name}». Usa una foto JPEG o PNG.`); });
    const escala = Math.min(1, lado / Math.max(img.naturalWidth, img.naturalHeight));
    const lienzo = document.createElement('canvas');
    lienzo.width = Math.round(img.naturalWidth * escala);
    lienzo.height = Math.round(img.naturalHeight * escala);
    lienzo.getContext('2d')!.drawImage(img, 0, 0, lienzo.width, lienzo.height);
    return await new Promise((ok, mal) => lienzo.toBlob((b) => (b ? ok(b) : mal(new Error('No se ha podido preparar la foto.'))), 'image/jpeg', 0.88));
  } finally {
    URL.revokeObjectURL(url);
  }
}
