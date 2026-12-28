import * as OV from 'online-3d-viewer';

import {Lighting, edgeSettings, installLighting} from './lighting';
import type {Section} from './section';

export const HIGHLIGHT = new OV.RGBColor(142, 201, 240);

export interface TreeRow {
  id: string;
  name: string;
  depth: number;
  /** keys of every mesh instance at or below this row */
  meshKeys: string[];
  isMesh: boolean;
}

function escapeHtml(text: string) {
  return text.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
}

/**
 * EmbeddedViewer writes import error messages with innerHTML, and some of them quote the model
 * file. Models can come from a `#model=` link, so escape the message before it gets there.
 */
export function createViewer(
  host: HTMLElement,
  callbacks: {onModelLoaded: () => void; onModelLoadFailed: () => void},
  lighting: () => Lighting,
) {
  const embedded = new OV.EmbeddedViewer(host, {
    backgroundColor: new OV.RGBAColor(255, 255, 255, 255),
    edgeSettings: edgeSettings(lighting()),
    ...callbacks,
  });
  installLighting(embedded.GetViewer(), lighting);
  const loader: any = embedded.modelLoader;
  const load = loader.LoadModel.bind(loader);
  loader.LoadModel = (files: unknown, settings: unknown, handlers: any) =>
    load(files, settings, {
      ...handlers,
      onLoadError: (error: {message: unknown}) =>
        handlers.onLoadError({
          ...error,
          message: error.message === null ? null : escapeHtml(String(error.message)),
        }),
    });
  return embedded;
}

/** Flattens the model's node hierarchy into indented rows. */
export function buildTree(model: OV.Model): TreeRow[] {
  const rows: TreeRow[] = [];

  function visit(node: OV.Node, depth: number): string[] {
    const keys: string[] = [];
    for (const child of node.GetChildNodes()) {
      const row: TreeRow = {
        id: `node:${child.GetId()}`,
        name: child.GetName() || '组件',
        depth,
        meshKeys: [],
        isMesh: false,
      };
      // a node holding a single mesh is shown as that mesh
      const isLeaf = child.ChildNodeCount() === 0 && child.MeshIndexCount() === 1;
      const at = rows.length;
      if (!isLeaf) {
        rows.push(row);
      }
      row.meshKeys = visit(child, isLeaf ? depth : depth + 1);
      if (!isLeaf && row.meshKeys.length === 0) {
        rows.splice(at);
      }
      keys.push(...row.meshKeys);
    }
    for (const meshIndex of node.GetMeshIndices()) {
      const key = new OV.MeshInstanceId(node.GetId(), meshIndex).GetKey();
      const name = model.GetMesh(meshIndex).GetName() || node.GetName() || '网格';
      rows.push({id: `mesh:${key}`, name, depth, meshKeys: [key], isMesh: true});
      keys.push(key);
    }
    return keys;
  }

  visit(model.GetRootNode(), 0);
  return rows;
}

export function keyOf(userData: any): string {
  return userData.originalMeshInstance.id.GetKey();
}

export function applyVisibility(viewer: OV.Viewer, hidden: ReadonlySet<string>) {
  viewer.SetMeshesVisibility((userData: unknown) => !hidden.has(keyOf(userData)));
}

export function applyHighlight(viewer: OV.Viewer, selected: ReadonlySet<string>) {
  viewer.SetMeshesHighlight(HIGHLIGHT, (userData: unknown) => selected.has(keyOf(userData)));
}

export function meshKeyAt(viewer: OV.Viewer, coords: unknown, section: Section): string | null {
  const hit = viewer.GetMeshIntersectionUnderMouse(OV.IntersectionMode.MeshAndLine, coords);
  const cap = section.capAt(coords as {x: number; y: number});
  if (cap && (hit === null || cap.distance <= hit.distance)) {
    return cap.key;
  }
  return hit === null ? null : keyOf(hit.object.userData);
}

/** Centres the view and the orbit pivot on the visible meshes, keeping the viewing angle. */
export function fitVisible(viewer: OV.Viewer, hidden: ReadonlySet<string>) {
  const sphere = viewer.GetBoundingSphere((userData: unknown) => !hidden.has(keyOf(userData)));
  if (sphere !== null) {
    // not animated, so it can't race another camera move; an instant move doesn't render itself
    viewer.FitSphereToWindow(sphere, false);
    viewer.Render();
  }
}
