/**
 * Preset camera views for the Masbate shipyard.
 *
 * Coordinates are authored in Blender (Z-up, metres) so they match the owner's renders,
 * and converted to the glTF/three.js frame (Y-up) with (x, y, z) -> (x, z, -y).
 * `lens` is a focal length in millimetres on a 36 mm sensor (Blender's default, sensor fit AUTO).
 * Pure data and maths: no three.js import, so the viewport chrome can read the labels.
 */

export const SENSOR_WIDTH_MM = 36;

/** @type {{ id: number, label: string, pos: number[], target: number[], lens: number }[]} */
export const SHIPYARD_VIEWS = [
  { id: 1, label: "전체 조감", pos: [265, -330, 205], target: [5, -5, -5], lens: 32 },
  { id: 2, label: "게이트에서 본 도크", pos: [10, -118.5, 7.5], target: [0, -66, -7.5], lens: 24 },
  { id: 3, label: "선박과 크레인", pos: [48, -78, 24], target: [0, -30, 12], lens: 26 },
  { id: 4, label: "바다 쪽 원경", pos: [330, -760, 190], target: [-10, 20, 25], lens: 40 },
  { id: 5, label: "도크 안 선체 옆", pos: [9, -101, -10.6], target: [0, -80, -5], lens: 18 },
  { id: 6, label: "공장동과 야드", pos: [44, -22, 17], target: [80, 28, 5], lens: 24 },
  { id: 7, label: "육지 쪽 정문", pos: [-95, 205, 14], target: [-80, 120, 2], lens: 24 },
  { id: 8, label: "예인선과 안벽", pos: [92, -152, 8], target: [62, -125, 2.5], lens: 28 },
];

/** Blender Z-up [x, y, z] -> three.js Y-up [x, z, -y]. */
export function blenderToThree([x, y, z]) {
  return [x, z, -y === 0 ? 0 : -y];
}

/**
 * Vertical field of view in degrees for a focal length, fitting the 36 mm sensor to the
 * larger image dimension (Blender's AUTO sensor fit), so portrait phones keep the framing width
 * of the subject instead of zooming out to a fish-eye.
 */
export function verticalFovFromLens(lens, aspect) {
  const half = SENSOR_WIDTH_MM / 2 / lens;
  const halfVertical = aspect >= 1 ? half / aspect : half;
  return (2 * Math.atan(halfVertical) * 180) / Math.PI;
}
