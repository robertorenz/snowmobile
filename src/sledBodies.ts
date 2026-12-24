import type { HullKind } from './sleds';
import type { Station } from './kit';

/**
 * The shape of each snowmobile's body.
 *
 * A hull is a list of cross-sections from the nose back to the seat. Each row
 * is [z, yb, xb, xl,yl, xw,yw, xs,ys, xh,yh, xc,yc, yt]: how far forward it
 * is, then the right-hand half of the section from the belly up to the
 * centre of the hood:
 *
 *   xc,yc ── yt (centre of the hood)     panel 6: hood stripe
 *  xh,yh (edge of the hood)              panel 5: hood
 *  xs,ys (shoulder)                      panel 4: shoulder, and the headlamps
 *  xw,yw (widest point)                  panel 3: side panel, with the graphics
 *  xl,yl (lower edge)                    panel 2: lower side
 *   xb,yb ── yb (belly)                  panels 0 and 1: belly pan
 *
 * Sizes are in metres before the model's own length, width and height are applied.
 */
type Row = [number, number, number, number, number, number, number, number, number, number, number, number, number, number];

export interface Body {
  hull: Row[];
  /** Windscreen: height, half-width at the foot, how far it leans back, and how dark the tint is. */
  screen: { h: number; w: number; rake: number; tint: number; opacity: number; z: number };
  /** Extra height of the handlebars, and how far the rider crouches over them, in radians. */
  bars: number;
  crouch: number;
  /** Seat height over the tunnel and whether it has a second place. */
  seat: number;
  twoUp?: boolean;
  /** Fittings. */
  wing?: 'fin' | 'wing';
  rack?: 'box' | 'bumper';
  bullbar?: boolean;
  plate?: boolean;
  splitter?: boolean;
  exhaust?: boolean;
  /** Where along the nose the headlamps are cut in, from the tip back, in metres. */
  lamp: number;
  /** Headlamps as two round lights in a flat face instead of blades. */
  roundLamps?: boolean;
}

