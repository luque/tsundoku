import { useState } from 'react';
import type { DatosLibro, OpcionPortada } from '../../compartido/tipos.ts';
import { api, prepararFoto } from './api.ts';
import { useCatalogo } from './contexto.ts';
import { Campo, Cubierta } from './piezas.tsx';

/** Lado mayor de una portada hecha con la cámara. */
const LADO = 1000;

export function ElegirPortada({ libro, alCambiar }: { libro: DatosLibro; alCambiar: (portada: string) => void }) {
  const { intentar } = useCatalogo();
  const [abierto, setAbierto] = useState(false);
  const [opciones, setOpciones] = useState<OpcionPortada[] | null>(null);
  const [ocupado, setOcupado] = useState('');
  const [url, setUrl] = useState('');
  const hacer = async (texto: string, accion: () => Promise<unknown>) => { setOcupado(texto); await intentar(accion); setOcupado(''); };
  const poner = (portada: string) => { alCambiar(portada); setAbierto(false); setUrl(''); };

  const abrir = () => {
    setAbierto(true);
    setOpciones(null);
    if (libro.titulo.trim()) hacer('Buscando portadas…', async () => setOpciones(await api.portadas.opciones({ titulo: libro.titulo, autor: libro.autores[0] ?? '', isbn: libro.isbn })));
  };
  const elegir = (o: OpcionPortada) => hacer('Guardando la portada…', async () => poner((await api.portadas.descargar(o.url)).portada));
  const conFoto = (f?: File) => f && hacer('Guardando la foto…', async () => poner((await api.portadas.subir(await prepararFoto(f, LADO))).portada));

  return (
    <div className="lateral">
      <Cubierta libro={libro} />
      <button type="button" className="suave" aria-expanded={abierto} onClick={() => (abierto ? setAbierto(false) : abrir())}>
        {abierto ? 'Cerrar' : libro.portada ? 'Cambiar portada' : 'Poner portada'}</button>
      {abierto && (
        <div className="elegir-portada">
          {ocupado && <p role="status">{ocupado}</p>}
          {opciones?.length === 0 && <p>No hay portadas de este libro en los catálogos. Hazle una foto o pega la dirección de una imagen.</p>}
          {opciones && opciones.length > 0 && (
            <div className="opciones">
              {opciones.map((o) => (
                <button type="button" key={o.url} disabled={!!ocupado} title={`${o.titulo} (${o.fuente})`} onClick={() => elegir(o)}>
                  <img src={o.url} alt={`${o.titulo}, ${o.autores.join(', ')}`} referrerPolicy="no-referrer" onError={() => setOpciones((x) => x!.filter((y) => y.url !== o.url))} />
                  <small>{o.titulo}</small>
                </button>
              ))}
            </div>
          )}
          <label className={`boton suave foto ${ocupado ? 'ocupado' : ''}`}>Usar una foto
            <input type="file" accept="image/*" disabled={!!ocupado} onChange={(e) => { conFoto(e.target.files?.[0]); e.target.value = ''; }} /></label>
          <Campo etiqueta="O pega la dirección de una imagen">
            <input type="url" placeholder="https://…" value={url} onChange={(e) => setUrl(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (/^https?:\/\//i.test(url)) poner(url.trim()); } }} /></Campo>
          <div className="acciones">
            <button type="button" className="suave" disabled={!/^https?:\/\//i.test(url)} onClick={() => poner(url.trim())}>Usar dirección</button>
            {libro.portada && <button type="button" className="suave" onClick={() => poner('')}>Quitar portada</button>}
          </div>
        </div>
      )}
    </div>
  );
}
