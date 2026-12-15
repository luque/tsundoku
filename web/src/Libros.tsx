import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { plano } from '../../compartido/libros.ts';
import type { Libro } from '../../compartido/tipos.ts';
import { api } from './api.ts';
import { useCatalogo } from './contexto.ts';
import { Estanteria } from './Estanteria.tsx';
import { Cubierta, SelectorBiblioteca, Sitio, enlaceArchivo, tipoArchivo } from './piezas.tsx';

const SIN_COLOCAR = '\0sin';
const CAMPOS = { todo: 'Todo', titulo: 'Título', autor: 'Autor', editorial: 'Editorial', isbn: 'ISBN', tema: 'Tema', notas: 'Notas' } as const;
const VISTAS = { lista: 'Lista', cubiertas: 'Portadas', estanteria: 'Estantería' } as const;
const ORDENES = { titulo: 'Título', autor: 'Autor', anio: 'Año', reciente: 'Últimos añadidos', ubicacion: 'Ubicación' } as const;

export const FILTROS_INICIALES = {
  texto: '', campo: 'todo' as keyof typeof CAMPOS, biblioteca: '', formato: '' as '' | 'fisico' | 'digital',
  idioma: '', tema: '', desde: '', hasta: '', revisar: false, orden: 'titulo' as keyof typeof ORDENES, vista: 'lista' as keyof typeof VISTAS,
};
export type Filtros = typeof FILTROS_INICIALES;

const textos: Record<keyof typeof CAMPOS, (l: Libro) => string> = {
  todo: (l) => [l.titulo, l.subtitulo, ...l.autores, l.editorial, l.isbn, l.anio, ...l.temas, l.ubicacion, l.notas].join(' '),
  titulo: (l) => `${l.titulo} ${l.subtitulo}`, autor: (l) => l.autores.join(' '), editorial: (l) => l.editorial,
  isbn: (l) => l.isbn, tema: (l) => l.temas.join(' '), notas: (l) => l.notas,
};

const cotejo = new Intl.Collator('es', { numeric: true, sensitivity: 'base' });
/** Último nombre del autor. Es una aproximación: «García Márquez» ordena por «Márquez». */
const apellido = (l: Libro) => { const a = l.autores[0] ?? '￿'; return a.includes(',') ? a : a.split(' ').pop()!; };
/** `nombre` da el nombre de una biblioteca a partir de su ID. */
const comparar: Record<keyof typeof ORDENES, (a: Libro, b: Libro, nombre: (id: string) => string) => number> = {
  titulo: (a, b) => cotejo.compare(a.titulo, b.titulo),
  autor: (a, b) => cotejo.compare(apellido(a), apellido(b)) || cotejo.compare(a.titulo, b.titulo),
  anio: (a, b) => cotejo.compare(b.anio, a.anio) || cotejo.compare(a.titulo, b.titulo),
  reciente: (a, b) => b.fechaAlta.localeCompare(a.fechaAlta),
  ubicacion: (a, b, nombre) => cotejo.compare(nombre(a.biblioteca), nombre(b.biblioteca)) || cotejo.compare(a.ubicacion, b.ubicacion) || cotejo.compare(a.titulo, b.titulo),
};

const distintos = (v: string[]) => [...new Set(v.filter(Boolean))].sort(cotejo.compare);
const PAGINA = 80;

