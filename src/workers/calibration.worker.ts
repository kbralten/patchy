import type {
  CalibrationProfile,
  CardLayoutPreference,
  DetectionResult,
  Point2D,
} from '../types/calibration';
import { solveCalibrationProfile } from '../color/solver';
import { detectColorCard } from '../cv/detector';
import { disambiguateAndScore } from '../cv/disambiguate';
import { downsampleRgba } from '../cv/preprocess';

export type WorkerRequest =
  | {
      type: 'detect-and-solve';
      requestId: number;
      imageId: string;
      imageName: string;
      rgbaBuffer: ArrayBuffer;
      width: number;
      height: number;
      layoutPreference: CardLayoutPreference;
    }
  | {
      type: 'resamp-and-solve';
      requestId: number;
      imageId: string;
      imageName: string;
      corners: [Point2D, Point2D, Point2D, Point2D];
      layoutPreference: CardLayoutPreference;
    };

export type WorkerResponse =
  | {
      type: 'result';
      requestId: number;
      imageId: string;
      detection: DetectionResult;
      profile: CalibrationProfile | null;
    }
  | {
      type: 'error';
      requestId: number;
      message: string;
    };

let cachedImageId: string | null = null;
let cachedRgba: Uint8ClampedArray | null = null;
let cachedWidth = 0;
let cachedHeight = 0;

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const msg = event.data;

  try {
    if (msg.type === 'detect-and-solve') {
      const raw = new Uint8ClampedArray(msg.rgbaBuffer);
      const down = downsampleRgba(raw, msg.width, msg.height, 1200);
      cachedImageId = msg.imageId;
      cachedRgba = down.rgba;
      cachedWidth = down.width;
      cachedHeight = down.height;

      const detection = detectColorCard(
        cachedRgba,
        cachedWidth,
        cachedHeight,
        msg.layoutPreference
      );

      let profile: CalibrationProfile | null = null;
      if (detection.sampledSrgb.length === 24) {
        profile = solveCalibrationProfile(detection.sampledSrgb, detection.layout, {
          sourceImageName: msg.imageName,
        });
      }

      const resp: WorkerResponse = {
        type: 'result',
        requestId: msg.requestId,
        imageId: msg.imageId,
        detection,
        profile,
      };
      self.postMessage(resp);
      return;
    }

    if (msg.type === 'resamp-and-solve') {
      if (!cachedRgba || cachedImageId !== msg.imageId) {
        throw new Error('Cached proxy image is not available in worker.');
      }

      const detection = disambiguateAndScore(
        cachedRgba,
        cachedWidth,
        cachedHeight,
        msg.corners,
        msg.layoutPreference
      );

      const profile = solveCalibrationProfile(
        detection.sampledSrgb,
        detection.layout,
        { sourceImageName: msg.imageName }
      );

      const resp: WorkerResponse = {
        type: 'result',
        requestId: msg.requestId,
        imageId: msg.imageId,
        detection: {
          ...detection,
          detected: true, // Manual corner placement always activates the profile
        },
        profile,
      };
      self.postMessage(resp);
    }
  } catch (err) {
    const resp: WorkerResponse = {
      type: 'error',
      requestId: msg.requestId,
      message: err instanceof Error ? err.message : String(err),
    };
    self.postMessage(resp);
  }
};
