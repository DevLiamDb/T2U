/*
 * T2U (Three.js to Unity 6 URP) — Copyright (c) 2026 Liam DB (DevLiamDb)
 * License: T2U Personal & Non-Monetized Use License v1.0 (see LICENSE)
 * Repository: https://github.com/DevLiamDb/T2U
 */
export const T2U_FORMAT_VERSION = '0.1.0';
export const T2U_GENERATOR = 'T2U v2.0.0 (Three.js to Unity — DevLiamDb)';
export const T2U_REPOSITORY = 'https://github.com/DevLiamDb/T2U';
export const T2U_LICENSE = 'T2U Personal & Non-Monetized Use License v1.0';

/**
 * Normalizes and validates a raw manifest payload produced by the browser probe.
 * Ensures every top-level section exists so downstream shader compilers and
 * Unity importers can rely on a deterministic contract.
 */
export function normalizeManifest(raw = {}) {
  return {
    formatVersion: T2U_FORMAT_VERSION,
    generator: T2U_GENERATOR,
    repository: T2U_REPOSITORY,
    license: T2U_LICENSE,
    source: {
      id: raw.source?.id ?? '',
      entry: raw.source?.entry ?? '',
      exportedAt: raw.source?.exportedAt ?? new Date().toISOString(),
      threeVersion: raw.source?.threeVersion ?? 'unknown',
    },
    files: {
      sceneGlb: raw.files?.sceneGlb ?? 'scene.glb',
      handoff: raw.files?.handoff ?? 'ai-handoff.md',
    },
    coordinateSystem: {
      source: 'threejs-right-handed-y-up',
      target: 'unity-left-handed-y-up',
      unitScale: 1.0,
    },
    // Custom shaders, their uniforms and their data stay in Three.js space; bundles without this need X flipped
    shaderSpace: 'three',
    renderer: {
      toneMapping: raw.renderer?.toneMapping ?? 'ACESFilmic',
      toneMappingExposure: raw.renderer?.toneMappingExposure ?? 1.0,
      outputColorSpace: raw.renderer?.outputColorSpace ?? 'srgb',
      shadowsEnabled: Boolean(raw.renderer?.shadowsEnabled ?? true),
      backgroundColor: raw.renderer?.backgroundColor ?? null,
      bloomEnabled: Boolean(raw.renderer?.bloomEnabled),
      bloomStrength: raw.renderer?.bloomStrength ?? 0,
      bloomRadius: raw.renderer?.bloomRadius ?? 0,
      bloomThreshold: raw.renderer?.bloomThreshold ?? 1,
      legacyLights: Boolean(raw.renderer?.legacyLights),
      displayFog: raw.renderer?.displayFog !== false,
      untonemapBackground: raw.renderer?.untonemapBackground !== false,
      displayLut: raw.renderer?.displayLut ?? null,
      vignette: raw.renderer?.vignette ?? null,
      haze: raw.renderer?.haze ?? null,
    },
    environment: {
      fog: raw.environment?.fog ?? null,
      background: raw.environment?.background ?? null,
      envMapTextureId: raw.environment?.envMapTextureId ?? null,
      envUnreadable: Boolean(raw.environment?.envUnreadable),
      envReflectionsOnly: Boolean(raw.environment?.envReflectionsOnly),
      envTurn: raw.environment?.envTurn ?? null,
      envIrradiance: raw.environment?.envIrradiance ?? null,
      envIntensity: typeof raw.environment?.envIntensity === 'number' ? raw.environment.envIntensity : 1.0,
    },
    stats: {
      meshCount: raw.stats?.meshCount ?? 0,
      instancedMeshCount: raw.stats?.instancedMeshCount ?? 0,
      totalInstanceCount: raw.stats?.totalInstanceCount ?? 0,
      shaderMaterialCount: raw.stats?.shaderMaterialCount ?? 0,
      textureCount: raw.stats?.textureCount ?? 0,
      lightCount: raw.stats?.lightCount ?? 0,
      colliderCount: raw.stats?.colliderCount ?? 0,
      animationCount: raw.stats?.animationCount ?? 0,
    },
    lights: Array.isArray(raw.lights) ? raw.lights : [],
    cameras: Array.isArray(raw.cameras) ? raw.cameras : [],
    animations: Array.isArray(raw.animations) ? raw.animations : [],
    textures: Array.isArray(raw.textures) ? raw.textures : [],
    materials: Array.isArray(raw.materials) ? raw.materials : [],
    shaders: Array.isArray(raw.shaders) ? raw.shaders : [],
    instancedMeshes: Array.isArray(raw.instancedMeshes) ? raw.instancedMeshes : [],
    instancedProcedural: Array.isArray(raw.instancedProcedural) ? raw.instancedProcedural : [],
    colliders: Array.isArray(raw.colliders) ? raw.colliders : [],
    lods: Array.isArray(raw.lods) ? raw.lods : [],
    noShadowCast: Array.isArray(raw.noShadowCast) ? raw.noShadowCast : [],
    shadowOnly: Array.isArray(raw.shadowOnly) ? raw.shadowOnly : [],
    mirrors: Array.isArray(raw.mirrors) ? raw.mirrors : [],
    effects: Array.isArray(raw.effects) ? raw.effects : [],
    meshAttributes: Array.isArray(raw.meshAttributes) ? raw.meshAttributes : [],
    gameplayHooks: Array.isArray(raw.gameplayHooks) ? raw.gameplayHooks : [],
    names: { lights: raw.names?.lights ?? [], objects: raw.names?.objects ?? [], materials: raw.names?.materials ?? [], textures: raw.names?.textures ?? [] },
    warnings: Array.isArray(raw.warnings) ? raw.warnings.map(String) : [],
  };
}
