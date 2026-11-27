import { describe, expect, it } from "vitest";
import { SHIPYARD_VIEWS, blenderToThree, verticalFovFromLens } from "./views";

describe("shipyard views", () => {
  it("has eight numbered views", () => {
    expect(SHIPYARD_VIEWS.map((v) => v.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it("converts Blender Z-up to three.js Y-up", () => {
    expect(blenderToThree([265, -330, 205])).toEqual([265, 205, 330]);
    expect(blenderToThree([1, 0, 2])).toEqual([1, 2, 0]);
  });

  it("fits the 36 mm sensor to the wider image side", () => {
    // 16:9 landscape, 36 mm lens: horizontal fov 2*atan(0.5) = 53.13 deg.
    const landscape = verticalFovFromLens(36, 16 / 9);
    expect(landscape).toBeCloseTo((2 * Math.atan(0.5 / (16 / 9)) * 180) / Math.PI, 6);
    // Portrait: the sensor spans the height.
    expect(verticalFovFromLens(36, 0.5)).toBeCloseTo((2 * Math.atan(0.5) * 180) / Math.PI, 6);
  });
});
