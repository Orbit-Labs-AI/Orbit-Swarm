import { zoomAt } from "./camera.js";

/**
 * Hands on a picture that is a map: a pinch, or the wheel with Ctrl or Cmd, zooms where the pointer is; dragging, and the wheel once one has zoomed by hand, moves it. CAMERA gives the present camera,
 * SIZE that of the picture, LIMITS the least and the greatest zoom, ISOWN says whether somebody has moved it by hand, and MOVE takes the new camera, whether the zoom has changed, and where the hand is then.
 */
export function grip(node, { camera, size, limits, isOwn, move }) {
  const held = new Map(), at = (event) => { const { left, top } = node.getBoundingClientRect(); return [event.clientX - left, event.clientY - top]; };
  const shift = (cam, dx, dy) => ({ ...cam, x: cam.x - dx / cam.k, y: cam.y - dy / cam.k });
  let isDragged = false;
  node.addEventListener("wheel", (event) => {
    const isZoom = event.ctrlKey || event.metaKey, step = event.deltaMode ? 16 : 1;
    if (!isZoom && !isOwn()) return; // the page scrolls
    event.preventDefault();
    move(isZoom ? zoomAt(camera(), size(), at(event), Math.exp(-0.008 * step * Math.max(-60, Math.min(60, event.deltaY))), limits()) : shift(camera(), -step * event.deltaX, -step * event.deltaY), isZoom, at(event));
  }, { passive: false });
  node.addEventListener("pointerdown", (event) => { if (!held.size) isDragged = false; held.set(event.pointerId, at(event)); });
  node.addEventListener("pointermove", (event) => {
    const was = held.get(event.pointerId), now = at(event);
    if (!was || (held.size === 1 && (camera().k <= 1.01 || (!isDragged && Math.hypot(now[0] - was[0], now[1] - was[1]) < 5)))) return;
    if (!isDragged) node.setPointerCapture(event.pointerId);
    isDragged = true;
    const other = [...held].find(([id]) => id !== event.pointerId)?.[1];
    held.set(event.pointerId, now);
    if (!other) return move(shift(camera(), now[0] - was[0], now[1] - was[1]), false);
    const apart = ([x, y]) => Math.max(20, Math.hypot(x - other[0], y - other[1]));
    const middle = [(now[0] + other[0]) / 2, (now[1] + other[1]) / 2];
    move(zoomAt(shift(camera(), (now[0] - was[0]) / 2, (now[1] - was[1]) / 2), size(), middle, apart(now) / apart(was), limits()), true, middle);
  });
  // one finger up or down scrolls the page (touch-action in stage.css), two belong to the picture: otherwise the browser takes them away after a few steps and enlarges the page
  for (const kind of ["touchstart", "touchmove"]) node.addEventListener(kind, (event) => { if (event.touches.length > 1 && event.cancelable) event.preventDefault(); }, { passive: false });
  for (const kind of ["pointerup", "pointercancel"]) node.addEventListener(kind, (event) => held.delete(event.pointerId));
  node.addEventListener("click", (event) => { if (isDragged) { event.stopImmediatePropagation(); event.preventDefault(); isDragged = false; } }, { capture: true }); // who has moved the picture has chosen nothing
}
