// ---- WGS-84 -> GCJ-02 ----
function outOfChina(lon, lat) {
  return lon < 72.004 || lon > 137.8347 || lat < 0.8293 || lat > 55.8271;
}
function _tLat(x, y) {
  let r = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  r += ((20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0) / 3.0;
  r += ((20.0 * Math.sin(y * Math.PI) + 40.0 * Math.sin((y / 3.0) * Math.PI)) * 2.0) / 3.0;
  r += ((160.0 * Math.sin((y / 12.0) * Math.PI) + 320 * Math.sin((y * Math.PI) / 30.0)) * 2.0) / 3.0;
  return r;
}
function _tLon(x, y) {
  let r = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  r += ((20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0) / 3.0;
  r += ((20.0 * Math.sin(x * Math.PI) + 40.0 * Math.sin((x / 3.0) * Math.PI)) * 2.0) / 3.0;
  r += ((150.0 * Math.sin((x / 12.0) * Math.PI) + 300.0 * Math.sin((x / 30.0) * Math.PI)) * 2.0) / 3.0;
  return r;
}
function wgsToGcj(lon, lat) {
  if (outOfChina(lon, lat)) return [lon, lat];
  const a = 6378245.0, ee = 0.00669342162296594323;
  let dLat = _tLat(lon - 105.0, lat - 35.0);
  let dLon = _tLon(lon - 105.0, lat - 35.0);
  const radLat = (lat / 180.0) * Math.PI;
  let magic = Math.sin(radLat);
  magic = 1 - ee * magic * magic;
  const sqrtMagic = Math.sqrt(magic);
  dLat = (dLat * 180.0) / (((a * (1 - ee)) / (magic * sqrtMagic)) * Math.PI);
  dLon = (dLon * 180.0) / ((a / sqrtMagic) * Math.cos(radLat) * Math.PI);
  return [lon + dLon, lat + dLat];
}
function wgsToMercY(lat) { return Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)); }
function mercYToWgs(my) { return (2 * Math.atan(Math.exp(my)) - Math.PI / 2) * (180 / Math.PI); }

const STORY_DESTS = {
  zgc: ["guomao", "wangjing", "xeqi", "hlg", "tongzhou"],
  guomao: ["zgc", "wangjing", "tongzhou", "yizhuang", "t3"],
  xidan: ["zgc", "guomao", "tty", "yizhuang", "bjw"],
  hlg: ["zgc", "wangjing", "guomao", "changping", "xidan"],
  tty: ["xidan", "guomao", "wangjing", "zgc", "t3"],
  tongzhou: ["guomao", "wangjing", "yizhuang", "t3", "zgc"]
};

let citiesIndex = null, citiesById = {}, manifest = null, originsById = {};
let landmarkMarkers = [], destMarkers = [];
let hintDismissed = false;

let state = {
  mode: "drive",
  cityId: "bj",
  cityFolder: "beijing",
  originId: "zgc",
  timeMin: 18 * 60,
  durMin: 60,
  renderDurMin: 60,
  compare03: true,
  refOpacity: 1.0,
  playingBreath: false,
  playingIntro: false
};

const imgCache = new Map();
let map = null, originMarker = null, glRenderer = null;

// ---- WebGL Overlay ----
function createWebGLOverlay(canvas) {
  const glOpts = { alpha: true, premultipliedAlpha: true, antialias: true };
  const gl = canvas.getContext("webgl", glOpts) || canvas.getContext("experimental-webgl", glOpts);
  if (!gl) {
    const noop = () => {};
    return {
      setBbox: noop,
      uploadPair: noop,
      uploadRef: noop,
      uploadRawField: noop,
      setRawParams: noop,
      setWalkPulse: noop,
      clear: noop,
      draw: noop
    };
  }
  const SUBDIV = 16;

  const vsSource = `
    attribute vec2 a_ndc;
    attribute vec2 a_uv;
    varying vec2 v_uv;
    void main() {
      v_uv = a_uv;
      gl_Position = vec4(a_ndc, 0.0, 1.0);
    }
  `;
  const fsSource = `
    precision highp float;
    uniform sampler2D u_tex;
    uniform sampler2D u_tex_b;
    uniform sampler2D u_tex_ref;
    uniform float u_blend;
    uniform float u_maxSec;
    uniform vec2 u_gridSize;
    uniform float u_secStep;
    uniform float u_paletteMode;
    uniform float u_zoom;
    uniform float u_isRush;
    uniform float u_showRef;
    uniform float u_refOpacity;
    uniform float u_hasMain;
    uniform float u_hasRef;
    uniform float u_walkPulse;
    varying vec2 v_uv;

    float decodeTexelRaw(sampler2D tex, vec2 ij) {
      vec2 uv = (ij + 0.5) / u_gridSize;
      float v = texture2D(tex, clamp(uv, 0.0, 1.0)).r * 255.0;
      return (v > 250.5) ? 65535.0 : v * u_secStep;
    }
    float decodeTexelSmooth(sampler2D tex, vec2 ij) {
      float s = decodeTexelRaw(tex, ij);
      return (s > 40000.0) ? (u_maxSec + 240.0) : s;
    }
    float sampleSecInterior(sampler2D tex, vec2 uv) {
      vec2 p = uv * u_gridSize - 0.5;
      vec2 i0 = floor(p);
      vec2 f = clamp(p - i0, 0.0, 1.0);
      float s00 = decodeTexelRaw(tex, i0);
      float s10 = decodeTexelRaw(tex, i0 + vec2(1.0, 0.0));
      float s01 = decodeTexelRaw(tex, i0 + vec2(0.0, 1.0));
      float s11 = decodeTexelRaw(tex, i0 + vec2(1.0, 1.0));
      float w00 = (s00 < 40000.0) ? (1.0 - f.x) * (1.0 - f.y) : 0.0;
      float w10 = (s10 < 40000.0) ? f.x * (1.0 - f.y) : 0.0;
      float w01 = (s01 < 40000.0) ? (1.0 - f.x) * f.y : 0.0;
      float w11 = (s11 < 40000.0) ? f.x * f.y : 0.0;
      float wsum = w00 + w10 + w01 + w11;
      if (wsum < 0.35) return 65535.0;
      return (s00 * w00 + s10 * w10 + s01 * w01 + s11 * w11) / wsum;
    }
    float sampleSecEdge1(sampler2D tex, vec2 uv) {
      vec2 p = uv * u_gridSize - 0.5;
      vec2 i0 = floor(p);
      vec2 f = clamp(p - i0, 0.0, 1.0);
      float s00 = decodeTexelSmooth(tex, i0);
      float s10 = decodeTexelSmooth(tex, i0 + vec2(1.0, 0.0));
      float s01 = decodeTexelSmooth(tex, i0 + vec2(0.0, 1.0));
      float s11 = decodeTexelSmooth(tex, i0 + vec2(1.0, 1.0));
      return mix(mix(s00, s10, f.x), mix(s01, s11, f.x), f.y);
    }
    float sampleSecEdge5(sampler2D tex, vec2 uv, float radiusTexels) {
      if (radiusTexels < 0.05) return sampleSecEdge1(tex, uv);
      vec2 o = vec2(radiusTexels) / u_gridSize;
      float c = sampleSecEdge1(tex, uv) * 4.0;
      float e = sampleSecEdge1(tex, uv + vec2( o.x, 0.0))
              + sampleSecEdge1(tex, uv + vec2(-o.x, 0.0))
              + sampleSecEdge1(tex, uv + vec2(0.0,  o.y))
              + sampleSecEdge1(tex, uv + vec2(0.0, -o.y));
      return (c + e) / 8.0;
    }
    float sampleSecEdgeLOD(sampler2D tex, vec2 uv, float radiusTexels) {
      if (u_paletteMode > 0.5) return sampleSecEdge5(tex, uv, radiusTexels);
      if (radiusTexels < 0.05) return sampleSecEdge1(tex, uv);
      vec2 o = vec2(radiusTexels) / u_gridSize;
      float c = sampleSecEdge1(tex, uv) * 4.0;
      float e = (sampleSecEdge1(tex, uv + vec2( o.x, 0.0)) +
                 sampleSecEdge1(tex, uv + vec2(-o.x, 0.0)) +
                 sampleSecEdge1(tex, uv + vec2(0.0,  o.y)) +
                 sampleSecEdge1(tex, uv + vec2(0.0, -o.y))) * 2.0;
      float d = (sampleSecEdge1(tex, uv + vec2( o.x,  o.y)) +
                 sampleSecEdge1(tex, uv + vec2(-o.x,  o.y)) +
                 sampleSecEdge1(tex, uv + vec2( o.x, -o.y)) +
                 sampleSecEdge1(tex, uv + vec2(-o.x, -o.y)));
      return (c + e + d) / 16.0;
    }
    vec3 paletteFree(float t) {
      vec3 c0 = vec3(0.996, 0.941, 0.541);
      vec3 c1 = vec3(0.220, 0.741, 0.973);
      vec3 c2 = vec3(0.145, 0.388, 0.922);
      vec3 c3 = vec3(0.090, 0.210, 0.520);
      if (t < 0.35) return mix(c0, c1, t / 0.35);
      if (t < 0.75) return mix(c1, c2, (t - 0.35) / 0.40);
      return mix(c2, c3, (t - 0.75) / 0.25);
    }
    vec3 paletteWalk(float t) {
      vec3 c0 = vec3(1.000, 0.860, 0.440);
      vec3 c1 = vec3(1.000, 0.720, 0.240);
      return mix(c0, c1, smoothstep(0.0, 1.0, t));
    }
    vec3 paletteMid(float t) {
      vec3 c0 = vec3(1.000, 0.965, 0.720);
      vec3 c1 = vec3(0.984, 0.749, 0.141);
      vec3 c2 = vec3(0.961, 0.620, 0.043);
      vec3 c3 = vec3(0.573, 0.251, 0.055);
      if (t < 0.35) return mix(c0, c1, t / 0.35);
      if (t < 0.75) return mix(c1, c2, (t - 0.35) / 0.40);
      return mix(c2, c3, (t - 0.75) / 0.25);
    }
    vec3 paletteRush(float t) {
      vec3 c0 = vec3(0.996, 0.941, 0.541);
      vec3 c1 = vec3(0.984, 0.573, 0.235);
      vec3 c2 = vec3(0.957, 0.247, 0.369);
      vec3 c3 = vec3(0.533, 0.075, 0.216);
      if (t < 0.35) return mix(c0, c1, t / 0.35);
      if (t < 0.75) return mix(c1, c2, (t - 0.35) / 0.40);
      return mix(c2, c3, (t - 0.75) / 0.25);
    }
    void main() {
      vec4 outColor = vec4(0.0);
      float zoomT = clamp((u_zoom - 9.5) / 3.5, 0.0, 1.0);
      float fineScale = (u_paletteMode > 1.5) ? 2.2 : ((u_paletteMode > 0.5) ? 2.8 : 1.0);
      float blurMask = mix(1.35, 0.20, zoomT) * fineScale;
      float scaleT = clamp(u_maxSec / 3600.0, 0.16, 1.25);
      float feather  = mix(55.0, 12.0, zoomT) * scaleT;
      float rimBand  = mix(95.0, 34.0, zoomT) * scaleT;

      if (u_showRef > 0.5 && u_hasRef > 0.5 && u_refOpacity > 0.01 && u_maxSec > 30.0) {
        float refSec = sampleSecEdgeLOD(u_tex_ref, v_uv, blurMask * 1.1);
        if (refSec <= u_maxSec + feather * 1.5) {
          float inRef = 1.0 - smoothstep(u_maxSec - feather, u_maxSec + feather, refSec);
          float edgeRef = smoothstep(u_maxSec - rimBand, u_maxSec - feather * 0.2, refSec) * inRef;
          vec3 refCol = vec3(0.22, 0.78, 0.98);
          float refAlpha = (inRef * 0.07 + edgeRef * mix(0.32, 0.60, zoomT)) * u_refOpacity;
          outColor = vec4(refCol * refAlpha, refAlpha);
        }
      }

      if (u_hasMain > 0.5 && u_maxSec > 30.0) {
        float secA = sampleSecEdgeLOD(u_tex, v_uv, blurMask);
        float secEdge = (u_blend > 0.001)
          ? mix(secA, sampleSecEdgeLOD(u_tex_b, v_uv, blurMask), u_blend)
          : secA;
        if (secEdge <= u_maxSec + feather * 1.5) {
          float mask = 1.0 - smoothstep(u_maxSec - feather, u_maxSec + feather, secEdge);
          if (u_paletteMode > 1.5) {
            float sA = sampleSecInterior(u_tex, v_uv);
            float secInt = (sA > 40000.0) ? secEdge : min(sA, secEdge);
            float normT = clamp(secInt / max(180.0, u_maxSec), 0.0, 1.0);
            vec3 baseCol = paletteWalk(normT);
            float pulse = clamp(u_walkPulse, 0.0, 1.0);
            float innerBand = mix(0.26, 0.12, zoomT) * u_maxSec;
            float innerRim = smoothstep(u_maxSec - innerBand, u_maxSec - feather * 0.10, secEdge) * mask;
            float rimCore = pow(innerRim, 1.5);
            vec3 glowCol = vec3(1.000, 0.960, 0.760);
            float fillA = mask * 0.39;
            float fillEmit = 1.24;
            float rimGlow = innerRim * mix(0.08, 0.44, pulse) + rimCore * mix(0.08, 0.62, pulse);
            vec3 premul = baseCol * (fillA * fillEmit) + glowCol * rimGlow;
            float totalA = clamp(fillA + rimGlow * 0.52, 0.0, 0.92);
            vec4 mainC = vec4(premul, totalA);
            outColor = mainC + outColor * (1.0 - mainC.a);
          } else {
            float sA = sampleSecInterior(u_tex, v_uv);
            float secInt;
            if (u_blend > 0.001) {
              float sB = sampleSecInterior(u_tex_b, v_uv);
              secInt = (sA > 40000.0 && sB > 40000.0) ? secEdge
                     : mix(min(sA, secEdge), min(sB, secEdge), u_blend);
            } else {
              secInt = (sA > 40000.0) ? secEdge : min(sA, secEdge);
            }
            float normT = clamp(secInt / max(180.0, u_maxSec), 0.0, 1.0);
            vec3 col;
            if (u_paletteMode > 0.5) {
              col = paletteFree(normT);
            } else {
              col = u_isRush < 0.5
                ? mix(paletteFree(normT), paletteMid(normT), u_isRush * 2.0)
                : mix(paletteMid(normT), paletteRush(normT), (u_isRush - 0.5) * 2.0);
            }
            float rim = smoothstep(u_maxSec - rimBand, u_maxSec - feather * 0.15, secEdge) * mask;
            col += vec3(0.24, 0.28, 0.32) * rim * mix(0.45, 0.95, zoomT);
            float alpha = mask * (0.54 - 0.14 * normT) + rim * mix(0.22, 0.44, zoomT);
            vec4 mainC = vec4(col * alpha, alpha);
            outColor = mainC + outColor * (1.0 - mainC.a);
          }
        }
      }

      if (outColor.a < 0.004) discard;
      gl_FragColor = outColor;
    }
  `;

  function compile(type, src) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    return s;
  }
  function makeTex() {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    return t;
  }

  const program = gl.createProgram();
  gl.attachShader(program, compile(gl.VERTEX_SHADER, vsSource));
  gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fsSource));
  gl.linkProgram(program);

  const vbo = gl.createBuffer(), ibo = gl.createBuffer();
  const texMain = makeTex(), texB = makeTex(), texRef = makeTex();
  let uploadedKeyA = "", uploadedKeyB = "", uploadedKeyRef = "";

  const idxArr = [];
  for (let j = 0; j < SUBDIV; j++) {
    for (let i = 0; i < SUBDIV; i++) {
      const a = j * (SUBDIV + 1) + i;
      idxArr.push(a, a + 1, a + SUBDIV + 1, a + 1, a + SUBDIV + 2, a + SUBDIV + 1);
    }
  }
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idxArr), gl.STATIC_DRAW);

  let meshGcj = [];
  const vertBuf = new Float32Array((SUBDIV + 1) * (SUBDIV + 1) * 4);
  let gridW = 384, gridH = 384, hasMain = false, hasRef = false;
  let rawMode = false, rawSecStep = 15.0, rawPalMode = 0.0, rawMaxSec = 2700.0, rawRush = 0.0, walkPulse = 0.5;

  function setBbox(bboxWgs, gW, gH, linearLat = false) {
    gridW = gW || 384;
    gridH = gH || gridW;
    const [minLon, minLat, maxLon, maxLat] = bboxWgs;
    const myMin = wgsToMercY(minLat), myMax = wgsToMercY(maxLat);
    meshGcj = [];
    for (let j = 0; j <= SUBDIV; j++) {
      const v = j / SUBDIV;
      const lat = linearLat
        ? (maxLat + v * (minLat - maxLat))
        : mercYToWgs(myMax + v * (myMin - myMax));
      for (let i = 0; i <= SUBDIV; i++) {
        const u = i / SUBDIV;
        meshGcj.push({ gcj: wgsToGcj(minLon + u * (maxLon - minLon), lat), u, v });
      }
    }
  }
  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    gl.viewport(0, 0, canvas.width, canvas.height);
  }
  function draw() {
    if (!map || !meshGcj.length || (!hasMain && !hasRef)) return;
    resize();
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const cw = canvas.clientWidth, ch = canvas.clientHeight;
    if (cw <= 0 || ch <= 0) return;

    for (let k = 0; k < meshGcj.length; k++) {
      const pt = map.lngLatToContainer(meshGcj[k].gcj);
      const base = k * 4;
      vertBuf[base] = (pt.x / cw) * 2.0 - 1.0;
      vertBuf[base + 1] = 1.0 - (pt.y / ch) * 2.0;
      vertBuf[base + 2] = meshGcj[k].u;
      vertBuf[base + 3] = meshGcj[k].v;
    }

    gl.useProgram(program);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, vertBuf, gl.DYNAMIC_DRAW);

    const aNdc = gl.getAttribLocation(program, "a_ndc");
    const aUv = gl.getAttribLocation(program, "a_uv");
    gl.enableVertexAttribArray(aNdc);
    gl.vertexAttribPointer(aNdc, 2, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(aUv);
    gl.vertexAttribPointer(aUv, 2, gl.FLOAT, false, 16, 8);

    const hFloat = (((state.timeMin % 1440) + 1440) % 1440) / 60.0;
    const h0 = Math.floor(hFloat) % 24, h1 = (h0 + 1) % 24, frac = hFloat - Math.floor(hFloat);
    const d0 = manifest ? manifest.diurnal_delay[h0] : 1.0;
    const d1 = manifest ? manifest.diurnal_delay[h1] : 1.0;
    const delay = d0 + (d1 - d0) * frac;
    const rushMix = Math.max(0, Math.min(1, (delay - 1.15) / 0.75));

    gl.uniform1f(gl.getUniformLocation(program, "u_blend"), rawMode ? 0.0 : frac);
    gl.uniform1f(gl.getUniformLocation(program, "u_maxSec"), rawMode ? rawMaxSec : state.renderDurMin * 60.0);
    gl.uniform2f(gl.getUniformLocation(program, "u_gridSize"), gridW, gridH);
    gl.uniform1f(gl.getUniformLocation(program, "u_secStep"), rawMode ? rawSecStep : 15.0);
    gl.uniform1f(gl.getUniformLocation(program, "u_paletteMode"), rawMode ? rawPalMode : 0.0);
    gl.uniform1f(gl.getUniformLocation(program, "u_zoom"), map.getZoom());
    gl.uniform1f(gl.getUniformLocation(program, "u_isRush"), rawMode ? rawRush : rushMix);
    gl.uniform1f(gl.getUniformLocation(program, "u_showRef"), (!rawMode && state.compare03 && Math.abs(hFloat - 3.0) > 0.06) ? 1.0 : 0.0);
    gl.uniform1f(gl.getUniformLocation(program, "u_refOpacity"), state.refOpacity);
    gl.uniform1f(gl.getUniformLocation(program, "u_hasMain"), hasMain ? 1.0 : 0.0);
    gl.uniform1f(gl.getUniformLocation(program, "u_hasRef"), (!rawMode && hasRef) ? 1.0 : 0.0);
    gl.uniform1f(gl.getUniformLocation(program, "u_walkPulse"), walkPulse);

    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, texMain);
    gl.uniform1i(gl.getUniformLocation(program, "u_tex"), 0);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, texRef);
    gl.uniform1i(gl.getUniformLocation(program, "u_tex_ref"), 1);
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, texB);
    gl.uniform1i(gl.getUniformLocation(program, "u_tex_b"), 2);

    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.drawElements(gl.TRIANGLES, idxArr.length, gl.UNSIGNED_SHORT, 0);
  }

  return {
    setBbox,
    uploadPair(keyA, imgA, keyB, imgB) {
      if (state.mode !== "drive") return;
      rawMode = false;
      if (keyA !== uploadedKeyA) {
        gl.bindTexture(gl.TEXTURE_2D, texMain);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, gridW, gridH, 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, imgA);
        uploadedKeyA = keyA;
      }
      if (keyB !== uploadedKeyB) {
        gl.bindTexture(gl.TEXTURE_2D, texB);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, gridW, gridH, 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, imgB);
        uploadedKeyB = keyB;
      }
      hasMain = true;
      draw();
    },
    uploadRef(keyRef, img) {
      if (keyRef !== uploadedKeyRef) {
        gl.bindTexture(gl.TEXTURE_2D, texRef);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, gridW, gridH, 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, img);
        uploadedKeyRef = keyRef;
      }
      hasRef = true;
      draw();
    },
    uploadRawField(bboxWgs, w, h, u8Data, secStep, palMode, maxSec, rushVal = 0.0) {
      setBbox(bboxWgs, w, h, true);
      rawMode = true;
      rawSecStep = secStep;
      rawPalMode = palMode;
      rawMaxSec = maxSec;
      rawRush = rushVal;
      uploadedKeyA = "";
      gl.bindTexture(gl.TEXTURE_2D, texMain);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, w, h, 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, u8Data);
      hasMain = true;
      draw();
    },
    setRawParams(maxSec, rushVal) {
      if (!rawMode) return;
      if (typeof maxSec === "number") rawMaxSec = maxSec;
      if (typeof rushVal === "number") rawRush = rushVal;
      draw();
    },
    setWalkPulse(v) {
      walkPulse = v;
      if (rawMode && rawPalMode > 1.5) draw();
    },
    clear() {
      hasMain = false;
      resize();
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    },
    draw
  };
}

