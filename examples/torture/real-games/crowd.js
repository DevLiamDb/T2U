import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { put, std } from '../kit.js';

const JOINTS = [['hips', 1, 0, 0], ['chest', 1.45, 0, 0], ['head', 1.8, 1, 0], ['armL', 1.6, 1, 0.3], ['armR', 1.6, 1, -0.3], ['legL', 0.95, 0, 0.12], ['legR', 0.95, 0, -0.12]];
const PARTS = [[0.42, 0.35, 0.26, 0, 1.05, 0], [0.5, 0.5, 0.28, 1, 1.45, 0], [0.26, 0.3, 0.26, 2, 1.9, 0], [0.14, 0.7, 0.14, 3, 1.32, 0.36], [0.14, 0.7, 0.14, 4, 1.32, -0.36], [0.18, 0.92, 0.2, 5, 0.46, 0.12], [0.18, 0.92, 0.2, 6, 0.46, -0.12]];

/** A jointed figure `unit` times bigger inside than out, as character files made in centimetres are. */
function figure(name, color, unit = 1) {
  const geometry = mergeGeometries(PARTS.map(([w, h, d, bone, y, x]) => {
    const g = new THREE.BoxGeometry(w, h, d, 2, 6, 2).translate(x, y, 0).scale(unit, unit, unit);
    const count = g.attributes.position.count;
    g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(Array.from({ length: count * 4 }, (_, i) => (i % 4 ? 0 : bone)), 4));
    g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(Array.from({ length: count * 4 }, (_, i) => (i % 4 ? 0 : 1)), 4));
    return g;
  }));
  const bones = JOINTS.map(([joint, y, parent, x]) => {
    const bone = new THREE.Bone();
    bone.name = `${name}_${joint}`;
    bone.userData = { y, x, parent };
    return bone;
  });
  bones.forEach((bone, i) => {
    const { x, y, parent } = bone.userData, up = i ? bones[parent].userData : { x: 0, y: 0 };
    bone.position.set((x - up.x) * unit, (y - up.y) * unit, 0);
    if (i) bones[parent].add(bone);
  });
  const mesh = new THREE.SkinnedMesh(geometry, std(color, 0.7, 0, { name }));
  mesh.name = name;
  mesh.castShadow = mesh.receiveShadow = true;
  const rig = new THREE.Group();
  rig.name = `${name}_Rig`;
  rig.scale.setScalar(1 / unit);
  rig.add(mesh, bones[0]);
  rig.updateMatrixWorld(true);
  mesh.bind(new THREE.Skeleton(bones));
  const [, chest, head, armL, armR, legL, legR] = bones;
  chest.rotation.y = 0.35;
  head.rotation.y = -0.6;
  armL.rotation.z = 1.9;
  armR.rotation.x = -1.1;
  legL.rotation.x = -0.6;
  legR.rotation.x = 0.45;
  return { rig, mesh, bones };
}

export function crowd({ scene }, group) {
  const settle = () => scene.updateMatrixWorld(true);
  let place = -14;
  const stand = (made) => {
    made.rig.position.set(place, 0.35, 6);
    put(group, `${made.mesh.name}_Base`, new THREE.CylinderGeometry(1.1, 1.2, 0.35, 32), std('#75716b', 0.9), place, 0.175, 6);
    place += 4;
    group.add(made.rig);
    settle();
    made.mesh.skeleton.update();
    return made;
  };
  stand(figure('Crowd_Plain', '#c8553d'));
  stand(figure('Crowd_Centimetres', '#e0a030', 100));
  // The page hides the joints, and its figure keeps its pose
  stand(figure('Crowd_BonesHidden', '#3d8f6a')).bones[0].visible = false;
  // The page takes the joints out of the scene once the pose is set
  const taken = stand(figure('Crowd_BonesTakenOut', '#3a6fb0', 100));
  taken.bones[0].removeFromParent();
  // Someone who is not there leaves a shadow: a second mesh on the joints of a figure taken out
  const ghost = stand(figure('Crowd_ShadowOnly', '#8a4fa8'));
  const shade = new THREE.SkinnedMesh(ghost.mesh.geometry, new THREE.MeshBasicMaterial({ name: 'Crowd_ShadowOnly', colorWrite: false, depthWrite: false }));
  shade.name = 'Crowd_ShadowOnly_Caster';
  shade.castShadow = true;
  ghost.rig.add(shade);
  settle();
  shade.bind(ghost.mesh.skeleton, ghost.mesh.bindMatrix);
  ghost.mesh.removeFromParent();
  ghost.bones[0].removeFromParent();
  // Clothes on the same skeleton, and something held
  const dressed = stand(figure('Crowd_Dressed', '#d8b090'));
  const coat = new THREE.SkinnedMesh(dressed.mesh.geometry, std('#2f3d58', 0.95, 0, { name: 'Crowd_Coat', side: THREE.DoubleSide, onBeforeCompile(s) { s.vertexShader = s.vertexShader.replace('#include <begin_vertex>', 'vec3 transformed = position + normal * 0.035 * step(position.y, 1.62);'); } }));
  coat.name = 'Crowd_Coat';
  coat.castShadow = true;
  dressed.rig.add(coat);
  coat.bind(dressed.mesh.skeleton, dressed.mesh.bindMatrix);
  put(dressed.bones[3], 'Crowd_Lamp', new THREE.SphereGeometry(0.16, 20, 14), std('#fff0c0', 0.4, 0, { emissive: '#ffb050', emissiveIntensity: 2 }), 0, -0.7, 0);
  // Pose and face at once
  const { mesh } = stand(figure('Crowd_Morphed', '#b04060'));
  const p = mesh.geometry.attributes.position, swollen = p.clone();
  for (let i = 0; i < p.count; i++) if (p.getY(i) > 1.7) swollen.setXYZ(i, p.getX(i) * 0.9, 0.5, p.getZ(i) * 0.9); else swollen.setXYZ(i, 0, 0, 0);
  mesh.geometry.morphAttributes.position = [swollen];
  mesh.geometry.morphTargetsRelative = true;
  mesh.updateMorphTargets();
  mesh.morphTargetInfluences[0] = 0.8;
}
