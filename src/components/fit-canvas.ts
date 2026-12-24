/** A canvas's size on the page in CSS pixels, and the screen's pixels per CSS pixel. */
export interface CanvasSize {
  w: number;
  h: number;
  dpr: number;
}

/** Keep a canvas as sharp as the screen at its host's size. `onResize` runs each time, as sizing a canvas clears it. */
export function fitCanvas(canvas: HTMLCanvasElement, host: HTMLElement, onResize?: () => void): { size: CanvasSize; stop: () => void } {
  const size: CanvasSize = { w: 0, h: 0, dpr: 1 };
  const resize = () => {
    const { width, height } = host.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    Object.assign(size, { w: width, h: height, dpr });
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    onResize?.();
  };
  resize();
  const observer = new ResizeObserver(resize);
  observer.observe(host);
  return { size, stop: () => observer.disconnect() };
}
