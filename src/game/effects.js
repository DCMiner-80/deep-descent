// Lightweight particle bursts, shockwaves and projectile visuals.
import * as THREE from 'three';
import { glowTexture, cssColor, makeGlowSprite, createFlareVisual } from './models.js';
import { WEAPONS } from '../shared/config.js';

const TAU = Math.PI * 2;
const _c = new THREE.Color();

export class Effects {
  constructor(scene) {
    this.scene = scene;
    this.capacity = 900;
    this.cursor = 0;
    this.pos = new Float32Array(this.capacity * 3);
    this.col = new Float32Array(this.capacity * 3);
    this.vel = new Float32Array(this.capacity * 3);
    this.life = new Float32Array(this.capacity);
    this.maxLife = new Float32Array(this.capacity);
    this.baseCol = new Float32Array(this.capacity * 3);
    this.drag = new Float32Array(this.capacity);
    for (let i = 0; i < this.capacity; i++) this.pos[i * 3 + 1] = -9999;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('color', new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage));
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(100, 50, 0), 1000);
    const mat = new THREE.PointsMaterial({
      map: glowTexture('#ffffff'), size: 1.5, sizeAttenuation: true, vertexColors: true,
      transparent: true, opacity: 0.95, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
    });
    this.points = new THREE.Points(geo, mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 8;
    scene.add(this.points);
    this.geo = geo;

    this.rings = [];
    this.pendingTimers = new Set();
    this.ringGeo = new THREE.RingGeometry(0.82, 1, 40);
    this.shotRoot = new THREE.Group();
    this.shotRoot.name = 'shots';
    scene.add(this.shotRoot);
    this.flareRoot = new THREE.Group();
    scene.add(this.flareRoot);
    this._shotMats = new Map();
    this.quality = 1;
  }

  setQuality(q) {
    this.quality = Math.max(0.2, Math.min(1, Number(q) || 1));
    if (this.points?.material) this.points.material.size = 1.5 * (0.72 + 0.28 * this.quality);
  }

  spawnBurst(pos, color, count = 16, speed = 18, life = 0.65, spreadBias = 0) {
    count = Math.max(1, Math.round(count * (this.quality ?? 1)));
    _c.set(color);
    for (let n = 0; n < count; n++) {
      const i = this.cursor;
      this.cursor = (this.cursor + 1) % this.capacity;
      const i3 = i * 3;
      this.pos[i3] = pos[0] + (Math.random() - 0.5) * 0.6;
      this.pos[i3 + 1] = pos[1] + (Math.random() - 0.5) * 0.6;
      this.pos[i3 + 2] = pos[2] + (Math.random() - 0.5) * 0.6;
      // random direction on sphere
      const u = Math.random() * 2 - 1, a = Math.random() * TAU;
      const r = Math.sqrt(Math.max(0, 1 - u * u));
      const v = speed * (0.25 + Math.random() * 0.95);
      this.vel[i3] = r * Math.cos(a) * v;
      this.vel[i3 + 1] = u * v + spreadBias;
      this.vel[i3 + 2] = r * Math.sin(a) * v;
      const l = life * (0.45 + Math.random() * 0.8);
      this.life[i] = l; this.maxLife[i] = l;
      const tint = 0.75 + Math.random() * 0.55;
      this.baseCol[i3] = _c.r * tint * 1.25;
      this.baseCol[i3 + 1] = _c.g * tint * 1.25;
      this.baseCol[i3 + 2] = _c.b * tint * 1.25;
      this.col[i3] = this.baseCol[i3]; this.col[i3 + 1] = this.baseCol[i3 + 1]; this.col[i3 + 2] = this.baseCol[i3 + 2];
      this.drag[i] = 0.9 + Math.random() * 1.4;
    }
  }

  spawnShockwave(pos, color, maxScale = 9, life = 0.45) {
    if (this.rings.length > 10) {
      const old = this.rings.shift();
      this.scene.remove(old.mesh);
      old.mesh.material.dispose();
    }
    const mat = new THREE.MeshBasicMaterial({
      color, transparent: true, opacity: 0.85, side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
    });
    const mesh = new THREE.Mesh(this.ringGeo, mat);
    mesh.position.set(pos[0], pos[1], pos[2]);
    mesh.renderOrder = 7;
    this.scene.add(mesh);
    this.rings.push({ mesh, life, maxLife: life, maxScale });
  }

  // Kick off a standard explosion at a world position.
  explosion(pos, size = 1, color = 0xffb14a, camera = null) {
    const p = pos.isVector3 ? [pos.x, pos.y, pos.z] : pos;
    this.spawnBurst(p, 0xfff1c9, Math.round(5 + size * 4), 16 + size * 7, 0.28 + size * 0.06, 1.5);
    this.spawnBurst(p, color, Math.round(12 + size * 12), 14 + size * 13, 0.45 + size * 0.18, 0);
    this.spawnBurst(p, 0xff5a2e, Math.round(6 + size * 6), 7 + size * 7, 0.7 + size * 0.25, 2.5);
    this.spawnShockwave(p, color, 5 + size * 7, 0.32 + size * 0.1);
    if (size > 1.6) {
      const id = setTimeout(() => {
        this.pendingTimers.delete(id);
        this.spawnBurst([p[0] + (Math.random() - 0.5) * 3, p[1] + (Math.random() - 0.5) * 3, p[2] + (Math.random() - 0.5) * 3], color, 18, 10 + Math.random() * 12, 0.75, 1.5);
        this.spawnShockwave(p, 0xffc857, 9 + size * 4, 0.55);
      }, 180);
      this.pendingTimers.add(id);
    }
  }

  clearDynamic() {
    // Reset transient shots/flares when a match is rebuilt.
    for (const id of this.pendingTimers) clearTimeout(id);
    this.pendingTimers.clear();
    while (this.shotRoot.children.length) this.shotRoot.remove(this.shotRoot.children[0]);
    while (this.flareRoot.children.length) this.flareRoot.remove(this.flareRoot.children[0]);
    for (const r of this.rings) { this.scene.remove(r.mesh); r.mesh.material.dispose(); }
    this.rings = [];
    for (let i = 0; i < this.capacity; i++) { this.life[i] = 0; this.pos[i * 3 + 1] = -9999; }
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.color.needsUpdate = true;
  }

  update(dt, camera) {
    let any = false;
    for (let i = 0; i < this.capacity; i++) {
      if (this.life[i] <= 0) continue;
      any = true;
      this.life[i] -= dt;
      const i3 = i * 3;
      if (this.life[i] <= 0) {
        this.pos[i3 + 1] = -9999;
        this.col[i3] = this.col[i3 + 1] = this.col[i3 + 2] = 0;
        continue;
      }
      const k = Math.exp(-this.drag[i] * dt);
      this.vel[i3] *= k; this.vel[i3 + 1] *= k; this.vel[i3 + 2] *= k;
      this.pos[i3] += this.vel[i3] * dt;
      this.pos[i3 + 1] += this.vel[i3 + 1] * dt;
      this.pos[i3 + 2] += this.vel[i3 + 2] * dt;
      const f = this.life[i] / this.maxLife[i];
      const fade = f * f * (3 - 2 * f);
      this.col[i3] = this.baseCol[i3] * fade;
      this.col[i3 + 1] = this.baseCol[i3 + 1] * fade;
      this.col[i3 + 2] = this.baseCol[i3 + 2] * fade;
    }
    if (any || this._wasAny) {
      this.geo.attributes.position.needsUpdate = true;
      this.geo.attributes.color.needsUpdate = true;
    }
    this._wasAny = any;

    for (let i = this.rings.length - 1; i >= 0; i--) {
      const r = this.rings[i];
      r.life -= dt;
      if (r.life <= 0) {
        this.scene.remove(r.mesh); r.mesh.material.dispose(); this.rings.splice(i, 1);
        continue;
      }
      const f = 1 - r.life / r.maxLife;
      const scale = 0.6 + (1 - (1 - f) * (1 - f)) * r.maxScale;
      r.mesh.scale.setScalar(scale);
      r.mesh.material.opacity = 0.85 * (1 - f) * (1 - f);
      if (camera) r.mesh.quaternion.copy(camera.quaternion);
    }
  }

  shotMaterial(w) {
    if (this._shotMats.has(w)) return this._shotMats.get(w);
    const spec = WEAPONS[w] || WEAPONS[0];
    const core = new THREE.MeshBasicMaterial({ color: spec.color, toneMapped: false });
    core.userData.shared = true;
    const mat = { core, spec };
    this._shotMats.set(w, mat);
    return mat;
  }

  createPlayerShotVisual(w) {
    const { core, spec } = this.shotMaterial(w);
    const g = new THREE.Group();
    if (w === 5) {
      // Railgun: long bright cyan slug with a soft halo and hot tips.
      const slug = new THREE.Mesh(this._getRailGeo(1), core);
      slug.rotation.x = Math.PI / 2; g.add(slug);
      const halo = new THREE.Mesh(this._getRailGeo(1.45), this._getRailHaloMat());
      halo.rotation.x = Math.PI / 2; g.add(halo);
      const trail = makeGlowSprite(cssColor(spec.color), 3.6, 0.9); trail.position.z = 0.9; g.add(trail);
      const tip = makeGlowSprite('#e8fcff', 2.2, 0.95); tip.position.z = -1.2; g.add(tip);
      return g;
    }
    if (w === 6) {
      // Proximity mine: orange-red orb with rings and four fins.
      const orb = new THREE.Mesh(this._getSphere(0.7), core);
      g.add(orb);
      const ringA = new THREE.Mesh(this._getMineRingGeo(), core);
      ringA.rotation.x = Math.PI / 2; g.add(ringA);
      const ringB = new THREE.Mesh(this._getMineRingGeo(), core);
      ringB.rotation.y = Math.PI / 2; g.add(ringB);
      for (let i = 0; i < 4; i++) {
        const a = i * Math.PI / 2 + Math.PI / 4;
        const fin = new THREE.Mesh(this._getMineFinGeo(), this._getMissileMat());
        fin.position.set(Math.cos(a) * 0.92, Math.sin(a) * 0.92, 0);
        fin.rotation.z = a; g.add(fin);
      }
      const glow = makeGlowSprite(cssColor(spec.color), 4.6, 0.85);
      g.add(glow);
      return g;
    }
    if (w === 7) {
      // Swarm pod: compact pink homing micro-missile.
      const tip = new THREE.Mesh(this._getSphere(0.2), core);
      tip.position.z = -0.42; g.add(tip);
      const bodyM = new THREE.Mesh(this._getMissileGeo(), this._getMissileMat());
      bodyM.rotation.x = -Math.PI / 2; bodyM.position.z = 0.25; bodyM.scale.set(0.72, 0.72, 0.72); g.add(bodyM);
      const glow = makeGlowSprite(cssColor(spec.color), 2.4, 0.9);
      glow.position.z = 0.25; g.add(glow);
      return g;
    }
    const isMissile = w >= 3;
    const isPlasma = w === 2;
    const rad = isMissile ? 0.3 : isPlasma ? 0.5 : 0.22;
    const sphere = new THREE.Mesh(this._getSphere(rad), core);
    g.add(sphere);
    if (isMissile) {
      const bodyM = new THREE.Mesh(this._getMissileGeo(), this._getMissileMat());
      bodyM.rotation.x = -Math.PI / 2; // align cylinder (Y) to -Z so it points forward
      bodyM.position.z = 0.55;
      g.add(bodyM);
    }
    const glow = makeGlowSprite(cssColor(spec.color), isMissile ? 3.0 : isPlasma ? 5.2 : 2.2, 0.9);
    glow.position.z = 0.2;
    g.add(glow);
    return g;
  }

  _getMineRingGeo() {
    if (!this._mineRingGeo) this._mineRingGeo = new THREE.TorusGeometry(0.95, 0.1, 6, 20);
    return this._mineRingGeo;
  }

  _getMineFinGeo() {
    if (!this._mineFinGeo) this._mineFinGeo = new THREE.BoxGeometry(0.5, 0.12, 0.36);
    return this._mineFinGeo;
  }

  _getRailGeo(scale = 1) {
    if (!this._railGeos) this._railGeos = new Map();
    if (!this._railGeos.has(scale)) this._railGeos.set(scale, new THREE.CylinderGeometry(0.09 * scale, 0.05 * scale, 3.8, 6));
    return this._railGeos.get(scale);
  }

  _getRailHaloMat() {
    if (!this._railHaloMat) {
      this._railHaloMat = new THREE.MeshBasicMaterial({
        color: 0xdff9ff, transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
      });
      this._railHaloMat.userData.shared = true;
    }
    return this._railHaloMat;
  }

  _getSphere(rad) {
    if (!this._spheres) this._spheres = new Map();
    const key = Math.round(rad * 100);
    if (!this._spheres.has(key)) this._spheres.set(key, new THREE.SphereGeometry(rad, 10, 8));
    return this._spheres.get(key);
  }

  _getMissileGeo() {
    if (!this._missileGeo) this._missileGeo = new THREE.CylinderGeometry(0.16, 0.2, 1.1, 7);
    return this._missileGeo;
  }

  _getMissileMat() {
    if (!this._missileMat) {
      this._missileMat = new THREE.MeshStandardMaterial({ color: 0xcbd5df, roughness: 0.35, metalness: 0.75, emissive: 0x332211, emissiveIntensity: 0.4 });
      this._missileMat.userData.shared = true;
    }
    return this._missileMat;
  }

  createEnemyShotVisual(style = 0) {
    const styles = [
      { c: '#ff5a45', size: 1.9, rad: 0.24 },
      { c: '#ffe066', size: 1.5, rad: 0.18 },
      { c: '#b58cff', size: 2.1, rad: 0.26 },
      { c: '#ff9a3d', size: 2.6, rad: 0.34 },
      { c: '#ff5fb2', size: 2.3, rad: 0.28 },
      { c: '#9dff6a', size: 3.1, rad: 0.42 },
    ];
    const s = styles[style] || styles[0];
    const g = new THREE.Group();
    let mat = this._shotMats.get('e' + s.c);
    if (!mat) {
      const m = new THREE.MeshBasicMaterial({ color: new THREE.Color(s.c), toneMapped: false });
      m.userData.shared = true;
      mat = { core: m }; this._shotMats.set('e' + s.c, mat);
    }
    const core = new THREE.Mesh(this._getSphere(s.rad), mat.core);
    g.add(core);
    const glow = makeGlowSprite(s.c, s.size, 0.9);
    g.add(glow);
    return g;
  }

  createFlare() {
    return createFlareVisual();
  }
}
