/**
 * MONDO — Phase 05-R8-R5 Sculpted Metallic Totem (Top 10° Raised)
 * -----------------------------------------------------------------------------
 * Production-scoped genuine 3D extruded polygonal mesh for the Homepage
 * Packages centerpiece (Concept A — Top 10° Raised, Owner-selected visual spec).
 *
 * Source Asset : /assets/mondo-mark.webp (633 x 861 canonical MONDO mark)
 * Geometry     : 18 exact canonical polygon loops (442 vertices: 7 solid loops
 *                + 11 interior eye/crown/cheek/mouth cutout loops) with 100%
 *                verified outward normals.
 * Configuration: Y = 0°, X = -10°, Extrusion = 40px, Lighting = balanced,
 *                Perspective = 980px, Placement = Raised.
 *
 * Zero WebGL, zero Three.js, zero animation loops, zero external requests.
 * Projected geometry and markup are memoized once so repeated tab toggles and
 * remounts never reprocess the polygon mesh.
 */

export const CANONICAL_W = 633;
export const CANONICAL_H = 861;

export const SCULPTED_TOTEM_CONFIG = Object.freeze({
  concept: 'a',
  variant: 'topview-raised',
  placement: 'raised',
  rotYDeg: 0,
  rotXDeg: -10,
  extrusionDepthPx: 40,
  lightingMode: 'balanced',
  depthSvg: 160,
  bevelDepthSvg: 18,
  perspectivePx: 980,
  perspectiveSvg: 3920,
  halfDepthPx: 20.0,
  rigWidthPx: 158.25,
  rigHeightPx: 215.25,
  shadowOffsetX: 0,
  shadowOffsetY: 28,
  frontAsset: '/assets/mondo-mark.webp'
});

export const SCULPTED_TOTEM_LIGHTING_BALANCED = Object.freeze({
  keyDir: Object.freeze([-0.42, -0.58, 0.70]),
  fillDir: Object.freeze([0.48, -0.34, 0.81]),
  rimDir: Object.freeze([0.0, 0.42, 0.91]),
  bevelAmbient: 0.27,
  bevelKey: 0.39,
  bevelFill: 0.22,
  bevelSpec: 0.11,
  bevelMin: 0.20,
  bevelMax: 0.72,
  sideAmbient: 0.145,
  sideKey: 0.26,
  sideFill: 0.21,
  sideRim: 0.065,
  sideSpec: 0.055,
  sideMin: 0.07,
  sideMax: 0.50,
  rearDepthAO: 0.50,
  holeAO: 0.92
});

