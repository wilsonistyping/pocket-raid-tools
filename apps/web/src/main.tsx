import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import { captureAccessKeyFromUrl } from './accessKey.js';
import { handleWowheadTaps } from './wowhead.js';
import './styles.css';

// A `?key=…` share link stores the deployment access key and strips it from the address bar.
// Must run before the app mounts so the very first API call carries the key.
captureAccessKeyFromUrl();
handleWowheadTaps();

const el = document.getElementById('root');
if (!el) throw new Error('#root not found');
createRoot(el).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
