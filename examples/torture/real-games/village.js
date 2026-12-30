import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { paint, put, seeded, std } from '../kit.js';

/** Many small things drawn the ways games draw them to save time. */
export function village(world, group) {
  const random = seeded(404), X = 25, Z = 26;
  const plain = (g) => { const t = g.index ? g.toNonIndexed() : g; t.clearGroups(); return t; };

  // One mesh, several materials, groups out of order
  const house = mergeGeometries([plain(new THREE.BoxGeometry(6, 4, 5).translate(0, 2, 0)), plain(new THREE.CylinderGeometry(0, 4.8, 2.6, 4).rotateY(Math.PI / 4).translate(0, 5.3, 0)), plain(new THREE.BoxGeometry(1.2, 2.2, 0.2).translate(0, 1.1, 2.55))], true);
  const coats = [std('#d9cbb2', 0.9, 0, { name: 'Village_Plaster' }), std('#8c4a35', 0.85, 0, { name: 'Village_Tiles', flatShading: true }), std('#3f5a48', 0.6, 0, { name: 'Village_Door' })];
  for (const [i, sx] of [[0, 1], [1, -1], [2, 1]]) {
    const mesh = put(group, `Village_House_${i}`, house, coats, X + i * 9, 0, Z - 6);
    mesh.scale.set(sx, 1 + i * 0.12, 1);
    mesh.rotation.y = -0.3;
  }

  // One draw call for unlike shapes, some of them switched off
  const shapes = [new THREE.BoxGeometry(0.9, 0.9, 0.9), new THREE.CylinderGeometry(0.4, 0.4, 1, 18), new THREE.ConeGeometry(0.5, 1.1, 14)];
  const goods = new THREE.BatchedMesh(60, 900, 3000, std('#ffffff', 0.8, 0, { name: 'Village_Goods' }));
  const ids = shapes.map((g) => goods.addGeometry(g));
  const o = new THREE.Object3D(), tint = new THREE.Color();
  for (let i = 0; i < 48; i++) {
    const id = goods.addInstance(ids[i % 3]);
    o.position.set(X - 3 + (i % 12) * 1.5, 0.5 + (i % 5 === 0 ? 0.95 : 0), Z + 3 + Math.floor(i / 12) * 1.6);
    o.rotation.y = random() * 3;
    o.updateMatrix();
    goods.setMatrixAt(id, o.matrix);
    goods.setColorAt(id, tint.setHSL(random(), 0.45, 0.5));
    if (i % 11 === 10) goods.setVisibleAt(id, false);
  }
  goods.name = 'Village_Goods';
  goods.castShadow = goods.receiveShadow = true;
  group.add(goods);

  // Room for 400 posts, 90 used
  const posts = new THREE.InstancedMesh(new THREE.BoxGeometry(0.12, 1.1, 0.12).translate(0, 0.55, 0), std('#efe9dc', 0.8, 0, { name: 'Village_Fence' }), 400);
  posts.count = 90;
  for (let i = 0; i < 90; i++) {
    o.position.set(X - 6 + i * 0.36, 0, Z + 11 + Math.sin(i * 0.12));
    o.rotation.set(0, 0, 0);
    o.updateMatrix();
    posts.setMatrixAt(i, o.matrix);
  }
  posts.name = 'Village_Fence';
  posts.castShadow = posts.receiveShadow = true;
  group.add(posts);

  // Three levels of detail each
  for (let i = 0; i < 6; i++) {
    const lod = new THREE.LOD();
    lod.name = `Village_Tree_${i}`;
    const bark = std('#6b4c36', 0.95), leaf = std('#4c7a3a', 0.9, 0, { flatShading: true });
    [[4, 0], [2, 40], [0, 90]].forEach(([detail, distance], level) => {
      const tree = new THREE.Group();
      put(tree, `Village_TreeTrunk_L${level}`, new THREE.CylinderGeometry(0.15, 0.25, 2, 4 + detail * 2).translate(0, 1, 0), bark);
      put(tree, `Village_TreeCrown_L${level}`, new THREE.IcosahedronGeometry(1.5, detail).translate(0, 3.1, 0), leaf);
      lod.addLevel(tree, distance);
    });
    lod.position.set(X - 7 + i * 6.5, 0, Z - 13);
    group.add(lod);
  }

  // Wires, a banner cut out by its picture, and flowers that share one buffer of position, normal and uv
  const wire = new THREE.BufferGeometry().setFromPoints(Array.from({ length: 41 }, (_, i) => new THREE.Vector3(X - 6 + i * 0.75, 6 - Math.sin((i / 40) * Math.PI) * 1.4, Z + 8)));
  const line = new THREE.Line(wire, new THREE.LineBasicMaterial({ name: 'Village_Wire', color: '#241c18' }));
  line.name = 'Village_Wire';
  group.add(line);
  put(group, 'Village_Banner', new THREE.PlaneGeometry(5, 1.6), std('#ffffff', 0.9, 0, { name: 'Village_Banner', side: THREE.DoubleSide, alphaTest: 0.5, map: paint(320, 104, (c) => { c.fillStyle = '#b5372e'; c.beginPath(); c.moveTo(0, 0); c.lineTo(320, 0); c.lineTo(280, 52); c.lineTo(320, 104); c.lineTo(0, 104); c.fill(); c.fillStyle = '#fff'; c.font = 'bold 58px sans-serif'; c.fillText('MARKET', 24, 74); }) }), X + 9, 4.3, Z + 8);
  const petals = new THREE.CircleGeometry(0.22, 6), pos = petals.attributes.position, packed = new Float32Array(pos.count * 8);
  for (let i = 0; i < pos.count; i++) packed.set([pos.getX(i), pos.getY(i), pos.getZ(i), 0, 0, 1, petals.attributes.uv.getX(i), petals.attributes.uv.getY(i)], i * 8);
  const buffer = new THREE.InterleavedBuffer(packed, 8), flower = new THREE.BufferGeometry().setIndex(petals.index);
  [['position', 3, 0], ['normal', 3, 3], ['uv', 2, 6]].forEach(([name, size, from]) => flower.setAttribute(name, new THREE.InterleavedBufferAttribute(buffer, size, from)));
  const field = new THREE.InstancedMesh(flower, std('#ffffff', 0.8, 0, { side: THREE.DoubleSide, name: 'Village_Flowers' }), 260);
  for (let i = 0; i < 260; i++) {
    o.position.set(X - 6 + random() * 30, 0.2 + random() * 0.25, Z + 13 + random() * 7);
    o.rotation.set(-1 + random() * 0.6, random() * 6, 0);
    o.updateMatrix();
    field.setMatrixAt(i, o.matrix);
    field.setColorAt(i, tint.setHSL(0.9 + random() * 0.25, 0.7, 0.6));
  }
  field.name = 'Village_Flowers';
  field.receiveShadow = true;
  group.add(field);
}