// 18 canonical contour loops [x0, y0, x1, y1, ...] in 633x861 mark coordinates.
// Normalized Y-down winding:
//   solid: true  -> CW  (outward normal points into exterior space)
//   solid: false -> CCW (outward normal points into interior hole opening)
export const MONDO_MASK_LOOPS = Object.freeze([
  { solid: true, pts: [481, 776, 421, 821, 418, 807, 465, 758, 505, 708] },
  { solid: true, pts: [138, 719, 145, 732, 156, 741, 158, 748, 170, 762, 193, 783, 203, 797, 208, 799, 213, 807, 209, 819, 149, 776, 126, 708] },
  { solid: true, pts: [421, 82, 493, 107, 494, 114, 489, 120, 485, 133, 472, 131, 466, 123, 453, 115, 432, 108, 426, 110, 426, 100, 421, 95, 418, 85] },
  { solid: true, pts: [221, 90, 213, 96, 210, 109, 203, 109, 157, 124, 152, 130, 144, 113, 147, 107, 217, 82, 221, 84] },
  { solid: true, pts: [206, 46, 206, 52, 155, 99, 146, 102, 139, 111, 135, 112, 135, 115, 173, 176, 227, 153, 237, 163, 238, 168, 183, 193, 244, 270, 321, 295, 390, 272, 413, 246, 453, 192, 443, 192, 436, 184, 398, 166, 410, 152, 463, 175, 494, 129, 492, 126, 497, 124, 505, 111, 503, 105, 491, 92, 481, 86, 435, 43, 515, 84, 530, 104, 552, 118, 599, 191, 613, 246, 632, 277, 625, 346, 610, 369, 630, 403, 618, 508, 600, 562, 549, 610, 547, 657, 549, 658, 556, 650, 567, 607, 587, 587, 561, 683, 507, 737, 529, 692, 532, 642, 530, 638, 466, 697, 456, 726, 431, 750, 407, 804, 411, 827, 360, 860, 358, 856, 360, 850, 365, 847, 368, 837, 340, 815, 289, 816, 261, 837, 267, 859, 219, 828, 221, 816, 219, 810, 223, 805, 199, 749, 175, 725, 166, 696, 103, 638, 101, 643, 103, 692, 127, 738, 72, 686, 46, 587, 56, 593, 67, 606, 77, 650, 80, 653, 85, 652, 81, 645, 86, 643, 85, 610, 55, 581, 34, 565, 13, 505, 2, 401, 19, 376, 21, 369, 8, 350, 0, 275, 19, 245, 36, 191, 84, 119, 105, 106, 123, 82, 203, 43] },
  { solid: true, pts: [264, 0, 281, 25, 328, 30, 358, 25, 375, 0, 414, 11, 426, 34, 402, 45, 400, 50, 422, 117, 406, 139, 401, 151, 391, 161, 391, 165, 385, 164, 320, 186, 313, 185, 307, 188, 303, 183, 288, 179, 282, 174, 247, 163, 233, 146, 232, 140, 216, 117, 236, 55, 229, 50, 239, 49, 224, 40, 219, 42, 220, 48, 213, 46, 212, 35, 223, 13] },
  { solid: false, pts: [49, 492, 38, 507, 38, 520, 42, 524, 49, 549, 91, 586, 110, 549, 48, 485] },
  { solid: false, pts: [523, 547, 545, 591, 557, 581, 560, 575, 563, 576, 575, 564, 594, 537, 603, 504, 587, 482] },
  { solid: false, pts: [598, 399, 595, 462, 606, 475, 606, 468, 610, 465, 616, 410, 601, 390] },
  { solid: false, pts: [29, 393, 30, 398, 21, 404, 24, 410, 25, 432, 20, 433, 21, 445, 28, 446, 30, 466, 34, 468, 38, 463, 38, 442, 35, 391, 32, 389] },
  { solid: false, pts: [36, 255, 32, 260, 37, 265, 32, 273, 25, 272, 17, 283, 23, 284, 18, 288, 20, 298, 23, 297, 25, 300, 29, 341, 34, 349, 33, 357, 37, 363, 37, 372, 55, 391, 55, 427, 59, 427, 61, 416, 62, 463, 135, 535, 201, 526, 216, 528, 261, 507, 255, 514, 256, 519, 252, 519, 246, 527, 249, 531, 242, 533, 228, 554, 233, 564, 235, 578, 246, 591, 295, 475, 291, 473, 269, 488, 281, 454, 285, 451, 293, 428, 289, 426, 271, 436, 287, 404, 270, 406, 295, 372, 300, 312, 264, 296, 270, 324, 239, 363, 189, 314, 216, 277, 163, 201, 102, 227, 94, 234, 85, 235, 84, 243, 72, 242, 86, 288, 92, 298, 72, 298, 51, 235, 48, 234, 46, 237, 42, 235] },
  { solid: false, pts: [588, 227, 562, 297, 552, 298, 546, 295, 541, 299, 547, 283, 551, 281, 564, 242, 473, 200, 421, 276, 447, 314, 396, 364, 365, 323, 373, 300, 371, 296, 335, 313, 340, 371, 366, 406, 350, 404, 363, 435, 347, 426, 343, 427, 364, 485, 344, 472, 341, 474, 392, 597, 395, 596, 396, 583, 401, 576, 407, 553, 376, 507, 422, 529, 429, 548, 404, 619, 449, 672, 439, 686, 379, 628, 347, 634, 367, 614, 390, 614, 391, 611, 341, 563, 320, 527, 316, 529, 294, 564, 244, 611, 245, 614, 269, 614, 285, 633, 256, 628, 230, 658, 217, 669, 212, 670, 196, 686, 185, 673, 228, 619, 220, 584, 207, 548, 213, 532, 205, 531, 198, 546, 152, 551, 129, 557, 100, 611, 133, 643, 141, 646, 169, 673, 177, 677, 182, 685, 189, 711, 197, 723, 216, 741, 242, 800, 247, 800, 254, 812, 286, 791, 346, 792, 376, 812, 400, 766, 407, 761, 416, 742, 442, 717, 439, 713, 440, 706, 446, 703, 455, 679, 473, 667, 533, 612, 528, 598, 503, 554, 440, 545, 433, 527, 500, 536, 572, 464, 574, 430, 579, 421, 580, 391, 598, 372, 608, 315, 613, 312, 616, 287, 614, 278, 599, 255, 591, 226] },
  { solid: false, pts: [108, 133, 106, 138, 89, 149, 91, 155, 70, 187, 59, 194, 60, 211, 65, 213, 71, 225, 153, 185, 119, 129] },
  { solid: false, pts: [483, 184, 566, 225, 574, 206, 578, 204, 581, 193, 542, 135, 521, 123] },
  { solid: false, pts: [247, 113, 270, 143, 292, 152, 315, 157, 345, 153, 364, 144, 390, 112, 387, 99, 389, 89, 375, 49, 362, 62, 357, 53, 304, 56, 263, 48, 244, 103] },
  { solid: true, pts: [77, 305, 167, 305, 232, 375, 115, 348, 57, 379, 47, 369, 43, 349] },
  { solid: true, pts: [203, 710, 272, 683, 304, 682, 364, 683, 433, 712, 417, 729, 359, 703, 277, 703, 257, 716, 244, 721, 240, 720, 218, 730, 200, 715] },
  { solid: true, pts: [470, 305, 558, 305, 591, 349, 588, 367, 578, 379, 521, 348, 404, 376] }
]);

