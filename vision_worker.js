/* global ObjectDetector, FilesetResolver, cocoSsd, tf */
let detector = null;
let mode = 'none';

async function loadCoco() {
  if (!self.tf) {
    importScripts('https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@4.22.0/dist/tf.min.js');
  }
  if (!self.cocoSsd) {
    importScripts('https://cdn.jsdelivr.net/npm/@tensorflow-models/coco-ssd@2.2.3/dist/coco-ssd.min.js');
  }
  detector = await self.cocoSsd.load({ base: 'lite_mobilenet_v2' });
  mode = 'coco';
}

async function loadMediaPipe() {
  const visionApi = await import(new URL('./vendor/mediapipe/vision_bundle.mjs', self.location.href).href);
  const wasmRoot = new URL('./vendor/mediapipe/wasm', self.location.href).href;
  const vision = await visionApi.FilesetResolver.forVisionTasks(wasmRoot);
  detector = await visionApi.ObjectDetector.createFromOptions(vision, {
    baseOptions: {
      modelAssetPath: new URL('./vendor/mediapipe/efficientdet_lite0.tflite', self.location.href).href,
      delegate: 'GPU',
    },
    runningMode: 'VIDEO',
    scoreThreshold: 0.25,
    maxResults: 8,
  });
  mode = 'mediapipe';
}

function mapMediaPipe(result, width, height) {
  const detections = (result && result.detections) || [];
  return detections.map(function (item) {
    const category = (item.categories && item.categories[0]) || {};
    const box = item.boundingBox || {};
    const label = category.categoryName === 'cell phone' ? 'cell phone' : category.categoryName;
    return {
      label: label,
      x: (box.originX || 0) / width,
      y: (box.originY || 0) / height,
      width: (box.width || 0) / width,
      height: (box.height || 0) / height,
      score: category.score || 0,
    };
  }).filter(function (item) {
    return item.label === 'person' || item.label === 'cell phone';
  });
}

self.onmessage = async function (event) {
  const message = event.data || {};
  if (message.type === 'init') {
    try {
      await loadMediaPipe();
    } catch (error) {
      try {
        await loadCoco();
      } catch (fallbackError) {
        mode = 'none';
      }
    }
    self.postMessage({ type: 'ready', mode: mode });
    return;
  }
  if (message.type !== 'detect' || !detector) {
    if (message.bitmap && message.bitmap.close) {
      message.bitmap.close();
    }
    return;
  }
  const bitmap = message.bitmap;
  try {
    let boxes = [];
    if (mode === 'mediapipe') {
      const result = detector.detectForVideo(bitmap, message.timestamp || performance.now());
      boxes = mapMediaPipe(result, bitmap.width, bitmap.height);
    } else {
      const predictions = await detector.detect(bitmap, 8, 0.25);
      boxes = predictions
        .filter(function (item) {
          return item.class === 'person' || item.class === 'cell phone';
        })
        .map(function (item) {
          return {
            label: item.class,
            x: item.bbox[0] / bitmap.width,
            y: item.bbox[1] / bitmap.height,
            width: item.bbox[2] / bitmap.width,
            height: item.bbox[3] / bitmap.height,
            score: item.score,
          };
        });
    }
    self.postMessage({
      type: 'result',
      boxes: boxes,
      width: message.videoWidth,
      height: message.videoHeight,
      crop: message.crop || null,
    });
  } catch (error) {
    self.postMessage({ type: 'result', boxes: [], width: message.videoWidth, height: message.videoHeight });
  } finally {
    if (bitmap && bitmap.close) {
      bitmap.close();
    }
  }
};
