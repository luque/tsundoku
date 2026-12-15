import { useEffect, useState } from 'react';
import { mismoLibro, normalizarIsbn } from '../../compartido/libros.ts';
import { LIBRO_VACIO } from '../../compartido/tipos.ts';
import type { ArchivoDigital, Candidato, DatosLibro } from '../../compartido/tipos.ts';
import { api, ErrorConexion, prepararFoto } from './api.ts';
import { isbnsEnFoto } from './codigos.ts';
import { useCatalogo } from './contexto.ts';
import { datos } from './datos.ts';
import type { Intencion } from './datos.ts';
import { Formulario } from './Formulario.tsx';
import { Campo, SelectorBiblioteca } from './piezas.tsx';

const MODOS = { estanteria: 'Estantería', libro: 'Un libro', digital: 'Digitales' } as const;
type Modo = keyof typeof MODOS;

const aDatos = (c: Candidato, resto: Partial<DatosLibro> = {}): DatosLibro => {
  const { confianza: _, ...datos } = c;
  return { ...LIBRO_VACIO, ...datos, ...resto };
};

export function Anadir() {
  const [modo, setModo] = useState<Modo>('estanteria');
  return (
    <>
      <div className="pestanas" role="group" aria-label="Qué quieres añadir">
        {(Object.keys(MODOS) as Modo[]).map((m) => <button key={m} aria-pressed={modo === m} onClick={() => setModo(m)}>{MODOS[m]}</button>)}
      </div>
      {modo === 'estanteria' ? <Estanteria /> : modo === 'libro' ? <UnLibro /> : <Digitales />}
    </>
  );
}

function BotonFoto({ texto, varias, ocupado, alElegir }: { texto: string; varias?: boolean; ocupado: boolean; alElegir: (f: File[]) => void }) {
  return (
    <label className={`boton foto ${ocupado ? 'ocupado' : ''}`}>{texto}
      <input type="file" accept="image/*" multiple={varias} disabled={ocupado} onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ''; if (f.length) alElegir(f); }} />
    </label>
  );
}

/** Los segundos que pasan: una foto llena de lomos tarda, y sin esto parece colgado. */
function Espera({ texto }: { texto: string }) {
  const [s, setS] = useState(0);
  useEffect(() => { const t = setInterval(() => setS((x) => x + 1), 1000); return () => clearInterval(t); }, []);
  return <p className="espera" role="status">{texto}<span aria-hidden="true"> {s} s</span></p>;
}

/** Última biblioteca usada (su ID): al catalogar se suele estar un buen rato en la misma. */
function useDestino() {
  const { bibliotecas } = useCatalogo();
  const [b, setB] = useState(() => localStorage.getItem('biblioteca') ?? '');
  const biblioteca = bibliotecas.some((x) => x.id === b) ? b : '';
  return [biblioteca, (x: string) => { localStorage.setItem('biblioteca', x); setB(x); }] as const;
}

const nombreDe = (bibliotecas: { id: string; nombre: string }[], id: string) => bibliotecas.find((b) => b.id === id)?.nombre ?? '';

/** Fotos e ISBN guardados sin conexión, de los tipos pedidos. */
function useIntenciones(tipos: Intencion['tipo'][]) {
  const { estado } = useCatalogo();
  const [lista, setLista] = useState<Intencion[]>([]);
  const clave = tipos.join();
  useEffect(() => { datos.intenciones().then((l) => setLista(l.filter((i) => tipos.includes(i.tipo))), () => {}); }, [estado.intenciones, clave]);
  return lista;
}

const ahora = () => new Date().toISOString();

interface Propuesta { clave: number; elegido: boolean; datos: Candidato }
let siguiente = 0;