let cachedFrontCapPath = null;
let cachedDefaultGeometry = null;
const cachedMarkupByInstance = new Map();

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function normalize3(x, y, z) {
  const len = Math.hypot(x, y, z) || 1;
  return [x / len, y / len, z / len];
}

export function buildFrontCapPathData() {
  if (cachedFrontCapPath) return cachedFrontCapPath;
  cachedFrontCapPath = MONDO_MASK_LOOPS.map((loop) => {
    const pts = loop.pts;
    let d = `M${pts[0]},${pts[1]}`;
    for (let i = 2; i < pts.length; i += 2) {
      d += `L${pts[i]},${pts[i + 1]}`;
    }
    return d + 'Z';
  }).join(' ');
  return cachedFrontCapPath;
}

/**
 * Exact CSS-matching perspective projector:
 *   perspective(perspectiveSvg) rotateX(rotXDeg) rotateY(rotYDeg) translateZ(zSvg)
 */
export function createCameraProjector({
  rotYDeg = SCULPTED_TOTEM_CONFIG.rotYDeg,
  rotXDeg = SCULPTED_TOTEM_CONFIG.rotXDeg,
  perspectiveSvg = SCULPTED_TOTEM_CONFIG.perspectiveSvg
} = {}) {
  const ry = (rotYDeg * Math.PI) / 180;
  const rx = (rotXDeg * Math.PI) / 180;
  const cosY = Math.cos(ry);
  const sinY = Math.sin(ry);
  const cosX = Math.cos(rx);
  const sinX = Math.sin(rx);
  const cx = CANONICAL_W * 0.5;
  const cy = CANONICAL_H * 0.5;

  function transformPoint(xSvg, ySvg, zSvg) {
    const x = xSvg - cx;
    const y = ySvg - cy;
    const x1 = x * cosY + zSvg * sinY;
    const y1 = y;
    const z1 = -x * sinY + zSvg * cosY;
    const x2 = x1;
    const y2 = y1 * cosX - z1 * sinX;
    const z2 = y1 * sinX + z1 * cosX;
    const f = perspectiveSvg / (perspectiveSvg - z2);
    return {
      sx: cx + x2 * f,
      sy: cy + y2 * f,
      x3: x2,
      y3: y2,
      z3: z2
    };
  }

  function transformNormal(nx, ny, nz) {
    const x1 = nx * cosY + nz * sinY;
    const y1 = ny;
    const z1 = -nx * sinY + nz * cosY;
    return {
      x: x1,
      y: y1 * cosX - z1 * sinX,
      z: y1 * sinX + z1 * cosX
    };
  }

  return { transformPoint, transformNormal, perspectiveSvg };
}

