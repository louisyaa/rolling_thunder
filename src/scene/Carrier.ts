import * as THREE from 'three';
import { AssetRegistry } from '../assets/AssetProbe';
import type { WeatherPreset } from '../types';

export const CARRIER_DECK_HEIGHT = 20.0;
const DECK_HEIGHT = CARRIER_DECK_HEIGHT;

export const CAT1_X = 7.4;
export const CAT1_START_Z = -103.5;
export const CAT1_SHUTTLE_START_Z = -109.5;
export const CAT1_SHUTTLE_END_Z = -162.0;

export const ANGLED_DECK_ORIGIN_X = -14.5;
export const ANGLED_DECK_ORIGIN_Z = 66.0;
export const ANGLED_DECK_YAW_RAD = THREE.MathUtils.degToRad(9.1);
/** Local Z along the angled landing strip: Wire 1 (aftmost) -> Wire 4 (forwardmost) */
export const ARRESTING_WIRE_LOCAL_Z: ReadonlyArray<number> = [50, 38, 26, 14];

/**
 * Exact 333m x 77m CVN-76 Nimitz-class flight deck polygon in carrier-local (x, z) meters.
 * Bow = -Z (-166.5), Stern = +Z (+166.5), Starboard = +X (+34.0), Port angled deck = -X (-42.5).
 * Every deck surface, catwalk, railing, and deck-edge light derives strictly from this polygon.
 */
export const CARRIER_DECK_POLYGON_XZ: ReadonlyArray<[number, number]> = [
  [-20.5, -166.5], // Port bow corner
  [20.5, -166.5], // Starboard bow corner
  [30.5, -108.0], // Starboard forward sponson flare
  [34.0, -74.0], // Starboard mid-forward
  [34.0, 136.0], // Starboard aft
  [27.0, 166.5], // Starboard stern transom
  [-27.0, 166.5], // Port stern transom
  [-42.5, 92.0], // Port angled landing deck aft overhang
  [-42.5, -48.0], // Port angled waist catapult overhang
  [-25.5, -118.0], // Port bow taper
];
const DECK_POLYGON_XZ = CARRIER_DECK_POLYGON_XZ;

interface ElevatorSpec {
  x: number;
  z: number;
  w: number;
  l: number;
  side: 'stbd' | 'port';
}

const ELEVATORS: ReadonlyArray<ElevatorSpec> = [
  { x: 34.0, z: -62, w: 10.8, l: 21.5, side: 'stbd' }, // Elev 1 (fwd of island)
  { x: 34.0, z: -16, w: 10.8, l: 21.5, side: 'stbd' }, // Elev 2 (just fwd of island)
  { x: 34.0, z: 86, w: 10.8, l: 21.5, side: 'stbd' }, // Elev 3 (aft of island)
  { x: -37.2, z: 112, w: 10.8, l: 21.5, side: 'port' }, // Elev 4 (port aft)
];

export interface CarrierCallbacks {
  onDeckHeightChange?: (deckHeight: number) => void;
}

/**
 * High-resolution Studio CVN-76 Nimitz-Class Aircraft Carrier (333m x 77m).
 * Uses a 4096x1024 anisotropic deck-markings texture combined with a high-frequency
 * 512x512 tiling non-skid asphalt normal + roughness map for zero pixelation,
 * zero plastic glare, low draw calls (60 FPS), and exact hull-aligned deck lights.
 */
export class Carrier {
  public readonly group = new THREE.Group();

  private readonly registry: AssetRegistry;
  private readonly maxAnisotropy: number;

  private readonly floodLights: THREE.PointLight[] = [];
  private readonly floodLampMeshes: THREE.Mesh[] = [];
  private readonly bridgeWindowMaterials: THREE.MeshStandardMaterial[] = [];
  private readonly radarSpinners: { obj: THREE.Object3D; speed: number }[] = [];
  private readonly mastBeaconMaterials: THREE.MeshBasicMaterial[] = [];

  private deckMaterial!: THREE.MeshStandardMaterial;
  private deckEdgeLightMaterial!: THREE.MeshBasicMaterial;
  private lineupLightMaterial: THREE.MeshBasicMaterial | null = null;
  private meatballMaterials: THREE.MeshBasicMaterial[] = [];
  private cat1ShuttleMesh: THREE.Mesh | null = null;

  constructor(
    registry: AssetRegistry,
    maxAnisotropy = 8,
    _callbacks: CarrierCallbacks = {}
  ) {
    this.registry = registry;
    this.maxAnisotropy = Math.max(1, Math.min(16, Math.floor(maxAnisotropy || 1)));

    this.buildStudioNimitz();
    this.buildDeckHardware();
    this.buildIslandSuperstructure();
    this.buildWeaponsSponsons();
    this.buildPerimeterCatwalkAndLights();
    this.buildDeckFloodlights();

    this.registry.setStatus('CVN-76 STUDIO', 'LOADED');
  }

  public getDeckHeight(): number {
    return DECK_HEIGHT;
  }

  public setCat1ShuttleZ(z: number): void {
    if (this.cat1ShuttleMesh) {
      this.cat1ShuttleMesh.position.z = THREE.MathUtils.clamp(
        z,
        CAT1_SHUTTLE_END_Z,
        CAT1_SHUTTLE_START_Z
      );
    }
  }

