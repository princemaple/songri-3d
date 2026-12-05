import * as OV from 'online-3d-viewer';

export const PRESETS = {
  soft: {label: '柔和', ambient: 0.65, key: 0.45, env: 1.5},
  standard: {label: '标准', ambient: 0.4, key: 0.7, env: 1.1},
  contrast: {label: '高对比', ambient: 0.22, key: 0.95, env: 0.7},
} as const;

/** where the key light sits, relative to the camera */
export const DIRECTIONS = {
  left: {label: '左上', right: -0.6, up: 0.8},
  front: {label: '正面', right: 0, up: 0},
  right: {label: '右上', right: 0.6, up: 0.8},
} as const;

export interface Lighting {
  preset: keyof typeof PRESETS;
  direction: keyof typeof DIRECTIONS;
  brightness: number;
  edges: boolean;
}

export const DEFAULT_LIGHTING: Lighting = {
  preset: 'standard',
  direction: 'left',
  brightness: 1,
  edges: true,
};

type Vector = {x: number; y: number; z: number};

function subtract(a: Vector, b: Vector): Vector {
  return {x: a.x - b.x, y: a.y - b.y, z: a.z - b.z};
}

function cross(a: Vector, b: Vector): Vector {
  return {x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x};
}

function unit(v: Vector): Vector {
  const length = Math.hypot(v.x, v.y, v.z) || 1;
  return {x: v.x / length, y: v.y / length, z: v.z / length};
}

/** metallic glTF materials render black without something to reflect */
function environmentSettings() {
  const faces = ['posx', 'negx', 'posy', 'negy', 'posz', 'negz'];
  return new OV.EnvironmentSettings(
    faces.map(face => `envmaps/fishermans_bastion/${face}.jpg`),
    false,
  );
}

export function edgeSettings(lighting: Lighting) {
  return new OV.EdgeSettings(lighting.edges, new OV.RGBColor(40, 40, 40), 25);
}

/**
 * The engine uses a headlight, which lights facing surfaces evenly, and resets its light colors on
 * every model load and projection change. Override both steps so the chosen lighting sticks.
 */
export function installLighting(viewer: OV.Viewer, current: () => Lighting) {
  const shading: any = viewer.shadingModel;
  const updateShading = shading.UpdateShading.bind(shading);

  shading.UpdateShading = () => {
    updateShading();
    const {preset, brightness} = current();
    // glTF materials get their fill light from the environment map instead of the ambient light
    const physical = shading.type === OV.ShadingType.Physical;
    shading.scene.environmentIntensity = PRESETS[preset].env * brightness;
    // the engine's own intensities are multiples of PI
    shading.ambientLight.color.setHex(0xffffff);
    shading.ambientLight.intensity = physical ? 0 : PRESETS[preset].ambient * brightness * Math.PI;
    shading.directionalLight.color.setHex(0xffffff);
    shading.directionalLight.intensity = PRESETS[preset].key * brightness * Math.PI;
  };

  shading.UpdateByCamera = (camera: {eye: Vector; center: Vector; up: Vector}) => {
    const {right, up} = DIRECTIONS[current().direction];
    const back = unit(subtract(camera.eye, camera.center));
    const side = unit(cross(camera.up, back));
    const top = cross(back, side);
    shading.directionalLight.position.set(
      back.x + side.x * right + top.x * up,
      back.y + side.y * right + top.y * up,
      back.z + side.z * right + top.z * up,
    );
  };

  // also applies the shading, now and again once the images have loaded
  viewer.SetEnvironmentMapSettings(environmentSettings());
}

export function refreshLighting(viewer: OV.Viewer, lighting: Lighting) {
  viewer.shadingModel.UpdateShading();
  viewer.SetEdgeSettings(edgeSettings(lighting));
  viewer.Render();
}
