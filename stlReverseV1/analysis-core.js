function parseStl(buffer) {
  if (!buffer?.byteLength) throw new Error('Leere Datei');
  const bytes = new Uint8Array(buffer);
  const decoder = new TextDecoder('utf-8');
  const header = decoder.decode(bytes.slice(0, 80)).trim();
  const dv = new DataView(buffer);
  const faceCount = buffer.byteLength >= 84 ? dv.getUint32(80, true) : 0;
  const expectedBinarySize = 84 + faceCount * 50;

  const looksBinary = expectedBinarySize === buffer.byteLength;
  const startsWithSolid = header.startsWith('solid');

  if (!looksBinary && startsWithSolid) {
    try {
      return parseAsciiStl(decoder.decode(bytes));
    } catch (asciiError) {
      console.warn('ASCII STL Parsing fehlgeschlagen, versuche binär', asciiError);
      return parseBinaryStl(buffer);
    }
  }

  return parseBinaryStl(buffer);
}

function parseBinaryStl(buffer) {
  const dataView = new DataView(buffer);
  const faceCount = dataView.getUint32(80, true);
  if (!Number.isFinite(faceCount) || faceCount <= 0) {
    throw new Error('Die STL enthält keine Facetten.');
  }

  const vertices = [];
  const faces = [];
  let offset = 84;

  for (let i = 0; i < faceCount; i += 1) {
    const normal = [
      dataView.getFloat32(offset, true),
      dataView.getFloat32(offset + 4, true),
      dataView.getFloat32(offset + 8, true)
    ];
    offset += 12;

    const v1 = [
      dataView.getFloat32(offset, true),
      dataView.getFloat32(offset + 4, true),
      dataView.getFloat32(offset + 8, true)
    ];
    offset += 12;

    const v2 = [
      dataView.getFloat32(offset, true),
      dataView.getFloat32(offset + 4, true),
      dataView.getFloat32(offset + 8, true)
    ];
    offset += 12;

    const v3 = [
      dataView.getFloat32(offset, true),
      dataView.getFloat32(offset + 4, true),
      dataView.getFloat32(offset + 8, true)
    ];
    offset += 12;

    offset += 2;

    addFace(faces, vertices, normal, v1, v2, v3);
  }

  return { faces, vertices: new Float32Array(vertices) };
}

function parseAsciiStl(text) {
  const faces = [];
  const vertices = [];
  const lines = text.split(/\r?\n/);
  let currentNormal = null;
  let triangleVerts = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith('facet normal')) {
      const [, , nx, ny, nz] = line.split(/\s+/);
      currentNormal = [Number(nx), Number(ny), Number(nz)];
      triangleVerts = [];
    } else if (line.startsWith('vertex')) {
      const [, x, y, z] = line.split(/\s+/);
      triangleVerts.push([Number(x), Number(y), Number(z)]);
    } else if (line.startsWith('endfacet')) {
      if (triangleVerts.length === 3) {
        addFace(faces, vertices, currentNormal, triangleVerts[0], triangleVerts[1], triangleVerts[2]);
      }
      triangleVerts = [];
    }
  }

  if (!faces.length) throw new Error('Keine Facetten im STL gefunden.');
  return { faces, vertices: new Float32Array(vertices) };
}

function addFace(faceCollection, vertexStore, normal, v1, v2, v3) {
  const n = normalizeVector(
    normal?.every((value) => Number.isFinite(value)) ? normal : computeFaceNormal(v1, v2, v3)
  );
  const area = triangleArea(v1, v2, v3);

  faceCollection.push({
    normal: n,
    vertices: [v1, v2, v3],
    area
  });

  vertexStore.push(...v1, ...v2, ...v3);
}

