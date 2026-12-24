// A picture in a card: shown at a size that fits, with zoom in and out, 100% and fit. The pixels are drawn crisp
// when enlarged, so a small icon can be looked at closely.

/** The scale at which a picture just fits a box (never above 1, never zero). */
export function fitScale(width, height, boxWidth, boxHeight) {
  if (!width || !height || boxWidth <= 0 || boxHeight <= 0) return 1;
  return Math.min(1, Math.max(0.02, Math.min(boxWidth / width, boxHeight / height)));
}

/** The next zoom step up or down, between 2% and 3200%. */
export function zoomStep(scale, direction) {
  const steps = [0.02, 0.05, 0.1, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2, 3, 4, 6, 8, 12, 16, 24, 32];
  if (direction > 0) return steps.find((s) => s > scale + 1e-9) ?? steps.at(-1);
  return [...steps].reverse().find((s) => s < scale - 1e-9) ?? steps[0];
}

const el = (tag, props = {}) => Object.assign(document.createElement(tag), props);

/**
 * @param {HTMLElement} body
 * @param {{ src: string, name: string, bytes?: number }} picture
 */
export function createImageView(body, { src, name, bytes }) {
  const stage = el('div', { className: 'image-stage' });
  const img = el('img', { src, alt: name, draggable: false });
  const info = el('span', { className: 'image-info' });
  stage.append(img);
  const bar = el('div', { className: 'image-bar' });
  let scale = 1;
  let fitting = true;

  const apply = () => {
    img.style.width = `${Math.max(1, Math.round(img.naturalWidth * scale))}px`;
    info.textContent = `${img.naturalWidth} × ${img.naturalHeight}${bytes ? ` · ${bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1048576).toFixed(1)} MB`}` : ''} · ${Math.round(scale * 100)}%`;
  };
  const fit = () => { fitting = true; scale = fitScale(img.naturalWidth, img.naturalHeight, stage.clientWidth - 24, stage.clientHeight - 24); apply(); };
  const set = (next) => { fitting = false; scale = next; apply(); };
  const button = (text, title, run) => { const b = el('button', { type: 'button', textContent: text, title }); b.addEventListener('click', run); return b; };
  bar.append(button('−', 'Zoom out', () => set(zoomStep(scale, -1))), button('+', 'Zoom in', () => set(zoomStep(scale, 1))), button('100%', 'Actual size', () => set(1)), button('Fit', 'Fit to the card', fit), info);
  img.addEventListener('load', fit);
  img.addEventListener('error', () => { info.textContent = 'This picture cannot be shown'; });
  stage.addEventListener('wheel', (e) => { if (e.ctrlKey) { e.preventDefault(); e.stopPropagation(); set(zoomStep(scale, e.deltaY < 0 ? 1 : -1)); } }, { passive: false });
  new ResizeObserver(() => { if (fitting && img.naturalWidth) fit(); }).observe(stage);
  body.classList.add('image-card');
  body.append(bar, stage);
  return { fit, set, dispose: () => body.replaceChildren() };
}
