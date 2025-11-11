const fileInput = document.getElementById('file-input');
const dropZone = document.getElementById('drop-zone');
const statsFields = {
  width: document.getElementById('width'),
  depth: document.getElementById('depth'),
  height: document.getElementById('height'),
  faces: document.getElementById('faces')
};
const planeTableBody = document.querySelector('#plane-table tbody');
const cylinderTableBody = document.querySelector('#cylinder-table tbody');
const paramOutput = document.getElementById('param-output');
const copyBtn = document.getElementById('copy-json');
const downloadBtn = document.getElementById('download-json');
const downloadDxfBtn = document.getElementById('download-dxf');
const downloadStepBtn = document.getElementById('download-step');
const downloadStepSolidBtn = document.getElementById('download-step-solid');
const statusBanner = document.getElementById('status-banner');
const progressBar = document.getElementById('progress-bar');
const progressText = document.getElementById('progress-text');
const detailSlider = document.getElementById('detail-level');
const detailValueLabel = document.getElementById('detail-value');
const detailHint = document.getElementById('detail-hint');
const canvases = {
  XY: document.getElementById('canvas-xy'),
  YZ: document.getElementById('canvas-yz'),
  ZX: document.getElementById('canvas-zx')
};

const extensionApi = typeof browser !== 'undefined' ? browser : typeof chrome !== 'undefined' ? chrome : null;

let lastAnalysis = null;
const workerJobs = new Map();
let workerJobCounter = 0;
let indeterminateTimer = null;
let lastSourceBuffer = null;
let lastFileName = null;
let lastFileSize = 0;
let isProcessing = false;
let detailLevel = detailSlider ? Number(detailSlider.value) : 70;
let currentProgressValue = 0;

const analysisWorker = createAnalysisWorker();

const nextFrame = () =>
  new Promise((resolve) => {
    const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (fn) => setTimeout(fn, 0);
    raf(resolve);
  });

function createAnalysisWorker() {
  const workerUrl = extensionApi?.runtime?.getURL
    ? extensionApi.runtime.getURL('analysis-worker.js')
    : 'analysis-worker.js';
  const worker = new Worker(workerUrl, { type: 'module' });

  worker.onmessage = (event) => {
    const { id, ok, analysis, message } = event.data || {};
    const job = workerJobs.get(id);
    if (!job) return;
    workerJobs.delete(id);
    if (ok) job.resolve(analysis);
    else job.reject(new Error(message || 'Analyse fehlgeschlagen.'));
  };

  worker.onerror = (event) => {
    console.error('Analyse-Worker Fehler', event);
    workerJobs.forEach(({ reject }) =>
      reject(new Error('Analyse-Worker Fehler – Details in der Konsole.'))
    );
    workerJobs.clear();
  };

  return worker;
}

function runWorkerAnalysis(buffer, fileName, detailLevel) {
  return new Promise((resolve, reject) => {
    const id = ++workerJobCounter;
    workerJobs.set(id, { resolve, reject });
    analysisWorker.postMessage({ id, buffer, fileName, detailLevel }, [buffer]);
  });
}

dropZone.addEventListener('dragover', (evt) => {
  evt.preventDefault();
  dropZone.classList.add('dragover');
});

dropZone.addEventListener('dragleave', () => dropZone.classList.remove('dragover'));

dropZone.addEventListener('drop', (evt) => {
  evt.preventDefault();
  dropZone.classList.remove('dragover');
  const file = evt.dataTransfer?.files?.[0];
  if (file) handleFile(file);
});

fileInput.addEventListener('change', (evt) => {
  const file = evt.target.files?.[0];
  if (file) {
    handleFile(file);
    evt.target.value = '';
  }
});

if (detailSlider) {
  updateDetailUI();
  detailSlider.addEventListener('input', () => {
    detailLevel = Number(detailSlider.value);
    updateDetailUI();
  });
  detailSlider.addEventListener('change', () => {
    detailLevel = Number(detailSlider.value);
    updateDetailUI();
    reprocessDetailLevel();
  });
}

copyBtn.addEventListener('click', async () => {
  if (!paramOutput.value) return;
  await navigator.clipboard?.writeText?.(paramOutput.value);
  copyBtn.textContent = 'Kopiert';
  setTimeout(() => (copyBtn.textContent = 'Kopieren'), 1500);
});