function analyseMesh(mesh, fileName, options = {}) {
  const detailLevel = clampDetailLevel(options.detailLevel);
  const boundingBox = computeBoundingBox(mesh.vertices);
  const outlines = {
    XY: projectOutline(mesh.vertices, 'XY', detailLevel),
    YZ: projectOutline(mesh.vertices, 'YZ', detailLevel),
    ZX: projectOutline(mesh.vertices, 'ZX', detailLevel)
  };
  const planes = detectPlanarFeatures(mesh.faces);
  const axialCylinders = detectAxialCylindricalFeatures(mesh.faces, { boundingBox });
  const obliqueCylinders = detectObliqueCylindricalFeatures(mesh.faces);
  const cylinders = [...axialCylinders, ...obliqueCylinders];
  const surfaceArea = mesh.faces.reduce((acc, face) => acc + (face.area || 0), 0);
  const volume = Math.abs(computeSignedVolume(mesh.faces));

  const parametric = {
    generatedAt: new Date().toISOString(),
    meta: {
      fileName,
      triangles: mesh.faces.length,
      surfaceArea: roundTo(surfaceArea, 1e-3),
      volume: roundTo(volume, 1e-3),
      detailLevel
    },
    boundingBox,
    outlines: Object.fromEntries(
      Object.entries(outlines).map(([plane, outline]) => [
        plane,
        {
          area: outline.area,
          perimeter: outline.perimeter,
          points: outline.hull.map(([x, y]) => [roundTo(x, 1e-3), roundTo(y, 1e-3)]),
          bounds: outline.bounds
        }
      ])
    ),
    planes,
    cylinders
  };

  return {
    meta: parametric.meta,
    boundingBox,
    outlines,
    planes,
    cylinders,
    parametric
  };
}

function computeBoundingBox(vertices) {
  if (!vertices.length) return { width: 0, height: 0, depth: 0, min: [0, 0, 0], max: [0, 0, 0] };
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  for (let i = 0; i < vertices.length; i += 3) {
    const x = vertices[i];
    const y = vertices[i + 1];
    const z = vertices[i + 2];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }

  return {
    min: [minX, minY, minZ],
    max: [maxX, maxY, maxZ],
    width: maxX - minX,
    depth: maxY - minY,
    height: maxZ - minZ
  };
}

function projectOutline(vertices, plane, detailLevel = 0.6) {
  const points = [];
  for (let i = 0; i < vertices.length; i += 3) {
    const x = vertices[i];
    const y = vertices[i + 1];
    const z = vertices[i + 2];
    if (plane === 'XY') points.push([x, y]);
    else if (plane === 'YZ') points.push([y, z]);
    else points.push([z, x]);
  }

  const hull = buildOutlineHull(points, detailLevel);
  const area = Math.abs(polygonArea(hull));
  const perimeter = polygonPerimeter(hull);
  const bounds = compute2dBounds(hull);

  return { plane, hull, area, perimeter, bounds };
}

function convexHull2d(points) {
  if (!points.length) return [];
  const unique = dedupePoints(points);
  if (unique.length <= 2) return unique;

  unique.sort((a, b) => (a[0] === b[0] ? a[1] - b[1] : a[0] - b[0]));

  const lower = [];
  for (const point of unique) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], point) <= 0) {
      lower.pop();
    }
    lower.push(point);
  }

  const upper = [];
  for (let i = unique.length - 1; i >= 0; i -= 1) {
    const point = unique[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], point) <= 0) {
      upper.pop();
    }
    upper.push(point);
  }

  upper.pop();
  lower.pop();
  return lower.concat(upper);
}

function buildOutlineHull(points, detailLevel = 0.6) {
  const baseHull = convexHull2d(points);
  if (detailLevel <= 0.15 || baseHull.length <= 3) return baseHull;
  return refineHullWithConcavity(points, baseHull, detailLevel);
}

function dedupePoints(points, tolerance = 1e-4) {
  const map = new Map();
  for (const [x, y] of points) {
    const key = `${Math.round(x / tolerance)}|${Math.round(y / tolerance)}`;
    if (!map.has(key)) map.set(key, [x, y]);
  }
  return Array.from(map.values());
}

function cross(o, a, b) {
  return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
}

