# Patchy

**Patchy** is a 100% client-side web application for color-calibrating photographs using a 24-patch color target card. All image decoding, card detection, color-profile solving, real-time previewing, and full-resolution exporting run locally in your browser—no images or data are ever uploaded to a server.

---

## Features

- **100% Local & Private:** Runs entirely in the browser using Web Workers and WebGL2.
- **Format Support:**
  - **Import:** JPEG (`.jpg`, `.jpeg`), PNG (`.png`), and WebP (`.webp`), with automatic EXIF orientation handling.
  - **Export:** Full-resolution PNG, JPEG (configurable quality), and WebP, plus `.zip` archives for batch exports.
- **Automatic Card Detection:** Locates 24-patch color cards whether they fill the frame or occupy a small portion of a larger scene, with automatic orientation (`0° / 90° / 180° / 270°`) and layout disambiguation (`Standard` vs. `Flipped Rows 1 & 3`, such as the Datacolor SpyderCHECKR 24).
- **Manual Corner Fallback:** Drag 4 corner handles directly onto the card if a scene has extreme lighting, glare, or occlusion.
- **Interactive Comparison Viewer:**
  - **Wiper** split-slider overlay and **Side-by-Side** view with synchronized pan and cursor-centered zoom.
  - Toggleable **Card Outline** and **24-Patch Grid** overlays with per-patch $\Delta E_{2000}$ hover tooltips.
- **Two Calibration Workflows:**
  1. **In-Frame:** Drop a photo that includes a color card in the scene to detect, calibrate, and export it directly.
  2. **Profile + Batch:** Build a reusable profile from a dedicated reference card photo (or import a saved `.patchy-profile.json`), then preview and batch-export multiple target photos.

---

## Quick Start (User Guide)

### 1. In-Frame Calibration
1. Select **In-Frame** in the top toolbar and drop a photo containing a 24-patch color card onto the workspace (or click **Select Photo**).
2. Patchy automatically detects the card, identifies its orientation and layout, and displays the calibrated result.
3. Inspect the result using **Wiper** or **Side-by-Side** mode:
   - Scroll to zoom in/out; click and drag to pan.
   - Toggle **Outline** and **Patches** to verify alignment and inspect per-patch $\Delta E_{2000}$ accuracy.
   - If auto-detection misses or needs refinement, click **Adjust Corners** and drag the 4 amber handles to the outer corners of the 24-patch grid.
4. Fine-tune the output in the right-hand **Calibration Profile** panel:
   - **Calibration Strength (`0%–100%`):** Blend between the original photo and the calibrated result.
   - **Apply Neutral Tone Curve:** Toggle the 1D neutral luminance/contrast curve on or off.
   - **Card Layout (`Auto` / `Standard` / `Flip 1&3`):** Override layout detection if needed.
5. Click **Export Image**, choose **JPEG**, **PNG**, or **WebP** (and quality), and download at full original resolution.

### 2. Profile + Batch Calibration
1. Switch to **Profile + Batch** (or click **Use Profile in Batch Mode** from an existing In-Frame calibration).
2. Drop a reference photo of your color card—or load a previously exported `.patchy-profile.json` file.
3. Click **Add Photos** (or drag and drop multiple photos) to populate the bottom batch filmstrip.
4. Click any thumbnail in the strip to preview it in the Comparison Viewer, click **REF PROFILE** on the left to inspect or adjust the reference card, or click **Export All (.zip)** to download all calibrated images in a single archive.

---

## Theory of Operation

Patchy splits calibration into two stages: **computer-vision target extraction** (running off the main thread in a Web Worker) and **colorimetric profile solving & GPU rendering**.

### 1. Patch-First Card Auto-Detection

Real-world target photos pose two opposite challenges: full-frame cards with dark bezels on dark surfaces (low outer-edge contrast), and in-frame cards occupying only a small fraction of a cluttered scene. Patchy uses a **patch-first** pipeline on a ~1200 px proxy image:

