"use client";

import { useEffect, useRef } from "react";
import { useReducedMotion } from "motion/react";
import { cx } from "@/utils/cx";

/**
 * The weather card's sky, drawn live in WebGL2: one fragment shader over a
 * full-screen triangle, no library. The condition picks the scene, and the
 * shader compiles only that one.
 *
 * Sunny, after a photograph of a summer sky:
 * - the sky: a deep blue, lighter toward the foot, with haze brightening
 *   about the sun;
 * - cirrus: faint high streaks that gather in patches, form and thin away;
 * - cumulus: warped 3D gradient noise and rolling puffs, lit as a height
 *   field with self-shadowing (bright tops, blue-grey bases, glowing thin
 *   edges), with torn wisps trailing them; they drift on the wind and
 *   slowly change shape;
 * - the sun as a camera sees it: a white-hot core, a bloom, a short soft
 *   starburst that slowly turns (a finer one turning the other way) and
 *   lens ghosts that sway a touch;
 * - a faint 22-degree halo, a rainbow-edged ring in patchy arcs.
 *
 * When the sky appears, the sun swells in from a point and throws out its
 * rays while the clouds condense out of the blue.
 *
 * The grey skies share a deck of cloud in three layers at three heights,
 * each drifting at its own pace, lit from above (pale billows, heavy grey
 * bases) and glowing where something shines behind it:
 * - cloudy: broken grey cloud, the sun a brightness behind it;
 * - rain: a low dark deck breaking into rain shafts toward the foot, and
 *   four sheets of falling streaks, fine and dense far off, long, soft and
 *   few up close; now and then a drop lands on the glass in front and shows
 *   the sky upside down. It flattens as it lands, slips down a little and
 *   stops, then runs on down and thins away to nothing, drawn into a
 *   teardrop as it moves and wobbling round when it stops, leaving a faint
 *   wet mark that dries; once in a while a heavier one runs all the way down;
 * - snow: a soft pale overcast and five sheets of swaying flakes, each a
 *   ragged clump that turns and tips as it falls, the nearest large and out
 *   of focus;
 * - storm: a near-black churning deck, heavy slanting rain and lightning
 *   every few seconds: two or three flickering strokes that light the cloud
 *   from inside, most with a forked bolt below the base; drops on the glass
 *   as in rain, more of them, running more often;
 * - fog: drifting banks over a grey veil, the sun a pale disc that comes
 *   and goes behind them, and a river of mist through the middle: a thin,
 *   dense band drifting across, its edges billowing and fraying.
 * They come in as the cloud gathers; the rain or snow begins after it.
 *
 * Draws at up to 30 fps while on screen, stops off screen, and holds a single
 * frame for people who prefer reduced motion. Without WebGL2 the canvas stays
 * empty and the card's CSS gradient shows instead.
 */

export type WeatherSkyCondition = "sunny" | "cloudy" | "rain" | "snow" | "storm" | "fog";

/** Each sky compiles only its own scene: the shader's SKY switch. */
const SCENE: Record<WeatherSkyCondition, number> = { sunny: 0, cloudy: 1, rain: 2, snow: 3, storm: 4, fog: 5 };

const VERT = `#version 300 es
in vec2 a_pos;
void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }`;

