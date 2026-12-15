import type {
  Ajustes, ArchivoDigital, Biblioteca, Candidato, DatosLibro, EstadoCompletar, Libro, OpcionPortada, Reconocimiento,
} from '../../compartido/tipos.ts';
import { datos } from './datos.ts';

/** No se ha podido hablar con el servidor: lo que se pedía puede esperar a que vuelva la conexión. */
export class ErrorConexion extends Error {}

async function pedir(ruta: string, opciones?: RequestInit): Promise<Response> {
  let r: Response;
  try {
    r = await fetch(`/api${ruta}`, opciones);
  } catch {
    throw new ErrorConexion('No hay conexión con Tsundoku. Comprueba que el servidor está encendido.');
  }
  if (!r.ok) {
    const error = await r.json().then((d) => d.error, () => null);
    if (r.status >= 500 && !error) throw new ErrorConexion('No hay conexión con Tsundoku. Comprueba que el servidor está encendido.');
    throw new Error(error ?? `El servidor ha respondido con un error (${r.status}).`);
  }
  return r;
}

const leer = <T,>(ruta: string) => pedir(ruta).then((r) => r.json() as Promise<T>);
const enviar = (metodo: string, ruta: string, datos?: unknown) =>
  pedir(ruta, { method: metodo, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(datos ?? {}) });

export const api = {
  // El catálogo se cambia en la réplica local y se sincroniza solo: funciona sin conexión.
  alta: (libros: DatosLibro[]): Promise<Libro[]> => datos.hacer((r) => { const x = r.alta(libros); return { resultado: x.libros, cambios: x.cambios }; }),
  editar: (libro: string, d: DatosLibro) => datos.hacer((r) => { const x = r.editar(libro, d); return { resultado: x.libro, cambios: x.cambios }; }),
  borrar: (libro: string) => datos.hacer((r) => ({ resultado: undefined, cambios: r.borrar(libro) })),
  mover: (ids: string[], biblioteca: string, ubicacion: string) => datos.hacer((r) => ({ resultado: undefined, cambios: r.mover(ids, biblioteca, ubicacion) })),
  altaBiblioteca: (b: { nombre: string; descripcion: string }): Promise<Biblioteca> =>
    datos.hacer((r) => { const x = r.altaBiblioteca(b); return { resultado: x.biblioteca, cambios: x.cambios }; }),
  editarBiblioteca: (id: string, b: Biblioteca) =>
    datos.hacer((r) => { const x = r.editarBiblioteca(id, b); return { resultado: x.biblioteca, cambios: x.cambios }; }),
  borrarBiblioteca: (id: string) => datos.hacer((r) => ({ resultado: undefined, cambios: r.borrarBiblioteca(id) })),

  // Lo que sigue necesita el servidor.
  porIsbn: (isbn: string) => leer<Candidato[]>(`/metadatos?isbn=${encodeURIComponent(isbn)}`),
  ediciones: (l: DatosLibro): Promise<(Candidato & { detalle: string })[]> => enviar('POST', '/ediciones', l).then((r) => r.json()),
  completar: async (): Promise<EstadoCompletar> => {
    // Primero se envían los cambios pendientes, para que el servidor complete también esos libros.
    await datos.sincronizar();
    return enviar('POST', '/completar').then((r) => r.json());
  },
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
    pedir(`/digitales/${encodeURIComponent(f.name)}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: f }).then((r) => r.json()),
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
