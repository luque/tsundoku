import { useEffect, useMemo, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { mismoLibro, normalizarIsbn, separar } from '../../compartido/libros.ts';
import { FORMATOS } from '../../compartido/tipos.ts';
import type { ArchivoDigital, Candidato, DatosLibro } from '../../compartido/tipos.ts';
import { api } from './api.ts';
import { useCatalogo } from './contexto.ts';
import { Campo, Cubierta, SelectorBiblioteca } from './piezas.tsx';
import { ElegirPortada } from './ElegirPortada.tsx';

interface Props {
  inicial: DatosLibro;
  /** Al editar, para no avisar de que el libro se parece a sí mismo. */
  id?: string;
  textoGuardar: string;
  guardar: (d: DatosLibro) => Promise<void>;
  acciones?: ReactNode;
}

export function Formulario({ inicial, id, textoGuardar, guardar, acciones }: Props) {
  const { libros, bibliotecas, intentar, avisar } = useCatalogo();
  const [d, setD] = useState(inicial);
  // Las listas se editan como texto: partirlas a cada tecla impediría escribir el «;».
  const [autores, setAutores] = useState(inicial.autores.join('; '));
  const [temas, setTemas] = useState(inicial.temas.join('; '));
  const [ocupado, setOcupado] = useState(false);
  const [fichas, setFichas] = useState<(Candidato & { detalle?: string })[] | null>(null);
  const [archivos, setArchivos] = useState<ArchivoDigital[]>([]);
  const poner = (c: Partial<DatosLibro>) => setD((x) => ({ ...x, ...c }));
  const texto = (k: 'titulo' | 'subtitulo' | 'editorial' | 'anio' | 'idioma' | 'ubicacion' | 'archivo') =>
    ({ value: d[k], onChange: (e: { target: { value: string } }) => poner({ [k]: e.target.value }) });

  const digital = d.formato !== 'Físico';
  // Si el NAS no responde se puede seguir escribiendo la ruta a mano.
  useEffect(() => { if (digital) api.digitales().then(setArchivos, () => {}); }, [digital]);

  const completo: DatosLibro = { ...d, autores: separar(autores), temas: separar(temas) };
  const repetido = useMemo(() => d.titulo && libros.find((l) => l.id !== id && mismoLibro(l, { titulo: d.titulo, autores: separar(autores), isbn: normalizarIsbn(d.isbn) ?? '' })),
    [libros, id, d.titulo, d.isbn, autores]);

  const [queBusca, setQueBusca] = useState<'isbn' | 'edicion'>('isbn');
  const buscar = async (porIsbn: boolean) => {
    setQueBusca(porIsbn ? 'isbn' : 'edicion');
    setOcupado(true);
    await intentar(async () => {
      const r = porIsbn ? await api.porIsbn(d.isbn) : await api.ediciones(completo);
      setFichas(r);
      if (!r.length) avisar('Ningún catálogo tiene ese libro. Rellena los datos a mano.');
    });
    setOcupado(false);
  };
  /** Rellena con la ficha elegida; lo que la ficha no trae se queda como estaba. */
  const aplicar = (c: Candidato) => {
    const { isbn, editorial, anio, idioma, portada } = c;
    const lleno = (x: object) => Object.fromEntries(Object.entries(x).filter(([, v]) => v));
    // Al elegir edición se respeta el título que ya hay: en los catálogos suele venir peor escrito.
    poner({ ...lleno({ isbn, editorial, anio, idioma, portada }), ...(queBusca === 'isbn' && lleno({ titulo: c.titulo, subtitulo: c.subtitulo })), revisar: '' });
    const { autores: a, temas: t } = c;
    if (a.length && (queBusca === 'isbn' || !autores.trim())) setAutores(a.join('; '));
    if (t?.length && !temas.trim()) setTemas(t.join('; '));
    setFichas(null);
  };
  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    setOcupado(true);
    await intentar(() => guardar(completo));
    setOcupado(false);
  };
  const subir = async (f?: File) => {
    if (!f) return;
    setOcupado(true);
    await intentar(async () => { poner({ archivo: (await api.subirDigital(f)).ruta }); avisar('Archivo guardado en la carpeta de digitales'); });
    setOcupado(false);
  };

  return (
    <form className="formulario" onSubmit={enviar}>
      <ElegirPortada libro={completo} alCambiar={(portada) => poner({ portada })} />
      <div className="campos">
        <Campo etiqueta="Título" ancho><input required {...texto('titulo')} /></Campo>
        <Campo etiqueta="Subtítulo" ancho><input {...texto('subtitulo')} /></Campo>
        <Campo etiqueta="Autores" ancho ayuda="Si hay varios, sepáralos con punto y coma"><input value={autores} onChange={(e) => setAutores(e.target.value)} /></Campo>
        <Campo etiqueta="ISBN"><input inputMode="numeric" value={d.isbn} onChange={(e) => poner({ isbn: e.target.value, revisar: '' })} /></Campo>
        <div className="campo abajo"><div className="junto">
          <button type="button" className="suave" disabled={ocupado || !d.isbn.trim()} onClick={() => buscar(true)}>Buscar por ISBN</button>
          <button type="button" className="suave" disabled={ocupado || !d.titulo.trim()} onClick={() => buscar(false)}>Ver ediciones</button>
        </div></div>

        {d.revisar && <p className="ancho nota">El ISBN y el año se han deducido por el título y la editorial: puede haber otra edición igual. Compáralo con tu ejemplar.{' '}
          <button type="button" className="suave" onClick={() => poner({ revisar: '' })}>Es correcto</button></p>}
        {fichas && fichas.length > 0 && (
          <div className="ancho fichas">
            {fichas.map((c, i) => (
              <button type="button" key={i} onClick={() => aplicar(c)}>
                <Cubierta libro={{ portada: '', ...c }} />
                <span><b>{c.titulo}</b><br />{c.autores.join(', ')}<br />{[c.editorial, c.anio].filter(Boolean).join(', ')}{c.detalle && <><br />{c.detalle}</>}{c.isbn && <><br />{c.isbn}</>}</span>
              </button>
            ))}
            <button type="button" className="suave" onClick={() => setFichas(null)}>Ninguna de estas</button>
          </div>
        )}
        {repetido && <p className="ancho nota">Ya tienes este libro{repetido.biblioteca ? ` en ${bibliotecas.find((b) => b.id === repetido.biblioteca)?.nombre ?? ''}` : ''}: <a href={`#/libro/${repetido.id}`}>{repetido.titulo}</a>. Si es otro ejemplar, guárdalo igualmente.</p>}

        <Campo etiqueta="Editorial"><input {...texto('editorial')} /></Campo>
        <Campo etiqueta="Año"><input inputMode="numeric" {...texto('anio')} /></Campo>
        <Campo etiqueta="Idioma"><input list="idiomas" {...texto('idioma')} /></Campo>
        <datalist id="idiomas">{[...new Set(['Español', 'Inglés', ...libros.map((l) => l.idioma)])].filter(Boolean).map((i) => <option key={i} value={i} />)}</datalist>
        <Campo etiqueta="Temas"><input value={temas} placeholder="Novela; Historia" onChange={(e) => setTemas(e.target.value)} /></Campo>

        <Campo etiqueta="Formato"><select value={d.formato} onChange={(e) => poner({ formato: e.target.value as DatosLibro['formato'] })}>{FORMATOS.map((f) => <option key={f}>{f}</option>)}</select></Campo>
        {d.formato !== 'Digital' && <>
          <Campo etiqueta="Biblioteca"><SelectorBiblioteca valor={d.biblioteca} alCambiar={(b) => poner({ biblioteca: b })} /></Campo>
          <Campo etiqueta="Ubicación" ancho><input placeholder="Salón, estante 3" {...texto('ubicacion')} /></Campo>
        </>}
        {digital && <>
          <Campo etiqueta="Archivo" ancho ayuda="Ruta dentro de la carpeta de digitales, o una dirección web. Puedes dejarlo en blanco y ponerlo más adelante.">
            <input list="archivos" placeholder="Novela/Cien años de soledad.pdf" {...texto('archivo')} /></Campo>
          <datalist id="archivos">{archivos.slice(0, 500).map((a) => <option key={a.ruta} value={a.ruta} />)}</datalist>
          <Campo etiqueta="O súbelo desde este equipo" ancho><input type="file" accept=".pdf,.epub,.mobi,.azw3,.djvu,.cbz,.cbr" disabled={ocupado} onChange={(e) => subir(e.target.files?.[0])} /></Campo>
        </>}
        <Campo etiqueta="Notas" ancho><textarea rows={3} value={d.notas} onChange={(e) => poner({ notas: e.target.value })} /></Campo>
        <div className="ancho acciones"><button disabled={ocupado}>{textoGuardar}</button>{acciones}</div>
      </div>
    </form>
  );
}
