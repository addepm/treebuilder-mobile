// 3D view: loads the generated .glb, animates the baked wind (same maths as the Blender add-on)
// and switches between LODs.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

export const wind = {
  uTime: { value: 0 }, uStrength: { value: 1 }, uDir: { value: 0 }, uSpeed: { value: 1 },
  uTrunk: { value: 1 }, uBranch: { value: 1 }, uLeaf: { value: 1 }, uTwig: { value: 1 },
  uGust: { value: 0.6 }, uGustFreq: { value: 1 },
};

// glTF is Y-up; wind direction is an angle in Blender's ground plane (0 = +X).
const WIND_VERTEX = /* glsl */`
attribute vec4 _wind;
attribute vec3 _branch_pivot;
attribute vec3 _leaf_pivot;
attribute vec3 _leaf_axis;
attribute float _leaf_phase;
attribute float _bark_blend;
attribute float _twig;
attribute float _twig_phase;
varying float vBarkBlend;
varying float vLeafR;
varying vec3 vRest, vRestN;
uniform float uTime, uStrength, uDir, uSpeed, uTrunk, uBranch, uLeaf, uTwig, uGust, uGustFreq;
vec3 tbRotate(vec3 p, vec3 c, vec3 axis, float a) {
  vec3 v = p - c; axis = normalize(axis);
  float s = sin(a), co = cos(a);
  return c + v * co + cross(axis, v) * s + axis * dot(axis, v) * (1.0 - co);
}
// gusts: now and then the wind picks up for a few seconds. A gust front moves along the
// wind (about 4 m/s), so it reaches the near side of the crown before the far side.
// d = distance along the wind (m). Returns 1 in calm air, up to 1 + 1.6 * uGust in a gust.
float tbGust(float t, float d) {
  float x = t * 0.35 * uGustFreq - 0.08 * d;
  float g = sin(x) + 0.6 * sin(2.3 * x + 1.7) + 0.3 * sin(4.1 * x + 0.5);
  g = clamp((g - 0.3) / 1.4, 0.0, 1.0);
  return 1.0 + uGust * 1.6 * g * g * (3.0 - 2.0 * g);
}
vec3 tbWind(vec3 p) {
  float t = uTime * uSpeed;
  vec3 W = vec3(cos(uDir), 0.0, -sin(uDir));
  vec3 bend = normalize(cross(vec3(0.0, 1.0, 0.0), W));
  vec3 origin = vec3(modelMatrix[3][0], 0.0, modelMatrix[3][2]);
  float along = dot(origin, W);
  float travel = -0.15 * along;
  // leaf flutter around the stem
  float gl = tbGust(t, along + dot(_leaf_pivot, W));
  float la = sin(t * 7.0 + _leaf_phase * 6.2832) * uLeaf * 0.5 * uStrength * _wind.z * gl;
  p = tbRotate(p, _leaf_pivot, _leaf_axis, la);
  float gb = tbGust(t, along + dot(_branch_pivot, W));
  // twig flutter: the finest branches (and their leaves) shake on their own, faster and
  // more than the big limbs they grow on
  float tp = _twig_phase * 6.2832 + travel;
  float tf = _twig * uTwig * 0.12 * uStrength * gb;
  p += (W * (sin(t * 4.3 + tp) * 0.7 + 0.5 * (gb - 1.0)) + bend * sin(t * 5.9 + tp * 1.7)
        + vec3(0.0, 0.5, 0.0) * sin(t * 3.7 + tp * 2.3)) * tf;
  // branch sway around the base of the level-1 branch
  float ph = _wind.w * 6.2832 + travel;
  float bs = (sin(t * 1.9 + ph) * 0.6 * (0.6 + 0.4 * gb) + 0.5 * gb) * uBranch * 0.15 * uStrength * _wind.y;
  vec3 baxis = normalize(bend + W * sin(t * 1.3 + ph * 3.0) * 0.4);
  p = tbRotate(p, _branch_pivot, baxis, bs);
  // trunk bend around the ground point
  float gt = tbGust(t, along);
  float ts = (sin(t * 0.8 + travel) * 0.35 + 0.65 * gt) * uTrunk * 0.06 * uStrength * _wind.x;
  return tbRotate(p, vec3(0.0), bend, ts);
}
`;

// The animals ride on their branch: the same maths as tbWind for the spot where each one sits, as a
// turn and a shift of a group round the animal. tb_wind (fauna/behave.py) holds that spot over time.
const gust = (t, d) => {
  const x = t * 0.35 * wind.uGustFreq.value - 0.08 * d;
  const g = Math.min(Math.max((Math.sin(x) + 0.6 * Math.sin(2.3 * x + 1.7) + 0.3 * Math.sin(4.1 * x + 0.5) - 0.3) / 1.4, 0), 1);
  return 1 + wind.uGust.value * 1.6 * g * g * (3 - 2 * g);
};
const SW = { W: new THREE.Vector3(), bend: new THREE.Vector3(), ax: new THREE.Vector3(), p: new THREE.Vector3(),
  q: new THREE.Vector3(), piv: new THREE.Vector3(), qb: new THREE.Quaternion(), qt: new THREE.Quaternion() };
function swayAnimal(g, time, origin) {
  const { data } = g.userData, n = data.k.length;
  const x = (((time % data.loop) + data.loop) % data.loop) * data.fps;
  const i = Math.min(Math.floor(x), n - 1), a = data.k[i], b = data.k[(i + 1) % n], f = x - Math.floor(x);
  const same = a[0] === b[0], v = (j) => (same || j > 3 ? a[j] + (b[j] - a[j]) * f : a[j]);
  const an = data.a[a[0]], s = wind.uStrength.value, t = wind.uTime.value * wind.uSpeed.value, d = wind.uDir.value;
  const { W, bend, ax, p, q, piv, qb, qt } = SW;
  W.set(Math.cos(d), 0, -Math.sin(d)); bend.set(0, 1, 0).cross(W).normalize();
  const along = origin.x * W.x + origin.z * W.z, travel = -0.15 * along;
  q.set(v(4), v(6), -v(5)); p.copy(q); piv.set(an[0], an[2], -an[1]);
  const gb = gust(t, along + piv.dot(W)), tp = an[4] * 6.2832 + travel, tf = v(3) * wind.uTwig.value * 0.12 * s * gb;
  p.addScaledVector(W, (Math.sin(t * 4.3 + tp) * 0.7 + 0.5 * (gb - 1)) * tf);
  p.addScaledVector(bend, Math.sin(t * 5.9 + tp * 1.7) * tf);
  p.y += 0.5 * Math.sin(t * 3.7 + tp * 2.3) * tf;
  const ph = an[3] * 6.2832 + travel;
  const bs = (Math.sin(t * 1.9 + ph) * 0.6 * (0.6 + 0.4 * gb) + 0.5 * gb) * wind.uBranch.value * 0.15 * s * v(2);
  qb.setFromAxisAngle(ax.copy(bend).addScaledVector(W, Math.sin(t * 1.3 + ph * 3) * 0.4).normalize(), bs);
  p.sub(piv).applyQuaternion(qb).add(piv);
  const ts = (Math.sin(t * 0.8 + travel) * 0.35 + 0.65 * gust(t, along)) * wind.uTrunk.value * 0.06 * s * v(1);
  qt.setFromAxisAngle(bend, ts);
  p.applyQuaternion(qt);
  g.quaternion.copy(qt).multiply(qb);
  g.position.copy(p).sub(q.applyQuaternion(g.quaternion));
}

