import * as THREE from 'three';

const DEG_TO_RAD = Math.PI / 180;

export interface HullStation {
  z: number;
  halfBeamKeel: number;
  halfBeamWater: number;
  halfBeamDeck: number;
  keelY: number;
  waterY: number;
  deckY: number;
}

export interface BuiltShip {
  root: THREE.Group;
  radarMesh: THREE.Mesh | null;
  ciwsPivot: THREE.Group | null;
  geometries: THREE.BufferGeometry[];
}

interface BucketPart {
  geo: THREE.BufferGeometry;
  color: number;
}

/**
 * Pure-JS per-material geometry merger preserving position, normal, uv, and vertex color.
 * Disposes temporary source geometries immediately so GPU/JS memory stays tight.
 */
export function mergeBucketGeometries(parts: BucketPart[]): THREE.BufferGeometry {
  const prepared: Array<{ geo: THREE.BufferGeometry; r: number; g: number; b: number }> = [];
  let totalVerts = 0;
  const tmpColor = new THREE.Color();

  for (let i = 0; i < parts.length; i++) {
    const src = parts[i].geo;
    const g = src.index ? src.toNonIndexed() : src;
    if (!g.attributes['normal']) {
      g.computeVertexNormals();
    }
    const pos = g.attributes['position'] as THREE.BufferAttribute | undefined;
    if (pos) {
      totalVerts += pos.count;
      tmpColor.setHex(parts[i].color);
      prepared.push({ geo: g, r: tmpColor.r, g: tmpColor.g, b: tmpColor.b });
    }
    if (g !== src) {
      src.dispose();
    }
  }

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const colors = new Float32Array(totalVerts * 3);

  let vOffset = 0;
  for (let i = 0; i < prepared.length; i++) {
    const { geo, r, g, b } = prepared[i];
    const pos = geo.attributes['position'] as THREE.BufferAttribute;
    const norm = geo.attributes['normal'] as THREE.BufferAttribute;
    const uv = geo.attributes['uv'] as THREE.BufferAttribute | undefined;
    const count = pos.count;

    positions.set(pos.array as Float32Array, vOffset * 3);
    normals.set(norm.array as Float32Array, vOffset * 3);
    if (uv) {
      uvs.set(uv.array as Float32Array, vOffset * 2);
    }
    for (let v = 0; v < count; v++) {
      const ci = (vOffset + v) * 3;
      colors[ci + 0] = r;
      colors[ci + 1] = g;
      colors[ci + 2] = b;
    }
    vOffset += count;
    geo.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  merged.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Pure-JS lofted hull builder generating smooth raked/flared warship hulls
 * with proper vertical UVs (v=0..0.24 maps cleanly to the red antifouling boot-top band).
 */
export function buildLoftedHullGeometry(stations: HullStation[]): THREE.BufferGeometry {
  const pos: number[] = [];
  const uv: number[] = [];

  const pushTri = (
    ax: number, ay: number, az: number, au: number, av: number,
    bx: number, by: number, bz: number, bu: number, bv: number,
    cx: number, cy: number, cz: number, cu: number, cv: number
  ) => {
    pos.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    uv.push(au, av, bu, bv, cu, cv);
  };

  const pushQuad = (
    ax: number, ay: number, az: number, au: number, av: number,
    bx: number, by: number, bz: number, bu: number, bv: number,
    cx: number, cy: number, cz: number, cu: number, cv: number,
    dx: number, dy: number, dz: number, du: number, dv: number
  ) => {
    pushTri(ax, ay, az, au, av, bx, by, bz, bu, bv, cx, cy, cz, cu, cv);
    pushTri(ax, ay, az, au, av, cx, cy, cz, cu, cv, dx, dy, dz, du, dv);
  };

  const n = stations.length;
  const zMin = stations[0].z;
  const zSpan = Math.max(1, stations[n - 1].z - zMin);

  for (let i = 0; i < n - 1; i++) {
    const s0 = stations[i];
    const s1 = stations[i + 1];
    const u0 = ((s0.z - zMin) / zSpan) * 3.0;
    const u1 = ((s1.z - zMin) / zSpan) * 3.0;

    // Starboard lower hull (keel -> waterline, red boot-top band v=0.0..0.24)
    pushQuad(
      s0.halfBeamKeel, s0.keelY, s0.z, u0, 0.0,
      s1.halfBeamKeel, s1.keelY, s1.z, u1, 0.0,
      s1.halfBeamWater, s1.waterY, s1.z, u1, 0.24,
      s0.halfBeamWater, s0.waterY, s0.z, u0, 0.24
    );
    // Starboard upper freeboard (waterline -> deck edge, v=0.24..1.0)
    pushQuad(
      s0.halfBeamWater, s0.waterY, s0.z, u0, 0.24,
      s1.halfBeamWater, s1.waterY, s1.z, u1, 0.24,
      s1.halfBeamDeck, s1.deckY, s1.z, u1, 1.0,
      s0.halfBeamDeck, s0.deckY, s0.z, u0, 1.0
    );

    // Port lower hull (reversed winding for outward normals)
    pushQuad(
      -s1.halfBeamKeel, s1.keelY, s1.z, u1, 0.0,
      -s0.halfBeamKeel, s0.keelY, s0.z, u0, 0.0,
      -s0.halfBeamWater, s0.waterY, s0.z, u0, 0.24,
      -s1.halfBeamWater, s1.waterY, s1.z, u1, 0.24
    );
    // Port upper freeboard
    pushQuad(
      -s1.halfBeamWater, s1.waterY, s1.z, u1, 0.24,
      -s0.halfBeamWater, s0.waterY, s0.z, u0, 0.24,
      -s0.halfBeamDeck, s0.deckY, s0.z, u0, 1.0,
      -s1.halfBeamDeck, s1.deckY, s1.z, u1, 1.0
    );

    // Flat weather deck cap (v=0.88..0.98 keeps deck steel-grey without red band)
    pushQuad(
      -s0.halfBeamDeck, s0.deckY, s0.z, u0, 0.9,
      s0.halfBeamDeck, s0.deckY, s0.z, u0, 0.98,
      s1.halfBeamDeck, s1.deckY, s1.z, u1, 0.98,
      -s1.halfBeamDeck, s1.deckY, s1.z, u1, 0.9
    );
  }

  // Transom stern cap at last station
  const st = stations[n - 1];
  pushQuad(
    -st.halfBeamKeel, st.keelY, st.z, 0, 0.0,
    st.halfBeamKeel, st.keelY, st.z, 1, 0.0,
    st.halfBeamWater, st.waterY, st.z, 1, 0.24,
    -st.halfBeamWater, st.waterY, st.z, 0, 0.24
  );
  pushQuad(
    -st.halfBeamWater, st.waterY, st.z, 0, 0.24,
    st.halfBeamWater, st.waterY, st.z, 1, 0.24,
    st.halfBeamDeck, st.deckY, st.z, 1, 1.0,
    -st.halfBeamDeck, st.deckY, st.z, 0, 1.0
  );

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Shared procedural texture & material bank for all hostile and allied sculpted ships.
 * Disposed cleanly when managers tear down. ZERO PointLights, ZERO WASM.
 */
export class NavalMaterialBank {
  public readonly hullEnemyTex: THREE.CanvasTexture;
  public readonly hullAlliedTex: THREE.CanvasTexture;
  public readonly carrierDeckTex: THREE.CanvasTexture;
  public readonly helipadTex: THREE.CanvasTexture;
  public readonly containerTex: THREE.CanvasTexture;
  public readonly barryNumberTex: THREE.CanvasTexture;

  public readonly hullEnemyMat: THREE.MeshStandardMaterial;
  public readonly hullAlliedMat: THREE.MeshStandardMaterial;
  public readonly superEnemyMat: THREE.MeshStandardMaterial;
  public readonly superAlliedMat: THREE.MeshStandardMaterial;
  public readonly carrierDeckMat: THREE.MeshStandardMaterial;
  public readonly helipadMat: THREE.MeshStandardMaterial;
  public readonly containerMat: THREE.MeshStandardMaterial;
  public readonly glassMat: THREE.MeshStandardMaterial;
  public readonly phasedArrayMat: THREE.MeshStandardMaterial;
  public readonly thermalHotMat: THREE.MeshStandardMaterial;
  public readonly barryNumberMat: THREE.MeshStandardMaterial;

  constructor() {
    this.hullEnemyTex = this.createHullTexture('#3c4550', '#2b323b', '#6d2320');
    this.hullAlliedTex = this.createHullTexture('#667483', '#525f6d', '#732622');
    this.carrierDeckTex = this.createCarrierDeckTexture();
    this.helipadTex = this.createHelipadTexture();
    this.containerTex = this.createContainerTexture();
    this.barryNumberTex = this.createHullNumberTexture('52');

    this.hullEnemyMat = new THREE.MeshStandardMaterial({
      map: this.hullEnemyTex,
      vertexColors: true,
      roughness: 0.62,
      metalness: 0.34,
    });
    this.hullAlliedMat = new THREE.MeshStandardMaterial({
      map: this.hullAlliedTex,
      vertexColors: true,
      roughness: 0.56,
      metalness: 0.32,
    });
    this.superEnemyMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.58,
      metalness: 0.3,
    });
    this.superAlliedMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.54,
      metalness: 0.28,
    });
    this.carrierDeckMat = new THREE.MeshStandardMaterial({
      map: this.carrierDeckTex,
      roughness: 0.86,
      metalness: 0.14,
    });
    this.helipadMat = new THREE.MeshStandardMaterial({
      map: this.helipadTex,
      roughness: 0.84,
      metalness: 0.12,
    });
    this.containerMat = new THREE.MeshStandardMaterial({
      map: this.containerTex,
      vertexColors: true,
      roughness: 0.68,
      metalness: 0.28,
    });
    this.glassMat = new THREE.MeshStandardMaterial({
      color: 0x0f1822,
      roughness: 0.12,
      metalness: 0.82,
    });
    this.phasedArrayMat = new THREE.MeshStandardMaterial({
      color: 0x2c343d,
      roughness: 0.36,
      metalness: 0.45,
    });
    this.thermalHotMat = new THREE.MeshStandardMaterial({
      color: 0x252b32,
      emissive: 0x000000,
      emissiveIntensity: 0,
      roughness: 0.65,
      metalness: 0.3,
    });
    this.barryNumberMat = new THREE.MeshStandardMaterial({
      map: this.barryNumberTex,
      transparent: true,
      alphaTest: 0.1,
      roughness: 0.65,
      metalness: 0.1,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });
  }

  public setFlirThermalBoost(active: boolean): void {
    if (active) {
      this.hullEnemyMat.emissive.setHex(0x66727f);
      this.hullEnemyMat.emissiveIntensity = 0.42;
      this.superEnemyMat.emissive.setHex(0x748292);
      this.superEnemyMat.emissiveIntensity = 0.46;
      this.carrierDeckMat.emissive.setHex(0x525c68);
      this.carrierDeckMat.emissiveIntensity = 0.35;
      this.containerMat.emissive.setHex(0x4b5560);
      this.containerMat.emissiveIntensity = 0.3;
      this.hullAlliedMat.emissive.setHex(0x52606e);
      this.hullAlliedMat.emissiveIntensity = 0.34;
      this.superAlliedMat.emissive.setHex(0x5a6876);
      this.superAlliedMat.emissiveIntensity = 0.36;
      this.thermalHotMat.emissive.setHex(0xffffff);
      this.thermalHotMat.emissiveIntensity = 1.95;
    } else {
      this.hullEnemyMat.emissive.setHex(0x000000);
      this.hullEnemyMat.emissiveIntensity = 0;
      this.superEnemyMat.emissive.setHex(0x000000);
      this.superEnemyMat.emissiveIntensity = 0;
      this.carrierDeckMat.emissive.setHex(0x000000);
      this.carrierDeckMat.emissiveIntensity = 0;
      this.containerMat.emissive.setHex(0x000000);
      this.containerMat.emissiveIntensity = 0;
      this.hullAlliedMat.emissive.setHex(0x000000);
      this.hullAlliedMat.emissiveIntensity = 0;
      this.superAlliedMat.emissive.setHex(0x000000);
      this.superAlliedMat.emissiveIntensity = 0;
      this.thermalHotMat.emissive.setHex(0x000000);
      this.thermalHotMat.emissiveIntensity = 0;
    }
  }

  private createHullTexture(topHex: string, midHex: string, bootHex: string): THREE.CanvasTexture {
    const w = 512;
    const h = 512;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      // Base steel hull
      const grad = ctx.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0.0, topHex);
      grad.addColorStop(0.72, midHex);
      grad.addColorStop(0.75, '#1b1f24'); // sharp waterline boot stripe
      grad.addColorStop(0.77, bootHex);
      grad.addColorStop(1.0, '#4f1816');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);

      // Horizontal & vertical plate seams
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.16)';
      ctx.lineWidth = 1.5;
      for (let y = 32; y < h * 0.74; y += 44) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
      }
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.12)';
      for (let x = 0; x < w; x += 64) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, h * 0.76);
        ctx.stroke();
      }

      // Subtle vertical salt/rust weathering streaks near waterline
      for (let i = 0; i < 42; i++) {
        const sx = (i * 37) % w;
        const sh = 45 + (i % 5) * 28;
        const isRust = i % 3 === 0;
        const g = ctx.createLinearGradient(sx, h * 0.74 - sh, sx, h * 0.75);
        g.addColorStop(0, isRust ? 'rgba(92,48,26,0)' : 'rgba(210,220,232,0)');
        g.addColorStop(1, isRust ? 'rgba(92,48,26,0.22)' : 'rgba(210,220,232,0.12)');
        ctx.fillStyle = g;
        ctx.fillRect(sx, h * 0.74 - sh, 4 + (i % 4) * 2, sh);
      }
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    return tex;
  }

  private createCarrierDeckTexture(): THREE.CanvasTexture {
    const w = 512;
    const h = 1024;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      // Dark weathered non-skid asphalt
      ctx.fillStyle = '#20262e';
      ctx.fillRect(0, 0, w, h);

      // Subtle longitudinal wear grain
      for (let i = 0; i < 160; i++) {
        const x = (i * 19) % w;
        ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.018)' : 'rgba(0,0,0,0.05)';
        ctx.fillRect(x, 0, 2 + (i % 4), h);
      }

      // Deck perimeter safety lines (amber)
      ctx.strokeStyle = '#d9a441';
      ctx.lineWidth = 5;
      ctx.strokeRect(18, 18, w - 36, h - 36);

      // Angled landing strip running from stern-center-right toward mid-port
      ctx.save();
      ctx.translate(w * 0.42, h * 0.56);
      ctx.rotate(-0.14);
      ctx.fillStyle = 'rgba(18, 22, 27, 0.72)';
      ctx.fillRect(-76, -390, 152, 780);
      // Longitudinal tire skid marks near touchdown zone
      for (let k = -3; k <= 3; k++) {
        ctx.fillStyle = 'rgba(8, 10, 12, 0.42)';
        ctx.fillRect(k * 14 - 3, 60, 6, 260);
      }
      // Dashed white runway centerline
      ctx.strokeStyle = '#e5ebf2';
      ctx.lineWidth = 4;
      ctx.setLineDash([28, 22]);
      ctx.beginPath();
      ctx.moveTo(0, -360);
      ctx.lineTo(0, 360);
      ctx.stroke();
      ctx.setLineDash([]);
      // Red/white foul lines
      ctx.strokeStyle = '#c84238';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(-74, -380);
      ctx.lineTo(-74, 380);
      ctx.moveTo(74, -380);
      ctx.lineTo(74, 380);
      ctx.stroke();
      // Horizontal arresting wires across touchdown zone
      ctx.strokeStyle = '#8b96a3';
      ctx.lineWidth = 3;
      for (const wy of [180, 215, 250, 285]) {
        ctx.beginPath();
        ctx.moveTo(-66, wy);
        ctx.lineTo(66, wy);
        ctx.stroke();
      }
      ctx.restore();

      // Forward ski-jump launch tracks (yellow) running toward bow (y=0)
      ctx.strokeStyle = '#e8a838';
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.moveTo(w * 0.36, 20);
      ctx.lineTo(w * 0.36, h * 0.46);
      ctx.moveTo(w * 0.64, 20);
      ctx.lineTo(w * 0.64, h * 0.46);
      ctx.stroke();

      // Starboard deck elevator outlines along right edge
      ctx.strokeStyle = 'rgba(220, 228, 238, 0.45)';
      ctx.lineWidth = 3;
      ctx.strokeRect(w * 0.8, h * 0.28, 82, 120);
      ctx.strokeRect(w * 0.8, h * 0.68, 82, 120);
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    return tex;
  }

  private createHelipadTexture(): THREE.CanvasTexture {
    const s = 256;
    const canvas = document.createElement('canvas');
    canvas.width = s;
    canvas.height = s;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#262d36';
      ctx.fillRect(0, 0, s, s);
      // Yellow safety border
      ctx.strokeStyle = '#e4b23c';
      ctx.lineWidth = 8;
      ctx.strokeRect(12, 12, s - 24, s - 24);
      // White landing circle
      ctx.strokeStyle = '#edf2f7';
      ctx.lineWidth = 9;
      ctx.beginPath();
      ctx.arc(s * 0.5, s * 0.5, s * 0.34, 0, Math.PI * 2);
      ctx.stroke();
      // Bold H marking
      ctx.fillStyle = '#edf2f7';
      ctx.fillRect(s * 0.36, s * 0.3, 18, s * 0.4);
      ctx.fillRect(s * 0.64 - 18, s * 0.3, 18, s * 0.4);
      ctx.fillRect(s * 0.36, s * 0.5 - 9, s * 0.28, 18);
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  private createContainerTexture(): THREE.CanvasTexture {
    const w = 512;
    const h = 256;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#d8dce2';
      ctx.fillRect(0, 0, w, h);
      // Corrugated vertical steel ribbing
      for (let x = 0; x < w; x += 12) {
        ctx.fillStyle = 'rgba(0,0,0,0.16)';
        ctx.fillRect(x, 0, 5, h);
        ctx.fillStyle = 'rgba(255,255,255,0.12)';
        ctx.fillRect(x + 5, 0, 3, h);
      }
      // Door seam & frame borders
      ctx.strokeStyle = 'rgba(0,0,0,0.34)';
      ctx.lineWidth = 6;
      ctx.strokeRect(3, 3, w - 6, h - 6);
      ctx.beginPath();
      ctx.moveTo(w * 0.5, 0);
      ctx.lineTo(w * 0.5, h);
      ctx.stroke();
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  private createHullNumberTexture(num: string): THREE.CanvasTexture {
    const w = 256;
    const h = 128;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.clearRect(0, 0, w, h);
      ctx.font = '800 94px "Arial Narrow", "Impact", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      // Dark US Navy drop shadow
      ctx.fillStyle = 'rgba(12, 16, 22, 0.85)';
      ctx.fillText(num, w * 0.5 + 5, h * 0.5 + 5);
      // Crisp bright off-white hull numeral
      ctx.fillStyle = '#f2f6fa';
      ctx.fillText(num, w * 0.5, h * 0.5);
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  public dispose(): void {
    this.hullEnemyTex.dispose();
    this.hullAlliedTex.dispose();
    this.carrierDeckTex.dispose();
    this.helipadTex.dispose();
    this.containerTex.dispose();
    this.barryNumberTex.dispose();

    this.hullEnemyMat.dispose();
    this.hullAlliedMat.dispose();
    this.superEnemyMat.dispose();
    this.superAlliedMat.dispose();
    this.carrierDeckMat.dispose();
    this.helipadMat.dispose();
    this.containerMat.dispose();
    this.glassMat.dispose();
    this.phasedArrayMat.dispose();
    this.thermalHotMat.dispose();
    this.barryNumberMat.dispose();
  }
}

function buildCiwsMount(mat: THREE.Material, geometries: THREE.BufferGeometry[]): THREE.Group {
  const g = new THREE.Group();
  const dome = new THREE.CylinderGeometry(1.05, 1.18, 2.2, 8);
  dome.translate(0, 1.1, 0);
  const cap = new THREE.SphereGeometry(1.05, 8, 6);
  cap.translate(0, 2.2, 0);
  const barrel = new THREE.BoxGeometry(0.42, 0.42, 3.1);
  barrel.translate(0, 1.2, -1.55);
  const geo = mergeBucketGeometries([
    { geo: dome, color: 0xe6ecf2 },
    { geo: cap, color: 0xe6ecf2 },
    { geo: barrel, color: 0x1e242c },
  ]);
  geometries.push(geo);
  const m = new THREE.Mesh(geo, mat);
  m.castShadow = false;
  m.receiveShadow = false;
  g.add(m);
  return g;
}

/**
 * 260m Hostile Ski-Jump Aircraft Carrier (Kuznetsov / Shandong class):
 * Flared sculpted hull, curved multi-segment ski-jump bow, angled non-skid flight deck,
 * 5 parked Flanker silhouette jets, stepped island with glass windows, octagonal SPY panels,
 * canted thermal exhaust funnel, lattice mast + rotating search radar, and dual CIWS.
 */
export function buildHostileCarrier(bank: NavalMaterialBank): BuiltShip {
  const root = new THREE.Group();
  const geometries: THREE.BufferGeometry[] = [];
  const hullParts: BucketPart[] = [];
  const superParts: BucketPart[] = [];
  const glassParts: BucketPart[] = [];
  const spyParts: BucketPart[] = [];
  const hotParts: BucketPart[] = [];

  const HULL_LIGHT = 0xc8d0d8;
  const HULL_MID = 0xa2acb8;
  const SUPER_SLATE = 0x4b5563;
  const SUPER_DARK = 0x2c343f;
  const JET_COLOR = 0x2f3b49;
  const JET_NOSE = 0xdbe4ee;

  // Sculpted flared carrier hull (-130 bow to +130 stern)
  const hullGeo = buildLoftedHullGeometry([
    { z: -128, halfBeamKeel: 2.0, halfBeamWater: 5.5, halfBeamDeck: 15.0, keelY: -4.0, waterY: 1.8, deckY: 17.5 },
    { z: -98, halfBeamKeel: 11.5, halfBeamWater: 15.0, halfBeamDeck: 23.0, keelY: -4.0, waterY: 1.8, deckY: 17.5 },
    { z: -40, halfBeamKeel: 17.5, halfBeamWater: 19.5, halfBeamDeck: 27.5, keelY: -4.0, waterY: 1.8, deckY: 17.5 },
    { z: 50, halfBeamKeel: 17.5, halfBeamWater: 19.5, halfBeamDeck: 27.5, keelY: -4.0, waterY: 1.8, deckY: 17.5 },
    { z: 105, halfBeamKeel: 15.5, halfBeamWater: 17.8, halfBeamDeck: 24.5, keelY: -4.0, waterY: 1.8, deckY: 17.5 },
    { z: 130, halfBeamKeel: 12.0, halfBeamWater: 14.5, halfBeamDeck: 20.5, keelY: -4.0, waterY: 1.8, deckY: 17.5 },
  ]);
  hullParts.push({ geo: hullGeo, color: HULL_LIGHT });

  // Overhanging port & starboard sponsons + side deck elevators
  const portSponson = new THREE.BoxGeometry(8.5, 2.2, 138);
  portSponson.translate(-27.0, 17.2, 14.0);
  superParts.push({ geo: portSponson, color: SUPER_SLATE });
  const stbdElev1 = new THREE.BoxGeometry(7.2, 1.4, 24);
  stbdElev1.translate(29.0, 17.5, -24.0);
  superParts.push({ geo: stbdElev1, color: SUPER_DARK });
  const stbdElev2 = new THREE.BoxGeometry(7.2, 1.4, 24);
  stbdElev2.translate(29.0, 17.5, 62.0);
  superParts.push({ geo: stbdElev2, color: SUPER_DARK });

  // Dark flight-deck thickness slab
  const deckSlab = new THREE.BoxGeometry(56.0, 1.2, 232.0);
  deckSlab.translate(0, 18.2, 12.0);
  superParts.push({ geo: deckSlab, color: 0x20262e });

  // Textured main flight-deck top surface (1:1 lengthwise alignment, zero z-fighting)
  const deckTopGeo = new THREE.PlaneGeometry(55.8, 231.6);
  deckTopGeo.rotateX(-Math.PI * 0.5);
  deckTopGeo.translate(0, 18.84, 12.0);
  const deckMesh = new THREE.Mesh(deckTopGeo, bank.carrierDeckMat);
  geometries.push(deckTopGeo);
  root.add(deckMesh);

  // Curved multi-segment Ski-Jump bow ramp (-Z)
  const rampSegs = 5;
  for (let i = 0; i < rampSegs; i++) {
    const t0 = i / rampSegs;
    const t1 = (i + 1) / rampSegs;
    const zSeg = -104 - (t0 + t1) * 0.5 * 28.0;
    const pitch = (4.5 + t0 * 11.0) * DEG_TO_RAD;
    const ySeg = 18.5 + t0 * t0 * 4.4 + t0 * 1.4;
    const seg = new THREE.BoxGeometry(26.0 - t0 * 4.0, 1.8, 6.8);
    seg.rotateX(pitch);
    seg.translate(0, ySeg, zSeg);
    superParts.push({ geo: seg, color: SUPER_DARK });
  }

  // Stepped starboard island superstructure
  const islandBase = new THREE.BoxGeometry(11.6, 12.0, 44.0);
  islandBase.translate(22.5, 24.6, 12.0);
  superParts.push({ geo: islandBase, color: SUPER_SLATE });
  const islandMid = new THREE.BoxGeometry(10.2, 7.2, 28.0);
  islandMid.translate(22.5, 33.8, 10.0);
  superParts.push({ geo: islandMid, color: HULL_MID });
  const bridge = new THREE.BoxGeometry(12.8, 4.2, 14.0);
  bridge.translate(22.5, 35.6, 1.5);
  superParts.push({ geo: bridge, color: SUPER_SLATE });
  // Dark glass bridge window band
  const bWin = new THREE.BoxGeometry(13.0, 1.6, 10.5);
  bWin.translate(22.5, 36.2, -0.5);
  glassParts.push({ geo: bWin, color: 0xffffff });

  // 4 octagonal phased-array radar panels on island faces
  for (const [px, py, pz, ry] of [
    [22.5, 31.2, -10.1, 0],
    [28.5, 31.2, 2.0, Math.PI * 0.5],
    [22.5, 31.2, 24.2, Math.PI],
    [16.5, 31.2, 2.0, -Math.PI * 0.5],
  ]) {
    const panel = new THREE.CylinderGeometry(2.1, 2.1, 0.45, 8);
    panel.rotateX(Math.PI * 0.5);
    panel.rotateY(ry);
    panel.translate(px, py, pz);
    spyParts.push({ geo: panel, color: 0xffffff });
  }

  // Canted exhaust funnel (thermal hot signature)
  const funnel = new THREE.BoxGeometry(7.2, 8.2, 14.0);
  funnel.rotateX(0.14);
  funnel.translate(22.5, 35.2, 20.5);
  hotParts.push({ geo: funnel, color: 0xffffff });

  // Tiered radar mast
  const mastLower = new THREE.CylinderGeometry(1.4, 2.4, 8.0, 6);
  mastLower.translate(22.5, 41.0, 8.5);
  superParts.push({ geo: mastLower, color: SUPER_DARK });
  const mastUpper = new THREE.CylinderGeometry(0.55, 1.1, 6.2, 6);
  mastUpper.translate(22.5, 46.8, 8.5);
  superParts.push({ geo: mastUpper, color: SUPER_DARK });

  // 5 parked Flanker/Su-33 silhouette jets along starboard parking spots
  for (const [jx, jz, rotY] of [
    [14.5, 48, -0.35],
    [14.5, 70, -0.35],
    [14.5, 92, -0.35],
    [4.5, 108, -0.2],
    [-14.5, 94, 0.25],
  ]) {
    const fus = new THREE.BoxGeometry(2.2, 1.3, 14.5);
    fus.rotateY(rotY);
    fus.translate(jx, 19.6, jz);
    superParts.push({ geo: fus, color: JET_COLOR });
    const wing = new THREE.BoxGeometry(10.8, 0.35, 4.6);
    wing.rotateY(rotY);
    wing.translate(jx, 19.5, jz + 0.8);
    superParts.push({ geo: wing, color: JET_COLOR });
    const radome = new THREE.ConeGeometry(0.85, 3.2, 6);
    radome.rotateX(-Math.PI * 0.5);
    radome.rotateY(rotY);
    radome.translate(jx - Math.sin(rotY) * 8.4, 19.6, jz - Math.cos(rotY) * 8.4);
    superParts.push({ geo: radome, color: JET_NOSE });
    for (const sx of [-1.2, 1.2]) {
      const fin = new THREE.BoxGeometry(0.28, 2.2, 2.6);
      fin.rotateY(rotY);
      fin.translate(
        jx + Math.cos(rotY) * sx + Math.sin(rotY) * 5.2,
        20.8,
        jz - Math.sin(rotY) * sx + Math.cos(rotY) * 5.2
      );
      superParts.push({ geo: fin, color: JET_COLOR });
    }
  }

  // Secondary aft port CIWS sponson
  const aftMount = new THREE.BoxGeometry(4.4, 3.0, 4.4);
  aftMount.translate(-26.5, 18.2, 104);
  superParts.push({ geo: aftMount, color: SUPER_SLATE });

  const hullMerged = mergeBucketGeometries(hullParts);
  const superMerged = mergeBucketGeometries(superParts);
  const glassMerged = mergeBucketGeometries(glassParts);
  const spyMerged = mergeBucketGeometries(spyParts);
  const hotMerged = mergeBucketGeometries(hotParts);
  geometries.push(hullMerged, superMerged, glassMerged, spyMerged, hotMerged);

  root.add(new THREE.Mesh(hullMerged, bank.hullEnemyMat));
  root.add(new THREE.Mesh(superMerged, bank.superEnemyMat));
  root.add(new THREE.Mesh(glassMerged, bank.glassMat));
  root.add(new THREE.Mesh(spyMerged, bank.phasedArrayMat));
  root.add(new THREE.Mesh(hotMerged, bank.thermalHotMat));

  // Rotating air-search radar bar
  const radarGeo = new THREE.BoxGeometry(14.5, 1.9, 1.0);
  geometries.push(radarGeo);
  const radarMesh = new THREE.Mesh(radarGeo, bank.superEnemyMat);
  radarMesh.position.set(22.5, 45.6, 8.5);
  root.add(radarMesh);

  // Primary starboard forward CIWS pivot
  const ciwsPivot = buildCiwsMount(bank.superEnemyMat, geometries);
  ciwsPivot.position.set(25.0, 19.6, -48.0);
  root.add(ciwsPivot);

  return { root, radarMesh, ciwsPivot, geometries };
}

/**
 * 155m Sculpted Guided-Missile Destroyer (Type-055 / Arleigh Burke DDG):
 * Sharp raked clipper bow, red waterline band, tumblehome stealth sides, stern 'H' helipad,
 * twin hangar bays, 127mm deck gun, fore/aft VLS cell grids, faceted bridge with glass windows,
 * 4 octagonal SPY/Aegis radar panels, dual raked exhaust funnels, tapered mast + rotating radar,
 * and optional crisp US Navy "52" bow hull numerals for USS BARRY · DDG-52.
 */
export function buildSculptedDestroyer(bank: NavalMaterialBank, isAllied: boolean): BuiltShip {
  const root = new THREE.Group();
  const geometries: THREE.BufferGeometry[] = [];
  const hullParts: BucketPart[] = [];
  const superParts: BucketPart[] = [];
  const glassParts: BucketPart[] = [];
  const spyParts: BucketPart[] = [];
  const hotParts: BucketPart[] = [];

  const HULL_TINT = isAllied ? 0xe0e8f0 : 0xc0cad4;
  const SUPER_COLOR = isAllied ? 0x627080 : 0x46515e;
  const DARK_STEEL = 0x262d36;
  const VLS_COLOR = 0x333c46;

  // Sharp raked clipper hull (-78 bow to +78 stern)
  const hullGeo = buildLoftedHullGeometry([
    { z: -78, halfBeamKeel: 0.25, halfBeamWater: 0.9, halfBeamDeck: 2.8, keelY: -2.6, waterY: 1.4, deckY: 8.8 },
    { z: -56, halfBeamKeel: 3.2, halfBeamWater: 6.2, halfBeamDeck: 8.4, keelY: -2.8, waterY: 1.4, deckY: 8.4 },
    { z: -26, halfBeamKeel: 7.4, halfBeamWater: 9.8, halfBeamDeck: 10.6, keelY: -3.0, waterY: 1.4, deckY: 7.8 },
    { z: 32, halfBeamKeel: 7.6, halfBeamWater: 9.9, halfBeamDeck: 10.6, keelY: -3.0, waterY: 1.4, deckY: 7.4 },
    { z: 62, halfBeamKeel: 6.4, halfBeamWater: 8.6, halfBeamDeck: 9.2, keelY: -2.8, waterY: 1.4, deckY: 6.8 },
    { z: 78, halfBeamKeel: 5.4, halfBeamWater: 7.4, halfBeamDeck: 8.2, keelY: -2.4, waterY: 1.4, deckY: 6.6 },
  ]);
  hullParts.push({ geo: hullGeo, color: HULL_TINT });

  // Stern Helipad 'H' deck marking
  const padGeo = new THREE.PlaneGeometry(15.2, 19.5);
  padGeo.rotateX(-Math.PI * 0.5);
  padGeo.translate(0, 6.88, 63.0);
  geometries.push(padGeo);
  root.add(new THREE.Mesh(padGeo, bank.helipadMat));

  // Forward 127mm stealth turret + barrel
  const turret = new THREE.CylinderGeometry(1.9, 2.6, 2.6, 6);
  turret.translate(0, 9.2, -55.0);
  superParts.push({ geo: turret, color: SUPER_COLOR });
  const barrel = new THREE.CylinderGeometry(0.26, 0.32, 7.6, 6);
  barrel.rotateX(Math.PI * 0.5);
  barrel.translate(0, 9.5, -60.2);
  superParts.push({ geo: barrel, color: DARK_STEEL });

  // Recessed VLS vertical launch cell deck grids (fore & aft)
  const vlsFore = new THREE.BoxGeometry(7.2, 0.7, 9.2);
  vlsFore.translate(0, 8.25, -42.5);
  superParts.push({ geo: vlsFore, color: VLS_COLOR });
  const vlsAft = new THREE.BoxGeometry(7.8, 0.7, 8.4);
  vlsAft.translate(0, 12.65, 22.0);
  superParts.push({ geo: vlsAft, color: VLS_COLOR });

  // Faceted stealth bridge superstructure
  const deckHouse = new THREE.BoxGeometry(13.8, 7.8, 30.0);
  deckHouse.translate(0, 11.4, -15.0);
  superParts.push({ geo: deckHouse, color: SUPER_COLOR });
  const bridge = new THREE.BoxGeometry(14.8, 3.6, 11.0);
  bridge.translate(0, 17.0, -23.0);
  superParts.push({ geo: bridge, color: SUPER_COLOR });
  // Dark glass bridge window strip
  const bridgeWin = new THREE.BoxGeometry(15.0, 1.35, 6.2);
  bridgeWin.translate(0, 17.4, -25.6);
  glassParts.push({ geo: bridgeWin, color: 0xffffff });

  // 4 octagonal SPY/Aegis phased-array radar panels
  for (const [px, py, pz, ry] of [
    [-4.2, 13.6, -30.1, -0.25],
    [4.2, 13.6, -30.1, 0.25],
    [-7.05, 13.6, -18.0, -Math.PI * 0.5],
    [7.05, 13.6, -18.0, Math.PI * 0.5],
  ]) {
    const spy = new THREE.CylinderGeometry(1.9, 1.9, 0.4, 8);
    spy.rotateX(Math.PI * 0.5);
    spy.rotateY(ry);
    spy.translate(px, py, pz);
    spyParts.push({ geo: spy, color: 0xffffff });
  }

  // Dual raked exhaust funnels (thermal signature)
  for (const fz of [-1.5, 13.5]) {
    const funnel = new THREE.BoxGeometry(6.4, 7.4, 8.2);
    funnel.rotateX(0.16);
    funnel.translate(0, 16.0, fz);
    hotParts.push({ geo: funnel, color: 0xffffff });
  }

  // Aft twin helicopter hangar bay block
  const hangar = new THREE.BoxGeometry(14.4, 6.4, 24.0);
  hangar.translate(0, 10.6, 36.0);
  superParts.push({ geo: hangar, color: SUPER_COLOR });
  for (const hx of [-3.6, 3.6]) {
    const door = new THREE.BoxGeometry(4.8, 4.6, 0.5);
    door.translate(hx, 9.6, 48.1);
    glassParts.push({ geo: door, color: 0xffffff });
  }

  // Tapered stealth radar mast
  const mastBase = new THREE.CylinderGeometry(1.2, 2.5, 9.2, 6);
  mastBase.translate(0, 22.8, -10.0);
  superParts.push({ geo: mastBase, color: DARK_STEEL });

  const hullMerged = mergeBucketGeometries(hullParts);
  const superMerged = mergeBucketGeometries(superParts);
  const glassMerged = mergeBucketGeometries(glassParts);
  const spyMerged = mergeBucketGeometries(spyParts);
  const hotMerged = mergeBucketGeometries(hotParts);
  geometries.push(hullMerged, superMerged, glassMerged, spyMerged, hotMerged);

  root.add(new THREE.Mesh(hullMerged, isAllied ? bank.hullAlliedMat : bank.hullEnemyMat));
  root.add(new THREE.Mesh(superMerged, isAllied ? bank.superAlliedMat : bank.superEnemyMat));
  root.add(new THREE.Mesh(glassMerged, bank.glassMat));
  root.add(new THREE.Mesh(spyMerged, bank.phasedArrayMat));
  root.add(new THREE.Mesh(hotMerged, bank.thermalHotMat));

  // Optional crisp bow hull number "52" plates for USS BARRY · DDG-52
  if (isAllied) {
    const numGeo = new THREE.PlaneGeometry(8.5, 4.2);
    geometries.push(numGeo);
    const numStbd = new THREE.Mesh(numGeo, bank.barryNumberMat);
    numStbd.position.set(7.6, 5.4, -52.0);
    numStbd.rotation.y = Math.PI * 0.5 - 0.14;
    const numPort = new THREE.Mesh(numGeo, bank.barryNumberMat);
    numPort.position.set(-7.6, 5.4, -52.0);
    numPort.rotation.y = -Math.PI * 0.5 + 0.14;
    root.add(numStbd, numPort);
  }

  // Rotating search radar
  const radarGeo = new THREE.BoxGeometry(11.6, 1.4, 0.9);
  geometries.push(radarGeo);
  const radarMesh = new THREE.Mesh(radarGeo, isAllied ? bank.superAlliedMat : bank.superEnemyMat);
  radarMesh.position.set(0, 27.6, -10.0);
  root.add(radarMesh);

  // CIWS turret
  const ciwsPivot = buildCiwsMount(isAllied ? bank.superAlliedMat : bank.superEnemyMat, geometries);
  ciwsPivot.position.set(0, 14.0, isAllied ? 12.0 : 26.0);
  root.add(ciwsPivot);

  return { root, radarMesh, ciwsPivot, geometries };
}

/**
 * 125m Modern Stealth Frigate (FFG):
 * Lean tumblehome hull, raked bow, stern 'H' helipad + single hangar, 76mm gun,
 * forward VLS pad, angled midships quad box ASM launchers, enclosed pyramid mast + rotating radar.
 */
export function buildSculptedFrigate(bank: NavalMaterialBank): BuiltShip {
  const root = new THREE.Group();
  const geometries: THREE.BufferGeometry[] = [];
  const hullParts: BucketPart[] = [];
  const superParts: BucketPart[] = [];
  const glassParts: BucketPart[] = [];
  const hotParts: BucketPart[] = [];

  const HULL_TINT = 0xc2ccd6;
  const SUPER_COLOR = 0x4b5563;
  const DARK_STEEL = 0x262d36;

  // Sculpted stealth frigate hull (-62 bow to +62 stern)
  const hullGeo = buildLoftedHullGeometry([
    { z: -62, halfBeamKeel: 0.2, halfBeamWater: 0.8, halfBeamDeck: 2.2, keelY: -2.2, waterY: 1.2, deckY: 7.4 },
    { z: -40, halfBeamKeel: 2.8, halfBeamWater: 5.4, halfBeamDeck: 6.4, keelY: -2.4, waterY: 1.2, deckY: 7.0 },
    { z: -12, halfBeamKeel: 5.8, halfBeamWater: 7.6, halfBeamDeck: 7.0, keelY: -2.6, waterY: 1.2, deckY: 6.6 },
    { z: 30, halfBeamKeel: 5.8, halfBeamWater: 7.6, halfBeamDeck: 6.8, keelY: -2.6, waterY: 1.2, deckY: 6.2 },
    { z: 62, halfBeamKeel: 4.8, halfBeamWater: 6.4, halfBeamDeck: 6.0, keelY: -2.2, waterY: 1.2, deckY: 5.8 },
  ]);
  hullParts.push({ geo: hullGeo, color: HULL_TINT });

  // Stern Helipad
  const padGeo = new THREE.PlaneGeometry(11.0, 15.5);
  padGeo.rotateX(-Math.PI * 0.5);
  padGeo.translate(0, 6.05, 49.0);
  geometries.push(padGeo);
  root.add(new THREE.Mesh(padGeo, bank.helipadMat));

  // Forward 76mm gun turret + VLS pad
  const turret = new THREE.CylinderGeometry(1.4, 1.9, 2.1, 6);
  turret.translate(0, 7.6, -42.0);
  superParts.push({ geo: turret, color: SUPER_COLOR });
  const barrel = new THREE.CylinderGeometry(0.18, 0.22, 5.4, 6);
  barrel.rotateX(Math.PI * 0.5);
  barrel.translate(0, 7.8, -45.5);
  superParts.push({ geo: barrel, color: DARK_STEEL });

  const vls = new THREE.BoxGeometry(5.0, 0.6, 5.8);
  vls.translate(0, 7.0, -30.5);
  superParts.push({ geo: vls, color: 0x333c46 });

  // Faceted bridge + glass windows
  const bridgeBase = new THREE.BoxGeometry(10.8, 6.4, 24.0);
  bridgeBase.translate(0, 9.6, -12.0);
  superParts.push({ geo: bridgeBase, color: SUPER_COLOR });
  const bridgeWin = new THREE.BoxGeometry(11.0, 1.25, 4.8);
  bridgeWin.translate(0, 11.4, -21.8);
  glassParts.push({ geo: bridgeWin, color: 0xffffff });

  // Enclosed pyramid stealth radar mast
  const pyramid = new THREE.ConeGeometry(4.4, 10.6, 4);
  pyramid.rotateY(Math.PI * 0.25);
  pyramid.translate(0, 16.5, -8.0);
  superParts.push({ geo: pyramid, color: DARK_STEEL });

  // Angled midships quad box ASM canister launchers
  for (const sx of [-3.6, 3.6]) {
    const asm = new THREE.BoxGeometry(2.2, 1.8, 5.6);
    asm.rotateX(0.45);
    asm.translate(sx, 9.2, 6.5);
    superParts.push({ geo: asm, color: 0x384350 });
  }

  // Single angled exhaust stack (thermal signature)
  const funnel = new THREE.BoxGeometry(4.8, 6.0, 6.2);
  funnel.rotateX(0.18);
  funnel.translate(0, 11.6, 12.5);
  hotParts.push({ geo: funnel, color: 0xffffff });

  // Single stern hangar
  const hangar = new THREE.BoxGeometry(10.4, 5.6, 17.0);
  hangar.translate(0, 9.0, 26.5);
  superParts.push({ geo: hangar, color: SUPER_COLOR });
  const hDoor = new THREE.BoxGeometry(5.2, 4.0, 0.5);
  hDoor.translate(0, 8.2, 35.1);
  glassParts.push({ geo: hDoor, color: 0xffffff });

  const hullMerged = mergeBucketGeometries(hullParts);
  const superMerged = mergeBucketGeometries(superParts);
  const glassMerged = mergeBucketGeometries(glassParts);
  const hotMerged = mergeBucketGeometries(hotParts);
  geometries.push(hullMerged, superMerged, glassMerged, hotMerged);

  root.add(new THREE.Mesh(hullMerged, bank.hullEnemyMat));
  root.add(new THREE.Mesh(superMerged, bank.superEnemyMat));
  root.add(new THREE.Mesh(glassMerged, bank.glassMat));
  root.add(new THREE.Mesh(hotMerged, bank.thermalHotMat));

  const radarGeo = new THREE.BoxGeometry(7.6, 1.0, 0.75);
  geometries.push(radarGeo);
  const radarMesh = new THREE.Mesh(radarGeo, bank.superEnemyMat);
  radarMesh.position.set(0, 22.1, -8.0);
  root.add(radarMesh);

  const ciwsPivot = buildCiwsMount(bank.superEnemyMat, geometries);
  ciwsPivot.position.set(0, 11.8, 16.0);
  root.add(ciwsPivot);

  return { root, radarMesh, ciwsPivot, geometries };
}

/**
 * 140m Commercial Container / Supply Ship (CARGO):
 * Bulbous/raked bow, red waterline band, multi-tier irregular stacks of corrugated shipping
 * containers (realistic varied colors), 3 tall angled deck cranes, tall white/off-white aft
 * accommodation bridge with dark glass window strips, bridge wings, mast, and thermal funnel.
 */
export function buildSculptedCargo(bank: NavalMaterialBank, variantB: boolean): BuiltShip {
  const root = new THREE.Group();
  const geometries: THREE.BufferGeometry[] = [];
  const hullParts: BucketPart[] = [];
  const superParts: BucketPart[] = [];
  const glassParts: BucketPart[] = [];
  const contParts: BucketPart[] = [];
  const hotParts: BucketPart[] = [];

  const HULL_TINT = variantB ? 0x8e98a4 : 0x768290;
  const BRIDGE_WHITE = 0xe8edf2;
  const CRANE_YELLOW = 0xdba02c;
  const PALETTE = [0x9e3428, 0x26486e, 0xc28a2e, 0x2f5e48, 0x4b5563];

  // Sculpted freighter hull (-70 bow to +70 stern)
  const hullGeo = buildLoftedHullGeometry([
    { z: -70, halfBeamKeel: 0.9, halfBeamWater: 1.8, halfBeamDeck: 4.5, keelY: -3.2, waterY: 1.4, deckY: 10.6 },
    { z: -52, halfBeamKeel: 8.6, halfBeamWater: 10.6, halfBeamDeck: 11.8, keelY: -3.4, waterY: 1.4, deckY: 9.8 },
    { z: 38, halfBeamKeel: 10.2, halfBeamWater: 12.0, halfBeamDeck: 12.2, keelY: -3.4, waterY: 1.4, deckY: 9.4 },
    { z: 70, halfBeamKeel: 8.2, halfBeamWater: 10.4, halfBeamDeck: 11.4, keelY: -3.0, waterY: 1.4, deckY: 9.8 },
  ]);
  hullParts.push({ geo: hullGeo, color: HULL_TINT });

  // Raised forecastle deck at bow
  const fcastle = new THREE.BoxGeometry(19.0, 2.6, 16.0);
  fcastle.translate(0, 11.0, -56.0);
  superParts.push({ geo: fcastle, color: 0x3b444f });

  // Varied multi-tier corrugated shipping container stacks
  for (let row = 0; row < 5; row++) {
    const cz = -38.0 + row * 16.5;
    for (let col = -1; col <= 1; col++) {
      const tiers = 2 + ((row * 3 + Math.abs(col) * 2 + (variantB ? 1 : 0)) % 3);
      for (let t = 0; t < tiers; t++) {
        const box = new THREE.BoxGeometry(6.2, 2.8, 13.8);
        box.translate(col * 6.9, 10.9 + t * 2.85, cz);
        const color = PALETTE[(row * 5 + col + t + (variantB ? 2 : 0) + 10) % PALETTE.length];
        contParts.push({ geo: box, color });
      }
    }
  }

  // 3 tall angled yellow cargo deck cranes
  for (const cz of [-28.0, -4.0, 20.0]) {
    const post = new THREE.CylinderGeometry(0.9, 1.1, 13.0, 6);
    post.translate(0, 15.8, cz);
    superParts.push({ geo: post, color: CRANE_YELLOW });
    const boom = new THREE.BoxGeometry(1.1, 1.0, 16.5);
    boom.rotateX(-0.38);
    boom.translate(0, 22.8, cz - 5.6);
    superParts.push({ geo: boom, color: CRANE_YELLOW });
  }

  // Tall white/off-white aft accommodation superstructure + bridge wings
  const accom = new THREE.BoxGeometry(19.2, 16.5, 16.0);
  accom.translate(0, 17.8, 52.0);
  superParts.push({ geo: accom, color: BRIDGE_WHITE });
  const wings = new THREE.BoxGeometry(24.8, 2.8, 5.8);
  wings.translate(0, 24.4, 48.0);
  superParts.push({ geo: wings, color: BRIDGE_WHITE });
  const winStrip = new THREE.BoxGeometry(21.2, 1.6, 5.9);
  winStrip.translate(0, 24.6, 47.0);
  glassParts.push({ geo: winStrip, color: 0xffffff });
  const mast = new THREE.CylinderGeometry(0.45, 0.85, 8.2, 6);
  mast.translate(0, 30.2, 49.0);
  superParts.push({ geo: mast, color: 0xc8d0d8 });

  // Funnel (thermal hot signature)
  const stack = new THREE.BoxGeometry(6.4, 6.2, 7.6);
  stack.translate(0, 26.8, 57.5);
  hotParts.push({ geo: stack, color: 0xffffff });

  const hullMerged = mergeBucketGeometries(hullParts);
  const superMerged = mergeBucketGeometries(superParts);
  const glassMerged = mergeBucketGeometries(glassParts);
  const contMerged = mergeBucketGeometries(contParts);
  const hotMerged = mergeBucketGeometries(hotParts);
  geometries.push(hullMerged, superMerged, glassMerged, contMerged, hotMerged);

  root.add(new THREE.Mesh(hullMerged, bank.hullEnemyMat));
  root.add(new THREE.Mesh(superMerged, bank.superEnemyMat));
  root.add(new THREE.Mesh(glassMerged, bank.glassMat));
  root.add(new THREE.Mesh(contMerged, bank.containerMat));
  root.add(new THREE.Mesh(hotMerged, bank.thermalHotMat));

  return { root, radarMesh: null, ciwsPivot: null, geometries };
}
