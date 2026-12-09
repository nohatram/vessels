// The sign-in page's picture: a sea made of dots, with a few vessels crossing it.
// Rows of dots on a flat plane seen from above the water; waves lift them, vessels light the ones they pass.
import ball1 from './ball-1.png'
import ball2 from './ball-2.png'

const STEP = 0.62, HEIGHT = 4.2, FAR = 58
const FLEET = [
  { z: 9.5, v: 0.34, at: 0.60 }, { z: 13, v: -0.28, at: 0.34 },
  { z: 18, v: 0.42, at: 0.20 }, { z: 23, v: 0.3, at: 0.78 },
  { z: 31, v: -0.5, at: 0.64 }, { z: 41, v: 0.55, at: 0.44 },
]
const wave = (x, z, t) =>
  Math.sin(x * 0.42 + t * 0.55) * 0.17 + Math.sin(z * 0.5 - t * 0.7 + x * 0.16) * 0.2 + Math.sin((x - z) * 0.23 + t * 0.32) * 0.16

// A ball's own colors, smeared outward and faded to nothing. Drawn once, then reused every frame.
function glow(ball) {
  const n = 128, c = Object.assign(document.createElement('canvas'), { width: n, height: n }), g = c.getContext('2d')
  const tiny = Object.assign(document.createElement('canvas'), { width: 5, height: 5 })
  tiny.getContext('2d').drawImage(ball, 12, 12, ball.naturalWidth - 24, ball.naturalHeight - 24, 0, 0, 5, 5)
  g.imageSmoothingQuality = 'high'
  g.drawImage(tiny, 0, 0, n, n)
  const fade = g.createRadialGradient(n / 2, n / 2, n * 0.16, n / 2, n / 2, n / 2)
  for (const [at, a] of [[0, 0.9], [0.25, 0.48], [0.5, 0.2], [0.75, 0.06], [1, 0]]) fade.addColorStop(at, `rgba(0,0,0,${a})`)
  g.globalCompositeOperation = 'destination-in'
  g.fillStyle = fade
  g.fillRect(0, 0, n, n)
  return c
}

export function sea() {
  const cv = document.createElement('canvas')
  cv.className = 'sea'
  cv.setAttribute('aria-hidden', 'true')
  document.body.prepend(cv)
  const g = cv.getContext('2d'), still = matchMedia('(prefers-reduced-motion:reduce)')
  const balls = [ball1, ball2].map(src => { const b = new Image(); b.onload = () => { b.glow = glow(b); draw() }; b.src = src; return b })
  let W, H, raf = 0, last = 0, t = 40

  function draw() {
    const ink = getComputedStyle(document.documentElement).getPropertyValue('--ink').trim()
    const horizon = H * (W < 640 ? 0.5 : 0.42), f = Math.max(H, 620) * 0.92
    g.clearRect(0, 0, W, H)
    const ships = FLEET.map((s, i) => {
      const half = (W / 2) * s.z / f + 3, span = half * 2
      const x = ((s.at * span + s.v * (t - 40)) % span + span) % span - half
      return { ...s, ball: i % 2, x, dir: Math.sign(s.v) }
    })
    g.fillStyle = ink
    for (let z = FAR; z > 4; z -= STEP) {
      const k = f / z
      if (horizon + HEIGHT * k > H + 40) break
      const n = Math.ceil((W / 2) / k / STEP) + 1
      const mist = Math.min(1, (FAR - z) / 26)
      const near = ships.filter(s => Math.abs(s.z - z) < 1.5)
      for (let i = -n; i <= n; i++) {
        const x = i * STEP, h = wave(x, z, t)
        let lit = 0
        for (const s of near) {
          const behind = (s.x - x) * s.dir
          if (behind > 0 && behind < 9) lit = Math.max(lit, (1 - behind / 9) * Math.exp(-((Math.abs(z - s.z) - behind * 0.11) ** 2) * 5))
        }
        const crest = (h + 0.53) / 1.06
        const r = k * (0.011 + crest * crest * 0.034 + lit * 0.03)
        g.globalAlpha = mist * Math.min(1, 0.12 + crest * crest * 0.62 + lit * 0.5)
        const px = W / 2 + x * k, py = horizon + (HEIGHT - h) * k
        if (r < 1) g.fillRect(px - r, py - r, r * 2, r * 2)
        else { g.beginPath(); g.arc(px, py, r, 0, 6.284); g.fill() }
      }
    }
    g.globalAlpha = 1
    for (const s of ships.sort((a, b) => b.z - a.z)) {
      const k = f / s.z
      const r = Math.max(3.5, k * 0.19), y = horizon + (HEIGHT - wave(s.x, s.z, t) - 0.12) * k
      const ball = balls[s.ball]
      if (!ball.glow) continue
      const x = W / 2 + s.x * k, o = r * 2.5
      g.globalAlpha = 0.5
      g.drawImage(ball.glow, x - o, y - o, o * 2, o * 2)
      g.globalAlpha = 1
      g.drawImage(ball, x - r, y - r, r * 2, r * 2)
    }
  }
  function size() {
    const d = Math.min(devicePixelRatio || 1, 2)
    W = innerWidth; H = innerHeight
    cv.width = W * d; cv.height = H * d
    g.setTransform(d, 0, 0, d, 0, 0)
    g.imageSmoothingQuality = 'high'
    draw()
  }
  function tick(now) {
    raf = requestAnimationFrame(tick)
    if (now - last < 30) return
    t += Math.min(0.1, (now - last) / 1000); last = now
    draw()
  }
  function run() { cancelAnimationFrame(raf); if (!still.matches) { last = performance.now(); raf = requestAnimationFrame(tick) } }
  addEventListener('resize', size)
  still.addEventListener('change', run)
  new MutationObserver(draw).observe(document.documentElement, { attributeFilter: ['data-theme'] })
  size(); run()
}