// ---- Helpers ----
function fmtTimeMin(tMin) {
  const mTotal = ((Math.round(tMin) % 1440) + 1440) % 1440;
  return `${String(Math.floor(mTotal / 60)).padStart(2, "0")}:${String(mTotal % 60).padStart(2, "0")}`;
}
function timeStateText(hFloat) {
  if (hFloat < 6.0 || hFloat >= 22.5) return "深夜畅通";
  if (hFloat < 7.0) return "清晨渐起";
  if (hFloat < 10.0) return "早高峰";
  if (hFloat < 16.0) return "午后平峰";
  if (hFloat < 19.5) return "晚高峰";
  return "晚间回落";
}
const originPackPromises = new Map();
const originPackProgress = new Map();
function syncPinProgress(packKey, pct) {
  originPackProgress.set(packKey, pct);
  if (`${state.cityId}/${state.originId}` !== packKey) return;
  const pinEl = originMarker ? originMarker.getContent() : null;
  if (!pinEl) return;
  const clamped = Math.max(0.10, Math.min(1, pct));
  const dashOffset = (100.53 * (1 - clamped)).toFixed(2);
  const arc = pinEl.querySelector(".pin-prog-arc");
  const maskArc = pinEl.querySelector(".pin-prog-mask-arc");
  if (arc) arc.style.strokeDashoffset = dashOffset;
  if (maskArc) maskArc.style.strokeDashoffset = dashOffset;
}
function loadOriginPack(originId) {
  const cityId = state.cityId;
  const cityFolder = state.cityFolder;
  const packKey = `${cityId}/${originId}`;
  if (originPackPromises.has(packKey)) return originPackPromises.get(packKey);
  syncPinProgress(packKey, 0.12);
  const p = (async () => {
    const res = await fetch(`./data/${cityFolder}/fields/${originId}.bin`);
    if (!res.ok) throw new Error(`HTTP ${res.status} loading ${originId}.bin`);
    const total = Number(res.headers.get("content-length")) || 0;
    const ds = new DecompressionStream("gzip");
    let stream;
    if (res.body && typeof res.body.getReader === "function") {
      const reader = res.body.getReader();
      let loaded = 0;
      const tracked = new ReadableStream({
        async pull(controller) {
          const { done, value } = await reader.read();
          if (done) {
            syncPinProgress(packKey, 0.96);
            controller.close();
            return;
          }
          loaded += value.byteLength;
          const pct = total > 0
            ? Math.min(0.94, 0.12 + (loaded / total) * 0.82)
            : Math.min(0.92, 0.12 + (1 - Math.exp(-loaded / 310000)) * 0.80);
          syncPinProgress(packKey, pct);
          controller.enqueue(value);
        },
        cancel() { return reader.cancel(); }
      });
      stream = tracked.pipeThrough(ds);
    } else {
      stream = (await res.blob()).stream().pipeThrough(ds);
    }
    const ab = await new Response(stream).arrayBuffer();
    const bytes = new Uint8Array(ab);
    const gSize = (manifest && manifest.grid_size) || 384;
    const frameLen = gSize * gSize;
    for (let h = 1; h < 24; h++) {
      const off = h * frameLen;
      const prev = off - frameLen;
      for (let i = 0; i < frameLen; i++) {
        bytes[off + i] = (bytes[prev + i] + bytes[off + i]) & 0xff;
      }
    }
    for (let h = 0; h < 24; h++) {
      const hh = String(h).padStart(2, "0");
      imgCache.set(`${cityId}/${originId}_${hh}`, bytes.subarray(h * frameLen, (h + 1) * frameLen));
    }
    syncPinProgress(packKey, 1.0);
  })().catch((err) => {
    originPackPromises.delete(packKey);
    originPackProgress.delete(packKey);
    throw err;
  });
  originPackPromises.set(packKey, p);
  return p;
}
async function loadFieldImage(originId, hour) {
  const hh = String(hour).padStart(2, "0");
  const key = `${state.cityId}/${originId}_${hh}`;
  if (imgCache.has(key)) return imgCache.get(key);
  await loadOriginPack(originId);
  return imgCache.get(key);
}
function preloadOriginAll24(originId) {
  return loadOriginPack(originId).catch(() => null);
}
function getAreaAtHour(origin, hour, durMin) {
  const rings = origin.areas_24[hour];
  const xs = [0, 10, 20, 30, 40, 50, 60];
  const ys = [0, ...rings];
  for (let i = 1; i < xs.length; i++) {
    if (durMin <= xs[i]) {
      const f = (durMin - xs[i - 1]) / (xs[i] - xs[i - 1]);
      return ys[i - 1] + f * (ys[i] - ys[i - 1]);
    }
  }
  return rings[5];
}
function getAreaKm2(origin, timeMin, durMin) {
  const hFloat = (((timeMin % 1440) + 1440) % 1440) / 60.0;
  const h0 = Math.floor(hFloat) % 24, h1 = (h0 + 1) % 24, f = hFloat - Math.floor(hFloat);
  return getAreaAtHour(origin, h0, durMin) * (1 - f) + getAreaAtHour(origin, h1, durMin) * f;
}

// ---- Odometer-style rolling KPI digits ----
const Odometer = (() => {
  const root = document.getElementById("areaVal");
  let curStr = "";

  function build(str) {
    if (!root) return;
    const frag = document.createDocumentFragment();
    let digitIdx = 0;
    for (const ch of str) {
      if (ch >= "0" && ch <= "9") {
        const col = document.createElement("span");
        col.className = "odo-col";
        col.style.setProperty("--i", digitIdx++);
        const strip = document.createElement("span");
        strip.className = "odo-strip";
        for (let n = 0; n <= 9; n++) {
          const d = document.createElement("span");
          d.className = "odo-d";
          d.textContent = String(n);
          strip.appendChild(d);
        }
        strip.style.transition = "none";
        strip.style.transform = `translateY(${-Number(ch) * 10}%)`;
        col.appendChild(strip);
        frag.appendChild(col);
      } else {
        const sep = document.createElement("span");
        sep.className = "odo-sep";
        sep.textContent = ch;
        frag.appendChild(sep);
      }
    }
    root.textContent = "";
    root.appendChild(frag);
    root.classList.add("odo-ready");
    curStr = str;
    requestAnimationFrame(() => {
      root.querySelectorAll(".odo-strip").forEach(s => { s.style.transition = ""; });
    });
  }

  function set(value) {
    if (!root) return;
    const str = Math.round(value).toLocaleString("en-US");
    if (str === curStr) return;
    root.setAttribute("aria-label", `${str} 平方公里`);
    if (str.length !== curStr.length) { build(str); return; }
    let digitIdx = 0;
    const strips = root.querySelectorAll(".odo-strip");
    for (const ch of str) {
      if (ch >= "0" && ch <= "9") {
        const strip = strips[digitIdx++];
        if (strip) strip.style.transform = `translateY(${-Number(ch) * 10}%)`;
      }
    }
    curStr = str;
  }

  function fast(on) {
    if (!root) return;
    root.classList.toggle("odo-fast", !!on);
  }

  return { set, fast };
})();

// Timeline spans 0..23:55 (1435 minutes) across the track.
const TL_MAX_MIN = 1435;

function dismissHint() {
  if (hintDismissed) return;
  hintDismissed = true;
  document.getElementById("tlHint").classList.remove("show");
}

let curveYs = [];

// Catmull-Rom value at a fractional hour — matches the cubic bezier path below.
function curveYAt(hour) {
  const n = curveYs.length;
  if (!n) return 24;
  const t = Math.max(0, Math.min(23.9999, hour));
  const i = Math.floor(t), p = t - i;
  const y0 = curveYs[Math.max(0, i - 1)];
  const y1 = curveYs[Math.min(n - 1, i)];
  const y2 = curveYs[Math.min(n - 1, i + 1)];
  const y3 = curveYs[Math.min(n - 1, i + 2)];
  return 0.5 * (
    2 * y1 +
    (-y0 + y2) * p +
    (2 * y0 - 5 * y1 + 4 * y2 - y3) * p * p +
    (-y0 + 3 * y1 - 3 * y2 + y3) * p * p * p
  );
}

function updateCurveTracker(hFloat) {
  const g = document.getElementById("curveTracker");
  if (!g || !curveYs.length) return;
  const t = Math.max(0, Math.min(23.999, hFloat));
  const x = (t / 24) * 240;
  const y = curveYAt(t);
  // Undo the SVG's horizontal stretch so the glow dot stays a circle on screen.
  const svg = document.getElementById("areaCurveSvg");
  const sx = (svg && svg.clientWidth > 0) ? 240 / svg.clientWidth : 1;
  g.setAttribute("transform", `translate(${x.toFixed(2)},${y.toFixed(2)}) scale(${sx.toFixed(4)},1)`);
  g.setAttribute("opacity", "1");
}

function updateAreaCurveSvg() {
  const orig = originsById[state.originId];
  if (!orig) return;
  const vals = orig.areas_24.map(r => r[5]);
  const maxA = Math.max(...vals, 1);
  const ys = vals.map(v => 24 - (v / maxA) * 20);
  curveYs = ys.concat(ys[0]); // close the day: 24:00 equals 00:00
  const pts = curveYs.map((y, i) => [(i / 24) * 240, y]);
  let lineD = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] || pts[i];
    const p1 = pts[i], p2 = pts[i + 1];
    const p3 = pts[i + 2] || p2;
    const c1x = p1[0] + (p2[0] - p0[0]) / 6;
    const c1y = p1[1] + (p2[1] - p0[1]) / 6;
    const c2x = p2[0] - (p3[0] - p1[0]) / 6;
    const c2y = p2[1] - (p3[1] - p1[1]) / 6;
    lineD += ` C${c1x.toFixed(1)},${c1y.toFixed(1)} ${c2x.toFixed(1)},${c2y.toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`;
  }
  document.getElementById("curveLine").setAttribute("d", lineD);
  document.getElementById("curveGlow").setAttribute("d", lineD);
  document.getElementById("curveArea").setAttribute("d", `${lineD} L240,26 L0,26 Z`);
  const hFloat = (((state.timeMin % 1440) + 1440) % 1440) / 60.0;
  updateCurveTracker(hFloat);
}

function pickStoryDests(originId) {
  if (STORY_DESTS[originId]) return STORY_DESTS[originId].filter(id => originsById[id]);
  const orig = originsById[originId];
  return manifest.origins
    .filter(o => o.id !== originId && orig.to_landmarks[o.id])
    .sort((a, b) => Math.abs((orig.to_landmarks[a.id][3] ?? 99) - 28) - Math.abs((orig.to_landmarks[b.id][3] ?? 99) - 28))
    .slice(0, 4).map(o => o.id);
}

function updateDestTags() {
  if (!map || !manifest) return;
  if (destMarkers.length) { map.remove(destMarkers); destMarkers = []; }
  const orig = originsById[state.originId];
  if (!orig) return;
  const h0 = Math.floor((((state.timeMin % 1440) + 1440) % 1440) / 60.0) % 24;
  let lastDestTapTs = 0;
  pickStoryDests(state.originId).forEach(did => {
    const dest = originsById[did];
    const tNow = orig.to_landmarks[did] ? orig.to_landmarks[did][h0] : null;
    const outside = tNow === null || tNow > state.durMin;
    const valTxt = tNow !== null ? `${Math.round(tNow)}分钟` : ">60分钟";
    const el = document.createElement("div");
    el.className = `dest-tag ${outside ? "outside" : ""}`;
    el.innerHTML = `<div class="dest-tag-main">${dest.name}<span class="dt-val">${valTxt}</span></div>`;
    const pick = () => {
      const now = performance.now();
      if (now - lastDestTapTs < 250) return;
      lastDestTapTs = now;
      selectOrigin(did, true);
    };
    el.onclick = (ev) => { ev.stopPropagation(); pick(); };
    const mk = new AMap.Marker({
      position: wgsToGcj(dest.wgs[0], dest.wgs[1]),
      content: el, offset: new AMap.Pixel(10, -18), zIndex: 150
    });
    mk.on("click", pick);
    destMarkers.push(mk);
  });
  map.add(destMarkers);
}