function refineHullWithConcavity(points, baseHull, detailLevel) {
  if (!baseHull.length) return baseHull;
  const deduped = dedupePoints(points);
  const candidateMap = new Map();
  const baseKeys = new Set(baseHull.map((pt) => pointKey(pt)));
  deduped.forEach((pt) => {
    const key = pointKey(pt);
    if (!baseKeys.has(key)) candidateMap.set(key, pt);
  });
  const candidates = Array.from(candidateMap.values());
  if (!candidates.length) return baseHull;

  const bounds = compute2dBounds(deduped);
  const maxSpan = Math.max(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY) || 1;
  const thresholdMin = maxSpan * 0.02;
  const threshold = Math.max(thresholdMin, maxSpan * (1 - detailLevel) * 0.35);
  const refined = baseHull.slice();
  let iterations = 0;

  while (candidates.length && iterations < 200) {
    let inserted = false;
    for (let i = 0; i < refined.length; i += 1) {
      const a = refined[i];
      const b = refined[(i + 1) % refined.length];
      let bestIndex = -1;
      let bestDistance = threshold;

      for (let j = 0; j < candidates.length; j += 1) {
        const candidate = candidates[j];
        if (cross(a, b, candidate) >= 0) continue;
        const distance = distancePointToEdge(candidate, a, b);
        if (distance > bestDistance) {
          bestDistance = distance;
          bestIndex = j;
        }
      }

      if (bestIndex !== -1) {
        const point = candidates.splice(bestIndex, 1)[0];
        refined.splice(i + 1, 0, point);
        inserted = true;
        if (refined.length > 1200) return refined;
      }
    }

    if (!inserted) break;
    iterations += 1;
  }

  return refined;
}

function polygonArea(points) {
  if (points.length < 3) return 0;
  let area = 0;
  for (let i = 0; i < points.length; i += 1) {
    const [x1, y1] = points[i];
    const [x2, y2] = points[(i + 1) % points.length];
    area += x1 * y2 - x2 * y1;
  }
  return area / 2;
}

function polygonPerimeter(points) {
  if (points.length < 2) return 0;
  let perimeter = 0;
  for (let i = 0; i < points.length; i += 1) {
    const [x1, y1] = points[i];
    const [x2, y2] = points[(i + 1) % points.length];
    perimeter += Math.hypot(x2 - x1, y2 - y1);
  }
  return perimeter;
}

function compute2dBounds(points) {
  if (!points.length) return { minX: 0, maxX: 0, minY: 0, maxY: 0 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of points) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return { minX, maxX, minY, maxY };
}

function detectPlanarFeatures(faces, options = {}) {
  const normalTolerance = options.normalTolerance ?? 0.12;
  const offsetTolerance = options.offsetTolerance ?? 0.6;
  const minArea = options.minArea ?? 0.5;

  const groups = new Map();

  faces.forEach((face) => {
    const normal = normalizeVector(face.normal);
    if (!isFiniteVector(normal)) return;
    const pointOnPlane = face.vertices[0];
    const offset = dot(normal, pointOnPlane);
    const key =
      `${quantize(normal[0], normalTolerance)}|` +
      `${quantize(normal[1], normalTolerance)}|` +
      `${quantize(normal[2], normalTolerance)}|` +
      `${quantize(offset, offsetTolerance)}`;

    if (!groups.has(key)) {
      groups.set(key, { faces: [], vertices: [], normals: [] });
    }
    const entry = groups.get(key);
    entry.faces.push(face);
    entry.vertices.push(...face.vertices);
    entry.normals.push(normal);
  });

  const features = [];

  for (const group of groups.values()) {
    const area = group.faces.reduce((acc, face) => acc + (face.area || 0), 0);
    if (area < minArea) continue;

    const averagedNormal = normalizeVector(
      group.normals.reduce(
        (acc, n) => [acc[0] + n[0], acc[1] + n[1], acc[2] + n[2]],
        [0, 0, 0]
      )
    );
    if (!isFiniteVector(averagedNormal)) continue;

    const centroidArray = computeCentroid(group.vertices);
    const centroid = { x: centroidArray[0], y: centroidArray[1], z: centroidArray[2] };
    const offsetValue = dot(averagedNormal, centroidArray);
    const orientation = classifyOrientation(averagedNormal);
    const span = computeSpan(group.vertices, orientation.axesInPlane).map((entry) => ({
      ...entry,
      size: roundTo(entry.size, 1e-3)
    }));

    features.push({
      orientation: orientation.label,
      axisAligned: orientation.axisAligned,
      offsetAxis: orientation.offsetAxis,
      offsetValue: roundTo(offsetValue, 1e-3),
      offsetCoordinate: orientation.axisAligned
        ? roundTo(centroid[orientation.offsetAxis.toLowerCase()], 1e-3)
        : null,
      area: roundTo(area, 1e-3),
      spans: span,
      axesInPlane: orientation.axesInPlane,
      centroid,
      normal: averagedNormal
    });
  }

  return features.sort((a, b) => b.area - a.area);
}

