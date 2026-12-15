import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Anadir } from './Anadir.tsx';
import { Ajustes } from './Ajustes.tsx';
import { Bibliotecas } from './Bibliotecas.tsx';
import { ContextoCatalogo } from './contexto.ts';
import { datos } from './datos.ts';
import { FichaLibro } from './FichaLibro.tsx';
import { Libros, FILTROS_INICIALES } from './Libros.tsx';

const SECCIONES = [['libros', 'Libros'], ['anadir', 'Añadir'], ['bibliotecas', 'Bibliotecas'], ['ajustes', 'Ajustes']] as const;

function useRuta(): string[] {
  const leer = () => location.hash.replace(/^#\/?/, '') || 'libros';
  const [ruta, setRuta] = useState(leer);
  useEffect(() => {
    const cambio = () => { setRuta(leer()); window.scrollTo(0, 0); };
    addEventListener('hashchange', cambio);
    return () => removeEventListener('hashchange', cambio);
  }, []);
  return ruta.split('/');
}

export function App() {
  const { catalogo, estado } = useSyncExternalStore(datos.suscribir, datos.instantanea);
  const [aviso, setAviso] = useState<{ mensaje: string; error: boolean } | null>(null);
  // Vive aquí para que la búsqueda siga puesta al volver de una ficha.
  const [filtros, setFiltros] = useState(FILTROS_INICIALES);
  const temporizador = useRef(0);
  const [seccion, parametro] = useRuta();
  const recargar = useCallback(() => datos.sincronizar(), []);
  const seguir = useCallback(() => datos.programar(2500), []);
  const completando = estado.completar;

  useEffect(() => { datos.iniciar().catch((e) => setAviso({ mensaje: `No se puede abrir la copia local del catálogo: ${e.message}`, error: true })); }, []);

  const contexto = useMemo(() => {
    const avisar = (mensaje: string, error = false) => {
      clearTimeout(temporizador.current);
      setAviso({ mensaje, error });
      temporizador.current = window.setTimeout(() => setAviso(null), error ? 9000 : 4000);
    };
    const intentar = async (accion: () => Promise<unknown>) => {
      try {
        await accion();
        return true;
      } catch (e) {
        avisar((e as Error).message, true);
        return false;
      }
    };
    datos.alAvisar = (m) => avisar(m, true);
    return { ...catalogo, recargar, avisar, intentar, completando, seguir, estado };
  }, [catalogo, recargar, completando, seguir, estado]);

  if (!estado.listo || (estado.vacio && estado.conectado && !estado.error)) {
    return <main className="pantalla-vacia"><p>Abriendo el catálogo…</p></main>;
  }
  if (estado.vacio) {
    const motivo = estado.error || 'No hay conexión con Tsundoku y este dispositivo aún no tiene una copia del catálogo.';
    return <main className="pantalla-vacia"><p>{motivo}</p><button onClick={recargar}>Reintentar</button></main>;
  }
  const franja = estado.error || (!estado.conectado && (estado.pendientes
    ? 'Sin conexión. Tus cambios están guardados en este dispositivo y se enviarán al volver la conexión.'
    : 'Sin conexión. Puedes seguir consultando y cambiando el catálogo: los cambios se enviarán al volver la conexión.'));
  const libro = seccion === 'libro' ? contexto.libros.find((l) => l.id === parametro) : undefined;

  return (
    <ContextoCatalogo.Provider value={contexto}>
      <header className="cabecera">
        <a className="marca" href="#/libros">Tsundoku</a>
        <nav aria-label="Secciones">
          {SECCIONES.map(([clave, nombre]) => (
            <a key={clave} href={`#/${clave}`} aria-current={seccion === clave || (clave === 'libros' && seccion === 'libro') ? 'page' : undefined}>{nombre}</a>
          ))}
        </nav>
      </header>
      {franja && <p className="franja" role="status">{franja}</p>}
      <main>
        {seccion === 'anadir' ? <Anadir />
          : seccion === 'bibliotecas' ? <Bibliotecas verLibros={(b) => { setFiltros({ ...FILTROS_INICIALES, biblioteca: b }); location.hash = '#/libros'; }} />
          : seccion === 'ajustes' ? <Ajustes />
          : seccion === 'libro' ? (libro ? <FichaLibro key={libro.id} libro={libro} /> : <div className="vacio"><p>Ese libro ya no está en el catálogo.</p><a className="boton" href="#/libros">Ver todos los libros</a></div>)
          : <Libros filtros={filtros} setFiltros={setFiltros} />}
      </main>
      <div aria-live="polite">{aviso && <p className={`aviso ${aviso.error ? 'error' : ''}`} onClick={() => setAviso(null)}>{aviso.mensaje}</p>}</div>
    </ContextoCatalogo.Provider>
  );
}