function syncDurSlider(durVal) {
  const d = Math.max(0, Math.min(60, durVal));
  const lbl = document.getElementById("durValLabel");
  if (lbl) lbl.textContent = `${Math.round(d)} 分钟`;
  updateDurFill(d);
}
function updateDurFill(durVal = state.durMin) {
  const fill = document.getElementById("durFill");
  const thumb = document.getElementById("durThumb");
  const pct = Math.max(0, Math.min(100, (durVal / 60) * 100));
  if (fill) fill.style.width = `${pct}%`;
  if (thumb) thumb.style.left = `${pct}%`;
}

let lastTagHour = -1, lastTagOrigin = "";
async function refreshScene(flyToOrigin = false, skipUrl = false) {
  const orig = originsById[state.originId];
  if (!orig) return;

  const hFloat = (((state.timeMin % 1440) + 1440) % 1440) / 60.0;
  const h0 = Math.floor(hFloat) % 24, h1 = (h0 + 1) % 24, frac = hFloat - Math.floor(hFloat);
  const tStr = fmtTimeMin(state.timeMin);
  const stateTxt = timeStateText(hFloat);

  const delay = manifest.diurnal_delay[h0] * (1 - frac) + manifest.diurnal_delay[h1] * frac;
  const rushMix = Math.max(0, Math.min(1, (delay - 1.15) / 0.75));
  document.body.classList.toggle("is-rush", state.mode === "drive" && rushMix >= 0.5);
  if (state.mode !== "drive") {
    // 地铁 / 步行模式沿用统一冰川青蓝主色，不受驾车时段影响
    document.body.style.setProperty("--accent", "#38bdf8");
    document.body.style.setProperty("--accent-soft", "rgba(56, 189, 248, 0.20)");
  } else {
    // Sync UI --accent with WebGL 3-stage palette: cyan -> golden-amber -> coral-red
    let ar, ag, ab;
    if (rushMix <= 0.5) {
      const k = rushMix * 2;
      ar = Math.round(56 + (245 - 56) * k);
      ag = Math.round(189 + (158 - 189) * k);
      ab = Math.round(248 + (11 - 248) * k);
    } else {
      const k = (rushMix - 0.5) * 2;
      ar = Math.round(245 + (248 - 245) * k);
      ag = Math.round(158 + (104 - 158) * k);
      ab = Math.round(11 + (116 - 11) * k);
    }
    document.body.style.setProperty("--accent", `rgb(${ar},${ag},${ab})`);
    document.body.style.setProperty("--accent-soft", `rgba(${ar},${ag},${ab},0.20)`);
  }

  if (!skipUrl) {
    const params = new URLSearchParams();
    params.set("city", state.cityId);
    params.set("from", state.originId);
    params.set("t", tStr.replace(":", ""));
    params.set("d", String(Math.round(state.durMin)));
    if (!state.compare03) params.set("cmp", "0");
    if (state.mode !== "drive") params.set("mode", state.mode);
    history.replaceState(null, "", `?${params.toString()}`);
  }

  const gcjPos = wgsToGcj(orig.wgs[0], orig.wgs[1]);
  if (originMarker) originMarker.setPosition(gcjPos);
  if (flyToOrigin && map) map.panTo(gcjPos, 450);

  document.getElementById("cityNameText").textContent = manifest.city_name;
  document.getElementById("originNameText").textContent = orig.name;
  document.getElementById("heroClock").textContent = tStr;
  document.getElementById("heroDur").textContent = `${Math.round(state.durMin)} 分钟`;
  document.getElementById("heroState").textContent = stateTxt;

  // Clamp thumb visually inside [8%, 92%] so "18:00 出发" pill never clips track edges
  const rawPct = (state.timeMin / 1435) * 100;
  const pillPct = Math.max(8, Math.min(92, rawPct));
  document.getElementById("tlCursorLine").style.left = `${rawPct}%`;
  const thumb = document.getElementById("tlThumb");
  thumb.style.left = `${pillPct}%`;
  thumb.textContent = `${tStr} 出发`;
  document.getElementById("tlHint").style.left = `${pillPct}%`;
  document.getElementById("tlFill").style.width = `${rawPct}%`;
  updateCurveTracker(hFloat);

  syncDurSlider(state.durMin);
  document.querySelectorAll(".tl-tick").forEach(el => {
    el.classList.toggle("active", Math.abs(hFloat - Number(el.dataset.h)) < 0.8);
  });
  document.getElementById("btnCompare").classList.toggle("active", state.compare03);

  updateKpiNumbers();
  if (h0 !== lastTagHour || state.originId !== lastTagOrigin) {
    lastTagHour = h0;
    lastTagOrigin = state.originId;
    updateDestTags();
  }

  const reqOrigin = state.originId;
  const reqCity = state.cityId;
  const keyA = `${reqCity}/${reqOrigin}_${String(h0).padStart(2, "0")}`;
  const keyB = `${reqCity}/${reqOrigin}_${String(h1).padStart(2, "0")}`;
  const keyRef = `${reqCity}/${reqOrigin}_03`;
  const pinEl = originMarker ? originMarker.getContent() : null;
  const needFetch = !imgCache.has(keyA) || !imgCache.has(keyB) || !imgCache.has(keyRef);
  if (pinEl && pinEl.classList) pinEl.classList.remove("loading");
  let spinTimer = 0;
  if (needFetch && pinEl && pinEl.classList) {
    const packKey = `${reqCity}/${reqOrigin}`;
    syncPinProgress(packKey, originPackProgress.get(packKey) || 0.12);
    spinTimer = setTimeout(() => {
      if (state.originId === reqOrigin && state.cityId === reqCity) {
        pinEl.classList.add("loading");
      }
    }, 220);
  }
  let imgA, imgB, imgRef;
  try {
    [imgA, imgB, imgRef] = await Promise.all([
      loadFieldImage(reqOrigin, h0),
      loadFieldImage(reqOrigin, h1),
      loadFieldImage(reqOrigin, 3)
    ]);
  } finally {
    clearTimeout(spinTimer);
    if (pinEl && pinEl.classList && state.originId === reqOrigin && state.cityId === reqCity) {
      pinEl.classList.remove("loading");
    }
  }
  // Drop stale async loads if the user already switched to another origin/city/mode
  if (state.originId !== reqOrigin || state.cityId !== reqCity || state.mode !== "drive") return;
  glRenderer.setBbox(orig.bbox_wgs, manifest.grid_size);
  glRenderer.uploadRef(keyRef, imgRef);
  glRenderer.uploadPair(keyA, imgA, keyB, imgB);
}

function updateKpiNumbers() {
  const orig = originsById[state.originId];
  if (!orig) return;
  const hFloat = (((state.timeMin % 1440) + 1440) % 1440) / 60.0;
  const durNow = state.renderDurMin;
  const areaNow = getAreaKm2(orig, state.timeMin, durNow);
  const areaFree = getAreaAtHour(orig, 3, durNow);
  Odometer.set(areaNow);

  // While a freshly-picked origin grows from 0, keep the story copy steady.
  if (originGrow) return;

  const storyEl = document.getElementById("heroStory");
  const subEl = document.getElementById("heroSub");
  if (Math.abs(hFloat - 3.0) < 0.1 || areaFree <= 1) {
    storyEl.textContent = "深夜畅通基准";
  } else {
    const dropPct = Math.round(Math.max(0, (1 - areaNow / areaFree) * 100));
    if (dropPct >= 75) {
      const fracDen = Math.max(2, Math.round(areaFree / Math.max(1, areaNow)));
      storyEl.textContent = `堵车吃掉了 ${dropPct}% 的地盘 · 只有凌晨的 1/${fracDen}`;
    } else if (dropPct >= 15) {
      storyEl.textContent = `堵车吃掉了 ${dropPct}% 的地盘`;
    } else {
      storyEl.textContent = "路网基本畅通";
    }
  }
  subEl.textContent = state.cityId === "bj" ? `约 ${(areaNow / 667).toFixed(1)} 个北京五环内面积` : "";
}

// ---- Smooth duration morph when clicking 15 / 30 / 45 / 60 chips ----
let durRaf = null;
function animateDurationTo(targetDur) {
  cancelAnimationFrame(durRaf);
  cancelOriginGrow();
  const startDur = state.durMin;
  if (Math.abs(targetDur - startDur) < 0.5) {
    tutNotify("dur-set");
    return;
  }
  Odometer.fast(true);
  const t0 = performance.now();
  const DUR_MS = 380;
  function step(now) {
    const p = Math.min(1, (now - t0) / DUR_MS);
    const eased = 1 - Math.pow(1 - p, 2.5);
    state.durMin = startDur + (targetDur - startDur) * eased;
    state.renderDurMin = state.durMin;
    document.getElementById("heroDur").textContent = `${Math.round(state.durMin)} 分钟`;
    highlightDurChip(targetDur);
    updateKpiNumbers();
    glRenderer.draw();
    if (p < 1) {
      durRaf = requestAnimationFrame(step);
    } else {
      state.durMin = targetDur;
      state.renderDurMin = targetDur;
      Odometer.fast(false);
      updateDestTags();
      refreshScene(false, false);
      tutNotify("dur-set");
    }
  }
  durRaf = requestAnimationFrame(step);
}

// ---- Origin-switch growth: new ring expands from 0 -> current duration ----
let originGrow = null;
function cancelOriginGrow(commitToTarget = true, keepPending = false) {
  if (!originGrow) return;
  if (keepPending && !originGrow.started) return;
  cancelAnimationFrame(originGrow.raf);
  originGrow = null;
  if (commitToTarget) state.renderDurMin = state.durMin;
  Odometer.fast(false);
}
// Call after refreshScene() has uploaded the new origin's field textures.
function animateOriginGrow(grow) {
  grow.started = true;
  const target = state.durMin;
  if (reducedMotion || target < 1) {
    state.renderDurMin = target;
    originGrow = null;
    Odometer.fast(false);
    updateKpiNumbers();
    glRenderer.draw();
    return;
  }
  Odometer.fast(true);
  const t0 = performance.now();
  const DUR_MS = 500;
  function step(now) {
    if (originGrow !== grow) return;
    const p = Math.max(0, Math.min(1, (now - t0) / DUR_MS));
    const eased = 1 - Math.pow(1 - p, 3); // easeOutCubic
    state.renderDurMin = target * eased;
    updateKpiNumbers();
    glRenderer.draw();
    if (p < 1) {
      grow.raf = requestAnimationFrame(step);
    } else {
      state.renderDurMin = target;
      originGrow = null;
      Odometer.fast(false);
      updateKpiNumbers();
      glRenderer.draw();
    }
  }
  grow.raf = requestAnimationFrame(step);
}

// ---- 24h Breathing Animation (supports 1-cycle auto-stop during Tutorial Step 3) ----
let breathRaf = null;
let breathAccumMin = 0;
function setPlayIcon(playing) {
  document.getElementById("playIcon").innerHTML = playing
    ? '<rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/>'
    : '<polygon points="6,4 20,12 6,20"/>';
}
function stopBreath(naturalFinish = false) {
  if (!state.playingBreath) return;
  cancelAnimationFrame(breathRaf);
  state.playingBreath = false;
  setPlayIcon(false);
  Odometer.fast(false);
  refreshScene(false, false);
  if (!naturalFinish && tutState.active && tutState.waitingPlayEnd) {
    showLicenseCard();
  }
}
function toggleBreath() {
  dismissHint();
  if (state.playingBreath) { stopBreath(); return; }
  cancelOriginGrow();
  cancelTimeAnim();
  Odometer.fast(true);
  preloadOriginAll24(state.originId);
  state.playingBreath = true;
  state.refOpacity = 1.0;
  breathAccumMin = 0;
  setPlayIcon(true);
  const singleCycle = tutState.active && tutState.stepId === "play";
  tutNotify("play-start");
  let lastTs = performance.now();
  function step(now) {
    if (!state.playingBreath) return;
    const dt = Math.min(0.1, (now - lastTs) / 1000.0);
    lastTs = now;
    const deltaMin = dt * (singleCycle ? 185.0 : 125.0);
    state.timeMin = (state.timeMin + deltaMin) % 1440.0;
    breathAccumMin += deltaMin;
    refreshScene(false, true);
    if (singleCycle && breathAccumMin >= 1440.0) {
      stopBreath(true);
      tutNotify("play-end");
      return;
    }
    breathRaf = requestAnimationFrame(step);
  }
  breathRaf = requestAnimationFrame(step);
}

// ---- Smooth time glide (for direct timeline clicks & tick shortcuts) ----
let timeAnimRaf = 0;
function cancelTimeAnim() {
  if (timeAnimRaf) {
    cancelAnimationFrame(timeAnimRaf);
    timeAnimRaf = 0;
  }
}
function animateTimeTo(targetMin, onDone) {
  cancelTimeAnim();
  const dst = Math.max(0, Math.min(TL_MAX_MIN, targetMin));
  const src = state.timeMin;
  const diff = dst - src;
  if (Math.abs(diff) < 1) {
    state.timeMin = dst;
    Odometer.fast(false);
    refreshScene(false, false);
    if (onDone) onDone();
    return;
  }
  const durMs = Math.max(240, Math.min(620, 180 + Math.abs(diff) * 0.45));
  const t0 = performance.now();
  Odometer.fast(true);
  function tick(now) {
    const p = Math.min(1, (now - t0) / durMs);
    const eased = 1 - Math.pow(1 - p, 3);
    state.timeMin = src + diff * eased;
    if (p < 1) {
      refreshScene(false, true);
      timeAnimRaf = requestAnimationFrame(tick);
    } else {
      timeAnimRaf = 0;
      state.timeMin = dst;
      Odometer.fast(false);
      refreshScene(false, false);
      if (onDone) onDone();
    }
  }
  timeAnimRaf = requestAnimationFrame(tick);
}

// ---- Timeline direct pointer scrub ----
function bindTimelineScrub() {
  const track = document.getElementById("tlTrack");
  const thumb = document.getElementById("tlThumb");
  let dragging = false;
  let moved = false;
  let downX = 0;
  let activePointer = null;

  function clientXToMin(cx) {
    const rect = track.getBoundingClientRect();
    if (!rect.width) return state.timeMin;
    const frac = Math.max(0, Math.min(1, (cx - rect.left) / rect.width));
    return Math.round((frac * TL_MAX_MIN) / 5) * 5;
  }
  function updateFromClientX(cx) {
    state.timeMin = clientXToMin(cx);
    refreshScene(false, true);
  }
  function endDrag() {
    if (!dragging) return;
    const wasMoved = moved;
    dragging = false;
    moved = false;
    thumb.classList.remove("dragging");
    if (activePointer !== null && track.hasPointerCapture && track.hasPointerCapture(activePointer)) {
      try { track.releasePointerCapture(activePointer); } catch {}
    }
    activePointer = null;
    if (wasMoved) {
      Odometer.fast(false);
      refreshScene(false, false);
      tutNotify("time-release");
    }
  }
  track.addEventListener("pointerdown", e => {
    if (e.button !== undefined && e.button !== 0) return;
    if (e.isPrimary === false) return;
    e.preventDefault();
    stopBreath(); dismissHint();
    cancelOriginGrow(true, true);
    dragging = true;
    moved = false;
    downX = e.clientX;
    activePointer = e.pointerId;
    thumb.classList.add("dragging");
    // Some WebViews throw if capture is requested on an inactive pointer.
    try { track.setPointerCapture(e.pointerId); } catch {}
    animateTimeTo(clientXToMin(e.clientX), () => tutNotify("time-release"));
  });
  // Listen on window so the drag survives the pointer leaving the narrow track.
  window.addEventListener("pointermove", e => {
    if (!dragging || (activePointer !== null && e.pointerId !== activePointer)) return;
    e.preventDefault();
    if (!moved && Math.abs(e.clientX - downX) > 4) {
      moved = true;
      cancelTimeAnim();
      Odometer.fast(true);
    }
    if (moved) updateFromClientX(e.clientX);
  }, { passive: false });
  window.addEventListener("pointerup", e => {
    if (!dragging || (activePointer !== null && e.pointerId !== activePointer)) return;
    endDrag();
  });
  window.addEventListener("pointercancel", e => {
    if (!dragging || (activePointer !== null && e.pointerId !== activePointer)) return;
    endDrag();
  });
}

// =========================================================================
// 「上车教程」游戏式新手引导状态机（玩家亲手操作，控件绝不自己乱动）
// =========================================================================
const TUT_KEY = "cr_tutorial_v1";
const isTouchDevice = ("ontouchstart" in window) || (navigator.maxTouchPoints > 0);
const reducedMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function safeGetStorage(k) { try { return localStorage.getItem(k); } catch { return null; } }
function safeSetStorage(k, v) { try { localStorage.setItem(k, v); } catch {} }
function tryVibrate(ms) { try { if (navigator.vibrate) navigator.vibrate(ms); } catch {} }

