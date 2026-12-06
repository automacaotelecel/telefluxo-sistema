/** Entrada independente TIM. Não inicializa App.tsx nem Login Samsung. */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import TimPortal from './components/tim/TimPortal';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <TimPortal />
  </StrictMode>,
);