export function Libros({ filtros, setFiltros }: { filtros: Filtros; setFiltros: (f: Filtros) => void }) {
  const { libros, bibliotecas, intentar, avisar, completando } = useCatalogo();
  const [masFiltros, setMasFiltros] = useState(Boolean(filtros.idioma || filtros.tema || filtros.desde || filtros.hasta || filtros.revisar));
  const [marcados, setMarcados] = useState<Set<string> | null>(null);
  const [destino, setDestino] = useState({ biblioteca: '', ubicacion: '' });
  const [visibles, setVisibles] = useState(PAGINA);
  const final = useRef<HTMLDivElement>(null);
  const poner = (f: Partial<Filtros>) => { setFiltros({ ...filtros, ...f }); setVisibles(PAGINA); };
  const f = useDeferredValue(filtros);

  const nombres = useMemo(() => new Map(bibliotecas.map((b) => [b.id, b.nombre])), [bibliotecas]);
  const nombre = (id: string) => nombres.get(id) ?? '';
  const indice = useMemo(() => new Map(libros.map((l) => [l.id, plano(textos[f.campo](l))])), [libros, f.campo]);

  // Todo menos la biblioteca: así cada placa dice cuántos resultados hay en ella.
  const encontrados = useMemo(() => {
    const palabras = plano(f.campo === 'isbn' ? f.texto.replace(/[\s-]/g, '') : f.texto).split(/\s+/).filter(Boolean);
    return libros.filter((l) => {
      const t = indice.get(l.id)!;
      return palabras.every((p) => t.includes(p) || (f.campo === 'todo' && l.isbn && /^[\d-]{10,}$/.test(p) && l.isbn.includes(p.replace(/-/g, ''))))
        && (!f.formato || (f.formato === 'digital' ? l.formato !== 'Físico' : l.formato !== 'Digital'))
        && (!f.revisar || l.revisar !== '') && (!f.idioma || l.idioma === f.idioma) && (!f.tema || l.temas.includes(f.tema))
        && (!f.desde || (l.anio && Number(l.anio) >= Number(f.desde))) && (!f.hasta || (l.anio && Number(l.anio) <= Number(f.hasta)));
    }).reverse().sort((a, b) => comparar[f.orden](a, b, (id) => nombres.get(id) ?? ''));
  }, [libros, indice, f, nombres]);

  const sinColocar = (l: Libro) => !l.biblioteca && l.formato !== 'Digital';
  const lista = !f.biblioteca ? encontrados
    : encontrados.filter((l) => (f.biblioteca === SIN_COLOCAR ? sinColocar(l) : l.biblioteca === f.biblioteca));
  const cuenta = new Map<string, number>();
  for (const l of encontrados) if (l.biblioteca) cuenta.set(l.biblioteca, (cuenta.get(l.biblioteca) ?? 0) + 1);
  const nSinColocar = encontrados.filter(sinColocar).length;

  const hayMas = lista.length > visibles;
  useEffect(() => {
    if (!hayMas || !final.current) return;
    const o = new IntersectionObserver(([e]) => { if (e.isIntersecting) setVisibles((v) => v + PAGINA); }, { rootMargin: '800px' });
    o.observe(final.current);
    return () => o.disconnect();
  }, [hayMas, visibles]);

  if (!libros.length) {
    return (
      <div className="vacio">
        <h1>Aún no hay libros</h1>
        <p>Haz una foto a una estantería y empieza por ahí: salen todos los que se lean en los lomos.</p>
        <a className="boton" href="#/anadir">Añadir libros</a>
      </div>
    );
  }

  const marcar = (id: string) => setMarcados((m) => { const n = new Set(m); if (!n.delete(id)) n.add(id); return n; });
  const mover = () => intentar(async () => {
    const n = marcados!.size;
    await api.mover([...marcados!], destino.biblioteca, destino.ubicacion);
    setMarcados(null);
    avisar(`${n === 1 ? '1 libro movido' : `${n} libros movidos`} a ${nombre(destino.biblioteca) || '«Sin colocar»'}`);
  });
  const placa = (valor: string, nombre: string, n: number, color?: string) => (
    <button key={valor} className="placa grande" aria-pressed={filtros.biblioteca === valor} style={{ '--color': color ?? 'var(--tinta-2)' } as CSSProperties}
      onClick={() => poner({ biblioteca: valor })}>{nombre}<b>{n}</b></button>
  );

  return (
    <>
      <div className="buscador" role="search">
        <input type="search" placeholder="Buscar en el catálogo" aria-label="Buscar" value={filtros.texto} onChange={(e) => poner({ texto: e.target.value })} />
        <select aria-label="Buscar en" value={filtros.campo} onChange={(e) => poner({ campo: e.target.value as Filtros['campo'] })}>
          {Object.entries(CAMPOS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </div>

      <div className="placas" role="group" aria-label="Biblioteca">
        {placa('', 'Todas', encontrados.length)}
        {bibliotecas.map((b) => placa(b.id, b.nombre, cuenta.get(b.id) ?? 0, b.color))}
        {(nSinColocar > 0 || filtros.biblioteca === SIN_COLOCAR) && placa(SIN_COLOCAR, 'Sin colocar', nSinColocar)}
      </div>

      <div className="barra">
        <select aria-label="Formato" value={filtros.formato} onChange={(e) => poner({ formato: e.target.value as Filtros['formato'] })}>
          <option value="">Físicos y digitales</option><option value="fisico">En papel</option><option value="digital">En digital</option>
        </select>
        <select aria-label="Ordenar por" value={filtros.orden} onChange={(e) => poner({ orden: e.target.value as Filtros['orden'] })}>
          {Object.entries(ORDENES).map(([k, v]) => <option key={k} value={k}>{k === 'reciente' ? v : `Por ${v.toLowerCase()}`}</option>)}
        </select>
        <button className="suave" aria-expanded={masFiltros} onClick={() => setMasFiltros(!masFiltros)}>Más filtros</button>
        <span className="hueco" />
        <div className="vistas" role="group" aria-label="Ver como">
          {Object.entries(VISTAS).map(([k, v]) => (
            <button key={k} className="suave" aria-pressed={filtros.vista === k} onClick={() => poner({ vista: k as Filtros['vista'] })}>{v}</button>
          ))}
        </div>
        <button className="suave" onClick={() => setMarcados(marcados ? null : new Set())}>{marcados ? 'Cancelar selección' : 'Seleccionar'}</button>
      </div>

      {masFiltros && (
        <div className="barra">
          <select aria-label="Idioma" value={filtros.idioma} onChange={(e) => poner({ idioma: e.target.value })}>
            <option value="">Cualquier idioma</option>{distintos(libros.map((l) => l.idioma)).map((x) => <option key={x}>{x}</option>)}
          </select>
          <select aria-label="Tema" value={filtros.tema} onChange={(e) => poner({ tema: e.target.value })}>
            <option value="">Cualquier tema</option>{distintos(libros.flatMap((l) => l.temas)).map((x) => <option key={x}>{x}</option>)}
          </select>
          <input className="anio" inputMode="numeric" placeholder="Desde año" aria-label="Desde el año" value={filtros.desde} onChange={(e) => poner({ desde: e.target.value.replace(/\D/g, '') })} />
          <input className="anio" inputMode="numeric" placeholder="Hasta año" aria-label="Hasta el año" value={filtros.hasta} onChange={(e) => poner({ hasta: e.target.value.replace(/\D/g, '') })} />
          <label className="interruptor"><input type="checkbox" checked={filtros.revisar} onChange={(e) => poner({ revisar: e.target.checked })} /> Edición por comprobar</label>
        </div>
      )}

      {marcados && (
        <div className="barra seleccion">
          <strong>{marcados.size === 1 ? '1 marcado' : `${marcados.size} marcados`}</strong>
          <button className="suave" onClick={() => setMarcados(marcados.size === lista.length ? new Set() : new Set(lista.map((l) => l.id)))}>
            {marcados.size === lista.length ? 'Quitar todos' : `Marcar los ${lista.length}`}</button>
          <span>Mover a</span>
          <SelectorBiblioteca valor={destino.biblioteca} alCambiar={(b) => setDestino((d) => ({ ...d, biblioteca: b }))} />
          <input placeholder="Ubicación (opcional)" aria-label="Ubicación" value={destino.ubicacion} onChange={(e) => setDestino({ ...destino, ubicacion: e.target.value })} />
          <button disabled={!marcados.size} onClick={mover}>Mover</button>
        </div>
      )}

      {completando && <p className="tenue" role="status">Buscando datos y portadas: {completando.pendientes === 1 ? 'queda 1 libro' : `quedan ${completando.pendientes} libros`}</p>}

      {!lista.length && (
        <div className="vacio"><p>Ningún libro coincide con lo que buscas.</p>
          <button onClick={() => { setFiltros({ ...FILTROS_INICIALES, vista: filtros.vista, orden: filtros.orden }); setMasFiltros(false); }}>Quitar filtros</button></div>
      )}

      {filtros.vista === 'estanteria'
        ? <Estanteria libros={lista.slice(0, visibles)} bibliotecas={bibliotecas} biblioteca={filtros.biblioteca} marcados={marcados} marcar={marcar} />
        : <ul className={filtros.vista}>
        {lista.slice(0, visibles).map((l) => {
          const color = bibliotecas.find((b) => b.id === l.biblioteca)?.color ?? 'var(--linea)';
          const interior = (
            <>
              <Cubierta libro={l} />
              <span className="datos">
                <span className="titulo">{l.titulo}</span>
                <span className="autores">{l.autores.join(', ') || 'Autor desconocido'}</span>
                {filtros.vista === 'lista' && <span className="edicion">{[l.editorial, l.anio].filter(Boolean).join(', ')}</span>}
              </span>
              <Sitio libro={l} />
            </>
          );
          return (
            <li key={l.id} style={{ '--color': color } as CSSProperties}>
              {marcados
                ? <label className="fila"><input type="checkbox" checked={marcados.has(l.id)} onChange={() => marcar(l.id)} />{interior}</label>
                : <a className="fila" href={`#/libro/${l.id}`}>{interior}</a>}
              {l.archivo && !marcados && <a className="abrir" href={enlaceArchivo(l)} target="_blank" rel="noreferrer" aria-label={`Abrir ${l.titulo}`}>Abrir {tipoArchivo(l)}</a>}
            </li>
          );
        })}
      </ul>}
      {hayMas && <div ref={final} className="vacio">Cargando más…</div>}
    </>
  );
}
