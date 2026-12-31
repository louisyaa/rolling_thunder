import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { probeAssetExists } from './AssetProbe';

export type GlbLoadResult =
  | { status: 'loaded'; gltf: GLTF }
  | { status: 'missing' }
  | { status: 'error'; reason: string; error: unknown };

export function formatShortError(err: unknown): string {
  if (err instanceof Error && err.message) {
    return err.message.replace(/\s+/g, ' ').trim();
  }
  return String(err ?? 'Unknown error').replace(/\s+/g, ' ').trim();
}

/**
 * Pure-JS, 100% WASM-free drop-in GLB loader (CSP-safe — never calls WebAssembly.instantiate).
 * Probes, fetches (cache: 'no-store'), validates GLB magic bytes & declared totalLen
 * against proxy truncation, and parses via plain GLTFLoader.parseAsync(arrayBuffer, '').
 */
export async function loadDropInGlb(url: string): Promise<GlbLoadResult> {
  const exists = await probeAssetExists(url);
  if (!exists) {
    return { status: 'missing' };
  }

  let arrayBuffer: ArrayBuffer;
  try {
    const response = await fetch(url, { cache: 'no-store' });
    if (!response.ok) {
      const reason = `HTTP ${response.status}`;
      console.error(`[GlbLoader] Failed to fetch ${url}: ${reason}`);
      return { status: 'error', reason, error: new Error(reason) };
    }

    const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
    if (contentType.includes('text/html')) {
      return { status: 'missing' };
    }

    arrayBuffer = await response.arrayBuffer();
  } catch (err) {
    const reason = `Fetch: ${formatShortError(err)}`;
    console.error(`[GlbLoader] Network error fetching ${url}:`, err);
    return { status: 'error', reason, error: err };
  }

  if (arrayBuffer.byteLength < 20) {
    const reason = `Empty file (${arrayBuffer.byteLength}B)`;
    console.error(`[GlbLoader] Invalid GLB at ${url}: ${reason}`);
    return { status: 'error', reason, error: new Error(reason) };
  }

  // Validate binary GLB magic ("glTF" = 0x46546C67 LE)
  const headerBytes = new Uint8Array(arrayBuffer, 0, Math.min(32, arrayBuffer.byteLength));
  const magic = String.fromCharCode(
    headerBytes[0],
    headerBytes[1],
    headerBytes[2],
    headerBytes[3]
  );

  if (magic !== 'glTF') {
    const preview = new TextDecoder().decode(headerBytes).trim();
    if (preview.startsWith('<!DOCTYPE') || preview.startsWith('<html')) {
      return { status: 'missing' };
    }
    const reason = preview.startsWith('version https://git-lfs')
      ? 'Git LFS pointer'
      : `Bad GLB header (${magic})`;
    console.error(`[GlbLoader] Invalid GLB binary at ${url}: ${reason}`, preview);
    return { status: 'error', reason, error: new Error(reason) };
  }

  // Detect truncated responses before passing to GLTFLoader
  const totalLen = new DataView(arrayBuffer).getUint32(8, true);
  if (arrayBuffer.byteLength < totalLen) {
    const reason = `Truncated (${(arrayBuffer.byteLength / 1e6).toFixed(2)}/${(
      totalLen / 1e6
    ).toFixed(2)} MB)`;
    const err = new Error(reason);
    console.error(`[GlbLoader] Truncated GLB response for ${url}: ${reason}`);
    return { status: 'error', reason, error: err };
  }

  try {
    const loader = new GLTFLoader();
    const gltf = await loader.parseAsync(arrayBuffer, '');
    return { status: 'loaded', gltf };
  } catch (err) {
    const reason = `Parse: ${formatShortError(err)}`;
    console.error(`[GlbLoader] GLTFLoader failed to parse ${url}:`, err);
    return { status: 'error', reason, error: err };
  }
}