const FRAG = `#version 300 es
precision highp float;

uniform vec2 u_res;     // the canvas, device px
uniform float u_px;     // device px per CSS px
uniform vec2 u_size;    // the canvas, CSS px
uniform float u_time;   // seconds
uniform vec2 u_sun;     // the sun, CSS px from the top left: where it shows or glows
uniform float u_intro;  // 0 to 1 as the sky first appears
out vec4 outColor;

// How far each part has come in, set once a pixel from u_intro.
float g_sunIn;
float g_raysIn;
float g_flareIn;
float g_cloudsIn;

const float TAU = 6.28318531;

vec3 toLinear(vec3 c) { return pow(c, vec3(2.2)); }
vec3 toSrgb(vec3 c) { return pow(c, vec3(1.0 / 2.2)); }
vec3 hex(float r, float g, float b) { return toLinear(vec3(r, g, b) / 255.0); }
vec3 lin(vec3 c) { return toLinear(c / 255.0); }

// Hashes without sin(), steady across GPUs.
float hash11(float p) { p = fract(p * 0.1031); p *= p + 33.33; p *= p + p; return fract(p); }
vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}
vec3 hash33(vec3 p3) {
  p3 = fract(p3 * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yxz + 33.33);
  return fract((p3.xxy + p3.yxx) * p3.zyx) * 2.0 - 1.0;
}

// Gradient noise, quintic fade: smooth enough to light. About -0.5 to 0.5.
float noise(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float a = dot(hash33(i), f);
  float b = dot(hash33(i + vec3(1, 0, 0)), f - vec3(1, 0, 0));
  float c = dot(hash33(i + vec3(0, 1, 0)), f - vec3(0, 1, 0));
  float d = dot(hash33(i + vec3(1, 1, 0)), f - vec3(1, 1, 0));
  float e = dot(hash33(i + vec3(0, 0, 1)), f - vec3(0, 0, 1));
  float g = dot(hash33(i + vec3(1, 0, 1)), f - vec3(1, 0, 1));
  float h = dot(hash33(i + vec3(0, 1, 1)), f - vec3(0, 1, 1));
  float k = dot(hash33(i + vec3(1, 1, 1)), f - vec3(1, 1, 1));
  return mix(mix(mix(a, b, u.x), mix(c, d, u.x), u.y), mix(mix(e, g, u.x), mix(h, k, u.x), u.y), u.z);
}

const mat2 TURN = mat2(0.8, -0.6, 0.6, 0.8);

// Octaves turn as they shrink so no grid shows; the finer ones change shape
// faster, like the frayed edge of a real cloud.
float fbm(vec3 p, int octaves) {
  float sum = 0.0;
  float amp = 0.5;
  for (int i = 0; i < 6; i++) {
    if (i >= octaves) break;
    sum += amp * noise(p);
    p.xy = TURN * p.xy * 2.02;
    p.z *= 1.6;
    amp *= 0.5;
  }
  return sum;
}

// Round puffs: 1 at the heart of each cell, falling to 0 between them. The
// cotton-ball bulges of a cumulus, and they slowly roll.
float puffs(vec2 p, float t) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  float d = 8.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 g = vec2(x, y);
      vec2 o = hash22(i + g);
      o = 0.5 + 0.38 * sin(t + TAU * o);
      vec2 r = g + o - f;
      d = min(d, dot(r, r));
    }
  }
  return 1.0 - sqrt(d);
}

// Where in the noise the sky starts: picked for the opening composition.
const vec2 SEED = vec2(1031.0, 173.0);

float easeOut(float x) {
  x = clamp(x, 0.0, 1.0);
  return 1.0 - pow(1.0 - x, 3.0);
}

#if SKY == 0
/* ================================================================ sunny */

/* ------------------------------------------------------------------ sky */

vec3 sky(vec2 px) {
  vec2 uv = px / u_size;
  vec3 top = mix(hex(26.0, 79.0, 138.0), hex(31.0, 92.0, 156.0), uv.x);
  vec3 bottom = mix(hex(36.0, 96.0, 154.0), hex(42.0, 105.0, 165.0), uv.x);
  vec3 c = mix(top, bottom, smoothstep(0.0, 1.0, uv.y));
  // The air lit around the sun, behind the clouds.
  float r = length(px - u_sun);
  c += vec3(0.0, 0.02, 0.05) * exp(-r / 200.0);
  return c;
}

/* --------------------------------------------------------------- clouds */

// Where the cumulus gather, in the design's 522 x 400 frame: one big cloud
// cut by the left edge, a loose band along the foot, and a few waiting off
// either side to drift in. x, y, then the half width and half height.
const int CLOUDS = 10;
const vec4 CLOUD[10] = vec4[10](
  vec4(8.0, 232.0, 132.0, 56.0),
  vec4(52.0, 198.0, 72.0, 44.0),
  vec4(126.0, 292.0, 88.0, 32.0),
  vec4(264.0, 300.0, 108.0, 34.0),
  vec4(374.0, 350.0, 58.0, 22.0),
  vec4(470.0, 378.0, 110.0, 26.0),
  vec4(640.0, 236.0, 80.0, 40.0),
  vec4(730.0, 320.0, 64.0, 26.0),
  vec4(-150.0, 304.0, 84.0, 30.0),
  vec4(-80.0, 180.0, 56.0, 26.0)
);
// Light wind from the west, in CSS px a second.
const float WIND = 3.5;

// How much cloud the clusters allow here: 0 in clear sky, 1 at a heart.
// The second figure reaches further, for the wisps around them.
vec2 shape(vec2 px) {
  float clear = 1.0;
  float wide = 1.0;
  float k = u_size.x / 522.0;
  float span = u_size.x + 520.0;
  for (int i = 0; i < CLOUDS; i++) {
    vec4 c = CLOUD[i];
    float x = mod(c.x * k + u_time * WIND + 260.0, span) - 260.0;
    vec2 d = (px - vec2(x, c.y)) / c.zw;
    d.y *= d.y > 0.0 ? 1.35 : 1.0; // flatter bases, rounded tops
    clear *= 1.0 - exp(-dot(d, d) * 1.6);
    wide *= 1.0 - exp(-dot(d, d) * 0.7);
  }
  return vec2(1.0 - clear, 1.0 - wide);
}

// The cloud's body: the clusters' shape, broken into puffs and frayed.
// Above 0 is cloud; the further above, the thicker.
float field(vec2 px, int octaves) {
  float s = shape(px).x;
  if (s < 0.02) return -1.0;
  vec2 q = px - vec2(u_time * WIND, 0.0) + SEED;
  float t = u_time;
  vec3 p = vec3(q / 50.0, t * 0.02);
  p.xy += 0.45 * vec2(noise(p * 0.5 + vec3(3.1, 7.7, 0.0)), noise(p * 0.5 + vec3(9.4, 1.3, 2.0)));
  float n = fbm(p, octaves);
  float puff = puffs(q / 22.0 + p.xy * 0.5, t * 0.09) * 0.75 + puffs(q / 9.0 + 7.0, t * 0.14) * 0.25;
  // The detail only works inside a body, so no stray puffs float off it.
  float f = s - 0.52 + (n * 1.15 + (puff - 0.5) * 0.6) * smoothstep(0.04, 0.45, s);
  // Coming in, the clouds condense from their thickest hearts outward.
  return f - (1.0 - g_cloudsIn) * 0.45;
}

// Thin, torn veils trailing about the clouds.
float wisps(vec2 px) {
  float s = shape(px).y;
  if (s < 0.03) return 0.0;
  vec2 q = px - vec2(u_time * WIND * 1.2, 0.0) + SEED;
  vec3 p = vec3(q * vec2(1.0 / 90.0, 1.0 / 26.0), u_time * 0.022);
  p.xy += 0.6 * vec2(noise(p * 0.7 + 4.0), noise(p * 0.7 + 11.0));
  float n = fbm(p, 5);
  return smoothstep(0.04, 0.34, n + s * 0.25 - 0.14) * s * 0.32 * g_cloudsIn;
}

// High, thin cirrus: faint streaks that gather in patches, slowly forming and
// thinning away again. Higher up, they drift slower than the cumulus.
float cirrus(vec2 px) {
  vec2 q = px - vec2(u_time * WIND * 0.55, u_time * 0.4) + SEED;
  float gather = smoothstep(0.02, 0.3, noise(vec3(q / 230.0, u_time * 0.025 + 5.0)));
  if (gather < 0.001) return 0.0;
  vec3 p = vec3(q * vec2(1.0 / 150.0, 1.0 / 30.0), u_time * 0.03);
  p.y += p.x * 0.3; // the streaks lean with the wind aloft
  p.xy += 0.5 * vec2(noise(p * 0.6 + 2.0), noise(p * 0.6 + 7.0));
  float n = fbm(p, 5);
  return smoothstep(0.02, 0.36, n) * gather * 0.2 * g_cloudsIn;
}

vec4 clouds(vec2 px) {
  float f = field(px, 6);
  float alpha = smoothstep(0.0, 0.16, f) * smoothstep(0.0, 0.85, g_cloudsIn);
  if (alpha < 0.002) return vec4(0.0);

  // Treat the thickness as a surface: each puff turns one side to the sun.
  float fx = field(px + vec2(1.5, 0.0), 5) - field(px - vec2(1.5, 0.0), 5);
  float fy = field(px + vec2(0.0, 1.5), 5) - field(px - vec2(0.0, 1.5), 5);
  vec3 normal = normalize(vec3(-fx, -fy, 0.5));
  vec2 toSun = normalize(u_sun - px);
  vec3 sunDir = normalize(vec3(toSun, 0.45));
  float facing = clamp((dot(normal, sunDir) + 0.25) / 1.25, 0.0, 1.0);

  // March toward the sun: the more cloud in the way, the deeper the shade.
  float depth = 0.0;
  depth += smoothstep(0.0, 0.5, field(px + toSun * 4.0, 3));
  depth += smoothstep(0.0, 0.5, field(px + toSun * 9.0, 3));
  depth += smoothstep(0.0, 0.5, field(px + toSun * 16.0, 3));
  depth += smoothstep(0.0, 0.5, field(px + toSun * 26.0, 2));
  float light = exp(-depth * 0.65) * (0.3 + 0.7 * facing);

  vec3 shadow = hex(84.0, 108.0, 144.0);
  vec3 mid = hex(160.0, 170.0, 186.0);
  vec3 lit = vec3(1.0, 0.97, 0.93);
  vec3 col = mix(mix(shadow, mid, smoothstep(0.0, 0.45, light)), lit, smoothstep(0.35, 1.0, light));
  // Thin edges let the light through: the silver lining, strongest near the sun.
  float near = exp(-length(u_sun - px) / 320.0);
  col += vec3(1.0, 0.96, 0.9) * (1.0 - smoothstep(0.0, 0.3, f)) * (0.2 + 0.5 * near) * facing;
  return vec4(col, alpha);
}

/* ---------------------------------------------------------------- halo */

// The 22-degree halo: sunlight bent through high ice crystals into a faint
// ring, red on its inner edge, through yellow to a pale blue tail, the sky a
// shade darker inside it. Real halos come and go in arcs, so this one does
// too, thickening and thinning in patches.
vec3 halo(vec2 px) {
  vec2 v = px - u_sun;
  float r = length(v);
  float radius = min(u_size.x, 520.0) * 0.36;
  float d = r - radius;
  if (d < -60.0 || d > 120.0) return vec3(0.0);
  vec3 ring = vec3(0.0);
  ring.r = exp(-pow((d - 2.0) / 11.0, 2.0));
  ring.g = exp(-pow((d - 10.0) / 13.0, 2.0)) * 0.85;
  ring.b = exp(-pow((d - 19.0) / 16.0, 2.0)) * 0.8;
  // The scattered light trailing outward, and the faintly darker hollow within.
  ring += vec3(0.75, 0.82, 1.0) * exp(-max(d - 16.0, 0.0) / 34.0) * smoothstep(0.0, 22.0, d) * 0.45;
  ring -= vec3(0.08, 0.1, 0.12) * smoothstep(-60.0, -12.0, d) * (1.0 - smoothstep(-12.0, 4.0, d));
  float a = atan(v.y, v.x);
  float arcs = 0.3 + 0.7 * smoothstep(-0.25, 0.3, noise(vec3(cos(a) * 1.6, sin(a) * 1.6, u_time * 0.05 + 2.0)));
  return ring * 0.065 * arcs * g_flareIn;
}

/* ----------------------------------------------------------------- sun */

vec3 sun(vec2 px, float t) {
  vec2 v = px - u_sun;
  float r = length(v);
  float breathe = 1.0 + 0.04 * sin(t * 0.8) + 0.025 * sin(t * 2.1 + 1.3);

  // A white-hot disc, then the bloom a lens spreads around it. Coming in,
  // both swell from a point.
  float grow = mix(0.35, 1.0, g_sunIn);
  vec3 c = vec3(4.0) * exp(-pow(r / (10.0 * grow), 2.0)) * g_sunIn;
  c += vec3(1.0, 1.02, 1.07) * (1.35 * exp(-r / (22.0 * grow)) + 0.06 * exp(-r / 80.0)) * breathe * g_sunIn;

  // The starburst turns slowly, as it does when a camera rolls; each ray
  // keeps its own length and strength, flickering a little.
  float spin = t * 0.075;
  float rays = 0.0;
  for (int k = 0; k < 14; k++) {
    float fk = float(k);
    float a = fk * TAU / 14.0 + 0.21 + (hash11(fk + 4.0) - 0.5) * 0.24 + spin;
    vec2 dir = vec2(cos(a), sin(a));
    float along = dot(v, dir);
    if (along <= 0.0) continue;
    float across = abs(v.x * dir.y - v.y * dir.x);
    float len = mix(13.0, 34.0, hash11(fk * 3.7 + 1.0)) * g_raysIn;
    float strength = mix(0.3, 0.62, hash11(fk * 9.1 + 7.0));
    strength *= 1.0 + 0.14 * sin(t * (0.5 + 0.6 * hash11(fk + 21.0)) + fk * 2.3);
    // Wide and soft, widening as they go, more glow than line.
    float width = 2.4 + along * 0.05;
    float line = 0.7 * exp(-pow(across / width, 2.0)) + 0.3 * exp(-pow(across / (width * 2.6), 2.0));
    rays += strength * exp(-along / max(len, 0.5)) * line;
  }
  // Fainter, finer rays turning the other way, from the lens's second element.
  float fine = 0.0;
  for (int k = 0; k < 9; k++) {
    float fk = float(k);
    float a = fk * TAU / 9.0 + 0.5 + (hash11(fk + 40.0) - 0.5) * 0.4 - t * 0.045;
    vec2 dir = vec2(cos(a), sin(a));
    float along = dot(v, dir);
    if (along <= 0.0) continue;
    float across = abs(v.x * dir.y - v.y * dir.x);
    float len = mix(18.0, 42.0, hash11(fk * 5.3 + 3.0)) * g_raysIn;
    fine += mix(0.05, 0.09, hash11(fk * 2.9 + 8.0)) * exp(-along / max(len, 0.5)) * exp(-pow(across / (1.4 + along * 0.03), 2.0));
  }
  c += vec3(1.0, 0.9, 0.78) * rays * g_raysIn + vec3(0.92, 0.96, 1.0) * fine * g_raysIn;

  // Lens ghosts, strung along the line from the sun through the frame. The
  // line sways a touch, the camera never quite still.
  vec2 axis = u_size * 0.5 - u_sun;
  float sway = 0.1 * sin(t * 0.4) + 0.04 * sin(t * 1.1 + 2.0);
  axis = mat2(cos(sway), sin(sway), -sin(sway), cos(sway)) * axis;
  vec3 ghosts = vec3(0.0);
  float g1 = length(px - (u_sun + axis * 0.3));
  ghosts += vec3(0.95, 0.85, 0.65) * 0.07 * smoothstep(5.0, 3.0, g1);
  float g2 = length(px - (u_sun + axis * 0.82));
  ghosts += vec3(0.6, 0.55, 0.95) * (0.02 * smoothstep(19.0, 15.0, g2) + 0.012 * exp(-pow((g2 - 17.0) / 1.5, 2.0)));
  float g3 = length((px - (u_sun - axis * 0.3)) * vec2(1.8, 0.6));
  ghosts += vec3(0.65, 0.82, 1.0) * 0.06 * exp(-pow(g3 / 5.0, 2.0));
  return c + ghosts * g_flareIn;
}

void main() {
  vec2 px = vec2(gl_FragCoord.x, u_res.y - gl_FragCoord.y) / u_px;
  // The sun swells in first, its rays reach out, then the flare; the clouds
  // condense alongside.
  g_sunIn = easeOut(u_intro * 1.7);
  g_raysIn = easeOut((u_intro - 0.12) * 1.5);
  g_flareIn = smoothstep(0.45, 1.0, u_intro);
  g_cloudsIn = easeOut((u_intro - 0.05) * 1.2);

  vec3 col = sky(px);
  // Cirrus catch the light more the nearer they sit to the sun.
  float veil = cirrus(px);
  col = mix(col, vec3(0.88, 0.92, 0.98), veil);
  col += vec3(1.0, 0.97, 0.92) * veil * 1.6 * exp(-length(px - u_sun) / 110.0) * g_sunIn;
  col += halo(px);
  col = mix(col, vec3(0.86, 0.9, 0.97), wisps(px));
  vec4 cloud = clouds(px);
  col = mix(col, cloud.rgb, cloud.a);
  col += sun(px, u_time);
  // A soft shoulder, so the sun blooms into white instead of clipping.
  col = mix(col, 1.0 - 0.25 * exp(-(col - 0.75) / 0.25), step(0.75, col));
  col = toSrgb(clamp(col, 0.0, 1.0));
  // A whisper of grain keeps the gradient from banding.
  col += (hash22(gl_FragCoord.xy).x - 0.5) / 255.0;
  outColor = vec4(col, 1.0);
}
#else
/* ============================================================= overcast */
// Cloudy, rain, snow and storm share one sky: a deck of cloud in three
// layers at three heights, each drifting at its own pace so the sky has
// depth, lit from above (pale billows, heavy grey bases) and by whatever
// shines behind it. Fog lays drifting banks instead.

#if SKY == 1
// Cloudy: broken grey cloud on a grey-blue sky, the sun a brightness behind.
const vec3 GAP_TOP = vec3(60.0, 75.0, 96.0);
const vec3 GAP_FOOT = vec3(96.0, 110.0, 128.0);
const vec3 LIT = vec3(164.0, 174.0, 188.0);
const vec3 SHADE = vec3(62.0, 74.0, 90.0);
const float COVER = 0.0;
const float DRIFT = 5.0;
const float CHURN = 0.025;
const float BASE = 0.0;
#elif SKY == 2
// Rain: a low dark deck, breaking into grey rain shafts toward the foot.
const vec3 GAP_TOP = vec3(52.0, 62.0, 76.0);
const vec3 GAP_FOOT = vec3(86.0, 98.0, 112.0);
const vec3 LIT = vec3(140.0, 150.0, 162.0);
const vec3 SHADE = vec3(48.0, 56.0, 68.0);
const float COVER = 0.12;
const float DRIFT = 7.0;
const float CHURN = 0.035;
const float BASE = 0.32;
const float SLANT = 0.08;
#elif SKY == 3
// Snow: a soft pale overcast, nearly featureless; the flakes are the show.
const vec3 GAP_TOP = vec3(70.0, 84.0, 104.0);
const vec3 GAP_FOOT = vec3(108.0, 120.0, 136.0);
const vec3 LIT = vec3(168.0, 178.0, 192.0);
const vec3 SHADE = vec3(80.0, 92.0, 110.0);
const float COVER = 0.14;
const float DRIFT = 3.0;
const float CHURN = 0.02;
const float BASE = 0.1;
#elif SKY == 4
// Storm: a near-black churning deck, fast on the wind, lit from inside.
const vec3 GAP_TOP = vec3(24.0, 29.0, 38.0);
const vec3 GAP_FOOT = vec3(48.0, 56.0, 68.0);
const vec3 LIT = vec3(104.0, 112.0, 126.0);
const vec3 SHADE = vec3(26.0, 30.0, 38.0);
const float COVER = 0.12;
const float DRIFT = 14.0;
const float CHURN = 0.06;
const float BASE = 0.34;
const float SLANT = 0.2;
#else
// Fog: a grey-white murk drifting in banks, the sun a pale disc through it.
const vec3 GAP_TOP = vec3(68.0, 79.0, 93.0);
const vec3 GAP_FOOT = vec3(94.0, 104.0, 116.0);
const vec3 FOG = vec3(150.0, 159.0, 171.0);
const float DRIFT = 6.0;
const float CHURN = 0.03;
#endif

#if SKY != 5
// One layer's thickness here: warped gradient noise, stretched wide as
// cloud looks overhead at a slant. Above 0 is cloud.
float deck(vec2 px, float scale, float drift, float seed, int octaves) {
  vec2 q = (px - vec2(u_time * drift, 0.0) + SEED + seed * 173.0) / vec2(scale * 1.7, scale);
  vec3 p = vec3(q, u_time * CHURN + seed * 3.0);
  p.xy += 0.7 * vec2(noise(p * 0.6 + vec3(3.1, 7.7, 0.0)), noise(p * 0.6 + vec3(9.4, 1.3, 2.0)));
  return fbm(p, octaves) * 1.8;
}

// A layer drawn: lit from above through the cloud over each point, and thin
// places glowing with whatever light is behind.
vec4 layer(vec2 px, float scale, float drift, float cover, float seed, float shade, float haze, vec3 back) {
  float f = deck(px, scale, drift, seed, 6) + cover;
  float alpha = smoothstep(-0.05, 0.3, f);
  if (alpha < 0.002) return vec4(0.0);
  float k = scale / 100.0;
  float depth = smoothstep(0.0, 0.5, deck(px - vec2(0.0, 8.0 * k), scale, drift, seed, 4) + cover);
  depth += smoothstep(0.0, 0.5, deck(px - vec2(0.0, 20.0 * k), scale, drift, seed, 3) + cover);
  depth += smoothstep(0.0, 0.5, deck(px - vec2(0.0, 40.0 * k), scale, drift, seed, 3) + cover);
  float light = exp(-depth * 0.55) * (1.0 - 0.25 * smoothstep(0.1, 0.7, f));
  vec3 c = mix(lin(SHADE) * shade, lin(LIT), light);
  // Far cloud fades toward the colour of the air.
  c = mix(c, lin(GAP_TOP) * 1.2, haze);
  float thin = 1.0 - smoothstep(0.0, 0.3, f);
  c += back * (0.3 + 1.1 * thin);
  return vec4(c, alpha);
}
#endif

#if SKY == 2 || SKY == 4
/* ---------------------------------------------------------------- rain */

// One sheet of rain at one depth: streaks in columns leaning with the wind,
// each column falling at its own pace from its own start so no two drops
// line up. Far sheets are fine and dense, near ones longer, softer, fewer.
float rain(vec2 px, float cell, float speed, float len, float width, float chance, float seed) {
  float u = px.x - px.y * SLANT + seed * 131.0;
  float column = floor(u / cell);
  float h = hash11(column * 1.31 + seed * 7.0);
  float v = px.y - u_time * speed * (0.85 + 0.3 * h) + h * 977.0;
  float gap = len * 2.6;
  vec2 r = hash22(vec2(column, floor(v / gap)) + seed * 19.0);
  if (r.x > chance) return 0.0;
  float along = fract(v / gap) * gap - r.y * (gap - len);
  if (along < 0.0 || along > len) return 0.0;
  float across = (fract(u / cell) - 0.5 - (fract(r.x * 13.7) - 0.5) * 0.5) * cell;
  float t = along / len; // 0 at the tail, 1 at the drop
  return exp(-pow(across / width, 2.0)) * mix(0.35, 1.0, t) * smoothstep(0.0, 0.15, t) * (1.0 - smoothstep(0.94, 1.0, t));
}

/* ------------------------------------------------------- drops on glass */

// Now and then a raindrop lands on the glass in front of the sky and clings
// there: a small bead that shows the sky behind it upside down, dark along
// its rim where the light bends away (most at its foot), with a glint near
// its top and a little light gathered inside its lower edge. Every so often
// a heavier drop runs down in fits and starts, leaving a wet track that
// thins away and a few beads behind it. Drops start landing once the rain
// has begun.
#if SKY == 4
const float BEADS = 0.45; // the chance a cell of the glass catches a drop each turn
const float RUN = 1.3;   // how often, and how fast, a drop runs
#else
const float BEADS = 0.34;
const float RUN = 1.0;
#endif
// Seconds from the sky's start before the first drop lands.
const float WET_FROM = 1.8;

// The glass at one point: where it shows the sky from, how much drop covers
// it, and the drop's shade and light there.
struct Glass { vec2 look; float cover; float dark; float light; };

// One drop at c, radius rad; tall draws its top up the glass into a tail.
// stretch is how it is pulled out of round: above 0 longer and narrower, as
// it slides; below 0 wider and lower, as it lands or settles. It takes the
// point if it covers it more than what is there already.
void lens(vec2 px, vec2 c, float rad, float tall, float stretch, float strength, inout Glass g) {
  vec2 v = (px - c) / rad;
  v *= vec2(1.0 + 0.5 * stretch, 1.0 / (1.0 + stretch));
  v.y /= v.y > 0.0 ? 1.0 : max(tall + stretch, 0.6);
  float l = length(v);
  float a = (1.0 - smoothstep(1.0 - 0.9 / rad, 1.0, l)) * strength;
  if (a <= g.cover) return;
  g.cover = a;
  // A water lens turns what lies behind it upside down and shrinks it.
  g.look = c - v * rad * 2.6;
  g.dark = smoothstep(0.3, 1.0, l) * (0.4 + 0.5 * smoothstep(-0.4, 0.8, v.y)) * a;
  vec2 glint = v - vec2(-0.32, -0.42);
  g.light = (exp(-dot(glint, glint) / 0.025) * 0.9 + exp(-pow((l - 0.72) / 0.13, 2.0)) * smoothstep(0.1, 0.8, v.y) * 0.22 + (1.0 - smoothstep(0.2, 0.9, l)) * 0.1) * a;
}

// The faint wet mark a drop leaves on its way: a thin film, darker at its
// edges, fainter where it has had longest to dry.
void mark(vec2 px, float dx, float width, float amount, inout Glass g) {
  float a = exp(-pow(dx / width, 2.0)) * amount;
  if (a <= g.cover) return;
  g.cover = a;
  g.look = px - vec2(dx * 2.0, 0.0);
  g.dark = smoothstep(0.2, 1.0, abs(dx) / width) * 0.3 * a;
  g.light = exp(-pow(dx / (width * 0.35), 2.0)) * 0.12 * a;
}

const float BEAD_CELL = 34.0;

// One cell's bead. Each cell now and then catches a drop, which flattens as
// it lands and springs back round, clings a moment, slips down a little and
// stops, wobbling round again, then runs on down, gathering pace, thinning
// as it leaves its water behind until it is gone. Its wet mark dries after
// it. It draws out into a teardrop whenever it moves, the bigger the drop
// the more, and the bigger it is the further it goes.
void bead(vec2 px, vec2 cell, bool still, inout Glass g) {
  vec2 h = hash22(cell + 31.0);
  float period = 10.0 + 10.0 * h.x;
  float t = u_time + h.y * period;
  float n = floor(t / period);
  float age = t - n * period;
  vec2 r = hash22(cell * 1.3 + n * 17.0 + 5.0);
  if (r.x > BEADS) return;
  if (!still && u_time - age < WET_FROM) return;
  vec2 k = hash22(cell * 2.1 + n * 7.0 + 11.0);
  float size = pow(hash11(dot(k, vec2(13.1, 7.7)) + n), 1.5);
  float rad = mix(1.8, 5.5, size);
  // Its timeline from the first slip: the slip, the stop, the run, the mark drying.
  float slip = mix(0.25, 0.45, fract(k.x * 7.9));
  float rest = mix(0.8, 2.0, fract(k.y * 3.7));
  float run = mix(0.8, 1.4, fract(k.x * 3.1));
  float crept = age - mix(0.6, 3.0, fract(k.y * 5.3));
  if (crept > slip + rest + run + 2.5) return;
  // Room above for the tail it draws out; it goes down at most 60px.
  vec2 c0 = cell * BEAD_CELL + vec2(mix(rad + 3.0, BEAD_CELL - rad - 3.0, k.x), mix(rad * 2.6 + 2.0, BEAD_CELL - rad - 3.0, k.y));
  float first = mix(3.0, 12.0, size) * mix(0.6, 1.0, r.y);
  float u = clamp(crept / slip, 0.0, 1.0);
  float p = clamp((crept - slip - rest) / run, 0.0, 1.0);
  float y = c0.y + first * smoothstep(0.0, 1.0, u) + mix(25.0, 48.0, size) * pow(p, 1.6);
  float wander = k.y * 30.0;
  float x = c0.x + sin(y / 7.0 + wander) - sin(c0.y / 7.0 + wander);
  // The mark, drying once the drop has gone.
  if (px.y > c0.y && px.y < y) {
    float dry = smoothstep(slip + rest + run, slip + rest + run + 2.5, crept);
    mark(px, px.x - (c0.x + sin(px.y / 7.0 + wander) - sin(c0.y / 7.0 + wander)), rad * 0.55, 0.55 * (1.0 - dry) * mix(0.45, 1.0, smoothstep(c0.y, y, px.y)), g);
  }
  if (p >= 1.0) return;
  // Its shape: flattened on landing; pulled long as it slips, springing back
  // round when it stops; drawn out more and more as it runs away.
  float stretch = -0.25 * exp(-age * 9.0) * cos(age * 28.0);
  float big = mix(0.3, 1.0, size);
  if (crept >= 0.0 && crept < slip) stretch += 4.0 * u * (1.0 - u) * 0.5 * big * step(4.0, first);
  float since = crept - slip;
  if (since >= 0.0 && since < rest) stretch -= 0.2 * exp(-since * 5.0) * sin(since * 20.0) * big;
  if (p > 0.0) stretch += (0.15 + 0.45 * p) * big;
  rad *= (0.75 + 0.25 * smoothstep(0.0, 0.12, age)) * (1.0 - 0.1 * u) * (1.0 - 0.8 * smoothstep(0.0, 1.0, p));
  lens(px, vec2(x, y), rad, mix(1.0, 1.2, size), stretch, 1.0 - smoothstep(0.7, 1.0, p), g);
}

// Beads: a pixel can be reached by its own cell's bead and by the two above,
// whose drops may have run down into it.
void beads(vec2 px, bool still, inout Glass g) {
  vec2 cell = floor(px / BEAD_CELL);
  bead(px, cell, still, g);
  bead(px, cell - vec2(0.0, 1.0), still, g);
  bead(px, cell - vec2(0.0, 2.0), still, g);
}

// The way a running drop takes down the glass, wandering a little.
float path(float y, float x0, vec2 k) {
  return x0 + 4.0 * sin(y / 37.0 + k.x * 20.0) + 1.5 * sin(y / 11.0 + k.y * 30.0);
}

// Running drops, one lane of the glass at a time: now and then a heavier
// drop clings a moment, then runs down in fits and starts.
void runners(vec2 px, inout Glass g) {
  const float LANE = 130.0;
  float lane = floor(px.x / LANE);
  vec2 h = hash22(vec2(lane, 3.0) + 71.0);
  float period = (14.0 + 10.0 * h.x) / RUN;
  float t = u_time + h.y * period;
  float n = floor(t / period);
  float age = t - n * period;
  vec2 r = hash22(vec2(lane, n) + 23.0);
  if (r.x > 0.45 * RUN || u_time - age < WET_FROM) return;
  vec2 k = hash22(vec2(lane, n) * 1.7 + 41.0);
  float rad = mix(3.6, 5.6, k.x);
  float x0 = (lane + 0.5) * LANE + (k.y - 0.5) * (LANE - 40.0);
  float y0 = u_size.y * mix(0.04, 0.5, r.y);
  float go = max(age - 1.0 - 2.5 * fract(k.x * 7.3), 0.0);
  float w = 2.6 + 2.0 * fract(r.y * 9.7);
  float y = y0 + mix(45.0, 95.0, fract(k.y * 5.1)) * RUN * (go + 0.8 * sin(w * go) / w);
  // The whole run dries away before the lane's next one.
  float fade = 1.0 - smoothstep(period - 1.5, period, age);
  if (px.y > y0 && px.y < y) {
    // The wet track, thinning away above the drop.
    mark(px, px.x - path(px.y, x0, k), rad * 0.3, exp(-(y - px.y) / 140.0) * fade * 0.6, g);
    // A few beads left on it.
    float j = floor((px.y - y0) / 10.0);
    vec3 b = vec3(hash22(vec2(j, n) + lane * 5.0 + 13.0), hash11(j * 3.1 + n + lane));
    float by = y0 + (j + 0.5 + (b.x - 0.5) * 0.4) * 10.0;
    if (b.z < 0.45 && by < y - rad * 1.5)
      lens(px, vec2(path(by, x0, k) + (b.y - 0.5) * 3.0, by), mix(0.6, 1.5, b.y), 1.0, 0.0, fade, g);
  }
  // Drawn out as it runs, the more the faster, and pulsing with its fits;
  // round while it clings.
  float pace = go > 0.0 ? (1.0 + 0.8 * cos(w * go)) / 1.8 : 0.0;
  lens(px, vec2(path(y, x0, k), y), rad, 1.4, 0.15 + 0.45 * pace - 0.15 * step(go, 0.0), fade, g);
}

Glass glass(vec2 px) {
  Glass g = Glass(px, 0.0, 0.0, 0.0);
  // The frame held for reduced motion shows drops already there.
  beads(px, u_intro > 0.999 && u_time < 1.0, g);
  runners(px, g);
  return g;
}

#endif

#if SKY == 3
/* ---------------------------------------------------------------- snow */

// A flake at d from its middle: not a disc but a ragged clump, a body with a
// rippled rim and a smaller lobe stuck to it, as flakes cling together on the
// way down. It tumbles: it turns, and tips so it shows thin, nearly edge-on,
// now and then. k is four random numbers, 0 to 1.
float flake(vec2 d, float size, float blur, vec4 k) {
  float a = k.x * TAU + u_time * (k.y - 0.5) * 2.4;
  d = mat2(cos(a), sin(a), -sin(a), cos(a)) * d;
  // Specks too small to show a shape never tip out of sight.
  float tip = abs(cos(u_time * (0.3 + 0.9 * k.z) + k.w * TAU));
  d.x /= mix(1.0, mix(0.3, 1.0, tip), smoothstep(0.8, 2.5, size));
  float ang = atan(d.y, d.x + 1e-5);
  float rim = 1.0 + 0.2 * sin(2.0 * ang + k.y * TAU) + 0.12 * sin(3.0 * ang + k.z * TAU) + 0.07 * sin(5.0 * ang + k.w * TAU);
  float body = length(d) / (size * rim);
  vec2 o = vec2(cos(k.w * TAU), sin(k.w * TAU)) * size * 0.65;
  float lobe = length(d - o) / (size * mix(0.35, 0.6, k.x));
  float b = blur / size;
  return 1.0 - smoothstep(max(1.0 - b, 0.0), 1.0 + b, min(body, lobe));
}

// One sheet of snow at one depth: a flake to a cell at most, each column
// falling at its own pace while the flakes sway and the wind carries the
// sheet sideways. Each flake has its own shape, size and brightness; near
// ones are large and out of focus.
float snow(vec2 px, float cell, float speed, float radius, float blur, float chance, float seed) {
  vec2 p = px - vec2(u_time * speed * 0.35, 0.0) + seed * 71.0;
  float column = floor(p.x / cell);
  float h = hash11(column * 1.7 + seed * 3.0);
  float v = p.y - u_time * speed * (0.8 + 0.4 * h) + h * 731.0;
  vec2 id = vec2(column, floor(v / cell)) + seed * 13.0;
  vec2 r = hash22(id);
  if (r.x > chance) return 0.0;
  vec4 k = vec4(hash22(id + 47.0), hash22(id + 91.0));
  vec2 local = vec2(fract(p.x / cell), fract(v / cell)) - 0.5;
  // It sways at its own pace, with a flutter on top.
  float pace = 0.5 + r.y;
  vec2 at = vec2(0.18 * sin(u_time * pace + k.x * 40.0) + 0.03 * sin(u_time * pace * 3.7 + k.y * 20.0), (r.y - 0.5) * 0.3);
  float size = radius * (0.6 + 0.8 * fract(r.y * 7.13));
  return flake((local - at) * cell, size, blur, k) * mix(0.55, 1.0, k.w);
}
#endif

#if SKY == 4
/* ----------------------------------------------------------- lightning */

// A strike every few seconds at a hashed moment, the first soon after the
// sky appears. Each runs two or three return strokes down the same channel
// in a fraction of a second, so it flickers as real lightning does, and
// leaves a slower afterglow in the cloud. About two in three show a bolt
// below the cloud base; the rest flash inside the cloud.
const float EVERY = 4.5;
float g_flash;  // the light in the cloud now
float g_stroke; // the strokes alone: while the channel shows
float g_bolt;   // 1 when this strike shows its channel
vec2 g_at;      // where it lit, inside the cloud
float g_seed;

void lightning() {
  g_flash = 0.0;
  g_stroke = 0.0;
  g_bolt = 0.0;
  g_at = vec2(-1000.0);
  g_seed = 0.0;
  float slot = floor(u_time / EVERY);
  for (int i = 1; i >= 0; i--) {
    float s = slot - float(i);
    float at = s == 0.0 ? 1.6 : s * EVERY + 0.3 + hash11(s * 3.17 + 11.0) * (EVERY - 1.8);
    float age = u_time - at;
    if (age < 0.0 || age > 1.8) continue;
    float strength = 0.75 + 0.5 * hash11(s * 5.3 + 5.0);
    float strokes = exp(-age * 16.0);
    strokes += 0.85 * step(0.07, age) * exp(-(age - 0.07) * 20.0);
    strokes += 0.6 * step(0.19, age) * exp(-(age - 0.19) * 13.0);
    g_stroke = strokes * strength;
    g_flash = (strokes + 0.14 * exp(-age * 2.2)) * strength;
    g_bolt = s == 0.0 || hash11(s * 7.3 + 2.0) < 0.68 ? 1.0 : 0.0;
    g_at = vec2((0.16 + 0.68 * hash11(s * 1.9 + 4.0)) * u_size.x, 34.0 + 46.0 * hash11(s * 5.1 + 9.0));
    g_seed = s;
  }
}

// Kinked, not wavy: straight runs between hashed knots, four octaves.
float jag(float y, float seed) {
  float sum = 0.0;
  float amp = 1.0;
  float freq = 1.0 / 46.0;
  for (int i = 0; i < 4; i++) {
    float yi = y * freq + float(i) * 5.3;
    float a = hash11(floor(yi) * 1.7 + seed * 31.0) - 0.5;
    float b = hash11((floor(yi) + 1.0) * 1.7 + seed * 31.0) - 0.5;
    sum += mix(a, b, fract(yi)) * amp;
    amp *= 0.5;
    freq *= 2.4;
  }
  return sum;
}

// How far px is from a channel leaving (x0, y0) and running down to y1,
// leaning and zigzagging on its way: across the run it is on, for the core,
// and plainly sideways, for the glow (the run's slope jumps at every kink,
// which would band a wide glow).
vec2 channel(vec2 px, float x0, float y0, float y1, float lean, float wander, float seed) {
  float y = clamp(px.y, y0, y1);
  float start = jag(y0, seed);
  float x = x0 + lean * (y - y0) + (jag(y, seed) - start) * wander;
  float next = x0 + lean * (y + 1.0 - y0) + (jag(y + 1.0, seed) - start) * wander;
  float slope = next - x;
  float beyond = px.y - y;
  return vec2(length(vec2((px.x - x) / sqrt(1.0 + slope * slope), beyond)), length(vec2(px.x - x, beyond)));
}

// The bolt: a white-hot channel in a violet glow, with forks, hidden where
// the cloud is thick and glowing through it.
vec3 bolt(vec2 px, float cloud) {
  if (g_bolt < 0.5 || g_stroke < 0.01) return vec3(0.0);
  float s = g_seed;
  float y0 = g_at.y;
  float y1 = u_size.y + 12.0;
  float lean = (hash11(s * 2.3 + 1.0) - 0.5) * 0.4;
  vec2 d = channel(px, g_at.x, y0, y1, lean, 70.0, s);
  float core = exp(-pow(d.x / 0.9, 2.0)) * 2.2;
  float glow = exp(-d.y / 5.0) * 0.45 + exp(-d.y / 28.0) * 0.16;
  float start = jag(y0, s);
  for (int k = 0; k < 3; k++) {
    float fk = float(k);
    float hb = hash11(s * 4.1 + fk * 7.7);
    float yb = y0 + (0.12 + 0.5 * hb) * (y1 - y0);
    float xb = g_at.x + lean * (yb - y0) + (jag(yb, s) - start) * 70.0;
    float side = hash11(s + fk * 3.3) > 0.5 ? 1.0 : -1.0;
    float len = 40.0 + 90.0 * hash11(s * 9.7 + fk);
    vec2 db = channel(px, xb, yb, yb + len, side * (0.5 + 0.6 * hb), 26.0, s + fk * 13.0 + 1.0);
    float fade = 0.6 * (1.0 - clamp((px.y - yb) / len, 0.0, 1.0));
    core += exp(-pow(db.x / 0.6, 2.0)) * 1.2 * fade;
    glow += exp(-db.y / 4.0) * 0.3 * fade;
  }
  return (vec3(1.0) * core * (1.0 - 0.85 * cloud) + vec3(0.7, 0.75, 1.0) * glow * (1.0 - 0.4 * cloud)) * g_stroke;
}
#endif

#if SKY == 5
/* ----------------------------------------------------------------- fog */

// A bank of fog: noise stretched wide, warped, drifting and slowly turning.
float bank(vec2 px, float scale, float drift, float seed) {
  vec2 q = (px - vec2(u_time * drift, 0.0) + SEED + seed * 211.0) / vec2(scale * 2.8, scale);
  vec3 p = vec3(q, u_time * CHURN + seed * 5.0);
  p.xy += 0.6 * vec2(noise(p * 0.6 + vec3(3.0, 1.0, 0.0)), noise(p * 0.6 + vec3(8.0, 4.0, 2.0)));
  return fbm(p, 5);
}

// Where the river of mist runs, as a fraction of the height: just above
// the card's chart.
const float MIST_AT = 0.64;

// A river of mist through the middle: a thin, dense band drifting across
// faster than the banks behind it. Its middle line rises and falls and it
// swells and thins along its length; its edges billow and fray, and streaks
// run along it. Returns how much mist (0 to 1) and how lit it is.
vec2 river(vec2 px, vec2 uv) {
  float x = px.x - u_time * DRIFT * 2.2 + SEED.x;
  float centre = MIST_AT + 0.09 * noise(vec3(x / 260.0, 1.7, u_time * 0.05));
  float thick = 0.085 + 0.05 * noise(vec3(x / 170.0, 4.3, u_time * 0.07));
  float d = (uv.y - centre) / thick;
  float edge = fbm(vec3(x / 80.0, px.y / 20.0, u_time * 0.09), 5);
  float mist = smoothstep(0.0, 0.6, 1.0 - abs(d) + edge * 0.8);
  // Streaks run along it a little faster still.
  float streak = fbm(vec3((px.x - u_time * DRIFT * 3.4) / 150.0, px.y / 8.0, u_time * 0.1), 4);
  return vec2(mist * (0.86 + 0.3 * streak), 0.94 + 0.35 * streak + 0.06 * exp(-d * d));
}
#endif

void main() {
  vec2 px = vec2(gl_FragCoord.x, u_res.y - gl_FragCoord.y) / u_px;
#if SKY == 2 || SKY == 4
  // Drops on the glass: where one sits, the sky is drawn from where it looks.
  Glass drop = glass(px);
  float wetIn = smoothstep(0.2, 0.9, u_intro);
  px = mix(px, drop.look, drop.cover * wetIn);
#endif
  vec2 uv = px / u_size;
  // The clouds gather, then the rain or snow begins.
  g_sunIn = easeOut(u_intro * 1.5);
  g_cloudsIn = easeOut(u_intro * 1.25);
  float fall = smoothstep(0.2, 0.9, u_intro);

  vec3 col = mix(lin(GAP_TOP), lin(GAP_FOOT), smoothstep(0.0, 1.0, uv.y));

#if SKY == 5
  // The sun, a pale soft disc coming and going as the fog thins and thickens.
  float r = length(px - u_sun);
  col += vec3(1.0, 0.98, 0.94) * ((1.0 - smoothstep(10.0, 19.0, r)) * 0.32 + 0.16 * exp(-r / 40.0) + 0.08 * exp(-r / 170.0)) * g_sunIn;
  // A veil over everything, thicker toward the ground, then the banks, far
  // to near, each faster than the last.
  col = mix(col, lin(FOG) * 0.8, (0.12 + 0.2 * smoothstep(0.0, 1.0, uv.y)) * g_cloudsIn);
  float n = bank(px, 140.0, DRIFT * 0.5, 0.0);
  col = mix(col, lin(FOG) * (0.9 + 0.3 * n), smoothstep(-0.05, 0.22, n + (uv.y - 0.5) * 0.25) * 0.5 * g_cloudsIn);
  n = bank(px, 90.0, DRIFT, 1.0);
  col = mix(col, lin(FOG) * (0.92 + 0.3 * n), smoothstep(0.0, 0.24, n + (uv.y - 0.6) * 0.3) * 0.5 * g_cloudsIn);
  n = bank(px, 60.0, DRIFT * 1.8, 2.0);
  col = mix(col, lin(FOG) * (0.95 + 0.3 * n), smoothstep(0.04, 0.26, n + (uv.y - 0.7) * 0.35) * 0.42 * g_cloudsIn);
  // The river of mist through the middle, in a soft haze of its own.
  vec2 mist = river(px, uv);
  col = mix(col, lin(FOG) * 1.05, 0.22 * exp(-pow((uv.y - MIST_AT) / 0.2, 2.0)) * g_cloudsIn);
  col = mix(col, lin(vec3(198.0, 204.0, 212.0)) * mist.y, clamp(mist.x, 0.0, 1.0) * 0.94 * g_cloudsIn);
#else
  vec3 back = vec3(0.0);
#if SKY == 1
  // The sun, a brightness behind the cloud.
  float r = length(px - u_sun);
  back += vec3(1.0, 0.97, 0.92) * (0.3 * exp(-r / 60.0) + 0.14 * exp(-r / 200.0)) * g_sunIn;
#endif
#if SKY == 4
  lightning();
  back += vec3(0.62, 0.66, 0.85) * g_flash * (0.9 * exp(-length(px - g_at) / 140.0) + 0.18);
#endif
  col += back;

  // Far to near: each layer lower, darker and faster. In rain and storm the
  // deck breaks up toward the foot, where the rain hangs below its base.
  float condense = (1.0 - g_cloudsIn) * 0.6;
  float under = BASE * smoothstep(0.25, 0.95, uv.y);
  vec4 l = layer(px, 420.0, DRIFT * 0.4, COVER + 0.22 - under * 0.6 - condense, 0.0, 1.1, 0.35, back);
  col = mix(col, l.rgb, l.a);
  float cloud = l.a;
  l = layer(px, 240.0, DRIFT, COVER - under - condense, 1.0, 0.95, 0.1, back * 0.8);
  col = mix(col, l.rgb, l.a);
  cloud = 1.0 - (1.0 - cloud) * (1.0 - l.a);
  l = layer(px, 130.0, DRIFT * 1.8, COVER - 0.24 - under * 1.2 - condense, 2.0, 0.72, 0.0, back * 0.5);
  col = mix(col, l.rgb, l.a);
  cloud = 1.0 - (1.0 - cloud) * (1.0 - l.a);

#if SKY == 4
  col += bolt(px, cloud);
  float lit = 1.0 + 2.5 * g_flash;
#else
  float lit = 1.0;
#endif

#if SKY == 2 || SKY == 4
  // Grey shafts of distant rain, then the sheets, far to near.
  float shafts = fbm(vec3((px.x - px.y * SLANT) / 60.0, (px.y - u_time * 120.0) / 400.0, u_time * 0.1), 3);
  col = mix(col, vec3(0.42, 0.46, 0.52) * lit, (0.12 + 0.3 * shafts) * smoothstep(0.15, 0.9, uv.y) * fall);
#if SKY == 4
  const float HEAVY = 1.6;
  const float FAST = 1.15;
#else
  const float HEAVY = 1.0;
  const float FAST = 1.0;
#endif
  float wet = rain(px, 6.0, 560.0 * FAST, 24.0, 0.45, 0.32 * HEAVY, 1.0) * 0.1;
  wet += rain(px, 10.0, 760.0 * FAST, 36.0, 0.55, 0.28 * HEAVY, 2.0) * 0.16;
  wet += rain(px, 17.0, 980.0 * FAST, 56.0, 0.8, 0.22 * HEAVY, 3.0) * 0.22;
  wet += rain(px, 37.0, 1300.0 * FAST, 96.0, 2.0, 0.14 * HEAVY, 4.0) * 0.12;
  col = mix(col, vec3(0.62, 0.68, 0.76) * lit, clamp(wet * fall, 0.0, 1.0));
  // The drops' own shade and light, a flash glinting in them too.
  col = col * (1.0 - drop.dark * wetIn) + vec3(0.9, 0.94, 1.0) * drop.light * wetIn * lit;
#endif

#if SKY == 3
  // Far to near: specks, small sharp flakes, larger ragged clumps, and a few
  // close by and out of focus.
  float flakes = snow(px, 11.0, 14.0, 0.55, 0.45, 0.5, 1.0) * 0.45;
  flakes += snow(px, 19.0, 22.0, 1.0, 0.5, 0.5, 2.0) * 0.65;
  flakes += snow(px, 31.0, 32.0, 1.7, 0.55, 0.48, 3.0) * 0.85;
  flakes += snow(px, 50.0, 44.0, 2.8, 0.7, 0.42, 5.0) * 0.9;
  flakes += snow(px, 96.0, 66.0, 7.0, 4.0, 0.28, 4.0) * 0.35;
  col = mix(col, vec3(0.96, 0.98, 1.0), clamp(flakes * fall, 0.0, 1.0));
#endif
#endif

  col = mix(col, 1.0 - 0.25 * exp(-(col - 0.75) / 0.25), step(0.75, col));
  col = toSrgb(clamp(col, 0.0, 1.0));
  col += (hash22(gl_FragCoord.xy).x - 0.5) / 255.0;
  outColor = vec4(col, 1.0);
}
#endif`;