const SVG_CURSOR_PC = `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M5 3l14 9-6.5 1.5L9 20z" stroke="#060b16" stroke-width="1.3"/></svg>`;
const SVG_HAND_TOUCH = `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M9 11V5.5a1.5 1.5 0 0 1 3 0V10h1a2 2 0 0 1 2 2v.5h.5A2 2 0 0 1 17.5 14v3a5 5 0 0 1-5 5H10a4.5 4.5 0 0 1-4.1-2.6L4.2 15a1.4 1.4 0 0 1 2.2-1.6L9 15.5V11z" stroke="#060b16" stroke-width="1.1"/></svg>`;
const SVG_STATIC_ARROW = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M12 4v14m0 0l-5-5m5 5l5-5"/></svg>`;

const tutState = {
  active: false,
  stepIdx: -1,
  stepId: null,
  inReward: false,
  waitingPlayEnd: false,
  idleTimer: null,
  activeEl: null
};

function getTutContext() {
  const orig = originsById[state.originId];
  const a18 = Math.round(getAreaAtHour(orig, 18, 60));
  const aNow = Math.round(getAreaKm2(orig, state.timeMin, 60));
  const aAtDur = Math.round(getAreaKm2(orig, state.timeMin, Math.max(1, state.durMin)));
  const ratioRaw = aNow / Math.max(1, a18);
  const ratioTxt = ratioRaw >= 2.0 ? `晚高峰的 <b>${Math.round(ratioRaw)} 倍</b>` : `比晚高峰多 <b>${Math.max(1, Math.round((ratioRaw - 1) * 100))}%</b>`;
  const shrink = Math.max(1, Math.round((1 - a18 / Math.max(1, aNow)) * 100));

  return {
    origin: orig.name,
    city: manifest.city_name,
    area1800: a18.toLocaleString(),
    areaNow: aNow.toLocaleString(),
    areaAtDur: aAtDur.toLocaleString(),
    ratioTxt,
    shrink
  };
}

function focusTutCamera(zoomDesktop, zoomMobile) {
  if (!map || !originsById[state.originId]) return;
  const orig = originsById[state.originId];
  const gcj = wgsToGcj(orig.wgs[0], orig.wgs[1]);
  const isMob = window.innerWidth <= 720;
  const z = isMob ? zoomMobile : zoomDesktop;
  const center = isMob ? [gcj[0], gcj[1] - (z > 10.5 ? 0.015 : 0.045)] : gcj;
  map.setZoomAndCenter(z, center, false, 700);
  // Keep WebGL overlay synced throughout the 700ms Amap camera glide
  const t0 = performance.now();
  function syncGlide(now) {
    glRenderer.draw();
    if (now - t0 < 820) requestAnimationFrame(syncGlide);
  }
  requestAnimationFrame(syncGlide);
}

const TUT_STEPS = [
  {
    id: "dur15", dot: 0, stage: "第 1 关 · 开多久", target: "#durSliderWrap", hand: "drag-right-0",
    zoomEnter: [13.0, 12.2], zoomReward: [12.1, 11.4],
    text: c => `18:00 下班，你在<b>${c.origin}</b>刚发动汽车。<br>把滑块<b>往右拉到 15 分钟左右</b>，看看能开多远 →`,
    pass: (s, evt) => evt === "dur-release" && s.durMin >= 10 && s.durMin <= 28,
    hint: (s, evt) => {
      if (evt !== "dur-release") return null;
      if (s.durMin < 10) return "再往右多拉一点，试试 15 分钟左右 →";
      if (s.durMin > 28) return "拉过头啦，先退回 15 分钟左右看看 ←";
      return null;
    },
    reward: c => `晚高峰开车 ${Math.round(state.durMin)} 分钟，可覆盖约 <b>${c.areaAtDur} km²</b>`,
    nextLabel: "再试 1 小时 →"
  },
  {
    id: "dur60", dot: 0, stage: "第 1 关 · 开多久", target: "#durSliderWrap", hand: "drag-right",
    zoomReward: [10.3, 9.5],
    text: () => `再把滑块<b>拉满到 60 分钟</b>，看看 1 小时能到哪 →`,
    pass: (s, evt) => evt === "dur-release" && s.durMin >= 55,
    hint: (s, evt) => (evt === "dur-release" && s.durMin < 55) ? "往右拉到底（60 分钟）试试 →" : null,
    reward: c => `晚高峰<b>开车 1 小时</b>，可覆盖 <b>${c.area1800} km²</b>`,
    nextLabel: "换个时间试试 →"
  },
  {
    id: "night", dot: 1, stage: "第 2 关 · 几点走", target: "#tlTrack", hand: "drag",
    zoomReward: [9.0, 8.3],
    text: () => `换个时间，如果<b>凌晨 3 点出发</b>呢？<br><b>${isTouchDevice ? "按住往左滑" : "按住往左拖"}</b> ←`,
    pass: (s, evt) => evt === "time-release" && (s.timeMin / 60.0) < 5.0,
    hint: (s, evt) => (evt === "time-release" && (s.timeMin / 60.0) >= 5.0) ? "往左，凌晨在左边哦 ←" : null,
    reward: c => `同样<b>开 1 小时</b>，凌晨可达面积是${c.ratioTxt}<br>晚高峰拥堵让可达面积缩小了 <b>${c.shrink}%</b>`,
    nextLabel: "看最后一步 →"
  },
  {
    id: "play", dot: 2, stage: "第 3 关 · 城市呼吸", target: "#btnBreath", hand: "tap", strongRing: true,
    zoomEnter: [9.1, 8.4],
    text: c => `最后一步：播放 24 小时，看${c.city}<b>一整天的呼吸</b>`,
    pass: (s, evt) => evt === "play-start",
    releaseMaskOnPass: true
  }
];

function setMapLocked(locked) {
  if (!map) return;
  // Keep zoomEnable: true so programmatic setZoomAndCenter camera choreography always works;
  // disable all user gestures (drag, wheel, dblclick, pinch) while locked.
  map.setStatus({
    dragEnable: !locked,
    scrollWheel: !locked,
    doubleClickZoom: !locked,
    touchZoom: !locked,
    keyboardEnable: !locked
  });
}

function roundedRectPath(x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  return `M${x + r},${y} H${x + w - r} A${r},${r} 0 0 1 ${x + w},${y + r} V${y + h - r} A${r},${r} 0 0 1 ${x + w - r},${y + h} H${x + r} A${r},${r} 0 0 1 ${x},${y + h - r} V${y + r} A${r},${r} 0 0 1 ${x + r},${y} Z`;
}

function clearActiveTarget() {
  if (tutState.activeEl) {
    tutState.activeEl.classList.remove("tut-active-target");
    tutState.activeEl = null;
  }
}

function positionSpotlight(step) {
  const vw = window.innerWidth, vh = window.innerHeight;
  const el = document.querySelector(step.target);
  if (!el) return;
  const r = el.getBoundingClientRect();
  const pad = 8;
  const hx = r.left - pad, hy = r.top - pad, hw = r.width + pad * 2, hh = r.height + pad * 2;
  const rad = Math.min(22, hh / 2);

  // Cut out target control + keep center map canvas bright without ever overlapping targetHole (evenodd safe)
  const dockEl = document.querySelector(".timeline-dock");
  const dockTop = dockEl ? dockEl.getBoundingClientRect().top : (vh - 165);
  const mapTop = vw <= 720 ? 64 : 76;
  const mapBot = Math.min(hy - 8, dockTop - 10);
  const mapPadX = vw <= 720 ? 10 : 28;
  const mapHole = (mapBot > mapTop + 120)
    ? roundedRectPath(mapPadX, mapTop, vw - mapPadX * 2, mapBot - mapTop, 22)
    : "";
  const targetHole = roundedRectPath(hx, hy, hw, hh, rad);
  document.getElementById("tutMaskPath").setAttribute("d", `M0,0 H${vw} V${vh} H0 Z ${targetHole} ${mapHole}`);

  const ring = document.getElementById("tutRing");
  const hand = document.getElementById("tutHand");
  if (!tutState.inReward) {
    ring.style.left = `${hx}px`;
    ring.style.top = `${hy}px`;
    ring.style.width = `${hw}px`;
    ring.style.height = `${hh}px`;
    ring.style.borderRadius = `${rad}px`;
    ring.className = `tut-ring show ${step.strongRing ? "strong" : ""}`;

    hand.innerHTML = reducedMotion ? SVG_STATIC_ARROW : (isTouchDevice ? SVG_HAND_TOUCH : SVG_CURSOR_PC);
    if (step.hand === "drag" && step.target === "#tlTrack") {
      const tlRect = document.getElementById("tlTrack").getBoundingClientRect();
      const thumbRect = document.getElementById("tlThumb").getBoundingClientRect();
      const startX = thumbRect.left + thumbRect.width * 0.5 - 8;
      const endX = tlRect.left + tlRect.width * 0.125;
      hand.style.left = `${startX}px`;
      hand.style.top = `${thumbRect.top + thumbRect.height * 0.5 + 2}px`;
      hand.style.setProperty("--drag-dx", `${Math.min(-48, Math.round(endX - startX))}px`);
      hand.className = "tut-hand show anim-drag";
    } else if (step.hand === "drag") {
      const slRect = document.getElementById("durSlider").getBoundingClientRect();
      hand.style.left = `${slRect.right - 14}px`;
      hand.style.top = `${slRect.top + slRect.height * 0.5 + 2}px`;
      hand.style.setProperty("--drag-dx", `${-Math.round(slRect.width * 0.6)}px`);
      hand.className = "tut-hand show anim-drag";
    } else if (step.hand === "drag-right-0") {
      const slRect = document.getElementById("durSlider").getBoundingClientRect();
      const startX = slRect.left + 4;
      const dx = Math.max(36, Math.round(slRect.width * 0.25));
      hand.style.left = `${startX}px`;
      hand.style.top = `${slRect.top + slRect.height * 0.5 + 2}px`;
      hand.style.setProperty("--drag-dx", `${dx}px`);
      hand.className = "tut-hand show anim-drag-right";
    } else if (step.hand === "drag-right") {
      const slRect = document.getElementById("durSlider").getBoundingClientRect();
      const curFrac = Math.max(0.15, Math.min(0.6, state.durMin / 60));
      const startX = slRect.left + slRect.width * curFrac;
      const dx = Math.max(48, Math.round(slRect.right - startX - 4));
      hand.style.left = `${startX}px`;
      hand.style.top = `${slRect.top + slRect.height * 0.5 + 2}px`;
      hand.style.setProperty("--drag-dx", `${dx}px`);
      hand.className = "tut-hand show anim-drag-right";
    } else {
      hand.style.left = `${r.left + r.width * 0.5 - 6}px`;
      hand.style.top = `${r.top + r.height * 0.5 + 4}px`;
      hand.className = "tut-hand show anim-tap";
    }
  }

  // Position NPC bubble: mobile centered above dock; PC smartly above target avoiding edges
  const bubble = document.getElementById("tutBubble");
  bubble.classList.add("show");
  const bw = bubble.offsetWidth || 280;
  const bh = bubble.offsetHeight || 76;
  const dockRect = document.querySelector(".timeline-dock").getBoundingClientRect();
  if (vw <= 720) {
    bubble.style.left = `${Math.max(16, (vw - bw) / 2)}px`;
    bubble.style.top = `${Math.max(66, dockRect.top - bh - 14)}px`;
  } else {
    const cx = Math.max(16, Math.min(vw - bw - 16, r.left + r.width / 2 - bw / 2));
    bubble.style.left = `${cx}px`;
    bubble.style.top = `${Math.max(80, dockRect.top - bh - 18)}px`;
  }
}

function resetIdleTimer(step) {
  clearTimeout(tutState.idleTimer);
  tutState.idleTimer = setTimeout(() => {
    if (!tutState.active || tutState.inReward || tutState.stepId !== step.id) return;
    document.getElementById("tutRing").classList.add("strong");
    const hand = document.getElementById("tutHand");
    hand.classList.remove("show");
    void hand.offsetWidth;
    hand.classList.add("show");
  }, 6000);
}

function enterTutStep(idx) {
  clearTimeout(tutState.idleTimer);
  clearActiveTarget();
  if (idx >= TUT_STEPS.length) {
    showLicenseCard();
    return;
  }
  const step = TUT_STEPS[idx];
  tutState.stepIdx = idx;
  tutState.stepId = step.id;
  tutState.inReward = false;

  document.body.classList.add("tut-locked");
  setMapLocked(true);

  const el = document.querySelector(step.target);
  if (el) { el.classList.add("tut-active-target"); tutState.activeEl = el; }

  const ctx = getTutContext();
  document.getElementById("tutStageTag").textContent = step.stage;
  document.getElementById("tutBubbleText").innerHTML = step.text(ctx);
  document.getElementById("tutBubble").classList.remove("interactive");
  document.getElementById("tutNextBtn").classList.remove("show");
  document.getElementById("tutLayer").classList.add("open");
  document.getElementById("tutSkip").classList.add("show");
  document.getElementById("tutDots").classList.add("show");
  document.querySelectorAll(".tut-dot").forEach((d, i) => d.classList.toggle("active", i === step.dot));

  if (step.zoomEnter) focusTutCamera(step.zoomEnter[0], step.zoomEnter[1]);
  requestAnimationFrame(() => positionSpotlight(step));
  // Re-measure once text has wrapped / the dock has reflowed (viewport switches, mobile WebViews).
  setTimeout(() => {
    if (tutState.active && !tutState.inReward && tutState.stepId === step.id) positionSpotlight(step);
  }, 180);
  resetIdleTimer(step);
}

function hideSpotlightVisuals() {
  clearTimeout(tutState.idleTimer);
  clearActiveTarget();
  document.body.classList.remove("tut-locked");
  setMapLocked(false);
  document.getElementById("tutLayer").classList.remove("open");
  document.getElementById("tutRing").classList.remove("show", "strong");
  document.getElementById("tutHand").className = "tut-hand";
  document.getElementById("tutBubble").classList.remove("show", "interactive");
  document.getElementById("tutNextBtn").classList.remove("show");
  document.getElementById("tutSkip").classList.remove("show");
  document.getElementById("tutDots").classList.remove("show");
}

function showWelcomeCard() {
  tutState.active = true;
  tutState.stepId = "welcome";
  document.getElementById("tutCityWelcome").textContent = manifest ? manifest.city_name : "北京";
  document.getElementById("scrim").classList.add("open");
  document.getElementById("tutWelcomeCard").classList.add("open");
}

function fireConfetti() {
  if (reducedMotion) return;
  const card = document.getElementById("tutLicenseCard");
  if (!card) return;
  const canvas = document.createElement("canvas");
  canvas.className = "confetti-canvas";
  document.body.appendChild(canvas);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = window.innerWidth, h = window.innerHeight;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const ctx = canvas.getContext("2d");
  if (!ctx) { canvas.remove(); return; }
  ctx.scale(dpr, dpr);

  const r = card.getBoundingClientRect();
  const colors = ["#38bdf8", "#fbbf24", "#f8fafc", "#fb7185", "#a78bfa"];
  const parts = [];
  for (let i = 0; i < 64; i++) {
    let x, y, ang;
    if (i % 3 === 0) {
      x = r.left + Math.random() * r.width;
      y = r.top + 4;
      ang = -Math.PI / 2 + (Math.random() - 0.5) * 1.5;
    } else {
      const left = i % 2 === 0;
      x = left ? r.left : r.right;
      y = r.top + Math.random() * r.height * 0.55;
      ang = (left ? 0 : Math.PI) + (Math.random() - 0.5) * 0.9 - 0.7;
    }
    const sp = 150 + Math.random() * 190;
    parts.push({
      x, y,
      vx: Math.cos(ang) * sp,
      vy: Math.sin(ang) * sp,
      w: 3 + Math.random() * 4,
      h: 2 + Math.random() * 5,
      rot: Math.random() * Math.PI,
      vr: (Math.random() - 0.5) * 10,
      color: colors[(Math.random() * colors.length) | 0],
      max: 0.9 + Math.random() * 0.55
    });
  }
  const t0 = performance.now();
  let last = t0;
  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    const elapsed = (now - t0) / 1000;
    ctx.clearRect(0, 0, w, h);
    let alive = 0;
    for (const p of parts) {
      if (elapsed > p.max) continue;
      alive++;
      p.vy += 520 * dt;
      p.vx *= 1 - 1.6 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rot += p.vr * dt;
      ctx.save();
      ctx.globalAlpha = Math.max(0, 1 - elapsed / p.max);
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.fillStyle = p.color;
      ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
      ctx.restore();
    }
    if (alive > 0 && elapsed < 1.6) requestAnimationFrame(frame);
    else canvas.remove();
  }
  requestAnimationFrame(frame);
}

function showLicenseCard() {
  hideSpotlightVisuals();
  tutState.stepId = "license";
  tutState.waitingPlayEnd = false;
  document.getElementById("scrim").classList.add("open");
  document.getElementById("tutLicenseCard").classList.add("open");
  // Let the card settle, then fire a one-shot 1.5s confetti burst (never blocks clicks).
  setTimeout(fireConfetti, 140);
}

