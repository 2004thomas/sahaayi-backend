import React, { useState, useEffect, useRef } from 'react';

export default function App() {
  const videoRef = useRef(null);
  const mediaRecorderRef = useRef(null);
  const audioChunksRef = useRef([]);

  const [isRecording, setIsRecording] = useState(false);
  const [aiResponse, setAiResponse] = useState("Touch & hold anywhere to begin");
  const [compassHeading, setCompassHeading] = useState(null);
  const [cardinalDir, setCardinalDir] = useState("Calibrating...");
  const [userCoords, setUserCoords] = useState({ lat: null, lon: null });
  const [isOffline, setIsOffline] = useState(!navigator.onLine);
  const [isSurfaceScanMode, setIsSurfaceScanMode] = useState(false);

  const lastDirRef = useRef('');

  // ---------------------------------------------------------------------------
  // LOCAL TEXT-TO-SPEECH FALLBACK (No Internet Needed)
  // ---------------------------------------------------------------------------
  const speakLocalMessage = (text, lang = 'en-US') => {
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel(); // Stop any active speech
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = lang;
      utterance.rate = 1.0;
      window.speechSynthesis.speak(utterance);
    }
  };

  // ---------------------------------------------------------------------------
  // 1. SMART OFFLINE / ONLINE LISTENERS
  // ---------------------------------------------------------------------------
  useEffect(() => {
    const handleOffline = () => {
      setIsOffline(true);
      setAiResponse("⚠️ Network connection lost. Offline safety mode activated.");
      
      // Distinct double warning vibration [long, short, long]
      if (navigator.vibrate) navigator.vibrate([200, 100, 200, 100, 300]);

      // Announce offline state locally
      speakLocalMessage("Network connection lost. Offline safety mode activated.");
    };

    const handleOnline = () => {
      setIsOffline(false);
      setAiResponse("Touch & hold anywhere to begin");
      
      if (navigator.vibrate) navigator.vibrate([100, 50, 100]);
      speakLocalMessage("Connection restored. Ready.");
    };

    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);

    return () => {
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
  }, []);

  // ---------------------------------------------------------------------------
  // 2. HIGH-ACCURACY GPS TRACKER
  // ---------------------------------------------------------------------------
  useEffect(() => {
    if ("geolocation" in navigator) {
      const watchId = navigator.geolocation.watchPosition(
        (pos) => {
          setUserCoords({
            lat: pos.coords.latitude,
            lon: pos.coords.longitude
          });
        },
        (err) => console.warn("GPS error:", err.message),
        { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
      );
      return () => navigator.geolocation.clearWatch(watchId);
    }
  }, []);

  // ---------------------------------------------------------------------------
  // 3. COMPASS ORIENTATION & ACCESSIBLE HAPTICS
  // ---------------------------------------------------------------------------
useEffect(() => {
  const handleOrientation = (event) => {
    let heading = null;
    let pitch = event.beta; // Pitch: front-to-back tilt (-180 to 180 degrees)

    if (event.webkitCompassHeading) {
      heading = event.webkitCompassHeading;
    } else if (event.alpha !== null) {
      heading = 360 - event.alpha;
    }

    // 1. Compass calculations
    if (heading !== null) {
      const roundedHeading = Math.round(heading);
      setCompassHeading(roundedHeading);
      
      const dirs = ['North', 'North-East', 'East', 'South-East', 'South', 'South-West', 'West', 'North-West'];
      const currentCardinal = dirs[Math.round(roundedHeading / 45) % 8];
      setCardinalDir(currentCardinal);

      if (currentCardinal !== lastDirRef.current) {
        lastDirRef.current = currentCardinal;
        if (navigator.vibrate) {
          if (currentCardinal === 'North') {
            navigator.vibrate([120, 60, 120]); 
          } else {
            navigator.vibrate(35);
          }
        }
      }
    }

    // 2. INFRA-GUARD TILT SCANNER
    // If phone is tilted forward between 45° and 85° (pointing at the floor/ground)
    if (pitch && pitch > 45 && pitch < 85) {
      setIsSurfaceScanMode(true);
    } else {
      setIsSurfaceScanMode(false);
    }
  };

  window.addEventListener('deviceorientation', handleOrientation, true);
  return () => window.removeEventListener('deviceorientation', handleOrientation);
}, []);

  // ---------------------------------------------------------------------------
  // 4. CAMERA SETUP
  // ---------------------------------------------------------------------------
  useEffect(() => {
    async function setupCamera() {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { exact: 'environment' } },
          audio: false
        });
        if (videoRef.current) videoRef.current.srcObject = stream;
      } catch (err) {
        try {
          const fallbackStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
          if (videoRef.current) videoRef.current.srcObject = fallbackStream;
        } catch (e) {
          console.error("Camera access error:", e);
        }
      }
    }
    setupCamera();
  }, []);

  // ---------------------------------------------------------------------------
  // TOUCH & RECORDING HANDLERS
  // ---------------------------------------------------------------------------
  const handleTouchStart = async (e) => {
    e.preventDefault();

    // IF OFFLINE: Intercept interaction and inform user via offline feedback loop
    if (isOffline) {
      if (navigator.vibrate) navigator.vibrate([150, 50, 150]);
      speakLocalMessage("Device is offline. Please check network connection.");
      return;
    }

    if (isRecording) return;

    if (navigator.vibrate) navigator.vibrate(60);
    setIsRecording(true);
    setAiResponse("Listening...");
    audioChunksRef.current = [];

    try {
      const audioStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mediaRecorder = new MediaRecorder(audioStream);
      mediaRecorderRef.current = mediaRecorder;

      mediaRecorder.ondataavailable = (event) => {
        if (event.data.size > 0) audioChunksRef.current.push(event.data);
      };

      mediaRecorder.start();
    } catch (err) {
      console.error("Microphone access error:", err);
      setIsRecording(false);
    }
  };

  const handleTouchEnd = (e) => {
    e.preventDefault();
    if (isOffline || !isRecording) return;

    setIsRecording(false);
    if (navigator.vibrate) navigator.vibrate([40, 40, 40]);

    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
      mediaRecorderRef.current.onstop = () => {
        const audioBlob = new Blob(audioChunksRef.current, { type: 'audio/webm' });
        captureAndSend(audioBlob);
        
        mediaRecorderRef.current.stream.getTracks().forEach(track => track.stop());
      };
    }
  };

  const captureAndSend = (audioBlob) => {
    setAiResponse("Processing data...");

    const video = videoRef.current;
    if (!video) return;

    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 480;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

    canvas.toBlob(async (imageBlob) => {
      const formData = new FormData();
      formData.append('image', imageBlob, 'frame.jpg');
      formData.append('audio', audioBlob, 'voice.webm');
      formData.append('isSurfaceScan', isSurfaceScanMode);

      if (userCoords.lat && userCoords.lon) {
        formData.append('latitude', userCoords.lat);
        formData.append('longitude', userCoords.lon);
      }
      if (compassHeading !== null) {
        formData.append('compassHeading', compassHeading);
      }

      try {
        const response = await fetch('https://sahaayi-backend.onrender.com/api/process-sahaayi', {
          method: 'POST',
          body: formData,
        });

        const data = await response.json();
        setAiResponse(data.answerText || data.response || "No response received.");

        if (data.audioBase64 || data.audio) {
          const audio = new Audio(`data:audio/mp3;base64,${data.audioBase64 || data.audio}`);
          audio.play().catch(e => console.error("Playback error:", e));
        }

        if (navigator.vibrate) navigator.vibrate([100, 50, 100]);
      } catch (err) {
        console.error("Network error:", err);
        setAiResponse("Error linking to backend engine.");
        speakLocalMessage("Network request failed. Retrying connectivity.");
      }
    }, 'image/jpeg',0.5);
  };

  return (
    <div 
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
      style={{
        position: 'fixed',
        top: 0, left: 0, right: 0, bottom: 0,
        backgroundColor: '#0d1117',
        color: '#fff',
        fontFamily: 'sans-serif',
        userSelect: 'none',
        touchAction: 'none'
      }}
    >
      {/* Video stream background */}
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
        style={{
          width: '100%',
          height: '100%',
          objectFit: 'cover',
          opacity: isOffline ? 0.15 : 0.35, // Dims stream when offline
          position: 'absolute',
          top: 0, left: 0
        }}
      />

      {/* UI Overlay */}
      <div style={{
        position: 'relative',
        zIndex: 10,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'space-between',
        height: '100%',
        padding: '30px 20px',
        boxSizing: 'border-box',
        textAlign: 'center'
      }}>
        
        {/* Top Header & Status Indicators */}
        <div>
          <div style={{ display: 'flex', gap: '8px', justifyContent: 'center', flexWrap: 'wrap' }}></div>
          <h2 style={{ margin: '0 0 10px 0', fontSize: '22px' }}>
            {isOffline ? "⚠️ OFFLINE SAFETY MODE" : (isRecording ? "🔴 RECORDING VOICE..." : "👆 TOUCH & HOLD ANYWHERE")}
          </h2>
          <div style={{
            padding: '6px 14px',
            borderRadius: '20px',
            background: isOffline ? 'rgba(255, 77, 77, 0.25)' : 'rgba(255, 255, 255, 0.15)',
            backdropFilter: 'blur(10px)',
            fontSize: '14px',
            fontWeight: 'bold',
            display: 'inline-block',
            border: isOffline ? '1px solid #ff4d4d' : 'none'
          }}>
            
            🧭 Direction: <span style={{ color: '#00ffcc' }}>{cardinalDir} ({compassHeading !== null ? `${compassHeading}°` : '--'})</span>
            
          </div>
        </div>
        {isSurfaceScanMode && (
    <div style={{
      padding: '6px 14px',
      borderRadius: '20px',
      background: 'rgba(255, 170, 0, 0.3)',
      border: '1px solid #ffaa00',
      backdropFilter: 'blur(10px)',
      fontSize: '14px',
      fontWeight: 'bold',
      color: '#ffcc00'
    }}>
      🛡️ GROUND SCANNER ACTIVE
    </div>
  )}

        {/* Response Box */}
        <div style={{
          width: '100%',
          maxWidth: '400px',
          background: isOffline ? 'rgba(40, 15, 15, 0.9)' : 'rgba(22, 27, 34, 0.85)',
          backdropFilter: 'blur(12px)',
          border: isOffline ? '1px solid rgba(255, 77, 77, 0.4)' : '1px solid rgba(255, 255, 255, 0.1)',
          borderRadius: '16px',
          padding: '20px',
          boxSizing: 'border-box'
        }}>
          <div style={{ 
            fontSize: '13px', 
            color: isOffline ? '#ff8080' : '#8b949e', 
            marginBottom: '8px', 
            textTransform: 'uppercase', 
            letterSpacing: '1px' 
          }}>
            {isOffline ? "System Alert" : "AI Response Status"}
          </div>
          <div style={{ fontSize: '18px', fontWeight: '500', lineHeight: '1.5', color: '#e6edf3' }}>
            {aiResponse}
          </div>
        </div>

        {/* Bottom Helper */}
        <div style={{ fontSize: '12px', color: '#8b949e' }}>
          {isOffline ? "Re-connect to internet to resume AI Spatial Scanning" : "Release finger to send photo & audio prompt"}
        </div>
      </div>
    </div>
  );
}