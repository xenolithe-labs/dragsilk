import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './tokens.css';
import './boards.css';
import './extra.css';
import './round2.css';
import './phone.css';
import './pair.css';
import './round3.css';
import './r4.css';
import './r4comments.css';
import './r4shell.css';
import './r4feat.css';
import './r5.css';
import { App } from './App.tsx';
import { PhoneProvider } from './phone.tsx';
import { StoreProvider } from './store.tsx';

// What the last input was: a key press shows the focus ring on a heading or row the page focuses (tabindex -1); a pointer, a touch or
// no input at all (the page just loaded) does not. Real controls always show their ring for the keyboard (:focus-visible).
const root = document.documentElement;
document.addEventListener('keydown', (e) => !['Shift', 'Control', 'Alt', 'Meta'].includes(e.key) && (root.dataset['input'] = 'key'), true);
for (const t of ['pointerdown', 'touchstart']) document.addEventListener(t, () => (root.dataset['input'] = 'pointer'), true);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <StoreProvider>
      <PhoneProvider>
        <App />
      </PhoneProvider>
    </StoreProvider>
  </StrictMode>,
);