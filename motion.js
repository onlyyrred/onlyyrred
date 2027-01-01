// Motion layer for the whole page. No dependencies.
// Without this file (or with "reduce motion" on) the site is fully visible and usable.
(() => {
  const root = document.documentElement;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const canHover = matchMedia('(hover: hover) and (pointer: fine)').matches;
  const $$ = (selector, scope = document) => [...scope.querySelectorAll(selector)];
  const clamp = (value, min, max) => Math.min(Math.max(value, min), max);
  const pointer = { x: innerWidth * 0.7, y: innerHeight * 0.35, moved: false, over: null };
  // Shared with camera.js, which runs the Media scene on the same loop.
  const site = window.yrred = { root, reduced, canHover, clamp, pointer, covered: false, covering: new Set(), inside: new Set() };

  /* On a device that cannot keep up, give up the bent glass edges first, then the blur. */
  let strain = -1;
  const relieve = (elapsed) => {
    if (root.classList.contains('plain-glass')) return;
    strain += ((elapsed > 26 ? 1 : 0) - strain) * Math.min(elapsed, 60) / 1100;
    if (strain < 0.6) return;
    strain = -1;
    if (root.classList.contains('refract')) root.classList.remove('refract');
    else root.classList.add('plain-glass');
  };

  /* One animation loop for everything. It stops while the tab is hidden. */
  const tickers = site.tickers = new Set();
  let frame = 0;
  let previous = 0;
  const loop = (now) => {
    relieve(now - previous);
    const delta = Math.min((now - previous) / 1000, 0.05);
    previous = now;
    site.glide?.(delta); // first, so everything else reads this frame's scroll position
    tickers.forEach((tick) => tick(now / 1000, delta));
    frame = requestAnimationFrame(loop);
  };
  const syncLoop = () => {
    cancelAnimationFrame(frame);
    if (document.hidden || reduced) return;
    previous = performance.now();
    frame = requestAnimationFrame(loop);
  };
  document.addEventListener('visibilitychange', syncLoop);

  /* Run a ticker only while its element is near the viewport. */
  const tickWhileVisible = (element, tick) => {
    new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) tickers.add(tick); else tickers.delete(tick);
    }, { rootMargin: '80px' }).observe(element);
  };

  /* ---------- Gliding scroll ---------- */
  // A mouse wheel scrolls in steps. Here each step moves a goal, and the page follows it on a soft
  // spring, so speed builds up and fades instead of jumping. Touch, touchpads, the keyboard and the
  // scrollbar keep the browser's own scrolling.
  const scrollGoal = (element) => {
    const margin = parseFloat(getComputedStyle(element).scrollMarginTop) || 0;
    const padding = parseFloat(getComputedStyle(root).scrollPaddingTop) || 0;
    return clamp(element.getBoundingClientRect().top + scrollY - margin - padding, 0, root.scrollHeight - innerHeight);
  };
  function startGlide() {
    const STIFFNESS = 10.5;
    let mode = null; // 'wheel' follows the goal, 'travel' is a timed trip to one place
    let position = 0;
    let goal = 0;
    let speed = 0;
    let trip = null;
    const stop = () => { mode = null; speed = 0; trip = null; };
    const place = (y) => { position = y; scrollTo({ top: y, behavior: 'instant' }); };

    site.glide = (delta) => {
      if (!mode) return;
      const limit = root.scrollHeight - innerHeight;
      // Something else moved the page, such as content growing above: carry on from there.
      const moved = scrollY - position;
      if (Math.abs(moved) > 2) { position += moved; goal += moved; if (trip) trip.from += moved; }
      goal = clamp(goal, 0, limit);
      if (mode === 'travel') {
        trip.time += delta;
        const t = clamp(trip.time / trip.duration, 0, 1);
        place(trip.from + (goal - trip.from) * t * t * t * (t * (t * 6 - 15) + 10));
        if (t === 1) { const { done } = trip; stop(); done?.(); }
        return;
      }
      // Critically damped spring, solved exactly: the same at any frame rate, and it never overshoots.
      const offset = position - goal;
      const pull = (speed + STIFFNESS * offset) * delta;
      const fade = Math.exp(-STIFFNESS * delta);
      speed = (speed - STIFFNESS * pull) * fade;
      const next = goal + (offset + pull) * fade;
      if (Math.abs(next - goal) < 0.4 && Math.abs(speed) < 12) { place(goal); stop(); return; }
      place(next);
    };
    site.travel = (top, done) => {
      const distance = Math.abs(top - scrollY) / innerHeight;
      position = scrollY;
      goal = top;
      speed = 0;
      trip = { from: position, time: 0, duration: clamp(0.9 + distance * 0.5, 0.9, 2.4), done };
      mode = 'travel';
    };

    addEventListener('wheel', (event) => {
      if (event.defaultPrevented || event.ctrlKey || event.shiftKey || !event.deltaY || !event.cancelable) return;
      if (document.querySelector('dialog[open]')) return;
      const step = event.deltaY * (event.deltaMode === 1 ? 34 : event.deltaMode === 2 ? innerHeight * 0.9 : 1);
      if (mode !== 'wheel' && Math.abs(step) < 50) { stop(); return; } // a touchpad is smooth already
      event.preventDefault();
      if (mode !== 'wheel') {
        stop();
        mode = 'wheel';
        position = goal = scrollY;
      }
      // Turning back answers at once instead of first finishing the old way.
      if ((goal - position) * step < 0) goal = position;
      goal = clamp(goal + step, 0, root.scrollHeight - innerHeight);
    }, { passive: false });
    ['pointerdown', 'touchstart', 'keydown', 'yrred:jump'].forEach((type) => addEventListener(type, stop, { passive: true }));
  }

  /* ---------- WebGL helper ---------- */
  const VERTEX = `#version 300 es
    void main() { gl_Position = vec4(vec2[3](vec2(-1,-1), vec2(3,-1), vec2(-1,3))[gl_VertexID], 0, 1); }`;

  // Compiles in the background where the browser can, so the page never waits for a shader.
  function createProgram(gl, fragment, ready) {
    const parallel = gl.getExtension('KHR_parallel_shader_compile');
    const program = gl.createProgram();
    [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, fragment]].forEach(([type, source]) => {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    });
    gl.linkProgram(program);
    const check = () => {
      if (parallel && !gl.isContextLost() && !gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR)) { setTimeout(check, 20); return; }
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return;
      gl.useProgram(program);
      const cache = {};
      ready((name) => (cache[name] ??= gl.getUniformLocation(program, name)));
    };
    check();
  }

  /* ---------- Black liquid background ---------- */
  const RIPPLES = 6;
  const ripples = new Float32Array(RIPPLES * 3).fill(-100);
  let rippleIndex = 0;
  const addRipple = (x, y) => {
    ripples.set([x, innerHeight - y, performance.now() / 1000], rippleIndex * 3);
    rippleIndex = (rippleIndex + 1) % RIPPLES;
  };

  function startLiquid() {
    const canvas = document.createElement('canvas');
    canvas.className = 'liquid';
    canvas.setAttribute('aria-hidden', 'true');
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, powerPreference: 'low-power' });
    if (!gl) return;
    let uniform;
    const source = `#version 300 es
      precision highp float;
      uniform float uPixel;    // CSS pixels per canvas pixel
      uniform float uTime, uClock, uScroll;
      uniform vec2 uPointer;
      uniform vec3 uRipples[${RIPPLES}];
      out vec4 color;
      float rings = 0.0;

      float surface(vec2 p) {
        // Folded sine waves: cheap, and reads as thick slow liquid.
        for (float i = 1.0; i < 5.0; i++) {
          p += 0.62 / i * cos(i * 1.35 * p.yx + uTime * vec2(0.16, 0.13) + i * vec2(1.7, 4.1));
        }
        return sin(p.x + p.y) * 0.5 + 0.5;
      }

      void main() {
        vec2 px = gl_FragCoord.xy * uPixel;
        vec2 p = px / 620.0 + vec2(0.0, -uScroll / 1500.0);
        vec2 away = px - uPointer;
        float near = exp(-dot(away, away) / 62000.0);
        p -= away / 620.0 * near * 0.55;
        for (int i = 0; i < ${RIPPLES}; i++) {
          float age = uClock - uRipples[i].z;
          if (age < 0.0 || age > 3.5) continue;
          vec2 d = px - uRipples[i].xy;
          float distance = length(d) + 0.001;
          float front = distance - age * 430.0;
          float ring = sin(front * 0.045) * exp(-front * front / 9000.0) * exp(-age * 1.3);
          p += d / distance * ring * 0.13;
          rings += abs(ring);
        }
        float h = surface(p);
        vec2 slope = vec2(dFdx(h), dFdy(h)) * 190.0;
        vec3 normal = normalize(vec3(-slope, 1.0));
        vec3 light = normalize(vec3(-0.45, 0.7, 0.55));
        float sheen = pow(max(dot(normal, light), 0.0), 7.0);
        float edge = pow(1.0 - normal.z, 1.6);
        vec3 base = mix(vec3(0.020, 0.024, 0.032), vec3(0.050, 0.066, 0.092), h);
        vec3 cyan = vec3(0.21, 0.86, 1.0);
        base += sheen * mix(vec3(0.24, 0.29, 0.36), vec3(0.06, 0.30, 0.42), h);
        base += edge * mix(vec3(0.05, 0.07, 0.095), cyan * 0.34, near);
        base += cyan * (near * 0.022 + rings * 0.07);
        // Dither so the dark gradients do not band.
        base += (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 190.0;
        color = vec4(base, 1.0);
      }`;

    const SCALE = 0.5;
    const eased = { x: pointer.x, y: pointer.y, scroll: scrollY };
    const resize = () => {
      canvas.width = Math.max(1, Math.round(innerWidth * SCALE));
      canvas.height = Math.max(1, Math.round(innerHeight * SCALE));
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform1f(uniform('uPixel'), 1 / SCALE);
      if (reduced) draw(0, 0);
    };
    const draw = (time, delta) => {
      if (site.covered) return; // the Media scene is in front of it
      const ease = 1 - Math.exp(-delta * 5);
      eased.x += (pointer.x - eased.x) * ease;
      eased.y += (pointer.y - eased.y) * ease;
      eased.scroll += (scrollY - eased.scroll) * ease;
      gl.uniform1f(uniform('uTime'), (time % 3600) + 20);
      gl.uniform1f(uniform('uClock'), 0);
      // Send ages rather than absolute clocks to keep float precision.
      const ages = ripples.map((value, index) => (index % 3 === 2 ? value - time : value));
      gl.uniform3fv(uniform('uRipples'), ages);
      gl.uniform2f(uniform('uPointer'), eased.x, innerHeight - eased.y);
      gl.uniform1f(uniform('uScroll'), eased.scroll);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    canvas.addEventListener('webglcontextlost', () => { tickers.delete(draw); canvas.remove(); });
    createProgram(gl, source, (locate) => {
      uniform = locate;
      document.body.prepend(canvas);
      addEventListener('resize', resize);
      resize();
      tickers.add(draw);
    });
  }

  /* ---------- Liquid glass: bend whatever is behind each panel's edge ---------- */
  function startGlass() {
    // Only Chromium can refract a backdrop. Other browsers keep the frosted CSS version,
    // and so do phones, where smooth scrolling matters more.
    if (!navigator.userAgentData || navigator.userAgentData.mobile) return;
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('aria-hidden', 'true');
    svg.style.cssText = 'position:absolute;width:0;height:0';
    document.body.append(svg);

    // Red and green hold the x and y bend: strongest at the rim, zero in the middle.
    const lensMap = (width, height, radius, bezel) => {
      const ratio = Math.min(1, 640 / width);
      const w = Math.max(2, Math.round(width * ratio));
      const h = Math.max(2, Math.round(height * ratio));
      const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h });
      const context = canvas.getContext('2d');
      const data = context.createImageData(w, h);
      for (let y = 0; y < h; y += 1) {
        for (let x = 0; x < w; x += 1) {
          const px = (x + 0.5) / ratio - width / 2;
          const py = (y + 0.5) / ratio - height / 2;
          const qx = Math.abs(px) - width / 2 + radius;
          const qy = Math.abs(py) - height / 2 + radius;
          const corner = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
          const depth = radius - corner - Math.min(Math.max(qx, qy), 0);
          const bend = clamp(1 - depth / bezel, 0, 1) ** 2;
          let nx = qx > qy ? 1 : 0;
          let ny = 1 - nx;
          if (qx > 0 && qy > 0) { nx = qx / corner; ny = qy / corner; }
          data.data.set([128 - Math.sign(px) * nx * bend * 127, 128 - Math.sign(py) * ny * bend * 127, 128, 255], (y * w + x) * 4);
        }
      }
      context.putImageData(data, 0, 0);
      return canvas.toDataURL();
    };

    let count = 0;
    site.addGlass = (elements) => elements.forEach((element) => {
      const id = `glass-${count}`;
      count += 1;
      const filter = document.createElementNS(NS, 'filter');
      filter.id = id;
      svg.append(filter);
      let size = '';
      new ResizeObserver(() => {
        const width = element.offsetWidth;
        const height = element.offsetHeight;
        if (!width || !height || size === `${width}x${height}`) return;
        size = `${width}x${height}`;
        const radius = Math.min(parseFloat(getComputedStyle(element).borderTopLeftRadius) || 0, width / 2, height / 2);
        const bezel = Math.min(46, height / 2);
        const strength = Math.min(150, height * 1.1);
        Object.entries({ x: 0, y: 0, width, height, filterUnits: 'userSpaceOnUse', 'color-interpolation-filters': 'sRGB' })
          .forEach(([name, value]) => filter.setAttribute(name, value));
        filter.innerHTML = `<feImage href="${lensMap(width, height, radius, bezel)}" x="0" y="0" width="${width}" height="${height}" preserveAspectRatio="none" result="lens"/>
          <feDisplacementMap in="SourceGraphic" in2="lens" scale="${strength}" xChannelSelector="R" yChannelSelector="G"/>`;
        element.style.setProperty('--lens', `url(#${id})`);
      }).observe(element);
    });
    site.addGlass($$('.glass:not(.release-card)'));
    root.classList.add('refract');
  }

  /* ---------- Music waveform on the release card ---------- */
  function startWave() {
    const canvas = document.querySelector('#release-wave');
    if (!canvas) return;
    const context = canvas.getContext('2d');
    let width = 0;
    let height = 0;
    let levels = [];
    const draw = (time, delta) => {
      const box = canvas.getBoundingClientRect();
      const px = pointer.x - box.left;
      const hovering = canHover && pointer.moved && pointer.y > box.top - 110 && pointer.y < box.bottom + 130;
      const ease = delta ? 1 - Math.exp(-delta * 11) : 1;
      const gap = width / levels.length;
      context.clearRect(0, 0, width, height);
      levels.forEach((level, i) => {
        const beat = Math.max(0, Math.sin(time * 3.4)) ** 6;
        const shape = Math.sin((i + 0.5) / levels.length * Math.PI);
        const noise = Math.abs(Math.sin(i * 0.53 + time * 1.9) * Math.sin(i * 0.21 - time * 1.3) + 0.45 * Math.sin(i * 1.7 + time * 4.1));
        const x = (i + 0.5) * gap;
        const swell = hovering ? Math.exp(-((x - px) ** 2) / 2600) : 0;
        const target = clamp((0.1 + noise * 0.55 + beat * 0.16) * (0.3 + shape * 0.7) + swell * 0.55, 0.04, 1);
        levels[i] = level + (target - level) * ease;
        const bar = levels[i] * height;
        context.fillStyle = `rgb(${Math.round(244 - swell * 190)} ${Math.round(245 - swell * 25)} ${Math.round(248 + swell * 7)})`;
        context.beginPath();
        context.roundRect(x - gap * 0.28, (height - bar) / 2, gap * 0.56, bar, gap);
        context.fill();
      });
    };
    new ResizeObserver(() => {
      const density = Math.min(devicePixelRatio, 2);
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      canvas.width = width * density;
      canvas.height = height * density;
      context.setTransform(density, 0, 0, density, 0, 0);
      levels = new Array(Math.max(12, Math.floor(width / 9))).fill(0.04);
      if (reduced) draw(1.4, 0);
    }).observe(canvas);
    if (!reduced) tickWhileVisible(canvas, draw);
  }

  /* ---------- Text splitting ---------- */
  function splitCharacters(element, nested) {
    let index = 0;
    const visit = (node) => {
      [...node.childNodes].forEach((child) => {
        if (child.nodeType === Node.ELEMENT_NODE) { visit(child); return; }
        if (child.nodeType !== Node.TEXT_NODE) return;
        const parts = child.textContent.split(/(\s+)/).filter(Boolean).map((part) => {
          if (!part.trim()) return ' ';
          const word = document.createElement('span');
          word.className = 'word';
          [...part].forEach((character) => {
            const span = document.createElement('span');
            span.className = 'char';
            span.style.setProperty('--i', index);
            index += 1;
            if (nested) span.append(Object.assign(document.createElement('span'), { textContent: character }));
            else span.textContent = character;
            word.append(span);
          });
          return word;
        });
        child.replaceWith(...parts);
      });
    };
    const label = element.getAttribute('aria-label') || element.textContent.trim();
    visit(element);
    element.setAttribute('aria-label', label);
    $$('.word', element).forEach((word) => word.setAttribute('aria-hidden', 'true'));
  }

  /* Big wordmarks get heavier away from the cursor and thinner under it. */
  function startLetterWeights() {
    if (!canHover) return;
    $$('[data-letters]').forEach((element) => {
      const letters = $$('.char', element).map((node) => ({ node, weight: 800, shown: 800 }));
      tickWhileVisible(element, (time, delta) => {
        if (!pointer.moved) return;
        const ease = 1 - Math.exp(-delta * 9);
        const boxes = letters.map(({ node }) => node.getBoundingClientRect());
        letters.forEach((letter, i) => {
          const box = boxes[i];
          const dx = pointer.x - (box.left + box.width / 2);
          const dy = pointer.y - (box.top + box.height / 2);
          const reach = box.height * 0.75;
          const target = 800 - 560 * Math.exp(-(dx * dx + dy * dy) / (reach * reach));
          letter.weight += (target - letter.weight) * ease;
          const rounded = Math.round(letter.weight);
          if (rounded === letter.shown) return;
          letter.shown = rounded;
          letter.node.style.setProperty('--w', rounded);
        });
      });
    });
  }

  /* ---------- Scroll scenes ---------- */
  // Each scene is told how far it has scrolled through --p, from 0 to 1. The value glides
  // after the real scroll position, so a stepped mouse wheel still moves things smoothly.
  function startScenes() {
    const pinned = (element) => () => {
      const box = element.getBoundingClientRect();
      return clamp(-box.top / Math.max(box.height - innerHeight, 1), 0, 1);
    };
    const entering = (element, distance = 0.8) => () => clamp((innerHeight - element.getBoundingClientRect().top) / (innerHeight * distance), 0, 1);
    const write = (element, name = '--p') => (value) => element.style.setProperty(name, value.toFixed(4));
    const scenes = [];
    const add = (measure, apply) => scenes.push({ measure, apply, target: 0, shown: null });

    const intro = document.querySelector('.intro');
    if (intro) add(() => clamp(scrollY / innerHeight, 0, 1.2), write(intro, '--hs'));

    const about = document.querySelector('.about-section');
    const copy = about?.querySelector('[data-scrub]');
    if (copy) {
      const words = splitWords(copy);
      const shown = [];
      add(pinned(about), (value) => {
        // A soft edge moves through the text, a few words wide.
        const front = (value / 0.84) * (words.length + 7);
        words.forEach((word, i) => {
          const opacity = clamp((front - i) / 7, 0.14, 1).toFixed(2);
          if (shown[i] !== opacity) { shown[i] = opacity; word.style.opacity = opacity; }
        });
      });
    }

    if (about) softenPin(about);

    const wall = document.querySelector('.gfx-wall');
    if (wall) add(entering(wall, 0.72), write(wall));

    const stack = document.querySelector('.stack');
    if (stack) {
      const [first, second] = stack.children;
      add(entering(first, 0.75), write(stack, '--in'));
      add(entering(second, 0.86), write(stack, '--over'));
    }
    const bento = document.querySelector('.bento');
    if (bento) add(entering(bento), write(bento));

    // A jump lands everywhere at once instead of gliding past every scene.
    addEventListener('yrred:jump', () => scenes.forEach((scene) => { scene.shown = null; }));
    tickers.add((time, delta) => {
      const ease = 1 - Math.exp(-delta * 9);
      scenes.forEach((scene) => { scene.target = scene.measure(); });
      scenes.forEach((scene) => {
        if (scene.shown === scene.target) return;
        const next = scene.shown === null ? scene.target : scene.shown + (scene.target - scene.shown) * ease;
        scene.shown = Math.abs(scene.target - next) < 0.0004 ? scene.target : next;
        scene.apply(scene.shown);
      });
    });
  }

  // A pinned block normally stops dead, and leaves just as suddenly. This lets it brake over the
  // last stretch and pick up speed again on the way out, where it also makes room for Media.
  function softenPin(section) {
    const pin = section.firstElementChild;
    const media = document.querySelector('.media');
    const ease = (distance, reach) => (distance <= 0 || distance >= reach ? 0 : (distance * distance * (2 * reach - distance)) / (reach * reach) - distance);
    let last = '';
    tickWhileVisible(section, () => {
      const box = section.getBoundingClientRect();
      const reach = innerHeight * 0.55;
      const gone = innerHeight - box.bottom;
      const shift = canHover ? ease(box.top, reach) - ease(gone, reach) : 0;
      const opacity = media?.classList.contains('is-live') ? 1 - clamp(gone / (innerHeight * 0.36), 0, 1) : 1;
      const next = `${shift.toFixed(1)} ${opacity.toFixed(3)}`;
      if (next === last) return;
      last = next;
      pin.style.translate = `0 ${shift.toFixed(1)}px`;
      pin.style.opacity = opacity.toFixed(3);
    });
  }

  /* Wrap every word, keeping inline tags such as <b> in place. */
  function splitWords(element) {
    const label = element.textContent.trim().replace(/\s+/g, ' ');
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    nodes.forEach((node) => node.replaceWith(...node.textContent.split(/(\s+)/).filter(Boolean).map((part) => (
      part.trim() ? Object.assign(document.createElement('span'), { className: 'scrub', textContent: part }) : ' '))));
    const wrap = document.createElement('span');
    wrap.setAttribute('aria-hidden', 'true');
    wrap.append(...element.childNodes);
    element.append(Object.assign(document.createElement('span'), { className: 'sr-only', textContent: label }), wrap);
    return $$('.scrub', wrap);
  }

  /* ---------- Navigation ---------- */
  function startNavigation() {
    const topbar = document.querySelector('.topbar');
    const nav = topbar?.querySelector('.topbar-nav');
    if (!nav) return;
    const links = $$('a[href^="#"]', nav);
    // A link can stand for several sections: those marked data-nav="its id" count too.
    const sections = links.map((link) => [document.querySelector(link.hash), ...$$(`[data-nav="${link.hash.slice(1)}"]`)]);
    let current = null;
    let hovered = null;
    const mark = () => {
      const link = hovered ?? current;
      nav.classList.toggle('has-mark', Boolean(link?.offsetWidth)); // some links are hidden on phones
      if (!link) return;
      nav.style.setProperty('--x', `${link.offsetLeft}px`);
      nav.style.setProperty('--w', `${link.offsetWidth}px`);
    };
    links.forEach((link) => {
      link.addEventListener('pointerenter', () => { if (canHover) { hovered = link; mark(); } });
      link.addEventListener('pointerleave', () => { hovered = null; mark(); });
    });
    let lastY = scrollY;
    let queued = false;
    const update = () => {
      queued = false;
      const y = scrollY;
      if (Math.abs(y - lastY) > 6) {
        topbar.classList.toggle('is-tucked', y > lastY && y > 240);
        lastY = y;
      }
      const index = sections.findLastIndex((group) => group.some((section) => {
        const box = section.getBoundingClientRect();
        return scrollGoal(section) - scrollY < innerHeight * 0.5 - 104 && box.bottom > innerHeight * 0.4;
      }));
      const next = links[index] ?? null;
      if (next === current) return;
      current?.removeAttribute('aria-current');
      next?.setAttribute('aria-current', 'true');
      current = next;
      mark();
    };
    addEventListener('scroll', () => {
      if (!queued) { queued = true; requestAnimationFrame(update); }
    }, { passive: true });
    addEventListener('resize', () => { update(); mark(); });
    document.fonts?.ready.then(mark);
    update();
  }

  /* ---------- Jumps: far links ride a wave of liquid instead of racing past every scene ---------- */
  function startJumps() {
    const RISE = 720;
    const wave = '<svg viewBox="0 0 100 140" preserveAspectRatio="none"><path d="M0 13C18 0 34 2 50 10S82 21 100 8V128C82 140 66 136 50 129S18 119 0 131Z"/></svg>';
    const cover = document.createElement('div');
    cover.className = 'page-cover';
    cover.setAttribute('aria-hidden', 'true');
    cover.innerHTML = `${wave}${wave}<span class="cover-title"><span class="cover-label"></span></span>`;
    document.body.append(cover);
    let busy = false;
    document.addEventListener('click', (event) => {
      if (event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = event.target.closest?.('a[href^="#"]');
      const target = link && link.hash.length > 1 && document.querySelector(link.hash);
      if (!target) return;
      event.preventDefault();
      if (busy) return;
      const arrive = () => {
        root.style.scrollBehavior = 'auto';
        if (location.hash === link.hash) target.scrollIntoView();
        else location.hash = link.hash; // a real navigation: history and keyboard focus follow it
        root.style.scrollBehavior = '';
      };
      const top = scrollGoal(target);
      if (Math.abs(top - scrollY) < innerHeight * 1.6) { site.travel(top, arrive); return; }
      busy = true;
      cover.querySelector('.cover-label').textContent = target.dataset.label || link.textContent.trim();
      cover.className = 'page-cover is-rising';
      setTimeout(() => {
        arrive();
        dispatchEvent(new Event('yrred:jump'));
        setTimeout(() => { cover.className = 'page-cover is-draining'; }, 120);
        setTimeout(() => { cover.className = 'page-cover'; busy = false; }, 1200);
      }, RISE);
    });
  }

  /* ---------- Scroll cue: an arrow at the bottom of the hero, and again under About, until Media ---------- */
  function startCue() {
    const about = document.querySelector('.about-section');
    if (!about) return;
    const cue = document.createElement('button');
    cue.type = 'button';
    cue.className = 'scroll-cue';
    cue.setAttribute('aria-label', 'Scroll down');
    cue.innerHTML = '<svg viewBox="0 0 24 64" aria-hidden="true"><path d="M12 2v58M3 50l9 10 9-10"/><path class="cue-drop" pathLength="100" d="M12 2v58"/></svg><span>Scroll</span>';
    document.body.append(cue);
    // It steps aside for anything that would pass behind it.
    const others = $$('.intro .hero-name, .intro-copy > *:not(.hero-actions), .hero-actions > *, .hero-visual, .about-section h2, .about-copy, .cookie-banner');
    let shown = null;
    const update = () => {
      const end = about.getBoundingClientRect().bottom;
      let show = end > innerHeight * 0.94;
      if (show) {
        const box = cue.getBoundingClientRect();
        show = !others.some((element) => {
          const other = element.getBoundingClientRect();
          return other.width && !element.matches('.is-dismissed')
            && other.left < box.right + 16 && other.right > box.left - 16 && other.top < box.bottom + 16 && other.bottom > box.top - 18;
        });
      }
      if (show === shown) return;
      shown = show;
      cue.classList.toggle('is-shown', show);
    };
    cue.addEventListener('click', () => {
      // First stop: About with its text lit up. Then Media.
      const reading = about.offsetTop + Math.max(about.offsetHeight - innerHeight, 0) * 0.86;
      const media = document.querySelector('#media');
      const top = scrollY < reading - innerHeight * 0.3 || !media ? reading : scrollGoal(media);
      if (site.travel) site.travel(top); else scrollTo({ top });
    });
    if (!reduced) { tickers.add(update); return; }
    ['scroll', 'resize', 'click', 'load'].forEach((type) => addEventListener(type, update, { passive: true }));
    update();
  }

  /* ---------- Landing: opening the site on a link such as /#stats ---------- */
  // Arrive at the section straight away, and stay on it while late content above it still grows.
  function startLanding() {
    const target = location.hash.length > 1 && document.getElementById(location.hash.slice(1));
    if (!target || performance.getEntriesByType('navigation')[0]?.type !== 'navigate') return;
    root.style.scrollBehavior = 'auto';
    const observer = new ResizeObserver(() => {
      target.scrollIntoView();
      dispatchEvent(new Event('yrred:jump'));
    });
    const release = () => {
      observer.disconnect();
      root.style.scrollBehavior = '';
    };
    observer.observe(document.body);
    ['wheel', 'touchstart', 'pointerdown', 'keydown'].forEach((type) => addEventListener(type, release, { once: true, passive: true }));
    addEventListener('load', () => setTimeout(release, 3000), { once: true });
  }

  /* ---------- Reveals ---------- */
  function startReveals() {
    const observer = new IntersectionObserver((entries) => entries.forEach((entry) => {
      // Anything already scrolled past (anchor jumps, reloads) shows too.
      if (!entry.isIntersecting && entry.boundingClientRect.top > 0) return;
      entry.target.classList.add('is-in');
      observer.unobserve(entry.target);
    }), { threshold: 0.12 });
    const watch = () => $$('[data-reveal], [data-split]').forEach((element) => observer.observe(element));
    // app.js adds the channel rows, so wait until every deferred script has run.
    if (root.classList.contains('ready')) addEventListener('DOMContentLoaded', watch, { once: true });
    else addEventListener('yrred:ready', watch, { once: true });
  }

  /* ---------- Pointer ---------- */
  function startPointer() {
    addEventListener('pointermove', (event) => {
      Object.assign(pointer, { x: event.clientX, y: event.clientY, moved: true, over: event.target });
    }, { passive: true });
    addEventListener('pointerdown', (event) => addRipple(event.clientX, event.clientY), { passive: true });
    if (!canHover) return;

    document.addEventListener('pointermove', (event) => {
      const element = event.target.closest?.('[data-pointer]');
      if (!element) return;
      const box = element.getBoundingClientRect();
      element.style.setProperty('--mx', `${event.clientX - box.left}px`);
      element.style.setProperty('--my', `${event.clientY - box.top}px`);
    }, { passive: true });

    const follow = (element, move, properties) => {
      element.addEventListener('pointermove', (event) => {
        const box = element.getBoundingClientRect();
        move((event.clientX - box.left) / box.width - 0.5, (event.clientY - box.top) / box.height - 0.5, box);
      }, { passive: true });
      element.addEventListener('pointerleave', () => properties.forEach((name) => element.style.removeProperty(name)));
    };
    $$('[data-tilt]').forEach((element) => {
      const amount = Number(element.dataset.tilt);
      follow(element, (x, y) => {
        element.style.setProperty('--ry', `${(x * amount).toFixed(2)}deg`);
        element.style.setProperty('--rx', `${(-y * amount).toFixed(2)}deg`);
      }, ['--rx', '--ry']);
    });
    $$('[data-magnetic]').forEach((element) => follow(element, (x, y, box) => {
      element.style.setProperty('--tx', `${(x * Math.min(box.width, 90) * 0.3).toFixed(1)}px`);
      element.style.setProperty('--ty', `${(y * box.height * 0.45).toFixed(1)}px`);
    }, ['--tx', '--ty']));
    const thumb = document.querySelector('.latest-thumb');
    if (thumb) follow(thumb, (x, y, box) => {
      thumb.style.setProperty('--px', `${(x * box.width * 0.7).toFixed(1)}px`);
      thumb.style.setProperty('--py', `${(y * box.height * 0.6).toFixed(1)}px`);
    }, ['--px', '--py']);
  }

  /* ---------- Start ---------- */
  startLiquid();
  startGlass();
  startWave();
  startNavigation();
  startLanding();
  startCue();
  if (reduced) return;

  $$('[data-letters]').forEach((element) => splitCharacters(element, true));
  $$('[data-split]').forEach((element) => splitCharacters(element, false));
  root.classList.add('motion');
  startGlide();
  startReveals();
  startScenes();
  startJumps();
  startPointer();
  startLetterWeights();
  const open = () => addRipple(innerWidth / 2, innerHeight / 2);
  if (root.classList.contains('ready')) open(); else addEventListener('yrred:ready', open, { once: true });
  syncLoop();
})();
