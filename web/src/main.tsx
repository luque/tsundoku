import { createRoot } from 'react-dom/client';
import '@fontsource-variable/archivo/standard.css';
import './estilos.css';
import { App } from './App.tsx';
import { precargar } from './codigos.ts';

createRoot(document.getElementById('app')!).render(<App />);
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  navigator.serviceWorker.register('/sw.js').catch(console.warn);
  // Cuando el service worker ya controla la página, se deja en su caché el lector de códigos,
  // que solo se carga al usarlo: así también funciona sin conexión.
  const precargarSiControla = () => {
    if (navigator.serviceWorker.controller && navigator.onLine) setTimeout(() => precargar().catch((e) => console.warn('Precarga del lector de códigos', e)), 3000);
  };
  if (navigator.serviceWorker.controller) precargarSiControla();
  else navigator.serviceWorker.addEventListener('controllerchange', precargarSiControla, { once: true });
}
