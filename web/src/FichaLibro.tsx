import { useState } from 'react';
import type { Libro } from '../../compartido/tipos.ts';
import { api } from './api.ts';
import { useCatalogo } from './contexto.ts';
import { Formulario } from './Formulario.tsx';
import { enlaceArchivo, tipoArchivo } from './piezas.tsx';

export function FichaLibro({ libro }: { libro: Libro }) {
  const { intentar, recargar, avisar } = useCatalogo();
  const [confirmar, setConfirmar] = useState(false);
  const volver = () => { location.hash = '#/libros'; };
  const borrar = () => intentar(async () => {
    await api.borrar(libro.id);
    volver();
    await recargar();
    avisar('Libro borrado');
  });
  return (
    <>
      <div className="barra">
        <a href="#/libros">Volver a los libros</a><span className="hueco" />
        {libro.archivo && <a className="boton" href={enlaceArchivo(libro)} target="_blank" rel="noreferrer">Abrir {tipoArchivo(libro)}</a>}
      </div>
      <Formulario inicial={libro} id={libro.id} textoGuardar="Guardar cambios"
        guardar={async (d) => { await api.editar(libro.id, d); await recargar(); avisar('Cambios guardados'); volver(); }}
        acciones={confirmar
          ? <><button type="button" className="peligro" onClick={borrar}>Sí, borrar del catálogo</button><button type="button" className="suave" onClick={() => setConfirmar(false)}>No borrar</button></>
          : <button type="button" className="suave" onClick={() => setConfirmar(true)}>Borrar libro</button>} />
    </>
  );
}