// Bark without visible repeats. The bark image tiles around and along the stem; here every
// patch of the stem reads it from another place. Two readings are always at hand, one for the
// even and one for the odd patches of a noise field, and each only moves while it is hidden, so
// there are no seams (same maths as untile_bark in the Blender add-on).
const UNTILE = /* glsl */`
uniform float uUntile;
varying vec3 vRest, vRestN;
float tbHash(vec3 p) { p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yxz + 33.33); return fract((p.x + p.y) * p.z); }
float tbNoise(vec3 p) {
  vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(tbHash(i), tbHash(i + vec3(1,0,0)), f.x), mix(tbHash(i + vec3(0,1,0)), tbHash(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(tbHash(i + vec3(0,0,1)), tbHash(i + vec3(1,0,1)), f.x), mix(tbHash(i + vec3(0,1,1)), tbHash(i + vec3(1,1,1)), f.x), f.y), f.z);
}
vec2 tbUvA, tbUvB; float tbOdd;
void tbPatches(vec2 uv) {
  float x = (tbNoise(vRest * uUntile + 7.3) * 0.7 + tbNoise(vRest * uUntile * 2.6 + 2.1) * 0.3) * 9.0;
  float even = 2.0 * floor(x * 0.5 + 0.5), odd = 2.0 * floor(x * 0.5) + 1.0;
  tbOdd = 1.0 - abs(mod(x, 2.0) - 1.0);
  tbUvA = uv + even * vec2(0.3819, 0.7247);
  tbUvB = uv + odd * vec2(0.3819, 0.7247);
}
// share of the second reading: the border follows the bark's own light and dark parts
float tbShare(vec3 a, vec3 b) { return clamp((tbOdd - 0.5) * 3.2 + 0.5 + dot(b - a, vec3(0.3333)) * 0.9, 0.0, 1.0); }
float tbWashed() { return 0.84 + 0.32 * tbNoise(vRest * uUntile * 0.45 + 11.7); }
`;

// three.js pastes its shader chunks in after onBeforeCompile; the ones changed below are pasted in
// first, otherwise there is nothing to replace
const openChunks = (src) => src.replace(/#include <(normal_fragment_begin|normal_fragment_maps)>/g, (m, n) => THREE.ShaderChunk[n]);

export function patchMaterial(mat, lower, keepNormals) {
  const low = !!(lower && lower.map);
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, wind);
    shader.fragmentShader = openChunks(shader.fragmentShader);
    const has = (t) => { if (!shader.fragmentShader.includes(t)) console.warn('TreeBuilder: shader text not found:', t); };
    has(keepNormals ? 'float faceDirection = gl_FrontFacing ? 1.0 : - 1.0;' : 'vec3 mapN = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;');
    shader.vertexShader = WIND_VERTEX + shader.vertexShader.replace(
      '#include <begin_vertex>',
      '#include <begin_vertex>\n transformed = tbWind(transformed); vBarkBlend = _bark_blend; vLeafR = _leaf_phase; vRest = position; vRestN = normal;');
    if (keepNormals) {
      // leaf cards carry crown-shaped normals; flipping them on the back side makes leaves black
      shader.fragmentShader = shader.fragmentShader.replace(
        'float faceDirection = gl_FrontFacing ? 1.0 : - 1.0;', 'float faceDirection = 1.0;')
        // light in the crown: a card deep inside sees little sky (vBarkBlend holds how much), so
        // the ambient light fades there; and the sun shines through leaves lit from behind
        .replace('#include <aomap_fragment>', `
  float tbSky = clamp(vBarkBlend, 0.0, 1.0);
  float tbAo = mix(1.0, 0.5 + 0.5 * tbSky, uShade);
  // thin leaves pass on light from both sides, so the shade in a crown is green, not black
  reflectedLight.indirectDiffuse *= tbAo * (1.0 + 1.1 * uTranslucent);
  reflectedLight.indirectSpecular *= tbAo;
  // the sun's highlight on a leaf is a green sheen, not white: a waxy leaf mirrors only a little,
  // and the forced front-facing normals would otherwise flash paper white where cards face the sun
  reflectedLight.directSpecular = min(reflectedLight.directSpecular * (0.2 + 0.8 * diffuseColor.rgb), diffuseColor.rgb * 0.5 + 0.02);
#if NUM_DIR_LIGHTS > 0
  reflectedLight.directDiffuse += directLight.color * diffuseColor.rgb * vec3(1.7, 1.6, 0.7)
    * (RECIPROCAL_PI * uTranslucent * pow(clamp(0.5 - 0.5 * dot(geometryNormal, directLight.direction), 0.0, 1.0), 1.5));
#endif`)
        // mipmaps average the leaf alpha away at a distance and the crown thins out;
        // raise alpha with the mip level so the cut-out keeps its coverage
        .replace('#include <alphatest_fragment>', `#ifdef USE_MAP
  vec2 tbd = max(abs(dFdx(vMapUv)), abs(dFdy(vMapUv))) * uTexSize;
  diffuseColor.a *= 1.0 + max(log2(max(tbd.x, tbd.y)), 0.0) * uMipAlpha;
${mat.userData.tb_feather ? `  // close up the texture is magnified: draw a crisp edge there, not a wide half covered haze
  float tbCrisp = clamp((diffuseColor.a - 0.4) / max(fwidth(diffuseColor.a), 0.001) + 0.5, 0.0, 1.0);
  diffuseColor.a = mix(tbCrisp, diffuseColor.a, smoothstep(0.4, 1.5, max(tbd.x, tbd.y)));` : ''}
${/_Leaves$/.test(mat.name || '') ? `  // a card seen from its edge is only long smeared streaks: let it fade out
  vec3 tbFace = normalize(cross(dFdx(vViewPosition), dFdy(vViewPosition)));
  diffuseColor.a *= smoothstep(0.05, 0.22, abs(dot(tbFace, normalize(vViewPosition))));` : ''}
#endif
${mat.userData.tb_feather ? 'if (diffuseColor.a < 0.03) discard;' : '#include <alphatest_fragment>'}`);
      // keep the alpha: alpha to coverage turns it into the share of the pixel that is covered
      if (mat.userData.tb_feather) shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', 'gl_FragColor = vec4(outgoingLight, diffuseColor.a);');
    }
    const cv = mat.userData.tb_color_var || 0, yv = mat.userData.tb_yellow_var || 0;
    if (keepNormals) {
      const sv = mat.userData.tb_shade_var || 0;
      const img = mat.map && mat.map.image;
      shader.uniforms.uShade = { value: sv ? 1 : 0 };
      shader.uniforms.uShadeVar = { value: sv };
      shader.uniforms.uTranslucent = { value: mat.userData.tb_translucent || 0 };
      shader.uniforms.uTexSize = { value: (img && img.width) || 512 };
      // sprays of small leaves have real gaps between them; keep those open at a distance
      shader.uniforms.uMipAlpha = { value: mat.userData.tb_feather ? 0.06 : mat.normalMap ? 0.1 : 0.35 };
      mat.userData.tbShader = shader;
      shader.fragmentShader = 'uniform float uShade, uShadeVar, uTranslucent, uTexSize, uMipAlpha;\nvarying float vBarkBlend;\n' +
        shader.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
  // sun leaves outside are lighter and warmer, shade leaves inside darker and bluer
  diffuseColor.rgb *= mix(vec3(1.0), mix(vec3(0.74, 0.88, 0.82), vec3(1.22, 1.14, 0.95), clamp(vBarkBlend, 0.0, 1.0)), uShadeVar);`);
    }
    if (keepNormals && (cv || yv)) {
      // colour variation per leaf card (same maths as the Blender add-on)
      shader.uniforms.uColorVar = { value: cv };
      shader.uniforms.uYellowVar = { value: yv };
      mat.userData.tbShader = shader;
      shader.fragmentShader = 'uniform float uColorVar, uYellowVar;\nvarying float vLeafR;\n' +
        shader.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
  diffuseColor.rgb *= 1.0 + (vLeafR - 0.5) * 1.2 * uColorVar;
  float tbY = uYellowVar * smoothstep(0.5, 1.0, fract(vLeafR * 13.7 + 0.31));
  diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.7, 1.3, 0.4), tbY);`);
    }
    if (!keepNormals) {
      const lowN = low && !!lower.normalMap;
      if (low) {
        shader.uniforms.lowerMap = { value: lower.map };
        shader.uniforms.lowerNormalMap = { value: lower.normalMap || null };
      }
      // material extras tb_untile: patches per metre, 0 = plain tiling
      const tc = mat.userData.tb_twig_color;
      shader.uniforms.uTwigColor = { value: new THREE.Vector4(...(tc || [0, 0, 0]).map((c) => Math.pow(c, 2.2)), tc ? 1 : 0) };
      shader.uniforms.uUntile = { value: mat.userData.tb_untile || 0 };
      const mc = mat.userData.tb_moss_color || [0, 0, 0];
      shader.uniforms.uMoss = { value: new THREE.Vector4(...mc.map((c) => Math.pow(c, 2.2)), mat.userData.tb_moss || 0) };
      const read = (name, share) => `mix(texture2D(${name}, tbUvA), texture2D(${name}, tbUvB), ${share})`;
      shader.fragmentShader = UNTILE + 'uniform vec4 uTwigColor, uMoss;\nuniform sampler2D lowerMap;\nuniform sampler2D lowerNormalMap;\nvarying float vBarkBlend;\n' +
        shader.fragmentShader
          .replace('#include <map_fragment>', `
  float tbF = clamp(vBarkBlend, 0.0, 1.0), tbS1 = 0.0, tbS2 = 0.0;
#ifdef USE_MAP
  if (uUntile > 0.0) tbPatches(vMapUv); else { tbUvA = tbUvB = vMapUv; tbOdd = 0.0; }
  vec4 tbA = texture2D(map, tbUvA), tbB = texture2D(map, tbUvB);
  tbS1 = tbShare(tbA.rgb, tbB.rgb);
  vec4 sampledDiffuseColor = mix(tbA, tbB, tbS1);
  ${low ? `
  // height-style blend: dark lower bark holds on longer, so the border follows its patches
  vec4 tbLa = texture2D(lowerMap, tbUvA), tbLb = texture2D(lowerMap, tbUvB);
  tbS2 = tbShare(tbLa.rgb, tbLb.rgb);
  vec4 tbLo = mix(tbLa, tbLb, tbS2);
  tbF = clamp((vBarkBlend - 0.5) * 3.0 + 0.5 + (dot(tbLo.rgb, vec3(0.3333)) - 0.25) * 1.6, 0.0, 1.0);
  sampledDiffuseColor = mix(tbLo, sampledDiffuseColor, tbF);` : ''}
  if (uUntile > 0.0) sampledDiffuseColor.rgb *= tbWashed();
  // young bark on thin twigs (vBarkBlend 1..2)
  float tbYoung = clamp(vBarkBlend - 1.0, 0.0, 1.0) * uTwigColor.a;
  sampledDiffuseColor.rgb = mix(sampledDiffuseColor.rgb, uTwigColor.rgb * (0.7 + 0.6 * dot(sampledDiffuseColor.rgb, vec3(0.3333))), tbYoung);
  if (uMoss.a > 0.0) {
    // moss (same maths as the Blender add-on; its axes: x, -z, y): upward faces and the foot
    vec3 q = vec3(vRest.x, -vRest.z, vRest.y);
    float tbN = sin(q.x * 3.1 + 2.0 * sin(q.z * 2.3)) * sin(q.y * 2.7 + 2.0 * sin(q.x * 1.9)) * 0.5
      + sin(q.x * 9.0 + q.z * 5.0 + 1.7 * sin(q.y * 7.0)) * sin(q.y * 8.0 - q.z * 6.0) * 0.3
      + sin(q.x * 31.0 + 2.0 * sin(q.y * 23.0)) * sin(q.y * 29.0 + q.z * 37.0 + 2.0 * sin(q.x * 19.0)) * 0.3;
    float tbLum = dot(sampledDiffuseColor.rgb, vec3(0.3333));
    float tbM = clamp((0.9 * normalize(vRestN).y + 0.55 * exp(-max(q.z, 0.0) / 1.3) + tbN + tbLum * 0.8 + 1.1 * uMoss.a - 1.9) * 3.5, 0.0, 1.0);
    sampledDiffuseColor.rgb = mix(sampledDiffuseColor.rgb, uMoss.rgb * (0.6 + 2.0 * tbLum), tbM * 0.92);
  }
  diffuseColor *= sampledDiffuseColor * (1.0 - 0.95 * clamp(-vBarkBlend, 0.0, 1.0));
#endif`)
          .replace('vec3 mapN = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;', `vec3 mapN = ${read('normalMap', 'tbS1')}.xyz;
  ${lowN ? `mapN = mix(${read('lowerNormalMap', 'tbS2')}.xyz, mapN, tbF);` : ''}
  mapN = mapN * 2.0 - 1.0;`);
    }
  };
  mat.customProgramCacheKey = () => 'tb' + (mat.userData.tb_feather ? 'F' : '') + (/_Leaves$/.test(mat.name || '') ? 'B' : '') + (low ? 'L' : '') + (low && lower.normalMap ? 'M' : '') + (keepNormals ? 'N' : '') +
    (keepNormals && (mat.userData.tb_color_var || mat.userData.tb_yellow_var) ? 'V' : '');
}

