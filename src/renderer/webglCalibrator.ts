import type { CalibrationProfile, RenderSettings } from '../types/calibration';
import { applyCalibrationToSrgb01 } from '../color/solver';

const VERTEX_SHADER_SRC = `#version 300 es
in vec2 aPosition;
in vec2 aTexCoord;
out vec2 vTexCoord;

void main() {
  gl_Position = vec4(aPosition, 0.0, 1.0);
  vTexCoord = aTexCoord;
}
`;

const FRAGMENT_SHADER_SRC = `#version 300 es
precision highp float;

in vec2 vTexCoord;
out vec4 outColor;

uniform sampler2D uImage;
uniform sampler2D uToneLut;
uniform vec3 uWhiteBalance;
uniform mat3 uCcm;
uniform float uApplyToneCurve;
uniform float uStrength;

vec3 srgbToLinear(vec3 c) {
  vec3 low = c / 12.92;
  vec3 high = pow((max(c, vec3(0.04045)) + 0.055) / 1.055, vec3(2.4));
  return mix(low, high, step(vec3(0.04045), c));
}

vec3 linearToSrgb(vec3 c) {
  vec3 clamped = max(c, vec3(0.0));
  vec3 low = clamped * 12.92;
  vec3 high = 1.055 * pow(max(clamped, vec3(0.0031308)), vec3(1.0 / 2.4)) - 0.055;
  return clamp(mix(low, high, step(vec3(0.0031308), clamped)), 0.0, 1.0);
}

vec3 softClip(vec3 x) {
  vec3 clamped = max(x, vec3(0.0));
  vec3 rolled = 0.94 + 0.06 * tanh((clamped - 0.94) / 0.06);
  return mix(clamped, rolled, step(vec3(0.94), clamped));
}

float lookupLut(float x) {
  float coord = (clamp(x, 0.0, 1.0) * 255.0 + 0.5) / 256.0;
  return texture(uToneLut, vec2(coord, 0.5)).r;
}

void main() {
  vec4 texel = texture(uImage, vTexCoord);
  vec3 orig = texel.rgb;

  if (uStrength <= 0.0001) {
    outColor = texel;
    return;
  }

  vec3 lin = srgbToLinear(orig) * uWhiteBalance;

  if (uApplyToneCurve > 0.5) {
    vec3 wbSrgb = linearToSrgb(softClip(lin));
    float yIn = dot(wbSrgb, vec3(0.2126, 0.7152, 0.0722));
    float yOut = lookupLut(yIn);
    float sc = yIn > 0.0001 ? (yOut / yIn) : 1.0;
    vec3 lumaCol = clamp(wbSrgb * sc, 0.0, 1.0);
    vec3 perChCol = vec3(lookupLut(wbSrgb.r), lookupLut(wbSrgb.g), lookupLut(wbSrgb.b));
    lin = srgbToLinear(0.5 * lumaCol + 0.5 * perChCol);
  }

  vec3 corr = softClip(uCcm * lin);
  vec3 cal = linearToSrgb(corr);

  vec3 finalRgb = mix(orig, cal, clamp(uStrength, 0.0, 1.0));
  outColor = vec4(finalRgb, texel.a);
}
`;

function compileShader(
  gl: WebGL2RenderingContext,
  type: number,
  source: string
): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('Failed to create WebGL shader');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) || 'Unknown shader compile error';
    gl.deleteShader(shader);
    throw new Error(log);
  }
  return shader;
}

export class WebGLCalibrator {
  private canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private vbo: WebGLBuffer | null = null;
  private imageTex: WebGLTexture | null = null;
  private lutTex: WebGLTexture | null = null;
  private maxTextureSize = 4096;

  private uImageLoc: WebGLUniformLocation | null = null;
  private uToneLutLoc: WebGLUniformLocation | null = null;
  private uWbLoc: WebGLUniformLocation | null = null;
  private uCcmLoc: WebGLUniformLocation | null = null;
  private uApplyToneLoc: WebGLUniformLocation | null = null;
  private uStrengthLoc: WebGLUniformLocation | null = null;

