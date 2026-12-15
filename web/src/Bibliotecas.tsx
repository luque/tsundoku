import { useState } from 'react';
import type { CSSProperties } from 'react';
import type { Biblioteca } from '../../compartido/tipos.ts';
import { api } from './api.ts';
import { useCatalogo } from './contexto.ts';
import { Campo } from './piezas.tsx';

export function Bibliotecas({ verLibros }: { verLibros: (b: string) => void }) {
  const { bibliotecas, libros, intentar, recargar, avisar } = useCatalogo();
  const [nueva, setNueva] = useState({ nombre: '', descripcion: '' });
  const [editando, setEditando] = useState<{ antes: string; b: Biblioteca } | null>(null);
  const hacer = (accion: () => Promise<unknown>, mensaje: string) => intentar(async () => { await accion(); await recargar(); avisar(mensaje); });

  return (
    <>
      <ul className="bibliotecas">
        {bibliotecas.map((b) => {
          const suyos = libros.filter((l) => l.biblioteca === b.nombre);
          const sitios = [...new Set(suyos.map((l) => l.ubicacion).filter(Boolean))];
          if (editando?.antes === b.nombre) {
            const e = editando.b;
            const poner = (c: Partial<Biblioteca>) => setEditando({ ...editando, b: { ...e, ...c } });
            return (
              <li key={b.nombre} style={{ '--color': e.color } as CSSProperties}>
                <form className="campos" onSubmit={async (ev) => { ev.preventDefault(); if (await hacer(() => api.editarBiblioteca(b.nombre, e), 'Biblioteca guardada')) setEditando(null); }}>
                  <Campo etiqueta="Nombre"><input required value={e.nombre} onChange={(x) => poner({ nombre: x.target.value })} /></Campo>
                  <Campo etiqueta="Color"><input type="color" value={e.color} onChange={(x) => poner({ color: x.target.value })} /></Campo>
                  <Campo etiqueta="Descripción" ancho><input value={e.descripcion} onChange={(x) => poner({ descripcion: x.target.value })} /></Campo>
                  <div className="ancho acciones"><button>Guardar</button><button type="button" className="suave" onClick={() => setEditando(null)}>Cancelar</button></div>
                </form>
              </li>
            );
          }
          return (
            <li key={b.nombre} style={{ '--color': b.color } as CSSProperties}>
              <h2>{b.nombre}</h2>
              {b.descripcion && <p>{b.descripcion}</p>}
              <p className="tenue">{suyos.length === 1 ? '1 libro' : `${suyos.length} libros`}{sitios.length > 0 && ` en ${sitios.length === 1 ? '1 ubicación' : `${sitios.length} ubicaciones`}`}</p>
              <div className="acciones">
                {suyos.length > 0 && <button onClick={() => verLibros(b.nombre)}>Ver libros</button>}
                <button className="suave" onClick={() => setEditando({ antes: b.nombre, b })}>Editar</button>
                {!suyos.length && <button className="suave" onClick={() => hacer(() => api.borrarBiblioteca(b.nombre), 'Biblioteca borrada')}>Borrar</button>}
              </div>
            </li>
          );
        })}
      </ul>
      <form className="campos nueva" onSubmit={async (e) => { e.preventDefault(); if (await hacer(() => api.altaBiblioteca(nueva), `«${nueva.nombre}» creada`)) setNueva({ nombre: '', descripcion: '' }); }}>
        <h2 className="ancho">Nueva biblioteca</h2>
        <Campo etiqueta="Nombre"><input required placeholder="Casa Coto" value={nueva.nombre} onChange={(e) => setNueva({ ...nueva, nombre: e.target.value })} /></Campo>
        <Campo etiqueta="Descripción"><input placeholder="Opcional" value={nueva.descripcion} onChange={(e) => setNueva({ ...nueva, descripcion: e.target.value })} /></Campo>
        <div className="ancho acciones"><button>Crear biblioteca</button></div>
      </form>
    </>
  );
}
