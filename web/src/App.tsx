import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Catalogo, EstadoCompletar } from '../../compartido/tipos.ts';
import { Anadir } from './Anadir.tsx';
import { Ajustes } from './Ajustes.tsx';
import { api } from './api.ts';
import { Bibliotecas } from './Bibliotecas.tsx';
import { ContextoCatalogo } from './contexto.ts';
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
  const [catalogo, setCatalogo] = useState<Catalogo | null>(null);
  const [sinConexion, setSinConexion] = useState(false);
  const [fallo, setFallo] = useState('');
  const [aviso, setAviso] = useState<{ mensaje: string; error: boolean } | null>(null);
  // Vive aquí para que la búsqueda siga puesta al volver de una ficha.
  const [filtros, setFiltros] = useState(FILTROS_INICIALES);
  const [completando, setCompletando] = useState<EstadoCompletar | null>(null);
  const [siguiendo, setSiguiendo] = useState(true);
  const temporizador = useRef(0);
  const [seccion, parametro] = useRuta();

  const recargar = useCallback(async () => {
    try {
      const r = await api.catalogo();
      setCatalogo(r.catalogo);
      setSinConexion(r.sinConexion);
      setFallo('');
    } catch (e) {
      setFallo((e as Error).message);
    }
  }, []);

  useEffect(() => {
    recargar();
    // Al volver a la ventana se recogen los cambios hechos en Excel o en otro dispositivo.
    const alVolver = () => { if (document.visibilityState === 'visible') recargar(); };
    document.addEventListener('visibilitychange', alVolver);
    addEventListener('focus', alVolver);
    return () => { document.removeEventListener('visibilitychange', alVolver); removeEventListener('focus', alVolver); };
  }, [recargar]);

  // Los datos y las portadas van llegando solos mientras el servidor los busca, se hayan pedido aquí o en otro dispositivo.
  useEffect(() => {
    if (!siguiendo) return;
    let vivo = true;
    let puestas = 0;
    (async () => {
      while (vivo) {
        const e = await api.estadoCompletar().catch(() => null);
        if (!vivo) return;
        if (e && e.completados !== puestas) { puestas = e.completados; await recargar(); }
        setCompletando(e?.pendientes ? e : null);
        if (!e?.pendientes) { setSiguiendo(false); return; }
        await new Promise((ok) => setTimeout(ok, 2500));
      }
    })();
    return () => { vivo = false; };
  }, [siguiendo, recargar]);
  const seguir = useCallback(() => setSiguiendo(true), []);

  const contexto = useMemo(() => {
    if (!catalogo) return null;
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
    return { ...catalogo, recargar, avisar, intentar, completando, seguir };
  }, [catalogo, recargar, completando, seguir]);

  if (!contexto) {
    return <main className="pantalla-vacia">{fallo ? <><p>{fallo}</p><button onClick={recargar}>Reintentar</button></> : <p>Abriendo el catálogo…</p>}</main>;
  }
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
      {(sinConexion || fallo) && <p className="franja" role="status">{fallo || 'Sin conexión: ves la última copia del catálogo y no se pueden guardar cambios.'}</p>}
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