function detectAxialCylindricalFeatures(faces, options = {}) {
  const normalDotTolerance = options.normalDotTolerance ?? 0.18;
  const radiusStdFraction = options.radiusStdFraction ?? 0.18;
  const minFaceCount = options.minFaceCount ?? 60;
  const minSurfaceArea = options.minArea ?? 20;
  const minRadius = options.minRadius ?? 0.5;
  const minLength = options.minLength ?? 0.5;

  const axes = [
    { axis: 'X', vector: [1, 0, 0], index: 0, perp: [1, 2] },
    { axis: 'Y', vector: [0, 1, 0], index: 1, perp: [0, 2] },
    { axis: 'Z', vector: [0, 0, 1], index: 2, perp: [0, 1] }
  ];

  const features = [];

  axes.forEach((def) => {
    const candidates = [];

    faces.forEach((face) => {
      const dotAxis = Math.abs(dot(face.normal, def.vector));
      if (dotAxis > normalDotTolerance) return;
      const centroid = computeFaceCentroid(face.vertices);
      candidates.push({ face, centroid });
    });

    if (candidates.length < minFaceCount) return;

    const centerCoord1 = mean(candidates.map((entry) => entry.centroid[def.perp[0]]));
    const centerCoord2 = mean(candidates.map((entry) => entry.centroid[def.perp[1]]));

    const radii = candidates.map((entry) => {
      const dx = entry.centroid[def.perp[0]] - centerCoord1;
      const dy = entry.centroid[def.perp[1]] - centerCoord2;
      return Math.hypot(dx, dy);
    });

    const radius = mean(radii);
    if (!Number.isFinite(radius) || radius < minRadius) return;

    const radiusStd = stdDev(radii);
    if (!Number.isFinite(radiusStd) || radiusStd > Math.max(radiusStdFraction * radius, 0.25)) return;

    const axisValues = candidates.map((entry) => entry.centroid[def.index]);
    const axisMin = Math.min(...axisValues);
    const axisMax = Math.max(...axisValues);
    const length = axisMax - axisMin;
    if (!Number.isFinite(length) || length < minLength) return;

    const surfaceArea = candidates.reduce((acc, entry) => acc + (entry.face.area || 0), 0);
    if (surfaceArea < minSurfaceArea) return;

    const theoreticalArea = 2 * Math.PI * radius * Math.max(length, 1e-6);
    const coverage = theoreticalArea ? surfaceArea / theoreticalArea : 0;

    const center = buildCylinderCenter(def.axis, centerCoord1, centerCoord2);

    const midpoint = (axisMax + axisMin) / 2;
    const centerPoint = (() => {
      if (def.axis === 'X') return { x: roundTo(midpoint, 1e-3), y: roundTo(centerCoord1, 1e-3), z: roundTo(centerCoord2, 1e-3) };
      if (def.axis === 'Y') return { x: roundTo(centerCoord1, 1e-3), y: roundTo(midpoint, 1e-3), z: roundTo(centerCoord2, 1e-3) };
      return { x: roundTo(centerCoord1, 1e-3), y: roundTo(centerCoord2, 1e-3), z: roundTo(midpoint, 1e-3) };
    })();

    features.push({
      type: 'axial',
      axis: def.axis,
      axisLabel: def.axis,
      axisVector: def.vector,
      radius: roundTo(radius, 1e-3),
      radiusStd: roundTo(radiusStd, 1e-3),
      length: roundTo(length, 1e-3),
      axisRange: [roundTo(axisMin, 1e-3), roundTo(axisMax, 1e-3)],
      surfaceArea: roundTo(surfaceArea, 1e-3),
      theoreticalArea: roundTo(theoreticalArea, 1e-3),
      coverage: roundTo(coverage, 1e-2),
      faceCount: candidates.length,
      center: centerPoint
    });
  });

  return features.sort((a, b) => b.surfaceArea - a.surfaceArea);
}