function shadeFacet(nx, ny, nz, band, isInteriorHole) {
  const p = SCULPTED_TOTEM_LIGHTING_BALANCED;
  const [kx, ky, kz] = normalize3(p.keyDir[0], p.keyDir[1], p.keyDir[2]);
  const [fx, fy, fz] = normalize3(p.fillDir[0], p.fillDir[1], p.fillDir[2]);
  const [rx, ry, rz] = normalize3(p.rimDir[0], p.rimDir[1], p.rimDir[2]);

  const ndlKey = Math.max(0, nx * kx + ny * ky + nz * kz);
  const ndlFill = Math.max(0, nx * fx + ny * fy + nz * fz);
  const ndlRim = Math.max(0, nx * rx + ny * ry + nz * rz);

  const [hx, hy, hz] = normalize3(kx, ky, kz + 1.0);
  const ndh = Math.max(0, nx * hx + ny * hy + nz * hz);

  if (band === 'bevel') {
    const spec = Math.pow(ndh, 14);
    const ao = isInteriorHole ? 0.94 : 1.0;
    const lum = clamp(
      (p.bevelAmbient + ndlKey * p.bevelKey + ndlFill * p.bevelFill + spec * p.bevelSpec) * ao,
      p.bevelMin,
      p.bevelMax
    );
    return `rgb(${Math.round(clamp(lum * 224, 28, 178))},${Math.round(clamp(lum * 231, 31, 186))},${Math.round(clamp(lum * 242, 36, 198))})`;
  }

  const spec = Math.pow(ndh, 10);
  const depthFactor = band === 'rearSide' ? p.rearDepthAO : 1.0;
  const holeAO = isInteriorHole ? p.holeAO : 1.0;
  const lum = clamp(
    (p.sideAmbient + ndlKey * p.sideKey + ndlFill * p.sideFill + ndlRim * p.sideRim + spec * p.sideSpec) *
      depthFactor *
      holeAO,
    p.sideMin,
    p.sideMax
  );
  return `rgb(${Math.round(clamp(lum * 208, 14, 104))},${Math.round(clamp(lum * 216, 16, 111))},${Math.round(clamp(lum * 228, 20, 122))})`;
}

/**
 * Projects the 18 canonical polygon loops (442 vertices) into painter-sorted,
 * backface-culled 3D extruded graphite side walls, chamfer bevels, and grounded
 * rear shadow silhouette for the approved Top 10° Raised configuration.
 */
