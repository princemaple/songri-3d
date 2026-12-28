import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  OnDestroy,
  afterNextRender,
  computed,
  signal,
  viewChild,
} from '@angular/core';
import {MatButtonModule} from '@angular/material/button';

import * as OV from 'online-3d-viewer';

import {
  TreeRow,
  applyHighlight,
  applyVisibility,
  buildTree,
  createViewer,
  fitVisible,
  keyOf,
  meshKeyAt,
} from './engine';
import {DEFAULT_LIGHTING, DIRECTIONS, Lighting, PRESETS, refreshLighting} from './lighting';
import {AXES, Axis, Cut, Section, SectionPart, facesCamera} from './section';
import {UNIT_NAMES, toDxf, toSvg} from './section-export';

type Status = 'empty' | 'loading' | 'ready' | 'failed';

@Component({
  selector: 'app-viewer',
  imports: [MatButtonModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './viewer.html',
  host: {
    class: 'flex min-h-0 flex-1 flex-col',
    '(window:hashchange)': 'loadFromHash()',
    '(window:dragover)': '$event.preventDefault()',
    '(window:drop)': 'onDrop($event)',
    '(window:error)': 'onEngineCrash()',
    '(window:unhandledrejection)': 'onEngineCrash()',
  },
})
export class Viewer implements OnDestroy {
  private host = viewChild.required<ElementRef<HTMLDivElement>>('host');
  private embedded?: OV.EmbeddedViewer;
  private observer?: ResizeObserver;
  private section?: Section;
  private sectionFrame = 0;

  status = signal<Status>('empty');
  rows = signal<TreeRow[]>([]);
  hidden = signal<ReadonlySet<string>>(new Set());
  selected = signal<ReadonlySet<string>>(new Set());
  selectedRow = signal<string | null>(null);
  orthographic = signal(false);
  fileName = signal('');
  lighting = signal<Lighting>(DEFAULT_LIGHTING);
  lightingOpen = signal(false);
  cut = signal<Cut | null>(null);
  parts = signal<SectionPart[]>([]);
  range = signal({min: 0, max: 0});

  readonly presets = Object.entries(PRESETS) as [Lighting['preset'], {label: string}][];
  readonly directions = Object.entries(DIRECTIONS) as [Lighting['direction'], {label: string}][];

  readonly axes = AXES;

  sectionArea = computed(() => {
    const area = this.parts().reduce((sum, part) => sum + part.area, 0);
    return `${+area.toPrecision(5)}${this.unit() && ` ${this.unit()}²`}`;
  });
  hasOutline = computed(() => this.parts().length > 0);
  openOutlines = computed(() => this.parts().reduce((sum, part) => sum + part.open.length, 0));
  unit = signal('');
  ready = computed(() => this.status() === 'ready');
  private allKeys = computed(() => this.rows().flatMap(row => (row.isMesh ? row.meshKeys : [])));

  constructor() {
    afterNextRender(() => {
      const element = this.host().nativeElement;
      this.initViewer();
      this.observer = new ResizeObserver(() => this.embedded?.Resize());
      this.observer.observe(element);
      this.loadFromHash();
    });
  }

  private initViewer() {
    this.embedded = createViewer(
      this.host().nativeElement,
      {
        onModelLoaded: () => this.onModelLoaded(),
        onModelLoadFailed: () => this.status.set('failed'),
      },
      () => this.lighting(),
    );
    this.section = new Section(this.embedded.GetViewer(), keyOf);
    this.embedded.GetViewer().SetMouseClickHandler((button: number, coords: unknown) => {
      if (button === 1 && this.ready()) {
        this.pick(meshKeyAt(this.embedded!.GetViewer(), coords, this.section!));
      }
    });
  }

  /**
   * Some malformed files make the engine throw instead of reporting failure, which leaves it
   * stuck mid-load. Replace the whole viewer so the next file can be opened.
   */
  onEngineCrash() {
    if (this.status() !== 'loading') {
      return;
    }
    this.embedded?.Destroy();
    this.host().nativeElement.replaceChildren();
    this.initViewer();
    this.status.set('failed');
  }

  ngOnDestroy() {
    cancelAnimationFrame(this.sectionFrame);
    this.observer?.disconnect();
    this.embedded?.Destroy();
  }

  openFiles(input: HTMLInputElement) {
    this.loadFiles(Array.from(input.files ?? []));
    input.value = '';
  }

  onDrop(event: DragEvent) {
    event.preventDefault();
    this.loadFiles(Array.from(event.dataTransfer?.files ?? []));
  }

  loadFromHash() {
    const urls = new URLSearchParams(location.hash.slice(1)).get('model')?.split(',');
    if (urls?.length && this.startLoading(urls[0].split('/').pop() ?? '')) {
      this.embedded!.LoadModelFromUrlList(urls);
    }
  }

  private loadFiles(files: File[]) {
    if (files.length && this.startLoading(files.map(file => file.name).join(', '))) {
      this.embedded!.LoadModelFromFileList(files);
    }
  }

  /** The engine ignores a load that starts during another one, but still clears the scene. */
  private startLoading(name: string) {
    if (!this.embedded || this.status() === 'loading') {
      return false;
    }
    this.status.set('loading');
    this.fileName.set(name);
    this.rows.set([]);
    this.hidden.set(new Set());
    this.selected.set(new Set());
    this.selectedRow.set(null);
    this.closeSection();
    return true;
  }

  private onModelLoaded() {
    const viewer = this.embedded!.GetViewer();
    viewer.SetProjectionMode(this.projection());
    this.rows.set(buildTree(this.embedded!.GetModel()));
    this.unit.set(UNIT_NAMES[this.embedded!.GetModel().GetUnit()] ?? '');
    this.status.set('ready');
    // the tree panel narrows the canvas, so frame again once it has been laid out
    requestAnimationFrame(() => {
      this.embedded?.Resize();
      this.fit();
    });
  }

  setLighting(change: Partial<Lighting>) {
    this.lighting.update(lighting => ({...lighting, ...change}));
    refreshLighting(this.embedded!.GetViewer(), this.lighting());
  }

  select(row: TreeRow) {
    const same = this.selectedRow() === row.id;
    this.selectedRow.set(same ? null : row.id);
    this.selected.set(new Set(same ? [] : row.meshKeys));
    this.highlight();
  }

  private pick(key: string | null) {
    const row = this.rows().find(r => r.isMesh && r.meshKeys[0] === key);
    this.selectedRow.set(row?.id ?? null);
    this.selected.set(new Set(row?.meshKeys));
    this.highlight();
    if (row) {
      document.getElementById(row.id)?.scrollIntoView({block: 'nearest'});
    }
  }

  private highlight() {
    this.section!.highlight(this.selected());
    applyHighlight(this.embedded!.GetViewer(), this.selected());
  }

  isHidden(row: TreeRow) {
    return row.meshKeys.every(key => this.hidden().has(key));
  }

  toggle(row: TreeRow) {
    const next = new Set(this.hidden());
    const show = this.isHidden(row);
    for (const key of row.meshKeys) {
      if (show) {
        next.delete(key);
      } else {
        next.add(key);
      }
    }
    this.setHidden(next);
  }

  isolate(row: TreeRow) {
    const keep = new Set(row.meshKeys);
    this.setHidden(new Set(this.allKeys().filter(key => !keep.has(key))));
  }

  showAll() {
    this.setHidden(new Set());
  }

  private setHidden(hidden: ReadonlySet<string>) {
    this.hidden.set(hidden);
    applyVisibility(this.embedded!.GetViewer(), hidden);
    this.updateSection();
    this.fit();
  }

  fit() {
    fitVisible(this.embedded!.GetViewer(), this.hidden());
  }

  upY() {
    this.embedded!.GetViewer().SetUpVector(OV.Direction.Y, false);
    this.fit();
  }

  upZ() {
    this.embedded!.GetViewer().SetUpVector(OV.Direction.Z, false);
    this.fit();
  }

  flip() {
    this.embedded!.GetViewer().FlipUpVector();
    this.fit();
  }

  toggleProjection() {
    this.orthographic.update(value => !value);
    this.embedded!.GetViewer().SetProjectionMode(this.projection());
    this.fit();
  }

  private projection() {
    return this.orthographic() ? OV.ProjectionMode.Orthographic : OV.ProjectionMode.Perspective;
  }

  toggleSection() {
    if (this.cut()) {
      this.closeSection();
    } else {
      this.setAxis('x');
    }
  }

  private closeSection() {
    cancelAnimationFrame(this.sectionFrame);
    this.cut.set(null);
    this.parts.set([]);
    this.section!.clear();
  }

  /** Starts in the middle of the model, with the cut face towards the camera. */
  setAxis(axis: Axis) {
    const range = this.section!.range(axis);
    this.range.set(range);
    this.cut.set({
      axis,
      position: (range.min + range.max) / 2,
      flipped: !facesCamera(this.embedded!.GetViewer(), axis),
    });
    this.updateSection();
  }

  setPosition(position: number) {
    const {min, max} = this.range();
    if (Number.isFinite(position)) {
      this.cut.update(cut => cut && {...cut, position: Math.min(max, Math.max(min, position))});
      this.updateSection();
    }
  }

  flipSection() {
    this.cut.update(cut => cut && {...cut, flipped: !cut.flipped});
    this.updateSection();
  }

  /** Cutting a big model takes longer than a slider event, so cut at most once per frame. */
  private updateSection() {
    cancelAnimationFrame(this.sectionFrame);
    this.sectionFrame = requestAnimationFrame(() => {
      const cut = this.cut();
      if (cut) {
        this.parts.set(this.section!.update(cut, this.selected()));
      }
    });
  }

  exportSection(format: 'svg' | 'dxf') {
    const names = new Map(this.rows().map(row => [row.id, row.name]));
    const parts = this.parts().map(part => ({...part, name: names.get(`mesh:${part.key}`) ?? ''}));
    const unit = this.embedded!.GetModel().GetUnit();
    const text = format === 'svg' ? toSvg(parts, unit) : toDxf(parts, unit);
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([text], {type: 'application/octet-stream'}));
    link.download = `section.${format}`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
  }

  snapshot() {
    const viewer = this.embedded!.GetViewer();
    const {width, height} = viewer.GetCanvasSize();
    const link = document.createElement('a');
    link.href = viewer.GetImageAsDataUrl(
      width * devicePixelRatio,
      height * devicePixelRatio,
      false,
    );
    link.download = 'snapshot.png';
    link.click();
  }
}
