
import React, { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import * as THREE from 'three';
import { Hands } from '@mediapipe/hands';
import { Camera } from '@mediapipe/camera_utils';
import { drawConnectors, drawLandmarks, HAND_CONNECTIONS } from '@mediapipe/drawing_utils';
import { GameStatus } from './types';
import { audioService } from './services/audio';

// Helper for emojis
const EMOJIS = ['😊', '😎', '😜', '😇', '🤠', '🤡', '🤖', '🦊', '🦁', '🐵'];

// Device detection
const isMobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);

const App: React.FC = () => {
  const [score, setScore] = useState(0);
  const [status, setStatus] = useState<GameStatus>(GameStatus.IDLE);
  const [loading, setLoading] = useState(true);
  const [loadingText, setLoadingText] = useState('Initializing...');
  const [loadingStartTime] = useState(Date.now());
  const [density, setDensity] = useState(isMobile ? 3 : 5);
  const [batchSize, setBatchSize] = useState(1);
  const [showSettings, setShowSettings] = useState(false);
  const [isRecording, setIsRecording] = useState(false);

  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const threeContainerRef = useRef<HTMLDivElement>(null);

  // Three.js State
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const bladeRef = useRef<THREE.Mesh | null>(null);
  const bladeTrailRef = useRef<{ pos: THREE.Vector3, time: number }[]>([]);
  const objectsRef = useRef<any[]>([]);
  const starRef = useRef<THREE.Mesh | null>(null);

  // MediaPipe State
  const handsRef = useRef<Hands | null>(null);

  // Mobile-optimized settings
  const deviceSettings = useMemo(() => ({
    cameraWidth: isMobile ? 320 : 640,
    cameraHeight: isMobile ? 240 : 480,
    modelComplexity: isMobile ? 0 : 1, // 0 = lite, 1 = full
    maxPixelRatio: isMobile ? 2 : window.devicePixelRatio,
    particleCount: isMobile ? 4 : 8,
  }), []);

  // Loading timeout warning
  useEffect(() => {
    const timer = setTimeout(() => {
      if (loading) {
        setLoadingText('Loading taking longer than expected. Please wait or try refreshing...');
      }
    }, 15000);
    return () => clearTimeout(timer);
  }, [loading]);

  // Initialize Three.js
  useEffect(() => {
    if (!threeContainerRef.current) return;

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.1, 1000);
    camera.position.z = 5;
    sceneRef.current = scene;
    cameraRef.current = camera;

    const renderer = new THREE.WebGLRenderer({
      antialias: !isMobile, // Disable antialiasing on mobile for performance
      alpha: true,
      preserveDrawingBuffer: true,
      powerPreference: isMobile ? 'low-power' : 'high-performance'
    });
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.setPixelRatio(Math.min(deviceSettings.maxPixelRatio, window.devicePixelRatio));
    threeContainerRef.current.appendChild(renderer.domElement);
    rendererRef.current = renderer;

    const ambientLight = new THREE.AmbientLight(0xffffff, 0.5);
    scene.add(ambientLight);
    const directionalLight = new THREE.DirectionalLight(0xffffff, 1);
    directionalLight.position.set(5, 5, 5);
    scene.add(directionalLight);

    // Blade / Saber
    const bladeGeo = new THREE.SphereGeometry(0.1, isMobile ? 8 : 16, isMobile ? 8 : 16);
    const bladeMat = new THREE.MeshBasicMaterial({ color: 0x00ffff });
    const blade = new THREE.Mesh(bladeGeo, bladeMat);
    blade.visible = false;
    scene.add(blade);
    bladeRef.current = blade;

    // Trail lines
    const trailGeo = new THREE.BufferGeometry();
    const trailMat = new THREE.LineBasicMaterial({ color: 0x00ffff, transparent: true, opacity: 0.8, linewidth: 5 });
    const trailLine = new THREE.Line(trailGeo, trailMat);
    scene.add(trailLine);

    const animate = () => {
      requestAnimationFrame(animate);

      if (bladeTrailRef.current.length > 1) {
        const positions = [];
        const now = Date.now();
        bladeTrailRef.current = bladeTrailRef.current.filter(p => now - p.time < 300);
        for (const p of bladeTrailRef.current) {
          positions.push(p.pos.x, p.pos.y, p.pos.z);
        }
        trailGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
        trailGeo.attributes.position.needsUpdate = true;
      }

      const aliveObjects = [];
      for (const obj of objectsRef.current) {
        obj.mesh.position.add(obj.velocity);
        obj.velocity.y -= 0.0025;
        obj.mesh.rotation.x += obj.rotationSpeed.x;
        obj.mesh.rotation.y += obj.rotationSpeed.y;

        if (blade.visible && !obj.isSliced) {
          const dist = blade.position.distanceTo(obj.mesh.position);
          if (dist < 0.6) {
            handleSlice(obj);
          }
        }

        if (obj.mesh.position.y > -10) {
          aliveObjects.push(obj);
        } else {
          scene.remove(obj.mesh);
        }
      }
      objectsRef.current = aliveObjects;

      if (starRef.current) {
        starRef.current.rotation.y += 0.02;
        if (blade.visible) {
          const dist = blade.position.distanceTo(starRef.current.position);
          if (dist < 0.8 && status !== GameStatus.PLAYING) {
            startGame();
          }
        }
      }

      renderer.render(scene, camera);
    };
    animate();

    const handleResize = () => {
      camera.aspect = window.innerWidth / window.innerHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(window.innerWidth, window.innerHeight);
    };
    window.addEventListener('resize', handleResize);

    return () => {
      window.removeEventListener('resize', handleResize);
      renderer.dispose();
    };
  }, [deviceSettings]);

  // Screenshot Logic
  const takeScreenshot = useCallback(async () => {
    if (!rendererRef.current || !canvasRef.current) return;

    const gameCanvas = rendererRef.current.domElement;
    const handsCanvas = canvasRef.current;

    const tempCanvas = document.createElement('canvas');
    tempCanvas.width = gameCanvas.width;
    tempCanvas.height = gameCanvas.height;
    const ctx = tempCanvas.getContext('2d');
    if (!ctx) return;

    ctx.drawImage(gameCanvas, 0, 0);

    const overlayWidth = tempCanvas.width * 0.25;
    const overlayHeight = (handsCanvas.height / handsCanvas.width) * overlayWidth;
    const padding = 20;

    ctx.shadowBlur = 15;
    ctx.shadowColor = 'rgba(0,0,0,0.5)';
    ctx.fillStyle = '#000';
    ctx.fillRect(tempCanvas.width - overlayWidth - padding - 4, tempCanvas.height - overlayHeight - padding - 4, overlayWidth + 8, overlayHeight + 8);
    ctx.shadowBlur = 0;

    ctx.save();
    ctx.translate(tempCanvas.width - padding, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(
      handsCanvas,
      0, tempCanvas.height - overlayHeight - padding,
      overlayWidth, overlayHeight
    );
    ctx.restore();

    const dataUrl = tempCanvas.toDataURL('image/png');

    try {
      const fileName = `ninja_shot_${Date.now()}.png`;
      console.log(`[Screenshot Service] Saving ${fileName} to project root...`);
      await fetch('/api/save-screenshot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileName, data: dataUrl })
      }).catch(() => { });
    } catch (e) {
      console.error("Screenshot persistence failed", e);
    }
  }, []);

  useEffect(() => {
    let interval: any;
    if (isRecording) {
      interval = setInterval(takeScreenshot, 2000);
    }
    return () => clearInterval(interval);
  }, [isRecording, takeScreenshot]);

  // Star initialization
  useEffect(() => {
    if (!sceneRef.current) return;
    if (status === GameStatus.IDLE) {
      const starGeo = new THREE.OctahedronGeometry(0.8, 0);
      const starMat = new THREE.MeshPhongMaterial({
        color: 0xffd700,
        emissive: 0xffaa00,
        shininess: 100
      });
      const star = new THREE.Mesh(starGeo, starMat);
      star.position.set(0, 0, 0);
      sceneRef.current.add(star);
      starRef.current = star;
    } else if (starRef.current) {
      sceneRef.current.remove(starRef.current);
      starRef.current = null;
    }
  }, [status]);

  const handleSlice = (obj: any) => {
    obj.isSliced = true;
    audioService.playSlice();
    setScore(s => s + 1);

    // Reduced particles on mobile
    const particlesCount = deviceSettings.particleCount;
    for (let i = 0; i < particlesCount; i++) {
      const pGeo = new THREE.SphereGeometry(0.1, 4, 4);
      const pMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
      const p = new THREE.Mesh(pGeo, pMat);
      p.position.copy(obj.mesh.position);
      sceneRef.current?.add(p);

      const pVel = new THREE.Vector3(
        (Math.random() - 0.5) * 0.2,
        (Math.random() - 0.5) * 0.2,
        (Math.random() - 0.5) * 0.2
      );

      const animP = () => {
        p.position.add(pVel);
        p.scale.multiplyScalar(0.95);
        if (p.scale.x > 0.01) {
          requestAnimationFrame(animP);
        } else {
          sceneRef.current?.remove(p);
        }
      };
      animP();
    }

    sceneRef.current?.remove(obj.mesh);
  };

  const startGame = () => {
    setStatus(GameStatus.PLAYING);
    setScore(0);
    audioService.playStart();
  };

  const spawnEmoji = useCallback(() => {
    if (!sceneRef.current || status !== GameStatus.PLAYING) return;

    for (let i = 0; i < batchSize; i++) {
      const emoji = EMOJIS[Math.floor(Math.random() * EMOJIS.length)];
      const canvas = document.createElement('canvas');
      canvas.width = 128;
      canvas.height = 128;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.font = '80px Arial';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(emoji, 64, 64);
      }
      const texture = new THREE.CanvasTexture(canvas);
      const material = new THREE.SpriteMaterial({ map: texture });
      const sprite = new THREE.Sprite(material);
      sprite.scale.set(1, 1, 1);

      const x = (Math.random() - 0.5) * 8;
      const y = -6;
      sprite.position.set(x, y, 0);

      const velocity = new THREE.Vector3(
        -x * 0.01 + (Math.random() - 0.5) * 0.05,
        0.18 + Math.random() * 0.06,
        0
      );

      const obj = {
        mesh: sprite,
        velocity,
        rotationSpeed: new THREE.Euler(0, 0, (Math.random() - 0.5) * 0.1),
        isSliced: false
      };

      sceneRef.current.add(sprite);
      objectsRef.current.push(obj);
    }
  }, [status, batchSize]);

  useEffect(() => {
    let interval: any;
    if (status === GameStatus.PLAYING) {
      const spawnInterval = 2000 - (density - 1) * 160;
      interval = setInterval(spawnEmoji, spawnInterval);
    }
    return () => clearInterval(interval);
  }, [status, spawnEmoji, density]);

  // MediaPipe Setup
  useEffect(() => {
    audioService.init();
    setLoadingText(isMobile ? 'Loading (mobile mode)...' : 'Loading hand tracking model...');

    const hands = new Hands({
      locateFile: (file: string) => {
        return `https://cdn.jsdelivr.net/npm/@mediapipe/hands/${file}`;
      }
    });

    // Use lite model on mobile for better performance
    hands.setOptions({
      maxNumHands: 1,
      modelComplexity: deviceSettings.modelComplexity as 0 | 1,
      minDetectionConfidence: isMobile ? 0.6 : 0.5,
      minTrackingConfidence: isMobile ? 0.6 : 0.5
    });

    hands.onResults((results: any) => {
      setLoading(false);
      const canvasCtx = canvasRef.current?.getContext('2d');
      if (!canvasCtx || !canvasRef.current) return;

      canvasCtx.clearRect(0, 0, canvasRef.current.width, canvasRef.current.height);
      canvasCtx.drawImage(results.image, 0, 0, canvasRef.current.width, canvasRef.current.height);

      if (results.multiHandLandmarks && results.multiHandLandmarks.length > 0) {
        const landmarks = results.multiHandLandmarks[0];
        drawConnectors(canvasCtx, landmarks, HAND_CONNECTIONS, { color: '#00FF00', lineWidth: isMobile ? 3 : 5 });
        drawLandmarks(canvasCtx, landmarks, { color: '#FF0000', lineWidth: isMobile ? 1 : 2 });

        const indexTip = landmarks[8];
        const x = (indexTip.x - 0.5) * -10;
        const y = (indexTip.y - 0.5) * -10;

        if (bladeRef.current) {
          const targetPos = new THREE.Vector3(x, y, 0);
          const speed = bladeRef.current.position.distanceTo(targetPos);
          if (speed > 0.5) audioService.playSwoosh();

          bladeRef.current.position.lerp(targetPos, 0.4);
          bladeRef.current.visible = true;
          bladeRef.current.scale.setScalar(1 + speed * 2);

          bladeTrailRef.current.push({ pos: bladeRef.current.position.clone(), time: Date.now() });
        }
      } else {
        if (bladeRef.current) bladeRef.current.visible = false;
      }
    });

    // Initialize camera with device-specific settings
    const initCamera = async () => {
      if (!videoRef.current) return;

      setLoadingText('Requesting camera access...');

      try {
        const camera = new Camera(videoRef.current, {
          onFrame: async () => {
            if (videoRef.current) {
              await hands.send({ image: videoRef.current });
            }
          },
          width: deviceSettings.cameraWidth,
          height: deviceSettings.cameraHeight
        });

        await camera.start();
        setLoadingText('Initializing hand tracking...');
      } catch (error) {
        console.error('Camera initialization failed:', error);
        setLoadingText('Camera access denied. Please allow camera access and refresh.');
      }
    };

    initCamera();
    handsRef.current = hands;

    return () => {
      hands.close();
    };
  }, [deviceSettings]);

  return (
    <div className="relative w-screen h-screen overflow-hidden font-sans select-none">
      {/* 3D Background */}
      <div ref={threeContainerRef} className="absolute inset-0 z-0" />

      {/* Recording Indicator */}
      {isRecording && (
        <div className="absolute top-8 left-8 z-30 flex items-center gap-2 bg-black/40 px-3 py-1.5 rounded-full border border-red-500/50 backdrop-blur-md animate-pulse">
          <div className="w-3 h-3 bg-red-600 rounded-full shadow-[0_0_8px_#dc2626]"></div>
          <span className="text-xs font-black text-red-100 uppercase tracking-tighter">REC 2s Interval</span>
        </div>
      )}

      {/* HUD */}
      <div className="absolute top-8 left-1/2 -translate-x-1/2 text-center z-10 pointer-events-none">
        <h1 className="text-4xl font-black tracking-tighter text-cyan-400 drop-shadow-[0_0_10px_rgba(34,211,238,0.8)]">
          GESTURE NINJA
        </h1>
        <div className="mt-2 text-6xl font-black text-white drop-shadow-md">
          {score}
        </div>
        {isMobile && !loading && (
          <div className="mt-1 text-xs text-cyan-300/70">Mobile Mode</div>
        )}
      </div>

      {/* Settings Panel (Top Right) */}
      <div className="absolute top-6 right-6 z-30 flex flex-col items-end">
        <button
          onClick={() => setShowSettings(!showSettings)}
          className="w-12 h-12 rounded-full bg-cyan-500/20 border border-cyan-500/50 flex items-center justify-center text-cyan-400 hover:bg-cyan-500/40 transition-all shadow-[0_0_15px_rgba(6,182,212,0.3)] backdrop-blur-sm"
        >
          <svg xmlns="http://www.w3.org/2000/svg" className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
          </svg>
        </button>

        {showSettings && (
          <div className="mt-4 p-5 rounded-2xl bg-black/60 border border-cyan-500/30 backdrop-blur-xl w-72 shadow-2xl animate-in fade-in slide-in-from-top-4 duration-200">
            {/* Recording Toggle - Hide on mobile */}
            {!isMobile && (
              <div className="mb-6 pb-4 border-b border-white/10">
                <div className="flex justify-between items-center mb-2">
                  <span className="text-xs font-bold text-red-400 uppercase tracking-widest">Auto Screenshots</span>
                  <button
                    onClick={() => setIsRecording(!isRecording)}
                    className={`px-3 py-1 rounded-full text-[10px] font-black transition-colors ${isRecording ? 'bg-red-600 text-white' : 'bg-gray-700 text-gray-400'}`}
                  >
                    {isRecording ? 'STOP' : 'START'}
                  </button>
                </div>
                <p className="text-[10px] text-gray-500 italic">Sends a composite screenshot to project root every 2s.</p>
              </div>
            )}

            {/* Density Setting */}
            <div className="mb-6">
              <div className="flex justify-between items-center mb-2">
                <span className="text-xs font-bold text-cyan-400 uppercase tracking-widest">Spawn Frequency</span>
                <span className="text-sm font-black text-white px-2 py-0.5 rounded bg-cyan-500/30">{density}</span>
              </div>
              <input
                type="range"
                min="1"
                max={isMobile ? 5 : 10}
                value={density}
                onChange={(e) => setDensity(parseInt(e.target.value))}
                className="w-full h-2 bg-gray-700 rounded-lg appearance-none cursor-pointer accent-cyan-400"
              />
            </div>

            {/* Batch Size Setting */}
            <div className="mb-4">
              <div className="flex justify-between items-center mb-2">
                <span className="text-xs font-bold text-pink-400 uppercase tracking-widest">Burst Count</span>
                <span className="text-sm font-black text-white px-2 py-0.5 rounded bg-pink-500/30">{batchSize}</span>
              </div>
              <input
                type="range"
                min="1"
                max={isMobile ? 3 : 5}
                value={batchSize}
                onChange={(e) => setBatchSize(parseInt(e.target.value))}
                className="w-full h-2 bg-gray-700 rounded-lg appearance-none cursor-pointer accent-pink-400"
              />
            </div>
          </div>
        )}
      </div>

      {/* Start Hint */}
      {status === GameStatus.IDLE && !loading && (
        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 text-center animate-pulse z-10 pointer-events-none">
          <p className="text-2xl font-bold text-yellow-400 uppercase tracking-widest bg-black/40 px-6 py-2 rounded-full border border-yellow-400/50">
            Slice the Star to Start
          </p>
        </div>
      )}

      {loading && (
        <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/80 z-50">
          <div className="w-16 h-16 border-4 border-cyan-500 border-t-transparent rounded-full animate-spin mb-4"></div>
          <p className="text-xl font-medium text-cyan-500 text-center px-4">{loadingText}</p>
          <p className="text-sm text-gray-400 mt-2">
            {isMobile ? 'Optimized for mobile' : 'First load may take a moment...'}
          </p>
          {Date.now() - loadingStartTime > 10000 && (
            <p className="text-xs text-yellow-400 mt-4 px-4 text-center">
              Tip: Ensure good network connection for model download
            </p>
          )}
        </div>
      )}

      {/* Camera Feed Overlay */}
      <div className={`absolute bottom-4 right-4 ${isMobile ? 'w-32 h-24' : 'w-64 h-48'} rounded-2xl overflow-hidden border-4 border-cyan-500/30 shadow-2xl bg-black z-20 group transition-transform hover:scale-105`}>
        <video ref={videoRef} className="hidden" playsInline muted />
        <canvas
          ref={canvasRef}
          width={deviceSettings.cameraWidth}
          height={deviceSettings.cameraHeight}
          className="w-full h-full object-cover mirror"
        />
        <div className="absolute bottom-2 left-2 bg-black/60 px-2 py-0.5 rounded text-[10px] text-cyan-400 uppercase tracking-widest font-bold">
          {isMobile ? 'Tracking' : 'Live Hand Tracking'}
        </div>
      </div>
    </div>
  );
};

export default App;