function detectObliqueCylindricalFeatures(faces, options = {}) {
  const normalDotTolerance = options?.normalDotTolerance ?? 0.12;
  const radiusStdFraction = options?.radiusStdFraction ?? 0.22;
  const minFaceCount = options?.minFaceCount ?? 80;
  const minSurfaceArea = options?.minArea ?? 30;
  const minRadius = options?.minRadius ?? 0.8;
  const minLength = options?.minLength ?? 1.0;
  const sampleLimit = options?.sampleFaceLimit ?? 360;

  const candidateFaces = faces.filter((face) => face.area > 0.1);
  if (candidateFaces.length < minFaceCount) return [];

  const sampleStride = Math.max(1, Math.floor(candidateFaces.length / sampleLimit));
  const sampled = candidateFaces.filter((_, index) => index % sampleStride === 0).slice(0, sampleLimit);
  if (sampled.length < 10) return [];

  const seenAxes = [];
  const features = [];

  for (let i = 0; i < sampled.length; i += 1) {
    for (let j = i + 1; j < sampled.length; j += 1) {
      const axisDir = normalizeVector(cross3d(sampled[i].normal, sampled[j].normal));
      if (!isFiniteVector(axisDir) || Math.hypot(...axisDir) < 1e-3) continue;

      const canonicalAxis = canonicalizeAxis(axisDir);
      if (isDuplicateAxis(canonicalAxis, seenAxes, 0.15)) continue;

      const cluster = [];
      candidateFaces.forEach((face) => {
        if (Math.abs(dot(face.normal, canonicalAxis)) < normalDotTolerance) {
          cluster.push(face);
        }
      });

      if (cluster.length < minFaceCount) continue;

      const centroids = cluster.map((face) => computeFaceCentroid(face.vertices));
      const centerMean = meanPoint(centroids);
      const radii = centroids.map((point) => distancePointToLine(point, centerMean, canonicalAxis));
      const radius = mean(radii);
      if (!Number.isFinite(radius) || radius < minRadius) continue;

      const radiusStd = stdDev(radii);
      if (!Number.isFinite(radiusStd) || radiusStd > Math.max(radiusStdFraction * radius, 0.35)) continue;

      const projections = centroids.map((point) => dot(subtract(point, centerMean), canonicalAxis));
      const length = Math.max(...projections) - Math.min(...projections);
      if (!Number.isFinite(length) || length < minLength) continue;

      const surfaceArea = cluster.reduce((acc, face) => acc + (face.area || 0), 0);
      if (surfaceArea < minSurfaceArea) continue;

      features.push({
        type: 'oblique',
        axis: 'Schräg',
        axisLabel: 'Schräg',
        axisVector: canonicalAxis.map((value) => roundTo(value, 1e-3)),
        radius: roundTo(radius, 1e-3),
        radiusStd: roundTo(radiusStd, 1e-3),
        length: roundTo(length, 1e-3),
        axisRange: [roundTo(Math.min(...projections), 1e-3), roundTo(Math.max(...projections), 1e-3)],
        surfaceArea: roundTo(surfaceArea, 1e-3),
        theoreticalArea: roundTo(2 * Math.PI * radius * Math.max(length, 1e-6), 1e-3),
        coverage: roundTo(surfaceArea / (2 * Math.PI * radius * Math.max(length, 1e-6)), 1e-2),
        faceCount: cluster.length,
        center: {
          x: roundTo(centerMean[0], 1e-3),
          y: roundTo(centerMean[1], 1e-3),
          z: roundTo(centerMean[2], 1e-3)
        }
      });

      seenAxes.push(canonicalAxis);
    }
  }

  return dedupeFeatures(features);
}

