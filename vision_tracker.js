(function () {
  const radar = window.alamRadar || (window.alamRadar = {});
  const state = {
    started: false,
    loading: false,
    model: null,
    boxes: [],
    videoWidth: 0,
    videoHeight: 0,
    lastRun: 0,
    tracks: [],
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

  async function ensureModel() {
    if (state.model || state.loading) {
      return state.model;
    }
    state.loading = true;
    try {
      if (!window.tf) {
        await loadScript('https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@4.22.0/dist/tf.min.js');
      }
      if (!window.cocoSsd) {
        await loadScript('https://cdn.jsdelivr.net/npm/@tensorflow-models/coco-ssd@2.2.3/dist/coco-ssd.min.js');
      }
      if (window.cocoSsd) {
        state.model = await window.cocoSsd.load({ base: 'lite_mobilenet_v2' });
      }
    } catch (error) {
      state.model = null;
    }
    state.loading = false;
    return state.model;
  }

  function findVideo() {
    const videos = Array.from(document.querySelectorAll('video'));
    return videos.find(function (video) {
      return video.videoWidth > 0 && video.readyState >= 2;
    }) || null;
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

  function smooth(detections) {
    const alpha = 0.38;
    const nextTracks = [];
    detections.forEach(function (det) {
      let best = null;
      let bestIou = 0.2;
      state.tracks.forEach(function (track) {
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
        nextTracks.push({
          label: det.label,
          x: best.x * (1 - alpha) + det.x * alpha,
          y: best.y * (1 - alpha) + det.y * alpha,
          width: best.width * (1 - alpha) + det.width * alpha,
          height: best.height * (1 - alpha) + det.height * alpha,
          score: det.score,
        });
      } else {
        nextTracks.push(det);
      }
    });
    state.tracks = nextTracks;
    state.boxes = nextTracks;
  }

  async function tick(now) {
    if (!state.started) {
      return;
    }
    requestAnimationFrame(tick);
    if (now - state.lastRun < 70) {
      return;
    }
    state.lastRun = now;
    const video = findVideo();
    const model = state.model;
    if (!video || !model) {
      return;
    }
    try {
      const predictions = await model.detect(video, 8, 0.4);
      state.videoWidth = video.videoWidth;
      state.videoHeight = video.videoHeight;
      const mapped = predictions
        .filter(function (item) {
          return item.class === 'person' || item.class === 'cell phone';
        })
        .map(function (item) {
          return {
            label: item.class,
            x: item.bbox[0] / video.videoWidth,
            y: item.bbox[1] / video.videoHeight,
            width: item.bbox[2] / video.videoWidth,
            height: item.bbox[3] / video.videoHeight,
            score: item.score,
          };
        });
      smooth(mapped);
    } catch (error) {
      // Keep the last stable boxes if a frame fails.
    }
  }

  radar.startVision = function () {
    if (state.started) {
      return;
    }
    state.started = true;
    ensureModel().then(function () {
      requestAnimationFrame(tick);
    });
  };

  radar.detections = function () {
    return JSON.stringify({
      boxes: state.boxes,
      videoWidth: state.videoWidth,
      videoHeight: state.videoHeight,
    });
  };
})();
