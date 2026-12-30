import * as THREE from 'three';

const quadVertex = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';

/** The page's own screen work, in no library: haze from depth, glow, then colours, and quality that lowers itself. */
export function screen({ renderer, scene, camera, sun }) {
  renderer.toneMapping = THREE.NoToneMapping;
  const half = { type: THREE.HalfFloatType };
  const raw = new THREE.WebGLRenderTarget(innerWidth, innerHeight, { ...half, samples: 4 });
  raw.depthTexture = new THREE.DepthTexture(innerWidth, innerHeight, THREE.UnsignedIntType);
  const hazy = new THREE.WebGLRenderTarget(innerWidth, innerHeight, half);
  const glow = new THREE.WebGLRenderTarget(innerWidth >> 2, innerHeight >> 2, half);
  const stage = new THREE.Scene(), eye = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  quad.frustumCulled = false;
  stage.add(quad);
  const pass = (name, uniforms, fragmentShader) => new THREE.ShaderMaterial({ name, uniforms, vertexShader: quadVertex, fragmentShader: `varying vec2 vUv;\n${fragmentShader}`, depthTest: false, depthWrite: false });
  const haze = pass('Screen_Haze', { tScene: { value: raw.texture }, tDepth: { value: raw.depthTexture }, uBack: { value: camera.projectionMatrixInverse } }, `
    uniform sampler2D tScene, tDepth; uniform mat4 uBack;
    void main() {
      vec4 p = uBack * vec4(vec3(vUv, texture2D(tDepth, vUv).r) * 2.0 - 1.0, 1.0);
      float far = 1.0 - exp(-max(-p.z / p.w - 60.0, 0.0) * 0.0012);
      gl_FragColor = vec4(mix(texture2D(tScene, vUv).rgb, vec3(0.62, 0.5, 0.42), min(far, 0.6)), 1.0);
    }`);
  const bright = pass('Screen_Glow', { tScene: { value: hazy.texture }, uStep: { value: new THREE.Vector2(6 / innerWidth, 6 / innerHeight) } }, `
    uniform sampler2D tScene; uniform vec2 uStep;
    void main() {
      vec3 sum = vec3(0.0);
      for (int i = -3; i <= 3; i++) for (int j = -3; j <= 3; j++) sum += max(texture2D(tScene, vUv + vec2(i, j) * uStep).rgb - 1.0, 0.0);
      gl_FragColor = vec4(sum / 49.0, 1.0);
    }`);
  const film = pass('Screen_Film', { tGlow: { value: glow.texture }, tScene: { value: hazy.texture }, uGlow: { value: 0.5 }, uExposure: { value: 1.15 } }, `
    uniform sampler2D tGlow, tScene; uniform float uGlow, uExposure;
    void main() {
      vec3 c = (texture2D(tScene, vUv).rgb + texture2D(tGlow, vUv).rgb * uGlow) * uExposure;
      c = clamp(c * (2.51 * c + 0.03) / (c * (2.43 * c + 0.59) + 0.14), 0.0, 1.0);
      float grey = dot(c, vec3(0.2126, 0.7152, 0.0722));
      c = mix(vec3(grey), c, 1.18);
      c = mix(c * vec3(0.94, 0.99, 1.08), c * vec3(1.06, 1.0, 0.92), smoothstep(0.1, 0.7, grey));
      c = pow(max(c, 0.0), vec3(1.0 / 2.2));
      vec2 d = vUv - 0.5;
      gl_FragColor = vec4(c * (1.0 - 0.5 * smoothstep(0.18, 0.55, dot(d, d))), 1.0);
    }`);

  const show = (material, target) => { quad.material = material; renderer.setRenderTarget(target); renderer.render(stage, eye); };
  let frames = 0;
  return () => {
    // A real page counts its frames per second; this one counts frames, to do the same on every computer
    if (++frames === 150) {
      const w = Math.round(innerWidth * 0.75), h = Math.round(innerHeight * 0.75);
      raw.setSize(w, h);
      hazy.setSize(w, h);
      sun.shadow.mapSize.set(2048, 2048);
      sun.shadow.map?.dispose();
      sun.shadow.map = null;
    }
    renderer.setRenderTarget(raw);
    renderer.render(scene, camera);
    show(haze, hazy);
    show(bright, glow);
    show(film, null);
  };
}
