import type {
  AssetStatus,
  DropInAssetErrorMap,
  DropInAssetKey,
  DropInAssetStatusMap,
} from '../types';

/**
 * Safely probes whether a static drop-in file exists in /public without
 * mistaking Vite's SPA HTML fallback for a binary asset, and without falsely
 * rejecting valid .glb/.mp3 files whose HEAD responses omit or zero Content-Length
 * (or return application/octet-stream / model/gltf-binary / missing Content-Type).
 */
export async function probeAssetExists(url: string): Promise<boolean> {
  try {
    const response = await fetch(url, {
      method: 'HEAD',
      cache: 'no-store',
    });

    // Some proxies disallow HEAD (405/501): fall back to a tiny ranged GET
    if (response.status === 405 || response.status === 501) {
      const rangeResp = await fetch(url, {
        method: 'GET',
        headers: { Range: 'bytes=0-15' },
        cache: 'no-store',
      });
      if (!rangeResp.ok) {
        return false;
      }
      const rangeType = (rangeResp.headers.get('content-type') ?? '').toLowerCase();
      return !rangeType.includes('text/html');
    }

    if (!response.ok) {
      return false;
    }

    const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
    if (contentType.includes('text/html')) {
      return false;
    }

    return true;
  } catch {
    return false;
  }
}

export class AssetRegistry {
  private readonly statuses: DropInAssetStatusMap = {
    'CVN-76 STUDIO': 'LOADED',
    'fa18.glb': 'CHECKING',
    'crew.glb': 'CHECKING',
    'rain_loop.mp3': 'CHECKING',
    'thunder.mp3': 'CHECKING',
  };

  private readonly errors: DropInAssetErrorMap = {};

  private readonly listeners = new Set<
    (map: DropInAssetStatusMap, errors: DropInAssetErrorMap) => void
  >();

  public setStatus(
    key: DropInAssetKey,
    status: AssetStatus,
    errorReason?: string
  ): void {
    const normalizedError = errorReason ? errorReason.trim().slice(0, 180) : undefined;
    const prevStatus = this.statuses[key];
    const prevError = this.errors[key];

    if (prevStatus === status && prevError === normalizedError) return;

    this.statuses[key] = status;
    if (status === 'FALLBACK' && normalizedError) {
      this.errors[key] = normalizedError;
    } else {
      delete this.errors[key];
    }

    const snap = this.getSnapshot();
    const errs = this.getErrors();
    for (const listener of this.listeners) {
      listener(snap, errs);
    }
  }

  public getStatus(key: DropInAssetKey): AssetStatus {
    return this.statuses[key];
  }

  public getSnapshot(): DropInAssetStatusMap {
    return { ...this.statuses };
  }

  public getErrors(): DropInAssetErrorMap {
    return { ...this.errors };
  }

  public subscribe(
    listener: (map: DropInAssetStatusMap, errors: DropInAssetErrorMap) => void
  ): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot(), this.getErrors());
    return () => {
      this.listeners.delete(listener);
    };
  }
}
