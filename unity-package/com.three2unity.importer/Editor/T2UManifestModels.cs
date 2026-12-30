/*
 * T2U (Three.js to Unity 6 URP) — Copyright (c) 2026 Liam DB (DevLiamDb)
 * License: T2U Personal & Non-Monetized Use License v1.0 (see LICENSE)
 * Repository: https://github.com/DevLiamDb/T2U
 */
using System;
using System.Collections.Generic;

namespace Three2Unity.Editor
{
    [Serializable]
    public class T2UManifest
    {
        public string formatVersion;
        public string generator;
        public string repository;
        public string license;
        public string shaderSpace; // "three", or empty in bundles whose shaders run in Unity space
        public T2USource source;
        public T2UFiles files;
        public T2URenderer renderer;
        public T2UEnvironment environment;
        public List<T2ULight> lights;
        public List<T2UCamera> cameras;
        public List<T2UTexture> textures;
        public List<T2UShader> shaders;
        public List<T2UMaterial> materials;
        public List<T2UInstancedMesh> instancedMeshes;
        public List<T2UInstancedProceduralEntry> instancedProcedural;
        public List<T2UCollider> colliders;
        public List<T2ULod> lods;
        public List<string> noShadowCast;
        public List<string> shadowOnly;
        public List<T2UMirrorEntry> mirrors;
        public List<T2UEffect> effects;
        public List<T2UMeshAttributes> meshAttributes;
        public List<T2UGameplayHook> gameplayHooks;
        public List<string> warnings; // what the export could not keep as it was
    }

    [Serializable]
    public class T2UEffect
    {
        public string name;
        public string reason;
    }

    [Serializable]
    public class T2USource
    {
        public string id; // tells the exports of two pages apart
        public string entry;
        public string exportedAt;
        public string threeVersion;
    }

    [Serializable]
    public class T2UFiles
    {
        public string sceneGlb;
        public string handoff;
    }

    [Serializable]
    public class T2URenderer
    {
        public string toneMapping;
        public float toneMappingExposure = 1.0f;
        public string outputColorSpace;
        public T2UDisplayLut displayLut;
        public T2UVignette vignette;
        public T2UHaze haze;
        public bool shadowsEnabled = true;
        public bool bloomEnabled;
        public float bloomStrength;
        public float bloomRadius;
        public float bloomThreshold = 1.0f;
        public bool legacyLights;
        public bool untonemapBackground = true;
        public bool displayFog = true;
    }

    [Serializable]
    public class T2UEnvironment
    {
        public T2UFog fog;
        public T2UBackground background;
        public string envMapTextureId;
        public bool envUnreadable;
        public bool envReflectionsOnly; // the page lights its shiny materials alone, one envMap at a time
        public float envIntensity = 1.0f;
        public float[] envIrradiance; // measured in the page: up, sideways, down (linear RGB)
        public float[] envTurn; // row-major 3x3, world direction to direction in the picture (Three.js axes)
    }

    [Serializable]
    public class T2UBackground
    {
        public string type; // "Color", "Texture", "CubeTexture"
        public float[] color;
        public string textureId;
        public float intensity = 1.0f;
        public float blurriness = 0.0f;
        public float[] turn; // same as envTurn
    }

    [Serializable]
    public class T2UFog
    {
        public string type;
        public float[] color;
        public float near;
        public float far;
        public float density;
    }

    [Serializable]
    public class T2ULight
    {
        public string name;
        public string type;
        public float[] color;
        public float[] groundColor;
        public float intensity = 1f;
        public float[] position;
        public float[] targetPosition;
        public bool castShadow;
        public float distance;
        public float decay;
        public float angle;
        public float penumbra;
        public float width;
        public float height;
        public string cookieTextureId;
        public float[] quaternion;
    }

    [Serializable]
    public class T2UMaterial
    {
        public string name;
        public string family; // what the page called it: identical materials of one family become one
        public float[] emissive;
        public float emissiveIntensity = 1f;
        public bool receiveShadow = true;
    }

    [Serializable]
    public class T2UTexture
    {
        public string id;
        public string name;
        public string sourceType;
        public string file;
        public string format; // "PNG", "RGBAFloat", "RGBA32", "RGBA32UInt", "RFloat", "RGBA32Array", "CubemapEquirect"
        public string filterMode; // "Point" or "Bilinear"
        public string wrapMode; // "Clamp", "Repeat", "Mirror"
        public string wrapModeU; // ZD #24: independent U wrap
        public string wrapModeV; // ZD #24: independent V wrap
        public bool generateMipmaps = true; // ZD #27: crisp pixel-art support
        public bool flipY = true; // ZD #25: track Three.js flipY orientation
        public bool linear;
        public int width;
        public int height;
        public int depth;
        public float[] repeat;
        public float[] offset;
    }