function endTutorial(markDone = true) {
  hideSpotlightVisuals();
  document.getElementById("scrim").classList.remove("open");
  document.getElementById("tutWelcomeCard").classList.remove("open");
  document.getElementById("tutLicenseCard").classList.remove("open");
  tutState.active = false;
  tutState.stepIdx = -1;
  tutState.stepId = null;
  tutState.waitingPlayEnd = false;
  if (state.durMin < 5) {
    cancelOriginGrow(false);
    state.durMin = 60;
    state.renderDurMin = 60;
    refreshScene(false, true);
    focusTutCamera(10.0, 9.3);
  }
  if (markDone) safeSetStorage(TUT_KEY, "done");
}

async function startTutorial(resetToDefault = false) {
  closeOverlays();
  stopBreath();
  // The tutorial always starts from Beijing · Zhongguancun so copy and camera are predictable.
  if (state.cityId !== "bj") {
    try {
      await loadCity("bj", "zgc", true);
    } catch (err) {
      console.warn("教程起点切换失败", err);
    }
  } else if (state.originId !== "zgc") {
    state.originId = "zgc";
    state.refOpacity = 1.0;
    updateAreaCurveSvg();
    preloadOriginAll24("zgc");
    await refreshScene(true);
  }
  if (state.originId !== "zgc" && originsById["zgc"]) {
    // Honor Zhongguancun even if the manifest default was something else.
    state.originId = "zgc";
    state.refOpacity = 1.0;
    updateAreaCurveSvg();
    preloadOriginAll24("zgc");
    await refreshScene(true);
  }
  // Start at 18:00 with 0 minutes so the player grows the circle from 0 -> 15 -> 60 min
  cancelOriginGrow(false);
  state.timeMin = 18 * 60;
  state.durMin = 0;
  state.renderDurMin = 0;
  state.compare03 = true;
  refreshScene(false, true);
  preloadOriginAll24(state.originId);
  document.getElementById("scrim").classList.remove("open");
  document.getElementById("tutWelcomeCard").classList.remove("open");
  tutState.active = true;
  enterTutStep(0);
}

function triggerRewardPop() {
  tryVibrate(15);
  const st = document.getElementById("heroStory");
  st.classList.remove("pop");
  void st.offsetWidth;
  st.classList.add("pop");
}

function tutNotify(evt) {
  if (!tutState.active) return;
  if (tutState.waitingPlayEnd && evt === "play-end") {
    showLicenseCard();
    return;
  }
  if (tutState.inReward || tutState.stepIdx < 0) return;
  const step = TUT_STEPS[tutState.stepIdx];
  if (!step) return;

  // Wrong-direction gentle hint (never fails!)
  if (step.hint) {
    const hintMsg = step.hint(state, evt);
    if (hintMsg) {
      document.getElementById("tutBubbleText").innerHTML = hintMsg;
      resetIdleTimer(step);
      return;
    }
  }

  if (!step.pass(state, evt)) return;

  // Passed!
  clearTimeout(tutState.idleTimer);
  if (step.releaseMaskOnPass) {
    hideSpotlightVisuals();
    tutState.waitingPlayEnd = true;
    return;
  }

  tutState.inReward = true;
  clearActiveTarget();
  document.getElementById("tutHand").className = "tut-hand";
  document.getElementById("tutRing").classList.remove("show", "strong");
  if (step.zoomReward) focusTutCamera(step.zoomReward[0], step.zoomReward[1]);
  triggerRewardPop();

  const ctx = getTutContext();
  if (step.reward) {
    document.getElementById("tutBubbleText").innerHTML = step.reward(ctx);
  }
  const nextBtn = document.getElementById("tutNextBtn");
  nextBtn.textContent = step.nextLabel || "继续 →";
  nextBtn.classList.add("show");
  document.getElementById("tutBubble").classList.add("interactive");
  requestAnimationFrame(() => positionSpotlight(step));
}

let tutResizeTimer = null;
window.addEventListener("resize", () => {
  const reposition = () => {
    if (tutState.active && !tutState.inReward && tutState.stepIdx >= 0 && TUT_STEPS[tutState.stepIdx]) {
      positionSpotlight(TUT_STEPS[tutState.stepIdx]);
    }
  };
  reposition();
  clearTimeout(tutResizeTimer);
  tutResizeTimer = setTimeout(reposition, 220);
});

// ---- Drawer & Modals ----
let returnToLicenseAfterShare = false;
function closeOverlays() {
  const shareOpen = document.getElementById("shareModal").classList.contains("open");
  document.getElementById("originDrawer").classList.remove("open");
  document.getElementById("btnOrigin").classList.remove("open");
  document.getElementById("aboutModal").classList.remove("open");
  document.getElementById("shareModal").classList.remove("open");
  if (shareOpen && returnToLicenseAfterShare) {
    returnToLicenseAfterShare = false;
    document.getElementById("scrim").classList.add("open");
    document.getElementById("tutLicenseCard").classList.add("open");
    return;
  }
  document.getElementById("scrim").classList.remove("open");
}
// Tutorial safety fence:
// - During locked steps (0..2), block stray clicks outside the active spotlight.
// - During final 24h breathing playback (waitingPlayEnd), any manual user takeover cleanly finishes tutorial.
function allowUserActionOutsideTutorial() {
  if (!tutState.active) return true;
  if (tutState.waitingPlayEnd) {
    tutState.waitingPlayEnd = false;
    stopBreath(true);
    showLicenseCard();
    return false;
  }
  return false;
}

function openDrawer() {
  if (!allowUserActionOutsideTutorial()) return;
  const isDesktop = window.innerWidth > 720;
  const drawer = document.getElementById("originDrawer");
  const btn = document.getElementById("btnOrigin");
  if (isDesktop && drawer.classList.contains("open")) {
    drawer.classList.remove("open");
    btn.classList.remove("open");
    return;
  }
  closeOverlays();
  renderDrawerList(document.getElementById("searchOrigin").value);
  if (!isDesktop) document.getElementById("scrim").classList.add("open");
  drawer.classList.add("open");
  btn.classList.add("open");
}
function openAbout() {
  if (!allowUserActionOutsideTutorial()) return;
  closeOverlays();
  document.getElementById("scrim").classList.add("open");
  document.getElementById("aboutModal").classList.add("open");
}
function renderDrawerList(filter = "") {
  const box = document.getElementById("drawerList");
  if (state.mode === "metro" && window.MetroModule && window.MetroModule.renderDrawerList) {
    if (window.MetroModule.renderDrawerList(box, filter, closeOverlays)) return;
  }
  const groups = ["科技园区", "核心商圈", "通勤居住", "交通枢纽"];
  const kw = filter.trim().toLowerCase();
  box.innerHTML = groups.map(g => {
    const list = manifest.origins.filter(o => o.group === g && (!kw || o.name.toLowerCase().includes(kw) || o.id.includes(kw)));
    if (!list.length) return "";
    return `
      <div>
        <div class="drawer-group-title">${g}</div>
        <div class="drawer-chips">
          ${list.map(o => `<button class="drawer-chip ${o.id === state.originId ? "active" : ""}" data-id="${o.id}">${o.name}</button>`).join("")}
        </div>
      </div>
    `;
  }).join("");
  box.querySelectorAll(".drawer-chip").forEach(b => {
    b.onclick = () => {
      if (window.innerWidth <= 720) {
        closeOverlays();
      } else {
        box.querySelectorAll(".drawer-chip").forEach(x => x.classList.toggle("active", x === b));
      }
      selectOrigin(b.dataset.id, true);
    };
  });
}

function selectOrigin(id, fly = true) {
  if (!originsById[id]) return;
  if (!allowUserActionOutsideTutorial()) return;
  cancelOriginGrow(false);
  cancelTimeAnim();
  state.originId = id;
  state.refOpacity = 1.0;
  document.querySelectorAll("#drawerList .drawer-chip").forEach(b => {
    b.classList.toggle("active", b.dataset.id === id);
  });
  document.getElementById("heroStory").classList.remove("dim");
  updateAreaCurveSvg();
  if (window.MetroModule) window.MetroModule.syncOriginFromDrive(id, fly);
  if (state.mode !== "drive") {
    const orig = originsById[id];
    if (orig && fly && map) map.panTo(wgsToGcj(orig.wgs[0], orig.wgs[1]), 450);
    return;
  }
  preloadOriginAll24(id);
  const grow = { raf: 0, started: false };
  originGrow = grow;
  const cached = imgCache.has(`${state.cityId}/${id}_03`);
  if (cached) {
    state.renderDurMin = 0;
  }
  refreshScene(fly).then(() => {
    if (originGrow !== grow) return;
    state.renderDurMin = 0;
    animateOriginGrow(grow);
  }).catch(() => {
    if (originGrow !== grow) return;
    originGrow = null;
    state.renderDurMin = state.durMin;
    Odometer.fast(false);
    updateKpiNumbers();
    glRenderer.draw();
  });
}

function rebuildLandmarkMarkers() {
  if (map && landmarkMarkers.length) map.remove(landmarkMarkers);
  landmarkMarkers = [];
  if (!map || !manifest) return;
  const lmOffset = window.innerWidth <= 720 ? -24 : -17;
  let lastLmTapTs = 0;
  manifest.origins.forEach(o => {
    const el = document.createElement("div");
    el.className = "lm-dot";
    el.title = `切换到 ${o.name}`;
    const pick = () => {
      const now = performance.now();
      if (now - lastLmTapTs < 250) return;
      lastLmTapTs = now;
      selectOrigin(o.id, true);
    };
    el.onclick = (ev) => { ev.stopPropagation(); pick(); };
    const mk = new AMap.Marker({
      position: wgsToGcj(o.wgs[0], o.wgs[1]),
      content: el, offset: new AMap.Pixel(lmOffset, lmOffset), zIndex: 90
    });
    mk.on("click", pick);
    landmarkMarkers.push(mk);
  });
  map.add(landmarkMarkers);
}

function showToast(msg) {
  const t = document.getElementById("toast");
  t.textContent = msg;
  t.classList.add("show");
  setTimeout(() => t.classList.remove("show"), 1800);
}

// =========================================================================
// Zero-Dependency ISO 18004 QR Encoder (Byte Mode, EC Level M, V1..V10)
// =========================================================================
const QREncoder = (() => {
  const GF_EXP = new Uint8Array(512);
  const GF_LOG = new Uint8Array(256);
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
  const gfMul = (a, b) => (a === 0 || b === 0) ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];

  function rsEncode(data, ecLen) {
    let poly = [1];
    for (let i = 0; i < ecLen; i++) {
      const nxt = new Array(poly.length + 1).fill(0);
      const a = GF_EXP[i];
      for (let j = 0; j < poly.length; j++) {
        nxt[j] ^= poly[j];
        nxt[j + 1] ^= gfMul(poly[j], a);
      }
      poly = nxt;
    }
    const res = data.concat(new Array(ecLen).fill(0));
    for (let i = 0; i < data.length; i++) {
      const coef = res[i];
      if (coef !== 0) {
        for (let j = 1; j < poly.length; j++) res[i + j] ^= gfMul(poly[j], coef);
      }
    }
    return res.slice(data.length);
  }

  // [ecLen, b1, d1, b2, d2, alignCoords] for EC Level M (indicator 00)
  const VER_M = {
    1:  [10, 1, 16, 0, 0,  []],
    2:  [16, 1, 28, 0, 0,  [6, 18]],
    3:  [26, 1, 44, 0, 0,  [6, 22]],
    4:  [18, 2, 32, 0, 0,  [6, 26]],
    5:  [24, 2, 43, 0, 0,  [6, 30]],
    6:  [16, 4, 27, 0, 0,  [6, 34]],
    7:  [18, 4, 31, 0, 0,  [6, 22, 38]],
    8:  [22, 2, 38, 2, 39, [6, 24, 42]],
    9:  [22, 3, 36, 2, 37, [6, 26, 46]],
    10: [26, 4, 43, 1, 44, [6, 28, 50]]
  };

  function formatBits(mask) {
    const data = (0b00 << 3) | mask; // EC Level M = 00
    let rem = data << 10;
    for (let i = 4; i >= 0; i--) {
      if (rem & (1 << (i + 10))) rem ^= 0x537 << i;
    }
    return ((data << 10) | rem) ^ 0x5412;
  }

  function versionBits(ver) {
    let rem = ver << 12;
    for (let i = 5; i >= 0; i--) {
      if (rem & (1 << (i + 12))) rem ^= 0x1f25 << i;
    }
    return (ver << 12) | rem;
  }

  function generate(text) {
    const payload = new TextEncoder().encode(text);
    let ver = 0;
    for (let v = 1; v <= 10; v++) {
      const [, b1, d1, b2, d2] = VER_M[v];
      const cap = b1 * d1 + b2 * d2;
      const ccBits = v <= 9 ? 8 : 16;
      if (4 + ccBits + payload.length * 8 <= cap * 8) { ver = v; break; }
    }
    if (!ver) throw new Error("URL too long for QR v10-M");

    const [ecLen, b1, d1, b2, d2, aligns] = VER_M[ver];
    const totalData = b1 * d1 + b2 * d2;
    const bits = [];
    const push = (val, n) => { for (let i = n - 1; i >= 0; i--) bits.push((val >> i) & 1); };
    push(0b0100, 4);
    push(payload.length, ver <= 9 ? 8 : 16);
    for (let i = 0; i < payload.length; i++) push(payload[i], 8);
    push(0, Math.min(4, totalData * 8 - bits.length));
    while (bits.length % 8 !== 0) bits.push(0);

    const codewords = [];
    for (let i = 0; i < bits.length; i += 8) {
      let v = 0;
      for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j];
      codewords.push(v);
    }
    for (let pi = 0; codewords.length < totalData; pi++) codewords.push((pi & 1) === 0 ? 0xec : 0x11);

    const dataBlocks = [], ecBlocks = [];
    let pos = 0;
    for (let i = 0; i < b1; i++) {
      const blk = codewords.slice(pos, pos + d1);
      pos += d1;
      dataBlocks.push(blk);
      ecBlocks.push(rsEncode(blk, ecLen));
    }
    for (let i = 0; i < b2; i++) {
      const blk = codewords.slice(pos, pos + d2);
      pos += d2;
      dataBlocks.push(blk);
      ecBlocks.push(rsEncode(blk, ecLen));
    }

    const finalCw = [];
    const maxD = Math.max(d1, d2);
    for (let i = 0; i < maxD; i++) {
      for (const blk of dataBlocks) if (i < blk.length) finalCw.push(blk[i]);
    }
    for (let i = 0; i < ecLen; i++) {
      for (const blk of ecBlocks) finalCw.push(blk[i]);
    }

    const size = ver * 4 + 17;
    const mat = Array.from({ length: size }, () => new Uint8Array(size));
    const func = Array.from({ length: size }, () => new Uint8Array(size));
    const setFunc = (r, c, val) => { mat[r][c] = val ? 1 : 0; func[r][c] = 1; };

    for (const [fr, fc] of [[0, 0], [0, size - 7], [size - 7, 0]]) {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const r = fr + dr, c = fc + dc;
          if (r >= 0 && r < size && c >= 0 && c < size) {
            const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
            const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
            const inCore = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
            setFunc(r, c, inOuter && (onBorder || inCore));
          }
        }
      }
    }
    for (let i = 8; i < size - 8; i++) {
      setFunc(6, i, i % 2 === 0);
      setFunc(i, 6, i % 2 === 0);
    }
    for (const ar of aligns) {
      for (const ac of aligns) {
        if (func[ar][ac]) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            setFunc(ar + dr, ac + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
          }
        }
      }
    }
    for (let i = 0; i < 9; i++) {
      if (i !== 6) { setFunc(8, i, false); setFunc(i, 8, false); }
    }
    for (let i = 0; i < 8; i++) {
      setFunc(8, size - 1 - i, false);
      setFunc(size - 1 - i, 8, false);
    }
    setFunc(size - 8, 8, true);
    if (ver >= 7) {
      const vb = versionBits(ver);
      for (let i = 0; i < 18; i++) {
        const bit = Boolean((vb >> i) & 1);
        const r = Math.floor(i / 3), c = size - 11 + (i % 3);
        setFunc(r, c, bit);
        setFunc(c, r, bit);
      }
    }

    const dataBits = [];
    for (const cw of finalCw) {
      for (let b = 7; b >= 0; b--) dataBits.push((cw >> b) & 1);
    }
    let bi = 0, up = true;
    for (let c = size - 1; c > 0; c -= 2) {
      if (c === 6) c--;
      for (let k = 0; k < size; k++) {
        const r = up ? (size - 1 - k) : k;
        for (const dc of [0, -1]) {
          const cc = c + dc;
          if (!func[r][cc]) {
            mat[r][cc] = bi < dataBits.length ? dataBits[bi++] : 0;
          }
        }
      }
      up = !up;
    }

    const maskFn = (m, r, c) => {
      switch (m) {
        case 0: return (r + c) % 2 === 0;
        case 1: return r % 2 === 0;
        case 2: return c % 3 === 0;
        case 3: return (r + c) % 3 === 0;
        case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
        case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
        case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
        default: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
      }
    };

    let bestGrid = null, bestPen = 1e9;
    for (let m = 0; m < 8; m++) {
      const g = Array.from({ length: size }, (_, r) => {
        const row = new Uint8Array(size);
        for (let c = 0; c < size; c++) {
          row[c] = mat[r][c] ^ (!func[r][c] && maskFn(m, r, c) ? 1 : 0);
        }
        return row;
      });
      const fb = formatBits(m);
      for (let i = 0; i < 6; i++) g[8][i] = (fb >> (14 - i)) & 1;
      g[8][7] = (fb >> 8) & 1;
      g[8][8] = (fb >> 7) & 1;
      g[7][8] = (fb >> 6) & 1;
      for (let i = 0; i < 6; i++) g[5 - i][8] = (fb >> (5 - i)) & 1;
      for (let i = 0; i < 7; i++) g[size - 1 - i][8] = (fb >> (14 - i)) & 1;
      for (let i = 0; i < 8; i++) g[8][size - 8 + i] = (fb >> (7 - i)) & 1;

      let pen = 0, dark = 0;
      for (let r = 0; r < size; r++) {
        let run = 1;
        dark += g[r][0];
        for (let c = 1; c < size; c++) {
          dark += g[r][c];
          if (g[r][c] === g[r][c - 1]) run++;
          else { if (run >= 5) pen += run - 2; run = 1; }
        }
        if (run >= 5) pen += run - 2;
      }
      for (let c = 0; c < size; c++) {
        let run = 1;
        for (let r = 1; r < size; r++) {
          if (g[r][c] === g[r - 1][c]) run++;
          else { if (run >= 5) pen += run - 2; run = 1; }
        }
        if (run >= 5) pen += run - 2;
      }
      for (let r = 0; r < size - 1; r++) {
        for (let c = 0; c < size - 1; c++) {
          const v = g[r][c];
          if (v === g[r][c + 1] && v === g[r + 1][c] && v === g[r + 1][c + 1]) pen += 3;
        }
      }
      pen += Math.floor(Math.abs(dark * 20 - size * size * 10) / (size * size)) * 10;
      if (pen < bestPen) { bestPen = pen; bestGrid = g; }
    }
    return bestGrid;
  }
  return { generate };
})();

