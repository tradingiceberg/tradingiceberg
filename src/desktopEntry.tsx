import './styles/globals.css';
import './styles/aura.css';
import { App } from './App';
import { initRendererFrameCap } from './utils/frameRateLimiter';

if (typeof window !== 'undefined') {
  initRendererFrameCap();
}

export default App;
