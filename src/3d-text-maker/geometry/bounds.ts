import type { DocumentModel, SceneObject } from '../model';
import { locateObject } from '../model';
import { expandBounds, transformBounds, unionBounds, type Bounds } from './matrix';
import { getPathBounds } from './path';
import { measureTextLocalBounds } from './text';

export function getObjectStrokeExpansion(obj: SceneObject): number {
  if (!obj.stroke || obj.stroke.width <= 0) return 0;
  // Miter joins can protrude a bit further than width/2.
  return obj.stroke.width / 2;
}

export function getObjectLocalBounds(obj: SceneObject, includeStroke = true): Bounds {
  let bounds: Bounds;
  if (obj.kind === 'path') {
    bounds = getPathBounds(obj.path) ?? { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  } else if (obj.kind === 'text') {
    bounds = measureTextLocalBounds(obj);
  } else {
    bounds = { minX: 0, minY: 0, maxX: obj.width, maxY: obj.height };
  }
  if (includeStroke) {
    const expansion = getObjectStrokeExpansion(obj);
    if (expansion > 0) {
      const extra = obj.stroke && obj.stroke.join === 'miter' ? expansion * 1.5 : expansion;
      bounds = expandBounds(bounds, extra);
    }
  }
  return bounds;
}

export function getObjectWorldBounds(obj: SceneObject, includeStroke = true): Bounds {
  return transformBounds(getObjectLocalBounds(obj, includeStroke), obj.transform);
}

export function boundsContainsBounds(outer: Bounds, inner: Bounds): boolean {
  return (
    inner.minX >= outer.minX &&
    inner.maxX <= outer.maxX &&
    inner.minY >= outer.minY &&
    inner.maxY <= outer.maxY
  );
}

export function getSelectionWorldBounds(doc: DocumentModel, ids: Iterable<string>): Bounds | null {
  let bounds: Bounds | null = null;
  for (const id of ids) {
    const loc = locateObject(doc, id);
    if (!loc) continue;
    bounds = unionBounds(bounds, getObjectWorldBounds(loc.object));
  }
  return bounds;
}

export function getSelectionGeometryBounds(doc: DocumentModel, ids: Iterable<string>): Bounds | null {
  let bounds: Bounds | null = null;
  for (const id of ids) {
    const loc = locateObject(doc, id);
    if (!loc) continue;
    bounds = unionBounds(bounds, getObjectWorldBounds(loc.object, false));
  }
  return bounds;
}
