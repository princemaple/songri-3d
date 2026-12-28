import * as OV from 'online-3d-viewer';
import * as THREE from 'three';

import {HIGHLIGHT} from './engine';
import {Frame, Point, Slice, Vec3, sliceMesh} from './slice';

export const AXES = ['x', 'y', 'z'] as const;
export type Axis = (typeof AXES)[number];

export interface Cut {
  axis: Axis;
  position: number;
  /** normally the side above `position` is removed; flipped removes the side below */
  flipped: boolean;
}

export interface SectionPart extends Slice {
  key: string;
}

type KeyOf = (userData: any) => string;

const UNIT_VECTORS: Record<Axis, Vec3> = {x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1]};

function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

/** Whether the camera is on the side that an unflipped cut removes. */
export function facesCamera(viewer: OV.Viewer, axis: Axis) {
  const {eye, center} = viewer.GetCamera();
  return eye[axis] >= center[axis];
}

/** Draws the outline upright: the model's up axis points up, or -Z / Y when looking along it. */
function frameOf(viewer: OV.Viewer, {axis, position, flipped}: Cut): Frame {
  const sign = flipped ? -1 : 1;
  const [x, y, z] = UNIT_VECTORS[axis];
  const normal: Vec3 = [x * sign, y * sign, z * sign];
  const upAxis: Axis = viewer.upVector.direction === OV.Direction.Z ? 'z' : 'y';
  let up = UNIT_VECTORS[upAxis];
  if (upAxis === axis) {
    up = axis === 'y' ? [0, 0, -1] : [0, 1, 0];
  }
  return {normal, up, right: cross(up, normal), offset: position * sign};
}

/**
 * Global clipping planes only affect shaders that include three's clipping chunks. This one doesn't,
 * so the cut face is never clipped by its own plane.
 */
function flatMaterial(color: unknown, hatch: number) {
  return new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    uniforms: {color: {value: color}, hatch: {value: hatch}, spacing: {value: 9}},
    vertexShader: `
      void main() {
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      uniform vec3 color;
      uniform float hatch;
      uniform float spacing;
      void main() {
        float line = mod(gl_FragCoord.x + gl_FragCoord.y * hatch, spacing) * 7.0 / spacing;
        float dark = step(dot(color, vec3(0.3, 0.6, 0.1)), 0.35);
        float amount = hatch == 0.0 ? 0.0 : 0.35 * (1.0 - step(1.0, line));
        gl_FragColor = vec4(mix(color, vec3(dark), amount), 1.0);
      }`,
  });
}

/** Hides one side of a plane and fills the cut with real geometry sliced from the triangles. */
export class Section {
  private group = new THREE.Group();
  private plane = new THREE.Plane();
  private caps: {key: string; mesh: any; color: unknown}[] = [];

  constructor(
    private viewer: OV.Viewer,
    private keyOf: KeyOf,
  ) {
    viewer.scene.add(this.group);
  }

  range(axis: Axis) {
    const box = this.viewer.GetBoundingBox(() => true);
    return box === null ? {min: 0, max: 0} : {min: box.min[axis], max: box.max[axis]};
  }

  clear() {
    this.removeCaps();
    this.viewer.renderer.clippingPlanes = [];
    this.viewer.Render();
  }

  private removeCaps() {
    for (const object of this.group.children) {
      object.geometry.dispose();
      object.material.dispose();
    }
    this.group.clear();
    this.caps = [];
  }

