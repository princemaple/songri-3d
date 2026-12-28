import {describe, expect, test} from 'bun:test';
import {BoxGeometry, Matrix4, SphereGeometry, TorusGeometry} from 'three';

import {Frame, Point, sliceMesh} from './slice';

const IDENTITY = new Matrix4().elements;

function frameZ(offset: number): Frame {
  return {normal: [0, 0, 1], right: [1, 0, 0], up: [0, 1, 0], offset};
}

function soup(geometry: any): number[] {
  return Array.from(geometry.toNonIndexed().attributes.position.array);
}

function triangleArea(points: Point[]) {
  let sum = 0;
  for (let i = 0; i < points.length; i += 3) {
    const [a, b, c] = points.slice(i, i + 3);
    sum += Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2;
  }
  return sum;
}

describe('sliceMesh', () => {
  test('cuts a box into one rectangle', () => {
    const slice = sliceMesh(soup(new BoxGeometry(2, 3, 4)), IDENTITY, frameZ(0.5), 5);
    expect(slice.loops).toHaveLength(1);
    expect(slice.open).toHaveLength(0);
    expect(slice.area).toBeCloseTo(6);
    expect(triangleArea(slice.triangles)).toBeCloseTo(6);
  });

  test('applies the mesh matrix', () => {
    const matrix = new Matrix4().makeRotationX(Math.PI / 2).setPosition(10, 0, 0).elements;
    const slice = sliceMesh(soup(new BoxGeometry(2, 3, 4)), matrix, frameZ(0.5), 5);
    expect(slice.area).toBeCloseTo(8);
    expect(Math.min(...slice.loops[0].map(p => p[0]))).toBeCloseTo(9);
  });

  test('handles a plane through mesh vertices', () => {
    const slice = sliceMesh(soup(new SphereGeometry(1, 64, 32)), IDENTITY, frameZ(0), 2);
    expect(slice.open).toHaveLength(0);
    expect(slice.area).toBeCloseTo(Math.PI, 1);
  });

  test('misses a plane outside the mesh', () => {
    const slice = sliceMesh(soup(new BoxGeometry(1, 1, 1)), IDENTITY, frameZ(3), 2);
    expect(slice).toEqual({loops: [], open: [], triangles: [], area: 0});
  });

  test('leaves the hole of a torus empty', () => {
    const slice = sliceMesh(soup(new TorusGeometry(3, 1, 64, 128)), IDENTITY, frameZ(0.01), 8);
    expect(slice.loops).toHaveLength(2);
    expect(slice.area / (Math.PI * (16 - 4))).toBeCloseTo(1, 1);
    expect(triangleArea(slice.triangles)).toBeCloseTo(slice.area);
  });

  test('alternates nested shells between solid and empty', () => {
    const shells = [6, 4, 2].flatMap(size => soup(new BoxGeometry(size, size, size)));
    const slice = sliceMesh(shells, IDENTITY, frameZ(0.1), 10);
    expect(slice.area).toBeCloseTo(36 - 16 + 4);
    expect(triangleArea(slice.triangles)).toBeCloseTo(24);
  });

  test('counts solids that share a wall once', () => {
    const left = soup(new BoxGeometry(1, 1, 1));
    const right = soup(new BoxGeometry(1, 1, 1).translate(1, 0, 0));
    const slice = sliceMesh([...left, ...right], IDENTITY, frameZ(0.1), 3);
    expect(slice.area).toBeCloseTo(2);
  });

  test('fills a mesh whose triangles are all doubled', () => {
    const box = soup(new BoxGeometry(1, 1, 1));
    expect(sliceMesh([...box, ...box], IDENTITY, frameZ(0.1), 2).area).toBeCloseTo(1);
  });

  test('reports an open mesh instead of filling it', () => {
    // the first two triangles are the +x side
    const slice = sliceMesh(soup(new BoxGeometry(1, 1, 1)).slice(18), IDENTITY, frameZ(0.1), 2);
    expect(slice.loops).toHaveLength(0);
    expect(slice.open).toHaveLength(1);
    expect(slice.triangles).toHaveLength(0);
  });

  test('bridges gaps that are tiny next to the model', () => {
    const box = soup(new BoxGeometry(1, 1, 1));
    const shifted = box.map((v, i) => (i < 18 && i % 3 === 0 ? v + 1e-4 : v));
    const slice = sliceMesh(shifted, IDENTITY, frameZ(0.1), 2);
    expect(slice.open).toHaveLength(0);
    expect(slice.area).toBeCloseTo(1, 3);
  });
});
