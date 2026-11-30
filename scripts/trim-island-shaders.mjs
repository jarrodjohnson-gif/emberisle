// #1877: Three's WebGLRenderer keeps every built-in shader program in one ShaderChunk object, so the
// island chunk was carrying programs the game never compiles. Blank those strings. The keys stay, so a
// material that did need one fails at shader compile instead of resolving to a missing include.
//
// Left in place, because something in this repo compiles them:
// basic, physical (standard and physical materials), depth (the sun's shadow map), distance (WebGLShadowMap
// builds a MeshDistanceMaterial), normal (SSAOPass renders its normal pass with MeshNormalMaterial), sprite
// (hex-jelly halos), and shadow (the hex-jelly studio and lineup floor).
// A Three upgrade that renames or drops a key fails the build rather than blanking a shader we still use.

export const DROP_CHUNK_KEYS = [
  // Nothing sets scene.background to a texture, or a cube / equirect environment.
  "background_vert",
  "background_frag",
  "backgroundCube_vert",
  "backgroundCube_frag",
  "cube_vert",
  "cube_frag",
  "equirect_vert",
  "equirect_frag",
  // No MeshToonMaterial. gradientmap is only the toon ramp.
  "gradientmap_pars_fragment",
  "lights_toon_fragment",
  "lights_toon_pars_fragment",
  "meshtoon_vert",
  "meshtoon_frag",
  // Droplets are a ShaderMaterial on Points, not PointsMaterial.
  "map_particle_fragment",
  "map_particle_pars_fragment",
  "points_vert",
  "points_frag",
  // No MeshPhongMaterial.
  "lights_phong_fragment",
  "lights_phong_pars_fragment",
  "meshphong_vert",
  "meshphong_frag",
  // No MeshMatcapMaterial.
  "meshmatcap_vert",
  "meshmatcap_frag",
  // No MeshLambertMaterial.
  "lights_lambert_fragment",
  "lights_lambert_pars_fragment",
  "meshlambert_vert",
  "meshlambert_frag",
  // No LineDashedMaterial.
  "linedashed_vert",
  "linedashed_frag",
];

// Chunks the game's own shaders name, plus the programs WebGLProgram fetches directly.
const REQUIRED_CHUNK_KEYS = [
  "meshbasic_vert",
  "meshbasic_frag",
  "meshphysical_vert",
  "meshphysical_frag",
  "depth_vert",
  "depth_frag",
  "distance_vert",
  "distance_frag",
  // SSAOPass (ssao-attach) compiles MeshNormalMaterial. Blanking these ships an empty program in the island chunk.
  "meshnormal_vert",
  "meshnormal_frag",
  "sprite_vert",
  "sprite_frag",
  "shadow_vert",
  "shadow_frag",
  "shadowmask_pars_fragment",
  // The shadow-catcher includes <bsdfs>. Lambert, phong and toon do too; they are blanked above.
  "bsdfs",
  "tonemapping_pars_fragment",
  "colorspace_pars_fragment",
  "packing",
  "project_vertex",
  "color_fragment",
  "opaque_fragment",
  "begin_vertex",
  "lights_physical_pars_fragment",
  "lights_fragment_end",
  "dithering_fragment",
  "emissivemap_fragment",
  "fog_pars_vertex",
  "fog_vertex",
  "fog_pars_fragment",
  "tonemapping_fragment",
  "colorspace_fragment",
  "fog_fragment",
];

function shaderChunkBindings(code) {
  const start = code.indexOf("const ShaderChunk = {");
  if (start < 0) throw new Error("trim-island-shaders: ShaderChunk object not found in three.module.js");
  const end = code.indexOf("\n};", start);
  const bindings = new Map();
  for (const line of code.slice(start, end).split("\n")) {
    const match = line.match(/^\t([\w]+): ([$\w]+),?$/);
    if (match) bindings.set(match[1], match[2]);
  }
  if (bindings.size < 100) throw new Error("trim-island-shaders: ShaderChunk did not parse");
  return bindings;
}

function blankBinding(code, name) {
  const header = ` = "`;
  let from = 0;
  while (from < code.length) {
    const at = code.indexOf(name + header, from);
    if (at < 0) return null;
    const kw = code.lastIndexOf("\n", at);
    const lineStart = kw < 0 ? 0 : kw + 1;
    const prefix = code.slice(lineStart, at);
    if (prefix !== "var " && prefix !== "const ") {
      from = at + name.length;
      continue;
    }
    let j = at + name.length + header.length;
    while (j < code.length) {
      if (code[j] === "\\") {
        j += 2;
        continue;
      }
      if (code[j] === '"') break;
      j++;
    }
    return code.slice(0, at) + `${name} = ""` + code.slice(j + 1);
  }
  return null;
}

// #include lines that remain in three.module.js must still name a chunk we did not blank.
function assertKeptIncludes(code, bindings, blanked) {
  const includes = new Set();
  const re = /#include\s+<([\w.]+)>/g;
  let match;
  while ((match = re.exec(code))) includes.add(match[1]);
  for (const name of includes) {
    if (!bindings.has(name)) throw new Error(`trim-island-shaders: #include <${name}> is not a ShaderChunk key`);
    if (blanked.has(name)) throw new Error(`trim-island-shaders: a kept shader still includes <${name}>`);
  }
}

export function trimIslandShaders() {
  return {
    name: "trim-island-shaders",
    enforce: "pre",
    transform(code, id) {
      if (!id.replaceAll("\\", "/").endsWith("/three/build/three.module.js")) return null;
      const bindings = shaderChunkBindings(code);
      const drop = new Set(DROP_CHUNK_KEYS);
      for (const key of REQUIRED_CHUNK_KEYS) {
        if (drop.has(key)) throw new Error(`trim-island-shaders: ${key} is both required and dropped`);
        if (!bindings.has(key)) throw new Error(`trim-island-shaders: required ShaderChunk.${key} is missing`);
      }
      const usedBy = new Map();
      for (const [key, binding] of bindings) {
        if (!usedBy.has(binding)) usedBy.set(binding, []);
        usedBy.get(binding).push(key);
      }
      let next = code;
      for (const key of DROP_CHUNK_KEYS) {
        const binding = bindings.get(key);
        if (!binding) throw new Error(`trim-island-shaders: ShaderChunk.${key} is missing (three upgrade?)`);
        const owners = usedBy.get(binding);
        if (owners.length !== 1) throw new Error(`trim-island-shaders: ${binding} is shared by ${owners.join(", ")}`);
        const blanked = blankBinding(next, binding);
        if (blanked == null) throw new Error(`trim-island-shaders: could not blank ${binding} for ${key}`);
        next = blanked;
      }
      assertKeptIncludes(next, bindings, drop);
      return { code: next, map: null };
    },
  };
}
