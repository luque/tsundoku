import { createContext, useContext } from 'react';
import type { Catalogo, EstadoCompletar } from '../../compartido/tipos.ts';
import type { EstadoSync } from './datos.ts';

export interface Contexto extends Catalogo {
  /** Sincroniza ahora con el servidor. */
  recargar: () => Promise<void>;
  /** Búsqueda de datos y portadas en marcha en el servidor, o null. */
  completando: EstadoCompletar | null;
  /** Se acaba de pedir que el servidor complete datos: se sigue su avance. */
  seguir: () => void;
  estado: EstadoSync;
  avisar: (mensaje: string, error?: boolean) => void;
  /** Ejecuta una acción y, si falla, muestra el error. Devuelve si fue bien. */
  intentar: (accion: () => Promise<unknown>) => Promise<boolean>;
}
export const ContextoCatalogo = createContext<Contexto>(null!);
export const useCatalogo = () => useContext(ContextoCatalogo);