// Field stone: the same picture as the Blender add-on's stone_material. The granite image is laid
// on from three sides and blended, each stone has its own place in it and its own tint, and moss
// takes over with a ragged edge where _leaf_axis says (x = how mossy, z = -how willingly).
export function patchStone(mat, felt) {
  const mc = mat.userData.tb_moss_color || [0.39, 0.43, 0.21];
  mat.normalMap = null;       // the relief comes from the image's alpha
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, wind);
    shader.uniforms.uTile = { value: mat.userData.tb_tile || 1.6 };
    shader.uniforms.uFelt = { value: (felt && felt.map) || null };
    shader.uniforms.uFeltH = { value: (felt && felt.aoMap) || null };
    shader.uniforms.uMoss = { value: new THREE.Vector4(...mc.map((c) => Math.pow(c, 2.2)), mat.userData.tb_moss || 0) };
    shader.vertexShader = WIND_VERTEX + 'varying vec3 vTint; varying vec2 vWish; varying float vOwn;\n' +
      shader.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
  transformed = tbWind(transformed); vBarkBlend = _bark_blend; vRest = position; vRestN = normal; vOwn = _leaf_phase;
  vWish = vec2(_leaf_axis.x, -_leaf_axis.z);
  float t = _leaf_phase;
  vTint = mix(vec3(0.52, 0.54, 0.58), vec3(0.84, 0.87, 0.91), clamp(t / 0.1, 0.0, 1.0));
  vTint = mix(vTint, vec3(1.0), clamp((t - 0.1) / 0.32, 0.0, 1.0));
  vTint = mix(vTint, vec3(1.14, 0.98, 0.90), clamp((t - 0.42) / 0.22, 0.0, 1.0));
  vTint = mix(vTint, vec3(1.26, 1.20, 1.10), clamp((t - 0.64) / 0.2, 0.0, 1.0));
  vTint = mix(vTint, vec3(0.86, 0.80, 0.72), clamp((t - 0.84) / 0.16, 0.0, 1.0));`);
    shader.fragmentShader = `uniform float uTile; uniform vec4 uMoss; uniform sampler2D uFelt, uFeltH;
