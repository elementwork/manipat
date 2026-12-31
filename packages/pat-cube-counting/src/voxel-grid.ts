import type { Vec3 } from "@manipat/core";

export type CubeKey = `${number},${number},${number}`;

export interface CubeCoordinate {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

const DIRECTIONS = [
  [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1],
] as const;

export const cubeKey = (x: number, y: number, z: number): CubeKey => `${x},${y},${z}`;

export class VoxelStructure {
  readonly #cubes = new Set<CubeKey>();
  #cachedCoordinates: readonly CubeCoordinate[] | undefined;

  public constructor(cubes: readonly CubeCoordinate[] = []) {
    cubes.forEach(({ x, y, z }) => this.add(x, y, z));
  }

  public get size(): number {
    return this.#cubes.size;
  }

  public has(x: number, y: number, z: number): boolean {
    return this.#cubes.has(cubeKey(x, y, z));
  }

  public add(x: number, y: number, z: number): void {
    if (![x, y, z].every(Number.isInteger) || z < 0) {
      throw new RangeError("Voxel coordinates must be integers with z >= 0");
    }
    this.#cubes.add(cubeKey(x, y, z));
    this.#cachedCoordinates = undefined;
  }

  public remove(x: number, y: number, z: number): void {
    this.#cubes.delete(cubeKey(x, y, z));
    this.#cachedCoordinates = undefined;
  }

