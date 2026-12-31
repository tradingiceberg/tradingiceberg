/**
 * Lightweight shared GPU renderer telemetry state.
 * Kept in a zero-dependency leaf module so `StatusBar` can inspect WebGL2 stats
 * without statically importing the 100+ KB `tv-engine` chunk at initial boot.
 */

export interface GpuRendererTelemetry {
  available: boolean;
  backend: 'WEBGL2' | 'CANVAS2D_FALLBACK';
  rendererName: string;
  activeContexts: number;
  framesRendered: number;
  lastFrameRects: number;
  lastFrameDrawCalls: number;
  lastFrameMs: number;
  contextLossCount: number;
}

export const gpuTelemetryState: GpuRendererTelemetry = {
  available: false,
  backend: 'CANVAS2D_FALLBACK',
  rendererName: 'Canvas2D',
  activeContexts: 0,
  framesRendered: 0,
  lastFrameRects: 0,
  lastFrameDrawCalls: 0,
  lastFrameMs: 0,
  contextLossCount: 0,
};

export function getGpuRendererTelemetry(): GpuRendererTelemetry {
  return { ...gpuTelemetryState };
}
