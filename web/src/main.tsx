import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { PanelsProvider } from './panels/Panels.tsx';
import './style.css';

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <PanelsProvider>
      <App />
    </PanelsProvider>
  </StrictMode>,
);
