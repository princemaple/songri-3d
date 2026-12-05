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
  meshKeyAt,
} from './engine';
import {DEFAULT_LIGHTING, DIRECTIONS, Lighting, PRESETS, refreshLighting} from './lighting';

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

  status = signal<Status>('empty');
  rows = signal<TreeRow[]>([]);
  hidden = signal<ReadonlySet<string>>(new Set());
  selected = signal<ReadonlySet<string>>(new Set());
  selectedRow = signal<string | null>(null);
  orthographic = signal(false);
  fileName = signal('');
  lighting = signal<Lighting>(DEFAULT_LIGHTING);
  lightingOpen = signal(false);

  readonly presets = Object.entries(PRESETS) as [Lighting['preset'], {label: string}][];
  readonly directions = Object.entries(DIRECTIONS) as [Lighting['direction'], {label: string}][];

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
    this.embedded.GetViewer().SetMouseClickHandler((button: number, coords: unknown) => {
      if (button === 1 && this.ready()) {
        this.pick(meshKeyAt(this.embedded!.GetViewer(), coords));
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
    return true;
  }

  private onModelLoaded() {
    const viewer = this.embedded!.GetViewer();
    viewer.SetProjectionMode(this.projection());
    this.rows.set(buildTree(this.embedded!.GetModel()));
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
    applyHighlight(this.embedded!.GetViewer(), this.selected());
  }

  private pick(key: string | null) {
    const row = this.rows().find(r => r.isMesh && r.meshKeys[0] === key);
    this.selectedRow.set(row?.id ?? null);
    this.selected.set(new Set(row?.meshKeys));
    applyHighlight(this.embedded!.GetViewer(), this.selected());
    if (row) {
      document.getElementById(row.id)?.scrollIntoView({block: 'nearest'});
    }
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