// =========================================================================
// 9:16 Full-Bleed Share Poster Generator (with OSM Dark Basemap + Theme QR)
// =========================================================================
const basemapImgCache = new Map();
let latestShareDataUrl = "";
let latestShareUrl = "";
let latestShareFilename = "reach-circle.png";

function isMobileShareClient() {
  return Boolean(
    (window.matchMedia && window.matchMedia("(pointer: coarse)").matches) ||
    /Android|iPhone|iPad|iPod|Mobile|MicroMessenger|BiliApp/i.test(navigator.userAgent || "")
  );
}

function copyTextViaExecCommand(text) {
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.position = "fixed";
  ta.style.top = "0";
  ta.style.left = "-9999px";
  ta.style.opacity = "0";
  ta.style.fontSize = "16px";
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  ta.setSelectionRange(0, text.length);
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  ta.remove();
  return ok;
}

async function copyTextToClipboard(text) {
  const inIframe = (() => {
    try { return window.self !== window.top; } catch { return true; }
  })();
  if (inIframe && copyTextViaExecCommand(text)) return true;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // fall through to execCommand
    }
  }
  if (!inIframe && copyTextViaExecCommand(text)) return true;
  return false;
}

function loadBasemapImage(cityFolder) {
  if (basemapImgCache.has(cityFolder)) return Promise.resolve(basemapImgCache.get(cityFolder));
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => { basemapImgCache.set(cityFolder, img); resolve(img); };
    img.onerror = () => resolve(null);
    img.src = `./data/${cityFolder}/basemap.webp`;
  });
}

function buildShareUrl() {
  const params = new URLSearchParams();
  params.set("city", state.cityId);
  params.set("from", state.originId);
  params.set("t", fmtTimeMin(state.timeMin).replace(":", ""));
  params.set("d", String(Math.round(state.durMin)));
  if (!state.compare03) params.set("cmp", "0");
  if (/(^|\.)bilibilitoy\.com$|(^|\.)bilibili\.com$/i.test(location.hostname)) {
    return `https://www.bilibili.com/toy/city-reach-circle/index.html?${params.toString()}`;
  }
  return `${location.origin}${location.pathname}?${params.toString()}`;
}

function posterTheme(rushMix) {
  const lr = (a, b, t) => [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t)
  ];
  if (rushMix <= 0.5) {
    const k = rushMix * 2;
    return {
      accent: lr([56, 189, 248], [245, 158, 11], k),
      bgTop:  lr([8, 20, 44], [24, 17, 9], k),
      bgBot:  lr([5, 10, 22], [11, 9, 7], k),
      qrBg:   lr([236, 248, 255], [255, 249, 235], k),
      qrDark: lr([12, 74, 110], [120, 53, 15], k),
      qrMid:  lr([2, 132, 199], [217, 119, 6], k)
    };
  }
  const k = (rushMix - 0.5) * 2;
  return {
    accent: lr([245, 158, 11], [248, 104, 116], k),
    bgTop:  lr([24, 17, 9], [32, 12, 22], k),
    bgBot:  lr([11, 9, 7], [12, 7, 13], k),
    qrBg:   lr([255, 249, 235], [255, 242, 245], k),
    qrDark: lr([120, 53, 15], [136, 19, 55], k),
    qrMid:  lr([217, 119, 6], [225, 29, 72], k)
  };
}

function roundRectPath(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function drawThemedQrCanvas(ctx, matrix, x, y, size, theme) {
  const n = matrix.length;
  const quiet = 3;
  const mod = size / (n + quiet * 2);
  const [ar, ag, ab] = theme.accent;
  const rgb = (c, a = 1) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;

  ctx.save();
  ctx.shadowColor = rgb(theme.accent, 0.45);
  ctx.shadowBlur = 22;
  roundRectPath(ctx, x, y, size, size, 22);
  ctx.fillStyle = rgb(theme.qrBg);
  ctx.fill();
  ctx.restore();

  ctx.save();
  roundRectPath(ctx, x, y, size, size, 22);
  ctx.strokeStyle = rgb(theme.accent, 0.72);
  ctx.lineWidth = 3;
  ctx.stroke();

  const grad = ctx.createLinearGradient(x, y, x + size, y + size);
  grad.addColorStop(0, rgb(theme.qrDark));
  grad.addColorStop(1, rgb(theme.qrMid));
  ctx.fillStyle = grad;

  const pad = mod * 0.08;
  const rad = Math.max(1.2, mod * 0.28);
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (!matrix[r][c]) continue;
      if ((r < 7 && c < 7) || (r < 7 && c >= n - 7) || (r >= n - 7 && c < 7)) continue;
      roundRectPath(ctx, x + (quiet + c) * mod + pad, y + (quiet + r) * mod + pad, mod - pad * 2, mod - pad * 2, rad);
      ctx.fill();
    }
  }

  const coreCol = [
    Math.round(theme.qrDark[0] * 0.35 + theme.qrMid[0] * 0.65),
    Math.round(theme.qrDark[1] * 0.35 + theme.qrMid[1] * 0.65),
    Math.round(theme.qrDark[2] * 0.35 + theme.qrMid[2] * 0.65)
  ];
  for (const [fr, fc] of [[0, 0], [0, n - 7], [n - 7, 0]]) {
    const fx = x + (quiet + fc) * mod, fy = y + (quiet + fr) * mod, fw = 7 * mod;
    roundRectPath(ctx, fx, fy, fw, fw, mod * 1.55);
    ctx.fillStyle = rgb(theme.qrDark);
    ctx.fill();
    roundRectPath(ctx, fx + mod, fy + mod, fw - mod * 2, fw - mod * 2, mod * 0.95);
    ctx.fillStyle = rgb(theme.qrBg);
    ctx.fill();
    roundRectPath(ctx, fx + mod * 2, fy + mod * 2, fw - mod * 4, fw - mod * 4, mod * 0.72);
    ctx.fillStyle = rgb(coreCol);
    ctx.fill();
  }
  ctx.restore();
}

function evalIsoPalette(t, rushMix) {
  const pick = (c0, c1, c2, c3) => {
    if (t < 0.35) { const k = t / 0.35; return [c0[0] + (c1[0] - c0[0]) * k, c0[1] + (c1[1] - c0[1]) * k, c0[2] + (c1[2] - c0[2]) * k]; }
    if (t < 0.75) { const k = (t - 0.35) / 0.40; return [c1[0] + (c2[0] - c1[0]) * k, c1[1] + (c2[1] - c1[1]) * k, c1[2] + (c2[2] - c1[2]) * k]; }
    const k = (t - 0.75) / 0.25; return [c2[0] + (c3[0] - c2[0]) * k, c2[1] + (c3[1] - c2[1]) * k, c2[2] + (c3[2] - c2[2]) * k];
  };
  const pf = pick([0.996, 0.941, 0.541], [0.220, 0.741, 0.973], [0.145, 0.388, 0.922], [0.090, 0.210, 0.520]);
  const pm = pick([1.000, 0.965, 0.720], [0.984, 0.749, 0.141], [0.961, 0.620, 0.043], [0.573, 0.251, 0.055]);
  const pr = pick([0.996, 0.941, 0.541], [0.984, 0.573, 0.235], [0.957, 0.247, 0.369], [0.533, 0.075, 0.216]);
  if (rushMix < 0.5) {
    const k = rushMix * 2;
    return [pf[0] + (pm[0] - pf[0]) * k, pf[1] + (pm[1] - pf[1]) * k, pf[2] + (pm[2] - pf[2]) * k];
  }
  const k = (rushMix - 0.5) * 2;
  return [pm[0] + (pr[0] - pm[0]) * k, pm[1] + (pr[1] - pm[1]) * k, pm[2] + (pr[2] - pm[2]) * k];
}

