'use strict';

const jpeg = require('jpeg-js');

/**
 * Homey shows album art as a square. Movie and series posters are 2:3, so Homey stretches
 * them. This pads a poster to a square instead: the whole poster in the middle, on a
 * blurred and darkened copy of itself. Pure JavaScript, so it runs on every Homey.
 *
 * Images that are already (nearly) square, like album covers, are returned unchanged,
 * and so is anything that isn't a JPEG we can read.
 */

const SQUARE_TOLERANCE = 0.05;
const BLUR_GRID = 12;
const DARKEN = 0.4;
const QUALITY = 88;

function isNearlySquare(width, height) {
  return Math.abs(width - height) / Math.max(width, height) <= SQUARE_TOLERANCE;
}

/**
 * Averages the centre square of the image down to a tiny grid. Scaling that grid back up
 * gives a soft, blurred background that matches the poster's colours.
 */
function blurGrid(src, width, height) {
  const side = Math.min(width, height);
  const x0 = (width - side) / 2;
  const y0 = (height - side) / 2;
  const cell = side / BLUR_GRID;
  const samples = 4;
  const grid = new Float32Array(BLUR_GRID * BLUR_GRID * 3);
  for (let gy = 0; gy < BLUR_GRID; gy++) {
    for (let gx = 0; gx < BLUR_GRID; gx++) {
      let r = 0; let g = 0; let b = 0;
      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const px = Math.min(width - 1, Math.floor(x0 + (gx + (sx + 0.5) / samples) * cell));
          const py = Math.min(height - 1, Math.floor(y0 + (gy + (sy + 0.5) / samples) * cell));
          const i = (py * width + px) * 4;
          r += src[i]; g += src[i + 1]; b += src[i + 2];
        }
      }
      const n = samples * samples;
      const o = (gy * BLUR_GRID + gx) * 3;
      grid[o] = r / n; grid[o + 1] = g / n; grid[o + 2] = b / n;
    }
  }
  return grid;
}

/**
 * Returns a JPEG buffer padded to a square, or the input buffer when no padding is needed
 * or the image can't be decoded.
 */
function padToSquare(buffer) {
  let image;
  try {
    image = jpeg.decode(buffer, { useTArray: true, formatAsRGBA: true, maxMemoryUsageInMB: 64 });
  } catch (error) {
    return buffer;
  }
  const { width, height, data: src } = image;
  if (!width || !height || isNearlySquare(width, height)) return buffer;

  const size = Math.max(width, height);
  const out = Buffer.alloc(size * size * 4);
  const grid = blurGrid(src, width, height);

  // Background: bilinear scale of the grid, darkened.
  const scale = BLUR_GRID / size;
  for (let y = 0; y < size; y++) {
    const fy = Math.max(0, Math.min(BLUR_GRID - 1, (y + 0.5) * scale - 0.5));
    const y1 = Math.floor(fy); const y2 = Math.min(BLUR_GRID - 1, y1 + 1); const ty = fy - y1;
    for (let x = 0; x < size; x++) {
      const fx = Math.max(0, Math.min(BLUR_GRID - 1, (x + 0.5) * scale - 0.5));
      const x1 = Math.floor(fx); const x2 = Math.min(BLUR_GRID - 1, x1 + 1); const tx = fx - x1;
      const o = (y * size + x) * 4;
      for (let c = 0; c < 3; c++) {
        const a = grid[(y1 * BLUR_GRID + x1) * 3 + c] * (1 - tx) + grid[(y1 * BLUR_GRID + x2) * 3 + c] * tx;
        const b = grid[(y2 * BLUR_GRID + x1) * 3 + c] * (1 - tx) + grid[(y2 * BLUR_GRID + x2) * 3 + c] * tx;
        out[o + c] = Math.round((a * (1 - ty) + b * ty) * DARKEN);
      }
      out[o + 3] = 255;
    }
  }

  // Foreground: the full poster, centred, not scaled.
  const offsetX = Math.floor((size - width) / 2);
  const offsetY = Math.floor((size - height) / 2);
  for (let y = 0; y < height; y++) {
    const from = y * width * 4;
    Buffer.from(src.buffer, src.byteOffset + from, width * 4)
      .copy(out, ((y + offsetY) * size + offsetX) * 4);
  }

  return jpeg.encode({ data: out, width: size, height: size }, QUALITY).data;
}

module.exports = { padToSquare, isNearlySquare };