function Estanteria() {
  const { libros, bibliotecas, intentar, avisar, seguir, estado } = useCatalogo();
  const guardadas = useIntenciones(['estanteria']);
  const [biblioteca, setBiblioteca] = useDestino();
  const [ubicacion, setUbicacion] = useState('');
  const [progreso, setProgreso] = useState('');
  const [guardando, setGuardando] = useState(false);
  const [fotos, setFotos] = useState<string[]>([]);
  const [avisos, setAvisos] = useState<string[]>([]);
  const [propuestas, setPropuestas] = useState<Propuesta[]>([]);
  const yaEsta = (c: Candidato) => c.titulo && libros.find((l) => mismoLibro(l, c));

  const analizar = async (fuentes: { archivo?: File; guardada?: Intencion }[]) => {
    setAvisos([]);
    for (const [i, { archivo, guardada }] of fuentes.entries()) {
      setProgreso(fuentes.length > 1 ? `Leyendo los lomos de la foto ${i + 1} de ${fuentes.length}…` : 'Leyendo los lomos…');
      await intentar(async () => {
        const foto = guardada?.foto ?? await prepararFoto(archivo!);
        let r;
        try {
          r = await api.reconocer('estanteria', foto);
        } catch (e) {
          if (!(e instanceof ErrorConexion) || guardada) throw e;
          await datos.guardarIntencion({ tipo: 'estanteria', foto, fecha: ahora() });
          setAvisos((a) => [...a, 'Sin conexión: la foto se ha guardado en este dispositivo para leerla cuando vuelva la conexión.']);
          return;
        }
        if (guardada) await datos.borrarIntencion(guardada.id!);
        setFotos((f) => [...f, URL.createObjectURL(foto)]);
        // Dos fotos seguidas de un estante suelen solaparse: lo repetido llega desmarcado.
        setPropuestas((p) => [...p, ...r.candidatos.map((datos) => ({
          clave: siguiente++, datos, elegido: datos.confianza !== 'baja' && !yaEsta(datos) && !p.some((x) => mismoLibro(x.datos as DatosLibro, datos)),
        }))]);
        if (r.aviso) setAvisos((a) => [...a, r.aviso!]);
        if (!r.candidatos.length) setAvisos((a) => [...a, 'No se ha reconocido ningún libro. Acércate más o busca mejor luz.']);
      });
    }
    setProgreso('');
  };
  const vaciar = () => { fotos.forEach((f) => URL.revokeObjectURL(f)); setFotos([]); setPropuestas([]); setAvisos([]); };
  const cambiar = (clave: number, c: Partial<Candidato>) => setPropuestas((p) => p.map((x) => (x.clave === clave ? { ...x, datos: { ...x.datos, ...c } } : x)));
  const elegidos = propuestas.filter((p) => p.elegido && p.datos.titulo.trim());
  const guardar = async () => {
    setGuardando(true);
    await intentar(async () => {
      const nuevos = await api.alta(elegidos.map((p) => aDatos(p.datos, { biblioteca, ubicacion })));
      vaciar();
      seguir();
      avisar(`${nuevos.length === 1 ? '1 libro añadido' : `${nuevos.length} libros añadidos`}${biblioteca ? ` a ${nombreDe(bibliotecas, biblioteca)}` : ''}`);
    });
    setGuardando(false);
  };

  return (
    <section>
      <p className="intro">Haz una foto a cada balda, de frente y con los lomos legibles. Antes de guardar podrás corregir la lista.</p>
      <div className="campos">
        <Campo etiqueta="Biblioteca"><SelectorBiblioteca valor={biblioteca} alCambiar={setBiblioteca} /></Campo>
        <Campo etiqueta="Ubicación"><input placeholder="Salón, estante 3" value={ubicacion} onChange={(e) => setUbicacion(e.target.value)} /></Campo>
      </div>
      <BotonFoto varias texto={propuestas.length ? 'Añadir otra foto' : 'Hacer o elegir fotos'} ocupado={!!progreso || guardando} alElegir={(f) => analizar(f.map((archivo) => ({ archivo })))} />
      {guardadas.length > 0 && <p className="nota">{guardadas.length === 1 ? 'Hay 1 foto guardada' : `Hay ${guardadas.length} fotos guardadas`} sin conexión.{' '}
        <button className="suave" disabled={!!progreso || guardando || !estado.conectado} onClick={() => analizar(guardadas.map((guardada) => ({ guardada })))}>
          {estado.conectado ? 'Leerlas ahora' : 'Se podrán leer al volver la conexión'}</button></p>}
      {progreso && <Espera key={progreso} texto={progreso} />}
      {avisos.map((a, i) => <p className="nota" key={i}>{a}</p>)}
      {fotos.length > 0 && <div className="fotos">{fotos.map((f) => <a key={f} href={f} target="_blank" rel="noreferrer"><img src={f} alt="Foto de la estantería" /></a>)}</div>}
      {propuestas.length > 0 && <>
        <ul className="propuestas">
          {propuestas.map((p) => {
            const igual = yaEsta(p.datos);
            return (
              <li key={p.clave} className={p.elegido ? '' : 'descartada'}>
                <input type="checkbox" checked={p.elegido} aria-label={`Añadir ${p.datos.titulo}`} onChange={(e) => setPropuestas((x) => x.map((y) => (y.clave === p.clave ? { ...y, elegido: e.target.checked } : y)))} />
                <input aria-label="Título" value={p.datos.titulo} onChange={(e) => cambiar(p.clave, { titulo: e.target.value })} />
                <input aria-label="Autores" placeholder="Autor" value={p.datos.autores.join('; ')} onChange={(e) => cambiar(p.clave, { autores: e.target.value.split('; ') })} />
                {igual ? <small>Ya lo tienes{igual.biblioteca ? ` en ${nombreDe(bibliotecas, igual.biblioteca)}` : ''}</small>
                  : p.datos.confianza !== 'alta' ? <small>{p.datos.confianza === 'baja' ? 'Lectura dudosa' : 'Conviene revisarlo'}</small> : null}
              </li>
            );
          })}
        </ul>
        <div className="acciones fijas">
          <button disabled={!elegidos.length || guardando || !!progreso} onClick={guardar}>{elegidos.length === 1 ? 'Añadir 1 libro' : `Añadir ${elegidos.length} libros`}</button>
          <button className="suave" disabled={guardando || !!progreso} onClick={vaciar}>Descartar todo</button>
        </div>
      </>}
    </section>
  );
}