function buildCylinderCenter(axis, coord1, coord2) {
  if (axis === 'X') {
    return { y: coord1, z: coord2 };
  }
  if (axis === 'Y') {
    return { x: coord1, z: coord2 };
  }
  return { x: coord1, y: coord2 };
}

function computeSpan(vertices, axes) {
  if (!axes?.length) return [];
  const spans = [];
  for (const axis of axes) {
    const idx = indexFromAxis(axis);
    let min = Infinity;
    let max = -Infinity;
    for (const vertex of vertices) {
      const value = vertex[idx];
      if (value < min) min = value;
      if (value > max) max = value;
    }
    spans.push({ axis, min, max, size: max - min });
  }
  return spans;
}

function classifyOrientation(normal) {
  const axes = ['X', 'Y', 'Z'];
  const absComponents = normal.map((value) => Math.abs(value));
  const dominantIndex = absComponents.indexOf(Math.max(...absComponents));

  if (absComponents[dominantIndex] > 0.92) {
    const axis = axes[dominantIndex];
    const axesInPlane = axes.filter((_, idx) => idx !== dominantIndex);
    return {
      label: axesInPlane.join(''),
      offsetAxis: axis,
      axesInPlane,
      axisAligned: true
    };
  }

  const sorted = [0, 1, 2].sort((a, b) => absComponents[a] - absComponents[b]);
  return {
    label: 'Schräg',
    offsetAxis: null,
    axesInPlane: [axes[sorted[0]], axes[sorted[1]]],
    axisAligned: false
  };
}

function computeCentroid(vertices) {
  if (!vertices.length) return [0, 0, 0];
  const sums = vertices.reduce(
    (acc, vertex) => {
      acc[0] += vertex[0];
      acc[1] += vertex[1];
      acc[2] += vertex[2];
      return acc;
    },
    [0, 0, 0]
  );
  return sums.map((value) => value / vertices.length);
}

function computeFaceCentroid(vertices) {
  if (!Array.isArray(vertices) || !vertices.length) return [0, 0, 0];
  const sums = vertices.reduce(
    (acc, vertex) => {
      acc[0] += vertex[0];
      acc[1] += vertex[1];
      acc[2] += vertex[2];
      return acc;
    },
    [0, 0, 0]
  );
  return sums.map((value) => value / vertices.length);
}

function roundTo(value, step = 1e-6) {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value / step) * step;
}

function quantize(value, tolerance) {
  return Math.round(value / tolerance) * tolerance;
}

function computeFaceNormal(v1, v2, v3) {
  const ax = v2[0] - v1[0];
  const ay = v2[1] - v1[1];
  const az = v2[2] - v1[2];
  const bx = v3[0] - v1[0];
  const by = v3[1] - v1[1];
  const bz = v3[2] - v1[2];
  return [
    ay * bz - az * by,
    az * bx - ax * bz,
    ax * by - ay * bx
  ];
}

