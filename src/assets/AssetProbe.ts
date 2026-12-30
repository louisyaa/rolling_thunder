import type { AssetStatus, DropInAssetKey, DropInAssetStatusMap } from '../types';

/**
 * Safely probes whether a static drop-in file exists in /public without
 * mistaking Vite's SPA HTML fallback for a real binary asset.
 */
export async function probeAssetExists(url: string): Promise<boolean> {
  try {
    const response = await fetch(url, {
      method: 'HEAD',
      cache: 'no-store',
    });
    if (!response.ok) {
      return false;
    }

    const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
    if (contentType.includes('text/html')) {
      return false;
    }

    const contentLengthHeader = response.headers.get('content-length');
    if (contentLengthHeader !== null) {
      const length = Number(contentLengthHeader);
      if (Number.isFinite(length) && length <= 0) {
        return false;
      }
    }

    return true;
  } catch {
    return false;
  }
}

export class AssetRegistry {
  private readonly statuses: DropInAssetStatusMap = {
    'fa18.glb': 'CHECKING',
    'carrier.glb': 'CHECKING',
    'crew.glb': 'CHECKING',
    'rain_loop.mp3': 'CHECKING',
    'thunder.mp3': 'CHECKING',
  };

  private readonly listeners = new Set<(map: DropInAssetStatusMap) => void>();

  public setStatus(key: DropInAssetKey, status: AssetStatus): void {
    if (this.statuses[key] === status) return;
    this.statuses[key] = status;
    const snapshot = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }

  public getStatus(key: DropInAssetKey): AssetStatus {
    return this.statuses[key];
  }

  public getSnapshot(): DropInAssetStatusMap {
    return { ...this.statuses };
  }

  public subscribe(listener: (map: DropInAssetStatusMap) => void): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }
}