function UnLibro() {
  const { intentar, avisar, seguir, estado } = useCatalogo();
  const guardados = useIntenciones(['libro', 'isbn']);
  const [biblioteca, setBiblioteca] = useDestino();
  const [isbn, setIsbn] = useState('');
  const [ocupado, setOcupado] = useState('');
  const [aviso, setAviso] = useState('');
  const [pendientes, setPendientes] = useState<Candidato[]>([]);
  // Cambiar la clave reinicia el formulario con los datos del siguiente libro.
  const [turno, setTurno] = useState(0);
  const cargar = (c: Candidato[]) => { setPendientes(c); setTurno((t) => t + 1); };

  const conFoto = async ([archivo]: File[]) => {
    setAviso('');
    setOcupado('Buscando el código de barras o leyendo la portada…');
    await intentar(async () => {
      const foto = await prepararFoto(archivo);
      let r;
      try {
        r = await api.reconocer('libro', foto);
      } catch (e) {
        if (!(e instanceof ErrorConexion)) throw e;
        // Sin conexión: el código de barras se lee aquí y los datos se buscan después.
        const isbns = await isbnsEnFoto(foto).catch((e) => { console.warn('No se ha podido leer el código de barras', e); return []; });
        if (isbns.length) {
          for (const isbn of isbns) await datos.guardarIntencion({ tipo: 'isbn', isbn, fecha: ahora() });
          setAviso(`Sin conexión. Se ha leído el ISBN ${isbns.join(', ')} y se ha guardado: sus datos se buscarán cuando vuelva la conexión.`);
        } else {
          await datos.guardarIntencion({ tipo: 'libro', foto, fecha: ahora() });
          setAviso('Sin conexión y sin un código de barras legible: la foto se ha guardado para leerla cuando vuelva la conexión.');
        }
        return;
      }
      cargar(r.candidatos);
      setAviso(r.aviso ?? (r.candidatos.length ? '' : 'No se ha reconocido el libro. Prueba con otra foto o escribe los datos.'));
    });
    setOcupado('');
  };
  /** Busca los datos de lo guardado sin conexión y lo pone en cola para revisarlo. */
  const buscarGuardados = async () => {
    setAviso('');
    setOcupado('Buscando los libros guardados…');
    const encontrados: Candidato[] = [];
    for (const g of guardados) {
      await intentar(async () => {
        if (g.tipo === 'isbn') {
          const r = await api.porIsbn(g.isbn!);
          encontrados.push(...(r.length ? r : [{ titulo: '', autores: [], isbn: g.isbn! }]));
        } else encontrados.push(...(await api.reconocer('libro', g.foto!)).candidatos);
        await datos.borrarIntencion(g.id!);
      });
    }
    if (encontrados.length) cargar([...pendientes, ...encontrados]);
    setOcupado('');
  };
  const conIsbn = async () => {
    setAviso('');
    setOcupado('Buscando el ISBN…');
    await intentar(async () => {
      let r;
      try {
        r = await api.porIsbn(isbn);
      } catch (e) {
        const valido = normalizarIsbn(isbn);
        if (!(e instanceof ErrorConexion) || !valido) throw e;
        await datos.guardarIntencion({ tipo: 'isbn', isbn: valido, fecha: ahora() });
        setAviso('Sin conexión: el ISBN se ha guardado y sus datos se buscarán cuando vuelva la conexión.');
        setIsbn('');
        return;
      }
      cargar(r.length ? r : [{ titulo: '', autores: [], isbn: normalizarIsbn(isbn) ?? isbn }]);
      if (!r.length) setAviso('Ningún catálogo conoce ese ISBN. Completa los datos o haz una foto de la portada.');
      setIsbn('');
    });
    setOcupado('');
  };

  return (
    <section>
      <p className="intro">Lo más fiable es fotografiar el código de barras de la contracubierta. Si no tiene, sirve la portada.</p>
      <div className="barra entradas">
        <BotonFoto texto="Hacer o elegir una foto" ocupado={!!ocupado} alElegir={conFoto} />
        <form className="junto" onSubmit={(e) => { e.preventDefault(); conIsbn(); }}>
          <input inputMode="numeric" placeholder="o escribe el ISBN" aria-label="ISBN" value={isbn} onChange={(e) => setIsbn(e.target.value)} />
          <button className="suave" disabled={!!ocupado || !isbn.trim()}>Buscar</button>
        </form>
      </div>
      {ocupado && <Espera key={ocupado} texto={ocupado} />}
      {aviso && <p className="nota">{aviso}</p>}
      {guardados.length > 0 && <p className="nota">{guardados.length === 1 ? 'Hay 1 libro guardado' : `Hay ${guardados.length} libros guardados`} sin conexión, pendientes de buscar sus datos.{' '}
        <button className="suave" disabled={!!ocupado || !estado.conectado} onClick={buscarGuardados}>
          {estado.conectado ? 'Buscarlos ahora' : 'Se podrán buscar al volver la conexión'}</button></p>}
      {pendientes.length > 1 && <p className="nota">La foto tiene {pendientes.length} libros. Guarda este y aparecerá el siguiente.</p>}
      <Formulario key={turno} inicial={aDatos(pendientes[0] ?? { titulo: '', autores: [] }, { biblioteca })} textoGuardar="Añadir libro"
        guardar={async (d) => {
          await api.alta([d]);
          setBiblioteca(d.formato === 'Digital' ? biblioteca : d.biblioteca);
          seguir();
          avisar(`«${d.titulo}» añadido`);
          setAviso('');
          cargar(pendientes.slice(1));
          window.scrollTo(0, 0);
        }} />
    </section>
  );
}