  private currentImageSource: TexImageSource | null = null;
  private imageWidth = 0;
  private imageHeight = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.initWebGL2();
  }

  private initWebGL2(): void {
    const gl = this.canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: true,
    });
    if (!gl) {
      this.gl = null;
      return;
    }

    try {
      const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SRC);
      const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SRC);
      const program = gl.createProgram();
      if (!program) throw new Error('Failed to create WebGL program');
      gl.attachShader(program, vs);
      gl.attachShader(program, fs);
      gl.linkProgram(program);
      gl.deleteShader(vs);
      gl.deleteShader(fs);

      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        const log = gl.getProgramInfoLog(program) || 'Program link failed';
        gl.deleteProgram(program);
        throw new Error(log);
      }

      const vao = gl.createVertexArray();
      const vbo = gl.createBuffer();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);

      // Full-screen quad: (x, y, u, v) with top-down V coordinates (ImageBitmap ignores UNPACK_FLIP_Y_WEBGL)
      const quad = new Float32Array([
        -1, -1, 0, 1,
         1, -1, 1, 1,
        -1,  1, 0, 0,
         1,  1, 1, 0,
      ]);
      gl.bufferData(gl.ARRAY_BUFFER, quad, gl.STATIC_DRAW);

      const posLoc = gl.getAttribLocation(program, 'aPosition');
      const uvLoc = gl.getAttribLocation(program, 'aTexCoord');
      gl.enableVertexAttribArray(posLoc);
      gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 16, 0);
      gl.enableVertexAttribArray(uvLoc);
      gl.vertexAttribPointer(uvLoc, 2, gl.FLOAT, false, 16, 8);
      gl.bindVertexArray(null);

      // Image texture
      const imageTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, imageTex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

      // 256x1 R8 Tone LUT texture
      const lutTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, lutTex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

      this.gl = gl;
      this.program = program;
      this.vao = vao;
      this.vbo = vbo;
      this.imageTex = imageTex;
      this.lutTex = lutTex;
      this.maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) || 4096;

      this.uImageLoc = gl.getUniformLocation(program, 'uImage');
      this.uToneLutLoc = gl.getUniformLocation(program, 'uToneLut');
      this.uWbLoc = gl.getUniformLocation(program, 'uWhiteBalance');
      this.uCcmLoc = gl.getUniformLocation(program, 'uCcm');
      this.uApplyToneLoc = gl.getUniformLocation(program, 'uApplyToneCurve');
      this.uStrengthLoc = gl.getUniformLocation(program, 'uStrength');
    } catch {
      this.gl = null;
    }
  }

  public isWebGL2Available(): boolean {
    return this.gl !== null;
  }

  public getMaxTextureSize(): number {
    return this.maxTextureSize;
  }

  public setImage(source: TexImageSource, width: number, height: number): void {
    this.currentImageSource = source;
    this.imageWidth = width;
    this.imageHeight = height;

    if (this.canvas.width !== width) this.canvas.width = width;
    if (this.canvas.height !== height) this.canvas.height = height;

    if (!this.gl || !this.imageTex) return;
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.imageTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  }

  public render(profile: CalibrationProfile | null, settings: RenderSettings): void {
    if (!this.currentImageSource || this.imageWidth === 0 || this.imageHeight === 0) {
      return;
    }

    if (!this.gl || !this.program || !this.vao || !this.imageTex || !this.lutTex) {
      this.renderCpuFallback(profile, settings);
      return;
    }

    const gl = this.gl;
    gl.viewport(0, 0, this.imageWidth, this.imageHeight);
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.imageTex);
    gl.uniform1i(this.uImageLoc, 0);

    // Upload 256-entry 1D LUT
    const lutBytes = new Uint8Array(256);
    if (profile && profile.toneLut.length === 256) {
      for (let i = 0; i < 256; i++) {
        lutBytes[i] = Math.max(0, Math.min(255, Math.round(profile.toneLut[i] * 255)));
      }
    } else {
      for (let i = 0; i < 256; i++) lutBytes[i] = i;
    }

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.lutTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.R8,
      256,
      1,
      0,
      gl.RED,
      gl.UNSIGNED_BYTE,
      lutBytes
    );
    gl.uniform1i(this.uToneLutLoc, 1);

    if (profile) {
      gl.uniform3f(
        this.uWbLoc,
        profile.whiteBalance[0],
        profile.whiteBalance[1],
        profile.whiteBalance[2]
      );
      const m = profile.ccm;
      // Pack row-major CCM into GLSL column-major mat3
      const colMajor = new Float32Array([
        m[0], m[3], m[6],
        m[1], m[4], m[7],
        m[2], m[5], m[8],
      ]);
      gl.uniformMatrix3fv(this.uCcmLoc, false, colMajor);
      gl.uniform1f(this.uApplyToneLoc, settings.applyToneCurve ? 1.0 : 0.0);
      gl.uniform1f(this.uStrengthLoc, settings.strength);
    } else {
      gl.uniform3f(this.uWbLoc, 1, 1, 1);
      gl.uniformMatrix3fv(
        this.uCcmLoc,
        false,
        new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1])
      );
      gl.uniform1f(this.uApplyToneLoc, 0.0);
      gl.uniform1f(this.uStrengthLoc, 0.0);
    }

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
  }

  private renderCpuFallback(
    profile: CalibrationProfile | null,
    settings: RenderSettings
  ): void {
    const ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx || !this.currentImageSource) return;
    ctx.drawImage(
      this.currentImageSource as CanvasImageSource,
      0,
      0,
      this.imageWidth,
      this.imageHeight
    );
    if (!profile || settings.strength <= 0) return;

    const imgData = ctx.getImageData(0, 0, this.imageWidth, this.imageHeight);
    const data = imgData.data;
    for (let i = 0; i < data.length; i += 4) {
      const [r, g, b] = applyCalibrationToSrgb01(
        [data[i] / 255, data[i + 1] / 255, data[i + 2] / 255],
        profile,
        settings
      );
      data[i] = Math.round(r * 255);
      data[i + 1] = Math.round(g * 255);
      data[i + 2] = Math.round(b * 255);
    }
    ctx.putImageData(imgData, 0, 0);
  }

  public dispose(): void {
    if (!this.gl) return;
    const gl = this.gl;
    if (this.imageTex) gl.deleteTexture(this.imageTex);
    if (this.lutTex) gl.deleteTexture(this.lutTex);
    if (this.vbo) gl.deleteBuffer(this.vbo);
    if (this.vao) gl.deleteVertexArray(this.vao);
    if (this.program) gl.deleteProgram(this.program);
    this.gl = null;
    this.currentImageSource = null;
  }
}