async function renderSharePoster() {
  const orig = originsById[state.originId];
  const gSize = (manifest && manifest.grid_size) || 384;
  const hFloat = (((state.timeMin % 1440) + 1440) % 1440) / 60.0;
  const h0 = Math.floor(hFloat) % 24, h1 = (h0 + 1) % 24, frac = hFloat - Math.floor(hFloat);

  const [fA, fB, fRef, bmImg] = await Promise.all([
    loadFieldImage(state.originId, h0),
    loadFieldImage(state.originId, h1),
    loadFieldImage(state.originId, 3),
    loadBasemapImage(state.cityFolder)
  ]);

  const delay = manifest.diurnal_delay[h0] * (1 - frac) + manifest.diurnal_delay[h1] * frac;
  const rushMix = Math.max(0, Math.min(1, (delay - 1.15) / 0.75));
  const theme = posterTheme(rushMix);
  const rgb = (c, a = 1) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;

  const W = 1080, H = 1920;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");

  ctx.fillStyle = rgb(theme.bgBot);
  ctx.fillRect(0, 0, W, H);

  const [minLon, minLat, maxLon, maxLat] = orig.bbox_wgs;
  const myMin = wgsToMercY(minLat), myMax = wgsToMercY(maxLat);
  const [oLon, oLat] = orig.wgs;
  const ou = (oLon - minLon) / (maxLon - minLon);
  const ov = (wgsToMercY(oLat) - myMax) / (myMin - myMax);

  const cx = W * 0.5, cy = H * 0.48;
  const scalePx = 1620;
  const ox = cx - ou * scalePx;
  const oy = cy - ov * scalePx;

  // 1. Full-bleed dark OSM road network basemap
  if (bmImg && manifest.basemap_bbox) {
    const [uMinLon, uMinLat, uMaxLon, uMaxLat] = manifest.basemap_bbox;
    const umyMin = wgsToMercY(uMinLat), umyMax = wgsToMercY(uMaxLat);
    const lonLeft = minLon + (0 - ox) / scalePx * (maxLon - minLon);
    const lonRight = minLon + (W - ox) / scalePx * (maxLon - minLon);
    const myTop = myMax + (0 - oy) / scalePx * (myMin - myMax);
    const myBot = myMax + (H - oy) / scalePx * (myMin - myMax);
    const bx0 = (lonLeft - uMinLon) / (uMaxLon - uMinLon) * bmImg.width;
    const bx1 = (lonRight - uMinLon) / (uMaxLon - uMinLon) * bmImg.width;
    const by0 = (myTop - umyMax) / (umyMin - umyMax) * bmImg.height;
    const by1 = (myBot - umyMax) / (umyMin - umyMax) * bmImg.height;
    ctx.drawImage(bmImg, bx0, by0, bx1 - bx0, by1 - by0, 0, 0, W, H);
  }

  // Soft ambient glow behind origin
  const radGlow = ctx.createRadialGradient(cx, cy, 20, cx, cy, 560);
  radGlow.addColorStop(0, rgb(theme.accent, 0.16));
  radGlow.addColorStop(1, rgb(theme.accent, 0));
  ctx.fillStyle = radGlow;
  ctx.fillRect(0, 0, W, H);

  // 2. Render thermal isochrone + subtle 03:00 echo onto 384x384 canvas
  const fieldCanvas = document.createElement("canvas");
  fieldCanvas.width = gSize;
  fieldCanvas.height = gSize;
  const fctx = fieldCanvas.getContext("2d");
  const idata = fctx.createImageData(gSize, gSize);
  const px = idata.data;
  const maxSec = Math.max(60, state.durMin * 60);
  const feather = 48, rimBand = 95;
  const showRef = state.compare03 && Math.abs(hFloat - 3.0) > 0.06;
  const smooth = (e0, e1, v) => {
    const t = Math.max(0, Math.min(1, (v - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
  };
  // Separable 3x3 Gaussian blur [1,2,1]/4 x [1,2,1]/4 (matches WebGL sampleSecEdgeLOD)
  const blurField = (src) => {
    const tmp = new Float32Array(gSize * gSize);
    const dst = new Float32Array(gSize * gSize);
    for (let y = 0; y < gSize; y++) {
      const row = y * gSize;
      for (let x = 0; x < gSize; x++) {
        const xm = x > 0 ? x - 1 : 0;
        const xp = x < gSize - 1 ? x + 1 : gSize - 1;
        tmp[row + x] = (src[row + xm] + src[row + x] * 2 + src[row + xp]) * 0.25;
      }
    }
    for (let y = 0; y < gSize; y++) {
      const ym = (y > 0 ? y - 1 : 0) * gSize;
      const y0 = y * gSize;
      const yp = (y < gSize - 1 ? y + 1 : gSize - 1) * gSize;
      for (let x = 0; x < gSize; x++) {
        dst[y0 + x] = (tmp[ym + x] + tmp[y0 + x] * 2 + tmp[yp + x]) * 0.25;
      }
    }
    return dst;
  };

  const nPix = gSize * gSize;
  const secCurRaw = new Float32Array(nPix);
  for (let i = 0; i < nPix; i++) {
    const sA = fA[i] > 250 ? 3780 : fA[i] * 15;
    const sB = fB[i] > 250 ? 3780 : fB[i] * 15;
    secCurRaw[i] = sA + (sB - sA) * frac;
  }
  const secCurEdge = blurField(secCurRaw);

  let secRefEdge = null;
  if (showRef) {
    const secRefRaw = new Float32Array(nPix);
    for (let i = 0; i < nPix; i++) secRefRaw[i] = fRef[i] > 250 ? 3780 : fRef[i] * 15;
    secRefEdge = blurField(secRefRaw);
  }

  for (let i = 0; i < nPix; i++) {
    const secEdge = secCurEdge[i];

    let rr = 0, rg = 0, rb = 0, ra = 0;
    if (showRef) {
      const sR = secRefEdge[i];
      if (sR <= maxSec + feather * 1.4) {
        const inRef = 1 - smooth(maxSec - feather, maxSec + feather, sR);
        const edgeRef = smooth(maxSec - rimBand, maxSec - feather * 0.2, sR) * inRef;
        ra = inRef * 0.08 + edgeRef * 0.48;
        rr = 0.22 * ra; rg = 0.78 * ra; rb = 0.98 * ra;
      }
    }

    let mr = 0, mg = 0, mb = 0, ma = 0;
    if (secEdge <= maxSec + feather * 1.4) {
      const mask = 1 - smooth(maxSec - feather, maxSec + feather, secEdge);
      const secInt = secCurRaw[i] < 3700 ? Math.min(secCurRaw[i], secEdge) : secEdge;
      const normT = Math.max(0, Math.min(1, secInt / Math.max(300, maxSec)));
      const pal = evalIsoPalette(normT, rushMix);
      const rim = smooth(maxSec - rimBand, maxSec - feather * 0.15, secEdge) * mask;
      const cr = Math.min(1, pal[0] + 0.24 * rim * 0.75);
      const cg = Math.min(1, pal[1] + 0.28 * rim * 0.75);
      const cb = Math.min(1, pal[2] + 0.32 * rim * 0.75);
      ma = Math.min(1, mask * (0.60 - 0.14 * normT) + rim * 0.40);
      mr = cr * ma; mg = cg * ma; mb = cb * ma;
    }

    const outA = ma + ra * (1 - ma);
    if (outA > 0.004) {
      const p4 = i * 4;
      const inv = 255 / outA;
      px[p4]     = Math.min(255, Math.round((mr + rr * (1 - ma)) * inv));
      px[p4 + 1] = Math.min(255, Math.round((mg + rg * (1 - ma)) * inv));
      px[p4 + 2] = Math.min(255, Math.round((mb + rb * (1 - ma)) * inv));
      px[p4 + 3] = Math.min(255, Math.round(outA * 255));
    }
  }
  fctx.putImageData(idata, 0, 0);
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(fieldCanvas, ox, oy, scalePx, scalePx);

  // 3. Landmarks + glowing origin pin
  const fontSans = '-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif';
  const fontMono = 'ui-monospace, SFMono-Regular, Consolas, Menlo, monospace';
  const lmIds = (STORY_DESTS[state.originId] || ["hlg", "wangjing", "t3", "xidan", "guomao", "yizhuang"]).slice(0, 6);
  ctx.font = `500 22px ${fontSans}`;
  ctx.textBaseline = "middle";
  const drawnLabels = [];
  for (const lid of lmIds) {
    if (lid === state.originId || !originsById[lid]) continue;
    const lo = originsById[lid];
    const lu = (lo.wgs[0] - minLon) / (maxLon - minLon);
    const lv = (wgsToMercY(lo.wgs[1]) - myMax) / (myMin - myMax);
    const lx = ox + lu * scalePx, ly = oy + lv * scalePx;
    if (lx < 70 || lx > W - 140 || ly < 320 || ly > H - 360) continue;
    if (drawnLabels.some(p => Math.hypot(p[0] - lx, p[1] - ly) < 58)) continue;
    drawnLabels.push([lx, ly]);
    ctx.beginPath();
    ctx.arc(lx, ly, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(248,250,252,0.92)";
    ctx.fill();
    ctx.fillStyle = "rgba(4,8,16,0.85)";
    ctx.fillText(lo.name, lx + 13, ly + 1);
    ctx.fillStyle = "rgba(240,246,255,0.92)";
    ctx.fillText(lo.name, lx + 12, ly);
  }
  // Origin glow pin
  ctx.beginPath();
  ctx.arc(cx, cy, 26, 0, Math.PI * 2);
  ctx.fillStyle = rgb(theme.accent, 0.34);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(cx, cy, 10, 0, Math.PI * 2);
  ctx.fillStyle = "#ffffff";
  ctx.fill();
  ctx.lineWidth = 3.5;
  ctx.strokeStyle = rgb(theme.accent);
  ctx.stroke();

  // 4. Light top & bottom gradient scrims
  const topScrim = ctx.createLinearGradient(0, 0, 0, 320);
  topScrim.addColorStop(0, rgb(theme.bgTop, 0.86));
  topScrim.addColorStop(0.65, rgb(theme.bgTop, 0.36));
  topScrim.addColorStop(1, rgb(theme.bgTop, 0));
  ctx.fillStyle = topScrim;
  ctx.fillRect(0, 0, W, 320);

  const botScrim = ctx.createLinearGradient(0, H - 360, 0, H);
  botScrim.addColorStop(0, rgb(theme.bgBot, 0));
  botScrim.addColorStop(0.45, rgb(theme.bgBot, 0.56));
  botScrim.addColorStop(1, rgb(theme.bgBot, 0.92));
  ctx.fillStyle = botScrim;
  ctx.fillRect(0, H - 360, W, 360);

  // 5. Floating Header (ultra-clean, no 24H, no shrink subtitle)
  const tStr = fmtTimeMin(state.timeMin);
  const stateTxt = timeStateText(hFloat);
  const areaNow = getAreaKm2(orig, state.timeMin, state.durMin);

  ctx.textBaseline = "alphabetic";
  ctx.font = `700 26px ${fontSans}`;
  ctx.fillStyle = "rgba(195,212,236,0.9)";
  ctx.fillText(`${manifest.city_name} · 驾车等时圈`, 64, 82);

  // Right state pill
  ctx.font = `700 23px ${fontSans}`;
  const pillW = ctx.measureText(stateTxt).width + 44;
  const pillX = W - 64 - pillW;
  roundRectPath(ctx, pillX, 50, pillW, 44, 22);
  ctx.fillStyle = rgb(theme.accent, 0.17);
  ctx.fill();
  ctx.strokeStyle = rgb(theme.accent, 0.72);
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fillStyle = rgb(theme.accent);
  ctx.fillText(stateTxt, pillX + 22, 80);

  ctx.font = `800 58px ${fontSans}`;
  ctx.fillStyle = "#fafcff";
  ctx.fillText(`${orig.name} · ${tStr} 出发`, 64, 162);

  const prefix = `${Math.round(state.durMin)} 分钟可达  `;
  ctx.font = `500 28px ${fontSans}`;
  ctx.fillStyle = "rgba(176,194,218,0.92)";
  ctx.fillText(prefix, 64, 214);
  const x1 = 64 + ctx.measureText(prefix).width;
  const valStr = Math.round(areaNow).toLocaleString("en-US");
  ctx.font = `800 38px ${fontSans}`;
  ctx.fillStyle = "#ffffff";
  ctx.fillText(valStr, x1, 216);
  const x2 = x1 + ctx.measureText(valStr).width + 8;
  ctx.font = `700 24px ${fontSans}`;
  ctx.fillStyle = rgb(theme.accent, 0.96);
  ctx.fillText("km²", x2, 214);

  // 6. Ultra-compact Bottom Bar: mini 24h curve + clean URL + Theme QR
  const qrSize = 204;
  const qx = W - 64 - qrSize;
  const qy = H - 64 - qrSize;
  const shareUrl = buildShareUrl();

  // Mini 24h breathing sparkline
  const sx = 64, sy = qy + 8, sw = 300, sh = 44;
  const vals = orig.areas_24.map(r => r[5]);
  const vmax = Math.max(...vals, 1);
  const pts = vals.map((v, i) => [sx + (i / 23) * sw, sy + sh - (v / vmax) * (sh - 8) - 4]);
  ctx.beginPath();
  ctx.moveTo(sx, sy + sh);
  pts.forEach(p => ctx.lineTo(p[0], p[1]));
  ctx.lineTo(sx + sw, sy + sh);
  ctx.closePath();
  ctx.fillStyle = rgb(theme.accent, 0.18);
  ctx.fill();
  ctx.beginPath();
  pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p[0], p[1]) : ctx.lineTo(p[0], p[1])));
  ctx.strokeStyle = rgb(theme.accent, 0.92);
  ctx.lineWidth = 3;
  ctx.stroke();

  const hi = Math.max(0, Math.min(23, Math.round(hFloat) % 24));
  const [hx, hy] = pts[hi];
  ctx.beginPath();
  ctx.arc(hx, hy, 8, 0, Math.PI * 2);
  ctx.fillStyle = rgb(theme.accent, 0.42);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(hx, hy, 4, 0, Math.PI * 2);
  ctx.fillStyle = "#ffffff";
  ctx.fill();
  ctx.strokeStyle = rgb(theme.accent);
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.font = `700 30px ${fontSans}`;
  ctx.fillStyle = "#f8fafc";
  ctx.fillText("扫码体验你的出发地", 64, qy + 104);

  const displayUrl = shareUrl.replace(/^https?:\/\//, "");
  const maxUrlW = qx - 64 - 28;
  ctx.font = `500 19px ${fontMono}`;
  if (displayUrl.includes("?")) {
    const qIdx = displayUrl.indexOf("?");
    ctx.fillStyle = rgb(theme.accent, 0.94);
    ctx.fillText(displayUrl.slice(0, qIdx), 64, qy + 142, maxUrlW);
    ctx.fillStyle = "rgba(210,222,240,0.85)";
    ctx.fillText(displayUrl.slice(qIdx), 64, qy + 168, maxUrlW);
  } else {
    ctx.fillStyle = rgb(theme.accent, 0.94);
    ctx.fillText(displayUrl, 64, qy + 148, maxUrlW);
  }

  ctx.font = `400 17px ${fontSans}`;
  ctx.fillStyle = "rgba(148,163,184,0.65)";
  ctx.fillText("© OpenStreetMap contributors · BPR 模型估算", 64, H - 36);

  // Theme-matched rounded QR code
  const qrMat = QREncoder.generate(shareUrl);
  drawThemedQrCanvas(ctx, qrMat, qx, qy, qrSize, theme);

  latestShareUrl = shareUrl;
  latestShareFilename = `${manifest.city_name}_${orig.name}_${tStr.replace(":", "")}_${Math.round(state.durMin)}min.png`;
  latestShareDataUrl = canvas.toDataURL("image/png");
  return latestShareDataUrl;
}

async function doShare(fromLicense = false) {
  if (!fromLicense && !allowUserActionOutsideTutorial()) return;
  if (fromLicense) {
    returnToLicenseAfterShare = true;
    document.getElementById("tutLicenseCard").classList.remove("open");
  } else {
    closeOverlays();
  }
  const modal = document.getElementById("shareModal");
  const previewWrap = modal.querySelector(".share-preview-wrap");
  const imgEl = document.getElementById("sharePreviewImg");
  const loadEl = document.getElementById("shareLoading");
  const dlBtn = document.getElementById("btnDownloadShare");
  const hintEl = document.getElementById("shareHint");
  const urlFallbackEl = document.getElementById("shareUrlFallback");
  const mobile = isMobileShareClient();
  if (previewWrap) {
    previewWrap.classList.toggle("mobile-ripple", mobile);
    previewWrap.classList.remove("ready");
  }
  if (urlFallbackEl) {
    urlFallbackEl.classList.remove("show");
    urlFallbackEl.value = "";
  }
  if (hintEl) {
    hintEl.classList.toggle("mobile-primary", mobile);
    hintEl.textContent = mobile
      ? "长按上方图片 · 保存到相册或转发"
      : "右键图片也可另存为或复制";
  }
  if (dlBtn) {
    dlBtn.style.display = mobile ? "none" : "";
    dlBtn.textContent = "保存图片";
    dlBtn.disabled = true;
    dlBtn.style.opacity = "0.5";
  }
  imgEl.classList.remove("ready");
  loadEl.textContent = "正在生成高清分享图…";
  loadEl.style.display = "flex";
  document.getElementById("scrim").classList.add("open");
  modal.classList.add("open");
  try {
    const dataUrl = await renderSharePoster();
    imgEl.src = dataUrl;
    imgEl.classList.add("ready");
    if (previewWrap) previewWrap.classList.add("ready");
    loadEl.style.display = "none";
    if (dlBtn && !mobile) { dlBtn.disabled = false; dlBtn.style.opacity = ""; }
  } catch (err) {
    console.error(err);
    loadEl.textContent = "生成失败，请重试";
  }
}

async function loadCity(cityId, requestedOriginId = null, fly = true) {
  cancelOriginGrow();
  cancelTimeAnim();
  const cInfo = citiesById[cityId] || citiesById[citiesIndex.default_city];
  state.cityId = cInfo.id;
  state.cityFolder = cInfo.folder;

  const resp = await fetch(`./data/${cInfo.folder}/manifest.json`);
  manifest = await resp.json();
  originsById = {};
  manifest.origins.forEach(o => { originsById[o.id] = o; });
  state.originId = (requestedOriginId && originsById[requestedOriginId])
    ? requestedOriginId
    : (manifest.default_origin || manifest.origins[0].id);

  document.title = `${manifest.city_name} · 一小时能开多远`;
  if (manifest.validation_mape) {
    document.getElementById("aboutValidation").textContent =
      `以${manifest.city_name}为例，模型在多条跨城走廊典型工作日整点实测对比中，综合平均绝对百分比误差（MAPE）为 ${manifest.validation_mape}%。`;
  }
  document.querySelectorAll(".city-tab").forEach(b => b.classList.toggle("active", b.dataset.cid === cInfo.id));

  updateAreaCurveSvg();
  rebuildLandmarkMarkers();
  preloadOriginAll24(state.originId);

  if (map && fly) {
    const gcj = wgsToGcj(originsById[state.originId].wgs[0], originsById[state.originId].wgs[1]);
    map.setZoomAndCenter((manifest.zoom || 9.2) + 0.8, gcj, false, 600);
  }
  if (map) await refreshScene(false);
}

function setAppMode(mode, opts = {}) {
  if (mode === "walk") {
    mode = "metro";
    opts = { ...opts, subView: "walk" };
  }
  if (mode !== "drive" && mode !== "metro") mode = "drive";
  const prev = state.mode;
  state.mode = mode;
  document.body.setAttribute("data-mode", mode);
  document.querySelectorAll("#modeSwitch .mode-btn").forEach(b => {
    const on = b.dataset.mode === mode;
    b.classList.toggle("active", on);
    b.setAttribute("aria-selected", on ? "true" : "false");
  });
  if (mode === "metro") {
    document.body.style.setProperty("--accent", "#38bdf8");
    document.body.style.setProperty("--accent-soft", "rgba(56, 189, 248, 0.20)");
  } else if (prev !== "drive" && manifest) {
    // 回到驾车模式：恢复按出发时刻计算的主题色与 KPI
    refreshScene(false, true).catch(() => {});
  }
  if (prev === "drive" && mode !== "drive") {
    try { stopBreath(); } catch {}
    try { cancelOriginGrow(false, true); } catch {}
    try { cancelTimeAnim(); } catch {}
    try { closeOverlays(); } catch {}
    try { if (tutState.active) endTutorial(true); } catch {}
    if (map) { try { map.setZooms([8, 19]); } catch {} }
  }
  if (prev !== "drive" && mode === "drive") {
    if (map) { try { map.setZooms([8, 15]); } catch {} }
    if (glRenderer) glRenderer.draw();
    const cur = originsById[state.originId];
    if (cur && manifest) {
      document.getElementById("cityNameText").textContent = manifest.city_name;
      document.getElementById("originNameText").textContent = cur.name;
      if (map) {
        try {
          const isMob = window.innerWidth <= 720;
          const curG = wgsToGcj(cur.wgs[0], cur.wgs[1]);
          const z = (manifest.zoom || 9.2) + (isMob ? 0.1 : 0.8);
          map.setZoomAndCenter(z, isMob ? [curG[0], curG[1] - 0.045] : curG, false, 300);
        } catch {}
      }
    }
    const meta = document.getElementById("originMeta");
    if (meta) meta.hidden = true;
  }
  try {
    const sp = new URLSearchParams(location.search);
    if (mode === "drive") sp.delete("mode"); else sp.set("mode", mode);
    const qs = sp.toString();
    history.replaceState(null, "", qs ? `?${qs}` : location.pathname);
  } catch {}
  if (window.MetroModule) window.MetroModule.onModeChange(mode, opts);
}

function decideBasemapInitial({ hasCanvas }) {
  return hasCanvas
    ? { enableFilter: false, addTileLayer: false, diagCode: null }
    : { enableFilter: true, addTileLayer: false, diagCode: null };
}

function decideBasemapDelayed({ hasCanvas, hasTileImg, reqCount, webglLost }) {
  if (webglLost) {
    return { enableFilter: true, addTileLayer: true, diagCode: "E4:WEBGL_LOST" };
  }
  if (!hasCanvas && !hasTileImg && reqCount === 0) {
    return { enableFilter: true, addTileLayer: true, diagCode: "E5:NO_BASEMAP" };
  }
  if (hasCanvas && reqCount === 0) {
    return { enableFilter: false, addTileLayer: false, diagCode: "E7:NO_TILE_REQ" };
  }
  return { enableFilter: !hasCanvas, addTileLayer: false, diagCode: null };
}

async function init() {
  const idxResp = await fetch("./data/cities.json");
  citiesIndex = await idxResp.json();
  citiesIndex.cities.forEach(c => { citiesById[c.id] = c; });

  const tabsEl = document.getElementById("cityTabs");
  tabsEl.innerHTML = citiesIndex.cities.map(c => `<button class="city-tab" data-cid="${c.id}">${c.name}</button>`).join("");
  tabsEl.querySelectorAll(".city-tab").forEach(b => {
    b.onclick = () => { stopBreath(); loadCity(b.dataset.cid, null, true).then(() => renderDrawerList("")); };
  });

  const sp = new URLSearchParams(location.search);
  const reqCity = (sp.get("city") && citiesById[sp.get("city")]) ? sp.get("city") : citiesIndex.default_city;
  const reqFrom = sp.get("from") || null;
  const reqModeRaw = sp.get("mode");
  const reqMode = (reqModeRaw === "metro" || reqModeRaw === "walk") ? reqModeRaw : "drive";
  const hasCustomUrl = sp.has("t") || sp.has("d") || sp.has("from") || sp.has("mode");
  if (sp.get("t")) {
    const rawT = sp.get("t").replace(":", "").padEnd(4, "0");
    const h = parseInt(rawT.slice(0, 2), 10), m = parseInt(rawT.slice(2, 4), 10);
    if (!isNaN(h) && h >= 0 && h <= 23 && !isNaN(m) && m >= 0 && m <= 59) state.timeMin = h * 60 + m;
  }
  if (sp.get("d")) {
    const d = parseInt(sp.get("d"), 10);
    if (!isNaN(d) && d >= 5 && d <= 60) { state.durMin = d; state.renderDurMin = d; }
  }
  if (sp.get("cmp") === "0") state.compare03 = false;

  document.querySelectorAll("#modeSwitch .mode-btn").forEach(b => {
    b.onclick = () => setAppMode(b.dataset.mode);
  });
  setAppMode(reqMode, { initial: true });

  glRenderer = createWebGLOverlay(document.getElementById("glOverlay"));
  await loadCity(reqCity, reqFrom, false);

  bindTimelineScrub();
  updateDurFill();
  document.getElementById("btnOrigin").onclick = openDrawer;
  document.getElementById("btnAbout").onclick = openAbout;
  document.querySelectorAll(".about-link-extra").forEach(b => { b.onclick = openAbout; });
  document.getElementById("btnCloseAbout").onclick = closeOverlays;
  document.getElementById("btnReplayTut").onclick = () => startTutorial(true);
  document.getElementById("scrim").onclick = () => {
    if (document.getElementById("shareModal").classList.contains("open")) {
      closeOverlays();
      return;
    }
    if (tutState.active && (tutState.stepId === "welcome" || tutState.stepId === "license")) return;
    closeOverlays();
  };
  document.getElementById("searchOrigin").oninput = e => renderDrawerList(e.target.value);

  // Tutorial card, next & skip buttons
  document.getElementById("btnTutStart").onclick = () => startTutorial(false);
  document.getElementById("btnTutBrowse").onclick = () => endTutorial(true);
  document.getElementById("tutSkip").onclick = () => endTutorial(true);
  document.getElementById("tutNextBtn").onclick = () => {
    if (!tutState.active || !tutState.inReward) return;
    enterTutStep(tutState.stepIdx + 1);
  };
  document.getElementById("btnTutSwitch").onclick = () => {
    returnToLicenseAfterShare = false;
    endTutorial(true);
    openDrawer();
  };
  document.getElementById("btnTutShare").onclick = () => {
    doShare(true);
  };

  // ---- Duration direct pointer scrub (unified with timeline scrub: smooth click glide + 1:1 drag) ----
  const durTrack = document.getElementById("durSlider");
  const durThumb = document.getElementById("durThumb");
  let durAnimRaf = 0;
  function cancelDurAnim() {
    if (durAnimRaf) { cancelAnimationFrame(durAnimRaf); durAnimRaf = 0; }
  }
  function applyDurLive(val) {
    const d = Math.max(0, Math.min(60, val));
    state.durMin = d;
    state.renderDurMin = d;
    const rDur = Math.round(d);
    document.getElementById("durValLabel").textContent = `${rDur} 分钟`;
    document.getElementById("heroDur").textContent = `${rDur} 分钟`;
    updateDurFill(d);
    updateKpiNumbers();
    glRenderer.draw();
  }
  function commitDurFinal() {
    const snapped = Math.round(state.durMin);
    applyDurLive(snapped);
    Odometer.fast(false);
    updateDestTags();
    refreshScene(false, false);
    tutNotify("dur-release");
  }
  function animateDurTo(targetDur) {
    cancelDurAnim();
    const dst = Math.max(0, Math.min(60, Math.round(targetDur)));
    const src = state.durMin;
    const diff = dst - src;
    if (Math.abs(diff) < 0.5) { commitDurFinal(); return; }
    const durMs = Math.max(200, Math.min(440, 160 + Math.abs(diff) * 4.5));
    const t0 = performance.now();
    Odometer.fast(true);
    function tick(now) {
      const p = Math.min(1, (now - t0) / durMs);
      const eased = 1 - Math.pow(1 - p, 3);
      applyDurLive(src + diff * eased);
      if (p < 1) {
        durAnimRaf = requestAnimationFrame(tick);
      } else {
        durAnimRaf = 0;
        commitDurFinal();
      }
    }
    durAnimRaf = requestAnimationFrame(tick);
  }
  {
    let dragging = false, moved = false, downX = 0, activePointer = null;
    const clientXToDur = (cx) => {
      const rect = durTrack.getBoundingClientRect();
      if (!rect.width) return state.durMin;
      const frac = Math.max(0, Math.min(1, (cx - rect.left) / rect.width));
      return frac * 60;
    };
    const endDurDrag = () => {
      if (!dragging) return;
      const wasMoved = moved;
      dragging = false;
      moved = false;
      if (durThumb) durThumb.classList.remove("dragging");
      if (activePointer !== null && durTrack.hasPointerCapture && durTrack.hasPointerCapture(activePointer)) {
        try { durTrack.releasePointerCapture(activePointer); } catch {}
      }
      activePointer = null;
      if (wasMoved) commitDurFinal();
    };
    durTrack.addEventListener("pointerdown", e => {
      if (e.button !== undefined && e.button !== 0) return;
      if (e.isPrimary === false) return;
      if (tutState.active && tutState.waitingPlayEnd) { stopBreath(false); return; }
      e.preventDefault();
      cancelOriginGrow(false, true);
      dragging = true;
      moved = false;
      downX = e.clientX;
      activePointer = e.pointerId;
      if (durThumb) durThumb.classList.add("dragging");
      try { durTrack.setPointerCapture(e.pointerId); } catch {}
      animateDurTo(clientXToDur(e.clientX));
    });
    window.addEventListener("pointermove", e => {
      if (!dragging || (activePointer !== null && e.pointerId !== activePointer)) return;
      e.preventDefault();
      if (!moved && Math.abs(e.clientX - downX) > 4) {
        moved = true;
        cancelDurAnim();
        Odometer.fast(true);
      }
      if (moved) applyDurLive(clientXToDur(e.clientX));
    }, { passive: false });
    window.addEventListener("pointerup", e => {
      if (!dragging || (activePointer !== null && e.pointerId !== activePointer)) return;
      endDurDrag();
    });
    window.addEventListener("pointercancel", e => {
      if (!dragging || (activePointer !== null && e.pointerId !== activePointer)) return;
      endDurDrag();
    });
  }
  document.querySelectorAll(".tl-tick").forEach(el => {
    el.onclick = () => {
      stopBreath(); dismissHint(); cancelOriginGrow(true, true);
      animateTimeTo(Number(el.dataset.h) * 60, () => tutNotify("time-release"));
    };
  });
  document.getElementById("btnBreath").onclick = toggleBreath;
  document.getElementById("btnCompare").onclick = () => {
    state.compare03 = !state.compare03;
    state.refOpacity = 1.0;
    refreshScene(false);
  };
  document.getElementById("btnShareDesktop").onclick = () => doShare(false);
  document.getElementById("btnShareMobile").onclick = () => doShare(false);
  document.getElementById("btnCloseShare").onclick = closeOverlays;
  document.getElementById("btnCopyShareUrl").onclick = async () => {
    const url = latestShareUrl || buildShareUrl();
    const copied = await copyTextToClipboard(url);
    if (copied) {
      showToast("已复制当前场景链接");
      return;
    }
    const fallbackEl = document.getElementById("shareUrlFallback");
    if (fallbackEl) {
      fallbackEl.value = url;
      fallbackEl.classList.add("show");
      fallbackEl.focus();
      fallbackEl.select();
      fallbackEl.setSelectionRange(0, url.length);
    }
    showToast(isMobileShareClient() ? "请长按上方链接全选复制" : "请按 Ctrl+C 复制上方链接");
  };
  document.getElementById("btnDownloadShare").onclick = () => {
    if (!latestShareDataUrl) return;
    if (isMobileShareClient()) {
      showToast("请长按上方图片保存到相册或转发");
      return;
    }
    const a = document.createElement("a");
    a.href = latestShareDataUrl;
    a.download = latestShareFilename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    showToast("已开始保存高清海报");
  };

  const startOrig = originsById[state.originId];
  const startGcj = wgsToGcj(startOrig.wgs[0], startOrig.wgs[1]);
  const isMobile = window.innerWidth <= 720;
  const initCenter = isMobile ? [startGcj[0], startGcj[1] - 0.045] : startGcj;

  const diagEl = document.getElementById("mapDiag");
  const diagTextEl = document.getElementById("mapDiagText");
  const btnCopyMapDiag = document.getElementById("btnCopyMapDiag");
  const diagCodes = new Map();
  let latestDiagText = "";
  const findBasemapCanvas = () =>
    document.querySelector("#map canvas.amap-layer, #map .amap-layers canvas:not(#glOverlay)");
  const countAmapReqs = () => {
    try {
      if (!performance || typeof performance.getEntriesByType !== "function") return -1;
      return performance.getEntriesByType("resource")
        .filter(e => /vdata\.amap\.com|autonavi\.com|amap\.com\/theme/i.test(e.name || ""))
        .length;
    } catch { return -1; }
  };
  const diagEnv = () => {
    const gl = window.AMap && AMap.Browser && typeof AMap.Browser.webgl === "boolean"
      ? (AMap.Browser.webgl ? 1 : 0)
      : (typeof WebGLRenderingContext !== "undefined" ? 1 : 0);
    const ba = /BiliApp/i.test(navigator.userAgent || "") ? 1 : 0;
    const c = findBasemapCanvas();
    const cs = c ? `${c.width}x${c.height}` : "none";
    const r = countAmapReqs();
    return `[gl=${gl} ba=${ba} c=${cs} r=${r}]`;
  };
  const syncMapDiag = () => {
    if (!diagEl) return;
    if (diagCodes.size === 0) {
      latestDiagText = "";
      if (diagTextEl) diagTextEl.textContent = "";
      else diagEl.textContent = "";
      diagEl.classList.remove("show");
      return;
    }
    latestDiagText = `MAP ${Array.from(diagCodes.values()).join(",")} ${diagEnv()}`;
    if (diagTextEl) diagTextEl.textContent = latestDiagText;
    else diagEl.textContent = latestDiagText;
    diagEl.classList.add("show");
  };
  const reportMapDiag = (key, label = key) => {
    diagCodes.set(key, label);
    syncMapDiag();
  };
  const clearMapDiag = (key) => {
    if (diagCodes.delete(key)) syncMapDiag();
  };
  if (btnCopyMapDiag) {
    btnCopyMapDiag.onclick = async () => {
      if (!latestDiagText) return;
      const payload = `${latestDiagText} | ${window.innerWidth}x${window.innerHeight} | ${navigator.userAgent || ""}`;
      const copied = await copyTextToClipboard(payload);
      showToast(copied ? "已复制错误码，请发给作者排查" : "复制失败，请长按错误码手动复制");
    };
  }

  let tileErrCount = 0;
  window.addEventListener("error", (ev) => {
    const t = ev && ev.target;
    if (t && t.tagName === "IMG" && /amap\.com|autonavi\.com/i.test(t.src || "")) {
      tileErrCount += 1;
      if (tileErrCount >= 2) reportMapDiag("E6_TILE", `E6:TILE_ERR(${tileErrCount})`);
    }
  }, true);

  if (typeof window.AMap === "undefined") {
    reportMapDiag("E1:AMAP_UNDEF");
    return;
  }

  try {
    map = new AMap.Map("map", {
      viewMode: "2D",
      zoom: (manifest.zoom || 9.2) + (isMobile ? 0.1 : 0.8),
      zooms: [8, 19],
      center: initCenter,
      mapStyle: "amap://styles/darkblue",
      animateEnable: true
    });
  } catch (err) {
    console.error(err);
    reportMapDiag("E2:MAP_INIT_ERR");
    return;
  }

  let mapCompleteFired = false;
  const completeTimer = setTimeout(() => {
    if (!mapCompleteFired) reportMapDiag("E3:NO_COMPLETE");
  }, 12000);
  map.on("error", () => reportMapDiag("E6_MAP", "E6:MAP_ERR"));

  const syncDraw = () => {
    if (state.mode === "drive") glRenderer.draw();
    updateCurveTracker((((state.timeMin % 1440) + 1440) % 1440) / 60.0);
  };
  map.on("mapmove", syncDraw);
  map.on("zoomchange", syncDraw);
  map.on("moveend", syncDraw);
  map.on("zoomend", syncDraw);
  map.on("resize", syncDraw);
  window.addEventListener("resize", syncDraw);

  const mapEl = document.getElementById("map");
  if (typeof ResizeObserver === "function" && mapEl) {
    let lastW = mapEl.clientWidth;
    let lastH = mapEl.clientHeight;
    const ro = new ResizeObserver(() => {
      const w = mapEl.clientWidth;
      const h = mapEl.clientHeight;
      if (w > 0 && h > 0 && (w !== lastW || h !== lastH)) {
        lastW = w;
        lastH = h;
        try { map.resize(); } catch {}
        syncDraw();
      }
    });
    ro.observe(mapEl);
  }

  let rasterFallbackLayer = null;
  function activateRasterFallback(addTileLayer) {
    if (mapEl) mapEl.classList.add("amap-raster-dark");
    if (addTileLayer && !rasterFallbackLayer && map && window.AMap && AMap.TileLayer) {
      try {
        rasterFallbackLayer = new AMap.TileLayer({
          zIndex: 2,
          opacity: 1,
          getTileUrl: (x, y, z) =>
            `https://wprd0${((x + y) & 3) + 1}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=7&x=${x}&y=${y}&z=${z}`
        });
        map.add(rasterFallbackLayer);
      } catch {}
    }
  }

  map.on("complete", async () => {
    mapCompleteFired = true;
    clearTimeout(completeTimer);
    clearMapDiag("E3:NO_COMPLETE");
    try { map.setMapStyle("amap://styles/darkblue"); } catch {}
    const basemapCanvas = findBasemapCanvas();
    const hasCanvas = Boolean(basemapCanvas && basemapCanvas.width > 0 && basemapCanvas.height > 0);
    const initDec = decideBasemapInitial({ hasCanvas });
    if (initDec.enableFilter || initDec.addTileLayer) {
      activateRasterFallback(initDec.addTileLayer);
    }
    if (!hasCanvas) {
      // Non-WebGL / raster mode (e.g. BiliApp): enable static #darkBasemapFilter without duplicate TileLayer
      setTimeout(() => {
        const c = findBasemapCanvas();
        const cReady = Boolean(c && c.width > 0 && c.height > 0);
        const hasTileImg = Boolean(document.querySelector("#map img[src*='autonavi.com'], #map img[src*='amap.com']"));
        const d = decideBasemapDelayed({
          hasCanvas: cReady,
          hasTileImg,
          reqCount: countAmapReqs(),
          webglLost: false
        });
        if (d.diagCode) {
          try { map.resize(); } catch {}
          reportMapDiag(d.diagCode);
          if (d.enableFilter || d.addTileLayer) activateRasterFallback(d.addTileLayer);
        }
      }, 2500);
    } else {
      basemapCanvas.addEventListener("webglcontextlost", () => {
        const d = decideBasemapDelayed({ hasCanvas: true, hasTileImg: false, reqCount: 1, webglLost: true });
        if (d.diagCode) reportMapDiag(d.diagCode);
        if (d.enableFilter || d.addTileLayer) activateRasterFallback(d.addTileLayer);
      }, { once: true });
      setTimeout(() => {
        const d = decideBasemapDelayed({ hasCanvas: true, hasTileImg: false, reqCount: countAmapReqs(), webglLost: false });
        if (d.diagCode) reportMapDiag(d.diagCode);
      }, 4000);
    }
    const filterEl = document.getElementById("darkBasemapFilter");
    const glEl = document.getElementById("glOverlay");
    const amapMarkers = document.querySelector("#map .amap-markers");
    if (glEl && amapMarkers && amapMarkers.parentNode) {
      if (filterEl) amapMarkers.parentNode.insertBefore(filterEl, amapMarkers);
      amapMarkers.parentNode.insertBefore(glEl, amapMarkers);
    }
    rebuildLandmarkMarkers();
    const pinEl = document.createElement("div");
    pinEl.className = "origin-pin";
    pinEl.innerHTML = `<svg class="pin-prog-svg" viewBox="0 0 40 40"><defs><mask id="pinProgMask"><circle class="pin-prog-mask-arc" cx="20" cy="20" r="16"/></mask></defs><circle class="pin-prog-track" cx="20" cy="20" r="16"/><circle class="pin-prog-arc" cx="20" cy="20" r="16"/><circle class="pin-prog-beam" cx="20" cy="20" r="16" mask="url(#pinProgMask)"/></svg>`;
    const pinOffset = window.innerWidth <= 720 ? -5 : -7;
    originMarker = new AMap.Marker({
      position: startGcj, content: pinEl, offset: new AMap.Pixel(pinOffset, pinOffset), zIndex: 200
    });
    map.add(originMarker);
    await refreshScene(false, true);
    if (window.MetroModule) window.MetroModule.afterMapReady();
    if (state.mode === "drive" && !hasCustomUrl && safeGetStorage(TUT_KEY) !== "done") {
      setTimeout(() => showWelcomeCard(), 400);
    }
  });
}

window.DriveBridge = {
  get map() { return map; },
  get glRenderer() { return glRenderer; },
  get manifest() { return manifest; },
  state,
  wgsToGcj,
  fmtTimeMin,
  showToast,
  decideBasemapInitial,
  decideBasemapDelayed,
  init,
};
