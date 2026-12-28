import {ShapeUtils, Vector2} from 'three';

export type Vec3 = readonly [number, number, number];
export type Point = [number, number];

/** A cutting plane with 2D drawing axes. `right` x `up` = `normal`, which points at the viewer. */
export interface Frame {
  normal: Vec3;
  right: Vec3;
  up: Vec3;
  /** distance from the origin along `normal` */
  offset: number;
}

export interface Slice {
  /** closed outlines, holes included */
  loops: Point[][];
  /** outlines that don't close, because the mesh has gaps there */
  open: Point[][];
  /** filled area as a flat list of triangle corners */
  triangles: Point[];
  area: number;
}

/**
 * Cuts triangles with a plane and returns the segments as pairs of points in the plane.
 * `positions` holds nine numbers per triangle and `matrix` is a column-major local-to-world matrix.
 */
export function cutTriangles(
  positions: ArrayLike<number>,
  matrix: ArrayLike<number>,
  {normal: n, right, up, offset}: Frame,
): Point[] {
  const m = matrix;
  /** a world direction as local coefficients, plus the constant from the translation */
  const toLocal = (d: Vec3) => [
    d[0] * m[0] + d[1] * m[1] + d[2] * m[2],
    d[0] * m[4] + d[1] * m[5] + d[2] * m[6],
    d[0] * m[8] + d[1] * m[9] + d[2] * m[10],
    d[0] * m[12] + d[1] * m[13] + d[2] * m[14],
  ];
  const [nx, ny, nz, nw] = toLocal(n);
  const [rx, ry, rz, rw] = toLocal(right);
  const [ux, uy, uz, uw] = toLocal(up);
  const base = nw - offset;
  const p = positions;

  function crossing(a: number, da: number, b: number, db: number): Point {
    // neighbouring triangles list a shared edge in opposite order; compute it the same way for both
    if ((p[a] - p[b] || p[a + 1] - p[b + 1] || p[a + 2] - p[b + 2]) > 0) {
      [a, da, b, db] = [b, db, a, da];
    }
    const t = da / (da - db);
    const x = p[a] + (p[b] - p[a]) * t;
    const y = p[a + 1] + (p[b + 1] - p[a + 1]) * t;
    const z = p[a + 2] + (p[b + 2] - p[a + 2]) * t;
    return [rx * x + ry * y + rz * z + rw, ux * x + uy * y + uz * z + uw];
  }

  const segments: Point[] = [];
  for (let i = 0; i + 8 < p.length; i += 9) {
    const d0 = nx * p[i] + ny * p[i + 1] + nz * p[i + 2] + base;
    const d1 = nx * p[i + 3] + ny * p[i + 4] + nz * p[i + 5] + base;
    const d2 = nx * p[i + 6] + ny * p[i + 7] + nz * p[i + 8] + base;
    // a corner on the plane counts as above it, so every cut triangle gives exactly one segment
    const s0 = d0 >= 0;
    const s1 = d1 >= 0;
    const s2 = d2 >= 0;
    if (s0 === s1 && s1 === s2) {
      continue;
    }
    if (s0 !== s1) {
      segments.push(crossing(i, d0, i + 3, d1));
    }
    if (s1 !== s2) {
      segments.push(crossing(i + 3, d1, i + 6, d2));
    }
    if (s2 !== s0) {
      segments.push(crossing(i + 6, d2, i, d0));
    }
  }
  return segments;
}

/** Gives points closer than `tolerance` the same number. */
function weld(points: Point[], tolerance: number) {
  const cells = new Map<string, number[]>();
  const nodes: Point[] = [];
  const ids = points.map(([x, y]) => {
    const cx = Math.floor(x / tolerance);
    const cy = Math.floor(y / tolerance);
    for (let i = cx - 1; i <= cx + 1; i++) {
      for (let j = cy - 1; j <= cy + 1; j++) {
        for (const id of cells.get(`${i},${j}`) ?? []) {
          if (Math.hypot(nodes[id][0] - x, nodes[id][1] - y) <= tolerance) {
            return id;
          }
        }
      }
    }
    const id = nodes.push([x, y]) - 1;
    const key = `${cx},${cy}`;
    const cell = cells.get(key);
    if (cell) {
      cell.push(id);
    } else {
      cells.set(key, [id]);
    }
    return id;
  });
  return {nodes, ids};
}

/** Joins loose segments into closed loops and leftover open chains. */
export function joinSegments(segments: Point[], tolerance: number) {
  const {nodes, ids} = weld(segments, tolerance);
  const count = new Map<string, {a: number; b: number; times: number}>();
  for (let i = 0; i < ids.length; i += 2) {
    const a = Math.min(ids[i], ids[i + 1]);
    const b = Math.max(ids[i], ids[i + 1]);
    if (a !== b) {
      const key = `${a},${b}`;
      const edge = count.get(key);
      if (edge) {
        edge.times++;
      } else {
        count.set(key, {a, b, times: 1});
      }
    }
  }
  // segments listed twice (a wall between two solids) cancel out, unless the whole mesh is doubled
  const all = [...count.values()];
  const odd = all.filter(edge => edge.times % 2 === 1);
  const edges = odd.length ? odd : all;

  const links: number[][] = nodes.map(() => []);
  edges.forEach(({a, b}, i) => {
    links[a].push(i);
    links[b].push(i);
  });
  const used = new Uint8Array(edges.length);
  const loops: number[][] = [];
  const chains: number[][] = [];

  function walk(start: number) {
    const path = [start];
    const at = new Map([[start, 0]]);
    for (;;) {
      const node = path[path.length - 1];
      let edge = links[node].pop();
      while (edge !== undefined && used[edge]) {
        edge = links[node].pop();
      }
      if (edge === undefined) {
        break;
      }
      used[edge] = 1;
      const next = edges[edge].a === node ? edges[edge].b : edges[edge].a;
      const seen = at.get(next);
      if (seen === undefined) {
        at.set(next, path.length);
        path.push(next);
      } else {
        // back at a visited point: cut the loop off so that every loop stays simple
        const loop = path.splice(seen + 1);
        loop.forEach(id => at.delete(id));
        loops.push([next, ...loop]);
      }
    }
    if (path.length > 1) {
      chains.push(path);
    }
  }

  // open chains start where an odd number of segments meet, so take those first
  const degrees = links.map(link => link.length);
  degrees.forEach((degree, node) => {
    if (degree % 2 === 1) {
      walk(node);
    }
  });
  degrees.forEach((_, node) => {
    while (links[node].length) {
      walk(node);
    }
  });

  const toPoints = (path: number[]) => path.map(id => nodes[id]);
  return {
    loops: loops.filter(loop => loop.length > 2).map(toPoints),
    chains: chains.map(toPoints),
  };
}