varying vec3 vRest, vRestN, vTint; varying vec2 vWish; varying float vOwn, vBarkBlend;
float tbMossy = 0.0, tbHigh = 0.0;
float tbHash(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
float tbVal(vec3 p) {
  vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(tbHash(i), tbHash(i + vec3(1, 0, 0)), f.x), mix(tbHash(i + vec3(0, 1, 0)), tbHash(i + vec3(1, 1, 0)), f.x), f.y),
    mix(mix(tbHash(i + vec3(0, 0, 1)), tbHash(i + vec3(1, 0, 1)), f.x), mix(tbHash(i + vec3(0, 1, 1)), tbHash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
float tbFbm(vec3 p) { return (tbVal(p) + 0.6 * tbVal(p * 2.1 + 7.0) + 0.36 * tbVal(p * 4.3 + 3.0) + 0.22 * tbVal(p * 8.9)) / 2.18; }
vec4 tbBox(sampler2D t, vec3 p, vec3 w) { return texture2D(t, p.zy) * w.x + texture2D(t, p.xz) * w.y + texture2D(t, p.xy) * w.z; }
` + shader.fragmentShader
      .replace('#include <map_fragment>', `
  vec3 tbW = pow(abs(normalize(vRestN)), vec3(6.0));
  tbW /= tbW.x + tbW.y + tbW.z;
  vec4 rock = tbBox(map, vRest / uTile + vOwn * vec3(37.1, 13.7, 71.3), tbW);
  float thin = clamp((vWish.y + uMoss.a - 1.0) * 2.2 + 0.5, 0.0, 1.0) * clamp(uMoss.a * 8.0, 0.0, 1.0);
  float want = max(vWish.x, thin);
  tbMossy = clamp((want + 1.15 * (tbFbm(vRest * 18.0) - 0.5)) * 7.0 - 3.0, 0.0, 1.0) * clamp(want * 12.0, 0.0, 1.0);
  vec3 col = rock.rgb * vTint;
  tbHigh = rock.a * 0.015 + tbFbm(vRest * 7.0) * 0.05;
  if (tbMossy > 0.0) {
    vec3 green = tbBox(uFelt, vRest / 0.3, tbW).rgb;
    float big = tbFbm(vRest * 2.3);
    green *= mix(mix(vec3(0.42, 0.50, 0.36), vec3(0.82, 0.84, 0.70), clamp((big - 0.33) / 0.19, 0.0, 1.0)), vec3(1.0, 0.86, 0.62), clamp((big - 0.52) / 0.18, 0.0, 1.0));
    green = mix(green, vec3(0.10, 0.062, 0.03), 0.55 * clamp(tbFbm(vRest * 42.0) * 9.0 - 5.6, 0.0, 1.0));
    col = mix(col, green * (0.5 + 0.5 * want), tbMossy);
    tbHigh = mix(tbHigh, tbBox(uFeltH, vRest / 0.3, tbW).r * 0.010 + tbFbm(vRest * 28.0) * 0.03 + 0.006, tbMossy);
  }
  diffuseColor.rgb *= col * clamp(1.0 + 0.95 * vBarkBlend, 0.0, 1.0);`)
      .replace('#include <normal_fragment_maps>', `
  {
    // bump from the height in metres (after Mikkelsen)
    vec3 px = dFdx(vViewPosition), py = dFdy(vViewPosition);
    vec3 r1 = cross(py, normal), r2 = cross(normal, px);
    float det = dot(px, r1);
    vec3 g = sign(det) * (dFdx(tbHigh) * r1 + dFdy(tbHigh) * r2);
    normal = normalize(abs(det) * normal + g);
  }`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = mix(roughness, 0.98, tbMossy);');
  };
  mat.customProgramCacheKey = () => 'tbstone';
}

export function windDepthMaterial(map) {
  const m = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map, alphaTest: map ? 0.5 : 0 });
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, wind);
    shader.vertexShader = WIND_VERTEX + shader.vertexShader.replace(
      '#include <begin_vertex>', '#include <begin_vertex>\n transformed = tbWind(transformed);');
  };
  m.customProgramCacheKey = () => 'tbdepth';
  return m;
}

function makePerson() {
  // proportions of a 1.80 m adult: legs to 0.92 m, shoulders at 1.50 m, head top at 1.80 m
  const mat = new THREE.MeshStandardMaterial({ color: 0xd9dde2, roughness: 0.7 });
  const g = new THREE.Group();
  const limb = (r, a, b) => {
    const len = a.distanceTo(b);
    const m = new THREE.Mesh(new THREE.CapsuleGeometry(r, Math.max(len - 2 * r, 0.001), 4, 10), mat);
    m.position.copy(a).add(b).multiplyScalar(0.5);
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
    m.castShadow = true;
    g.add(m);
  };
  const V = (x, y) => new THREE.Vector3(x, y, 0);
  limb(0.065, V(-0.11, 0.0), V(-0.1, 0.94));   // legs
  limb(0.065, V(0.11, 0.0), V(0.1, 0.94));
  limb(0.15, V(0, 0.88), V(0, 1.5));            // torso
  limb(0.05, V(-0.21, 1.46), V(-0.26, 0.82));   // arms
  limb(0.05, V(0.21, 1.46), V(0.26, 0.82));
  limb(0.05, V(0, 1.5), V(0, 1.6));             // neck
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.1, 16, 12), mat);
  head.scale.set(0.9, 1.1, 1);
  head.position.y = 1.69;
  head.castShadow = true;
  g.add(head);
  return g;
}

export class Viewer {
  constructor(canvas) {
    this.canvas = canvas;
    // no alpha in the canvas: needles write their coverage as alpha (see tb_feather) and the page
    // behind would shine through them. three.js always asks for an alpha channel, so make it here
    const context = canvas.getContext('webgl2', { alpha: false, antialias: true, depth: true, stencil: false }) || undefined;
    const r = this.renderer = new THREE.WebGLRenderer({ canvas, context, antialias: true });
    r.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 1.05;

    const s = this.scene = new THREE.Scene();
    s.background = new THREE.Color(0xb9cde0);
    s.fog = new THREE.Fog(0xb9cde0, 80, 260);
    this.hemi = new THREE.HemisphereLight(0xd8e6f5, 0x5d6a40, 2.6);
    s.add(this.hemi);
    const sun = this.sun = new THREE.DirectionalLight(0xfff1dc, 3.4);
    sun.position.set(-18, 30, 14);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.03;
    s.add(sun, sun.target);

    const ground = new THREE.Mesh(new THREE.CircleGeometry(200, 64),
      new THREE.MeshStandardMaterial({ color: 0x55663a, roughness: 1 }));
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    s.add(ground);
    this.ground = ground;
    const grid = this.grid = new THREE.GridHelper(60, 60, 0x7d8d5e, 0x66764a); // 1 m squares
    grid.position.y = 0.005;
    grid.material.transparent = true;
    grid.material.opacity = 0.35;
    s.add(grid);
    // 10 cm squares, shown for small plants and fruit
    const fine = this.fineGrid = new THREE.GridHelper(4, 40, 0x8a9a6a, 0x748454);
    fine.position.y = 0.003;
    fine.material.transparent = true;
    fine.material.opacity = 0.3;
    fine.visible = false;
    s.add(fine);

    // simple 1.8 m figure for scale
    this.person = makePerson();
    s.add(this.person);

    this.camera = new THREE.PerspectiveCamera(40, 1, 0.1, 1000);
    this.camera.position.set(0, 6, 28);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.target.set(0, 6, 0);
    this.controls.enableDamping = true;
    this.controls.maxPolarAngle = Math.PI * 0.495;

    this.loader = new GLTFLoader();
    this.tree = null;
    this.texCache = new Map();
    this.lod = '0';
    this.wire = false;
    this.windOn = true;
    this.clock = new THREE.Clock();
    this.initSculpt(canvas);
    new ResizeObserver(() => this.resize()).observe(canvas.parentElement);
    this.resize();
    this.renderer.setAnimationLoop(() => this.frame());
  }

  resize() {
    const el = this.canvas.parentElement;
    const w = el.clientWidth, h = el.clientHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / Math.max(h, 1);
    this.camera.updateProjectionMatrix();
  }

  frame() {
    const dt = this.clock.getDelta();
    if (this.windOn) wind.uTime.value += dt;
    if (this.mixer && this.animalsOn !== false) { this.mixer.update(dt); this.animTime = this.mixer.time; }
    this.sway();
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  sway() {
    if (this.animals) for (const g of this.animals) swayAnimal(g, this.animTime || 0, this.tree.position);
  }

  // The server sends textures the viewer already has as 1x1 placeholders; swap the cached
  // ones back in by content key (report.textures maps image name -> key).
  useTextureCache(parser, keys) {
    const json = parser.json;
    const keyOf = (tex) => {
      const a = tex && parser.associations.get(tex);
      if (!a || a.textures === undefined) return null;
      const img = json.images[json.textures[a.textures].source];
      return keys[img && img.name] || null;
    };
    const swap = (m) => {
      for (const slot of ['map', 'normalMap', 'aoMap']) {
        const tex = m[slot];
        const key = keyOf(tex);
        if (!key) continue;
        if (this.texCache.has(key)) {
          if (tex !== this.texCache.get(key)) tex.dispose();
          m[slot] = this.texCache.get(key);
        } else {
          this.texCache.set(key, tex);
        }
      }
    };
    return swap;
  }

  async load(buffer, refit, keys = {}) {
    const gltf = await this.loader.parseAsync(buffer, '');
    const parser = gltf.parser;
    const swap = this.useTextureCache(parser, keys);
    const mats = parser.json.materials || [];
    const lowerIndex = mats.findIndex((m) => /_BarkLower$/.test(m.name || ''));
    const lower = lowerIndex >= 0 ? await parser.getDependency('material', lowerIndex) : null;
    if (lower) swap(lower);
    // stones: no triangle uses the moss material, the stone's shader reads its images
    const feltIndex = mats.some((m) => m.extras && m.extras.tb_stone) ? mats.findIndex((m) => /_Moss$/.test(m.name || '')) : -1;
    const felt = feltIndex >= 0 ? await parser.getDependency('material', feltIndex) : null;
    if (felt) swap(felt);

    const root = gltf.scene;
    root.traverse((o) => {
      if (!o.isMesh) return;
      o.castShadow = true;
      o.receiveShadow = true;
      o.frustumCulled = false; // wind moves vertices outside the rest-pose bounds
      const m = o.material;
      swap(m);
      if (m.userData.tb_animal) {
        // squirrels and birds: skinned, played by the mixer below, no wind
        o.userData.tbAnimal = true;
        if (m.alphaTest) {
          // fur and feathers: soft edges, the coat's own normals on both sides, a little light through them
          m.transparent = false; m.side = THREE.DoubleSide; m.shadowSide = THREE.DoubleSide;
          m.alphaToCoverage = true;
          if (m.map) m.map.anisotropy = 8;
          m.onBeforeCompile = (sh) => {
            sh.fragmentShader = sh.fragmentShader
              .replace('#include <normal_fragment_begin>',
                THREE.ShaderChunk.normal_fragment_begin.replace('gl_FrontFacing ? 1.0 : - 1.0', '1.0'))
              .replace('#include <lights_fragment_end>',
                '#include <lights_fragment_end>\nreflectedLight.indirectDiffuse += diffuseColor.rgb * 0.06;');
          };
          m.customProgramCacheKey = () => 'tbFur';
        }
        return;
      }
      if (m.userData.tb_stone) {
        patchStone(m, felt);
        o.customDepthMaterial = windDepthMaterial(null);
        return;
      }
      // moss is cards with cut-out fronds, lit like leaves
      const isMoss = /_MossFuzz$/.test(m.name || '');
      const isLeaf = /_Leaves$/.test(m.name || '') || isMoss;
      if (isLeaf) {
        m.alphaTest = 0.5;
        m.transparent = false;
        if (m.userData.tb_feather) {
          // long thin needles: at a distance they blur into a half transparent brush. A hard cut-out
          // would turn that into a solid leaf shape; this lets the sky through in proportion instead
          // (alphaTest is only used for the shadows then, see patchMaterial)
          m.alphaToCoverage = true;
        }
        m.side = THREE.DoubleSide;
        m.shadowSide = THREE.DoubleSide;
      }
      if (isLeaf) {
        if (!m.userData.tb_translucent && !isMoss) {
          // older trees: cheap stand-in for light shining through thin leaves
          m.emissiveMap = m.map;
          m.emissive = new THREE.Color(0.16, 0.19, 0.1);
        }
      }
      // the moss mat keeps the plain look: no second bark, no untiling
      const isMat = /_Moss$/.test(m.name || '');
      patchMaterial(m, isLeaf || isMat ? null : lower, isLeaf || isMat);
      o.customDepthMaterial = windDepthMaterial(isLeaf ? m.map : null);
    });

    if (this.tree) this.dispose(this.tree);
    // forget textures this tree no longer uses (e.g. after changing the bark)
    const live = new Set(Object.values(keys));
    for (const [k, t] of this.texCache) if (!live.has(k)) { t.dispose(); this.texCache.delete(k); }
    this.tree = root;
    if (!(this.drag && this.drag.prune)) this.clearPruneMarks();
    this.scene.add(root);
    // the animals' loop keeps its time when the tree is rebuilt
    this.mixer = null;
    this.animals = [];
    const riders = [];
    root.traverse((o) => { if (o.userData.tb_wind) riders.push(o); });
    for (const o of riders) {
      const g = new THREE.Group();
      g.userData.data = JSON.parse(o.userData.tb_wind);
      o.parent.add(g);
      g.add(o);
      this.animals.push(g);
    }
    if (gltf.animations && gltf.animations.length) {
      this.mixer = new THREE.AnimationMixer(root);
      for (const clip of gltf.animations) this.mixer.clipAction(clip).play();
      this.mixer.setTime(this.animTime || 0);
    }
    if (this.skel) this.skel.visible = false;
    this.lodNodes = [];
    root.traverse((o) => { const m = /_LOD(\d+)$/.exec(o.name || ''); if (m && !o.isMesh) this.lodNodes[+m[1]] = o; });
    if (!this.lodNodes.length) root.traverse((o) => { const m = /_LOD(\d+)$/.exec(o.name || ''); if (m) this.lodNodes[+m[1]] = o; });
    this.setWire(this.wire);
    this.setLod(this.lod, refit);
  }

  materials(re) {
    const out = new Set();
    if (this.tree) this.tree.traverse((o) => { if (o.isMesh && re.test(o.material.name || '')) out.add(o.material); });
    return [...out];
  }

  // Instant preview of a slider that needs no new geometry. Returns true when handled here;
  // baked = the params the shown tree was generated with.
  instant(path, params, baked) {
    const lin = (c) => (c || [1, 1, 1]).map((x) => Math.pow(Math.max(x, 1e-4), 2.2));
    if (path === 'leaves.color_var' || path === 'leaves.yellow_var') {
      const cv = params.leaves.color_var || 0, yv = params.leaves.yellow_var || 0;
      for (const m of this.materials(/_Leaves$/)) {
        const had = !!(m.userData.tb_color_var || m.userData.tb_yellow_var);
        m.userData.tb_color_var = cv;
        m.userData.tb_yellow_var = yv;
        const sh = m.userData.tbShader;
        if (sh && had && (cv || yv)) { sh.uniforms.uColorVar.value = cv; sh.uniforms.uYellowVar.value = yv; } else m.needsUpdate = true;
      }
      return true;
    }
    // shade colours and light through the leaves: uniforms while dragging, rebuilt on release
    const live = { 'leaves.shade_var': 'uShadeVar', 'leaves.translucent': 'uTranslucent' }[path];
    if (live) {
      for (const m of this.materials(/_Leaves$/)) {
        const sh = m.userData.tbShader, v = params.leaves[path.split('.')[1]] || 0;
        if (!sh || !sh.uniforms[live]) return false;
        sh.uniforms[live].value = v;
        if (live === 'uShadeVar') sh.uniforms.uShade.value = v ? 1 : 0;
      }
      return true;
    }
    for (const [key, re] of [['leaves.color', /_Leaves$/], ['bark.color', /_Bark$/]]) {
      if (path !== key) continue;
      const part = key.split('.')[0];
      const now = lin((params[part] || {}).color), was = lin(((baked || {})[part] || {}).color);
      for (const m of this.materials(re)) m.color.setRGB(now[0] / was[0], now[1] / was[1], now[2] / was[2]);
      return true;
    }
    return false;
  }

  bounds(obj) {
    const box = new THREE.Box3();
    obj.updateMatrixWorld(true);
    // the tree only: a bird out on its flight should not move the camera
    obj.traverse((o) => { if (o.isMesh && !o.userData.tbAnimal) box.expandByObject(o); });
    if (box.isEmpty()) box.setFromObject(obj);
    return box;
  }

  setLod(lod, refit) {
    this.lod = lod;
    if (!this.tree) return;
    const nodes = this.lodNodes.filter(Boolean);
    // the preview may hold only some LODs; keep showing what is there until the new one arrives
    if (lod !== 'all' && !this.lodNodes[+lod]) return;
    nodes.forEach((n) => { n.visible = true; n.position.set(0, 0, 0); });
    const b0 = this.bounds(nodes[0] || this.tree);
    const width = Math.max(b0.max.x - b0.min.x, b0.max.z - b0.min.z);
    if (lod === 'all') {
      nodes.forEach((n, i) => { n.position.x = (i - (nodes.length - 1) / 2) * width * 1.05; });
    } else {
      this.lodNodes.forEach((n, i) => { if (n) n.visible = String(i) === lod; });
    }
    const box = this.bounds(this.tree);
    this.person.position.x = lod === 'all' ? box.max.x + 1.5 : width < 2.5 ? width * 0.5 + 0.5 : Math.max(2, width * 0.5 + 1.5);
    this.person.position.y = 0;
    // shadow camera covers the visible trees
    const size = box.getSize(new THREE.Vector3());
    const big = Math.max(size.x, size.y, size.z);
    const ext = big * 0.75 + Math.min(4, big * 0.5 + 0.05);
    const cam = this.sun.shadow.camera;
    cam.left = -ext; cam.right = ext; cam.top = ext; cam.bottom = -ext; cam.near = 0.5; cam.far = 200;
    cam.updateProjectionMatrix();
    // shadow offsets and the near plane follow the size, so a 3 cm berry still looks right
    this.sun.shadow.normalBias = 0.03 * Math.min(1, big / 10);
    this.sun.shadow.bias = big < 2 ? -0.00005 : -0.0004;
    this.fineGrid.visible = big < 2.5;
    this.camera.near = Math.max(0.002, Math.min(0.1, big / 100));
    this.camera.updateProjectionMatrix();
    if (refit) this.fit(box);
  }

  fit(box) {
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const fov = THREE.MathUtils.degToRad(this.camera.fov);
    const fitH = size.y / 2 / Math.tan(fov / 2);
    const fitW = Math.max(size.x, size.z) / 2 / Math.tan(fov / 2) / this.camera.aspect;
    const dist = Math.max(fitH, fitW) * 1.15 + Math.max(size.x, size.z) / 2;
    this.controls.target.set(center.x, size.y * 0.48, center.z);
    const dir = new THREE.Vector3(0.15, 0.12, 1).normalize();
    this.camera.position.copy(this.controls.target).addScaledVector(dir, dist);
    this.controls.update();
  }

  eyeLevel() {
    // eye height (1.7 m), standing so both the figure and the whole tree are in view
    if (!this.tree) return;
    const box = this.bounds(this.tree);
    const size = box.getSize(new THREE.Vector3());
    const p = this.person.position;
    const fov = THREE.MathUtils.degToRad(this.camera.fov);
    const dist = Math.max(size.y / Math.tan(fov / 2) * 0.62, Math.max(size.x, size.z) * 0.75 + 6);
    this.controls.target.set(p.x * 0.25, size.y * 0.42, 0);
    this.camera.position.set(p.x * 0.6, 1.7, dist);
    this.controls.update();
  }

  // ---------------------------------------------------------------- shaping brush
  // Works like a sculpt brush in Blender: the brush is a circle of fixed size on the screen
  // (brushPx), so it covers more of the model when you zoom out. Press on the model and drag;
  // everything within the circle (measured at the depth you pressed) follows, fading out
  // smoothly towards the edge. F + move the mouse resizes the circle (click or Enter to keep,
  // Esc or right click to cancel); [ and ] shrink and grow it. The preview moves the vertices
  // here; on release the stroke goes to onStroke (model space, Z up) and the server rebuilds
  // every LOD with it.
  initSculpt(canvas) {
    this.sculptOn = false;
    this.brushPx = 60;
    this.mossOn = false;
    this.mossPx = 50;
    this.mossErase = false;
    this.brushRadius = 0.015;   // world radius of the current stroke, set when it starts
    this.brushMode = 'grab';
    this.brushStrength = 0.5;
    this.brushPart = '';     // '' = everything, or 'fruit' / 'leaves' / 'stem'
    this.onStroke = null;
    this.onBrushPx = null;
    // pruning shears (trees): same screen circle, cuts go to onPrune
    this.pruneOn = false;
    this.prunePx = 40;
    this.pruneMode = 'cut';
    this.pruneStem = false;
    this.onPrune = null;
    this.pruneMarks = new THREE.Group();
    this.scene.add(this.pruneMarks);
    this.raycaster = new THREE.Raycaster();
    const host = canvas.parentElement;
    this.host = host;
    // the brush: a circle drawn over the view, like Blender's
    this.cursor = document.createElement('div');
    Object.assign(this.cursor.style, {
      position: 'absolute', pointerEvents: 'none', border: '1.5px solid rgba(255, 220, 140, 0.95)',
      borderRadius: '50%', boxShadow: '0 0 0 1px rgba(0, 0, 0, 0.35)', display: 'none', zIndex: 5,
    });
    host.appendChild(this.cursor);
    this.mouse = null;
    this.resizing = null;
    this.drag = null;
    // capture phase, so the camera controls never see a press that starts a stroke
    host.addEventListener('pointerdown', (e) => this.sculptDown(e), true);
    host.addEventListener('pointermove', (e) => this.sculptMove(e));
    host.addEventListener('pointerleave', () => { if (!this.drag && !this.resizing) this.cursor.style.display = 'none'; });
    window.addEventListener('pointerup', (e) => this.sculptUp(e));
    window.addEventListener('keydown', (e) => this.sculptKey(e));
  }

  // place the circle (px radius) around a point given in page coordinates
  drawCursor(x, y, px) {
    const rect = this.host.getBoundingClientRect();
    Object.assign(this.cursor.style, {
      display: 'block', left: `${x - rect.left - px}px`, top: `${y - rect.top - px}px`,
      width: `${2 * px}px`, height: `${2 * px}px`,
    });
  }

  worldPerPx(point) {
    const h = this.canvas.clientHeight || 1;
    return this.camera.position.distanceTo(point) * 2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2) / h;
  }

  setBrushPx(px) {
    this.brushPx = Math.max(3, Math.min(600, Math.round(px)));
    if (this.onBrushPx) this.onBrushPx(this.brushPx);
  }

  sculptKey(e) {
    const el = document.activeElement;
    const typing = el && (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && /text|number|search/.test(el.type)));
    if (!(this.sculptOn || this.pruneOn || this.mossOn) || typing) return;
    const R = this.resizing;
    if (R) {
      if (e.key === 'Escape') { this.setBrushPx(R.px0); this.endResize(); }
      else if (e.key === 'Enter') this.endResize();
      e.preventDefault();
      return;
    }
    if (e.key === '[' || e.key === ']') {
      this.setBrushPx(this.brushPx * (e.key === ']' ? 1.15 : 1 / 1.15));
      if (this.mouse) this.drawCursor(this.mouse.x, this.mouse.y, this.brushPx);
    } else if ((e.key === 'f' || e.key === 'F') && !e.ctrlKey && !e.metaKey && this.mouse && !this.drag) {
      // like Blender: the circle stays where it is and follows the mouse distance
      const m = this.mouse;
      this.resizing = { cx: m.x - this.brushPx, cy: m.y, px0: this.brushPx };
      this.controls.enabled = false;
      this.drawCursor(this.resizing.cx, this.resizing.cy, this.brushPx);
      e.preventDefault();
    }
  }

  endResize() {
    this.resizing = null;
    this.controls.enabled = true;
    if (this.mouse) this.drawCursor(this.mouse.x, this.mouse.y, this.brushPx);
  }

  setSculpt(on) {
    this.sculptOn = on;
    if (!on) { this.cursor.style.display = 'none'; if (this.resizing) this.endResize(); }
  }

  setPrune(on) {
    this.pruneOn = on;
    this.cursor.style.borderColor = on ? 'rgba(255, 90, 70, 0.95)' : 'rgba(255, 220, 140, 0.95)';
    if (on) { this.brushPx = this.prunePx; this.sculptOn = false; this.mossOn = false; }
    if (!on) { this.cursor.style.display = 'none'; if (this.resizing) this.endResize(); this.clearPruneMarks(); }
  }

  // the moss brush paints along the surface the way the shears cut along it
  setMoss(on) {
    this.mossOn = on;
    this.cursor.style.borderColor = on ? 'rgba(120, 210, 80, 0.95)' : 'rgba(255, 220, 140, 0.95)';
    if (on) { this.brushPx = this.mossPx; this.sculptOn = false; this.pruneOn = false; }
    if (!on) { this.cursor.style.display = 'none'; if (this.resizing) this.endResize(); this.clearPruneMarks(); }
  }

  clearPruneMarks() {
    for (const m of [...this.pruneMarks.children]) { this.pruneMarks.remove(m); m.geometry.dispose(); }
  }

  // a red ball where the shears cut, until the cut tree comes back from the server
  addPruneMark(p, r) {
    if (!this.pruneMat) this.pruneMat = new THREE.MeshBasicMaterial({ color: 0xff3b2f, transparent: true, opacity: 0.35, depthWrite: false });
    const m = new THREE.Mesh(new THREE.SphereGeometry(r, 16, 10), this.pruneMat);
    if (this.mossOn) {
      if (!this.mossMat) this.mossMat = new THREE.MeshBasicMaterial({ color: 0x6fd13a, transparent: true, opacity: 0.18, depthWrite: false });
      m.material = this.mossMat;
    }
    m.position.copy(p);
    this.pruneMarks.add(m);
  }

  pruneDown(e) {
    const hit = this.pick(e);
    if (!hit) return;  // empty space: the camera turns as usual
    this.controls.enabled = false;
    this.clearPruneMarks();
    const r = this.brushPx * this.worldPerPx(hit.point);
    const view = new THREE.Vector3();
    this.camera.getWorldDirection(view);
    this.drag = { prune: true, r, path: [hit.point.clone()], plane: new THREE.Plane().setFromNormalAndCoplanarPoint(view.negate(), hit.point) };
    this.addPruneMark(hit.point, r);
  }

  pruneMove(e) {
    // along the branches under the mouse; over open air at the depth where the cut started
    const D = this.drag;
    const hit = this.pick(e);
    let p = hit ? hit.point.clone() : null;
    if (!p) {
      const rect = this.canvas.getBoundingClientRect();
      const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
      this.raycaster.setFromCamera(ndc, this.camera);
      p = new THREE.Vector3();
      if (!this.raycaster.ray.intersectPlane(D.plane, p)) return;
    }
    const last = D.path[D.path.length - 1];
    const step = D.r * 0.5;
    const n = Math.min(Math.floor(p.distanceTo(last) / step), 600 - D.path.length);
    for (let k = 1; k <= n; k++) {      // even spacing, so a quick drag leaves no gaps
      const q = last.clone().lerp(p, k / n);
      D.path.push(q);
      this.addPruneMark(q, D.r);
    }
  }

  pruneUp() {
    const D = this.drag;
    this.drag = null;
    this.controls.enabled = true;
    if (this.mossOn) {
      // glTF is Y up: model (x, y, z) = (X, -Z, Y)
      const up = (v) => [v.x, -v.z, v.y].map((x) => Math.round(x * 1e3) / 1e3);
      if (this.onMoss) this.onMoss({ r: Math.round(D.r * 1e3) / 1e3, p: D.path.map(up), s: this.mossErase ? -1 : 1 });
      return;
    }
    if (!this.onPrune) return;
    // glTF is Y up: model (x, y, z) = (X, -Z, Y)
    const z = (v) => [v.x, -v.z, v.y].map((x) => Math.round(x * 1e4) / 1e4);
    const st = { m: this.pruneMode, r: Math.round(D.r * 1e4) / 1e4, p: D.path.map(z) };
    if (this.pruneStem) st.stem = true;
    this.onPrune(st);
  }

  visibleMeshes() {
    const out = [];
    if (!this.tree) return out;
    const vis = (o) => { for (let x = o; x; x = x.parent) if (!x.visible) return false; return true; };
    // materials are named <plant>_Fruit, _Leaves, _Stem: shape only the chosen part
    const part = this.brushPart && !this.pruneOn && !this.mossOn ? '_' + this.brushPart[0].toUpperCase() + this.brushPart.slice(1) : '';
    // moss goes on wood: the brush looks straight through the leaves
    const mine = (o) => (this.mossOn ? /_(Bark|Stone|Moss|MossFuzz)$/.test((o.material && o.material.name) || '')
      : !part || ((o.material && o.material.name) || '').endsWith(part));
    this.tree.traverse((o) => { if (o.isMesh && !o.userData.tbAnimal && vis(o) && mine(o)) out.push(o); });
    return out;
  }

  pick(e) {
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    const hits = this.raycaster.intersectObjects(this.visibleMeshes(), false);
    return hits[0] || null;
  }

  sculptDown(e) {
    if (!this.sculptOn && !this.pruneOn && !this.mossOn) return;
    if (this.resizing) {   // click ends the resize (right click cancels)
      if (e.button === 2) this.setBrushPx(this.resizing.px0);
      this.endResize();
      e.stopPropagation();
      e.preventDefault();
      return;
    }
    if (this.pruneOn && this.lod === 'all' && e.button === 0 && e.target === this.canvas && this.onPruneHint) this.onPruneHint();
    if (e.button !== 0 || this.lod === 'all' || e.target !== this.canvas) return;
    if (this.pruneOn || this.mossOn) { this.pruneDown(e); return; }
    const hit = this.pick(e);
    if (!hit) return;  // empty space: the camera turns as usual
    this.controls.enabled = false;
    // the screen circle measured at the depth of the surface under it
    this.brushRadius = this.brushPx * this.worldPerPx(hit.point);
    const n = hit.face ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld) : new THREE.Vector3(0, 1, 0);
    if (n.dot(this.raycaster.ray.direction) > 0) n.negate();
    const view = new THREE.Vector3();
    this.camera.getWorldDirection(view);
    this.drag = {
      c: hit.point.clone(), n, y0: e.clientY, d: new THREE.Vector3(), path: [hit.point.clone()],
      plane: new THREE.Plane().setFromNormalAndCoplanarPoint(view.negate(), hit.point),
      meshes: this.visibleMeshes().map((m) => ({ m, orig: m.geometry.attributes.position.array.slice() })),
    };
  }

  sculptMove(e) {
    if (!this.sculptOn && !this.pruneOn && !this.mossOn) return;
    this.mouse = { x: e.clientX, y: e.clientY };
    if (this.resizing) {
      const R = this.resizing;
      this.setBrushPx(Math.hypot(e.clientX - R.cx, e.clientY - R.cy));
      this.drawCursor(R.cx, R.cy, this.brushPx);
      return;
    }
    if (this.lod === 'all') { this.cursor.style.display = 'none'; return; }
    this.drawCursor(e.clientX, e.clientY, this.brushPx);
    if (!this.drag) return;
    if (this.drag.prune) { this.pruneMove(e); return; }
    const D = this.drag;
    if (this.brushMode === 'relax') {
      // relax paints: collect dabs along the surface; the server smooths when you let go
      const hit = this.pick(e);
      if (hit && hit.point.distanceTo(D.path[D.path.length - 1]) > this.brushRadius * 0.25 && D.path.length < 400) {
        D.path.push(hit.point.clone());
      }
      return;
    }
    if (this.brushMode === 'normal') {
      // drag up pushes out along the surface, down presses in
      D.d.copy(D.n).multiplyScalar((D.y0 - e.clientY) * this.worldPerPx(D.c) * 0.5);
    } else {
      const rect = this.canvas.getBoundingClientRect();
      const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
      this.raycaster.setFromCamera(ndc, this.camera);
      const p = new THREE.Vector3();
      if (this.raycaster.ray.intersectPlane(D.plane, p)) D.d.subVectors(p, D.c);
    }
    const r = this.brushRadius;
    for (const { m, orig } of D.meshes) {
      const inv = new THREE.Matrix4().copy(m.matrixWorld).invert();
      const c = D.c.clone().applyMatrix4(inv);
      const d = D.c.clone().add(D.d).applyMatrix4(inv).sub(c);
      const pos = m.geometry.attributes.position;
      const a = pos.array;
      for (let i = 0; i < a.length; i += 3) {
        const dx = orig[i] - c.x, dy = orig[i + 1] - c.y, dz = orig[i + 2] - c.z;
        const q = 1 - (dx * dx + dy * dy + dz * dz) / (r * r);
        const f = q > 0 ? q * q : 0;
        a[i] = orig[i] + f * d.x; a[i + 1] = orig[i + 1] + f * d.y; a[i + 2] = orig[i + 2] + f * d.z;
      }
      pos.needsUpdate = true;
    }
  }

  sculptUp() {
    if (!this.drag) return;
    if (this.drag.prune) { this.pruneUp(); return; }
    const D = this.drag;
    this.drag = null;
    this.controls.enabled = true;
    if (!this.onStroke) return;
    // glTF is Y up: model (x, y, z) = (X, -Z, Y)
    const z = (v) => [v.x, -v.z, v.y].map((x) => Math.round(x * 1e6) / 1e6);
    const st = { r: Math.round(this.brushRadius * 1e5) / 1e5 };
    if (this.brushMode === 'relax') Object.assign(st, { t: 'relax', s: this.brushStrength, path: D.path.map(z) });
    else if (D.d.lengthSq() < 1e-12) return;
    else Object.assign(st, { c: z(D.c), d: z(D.d) });
    if (this.brushPart) st.p = this.brushPart;
    this.onStroke(st);
  }

  // Spline view: the branch centre lines, shown instead of the mesh while a branch slider is
  // dragged (much quicker to build and draw). Buffer layout from treebuilder.skeleton_lines.
  showSkeleton(buf) {
    const [np, nb] = new Uint32Array(buf, 0, 2);
    const pos = new Float32Array(buf, 8, np * 3);
    const rad = new Float32Array(buf, 8 + np * 12, np);
    const cnt = new Uint32Array(buf, 8 + np * 16, nb);
    const lvl = new Uint8Array(buf, 8 + np * 16 + nb * 4, nb);
    // trunk and main limbs as solid 6-sided tubes (shows their thickness), the rest as lines
    const SIDES = 6, pal = [[0.42, 0.27, 0.15], [0.12, 0.3, 0.08]];
    const tv = [], tn = [], ti = [], lp = [], lc = [];
    const t = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3(), up = new THREE.Vector3();
    let start = 0;
    for (let k = 0; k < nb; k++) {
      const n = cnt[k], tube = lvl[k] <= 1;
      if (tube) {
        const base = tv.length / 3;
        for (let i = 0; i < n; i++) {
          const p = start + i, q0 = start + Math.max(i - 1, 0), q1 = start + Math.min(i + 1, n - 1);
          t.set(pos[q1 * 3] - pos[q0 * 3], pos[q1 * 3 + 1] - pos[q0 * 3 + 1], pos[q1 * 3 + 2] - pos[q0 * 3 + 2]).normalize();
          up.set(0, 1, 0); if (Math.abs(t.y) > 0.9) up.set(1, 0, 0);
          a.crossVectors(t, up).normalize(); b.crossVectors(t, a);
          for (let s = 0; s < SIDES; s++) {
            const ang = (s / SIDES) * Math.PI * 2, c = Math.cos(ang), sn = Math.sin(ang);
            const nx = a.x * c + b.x * sn, ny = a.y * c + b.y * sn, nz = a.z * c + b.z * sn;
            tv.push(pos[p * 3] + nx * rad[p], pos[p * 3 + 1] + ny * rad[p], pos[p * 3 + 2] + nz * rad[p]);
            tn.push(nx, ny, nz);
          }
          if (i > 0) {
            const r0 = base + (i - 1) * SIDES, r1 = base + i * SIDES;
            for (let s = 0; s < SIDES; s++) {
              const s1 = (s + 1) % SIDES;
              ti.push(r0 + s, r1 + s, r0 + s1, r0 + s1, r1 + s, r1 + s1);
            }
          }
        }
      } else {
        const col = lvl[k] === 2 ? pal[0] : pal[1];
        for (let i = start; i < start + n - 1; i++) {
          lp.push(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2], pos[i * 3 + 3], pos[i * 3 + 4], pos[i * 3 + 5]);
          lc.push(...col, ...col);
        }
      }
      start += n;
    }
    if (!this.skel) {
      this.skel = new THREE.Group();
      this.skelTube = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshLambertMaterial({ color: 0x6b4a2e }));
      this.skelTube.castShadow = true;
      this.skelLines = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ vertexColors: true }));
      this.skelTube.frustumCulled = this.skelLines.frustumCulled = false;
      this.skel.add(this.skelTube, this.skelLines);
      this.scene.add(this.skel);
    }
    const g1 = new THREE.BufferGeometry();
    g1.setAttribute('position', new THREE.Float32BufferAttribute(tv, 3));
    g1.setAttribute('normal', new THREE.Float32BufferAttribute(tn, 3));
    g1.setIndex(ti);
    const g2 = new THREE.BufferGeometry();
    g2.setAttribute('position', new THREE.Float32BufferAttribute(lp, 3));
    g2.setAttribute('color', new THREE.Float32BufferAttribute(lc, 3));
    this.skelTube.geometry.dispose(); this.skelTube.geometry = g1;
    this.skelLines.geometry.dispose(); this.skelLines.geometry = g2;
    this.skel.visible = true;
    if (this.tree) this.tree.visible = false;
  }

  hideSkeleton() {
    if (this.skel) this.skel.visible = false;
    if (this.tree) this.tree.visible = true;
  }

  // the Tron-like editor theme gets a dark scene with a glowing cyan floor grid
  setTheme(name) {
    const tron = name === 'tron';
    this.theme = name;
    this.applySky();
    this.ground.material.color.set(tron ? 0x050b12 : 0x55663a);
    for (const [g, c, op] of [[this.grid, 0x66764a, 0.35], [this.fineGrid, 0x748454, 0.3]]) {
      const col = g.geometry.attributes.color;
      const cc = new THREE.Color(tron ? 0x2ad8ff : c);
      for (let k = 0; k < col.count; k++) cc.toArray(col.array, k * 3);
      col.needsUpdate = true;
      g.material.opacity = tron ? 0.55 : op;
    }
  }

  // background: a vertical gradient (top of the screen -> horizon), or one flat colour
  setSky(prefs) {
    this.sky = { ...(this.sky || {}), ...prefs };
    this.applySky();
  }

  applySky() {
    const p = this.sky || { top: '#7fa6cf', bottom: '#dfe8ef', gradient: true };
    const [top, bottom] = this.theme === 'tron' ? ['#000207', '#08304a'] : [p.top, p.gradient ? p.bottom : p.top];
    if (!this.dome) {
      // a dome around the camera, so the light band stays on the horizon wherever you look
      this.dome = new THREE.Mesh(new THREE.SphereGeometry(500, 32, 24), new THREE.ShaderMaterial({
        side: THREE.BackSide, depthWrite: false, depthTest: false, fog: false, toneMapped: false,
        uniforms: { top: { value: new THREE.Color() }, bottom: { value: new THREE.Color() } },
        vertexShader: 'varying float vH; void main() { vH = normalize(position).y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        fragmentShader: 'uniform vec3 top, bottom; varying float vH; void main() { gl_FragColor = vec4(mix(bottom, top, pow(clamp(vH * 1.6, 0.0, 1.0), 0.55)), 1.0);\n#include <colorspace_fragment>\n}',
      }));
      this.dome.renderOrder = -10;
      this.dome.frustumCulled = false;
      this.dome.onBeforeRender = (r, sc, cam) => { this.dome.position.copy(cam.position); this.dome.updateMatrixWorld(); this.dome.modelViewMatrix.multiplyMatrices(cam.matrixWorldInverse, this.dome.matrixWorld); };
      this.scene.add(this.dome);
      this.scene.background = null;
    }
    this.dome.material.uniforms.top.value.set(top);
    this.dome.material.uniforms.bottom.value.set(bottom);
    this.scene.fog.color.set(bottom);
  }

  // sun: on/off, direction around the tree (degrees, 0 = +X like the wind) and height
  setSun(prefs) {
    const p = this.sunPrefs = { ...(this.sunPrefs || { on: true, az: -142, el: 53 }), ...prefs };
    const az = THREE.MathUtils.degToRad(p.az), el = THREE.MathUtils.degToRad(p.el);
    // Blender ground plane (x, y) -> three.js (x, -z), up is +y
    this.sun.position.set(Math.cos(az) * Math.cos(el) * 40, Math.sin(el) * 40, -Math.sin(az) * Math.cos(el) * 40);
    this.sun.visible = p.on;
    this.hemi.intensity = p.on ? 2.6 : 4.0;     // without the sun the sky lights it evenly
  }

  setWire(on) {
    this.wire = on;
    if (!this.tree) return;
    this.tree.traverse((o) => { if (o.isMesh) o.material.wireframe = on; });
  }

  dispose(obj) {
    this.scene.remove(obj);
    const cached = new Set(this.texCache.values());
    obj.traverse((o) => {
      if (!o.isMesh) return;
      o.geometry.dispose();
      for (const m of [o.material, o.customDepthMaterial]) {
        if (!m) continue;
        for (const k of ['map', 'normalMap']) if (m[k] && !cached.has(m[k])) m[k].dispose();
        m.dispose();
      }
    });
  }
}
