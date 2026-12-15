export const FORMATOS = ['Físico', 'Digital', 'Físico y digital'] as const;
export type Formato = (typeof FORMATOS)[number];

export interface Libro {
  id: string;
  titulo: string;
  subtitulo: string;
  autores: string[];
  editorial: string;
  anio: string;
  /** Siempre ISBN-13 sin guiones cuando es válido; si no, el texto tal cual. */
  isbn: string;
  idioma: string;
  temas: string[];
  formato: Formato;
  /** ID de la biblioteca física; vacío si es solo digital o está sin colocar. */
  biblioteca: string;
  /** Dónde está dentro de la biblioteca: «Salón, estante 3». */
  ubicacion: string;
  /** Ruta relativa a la carpeta de digitales, o una URL http(s). */
  archivo: string;
  /** Copia propia («portadas/….jpg») o una URL http(s). */
  portada: string;
  notas: string;
  /** «Edición» si el ISBN se ha deducido y nadie lo ha comprobado; si no, vacío. */
  revisar: string;
  fechaAlta: string;
}

export type DatosLibro = Omit<Libro, 'id' | 'fechaAlta'>;

/** Lista cerrada para que los temas sirvan de filtro y no haya diez formas de decir lo mismo. */
export const TEMAS = [
  'Novela', 'Cuento', 'Poesía', 'Teatro', 'Cómic', 'Infantil y juvenil', 'Clásicos', 'Policiaca', 'Ciencia ficción', 'Fantasía', 'Terror',
  'Ensayo', 'Biografía y memorias', 'Historia', 'Filosofía', 'Política', 'Sociología', 'Comunicación', 'Economía', 'Empresa', 'Psicología',
  'Educación', 'Lengua', 'Religión', 'Derecho', 'Ciencia', 'Matemáticas', 'Programación', 'Informática', 'Ingeniería', 'Medicina y salud',
  'Arte', 'Arquitectura', 'Diseño', 'Fotografía', 'Música', 'Cine', 'Cocina', 'Naturaleza', 'Viajes', 'Deporte', 'Autoayuda', 'Manualidades',
  'Referencia',
] as const;

export interface Biblioteca {
  id: string;
  nombre: string;
  descripcion: string;
  color: string;
}

export interface Catalogo {
  libros: Libro[];
  bibliotecas: Biblioteca[];
}

export interface Candidato extends Partial<DatosLibro> {
  titulo: string;
  autores: string[];
  confianza?: 'alta' | 'media' | 'baja';
}

export interface Reconocimiento {
  origen: 'codigo' | 'vision';
  candidatos: Candidato[];
  aviso?: string;
}

export interface OpcionPortada {
  url: string;
  fuente: string;
  titulo: string;
  autores: string[];
}

export interface EstadoCompletar {
  pendientes: number;
  completados: number;
}

export interface ArchivoDigital {
  ruta: string;
  bytes: number;
}

export interface Ajustes {
  carpetaDatos: string;
  carpetaDigitales: string;
  digitalesAccesible: boolean;
  tieneClaveClaude: boolean;
  tieneClaveGoogle: boolean;
  tieneContrasena: boolean;
  accesoRed: boolean;
  direcciones: string[];
  /** Dirección de Tailscale para compartir (https://equipo.xxx.ts.net); vacía si no se conoce. */
  direccionTailscale: string;
  /** Solo se pueden cambiar desde el propio equipo o con contraseña. */
  editable: boolean;
}

export const LIBRO_VACIO: DatosLibro = {
  titulo: '', subtitulo: '', autores: [], editorial: '', anio: '', isbn: '', idioma: '',
  temas: [], formato: 'Físico', biblioteca: '', ubicacion: '', archivo: '', portada: '', notas: '', revisar: '',
};

// Sincronización (ver docs/diseno-sync.md)

export type TipoRegistro = 'libro' | 'biblioteca';
export type Valor = string | string[] | boolean;

/** Valor de un campo y marca HLC de su última escritura. En el servidor, `n` es su número de secuencia. */
export interface Celda { v: Valor; t: string; n?: number }

export interface Registro {
  tipo: TipoRegistro;
  id: string;
  campos: Record<string, Celda>;
}

/** Cambio de un solo campo: la unidad que viaja entre réplicas. */
export interface Cambio { tipo: TipoRegistro; id: string; campo: string; v: Valor; t: string }

export interface Rechazo { tipo: TipoRegistro; id: string; campo: string; motivo: string; actual: Celda | null }

export interface PeticionSync { nodo: string; cursor: number; cambios: Cambio[] }

export interface RespuestaSync {
  /** Nodo del servidor. Si cambia (estado borrado o restaurado), el cliente rehace su réplica. */
  servidor: string;
  cursor: number;
  hayMas: boolean;
  cambios: Cambio[];
  rechazados: Rechazo[];
  completar: EstadoCompletar;
}