/** «García Márquez - Cien años de soledad.pdf» → título y autor editables. */
function desdeNombre(ruta: string): Candidato {
  const nombre = ruta.split('/').pop()!.replace(/\.[^.]+$/, '').replace(/_/g, ' ').trim();
  const [autor, ...resto] = nombre.split(/\s+[-–—]\s+/);
  return resto.length ? { titulo: resto.join(' - '), autores: [autor] } : { titulo: nombre, autores: [] };
}

function Digitales() {
  const { intentar, recargar, avisar, seguir } = useCatalogo();
  const [archivos, setArchivos] = useState<(ArchivoDigital & { elegido: boolean; datos: Candidato })[] | null>(null);
  const [error, setError] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const cargar = () => api.digitales().then(
    (a) => { setArchivos(a.map((x) => ({ ...x, elegido: false, datos: desdeNombre(x.ruta) }))); setError(''); },
    (e) => { setArchivos(null); setError(e.message); });
  useEffect(() => { cargar(); }, []);

  const subir = async (lista: File[]) => {
    setOcupado(true);
    for (const f of lista) await intentar(() => api.subirDigital(f));
    await cargar();
    setOcupado(false);
  };
  const cambiar = (ruta: string, c: object) => setArchivos((a) => a!.map((x) => (x.ruta === ruta ? { ...x, ...c } : x)));
  const elegidos = archivos?.filter((a) => a.elegido && a.datos.titulo.trim()) ?? [];
  const guardar = async () => {
    setOcupado(true);
    await intentar(async () => {
      for (let i = 0; i < elegidos.length; i += 500) {
        await api.alta(elegidos.slice(i, i + 500).map((a) => aDatos(a.datos, { formato: 'Digital', archivo: a.ruta })));
      }
      // La lista de archivos sin catalogar la calcula el servidor: antes tiene que recibir las altas.
      await recargar();
      await cargar();
      seguir();
      avisar(elegidos.length === 1 ? '1 libro digital añadido' : `${elegidos.length} libros digitales añadidos`);
    });
    setOcupado(false);
  };

  if (error) return <section><p className="nota">{error}</p><div className="acciones"><button onClick={cargar}>Reintentar</button><a className="boton suave" href="#/ajustes">Cambiar la carpeta</a></div></section>;
  if (!archivos) return <Espera texto="Revisando la carpeta de digitales…" />;
  return (
    <section>
      <p className="intro">Archivos de la carpeta de digitales que aún no están en el catálogo. Si ya tienes el libro en papel, abre su ficha y cambia el formato a «Físico y digital».</p>
      <div className="barra">
        <label className={`boton foto ${ocupado ? 'ocupado' : ''}`}>Subir archivos
          <input type="file" multiple accept=".pdf,.epub,.mobi,.azw3,.djvu,.cbz,.cbr" disabled={ocupado} onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ''; subir(f); }} /></label>
        {archivos.length > 0 && <button className="suave" onClick={() => { const todos = archivos.every((a) => a.elegido); setArchivos(archivos.map((a) => ({ ...a, elegido: !todos }))); }}>
          {archivos.every((a) => a.elegido) ? 'Quitar todos' : `Marcar los ${archivos.length}`}</button>}
      </div>
      {!archivos.length && <div className="vacio"><p>No queda ningún archivo por catalogar.</p></div>}
      <ul className="propuestas">
        {archivos.map((a) => (
          <li key={a.ruta} className={a.elegido ? '' : 'descartada'}>
            <input type="checkbox" checked={a.elegido} aria-label={`Añadir ${a.ruta}`} onChange={(e) => cambiar(a.ruta, { elegido: e.target.checked })} />
            <input aria-label="Título" value={a.datos.titulo} onChange={(e) => cambiar(a.ruta, { datos: { ...a.datos, titulo: e.target.value }, elegido: true })} />
            <input aria-label="Autores" placeholder="Autor" value={a.datos.autores.join('; ')} onChange={(e) => cambiar(a.ruta, { datos: { ...a.datos, autores: e.target.value.split('; ') }, elegido: true })} />
            <small>{a.ruta}</small>
          </li>
        ))}
      </ul>
      {archivos.length > 0 && <div className="acciones fijas"><button disabled={!elegidos.length || ocupado} onClick={guardar}>{elegidos.length === 1 ? 'Añadir 1 libro' : `Añadir ${elegidos.length} libros`}</button></div>}
    </section>
  );
}
