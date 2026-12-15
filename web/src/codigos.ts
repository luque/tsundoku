import { normalizarIsbn } from '../../compartido/libros.ts';

interface Detector { detect(imagen: ImageBitmapSource): Promise<{ rawValue: string }[]> }
declare const BarcodeDetector: { new(o: { formats: string[] }): Detector; getSupportedFormats(): Promise<string[]> } | undefined;

const unicos = (textos: string[]) => [...new Set(textos.map((t) => normalizarIsbn(t)).filter((x): x is string => x !== null))];

/**
 * ISBN de los códigos de barras de una foto, leídos en este dispositivo y sin conexión. Usa el
 * lector del navegador si lo tiene (Chrome en Android) y si no, zxing en WebAssembly, que se
 * descarga la primera vez y después queda en la caché.
 */
export async function isbnsEnFoto(foto: Blob): Promise<string[]> {
  if (typeof BarcodeDetector !== 'undefined') {
    try {
      if ((await BarcodeDetector.getSupportedFormats()).includes('ean_13')) {
        const vistos = await new BarcodeDetector({ formats: ['ean_13'] }).detect(await createImageBitmap(foto));
        if (vistos.length) return unicos(vistos.map((v) => v.rawValue));
      }
    } catch {
      // Se prueba con zxing.
    }
  }
  const [{ prepareZXingModule, readBarcodes }, { default: wasm }] = await Promise.all([
    import('zxing-wasm/reader'), import('zxing-wasm/reader/zxing_reader.wasm?url'),
  ]);
  // Por defecto lo descargaría de un CDN: se sirve desde la propia aplicación.
  prepareZXingModule({ overrides: { locateFile: (ruta: string, prefijo: string) => (ruta.endsWith('.wasm') ? wasm : prefijo + ruta) } });
  const codigos = await readBarcodes(foto, { formats: ['EAN13'], tryHarder: true, maxNumberOfSymbols: 20 });
  return unicos(codigos.map((c) => c.text));
}

/** Descarga el lector con conexión, para que el service worker lo tenga cuando falte. */
export async function precargar(): Promise<void> {
  const { default: wasm } = await import('zxing-wasm/reader/zxing_reader.wasm?url');
  await Promise.all([import('zxing-wasm/reader'), fetch(wasm)]);
}
