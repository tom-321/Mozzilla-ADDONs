import { parseStl, analyseMesh } from './analysis-core.js';

self.addEventListener('message', (event) => {
  const { id, buffer, fileName, detailLevel } = event.data || {};
  if (typeof id === 'undefined' || !buffer) {
    self.postMessage({ id, ok: false, message: 'Ungültige Worker-Nachricht' });
    return;
  }

  try {
    const mesh = parseStl(buffer);
    const analysis = analyseMesh(mesh, fileName || 'model.stl', { detailLevel });
    self.postMessage({ id, ok: true, analysis });
  } catch (error) {
    self.postMessage({
      id,
      ok: false,
      message: error?.message || String(error),
      stack: error?.stack
    });
  }
});
