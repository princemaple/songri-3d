import * as OV from 'online-3d-viewer';

import type {SectionPart} from './section';
import type {Point} from './slice';

type NamedPart = SectionPart & {name: string};

export const UNIT_NAMES: Record<number, string> = {
  [OV.Unit.Millimeter]: 'mm',
  [OV.Unit.Centimeter]: 'cm',
  [OV.Unit.Meter]: 'm',
  [OV.Unit.Inch]: 'in',
  [OV.Unit.Foot]: 'ft',
};

const MILLIMETERS: Record<number, number> = {
  [OV.Unit.Millimeter]: 1,
  [OV.Unit.Centimeter]: 10,
  [OV.Unit.Meter]: 1000,
  [OV.Unit.Inch]: 25.4,
  [OV.Unit.Foot]: 304.8,
};

/** values of the DXF $INSUNITS header */
const DXF_UNITS: Record<number, number> = {
  [OV.Unit.Millimeter]: 4,
  [OV.Unit.Centimeter]: 5,
  [OV.Unit.Meter]: 6,
  [OV.Unit.Inch]: 1,
  [OV.Unit.Foot]: 2,
};

const number = (value: number) => String(+value.toFixed(6));

function escapeXml(text: string) {
  // control characters are not allowed in XML, not even escaped
  return text.replace(/[\u0000-\u001f]/g, ' ').replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);
}

export function toSvg(parts: NamedPart[], unit: number) {
  let [left, bottom, right, top] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of parts.flatMap(part => [...part.loops, ...part.open].flat())) {
    left = Math.min(left, x);
    right = Math.max(right, x);
    bottom = Math.min(bottom, y);
    top = Math.max(top, y);
  }
  const margin = Math.max(right - left, top - bottom) * 0.02;
  const width = right - left + margin * 2;
  const height = top - bottom + margin * 2;
  // SVG's y axis points down
  const path = (points: Point[]) =>
    'M' + points.map(([x, y]) => `${number(x)} ${number(-y)}`).join('L');
  const scale = MILLIMETERS[unit];
  const size = scale
    ? ` width="${number(width * scale)}mm" height="${number(height * scale)}mm"`
    : '';
  const viewBox = [left - margin, -top - margin, width, height].map(number).join(' ');
  const groups = parts.map(part => {
    const closed = part.loops.map(loop => path(loop) + 'Z').join('');
    const open = part.open.map(path).join('');
    return [
      `<g><title>${escapeXml(part.name)}</title>`,
      closed && `<path fill="#ddd" fill-rule="evenodd" d="${closed}"/>`,
      open && `<path fill="none" d="${open}"/>`,
      '</g>',
    ].join('');
  });
  return [
    `<svg xmlns="http://www.w3.org/2000/svg"${size} viewBox="${viewBox}">`,
    `<g stroke="#000" stroke-width="${number(Math.max(width, height) / 800)}">`,
    ...groups,
    '</g></svg>',
    '',
  ].join('\n');
}

/** DXF R12, the version that needs the least structure and that every CAD program reads. */
export function toDxf(parts: NamedPart[], unit: number) {
  const out: (string | number)[] = [];
  // R12 layer names are limited to 31 characters from a small set
  const layers = parts.map(({name}, i) =>
    `${i + 1}_${name.replace(/[^A-Za-z0-9_-]+/g, '_')}`.slice(0, 31).toUpperCase(),
  );
  out.push(0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1009');
  if (DXF_UNITS[unit]) {
    out.push(9, '$INSUNITS', 70, DXF_UNITS[unit]);
  }
  out.push(0, 'ENDSEC', 0, 'SECTION', 2, 'TABLES', 0, 'TABLE', 2, 'LAYER', 70, layers.length);
  for (const layer of layers) {
    out.push(0, 'LAYER', 2, layer, 70, 0, 62, 7, 6, 'CONTINUOUS');
  }
  out.push(0, 'ENDTAB', 0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES');
  parts.forEach((part, i) => {
    const add = (points: Point[], closed: 0 | 1) => {
      out.push(0, 'POLYLINE', 8, layers[i], 66, 1, 10, 0, 20, 0, 30, 0, 70, closed);
      for (const [x, y] of points) {
        out.push(0, 'VERTEX', 8, layers[i], 10, number(x), 20, number(y), 30, 0);
      }
      out.push(0, 'SEQEND', 8, layers[i]);
    };
    part.loops.forEach(loop => add(loop, 1));
    part.open.forEach(chain => add(chain, 0));
  });
  out.push(0, 'ENDSEC', 0, 'EOF');
  return out.join('\r\n') + '\r\n';
}