  public clone(): VoxelStructure {
    const copy = new VoxelStructure();
    for (const key of this.#cubes) copy.#cubes.add(key);
    return copy;
  }

  public coordinates(): readonly CubeCoordinate[] {
    this.#cachedCoordinates ??= [...this.#cubes]
      .map((key) => {
        const [x = 0, y = 0, z = 0] = key.split(",").map(Number);
        return { x, y, z };
      })
      .sort((a, b) => a.z - b.z || a.y - b.y || a.x - b.x);
    return this.#cachedCoordinates;
  }

  public neighbors(x: number, y: number, z: number): readonly CubeCoordinate[] {
    return DIRECTIONS.flatMap(([dx, dy, dz]) => this.has(x + dx, y + dy, z + dz)
      ? [{ x: x + dx, y: y + dy, z: z + dz }]
      : []);
  }

  /**
   * Counts painted faces under the DAT convention (Research Reference
   * §3.5 and §9.3/§9.4):
   *
   * - Only the ground-resting bottom is unpainted: ADA's instructions
   *   paint the cemented figure on all sides "EXCEPT for the bottom on
   *   which it is resting". A floating cube's exposed underside is an
   *   exposed side and IS painted (DAT Bootcamp: "count the underside
   *   of the unsupported cube"; eruditionprep: "all exposed sides are
   *   painted", only the bottom of the structure is not). Owner
   *   decision 2026-12-30, superseding the earlier blanket
   *   never-paint-any-bottom reading.
   * - Every other face is painted unless a face-adjacent cube touches
   *   it. A valid cube always touches the ground or at least one
   *   neighbour face, so the maximum painted-face count stays 5.
   * - Edge-only or corner-only contact with a diagonal neighbour hides
   *   no face and does not reduce the count: only a shared full face
   *   makes a face unexposed. (A cube connected to the rest of the
   *   structure *only* by an edge or a corner is not a valid cemented
   *   structure at all — see isConnected/isSupported and Research §9.3,
   *   where a hidden support cube is licensed precisely so that no
   *   visible cube hangs on the structure by only an edge or a corner.)
   */
  public exposedFaceCount(x: number, y: number, z: number): number {
    if (!this.has(x, y, z)) throw new RangeError("Cannot inspect a missing cube");
    let exposed = 0;
    for (const [dx, dy, dz] of DIRECTIONS) {
      if (dz === -1 && z === 0) continue;
      if (!this.has(x + dx, y + dy, z + dz)) exposed += 1;
    }
    return exposed;
  }

  /** Side (horizontal) face neighbours of a cell, occupied or not. */
  public sideNeighbors(x: number, y: number, z: number): readonly CubeCoordinate[] {
    return DIRECTIONS
      .filter(([, , dz]) => dz === 0)
      .flatMap(([dx, dy]) => this.has(x + dx, y + dy, z)
        ? [{ x: x + dx, y: y + dy, z }]
        : []);
  }

  /**
   * A floating cube (Research §9.2, standard since 2020): nothing
   * directly beneath it, held by a side face. A cube with empty space
   * below but no side-face neighbour is not floating, it is detached
   * (or hanging from above) and invalid; see unsupportedCubes.
   */
  public isFloating(x: number, y: number, z: number): boolean {
    return this.has(x, y, z)
      && z > 0
      && !this.has(x, y, z - 1)
      && this.sideNeighbors(x, y, z).length > 0;
  }

  public floatingCubes(): readonly CubeCoordinate[] {
    return this.coordinates().filter(({ x, y, z }) => this.isFloating(x, y, z));
  }

  public get floatingCount(): number {
    return this.floatingCubes().length;
  }

  /**
   * Diagonal (edge- or corner-only) contacts of a cube: occupied cells
   * offset by two non-zero components share an edge, three share a
   * corner. These contacts hide no painted face and provide neither
   * support nor structural connection; they are reported only so the
   * generator/tests can measure how often a (face-attached) floating
   * cube additionally touches the structure along an edge or corner.
   */
  public diagonalContacts(x: number, y: number, z: number): {
    readonly edge: number;
    readonly corner: number;
  } {
    let edge = 0;
    let corner = 0;
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dz = -1; dz <= 1; dz += 1) {
          const components = Math.abs(dx) + Math.abs(dy) + Math.abs(dz);
          if (components < 2 || !this.has(x + dx, y + dy, z + dz)) continue;
          if (components === 2) edge += 1;
          else corner += 1;
        }
      }
    }
    return { edge, corner };
  }

  /**
   * Face-adjacency connectivity only: edge/corner contact does not
   * connect a cube to the cemented structure (Research §9.3/§9.4).
   */
  public isConnected(): boolean {
    const first = this.coordinates()[0];
    if (first === undefined) return false;
    const visited = new Set<CubeKey>([cubeKey(first.x, first.y, first.z)]);
    const queue = [first];
    while (queue.length > 0) {
      const current = queue.shift();
      if (current === undefined) continue;
      for (const neighbor of this.neighbors(current.x, current.y, current.z)) {
        const key = cubeKey(neighbor.x, neighbor.y, neighbor.z);
        if (!visited.has(key)) {
          visited.add(key);
          queue.push(neighbor);
        }
      }
    }
    return visited.size === this.size;
  }

  /**
   * Cubes that are neither grounded, supported from below, nor floating
   * in the Research §9.2 sense (side-face attached with nothing beneath).
   * This rejects detached cubes, cubes hanging only from a cube above,
   * and cubes touching the structure only along an edge or a corner.
   * A cube resting on a floating cube is supported from below and is
   * not listed; a chain of side-attached floating cubes is likewise
   * valid as long as the whole structure is face-connected to the
   * ground (checked separately via isConnected plus a z = 0 cube).
   */
  public unsupportedCubes(): readonly CubeCoordinate[] {
    return this.coordinates().filter(({ x, y, z }) =>
      z > 0 && !this.has(x, y, z - 1) && this.sideNeighbors(x, y, z).length === 0);
  }

  /**
   * Every cube is grounded, rests on the cube below, or floats attached
   * by a side face (Research §9.2). This no longer means "no floating
   * cubes": floating cubes are a standard part of the item type.
   */
  public isSupported(): boolean {
    return this.unsupportedCubes().length === 0;
  }

  public hasGroundCube(): boolean {
    return this.coordinates().some(({ z }) => z === 0);
  }

  public centers(): readonly Vec3[] {
    return this.coordinates().map(({ x, y, z }): Vec3 => [x + 0.5, y + 0.5, z + 0.5]);
  }
}