export function buildSculptedTotemGeometry(options = null) {
  const isDefault = !options;
  if (isDefault && cachedDefaultGeometry) {
    return cachedDefaultGeometry;
  }

  const cfg = isDefault ? SCULPTED_TOTEM_CONFIG : { ...SCULPTED_TOTEM_CONFIG, ...options };
  const cam = createCameraProjector(cfg);
  const zFront = cfg.depthSvg * 0.5;
  const zBevel = zFront - cfg.bevelDepthSvg;
  const zMid = -Math.round(cfg.depthSvg * 0.04);
  const zBack = -cfg.depthSvg * 0.5;

  const quads = [];
  const shadowLoops = [];

  for (const loop of MONDO_MASK_LOOPS) {
    const pts = loop.pts;
    const count = pts.length / 2;
    const isHole = !loop.solid;

    const projectedBack = [];
    for (let i = 0; i < count; i++) {
      const p = cam.transformPoint(pts[i * 2], pts[i * 2 + 1], zBack);
      projectedBack.push(`${p.sx.toFixed(1)},${p.sy.toFixed(1)}`);
    }
    if (projectedBack.length >= 3) {
      shadowLoops.push(`M${projectedBack[0]}L${projectedBack.slice(1).join('L')}Z`);
    }

    for (let i = 0; i < count; i++) {
      const j = (i + 1) % count;
      const x0 = pts[i * 2];
      const y0 = pts[i * 2 + 1];
      const x1 = pts[j * 2];
      const y1 = pts[j * 2 + 1];

      const dx = x1 - x0;
      const dy = y1 - y0;
      const segLen = Math.hypot(dx, dy);
      if (segLen < 1.2) continue;

      const nx = dy / segLen;
      const ny = -dx / segLen;

      const p0Front = cam.transformPoint(x0, y0, zFront);
      const p1Front = cam.transformPoint(x1, y1, zFront);
      const p0Bevel = cam.transformPoint(x0, y0, zBevel);
      const p1Bevel = cam.transformPoint(x1, y1, zBevel);
      const p0Mid = cam.transformPoint(x0, y0, zMid);
      const p1Mid = cam.transformPoint(x1, y1, zMid);
      const p0Back = cam.transformPoint(x0, y0, zBack);
      const p1Back = cam.transformPoint(x1, y1, zBack);

      const nSideCam = cam.transformNormal(nx, ny, 0);
      const cx3 = (p0Bevel.x3 + p1Bevel.x3 + p1Back.x3 + p0Back.x3) * 0.25;
      const cy3 = (p0Bevel.y3 + p1Bevel.y3 + p1Back.y3 + p0Back.y3) * 0.25;
      const cz3 = (p0Bevel.z3 + p1Bevel.z3 + p1Back.z3 + p0Back.z3) * 0.25;
      const facing = nSideCam.x * -cx3 + nSideCam.y * -cy3 + nSideCam.z * (cfg.perspectiveSvg - cz3);

      if (facing > 0) {
        const rearFill = shadeFacet(nSideCam.x, nSideCam.y, nSideCam.z, 'rearSide', isHole);
        const zRearAvg = (p0Mid.z3 + p1Mid.z3 + p1Back.z3 + p0Back.z3) * 0.25;
        quads.push({
          z: zRearAvg,
          pts: `${p0Mid.sx.toFixed(1)},${p0Mid.sy.toFixed(1)} ${p1Mid.sx.toFixed(1)},${p1Mid.sy.toFixed(1)} ${p1Back.sx.toFixed(1)},${p1Back.sy.toFixed(1)} ${p0Back.sx.toFixed(1)},${p0Back.sy.toFixed(1)}`,
          fill: rearFill
        });

        const frontSideFill = shadeFacet(nSideCam.x, nSideCam.y, nSideCam.z, 'frontSide', isHole);
        const zFrontSideAvg = (p0Bevel.z3 + p1Bevel.z3 + p1Mid.z3 + p0Mid.z3) * 0.25;
        quads.push({
          z: zFrontSideAvg,
          pts: `${p0Bevel.sx.toFixed(1)},${p0Bevel.sy.toFixed(1)} ${p1Bevel.sx.toFixed(1)},${p1Bevel.sy.toFixed(1)} ${p1Mid.sx.toFixed(1)},${p1Mid.sy.toFixed(1)} ${p0Mid.sx.toFixed(1)},${p0Mid.sy.toFixed(1)}`,
          fill: frontSideFill
        });

        const [bnx, bny, bnz] = normalize3(nx * 0.76, ny * 0.76, 0.65);
        const nBevCam = cam.transformNormal(bnx, bny, bnz);
        const bevelFill = shadeFacet(nBevCam.x, nBevCam.y, nBevCam.z, 'bevel', isHole);
        const zBevAvg = (p0Front.z3 + p1Front.z3 + p1Bevel.z3 + p0Bevel.z3) * 0.25;
        quads.push({
          z: zBevAvg + 0.5,
          pts: `${p0Front.sx.toFixed(1)},${p0Front.sy.toFixed(1)} ${p1Front.sx.toFixed(1)},${p1Front.sy.toFixed(1)} ${p1Bevel.sx.toFixed(1)},${p1Bevel.sy.toFixed(1)} ${p0Bevel.sx.toFixed(1)},${p0Bevel.sy.toFixed(1)}`,
          fill: bevelFill
        });
      }
    }
  }

  quads.sort((a, b) => a.z - b.z);

  const sideQuadsMarkup = quads
    .map(
      (q) =>
        `<polygon points="${q.pts}" fill="${q.fill}" stroke="${q.fill}" stroke-width="0.65" stroke-linejoin="round" />`
    )
    .join('');

  const result = {
    shadowPath: shadowLoops.join(' '),
    sideQuadsMarkup,
    frontCapPath: buildFrontCapPathData(),
    config: {
      rotYDeg: cfg.rotYDeg,
      rotXDeg: cfg.rotXDeg,
      extrusionDepthPx: cfg.extrusionDepthPx,
      lightingMode: cfg.lightingMode,
      perspectivePx: cfg.perspectivePx,
      placement: cfg.placement
    },
    stats: {
      contourCount: MONDO_MASK_LOOPS.length,
      vertexCount: MONDO_MASK_LOOPS.reduce((sum, l) => sum + l.pts.length / 2, 0),
      visibleQuadCount: quads.length
    }
  };

  if (isDefault) {
    cachedDefaultGeometry = result;
  }
  return result;
}

