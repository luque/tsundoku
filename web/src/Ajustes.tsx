import { useEffect, useState } from 'react';
import type { Ajustes as Datos } from '../../compartido/tipos.ts';
import { api } from './api.ts';
import { useCatalogo } from './contexto.ts';
import { Campo } from './piezas.tsx';

/** Las direcciones de Tailscale van de 100.64.0.0 a 100.127.255.255. */
const esTailscale = (d: string) => /^http:\/\/100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(d);

export function Ajustes() {
  const { intentar, avisar, libros, completando, seguir, recargar } = useCatalogo();
  const [a, setA] = useState<Datos | null>(null);
  const [cambios, setCambios] = useState<{ claveClaude?: string; claveGoogle?: string; contrasena?: string; carpetaDigitales?: string; accesoRed?: boolean }>({});
  useEffect(() => { intentar(async () => setA(await api.ajustes())); }, []);
  const incompletos = libros.filter((l) => !l.portada || !l.isbn || !l.anio || !l.temas.length).length;
  const [pidiendo, setPidiendo] = useState(false);
  const completar = async () => {
    setPidiendo(true);
    await intentar(async () => { await api.completar(); seguir(); await recargar(); });
    setPidiendo(false);
  };
  if (!a) return <p className="espera">Leyendo los ajustes…</p>;

  const secreto = (k: 'claveClaude' | 'claveGoogle' | 'contrasena', puesta: boolean) => ({
    type: 'password', autoComplete: 'new-password', disabled: !a.editable, value: cambios[k] ?? '',
    placeholder: puesta ? 'Guardada. Escribe otra para cambiarla' : 'Sin poner',
    onChange: (e: { target: { value: string } }) => setCambios({ ...cambios, [k]: e.target.value || undefined }),
  });
  const guardar = () => intentar(async () => {
    const red = cambios.accesoRed !== undefined && cambios.accesoRed !== a.accesoRed;
    setA(await api.guardarAjustes(cambios));
    setCambios({});
    avisar(red ? 'Guardado. Cierra y abre Tsundoku para aplicar el acceso desde la red.' : 'Ajustes guardados');
  });
  const red = cambios.accesoRed ?? a.accesoRed;

  return (
    <form className="ajustes" onSubmit={(e) => { e.preventDefault(); guardar(); }}>
      {!a.editable && <p className="nota">Los ajustes solo se cambian desde el equipo donde corre Tsundoku, o poniéndole antes una contraseña.</p>}

      <h2>Reconocer fotos</h2>
      <p>Los códigos de barras se leen sin clave. Para leer portadas y estanterías, la foto se envía a Claude, de Anthropic, y cada una tiene un pequeño coste.</p>
      <Campo etiqueta="Clave de la API de Claude" ayuda="Se crea en platform.claude.com. Se guarda solo en este equipo."><input {...secreto('claveClaude', a.tieneClaveClaude)} /></Campo>
      <Campo etiqueta="Clave de Google Books (opcional)" ayuda="Los datos salen de Open Library. Con esta clave gratuita se encuentran más ediciones."><input {...secreto('claveGoogle', a.tieneClaveGoogle)} /></Campo>

      <h2>Completar el catálogo</h2>
      <p>Al añadir libros se buscan solos el ISBN, el año y la portada. Para deducir el ISBN hace falta la editorial, así que compensa que se vea en la foto o escribirla después.</p>
      <p>{incompletos === 0 ? 'Todos tus libros están completos.' : incompletos === 1 ? 'A 1 libro le falta algún dato.' : `A ${incompletos} libros les falta algún dato.`}{a.tieneClaveClaude && ' Los temas que falten los pone Claude, por menos de un céntimo por libro.'}</p>
      <div className="acciones"><button type="button" className="suave" disabled={!incompletos || !!completando || pidiendo} onClick={completar}>
        {completando ? `Buscando… quedan ${completando.pendientes}` : pidiendo ? 'Buscando…' : 'Completar los que faltan'}</button></div>

      <h2>Libros digitales</h2>
      <Campo etiqueta="Carpeta de digitales" ayuda="Cuando tengas el NAS, copia allí los archivos con las mismas subcarpetas y pon aquí la ruta donde esté montado: los libros seguirán enlazados.">
        <input disabled={!a.editable} value={cambios.carpetaDigitales ?? a.carpetaDigitales} onChange={(e) => setCambios({ ...cambios, carpetaDigitales: e.target.value })} /></Campo>
      {!a.digitalesAccesible && <p className="nota">Ahora mismo no se puede acceder a esa carpeta.</p>}

      <h2>Móvil y televisor</h2>
      <label className="interruptor"><input type="checkbox" disabled={!a.editable} checked={red} onChange={(e) => setCambios({ ...cambios, accesoRed: e.target.checked })} /> Permitir el acceso desde otros dispositivos de la red</label>
      {a.accesoRed && a.direcciones.length > 0 && <p>Abre en el móvil o el televisor: {a.direcciones.map((d) => <code key={d}>{d}</code>)}</p>}
      <Campo etiqueta="Contraseña" ayuda="La pedirán los demás dispositivos. El nombre de usuario puede ser cualquiera."><input {...secreto('contrasena', a.tieneContrasena)} /></Campo>
      {red && !a.tieneContrasena && !cambios.contrasena && <p className="nota">Sin contraseña, cualquiera conectado a tu red podrá ver y cambiar el catálogo.</p>}

      <h2>Compartir con otras personas</h2>
      {a.direccionTailscale
        ? <p>Dales esta dirección: <code>{a.direccionTailscale}</code>
          {navigator.clipboard && <button type="button" className="suave pequeno" onClick={() => navigator.clipboard.writeText(a.direccionTailscale).then(() => avisar('Dirección copiada'))}>Copiar</button>}</p>
        : <p>Dales la dirección de Tailscale de este equipo, la que acaba en <code>.ts.net</code>.</p>}
      <p>Solo funciona dentro de tu red de Tailscale, así que antes tienen que entrar en ella:</p>
      <ol className="pasos">
        <li>En la consola de Tailscale (login.tailscale.com), ve a <b>Machines</b>, abre el menú «⋯» de este equipo, elige <b>Share</b> y envíales el enlace de invitación.</li>
        <li>Cada persona instala Tailscale en su móvil u ordenador, entra con su propia cuenta y acepta la invitación. Es gratis y solo verán este equipo, no el resto de tu red.</li>
        <li>Después abren la dirección de arriba y escriben la contraseña de Tsundoku.</li>
      </ol>
      {a.accesoRed && a.direcciones.some((d) => !esTailscale(d)) && (
        <p>Quien esté conectado a tu wifi puede entrar sin instalar nada: {a.direcciones.filter((d) => !esTailscale(d)).map((d) => <code key={d}>{d}</code>)}</p>
      )}
      <p className="tenue">Ten en cuenta que todos usan la misma contraseña y pueden añadir, cambiar o borrar libros. Si este equipo está apagado o suspendido, nadie podrá entrar. Es mejor no abrir la aplicación a todo Internet (Funnel, en Tailscale).</p>

      <h2>Tus datos</h2>
      <p>El catálogo es <code>{a.carpetaDatos}/libros.csv</code>. Puedes editarlo con Excel o LibreOffice: los cambios se recogen solos. Hay una copia de cada día en la subcarpeta <code>copias</code>.</p>
      <p><a href="/api/exportar" download>Descargar el CSV</a></p>
      <div className="acciones fijas"><button disabled={!a.editable || !Object.values(cambios).some((v) => v !== undefined)}>Guardar ajustes</button></div>
    </form>
  );
}