    [Serializable]
    public class T2UCustomAttrChannel
    {
        public string name;
        public string glslType;
        public int texcoord;
    }

    [Serializable]
    public class T2UShaderProperty
    {
        public string uniformName;
        public string unityProperty;
        public string type;
        public bool autoTime;
        public int arraySize;
        public float floatValue;
        public int intValue;
        public float[] colorValue;
        public float[] vectorValue;
        public float[] floatArray;
        public float[] vectorArrayFlat;
        public float[] matrixArrayFlat;
        public string textureId;
    }

    [Serializable]
    public class T2UShader
    {
        public string id;
        public string name;
        public string materialName;
        public string baseMapId;
        public float[] baseColor;
        public string type;
        public string side;
        public bool depthWrite = true;
        public string unityShaderName;
        public string unityShaderFile;
        public string conversionStatus;
        public string[] conversionNotes;
        public bool transparent;
        public T2UOwnEnv ownEnv;
        public List<T2UCustomAttrChannel> customAttributeChannels;
        public List<T2UShaderProperty> propertyMappingsList;
    }

    [Serializable]
    public class T2UOwnEnv
    {
        public string textureId;
        public float[] turn;
    }

    [Serializable]
    public class T2UMeshAttrDescriptor
    {
        public string name;
        public int itemSize;
        public int channelIndex;
    }

    [Serializable]
    public class T2UMeshAttributes
    {
        public string meshName;
        public string materialName;
        public string prefabMeshFile; // set for an InstancedMesh, whose mesh is a prefab outside the scene
        public int vertexCount;
        public string file;
        public List<T2UMeshAttrDescriptor> channels;
    }

    [Serializable]
    public class T2UCamera
    {
        public string name;
        public string type;
        public float[] position;
        public float[] quaternion;
        public float fov;
        public float orthoSize;
        public float near;
        public float far;
    }

    [Serializable]
    public class T2ULod
    {
        public string name;
        public List<T2ULodLevel> levels;
    }

    [Serializable]
    public class T2ULodLevel
    {
        public string childName;
        public float distance;
    }

    [Serializable]
    public class T2UInstancedProcAttr
    {
        public string name;
        public int itemSize;
        public string file;
    }

    [Serializable]
    public class T2UInstancedProceduralEntry
    {
        public string meshName;
        public string path;
        public string prefabMeshFile;
        public string matrixFile;
        public string shadows; // on, off; empty in older bundles
        public string materialName;
        public int instanceCount;
        public bool frustumCulled;
        public T2UCollider collider;
        public List<T2UInstancedProcAttr> attributes;
    }

    [Serializable]
    public class T2UInstancedMesh
    {
        public string name;
        public string path;
        public string prefabMeshFile;
        public int count;
        public string shadows;
        public string materialName;
        public T2UCollider collider;
        public float[] matricesFlat;
    }

    [Serializable]
    public class T2UMirrorEntry
    {
        public string material;
        public string picture; // uniforms of the page's shader
        public string place;
        public string space; // "object" or "world": what the matrix starts from
        public float[] plane;
        public int width;
        public int height;
    }

    [Serializable]
    public class T2UVignette
    {
        public float intensity;
        public float smoothness;
        public bool rounded;
        public int size; // of `light`, a quarter of the picture from its middle; 0 when the settings above are enough
        public float[] light;
        public bool onScreen;
    }

    [Serializable]
    public class T2UHaze
    {
        public float near;
        public float far;
        public bool radial;
        public int steps;
        public float[] multiply;
        public float[] add;
    }

    [Serializable]
    public class T2UDisplayLut
    {
        public int size;
        public float scale;
        public int[] values;
    }

    [Serializable]
    public class T2UCollider
    {
        public string name;
        public string path;
        public string mode;
        public bool isTrigger;
        public string geometryType;
        public string positionsFile; // vertices as the page's shader moves them
        public float[] center;
        public float[] size;
        // Only for objects nobody sees, which are not in scene.glb
        public float[] position;
        public float[] quaternion;
        public float[] scale;
    }

    [Serializable]
    public class T2UGameplayHook
    {
        public string name;
        public string path;
        public string role;
        public float[] position;
        public float[] quaternion;
        public float[] scale;
        public T2UCollider collider;
    }
}