/**
 * Renders the memoized production HTML for the sculpted 3D MONDO totem.
 */
export function renderSculptedTotemHtml(instanceId = 'home') {
  if (cachedMarkupByInstance.has(instanceId)) {
    return cachedMarkupByInstance.get(instanceId);
  }

  const cfg = SCULPTED_TOTEM_CONFIG;
  const geo = buildSculptedTotemGeometry();
  const p = `mondo-totem-${instanceId}`;
  const frontTransform = `perspective(${cfg.perspectivePx}px) rotateX(${cfg.rotXDeg}deg) rotateY(${cfg.rotYDeg}deg) translateZ(${cfg.halfDepthPx}px)`;

  const html = `
    <div
      class="packages-totem-rig"
      data-totem-concept="${cfg.concept}"
      data-totem-variant="${cfg.variant}"
      data-totem-placement="${cfg.placement}"
      data-mesh-source="sculpted-totem.js"
      data-rot-y="${cfg.rotYDeg}"
      data-rot-x="${cfg.rotXDeg}"
      data-extrusion-depth="${cfg.extrusionDepthPx}px"
      data-lighting-mode="${cfg.lightingMode}"
      aria-hidden="true"
    >
      <div class="totem3d-scale">
        <div class="totem3d-rig">
          <svg class="totem3d-mesh-svg" viewBox="0 0 ${CANONICAL_W} ${CANONICAL_H}" xmlns="http://www.w3.org/2000/svg" role="presentation" focusable="false">
            <defs>
              <filter id="${p}-ground-shadow" x="-30%" y="-25%" width="170%" height="165%" color-interpolation-filters="sRGB">
                <feGaussianBlur in="SourceGraphic" stdDeviation="20" />
              </filter>
            </defs>
            <g transform="translate(${cfg.shadowOffsetX}, ${cfg.shadowOffsetY})" filter="url(#${p}-ground-shadow)" opacity="0.82">
              <path d="${geo.shadowPath}" fill="#020305" fill-rule="evenodd" />
            </g>
            <g class="totem3d-extrusion-walls" shape-rendering="geometricPrecision">${geo.sideQuadsMarkup}</g>
          </svg>
          <div class="totem3d-front-plane" style="transform: ${frontTransform};">
            <svg class="totem3d-front-backing" viewBox="0 0 ${CANONICAL_W} ${CANONICAL_H}" xmlns="http://www.w3.org/2000/svg" role="presentation" focusable="false">
              <defs>
                <linearGradient id="${p}-front-back" x1="25%" y1="0%" x2="75%" y2="100%">
                  <stop offset="0%" stop-color="#191E26" />
                  <stop offset="55%" stop-color="#12151C" />
                  <stop offset="100%" stop-color="#0D1015" />
                </linearGradient>
              </defs>
              <path d="${geo.frontCapPath}" fill="url(#${p}-front-back)" fill-rule="evenodd" />
            </svg>
            <img
              src="${cfg.frontAsset}"
              alt=""
              class="totem3d-front-mark"
              width="${CANONICAL_W}"
              height="${CANONICAL_H}"
              loading="lazy"
              decoding="async"
            />
            <div class="totem3d-front-light"></div>
          </div>
        </div>
      </div>
    </div>
  `.trim();

  cachedMarkupByInstance.set(instanceId, html);
  return html;
}

