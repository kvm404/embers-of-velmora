import * as THREE from 'three';

/**
 * Accumulates vertices for procedural plant/prop meshes (init-time only).
 *
 * Extra attributes understood by PlantMaterials:
 *  - aFlex (vec2): x = bend weight (0 rooted → 1 crown), y = leaf flutter weight
 *  - aBark (float): bark pattern id (0 plain, 1 palm rings, 2 fissured bark, 3 end grain, 4 driftwood)
 *  - aTint (float): how much the per-instance colour applies (0..1)
 */
export class GeoBuilder {
  readonly pos: number[] = [];
  readonly nrm: number[] = [];
  readonly uv: number[] = [];
  readonly col: number[] = [];
  readonly flex: number[] = [];
  readonly bark: number[] = [];
  readonly tint: number[] = [];
  readonly idx: number[] = [];

  get vertexCount(): number {
    return this.pos.length / 3;
  }

  vertex(
    p: THREE.Vector3, n: THREE.Vector3, u: number, v: number,
    c: THREE.Color | [number, number, number], flexA: number, flexB: number, bark = 0, tint = 1,
  ): number {
    this.pos.push(p.x, p.y, p.z);
    this.nrm.push(n.x, n.y, n.z);
    this.uv.push(u, v);
    if (Array.isArray(c)) this.col.push(c[0], c[1], c[2]);
    else this.col.push(c.r, c.g, c.b);
    this.flex.push(flexA, flexB);
    this.bark.push(bark);
    this.tint.push(tint);
    return this.vertexCount - 1;
  }

  tri(a: number, b: number, c: number): void {
    this.idx.push(a, b, c);
  }

  quad(a: number, b: number, c: number, d: number): void {
    this.idx.push(a, b, c, a, c, d);
  }

  /**
   * Tube along a polyline with per-ring radius. `ring(i)` gives colour and flex for ring i.
   * UVs: u = distance around (m), v = distance along (m) — bark shaders tile in metres.
   */
  tube(
    path: THREE.Vector3[], radius: (i: number, angle: number) => number, radial: number,
    ring: (i: number) => { color: THREE.Color; flex: number; flutter?: number }, bark: number, capEnd = false,
  ): void {
    const n = path.length;
    const tangent = new THREE.Vector3();
    const normal = new THREE.Vector3(1, 0, 0);
    const binormal = new THREE.Vector3();
    const prevT = new THREE.Vector3(0, 1, 0);
    const p = new THREE.Vector3();
    const nv = new THREE.Vector3();
    let along = 0;
    const start = this.vertexCount;
    for (let i = 0; i < n; i++) {
      if (i > 0) along += path[i].distanceTo(path[i - 1]);
      const a = path[Math.max(0, i - 1)], b = path[Math.min(n - 1, i + 1)];
      tangent.subVectors(b, a).normalize();
      if (i === 0) {
        // Initial frame: any vector not parallel to the tangent.
        normal.set(1, 0, 0);
        if (Math.abs(tangent.x) > 0.9) normal.set(0, 0, 1);
        normal.sub(binormal.copy(tangent).multiplyScalar(normal.dot(tangent))).normalize();
      } else {
        // Parallel transport.
        const axis = binormal.crossVectors(prevT, tangent);
        const s = axis.length();
        if (s > 1e-6) {
          const ang = Math.asin(Math.min(1, s));
          normal.applyAxisAngle(axis.normalize(), ang);
        }
      }
      prevT.copy(tangent);
      binormal.crossVectors(tangent, normal).normalize();
      const r = ring(i);
      const r0 = radius(i, 0);
      for (let k = 0; k <= radial; k++) {
        const ang = (k / radial) * Math.PI * 2;
        const rr = radius(i, ang);
        nv.copy(normal).multiplyScalar(Math.cos(ang)).addScaledVector(binormal, Math.sin(ang)).normalize();
        p.copy(path[i]).addScaledVector(nv, rr);
        this.vertex(p, nv, (k / radial) * Math.PI * 2 * r0, along, r.color, r.flex, r.flutter ?? 0, bark);
      }
    }
    for (let i = 0; i < n - 1; i++) {
      for (let k = 0; k < radial; k++) {
        const a = start + i * (radial + 1) + k;
        const b = a + radial + 1;
        this.quad(a, a + 1, b + 1, b);
      }
    }
    if (capEnd) {
      const last = path[n - 1];
      const r = ring(n - 1);
      const c = this.vertex(last, tangent, 0.5, 0.5, r.color, r.flex, 0, 3);
      const base = start + (n - 1) * (radial + 1);
      const rr = radius(n - 1, 0);
      for (let k = 0; k < radial; k++) {
        // Re-emit rim vertices with the cap's normal and end-grain UVs.
        const ang0 = (k / radial) * Math.PI * 2, ang1 = ((k + 1) / radial) * Math.PI * 2;
        const v0 = this.vertex(new THREE.Vector3(this.pos[(base + k) * 3], this.pos[(base + k) * 3 + 1], this.pos[(base + k) * 3 + 2]),
          tangent, 0.5 + Math.cos(ang0) * 0.5, 0.5 + Math.sin(ang0) * 0.5, r.color, r.flex, 0, 3);
        const v1 = this.vertex(new THREE.Vector3(this.pos[(base + k + 1) * 3], this.pos[(base + k + 1) * 3 + 1], this.pos[(base + k + 1) * 3 + 2]),
          tangent, 0.5 + Math.cos(ang1) * 0.5, 0.5 + Math.sin(ang1) * 0.5, r.color, r.flex, 0, 3);
        this.tri(c, v0, v1);
        void rr;
      }
    }
  }

  /** Low-poly sphere (lat/long) — coconuts, berries, pebbles. */
  sphere(center: THREE.Vector3, r: number, seg: number, rings: number, color: THREE.Color, flex: number, bark = 0, squash = 1): void {
    const start = this.vertexCount;
    const p = new THREE.Vector3();
    const n = new THREE.Vector3();
    for (let j = 0; j <= rings; j++) {
      const v = j / rings;
      const phi = v * Math.PI;
      for (let i = 0; i <= seg; i++) {
        const u = i / seg;
        const th = u * Math.PI * 2;
        n.set(Math.sin(phi) * Math.cos(th), Math.cos(phi), Math.sin(phi) * Math.sin(th));
        p.set(center.x + n.x * r, center.y + n.y * r * squash, center.z + n.z * r);
        this.vertex(p, n, u, v, color, flex, 0, bark);
      }
    }
    for (let j = 0; j < rings; j++) {
      for (let i = 0; i < seg; i++) {
        const a = start + j * (seg + 1) + i;
        const b = a + seg + 1;
        this.quad(a, b, b + 1, a + 1);
      }
    }
  }

  /** Append another builder's geometry. */
  merge(o: GeoBuilder): void {
    const off = this.vertexCount;
    this.pos.push(...o.pos); this.nrm.push(...o.nrm); this.uv.push(...o.uv); this.col.push(...o.col);
    this.flex.push(...o.flex); this.bark.push(...o.bark); this.tint.push(...o.tint);
    for (const i of o.idx) this.idx.push(i + off);
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nrm, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('aFlex', new THREE.Float32BufferAttribute(this.flex, 2));
    g.setAttribute('aBark', new THREE.Float32BufferAttribute(this.bark, 1));
    g.setAttribute('aTint', new THREE.Float32BufferAttribute(this.tint, 1));
    const count = this.vertexCount;
    g.setIndex(count > 65535 ? new THREE.Uint32BufferAttribute(this.idx, 1) : new THREE.Uint16BufferAttribute(this.idx, 1));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }
}
