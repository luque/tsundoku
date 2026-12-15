import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

interface Guardado {
  claveClaude?: string;
  claveGoogle?: string;
  contrasena?: string;
  carpetaDigitales?: string;
  accesoRed?: boolean;
}

/** Ajustes: las variables de entorno mandan sobre lo guardado en config.json. */
export class Config {
  readonly carpetaDatos: string;
  readonly puerto: number;
  #ruta: string;
  #guardado: Guardado = {};

  constructor(carpetaDatos = process.env.TSUNDOKU_DATOS || join(homedir(), 'Tsundoku')) {
    this.carpetaDatos = resolve(carpetaDatos);
    this.puerto = Number(process.env.TSUNDOKU_PUERTO) || 4321;
    this.#ruta = join(this.carpetaDatos, 'config.json');
    mkdirSync(this.carpetaDatos, { recursive: true });
    try {
      this.#guardado = JSON.parse(readFileSync(this.#ruta, 'utf8'));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error(`No se puede leer ${this.#ruta}: ${e}`);
    }
  }

  get claveClaude() { return process.env.ANTHROPIC_API_KEY || this.#guardado.claveClaude || ''; }
  get claveGoogle() { return process.env.GOOGLE_BOOKS_API_KEY || this.#guardado.claveGoogle || ''; }
  get contrasena() { return process.env.TSUNDOKU_CONTRASENA || this.#guardado.contrasena || ''; }
  get carpetaDigitales() {
    return resolve(process.env.TSUNDOKU_DIGITALES || this.#guardado.carpetaDigitales || join(this.carpetaDatos, 'digitales'));
  }
  get host() {
    return process.env.TSUNDOKU_HOST || (this.#guardado.accesoRed ? '0.0.0.0' : '127.0.0.1');
  }
  get direccionTailscale() { return (process.env.TSUNDOKU_DIRECCION || '').trim().replace(/\/+$/, ''); }
  get accesoRed() { return !['127.0.0.1', 'localhost', '::1'].includes(this.host); }

  guardar(cambios: Guardado) {
    this.#guardado = { ...this.#guardado, ...cambios };
    // Contiene claves: solo lo puede leer su dueño.
    writeFileSync(this.#ruta, JSON.stringify(this.#guardado, null, 2), { mode: 0o600 });
  }
}