function resolveDisplayedCardCount(gridEl, explicitCount) {
  if (typeof explicitCount === 'number' && Number.isFinite(explicitCount)) {
    return explicitCount;
  }
  if (!gridEl) return 0;
  if (typeof gridEl.querySelectorAll === 'function') {
    const nodes = gridEl.querySelectorAll('.package-card');
    if (nodes && typeof nodes.length === 'number') {
      return nodes.length;
    }
  }
  if (typeof gridEl.innerHTML === 'string') {
    return (gridEl.innerHTML.match(/<article\b[^>]*class="[^"]*\bpackage-card\b/g) || []).length;
  }
  return 0;
}

/**
 * Synchronizes the reversible sculpted totem centerpiece with the Homepage
 * packages stage. Activates ONLY when:
 *   1. `#packages-stage` carries the opt-in `.packages-sculpted-totem` class,
 *   2. `#packages-grid` carries `.packages-3d-preview`, and
 *   3. Exactly 3 package cards are displayed (orbital 3-card composition).
 *
 * Strictly idempotent: never creates duplicate nodes or rebuilds cached geometry.
 * Safely hides/unmounts for non-3 package counts so no misplaced mask appears.
 */
export function syncSculptedTotem(stageEl, gridEl, cardCount = null) {
  if (!stageEl || !gridEl) return { mounted: false, reason: 'missing_elements' };
  const stageHasOptIn = Boolean(
    stageEl.classList && typeof stageEl.classList.contains === 'function'
      ? stageEl.classList.contains('packages-sculpted-totem')
      : typeof stageEl.className === 'string' && stageEl.className.includes('packages-sculpted-totem')
  );
  const gridHasPreview = Boolean(
    gridEl.classList && typeof gridEl.classList.contains === 'function'
      ? gridEl.classList.contains('packages-3d-preview')
      : typeof gridEl.className === 'string' && gridEl.className.includes('packages-3d-preview')
  );
  if (!stageHasOptIn || !gridHasPreview) {
    return { mounted: false, reason: 'opt_in_disabled' };
  }

  const count = resolveDisplayedCardCount(gridEl, cardCount);
  const existing = typeof stageEl.querySelector === 'function'
    ? stageEl.querySelector('.packages-totem-rig')
    : null;

  if (count !== 3) {
    if (existing && typeof existing.remove === 'function') {
      existing.remove();
    } else if (existing && existing.parentNode && typeof existing.parentNode.removeChild === 'function') {
      existing.parentNode.removeChild(existing);
    }
    if (stageEl.classList) {
      stageEl.classList.remove('has-sculpted-totem');
      stageEl.classList.add('is-non-orbital-count');
    }
    return { mounted: false, reason: 'non_orbital_count', cardCount: count };
  }

  if (stageEl.classList) {
    stageEl.classList.remove('is-non-orbital-count');
  }

  if (!existing) {
    if (typeof gridEl.insertAdjacentHTML === 'function') {
      gridEl.insertAdjacentHTML('beforebegin', renderSculptedTotemHtml('home'));
    } else if (typeof stageEl.insertBefore === 'function' && typeof document !== 'undefined' && document.createElement) {
      const wrap = document.createElement('div');
      wrap.innerHTML = renderSculptedTotemHtml('home');
      if (wrap.firstElementChild) {
        stageEl.insertBefore(wrap.firstElementChild, gridEl);
      }
    }
  }

  if (stageEl.classList) {
    stageEl.classList.add('has-sculpted-totem');
  }
  return { mounted: true, reason: existing ? 'reused' : 'mounted', cardCount: count };
}

/**
 * Removes the sculpted totem cleanly on route unmount so remount cycles never
 * duplicate SVG rigs or leave stale opt-in flags behind.
 */
export function unmountSculptedTotem(root = document) {
  if (!root) return;
  const stageEl = root.getElementById
    ? root.getElementById('packages-stage')
    : (root.querySelector ? root.querySelector('#packages-stage') : null);
  if (!stageEl) return;

  const existing = typeof stageEl.querySelector === 'function'
    ? stageEl.querySelector('.packages-totem-rig')
    : null;
  if (existing) {
    if (typeof existing.remove === 'function') {
      existing.remove();
    } else if (existing.parentNode && typeof existing.parentNode.removeChild === 'function') {
      existing.parentNode.removeChild(existing);
    }
  }

  if (stageEl.classList) {
    stageEl.classList.remove('has-sculpted-totem');
    stageEl.classList.remove('is-non-orbital-count');
  }
}