export const BODIES: Record<HullKind, Body> = {
  // The all-rounder: a balanced trail sled with a proper touring screen.
  trail: {
    hull: [
      [1.38, 0.5, 0.08, 0.13, 0.53, 0.17, 0.57, 0.15, 0.62, 0.11, 0.65, 0.05, 0.662, 0.667],
      [1.22, 0.36, 0.16, 0.26, 0.42, 0.315, 0.52, 0.28, 0.62, 0.19, 0.7, 0.08, 0.725, 0.735],
      [0.95, 0.29, 0.22, 0.34, 0.36, 0.395, 0.5, 0.355, 0.645, 0.245, 0.765, 0.095, 0.8, 0.812],
      [0.6, 0.26, 0.24, 0.39, 0.34, 0.445, 0.49, 0.4, 0.665, 0.27, 0.83, 0.11, 0.875, 0.888],
      [0.25, 0.25, 0.24, 0.4, 0.35, 0.445, 0.5, 0.385, 0.68, 0.25, 0.88, 0.12, 0.93, 0.94],
      [0, 0.26, 0.22, 0.34, 0.38, 0.365, 0.52, 0.3, 0.7, 0.195, 0.86, 0.11, 0.9, 0.91],
      [-0.2, 0.3, 0.18, 0.22, 0.42, 0.235, 0.54, 0.21, 0.68, 0.16, 0.76, 0.09, 0.78, 0.785],
    ],
    screen: { h: 0.4, w: 0.29, rake: 0.3, tint: 0x9fd4f2, opacity: 0.34, z: 0.3 },
    bars: 0.02,
    crouch: 0,
    seat: 0,
    rack: 'bumper',
    lamp: 0.2,
  },
  // A long needle built for top speed: low screen, tail fin, twin exhausts.
  race: {
    hull: [
      [1.62, 0.4, 0.05, 0.09, 0.42, 0.13, 0.45, 0.11, 0.48, 0.08, 0.5, 0.04, 0.51, 0.514],
      [1.36, 0.31, 0.16, 0.27, 0.35, 0.33, 0.42, 0.28, 0.515, 0.17, 0.58, 0.07, 0.605, 0.612],
      [1.0, 0.27, 0.22, 0.36, 0.32, 0.43, 0.44, 0.37, 0.58, 0.23, 0.69, 0.09, 0.73, 0.74],
      [0.6, 0.255, 0.24, 0.4, 0.33, 0.47, 0.47, 0.4, 0.635, 0.26, 0.79, 0.1, 0.84, 0.85],
      [0.25, 0.25, 0.24, 0.4, 0.35, 0.46, 0.49, 0.385, 0.675, 0.24, 0.855, 0.11, 0.905, 0.915],
      [0, 0.26, 0.22, 0.36, 0.38, 0.39, 0.51, 0.31, 0.695, 0.19, 0.85, 0.1, 0.89, 0.9],
      [-0.25, 0.3, 0.18, 0.24, 0.42, 0.25, 0.54, 0.22, 0.67, 0.16, 0.75, 0.09, 0.775, 0.78],
    ],
    screen: { h: 0.27, w: 0.27, rake: 0.34, tint: 0x1c2a38, opacity: 0.72, z: 0.36 },
    bars: 0,
    crouch: 0.42,
    seat: -0.03,
    wing: 'fin',
    splitter: true,
    exhaust: true,
    lamp: 0.22,
  },
  // Snocross: stubby beak, tall bars, a number plate where the screen would be.
  cross: {
    hull: [
      [1.24, 0.57, 0.06, 0.1, 0.59, 0.14, 0.63, 0.125, 0.68, 0.095, 0.72, 0.05, 0.735, 0.74],
      [1.08, 0.4, 0.15, 0.23, 0.46, 0.3, 0.56, 0.265, 0.67, 0.18, 0.75, 0.08, 0.78, 0.79],
      [0.85, 0.31, 0.2, 0.31, 0.38, 0.38, 0.53, 0.34, 0.685, 0.23, 0.81, 0.09, 0.85, 0.86],
      [0.55, 0.27, 0.22, 0.35, 0.35, 0.42, 0.52, 0.37, 0.705, 0.25, 0.88, 0.1, 0.935, 0.945],
      [0.25, 0.26, 0.22, 0.35, 0.36, 0.39, 0.52, 0.335, 0.715, 0.22, 0.915, 0.11, 0.975, 0.985],
      [0, 0.27, 0.2, 0.27, 0.4, 0.285, 0.54, 0.245, 0.71, 0.17, 0.885, 0.1, 0.925, 0.935],
      [-0.2, 0.3, 0.17, 0.2, 0.43, 0.21, 0.55, 0.19, 0.69, 0.14, 0.785, 0.08, 0.805, 0.81],
    ],
    screen: { h: 0.2, w: 0.2, rake: 0.2, tint: 0x9fd4f2, opacity: 0.3, z: 0.34 },
    bars: 0.1,
    crouch: -0.06,
    seat: 0.05,
    plate: true,
    lamp: 0.18,
  },
  // The hauler: a square-shouldered hood, bull bar, tall screen, two-up seat and a cargo box.
  utility: {
    hull: [
      [1.29, 0.38, 0.25, 0.32, 0.42, 0.35, 0.54, 0.34, 0.67, 0.29, 0.745, 0.12, 0.77, 0.775],
      [1.2, 0.32, 0.26, 0.365, 0.38, 0.4, 0.52, 0.385, 0.69, 0.32, 0.79, 0.13, 0.82, 0.83],
      [0.9, 0.28, 0.27, 0.39, 0.34, 0.43, 0.5, 0.415, 0.71, 0.34, 0.845, 0.13, 0.88, 0.89],
      [0.55, 0.26, 0.27, 0.41, 0.33, 0.45, 0.5, 0.425, 0.72, 0.34, 0.89, 0.13, 0.93, 0.94],
      [0.2, 0.25, 0.26, 0.41, 0.34, 0.44, 0.5, 0.41, 0.72, 0.3, 0.905, 0.13, 0.95, 0.96],
      [0, 0.26, 0.24, 0.37, 0.37, 0.39, 0.52, 0.35, 0.71, 0.24, 0.875, 0.12, 0.915, 0.925],
      [-0.2, 0.3, 0.19, 0.24, 0.42, 0.25, 0.54, 0.23, 0.69, 0.18, 0.775, 0.1, 0.795, 0.8],
    ],
    screen: { h: 0.46, w: 0.33, rake: 0.2, tint: 0xa8d6ee, opacity: 0.3, z: 0.28 },
    bars: 0.02,
    crouch: -0.12,
    seat: 0.02,
    twoUp: true,
    rack: 'box',
    bullbar: true,
    lamp: 0.12,
    roundLamps: true,
  },
  // The show-off: flared hips, a front splitter, a rear wing and a side exhaust.
  street: {
    hull: [
      [1.44, 0.42, 0.15, 0.21, 0.44, 0.25, 0.475, 0.22, 0.525, 0.15, 0.565, 0.06, 0.585, 0.59],
      [1.26, 0.32, 0.24, 0.35, 0.36, 0.4, 0.44, 0.35, 0.55, 0.22, 0.64, 0.08, 0.67, 0.68],
      [0.95, 0.27, 0.26, 0.42, 0.32, 0.485, 0.45, 0.42, 0.615, 0.26, 0.74, 0.09, 0.78, 0.79],
      [0.6, 0.25, 0.26, 0.44, 0.32, 0.51, 0.47, 0.43, 0.655, 0.27, 0.82, 0.1, 0.865, 0.875],
      [0.25, 0.25, 0.25, 0.41, 0.34, 0.455, 0.49, 0.385, 0.675, 0.24, 0.865, 0.11, 0.915, 0.925],
      [0, 0.26, 0.22, 0.34, 0.38, 0.365, 0.52, 0.3, 0.7, 0.19, 0.855, 0.1, 0.89, 0.9],
      [-0.2, 0.3, 0.18, 0.22, 0.42, 0.235, 0.54, 0.21, 0.68, 0.16, 0.76, 0.09, 0.78, 0.785],
    ],
    screen: { h: 0.3, w: 0.28, rake: 0.32, tint: 0x27333f, opacity: 0.62, z: 0.32 },
    bars: 0.02,
    crouch: 0.2,
    seat: -0.02,
    wing: 'wing',
    splitter: true,
    exhaust: true,
    lamp: 0.22,
  },
};

export function hullStations(b: Body): Station[] {
  return b.hull.map(([z, yb, xb, xl, yl, xw, yw, xs, ys, xh, yh, xc, yc, yt]) => ({
    z,
    pts: [[0, yb], [xb, yb], [xl, yl], [xw, yw], [xs, ys], [xh, yh], [xc, yc], [0, yt]],
  }));
}