  /**
   * Exact point-in-polygon check against the 333m x 77m CVN-76 flight deck polygon
   * in carrier-local (x, z) meters.
   */
  public isPointOnDeck(localX: number, localZ: number): boolean {
    let inside = false;
    const poly = DECK_POLYGON_XZ;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, zi] = poly[i];
      const [xj, zj] = poly[j];
      const intersect =
        zi > localZ !== zj > localZ &&
        localX < ((xj - xi) * (localZ - zi)) / (zj - zi + 1e-9) + xi;
      if (intersect) inside = !inside;
    }
    return inside;
  }

  /**
   * Checks whether a carrier-local point lies inside the starboard island superstructure volume.
   */
  public isInsideIsland(localX: number, localY: number, localZ: number): boolean {
    return (
      localX > 19.0 &&
      localX < 36.0 &&
      localZ > 3.0 &&
      localZ < 44.0 &&
      localY >= DECK_HEIGHT - 1.0 &&
      localY < DECK_HEIGHT + 56.0
    );
  }

  public setWeather(preset: WeatherPreset): void {
    const isNightStorm = preset === 'N-STORM';
    const isNight = preset === 'NIGHT' || preset === 'N-CLOUD';
    const isWetStorm = preset === 'STORM' || isNightStorm;
    const isDarkNight = isNight || isNightStorm;
    const isDawn = preset === 'DAWN';
    const isGolden = preset === 'GOLDEN';

    // Matte anti-skid asphalt in NOON/GOLDEN/DAWN/NIGHT;
    // realistic rain-slicked wet specular reflections in STORM and N-STORM.
    this.deckMaterial.roughness = isNightStorm ? 0.32 : isWetStorm ? 0.38 : 0.88;
    this.deckMaterial.metalness = isNightStorm ? 0.14 : isWetStorm ? 0.12 : 0.05;
    this.deckMaterial.envMapIntensity = isNightStorm ? 0.72 : isWetStorm ? 0.65 : isNight ? 0.45 : 0.35;
    this.deckMaterial.normalScale.set(isWetStorm ? 0.48 : 0.72, isWetStorm ? 0.48 : 0.72);
    this.deckMaterial.needsUpdate = true;

    // Warm carrier island floodlights cast dramatic pools across deck & parked jets at night/storm
    const floodIntensity = isNightStorm
      ? 920
      : isNight
        ? 740
        : isWetStorm
          ? 720
          : isDawn
            ? 240
            : isGolden
              ? 120
              : 0;
    const lampEmissive = isDarkNight ? 3.4 : isWetStorm ? 2.8 : isDawn ? 1.4 : isGolden ? 0.7 : 0.08;
    for (const light of this.floodLights) {
      light.intensity = floodIntensity;
    }
    for (const mesh of this.floodLampMeshes) {
      const mat = mesh.material as THREE.MeshStandardMaterial;
      mat.emissiveIntensity = lampEmissive;
    }

    // Warm glowing recessed Pri-Fly & navigation bridge windows
    const windowGlow = isDarkNight ? 1.65 : isWetStorm ? 1.15 : isDawn ? 0.85 : isGolden ? 0.45 : 0.05;
    for (const mat of this.bridgeWindowMaterials) {
      mat.emissiveIntensity = windowGlow;
    }

    // Perimeter deck-edge lights & angled landing strip centerline lineup lights
    this.deckEdgeLightMaterial.opacity = isDarkNight
      ? 1.0
      : isWetStorm
        ? 0.98
        : isDawn
          ? 0.82
          : isGolden
            ? 0.58
            : 0.28;

    if (this.lineupLightMaterial) {
      this.lineupLightMaterial.opacity = isDarkNight
        ? 1.0
        : isWetStorm
          ? 0.88
          : isDawn
            ? 0.72
            : isGolden
              ? 0.35
              : 0.08;
    }

    // IFLOLS optical landing system ("Meatball") crisp glow
    const meatballOpacity = isDarkNight || isWetStorm ? 1.0 : isDawn ? 0.95 : 0.82;
    for (const mat of this.meatballMaterials) {
      mat.opacity = meatballOpacity;
    }
  }

  public update(delta: number, elapsed: number): void {
    for (const spinner of this.radarSpinners) {
      spinner.obj.rotation.y += delta * spinner.speed;
    }

    // Aviation masthead obstruction beacon pulse
    const pulse = (elapsed % 1.4) < 0.55 ? 1.0 : 0.18;
    for (const mat of this.mastBeaconMaterials) {
      mat.opacity = pulse;
    }
  }

  /**
   * Flared Haze Gray (#5c6570) hull, dark red waterline boot-top,
   * 4 recessed deck-edge elevators, and razor-sharp matte non-skid flight deck.
   */
  private buildStudioNimitz(): void {
    const hullGrayMat = new THREE.MeshStandardMaterial({
      color: 0x5c6570,
      roughness: 0.78,
      metalness: 0.18,
      envMapIntensity: 0.45,
    });
    const hullShadeMat = new THREE.MeshStandardMaterial({
      color: 0x454e58,
      roughness: 0.82,
      metalness: 0.2,
      envMapIntensity: 0.4,
    });
    const waterlineRedMat = new THREE.MeshStandardMaterial({
      color: 0x6b2222,
      roughness: 0.84,
      metalness: 0.08,
      envMapIntensity: 0.3,
    });
    const darkSteelMat = new THREE.MeshStandardMaterial({
      color: 0x2c333b,
      roughness: 0.72,
      metalness: 0.35,
      envMapIntensity: 0.45,
    });

    // Submerged & waterline red anti-fouling boot-top (y = -11.5 to +1.8)
    const lowerHull = new THREE.Mesh(new THREE.BoxGeometry(39.5, 13.3, 298), waterlineRedMat);
    lowerHull.position.set(0, -4.85, 6);
    this.group.add(lowerHull);

    // Tapered underwater/waterline bow prow
    const bowKeel = new THREE.Mesh(new THREE.CylinderGeometry(3.2, 19.5, 42, 4), waterlineRedMat);
    bowKeel.rotation.x = Math.PI / 2;
    bowKeel.rotation.y = Math.PI / 4;
    bowKeel.scale.set(1.0, 1.0, 0.36);
    bowKeel.position.set(0, -4.5, -148);
    this.group.add(bowKeel);

    // Main Haze Gray hull body (y = 1.8 to 18.2)
    const mainHull = new THREE.Mesh(new THREE.BoxGeometry(42.5, 16.4, 304), hullGrayMat);
    mainHull.position.set(0, 10.0, 5);
    mainHull.castShadow = true;
    mainHull.receiveShadow = true;
    this.group.add(mainHull);

    // Flared bow hull wedge transitioning cleanly up to bow flight deck
    const bowShape = new THREE.Shape();
    bowShape.moveTo(-21.2, 0);
    bowShape.lineTo(21.2, 0);
    bowShape.lineTo(13.5, 34);
    bowShape.lineTo(-13.5, 34);
    bowShape.closePath();

    const bowGeo = new THREE.ExtrudeGeometry(bowShape, { depth: 17.5, bevelEnabled: false });
    const bowHull = new THREE.Mesh(bowGeo, hullGrayMat);
    bowHull.rotation.x = -Math.PI / 2;
    bowHull.position.set(0, 1.0, -132.5);
    bowHull.castShadow = true;
    bowHull.receiveShadow = true;
    this.group.add(bowHull);

    // Under-deck angled sponsons & structural support ribs (port overhang & starboard flare)
    const portOverhang = new THREE.Mesh(new THREE.BoxGeometry(21.0, 5.2, 168), hullShadeMat);
    portOverhang.position.set(-30.0, 15.8, 16);
    portOverhang.castShadow = true;
    this.group.add(portOverhang);

    const stbdOverhang = new THREE.Mesh(new THREE.BoxGeometry(12.5, 5.2, 232), hullShadeMat);
    stbdOverhang.position.set(27.0, 15.8, 18);
    stbdOverhang.castShadow = true;
    this.group.add(stbdOverhang);

    // Recessed hangar bay door bays along hull sides
    for (const z of [-62, -16, 86]) {
      const bay = new THREE.Mesh(new THREE.BoxGeometry(1.2, 7.2, 19.5), darkSteelMat);
      bay.position.set(21.4, 11.4, z);
      this.group.add(bay);
    }

    // 4 Recessed deck-edge aircraft elevators
    const hazardTex = this.createHazardStripeTexture();
    const elevatorMat = new THREE.MeshStandardMaterial({
      color: 0x3b424a,
      roughness: 0.85,
      metalness: 0.12,
      envMapIntensity: 0.35,
    });
    const hazardMat = new THREE.MeshStandardMaterial({
      map: hazardTex,
      roughness: 0.85,
      metalness: 0.08,
      envMapIntensity: 0.35,
    });

    for (const elev of ELEVATORS) {
      const dir = elev.side === 'stbd' ? 1 : -1;
      const platX = elev.x + dir * (elev.w * 0.42);
      const platform = new THREE.Mesh(
        new THREE.BoxGeometry(elev.w, 1.35, elev.l),
        elevatorMat
      );
      platform.position.set(platX, DECK_HEIGHT - 0.72, elev.z);
      platform.castShadow = true;
      platform.receiveShadow = true;
      this.group.add(platform);

      // Subtle yellow/black edge warning border flush with deck top
      const border = new THREE.Mesh(
        new THREE.PlaneGeometry(elev.w - 0.4, 0.75),
        hazardMat
      );
      border.rotation.x = -Math.PI / 2;
      border.position.set(platX, DECK_HEIGHT + 0.02, elev.z - elev.l * 0.5 + 0.4);
      this.group.add(border);

      const borderAft = border.clone();
      borderAft.position.z = elev.z + elev.l * 0.5 - 0.4;
      this.group.add(borderAft);
    }

    // Build razor-sharp matte non-skid flight deck slab from DECK_POLYGON_XZ
    const deckShape = new THREE.Shape();
    DECK_POLYGON_XZ.forEach(([px, pz], idx) => {
      // Shape X = carrier X, Shape Y = -carrier Z (rotated -PI/2 around X)
      if (idx === 0) deckShape.moveTo(px, -pz);
      else deckShape.lineTo(px, -pz);
    });
    deckShape.closePath();

    const deckSlabGeo = new THREE.ExtrudeGeometry(deckShape, {
      depth: 1.65,
      bevelEnabled: false,
    });

    // Map 4096x1024 UV cleanly: U along 333m length (bow = 0, stern = 1), V across 76.5m beam
    const posAttr = deckSlabGeo.attributes['position'];
    const uvAttr = deckSlabGeo.attributes['uv'];
    for (let i = 0; i < posAttr.count; i++) {
      const px = posAttr.getX(i); // carrier X in [-42.5 .. +34.0]
      const py = posAttr.getY(i); // -carrier Z in [-166.5 .. +166.5]
      const cz = -py;
      const u = (cz + 166.5) / 333.0;
      const v = (px + 42.5) / 76.5;
      uvAttr.setXY(i, u, v);
    }
    uvAttr.needsUpdate = true;

    const markingsMap = this.createFlightDeckMarkingsTexture();
    const { normalMap, roughnessMap } = this.createNonSkidAsphaltMaps();

    this.deckMaterial = new THREE.MeshStandardMaterial({
      map: markingsMap,
      normalMap,
      normalScale: new THREE.Vector2(0.72, 0.72),
      roughnessMap,
      roughness: 0.88,
      metalness: 0.05,
      envMapIntensity: 0.35,
    });

    const deckEdgeMat = new THREE.MeshStandardMaterial({
      color: 0x4b545e,
      roughness: 0.82,
      metalness: 0.2,
      envMapIntensity: 0.35,
    });

    // ExtrudeGeometry uses material index 0 for top/bottom caps and index 1 for side bevel/walls
    const deckMesh = new THREE.Mesh(deckSlabGeo, [this.deckMaterial, deckEdgeMat]);
    deckMesh.rotation.x = -Math.PI / 2;
    deckMesh.position.y = DECK_HEIGHT - 1.65;
    deckMesh.receiveShadow = true;
    deckMesh.castShadow = true;
    this.group.add(deckMesh);
  }

  /**
   * 4 catapult shuttles, 4 armored JBDs (Cat 1 raised 45° behind Hero F/A-18),
   * 4 arresting wires across the angled landing zone, and port-side IFLOLS ("Meatball").
   */
  private buildDeckHardware(): void {
    const steelMat = new THREE.MeshStandardMaterial({
      color: 0x2c333c,
      roughness: 0.65,
      metalness: 0.45,
      envMapIntensity: 0.45,
    });
    const pistonMat = new THREE.MeshStandardMaterial({
      color: 0xb8c2cc,
      roughness: 0.3,
      metalness: 0.75,
    });
    const jbdFaceMat = new THREE.MeshStandardMaterial({
      color: 0x3b434d,
      roughness: 0.74,
      metalness: 0.32,
      envMapIntensity: 0.4,
    });
    const cableMat = new THREE.MeshStandardMaterial({
      color: 0x1a1e24,
      roughness: 0.6,
      metalness: 0.65,
    });

    // 4 Catapult shuttles (Cat 1, Cat 2 bow; Cat 3, Cat 4 waist angled +9.1° toward port-bow)
    const angledYaw = THREE.MathUtils.degToRad(9.1);
    const shuttleGeo = new THREE.BoxGeometry(0.65, 0.22, 1.35);
    const shuttlePositions: [number, number, number][] = [
      [7.4, -109.5, 0], // Cat 1 shuttle at Hero Hornet nose gear
      [-7.4, -108.0, 0], // Cat 2 shuttle
      [-21.2, -20.0, angledYaw], // Cat 3 waist shuttle
      [-32.0, -4.0, angledYaw], // Cat 4 waist shuttle
    ];
    shuttlePositions.forEach(([x, z, yaw], idx) => {
      const shuttle = new THREE.Mesh(shuttleGeo, steelMat);
      shuttle.position.set(x, DECK_HEIGHT + 0.11, z);
      shuttle.rotation.y = yaw;
      shuttle.castShadow = true;
      this.group.add(shuttle);
      if (idx === 0) {
        this.cat1ShuttleMesh = shuttle;
      }
    });

    // Cat 1 Armored Jet Blast Deflector (RAISED 45° directly behind Hero F/A-18 on Cat 1)
    const cat1Jbd = new THREE.Group();
    cat1Jbd.position.set(7.4, DECK_HEIGHT, -90.2);

    const jbdShield = new THREE.Mesh(new THREE.BoxGeometry(9.8, 0.36, 4.4), jbdFaceMat);
    jbdShield.rotation.x = THREE.MathUtils.degToRad(45);
    jbdShield.position.set(0, 1.56, 0);
    jbdShield.castShadow = true;
    jbdShield.receiveShadow = true;
    cat1Jbd.add(jbdShield);

    // Armored vertical blast ribs on rear & front face
    for (const rx of [-3.6, -1.2, 1.2, 3.6]) {
      const rib = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.48, 4.3), steelMat);
      rib.rotation.x = THREE.MathUtils.degToRad(45);
      rib.position.set(rx, 1.58, 0.04);
      cat1Jbd.add(rib);

      const piston = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.13, 2.75, 8), pistonMat);
      piston.position.set(rx, 1.05, 1.05);
      piston.rotation.x = -0.52;
      cat1Jbd.add(piston);
    }
    this.group.add(cat1Jbd);

    // Flush-mounted JBDs for Cat 2, Cat 3, Cat 4
    const flushJbdGeo = new THREE.BoxGeometry(9.4, 0.09, 4.2);
    const flushJbds: [number, number, number][] = [
      [-7.4, -89.5, 0],
      [-15.2, 18.0, angledYaw],
      [-26.2, 32.0, angledYaw],
    ];
    for (const [x, z, yaw] of flushJbds) {
      const panel = new THREE.Mesh(flushJbdGeo, steelMat);
      panel.position.set(x, DECK_HEIGHT + 0.045, z);
      panel.rotation.y = yaw;
      panel.receiveShadow = true;
      this.group.add(panel);
    }

    // 4 Steel Arresting Cables across the angled landing zone (+9.1° port cant)
    const angledGroup = new THREE.Group();
    angledGroup.position.set(-14.5, DECK_HEIGHT, 66);
    angledGroup.rotation.y = angledYaw;
    const wireGeo = new THREE.CylinderGeometry(0.055, 0.055, 28.5, 6);
    wireGeo.rotateZ(Math.PI / 2);
    const sheaveGeo = new THREE.CylinderGeometry(0.28, 0.34, 0.24, 8);

    for (const wz of [14, 26, 38, 50]) {
      const wire = new THREE.Mesh(wireGeo, cableMat);
      wire.position.set(0, 0.06, wz);
      angledGroup.add(wire);

      for (const sx of [-14.4, 14.4]) {
        const sheave = new THREE.Mesh(sheaveGeo, steelMat);
        sheave.position.set(sx, 0.12, wz);
        angledGroup.add(sheave);
      }
    }
    this.group.add(angledGroup);

    // Port-Side IFLOLS ("Meatball") Optical Landing System
    const iflols = new THREE.Group();
    iflols.position.set(-39.2, DECK_HEIGHT, 34);
    iflols.rotation.y = angledYaw;

    const frame = new THREE.Mesh(new THREE.BoxGeometry(3.8, 1.9, 0.9), steelMat);
    frame.position.y = 1.6;
    frame.castShadow = true;
    iflols.add(frame);

    const pedestal = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.42, 1.1, 8), steelMat);
    pedestal.position.y = 0.55;
    iflols.add(pedestal);

    const greenMat = new THREE.MeshBasicMaterial({
      color: 0x22ff66,
      transparent: true,
      opacity: 0.9,
    });
    const amberMat = new THREE.MeshBasicMaterial({
      color: 0xffb32c,
      transparent: true,
      opacity: 0.95,
    });
    this.meatballMaterials.push(greenMat, amberMat);

    // Green horizontal datum light wings
    for (const dx of [-1.45, -1.0, 1.0, 1.45]) {
      const datum = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.24, 0.15), greenMat);
      datum.position.set(dx, 1.6, 0.5);
      iflols.add(datum);
    }
    // Centered amber Fresnel "Meatball" lens
    const meatball = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.34, 0.18), amberMat);
    meatball.position.set(0, 1.62, 0.52);
    iflols.add(meatball);

    this.group.add(iflols);
  }

  /**
   * Detailed multi-deck starboard-aft Island in weathered Haze Gray with recessed
   * dark tinted bridge/Pri-Fly windows, walkways, stairs, painted "76", lattice masts,
   * rotating radar dishes, white SATCOM domes, and masthead beacons.
   */
  private buildIslandSuperstructure(): void {
    const island = new THREE.Group();
    island.position.set(27.6, DECK_HEIGHT, 24);

    const islandMat = new THREE.MeshStandardMaterial({
      color: 0x626c77,
      roughness: 0.76,
      metalness: 0.18,
      envMapIntensity: 0.4,
    });
    const deckMetalMat = new THREE.MeshStandardMaterial({
      color: 0x3b444e,
      roughness: 0.75,
      metalness: 0.32,
      envMapIntensity: 0.4,
    });
    const mastMat = new THREE.MeshStandardMaterial({
      color: 0x4b5561,
      roughness: 0.65,
      metalness: 0.42,
      envMapIntensity: 0.45,
    });
    const radomeWhiteMat = new THREE.MeshStandardMaterial({
      color: 0xdce2e8,
      roughness: 0.55,
      metalness: 0.08,
      envMapIntensity: 0.45,
    });

    // Lower 01–04 superstructure hull
    const lowerBlock = new THREE.Mesh(new THREE.BoxGeometry(9.6, 12.2, 34.5), islandMat);
    lowerBlock.position.set(0, 6.1, 0);
    lowerBlock.castShadow = true;
    lowerBlock.receiveShadow = true;
    island.add(lowerBlock);

    // 05–07 Navigation Bridge & Flag Bridge tier
    const bridgeTier = new THREE.Mesh(new THREE.BoxGeometry(11.4, 5.8, 22.0), islandMat);
    bridgeTier.position.set(-0.6, 15.1, -3.5);
    bridgeTier.castShadow = true;
    bridgeTier.receiveShadow = true;
    island.add(bridgeTier);

    // 08–09 Primary Flight Control (Pri-Fly) cantilevered tower overlooking deck
    const priFlyTier = new THREE.Mesh(new THREE.BoxGeometry(10.2, 4.6, 13.5), islandMat);
    priFlyTier.position.set(-1.3, 20.3, -4.5);
    priFlyTier.castShadow = true;
    priFlyTier.receiveShadow = true;
    island.add(priFlyTier);

    // Recessed dark tinted bridge & Pri-Fly window strips (subtle warm interior glow)
    const buildWindowBand = (
      w: number,
      h: number,
      l: number,
      x: number,
      y: number,
      z: number
    ) => {
      const bezel = new THREE.Mesh(new THREE.BoxGeometry(w + 0.35, h + 0.38, l + 0.35), deckMetalMat);
      bezel.position.set(x, y, z);
      island.add(bezel);

      const glassMat = new THREE.MeshStandardMaterial({
        color: 0x0f1924,
        emissive: 0xffa64d,
        emissiveIntensity: 0.15,
        roughness: 0.22,
        metalness: 0.65,
        envMapIntensity: 0.5,
      });
      this.bridgeWindowMaterials.push(glassMat);

      const glass = new THREE.Mesh(new THREE.BoxGeometry(w + 0.45, h, l + 0.45), glassMat);
      glass.position.set(x, y, z);
      island.add(glass);
    };

    buildWindowBand(11.4, 1.35, 19.6, -0.6, 15.8, -3.5);
    buildWindowBand(10.2, 1.35, 11.4, -1.3, 20.7, -4.5);

    // Exterior steel walkways / signal bridges wrapping the island
    for (const wy of [4.2, 9.2, 12.6, 18.0]) {
      const walkway = new THREE.Mesh(new THREE.BoxGeometry(12.2, 0.32, 26.0), deckMetalMat);
      walkway.position.set(-0.6, wy, -1.5);
      island.add(walkway);
    }

    // Exterior inclined ladder/stair runs along port island face
    for (const [sy, sz] of [
      [2.1, 6.5],
      [6.7, 1.5],
      [10.9, -2.5],
    ]) {
      const stair = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.22, 5.8), deckMetalMat);
      stair.position.set(-5.3, sy, sz);
      stair.rotation.x = 0.68;
      island.add(stair);
    }

    // Crisp painted "76" on port & forward island faces
    const numTex = this.createIslandNumberTexture('76');
    const numMat = new THREE.MeshStandardMaterial({
      map: numTex,
      roughness: 0.78,
      metalness: 0.08,
      transparent: true,
      envMapIntensity: 0.3,
    });
    const portSign = new THREE.Mesh(new THREE.PlaneGeometry(7.2, 7.2), numMat);
    portSign.rotation.y = -Math.PI / 2;
    portSign.position.set(-4.86, 8.2, -9.2);
    island.add(portSign);

    const fwdSign = new THREE.Mesh(new THREE.PlaneGeometry(6.0, 6.0), numMat);
    fwdSign.rotation.y = Math.PI;
    fwdSign.position.set(0, 8.2, -17.32);
    island.add(fwdSign);

    // Main lattice radar mast (4 tapered truss legs + crossbars)
    const mastBaseY = 22.6;
    const mastCenterZ = -3.8;
    const legGeo = new THREE.CylinderGeometry(0.24, 0.42, 21.5, 6);
    for (const [lx, lz] of [
      [-1.3, -1.3],
      [1.3, -1.3],
      [-1.3, 1.3],
      [1.3, 1.3],
    ]) {
      const leg = new THREE.Mesh(legGeo, mastMat);
      leg.position.set(lx * 0.75, mastBaseY + 10.75, mastCenterZ + lz * 0.75);
      leg.rotation.z = lx * 0.032;
      leg.rotation.x = -lz * 0.032;
      leg.castShadow = true;
      island.add(leg);
    }
    for (const my of [27.5, 33.0, 38.5, 43.2]) {
      const s = THREE.MathUtils.lerp(2.7, 1.4, (my - 27.5) / 16);
      const platform = new THREE.Mesh(new THREE.BoxGeometry(s, 0.35, s), deckMetalMat);
      platform.position.set(0, my, mastCenterZ);
      island.add(platform);
    }

    // Upper mast pole + yardarms
    const topPole = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.42, 10.5, 8), mastMat);
    topPole.position.set(0, 48.2, mastCenterZ);
    island.add(topPole);

    const yardarm = new THREE.Mesh(new THREE.BoxGeometry(12.2, 0.38, 0.38), mastMat);
    yardarm.position.set(0, 39.0, mastCenterZ);
    island.add(yardarm);

    // Primary rotating SPS-48E 3D air-search radar dish
    const mainRadarPivot = new THREE.Group();
    mainRadarPivot.position.set(0, 44.6, mastCenterZ);
    const mainDish = new THREE.Mesh(new THREE.BoxGeometry(5.6, 2.3, 0.52), islandMat);
    mainDish.rotation.x = -0.18;
    mainRadarPivot.add(mainDish);
    island.add(mainRadarPivot);
    this.radarSpinners.push({ obj: mainRadarPivot, speed: 1.35 });

    // Aft SPS-49 lattice tower + rotating wide-band radar bar
    const aftTower = new THREE.Mesh(new THREE.BoxGeometry(4.4, 15.5, 5.4), mastMat);
    aftTower.position.set(0.4, 19.8, 10.2);
    aftTower.castShadow = true;
    island.add(aftTower);

    const aftRadarPivot = new THREE.Group();
    aftRadarPivot.position.set(0.4, 28.6, 10.2);
    const aftDish = new THREE.Mesh(new THREE.BoxGeometry(7.4, 1.9, 0.55), deckMetalMat);
    aftRadarPivot.add(aftDish);
    island.add(aftRadarPivot);
    this.radarSpinners.push({ obj: aftRadarPivot, speed: -0.95 });

    // White spherical SATCOM radomes on island decks
    const domeGeo = new THREE.SphereGeometry(1.45, 14, 10);
    for (const [dx, dy, dz, sc] of [
      [2.8, 24.0, -7.5, 1.0],
      [-2.5, 24.0, 2.8, 0.85],
      [2.6, 13.8, 13.2, 0.92],
    ]) {
      const dome = new THREE.Mesh(domeGeo, radomeWhiteMat);
      dome.scale.setScalar(sc);
      dome.position.set(dx, dy, dz);
      dome.castShadow = true;
      island.add(dome);
    }

    // Masthead red aviation obstruction beacons
    const beaconGeo = new THREE.SphereGeometry(0.36, 8, 8);
    for (const [bx, by, bz] of [
      [0, 53.6, mastCenterZ],
      [0.4, 30.8, 10.2],
    ]) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xff2b2b,
        transparent: true,
        opacity: 1.0,
      });
      this.mastBeaconMaterials.push(mat);
      const beacon = new THREE.Mesh(beaconGeo, mat);
      beacon.position.set(bx, by, bz);
      island.add(beacon);
    }

    this.group.add(island);
  }

  /**
   * Port & starboard overhanging hull sponsons with CIWS Phalanx mounts
   * and Sea Sparrow Mk-29 8-cell box launchers.
   */
  private buildWeaponsSponsons(): void {
    const sponsonMat = new THREE.MeshStandardMaterial({
      color: 0x4e5762,
      roughness: 0.78,
      metalness: 0.22,
      envMapIntensity: 0.4,
    });
    const ciwsWhiteMat = new THREE.MeshStandardMaterial({
      color: 0xdce3ea,
      roughness: 0.5,
      metalness: 0.1,
      envMapIntensity: 0.45,
    });
    const darkMetalMat = new THREE.MeshStandardMaterial({
      color: 0x262d35,
      roughness: 0.62,
      metalness: 0.45,
    });

    const addCiws = (x: number, y: number, z: number, yawDeg: number) => {
      const g = new THREE.Group();
      g.position.set(x, y, z);
      g.rotation.y = THREE.MathUtils.degToRad(yawDeg);

      const deck = new THREE.Mesh(new THREE.BoxGeometry(5.6, 1.4, 6.2), sponsonMat);
      deck.position.y = -0.7;
      g.add(deck);

      const base = new THREE.Mesh(new THREE.CylinderGeometry(0.95, 1.1, 1.3, 10), sponsonMat);
      base.position.y = 0.65;
      g.add(base);

      const radome = new THREE.Mesh(new THREE.CapsuleGeometry(0.68, 1.45, 6, 10), ciwsWhiteMat);
      radome.position.y = 2.15;
      radome.castShadow = true;
      g.add(radome);

      const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.14, 2.2, 8), darkMetalMat);
      barrel.rotation.x = Math.PI / 2 - 0.18;
      barrel.position.set(0, 1.72, 1.25);
      g.add(barrel);

      this.group.add(g);
    };

    const addSeaSparrow = (x: number, y: number, z: number, yawDeg: number) => {
      const g = new THREE.Group();
      g.position.set(x, y, z);
      g.rotation.y = THREE.MathUtils.degToRad(yawDeg);

      const deck = new THREE.Mesh(new THREE.BoxGeometry(6.2, 1.4, 7.2), sponsonMat);
      deck.position.y = -0.7;
      g.add(deck);

      const mount = new THREE.Mesh(new THREE.CylinderGeometry(0.85, 1.0, 1.2, 8), sponsonMat);
      mount.position.y = 0.6;
      g.add(mount);

      const box = new THREE.Mesh(new THREE.BoxGeometry(2.6, 1.9, 3.6), sponsonMat);
      box.position.set(0, 2.0, 0);
      box.rotation.x = -0.25;
      box.castShadow = true;
      g.add(box);

      const cells = new THREE.Mesh(new THREE.BoxGeometry(2.35, 1.65, 0.15), darkMetalMat);
      cells.position.set(0, 2.45, 1.82);
      cells.rotation.x = -0.25;
      g.add(cells);

      this.group.add(g);
    };

    // Port bow, starboard aft, and port stern sponsons nestled cleanly against the hull
    addCiws(-24.2, DECK_HEIGHT - 3.6, -124, -125);
    addCiws(33.2, DECK_HEIGHT - 3.4, 144, 55);
    addCiws(-31.8, DECK_HEIGHT - 3.8, 152, -145);

    addSeaSparrow(31.2, DECK_HEIGHT - 3.5, -112, 65);
    addSeaSparrow(-34.8, DECK_HEIGHT - 3.5, 134, -120);
  }

  /**
   * Builds perimeter catwalk ledges, instanced safety stanchions, and instanced
   * deck-edge lights strictly derived from DECK_POLYGON_XZ so ZERO lights ever float over water.
   */
  private buildPerimeterCatwalkAndLights(): void {
    const catwalkMat = new THREE.MeshStandardMaterial({
      color: 0x3b434c,
      roughness: 0.82,
      metalness: 0.25,
      envMapIntensity: 0.35,
    });
    const postMat = new THREE.MeshStandardMaterial({
      color: 0x67727e,
      roughness: 0.72,
      metalness: 0.35,
    });

    const isInsideElevatorOrIsland = (x: number, z: number): boolean => {
      // Skip starboard island footprint
      if (x > 21 && z > 4 && z < 44) return true;
      for (const elev of ELEVATORS) {
        if (Math.abs(x - elev.x) < 4.5 && Math.abs(z - elev.z) < elev.l * 0.56) {
          return true;
        }
      }
      return false;
    };

    const lightPositions: { x: number; z: number; color: THREE.Color }[] = [];
    const postPositions: { x: number; z: number }[] = [];

    const amberColor = new THREE.Color(0xffb84d);
    const redColor = new THREE.Color(0xff4238);
    const whiteBowColor = new THREE.Color(0xdbeafe);

    const n = DECK_POLYGON_XZ.length;
    for (let i = 0; i < n; i++) {
      const [x1, z1] = DECK_POLYGON_XZ[i];
      const [x2, z2] = DECK_POLYGON_XZ[(i + 1) % n];

      const dx = x2 - x1;
      const dz = z2 - z1;
      const segLen = Math.hypot(dx, dz);
      if (segLen < 1) continue;

      // Compute inward unit normal (pointing toward carrier interior (0, 0))
      let nx = -dz / segLen;
      let nz = dx / segLen;
      const midX = (x1 + x2) * 0.5;
      const midZ = (z1 + z2) * 0.5;
      if (nx * -midX + nz * -midZ < 0) {
        nx = -nx;
        nz = -nz;
      }

      // Skip bow launch lip for catwalk railing so Cat 1 & Cat 2 stay clear
      const isBowLip = z1 < -160 && z2 < -160;
      const isSternLip = z1 > 160 && z2 > 160;

      // Recessed steel catwalk ledge hugging the outside edge (y = DECK_HEIGHT - 1.15)
      if (!isBowLip && !isSternLip) {
        const ledge = new THREE.Mesh(
          new THREE.BoxGeometry(1.4, 0.25, segLen),
          catwalkMat
        );
        ledge.position.set(midX - nx * 0.72, DECK_HEIGHT - 1.15, midZ - nz * 0.72);
        ledge.rotation.y = Math.atan2(dx, dz);
        this.group.add(ledge);
      }

      // Place deck-edge marker lights strictly ON the actual flight-deck perimeter (inset 0.55m inward)
      const lightStep = 14.0;
      const lightCount = Math.max(2, Math.floor(segLen / lightStep));
      for (let k = 1; k < lightCount; k++) {
        const t = k / lightCount;
        const lx = x1 + dx * t + nx * 0.55;
        const lz = z1 + dz * t + nz * 0.55;
        if (isInsideElevatorOrIsland(lx, lz)) continue;

        const color = isBowLip
          ? whiteBowColor
          : lx < 0
            ? redColor
            : amberColor;
        lightPositions.push({ x: lx, z: lz, color });
      }

      // Place perimeter catwalk stanchions along non-launch edges
      if (!isBowLip && !isSternLip) {
        const postStep = 9.0;
        const postCount = Math.max(1, Math.floor(segLen / postStep));
        for (let k = 1; k < postCount; k++) {
          const t = k / postCount;
          const px = x1 + dx * t - nx * 1.3;
          const pz = z1 + dz * t - nz * 1.3;
          if (isInsideElevatorOrIsland(px, pz)) continue;
          postPositions.push({ x: px, z: pz });
        }
      }
    }

    // Single InstancedMesh for ALL deck-edge lights (1 draw call, flush at y = DECK_HEIGHT + 0.08)
    this.deckEdgeLightMaterial = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.6,
    });
    const lightGeo = new THREE.CylinderGeometry(0.18, 0.22, 0.16, 8);
    const lightInstanced = new THREE.InstancedMesh(
      lightGeo,
      this.deckEdgeLightMaterial,
      lightPositions.length
    );
    const dummy = new THREE.Object3D();
    lightPositions.forEach((lp, idx) => {
      dummy.position.set(lp.x, DECK_HEIGHT + 0.08, lp.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      lightInstanced.setMatrixAt(idx, dummy.matrix);
      lightInstanced.setColorAt(idx, lp.color);
    });
    lightInstanced.instanceMatrix.needsUpdate = true;
    if (lightInstanced.instanceColor) lightInstanced.instanceColor.needsUpdate = true;
    this.group.add(lightInstanced);

    // Single InstancedMesh for ALL perimeter catwalk safety stanchions (1 draw call)
    if (postPositions.length > 0) {
      const postGeo = new THREE.CylinderGeometry(0.055, 0.055, 1.25, 5);
      const postInstanced = new THREE.InstancedMesh(postGeo, postMat, postPositions.length);
      postPositions.forEach((pp, idx) => {
        dummy.position.set(pp.x, DECK_HEIGHT - 0.52, pp.z);
        dummy.updateMatrix();
        postInstanced.setMatrixAt(idx, dummy.matrix);
      });
      postInstanced.instanceMatrix.needsUpdate = true;
      this.group.add(postInstanced);
    }

    // Single InstancedMesh for angled landing strip centerline, ramp threshold & bow lineup lights (1 draw call)
    const lineupEntries: { x: number; z: number; sx: number; sz: number; yaw: number; color: THREE.Color }[] = [];
    const cosA = Math.cos(ANGLED_DECK_YAW_RAD);
    const sinA = Math.sin(ANGLED_DECK_YAW_RAD);
    const toAngledWorld = (lx: number, lz: number): [number, number] => [
      ANGLED_DECK_ORIGIN_X + lx * cosA + lz * sinA,
      ANGLED_DECK_ORIGIN_Z - lx * sinA + lz * cosA,
    ];

    const lineupAmber = new THREE.Color(0xffc048);
    const lineupWhite = new THREE.Color(0xeef6ff);
    const lineupGreen = new THREE.Color(0x3aff88);

    // Angled runway centerline amber/white studs from aft ramp (+82m) to angled bow (-98m)
    for (let lz = -96; lz <= 80; lz += 11) {
      const [wx, wz] = toAngledWorld(0, lz);
      lineupEntries.push({
        x: wx,
        z: wz,
        sx: 0.42,
        sz: 1.05,
        yaw: ANGLED_DECK_YAW_RAD,
        color: lz >= 54 ? lineupWhite : lineupAmber,
      });
    }

    // Angled runway port & starboard white boundary approach studs
    for (const edgeX of [-13.3, 13.3]) {
      for (let lz = -94; lz <= 80; lz += 14.5) {
        const [wx, wz] = toAngledWorld(edgeX, lz);
        lineupEntries.push({
          x: wx,
          z: wz,
          sx: 0.34,
          sz: 0.62,
          yaw: ANGLED_DECK_YAW_RAD,
          color: lineupWhite,
        });
      }
    }

    // Aft landing ramp green threshold lineup bar (visible miles out on night carrier approach!)
    for (let rx = -10.5; rx <= 10.5; rx += 3.5) {
      const [wx, wz] = toAngledWorld(rx, 86);
      lineupEntries.push({
        x: wx,
        z: wz,
        sx: 0.52,
        sz: 0.52,
        yaw: ANGLED_DECK_YAW_RAD,
        color: lineupGreen,
      });
    }

    // Bow Catapult 1 & 2 centerline guide lights (amber leading to white bow edge)
    for (const catX of [CAT1_X, -CAT1_X]) {
      for (let cz = -158; cz <= -102; cz += 14) {
        lineupEntries.push({
          x: catX,
          z: cz,
          sx: 0.34,
          sz: 0.75,
          yaw: 0,
          color: cz <= -150 ? lineupWhite : lineupAmber,
        });
      }
    }

    this.lineupLightMaterial = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.12,
      depthWrite: false,
    });
    const lineupGeo = new THREE.BoxGeometry(1, 0.09, 1);
    const lineupInstanced = new THREE.InstancedMesh(
      lineupGeo,
      this.lineupLightMaterial,
      lineupEntries.length
    );
    lineupEntries.forEach((le, idx) => {
      dummy.position.set(le.x, DECK_HEIGHT + 0.055, le.z);
      dummy.rotation.set(0, le.yaw, 0);
      dummy.scale.set(le.sx, 1, le.sz);
      dummy.updateMatrix();
      lineupInstanced.setMatrixAt(idx, dummy.matrix);
      lineupInstanced.setColorAt(idx, le.color);
    });
    lineupInstanced.instanceMatrix.needsUpdate = true;
    if (lineupInstanced.instanceColor) lineupInstanced.instanceColor.needsUpdate = true;
    this.group.add(lineupInstanced);
  }

  /**
   * Warm amber/sodium flight-deck floodlights mounted cleanly on the island superstructure
   * so the rain-slicked deck and parked jets glow clearly in STORM & DAWN.
   */
  private buildDeckFloodlights(): void {
    const floodPositions: [number, number, number][] = [
      [22.4, DECK_HEIGHT + 16.0, 12], // Forward island floodlight bank (washes Cat 1 & bow)
      [22.4, DECK_HEIGHT + 17.5, 28], // Mid-island floodlight bank
      [22.0, DECK_HEIGHT + 15.5, 42], // Aft island floodlight bank (washes aft landing zone)
      [19.5, DECK_HEIGHT + 8.0, -96], // Bow work wash
    ];

    const lampGeo = new THREE.BoxGeometry(1.3, 0.48, 0.72);

    for (const [x, y, z] of floodPositions) {
      const light = new THREE.PointLight(0xffbd73, 0, 165, 1.48);
      light.position.set(x, y, z);
      this.group.add(light);
      this.floodLights.push(light);

      // Only place visible lamp fixtures on the island face (skip invisible bow fill wash)
      if (z > 0) {
        const lampMat = new THREE.MeshStandardMaterial({
          color: 0xffe4bd,
          emissive: 0xffb35c,
          emissiveIntensity: 0.2,
          roughness: 0.35,
        });
        const lamp = new THREE.Mesh(lampGeo, lampMat);
        lamp.position.set(x + 0.35, y + 0.25, z);
        this.group.add(lamp);
        this.floodLampMeshes.push(lamp);
      }
    }
  }

  /**
   * Generates a 512x512 seamless tiling high-frequency non-skid asphalt normal + roughness pair.
   * Tiled ~44x11 across the 333m x 77m deck for tactile anti-skid grip with zero plastic sheen.
   */
  private createNonSkidAsphaltMaps(): {
    normalMap: THREE.CanvasTexture;
    roughnessMap: THREE.CanvasTexture;
  } {
    const size = 512;
    const heights = new Float32Array(size * size);

    // Deterministic layered fine grit + brushed non-skid trowel texture
    let seed = 1337;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };

    for (let y = 0; y < size; y++) {
      const streak = Math.sin((y / size) * Math.PI * 16) * 0.08;
      for (let x = 0; x < size; x++) {
        const fineGrit = rand() * 0.72;
        const coarse =
          Math.sin((x / size) * Math.PI * 12) * Math.cos((y / size) * Math.PI * 12) * 0.1;
        heights[y * size + x] = fineGrit + coarse + streak;
      }
    }

    // Build normal map via finite differences
    const normCanvas = document.createElement('canvas');
    normCanvas.width = size;
    normCanvas.height = size;
    const nCtx = normCanvas.getContext('2d');

    const roughCanvas = document.createElement('canvas');
    roughCanvas.width = size;
    roughCanvas.height = size;
    const rCtx = roughCanvas.getContext('2d');

    if (nCtx && rCtx) {
      const nImg = nCtx.createImageData(size, size);
      const rImg = rCtx.createImageData(size, size);

      const strength = 2.4;
      for (let y = 0; y < size; y++) {
        const ym = (y - 1 + size) % size;
        const yp = (y + 1) % size;
        for (let x = 0; x < size; x++) {
          const xm = (x - 1 + size) % size;
          const xp = (x + 1) % size;

          const dx = (heights[y * size + xp] - heights[y * size + xm]) * strength;
          const dy = (heights[yp * size + x] - heights[ym * size + x]) * strength;
          const dz = 1.0;
          const invLen = 1.0 / Math.hypot(dx, dy, dz);

          const idx = (y * size + x) * 4;
          nImg.data[idx + 0] = Math.round((-dx * invLen * 0.5 + 0.5) * 255);
          nImg.data[idx + 1] = Math.round((-dy * invLen * 0.5 + 0.5) * 255);
          nImg.data[idx + 2] = Math.round((dz * invLen * 0.5 + 0.5) * 255);
          nImg.data[idx + 3] = 255;

          // Roughness variation centered high (215..252 -> matte grit)
          const rVal = Math.round(216 + heights[y * size + x] * 36);
          rImg.data[idx + 0] = rVal;
          rImg.data[idx + 1] = rVal;
          rImg.data[idx + 2] = rVal;
          rImg.data[idx + 3] = 255;
        }
      }

      nCtx.putImageData(nImg, 0, 0);
      rCtx.putImageData(rImg, 0, 0);
    }

    const normalMap = new THREE.CanvasTexture(normCanvas);
    normalMap.wrapS = THREE.RepeatWrapping;
    normalMap.wrapT = THREE.RepeatWrapping;
    normalMap.repeat.set(44, 11);
    normalMap.anisotropy = this.maxAnisotropy;

    const roughnessMap = new THREE.CanvasTexture(roughCanvas);
    roughnessMap.wrapS = THREE.RepeatWrapping;
    roughnessMap.wrapT = THREE.RepeatWrapping;
    roughnessMap.repeat.set(44, 11);
    roughnessMap.anisotropy = this.maxAnisotropy;

    return { normalMap, roughnessMap };
  }

  /**
   * Razor-sharp 4096 x 1024 CVN-76 flight deck markings texture (SRGBColorSpace, max anisotropy).
   * Canvas X = 4096px along 333m length (0 = bow -166.5m, 4096 = stern +166.5m).
   * Canvas Y = 1024px across 76.5m width (0 = starboard +34.0m, 1024 = port -42.5m).
   */
  private createFlightDeckMarkingsTexture(): THREE.CanvasTexture {
    const W = 4096;
    const H = 1024;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      const fallbackTex = new THREE.CanvasTexture(canvas);
      fallbackTex.colorSpace = THREE.SRGBColorSpace;
      return fallbackTex;
    }

    // Helper: carrier (cz, cx) -> canvas (px, py)
    // Remember CanvasTexture flipY = true: v = 1 (starboard x=+34) -> py = 0; v = 0 (port x=-42.5) -> py = H
    const toPx = (cz: number) => ((cz + 166.5) / 333.0) * W;
    const toPy = (cx: number) => (1.0 - (cx + 42.5) / 76.5) * H;
    const scaleX = W / 333.0; // ~12.3 px/m
    const scaleY = H / 76.5; // ~13.4 px/m

    // 1. Weathered dark charcoal non-skid asphalt base
    ctx.fillStyle = '#2b3036';
    ctx.fillRect(0, 0, W, H);

    // Organic weathered tonal patches & maintenance overlays
    let seed = 4242;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };
    for (let i = 0; i < 4200; i++) {
      const x = rand() * W;
      const y = rand() * H;
      const w = 12 + rand() * 58;
      const h = 4 + rand() * 18;
      const v = 34 + Math.floor(rand() * 22);
      ctx.fillStyle = `rgba(${v}, ${v + 3}, ${v + 7}, 0.22)`;
      ctx.fillRect(x, y, w, h);
    }

    // Subtle deck expansion joints
    ctx.strokeStyle = 'rgba(18, 21, 26, 0.35)';
    ctx.lineWidth = 2;
    for (let z = -150; z <= 150; z += 18) {
      const x = toPx(z);
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, H);
      ctx.stroke();
    }

    // 2. Angled Landing Strip (9.1° port cant): tire skid rubber, white edge lines, red foul line, centerline, chevrons
    ctx.save();
    ctx.translate(toPx(66), toPy(-14.5));
    ctx.rotate(THREE.MathUtils.degToRad(-9.1));

    // Heavy black rubber touchdown tire marks in landing area
    const skidGrad = ctx.createLinearGradient(-85 * scaleX, 0, 92 * scaleX, 0);
    skidGrad.addColorStop(0, 'rgba(10, 12, 15, 0.0)');
    skidGrad.addColorStop(0.28, 'rgba(10, 12, 15, 0.35)');
    skidGrad.addColorStop(0.68, 'rgba(8, 10, 13, 0.62)');
    skidGrad.addColorStop(0.92, 'rgba(10, 12, 15, 0.30)');
    skidGrad.addColorStop(1, 'rgba(10, 12, 15, 0.0)');
    ctx.fillStyle = skidGrad;
    ctx.fillRect(-85 * scaleX, -11.5 * scaleY, 177 * scaleX, 23 * scaleY);

    // Individual streak skid trails in touchdown wire zone
    for (let s = 0; s < 36; s++) {
      const sy = (rand() - 0.5) * 14 * scaleY;
      const sx = (8 + rand() * 56) * scaleX;
      const sl = (16 + rand() * 34) * scaleX;
      ctx.fillStyle = `rgba(8, 10, 12, ${0.14 + rand() * 0.2})`;
      ctx.fillRect(sx, sy, sl, 3 + rand() * 4);
    }

    // Solid crisp white landing area boundary lines
    ctx.strokeStyle = 'rgba(236, 241, 246, 0.92)';
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.moveTo(-112 * scaleX, -13.5 * scaleY);
    ctx.lineTo(92 * scaleX, -13.5 * scaleY);
    ctx.moveTo(-112 * scaleX, 13.5 * scaleY);
    ctx.lineTo(92 * scaleX, 13.5 * scaleY);
    ctx.stroke();

    // Red/white foul line along starboard side of landing area
    ctx.strokeStyle = '#d63b30';
    ctx.lineWidth = 5;
    ctx.setLineDash([24, 18]);
    ctx.beginPath();
    ctx.moveTo(-108 * scaleX, -15.8 * scaleY);
    ctx.lineTo(90 * scaleX, -15.8 * scaleY);
    ctx.stroke();

    // Dashed yellow/white landing centerline
    ctx.strokeStyle = '#f2c94c';
    ctx.lineWidth = 8;
    ctx.setLineDash([42, 28]);
    ctx.beginPath();
    ctx.moveTo(-106 * scaleX, 0);
    ctx.lineTo(84 * scaleX, 0);
    ctx.stroke();
    ctx.setLineDash([]);

    // Threshold piano-key stripes & chevrons at aft ramp
    ctx.fillStyle = 'rgba(238, 242, 246, 0.9)';
    for (let k = -4; k <= 4; k++) {
      if (k === 0) continue;
      ctx.fillRect(79 * scaleX, k * 2.5 * scaleY - 5, 11 * scaleX, 10);
    }

    // 4 Arresting wire deck shadow bands
    ctx.strokeStyle = 'rgba(14, 17, 21, 0.85)';
    ctx.lineWidth = 5;
    for (const wz of [14, 26, 38, 50]) {
      ctx.beginPath();
      ctx.moveTo(wz * scaleX, -13.2 * scaleY);
      ctx.lineTo(wz * scaleX, 13.2 * scaleY);
      ctx.stroke();
    }
    ctx.restore();

    // 3. Catapult Tracks 1, 2, 3, 4 with crisp yellow/black dashed safety borders
    const drawCatapultTrack = (
      x1: number,
      z1: number,
      x2: number,
      z2: number
    ) => {
      const p1x = toPx(z1);
      const p1y = toPy(x1);
      const p2x = toPx(z2);
      const p2y = toPy(x2);

      // Steel track channel
      ctx.save();
      ctx.strokeStyle = '#181c22';
      ctx.lineWidth = 10;
      ctx.beginPath();
      ctx.moveTo(p1x, p1y);
      ctx.lineTo(p2x, p2y);
      ctx.stroke();

      // Center metallic slot highlight
      ctx.strokeStyle = '#4f5863';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(p1x, p1y);
      ctx.lineTo(p2x, p2y);
      ctx.stroke();

      // Parallel yellow/black dashed catapult foul lines
      const angle = Math.atan2(p2y - p1y, p2x - p1x);
      const nx = -Math.sin(angle) * 14;
      const ny = Math.cos(angle) * 14;

      for (const side of [-1, 1]) {
        ctx.strokeStyle = '#14171c';
        ctx.lineWidth = 6;
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.moveTo(p1x + nx * side, p1y + ny * side);
        ctx.lineTo(p2x + nx * side, p2y + ny * side);
        ctx.stroke();

        ctx.strokeStyle = '#f0c43e';
        ctx.lineWidth = 4;
        ctx.setLineDash([18, 16]);
        ctx.beginPath();
        ctx.moveTo(p1x + nx * side, p1y + ny * side);
        ctx.lineTo(p2x + nx * side, p2y + ny * side);
        ctx.stroke();
      }
      ctx.restore();
    };

    drawCatapultTrack(7.4, -162, 7.4, -89); // Cat 1 (Hero Hornet)
    drawCatapultTrack(-7.4, -162, -7.4, -89); // Cat 2
    drawCatapultTrack(-29.5, -70, -15.2, 18); // Cat 3 (waist)
    drawCatapultTrack(-39.5, -48, -26.2, 32); // Cat 4 (waist)

    // 4. Crisp Bow Hull Number "76" (oriented upright when viewed from bow/overhead)
    ctx.save();
    ctx.translate(toPx(-149), toPy(0));
    ctx.rotate(-Math.PI / 2);
    ctx.fillStyle = 'rgba(236, 241, 246, 0.92)';
    ctx.strokeStyle = 'rgba(20, 24, 29, 0.85)';
    ctx.lineWidth = 8;
    ctx.font = '900 128px Impact, "Arial Black", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.strokeText('76', 0, 0);
    ctx.fillText('76', 0, 0);
    ctx.restore();

    // 5. Starboard & aft aircraft parking guidelines + yellow elevator hazard stripes
    ctx.strokeStyle = 'rgba(240, 196, 62, 0.78)';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(toPx(-104), toPy(29.5));
    ctx.lineTo(toPx(134), toPy(29.5));
    ctx.stroke();

    // Elevator hazard striping along deck cutouts
    for (const elev of ELEVATORS) {
      const ex = toPx(elev.z - elev.l * 0.5);
      const ew = elev.l * scaleX;
      const ey = elev.side === 'stbd' ? toPy(33.2) : toPy(-34.2);
      ctx.save();
      ctx.strokeStyle = '#f0c43e';
      ctx.lineWidth = 9;
      ctx.setLineDash([14, 12]);
      ctx.beginPath();
      ctx.moveTo(ex, ey);
      ctx.lineTo(ex + ew, ey);
      ctx.stroke();
      ctx.restore();
    }

    // Perimeter white deck edge coaming line matching DECK_POLYGON_XZ
    ctx.strokeStyle = 'rgba(228, 234, 240, 0.65)';
    ctx.lineWidth = 5;
    ctx.beginPath();
    DECK_POLYGON_XZ.forEach(([px, pz], idx) => {
      const cx = toPx(pz);
      const cy = toPy(px);
      if (idx === 0) ctx.moveTo(cx, cy);
      else ctx.lineTo(cx, cy);
    });
    ctx.closePath();
    ctx.stroke();

    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = this.maxAnisotropy;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.magFilter = THREE.LinearFilter;
    return texture;
  }

  private createHazardStripeTexture(): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#1b1f24';
      ctx.fillRect(0, 0, 256, 64);
      ctx.fillStyle = '#e8b931';
      for (let x = -64; x < 320; x += 48) {
        ctx.beginPath();
        ctx.moveTo(x, 64);
        ctx.lineTo(x + 24, 64);
        ctx.lineTo(x + 48, 0);
        ctx.lineTo(x + 24, 0);
        ctx.closePath();
        ctx.fill();
      }
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(3, 1);
    return tex;
  }

  private createIslandNumberTexture(hullNumber: string): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 256;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.clearRect(0, 0, 256, 256);
      ctx.fillStyle = '#ebf0f5';
      ctx.strokeStyle = '#1a212a';
      ctx.lineWidth = 12;
      ctx.font = 'bold 172px Impact, "Arial Black", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.strokeText(hullNumber, 128, 134);
      ctx.fillText(hullNumber, 128, 134);
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }
}