1. **Multi-Scale Adaptive Thresholding:** Builds an integral image and runs local-mean adaptive thresholding across three spatial scales to isolate uniform square/quadrilateral patches from both dark bezels and small-in-frame backgrounds.
2. **Shape & Uniformity Filtering:** Extracts 4-connected components, computes each component's convex hull and minimum-area oriented bounding box, and filters by aspect ratio (`<= 1.55`), hull solidity (making detection resilient to printed text inside patches), and trimmed interior color variance.
3. **Projective Lattice Fitting:** Groups compatible neighboring candidates, grows a `6×4` or `4×6` grid via breadth-first finite-difference prediction (tolerating missing dark or glare-affected patches), and fits a `3×3` planar homography using Hartley-normalized DLT with inlier re-association. An outer dark-contour fallback runs if patch candidates are sparse.
4. **Trimmed Interior Sampling:** Warps the fitted quad into canonical `6×4` coordinates and samples the central region of each cell using a **20% / 20% luminance-trimmed mean** to discard border shadows, glare, and printed labels.
5. **Orientation & Layout Disambiguation:** Evaluates all 4 cyclic corner rotations against both the **Standard** and **Flipped Rows 1 & 3** reference tables, identifying the grayscale ramp (`L* = 96 → 20`) by lowest mean chroma and monotonic lightness direction, and selecting the candidate with the lowest post-white-balance $\Delta E_{2000}$ cost.

### 2. Color Calibration Math

Reference 24-patch CIELAB values are defined under **CIE D50 (2° observer)**:

1. **Reference Target Conversion:**
   $$\text{CIELAB (D50)} \longrightarrow \text{XYZ (D50)} \xrightarrow{\text{Bradford}} \text{XYZ (D65)} \longrightarrow \text{Linear sRGB}$$
2. **White Balance:** Sampled patch values are linearized using the IEC 61966-2-1 inverse sRGB transfer function. Per-channel linear `(R, G, B)` gains are solved from the 6 neutral patches, weighted toward the mid-gray patches to avoid highlight clipping or shadow noise.
3. **1D Neutral Tone Curve (LUT):** A 256-entry monotonic cubic Hermite spline (Fritsch–Carlson PCHIP) is fitted from the post-white-balance neutral patch luminances to the target neutral luminances. When enabled, it is applied in sRGB-encoded space as a 50/50 blend of luminance-preserving scaling and per-channel mapping to correct camera tone curves without over-saturating colors.
4. **3×3 Color Correction Matrix (CCM):** A ridge-regularized weighted least-squares `3×3` matrix ($\lambda = 0.002$, shrinking toward identity with $2\times$ weight on neutral patches) maps the tone-adjusted linear RGB values to the D65 reference linear RGB targets.
5. **Highlight Soft-Clipping & Accuracy:** Linear values above `0.94` undergo a smooth $C^1$ `tanh` roll-off before sRGB gamma encoding to prevent harsh hue shifts in bright highlights. Accuracy is reported as Mean and Max **CIEDE2000 ($\Delta E_{2000}$)** across all 24 patches before and after calibration.

### 3. Real-Time Preview & Full-Resolution Export

The interactive viewer uploads the decoded image once as a GPU texture and executes the `sRGB → Linear → White Balance → Tone LUT → 3×3 CCM → Soft-Clip → sRGB → Strength Blend` pipeline in a **WebGL2** fragment shader for 60 fps slider and comparison updates. Full-resolution exports reuse the same WebGL2 shader on an offscreen canvas (with an automatic strip-based 2D CPU fallback matching the exact shader math if an image exceeds `MAX_TEXTURE_SIZE` or WebGL2 is unavailable).

---

## Local Development

### Prerequisites
- Node.js 20+ and npm

### Commands
```bash
# Install dependencies
npm install

# Start development server
npm run dev

# Run unit and CV integration tests (Vitest)
npm test

# Type-check and build for production
npm run build

# Preview production build
npm run preview
```
