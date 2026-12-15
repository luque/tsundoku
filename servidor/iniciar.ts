import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import { crearApp } from './app.ts';
import { Config } from './config.ts';
import { prepararCarpetaPropia } from './digitales.ts';

export async function iniciar(carpetaWeb: string, config = new Config()) {
  await prepararCarpetaPropia(config.carpetaDatos, config.carpetaDigitales);
  const app = crearApp(config, carpetaWeb);
  return new Promise<{ puerto: number; config: Config; cerrar: () => void }>((ok, mal) => {
    const servidor = serve({ fetch: app.fetch, port: config.puerto, hostname: config.host }, (i: AddressInfo) =>
      ok({ puerto: i.port, config, cerrar: () => servidor.close() }));
    servidor.on('error', mal);
  });
}
