(function () {
  const call = window.alamVideoCall || (window.alamVideoCall = {});
  const state = {
    pc: null,
    localStream: null,
    remoteStream: null,
    facingMode: 'user',
    muted: false,
    cameraOff: false,
    pendingIce: [],
    remoteReady: false,
    connected: false,
    stage: null,
  };

  const iceServers = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ];

  function stageElement() {
    return state.stage || document.getElementById('alam-video-stage');
  }

  function ensureVideos(stage) {
    let remote = stage.querySelector('video[data-role="remote"]');
    let local = stage.querySelector('video[data-role="local"]');
    if (!remote) {
      remote = document.createElement('video');
      remote.dataset.role = 'remote';
      remote.autoplay = true;
      remote.playsInline = true;
      remote.setAttribute('playsinline', 'true');
      remote.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;object-fit:cover;background:#070B14;';
      stage.appendChild(remote);
    }
    if (!local) {
      local = document.createElement('video');
      local.dataset.role = 'local';
      local.autoplay = true;
      local.muted = true;
      local.playsInline = true;
      local.setAttribute('playsinline', 'true');
      local.style.cssText = 'position:absolute;left:16px;bottom:168px;width:112px;height:156px;object-fit:cover;border-radius:16px;border:2px solid #00E5FF;background:#0C1424;z-index:2;';
      stage.appendChild(local);
    }
    return { remote: remote, local: local };
  }

  function attachStreams() {
    const stage = stageElement();
    if (!stage) {
      return;
    }
    stage.style.position = 'relative';
    stage.style.width = '100%';
    stage.style.height = '100%';
    stage.style.overflow = 'hidden';
    stage.style.background = '#070B14';
    const videos = ensureVideos(stage);
    if (state.localStream) {
      videos.local.srcObject = state.localStream;
      videos.local.style.display = state.cameraOff ? 'none' : 'block';
    }
    if (state.remoteStream) {
      videos.remote.srcObject = state.remoteStream;
    }
  }

  function ensurePeer() {
    if (state.pc) {
      return state.pc;
    }
    const pc = new RTCPeerConnection({ iceServers: iceServers });
    state.pc = pc;
    state.remoteStream = new MediaStream();
    pc.onicecandidate = function (event) {
      if (event.candidate) {
        state.pendingIce.push(event.candidate.toJSON());
      }
    };
    pc.ontrack = function (event) {
      event.streams[0].getTracks().forEach(function (track) {
        state.remoteStream.addTrack(track);
      });
      state.remoteReady = true;
      attachStreams();
    };
    pc.onconnectionstatechange = function () {
      state.connected = pc.connectionState === 'connected';
    };
    if (state.localStream) {
      state.localStream.getTracks().forEach(function (track) {
        pc.addTrack(track, state.localStream);
      });
    }
    return pc;
  }

  call.createStage = function () {
    const stage = document.createElement('div');
    stage.id = 'alam-video-stage';
    stage.style.cssText = 'position:relative;width:100%;height:100%;background:#070B14;overflow:hidden;';
    state.stage = stage;
    ensureVideos(stage);
    attachStreams();
    return stage;
  };

  call.mount = function () {
    attachStreams();
  };

  call.startLocal = async function (facingMode) {
    state.facingMode = facingMode || state.facingMode || 'user';
    if (state.localStream) {
      state.localStream.getTracks().forEach(function (track) { track.stop(); });
    }
    state.localStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: state.facingMode },
      audio: true,
    });
    state.cameraOff = false;
    state.muted = false;
    if (state.pc) {
      const senders = state.pc.getSenders();
      state.localStream.getTracks().forEach(function (track) {
        const sender = senders.find(function (item) {
          return item.track && item.track.kind === track.kind;
        });
        if (sender) {
          sender.replaceTrack(track);
        } else {
          state.pc.addTrack(track, state.localStream);
        }
      });
    }
    attachStreams();
    return true;
  };

  call.setMuted = function (muted) {
    state.muted = !!muted;
    if (state.localStream) {
      state.localStream.getAudioTracks().forEach(function (track) {
        track.enabled = !state.muted;
      });
    }
    return state.muted;
  };

  call.setCameraEnabled = function (enabled) {
    state.cameraOff = !enabled;
    if (state.localStream) {
      state.localStream.getVideoTracks().forEach(function (track) {
        track.enabled = !!enabled;
      });
    }
    attachStreams();
    return !state.cameraOff;
  };

  call.flip = async function () {
    const next = state.facingMode === 'user' ? 'environment' : 'user';
    await call.startLocal(next);
    return next;
  };

  call.createOffer = async function () {
    const pc = ensurePeer();
    const offer = await pc.createOffer({ offerToReceiveAudio: true, offerToReceiveVideo: true });
    await pc.setLocalDescription(offer);
    return JSON.stringify(pc.localDescription);
  };

  call.acceptOffer = async function (offerJson) {
    const pc = ensurePeer();
    const offer = typeof offerJson === 'string' ? JSON.parse(offerJson) : offerJson;
    await pc.setRemoteDescription(offer);
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    return JSON.stringify(pc.localDescription);
  };

  call.acceptAnswer = async function (answerJson) {
    const pc = ensurePeer();
    const answer = typeof answerJson === 'string' ? JSON.parse(answerJson) : answerJson;
    if (!pc.currentRemoteDescription) {
      await pc.setRemoteDescription(answer);
    }
    return true;
  };

  call.addIce = async function (candidateJson) {
    const pc = ensurePeer();
    const candidate = typeof candidateJson === 'string' ? JSON.parse(candidateJson) : candidateJson;
    if (!candidate) {
      return false;
    }
    try {
      await pc.addIceCandidate(candidate);
      return true;
    } catch (error) {
      return false;
    }
  };

  call.drainIce = function () {
    const items = state.pendingIce.splice(0, state.pendingIce.length);
    return JSON.stringify(items);
  };

  call.status = function () {
    return JSON.stringify({
      local: !!state.localStream,
      remote: !!state.remoteReady,
      connected: !!state.connected,
      muted: !!state.muted,
      cameraOff: !!state.cameraOff,
      facingMode: state.facingMode,
    });
  };

  call.stop = function () {
    if (state.pc) {
      state.pc.close();
      state.pc = null;
    }
    if (state.localStream) {
      state.localStream.getTracks().forEach(function (track) { track.stop(); });
      state.localStream = null;
    }
    state.remoteStream = null;
    state.pendingIce = [];
    state.remoteReady = false;
    state.connected = false;
    const stage = stageElement();
    if (stage) {
      stage.querySelectorAll('video').forEach(function (video) {
        video.srcObject = null;
      });
    }
  };
})();