downloadBtn.addEventListener('click', () => {
  if (!lastAnalysis) return;
  const blob = new Blob([paramOutput.value], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  const name = lastAnalysis?.meta?.fileName || 'parametric-sketch';
  a.download = `${name.replace(/\.[^.]+$/, '')}-parametric.json`;
  a.click();
  URL.revokeObjectURL(url);
});

downloadDxfBtn.addEventListener('click', () => {
  if (!lastAnalysis?.outlines) return;
  const dxf = buildOutlinesDxf(lastAnalysis.outlines);
  const blob = new Blob([dxf], { type: 'application/dxf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  const name = lastAnalysis?.meta?.fileName || 'parametric-sketch';
  a.download = `${name.replace(/\.[^.]+$/, '')}-outlines.dxf`;
  a.click();
  URL.revokeObjectURL(url);
});

downloadStepBtn.addEventListener('click', () => {
  if (!lastAnalysis?.outlines) return;
  try {
    const step = buildOutlinesStep(lastAnalysis.outlines);
    const blob = new Blob([step], { type: 'application/step' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const name = lastAnalysis?.meta?.fileName || 'parametric-sketch';
    a.download = `${name.replace(/\.[^.]+$/, '')}-outlines.step`;
    a.click();
    URL.revokeObjectURL(url);
  } catch (error) {
    console.error(error);
    setStatus(`STEP-Export fehlgeschlagen: ${error.message}`, 'error');
  }
});

downloadStepSolidBtn.addEventListener('click', () => {
  if (!lastAnalysis?.boundingBox) return;
  try {
    const step = buildVolumeStepSolid(lastAnalysis);
    const blob = new Blob([step], { type: 'application/step' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const name = lastAnalysis?.meta?.fileName || 'parametric-sketch';
    a.download = `${name.replace(/\.[^.]+$/, '')}-volume.step`;
    a.click();
    URL.revokeObjectURL(url);
  } catch (error) {
    console.error(error);
    setStatus(`STEP-Volumen fehlgeschlagen: ${error.message}`, 'error');
  }
});

async function handleFile(file) {
  const buffer = await file.arrayBuffer();
  lastSourceBuffer = buffer.slice(0);
  lastFileName = file.name;
  lastFileSize = buffer.byteLength;
  await runAnalysis({ buffer: lastSourceBuffer, fileName: lastFileName, reason: 'upload', fileSize: lastFileSize });
}

async function reprocessDetailLevel() {
  if (!lastSourceBuffer || !lastFileName || isProcessing) return;
  await runAnalysis({ buffer: lastSourceBuffer, fileName: lastFileName, reason: 'detail', fileSize: lastFileSize });
}

async function runAnalysis({ buffer, fileName, reason = 'upload', fileSize = 0 }) {
  if (!buffer || !fileName || isProcessing) return;
  isProcessing = true;
  const normalizedDetail = Math.max(0.1, Math.min(0.99, detailLevel / 100));
  const sizeLabel = formatBytes(fileSize || buffer.byteLength || 0);
  try {
    if (reason === 'upload') {
      resetUI('lädt …', null);
      setStatus(`Analysiere ${fileName} …`, 'processing');
      await progressStep(0.05, 'Datei wird gelesen …');
    } else {
      setStatus('Detail wird neu angewandt …', 'processing');
      await progressStep(Math.max(currentProgressValue, 0.12), 'Detail wird neu angewandt …');
    }
    setExportEnabled(false);
    await progressStep(Math.max(currentProgressValue, 0.2), reason === 'upload' ? 'Analyse-Worker wird vorbereitet …' : 'Neue Konturen werden berechnet …');
    const workerLabel = `Analyse läuft … (~${sizeLabel}) · Detail ${detailLevel}%`;
    const workerBuffer = buffer.slice(0);
    startIndeterminateProgress(Math.max(currentProgressValue, 0.25), workerLabel);
    const analysis = await runWorkerAnalysis(workerBuffer, fileName, normalizedDetail);
    lastAnalysis = analysis;
    stopIndeterminateProgress(0.7, 'Post-Processing …');
    await progressStep(0.75, 'Projektionen & Features …');
    updateStats(analysis.boundingBox, analysis.meta);
    renderOutlines(analysis.outlines);
    renderPlaneTable(analysis.planes);
    renderCylinderTable(analysis.cylinders);
    await progressStep(0.9, 'Exports werden vorbereitet …');
    paramOutput.value = JSON.stringify(analysis.parametric, null, 2);
    setExportEnabled(true);
    await progressStep(1, 'Fertig');
    setStatus(reason === 'detail' ? 'Detailgrad aktualisiert.' : 'Analyse abgeschlossen.', 'success');
  } catch (error) {
    console.error(error);
    stopIndeterminateProgress();
    resetUI('Fehler', null);
    setStatus(`Fehler beim Einlesen: ${error.message}`, 'error');
  } finally {
    isProcessing = false;
  }
}

function updateStats(boundingBox, meta) {
  statsFields.width.textContent = formatNumber(boundingBox.width);
  statsFields.depth.textContent = formatNumber(boundingBox.depth);
  statsFields.height.textContent = formatNumber(boundingBox.height);
  statsFields.faces.textContent = meta.triangles?.toLocaleString?.('de-DE') ?? '0';
}

function renderOutlines(outlines) {
  drawOutline(canvases.XY, outlines.XY);
  drawOutline(canvases.YZ, outlines.YZ);
  drawOutline(canvases.ZX, outlines.ZX);
}

function renderPlaneTable(planes) {
  planeTableBody.innerHTML = '';
  if (!planes.length) {
    const row = document.createElement('tr');
    const cell = document.createElement('td');
    cell.colSpan = 4;
    cell.textContent = 'Keine ausreichend großen planaren Flächen erkannt.';
    row.appendChild(cell);
    planeTableBody.appendChild(row);
    return;
  }

  planes.forEach((plane) => {
    const row = document.createElement('tr');

    const orientationCell = document.createElement('td');
    orientationCell.textContent = plane.orientation;

    const offsetCell = document.createElement('td');
    offsetCell.textContent = plane.axisAligned
      ? `${plane.offsetAxis} = ${formatNumber(plane.offsetCoordinate)}`
      : `n·p = ${formatNumber(plane.offsetValue)}`;

    const areaCell = document.createElement('td');
    areaCell.textContent = `${formatNumber(plane.area)}²`;

    const spanCell = document.createElement('td');
    const spanText = plane.spans?.length
      ? plane.spans.map((span) => `${span.axis} ${formatNumber(span.size)}`).join(' × ')
      : '–';
    spanCell.textContent = spanText || '–';

    row.appendChild(orientationCell);
    row.appendChild(offsetCell);
    row.appendChild(areaCell);
    row.appendChild(spanCell);

    planeTableBody.appendChild(row);
  });
}

function renderCylinderTable(cylinders = []) {
  cylinderTableBody.innerHTML = '';
  if (!cylinders.length) {
    const row = document.createElement('tr');
    const cell = document.createElement('td');
    cell.colSpan = 5;
    cell.textContent = 'Keine zylindrischen Strukturen erkannt.';
    row.appendChild(cell);
    cylinderTableBody.appendChild(row);
    return;
  }

  cylinders.forEach((feature) => {
    const row = document.createElement('tr');

    const axisCell = document.createElement('td');
    axisCell.textContent = formatCylinderAxis(feature);

    const radiusCell = document.createElement('td');
    radiusCell.textContent = `${formatNumber(feature.radius)} (±${formatNumber(feature.radiusStd)})`;

    const lengthCell = document.createElement('td');
    lengthCell.textContent = `${formatNumber(feature.length)}`;

    const centerCell = document.createElement('td');
    centerCell.textContent = formatCylinderCenter(feature);

    const areaCell = document.createElement('td');
    areaCell.textContent = `${formatNumber(feature.surfaceArea)}²`;

    row.appendChild(axisCell);
    row.appendChild(radiusCell);
    row.appendChild(lengthCell);
    row.appendChild(centerCell);
    row.appendChild(areaCell);

    cylinderTableBody.appendChild(row);
  });
}

function resetUI(message = '–', statusPayload = { text: 'Bereit für STL-Upload.', state: 'idle' }) {
  statsFields.width.textContent = message;
  statsFields.depth.textContent = message;
  statsFields.height.textContent = message;
  statsFields.faces.textContent = message;
  planeTableBody.innerHTML = '';
  cylinderTableBody.innerHTML = '';
  paramOutput.value = '';
  setExportEnabled(false);
  stopIndeterminateProgress();
  currentProgressValue = 0;
  setProgress(0, 'Bereit');
  Object.values(canvases).forEach((canvas) => {
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = 'rgba(255,255,255,0.35)';
    ctx.font = '12px system-ui';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Noch keine Daten', canvas.width / 2, canvas.height / 2);
  });

  if (statusPayload) {
    setStatus(statusPayload.text, statusPayload.state);
  }

  renderCylinderTable();
  setProgress(0, 'Bereit');
}

resetUI();
function drawOutline(canvas, outline) {
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  if (!outline?.hull?.length) {
    ctx.fillStyle = 'rgba(255,255,255,0.3)';
    ctx.font = '12px system-ui';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('kein Profil', canvas.width / 2, canvas.height / 2);
    return;
  }

  const { bounds } = outline;
  const margin = 16;
  const drawingWidth = bounds.maxX - bounds.minX || 1;
  const drawingHeight = bounds.maxY - bounds.minY || 1;
  const scale = Math.min(
    (canvas.width - margin * 2) / drawingWidth,
    (canvas.height - margin * 2) / drawingHeight
  );

  const toCanvas = ([x, y]) => [
    margin + (x - bounds.minX) * scale,
    canvas.height - margin - (y - bounds.minY) * scale
  ];

  ctx.strokeStyle = 'rgba(255,255,255,0.15)';
  ctx.lineWidth = 1;
  ctx.strokeRect(margin / 2, margin / 2, canvas.width - margin, canvas.height - margin);

  ctx.beginPath();
  outline.hull.forEach((point, index) => {
    const [cx, cy] = toCanvas(point);
    if (index === 0) ctx.moveTo(cx, cy);
    else ctx.lineTo(cx, cy);
  });
  ctx.closePath();
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#1baf80';
  ctx.stroke();
  ctx.fillStyle = 'rgba(27, 175, 128, 0.1)';
  ctx.fill();
}

function setStatus(message, state = 'idle') {
  if (!statusBanner) return;
  statusBanner.textContent = message;
  statusBanner.classList.remove('status--idle', 'status--processing', 'status--success', 'status--error');
  statusBanner.classList.add(`status--${state}`);
}

function updateDetailUI() {
  if (detailValueLabel) detailValueLabel.textContent = `${detailLevel}%`;
  if (detailHint) {
    detailHint.textContent = `Automatik + Regler liefern ${describeDetailLevel(detailLevel)}.`;
  }
}

function setExportEnabled(enabled) {
  const flag = Boolean(enabled);
  copyBtn.disabled = !flag;
  downloadBtn.disabled = !flag;
  downloadDxfBtn.disabled = !flag;
  downloadStepBtn.disabled = !flag;
  downloadStepSolidBtn.disabled = !flag;
}

function setProgress(value, label) {
  if (!progressBar || !progressText) return;
  const targetValue = Number(value) || 0;
  if (label === 'Bereit') {
    currentProgressValue = targetValue;
  } else if (targetValue >= currentProgressValue) {
    currentProgressValue = targetValue;
  }
  const clamped = Math.max(0, Math.min(1, currentProgressValue));
  progressBar.style.width = `${clamped * 100}%`;
  const percentLabel = `${Math.round(clamped * 100)}%`;
  progressText.textContent = label ? `${percentLabel} · ${label}` : `Fortschritt: ${percentLabel}`;
}

async function progressStep(value, label) {
  const target = Math.max(value, currentProgressValue);
  setProgress(target, label);
  await nextFrame();
}

function startIndeterminateProgress(startValue = 0.3, label = 'Analyse läuft …') {
  stopIndeterminateProgress();
  let current = Math.max(currentProgressValue, startValue);
  setProgress(current, label);
  indeterminateTimer = setInterval(() => {
    current = Math.min(current + 0.015, 0.94);
    setProgress(current, label);
  }, 200);
}

function stopIndeterminateProgress(targetValue = null, label = null) {
  if (indeterminateTimer) {
    clearInterval(indeterminateTimer);
    indeterminateTimer = null;
  }
  if (targetValue !== null) {
    setProgress(Math.max(currentProgressValue, targetValue), label || 'Fertig');
  }
}

function formatNumber(value) {
  if (!Number.isFinite(value)) return '0';
  return new Intl.NumberFormat('de-DE', { maximumFractionDigits: 3 }).format(value);
}

function formatCylinderAxis(feature) {
  if (feature.type === 'oblique' && feature.axisVector) {
    return `Schräg (${formatNumber(feature.axisVector[0])}, ${formatNumber(feature.axisVector[1])}, ${formatNumber(feature.axisVector[2])})`;
  }
  return feature.axisLabel || feature.axis || '–';
}

function formatCylinderCenter(feature) {
  const center = feature.center || {};
  if (feature.type === 'axial') {
    if (feature.axis === 'X') return `Y ${formatNumber(center.y)} | Z ${formatNumber(center.z)}`;
    if (feature.axis === 'Y') return `X ${formatNumber(center.x)} | Z ${formatNumber(center.z)}`;
    if (feature.axis === 'Z') return `X ${formatNumber(center.x)} | Y ${formatNumber(center.y)}`;
  }
  return `(${formatNumber(center.x)}, ${formatNumber(center.y)}, ${formatNumber(center.z)})`;
}

function buildOutlinesDxf(outlines) {
  const lines = ['0', 'SECTION', '2', 'HEADER', '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES'];
  const planeOrder = ['XY', 'YZ', 'ZX'];
  planeOrder.forEach((plane) => {
    const outline = outlines?.[plane];
    const points = outline?.hull;
    if (!points?.length) return;

    lines.push('0', 'LWPOLYLINE', '8', plane, '90', String(points.length + 1), '70', '1');

    points.forEach(([u, v]) => {
      const [x, y] = mapOutlinePointToDxf(plane, u, v);
      lines.push('10', Number.isFinite(x) ? x.toString() : '0', '20', Number.isFinite(y) ? y.toString() : '0');
    });

    const [xu, yu] = mapOutlinePointToDxf(plane, points[0][0], points[0][1]);
    lines.push('10', Number.isFinite(xu) ? xu.toString() : '0', '20', Number.isFinite(yu) ? yu.toString() : '0');
  });

  lines.push('0', 'ENDSEC', '0', 'EOF');
  return lines.join('\n');
}

function mapOutlinePointToDxf(plane, u, v) {
  switch (plane) {
    case 'XY':
      return [u, v];
    case 'YZ':
      return [u, v]; // Interpret als (Y,Z) in DXF-Ebene
    case 'ZX':
      return [v, u]; // tausche, um X/Z -> (x,y)
    default:
      return [u, v];
  }
}

function buildOutlinesStep(outlines) {
  const planeOrder = ['XY', 'YZ', 'ZX'];
  const margin = 25;
  const xyBounds = outlines.XY?.bounds ?? defaultBounds();
  const yzBounds = outlines.YZ?.bounds ?? defaultBounds();
  const zxBounds = outlines.ZX?.bounds ?? defaultBounds();

  const widthXY = xyBounds.maxX - xyBounds.minX;
  const heightXY = xyBounds.maxY - xyBounds.minY;

  const offsets = {
    XY: { shiftX: -xyBounds.minX, shiftY: -xyBounds.minY, x: 0, y: 0 },
    YZ: { shiftX: -yzBounds.minX, shiftY: -yzBounds.minY, x: widthXY + margin, y: 0 },
    ZX: { shiftX: -zxBounds.minY, shiftY: -zxBounds.minX, x: 0, y: heightXY + margin }
  };

  const entities = [];
  const polylines = [];
  let nextId = 1;

  const toStepNumber = (value) => {
    if (!Number.isFinite(value)) return '0.';
    const fixed = Number(value).toFixed(6);
    return fixed.replace(/\.?0+$/, '') || '0';
  };

  const addPoint = (x, y, z = 0) => {
    const id = nextId++;
    entities.push(`#${id}=CARTESIAN_POINT('',(${toStepNumber(x)},${toStepNumber(y)},${toStepNumber(z)}));`);
    return id;
  };

  const addPolyline = (points) => {
    if (!points.length) return;
    const pointIds = points.map(([x, y, z]) => addPoint(x, y, z));
    pointIds.push(pointIds[0]);
    const id = nextId++;
    entities.push(`#${id}=POLYLINE('',(${pointIds.map((pt) => `#${pt}`).join(',')}));`);
    polylines.push(id);
  };

  planeOrder.forEach((plane) => {
    const outline = outlines?.[plane];
    if (!outline?.bounds) return;
    const hull =
      outline.hull?.length && outline.hull.length >= 3
        ? outline.hull
        : rectangleFromBounds(outline.bounds);
    if (!hull?.length) return;
    const points = hull.map(([u, v]) => mapOutlinePointToStep(plane, u, v, offsets));
    addPolyline(points);
  });

  if (!polylines.length) {
    throw new Error('Keine Outlines für STEP-Export vorhanden.');
  }

  const unitId = nextId++;
  entities.push(`#${unitId}=LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.);`);

  const contextId = nextId++;
  entities.push(
    `#${contextId}=GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNIT_ASSIGNED_CONTEXT((#${unitId}))REPRESENTATION_CONTEXT('','');`
  );

  const curveSetId = nextId++;
  entities.push(`#${curveSetId}=GEOMETRIC_CURVE_SET('',(${polylines.map((id) => `#${id}`).join(',')}));`);

  const representationId = nextId++;
  entities.push(`#${representationId}=SHAPE_REPRESENTATION('Outlines',(#${curveSetId}),#${contextId});`);

  const timestamp = new Date().toISOString();
  return [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('STLReverse Outlines'),'2;1');",
    `FILE_NAME('stlReverse','${timestamp}',('Codex'),('Codex'),'stlReverse','stlReverse','');`,
    "FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));",
    'ENDSEC;',
    'DATA;',
    ...entities,
    'ENDSEC;',
    'END-ISO-10303-21;'
  ].join('\n');
}

function mapOutlinePointToStep(plane, u, v, offsets) {
  const config = offsets[plane];
  if (plane === 'XY') {
    return [u + config.shiftX, v + config.shiftY, 0];
  }
  if (plane === 'YZ') {
    return [config.x, u + config.shiftX, v + config.shiftY];
  }
  if (plane === 'ZX') {
    return [v + config.shiftX, config.y, u + config.shiftY];
  }
  return [u, v, 0];
}

function defaultBounds() {
  return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
}

function rectangleFromBounds(bounds) {
  const { minX, minY, maxX, maxY } = bounds || {};
  if (
    minX === undefined ||
    minY === undefined ||
    maxX === undefined ||
    maxY === undefined ||
    maxX - minX === 0 ||
    maxY - minY === 0
  ) {
    return null;
  }
  return [
    [minX, minY],
    [maxX, minY],
    [maxX, maxY],
    [minX, maxY]
  ];
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const precision = value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(precision)} ${units[unitIndex]}`;
}

function describeDetailLevel(value) {
  if (value >= 90) return 'maximale Konturen';
  if (value >= 75) return 'feine Konturen';
  if (value >= 60) return 'ausgewogene Konturen';
  return 'glatte/vereinfachte Konturen';
}

function buildVolumeStepSolid(analysis) {
  const bbox = analysis?.boundingBox;
  if (!bbox) throw new Error('Keine Bounding-Box verfügbar.');

  const min = bbox.min || [0, 0, 0];
  const w = bbox.width || 0;
  const d = bbox.depth || 0;
  const h = bbox.height || 0;
  if (w <= 0 || d <= 0 || h <= 0) throw new Error('Ungültige Abmessungen.');

  const entities = [];
  let id = 1;

  const toStepNumber = (value) => {
    if (!Number.isFinite(value)) return '0.';
    const fixed = Number(value).toFixed(6);
    return fixed.replace(/\.?0+$/, '') || '0';
  };

  const addPoint = (pt) => {
    const pid = id++;
    entities.push(`#${pid}=CARTESIAN_POINT('',(${pt.map(toStepNumber).join(',')}));`);
    return pid;
  };

  const addDirection = (vec) => {
    const length = Math.hypot(vec[0], vec[1], vec[2]) || 1;
    const dir = vec.map((v) => v / length || 0);
    const did = id++;
    entities.push(`#${did}=DIRECTION('',(${dir.map(toStepNumber).join(',')}));`);
    return did;
  };

  const addAxisPlacement = (point, axis, ref) => {
    const pid = addPoint(point);
    const aid = addDirection(axis);
    const rid = addDirection(ref);
    const placementId = id++;
    entities.push(`#${placementId}=AXIS2_PLACEMENT_3D('',#${pid},#${aid},#${rid});`);
    return placementId;
  };

  const addBlock = (placementId, width, depth, height) => {
    const blockId = id++;
    entities.push(`#${blockId}=BLOCK('',#${placementId},${toStepNumber(width)},${toStepNumber(depth)},${toStepNumber(height)});`);
    return blockId;
  };

  const addCylinder = (placementId, radius, height) => {
    const cylId = id++;
    entities.push(
      `#${cylId}=RIGHT_CIRCULAR_CYLINDER('',#${placementId},${toStepNumber(radius)},${toStepNumber(height || 0.001)});`
    );
    return cylId;
  };

  const addBoolean = (type, firstId, secondId) => {
    const resultId = id++;
    entities.push(
      `#${resultId}=BOOLEAN_RESULT(.${type.toUpperCase()}.,#${firstId},#${secondId});`
    );
    return resultId;
  };

  const addCsgSolid = (treeId) => {
    const csgId = id++;
    entities.push(`#${csgId}=CSG_SOLID('',#${treeId});`);
    return csgId;
  };

  const origin = [min[0], min[1], min[2]];
  const zDir = [0, 0, 1];
  const xDir = [1, 0, 0];
  const basePlacement = addAxisPlacement(origin, zDir, xDir);
  let solidId = addBlock(basePlacement, w, d, h);

  const axisRefDirection = (axis) => {
    const ax = axis;
    const fallback = Math.abs(ax[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const cross = [
      ax[1] * fallback[2] - ax[2] * fallback[1],
      ax[2] * fallback[0] - ax[0] * fallback[2],
      ax[0] * fallback[1] - ax[1] * fallback[0]
    ];
    if (Math.hypot(...cross) < 1e-3) return [0, 1, 0];
    return cross;
  };

  const csgSolidId = addCsgSolid(solidId);

  const unitId = id++;
  entities.push(`#${unitId}=LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.);`);

  const contextId = id++;
  entities.push(
    `#${contextId}=GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNIT_ASSIGNED_CONTEXT((#${unitId}))REPRESENTATION_CONTEXT('','');`
  );

  const representationId = id++;
  entities.push(`#${representationId}=SHAPE_REPRESENTATION('Volume',(#${csgSolidId}),#${contextId});`);

  const applicationContextId = id++;
  entities.push(`#${applicationContextId}=APPLICATION_CONTEXT('automotive');`);
  const protocolId = id++;
  entities.push(
    `#${protocolId}=APPLICATION_PROTOCOL_DEFINITION('','automotive_design',2009,#${applicationContextId});`
  );
  const productContextId = id++;
  entities.push(`#${productContextId}=PRODUCT_CONTEXT('design','',#${applicationContextId});`);
  const productName = analysis?.meta?.fileName || 'STLReverse';
  const productId = id++;
  entities.push(`#${productId}=PRODUCT('${productName}','BoundingBox','',(#${productContextId}));`);
  const formationId = id++;
  entities.push(
    `#${formationId}=PRODUCT_DEFINITION_FORMATION_WITH_SPECIFIED_SOURCE('','',#${productId},.NOT_KNOWN.);`
  );
  const productDefinitionId = id++;
  entities.push(
    `#${productDefinitionId}=PRODUCT_DEFINITION('','',#${formationId},#${productContextId});`
  );
  const productShapeId = id++;
  entities.push(`#${productShapeId}=PRODUCT_DEFINITION_SHAPE('','',#${productDefinitionId});`);
  const shapeDefRepId = id++;
  entities.push(`#${shapeDefRepId}=SHAPE_DEFINITION_REPRESENTATION(#${productShapeId},#${representationId});`);

  const timestamp = new Date().toISOString();
  return [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('STLReverse Volume Approximation'),'2;1');",
    `FILE_NAME('stlReverse-volume','${timestamp}',('Codex'),('Codex'),'stlReverse','stlReverse','');`,
    "FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));",
    'ENDSEC;',
    'DATA;',
    ...entities,
    'ENDSEC;',
    'END-ISO-10303-21;'
  ].join('\n');
}
