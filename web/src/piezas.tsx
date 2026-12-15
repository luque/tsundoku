import { useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import type { Libro } from '../../compartido/tipos.ts';
import { api } from './api.ts';
import { useCatalogo } from './contexto.ts';

export const TINTAS = ['#24405c', '#5b2a35', '#2f4a3a', '#54431f', '#453560', '#1f4d52', '#6a3a22', '#3b4047'];

/** Las portadas guardadas en la carpeta de datos se piden al servidor; el resto son URL completas. */
export const direccionPortada = (portada: string) => (portada.startsWith('portadas/') ? `/api/${portada}` : portada);

/** Cubierta tipográfica con el color fijo de ese título; encima, la real en cuanto carga. */
export function Cubierta({ libro }: { libro: Pick<Libro, 'titulo' | 'autores' | 'portada'> }) {
  const [rota, setRota] = useState('');
  const [cargada, setCargada] = useState('');
  const n = [...libro.titulo].reduce((h, c) => (h * 31 + c.codePointAt(0)!) >>> 0, 7);
  return (
    <span className={`cubierta ${libro.portada && cargada === libro.portada ? '' : 'tipografica'}`} aria-hidden="true" style={libro.portada && cargada === libro.portada ? undefined : { background: TINTAS[n % TINTAS.length] }}>
      {(!libro.portada || cargada !== libro.portada) && <><b>{libro.titulo}</b><i>{libro.autores[0]}</i></>}
      {libro.portada && rota !== libro.portada && <img src={direccionPortada(libro.portada)} alt="" loading="lazy" referrerPolicy="no-referrer" onLoad={() => setCargada(libro.portada)} onError={() => setRota(libro.portada)} />}
    </span>
  );
}

export function Sitio({ libro }: { libro: Libro }) {
  const { bibliotecas } = useCatalogo();
  const b = bibliotecas.find((x) => x.nombre === libro.biblioteca);
  return (
    <span className="sitio">
      {b && <span className="placa" style={{ '--color': b.color } as CSSProperties}>{b.nombre}</span>}
      {libro.ubicacion && <span className="ubicacion">{libro.ubicacion}</span>}
      {!b && libro.formato !== 'Digital' && <span className="ubicacion">Sin colocar</span>}
    </span>
  );
}

export const enlaceArchivo = (l: Libro) => `/api/libros/${encodeURIComponent(l.id)}/archivo`;
export const tipoArchivo = (l: Libro) => (/^https?:/i.test(l.archivo) ? 'enlace' : l.archivo.split('.').pop()!.toUpperCase());

export function Campo({ etiqueta, ayuda, children, ancho }: { etiqueta: string; ayuda?: string; children: ReactNode; ancho?: boolean }) {
  return <label className={`campo ${ancho ? 'ancho' : ''}`}><span>{etiqueta}</span>{children}{ayuda && <small>{ayuda}</small>}</label>;
}

/** Desplegable de bibliotecas que permite crear una sin salir de donde estás. */
export function SelectorBiblioteca({ valor, alCambiar }: { valor: string; alCambiar: (b: string) => void }) {
  const { bibliotecas, intentar, recargar } = useCatalogo();
  const [nueva, setNueva] = useState<string | null>(null);
  if (nueva === null) {
    return (
      <select value={valor} onChange={(e) => (e.target.value === '+' ? setNueva('') : alCambiar(e.target.value))}>
        <option value="">Sin colocar</option>
        {bibliotecas.map((b) => <option key={b.nombre}>{b.nombre}</option>)}
        <option value="+">Nueva biblioteca…</option>
      </select>
    );
  }
  const crear = () => intentar(async () => {
    const b = await api.altaBiblioteca({ nombre: nueva, descripcion: '' });
    await recargar();
    alCambiar(b.nombre);
    setNueva(null);
  });
  return (
    <span className="junto">
      <input autoFocus value={nueva} placeholder="Casa Arroyo" aria-label="Nombre de la nueva biblioteca" onChange={(e) => setNueva(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); crear(); } if (e.key === 'Escape') setNueva(null); }} />
      <button type="button" onClick={crear}>Crear</button>
      <button type="button" className="suave" onClick={() => setNueva(null)}>Cancelar</button>
    </span>
  );
}
