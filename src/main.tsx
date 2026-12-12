import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';

// App will be mounted once implemented
import App from './App';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
