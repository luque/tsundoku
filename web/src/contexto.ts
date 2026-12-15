import { createContext, useContext } from 'react';
import type { Catalogo, EstadoCompletar } from '../../compartido/tipos.ts';

export interface Contexto extends Catalogo {
  recargar: () => Promise<void>;
  /** Búsqueda de datos y portadas en marcha, o null. */
  completando: EstadoCompletar | null;
  seguir: () => void;
  avisar: (mensaje: string, error?: boolean) => void;
  /** Ejecuta una acción y, si falla, muestra el error. Devuelve si fue bien. */
  intentar: (accion: () => Promise<unknown>) => Promise<boolean>;
}
export const ContextoCatalogo = createContext<Contexto>(null!);
export const useCatalogo = () => useContext(ContextoCatalogo);
