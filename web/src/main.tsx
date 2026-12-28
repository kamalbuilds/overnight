import '@fontsource-variable/schibsted-grotesk';
import '@fontsource/ibm-plex-mono/latin-400.css';
import './styles.css';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { followOldLinks } from './router.tsx';

followOldLinks();
createRoot(document.getElementById('root')!).render(<App />);
