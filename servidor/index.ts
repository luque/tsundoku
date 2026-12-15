import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { iniciar } from './iniciar.ts';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
try {
  const { puerto, config } = await iniciar(join(raiz, 'dist', 'web'));
  console.log(`Tsundoku en http://localhost:${puerto}  ·  datos en ${config.carpetaDatos}`);
  if (config.accesoRed && !config.contrasena) console.warn('Aviso: accesible desde toda la red sin contraseña (TSUNDOKU_CONTRASENA).');
} catch (e) {
  if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw e;
  console.error('El puerto ya está ocupado: ¿hay otro Tsundoku abierto? Cambia TSUNDOKU_PUERTO si quieres los dos.');
  process.exit(1);
}
