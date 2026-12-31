import type {
  DocumentModel,
  HSVColor,
  ImageObject,
  Layer,
  Paint,
  PathData,
  PathObject,
  SceneObject,
  StrokeCap,
  StrokeJoin,
  TextObject,
} from './model';
import {
  clamp,
  cloneDocument,
  cloneObject,
  createDocument,
  createGradientPaint,
  createImageObject,
  createPathObject,
  createTextObject,
  defaultFillColor,
  defaultStroke,
  findObject,
  getActiveLayer,
  hsvToCss,
  hsvToRgb,
  locateObject,
  makeSolid,
  newId,
  removeObject,
  sortObjectsByZOrder,
} from './model';
import {
  applyMatrix,
  averageScale,
  identity,
  invert,
  multiply,
  rotateAround,
  scaleAround,
  translate,
  unionBounds,
  type Bounds,
  type Matrix,
  type Point,
} from './geometry/matrix';
import {
  clonePathData,
  createEllipsePath,
  createPolygonPath,
  createRectPath,
  distanceToPathStroke,
  flattenPathData,
  getPathBounds,
  insertPointOnSegment,
  nearestPointOnPath,
  pathAreaAbs,
  pathToD,
  pointInPathData,
  polylinesToPathData,
  removePathNodes,
  splitPathAtNodes,
  splitSubpaths,
  transformPathData,
  type FlatSubpath,
} from './geometry/path';
import {
  boundsContainsBounds,
  getObjectWorldBounds,
  getSelectionWorldBounds,
} from './geometry/bounds';
import { booleanPathData, dividePathData, type BooleanOperation } from './geometry/boolean';
import { strokePathToPathData } from './geometry/stroke';
import {
  chooseExtrudeKeepPath,
  cleanExtrudePath,
  extrudeBetweenPaths,
  unionExtrudeWithPaths,
  type ExtrudeMode,
} from './geometry/extrude';
import {
  createEnvelopeSides,
  createPerspectiveQuad,
  createQuadMapper,
  evaluateEnvelopeSide,
  setEnvelopeSideThroughPoint,
  warpFlatPathsWithEnvelopeSides,
  warpFlatPathsWithPerspective,
  type EnvelopeSideName,
  type EnvelopeSides,
} from './geometry/warp';
import { createGlowBitmap } from './geometry/glow';
import {
  cssFontFamily,
  measureTextLocalBounds,
  textFontCss,
  textObjectToPathData,
} from './geometry/text';
import {
  findFontEntryForText,
  fuzzyFilterFonts,
  getFontEntry,
  getFontsByFamily,
  getOpenTypeFont,
  getUniqueFamilies,
  hasLoadedSystemFonts,
  hasLocalFontAccess,
  isChromiumBrowser,
  loadSystemFonts,
  uploadFontFile,
} from './fonts';
import {
  getImageDimensions,
  parseSvgToObjects,
  readFileAsDataUrl,
} from './import';
import { buildSceneMarkup } from './render';
import {
  downloadBlob,
  downloadTextFile,
  exportPngBlob,
  exportSvgString,
} from './export';
import { SnapshotHistory } from './history';
import { HsvPicker } from './ui/hsv-picker';
import { NiceSlider } from './ui/nice-slider';

type ToolId =
  | 'select'
  | 'node'
  | 'pan'
  | 'rect'
  | 'ellipse'
  | 'polygon'
  | 'text'
  | 'extrude'
  | 'glow'
  | 'envelope'
  | 'perspective';

type HandleId = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'rotate';

interface WarpTarget {
  objectId: string;
  flat: FlatSubpath[];
}

interface WarpSession {
  id: string;
  kind: 'envelope' | 'perspective';
  label: string;
  originalDoc: DocumentModel;
  originalSelection: string[];
  targets: WarpTarget[];
  bounds: Bounds;
  sides: EnvelopeSides | null;
  quad: Point[] | null;
  startHistoryIndex: number;
  prepared: boolean;
}

interface EditorSnapshot {
  doc: DocumentModel;
  selection: string[];
  warp: WarpSession | null;
}

interface NodeState {
  objectId: string | null;
  selected: Set<string>;
}

type DragState =
  | { kind: 'pan'; startX: number; startY: number; startTx: number; startTy: number }
  | { kind: 'move'; startPage: Point; originals: Map<string, Matrix>; moved: boolean }
  | {
      kind: 'resize';
      handle: HandleId;
      startPage: Point;
      originals: Map<string, Matrix>;
      bounds: Bounds;
      moved: boolean;
      shift: boolean;
    }
  | {
      kind: 'rotate';
      center: Point;
      startAngle: number;
      originals: Map<string, Matrix>;
      moved: boolean;
      shift: boolean;
    }
  | { kind: 'marquee'; startPage: Point; currentPage: Point; additive: boolean }
  | {
      kind: 'shape';
      tool: 'rect' | 'ellipse' | 'polygon';
      startPage: Point;
      currentPage: Point;
      shift: boolean;
    }
  | {
      kind: 'node-anchor';
      objectId: string;
      keys: string[];
      startPage: Point;
      originalPath: PathData;
      moved: boolean;
    }
  | {
      kind: 'node-handle';
      objectId: string;
      key: string;
      handle: 'in' | 'out';
      originalPath: PathData;
      moved: boolean;
    }
  | {
      kind: 'warp-envelope';
      side: EnvelopeSideName;
      t: number;
      moved: boolean;
    }
  | { kind: 'warp-perspective'; corner: number; moved: boolean };

interface LastTextFont {
  fontFamily: string;
  fontWeight: number;
  fontStyle: 'normal' | 'italic';
  fontSize: number;
  lineHeight: number;
  letterSpacing: number;
  fontId: string | null;
}

interface CanvasTextEdit {
  objectId: string;
  element: HTMLTextAreaElement;
}

const TOOL_META: Record<ToolId, { name: string; hint: string }> = {
  select: {
    name: 'Select',
    hint: 'Drag to move · Ctrl+drag locks an axis · Ctrl+resize centers · Shift toggles · wheel pans · Ctrl+wheel zooms',
  },
  node: {
    name: 'Nodes',
    hint: 'Drag anchors and handles · double-click a segment to add a node · Shift adds nodes',
  },
  pan: { name: 'Pan', hint: 'Drag to pan · wheel pans · Ctrl+wheel zooms' },
  rect: { name: 'Rectangle', hint: 'Drag on the canvas to create a rectangle · Shift constrains to a square' },
  ellipse: { name: 'Ellipse', hint: 'Drag on the canvas to create an ellipse · Shift constrains to a circle' },
  polygon: { name: 'Polygon', hint: 'Drag from the center to a vertex to create a polygon · Shift snaps rotation' },
  text: {
    name: 'Text',
    hint: 'Click on the canvas to place text · type directly on the canvas · double-click text to edit it',
  },
  extrude: {
    name: 'Extrude',
    hint: 'Select exactly two path objects, choose a mode, then press Extrude Between Paths',
  },
  glow: {
    name: 'Radial Glow',
    hint: 'Select two path objects (smaller core, larger outer copy), set alpha, then create the glow',
  },
  envelope: {
    name: 'Envelope',
    hint: 'Drag a side line to curve only that side · Enter applies · Esc cancels · Ctrl+Z undoes',
  },
  perspective: {
    name: 'Perspective',
    hint: 'Drag one of the four corner nodes · Enter applies · Esc cancels · Ctrl+Z undoes',
  },
};

function q<T extends Element>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing required element #${id}`);
  return el as unknown as T;
}

function make<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  return (
    tag === 'input' ||
    tag === 'textarea' ||
    tag === 'select' ||
    tag === 'button' ||
    target.isContentEditable
  );
}

function cloneMatrix(m: Matrix): Matrix {
  return { ...m };
}

function pointKey(sp: number, pt: number): string {
  return `${sp}:${pt}`;
}

function parseNodeKey(key: string): { sp: number; pt: number } | null {
  const [sp, pt] = key.split(':').map(Number);
  if (!Number.isInteger(sp) || !Number.isInteger(pt)) return null;
  return { sp, pt };
}

function iconMarkup(name: string, extraClass = ''): string {
  const cls = `mi mi-${name}${extraClass ? ` ${extraClass}` : ''}`;
  return `<span class="${cls}" aria-hidden="true"></span>`;
}

class TextMakerApp {
  private doc: DocumentModel;
  private selection = new Set<string>();
  private activeTool: ToolId = 'select';
  private view = { tx: 0, ty: 0, zoom: 1 };
  private viewportSize = { w: 1, h: 1 };
  private history: SnapshotHistory<EditorSnapshot>;
  private nodeState: NodeState = { objectId: null, selected: new Set() };
  private warpSession: WarpSession | null = null;
  private drag: DragState | null = null;
  private canvasTextEdit: CanvasTextEdit | null = null;
  private textMetricsContext: CanvasRenderingContext2D | null = null;
  private spaceHeld = false;
  private clipboard: SceneObject[] = [];
  private layerDragObjectId: string | null = null;
  private liveDirty = false;
  private liveLabel = '';
  private polygonSides = 6;
  private extrudeMode: ExtrudeMode = 'curves';
  private glowAlpha = 0.85;
  private pngScale = 1;
  private blurScale = 2;
  private alignRelative: 'selection' | 'page' = 'selection';
  private activePaintTab: 'fill' | 'strokePaint' | 'strokeStyle' = 'fill';
  private activeGradientStop: { fill: 0 | 1; stroke: 0 | 1 } = { fill: 0, stroke: 0 };
  private autoLoadSystemFonts = false;
  private autoFontRetryBound = false;
  private readonly autoFontStorageKey = '3d-text-maker-auto-load-system-fonts';
  private allowLeave = false;
  private fontListHeight = 218;
  private fontListObserver: ResizeObserver | null = null;
  private lastTextFont: LastTextFont = {
    fontFamily: 'sans-serif',
    fontWeight: 700,
    fontStyle: 'normal',
    fontSize: 120,
    lineHeight: 1.15,
    letterSpacing: 0,
    fontId: null,
  };
  private toastTimer: number | undefined;
  private exporting = false;
  private lastClickTime = 0;
  private lastClickX = 0;
  private lastClickY = 0;
  private lastClickTool: ToolId | null = null;
  private pendingDoubleClick: { page: Point; tool: ToolId; clientX: number; clientY: number } | null = null;

  private els: {
    viewport: HTMLDivElement;
    scene: SVGSVGElement;
    overlay: HTMLCanvasElement;
    toolOptions: HTMLDivElement;
    propertiesBody: HTMLDivElement;
    textBody: HTMLDivElement;
    actionsBody: HTMLDivElement;
    alignBody: HTMLDivElement;
    layersBody: HTMLDivElement;
    historyBody: HTMLDivElement;
    toast: HTMLDivElement;
    leaveModal: HTMLDivElement;
    leaveCancelBtn: HTMLButtonElement;
    leaveConfirmBtn: HTMLButtonElement;
    homeLink: HTMLAnchorElement;
    pageWidth: HTMLInputElement;
    pageHeight: HTMLInputElement;
    pngScale: HTMLSelectElement;
    blurScale: HTMLSelectElement;
    undoBtn: HTMLButtonElement;
    redoBtn: HTMLButtonElement;
    exportSvgBtn: HTMLButtonElement;
    exportPngBtn: HTMLButtonElement;
    loadFontsBtn: HTMLButtonElement;
    zoomLabel: HTMLSpanElement;
    statusTool: HTMLSpanElement;
    statusHint: HTMLDivElement;
    cursorCoords: HTMLSpanElement;
    importFileInput: HTMLInputElement;
    fontFileInput: HTMLInputElement;
  };

  constructor() {
    this.els = {
      viewport: q<HTMLDivElement>('viewport'),
      scene: q<SVGSVGElement>('scene'),
      overlay: q<HTMLCanvasElement>('overlay'),
      toolOptions: q<HTMLDivElement>('tool-options'),
      propertiesBody: q<HTMLDivElement>('properties-body'),
      textBody: q<HTMLDivElement>('text-body'),
      actionsBody: q<HTMLDivElement>('actions-body'),
      alignBody: q<HTMLDivElement>('align-body'),
      layersBody: q<HTMLDivElement>('layers-body'),
      historyBody: q<HTMLDivElement>('history-body'),
      toast: q<HTMLDivElement>('toast'),
      leaveModal: q<HTMLDivElement>('leave-modal'),
      leaveCancelBtn: q<HTMLButtonElement>('leave-cancel-btn'),
      leaveConfirmBtn: q<HTMLButtonElement>('leave-confirm-btn'),
      homeLink: q<HTMLAnchorElement>('home-link'),
      pageWidth: q<HTMLInputElement>('page-width'),
      pageHeight: q<HTMLInputElement>('page-height'),
      pngScale: q<HTMLSelectElement>('png-scale'),
      blurScale: q<HTMLSelectElement>('blur-scale'),
      undoBtn: q<HTMLButtonElement>('undo-btn'),
      redoBtn: q<HTMLButtonElement>('redo-btn'),
      exportSvgBtn: q<HTMLButtonElement>('export-svg-btn'),
      exportPngBtn: q<HTMLButtonElement>('export-png-btn'),
      loadFontsBtn: q<HTMLButtonElement>('load-fonts-btn'),
      zoomLabel: q<HTMLSpanElement>('zoom-label'),
      statusTool: q<HTMLSpanElement>('status-tool'),
      statusHint: q<HTMLDivElement>('status-hint'),
      cursorCoords: q<HTMLSpanElement>('cursor-coords'),
      importFileInput: q<HTMLInputElement>('file-input-import'),
      fontFileInput: q<HTMLInputElement>('file-input-font'),
    };
    this.autoLoadSystemFonts = this.readAutoLoadSystemFonts();
    this.doc = createDocument();
    this.history = new SnapshotHistory<EditorSnapshot>(
      this.snapshot(),
      (s) => structuredClone(s),
      100,
      'New Document',
    );
    this.setupEvents();
    this.resizeOverlay();
    this.fitViewToPage();
    this.renderAll();
    this.maybeAutoLoadSystemFonts();
  }

  // ---------------------------------------------------------------------------
  // Snapshot / history / live edit helpers
  // ---------------------------------------------------------------------------

  private hasUnsavedChanges(): boolean {
    if (this.allowLeave) return false;
    return this.liveDirty || this.warpSession !== null || this.history.hasChanges;
  }

  private openLeaveModal(): void {
    this.els.leaveModal.hidden = false;
    this.els.leaveCancelBtn.focus();
  }

  private closeLeaveModal(): void {
    this.els.leaveModal.hidden = true;
  }

  private setSidebarTab(tab: string): void {
    document.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      const active = btn.dataset.tab === tab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    document.querySelectorAll<HTMLElement>('[data-tab-panel]').forEach((panel) => {
      panel.hidden = panel.dataset.tabPanel !== tab;
    });
  }

  private snapshot(): EditorSnapshot {
    return {
      doc: cloneDocument(this.doc),
      selection: Array.from(this.selection),
      warp: this.warpSession ? structuredClone(this.warpSession) : null,
    };
  }

  private checkpoint(label: string): void {
    if (this.liveDirty) {
      this.flushLiveEdit();
    }
    this.history.checkpoint(label, this.snapshot());
    this.updateHistoryUI();
  }

  private markLive(label: string): void {
    this.liveDirty = true;
    this.liveLabel = label;
    this.renderScene();
    this.renderOverlay();
  }

  private flushLiveEdit(): void {
    if (!this.liveDirty) return;
    const label = this.liveLabel || 'Edit';
    this.liveDirty = false;
    this.liveLabel = '';
    this.history.checkpoint(label, this.snapshot());
    this.updateHistoryUI();
  }

  private commitLiveEdit(): void {
    this.flushLiveEdit();
  }

  private restoreSnapshot(state: EditorSnapshot): void {
    this.finishCanvasTextEdit(false);
    this.doc = cloneDocument(state.doc);
    this.ensureActiveLayer();
    this.selection = new Set(state.selection.filter((id) => findObject(this.doc, id)));
    this.nodeState = { objectId: null, selected: new Set() };
    const activeIsWarp = this.activeTool === 'envelope' || this.activeTool === 'perspective';
    if (state.warp && this.warpSession && state.warp.id === this.warpSession.id) {
      this.warpSession = structuredClone(state.warp);
    } else {
      this.warpSession = null;
      if (activeIsWarp) this.activeTool = 'select';
    }
    if (this.activeTool === 'node') {
      const first = this.firstSelectedPath();
      if (first) this.nodeState.objectId = first.id;
    }
    this.ensureSelectionValid();
    this.renderAll();
  }

  private ensureActiveLayer(): void {
    if (!this.doc.layers.some((l) => l.id === this.doc.activeLayerId)) {
      this.doc.activeLayerId = this.doc.layers[0]?.id ?? newId('layer');
    }
  }

  private ensureSelectionValid(): void {
    for (const id of Array.from(this.selection)) {
      const loc = locateObject(this.doc, id);
      if (!loc) {
        this.selection.delete(id);
        continue;
      }
      if (this.nodeState.objectId === id && loc.object.kind !== 'path') {
        this.nodeState = { objectId: null, selected: new Set() };
      }
    }
    if (this.nodeState.objectId && !locateObject(this.doc, this.nodeState.objectId)) {
      this.nodeState = { objectId: null, selected: new Set() };
    }
  }

  private undo(): void {
    if (this.liveDirty) this.flushLiveEdit();
    const entry = this.history.undo();
    if (!entry) return;
    this.restoreSnapshot(entry.state);
    this.updateHistoryUI();
  }

  private redo(): void {
    if (this.liveDirty) this.flushLiveEdit();
    const entry = this.history.redo();
    if (!entry) return;
    this.restoreSnapshot(entry.state);
    this.updateHistoryUI();
  }

  private jumpToHistory(index: number): void {
    if (this.liveDirty) this.flushLiveEdit();
    const entry = this.history.jumpTo(index);
    if (!entry) return;
    this.restoreSnapshot(entry.state);
    this.updateHistoryUI();
  }

  // ---------------------------------------------------------------------------
  // Static events
  // ---------------------------------------------------------------------------

