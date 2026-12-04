// Original Cetvia ocean renderer. No textures, external assets or network calls.
export const oceanVertexShader = `
attribute vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }
`

export const oceanFragmentShader = `
precision highp float;
uniform vec2 uRes;
uniform float uTime;
uniform float uHour;
uniform float uWave;
uniform float uGlow;

const float PI = 3.14159265;

float hash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
             mix(hash(i + vec2(0.0, 1.0)), hash(i + 1.0), u.x), u.y);
}
vec2 noiseSlope(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  vec2 du = 6.0 * f * (1.0 - f);
  float a = hash(i), b = hash(i + vec2(1.0, 0.0));
  float c = hash(i + vec2(0.0, 1.0)), d = hash(i + 1.0);
  return vec2(mix(b - a, d - c, u.y), mix(c - a, d - b, u.x)) * du;
}
float cloudNoise(vec2 p) {
  return noise(p) * 0.57 + noise(p * 2.07 + 8.3) * 0.28 + noise(p * 4.13 - 5.1) * 0.15;
}

// Deep-water dispersion: long swells travel faster than short wind waves.
// The derivative matches the sharpened height, so highlights follow the crests.
void swell(vec2 p, vec2 dir, float wavelength, float amplitude, float phase,
           float footprint, inout vec3 field) {
  dir = normalize(dir);
  float k = 2.0 * PI / wavelength;
  float band = 1.0 / (1.0 + k * k * footprint * footprint * 0.22);
  float a = amplitude * band * uWave;
  float f = k * dot(dir, p) - sqrt(9.81 * k) * uTime * 0.85 + phase;
  float s = sin(f), c = cos(f);
  field.x += a * (s - 0.17 * cos(2.0 * f));
  field.yz += a * k * (c + 0.34 * sin(2.0 * f)) * dir;
}
vec3 sea(vec2 p, float footprint) {
  vec3 field = vec3(0.0);
  swell(p, vec2(0.92, 0.38), 19.0, 0.235, 0.4, footprint, field);
  swell(p, vec2(0.70, 0.71), 11.7, 0.125, 2.2, footprint, field);
  swell(p, vec2(-0.86, 0.51), 7.1, 0.075, 4.1, footprint, field);
  swell(p, vec2(0.96, -0.26), 4.3, 0.042, 1.7, footprint, field);
  swell(p, vec2(0.54, 0.84), 2.6, 0.025, 3.6, footprint, field);
  swell(p, vec2(-0.72, 0.69), 1.55, 0.014, 5.4, footprint, field);
  return field;
}
vec2 capillary(vec2 p, float footprint) {
  vec3 detail = vec3(0.0);
  vec2 drift = vec2(uTime * 0.12, -uTime * 0.07);
  // Wind ripples break into irregular patches instead of a crosshatched sine grid.
  vec2 q = p + vec2(noise(p * 0.70 + drift), noise(p * 0.70 + 8.4 - drift)) * 0.42;
  swell(q, vec2(0.88, 0.48), 0.87, 0.0035, 2.8, footprint, detail);
  swell(q, vec2(0.94, 0.34), 0.53, 0.0024, 0.7, footprint, detail);
  swell(q, vec2(0.81, 0.59), 0.31, 0.0013, 4.7, footprint, detail);
  mat2 rotation = mat2(0.80, -0.60, 0.60, 0.80);
  vec2 grain = noiseSlope(q * 2.7 + drift) * 0.050 / (1.0 + footprint * footprint * 36.0);
  grain += rotation * noiseSlope(rotation * q * 6.1 - drift * 1.4) * 0.026 / (1.0 + footprint * footprint * 144.0);
  return detail.yz + grain * uWave;
}

vec3 sky(vec3 ray, vec3 lightDir, float day, float twilight, float night, bool disk) {
  float y = max(ray.y, 0.0);
  vec3 zenith = mix(vec3(0.012, 0.024, 0.058), vec3(0.115, 0.320, 0.575), day);
  vec3 horizon = mix(vec3(0.070, 0.115, 0.185), vec3(0.670, 0.800, 0.885), day);
  horizon = mix(horizon, vec3(0.74, 0.40, 0.24), twilight * 0.67);
  zenith = mix(zenith, vec3(0.105, 0.155, 0.270), twilight * 0.52);
  vec3 color = mix(horizon, zenith, pow(y, 0.47));
  float sunDot = max(dot(ray, lightDir), 0.0);
  vec3 lightColor = mix(vec3(1.0, 0.88, 0.70), vec3(1.0, 0.51, 0.22), twilight);
  lightColor = mix(lightColor, vec3(0.51, 0.66, 0.95), night);
  color += lightColor * pow(sunDot, 16.0) * (0.10 + twilight * 0.18) * uGlow;
  color += lightColor * pow(sunDot, 160.0) * 0.12 * uGlow;
  if (disk) color += lightColor * smoothstep(0.99990, 0.99997, sunDot) * (1.9 - night * 0.9) * uGlow;

  // Thin, slowly advected cloud banks, shared by the sky and its reflection.
  vec2 cloudP = ray.xz / (y + 0.18) * 1.35 + vec2(uTime * 0.007, uTime * 0.0015);
  float clouds = smoothstep(0.51, 0.76, cloudNoise(cloudP));
  clouds *= smoothstep(0.025, 0.12, y) * (1.0 - smoothstep(0.6, 0.96, y));
  vec3 cloudColor = mix(vec3(0.13, 0.18, 0.27), vec3(0.89, 0.92, 0.93), day);
  cloudColor = mix(cloudColor, vec3(0.89, 0.65, 0.46), twilight * 0.55);
  return mix(color, cloudColor, clouds * 0.28);
}

void main() {
  vec2 uv = gl_FragCoord.xy / uRes;
  vec2 screen = (uv - 0.5) * vec2(uRes.x / uRes.y, 1.0);
  vec3 camera = vec3(0.0, 2.65, -5.0);
  // A still camera. Only the water moves; scrolling can never move the horizon.
  vec3 ray = normalize(vec3(screen.x, screen.y - 0.062, 0.92));
  float hour = mod(uHour, 24.0);
  float angle = (hour - 12.0) * PI / 12.0;
  float altitude = cos(angle);
  float day = smoothstep(-0.14, 0.28, altitude);
  float night = 1.0 - smoothstep(-0.18, 0.04, altitude);
  float twilight = (1.0 - smoothstep(0.02, 0.42, abs(altitude))) * (1.0 - night);
  vec3 sun = normalize(vec3(sin(angle) * 0.45, max(0.025, altitude * 0.9), 0.82));
  vec3 moon = normalize(vec3(-sin(angle) * 0.42, max(0.12, -altitude * 0.72), 0.86));
  vec3 lightDir = normalize(mix(sun, moon, night));
  vec3 lightColor = mix(vec3(1.0, 0.91, 0.77), vec3(1.0, 0.53, 0.24), twilight);
  lightColor = mix(lightColor, vec3(0.38, 0.53, 0.78), night);
  float lightPower = mix(1.0, 0.24, night) * uGlow;
  vec3 color;

  if (ray.y >= -0.0006) {
    color = sky(ray, lightDir, day, twilight, night, true);
  } else {
    float distance = min(1600.0, -camera.y / ray.y);
    // Pixel footprint removes subpixel waves at the horizon instead of shimmer.
    float pixelDistance = distance / sqrt(camera.y * uRes.y);
    float footprint = max(0.008, pixelDistance * pixelDistance * 0.55);
    // Three bounded surface intersections provide actual wave relief/parallax.
    // Far away height fades, keeping the horizon stable and free of aliasing.
    float relief = 1.0 - smoothstep(45.0, 180.0, distance);
    for (int i = 0; i < 3; i++) {
      vec3 field = sea(camera.xz + ray.xz * distance, footprint);
      float target = (field.x * relief - camera.y) / ray.y;
      distance = mix(distance, clamp(target, distance * 0.65, distance * 1.35), 0.72);
    }
    vec3 position = camera + ray * distance;
    vec3 field = sea(position.xz, footprint);
    vec2 slope = field.yz;
    if (footprint < 0.65) slope += capillary(position.xz, footprint);
    vec3 normal = normalize(vec3(-slope.x, 1.0, -slope.y));
    vec3 view = -ray;
    // Keep reflection rays above the horizon even on a steep lee face.
    vec3 reflected = reflect(ray, normal);
    reflected.y = max(0.008, reflected.y);
    reflected = normalize(reflected);
    float facing = max(dot(normal, view), 0.0);
    float fresnel = 0.0204 + 0.9796 * pow(1.0 - facing, 5.0);
    vec3 reflection = sky(reflected, lightDir, day, twilight, night, false);

    vec3 deep = mix(vec3(0.007, 0.021, 0.039), vec3(0.012, 0.083, 0.110), day);
    vec3 teal = mix(vec3(0.015, 0.050, 0.074), vec3(0.027, 0.255, 0.278), day);
    float crestLight = smoothstep(-0.20, 0.43, field.x) * 0.48;
    vec3 water = mix(deep, teal, crestLight);
    float transmission = pow(max(dot(view, -lightDir), 0.0), 3.0);
    water += teal * transmission * max(field.x + 0.15, 0.0) * lightPower * 0.7;
    color = mix(water, reflection, clamp(fresnel, 0.04, 0.96));

    // A broken path of sunlight, not a fixed band painted over the image.
    vec3 halfway = normalize(lightDir + view);
    float ndh = max(dot(normal, halfway), 0.0);
    float roughness = mix(320.0, 85.0, smoothstep(0.04, 1.4, footprint));
    float specular = pow(ndh, roughness) * 1.35 + pow(ndh, 36.0) * 0.055;
    color += lightColor * specular * lightPower;

    // Sparse, fractured whitecaps only on the steepest crests.
    float foamTexture = noise(position.xz * 3.5 + field.yz * 2.0 + uTime * 0.055);
    float foam = smoothstep(0.30, 0.58, length(field.yz)) * smoothstep(0.17, 0.43, field.x);
    foam *= smoothstep(0.58, 0.83, foamTexture) * (1.0 - smoothstep(20.0, 90.0, distance));
    color = mix(color, mix(vec3(0.17, 0.25, 0.34), vec3(0.78, 0.87, 0.87), day), foam * 0.63);

    float fog = 1.0 - exp(-distance * 0.0075);
    vec3 horizonColor = sky(normalize(vec3(ray.x, 0.008, ray.z)), lightDir, day, twilight, night, false);
    color = mix(color, horizonColor, fog * 0.88);
  }
  // Gentle roll-off and subpixel dithering avoid banding in a calm night sky.
  color = color / (vec3(1.0) + color * 0.22);
  float vignette = 1.0 - smoothstep(0.32, 1.2, length(screen));
  color *= mix(0.83, 1.0, vignette);
  color += (hash(gl_FragCoord.xy) - 0.5) / 255.0;
  gl_FragColor = vec4(max(color, vec3(0.0)), 1.0);
}
`