  update(cut: Cut, selected: ReadonlySet<string>): SectionPart[] {
    const model = this.viewer.mainModel;
    const box = this.viewer.GetBoundingBox(() => true);
    this.removeCaps();
    if (box === null) {
      return [];
    }
    const size = box.getSize(new THREE.Vector3()).length();
    const frame = frameOf(this.viewer, cut);
    this.plane.normal.set(...frame.normal).negate();
    this.plane.constant = frame.offset;
    this.viewer.renderer.clippingPlanes = [this.plane];

    const parts: SectionPart[] = [];
    let index = 0;
    model.UpdateWorldMatrix();
    model.EnumerateMeshesAndLines((mesh: any) => {
      this.clipPicking(mesh);
      if (!mesh.isMesh) {
        return;
      }
      // counted before skipping, so that a part keeps its hatch direction as the plane moves
      const hatch = index++ % 2 ? -1 : 1;
      if (!mesh.visible) {
        return;
      }
      mesh.geometry.computeBoundingBox();
      const bounds = mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld);
      if (cut.position < bounds.min[cut.axis] || cut.position > bounds.max[cut.axis]) {
        return;
      }
      const {array} = mesh.geometry.attributes.position;
      const slice = sliceMesh(array, mesh.matrixWorld.elements, frame, size);
      if (slice.loops.length || slice.open.length) {
        const key = this.keyOf(mesh.userData);
        parts.push({key, ...slice});
        this.draw(key, slice, frame, size, hatch, mesh);
      }
    });
    this.highlight(selected);
    this.viewer.Render();
    return parts;
  }

  private draw(key: string, slice: Slice, frame: Frame, size: number, hatch: number, mesh: any) {
    const {normal, right, up, offset} = frame;
    const geometryOf = (points: Point[], lift: number) => {
      const positions = new Float32Array(points.length * 3);
      points.forEach(([x, y], i) => {
        for (let k = 0; k < 3; k++) {
          positions[i * 3 + k] = right[k] * x + up[k] * y + normal[k] * (offset + lift);
        }
      });
      return new THREE.BufferGeometry().setAttribute(
        'position',
        new THREE.BufferAttribute(positions, 3),
      );
    };

    if (slice.triangles.length) {
      const [material] = mesh.userData.threeMaterials ?? mesh.material;
      const cap = new THREE.Mesh(
        geometryOf(slice.triangles, 0),
        flatMaterial(material.color, hatch),
      );
      cap.material.uniforms.spacing.value = 9 * this.viewer.renderer.getPixelRatio();
      this.caps.push({key, mesh: cap, color: material.color});
      this.group.add(cap);
    }

    const segments: Point[] = [];
    for (const loop of slice.loops) {
      loop.forEach((point, i) => segments.push(point, loop[(i + 1) % loop.length]));
    }
    for (const chain of slice.open) {
      chain.slice(1).forEach((point, i) => segments.push(chain[i], point));
    }
    const color = new THREE.Color(0.1, 0.1, 0.1);
    // lifted off the cap so that the two don't fight over depth
    this.group.add(
      new THREE.LineSegments(geometryOf(segments, size * 2e-4), flatMaterial(color, 0)),
    );
  }

  /** Doesn't render, because highlighting the model does. */
  highlight(selected: ReadonlySet<string>) {
    const highlight = new THREE.Color(HIGHLIGHT.r / 255, HIGHLIGHT.g / 255, HIGHLIGHT.b / 255);
    for (const {key, mesh, color} of this.caps) {
      mesh.material.uniforms.color.value = selected.has(key) ? highlight : color;
    }
  }

  /** The engine's raycaster ignores clipping, so drop its hits on the removed side. */
  private clipPicking(object: any) {
    if (Object.hasOwn(object, 'raycast')) {
      return;
    }
    const raycast = object.raycast;
    object.raycast = (raycaster: unknown, hits: {point: unknown}[]) => {
      const found: {point: unknown}[] = [];
      raycast.call(object, raycaster, found);
      const planes = this.viewer.renderer.clippingPlanes;
      hits.push(
        ...found.filter(hit => planes.every((plane: any) => plane.distanceToPoint(hit.point) >= 0)),
      );
    };
  }

  capAt({x, y}: {x: number; y: number}): {key: string; distance: number} | null {
    const {width, height} = this.viewer.GetCanvasSize();
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(
      new THREE.Vector2((x / width) * 2 - 1, 1 - (y / height) * 2),
      this.viewer.camera,
    );
    const [hit] = raycaster.intersectObjects(this.caps.map(cap => cap.mesh));
    return hit
      ? {key: this.caps.find(cap => cap.mesh === hit.object)!.key, distance: hit.distance}
      : null;
  }
}
