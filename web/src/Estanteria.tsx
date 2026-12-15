import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import type { Biblioteca, Libro } from '../../compartido/tipos.ts';
import { Cubierta, TINTAS, direccionPortada } from './piezas.tsx';

const cotejo = new Intl.Collator('es', { numeric: true, sensitivity: 'base' });
const hash = (s: string) => [...s].reduce((h, c) => (h * 31 + c.codePointAt(0)!) >>> 0, 7);

interface Color { fondo: string; texto: string }
const colores = new Map<string, Color | null>();
const textoSobre = (r: number, g: number, b: number) => (0.2126 * r + 0.7152 * g + 0.0722 * b > 150 ? '#16130f' : '#f6f1e7');

/**
 * Color del lomo sacado del borde izquierdo de la portada, que suele continuar en el lomo.
 * Solo con las portadas guardadas en el servidor: las de otras webs no dejan leer sus píxeles.
 */
function useColorLomo(portada: string): Color | null {
  const local = portada.startsWith('portadas/');
  const [color, setColor] = useState(() => (local ? colores.get(portada) ?? null : null));
  useEffect(() => {
    if (!local || colores.has(portada)) { setColor(colores.get(portada) ?? null); return; }
    let vivo = true;
    const img = new Image();
    img.onload = () => {
      try {
        const c = document.createElement('canvas');
        c.width = 4; c.height = 24;
        const x = c.getContext('2d', { willReadFrequently: true })!;
        x.drawImage(img, 0, 0, img.naturalWidth * 0.12, img.naturalHeight, 0, 0, 4, 24);
        const d = x.getImageData(0, 0, 4, 24).data;
        let r = 0, g = 0, b = 0;
        for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; }
        const n = d.length / 4;
        [r, g, b] = [r / n, g / n, b / n];
        colores.set(portada, { fondo: `rgb(${r | 0} ${g | 0} ${b | 0})`, texto: textoSobre(r, g, b) });
      } catch { colores.set(portada, null); }
      if (vivo) setColor(colores.get(portada) ?? null);
    };
    img.onerror = () => { colores.set(portada, null); };
    img.src = direccionPortada(portada);
    return () => { vivo = false; };
  }, [portada, local]);
  return color;
}

interface Balda { clave: string; nombre: string; color?: string; libros: Libro[] }

/** Sin biblioteca elegida, una balda por biblioteca; dentro de una, una por ubicación. */
export function agrupar(libros: Libro[], bibliotecas: Biblioteca[], biblioteca: string): Balda[] {
  const grupos = new Map<string, Balda>();
  for (const l of libros) {
    const [clave, nombre, color] = biblioteca
      ? [l.ubicacion || '￿', l.ubicacion || 'Sin ubicación']
      : l.biblioteca ? [l.biblioteca, bibliotecas.find((b) => b.id === l.biblioteca)?.nombre ?? '', bibliotecas.find((b) => b.id === l.biblioteca)?.color]
        : l.formato === 'Digital' ? ['￿1', 'Solo digitales'] : ['￿2', 'Sin colocar'];
    if (!grupos.has(clave)) grupos.set(clave, { clave, nombre, color, libros: [] });
    grupos.get(clave)!.libros.push(l);
  }
  const orden = biblioteca ? [] : bibliotecas.map((b) => b.id);
  const pos = (k: string) => { const i = orden.indexOf(k); return i < 0 ? Infinity : i; };
  return [...grupos.values()].sort((a, b) => pos(a.clave) - pos(b.clave) || cotejo.compare(a.clave, b.clave));
}

function Tomo({ libro, color, marcado, alMarcar }: { libro: Libro; color: string; marcado?: boolean; alMarcar?: () => void }) {
  const n = hash(libro.id + libro.titulo);
  const lomo = useColorLomo(libro.portada) ?? { fondo: TINTAS[hash(libro.titulo) % TINTAS.length], texto: '#f6f1e7' };
  const autor = libro.autores[0]?.split(/[ ,]/).filter(Boolean).at(libro.autores[0].includes(',') ? 0 : -1) ?? '';
  const estilo = {
    '--alto': `${0.84 + (n % 17) / 100}`, // entre el 84 % y el 100 % de la balda
    '--grosor': `${Math.min(3.1, 1.55 + libro.titulo.length * 0.028 + (n % 7) * 0.08).toFixed(2)}rem`,
    '--lomo': lomo.fondo, '--letra': lomo.texto, '--color': color,
  } as CSSProperties;
  const contenido = (
    <span className="caja">
      <span className="lomo">
        <span className="t">{libro.titulo}</span>
        {autor && <span className="a">{autor}</span>}
        <span className="sello" />
      </span>
      <span className="tapa"><Cubierta libro={libro} /></span>
    </span>
  );
  const nombre = `${libro.titulo}${libro.autores.length ? `, de ${libro.autores.join(', ')}` : ''}`;
  return (
    <li className={alMarcar ? 'tomo marcable' : 'tomo'} style={estilo} title={nombre}>
      {alMarcar
        ? <button type="button" className="libro3d" aria-pressed={marcado} aria-label={nombre} onClick={alMarcar}>{contenido}</button>
        : <a className="libro3d" href={`#/libro/${libro.id}`} aria-label={nombre}>{contenido}</a>}
    </li>
  );
}

function Balda({ balda, bibliotecas, marcados, marcar }: { balda: Balda; bibliotecas: Biblioteca[]; marcados: Set<string> | null; marcar: (id: string) => void }) {
  const fila = useRef<HTMLUListElement>(null);
  const [bordes, setBordes] = useState({ inicio: true, fin: true });
  const medir = () => {
    const f = fila.current;
    if (f) setBordes({ inicio: f.scrollLeft <= 4, fin: f.scrollLeft + f.clientWidth >= f.scrollWidth - 4 });
  };
  useEffect(() => {
    medir();
    const o = new ResizeObserver(medir);
    if (fila.current) o.observe(fila.current);
    return () => o.disconnect();
  }, [balda.libros.length]);
  const mover = (sentido: number) => fila.current?.scrollBy({ left: sentido * fila.current.clientWidth * 0.8, behavior: 'smooth' });

  return (
    <section className="balda" aria-label={balda.nombre} style={{ '--color': balda.color ?? 'var(--tinta-2)' } as CSSProperties}>
      <h2 className="rotulo"><span>{balda.nombre}</span> <small>{balda.libros.length}</small></h2>
      <div className="mueble">
        <ul ref={fila} className="hilera" onScroll={medir}>
          {balda.libros.map((l) => (
            <Tomo key={l.id} libro={l} color={bibliotecas.find((b) => b.id === l.biblioteca)?.color ?? 'transparent'}
              marcado={marcados?.has(l.id)} alMarcar={marcados ? () => marcar(l.id) : undefined} />
          ))}
        </ul>
        {!bordes.inicio && <button className="pasar atras" aria-label="Libros anteriores" onClick={() => mover(-1)}>‹</button>}
        {!bordes.fin && <button className="pasar" aria-label="Más libros" onClick={() => mover(1)}>›</button>}
        <div className="tabla" aria-hidden="true" />
      </div>
    </section>
  );
}

export function Estanteria({ libros, bibliotecas, biblioteca, marcados, marcar }: {
  libros: Libro[]; bibliotecas: Biblioteca[]; biblioteca: string; marcados: Set<string> | null; marcar: (id: string) => void;
}) {
  return (
    <div className="estanteria">
      {agrupar(libros, bibliotecas, biblioteca).map((b) => <Balda key={b.clave} balda={b} bibliotecas={bibliotecas} marcados={marcados} marcar={marcar} />)}
    </div>
  );
}
