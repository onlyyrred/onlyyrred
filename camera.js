// Media: scrolling flies a 3D camera through the videos. Raw WebGL2, no dependencies.
// Every <article class="shot"> in index.html becomes one screen, and the camera path
// builds itself from however many there are. Without a graphics card (or with "reduce
// motion" on) the same articles stay a plain list of video players.
// Each <section class="media"> is a scene of its own: its heading is the 3D word, and when one
// scene follows another, the next one fades in while the last one leaves.
document.querySelectorAll('.media').forEach((section, order, sections) => {
  const site = window.yrred;
  const stage = section?.querySelector('.media-stage');
  const articles = [...(stage?.querySelectorAll('.shot') ?? [])];
  if (!site || site.reduced || !articles.length) return;

  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, powerPreference: 'high-performance', failIfMajorPerformanceCaveat: true });
  if (!gl) return;

  const { clamp, pointer } = site;
  const mix = (a, b, t) => a + (b - a) * t;
  const mix3 = (a, b, t) => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
  const range = (value, from, to) => clamp((value - from) / (to - from), 0, 1);
  const smooth = (t) => t * t * (3 - 2 * t);
  const smoother = (t) => t * t * t * (t * (t * 6 - 15) + 10);
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const minus = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

  /* ---------- Timeline, in screens of scrolling ---------- */
  const count = articles.length;
  const INTRO = 1.45; // fly through the title
  const pace = clamp(5 / count, 0.6, 1); // with many videos the camera moves on sooner
  const HOLD = 0.6 * pace; // watch one video
  const TRAVEL = 0.75 * pace; // fly to the next one
  const GATHER = 0.95; // every screen swings into one wall
  const WALL = 0.45;
  const holdStart = (i) => INTRO + i * (HOLD + TRAVEL);
  const holdEnd = (i) => holdStart(i) + HOLD;
  const wallStart = holdEnd(count - 1);
  const length = wallStart + GATHER + WALL;
  const LEAD = 1; // the scene is already in place, fading in, while the section above leaves

  const FLOOR = -1.34;
  const title = stage.querySelector('.media-title').textContent.trim();
  const stretch = clamp(title.length / 6, 1, 1.5); // a longer word is wider, not smaller
  const WORD_WIDTH = 6.4 * stretch;
  const WORD_DEPTH = 0.34;
  const GLYPH = { width: Math.round(1024 * stretch), height: 448 };
  const WORD_HEIGHT = WORD_WIDTH * GLYPH.height / GLYPH.width;

  const screens = articles.map((article, index) => {
    const video = article.querySelector('video');
    return {
      article, video, index,
      title: article.querySelector('h3').textContent,
      side: index % 2 ? 1 : -1, // left, right, left...
      start: Number(video.dataset.start) || 0,
      aspect: 16 / 9, half: [1.6, 0.9],
      weight: 0, hover: 0, shown: -1, dirty: false, live: false, touched: false,
    };
  });

  /* ---------- Shaders ---------- */
  const SHARED = `#version 300 es
    precision highp float;
    uniform vec3 uEye, uSide, uTop, uFront;
    uniform vec2 uLens, uShift, uSize;
    uniform float uTime, uFloor, uFocus, uAperture;

    // Unnormalised on purpose: its length along uFront is 1, so distance along it is depth.
    vec3 ray(vec2 pixel) {
      vec2 n = (pixel / uSize * 2.0 - 1.0 - uShift) * uLens;
      return uFront + uSide * n.x + uTop * n.y;
    }
    vec4 project(vec3 world) {
      vec3 r = world - uEye;
      float z = dot(r, uFront);
      return vec4(dot(r, uSide) / uLens.x + uShift.x * z, dot(r, uTop) / uLens.y + uShift.y * z, z - 0.06, z);
    }
    // Radius of the lens blur for something at this depth, in world units.
    float blurAt(float depth) { return uAperture * abs(depth - uFocus) / uFocus; }
    // Light given off by a picture, compressed so a white video does not fog the whole room.
    vec3 emit(vec3 c) { return c / (0.35 + 3.2 * max(c.r, max(c.g, c.b))); }
    float grain(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }

    // The same folded sine waves as the page background, laid flat as a floor.
    float liquid(vec2 p) {
      for (float i = 1.0; i < 5.0; i++) {
        p += 0.62 / i * cos(i * 1.35 * p.yx + uTime * vec2(0.16, 0.13) + i * vec2(1.7, 4.1));
      }
      return sin(p.x + p.y) * 0.5 + 0.5;
    }
    vec2 slope(vec2 p, float e) {
      float h = liquid(p);
      return vec2(liquid(p + vec2(e, 0.0)) - h, liquid(p + vec2(0.0, e)) - h) / e;
    }
    // Soft lights hanging over the set. Only reflections ever see them.
    vec3 studio(vec3 r) {
      vec2 q = r.xz / max(r.y, 0.08);
      float fade = smoothstep(0.02, 0.3, r.y);
      return fade * (vec3(0.62, 0.78, 1.0) * exp(-pow((q.x + 1.5) / 0.42, 2.0))
        + vec3(0.14, 0.8, 1.0) * exp(-pow((q.x - 1.9) / 0.3, 2.0)) * 0.8);
    }`;

  const FULLSCREEN = `#version 300 es
    void main() { gl_Position = vec4(vec2[3](vec2(-1,-1), vec2(3,-1), vec2(-1,3))[gl_VertexID], 0, 1); }`;

  const ROOM = `${SHARED}
    out vec4 color;
    void main() {
      vec3 d = normalize(ray(gl_FragCoord.xy));
      vec3 c = mix(vec3(0.0008, 0.0010, 0.0018), vec3(0.0030, 0.0062, 0.0100), exp(-abs(d.y) * 7.0));
      if (d.y < -0.0005) {
        float t = (uFloor - uEye.y) / d.y;
        vec3 p = uEye + d * t;
        float near = exp(-t * 0.07);
        vec2 s = slope(p.xz * 0.5, 0.03 + t * 0.006) * near;
        vec3 n = normalize(vec3(-s.x * 0.16, 1.0, -s.y * 0.16));
        float facing = 1.0 - max(dot(-d, n), 0.0);
        vec3 wet = vec3(0.0007, 0.0010, 0.0016) + studio(reflect(d, n)) * (0.016 + 0.2 * pow(facing, 5.0));
        c = mix(c, wet, near);
      }
      color = vec4(c, 1.0);
    }`;

  const SLAB_VERTEX = `${SHARED}
    uniform vec3 uCenter, uRight, uUp;
    uniform vec2 uHalf;
    uniform float uMargin, uMirror;
    out vec2 vLocal;
    out vec3 vWorld;
    void main() {
      vLocal = (vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0) * (uHalf + uMargin);
      vec3 w = uCenter + uRight * vLocal.x + uUp * vLocal.y;
      if (uMirror > 0.5) w.y = 2.0 * uFloor - w.y;
      vWorld = w;
      gl_Position = project(w);
    }`;

  // One video in a slab of glass. uMirror draws its reflection in the liquid floor.
  const SLAB = `${SHARED}
    in vec2 vLocal;
    in vec3 vWorld;
    uniform sampler2D uVideo;
    uniform vec3 uCenter, uRight, uUp, uNormal;
    uniform vec2 uHalf;
    uniform float uMargin, uMirror, uDim, uLock, uLift;
    out vec4 color;
    const float RADIUS = 0.13, DEPTH = 0.1, BEVEL = 0.085;

    float box(vec2 p) {
      vec2 q = abs(p) - uHalf + RADIUS;
      return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - RADIUS;
    }
    vec2 outward(vec2 p) {
      vec2 e = vec2(0.004, 0.0);
      return normalize(vec2(box(p + e.xy) - box(p - e.xy), box(p + e.yx) - box(p - e.yx)) + 1e-6);
    }
    vec3 tap(vec2 p, float lod) {
      vec3 c = textureLod(uVideo, vec2(p.x, -p.y) / uHalf * 0.5 + 0.5, lod).rgb;
      return c * c;
    }
    vec3 picture(vec2 p, float blur, float pixel, vec2 dx, vec2 dy) {
      if (blur < pixel * 1.5) {
        vec2 scale = vec2(0.5, -0.5) / uHalf;
        vec3 c = textureGrad(uVideo, p * scale + 0.5, dx * scale * 0.7, dy * scale * 0.7).rgb;
        return c * c;
      }
      float texel = uHalf.x * 2.0 / float(textureSize(uVideo, 0).x);
      float crisp = max(log2(pixel / texel), 0.0);
      float lod = max(log2(blur / texel * 0.42), crisp);
      float turn = grain(gl_FragCoord.xy) * 6.2831;
      vec3 sum = vec3(0.0);
      for (float i = 0.5; i < 14.0; i++) {
        float a = i * 2.39996 + turn;
        sum += tap(p + vec2(cos(a), sin(a)) * sqrt(i / 14.0) * blur, lod);
      }
      return sum / 14.0;
    }

    void main() {
      vec2 p = vLocal;
      vec2 dx = dFdx(vLocal), dy = dFdy(vLocal);
      float pixel = max(length(dx), length(dy));
      float depth = dot(vWorld - uEye, uFront);
      float blur = blurAt(depth);
      float fade = 1.0;
      if (uMirror > 0.5) {
        if (vWorld.y > uFloor) discard;
        // Where the line of sight meets the floor, and how far it goes on after that.
        vec3 f = mix(uEye, vWorld, (uEye.y - uFloor) / (uEye.y - vWorld.y));
        float beyond = length(vWorld - f);
        vec3 d = normalize(vWorld - uEye);
        vec2 s = slope(f.xz * 0.5, 0.04) * exp(-length(f - uEye) * 0.05);
        p.x += dot(s, uRight.xz) * beyond * 0.045;
        p.y += dot(s, d.xz) * beyond * 0.16;
        blur += 0.012 + beyond * 0.05;
        fade = (0.16 + 0.8 * pow(1.0 - abs(d.y), 4.0)) * exp(-beyond * 0.3) * 0.75;
      }

      float d = box(p);
      float soft = max(blur, pixel * 0.75);
      float cover = smoothstep(soft, -soft, d);

      // Bend the picture towards the rim, the way a thick glass edge does.
      float rim = clamp(1.0 + d / BEVEL, 0.0, 1.0) * step(uMirror, 0.5);
      vec2 n = outward(p);
      vec3 face = picture(p - n * rim * rim * 0.1, blur, pixel, dx, dy) * uDim;
      float clean = exp(-blur * 30.0);
      float lit = pow(abs(dot(n, normalize(vec2(-0.7, 0.8)))), 3.0);
      float line = smoothstep(0.72, 0.98, rim);
      face += (line * (0.05 + lit * 0.75) + rim * rim * 0.03) * clean * mix(0.5, 1.0, uDim) * (1.0 + uLift * 0.8);

      // The side of the slab, seen when the camera passes close to its edge.
      if (uMirror < 0.5 && d > 0.0 && blur < 0.12) {
        vec3 o = vec3(dot(uEye - uCenter, uRight), dot(uEye - uCenter, uUp), dot(uEye - uCenter, uNormal));
        vec3 r = vec3(vLocal, 0.0) - o;
        r /= length(r.xy) + 1e-4;
        float across = DEPTH / (abs(r.z) + 1e-4) / pixel; // how many pixels the side takes up
        bool visible = dot(n, r.xy) < 0.0 && across > 0.5;
        vec3 q = vec3(vLocal, 0.0);
        float away = d;
        for (int i = 0; i < 7 && visible; i++) {
          q += r * max(away, 0.001);
          away = box(q.xy);
          if (away < 0.002 || q.z < -DEPTH) break;
        }
        if (visible && q.z > -DEPTH && away < 0.01) {
          vec2 m = outward(q.xy);
          float band = pow(abs(dot(m, normalize(vec2(-0.7, 0.8)))), 2.0);
          vec3 wall = tap(q.xy - m * 0.1, 4.0) * 0.55 * uDim + vec3(0.72, 0.9, 1.0) * (0.03 + band * 0.22) * (1.0 + q.z / DEPTH * 0.7);
          float sharp = (1.0 - smoothstep(0.03, 0.12, blur)) * smoothstep(0.5, 2.0, across); // melts into the edge when out of focus
          face = mix(face, wall, sharp);
          cover = mix(cover, 1.0, sharp);
        }
      }

      // Light spilling off the screen into the haze around it, softer the further it gets.
      float away = max(d, 0.0);
      float reach = smoothstep(uMargin, 0.0, away);
      vec2 near = clamp(p, -uHalf * 0.72, uHalf * 0.72);
      float wash = 6.8 + min(away * 2.4, 2.2);
      float spread = 0.16 + away * 0.22;
      vec3 spill = (tap(near + vec2(spread, spread), wash) + tap(near - vec2(spread, spread), wash)
        + tap(near + vec2(spread, -spread), wash) + tap(near - vec2(spread, -spread), wash)) * 0.25;
      spill = emit(spill) * uDim * reach * reach * exp(-away * 2.1) * 0.085;

      // Autofocus corners that close in on the video being watched.
      if (uLock > 0.01 && uMirror < 0.5) {
        float gap = 0.1 + 0.3 * (1.0 - uLock);
        vec2 a = abs(vLocal) - uHalf - gap;
        float edge = abs(max(a.x, a.y));
        float corner = step(-0.2, min(a.x, a.y));
        spill += corner * smoothstep(0.0035 + pixel, 0.0035, edge) * uLock * 0.5;
      }
      color = vec4(face * cover + spill * (1.0 - cover), cover) * fade;
    }`;

  const GLOW_VERTEX = `${SHARED}
    uniform vec3 uCenter, uRight, uNormal;
    uniform vec2 uHalf;
    out vec2 vLocal;
    void main() {
      vLocal = (vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0) * vec2(uHalf.x + 3.4, 4.2);
      vec3 w = uCenter + uRight * vLocal.x + vec3(uNormal.x, 0.0, uNormal.z) * vLocal.y;
      w.y = uFloor;
      gl_Position = project(w);
    }`;
  const GLOW = `${SHARED}
    in vec2 vLocal;
    uniform sampler2D uVideo;
    uniform vec2 uHalf;
    uniform float uDim;
    out vec4 color;
    void main() {
      vec2 off = vec2(max(abs(vLocal.x) - uHalf.x * 0.6, 0.0), vLocal.y);
      float fall = exp(-dot(off, off) * 0.34) * smoothstep(1.0, 0.6, max(abs(vLocal.x) / (uHalf.x + 3.4), abs(vLocal.y) / 4.2));
      vec3 c = textureLod(uVideo, vec2(clamp(vLocal.x / uHalf.x * 0.4 + 0.5, 0.1, 0.9), 0.6), 7.5).rgb;
      color = vec4(emit(c * c) * fall * uDim * 0.045, 0.0);
    }`;

  const DUST_VERTEX = `${SHARED}
    uniform vec3 uGlow;
    out float vLight;
    const vec3 ROOM = vec3(11.0, 5.0, 18.0);
    void main() {
      float id = float(gl_VertexID);
      vec3 seed = fract(sin(id * vec3(12.9898, 39.3460, 73.1560)) * 43758.5453);
      vec3 home = seed * ROOM + vec3(sin(uTime * 0.11 + id), uTime * 0.05, cos(uTime * 0.09 + id)) * 0.35;
      vec3 w = mod(home - uEye, ROOM) - ROOM * 0.5 + uEye;
      float depth = dot(w - uEye, uFront);
      float radius = 0.0035 + seed.x * 0.005 + blurAt(max(depth, 0.1)) * 0.3;
      float size = radius / max(depth, 0.1) / uLens.y * uSize.y;
      gl_Position = project(w);
      gl_PointSize = clamp(size, 1.0, 90.0);
      float glow = exp(-dot(w - uGlow, w - uGlow) * 0.09);
      vLight = (0.10 + glow) * min(1.0, 7.0 / (size * size + 2.0)) * smoothstep(0.25, 0.9, depth) * smoothstep(9.0, 6.0, depth) * step(uFloor, w.y);
    }`;
  const DUST = `${SHARED}
    in float vLight;
    out vec4 color;
    void main() {
      float r = length(gl_PointCoord - 0.5) * 2.0;
      color = vec4(vec3(0.72, 0.9, 1.0) * vLight * smoothstep(1.0, 0.55, r), 0.0);
    }`;

  // Lens: bloom, a little colour fringe, and streaks while the camera is moving fast.
  const LENS = `${SHARED}
    uniform sampler2D uScene;
    uniform float uRush;
    out vec4 color;
    void main() {
      vec2 uv = gl_FragCoord.xy / uSize;
      vec2 away = uv - 0.5 - uShift * 0.5;
      float noise = grain(gl_FragCoord.xy + fract(uTime) * 61.0);
      float fringe = 0.0007 + uRush * 0.007;
      vec3 c = vec3(0.0);
      float taps = uRush > 0.01 ? 9.0 : 1.0;
      for (float i = 0.0; i < taps; i++) {
        vec2 at = uv - away * uRush * 0.13 * (i + noise) / taps;
        c += vec3(textureLod(uScene, at + away * fringe, 0.0).r, textureLod(uScene, at, 0.0).g, textureLod(uScene, at - away * fringe, 0.0).b);
      }
      c /= taps;
      vec3 bloom = vec3(0.0);
      for (float l = 3.0; l < 7.0; l++) {
        vec2 o = exp2(l) / uSize * 0.7;
        bloom += textureLod(uScene, uv + o, l).rgb + textureLod(uScene, uv - o, l).rgb
          + textureLod(uScene, uv + vec2(o.x, -o.y), l).rgb + textureLod(uScene, uv + vec2(-o.x, o.y), l).rgb;
      }
      c += emit(bloom / 16.0) * 0.045 * max(1.0 - c, 0.0);
      c *= 1.0 - 0.45 * smoothstep(0.42, 0.95, length((uv - 0.5) * vec2(1.0, 0.9)));
      color = vec4(sqrt(max(c, 0.0)) + (noise - 0.5) / 110.0, 1.0);
    }`;

  // The word, extruded into glass by tracing its distance field.
  const WORD = `${SHARED}
    uniform sampler2D uScene, uGlyph;
    uniform vec3 uWord;
    uniform vec2 uWordHalf;
    uniform float uWordDepth, uSolid;
    out vec4 color;
    const vec2 KEY = vec2(-0.66, 0.75);
    float glyph(vec2 p) { return texture(uGlyph, clamp(p / uWordHalf * 0.5 + 0.5, 0.0, 1.0)).r; }
    vec2 outward(vec2 p) {
      const float e = 0.02;
      return normalize(vec2(glyph(p + vec2(e, 0.0)) - glyph(p - vec2(e, 0.0)), glyph(p + vec2(0.0, e)) - glyph(p - vec2(0.0, e))) + 1e-6);
    }
    // Big soft lights around the letters: white from the upper left, cyan from the right.
    vec3 softbox(vec3 r) {
      return vec3(0.94, 0.97, 1.0) * (0.35 * smoothstep(0.1, 1.0, r.y) + 0.9 * pow(max(dot(r, vec3(-0.64, 0.57, 0.51)), 0.0), 7.0))
        + vec3(0.10, 0.72, 1.0) * 0.8 * pow(max(dot(r, vec3(0.84, -0.26, 0.48)), 0.0), 4.0);
    }
    // The scene behind, split slightly into colours the way thick glass does it.
    vec3 through(vec2 uv, vec2 bend, float lod) {
      return vec3(textureLod(uScene, uv + bend * 0.82, lod).r, textureLod(uScene, uv + bend, lod).g, textureLod(uScene, uv + bend * 1.18, lod).b);
    }
    void main() {
      vec3 d = ray(gl_FragCoord.xy);
      vec3 o = uEye - uWord;
      if (d.z > -0.05) discard;
      float from = max(-o.z / d.z, 0.03), to = (-uWordDepth - o.z) / d.z;
      if (to <= from) discard;
      vec3 view = normalize(d);
      vec2 uv = gl_FragCoord.xy / uSize;
      vec2 p = (o + d * from).xy;
      float front = glyph(p);
      float pixel = from * uLens.y * 2.0 / uSize.y;
      float blur = blurAt(from);
      float soft = max(blur * 0.8, pixel * 0.8);
      float cover = smoothstep(soft, -soft, front);
      float thick = 0.06 / max(from * 0.16, 0.6);

      float rim = clamp(1.0 + front / 0.1, 0.0, 1.0);
      vec2 n = outward(p);
      vec3 normal = normalize(vec3(n * rim * rim * 1.9, 1.0));
      vec3 glass = through(uv, -n * rim * rim * thick, 1.2 + rim * 1.6) * 1.1;
      glass += vec3(0.010, 0.014, 0.020) * (1.4 + p.y);
      glass += softbox(reflect(view, normal)) * (0.03 + rim * rim * 0.5);
      glass += smoothstep(0.78, 0.99, rim) * (0.05 + 0.85 * pow(abs(dot(n, KEY)), 2.5));
      vec3 c = mix(glass, vec3(0.9, 0.915, 0.94), uSolid);

      if (cover < 0.995) {
        // Look for the inner and outer walls behind the front face.
        float lateral = length(d.xy) + 1e-4, t = from, away = front, best = from, least = 1e3;
        for (int i = 0; i < 40; i++) {
          t = min(t + max(away, 0.008) / lateral, to);
          away = glyph((o + d * t).xy);
          if (away < least) { least = away; best = t; }
          if (away < 0.001 || t >= to) break;
        }
        float edge = max(best * uLens.y * 4.0 / uSize.y, blurAt(best) * 0.7);
        float hit = smoothstep(edge, 0.0, least);
        if (hit > 0.0) {
          vec3 q = o + d * best;
          vec2 m = outward(q.xy);
          float back = clamp(-q.z / uWordDepth, 0.0, 1.0);
          float turn = 1.0 - abs(dot(view.xy / (length(view.xy) + 1e-4), m));
          vec3 wall = through(uv, -m * thick * (1.3 - back), 2.4) * 1.05;
          wall += softbox(reflect(view, vec3(m, 0.0))) * (0.28 + 0.5 * turn * turn) * (1.0 - back * 0.5);
          wall += vec3(0.6, 0.82, 1.0) * (0.012 + 0.16 * pow(abs(dot(m, KEY)), 3.0)) * (1.0 - back * 0.8);
          wall += vec3(0.7, 0.9, 1.0) * smoothstep(0.93, 1.0, back) * 0.10; // light caught by the far edge
          wall = mix(wall, vec3(0.30, 0.335, 0.40) * (1.0 - back * 0.6) * (0.75 + 0.25 * m.y), uSolid);
          hit *= 1.0 - smoothstep(0.05, 0.3, blurAt(best)) * 0.45;
          c = mix(wall, c, cover);
          cover += (1.0 - cover) * hit;
        }
      }
      // Dissolve just before the glass would touch the lens.
      cover *= smoothstep(0.05, 0.5, from);
      color = vec4(sqrt(max(c, 0.0)) * cover, cover);
    }`;

  // The word again, lying in the liquid floor.
  const ECHO_VERTEX = `${SHARED}
    uniform vec3 uWord;
    uniform vec2 uWordHalf;
    out vec2 vLocal;
    out vec3 vWorld;
    void main() {
      vLocal = (vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0) * (uWordHalf + 0.3);
      vWorld = uWord + vec3(vLocal, 0.0);
      vWorld.y = 2.0 * uFloor - vWorld.y;
      gl_Position = project(vWorld);
    }`;
  const ECHO = `${SHARED}
    in vec2 vLocal;
    in vec3 vWorld;
    uniform sampler2D uGlyph;
    uniform vec2 uWordHalf;
    uniform float uSolid;
    out vec4 color;
    void main() {
      if (vWorld.y > uFloor) discard;
      vec3 f = mix(uEye, vWorld, (uEye.y - uFloor) / (uEye.y - vWorld.y));
      float beyond = length(vWorld - f);
      vec3 d = normalize(vWorld - uEye);
      vec2 s = slope(f.xz * 0.5, 0.04) * exp(-length(f - uEye) * 0.05);
      vec2 p = vLocal + vec2(s.x * 0.045, dot(s, d.xz) * 0.16) * beyond;
      float soft = blurAt(dot(vWorld - uEye, uFront)) + 0.02 + beyond * 0.05;
      float g = texture(uGlyph, p / uWordHalf * 0.5 + 0.5).r;
      float ink = mix(smoothstep(soft + 0.05, 0.0, abs(g + 0.03)) * 0.5, smoothstep(soft, -soft, g), uSolid);
      color = vec4(vec3(0.80, 0.90, 1.0) * ink * (0.10 + 0.6 * pow(1.0 - abs(d.y), 4.0)) * exp(-beyond * 0.5) * 0.42, 0.0);
    }`;

  // Compiling is only started here. The result is checked later, so the page never waits for it.
  const PROGRAMS = { room: [FULLSCREEN, ROOM], slab: [SLAB_VERTEX, SLAB], glow: [GLOW_VERTEX, GLOW], dust: [DUST_VERTEX, DUST], lens: [FULLSCREEN, LENS], word: [FULLSCREEN, WORD], echo: [ECHO_VERTEX, ECHO] };
  const programs = {};
  const compile = () => Object.entries(PROGRAMS).forEach(([name, sources]) => {
    const program = gl.createProgram();
    sources.forEach((source, index) => {
      const shader = gl.createShader(index ? gl.FRAGMENT_SHADER : gl.VERTEX_SHADER);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    });
    gl.linkProgram(program);
    const places = {};
    programs[name] = { program, at: (uniform) => (places[uniform] ??= gl.getUniformLocation(program, uniform)) };
  });
  const parallel = gl.getExtension('KHR_parallel_shader_compile');
  const compiled = () => !parallel || gl.isContextLost() || Object.values(programs).every(({ program }) => gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR));

  /* ---------- Textures ---------- */
  const hdr = gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float');
  const sharpen = gl.getExtension('EXT_texture_filter_anisotropic');
  const createTexture = (mips) => {
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mips ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    if (mips && sharpen) gl.texParameteri(gl.TEXTURE_2D, sharpen.TEXTURE_MAX_ANISOTROPY_EXT, 4);
    return texture;
  };
  screens.forEach((screen) => {
    screen.texture = createTexture(true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([9, 12, 18, 255]));
  });
  const upload = (screen, source) => {
    gl.bindTexture(gl.TEXTURE_2D, screen.texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.generateMipmap(gl.TEXTURE_2D);
  };
  const setAspect = (screen, width, height) => {
    if (!width || !height || Math.abs(width / height - screen.aspect) < 0.005) return;
    screen.aspect = width / height;
    layout();
  };

  /* ---------- The word as a distance field ---------- */
  // Exact distance transform (Felzenszwalb & Huttenlocher), one row or column at a time.
  const transform = (grid, offset, stride, size, f, v, z) => {
    v[0] = 0; z[0] = -1e20; z[1] = 1e20; f[0] = grid[offset];
    for (let q = 1, k = 0, s = 0; q < size; q += 1) {
      f[q] = grid[offset + q * stride];
      do {
        const r = v[k];
        s = (f[q] - f[r] + q * q - r * r) / (q - r) / 2;
      } while (s <= z[k] && --k > -1);
      k += 1;
      v[k] = q; z[k] = s; z[k + 1] = 1e20;
    }
    for (let q = 0, k = 0; q < size; q += 1) {
      while (z[k + 1] < q) k += 1;
      const r = v[k];
      grid[offset + q * stride] = f[r] + (q - r) * (q - r);
    }
  };
  const word = { at: [0, 0, 0], hole: [0, 0], ready: false, texture: null };
  const buildWord = async () => {
    const { width, height } = GLYPH;
    const heading = stage.querySelector('.media-title');
    const text = title;
    await document.fonts?.load('800 200px Manrope', text).catch(() => {});
    const context = Object.assign(document.createElement('canvas'), { width, height }).getContext('2d', { willReadFrequently: true });
    const family = getComputedStyle(heading).fontFamily;
    const place = (size) => {
      context.font = `800 ${size}px ${family}`;
      return [...text].map((_, i) => context.measureText(text.slice(0, i)).width - i * size * 0.055);
    };
    const end = place(200);
    const size = 200 * (width - 120) / (end.at(-1) + context.measureText(text.at(-1)).width);
    const starts = place(size);
    const ink = context.measureText(text);
    const baseline = (height + ink.actualBoundingBoxAscent - ink.actualBoundingBoxDescent) / 2;
    [...text].forEach((letter, i) => context.fillText(letter, 60 + starts[i], baseline));

    const alpha = context.getImageData(0, 0, width, height).data;
    const outer = new Float64Array(width * height);
    const inner = new Float64Array(width * height);
    for (let i = 0; i < outer.length; i += 1) {
      const a = alpha[i * 4 + 3] / 255;
      const d = 0.5 - a;
      outer[i] = a === 0 ? 1e20 : Math.max(d, 0) ** 2;
      inner[i] = a === 1 ? 1e20 : Math.max(-d, 0) ** 2;
    }
    const f = new Float64Array(Math.max(width, height));
    const v = new Uint16Array(f.length);
    const z = new Float64Array(f.length + 1);
    [outer, inner].forEach((grid) => {
      for (let x = 0; x < width; x += 1) transform(grid, x, width, height, f, v, z);
      for (let y = 0; y < height; y += 1) transform(grid, y * width, 1, width, f, v, z);
    });

    // The camera flies through the roomiest closed counter: in "Roblox" that is an o.
    const open = new Uint8Array(width * height);
    const queue = [0];
    open[0] = 1;
    while (queue.length) {
      const i = queue.pop();
      const x = i % width;
      [x > 0 && i - 1, x < width - 1 && i + 1, i >= width && i - width, i + width].forEach((next) => {
        if (next === false || next >= open.length || open[next] || alpha[next * 4 + 3] > 127) return;
        open[next] = 1;
        queue.push(next);
      });
    }
    const unit = WORD_WIDTH / width;
    const field = new Float32Array(width * height);
    let best = 0;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const i = y * width + x;
        const distance = (Math.sqrt(outer[i]) - Math.sqrt(inner[i])) * unit;
        field[(height - 1 - y) * width + x] = distance;
        if (!open[i] && distance > best) {
          best = distance;
          word.hole = [(x + 0.5 - width / 2) * unit, (height / 2 - y - 0.5) * unit];
        }
      }
    }
    // Two light blur passes take the last pixel steps out of the edges.
    for (let pass = 0; pass < 2; pass += 1) {
      [1, width].forEach((stride) => {
        let behind = field[0];
        for (let i = stride; i < field.length - stride; i += 1) {
          const here = field[i];
          const next = field[i + stride];
          if (stride === 1) { field[i] = behind * 0.25 + here * 0.5 + next * 0.25; behind = here; }
          else field[i] = (field[i - stride] + here * 2 + next) / 4;
        }
      });
    }
    word.texture = createTexture(false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, width, height, 0, gl.RED, gl.FLOAT, field);
    word.ready = true;
    layout();
  };

  /* ---------- Layout: where the screens hang and where the camera stands ---------- */
  let width = 1;
  let height = 1;
  let wide = true;
  let lens = [1, 1];
  let wall = { eye: [0, 0, 0], distance: 6, floor: FLOOR, shift: 0 };
  const layout = () => {
    const aspect = width / height;
    const view = stage.clientHeight;
    wide = aspect > 1.15;
    const tan = Math.tan((wide ? 19 : 28) * Math.PI / 180);
    lens = [tan * aspect, tan];
    // Lens shift that puts something between two heights of the stage. `sink` shares out
    // the space left over: 0 keeps it at the top, 1 at the bottom.
    const between = (from, to, share, sink) => 1 - (2 * from + 2 * (to - from - share * view) * sink) / view - share;
    screens.forEach((screen) => {
      screen.half = screen.aspect < 1 ? [1.25 * screen.aspect, 1.25] : [1.6, 1.6 / screen.aspect];
      // On a phone held upright the words sit under the screen, otherwise just the controls do.
      const from = wide ? 30 : 92;
      const to = wide ? hud.offsetTop - 14 : screen.article.offsetTop - 30;
      const room = clamp((to - from) / view * (wide ? 0.88 : 0.94), 0.2, wide ? 0.68 : 0.5);
      // Far enough back for the screen to fill its share of the frame.
      screen.distance = Math.max(screen.half[0] / ((wide ? 0.58 : 0.9) * lens[0]), screen.half[1] / (room * lens[1]));
      const share = screen.half[1] / screen.distance / lens[1];
      screen.shift = wide
        ? [screen.side * 0.3, Math.max(0, between(from, to, share * 1.14, 1))] // centred, unless that touches the controls
        : [0, between(from, to, share, 0.58)];
      screen.yaw = -screen.side * 0.38;
      screen.view = screen.yaw + screen.side * 0.16;
    });
    const step = Math.max(...screens.map(({ distance }) => distance)) + 4.2;
    screens.forEach((screen) => {
      screen.path = [
        screen.side * (screen.half[0] * Math.cos(screen.yaw) + 0.65),
        0,
        -screen.index * step - Math.cos(screen.view) * screen.distance,
      ];
    });

    // The last shot: everything side by side on a shallow curve.
    const columns = wide ? (count <= 4 ? count : Math.ceil(count / 2)) : (count <= 4 ? 1 : 2);
    const rows = Math.ceil(count / columns);
    const cell = [2 * Math.max(...screens.map(({ half }) => half[0])) + 0.3, 2 * Math.max(...screens.map(({ half }) => half[1])) + 0.34];
    const from = invite.offsetTop + invite.offsetHeight + 22;
    const to = hud.offsetTop - 22;
    let distance = Math.max(4.6, rows * cell[1] / 2 / (Math.max((to - from) / view, 0.2) * lens[1]));
    const bend = () => cell[0] / distance * 1.04; // angle between two columns
    // Step back until the outer edge of the curve fits the frame.
    for (let i = 0; i < 60; i += 1) {
      const angle = (columns - 1) / 2 * bend();
      const half = cell[0] / 2 - 0.15;
      const edge = (Math.sin(angle) * distance + Math.cos(angle) * half) / (Math.cos(angle) * distance - Math.sin(angle) * half);
      if (edge < 0.9 * lens[0]) break;
      distance *= 1.04;
    }
    wall = {
      eye: [0, 0, -(count - 1) * step + 1.4],
      distance,
      floor: Math.min(FLOOR, -(rows * cell[1]) / 2 - 0.5),
      shift: between(from, to, rows * cell[1] / 2 / distance / lens[1], 0.45),
    };
    screens.forEach((screen) => {
      const row = Math.floor(screen.index / columns);
      const inRow = Math.min(columns, count - row * columns);
      const angle = ((screen.index % columns) - (inRow - 1) / 2) * bend();
      screen.slot = [Math.sin(angle) * distance, ((rows - 1) / 2 - row) * cell[1], wall.eye[2] - Math.cos(angle) * distance];
      screen.slotYaw = -angle;
    });

    // The word hangs in front of the first shot, with its counter on the camera's path.
    const first = stand(0, holdStart(0));
    word.at = [first.eye[0] - word.hole[0], 0.1 - word.hole[1], first.eye[2] + 6.2];
    word.distance = WORD_WIDTH / 2 / ((wide ? 0.66 : 0.98) * lens[0]);
  };

  // Where the camera stands to watch one screen. It never fully stops, it drifts.
  const stand = (i, t) => {
    const screen = screens[i];
    const drift = (t - holdStart(i)) / HOLD - 0.5;
    const yaw = screen.view + drift * 0.1;
    const distance = screen.distance * (1 - drift * 0.05);
    return {
      eye: [screen.path[0] + Math.sin(yaw) * distance, 0.05 - drift * 0.06, screen.path[2] + Math.cos(yaw) * distance],
      yaw, roll: 0, zoom: 1,
      shift: screen.shift,
    };
  };

  const camera = { eye: [0, 0, 0], yaw: 0, roll: 0, zoom: 1, shift: [0, 0], focus: 5, aperture: 0.1, gather: 0, solid: 0 };
  const depthOf = (point) => Math.max(0.6, dot(minus(point, camera.eye), [-Math.sin(camera.yaw), 0, -Math.cos(camera.yaw)]));
  const blend = (a, b, t) => ({
    eye: mix3(a.eye, b.eye, t),
    yaw: mix(a.yaw, b.yaw, t),
    roll: 0,
    zoom: 1,
    shift: [mix(a.shift[0], b.shift[0], t), mix(a.shift[1], b.shift[1], t)],
  });

  const aim = (t) => {
    camera.gather = 0;
    camera.solid = 0;
    camera.aperture = 0.15;
    if (t < INTRO) {
      const land = stand(0, t);
      // Already rolling forward while the room fades in, so there is no dead stop before the flight.
      const startZ = word.at[2] + word.distance * (0.97 + 0.4 * (1 - range(t, -1, 0.6)) ** 2);
      const e = smoother(range(t, 0.12, INTRO));
      const z = mix(startZ, land.eye[2], e);
      const before = smooth(range(z, startZ, word.at[2] + 0.4));
      const after = smooth(range(z, word.at[2] - 0.2, land.eye[2]));
      const hole = [word.at[0] + word.hole[0], word.at[1] + word.hole[1]];
      camera.eye = [
        mix(mix(word.at[0], hole[0], before), land.eye[0], after),
        mix(mix(0.1, hole[1], before), land.eye[1], after),
        z,
      ];
      camera.yaw = land.yaw * after;
      camera.roll = Math.sin(Math.PI * range(t, 0.3, INTRO)) * 0.05;
      camera.zoom = 1 + 0.16 * Math.sin(Math.PI * e);
      camera.shift = [land.shift[0] * after, land.shift[1] * after];
      camera.solid = 1 - smooth(range(t, -0.05, 0.42));
      // Rack focus: from the letters to the first screen.
      const rack = smooth(range(before, 0.55, 1));
      camera.focus = mix(Math.max(z - word.at[2], 1.5), depthOf(screens[0].at), rack);
      // Stop down while the letters fly past, so the glass stays readable.
      camera.aperture = mix(0.17, 0.045, smooth(range(t, 0.1, 0.5))) + 0.105 * after;
      return;
    }
    if (t >= wallStart) {
      const e = smoother(range(t, wallStart, wallStart + GATHER));
      const from = stand(count - 1, t);
      Object.assign(camera, blend(from, { eye: wall.eye, yaw: 0, shift: [0, wall.shift] }, e));
      camera.gather = range(t, wallStart, wallStart + GATHER);
      camera.focus = mix(screens[count - 1].distance, wall.distance, e);
      camera.aperture = mix(0.15, 0.03, e);
      return;
    }
    const i = Math.min(count - 1, Math.floor((t - INTRO) / (HOLD + TRAVEL)));
    if (t <= holdEnd(i) || i === count - 1) {
      Object.assign(camera, stand(i, t));
      camera.focus = depthOf(screens[i].at);
      return;
    }
    const raw = range(t, holdEnd(i), holdStart(i + 1));
    const e = smoother(raw);
    Object.assign(camera, blend(stand(i, t), stand(i + 1, t), e));
    const swing = Math.sin(Math.PI * e);
    camera.roll = swing * screens[i].side * 0.075;
    camera.zoom = 1 + swing * 0.2;
    camera.eye[1] += swing * 0.14;
    camera.focus = mix(depthOf(screens[i].at), depthOf(screens[i + 1].at), smooth(range(raw, 0.25, 0.7)));
  };

  // Screens leave the path and swing into the wall, one after another.
  const arrange = () => {
    const picked = Math.max(...screens.map(({ hover }) => hover));
    screens.forEach((screen) => {
      const lag = (count - 1 - screen.index) * 0.5 / Math.max(count, 2);
      const e = smoother(clamp((camera.gather - lag) / (1 - lag), 0, 1));
      screen.at = mix3(screen.path, screen.slot, e);
      // Screens behind the camera arc over it instead of through it.
      if (screen.index < count - 1) screen.at[1] += Math.sin(Math.PI * e) * 3.2;
      screen.angle = mix(screen.yaw, screen.slotYaw, e);
      screen.right = [Math.cos(screen.angle), 0, -Math.sin(screen.angle)];
      screen.normal = [Math.sin(screen.angle), 0, Math.cos(screen.angle)];
      const centre = holdStart(screen.index) + HOLD / 2;
      const near = 1 - smooth(range(Math.abs(time.shown - centre), HOLD / 2 + 0.02, HOLD / 2 + 0.34));
      screen.weight = near;
      screen.dim = Math.max(mix(0.3, 1, near), smooth(camera.gather) * (1 - 0.6 * (picked - screen.hover)), time.shown < INTRO ? 0.85 : 0);
    });
  };

  /* ---------- Page furniture ---------- */
  canvas.className = 'media-canvas';
  canvas.setAttribute('aria-hidden', 'true');
  stage.prepend(canvas);
  section.classList.add('is-live');
  section.style.setProperty('--length', length.toFixed(3));
  section.style.setProperty('--count', count);
  // Each scene starts behind the one before it, so the earlier one has to stay on top to be clicked.
  section.style.zIndex = sections.length - order;

  const icon = (path) => `<svg viewBox="0 0 24 24" aria-hidden="true">${path}</svg>`;
  const SPEAKER = '<path d="M4 9.5v5h3.4L12 18.6V5.4L7.4 9.5Z"/>';
  const hud = document.createElement('div');
  hud.className = 'media-hud';
  hud.innerHTML = `<div class="media-dots glass" role="group" aria-label="Videos">${screens.map(({ title }) => `<button type="button" aria-label="Go to ${title.replace(/"/g, '&quot;')}"><i></i></button>`).join('')}</div>
    <button class="media-sound glass" type="button" aria-pressed="false" aria-label="Sound">${icon(`${SPEAKER}<path class="when-off" d="m15.5 9.5 5 5m0-5-5 5"/><path class="when-on" d="M15.5 9a4.2 4.2 0 0 1 0 6m2.6-8.4a7.6 7.6 0 0 1 0 10.8"/>`)}<span class="sound-hint" aria-hidden="true">${site.canHover ? 'Click' : 'Tap'} for sound</span></button>`;
  const invite = Object.assign(document.createElement('p'), { className: 'media-invite', textContent: section.dataset.invite || (count > 1 ? 'Pick one. Turn it up.' : 'Turn it up.') });
  stage.append(invite, hud);
  const dots = [...hud.querySelectorAll('.media-dots button')];
  const soundButton = hud.querySelector('.media-sound');

  const scrollToTime = (t) => {
    const top = section.offsetTop + (LEAD + t) * stage.clientHeight;
    if (site.travel) site.travel(top); else scrollTo({ top, behavior: 'smooth' });
  };
  dots.forEach((dot, i) => dot.addEventListener('click', () => scrollToTime(holdStart(i) + HOLD * 0.45)));

  screens.forEach((screen) => {
    const { article, video, index } = screen;
    article.classList.add(screen.side < 0 ? 'is-right' : 'is-left'); // the words sit opposite the screen
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'shot-watch glass';
    button.innerHTML = `${icon('<path d="M8 5.2v13.6L19 12Z"/>')}<span>Watch with sound</span>`;
    button.addEventListener('click', () => openTheater(screen));
    article.querySelector('.shot-copy').append(button);
    // Tabbing to a hidden caption brings the camera to it.
    button.addEventListener('focus', () => { if (screen.weight < 0.5 && button.matches(':focus-visible')) scrollToTime(holdStart(index) + HOLD * 0.45); });
    video.controls = false;
    video.muted = true;
    video.loop = true;
    video.addEventListener('loadedmetadata', () => setAspect(screen, video.videoWidth, video.videoHeight));
    if ('requestVideoFrameCallback' in video) {
      const next = () => { screen.dirty = true; video.requestVideoFrameCallback(next); };
      video.requestVideoFrameCallback(next);
    } else {
      video.addEventListener('timeupdate', () => { screen.dirty = true; });
    }
  });
  site.addGlass?.([...stage.querySelectorAll('.glass')]);

  /* Sound follows the camera: the closer a screen is to being in focus, the louder it gets. */
  // It is on from the start, but browsers keep a page silent until the first click, tap or key
  // (scrolling does not count). Until then the videos play muted and the button asks for that click.
  // One switch for every scene.
  if (site.sound === undefined) {
    site.sound = true;
    try { site.sound = sessionStorage.getItem('yrred_sound') !== 'off'; } catch {}
  }
  let unlocked = false;
  let audible = null;
  let pressedWhile = false;
  const unlock = () => { unlocked = true; screens.forEach((screen) => { screen.refused = false; }); };
  ['pointerup', 'keydown'].forEach((type) => addEventListener(type, unlock, { passive: true }));
  const syncSound = () => {
    const allowed = navigator.userActivation ? navigator.userActivation.hasBeenActive : unlocked;
    const waiting = site.sound && !allowed;
    if (audible !== (site.sound && allowed)) {
      audible = site.sound && allowed;
      soundButton.setAttribute('aria-pressed', audible);
    }
    hud.classList.toggle('is-waiting', waiting);
  };
  ['pointerdown', 'keydown'].forEach((type) => soundButton.addEventListener(type, () => { pressedWhile = Boolean(audible); }));
  soundButton.addEventListener('click', () => {
    site.sound = !pressedWhile; // the click that unlocks the sound must not switch it off again
    pressedWhile = site.sound;
    try { sessionStorage.setItem('yrred_sound', site.sound ? 'on' : 'off'); } catch {}
    syncSound();
  });
  // The loop rests in a hidden tab, so stop the music there too.
  document.addEventListener('visibilitychange', () => { if (document.hidden) screens.forEach(({ video }) => video.pause()); });

  /* ---------- Theater: one video, full size, with its own controls ---------- */
  const theater = document.createElement('dialog');
  theater.className = 'theater';
  theater.innerHTML = `<video controls playsinline loop></video><button class="theater-close glass" type="button" aria-label="Close video">${icon('<path class="line" d="m6.5 6.5 11 11m0-11-11 11"/>')}</button>`;
  document.body.append(theater);
  const player = theater.querySelector('video');
  const openTheater = (screen) => {
    const box = frameOf(screen);
    player.style.setProperty('--from-x', `${box.x - innerWidth / 2}px`);
    player.style.setProperty('--from-y', `${box.y - innerHeight / 2}px`);
    player.style.setProperty('--from-scale', clamp(box.width / (innerWidth * 0.9), 0.1, 1).toFixed(3));
    theater.style.setProperty('--aspect', screen.aspect.toFixed(4));
    player.src = screen.video.currentSrc || screen.video.src;
    player.poster = screen.video.poster;
    player.currentTime = screen.live ? screen.video.currentTime : 0;
    theater.setAttribute('aria-label', screen.title);
    theater.showModal();
    player.play().catch(() => {});
  };
  theater.querySelector('.theater-close').addEventListener('click', () => theater.close());
  theater.addEventListener('click', (event) => { if (event.target === theater) theater.close(); });
  theater.addEventListener('close', () => { player.pause(); player.removeAttribute('src'); player.load(); });

  /* ---------- Picking a screen with the pointer ---------- */
  let basis = { side: [1, 0, 0], top: [0, 1, 0], front: [0, 0, -1], lens: [1, 1] };
  const screenAt = (x, y) => {
    const box = canvas.getBoundingClientRect();
    const nx = (((x - box.left) / box.width) * 2 - 1 - camera.shift[0]) * basis.lens[0];
    const ny = (1 - ((y - box.top) / box.height) * 2 - camera.shift[1]) * basis.lens[1];
    const direction = [0, 1, 2].map((k) => basis.front[k] + basis.side[k] * nx + basis.top[k] * ny);
    let found = null;
    let nearest = 30;
    screens.forEach((screen) => {
      const facing = dot(direction, screen.normal);
      if (facing > -0.05) return;
      const t = dot(minus(screen.at, camera.eye), screen.normal) / facing;
      if (t < 0.3 || t > nearest) return;
      const hit = [0, 1, 2].map((k) => camera.eye[k] + direction[k] * t - screen.at[k]);
      if (Math.abs(dot(hit, screen.right)) > screen.half[0] || Math.abs(hit[1]) > screen.half[1]) return;
      nearest = t;
      found = screen;
    });
    return found && (found.weight > 0.5 || camera.gather > 0.8) ? found : null;
  };
  // Centre and width of a screen in CSS pixels, for the theater to grow out of.
  const frameOf = (screen) => {
    const box = canvas.getBoundingClientRect();
    const place = (point) => {
      const r = minus(point, camera.eye);
      const z = Math.max(dot(r, basis.front), 0.1);
      return [
        box.left + (dot(r, basis.side) / z / basis.lens[0] + camera.shift[0] + 1) / 2 * box.width,
        box.top + (1 - dot(r, basis.top) / z / basis.lens[1] - camera.shift[1]) / 2 * box.height,
      ];
    };
    const centre = place(screen.at);
    const edge = (sign) => place([0, 1, 2].map((k) => screen.at[k] + screen.right[k] * screen.half[0] * sign));
    return { x: centre[0], y: centre[1], width: Math.abs(edge(1)[0] - edge(-1)[0]) };
  };
  canvas.addEventListener('click', (event) => {
    const screen = screenAt(event.clientX, event.clientY);
    if (screen) openTheater(screen);
  });

  /* ---------- Drawing ---------- */
  const time = { target: 0, shown: 0 };
  const target = { frame: null, texture: null, levels: 1 };
  let quality = 1;
  const resize = () => {
    const boxWidth = stage.clientWidth;
    const boxHeight = stage.clientHeight;
    // Enough pixels to look sharp, capped so a phone or a 4K screen does not choke.
    const cap = Math.sqrt((boxWidth < 860 ? 1.1e6 : 3.2e6) / (boxWidth * boxHeight));
    const scale = Math.min(devicePixelRatio, 2, cap) * quality;
    const w = Math.max(2, Math.round(boxWidth * scale));
    const h = Math.max(2, Math.round(boxHeight * scale));
    if (w === width && h === height) return;
    width = canvas.width = w;
    height = canvas.height = h;
    if (target.texture) gl.deleteTexture(target.texture);
    target.texture = createTexture(true);
    target.frame ??= gl.createFramebuffer();
    gl.texStorage2D(gl.TEXTURE_2D, Math.floor(Math.log2(Math.max(w, h))) + 1, hdr ? gl.RGBA16F : gl.RGB10_A2, w, h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.frame);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target.texture, 0);
    layout();
  };

  const eased = { x: 0, y: 0, rush: 0 };
  const use = (name, now) => {
    const { program, at } = programs[name];
    gl.useProgram(program);
    gl.uniform3fv(at('uEye'), camera.eye);
    gl.uniform3fv(at('uSide'), basis.side);
    gl.uniform3fv(at('uTop'), basis.top);
    gl.uniform3fv(at('uFront'), basis.front);
    gl.uniform2fv(at('uLens'), basis.lens);
    gl.uniform2fv(at('uShift'), camera.shift);
    gl.uniform2f(at('uSize'), width, height);
    gl.uniform1f(at('uTime'), now % 1800);
    gl.uniform1f(at('uFloor'), mix(FLOOR, wall.floor, smooth(camera.gather)));
    gl.uniform1f(at('uFocus'), camera.focus);
    gl.uniform1f(at('uAperture'), camera.aperture);
    return at;
  };
  const drawScreen = (at, screen, mirror) => {
    gl.bindTexture(gl.TEXTURE_2D, screen.texture);
    gl.uniform3fv(at('uCenter'), screen.at);
    gl.uniform3fv(at('uRight'), screen.right);
    gl.uniform3fv(at('uNormal'), screen.normal);
    gl.uniform2fv(at('uHalf'), screen.half);
    gl.uniform1f(at('uDim'), screen.dim);
    if (mirror === undefined) { gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); return; }
    gl.uniform3f(at('uUp'), 0, 1, 0);
    gl.uniform1f(at('uMirror'), mirror);
    gl.uniform1f(at('uMargin'), mirror ? 0.9 : 1.5);
    gl.uniform1f(at('uLock'), camera.gather > 0 ? 0 : smooth(range(screen.weight, 0.45, 1)));
    gl.uniform1f(at('uLift'), screen.hover);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  };

  const render = (now, delta) => {
    // Camera basis, plus a light sway and the pointer leaning the camera around its subject.
    const ease = 1 - Math.exp(-delta * 4);
    const lean = site.canHover && pointer.moved ? [pointer.x / innerWidth * 2 - 1, pointer.y / innerHeight * 2 - 1] : [0, 0];
    eased.x += (lean[0] - eased.x) * ease;
    eased.y += (lean[1] - eased.y) * ease;
    const offset = [eased.x * 0.22 + Math.sin(now * 0.42) * 0.025, -eased.y * 0.1 + Math.sin(now * 0.57 + 1) * 0.018];
    const yaw = camera.yaw + Math.atan(offset[0] / camera.focus);
    const pitch = -Math.atan(offset[1] / camera.focus);
    const roll = camera.roll + Math.sin(now * 0.31) * 0.003;
    const front = [-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)];
    const flat = [Math.cos(yaw), 0, -Math.sin(yaw)];
    const upright = [Math.sin(yaw) * Math.sin(pitch), Math.cos(pitch), Math.cos(yaw) * Math.sin(pitch)];
    const [c, s] = [Math.cos(roll), Math.sin(roll)];
    basis = {
      front,
      side: flat.map((value, k) => value * c + upright[k] * s),
      top: upright.map((value, k) => value * c - flat[k] * s),
      lens: [lens[0] * camera.zoom, lens[1] * camera.zoom],
    };
    camera.eye = camera.eye.map((value, k) => value + flat[k] * offset[0] + (k === 1 ? offset[1] : 0));

    const order = screens
      .map((screen) => ({ screen, depth: dot(minus(screen.at, camera.eye), front) }))
      .filter(({ screen, depth }) => depth > -screen.half[0] && depth < 40)
      .sort((a, b) => b.depth - a.depth);

    gl.viewport(0, 0, width, height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.frame);
    gl.activeTexture(gl.TEXTURE0);
    gl.disable(gl.BLEND);
    use('room', now);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    let at = use('glow', now);
    order.forEach(({ screen }) => drawScreen(at, screen));
    at = use('slab', now);
    order.forEach(({ screen }) => drawScreen(at, screen, 1));
    order.forEach(({ screen }) => drawScreen(at, screen, 0));
    const wordAhead = word.ready && time.shown < INTRO && camera.eye[2] > word.at[2] - WORD_DEPTH;
    const placeWord = () => {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, word.texture);
      gl.activeTexture(gl.TEXTURE0);
      gl.uniform1i(at('uGlyph'), 1);
      gl.uniform3fv(at('uWord'), word.at);
      gl.uniform2f(at('uWordHalf'), WORD_WIDTH / 2, WORD_HEIGHT / 2);
      gl.uniform1f(at('uWordDepth'), WORD_DEPTH);
      gl.uniform1f(at('uSolid'), camera.solid);
    };
    if (wordAhead) {
      at = use('echo', now);
      placeWord();
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    at = use('dust', now);
    gl.uniform3fv(at('uGlow'), (order.find(({ screen }) => screen.weight > 0.4) ?? order.at(-1))?.screen.at ?? [0, 0, 0]);
    gl.drawArrays(gl.POINTS, 0, wide ? 420 : 220);

    gl.bindTexture(gl.TEXTURE_2D, target.texture);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.disable(gl.BLEND);
    at = use('lens', now);
    gl.uniform1f(at('uRush'), eased.rush);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    if (wordAhead) {
      gl.enable(gl.BLEND);
      at = use('word', now);
      placeWord();
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
  };

  /* ---------- Videos ---------- */
  const tend = (screen, playing, delta) => {
    const { video } = screen;
    if (playing && video.paused && !screen.asked) {
      if (!screen.touched) {
        screen.touched = true;
        video.preload = 'auto';
        if (screen.start) video.currentTime = screen.start;
      }
      screen.asked = true;
      video.play().catch((error) => {
        // Some browsers want a tap before this video may make noise: carry on muted until then.
        if (error.name === 'NotAllowedError' && !video.muted) { screen.refused = true; video.muted = true; }
      }).finally(() => { screen.asked = false; });
    } else if (!playing && !video.paused) video.pause();
    if (screen.dirty && video.readyState >= 2) {
      screen.dirty = false;
      screen.live = true;
      upload(screen, video);
    }
    // Phones ignore volume, so muting does the switching there.
    const wanted = audible && playing && !screen.refused ? Math.max(screen.weight, camera.gather > 0.6 ? screen.hover : 0) : 0;
    const loud = screen.volume = wanted + ((screen.volume ?? 0) - wanted) * Math.exp(-delta * 7); // never a sudden blast
    const muted = !audible || screen.refused || loud < 0.03;
    if (video.muted !== muted) video.muted = muted;
    if (!muted) video.volume = clamp(loud, 0, 1);
  };

  const setStyle = (element, name, value) => {
    if (element.dataset[name] === value) return;
    element.dataset[name] = value;
    element.style.setProperty(`--${name}`, value);
  };
  const dress = () => {
    const t = time.shown;
    screens.forEach((screen, i) => {
      const start = holdStart(i);
      const rise = smooth(range(t, start - 0.16, start + 0.06));
      const leave = smooth(range(t, holdEnd(i) - 0.04, holdEnd(i) + 0.16));
      setStyle(screen.article, 'o', (rise * (1 - leave)).toFixed(3));
      setStyle(screen.article, 'y', `${((1 - rise) * 46 - leave * 46).toFixed(1)}px`);
      screen.article.classList.toggle('is-current', rise * (1 - leave) > 0.5);
      dots[i].classList.toggle('is-current', screen.weight > 0.5);
      if (screen.video.duration) setStyle(dots[i], 'v', (screen.weight > 0.5 ? screen.video.currentTime / screen.video.duration : 0).toFixed(3));
    });
    const gathered = smooth(range(t, wallStart + GATHER * 0.62, wallStart + GATHER));
    setStyle(invite, 'o', (gathered * smooth(stageLight)).toFixed(3));
    setStyle(hud, 'o', (smooth(range(t, INTRO - 0.35, INTRO - 0.1)) * stageLight).toFixed(3));
  };

  /* ---------- Loop ---------- */
  let started = false;
  let slow = 0;
  let drawn = 0;
  let stageLight = 0;
  // Only one scene is normally on screen, but at a handover there are two.
  const report = (covering, inside) => {
    site.covering[covering ? 'add' : 'delete'](section);
    site.inside[inside ? 'add' : 'delete'](section);
    site.covered = site.covering.size > 0;
    site.root.classList.toggle('in-scene', site.inside.size > 0);
  };
  const followed = order < sections.length - 1;
  const tick = (now, delta) => {
    const box = section.getBoundingClientRect();
    const view = stage.clientHeight;
    time.target = clamp(-box.top / view - LEAD, -1, length + 1);
    if (time.snap) { time.shown = time.target; time.snap = false; }
    const before = time.shown;
    time.shown += (time.target - time.shown) * (1 - Math.exp(-delta * 6.5));
    if (!started) return;

    // The room fades in where it stands and out again after the wall, which leaves slowly at first.
    const entering = range(-box.top / view - LEAD, -0.64, -0.06);
    const gone = clamp((view - box.bottom) / view, 0, 1);
    setStyle(stage, 'lift', `${site.canHover ? ((gone - gone * gone) * view).toFixed(1) : 0}px`);
    setStyle(stage, 'melt', `${(Math.min(gone * 2, 0.35) * view).toFixed(0)}px`);
    stage.classList.toggle('is-leaving', gone > 0);
    const leaving = range((box.bottom - view) / view, followed ? -0.42 : -0.7, -0.05);
    const light = Math.min(entering, leaving);
    stageLight = light;
    setStyle(canvas, 'o', smooth(light).toFixed(3));
    report(light > 0.995, time.target > -0.35 && time.target < length + 0.2);
    if (theater.open) { screens.forEach(({ video }) => video.pause()); return; }

    arrange();
    aim(clamp(time.shown, -1, length));
    arrange();
    const speed = Math.abs(time.shown - before) / Math.max(delta, 0.004);
    const moving = time.shown > 0.3 && !(time.shown > INTRO && screens.some(({ weight }) => weight > 0.98));
    eased.rush += ((moving ? clamp(speed * 0.5, 0, 1) : 0) - eased.rush) * (1 - Math.exp(-delta * 7));

    const hovered = site.canHover && pointer.moved && !pointer.over?.closest?.('button, a') ? screenAt(pointer.x, pointer.y) : null;
    canvas.style.cursor = hovered ? 'pointer' : '';
    syncSound();
    const wallPlaying = camera.gather > 0.1;
    screens.forEach((screen, i) => {
      screen.hover += ((hovered === screen ? 1 : 0) - screen.hover) * (1 - Math.exp(-delta * 10));
      const near = time.shown > holdStart(i) - (i ? TRAVEL + 0.3 : INTRO + 1) && time.shown < holdEnd(i) + TRAVEL * 0.7;
      tend(screen, light > 0 && (near || (wallPlaying && count - i <= 4)), delta);
    });
    dress();
    render(now, delta);

    // If the device cannot keep up for most of a second, draw fewer pixels.
    const elapsed = Math.min(now - drawn, 0.2);
    drawn = now;
    slow = elapsed > 1 / 42 ? slow + elapsed : Math.max(0, slow - elapsed * 0.5);
    if (slow > 0.8 && quality > 0.45) { quality *= elapsed > 0.05 ? 0.7 : 0.84; slow = -0.3; resize(); }
  };

  const fallback = () => {
    started = false;
    report(false, false);
    section.classList.remove('is-live');
    canvas.remove();
    hud.remove();
    invite.remove();
    screens.forEach(({ video }) => { video.controls = true; video.pause(); });
  };
  canvas.addEventListener('webglcontextlost', fallback);

  const prepare = async () => {
    compile();
    screens.forEach((screen) => {
      if (!screen.video.poster) { screen.video.preload = 'auto'; return; }
      const poster = new Image();
      poster.src = screen.video.poster;
      poster.decode().then(() => {
        setAspect(screen, poster.naturalWidth, poster.naturalHeight);
        if (!screen.live) upload(screen, poster);
      }).catch(() => {});
    });
    await buildWord();
    while (!compiled()) await new Promise((resolve) => { setTimeout(resolve, 30); });
    if (Object.values(programs).some(({ program }) => !gl.getProgramParameter(program, gl.LINK_STATUS))) { fallback(); return; }
    // One hidden frame now, so the graphics driver does its first-use work before the scene is on screen.
    arrange();
    aim(-0.6);
    arrange();
    render(0, 0.016);
    started = true;
  };

  screens.forEach((screen) => { screen.at = [0, 0, 0]; screen.path = [0, 0, 0]; screen.slot = [0, 0, 0]; });
  resize();
  new ResizeObserver(resize).observe(stage);
  addEventListener('yrred:jump', () => { time.snap = true; });
  time.snap = true;
  // Set up well before the section arrives, but after the page's own entrance.
  let preparing = false;
  const begin = () => { if (!preparing) { preparing = true; prepare(); } };
  const soon = () => (window.requestIdleCallback ? requestIdleCallback(begin, { timeout: 1500 }) : setTimeout(begin, 400));
  const later = () => setTimeout(soon, 1400 + order * 1800); // one scene at a time
  if (site.root.classList.contains('ready')) later(); else addEventListener('yrred:ready', later, { once: true });
  new IntersectionObserver(([entry]) => {
    if (entry.isIntersecting) { begin(); site.tickers.add(tick); return; }
    site.tickers.delete(tick);
    report(false, false);
    screens.forEach(({ video }) => video.pause());
  }, { rootMargin: '30% 0px' }).observe(section);
});
