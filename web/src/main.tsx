import { createRoot } from 'react-dom/client';
import '@fontsource-variable/archivo/standard.css';
import './estilos.css';
import { App } from './App.tsx';

createRoot(document.getElementById('app')!).render(<App />);
if ('serviceWorker' in navigator && import.meta.env.PROD) navigator.serviceWorker.register('/sw.js').catch(console.warn);