  private setupEvents(): void {
    document.addEventListener('click', (e) => {
      const target = e.target instanceof Element ? e.target.closest('button') : null;
      if (target instanceof HTMLElement) target.blur();
    });
    document.querySelectorAll<HTMLButtonElement>('[data-tool]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tool = btn.dataset.tool as ToolId;
        this.setTool(tool);
      });
    });

    q<HTMLButtonElement>('new-doc-btn').addEventListener('click', () => this.newDocument());
    q<HTMLButtonElement>('import-btn').addEventListener('click', () => this.els.importFileInput.click());
    this.els.importFileInput.addEventListener('change', () => {
      const file = this.els.importFileInput.files?.[0];
      this.els.importFileInput.value = '';
      if (file) void this.importFile(file);
    });
    this.els.fontFileInput.addEventListener('change', () => {
      const file = this.els.fontFileInput.files?.[0];
      this.els.fontFileInput.value = '';
      if (file) void this.uploadFont(file);
    });

    this.els.undoBtn.addEventListener('click', () => this.undo());
    this.els.redoBtn.addEventListener('click', () => this.redo());
    this.els.loadFontsBtn.addEventListener('click', () => void this.loadFonts());
    this.els.exportSvgBtn.addEventListener('click', () => void this.exportSvg());
    this.els.exportPngBtn.addEventListener('click', () => void this.exportPng());

    this.els.pageWidth.addEventListener('change', () => this.onPageSizeChange());
    this.els.pageHeight.addEventListener('change', () => this.onPageSizeChange());
    this.els.pngScale.value = String(this.pngScale);
    this.els.blurScale.value = String(this.blurScale);
    this.els.pngScale.addEventListener('change', () => {
      this.pngScale = Number(this.els.pngScale.value) || 1;
    });
    this.els.blurScale.addEventListener('change', () => {
      this.blurScale = Number(this.els.blurScale.value) || 2;
    });

    q<HTMLButtonElement>('zoom-in-btn').addEventListener('click', () => {
      this.zoomAt(this.viewportSize.w / 2, this.viewportSize.h / 2, 1.2);
    });
    q<HTMLButtonElement>('zoom-out-btn').addEventListener('click', () => {
      this.zoomAt(this.viewportSize.w / 2, this.viewportSize.h / 2, 1 / 1.2);
    });
    q<HTMLButtonElement>('zoom-fit-btn').addEventListener('click', () => this.fitPage());
    q<HTMLButtonElement>('zoom-100-btn').addEventListener('click', () => this.zoomTo100());

    document.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.setSidebarTab(btn.dataset.tab ?? 'design');
      });
    });

    this.els.homeLink.addEventListener('click', (e) => {
      if (!this.hasUnsavedChanges()) return;
      e.preventDefault();
      this.openLeaveModal();
    });
    this.els.leaveCancelBtn.addEventListener('click', () => this.closeLeaveModal());
    this.els.leaveConfirmBtn.addEventListener('click', () => {
      this.allowLeave = true;
      this.closeLeaveModal();
      window.location.href = this.els.homeLink.href;
    });
    this.els.leaveModal.addEventListener('click', (e) => {
      if (e.target === this.els.leaveModal) this.closeLeaveModal();
    });
    window.addEventListener('beforeunload', (e) => {
      if (this.hasUnsavedChanges()) {
        e.preventDefault();
        e.returnValue = '';
      }
    });

    const viewport = this.els.viewport;
    viewport.addEventListener('pointerdown', (e) => {
      if (
        e.target instanceof Element &&
        e.target.closest('.canvas-text-editor')
      ) {
        return;
      }
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      this.onPointerDown(e);
    });
    window.addEventListener('pointermove', (e) => this.onPointerMove(e));
    window.addEventListener('pointerup', (e) => this.onPointerUp(e));
    window.addEventListener('pointercancel', () => {
      this.drag = null;
      this.renderCanvasOnly();
    });
    viewport.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const rect = viewport.getBoundingClientRect();
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        if (e.ctrlKey || e.metaKey) {
          const factor = Math.exp(-e.deltaY * 0.0013);
          this.zoomAt(sx, sy, clamp(factor, 0.5, 2));
          return;
        }
        if (e.shiftKey) {
          const horizontal = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
          this.view.tx -= horizontal;
        } else {
          this.view.tx -= e.deltaX;
          this.view.ty -= e.deltaY;
        }
        this.renderScene();
        this.renderOverlay();
      },
      { passive: false },
    );
    viewport.addEventListener('dragover', (e) => {
      e.preventDefault();
    });
    viewport.addEventListener('drop', (e) => {
      e.preventDefault();
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length > 0) void this.handleImportFiles(files);
    });

    window.addEventListener('keydown', (e) => this.onKeyDown(e));
    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space') {
        this.spaceHeld = false;
        this.updateCursor();
      }
    });
    window.addEventListener('blur', () => {
      this.spaceHeld = false;
      this.updateCursor();
    });

    const resizeObserver = new ResizeObserver(() => {
      this.resizeOverlay();
      this.renderScene();
      this.renderOverlay();
    });
    resizeObserver.observe(viewport);
  }

  // ---------------------------------------------------------------------------
  // View / coordinates
  // ---------------------------------------------------------------------------

  private resizeOverlay(): void {
    const rect = this.els.viewport.getBoundingClientRect();
    const w = Math.max(1, rect.width);
    const h = Math.max(1, rect.height);
    this.viewportSize = { w, h };
    const dpr = window.devicePixelRatio || 1;
    this.els.overlay.width = Math.max(1, Math.round(w * dpr));
    this.els.overlay.height = Math.max(1, Math.round(h * dpr));
  }

  private pageToScreen(p: Point): Point {
    return {
      x: p.x * this.view.zoom + this.view.tx,
      y: p.y * this.view.zoom + this.view.ty,
    };
  }

  private screenToPage(clientX: number, clientY: number): Point {
    const rect = this.els.viewport.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    return {
      x: (sx - this.view.tx) / this.view.zoom,
      y: (sy - this.view.ty) / this.view.zoom,
    };
  }

  private fitViewToPage(): void {
    const { w, h } = this.viewportSize;
    const margin = 44;
    const zoom = clamp(
      Math.min((w - margin * 2) / this.doc.width, (h - margin * 2) / this.doc.height),
      0.02,
      8,
    );
    this.view.zoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
    this.view.tx = (w - this.doc.width * this.view.zoom) / 2;
    this.view.ty = (h - this.doc.height * this.view.zoom) / 2;
  }

  private fitPage(): void {
    this.resizeOverlay();
    this.fitViewToPage();
    this.renderScene();
    this.renderOverlay();
    this.updateZoomUI();
  }

  private zoomTo100(): void {
    this.view.zoom = 1;
    this.view.tx = (this.viewportSize.w - this.doc.width) / 2;
    this.view.ty = (this.viewportSize.h - this.doc.height) / 2;
    this.renderScene();
    this.renderOverlay();
    this.updateZoomUI();
  }

  private zoomAt(screenX: number, screenY: number, factor: number): void {
    const newZoom = clamp(this.view.zoom * factor, 0.02, 64);
    if (newZoom === this.view.zoom) return;
    const pageX = (screenX - this.view.tx) / this.view.zoom;
    const pageY = (screenY - this.view.ty) / this.view.zoom;
    this.view.zoom = newZoom;
    this.view.tx = screenX - pageX * newZoom;
    this.view.ty = screenY - pageY * newZoom;
    this.renderScene();
    this.renderOverlay();
    this.updateZoomUI();
  }

  private updateZoomUI(): void {
    this.els.zoomLabel.textContent = `${Math.round(this.view.zoom * 100)}%`;
  }

  private renderHistory(): void {
    this.updateHistoryUI();
  }

  private updateCursor(): void {
    const viewport = this.els.viewport;
    if (this.spaceHeld || this.activeTool === 'pan') {
      viewport.style.cursor = 'grab';
    } else if (this.activeTool === 'text') {
      viewport.style.cursor = 'text';
    } else if (
      this.activeTool === 'rect' ||
      this.activeTool === 'ellipse' ||
      this.activeTool === 'polygon'
    ) {
      viewport.style.cursor = 'crosshair';
    } else {
      viewport.style.cursor = 'default';
    }
  }

  // ---------------------------------------------------------------------------
  // Rendering
  // ---------------------------------------------------------------------------

  private renderAll(): void {
    this.resizeOverlay();
    this.ensureActiveLayer();
    this.ensureSelectionValid();
    this.renderScene();
    this.renderOverlay();
    this.renderProperties();
    this.renderTextPanel();
    this.renderActions();
    this.renderAlign();
    this.renderLayers();
    this.renderHistory();
    this.renderToolOptions();
    this.syncPageInputs();
    this.updateToolbarState();
    this.updateStatus();
    this.updateZoomUI();
    this.updateCursor();
  }

  private renderCanvasOnly(): void {
    this.renderScene();
    this.renderOverlay();
  }

  private renderScene(): void {
    const { w, h } = this.viewportSize;
    const minX = -this.view.tx / this.view.zoom;
    const minY = -this.view.ty / this.view.zoom;
    const width = w / this.view.zoom;
    const height = h / this.view.zoom;
    this.els.scene.setAttribute(
      'viewBox',
      `${minX} ${minY} ${Math.max(1e-6, width)} ${Math.max(1e-6, height)}`,
    );
    const hiddenObjectIds = this.canvasTextEdit
      ? new Set([this.canvasTextEdit.objectId])
      : undefined;
    this.els.scene.innerHTML = buildSceneMarkup(this.doc, {
      includePageChrome: true,
      blurMode: 'filter',
      hiddenObjectIds,
    });
  }

  private renderOverlay(): void {
    const canvas = this.els.overlay;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const dpr = window.devicePixelRatio || 1;
    const w = this.viewportSize.w;
    const h = this.viewportSize.h;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // Page outline
    const pageTL = this.pageToScreen({ x: 0, y: 0 });
    const pageBR = this.pageToScreen({ x: this.doc.width, y: this.doc.height });
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.24)';
    ctx.lineWidth = 1;
    ctx.strokeRect(pageTL.x, pageTL.y, pageBR.x - pageTL.x, pageBR.y - pageTL.y);
    ctx.restore();

    const drag = this.drag;
    const showSelection =
      this.activeTool === 'select' ||
      this.activeTool === 'extrude' ||
      this.activeTool === 'glow' ||
      this.activeTool === 'envelope' ||
      this.activeTool === 'perspective';
    const hideSelectDrag =
      this.activeTool === 'select' && (drag?.kind === 'shape' || drag?.kind === 'marquee');
    if (showSelection && !hideSelectDrag && this.selection.size > 0 && !this.canvasTextEdit) {
      this.drawSelectionOutlines(ctx);
      if (this.activeTool === 'select' && !this.warpSession) {
        const bounds = getSelectionWorldBounds(this.doc, this.selection);
        if (bounds) this.drawSelectionHandles(ctx, bounds);
      }
    }

    if (!this.warpSession && this.activeTool === 'node') {
      this.drawNodeOverlay(ctx);
    }

    if (this.warpSession) {
      this.drawWarpOverlay(ctx, this.warpSession);
    }

    if (drag?.kind === 'shape') {
      const path = this.shapePathFromDrag(drag);
      if (path) {
        ctx.save();
        ctx.translate(this.view.tx, this.view.ty);
        ctx.scale(this.view.zoom, this.view.zoom);
        const path2d = new Path2D(pathToD(path));
        ctx.fillStyle = 'rgba(75, 188, 81, 0.16)';
        ctx.strokeStyle = '#4bbc51';
        ctx.lineWidth = 1.2 / this.view.zoom;
        ctx.setLineDash([5 / this.view.zoom, 4 / this.view.zoom]);
        ctx.fill(path2d);
        ctx.stroke(path2d);
        ctx.restore();
      }
    }

    if (drag?.kind === 'marquee') {
      const a = this.pageToScreen(drag.startPage);
      const b = this.pageToScreen(drag.currentPage);
      const x = Math.min(a.x, b.x);
      const y = Math.min(a.y, b.y);
      const rw = Math.abs(b.x - a.x);
      const rh = Math.abs(b.y - a.y);
      ctx.save();
      ctx.fillStyle = 'rgba(75, 188, 81, 0.08)';
      ctx.strokeStyle = 'rgba(75, 188, 81, 0.85)';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      ctx.fillRect(x, y, rw, rh);
      ctx.strokeRect(x, y, rw, rh);
      ctx.restore();
    }

    this.syncCanvasTextEditorGeometry();
  }

  private getSelectionHandles(bounds: Bounds): Array<{ id: HandleId; x: number; y: number }> {
    const tl = this.pageToScreen({ x: bounds.minX, y: bounds.minY });
    const br = this.pageToScreen({ x: bounds.maxX, y: bounds.maxY });
    const mx = (tl.x + br.x) / 2;
    const my = (tl.y + br.y) / 2;
    return [
      { id: 'nw', x: tl.x, y: tl.y },
      { id: 'n', x: mx, y: tl.y },
      { id: 'ne', x: br.x, y: tl.y },
      { id: 'e', x: br.x, y: my },
      { id: 'se', x: br.x, y: br.y },
      { id: 's', x: mx, y: br.y },
      { id: 'sw', x: tl.x, y: br.y },
      { id: 'w', x: tl.x, y: my },
      { id: 'rotate', x: mx, y: tl.y - 26 },
    ];
  }

  private drawMarchingAntsRect(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    width: number,
    height: number,
  ): void {
    ctx.save();
    ctx.lineWidth = 1.25;
    ctx.setLineDash([5, 5]);
    ctx.strokeStyle = '#ffffff';
    ctx.lineDashOffset = 0;
    ctx.strokeRect(x, y, width, height);
    ctx.strokeStyle = '#000000';
    ctx.lineDashOffset = 5;
    ctx.strokeRect(x, y, width, height);
    ctx.restore();
  }

  private drawSelectionOutlines(ctx: CanvasRenderingContext2D): void {
    for (const id of this.selection) {
      const loc = locateObject(this.doc, id);
      if (!loc || !loc.layer.visible) continue;
      const bounds = getObjectWorldBounds(loc.object, true);
      const tl = this.pageToScreen({ x: bounds.minX, y: bounds.minY });
      const br = this.pageToScreen({ x: bounds.maxX, y: bounds.maxY });
      const x = Math.min(tl.x, br.x);
      const y = Math.min(tl.y, br.y);
      this.drawMarchingAntsRect(ctx, x, y, Math.abs(br.x - tl.x), Math.abs(br.y - tl.y));
    }
  }

  private drawSelectionHandles(ctx: CanvasRenderingContext2D, bounds: Bounds): void {
    const handles = this.getSelectionHandles(bounds);
    const rotate = handles[handles.length - 1];
    const topCenter = handles[1];
    ctx.save();
    ctx.lineWidth = 1;
    ctx.setLineDash([5, 5]);
    ctx.strokeStyle = '#ffffff';
    ctx.lineDashOffset = 0;
    ctx.beginPath();
    ctx.moveTo(topCenter.x, topCenter.y);
    ctx.lineTo(rotate.x, rotate.y);
    ctx.stroke();
    ctx.strokeStyle = '#000000';
    ctx.lineDashOffset = 5;
    ctx.beginPath();
    ctx.moveTo(topCenter.x, topCenter.y);
    ctx.lineTo(rotate.x, rotate.y);
    ctx.stroke();
    ctx.setLineDash([]);
    for (const handle of handles) {
      if (handle.id === 'rotate') {
        ctx.beginPath();
        ctx.arc(handle.x, handle.y, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = '#e6efe8';
        ctx.fill();
        ctx.strokeStyle = '#0e1410';
        ctx.stroke();
      } else {
        ctx.fillStyle = '#e6efe8';
        ctx.strokeStyle = '#0e1410';
        ctx.fillRect(handle.x - 3.5, handle.y - 3.5, 7, 7);
        ctx.strokeRect(handle.x - 3.5, handle.y - 3.5, 7, 7);
      }
    }
    ctx.restore();
  }

  private getNodeScreenGeometry(obj: PathObject): {
    anchors: Array<{ key: string; sp: number; pt: number; x: number; y: number }>;
    handles: Array<{
      key: string;
      sp: number;
      pt: number;
      which: 'in' | 'out';
      x: number;
      y: number;
      anchorX: number;
      anchorY: number;
    }>;
  } {
    const anchors: Array<{ key: string; sp: number; pt: number; x: number; y: number }> = [];
    const handles: Array<{
      key: string;
      sp: number;
      pt: number;
      which: 'in' | 'out';
      x: number;
      y: number;
      anchorX: number;
      anchorY: number;
    }> = [];
    const m = obj.transform;
    for (let spIndex = 0; spIndex < obj.path.length; spIndex += 1) {
      const sp = obj.path[spIndex];
      for (let ptIndex = 0; ptIndex < sp.points.length; ptIndex += 1) {
        const p = sp.points[ptIndex];
        const key = pointKey(spIndex, ptIndex);
        const screen = this.pageToScreen(applyMatrix(m, { x: p.x, y: p.y }));
        anchors.push({ key, sp: spIndex, pt: ptIndex, x: screen.x, y: screen.y });
        if (this.nodeState.selected.has(key)) {
          if (p.inX !== null && p.inY !== null) {
            const hs = this.pageToScreen(applyMatrix(m, { x: p.inX, y: p.inY }));
            handles.push({
              key,
              sp: spIndex,
              pt: ptIndex,
              which: 'in',
              x: hs.x,
              y: hs.y,
              anchorX: screen.x,
              anchorY: screen.y,
            });
          }
          if (p.outX !== null && p.outY !== null) {
            const hs = this.pageToScreen(applyMatrix(m, { x: p.outX, y: p.outY }));
            handles.push({
              key,
              sp: spIndex,
              pt: ptIndex,
              which: 'out',
              x: hs.x,
              y: hs.y,
              anchorX: screen.x,
              anchorY: screen.y,
            });
          }
        }
      }
    }
    return { anchors, handles };
  }

  private drawNodeOverlay(ctx: CanvasRenderingContext2D): void {
    if (!this.nodeState.objectId) return;
    const loc = locateObject(this.doc, this.nodeState.objectId);
    if (!loc || loc.object.kind !== 'path') return;
    const obj = loc.object;
    const geom = this.getNodeScreenGeometry(obj);
    ctx.save();
    for (const h of geom.handles) {
      ctx.strokeStyle = 'rgba(75, 188, 81, 0.6)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(h.anchorX, h.anchorY);
      ctx.lineTo(h.x, h.y);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(h.x, h.y, 4, 0, Math.PI * 2);
      ctx.fillStyle = '#141c16';
      ctx.fill();
      ctx.strokeStyle = '#4bbc51';
      ctx.stroke();
    }
    for (const a of geom.anchors) {
      const selected = this.nodeState.selected.has(a.key);
      ctx.fillStyle = selected ? '#4bbc51' : '#e6efe8';
      ctx.strokeStyle = selected ? '#0e1410' : '#0e1410';
      ctx.fillRect(a.x - 3.5, a.y - 3.5, 7, 7);
      ctx.strokeRect(a.x - 3.5, a.y - 3.5, 7, 7);
    }
    ctx.restore();
  }

  private drawWarpOverlay(ctx: CanvasRenderingContext2D, session: WarpSession): void {
    ctx.save();
    ctx.strokeStyle = 'rgba(75, 188, 81, 0.72)';
    ctx.lineWidth = 1;
    ctx.fillStyle = '#141c16';
    if (session.kind === 'envelope' && session.sides) {
      const sides = session.sides;
      const names: EnvelopeSideName[] = ['top', 'right', 'bottom', 'left'];
      const activeSide = this.drag?.kind === 'warp-envelope' ? this.drag.side : null;
      for (const side of names) {
        ctx.beginPath();
        for (let i = 0; i <= 32; i += 1) {
          const p = this.pageToScreen(evaluateEnvelopeSide(sides, side, i / 32));
          if (i === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        }
        ctx.strokeStyle =
          activeSide === side ? 'rgba(75, 188, 81, 1)' : 'rgba(75, 188, 81, 0.68)';
        ctx.lineWidth = activeSide === side ? 2 : 1;
        ctx.stroke();
        const handle = this.pageToScreen(evaluateEnvelopeSide(sides, side, 0.5));
        ctx.beginPath();
        ctx.arc(handle.x, handle.y, activeSide === side ? 7 : 5.5, 0, Math.PI * 2);
        ctx.fillStyle = activeSide === side ? '#4bbc51' : '#e6efe8';
        ctx.fill();
        ctx.strokeStyle = '#0e1410';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      const corners = [sides.tl, sides.tr, sides.br, sides.bl];
      for (const corner of corners) {
        const p = this.pageToScreen(corner);
        ctx.fillStyle = '#e6efe8';
        ctx.strokeStyle = '#0e1410';
        ctx.fillRect(p.x - 3.5, p.y - 3.5, 7, 7);
        ctx.strokeRect(p.x - 3.5, p.y - 3.5, 7, 7);
      }
    } else if (session.kind === 'perspective' && session.quad) {
      const mapper = createQuadMapper(session.quad);
      const steps = 20;
      for (let i = 0; i <= 3; i += 1) {
        const t = i / 3;
        ctx.beginPath();
        for (let j = 0; j <= steps; j += 1) {
          const p = this.pageToScreen(mapper(j / steps, t));
          if (j === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        }
        ctx.stroke();
        ctx.beginPath();
        for (let j = 0; j <= steps; j += 1) {
          const p = this.pageToScreen(mapper(t, j / steps));
          if (j === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        }
        ctx.stroke();
      }
      for (let i = 0; i < 4; i += 1) {
        const p = this.pageToScreen(session.quad[i]);
        const active = this.drag?.kind === 'warp-perspective' && this.drag.corner === i;
        ctx.beginPath();
        ctx.arc(p.x, p.y, active ? 7 : 5.5, 0, Math.PI * 2);
        ctx.fillStyle = active ? '#4bbc51' : '#e6efe8';
        ctx.fill();
        ctx.strokeStyle = '#0e1410';
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  private updateStatus(): void {
    const meta = TOOL_META[this.activeTool];
    this.els.statusTool.textContent = meta.name;
    this.els.statusHint.textContent = meta.hint;
  }

  private updateToolbarState(): void {
    document.querySelectorAll<HTMLButtonElement>('[data-tool]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tool === this.activeTool);
    });
    this.els.statusTool.textContent = TOOL_META[this.activeTool].name;
    this.els.statusHint.textContent = TOOL_META[this.activeTool].hint;
  }

  private syncPageInputs(): void {
    if (document.activeElement !== this.els.pageWidth) {
      this.els.pageWidth.value = String(Math.round(this.doc.width));
    }
    if (document.activeElement !== this.els.pageHeight) {
      this.els.pageHeight.value = String(Math.round(this.doc.height));
    }
  }

  private updateHistoryUI(): void {
    this.els.undoBtn.disabled = !this.history.canUndo && !this.liveDirty;
    this.els.redoBtn.disabled = !this.history.canRedo;
    const list = make('div', 'history-list');
    for (const item of this.history.list()) {
      const btn = make('button', `history-item${item.current ? ' current' : ''}`);
      const idx = make('span', 'history-index', String(item.index + 1));
      const label = make('span', '', item.label);
      btn.append(idx, label);
      btn.title = `Jump to: ${item.label}`;
      btn.addEventListener('click', () => this.jumpToHistory(item.index));
      list.append(btn);
    }
    this.els.historyBody.replaceChildren(list);
  }

  // ---------------------------------------------------------------------------
  // Tool options
  // ---------------------------------------------------------------------------

  private renderToolOptions(): void {
    const bar = this.els.toolOptions;
    bar.textContent = '';

    if (this.warpSession) {
      const pill = make('div', 'option-pill');
      const strong = make('strong', '', this.warpSession.label);
      const hint = make(
        'span',
        '',
        this.warpSession.kind === 'envelope'
          ? 'Drag any point on a side line to curve that side only. Ctrl+Z undoes each change.'
          : 'Drag one of the four corner nodes. Ctrl+Z undoes each change.',
      );
      const applyBtn = make('button', 'btn btn-small btn-primary');
      applyBtn.innerHTML = `${iconMarkup('check')}<span>Apply</span>`;
      const cancelBtn = make('button', 'btn btn-small');
      cancelBtn.innerHTML = `${iconMarkup('close')}<span>Cancel</span>`;
      applyBtn.addEventListener('click', () => this.applyWarpFromUI());
      cancelBtn.addEventListener('click', () => this.cancelWarpFromUI());
      pill.append(strong, hint, applyBtn, cancelBtn);
      bar.append(pill);
      return;
    }

    const pill = make('div', 'option-pill');
    const strong = make('strong', '', TOOL_META[this.activeTool].name);
    pill.append(strong);
    if (this.activeTool === 'polygon') {
      const label = make('label');
      label.append('Sides');
      const input = make('input');
      input.type = 'number';
      input.min = '3';
      input.max = '64';
      input.step = '1';
      input.value = String(this.polygonSides);
      input.addEventListener('input', () => {
        const val = Math.round(Number(input.value));
        if (Number.isFinite(val)) this.polygonSides = clamp(val, 3, 64);
      });
      label.append(input);
      pill.append(label);
    } else if (this.activeTool === 'node') {
      const splitBtn = make('button', 'btn btn-small');
      splitBtn.innerHTML = `${iconMarkup('call_split')}<span>Split at Nodes</span>`;
      splitBtn.disabled = this.nodeState.selected.size === 0;
      splitBtn.title = 'Split the path at the selected anchor nodes';
      splitBtn.addEventListener('click', () => this.splitAtSelectedNodes());
      pill.append(splitBtn);
      const hint = make(
        'span',
        '',
        this.nodeState.objectId
          ? `${this.nodeState.selected.size} node(s) selected`
          : 'Click a path to edit its nodes',
      );
      pill.append(hint);
    } else if (this.activeTool === 'extrude') {
      const selected = this.selectedObjectsAll();
      const canApply = selected.length === 2 && selected.every((o) => o.kind === 'path');
      const label = make('label');
      label.append('Mode');
      const select = make('select');
      for (const [value, text] of [
        ['lines', 'Lines'],
        ['polygons', 'Polygons'],
        ['curves', 'Follow curves (1 path)'],
      ] as Array<[ExtrudeMode, string]>) {
        const option = make('option');
        option.value = value;
        option.textContent = text;
        select.append(option);
      }
      select.value = this.extrudeMode;
      select.addEventListener('change', () => {
        this.extrudeMode = select.value as ExtrudeMode;
      });
      label.append(select);
      const applyBtn = make('button', 'btn btn-small btn-primary');
      applyBtn.innerHTML = `${iconMarkup('view_in_ar')}<span>Extrude Between Paths</span>`;
      applyBtn.disabled = !canApply;
      applyBtn.addEventListener('click', () => this.extrudeSelected());
      pill.append(label, applyBtn);
      pill.append(
        make(
          'span',
          '',
          canApply
            ? 'Bottom path is start, top path is end.'
            : 'Select exactly two path objects with the Select tool.',
        ),
      );
    } else if (this.activeTool === 'glow') {
      const selected = this.selectedObjectsAll();
      const canApply = selected.length === 2 && selected.every((o) => o.kind === 'path');
      const label = make('label');
      label.append('Alpha');
      const input = make('input');
      input.type = 'number';
      input.min = '0';
      input.max = '1';
      input.step = '0.05';
      input.value = String(this.glowAlpha);
      input.addEventListener('input', () => {
        const v = Number(input.value);
        if (Number.isFinite(v)) this.glowAlpha = clamp(v, 0, 1);
      });
      label.append(input);
      const applyBtn = make('button', 'btn btn-small btn-primary');
      applyBtn.innerHTML = `${iconMarkup('blur_on')}<span>Create Radial Glow</span>`;
      applyBtn.disabled = !canApply;
      applyBtn.addEventListener('click', () => this.createRadialGlow());
      pill.append(label, applyBtn);
      pill.append(
        make(
          'span',
          '',
          canApply
            ? 'Smaller path is the glow core; larger path is its outer boundary copy.'
            : 'Select exactly two path objects with the Select tool.',
        ),
      );
    } else {
      const hint = make('span', '', TOOL_META[this.activeTool].hint);
      pill.append(hint);
    }
    bar.append(pill);
  }

  // ---------------------------------------------------------------------------
  // Tools and pointer interactions
  // ---------------------------------------------------------------------------

  private setTool(tool: ToolId): void {
    this.finishCanvasTextEdit();
    if (this.warpSession && tool === this.activeTool) return;
    if (this.warpSession && tool !== this.activeTool) {
      this.finishWarpSession(true);
    }
    if (tool === 'envelope' || tool === 'perspective') {
      const selected = this.selectedObjectsAll();
      if (selected.length === 0) {
        this.toast('Select a path object first.', 'error');
        return;
      }
      if (selected.some((o) => o.kind !== 'path')) {
        this.toast('Warp tools need path objects. Convert text to path first.', 'error');
        return;
      }
      this.activeTool = tool;
      this.beginWarpSession(tool);
      this.renderAll();
      return;
    }
    this.activeTool = tool;
    this.drag = null;
    this.pendingDoubleClick = null;
    this.lastClickTool = null;
    if (tool === 'node') {
      const first = this.firstSelectedPath();
      this.nodeState = { objectId: first ? first.id : null, selected: new Set() };
    } else {
      this.nodeState = { objectId: null, selected: new Set() };
    }
    this.renderAll();
  }

  private onPointerDown(e: PointerEvent): void {
    if (e.button === 1 || (this.spaceHeld && e.button === 0) || this.activeTool === 'pan') {
      e.preventDefault();
      this.drag = {
        kind: 'pan',
        startX: e.clientX,
        startY: e.clientY,
        startTx: this.view.tx,
        startTy: this.view.ty,
      };
      this.els.viewport.style.cursor = 'grabbing';
      return;
    }
    if (e.button !== 0) return;
    e.preventDefault();
    const page = this.screenToPage(e.clientX, e.clientY);
    const now = performance.now();
    const isSecondClick =
      !this.warpSession &&
      this.lastClickTool === this.activeTool &&
      now - this.lastClickTime < 350 &&
      Math.hypot(e.clientX - this.lastClickX, e.clientY - this.lastClickY) < 7;
    if (isSecondClick) {
      this.pendingDoubleClick = {
        page: { ...page },
        tool: this.activeTool,
        clientX: e.clientX,
        clientY: e.clientY,
      };
      this.lastClickTool = null;
      this.lastClickTime = 0;
    } else {
      this.pendingDoubleClick = null;
      this.lastClickTool = this.activeTool;
      this.lastClickTime = now;
      this.lastClickX = e.clientX;
      this.lastClickY = e.clientY;
    }
    if (this.warpSession) {
      this.handleWarpPointerDown(page);
      return;
    }
    switch (this.activeTool) {
      case 'select':
        this.handleSelectPointerDown(e, page);
        break;
      case 'node':
        this.handleNodePointerDown(e, page);
        break;
      case 'rect':
      case 'ellipse':
      case 'polygon':
        this.drag = {
          kind: 'shape',
          tool: this.activeTool,
          startPage: page,
          currentPage: page,
          shift: e.shiftKey,
        };
        this.renderOverlay();
        break;
      case 'text':
        this.createTextAt(page);
        break;
      default:
        break;
    }
  }

  private onPointerMove(e: PointerEvent): void {
    if (
      this.pendingDoubleClick &&
      Math.hypot(
        e.clientX - this.pendingDoubleClick.clientX,
        e.clientY - this.pendingDoubleClick.clientY,
      ) > 5
    ) {
      this.pendingDoubleClick = null;
    }
    const viewportRect = this.els.viewport.getBoundingClientRect();
    const inside =
      e.clientX >= viewportRect.left &&
      e.clientX <= viewportRect.right &&
      e.clientY >= viewportRect.top &&
      e.clientY <= viewportRect.bottom;
    if (inside) {
      const page = this.screenToPage(e.clientX, e.clientY);
      this.els.cursorCoords.textContent = `${Math.round(page.x)}, ${Math.round(page.y)}`;
    }
    const drag = this.drag;
    if (!drag) return;
    const page = this.screenToPage(e.clientX, e.clientY);

    switch (drag.kind) {
      case 'pan': {
        this.view.tx = drag.startTx + (e.clientX - drag.startX);
        this.view.ty = drag.startTy + (e.clientY - drag.startY);
        this.renderScene();
        this.renderOverlay();
        break;
      }
      case 'move': {
        let dx = page.x - drag.startPage.x;
        let dy = page.y - drag.startPage.y;
        if (e.ctrlKey || e.metaKey) {
          if (Math.abs(dx) >= Math.abs(dy)) dy = 0;
          else dx = 0;
        }
        if (Math.abs(dx) > 1e-9 || Math.abs(dy) > 1e-9) drag.moved = true;
        const t = translate(dx, dy);
        for (const [id, original] of drag.originals) {
          const obj = findObject(this.doc, id);
          if (obj) obj.transform = multiply(t, original);
        }
        this.renderCanvasOnly();
        break;
      }
      case 'resize': {
        drag.shift = e.shiftKey;
        const centered = e.ctrlKey || e.metaKey;
        const b = drag.bounds;
        const h = drag.handle;
        const activeX = h.includes('e') || h.includes('w');
        const activeY = h.includes('n') || h.includes('s');
        const centerX = (b.minX + b.maxX) / 2;
        const centerY = (b.minY + b.maxY) / 2;
        const anchorX = centered
          ? centerX
          : h.includes('w')
            ? b.maxX
            : h.includes('e')
              ? b.minX
              : centerX;
        const anchorY = centered
          ? centerY
          : h.includes('n')
            ? b.maxY
            : h.includes('s')
              ? b.minY
              : centerY;
        let sx = 1;
        let sy = 1;
        if (activeX) {
          const startEdge = h.includes('w') ? b.minX : b.maxX;
          const denom = startEdge - anchorX;
          const raw = Math.abs(denom) > 1e-9 ? (page.x - anchorX) / denom : 1;
          sx = Math.max(0.01, raw);
        }
        if (activeY) {
          const startEdge = h.includes('n') ? b.minY : b.maxY;
          const denom = startEdge - anchorY;
          const raw = Math.abs(denom) > 1e-9 ? (page.y - anchorY) / denom : 1;
          sy = Math.max(0.01, raw);
        }
        if (drag.shift && activeX && activeY) {
          const uniform = Math.max(sx, sy);
          sx = uniform;
          sy = uniform;
        }
        if (sx !== 1 || sy !== 1) drag.moved = true;
        const m = scaleAround(sx, sy, anchorX, anchorY);
        for (const [id, original] of drag.originals) {
          const obj = findObject(this.doc, id);
          if (obj) obj.transform = multiply(m, original);
        }
        this.renderCanvasOnly();
        break;
      }
      case 'rotate': {
        drag.shift = e.shiftKey;
        const angle = Math.atan2(page.y - drag.center.y, page.x - drag.center.x);
        let delta = angle - drag.startAngle;
        if (drag.shift) {
          const step = Math.PI / 12;
          delta = Math.round(delta / step) * step;
        }
        if (Math.abs(delta) > 1e-9) drag.moved = true;
        const m = rotateAround(delta, drag.center.x, drag.center.y);
        for (const [id, original] of drag.originals) {
          const obj = findObject(this.doc, id);
          if (obj) obj.transform = multiply(m, original);
        }
        this.renderCanvasOnly();
        break;
      }
      case 'marquee': {
        drag.currentPage = page;
        this.renderOverlay();
        break;
      }
      case 'shape': {
        drag.currentPage = page;
        drag.shift = e.shiftKey;
        this.renderOverlay();
        break;
      }
      case 'node-anchor': {
        const loc = locateObject(this.doc, drag.objectId);
        if (!loc || loc.object.kind !== 'path') break;
        const obj = loc.object;
        const inv = invert(obj.transform);
        const startLocal = applyMatrix(inv, drag.startPage);
        const curLocal = applyMatrix(inv, page);
        const dx = curLocal.x - startLocal.x;
        const dy = curLocal.y - startLocal.y;
        if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) break;
        drag.moved = true;
        const newPath = clonePathData(drag.originalPath);
        for (const key of drag.keys) {
          const parsed = parseNodeKey(key);
          if (!parsed) continue;
          const sp = newPath[parsed.sp];
          if (!sp) continue;
          const p = sp.points[parsed.pt];
          if (!p) continue;
          p.x += dx;
          p.y += dy;
          if (p.inX !== null) p.inX += dx;
          if (p.inY !== null) p.inY += dy;
          if (p.outX !== null) p.outX += dx;
          if (p.outY !== null) p.outY += dy;
        }
        obj.path = newPath;
        this.renderCanvasOnly();
        break;
      }
      case 'node-handle': {
        const loc = locateObject(this.doc, drag.objectId);
        if (!loc || loc.object.kind !== 'path') break;
        const obj = loc.object;
        const inv = invert(obj.transform);
        const local = applyMatrix(inv, page);
        const parsed = parseNodeKey(drag.key);
        if (!parsed) break;
        const newPath = clonePathData(drag.originalPath);
        const sp = newPath[parsed.sp];
        const p = sp?.points[parsed.pt];
        if (!p) break;
        if (drag.handle === 'in') {
          if (p.inX === null || p.inY === null) break;
          p.inX = local.x;
          p.inY = local.y;
        } else {
          if (p.outX === null || p.outY === null) break;
          p.outX = local.x;
          p.outY = local.y;
        }
        drag.moved = true;
        obj.path = newPath;
        this.renderCanvasOnly();
        break;
      }
      case 'warp-envelope': {
        if (!this.warpSession?.sides) break;
        setEnvelopeSideThroughPoint(this.warpSession.sides, drag.side, drag.t, page);
        drag.moved = true;
        this.updateWarpPaths();
        this.renderCanvasOnly();
        break;
      }
      case 'warp-perspective': {
        if (!this.warpSession?.quad) break;
        this.warpSession.quad[drag.corner] = { x: page.x, y: page.y };
        drag.moved = true;
        this.updateWarpPaths();
        this.renderCanvasOnly();
        break;
      }
      default:
        break;
    }
  }

  private onPointerUp(_e: PointerEvent): void {
    const pendingDouble = this.pendingDoubleClick;
    this.pendingDoubleClick = null;
    const drag = this.drag;
    if (!drag) {
      if (pendingDouble && (pendingDouble.tool === 'select' || pendingDouble.tool === 'node')) {
        this.handleDoubleClickAt(pendingDouble.page);
      }
      return;
    }
    this.drag = null;
    const panWas = drag.kind === 'pan';
    if (panWas) {
      this.updateCursor();
      this.renderScene();
      this.renderOverlay();
      return;
    }
    let moved = false;
    switch (drag.kind) {
      case 'move':
        moved = drag.moved;
        if (drag.moved) this.checkpoint('Move');
        this.renderAll();
        break;
      case 'resize':
        moved = drag.moved;
        if (drag.moved) this.checkpoint('Resize');
        this.renderAll();
        break;
      case 'rotate':
        moved = drag.moved;
        if (drag.moved) this.checkpoint('Rotate');
        this.renderAll();
        break;
      case 'marquee':
        this.finishMarquee(drag);
        return;
      case 'shape':
        this.finishShape(drag);
        return;
      case 'node-anchor':
        moved = drag.moved;
        if (drag.moved) this.checkpoint('Edit Node');
        this.renderAll();
        break;
      case 'node-handle':
        moved = drag.moved;
        if (drag.moved) this.checkpoint('Edit Curve');
        this.renderAll();
        break;
      case 'warp-envelope':
      case 'warp-perspective':
        if (drag.moved) {
          this.checkpoint(this.warpSession?.label ?? 'Warp');
          this.renderAll();
        } else {
          this.renderCanvasOnly();
        }
        return;
    }
    if (pendingDouble && !moved && (pendingDouble.tool === 'select' || pendingDouble.tool === 'node')) {
      this.handleDoubleClickAt(pendingDouble.page);
    }
  }

  private handleDoubleClickAt(page: Point): void {
    if (this.activeTool === 'node') {
      let obj = this.currentNodePathObject();
      if (!obj) {
        const hit = this.hitTestObjectAt(page, 8);
        if (hit && hit.kind === 'path') {
          const loc = locateObject(this.doc, hit.id);
          if (loc) this.doc.activeLayerId = loc.layer.id;
          this.selection = new Set([hit.id]);
          this.nodeState = { objectId: hit.id, selected: new Set() };
          obj = hit;
        }
      }
      if (!obj) return;
      const inv = invert(obj.transform);
      const local = applyMatrix(inv, page);
      const nearest = nearestPointOnPath(obj.path, local);
      if (!nearest) return;
      const scale = Math.max(1e-9, averageScale(obj.transform));
      const tolerance = 12 / this.view.zoom / scale;
      if (nearest.distance > tolerance) return;
      // Do not insert on top of an existing anchor.
      const geom = this.getNodeScreenGeometry(obj);
      const clickScreen = this.pageToScreen(page);
      for (const a of geom.anchors) {
        if (Math.hypot(a.x - clickScreen.x, a.y - clickScreen.y) < 8) return;
      }
      const sp = obj.path[nearest.subpathIndex];
      const newSegIndex = nearest.segmentIndex;
      const insertIndex =
        newSegIndex === sp.points.length - 1 && sp.closed ? sp.points.length : newSegIndex + 1;
      obj.path = insertPointOnSegment(obj.path, nearest.subpathIndex, newSegIndex, nearest.t);
      this.nodeState = {
        objectId: obj.id,
        selected: new Set([pointKey(nearest.subpathIndex, insertIndex)]),
      };
      this.checkpoint('Add Node');
      this.renderAll();
      return;
    }
    if (this.activeTool === 'select') {
      const hit = this.hitTestObjectAt(page, 8);
      if (!hit) return;
      if (hit.kind === 'text') {
        this.selection = new Set([hit.id]);
        const loc = locateObject(this.doc, hit.id);
        if (loc) this.doc.activeLayerId = loc.layer.id;
        this.setSidebarTab('text');
        this.renderAll();
        this.startCanvasTextEdit(hit.id, false);
      } else if (hit.kind === 'path') {
        this.selection = new Set([hit.id]);
        const loc = locateObject(this.doc, hit.id);
        if (loc) this.doc.activeLayerId = loc.layer.id;
        this.activeTool = 'node';
        this.nodeState = { objectId: hit.id, selected: new Set() };
        this.renderAll();
      }
    }
  }

  private handleSelectPointerDown(e: PointerEvent, page: Point): void {
    if (this.selection.size > 0) {
      const bounds = getSelectionWorldBounds(this.doc, this.selection);
      if (bounds) {
        const handles = this.getSelectionHandles(bounds);
        const rect = this.els.viewport.getBoundingClientRect();
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        let bestHandle: HandleId | null = null;
        let bestDist = Infinity;
        for (const h of handles) {
          const d = Math.hypot(h.x - sx, h.y - sy);
          const threshold = h.id === 'rotate' ? 10 : 8;
          if (d <= threshold && d < bestDist) {
            bestDist = d;
            bestHandle = h.id;
          }
        }
        if (bestHandle) {
          const originals = this.collectMovableTransforms();
          if (originals.size === 0) return;
          if (bestHandle === 'rotate') {
            const center = { x: (bounds.minX + bounds.maxX) / 2, y: (bounds.minY + bounds.maxY) / 2 };
            this.drag = {
              kind: 'rotate',
              center,
              startAngle: Math.atan2(page.y - center.y, page.x - center.x),
              originals,
              moved: false,
              shift: e.shiftKey,
            };
          } else {
            this.drag = {
              kind: 'resize',
              handle: bestHandle,
              startPage: page,
              originals,
              bounds,
              moved: false,
              shift: e.shiftKey,
            };
          }
          return;
        }
      }
    }

    const hit = this.hitTestObjectAt(page, 6);
    if (hit) {
      const loc = locateObject(this.doc, hit.id);
      if (e.shiftKey) {
        if (this.selection.has(hit.id)) this.selection.delete(hit.id);
        else this.selection.add(hit.id);
        if (loc) this.doc.activeLayerId = loc.layer.id;
        this.renderAll();
        return;
      }
      if (!this.selection.has(hit.id)) {
        this.selection = new Set([hit.id]);
        if (loc) this.doc.activeLayerId = loc.layer.id;
        if (hit.kind === 'text') this.syncLastTextFontFrom(hit);
        this.renderAll();
      } else if (loc) {
        this.doc.activeLayerId = loc.layer.id;
        this.renderLayers();
      }
      const originals = this.collectMovableTransforms();
      this.drag = { kind: 'move', startPage: page, originals, moved: false };
      this.renderOverlay();
      return;
    }

    if (!e.shiftKey) {
      this.selection.clear();
      this.renderAll();
    }
    this.drag = {
      kind: 'marquee',
      startPage: page,
      currentPage: page,
      additive: e.shiftKey,
    };
    this.renderOverlay();
  }

  private handleNodePointerDown(e: PointerEvent, page: Point): void {
    let obj = this.currentNodePathObject();
    if (obj) {
      const geom = this.getNodeScreenGeometry(obj);
      const rect = this.els.viewport.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      let hitAnchor: { key: string; d: number } | null = null;
      for (const a of geom.anchors) {
        const d = Math.hypot(a.x - sx, a.y - sy);
        if (d <= 8 && (!hitAnchor || d < hitAnchor.d)) hitAnchor = { key: a.key, d };
      }
      let hitHandle: { key: string; which: 'in' | 'out'; d: number } | null = null;
      for (const h of geom.handles) {
        const d = Math.hypot(h.x - sx, h.y - sy);
        if (d <= 7 && (!hitHandle || d < hitHandle.d)) hitHandle = { key: h.key, which: h.which, d };
      }
      if (hitAnchor && (!hitHandle || hitAnchor.d <= hitHandle.d)) {
        if (e.shiftKey) {
          if (this.nodeState.selected.has(hitAnchor.key)) this.nodeState.selected.delete(hitAnchor.key);
          else this.nodeState.selected.add(hitAnchor.key);
          this.renderCanvasOnly();
          this.renderToolOptions();
          return;
        }
        if (!this.nodeState.selected.has(hitAnchor.key)) {
          this.nodeState.selected = new Set([hitAnchor.key]);
        }
        this.drag = {
          kind: 'node-anchor',
          objectId: obj.id,
          keys: Array.from(this.nodeState.selected),
          startPage: page,
          originalPath: clonePathData(obj.path),
          moved: false,
        };
        this.renderCanvasOnly();
        this.renderToolOptions();
        return;
      }
      if (hitHandle) {
        this.drag = {
          kind: 'node-handle',
          objectId: obj.id,
          key: hitHandle.key,
          handle: hitHandle.which,
          originalPath: clonePathData(obj.path),
          moved: false,
        };
        this.renderCanvasOnly();
        return;
      }
    }

    const hit = this.hitTestObjectAt(page, 6);
    if (hit) {
      const loc = locateObject(this.doc, hit.id);
      if (loc) this.doc.activeLayerId = loc.layer.id;
      this.selection = new Set([hit.id]);
      if (hit.kind === 'path') {
        this.nodeState = { objectId: hit.id, selected: new Set() };
        obj = hit;
      } else {
        this.nodeState = { objectId: null, selected: new Set() };
      }
      this.renderAll();
      return;
    }
    this.selection.clear();
    this.nodeState = { objectId: null, selected: new Set() };
    this.renderAll();
  }

  private finishMarquee(drag: Extract<DragState, { kind: 'marquee' }>): void {
    const x1 = Math.min(drag.startPage.x, drag.currentPage.x);
    const y1 = Math.min(drag.startPage.y, drag.currentPage.y);
    const x2 = Math.max(drag.startPage.x, drag.currentPage.x);
    const y2 = Math.max(drag.startPage.y, drag.currentPage.y);
    const width = x2 - x1;
    const height = y2 - y1;
    if (width < 1e-6 || height < 1e-6) {
      this.renderAll();
      return;
    }
    const rect: Bounds = { minX: x1, minY: y1, maxX: x2, maxY: y2 };
    if (!drag.additive) this.selection.clear();
    for (const layer of this.doc.layers) {
      if (!layer.visible || layer.locked) continue;
      for (const obj of layer.objects) {
        const b = getObjectWorldBounds(obj, true);
        if (!boundsContainsBounds(rect, b)) continue;
        if (drag.additive) {
          if (this.selection.has(obj.id)) this.selection.delete(obj.id);
          else this.selection.add(obj.id);
        } else {
          this.selection.add(obj.id);
        }
      }
    }
    this.renderAll();
  }

  private shapePathFromDrag(drag: Extract<DragState, { kind: 'shape' }>): PathData | null {
    const { startPage: a, currentPage: b } = drag;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    if (drag.tool === 'polygon') {
      const radius = Math.hypot(dx, dy);
      if (radius < 1e-6) return null;
      let rotation = Math.atan2(dy, dx);
      if (drag.shift) {
        const step = Math.PI / 12;
        rotation = Math.round(rotation / step) * step;
      }
      return createPolygonPath(a.x, a.y, radius, this.polygonSides, rotation);
    }
    let x1 = Math.min(a.x, b.x);
    let x2 = Math.max(a.x, b.x);
    let y1 = Math.min(a.y, b.y);
    let y2 = Math.max(a.y, b.y);
    if (drag.shift) {
      const size = Math.max(x2 - x1, y2 - y1);
      if (b.x >= a.x) x2 = x1 + size;
      else x1 = x2 - size;
      if (b.y >= a.y) y2 = y1 + size;
      else y1 = y2 - size;
    }
    const w = x2 - x1;
    const h = y2 - y1;
    if (w < 1e-6 || h < 1e-6) return null;
    if (drag.tool === 'rect') return createRectPath(x1, y1, w, h);
    return createEllipsePath((x1 + x2) / 2, (y1 + y2) / 2, w / 2, h / 2);
  }

  private finishShape(drag: Extract<DragState, { kind: 'shape' }>): void {
    const path = this.shapePathFromDrag(drag);
    const bounds = path ? getPathBounds(path) : null;
    if (!path || !bounds) {
      this.renderAll();
      return;
    }
    const screenW = (bounds.maxX - bounds.minX) * this.view.zoom;
    const screenH = (bounds.maxY - bounds.minY) * this.view.zoom;
    if (Math.max(screenW, screenH) < 2.5) {
      this.renderAll();
      return;
    }
    const layer = this.writableActiveLayer();
    if (!layer) return;
    const obj = createPathObject(path);
    this.doc.layers[this.doc.layers.indexOf(layer)].objects.push(obj);
    this.selection = new Set([obj.id]);
    const label =
      drag.tool === 'rect' ? 'Rectangle' : drag.tool === 'ellipse' ? 'Ellipse' : 'Polygon';
    this.checkpoint(label);
    this.renderAll();
  }

  private createTextAt(page: Point): void {
    const layer = this.writableActiveLayer();
    if (!layer) return;
    const font = this.lastTextFont;
    const topOffset = font.fontSize * 0.8;
    const obj = createTextObject('Text', {
      fontFamily: font.fontFamily,
      fontWeight: font.fontWeight,
      fontStyle: font.fontStyle,
      fontSize: font.fontSize,
      lineHeight: font.lineHeight,
      letterSpacing: font.letterSpacing,
      fontId: font.fontId,
      transform: translate(page.x, page.y + topOffset),
    });
    layer.objects.push(obj);
    this.doc.activeLayerId = layer.id;
    this.selection = new Set([obj.id]);
    this.activeTool = 'select';
    this.nodeState = { objectId: null, selected: new Set() };
    this.setSidebarTab('text');
    this.checkpoint('Add Text');
    this.renderAll();
    this.startCanvasTextEdit(obj.id, true);
  }

  private startCanvasTextEdit(objectId: string, selectAll: boolean): void {
    const loc = locateObject(this.doc, objectId);
    if (!loc || loc.object.kind !== 'text' || loc.layer.locked || !loc.layer.visible) return;
    if (this.canvasTextEdit?.objectId === objectId) {
      const existing = this.canvasTextEdit.element;
      existing.focus();
      if (selectAll) existing.select();
      return;
    }
    this.finishCanvasTextEdit();

    const obj = loc.object;
    const el = make('textarea', 'canvas-text-editor');
    el.dataset.canvasTextEditor = '1';
    el.spellcheck = false;
    el.wrap = 'off';
    el.value = obj.text;
    el.title = 'Edit text on canvas. Press Esc to finish.';
    el.setAttribute('aria-label', 'Edit text on canvas');
    this.els.viewport.append(el);
    this.canvasTextEdit = { objectId, element: el };

    el.addEventListener('input', () => {
      if (this.canvasTextEdit?.element !== el) return;
      const current = locateObject(this.doc, objectId);
      if (!current || current.object.kind !== 'text') return;
      current.object.text = el.value;
      this.syncSidebarTextContent(el.value);
      this.syncLayerObjectLabel(objectId);
      this.syncCanvasTextEditorGeometry();
      this.markLive('Edit Text');
    });
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        el.blur();
      }
    });
    el.addEventListener('blur', () => {
      if (this.canvasTextEdit?.element === el) this.finishCanvasTextEdit();
    });

    this.renderCanvasOnly();
    this.syncCanvasTextEditorGeometry(true);
    el.focus();
    if (selectAll) el.select();
  }

  private finishCanvasTextEdit(commit = true): void {
    const edit = this.canvasTextEdit;
    if (!edit) return;
    this.canvasTextEdit = null;
    edit.element.remove();
    if (commit) {
      if (this.liveDirty) this.commitLiveEdit();
    } else {
      this.liveDirty = false;
      this.liveLabel = '';
    }
    this.renderCanvasOnly();
  }

  private syncSidebarTextContent(value: string): void {
    const textarea = this.els.textBody.querySelector<HTMLTextAreaElement>(
      'textarea[data-text-editor]',
    );
    if (textarea && textarea.value !== value) textarea.value = value;
  }

  private syncLayerObjectLabel(objectId: string): void {
    const loc = locateObject(this.doc, objectId);
    if (!loc) return;
    const row = Array.from(
      this.els.layersBody.querySelectorAll<HTMLElement>('.object-row'),
    ).find((el) => el.dataset.objectId === objectId);
    const label = row?.querySelector<HTMLElement>('.object-name');
    if (label) label.textContent = this.objectDisplayName(loc.object);
  }

  private getTextBaselineOffset(obj: TextObject): number {
    const lineHeight = obj.fontSize * obj.lineHeight;
    if (!this.textMetricsContext) {
      this.textMetricsContext = document.createElement('canvas').getContext('2d');
    }
    const ctx = this.textMetricsContext;
    let ascent = obj.fontSize * 0.8;
    let descent = obj.fontSize * 0.2;
    if (ctx) {
      ctx.font = textFontCss(obj);
      const metrics = ctx.measureText('Mg');
      const boxAscent = metrics.fontBoundingBoxAscent;
      const boxDescent = metrics.fontBoundingBoxDescent;
      if (Number.isFinite(boxAscent) && boxAscent > 0) ascent = boxAscent;
      if (Number.isFinite(boxDescent) && boxDescent > 0) descent = boxDescent;
    }
    return (lineHeight - (ascent + descent)) / 2 + ascent;
  }

  private syncCanvasTextEditorGeometry(forceStyle = false): void {
    const edit = this.canvasTextEdit;
    if (!edit) return;
    const loc = locateObject(this.doc, edit.objectId);
    if (!loc || loc.object.kind !== 'text' || loc.layer.locked || !loc.layer.visible) return;
    const obj = loc.object;
    const el = edit.element;
    const fontSize = Math.max(1, obj.fontSize);
    const lineHeightPx = fontSize * obj.lineHeight;
    const styleKey = [
      obj.fontFamily,
      obj.fontWeight,
      obj.fontStyle,
      obj.fontSize,
      obj.lineHeight,
      obj.letterSpacing,
      obj.fill ? JSON.stringify(obj.fill) : 'none',
    ].join('|');

    if (forceStyle || el.dataset.styleKey !== styleKey) {
      el.dataset.styleKey = styleKey;
      el.style.fontFamily = cssFontFamily(obj.fontFamily);
      el.style.fontSize = `${fontSize}px`;
      el.style.fontWeight = String(obj.fontWeight);
      el.style.fontStyle = obj.fontStyle;
      el.style.lineHeight = `${lineHeightPx}px`;
      el.style.letterSpacing = `${obj.letterSpacing}px`;
      let color = '#e8ebee';
      if (obj.fill) {
        color =
          obj.fill.type === 'solid'
            ? hsvToCss(obj.fill.color)
            : hsvToCss(obj.fill.stops[0].color);
      }
      el.style.color = color;
    }

    const baselineOffset = this.getTextBaselineOffset(obj);
    const lines = obj.text.split('\n');
    const bounds = measureTextLocalBounds(obj);
    const padLeft = Math.max(0, -bounds.minX);
    const padRight = Math.max(4, fontSize * 0.08);
    const padY = fontSize * 0.2;
    const contentWidth = Math.max(bounds.maxX, fontSize * 1.2);
    const width = padLeft + contentWidth + padRight;
    const height =
      Math.max(lines.length * lineHeightPx, baselineOffset + bounds.maxY) + padY * 2;

    el.style.width = `${width}px`;
    el.style.height = `${height}px`;
    el.style.padding = `${padY}px ${padRight}px ${padY}px ${padLeft}px`;

    const viewMatrix: Matrix = {
      a: this.view.zoom,
      b: 0,
      c: 0,
      d: this.view.zoom,
      e: this.view.tx,
      f: this.view.ty,
    };
    const local = translate(bounds.minX, -baselineOffset - padY);
    const m = multiply(viewMatrix, multiply(obj.transform, local));
    el.style.transform = `matrix(${m.a}, ${m.b}, ${m.c}, ${m.d}, ${m.e}, ${m.f})`;
  }

  private currentNodePathObject(): PathObject | null {
    if (!this.nodeState.objectId) return null;
    const loc = locateObject(this.doc, this.nodeState.objectId);
    if (!loc || loc.object.kind !== 'path') return null;
    return loc.object;
  }

  private onKeyDown(e: KeyboardEvent): void {
    if (!this.els.leaveModal.hidden) {
      if (e.key === 'Escape') {
        e.preventDefault();
        this.closeLeaveModal();
      }
      return;
    }
    if (isInteractiveTarget(e.target)) {
      return;
    }
    if (e.code === 'Space') {
      e.preventDefault();
      if (!this.spaceHeld) {
        this.spaceHeld = true;
        this.updateCursor();
      }
      return;
    }
    if (this.warpSession) {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.applyWarpFromUI();
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        this.cancelWarpFromUI();
        return;
      }
    }
    const mod = e.ctrlKey || e.metaKey;
    if (mod) {
      const key = e.key.toLowerCase();
      if (key === 'z') {
        e.preventDefault();
        if (e.shiftKey) this.redo();
        else this.undo();
        return;
      }
      if (key === 'y') {
        e.preventDefault();
        this.redo();
        return;
      }
      if (key === 'c') {
        e.preventDefault();
        this.copySelection();
        return;
      }
      if (key === 'x') {
        e.preventDefault();
        this.cutSelection();
        return;
      }
      if (key === 'v') {
        e.preventDefault();
        this.pasteClipboard();
        return;
      }
      if (key === 'a') {
        e.preventDefault();
        this.selectAll();
        return;
      }
      if (key === 'd' || e.code === 'KeyD') {
        e.preventDefault();
        this.duplicateSelection();
        return;
      }
      if (e.shiftKey && (key === 'k' || e.code === 'KeyK')) {
        e.preventDefault();
        this.breakApartSelected();
        return;
      }
      if (e.code === 'Equal' || e.code === 'NumpadAdd' || e.key === '+') {
        e.preventDefault();
        this.performBoolean('union');
        return;
      }
      if (e.code === 'Minus' || e.code === 'NumpadSubtract' || e.key === '-') {
        e.preventDefault();
        this.performBoolean('difference');
        return;
      }
      if (
        (e.shiftKey && e.code === 'Digit8') ||
        e.code === 'NumpadMultiply' ||
        e.key === '*'
      ) {
        e.preventDefault();
        this.performBoolean('intersection');
        return;
      }
      if ((e.shiftKey && e.code === 'Digit6') || e.key === '^') {
        e.preventDefault();
        this.performBoolean('exclusion');
        return;
      }
      if (e.code === 'Slash' || e.code === 'NumpadDivide' || e.key === '/') {
        e.preventDefault();
        this.divideSelected();
        return;
      }
      return;
    }
    if (e.altKey) return;
    if (e.key === 'Escape') {
      if (this.warpSession) return;
      if (this.activeTool === 'node' && this.nodeState.selected.size > 0) {
        this.nodeState.selected.clear();
        this.renderCanvasOnly();
        this.renderToolOptions();
        return;
      }
      this.selection.clear();
      this.nodeState = { objectId: null, selected: new Set() };
      this.renderAll();
      return;
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      this.deleteSelection('Delete');
      return;
    }
    if (
      e.key === 'PageUp' ||
      e.key === 'PageDown' ||
      e.key === 'Home' ||
      e.key === 'End'
    ) {
      if (this.selection.size === 0) return;
      e.preventDefault();
      this.moveSelectedObjects(
        e.key === 'PageUp'
          ? 'up'
          : e.key === 'PageDown'
            ? 'down'
            : e.key === 'Home'
              ? 'top'
              : 'bottom',
      );
      return;
    }
    if (e.key.startsWith('Arrow')) {
      if (this.selection.size === 0) return;
      e.preventDefault();
      const delta = e.shiftKey ? 10 : 1;
      const dx = e.key === 'ArrowLeft' ? -delta : e.key === 'ArrowRight' ? delta : 0;
      const dy = e.key === 'ArrowUp' ? -delta : e.key === 'ArrowDown' ? delta : 0;
      if (dx === 0 && dy === 0) return;
      const m = translate(dx, dy);
      for (const id of this.selection) {
        const loc = locateObject(this.doc, id);
        if (!loc || loc.layer.locked) continue;
        loc.object.transform = multiply(m, loc.object.transform);
      }
      this.checkpoint('Nudge');
      this.renderCanvasOnly();
      return;
    }
    const key = e.key.toLowerCase();
    if (key === 'f') {
      e.preventDefault();
      if (!this.warpSession) void this.objectToPath();
      return;
    }
    const shortcuts: Record<string, ToolId> = {
      v: 'select',
      n: 'node',
      h: 'pan',
      r: 'rect',
      e: 'ellipse',
      p: 'polygon',
      t: 'text',
      x: 'extrude',
      g: 'glow',
      w: 'envelope',
      c: 'perspective',
    };
    if (shortcuts[key]) {
      e.preventDefault();
      this.setTool(shortcuts[key]);
    }
  }

  // ---------------------------------------------------------------------------
  // Object querying and hit testing
  // ---------------------------------------------------------------------------

  private selectedObjectsAll(): SceneObject[] {
    return sortObjectsByZOrder(this.doc, this.selection);
  }

  private selectedPathObjects(): PathObject[] {
    return this.selectedObjectsAll().filter((o): o is PathObject => o.kind === 'path');
  }

  private firstSelectedPath(): PathObject | null {
    for (const obj of this.selectedObjectsAll()) {
      if (obj.kind === 'path') return obj;
    }
    return null;
  }

  private collectMovableTransforms(): Map<string, Matrix> {
    const map = new Map<string, Matrix>();
    for (const id of this.selection) {
      const loc = locateObject(this.doc, id);
      if (!loc || loc.layer.locked || !loc.layer.visible) continue;
      map.set(id, cloneMatrix(loc.object.transform));
    }
    return map;
  }

  private hitTestObjectAt(page: Point, tolerancePx = 6): SceneObject | null {
    const tolerancePage = tolerancePx / this.view.zoom;
    for (let li = this.doc.layers.length - 1; li >= 0; li -= 1) {
      const layer = this.doc.layers[li];
      if (!layer.visible || layer.locked) continue;
      for (let oi = layer.objects.length - 1; oi >= 0; oi -= 1) {
        const obj = layer.objects[oi];
        if (this.hitTestObject(obj, page, tolerancePage)) return obj;
      }
    }
    return null;
  }

  private hitTestObject(obj: SceneObject, pagePoint: Point, tolerancePage: number): boolean {
    const inv = invert(obj.transform);
    const local = applyMatrix(inv, pagePoint);
    const scale = averageScale(obj.transform);
    const localTol = scale > 1e-9 ? tolerancePage / scale : tolerancePage;
    if (obj.kind === 'path') {
      if (obj.fill && pointInPathData(obj.path, local, obj.fillRule, 0.25)) return true;
      const outlineDist = distanceToPathStroke(obj.path, local, 0.25);
      if (obj.stroke && obj.stroke.width > 0) {
        if (outlineDist <= obj.stroke.width / 2 + localTol) return true;
      }
      // For node editing and unfilled paths, treat proximity to the outline as a hit.
      if (outlineDist <= localTol) return true;
      return false;
    }
    const bounds = obj.kind === 'text' ? measureTextLocalBounds(obj) : { minX: 0, minY: 0, maxX: obj.width, maxY: obj.height };
    return (
      local.x >= bounds.minX - localTol &&
      local.x <= bounds.maxX + localTol &&
      local.y >= bounds.minY - localTol &&
      local.y <= bounds.maxY + localTol
    );
  }

  // ---------------------------------------------------------------------------
  // Warp sessions
  // ---------------------------------------------------------------------------

  private beginWarpSession(kind: 'envelope' | 'perspective'): void {
    const paths = this.selectedPathObjects();
    if (paths.length === 0) return;
    const originalDoc = cloneDocument(this.doc);
    const originalSelection = Array.from(this.selection);
    const targets: WarpTarget[] = [];
    let bounds: Bounds | null = null;
    for (const p of paths) {
      const world = transformPathData(p.path, p.transform);
      const b = getPathBounds(world);
      if (b) bounds = unionBounds(bounds, b);
      const flat = flattenPathData(world, 0.2);
      targets.push({ objectId: p.id, flat });
    }
    if (!bounds) {
      this.toast('Selected path has no geometry.', 'error');
      return;
    }
    const label = kind === 'envelope' ? 'Envelope Deformation' : 'Perspective';
    this.warpSession = {
      id: newId('warp'),
      kind,
      label,
      originalDoc,
      originalSelection,
      targets,
      bounds,
      sides: kind === 'envelope' ? createEnvelopeSides(bounds) : null,
      quad: kind === 'perspective' ? createPerspectiveQuad(bounds) : null,
      startHistoryIndex: this.history.currentIndex,
      prepared: false,
    };
    this.drag = null;
    this.nodeState = { objectId: null, selected: new Set() };
  }

  private updateWarpPaths(): void {
    const session = this.warpSession;
    if (!session) return;
    let changed = false;
    for (const target of session.targets) {
      const loc = locateObject(this.doc, target.objectId);
      if (!loc || loc.object.kind !== 'path') continue;
      const obj = loc.object;
      let warped: FlatSubpath[];
      if (session.kind === 'envelope' && session.sides) {
        warped = warpFlatPathsWithEnvelopeSides(target.flat, session.bounds, session.sides, 0.05);
      } else if (session.kind === 'perspective' && session.quad) {
        warped = warpFlatPathsWithPerspective(target.flat, session.bounds, session.quad, 0.05);
      } else {
        continue;
      }
      if (!session.prepared) {
        const scaleFactor = averageScale(obj.transform);
        obj.transform = identity();
        if (obj.stroke) obj.stroke.width *= scaleFactor;
        obj.blur *= scaleFactor;
      }
      obj.path = polylinesToPathData(warped);
      changed = true;
    }
    if (changed) session.prepared = true;
  }

  private handleWarpPointerDown(page: Point): void {
    const session = this.warpSession;
    if (!session) return;
    const screen = this.pageToScreen(page);
    if (session.kind === 'envelope' && session.sides) {
      const sideNames: EnvelopeSideName[] = ['top', 'right', 'bottom', 'left'];
      const samples = 40;
      let best: { side: EnvelopeSideName; t: number; d: number } | null = null;
      for (const side of sideNames) {
        let prev = this.pageToScreen(evaluateEnvelopeSide(session.sides, side, 0));
        for (let i = 1; i <= samples; i += 1) {
          const t = i / samples;
          const cur = this.pageToScreen(evaluateEnvelopeSide(session.sides, side, t));
          const dx = cur.x - prev.x;
          const dy = cur.y - prev.y;
          const lenSq = dx * dx + dy * dy;
          const u =
            lenSq > 1e-9
              ? Math.max(0, Math.min(1, ((screen.x - prev.x) * dx + (screen.y - prev.y) * dy) / lenSq))
              : 0;
          const projX = prev.x + dx * u;
          const projY = prev.y + dy * u;
          const d = Math.hypot(projX - screen.x, projY - screen.y);
          if (d <= 10 && (!best || d < best.d)) {
            best = { side, t: (i - 1 + u) / samples, d };
          }
          prev = cur;
        }
      }
      if (best) {
        this.drag = {
          kind: 'warp-envelope',
          side: best.side,
          t: Math.max(0.05, Math.min(0.95, best.t)),
          moved: false,
        };
        this.renderOverlay();
      }
    } else if (session.kind === 'perspective' && session.quad) {
      let best: { corner: number; d: number } | null = null;
      for (let i = 0; i < session.quad.length; i += 1) {
        const p = this.pageToScreen(session.quad[i]);
        const d = Math.hypot(p.x - screen.x, p.y - screen.y);
        if (d <= 12 && (!best || d < best.d)) best = { corner: i, d };
      }
      if (best) {
        this.drag = { kind: 'warp-perspective', corner: best.corner, moved: false };
        this.renderOverlay();
      }
    }
  }

  private finishWarpSession(apply: boolean): void {
    const session = this.warpSession;
    if (!session) return;
    this.warpSession = null;
    this.drag = null;
    if (!apply) {
      const entry = this.history.rollbackTo(session.startHistoryIndex);
      if (entry) {
        this.activeTool = 'select';
        this.restoreSnapshot(entry.state);
      } else {
        this.doc = cloneDocument(session.originalDoc);
        this.selection = new Set(session.originalSelection.filter((id) => findObject(this.doc, id)));
        this.renderAll();
      }
      this.toast('Warp cancelled.');
    }
  }

  private applyWarpFromUI(): void {
    this.finishWarpSession(true);
    this.activeTool = 'select';
    this.renderAll();
  }

  private cancelWarpFromUI(): void {
    this.finishWarpSession(false);
    this.activeTool = 'select';
    this.renderAll();
  }

  // ---------------------------------------------------------------------------
  // Selection / clipboard / delete
  // ---------------------------------------------------------------------------

  private selectAll(): void {
    this.selection.clear();
    for (const layer of this.doc.layers) {
      if (!layer.visible || layer.locked) continue;
      for (const obj of layer.objects) this.selection.add(obj.id);
    }
    this.renderAll();
  }

  private copySelection(): void {
    const objs = this.selectedObjectsAll();
    if (objs.length === 0) return;
    this.clipboard = objs.map((o) => cloneObject(o));
    this.toast(`Copied ${objs.length} object(s).`);
  }

  private cutSelection(): void {
    const objs = this.selectedObjectsAll();
    if (objs.length === 0) return;
    this.clipboard = objs.map((o) => cloneObject(o));
    this.deleteSelection('Cut');
  }

  private pasteClipboard(): void {
    if (this.clipboard.length === 0) return;
    const layer = this.writableActiveLayer();
    if (!layer) return;
    const pastedIds: string[] = [];
    for (const clip of this.clipboard) {
      const copy = cloneObject(clip);
      copy.id = newId(copy.kind);
      layer.objects.push(copy);
      pastedIds.push(copy.id);
    }
    this.selection = new Set(pastedIds);
    this.nodeState = { objectId: null, selected: new Set() };
    this.checkpoint('Paste');
    this.renderAll();
  }

  private duplicateSelection(): void {
    if (this.warpSession) {
      this.toast('Apply or cancel the warp first.', 'error');
      return;
    }
    if (this.selection.size === 0) return;
    const offset = translate(12, 12);
    const newIds: string[] = [];
    let targetLayerId: string | null = null;
    for (const layer of this.doc.layers) {
      if (layer.locked) continue;
      const selectedIndices: number[] = [];
      for (let i = 0; i < layer.objects.length; i += 1) {
        if (this.selection.has(layer.objects[i].id)) selectedIndices.push(i);
      }
      for (let i = selectedIndices.length - 1; i >= 0; i -= 1) {
        const source = layer.objects[selectedIndices[i]];
        const copy = cloneObject(source);
        copy.id = newId(copy.kind);
        copy.transform = multiply(offset, copy.transform);
        layer.objects.splice(selectedIndices[i] + 1, 0, copy);
        newIds.push(copy.id);
        if (!targetLayerId) targetLayerId = layer.id;
      }
    }
    if (newIds.length === 0) return;
    this.selection = new Set(newIds);
    this.nodeState = { objectId: null, selected: new Set() };
    if (targetLayerId) this.doc.activeLayerId = targetLayerId;
    this.checkpoint('Duplicate');
    this.renderAll();
    this.toast(`Duplicated ${newIds.length} object(s).`);
  }

  private deleteSelection(label = 'Delete'): void {
    if (this.warpSession) {
      this.toast('Apply or cancel the warp first.', 'error');
      return;
    }
    if (this.activeTool === 'node' && this.nodeState.objectId && this.nodeState.selected.size > 0) {
      const obj = this.currentNodePathObject();
      if (!obj) return;
      const newPath = removePathNodes(obj.path, this.nodeState.selected);
      if (newPath.length === 0) {
        removeObject(this.doc, obj.id);
        this.selection.delete(obj.id);
        this.nodeState = { objectId: null, selected: new Set() };
      } else {
        obj.path = newPath;
        this.nodeState.selected = new Set();
      }
      this.checkpoint(label === 'Delete' ? 'Delete Nodes' : label);
      this.renderAll();
      return;
    }
    const ids = Array.from(this.selection).filter((id) => {
      const loc = locateObject(this.doc, id);
      return loc && !loc.layer.locked;
    });
    if (ids.length === 0) return;
    for (const id of ids) {
      removeObject(this.doc, id);
      this.selection.delete(id);
    }
    if (this.nodeState.objectId && !locateObject(this.doc, this.nodeState.objectId)) {
      this.nodeState = { objectId: null, selected: new Set() };
    }
    this.checkpoint(label);
    this.renderAll();
  }

  private writableActiveLayer(): Layer | null {
    this.ensureActiveLayer();
    const layer = getActiveLayer(this.doc);
    if (!layer.visible || layer.locked) {
      this.toast('The active layer is hidden or locked.', 'error');
      return null;
    }
    return layer;
  }

  // ---------------------------------------------------------------------------
  // Path operations
  // ---------------------------------------------------------------------------

  private async objectToPath(): Promise<void> {
    const selected = this.selectedObjectsAll();
    const texts = selected.filter((o): o is TextObject => o.kind === 'text');
    if (texts.length === 0) {
      if (selected.some((o) => o.kind === 'path')) {
        this.toast('Selected shapes are already paths.');
      } else {
        this.toast('Select text or path objects to convert.', 'error');
      }
      return;
    }
    let converted = 0;
    let lastError = '';
    for (const textObj of texts) {
      const entry = findFontEntryForText(textObj);
      if (!entry) {
        lastError = 'Font data is unavailable. Load system fonts or upload a font file first.';
        continue;
      }
      const font = await getOpenTypeFont(entry);
      if (!font) {
        lastError = `Could not read font outlines for ${entry.family}.`;
        continue;
      }
      const pathData = textObjectToPathData(font, textObj);
      if (pathData.length === 0) continue;
      const loc = locateObject(this.doc, textObj.id);
      if (!loc) continue;
      const pathObj = createPathObject(pathData, {
        id: textObj.id,
        transform: cloneMatrix(textObj.transform),
        fill: structuredClone(textObj.fill),
        stroke: structuredClone(textObj.stroke),
        opacity: textObj.opacity,
        blur: textObj.blur,
        fillRule: 'nonzero',
      });
      loc.layer.objects[loc.objectIndex] = pathObj;
      converted += 1;
    }
    if (converted === 0) {
      this.toast(lastError || 'Could not convert the selected text to a path.', 'error');
      return;
    }
    this.checkpoint('Object to Path');
    this.renderAll();
    this.toast(`Converted ${converted} text object(s) to path.`);
  }

  private strokeToPath(): void {
    const paths = this.selectedPathObjects().filter((p) => p.stroke && p.stroke.width > 0);
    if (paths.length === 0) {
      this.toast('Select a path with a stroke.', 'error');
      return;
    }
    const resultIds = new Set<string>();
    for (const original of paths) {
      const loc = locateObject(this.doc, original.id);
      if (!loc || loc.object.kind !== 'path') continue;
      const obj = loc.object;
      if (!obj.stroke) continue;
      const outline = strokePathToPathData(obj.path, {
        width: obj.stroke.width,
        join: obj.stroke.join,
        cap: obj.stroke.cap,
        tolerance: 0.15,
      });
      if (outline.length === 0) continue;
      const outlineObj = createPathObject(outline, {
        id: newId('path'),
        transform: cloneMatrix(obj.transform),
        fill: structuredClone(obj.stroke.paint),
        stroke: null,
        opacity: obj.opacity,
        blur: obj.blur,
        fillRule: 'evenodd',
        name: obj.name ? `${obj.name} stroke` : undefined,
      });
      if (obj.fill !== null) {
        obj.stroke = null;
        loc.layer.objects.splice(loc.objectIndex + 1, 0, outlineObj);
      } else {
        loc.layer.objects.splice(loc.objectIndex, 1, outlineObj);
      }
      resultIds.add(outlineObj.id);
    }
    if (resultIds.size === 0) {
      this.toast('Could not expand the selected stroke.', 'error');
      return;
    }
    this.selection = resultIds;
    this.nodeState = { objectId: null, selected: new Set() };
    this.checkpoint('Stroke to Path');
    this.renderAll();
    this.toast(`Expanded ${resultIds.size} stroke(s) to path.`);
  }

  private performBoolean(operation: BooleanOperation): void {
    const selected = this.selectedObjectsAll();
    if (selected.length < 2) {
      this.toast('Select at least two path objects.', 'error');
      return;
    }
    if (selected.some((o) => o.kind !== 'path')) {
      this.toast('Boolean operations work on path objects. Convert text to path first.', 'error');
      return;
    }
    const paths = selected as PathObject[];
    const inputs = paths.map((p) => ({
      path: transformPathData(p.path, p.transform),
      fillRule: p.fillRule,
    }));
    const result = booleanPathData(inputs, operation);
    if (!result || result.path.length === 0) {
      this.toast('The boolean operation produced no geometry.', 'error');
      return;
    }
    const base = paths[0];
    const baseLoc = locateObject(this.doc, base.id);
    if (!baseLoc) return;
    const layer = baseLoc.layer;
    const insertIndex = baseLoc.objectIndex;
    const scaleFactor = averageScale(base.transform);
    const newObj = createPathObject(result.path, {
      id: newId('path'),
      transform: identity(),
      fill: structuredClone(base.fill),
      stroke: base.stroke
        ? { ...structuredClone(base.stroke), width: base.stroke.width * scaleFactor }
        : null,
      opacity: base.opacity,
      blur: base.blur * scaleFactor,
      fillRule: result.fillRule,
      name: `${operation} result`,
    });
    const ids = new Set(paths.map((p) => p.id));
    const removedBeforeBase = layer.objects
      .slice(0, insertIndex)
      .filter((o) => ids.has(o.id)).length;
    for (const layerItem of this.doc.layers) {
      layerItem.objects = layerItem.objects.filter((o) => !ids.has(o.id));
    }
    const targetIndex = clamp(insertIndex - removedBeforeBase, 0, layer.objects.length);
    layer.objects.splice(targetIndex, 0, newObj);
    this.doc.activeLayerId = layer.id;
    this.selection = new Set([newObj.id]);
    this.nodeState = { objectId: null, selected: new Set() };
    const label = operation.charAt(0).toUpperCase() + operation.slice(1);
    this.checkpoint(label);
    this.renderAll();
  }

  private divideSelected(): void {
    const selected = this.selectedObjectsAll();
    if (selected.length !== 2 || selected.some((o) => o.kind !== 'path')) {
      this.toast('Select exactly two path objects to divide.', 'error');
      return;
    }
    const paths = selected as PathObject[];
    const base = paths[0];
    const cutter = paths[1];
    const pieces = dividePathData(
      { path: transformPathData(base.path, base.transform), fillRule: base.fillRule },
      { path: transformPathData(cutter.path, cutter.transform), fillRule: cutter.fillRule },
    );
    if (pieces.length === 0) {
      this.toast('Divide produced no geometry.', 'error');
      return;
    }
    const baseLoc = locateObject(this.doc, base.id);
    if (!baseLoc) return;
    const layer = baseLoc.layer;
    const insertIndex = baseLoc.objectIndex;
    const removedIds = new Set([base.id, cutter.id]);
    const removedBefore = layer.objects
      .slice(0, insertIndex)
      .filter((o) => removedIds.has(o.id)).length;
    for (const layerItem of this.doc.layers) {
      layerItem.objects = layerItem.objects.filter((o) => !removedIds.has(o.id));
    }
    const scaleFactor = averageScale(base.transform);
    const newObjects = pieces.map((piece) =>
      createPathObject(piece.path, {
        id: newId('path'),
        transform: identity(),
        fill: structuredClone(base.fill),
        stroke: base.stroke
          ? { ...structuredClone(base.stroke), width: base.stroke.width * scaleFactor }
          : null,
        opacity: base.opacity,
        blur: base.blur * scaleFactor,
        fillRule: piece.fillRule,
        name: 'divide piece',
      }),
    );
    const targetIndex = clamp(insertIndex - removedBefore, 0, layer.objects.length);
    layer.objects.splice(targetIndex, 0, ...newObjects);
    this.doc.activeLayerId = layer.id;
    this.selection = new Set(newObjects.map((o) => o.id));
    this.nodeState = { objectId: null, selected: new Set() };
    this.checkpoint('Divide');
    this.renderAll();
  }

  private breakApartSelected(): void {
    const selected = this.selectedObjectsAll();
    if (selected.length === 0 || selected.some((o) => o.kind !== 'path')) {
      this.toast('Select path objects to break apart.', 'error');
      return;
    }
    const paths = selected as PathObject[];
    if (!paths.some((p) => p.path.length > 1)) {
      this.toast('The selected path is not a compound path.', 'error');
      return;
    }
    const newIds = new Set<string>();
    for (const pathObj of paths) {
      if (pathObj.path.length <= 1) {
        newIds.add(pathObj.id);
        continue;
      }
      const loc = locateObject(this.doc, pathObj.id);
      if (!loc) continue;
      const pieces = splitSubpaths(pathObj.path).map((sub) =>
        createPathObject(sub, {
          id: newId('path'),
          transform: cloneMatrix(pathObj.transform),
          fill: structuredClone(pathObj.fill),
          stroke: structuredClone(pathObj.stroke),
          opacity: pathObj.opacity,
          blur: pathObj.blur,
          fillRule: pathObj.fillRule,
          name: pathObj.name,
        }),
      );
      loc.layer.objects.splice(loc.objectIndex, 1, ...pieces);
      for (const piece of pieces) newIds.add(piece.id);
      this.selection.delete(pathObj.id);
    }
    this.selection = newIds;
    this.nodeState = { objectId: null, selected: new Set() };
    this.checkpoint('Break Apart');
    this.renderAll();
  }

  private splitAtSelectedNodes(): void {
    const obj = this.currentNodePathObject();
    if (!obj || this.nodeState.selected.size === 0) {
      this.toast('Select one or more nodes on a path first.', 'error');
      return;
    }
    const loc = locateObject(this.doc, obj.id);
    if (!loc) return;
    const pieces = splitPathAtNodes(obj.path, this.nodeState.selected);
    if (pieces.length === 0) return;
    if (pieces.length === 1 && JSON.stringify(pieces[0]) === JSON.stringify(obj.path)) {
      this.toast('No split at the selected node(s).');
      return;
    }
    const newObjects = pieces.map((piece) =>
      createPathObject(piece, {
        id: newId('path'),
        transform: cloneMatrix(obj.transform),
        fill: structuredClone(obj.fill),
        stroke: structuredClone(obj.stroke),
        opacity: obj.opacity,
        blur: obj.blur,
        fillRule: obj.fillRule,
        name: obj.name,
      }),
    );
    loc.layer.objects.splice(loc.objectIndex, 1, ...newObjects);
    this.selection = new Set(newObjects.map((o) => o.id));
    this.nodeState = { objectId: newObjects[0].id, selected: new Set() };
    this.checkpoint('Split Path');
    this.renderAll();
    this.toast(`Split into ${newObjects.length} path(s).`);
  }

  private maskImageByPath(): void {
    const selected = this.selectedObjectsAll();
    if (selected.length !== 2) {
      this.toast('Select one image and one path to mask.', 'error');
      return;
    }
    const image = selected.find((o): o is ImageObject => o.kind === 'image');
    const path = selected.find((o): o is PathObject => o.kind === 'path');
    if (!image || !path) {
      this.toast('Select one image and one path to mask.', 'error');
      return;
    }
    const worldPath = transformPathData(path.path, path.transform);
    const localClip = transformPathData(worldPath, invert(image.transform));
    image.clipPath = localClip;
    image.clipRule = path.fillRule;
    removeObject(this.doc, path.id);
    this.selection = new Set([image.id]);
    this.nodeState = { objectId: null, selected: new Set() };
    this.checkpoint('Mask Image');
    this.renderAll();
    this.toast('Image masked by path.');
  }

  private unmaskImage(image: ImageObject): void {
    if (!image.clipPath) return;
    image.clipPath = null;
    image.clipRule = 'nonzero';
    this.checkpoint('Unmask Image');
    this.renderAll();
    this.toast('Image unmasked.');
  }

  private extrudeSelected(): void {
    const selected = this.selectedObjectsAll();
    if (selected.length !== 2 || selected.some((o) => o.kind !== 'path')) {
      this.toast('Select exactly two path objects to extrude.', 'error');
      return;
    }
    const paths = selected as PathObject[];
    const start = paths[0];
    const end = paths[1];
    const worldStart = transformPathData(start.path, start.transform);
    const worldEnd = transformPathData(end.path, end.transform);
    let result = extrudeBetweenPaths(worldStart, worldEnd, { mode: this.extrudeMode });
    if (result.length === 0) {
      this.toast('Extrude produced no geometry.', 'error');
      return;
    }
    let fillRule: 'nonzero' | 'evenodd' = 'nonzero';
    if (this.extrudeMode === 'curves') {
      const cleaned = cleanExtrudePath(result);
      result = cleaned.path;
      fillRule = cleaned.fillRule;
    }
    const linesMode = this.extrudeMode === 'lines';
    if (!linesMode) {
      const unioned = unionExtrudeWithPaths(
        result,
        fillRule,
        worldStart,
        start.fillRule,
        worldEnd,
        end.fillRule,
      );
      result = unioned.path;
      fillRule = unioned.fillRule;
    }
    const { keepIndex, dropIndex } = chooseExtrudeKeepPath([worldStart, worldEnd]);
    const keepPath = paths[keepIndex];
    const dropPath = paths[dropIndex];
    removeObject(this.doc, dropPath.id);
    const keepLoc = locateObject(this.doc, keepPath.id);
    if (!keepLoc) return;
    const obj = createPathObject(result, {
      id: newId('path'),
      transform: identity(),
      fill: linesMode ? null : makeSolid('#000000', 0.3),
      stroke: linesMode
        ? { paint: makeSolid('#000000', 1), width: 1, join: 'round', cap: 'butt' }
        : { paint: makeSolid('#000000', 0.6), width: 1, join: 'round', cap: 'butt' },
      opacity: 1,
      blur: 0,
      fillRule,
      name: `Extrude (${this.extrudeMode})`,
    });
    // Insert directly below the kept path so it stays on top of the extrusion.
    keepLoc.layer.objects.splice(keepLoc.objectIndex, 0, obj);
    this.doc.activeLayerId = keepLoc.layer.id;
    this.selection = new Set([obj.id]);
    this.nodeState = { objectId: null, selected: new Set() };
    this.activeTool = 'select';
    this.checkpoint(`Extrude (${this.extrudeMode})`);
    this.renderAll();
  }

  private createRadialGlow(): void {
    const selected = this.selectedObjectsAll();
    if (selected.length !== 2 || selected.some((o) => o.kind !== 'path')) {
      this.toast('Select exactly two path objects for the glow.', 'error');
      return;
    }
    const paths = selected as PathObject[];
    const world = paths.map((p) => transformPathData(p.path, p.transform));
    const areas = world.map((p) => pathAreaAbs(p));
    let startIndex = areas[0] <= areas[1] ? 0 : 1;
    if (Math.abs(areas[0] - areas[1]) < 1e-9) startIndex = 0;
    const endIndex = 1 - startIndex;
    const start = paths[startIndex];
    const end = paths[endIndex];
    const startWorld = world[startIndex];
    const endWorld = world[endIndex];
    const fill = start.fill;
    let color: HSVColor;
    if (fill?.type === 'solid') color = fill.color;
    else if (fill?.type === 'linear' || fill?.type === 'radial') color = fill.stops[0].color;
    else color = { h: 0, s: 0, v: 1, a: 1 };
    const [r, g, b] = hsvToRgb(color);
    const alpha = clamp(this.glowAlpha * color.a, 0, 1);
    const bitmap = createGlowBitmap(
      startWorld,
      start.fillRule,
      endWorld,
      end.fillRule,
      [r, g, b],
      alpha,
    );
    if (!bitmap) {
      this.toast('Could not create the glow bitmap.', 'error');
      return;
    }
    const endLoc = locateObject(this.doc, end.id);
    if (!endLoc) return;
    const layer = endLoc.layer;
    const targetIndex = layer.objects.findIndex((o) => o.id === end.id);
    const sourceIds = new Set([start.id, end.id]);
    const removedBefore = layer.objects
      .slice(0, targetIndex)
      .filter((o) => sourceIds.has(o.id)).length;
    const img = createImageObject(bitmap.dataUrl, bitmap.width, bitmap.height, bitmap.mime, {
      id: newId('img'),
      transform: translate(bitmap.x, bitmap.y),
      fill: null,
      stroke: null,
      opacity: 1,
      blur: 0,
      name: 'Radial Glow',
    });
    for (const id of sourceIds) removeObject(this.doc, id);
    const insertAt = clamp(targetIndex - removedBefore, 0, layer.objects.length);
    layer.objects.splice(insertAt, 0, img);
    this.doc.activeLayerId = layer.id;
    this.selection = new Set([img.id]);
    this.nodeState = { objectId: null, selected: new Set() };
    this.activeTool = 'select';
    this.checkpoint('Radial Glow');
    this.renderAll();
    this.toast('Created radial glow bitmap object.');
  }

  private alignSelected(mode: 'left' | 'centerH' | 'right' | 'top' | 'middleV' | 'bottom'): void {
    const selected = this.selectedObjectsAll().filter((o) => {
      const loc = locateObject(this.doc, o.id);
      return loc && !loc.layer.locked;
    });
    if (selected.length === 0) return;
    let reference: Bounds | null;
    if (this.alignRelative === 'page') {
      reference = { minX: 0, minY: 0, maxX: this.doc.width, maxY: this.doc.height };
    } else {
      if (selected.length < 2) {
        this.toast('Select two or more objects or align relative to the page.');
        return;
      }
      reference = getSelectionWorldBounds(this.doc, selected.map((o) => o.id));
    }
    if (!reference) return;
    let changed = false;
    for (const obj of selected) {
      const b = getObjectWorldBounds(obj, true);
      let dx = 0;
      let dy = 0;
      if (mode === 'left') dx = reference.minX - b.minX;
      else if (mode === 'centerH') dx = (reference.minX + reference.maxX) / 2 - (b.minX + b.maxX) / 2;
      else if (mode === 'right') dx = reference.maxX - b.maxX;
      else if (mode === 'top') dy = reference.minY - b.minY;
      else if (mode === 'middleV') dy = (reference.minY + reference.maxY) / 2 - (b.minY + b.maxY) / 2;
      else if (mode === 'bottom') dy = reference.maxY - b.maxY;
      if (Math.abs(dx) > 1e-9 || Math.abs(dy) > 1e-9) {
        obj.transform = multiply(translate(dx, dy), obj.transform);
        changed = true;
      }
    }
    if (changed) {
      this.checkpoint('Align');
      this.renderAll();
    }
  }

  // ---------------------------------------------------------------------------
  // Layers (object/path list in stacking order)
  // ---------------------------------------------------------------------------

  private allObjectsInZOrder(): SceneObject[] {
    const objects: SceneObject[] = [];
    for (const layer of this.doc.layers) {
      for (const obj of layer.objects) objects.push(obj);
    }
    return objects;
  }

  /** Reassigns objects to layers in global bottom→top order while keeping layer sizes. */
  private applyGlobalObjectOrder(ordered: SceneObject[]): void {
    let index = 0;
    for (const layer of this.doc.layers) {
      const count = layer.objects.length;
      layer.objects = ordered.slice(index, index + count);
      index += count;
    }
  }

  private objectDisplayName(obj: SceneObject): string {
    if (obj.name && obj.name.trim()) return obj.name;
    if (obj.kind === 'text') {
      const text = obj.text.replace(/\s+/g, ' ').trim();
      if (!text) return 'Text';
      return `Text: ${text.length > 28 ? `${text.slice(0, 28)}…` : text}`;
    }
    if (obj.kind === 'image') return 'Image';
    return obj.path.length > 1 ? 'Compound Path' : 'Path';
  }

  private syncLayerSelectionClasses(): void {
    this.els.layersBody.querySelectorAll<HTMLElement>('.object-row').forEach((row) => {
      row.classList.toggle('active', this.selection.has(row.dataset.objectId ?? ''));
    });
  }

  private moveSelectedObjects(direction: 'up' | 'down' | 'top' | 'bottom'): void {
    const ordered = this.allObjectsInZOrder();
    const movable = new Set<string>();
    for (const id of this.selection) {
      const loc = locateObject(this.doc, id);
      if (loc && !loc.layer.locked) movable.add(id);
    }
    if (movable.size === 0) return;
    const isSelected = (obj: SceneObject): boolean => movable.has(obj.id);
    let next: SceneObject[];
    if (direction === 'up') {
      next = ordered.slice();
      for (let i = next.length - 2; i >= 0; i -= 1) {
        if (isSelected(next[i]) && !isSelected(next[i + 1])) {
          [next[i], next[i + 1]] = [next[i + 1], next[i]];
        }
      }
    } else if (direction === 'down') {
      next = ordered.slice();
      for (let i = 1; i < next.length; i += 1) {
        if (isSelected(next[i]) && !isSelected(next[i - 1])) {
          [next[i], next[i - 1]] = [next[i - 1], next[i]];
        }
      }
    } else if (direction === 'top') {
      next = [...ordered.filter((o) => !isSelected(o)), ...ordered.filter(isSelected)];
    } else {
      next = [...ordered.filter(isSelected), ...ordered.filter((o) => !isSelected(o))];
    }
    if (next.every((obj, i) => obj === ordered[i])) return;
    this.applyGlobalObjectOrder(next);
    const label =
      direction === 'up'
        ? 'Move Up'
        : direction === 'down'
          ? 'Move Down'
          : direction === 'top'
            ? 'Move to Top'
            : 'Move to Bottom';
    this.checkpoint(label);
    this.renderAll();
  }

  private handleObjectDrop(draggedId: string, targetId: string, above: boolean): void {
    if (draggedId === targetId) return;
    const selectedIds = this.selection.has(draggedId)
      ? new Set(this.selection)
      : new Set([draggedId]);
    if (selectedIds.has(targetId)) return;
    const ordered = this.allObjectsInZOrder();
    const movable = new Set<string>();
    for (const id of selectedIds) {
      const loc = locateObject(this.doc, id);
      if (loc && !loc.layer.locked) movable.add(id);
    }
    if (movable.size === 0) return;
    const dragged = ordered.filter((o) => movable.has(o.id));
    const others = ordered.filter((o) => !movable.has(o.id));
    const targetIndex = others.findIndex((o) => o.id === targetId);
    if (targetIndex < 0) return;
    others.splice(targetIndex + (above ? 1 : 0), 0, ...dragged);
    this.applyGlobalObjectOrder(others);
    this.checkpoint('Reorder');
    this.renderAll();
  }

  private renderLayers(): void {
    const list = make('div', 'layers-list');
    const ordered = this.allObjectsInZOrder();
    if (ordered.length === 0) {
      list.append(make('div', 'empty-state', 'No objects yet. Draw a shape or place text.'));
    }
    for (let i = ordered.length - 1; i >= 0; i -= 1) {
      const obj = ordered[i];
      const loc = locateObject(this.doc, obj.id);
      const row = make('div', `object-row${this.selection.has(obj.id) ? ' active' : ''}`);
      row.dataset.objectId = obj.id;
      row.draggable = true;

      const grip = make('span', 'object-grip', '⋮⋮');
      grip.title = 'Drag to reorder';
      const icon = make('span', 'object-kind-icon');
      const iconName =
        obj.kind === 'text' ? 'text_fields' : obj.kind === 'image' ? 'image' : 'polyline';
      icon.innerHTML = iconMarkup(iconName);
      const name = make('span', 'object-name', this.objectDisplayName(obj));
      name.title = loc?.layer.locked ? 'Layer is locked' : 'Click to select · Shift-click to add/remove · Drag to reorder';
      if (loc?.layer.locked) row.classList.add('locked');
      row.append(grip, icon, name);

      row.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        const additive = e.shiftKey || e.ctrlKey || e.metaKey;
        if (additive) {
          if (this.selection.has(obj.id)) this.selection.delete(obj.id);
          else this.selection.add(obj.id);
        } else {
          this.selection = new Set([obj.id]);
        }
        const objLoc = locateObject(this.doc, obj.id);
        if (objLoc) this.doc.activeLayerId = objLoc.layer.id;
        if (this.activeTool === 'node') {
          this.nodeState = {
            objectId: this.selection.size === 1 && obj.kind === 'path' ? obj.id : null,
            selected: new Set(),
          };
        }
        this.syncLayerSelectionClasses();
        this.renderCanvasOnly();
        this.renderProperties();
        this.renderTextPanel();
        this.renderActions();
        this.renderAlign();
        this.renderToolOptions();
      });

      row.addEventListener('dragstart', (e) => {
        if (!this.selection.has(obj.id)) {
          this.selection = new Set([obj.id]);
          if (loc) this.doc.activeLayerId = loc.layer.id;
          this.syncLayerSelectionClasses();
        }
        this.layerDragObjectId = obj.id;
        row.classList.add('dragging');
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', obj.id);
        }
      });
      row.addEventListener('dragover', (e) => {
        if (!this.layerDragObjectId) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
        const rect = row.getBoundingClientRect();
        const above = e.clientY < rect.top + rect.height / 2;
        this.els.layersBody
          .querySelectorAll<HTMLElement>('.object-row')
          .forEach((el) => {
            if (el === row) return;
            el.classList.remove('drop-before', 'drop-after');
          });
        row.classList.toggle('drop-before', above);
        row.classList.toggle('drop-after', !above);
      });
      row.addEventListener('dragleave', (e) => {
        if (e.relatedTarget instanceof Node && row.contains(e.relatedTarget)) return;
        row.classList.remove('drop-before', 'drop-after');
      });
      row.addEventListener('drop', (e) => {
        e.preventDefault();
        const rect = row.getBoundingClientRect();
        const above = e.clientY < rect.top + rect.height / 2;
        this.els.layersBody
          .querySelectorAll<HTMLElement>('.object-row')
          .forEach((el) => el.classList.remove('drop-before', 'drop-after'));
        const draggedId = this.layerDragObjectId;
        this.layerDragObjectId = null;
        if (!draggedId) return;
        this.handleObjectDrop(draggedId, obj.id, above);
      });
      row.addEventListener('dragend', () => {
        this.layerDragObjectId = null;
        this.els.layersBody
          .querySelectorAll<HTMLElement>('.object-row')
          .forEach((el) => el.classList.remove('drop-before', 'drop-after', 'dragging'));
      });

      list.append(row);
    }
    this.els.layersBody.replaceChildren(list);
  }

  // ---------------------------------------------------------------------------
  // Properties panel
  // ---------------------------------------------------------------------------

  private syncLastTextFontFrom(obj: TextObject): void {
    this.lastTextFont = {
      fontFamily: obj.fontFamily,
      fontWeight: obj.fontWeight,
      fontStyle: obj.fontStyle,
      fontSize: obj.fontSize,
      lineHeight: obj.lineHeight,
      letterSpacing: obj.letterSpacing,
      fontId: obj.fontId,
    };
  }

  private renderProperties(): void {
    const body = this.els.propertiesBody;
    body.textContent = '';
    if (this.warpSession) {
      body.append(
        make(
          'div',
          'empty-state',
          'Warp editing in progress. Drag handles on the canvas, then Apply or Cancel in the toolbar above the canvas.',
        ),
      );
      return;
    }
    if (this.selection.size === 0) {
      body.append(
        make(
          'div',
          'empty-state',
          'Nothing selected. Use the tools on the left to draw shapes or place text, or click an object on the canvas.',
        ),
      );
      return;
    }
    const objs = this.selectedObjectsAll();
    if (objs.length > 1) {
      body.append(make('div', 'text-meta', `${objs.length} objects selected`));
      this.appendOpacityAndBlur(body, objs);
      body.append(
        make(
          'div',
          'hint-text',
          'Select a single object to edit its fill, stroke, text, or image properties.',
        ),
      );
      return;
    }
    const obj = objs[0];
    if (obj.kind === 'image') {
      body.append(make('div', 'text-meta', `Image · ${Math.round(obj.width)} × ${Math.round(obj.height)} px`));
      if (obj.clipPath) {
        const group = make('div', 'prop-group');
        group.append(make('div', 'hint-text', 'This image is masked by a path.'));
        const unmaskBtn = make('button', 'btn btn-danger btn-small');
        unmaskBtn.innerHTML = `${iconMarkup('layers_clear')}<span>Unmask</span>`;
        unmaskBtn.addEventListener('click', () => this.unmaskImage(obj));
        group.append(unmaskBtn);
        body.append(group);
      }
      this.appendOpacityAndBlur(body, [obj]);
      return;
    }

    if (obj.kind === 'text') {
      body.append(make('div', 'text-meta', 'Text object'));
      const editBtn = make('button', 'btn btn-small');
      editBtn.innerHTML = `${iconMarkup('text_fields')}<span>Edit text, font &amp; spacing</span>`;
      editBtn.addEventListener('click', () => this.setSidebarTab('text'));
      body.append(editBtn);
    } else {
      body.append(make('div', 'text-meta', `Path · ${obj.path.length} subpath(s)`));
    }

    const tabs = make('div', 'paint-tabs');
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-label', 'Fill and stroke');
    const tabDefs: Array<[typeof this.activePaintTab, string]> = [
      ['fill', 'Fill'],
      ['strokePaint', 'Stroke fill'],
      ['strokeStyle', 'Stroke style'],
    ];
    for (const [tab, label] of tabDefs) {
      const btn = make('button', `paint-tab${this.activePaintTab === tab ? ' active' : ''}`, label);
      btn.type = 'button';
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', String(this.activePaintTab === tab));
      btn.addEventListener('click', () => {
        this.activePaintTab = tab;
        this.renderProperties();
      });
      tabs.append(btn);
    }
    body.append(tabs);

    const paintPanel = make('div', 'paint-tab-panel');
    if (this.activePaintTab === 'fill') {
      this.buildPaintTab(paintPanel, obj, 'fill', obj.fill, defaultFillColor());
      if (obj.kind === 'path') {
        const ruleRow = make('div', 'field-row');
        const ruleLabel = make('label', '', 'Fill rule');
        const ruleSelect = make('select');
        for (const rule of ['nonzero', 'evenodd']) {
          const option = make('option');
          option.value = rule;
          option.textContent = rule;
          ruleSelect.append(option);
        }
        ruleSelect.value = obj.fillRule;
        ruleSelect.addEventListener('change', () => {
          obj.fillRule = ruleSelect.value === 'evenodd' ? 'evenodd' : 'nonzero';
          this.checkpoint('Fill Rule');
          this.renderCanvasOnly();
        });
        ruleRow.append(ruleLabel, ruleSelect);
        paintPanel.append(ruleRow);
      }
    } else if (this.activePaintTab === 'strokePaint') {
      this.buildPaintTab(paintPanel, obj, 'stroke', obj.stroke?.paint ?? null, defaultFillColor());
    } else {
      this.buildStrokeStyleTab(paintPanel, obj);
    }
    body.append(paintPanel);
    this.appendOpacityAndBlur(body, [obj]);
  }

  private buildPaintTab(
    parent: HTMLElement,
    obj: SceneObject,
    kind: 'fill' | 'stroke',
    paint: Paint | null,
    fallbackColor: HSVColor,
  ): void {
    const getPaint = (): Paint | null => (kind === 'fill' ? obj.fill : obj.stroke?.paint ?? null);
    const typeRow = make('div', 'paint-type-row');
    const previewEls = new Map<'solid' | 'linear' | 'radial', HTMLSpanElement>();
    const types: Array<'none' | 'solid' | 'linear' | 'radial'> = [
      'none',
      'solid',
      'linear',
      'radial',
    ];
    const titles: Record<typeof types[number], string> = {
      none: 'No paint',
      solid: 'Solid color',
      linear: 'Linear gradient',
      radial: 'Radial gradient',
    };
    const currentType = this.paintType(paint);
    for (const type of types) {
      const btn = make('button', `paint-type-btn${type === currentType ? ' active' : ''}`);
      btn.type = 'button';
      btn.dataset.paintType = type;
      btn.title = titles[type];
      btn.setAttribute('aria-label', titles[type]);
      btn.setAttribute('aria-pressed', String(type === currentType));
      if (type === 'none') {
        const icon = make('span', 'mi mi-close');
        icon.setAttribute('aria-hidden', 'true');
        btn.append(icon);
      } else {
        const preview = make('span', 'paint-type-preview');
        btn.append(preview);
        previewEls.set(type, preview);
      }
      btn.addEventListener('click', () => this.setPaintType(obj, kind, type));
      typeRow.append(btn);
    }
    parent.append(typeRow);

    const activeStop = this.activeGradientStop[kind];
    const stopSwatches: Array<HTMLSpanElement | null> = [null, null];
    if (paint && paint.type !== 'solid') {
      const stopRow = make('div', 'gradient-stop-row');
      for (const stopIndex of [0, 1] as const) {
        const btn = make(
          'button',
          `gradient-stop-btn${activeStop === stopIndex ? ' active' : ''}`,
        );
        btn.type = 'button';
        btn.title = `Edit gradient stop ${stopIndex + 1}`;
        const swatch = make('span', 'gradient-stop-swatch');
        stopSwatches[stopIndex] = swatch;
        btn.append(swatch, make('span', '', `Stop ${stopIndex + 1}`));
        btn.addEventListener('click', () => {
          this.activeGradientStop[kind] = stopIndex;
          this.renderProperties();
        });
        stopRow.append(btn);
      }
      parent.append(stopRow);
    }

    const refreshPreviews = (): void => {
      const livePaint = getPaint();
      for (const [type, preview] of previewEls) {
        const candidate = this.paintForType(livePaint, type, fallbackColor);
        preview.style.background = this.paintPreviewCss(candidate);
      }
      if (livePaint && livePaint.type !== 'solid') {
        for (const stopIndex of [0, 1] as const) {
          const swatch = stopSwatches[stopIndex];
          if (swatch) {
            swatch.style.setProperty(
              '--swatch-color',
              hsvToCss(livePaint.stops[stopIndex].color),
            );
          }
        }
      }
    };
    refreshPreviews();

    const activeColor = paint
      ? paint.type === 'solid'
        ? paint.color
        : paint.stops[activeStop].color
      : fallbackColor;
    const liveLabel = kind === 'fill' ? 'Change Fill' : 'Change Stroke';
    const picker = new HsvPicker();
    picker.mount(parent, activeColor, {
      disabled: paint === null,
      onChange: (color) => {
        const livePaint = getPaint();
        if (!livePaint) return;
        if (livePaint.type === 'solid') {
          livePaint.color = color;
        } else {
          livePaint.stops[this.activeGradientStop[kind]].color = color;
        }
        refreshPreviews();
        this.markLive(liveLabel);
      },
      onCommit: () => this.commitLiveEdit(),
    });

    if (paint && paint.type === 'linear') {
      const angleSlider = new NiceSlider({
        min: 0,
        max: 360,
        step: 1,
        value: paint.angle,
        ariaLabel: 'Gradient angle',
        trackBackground: 'linear-gradient(to right, #2e353c, #9aa1a9)',
        onInput: (value) => {
          const livePaint = getPaint();
          if (!livePaint || livePaint.type !== 'linear') return;
          livePaint.angle = value;
          refreshPreviews();
          this.markLive(kind === 'fill' ? 'Change Fill Gradient' : 'Change Stroke Gradient');
        },
        onCommit: () => this.commitLiveEdit(),
      });
      parent.append(this.fieldRow('Angle (°)', angleSlider.element));
    }
  }

  private paintPreviewCss(paint: Paint | null): string {
    if (!paint) return 'transparent';
    if (paint.type === 'solid') return hsvToCss(paint.color);
    const stops = paint.stops
      .map((stop) => `${hsvToCss(stop.color)} ${Math.round(stop.offset * 100)}%`)
      .join(', ');
    if (paint.type === 'linear') {
      return `linear-gradient(${paint.angle + 90}deg, ${stops})`;
    }
    return `radial-gradient(circle at 50% 50%, ${stops})`;
  }

  private setPaintType(
    obj: SceneObject,
    kind: 'fill' | 'stroke',
    newType: 'none' | 'solid' | 'linear' | 'radial',
  ): void {
    if (kind === 'fill') {
      obj.fill = this.paintForType(obj.fill, newType, defaultFillColor());
    } else if (newType === 'none') {
      obj.stroke = null;
    } else {
      const fallback = obj.stroke?.paint ?? null;
      const newPaint = this.paintForType(fallback, newType, defaultFillColor());
      if (!newPaint) {
        obj.stroke = null;
      } else if (obj.stroke) {
        obj.stroke.paint = newPaint;
      } else {
        obj.stroke = defaultStroke(newPaint);
      }
    }
    this.checkpoint(kind === 'fill' ? 'Change Fill' : 'Change Stroke');
    this.renderAll();
  }

  private buildStrokeStyleTab(parent: HTMLElement, obj: SceneObject): void {
    if (!obj.stroke) {
      parent.append(
        make(
          'div',
          'empty-state',
          'No stroke. Choose a paint type in the Stroke fill tab to add a stroke.',
        ),
      );
      return;
    }
    const stroke = obj.stroke;
    const widthSlider = new NiceSlider({
      min: 0,
      max: 500,
      step: 0.5,
      digits: 1,
      value: stroke.width,
      ariaLabel: 'Stroke width',
      trackBackground: 'linear-gradient(to right, rgba(255,255,255,0.08), rgba(75,188,81,0.75))',
      onInput: (value) => {
        if (obj.stroke) obj.stroke.width = value;
        this.markLive('Change Stroke Width');
      },
      onCommit: () => this.commitLiveEdit(),
    });
    parent.append(this.fieldRow('Width (px)', widthSlider.element));

    const joinRow = make('div', 'field-row');
    const joinLabel = make('label', '', 'Join');
    const joinSelect = make('select');
    for (const [value, text] of [
      ['miter', 'Sharp (miter)'],
      ['round', 'Rounded'],
      ['bevel', 'Bevel'],
    ] as Array<[StrokeJoin, string]>) {
      const option = make('option');
      option.value = value;
      option.textContent = text;
      joinSelect.append(option);
    }
    joinSelect.value = stroke.join;
    joinSelect.addEventListener('change', () => {
      if (obj.stroke) obj.stroke.join = joinSelect.value as StrokeJoin;
      this.checkpoint('Change Stroke Style');
      this.renderCanvasOnly();
    });
    joinRow.append(joinLabel, joinSelect);
    parent.append(joinRow);

    const capRow = make('div', 'field-row');
    const capLabel = make('label', '', 'Cap');
    const capSelect = make('select');
    for (const [value, text] of [
      ['butt', 'Butt'],
      ['round', 'Rounded'],
      ['square', 'Square'],
    ] as Array<[StrokeCap, string]>) {
      const option = make('option');
      option.value = value;
      option.textContent = text;
      capSelect.append(option);
    }
    capSelect.value = stroke.cap;
    capSelect.addEventListener('change', () => {
      if (obj.stroke) obj.stroke.cap = capSelect.value as StrokeCap;
      this.checkpoint('Change Stroke Style');
      this.renderCanvasOnly();
    });
    capRow.append(capLabel, capSelect);
    parent.append(capRow);
  }

  private populateFontStyleSelect(select: HTMLSelectElement, obj: TextObject): void {
    select.textContent = '';
    const familyEntries = getFontsByFamily(obj.fontFamily);
    const currentEntry = findFontEntryForText(obj);
    if (familyEntries.length > 0) {
      for (const entry of familyEntries) {
        const option = make('option');
        option.value = `entry:${entry.id}`;
        option.textContent =
          entry.source === 'upload'
            ? `${entry.styleName} (${entry.originalFamily})`
            : entry.styleName;
        select.append(option);
      }
      if (currentEntry && familyEntries.some((e) => e.id === currentEntry.id)) {
        select.value = `entry:${currentEntry.id}`;
      }
    } else {
      const stdOptions: Array<{ value: string; label: string }> = [
        { value: 'std:400:normal', label: 'Regular' },
        { value: 'std:700:normal', label: 'Bold' },
        { value: 'std:400:italic', label: 'Italic' },
        { value: 'std:700:italic', label: 'Bold Italic' },
      ];
      const currentValue = `std:${obj.fontWeight}:${obj.fontStyle}`;
      if (!stdOptions.some((o) => o.value === currentValue)) {
        stdOptions.push({
          value: currentValue,
          label: `${obj.fontWeight}${obj.fontStyle === 'italic' ? ' Italic' : ''}`,
        });
      }
      for (const o of stdOptions) {
        const option = make('option');
        option.value = o.value;
        option.textContent = o.label;
        select.append(option);
      }
      select.value = currentValue;
    }
  }

  private appendSystemFontSetting(parent: HTMLElement): void {
    if (!isChromiumBrowser() || !hasLocalFontAccess()) return;
    const group = make('div', 'prop-group');
    group.append(make('div', 'prop-title', 'System fonts'));
    const label = make('label', 'check-row');
    const checkbox = make('input');
    checkbox.type = 'checkbox';
    checkbox.checked = this.autoLoadSystemFonts;
    checkbox.addEventListener('change', () => {
      this.autoLoadSystemFonts = checkbox.checked;
      this.writeAutoLoadSystemFonts(checkbox.checked);
      if (checkbox.checked && hasLocalFontAccess() && !hasLoadedSystemFonts()) {
        void this.loadFonts(true, false);
      }
    });
    label.append(checkbox, make('span', '', 'Always load system fonts when opening 3D Text Maker'));
    group.append(label);
    group.append(
      make(
        'div',
        'hint-text',
        'Uses the Local Font Access permission prompt. Chromium browsers only.',
      ),
    );
    parent.append(group);
  }

  private renderTextPanel(): void {
    this.fontListObserver?.disconnect();
    this.fontListObserver = null;
    const body = this.els.textBody;
    body.textContent = '';
    this.appendSystemFontSetting(body);
    const selected = this.selectedObjectsAll();
    const textObjects = selected.filter((o): o is TextObject => o.kind === 'text');
    if (textObjects.length === 0) {
      body.append(make('div', 'empty-state', 'No text selected'));
      return;
    }
    if (textObjects.length > 1) {
      body.append(
        make(
          'div',
          'empty-state',
          `${textObjects.length} text objects selected. Select one text object to edit its font and spacing.`,
        ),
      );
      return;
    }
    const obj = textObjects[0];
    this.syncLastTextFontFrom(obj);

    // Section: Text
    const textGroup = make('div', 'prop-group');
    textGroup.append(make('div', 'prop-title', 'Text'));
    const textArea = make('textarea');
    textArea.rows = 3;
    textArea.value = obj.text;
    textArea.dataset.textEditor = '1';
    textArea.spellcheck = false;
    textArea.title = 'Text content';
    textArea.addEventListener('input', () => {
      if (obj.text !== textArea.value) {
        obj.text = textArea.value;
        this.markLive('Edit Text');
      }
    });
    textArea.addEventListener('change', () => this.commitLiveEdit());
    textGroup.append(this.fieldRow('Content', textArea));
    body.append(textGroup);

    // Section: Font
    const fontGroup = make('div', 'prop-group');
    fontGroup.append(make('div', 'prop-title', 'Font'));

    const searchWrap = make('div', 'font-search');
    searchWrap.innerHTML = iconMarkup('search');
    const searchInput = make('input');
    searchInput.type = 'search';
    searchInput.placeholder = 'Search fonts…';
    searchInput.spellcheck = false;
    searchInput.autocomplete = 'off';
    searchInput.setAttribute('aria-label', 'Search fonts');
    searchWrap.append(searchInput);
    fontGroup.append(searchWrap);

    const listEl = make('div', 'font-list');
    listEl.setAttribute('role', 'listbox');
    listEl.setAttribute('aria-label', 'Fonts');
    listEl.style.height = `${this.fontListHeight}px`;
    listEl.title = 'Drag the lower-right corner to resize the font list';
    fontGroup.append(listEl);
    const listObserver = new ResizeObserver(() => {
      const height = listEl.getBoundingClientRect().height;
      if (height >= 60) this.fontListHeight = Math.round(height);
    });
    listObserver.observe(listEl);
    this.fontListObserver = listObserver;

    const styleSelect = make('select');
    styleSelect.title = 'Font style';
    this.populateFontStyleSelect(styleSelect, obj);
    styleSelect.addEventListener('change', () => {
      const value = styleSelect.value;
      if (value.startsWith('entry:')) {
        const entry = getFontEntry(value.slice('entry:'.length));
        if (entry) {
          obj.fontId = entry.id;
          obj.fontFamily = entry.family;
          obj.fontWeight = entry.weight;
          obj.fontStyle = entry.italic ? 'italic' : 'normal';
        }
      } else if (value.startsWith('std:')) {
        const [, weightStr, stylePart] = value.split(':');
        obj.fontId = null;
        obj.fontWeight = Number(weightStr) || 400;
        obj.fontStyle = stylePart === 'italic' ? 'italic' : 'normal';
      }
      this.syncLastTextFontFrom(obj);
      this.checkpoint('Change Font');
      this.renderCanvasOnly();
      this.renderProperties();
    });
    fontGroup.append(this.fieldRow('Style', styleSelect));

    const genericFamilies = ['sans-serif', 'serif', 'monospace', 'cursive', 'system-ui'];

    interface FontChoice {
      family: string;
      label: string;
      meta: string;
      custom?: boolean;
    }

    const getChoices = (): FontChoice[] => {
      const choices: FontChoice[] = genericFamilies.map((family) => ({
        family,
        label: family,
        meta: 'CSS',
      }));
      for (const family of getUniqueFamilies()) {
        if (genericFamilies.includes(family.toLowerCase())) continue;
        const entries = getFontsByFamily(family);
        const uploadEntry = entries.find((e) => e.source === 'upload');
        choices.push({
          family,
          label: uploadEntry ? uploadEntry.originalFamily : family,
          meta: uploadEntry ? 'Uploaded' : entries.length > 1 ? `${entries.length} styles` : '',
        });
      }
      return choices;
    };

    const familyMatches = (a: string, b: string): boolean =>
      a.trim().toLowerCase() === b.trim().toLowerCase();

    let allChoices = getChoices();
    let filteredChoices: FontChoice[] = [];
    let activeIndex = 0;

    const applyChoice = (choice: FontChoice): void => {
      const before = `${obj.fontFamily}|${obj.fontId}|${obj.fontWeight}|${obj.fontStyle}`;
      if (choice.custom) {
        obj.fontFamily = choice.family;
        obj.fontId = null;
      } else {
        obj.fontFamily = choice.family;
        obj.fontId = null;
        const matches = getFontsByFamily(choice.family);
        if (matches.length > 0) {
          const best = findFontEntryForText({
            fontId: null,
            fontFamily: choice.family,
            fontWeight: obj.fontWeight,
            fontStyle: obj.fontStyle,
          });
          if (best) {
            obj.fontId = best.id;
            obj.fontFamily = best.family;
            obj.fontWeight = best.weight;
            obj.fontStyle = best.italic ? 'italic' : 'normal';
          }
        }
      }
      const after = `${obj.fontFamily}|${obj.fontId}|${obj.fontWeight}|${obj.fontStyle}`;
      if (after === before) return;
      this.syncLastTextFontFrom(obj);
      this.checkpoint('Change Font');
      this.renderCanvasOnly();
      this.renderProperties();
      this.populateFontStyleSelect(styleSelect, obj);
    };

    const computeFiltered = (): void => {
      allChoices = getChoices();
      const query = searchInput.value.trim();
      const byFamily = new Map(allChoices.map((c) => [c.family, c] as const));
      const matched = fuzzyFilterFonts(query, allChoices.map((c) => c.family));
      filteredChoices = matched
        .map((family) => byFamily.get(family))
        .filter((c): c is FontChoice => Boolean(c));
      if (query && !allChoices.some((c) => familyMatches(c.family, query))) {
        filteredChoices.push({
          family: query,
          label: `Use “${query}”`,
          meta: 'Custom',
          custom: true,
        });
      }
    };

    const scrollActive = (): void => {
      const active = listEl.querySelector<HTMLElement>('.font-item.active');
      if (active) active.scrollIntoView({ block: 'nearest' });
    };

    const renderList = (): void => {
      activeIndex = Math.max(0, Math.min(activeIndex, Math.max(0, filteredChoices.length - 1)));
      listEl.replaceChildren();
      if (filteredChoices.length === 0) {
        listEl.append(make('div', 'font-empty', 'No fonts match.'));
        return;
      }
      filteredChoices.forEach((choice, idx) => {
        const item = make('button', 'font-item');
        item.type = 'button';
        item.setAttribute('role', 'option');
        const selected = !choice.custom && familyMatches(obj.fontFamily, choice.family);
        item.setAttribute('aria-selected', String(selected));
        item.style.fontFamily = cssFontFamily(choice.family);
        if (idx === activeIndex) item.classList.add('active');
        if (selected) item.classList.add('selected');
        item.append(make('span', 'font-item-name', choice.label));
        if (choice.meta) item.append(make('span', 'font-item-meta', choice.meta));
        item.title = choice.custom
          ? `Use custom font family “${choice.family}”`
          : `Set font to ${choice.label}`;
        item.addEventListener('mousedown', (e) => e.preventDefault());
        item.addEventListener('click', () => {
          activeIndex = idx;
          applyChoice(choice);
          renderList();
          scrollActive();
          searchInput.focus();
        });
        listEl.append(item);
      });
    };

    computeFiltered();
    const currentIndex = filteredChoices.findIndex(
      (c) => !c.custom && familyMatches(obj.fontFamily, c.family),
    );
    activeIndex = currentIndex >= 0 ? currentIndex : 0;
    renderList();

    searchInput.addEventListener('input', () => {
      computeFiltered();
      activeIndex = 0;
      renderList();
    });
    searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (filteredChoices.length === 0) return;
        const dir = e.key === 'ArrowDown' ? 1 : -1;
        activeIndex =
          (activeIndex + dir + filteredChoices.length) % filteredChoices.length;
        const choice = filteredChoices[activeIndex];
        if (choice) applyChoice(choice);
        renderList();
        scrollActive();
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        const choice = filteredChoices[activeIndex];
        if (choice) {
          applyChoice(choice);
          renderList();
          scrollActive();
        }
        return;
      }
      if (e.key === 'Escape') {
        if (searchInput.value) {
          e.preventDefault();
          e.stopPropagation();
          searchInput.value = '';
          computeFiltered();
          activeIndex = 0;
          renderList();
        } else {
          searchInput.blur();
        }
      }
    });

    const fontBtnRow = make('div', 'btn-row');
    const loadBtn = make('button', 'btn btn-small');
    loadBtn.innerHTML = `${iconMarkup('font_download')}<span>${hasLoadedSystemFonts() ? 'System fonts loaded' : 'Load system fonts'}</span>`;
    loadBtn.disabled = hasLoadedSystemFonts() || !hasLocalFontAccess();
    loadBtn.title = hasLocalFontAccess()
      ? 'Load installed fonts from this computer (Chrome / Edge permission prompt)'
      : 'Local Font Access is only available in Chrome / Edge. Type a custom font name or upload a font file.';
    loadBtn.addEventListener('click', () => void this.loadFonts());
    const uploadBtn = make('button', 'btn btn-small');
    uploadBtn.innerHTML = `${iconMarkup('upload_file')}<span>Upload font…</span>`;
    uploadBtn.title = 'Load a .ttf, .otf, or .woff font file';
    uploadBtn.addEventListener('click', () => this.els.fontFileInput.click());
    fontBtnRow.append(loadBtn, uploadBtn);
    fontGroup.append(fontBtnRow);
    fontGroup.append(
      make(
        'div',
        'hint-text',
        hasLoadedSystemFonts()
          ? 'Type to filter · ↑↓ to preview · Enter or click to apply. Drag the list corner to resize. Font can be swapped any time before converting to path.'
          : 'Type to filter · ↑↓ to preview · Enter or click to apply. Drag the list corner to resize. Load system fonts or upload a file to add fonts; press Enter on a typed name to use a custom installed font.',
      ),
    );
    body.append(fontGroup);

    // Section: Spacing
    const spacingGroup = make('div', 'prop-group');
    spacingGroup.append(make('div', 'prop-title', 'Spacing'));
    const sizeInput = this.createLiveNumberInput(
      obj.fontSize,
      1,
      1000,
      1,
      (v) => {
        obj.fontSize = v;
        this.syncLastTextFontFrom(obj);
      },
      'Change Font Size',
    );
    spacingGroup.append(this.fieldRow('Font size', sizeInput));
    const lineHeightInput = this.createLiveNumberInput(
      obj.lineHeight,
      0.5,
      5,
      0.05,
      (v) => {
        obj.lineHeight = v;
        this.syncLastTextFontFrom(obj);
      },
      'Change Line Height',
    );
    spacingGroup.append(this.fieldRow('Line height', lineHeightInput));
    const letterInput = this.createLiveNumberInput(
      obj.letterSpacing,
      -50,
      200,
      0.5,
      (v) => {
        obj.letterSpacing = v;
        this.syncLastTextFontFrom(obj);
      },
      'Change Letter Spacing',
    );
    spacingGroup.append(this.fieldRow('Letter spacing', letterInput));
    body.append(spacingGroup);
  }

  private fieldRow(labelText: string, control: HTMLElement): HTMLDivElement {
    const row = make('div', 'field-row');
    const label = make('label', '', labelText);
    row.append(label, control);
    return row;
  }

  private createLiveNumberInput(
    value: number,
    min: number,
    max: number,
    step: number,
    onInput: (v: number) => void,
    liveLabel: string,
  ): HTMLInputElement {
    const input = make('input');
    input.type = 'number';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = String(value);
    input.addEventListener('input', () => {
      const parsed = Number(input.value);
      if (!Number.isFinite(parsed)) return;
      const v = clamp(parsed, min, max);
      onInput(v);
      this.markLive(liveLabel);
    });
    input.addEventListener('change', () => this.commitLiveEdit());
    return input;
  }

  private appendOpacityAndBlur(body: HTMLDivElement, objs: SceneObject[]): void {
    const group = make('div', 'prop-group');
    group.append(make('div', 'prop-title', 'Object'));

    const first = objs[0];
    const opacitySlider = new NiceSlider({
      min: 0,
      max: 100,
      step: 1,
      value: Math.round(first.opacity * 100),
      ariaLabel: 'Opacity',
      trackBackground: 'linear-gradient(to right, rgba(255,255,255,0.08), rgba(75,188,81,0.85))',
      onInput: (value) => {
        const opacity = clamp(value / 100, 0, 1);
        for (const obj of objs) obj.opacity = opacity;
        this.markLive('Change Opacity');
      },
      onCommit: () => this.commitLiveEdit(),
    });
    group.append(this.fieldRow('Opacity', opacitySlider.element));

    const blurSlider = new NiceSlider({
      min: 0,
      max: 500,
      step: 1,
      value: Math.round(first.blur),
      ariaLabel: 'Blur',
      trackBackground: 'linear-gradient(to right, rgba(255,255,255,0.08), rgba(75,188,81,0.75))',
      onInput: (value) => {
        for (const obj of objs) obj.blur = value;
        this.markLive('Change Blur');
      },
      onCommit: () => this.commitLiveEdit(),
    });
    group.append(this.fieldRow('Blur (px)', blurSlider.element));
    body.append(group);
  }

  private paintType(paint: Paint | null): 'none' | 'solid' | 'linear' | 'radial' {
    if (!paint) return 'none';
    return paint.type;
  }

  private paintForType(
    paint: Paint | null,
    type: 'none' | 'solid' | 'linear' | 'radial',
    fallbackColor: HSVColor,
  ): Paint | null {
    if (type === 'none') return null;
    if (type === 'solid') {
      if (paint?.type === 'solid') return paint;
      const color =
        paint?.type === 'linear' || paint?.type === 'radial'
          ? structuredClone(paint.stops[0].color)
          : { ...fallbackColor };
      return { type: 'solid', color };
    }
    if (paint?.type === type) return paint;
    if (paint?.type === 'linear' || paint?.type === 'radial') {
      return {
        type,
        stops: structuredClone(paint.stops),
        angle: paint.angle,
      };
    }
    return createGradientPaint(type, paint);
  }

  // ---------------------------------------------------------------------------
  // Actions / align panels
  // ---------------------------------------------------------------------------

  private renderActions(): void {
    const body = this.els.actionsBody;
    body.textContent = '';
    const selected = this.selectedObjectsAll();
    const paths = selected.filter((o): o is PathObject => o.kind === 'path');
    const allPaths = selected.length > 0 && paths.length === selected.length;
    const hasTextOrPath = selected.some((o) => o.kind === 'text' || o.kind === 'path');
    const busy = this.warpSession !== null;

    const addActionButton = (
      parent: HTMLElement,
      label: string,
      icon: string,
      title: string,
      disabled: boolean,
      onClick: () => void,
      kbd?: string[],
    ): HTMLButtonElement => {
      const btn = make('button', 'btn btn-small');
      btn.title = title;
      btn.disabled = disabled;
      const labelSpan = make('span', 'btn-label');
      labelSpan.innerHTML = `${iconMarkup(icon)}<span></span>`;
      (labelSpan.lastElementChild as HTMLElement).textContent = label;
      btn.append(labelSpan);
      if (kbd) {
        const keys = make('span', 'btn-kbd');
        for (const key of kbd) keys.append(make('kbd', '', key));
        btn.append(keys);
      }
      btn.addEventListener('click', onClick);
      parent.append(btn);
      return btn;
    };

    const convertRow = make('div', 'btn-column');
    addActionButton(
      convertRow,
      'Object to Path',
      'polyline',
      'Convert text to path outlines (shapes are already paths) — F',
      busy || !hasTextOrPath,
      () => void this.objectToPath(),
      ['F'],
    );
    addActionButton(
      convertRow,
      'Stroke to Path',
      'line_weight',
      'Expand the stroke of path objects into filled paths',
      busy || !paths.some((p) => p.stroke && p.stroke.width > 0),
      () => this.strokeToPath(),
    );
    body.append(convertRow);

    body.append(make('div', 'section-divider'));
    const boolRow = make('div', 'btn-grid');
    const canBool = !busy && allPaths && paths.length >= 2;
    const boolDefs: Array<[BooleanOperation, string, string, string, string[]]> = [
      ['union', 'Union', 'merge', 'Combine all selected paths into one', ['Ctrl', '+']],
      [
        'difference',
        'Difference',
        'difference',
        'Subtract upper paths from the bottom path',
        ['Ctrl', '−'],
      ],
      [
        'intersection',
        'Intersect',
        'join_inner',
        'Keep only the overlapping area',
        ['Ctrl', '*'],
      ],
      [
        'exclusion',
        'Exclude',
        'join',
        'Keep areas where an odd number of paths overlap',
        ['Ctrl', '^'],
      ],
    ];
    for (const [op, label, icon, title, kbd] of boolDefs) {
      addActionButton(boolRow, label, icon, title, !canBool, () => this.performBoolean(op), kbd);
    }
    body.append(boolRow);

    const splitRow = make('div', 'btn-grid');
    addActionButton(
      splitRow,
      'Divide',
      'call_split',
      'Split the bottom path into pieces using the top path',
      busy || !(allPaths && paths.length === 2),
      () => this.divideSelected(),
      ['Ctrl', '/'],
    );
    addActionButton(
      splitRow,
      'Break Apart',
      'horizontal_split',
      'Split compound path subpaths into separate paths',
      busy || !paths.some((p) => p.path.length > 1),
      () => this.breakApartSelected(),
      ['Ctrl', 'Shift', 'K'],
    );
    body.append(splitRow);

    const hasImagePathPair =
      selected.length === 2 &&
      selected.some((o) => o.kind === 'image') &&
      selected.some((o) => o.kind === 'path');
    const maskedImage =
      selected.length === 1 && selected[0].kind === 'image' && selected[0].clipPath
        ? (selected[0] as ImageObject)
        : null;
    if (maskedImage) {
      addActionButton(
        body,
        'Unmask',
        'layers_clear',
        'Remove the mask from the selected image',
        busy,
        () => this.unmaskImage(maskedImage),
      );
    } else {
      addActionButton(
        body,
        'Mask Image by Path',
        'masks',
        'Select one image and one path to clip the image with the path',
        busy || !hasImagePathPair,
        () => this.maskImageByPath(),
      );
    }

    body.append(
      make(
        'div',
        'hint-text',
        'Path tools use bottom → top stacking order for difference. Convert text to path first. Extrude and Radial Glow are tools in the left toolbar.',
      ),
    );
  }

  private renderAlign(): void {
    const body = this.els.alignBody;
    body.textContent = '';
    const row = make('div', 'field-row');
    const label = make('label', '', 'Relative to');
    const select = make('select');
    for (const [value, text] of [
      ['selection', 'Selected objects'],
      ['page', 'Page'],
    ] as Array<['selection' | 'page', string]>) {
      const option = make('option');
      option.value = value;
      option.textContent = text;
      select.append(option);
    }
    select.value = this.alignRelative;
    select.addEventListener('change', () => {
      this.alignRelative = select.value === 'page' ? 'page' : 'selection';
      this.renderAlign();
    });
    row.append(label, select);
    body.append(row);

    const disable =
      this.warpSession !== null ||
      this.selection.size === 0 ||
      (this.alignRelative === 'selection' && this.selection.size < 2);
    const grid = make('div', 'btn-grid six');
    const defs: Array<
      ['left' | 'centerH' | 'right' | 'top' | 'middleV' | 'bottom', string, string]
    > = [
      ['left', 'Align left edges', 'align_horizontal_left'],
      ['centerH', 'Center horizontally', 'align_horizontal_center'],
      ['right', 'Align right edges', 'align_horizontal_right'],
      ['top', 'Align top edges', 'align_vertical_top'],
      ['middleV', 'Center vertically', 'align_vertical_center'],
      ['bottom', 'Align bottom edges', 'align_vertical_bottom'],
    ];
    for (const [mode, title, icon] of defs) {
      const btn = make('button', 'btn btn-small align-btn');
      btn.innerHTML = iconMarkup(icon);
      btn.title = title;
      btn.setAttribute('aria-label', title);
      btn.disabled = disable;
      btn.addEventListener('click', () => this.alignSelected(mode));
      grid.append(btn);
    }
    body.append(grid);
    if (disable && this.selection.size > 0 && this.alignRelative === 'selection') {
      body.append(make('div', 'hint-text', 'Select two or more objects, or switch Relative to Page.'));
    }
  }

  // ---------------------------------------------------------------------------
  // Page / import / export / fonts
  // ---------------------------------------------------------------------------

  private onPageSizeChange(): void {
    const w = Math.round(Number(this.els.pageWidth.value));
    const h = Math.round(Number(this.els.pageHeight.value));
    if (!Number.isFinite(w) || !Number.isFinite(h)) {
      this.syncPageInputs();
      return;
    }
    const nextW = clamp(w, 1, 20000);
    const nextH = clamp(h, 1, 20000);
    if (nextW === this.doc.width && nextH === this.doc.height) {
      this.syncPageInputs();
      return;
    }
    this.doc.width = nextW;
    this.doc.height = nextH;
    this.checkpoint('Page Size');
    this.renderAll();
  }

  private newDocument(): void {
    this.finishCanvasTextEdit(false);
    if (this.warpSession) this.finishWarpSession(false);
    const hasObjects = this.doc.layers.some((l) => l.objects.length > 0);
    if (hasObjects && !window.confirm('Start a new document? Your current work will be lost.')) {
      return;
    }
    this.doc = createDocument();
    this.selection = new Set();
    this.nodeState = { objectId: null, selected: new Set() };
    this.activeTool = 'select';
    this.warpSession = null;
    this.drag = null;
    this.liveDirty = false;
    this.history = new SnapshotHistory<EditorSnapshot>(
      this.snapshot(),
      (s) => structuredClone(s),
      100,
      'New Document',
    );
    this.resizeOverlay();
    this.fitViewToPage();
    this.renderAll();
    this.updateHistoryUI();
    this.toast('Started a new document.');
  }

  private async handleImportFiles(files: File[]): Promise<void> {
    for (const file of files) {
      await this.importFile(file);
    }
  }

  private async importFile(file: File): Promise<void> {
    const lower = file.name.toLowerCase();
    const isSvg = file.type === 'image/svg+xml' || lower.endsWith('.svg');
    const isRaster =
      file.type.startsWith('image/') ||
      /\.(png|jpe?g|webp|gif)$/i.test(lower);
    try {
      if (isSvg) {
        const text = await file.text();
        const result = parseSvgToObjects(text);
        if (result.objects.length === 0) {
          this.toast('No supported objects were found in that SVG.', 'error');
          return;
        }
        const isEmpty = this.doc.layers.every((l) => l.objects.length === 0);
        if (isEmpty) {
          this.doc.width = result.width;
          this.doc.height = result.height;
        }
        const layer: Layer = {
          id: newId('layer'),
          name: file.name.replace(/\.[^.]+$/, '') || 'Imported SVG',
          visible: true,
          locked: false,
          objects: result.objects,
        };
        this.doc.layers.push(layer);
        this.doc.activeLayerId = layer.id;
        this.selection = new Set(result.objects.map((o) => o.id));
        this.nodeState = { objectId: null, selected: new Set() };
        this.checkpoint('Import SVG');
        this.renderAll();
        const warn = result.warnings.length > 0 ? ` (${result.warnings.length} unsupported element(s) skipped)` : '';
        this.toast(`Imported ${result.objects.length} object(s) from SVG${warn}.`);
        return;
      }
      if (isRaster) {
        const layer = this.writableActiveLayer();
        if (!layer) return;
        const dataUrl = await readFileAsDataUrl(file);
        const dims = await getImageDimensions(dataUrl);
        if (dims.width <= 0 || dims.height <= 0) {
          this.toast('Could not read image dimensions.', 'error');
          return;
        }
        const scale = Math.min(
          1,
          (this.doc.width * 0.8) / dims.width,
          (this.doc.height * 0.8) / dims.height,
        );
        const w = dims.width * scale;
        const h = dims.height * scale;
        const x = (this.doc.width - w) / 2;
        const y = (this.doc.height - h) / 2;
        const mime = file.type || (lower.endsWith('.png') ? 'image/png' : 'image/jpeg');
        const img = createImageObject(dataUrl, w, h, mime, {
          id: newId('img'),
          transform: translate(x, y),
          name: file.name,
        });
        layer.objects.push(img);
        this.selection = new Set([img.id]);
        this.nodeState = { objectId: null, selected: new Set() };
        this.checkpoint('Import Image');
        this.renderAll();
        this.toast(`Imported ${file.name}.`);
        return;
      }
      this.toast('Unsupported file type. Import SVG, PNG, JPEG, WebP or GIF.', 'error');
    } catch (err) {
      this.toast(err instanceof Error ? err.message : 'Import failed.', 'error');
    }
  }

  private async exportSvg(): Promise<void> {
    if (this.warpSession) {
      this.toast('Apply or cancel the warp before exporting.', 'error');
      return;
    }
    if (this.exporting) return;
    this.exporting = true;
    this.els.exportSvgBtn.disabled = true;
    const prevText = this.els.exportSvgBtn.textContent;
    this.els.exportSvgBtn.textContent = 'Exporting…';
    try {
      const svg = await exportSvgString(this.doc, { blurScale: this.blurScale });
      downloadTextFile(svg, '3d-text-maker.svg', 'image/svg+xml');
      this.toast('Exported SVG.');
    } catch (err) {
      this.toast(err instanceof Error ? err.message : 'SVG export failed.', 'error');
    } finally {
      this.exporting = false;
      this.els.exportSvgBtn.disabled = false;
      this.els.exportSvgBtn.textContent = prevText;
    }
  }

  private async exportPng(): Promise<void> {
    if (this.warpSession) {
      this.toast('Apply or cancel the warp before exporting.', 'error');
      return;
    }
    if (this.exporting) return;
    this.exporting = true;
    this.els.exportPngBtn.disabled = true;
    const prevText = this.els.exportPngBtn.textContent;
    this.els.exportPngBtn.textContent = 'Exporting…';
    try {
      const blob = await exportPngBlob(this.doc, this.pngScale);
      downloadBlob(blob, '3d-text-maker.png');
      this.toast('Exported PNG.');
    } catch (err) {
      this.toast(err instanceof Error ? err.message : 'PNG export failed.', 'error');
    } finally {
      this.exporting = false;
      this.els.exportPngBtn.disabled = false;
      this.els.exportPngBtn.textContent = prevText;
    }
  }

  private readAutoLoadSystemFonts(): boolean {
    try {
      return window.localStorage.getItem(this.autoFontStorageKey) === '1';
    } catch {
      return false;
    }
  }

  private writeAutoLoadSystemFonts(value: boolean): void {
    try {
      window.localStorage.setItem(this.autoFontStorageKey, value ? '1' : '0');
    } catch {
      // Storage can be unavailable (private mode, blocked cookies); keep the in-memory choice.
    }
  }

  private maybeAutoLoadSystemFonts(): void {
    if (!this.autoLoadSystemFonts) return;
    if (!isChromiumBrowser() || !hasLocalFontAccess() || hasLoadedSystemFonts()) return;
    void this.loadFonts(true, true);
  }

  private bindAutoFontGestureRetry(): void {
    if (this.autoFontRetryBound) return;
    this.autoFontRetryBound = true;
    const retry = (): void => {
      window.removeEventListener('pointerdown', retry, true);
      window.removeEventListener('keydown', retry, true);
      this.autoFontRetryBound = false;
      if (this.autoLoadSystemFonts && hasLocalFontAccess() && !hasLoadedSystemFonts()) {
        void this.loadFonts(true, false);
      }
    };
    window.addEventListener('pointerdown', retry, true);
    window.addEventListener('keydown', retry, true);
  }

  private async loadFonts(auto = false, retryOnGesture = false): Promise<void> {
    if (!hasLocalFontAccess()) {
      if (!auto) {
        this.toast('Local Font Access is not available in this browser. Upload a font file instead.', 'error');
      }
      return;
    }
    if (hasLoadedSystemFonts()) {
      if (!auto) this.toast('System fonts are already loaded.');
      return;
    }
    this.els.loadFontsBtn.disabled = true;
    const prev = this.els.loadFontsBtn.textContent;
    this.els.loadFontsBtn.textContent = 'Loading…';
    try {
      const fonts = await loadSystemFonts();
      const localCount = fonts.filter((f) => f.source === 'local').length;
      if (localCount > 0) {
        const label = this.els.loadFontsBtn.querySelector('span:last-child');
        if (label) label.textContent = `Fonts (${localCount})`;
        this.els.loadFontsBtn.title = `Loaded ${localCount} system font(s)`;
      }
      this.toast(
        localCount > 0
          ? `Loaded ${localCount} system font(s).`
          : 'No local fonts were returned. Type a font family name or upload a font file instead.',
      );
      this.renderAll();
    } catch (err) {
      let message = err instanceof Error ? err.message : 'Could not load system fonts.';
      if (err instanceof DOMException && (err.name === 'NotAllowedError' || err.name === 'SecurityError')) {
        if (auto && retryOnGesture) {
          // Chromium can require a user gesture for the first permission prompt.
          this.bindAutoFontGestureRetry();
          return;
        }
        message = 'Local font permission was denied or blocked. Type a font name or upload a font file instead.';
      }
      this.toast(`Could not load system fonts: ${message}`, 'error');
    } finally {
      this.els.loadFontsBtn.disabled = false;
      this.els.loadFontsBtn.textContent = prev;
    }
  }

  private async uploadFont(file: File): Promise<void> {
    try {
      const entry = await uploadFontFile(file);
      const selected = this.selectedObjectsAll();
      if (selected.length === 1 && selected[0].kind === 'text') {
        const obj = selected[0];
        obj.fontFamily = entry.family;
        obj.fontId = entry.id;
        obj.fontWeight = entry.weight;
        obj.fontStyle = entry.italic ? 'italic' : 'normal';
        this.syncLastTextFontFrom(obj);
        this.checkpoint('Change Font');
        this.renderAll();
      } else {
        this.renderProperties();
      }
      this.toast(`Added font: ${entry.originalFamily} (${entry.styleName}).`);
    } catch (err) {
      this.toast(err instanceof Error ? err.message : 'Could not load font file.', 'error');
    }
  }

  // ---------------------------------------------------------------------------
  // Toast
  // ---------------------------------------------------------------------------

  private toast(message: string, kind: 'info' | 'error' = 'info'): void {
    const el = this.els.toast;
    el.textContent = message;
    el.classList.toggle('error', kind === 'error');
    el.hidden = false;
    if (this.toastTimer !== undefined) window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      el.hidden = true;
      this.toastTimer = undefined;
    }, kind === 'error' ? 4500 : 2600);
  }
}

// Initialize once the DOM shell is available.
new TextMakerApp();
