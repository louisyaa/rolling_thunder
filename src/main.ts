import { Engine } from './engine/Engine';
import { Overlay } from './ui/Overlay';

const canvas = document.getElementById('scene-canvas') as HTMLCanvasElement | null;
const hudRoot = document.getElementById('hud-root');

if (!canvas || !hudRoot) {
  throw new Error('Rolling Thunder failed to mount: missing #scene-canvas or #hud-root');
}

const engine = new Engine(canvas);
const overlay = new Overlay(hudRoot, engine);

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    overlay.dispose();
    engine.dispose();
  });
}
