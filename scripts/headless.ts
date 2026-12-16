/* Shared headless plumbing for the harness and the bench: both drive the real
   renderer against a canvas that measures its box like a DOM element. */

/** A canvas whose bounding box reads like a real element's. */
export function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas') as unknown as HTMLCanvasElement;
  c.width = w;
  c.height = h;
  // the renderer measures its box like a real canvas element
  (c as unknown as { getBoundingClientRect: () => DOMRect }).getBoundingClientRect = () => ({
    left: 0, top: 0, x: 0, y: 0, width: w, height: h, right: w, bottom: h,
    toJSON: () => ({})
  }) as DOMRect;
  return c;
}