/** Closes small gaps by joining the nearest chain ends within `gap`. */
function bridge(chains: Point[][], gap: number) {
  const pending = chains.slice();
  const loops: Point[][] = [];
  const open: Point[][] = [];
  const distance = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  while (pending.length) {
    let chain = pending.pop()!;
    for (;;) {
      const end = chain[chain.length - 1];
      let best = chain.length > 2 ? distance(end, chain[0]) : Infinity;
      let index = -1;
      let reverse = false;
      pending.forEach((other, i) => {
        const head = distance(end, other[0]);
        const tail = distance(end, other[other.length - 1]);
        if (Math.min(head, tail) < best) {
          best = Math.min(head, tail);
          index = i;
          reverse = tail < head;
        }
      });
      if (best > gap) {
        open.push(chain);
        break;
      }
      if (index === -1) {
        loops.push(chain);
        break;
      }
      const [other] = pending.splice(index, 1);
      chain = chain.concat(reverse ? other.slice().reverse() : other);
    }
  }
  return {loops, open};
}

function signedArea(loop: Point[]) {
  let sum = 0;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    sum += (loop[j][0] - loop[0][0]) * (loop[i][1] - loop[0][1]);
    sum -= (loop[i][0] - loop[0][0]) * (loop[j][1] - loop[0][1]);
  }
  return sum / 2;
}

function contains(loop: Point[], [x, y]: Point) {
  let inside = false;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const [ax, ay] = loop[i];
    const [bx, by] = loop[j];
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) {
      inside = !inside;
    }
  }
  return inside;
}

/** Fills loops by the even-odd rule: a loop inside a loop is a hole, one inside that is solid. */
export function fillLoops(loops: Point[][]) {
  const items = loops
    .map(loop => {
      const xs = loop.map(p => p[0]);
      const ys = loop.map(p => p[1]);
      const min = (v: number[]) => v.reduce((a, b) => Math.min(a, b));
      const max = (v: number[]) => v.reduce((a, b) => Math.max(a, b));
      return {
        loop,
        area: Math.abs(signedArea(loop)),
        box: [min(xs), min(ys), max(xs), max(ys)],
        depth: 0,
        holes: [] as Point[][],
      };
    })
    .sort((a, b) => b.area - a.area);

  items.forEach((item, i) => {
    // loops may touch at corners, so let several edge midpoints vote
    const step = Math.max(1, Math.floor(item.loop.length / 7));
    const samples: Point[] = [];
    for (let k = 0; k < item.loop.length; k += step) {
      const a = item.loop[k];
      const b = item.loop[(k + 1) % item.loop.length];
      samples.push([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
    }
    let parent: (typeof items)[number] | undefined;
    for (let k = 0; k < i; k++) {
      const other = items[k];
      const [x0, y0, x1, y1] = item.box;
      if (x0 > other.box[2] || x1 < other.box[0] || y0 > other.box[3] || y1 < other.box[1]) {
        continue;
      }
      const votes = samples.filter(point => contains(other.loop, point)).length;
      if (votes * 2 > samples.length) {
        item.depth++;
        // sorted by area, so the last match is the closest one around
        parent = other;
      }
    }
    if (item.depth % 2 === 1) {
      parent!.holes.push(item.loop);
    }
  });

  const triangles: Point[] = [];
  let area = 0;
  for (const {loop, depth, holes, area: size} of items) {
    if (depth % 2 === 1) {
      area -= size;
      continue;
    }
    area += size;
    const toVectors = (points: Point[]) => points.map(([x, y]) => new Vector2(x, y));
    const corners = [loop, ...holes].flat();
    for (const face of ShapeUtils.triangulateShape(toVectors(loop), holes.map(toVectors))) {
      triangles.push(...face.map((index: number) => corners[index]));
    }
  }
  return {triangles, area};
}

/** Cuts one mesh. `size` is the model's overall size, which the tolerances are relative to. */
export function sliceMesh(
  positions: ArrayLike<number>,
  matrix: ArrayLike<number>,
  frame: Frame,
  size: number,
): Slice {
  const tolerance = size * 1e-6;
  // step off the exact position: centre planes often run along seams whose duplicate vertices
  // differ by a rounding error, which would put the two sides of the seam on opposite sides
  const nudged = {...frame, offset: frame.offset - tolerance};
  const joined = joinSegments(cutTriangles(positions, matrix, nudged), tolerance);
  const bridged = bridge(joined.chains, size * 1e-3);
  const loops = [...joined.loops, ...bridged.loops];
  return {loops, open: bridged.open, ...fillLoops(loops)};
}
