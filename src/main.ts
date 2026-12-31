import { Engine } from './engine/Engine';
import { Overlay } from './ui/Overlay';

function showFatalErrorOverlay(title: string, err: unknown): void {
  const existing = document.getElementById('rt-fatal-error');
  const container = existing ?? document.createElement('div');
  container.id = 'rt-fatal-error';
  container.style.position = 'fixed';
  container.style.inset = '16px';
  container.style.zIndex = '99999';
  container.style.background = 'rgba(28, 7, 10, 0.94)';
  container.style.border = '1px solid #f87171';
  container.style.borderRadius = '10px';
  container.style.padding = '16px 18px';
  container.style.color = '#fee2e2';
  container.style.fontFamily =
    "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
  container.style.fontSize = '12px';
  container.style.lineHeight = '1.5';
  container.style.overflow = 'auto';
  container.style.whiteSpace = 'pre-wrap';
  container.style.wordBreak = 'break-word';
  container.style.boxShadow = '0 16px 48px rgba(0, 0, 0, 0.65)';

  const message =
    err instanceof Error
      ? `${err.name}: ${err.message}\n\n${err.stack ?? ''}`
      : String(err);

  const heading = document.createElement('div');
  heading.style.fontWeight = '700';
  heading.style.fontSize = '13px';
  heading.style.color = '#fca5a5';
  heading.style.marginBottom = '10px';
  heading.textContent = `ROLLING THUNDER — ${title}`;

  const body = document.createElement('pre');
  body.style.margin = '0';
  body.style.whiteSpace = 'pre-wrap';
  body.style.wordBreak = 'break-word';
  body.textContent = message;

  container.innerHTML = '';
  container.appendChild(heading);
  container.appendChild(body);

  if (!existing) {
    document.body.appendChild(container);
  }
}

const handleWindowError = (event: ErrorEvent): void => {
  console.error('[RollingThunder] Uncaught window error:', event.error ?? event.message);
  showFatalErrorOverlay(
    'RUNTIME ERROR',
    event.error ?? `${event.message} (${event.filename}:${event.lineno}:${event.colno})`
  );
};

const handleUnhandledRejection = (event: PromiseRejectionEvent): void => {
  console.error('[RollingThunder] Unhandled promise rejection:', event.reason);
  showFatalErrorOverlay('UNHANDLED PROMISE REJECTION', event.reason);
};

window.addEventListener('error', handleWindowError);
window.addEventListener('unhandledrejection', handleUnhandledRejection);

let engine: Engine | null = null;
let overlay: Overlay | null = null;
let tornDown = false;

function teardownApp(): void {
  if (tornDown) return;
  tornDown = true;
  window.removeEventListener('error', handleWindowError);
  window.removeEventListener('unhandledrejection', handleUnhandledRejection);
  window.removeEventListener('pagehide', handlePageHide);
  overlay?.dispose();
  engine?.dispose();
  overlay = null;
  engine = null;
}

const handlePageHide = (): void => {
  teardownApp();
};

window.addEventListener('pagehide', handlePageHide);

try {
  const canvas = document.getElementById('scene-canvas') as HTMLCanvasElement | null;
  const hudRoot = document.getElementById('hud-root');

  if (!canvas || !hudRoot) {
    throw new Error('Rolling Thunder failed to mount: missing #scene-canvas or #hud-root');
  }

  engine = new Engine(canvas, hudRoot);
  overlay = new Overlay(hudRoot, engine);
} catch (err) {
  console.error('[RollingThunder] Fatal initialization error:', err);
  showFatalErrorOverlay('INITIALIZATION ERROR', err);
}

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    teardownApp();
  });
}
