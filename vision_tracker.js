(function () {
  const radar = window.alamRadar || (window.alamRadar = {});
  const state = {
    started: false,
    loading: false,
    hidden: false,
    worker: null,
    workerReady: false,
    pendingDetect: null,
    detectorMode: 'none',
    mainDetector: null,
    busy: false,
    boxes: [],
    tracks: [],
    nextId: 1,
    lockedId: null,
    lockedHistogram: null,
    videoWidth: 0,
    videoHeight: 0,
    verticalFovDeg: 60,
    lastDetect: 0,
    detectInterval: 110,
    frameTimes: [],
    canvas: null,
    cropCanvas: null,
  };

  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      const script = document.createElement('script');
      script.src = src;
      script.async = true;
      script.onload = resolve;
      script.onerror = reject;
      document.head.appendChild(script);
    });
  }

  function findVideo() {
    const videos = Array.from(document.querySelectorAll('video'));
    return videos.find(function (video) {
      return video.videoWidth > 0 && video.readyState >= 2;
    }) || null;
  }

  function readFov(video) {
    try {
      const stream = video.srcObject;
      const track = stream && stream.getVideoTracks && stream.getVideoTracks()[0];
      if (!track) {
        return;
      }
      const settings = track.getSettings ? track.getSettings() : {};
      const caps = track.getCapabilities ? track.getCapabilities() : {};
      const fov = settings.fov || settings.verticalFieldOfView || caps.fov || caps.verticalFieldOfView;
      if (typeof fov === 'number' && fov > 20 && fov < 140) {
        state.verticalFovDeg = fov;
      }
    } catch (error) {
      state.verticalFovDeg = 60;
    }
  }

  function iou(a, b) {
    const x1 = Math.max(a.x, b.x);
    const y1 = Math.max(a.y, b.y);
    const x2 = Math.min(a.x + a.width, b.x + b.width);
    const y2 = Math.min(a.y + a.height, b.y + b.height);
    const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
    const union = a.width * a.height + b.width * b.height - inter;
    return union <= 0 ? 0 : inter / union;
  }

  function predict(track, dt) {
    track.x += track.vx * dt;
    track.y += track.vy * dt;
    track.width = Math.max(0.02, track.width + track.vw * dt);
    track.height = Math.max(0.02, track.height + track.vh * dt);
  }

  function updateTrack(track, det, dt) {
    const safeDt = Math.max(dt, 0.016);
    track.vx = track.vx * 0.6 + ((det.x - track.x) / safeDt) * 0.4;
    track.vy = track.vy * 0.6 + ((det.y - track.y) / safeDt) * 0.4;
    track.vw = track.vw * 0.6 + ((det.width - track.width) / safeDt) * 0.4;
    track.vh = track.vh * 0.6 + ((det.height - track.height) / safeDt) * 0.4;
    track.x = det.x;
    track.y = det.y;
    track.width = det.width;
    track.height = det.height;
    track.score = det.score;
    track.missed = 0;
    track.hits += 1;
  }

  function histogramFor(video, box) {
    const canvas = state.cropCanvas || (state.cropCanvas = document.createElement('canvas'));
    const sx = Math.max(0, Math.floor((box.x + box.width * 0.25) * video.videoWidth));
    const sy = Math.max(0, Math.floor((box.y + box.height * 0.28) * video.videoHeight));
    const sw = Math.max(4, Math.floor(box.width * 0.5 * video.videoWidth));
    const sh = Math.max(4, Math.floor(box.height * 0.34 * video.videoHeight));
    canvas.width = 24;
    canvas.height = 24;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(video, sx, sy, sw, sh, 0, 0, 24, 24);
    const pixels = ctx.getImageData(0, 0, 24, 24).data;
    const hist = new Array(16).fill(0);
    for (let i = 0; i < pixels.length; i += 4) {
      const r = pixels[i] / 255;
      const g = pixels[i + 1] / 255;
      const b = pixels[i + 2] / 255;
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      let hue = 0;
      if (max !== min) {
        if (max === r) hue = ((g - b) / (max - min)) % 6;
        else if (max === g) hue = (b - r) / (max - min) + 2;
        else hue = (r - g) / (max - min) + 4;
      }
      const bin = Math.max(0, Math.min(15, Math.floor((hue / 6) * 16)));
      hist[bin] += 1;
    }
    const total = hist.reduce(function (sum, value) { return sum + value; }, 0) || 1;
    return hist.map(function (value) { return value / total; });
  }

  function histogramDistance(a, b) {
    if (!a || !b) {
      return 1;
    }
    let sum = 0;
    for (let i = 0; i < a.length; i += 1) {
      sum += Math.min(a[i], b[i]);
    }
    return 1 - sum;
  }

  function associate(detections, video, countMisses) {
    const now = performance.now();
    const dt = Math.min(0.25, (now - (state.lastPredict || now)) / 1000);
    state.lastPredict = now;
    state.tracks.forEach(function (track) { predict(track, dt); });

    const high = detections.filter(function (det) { return det.score >= 0.5; });
    const low = detections.filter(function (det) { return det.score >= 0.25 && det.score < 0.5; });
    const unmatchedTracks = state.tracks.slice();

    function match(pool, threshold) {
      pool.forEach(function (det) {
        let best = null;
        let bestIou = threshold;
        unmatchedTracks.forEach(function (track) {
          if (track.label !== det.label) {
            return;
          }
          const overlap = iou(track, det);
          if (overlap > bestIou) {
            bestIou = overlap;
            best = track;
          }
        });
        if (best) {
          updateTrack(best, det, dt);
          const index = unmatchedTracks.indexOf(best);
          if (index >= 0) unmatchedTracks.splice(index, 1);
          det.matched = true;
        }
      });
    }

    match(high, 0.3);
    match(low, 0.2);

    high.concat(low).forEach(function (det) {
      if (det.matched) {
        return;
      }
      state.tracks.push({
        id: state.nextId++,
        label: det.label,
        x: det.x,
        y: det.y,
        width: det.width,
        height: det.height,
        score: det.score,
        vx: 0,
        vy: 0,
        vw: 0,
        vh: 0,
        missed: 0,
        hits: 1,
      });
    });

    if (countMisses !== false) {
      unmatchedTracks.forEach(function (track) {
        track.missed += 1;
      });
    }
    state.tracks = state.tracks.filter(function (track) {
      return track.missed < 10;
    });

    if (state.lockedId != null) {
      const locked = state.tracks.find(function (track) { return track.id === state.lockedId; });
      if (!locked && state.lockedHistogram && video) {
        let best = null;
        let bestScore = 0.28;
        state.tracks.forEach(function (track) {
          if (track.label !== 'person') {
            return;
          }
          const distance = histogramDistance(state.lockedHistogram, histogramFor(video, track));
          if (distance < bestScore) {
            bestScore = distance;
            best = track;
          }
        });
        if (best) {
          state.lockedId = best.id;
        }
      }
    }

    state.boxes = state.tracks
      .filter(function (track) { return track.missed < 8; })
      .map(function (track) {
        return {
          id: track.id,
          label: track.label,
          x: track.x,
          y: track.y,
          width: track.width,
          height: track.height,
          score: track.score,
          locked: track.id === state.lockedId,
        };
      });
  }

  function drawInput(video, crop) {
    const canvas = state.canvas || (state.canvas = document.createElement('canvas'));
    canvas.width = 320;
    canvas.height = 320;
    const ctx = canvas.getContext('2d');
    if (crop) {
      ctx.drawImage(
        video,
        crop.x * video.videoWidth,
        crop.y * video.videoHeight,
        crop.width * video.videoWidth,
        crop.height * video.videoHeight,
        0,
        0,
        320,
        320,
      );
    } else {
      ctx.drawImage(video, 0, 0, 320, 320);
    }
    return canvas;
  }

  function remapCrop(boxes, crop) {
    if (!crop) {
      return boxes;
    }
    return boxes.map(function (box) {
      return {
        label: box.label,
        x: crop.x + box.x * crop.width,
        y: crop.y + box.y * crop.height,
        width: box.width * crop.width,
        height: box.height * crop.height,
        score: box.score,
      };
    });
  }

  async function detectMain(video, crop) {
    if (!state.mainDetector) {
      return [];
    }
    const canvas = drawInput(video, crop);
    if (state.detectorMode === 'mediapipe') {
      const result = state.mainDetector.detectForVideo(canvas, performance.now());
      const detections = (result && result.detections) || [];
      return remapCrop(detections.map(function (item) {
        const category = (item.categories && item.categories[0]) || {};
        const box = item.boundingBox || {};
        return {
          label: category.categoryName,
          x: (box.originX || 0) / 320,
          y: (box.originY || 0) / 320,
          width: (box.width || 0) / 320,
          height: (box.height || 0) / 320,
          score: category.score || 0,
        };
      }).filter(function (item) {
        return item.label === 'person' || item.label === 'cell phone';
      }), crop);
    }
    const predictions = await state.mainDetector.detect(canvas, 8, 0.25);
    return remapCrop(predictions
      .filter(function (item) { return item.class === 'person' || item.class === 'cell phone'; })
      .map(function (item) {
        return {
          label: item.class,
          x: item.bbox[0] / 320,
          y: item.bbox[1] / 320,
          width: item.bbox[2] / 320,
          height: item.bbox[3] / 320,
          score: item.score,
        };
      }), crop);
  }

  function phoneCrop() {
    if (state.lockedId == null) {
      return null;
    }
    const locked = state.tracks.find(function (track) { return track.id === state.lockedId; });
    if (!locked || locked.label !== 'cell phone') {
      return null;
    }
    const pad = 0.08;
    const x = Math.max(0, locked.x - pad);
    const y = Math.max(0, locked.y - pad);
    return {
      x: x,
      y: y,
      width: Math.min(1 - x, locked.width + pad * 2),
      height: Math.min(1 - y, locked.height + pad * 2),
    };
  }

  async function runDetection(video) {
    if (state.busy || state.hidden) {
      return;
    }
    state.busy = true;
    const started = performance.now();
    try {
      readFov(video);
      state.videoWidth = video.videoWidth;
      state.videoHeight = video.videoHeight;
      let boxes = [];
      const crop = phoneCrop();
      if (state.worker && state.workerReady && typeof createImageBitmap === 'function') {
        const canvas = drawInput(video, null);
        const bitmap = await createImageBitmap(canvas);
        const result = await new Promise(function (resolve) {
          const timer = setTimeout(function () { resolve({ boxes: [] }); }, 800);
          state.pendingDetect = function (data) {
            clearTimeout(timer);
            resolve(data);
          };
          state.worker.postMessage({
            type: 'detect',
            bitmap: bitmap,
            timestamp: performance.now(),
            videoWidth: video.videoWidth,
            videoHeight: video.videoHeight,
          }, [bitmap]);
        });
        boxes = result.boxes || [];
        if (crop) {
          const cropCanvas = drawInput(video, crop);
          const cropBitmap = await createImageBitmap(cropCanvas);
          const cropResult = await new Promise(function (resolve) {
            const timer = setTimeout(function () { resolve({ boxes: [] }); }, 800);
            state.pendingDetect = function (data) {
              clearTimeout(timer);
              resolve(data);
            };
            state.worker.postMessage({
              type: 'detect',
              bitmap: cropBitmap,
              timestamp: performance.now(),
              videoWidth: video.videoWidth,
              videoHeight: video.videoHeight,
            }, [cropBitmap]);
          });
          boxes = boxes.concat(remapCrop(cropResult.boxes || [], crop));
        }
      } else {
        boxes = await detectMain(video, null);
        if (crop) {
          boxes = boxes.concat(await detectMain(video, crop));
        }
      }
      associate(boxes, video);
    } catch (error) {
      // Keep predicting the last tracks if a frame fails.
    }
    const elapsed = performance.now() - started;
    state.frameTimes.push(elapsed);
    if (state.frameTimes.length > 8) {
      state.frameTimes.shift();
    }
    const average = state.frameTimes.reduce(function (sum, value) { return sum + value; }, 0) / state.frameTimes.length;
    state.detectInterval = average > 140 ? 160 : 110;
    state.busy = false;
  }

  function schedule(video) {
    if (!state.started) {
      return;
    }
    const loop = function () {
      if (!state.started) {
        return;
      }
      const current = findVideo() || video;
      const now = performance.now();
      if (current && now - state.lastDetect >= state.detectInterval) {
        state.lastDetect = now;
        runDetection(current);
      } else if (current) {
        associate([], current, false);
      }
      if (current && typeof current.requestVideoFrameCallback === 'function') {
        current.requestVideoFrameCallback(loop);
      } else {
        requestAnimationFrame(loop);
      }
    };
    if (video && typeof video.requestVideoFrameCallback === 'function') {
      video.requestVideoFrameCallback(loop);
    } else {
      requestAnimationFrame(loop);
    }
  }

  async function ensureMainDetector() {
    try {
      const visionApi = await import(new URL('vendor/mediapipe/vision_bundle.mjs', document.baseURI).href);
      const wasmRoot = new URL('vendor/mediapipe/wasm', document.baseURI).href;
      const vision = await visionApi.FilesetResolver.forVisionTasks(wasmRoot);
      state.mainDetector = await visionApi.ObjectDetector.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: new URL('vendor/mediapipe/efficientdet_lite0.tflite', document.baseURI).href,
          delegate: 'GPU',
        },
        runningMode: 'VIDEO',
        scoreThreshold: 0.25,
        maxResults: 8,
      });
      state.detectorMode = 'mediapipe';
      return;
    } catch (error) {
      // Fall through to COCO-SSD.
    }
    if (!window.tf) {
      await loadScript('https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@4.22.0/dist/tf.min.js');
    }
    if (!window.cocoSsd) {
      await loadScript('https://cdn.jsdelivr.net/npm/@tensorflow-models/coco-ssd@2.2.3/dist/coco-ssd.min.js');
    }
    if (window.cocoSsd) {
      state.mainDetector = await window.cocoSsd.load({ base: 'lite_mobilenet_v2' });
      state.detectorMode = 'coco';
    }
  }

  function startWorker() {
    if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') {
      return false;
    }
    try {
      state.worker = new Worker('vision_worker.js', { type: 'module' });
      state.worker.onmessage = function (event) {
        if (event.data && event.data.type === 'ready') {
          state.workerReady = event.data.mode !== 'none';
          state.detectorMode = event.data.mode || 'none';
          if (!state.workerReady) {
            ensureMainDetector();
          }
          return;
        }
        if (event.data && event.data.type === 'result' && state.pendingDetect) {
          const done = state.pendingDetect;
          state.pendingDetect = null;
          done(event.data);
        }
      };
      state.worker.postMessage({ type: 'init' });
      return true;
    } catch (error) {
      state.worker = null;
      return false;
    }
  }

  document.addEventListener('visibilitychange', function () {
    state.hidden = document.hidden;
    const video = findVideo();
    if (!video) {
      return;
    }
    if (document.hidden) {
      video.pause();
      const stream = video.srcObject;
      if (stream && stream.getTracks) {
        stream.getTracks().forEach(function (track) { track.enabled = false; });
      }
    } else {
      const stream = video.srcObject;
      if (stream && stream.getTracks) {
        stream.getTracks().forEach(function (track) { track.enabled = true; });
      }
      video.play().catch(function () {});
    }
  });

  radar.startVision = function () {
    if (state.started) {
      return;
    }
    state.started = true;
    if (!startWorker()) {
      ensureMainDetector();
    }
    schedule(findVideo());
  };

  radar.lockAt = function (nx, ny) {
    let best = null;
    let bestDist = 0.18;
    state.tracks.forEach(function (track) {
      const cx = track.x + track.width / 2;
      const cy = track.y + track.height / 2;
      const inside = nx >= track.x && nx <= track.x + track.width && ny >= track.y && ny <= track.y + track.height;
      const dist = Math.hypot(cx - nx, cy - ny);
      if (inside || dist < bestDist) {
        bestDist = inside ? 0 : dist;
        best = track;
      }
    });
    if (!best) {
      return '';
    }
    state.lockedId = best.id;
    const video = findVideo();
    if (video && best.label === 'person') {
      state.lockedHistogram = histogramFor(video, best);
    }
    return JSON.stringify({ id: best.id, label: best.label, height: best.height, width: best.width });
  };

  radar.detections = function () {
    return JSON.stringify({
      boxes: state.boxes,
      videoWidth: state.videoWidth,
      videoHeight: state.videoHeight,
      verticalFovDeg: state.verticalFovDeg,
      lockedId: state.lockedId,
      detector: state.detectorMode,
    });
  };
})();