function compile(gl: WebGL2RenderingContext, type: number, source: string) {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    console.error("WeatherSky shader error:", gl.getShaderInfoLog(shader));
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

/** How long the sun and clouds take to come in, in seconds. */
const INTRO = 2.8;

export interface WeatherSkyProps {
  condition?: WeatherSkyCondition;
  /** Where the sun sits, as fractions of the width and height. */
  sun?: readonly [number, number];
  /**
   * While false the sky waits, bare. When it turns true the sun swells in and
   * the clouds condense, from the opening composition.
   */
  appear?: boolean;
  className?: string;
}

export function WeatherSky({ condition = "sunny", sun = [0.58, 0.17], appear = true, className }: WeatherSkyProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const reduceMotion = useReducedMotion();
  const [sunX, sunY] = sun;
  // The sun and the intro change without rebuilding the program: the frame
  // reads them here.
  const sunRef = useRef<readonly [number, number]>([sunX, sunY]);
  const appearRef = useRef(appear);
  const originRef = useRef(0);
  const redrawRef = useRef(() => {});

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, premultipliedAlpha: false });
    if (!gl) return;

    const vs = compile(gl, gl.VERTEX_SHADER, VERT);
    const fs = compile(gl, gl.FRAGMENT_SHADER, FRAG.replace("#version 300 es\n", `#version 300 es\n#define SKY ${SCENE[condition]}\n`));
    if (!vs || !fs) return;
    const program = gl.createProgram();
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      console.error("WeatherSky link error:", gl.getProgramInfoLog(program));
      return;
    }
    gl.useProgram(program);

    // One triangle that covers the screen.
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const position = gl.getAttribLocation(program, "a_pos");
    gl.enableVertexAttribArray(position);
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);

    const at = (name: string) => gl.getUniformLocation(program, name);
    const loc = { res: at("u_res"), px: at("u_px"), size: at("u_size"), time: at("u_time"), sun: at("u_sun"), intro: at("u_intro") };

    let cssW = 0;
    let cssH = 0;
    let scale = 1;
    const resize = () => {
      scale = Math.min(window.devicePixelRatio || 1, 2);
      cssW = Math.max(1, canvas.clientWidth);
      cssH = Math.max(1, canvas.clientHeight);
      const w = Math.round(cssW * scale);
      const h = Math.round(cssH * scale);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
        gl.viewport(0, 0, w, h);
      }
    };

    const draw = () => {
      const seconds = (performance.now() - originRef.current) / 1000;
      const intro = !appearRef.current ? 0 : reduceMotion ? 1 : Math.min(1, seconds / INTRO);
      gl.uniform1f(loc.intro, intro);
      gl.uniform2f(loc.res, canvas.width, canvas.height);
      gl.uniform1f(loc.px, canvas.width / cssW);
      gl.uniform2f(loc.size, cssW, cssH);
      gl.uniform1f(loc.time, seconds);
      gl.uniform2f(loc.sun, sunRef.current[0] * cssW, sunRef.current[1] * cssH);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };

    resize();
    let raf = 0;
    let last = 0;
    let onScreen = false;
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      if (now - last < 1000 / 30) return;
      last = now;
      draw();
    };
    const play = () => {
      if (reduceMotion || raf || !onScreen) return;
      raf = requestAnimationFrame(frame);
    };
    const pause = () => {
      cancelAnimationFrame(raf);
      raf = 0;
    };

    const sizeObserver = new ResizeObserver(() => {
      resize();
      draw();
    });
    sizeObserver.observe(canvas);
    const viewObserver = new IntersectionObserver(([entry]) => {
      onScreen = entry!.isIntersecting;
      if (onScreen) play();
      else pause();
    });
    viewObserver.observe(canvas);
    draw();
    redrawRef.current = draw;

    return () => {
      redrawRef.current = () => {};
      pause();
      sizeObserver.disconnect();
      viewObserver.disconnect();
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
    };
  }, [condition, reduceMotion]);

  useEffect(() => {
    sunRef.current = [sunX, sunY];
    redrawRef.current();
  }, [sunX, sunY]);

  // Each appearance, and each new sky, starts the clock: the sky comes in
  // again and opens on the same composition.
  useEffect(() => {
    appearRef.current = appear;
    if (appear) originRef.current = performance.now();
    redrawRef.current();
  }, [appear, condition]);

  return <canvas ref={canvasRef} aria-hidden className={cx("pointer-events-none absolute inset-0 block size-full", className)} />;
}