function triangleArea(v1, v2, v3) {
  const ax = v2[0] - v1[0];
  const ay = v2[1] - v1[1];
  const az = v2[2] - v1[2];
  const bx = v3[0] - v1[0];
  const by = v3[1] - v1[1];
  const bz = v3[2] - v1[2];
  const crossX = ay * bz - az * by;
  const crossY = az * bx - ax * bz;
  const crossZ = ax * by - ay * bx;
  return 0.5 * Math.hypot(crossX, crossY, crossZ);
}

function normalizeVector(vector) {
  const length = Math.hypot(vector[0], vector[1], vector[2]);
  if (!length) return [0, 0, 0];
  return [vector[0] / length, vector[1] / length, vector[2] / length];
}

function isFiniteVector(vector) {
  return vector.every((value) => Number.isFinite(value));
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function computeSignedVolume(faces) {
  let total = 0;
  for (const face of faces) {
    const [v0, v1, v2] = face.vertices;
    total += dot(v0, cross3d(v1, v2));
  }
  return total / 6;
}

function cross3d(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0]
  ];
}

function indexFromAxis(axis) {
  return axis === 'X' ? 0 : axis === 'Y' ? 1 : 2;
}

function distancePointToEdge(point, start, end) {
  const [px, py] = point;
  const [ax, ay] = start;
  const [bx, by] = end;
  const abx = bx - ax;
  const aby = by - ay;
  const apx = px - ax;
  const apy = py - ay;
  const area = Math.abs(abx * apy - aby * apx);
  const length = Math.hypot(abx, aby) || 1;
  return area / length;
}

function pointKey([x, y], tolerance = 1e-4) {
  return `${Math.round(x / tolerance)}|${Math.round(y / tolerance)}`;
}

function clampDetailLevel(value) {
  if (!Number.isFinite(value)) return 0.6;
  return Math.min(0.99, Math.max(0.05, value));
}

function canonicalizeAxis(axis) {
  if (!isFiniteVector(axis)) return [0, 0, 0];
  const normalized = normalizeVector(axis);
  if (normalized[0] < 0 || (normalized[0] === 0 && normalized[1] < 0) || (normalized[0] === 0 && normalized[1] === 0 && normalized[2] < 0)) {
    return normalized.map((value) => -value);
  }
  return normalized;
}

function isDuplicateAxis(axis, axisList, tolerance = 0.2) {
  return axisList.some((existing) => Math.abs(dot(existing, axis)) > 1 - tolerance);
}

function meanPoint(points) {
  if (!points.length) return [0, 0, 0];
  const sums = points.reduce(
    (acc, point) => {
      acc[0] += point[0];
      acc[1] += point[1];
      acc[2] += point[2];
      return acc;
    },
    [0, 0, 0]
  );
  return sums.map((value) => value / points.length);
}

function subtract(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function distancePointToLine(point, origin, direction) {
  const vec = subtract(point, origin);
  const crossVec = cross3d(vec, direction);
  return Math.hypot(crossVec[0], crossVec[1], crossVec[2]);
}

function dedupeFeatures(features) {
  const result = [];
  features.forEach((feature) => {
    if (
      !result.some(
        (existing) =>
          Math.abs(dot(existing.axisVector || [0, 0, 0], feature.axisVector || [0, 0, 0])) > 0.995 &&
          Math.abs(existing.radius - feature.radius) < 0.05 &&
          Math.abs(existing.length - feature.length) < 0.2
      )
    ) {
      result.push(feature);
    }
  });
  return result.sort((a, b) => b.surfaceArea - a.surfaceArea);
}

function mean(values) {
  if (!values?.length) return 0;
  const sum = values.reduce((acc, value) => acc + value, 0);
  return sum / values.length;
}

function stdDev(values) {
  if (!values?.length) return 0;
  const avg = mean(values);
  const variance = values.reduce((acc, value) => acc + (value - avg) ** 2, 0) / values.length;
  return Math.sqrt(Math.max(variance, 0));
}

export {
  parseStl,
  analyseMesh,
  projectOutline,
  computeBoundingBox,
  detectPlanarFeatures,
  detectAxialCylindricalFeatures,
  detectObliqueCylindricalFeatures
};
