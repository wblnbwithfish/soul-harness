import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './App';
import { initialTokenStore } from './auth/local-session';
import './styles.css';

const root = document.getElementById('root');
if (root === null) throw new Error('root element missing');

createRoot(root).render(
  <StrictMode>
    <App initialStore={initialTokenStore()} />
  </StrictMode>,
);
