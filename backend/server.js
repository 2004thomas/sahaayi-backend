import express from 'express';
import multer from 'multer';
import cors from 'cors';
import dotenv from 'dotenv';
import FormData from 'form-data';
import fetch from 'node-fetch';
import { GoogleGenAI } from '@google/genai';

dotenv.config();

const app = express();
const PORT = process.env.PORT || 5000;

app.use(cors());
app.use(express.json());

// Initialize Gemini client
const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

// Configure Multer for memory storage
const storage = multer.memoryStorage();
const upload = multer({ 
  storage: storage,
  limits: { fileSize: 10 * 1024 * 1024 } 
});

// =========================================================================
// HELPER FUNCTIONS
// =========================================================================

function getCardinalDirection(angle) {
  if (typeof angle !== 'number' || isNaN(angle)) return "Unknown";
  const directions = ['North', 'North-East', 'East', 'South-East', 'South', 'South-West', 'West', 'North-West'];
  return directions[Math.round(angle / 45) % 8];
}

function calculateBearing(lat1, lon1, lat2, lon2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const toDeg = (rad) => (rad * 180) / Math.PI;

  const dLon = toRad(lon2 - lon1);
  const y = Math.sin(dLon) * Math.cos(toRad(lat2));
  const x =
    Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
    Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(dLon);

  const brng = (toDeg(Math.atan2(y, x)) + 360) % 360;
  return brng;
}

// OpenStreetMap Vector Facing Search (100m cone)
async function getAheadOSMLandmarks(lat, lon, userHeading, radiusMeters = 100) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 1200);

  try {
    const query = `
      [out:json][timeout:2];
      (
        node(around:${radiusMeters},${lat},${lon})[amenity];
        node(around:${radiusMeters},${lat},${lon})[shop];
        node(around:${radiusMeters},${lat},${lon})[highway=bus_stop];
        node(around:${radiusMeters},${lat},${lon})[public_transport];
      );
      out body 10;
    `;

    const url = `https://overpass-api.de/api/interpreter?data=${encodeURIComponent(query)}`;
    const response = await fetch(url, { signal: controller.signal });
    clearTimeout(timeoutId);
    
    const data = await response.json();

    if (!data.elements || data.elements.length === 0) {
      return "No registered landmarks within 100 meters.";
    }

    const directlyAhead = [];

    data.elements.forEach((el) => {
      const name = el.tags?.name || el.tags?.amenity || el.tags?.shop;
      if (!name) return;

      const bearing = calculateBearing(lat, lon, el.lat, el.lon);
      
      let diff = Math.abs(userHeading - bearing);
      if (diff > 180) diff = 360 - diff;

      if (diff <= 30) {
        directlyAhead.push(`${name}`);
      }
    });

    return directlyAhead.length > 0
      ? [...new Set(directlyAhead)].join(", ")
      : "Open path ahead, no registered structures directly in facing vector.";
  } catch (err) {
    return "Surrounding spatial landmark lookup nominal.";
  }
}

// =========================================================================
// MAIN API ENDPOINT
// =========================================================================

app.post('/api/process-sahaayi', upload.fields([
  { name: 'image', maxCount: 1 },
  { name: 'audio', maxCount: 1 }
]), async (req, res) => {
  try {
    if (!req.files || !req.files['image'] || !req.files['audio']) {
      return res.status(400).json({ error: "Missing required image or audio payload." });
    }

    const imageFile = req.files['image'][0];
    const audioFile = req.files['audio'][0];

    const lat = parseFloat(req.body.latitude);
    const lon = parseFloat(req.body.longitude);
    const compassHeading = parseFloat(req.body.compassHeading) || 0;
    const isSurfaceScan = req.body.isSurfaceScan === 'true';

    console.log(`🚀 Request Received | Image: ${imageFile.size} bytes | Audio: ${audioFile.size} bytes`);

    // Guard against zero-byte audio files
    if (audioFile.size === 0) {
      console.warn("⚠️ Audio payload has 0 bytes. Frontend sent an empty recording!");
    }

    // =========================================================================
    // STEP 1: SARVAM AI SPEECH-TO-TEXT (FIRST: Transcribe voice audio!)
    // =========================================================================
let userSpokenPrompt = "Describe what is directly in front of me and check for hazards.";

    try {
      const sarvamFormData = new FormData();
      // Pass the buffer directly with filename and contentType
      sarvamFormData.append('file', audioFile.buffer, {
        filename: 'voice.webm',
        contentType: audioFile.mimetype || 'audio/webm',
      });
      sarvamFormData.append('model', 'saaras:v3');
      sarvamFormData.append('mode', 'transcribe');

      const sttResponse = await fetch('https://api.sarvam.ai/speech-to-text', {
        method: 'POST',
        headers: {
          'api-subscription-key': process.env.SARVAM_API_KEY,
          ...sarvamFormData.getHeaders() // Attach correct multipart headers with boundary
        },
        body: sarvamFormData
      });

      const sttResult = await sttResponse.json();

      if (sttResponse.ok && sttResult.transcript && sttResult.transcript.trim().length > 0) {
        userSpokenPrompt = sttResult.transcript.trim();
        console.log(`🎙️ Successfully Transcribed User Question: "${userSpokenPrompt}"`);
      } else {
        console.warn(`⚠️ Sarvam STT Response:`, sttResult);
      }
    } catch (sttError) {
      console.error("⚠️ Sarvam STT Error:", sttError.message);
    }

    // =========================================================================
    // STEP 2: OPENSTREETMAP VECTOR SPATIAL LOOKUP
    // =========================================================================
    let osmSummary = "GPS location not attached.";
    if (!isNaN(lat) && !isNaN(lon)) {
      osmSummary = await getAheadOSMLandmarks(lat, lon, compassHeading, 100);
      console.log(`📍 GPS: (${lat}, ${lon}) | Heading: ${compassHeading}° (${getCardinalDirection(compassHeading)})`);
      console.log(`🗺️ Vector Landmarks: ${osmSummary}`);
    }

    // =========================================================================
    // STEP 3: GEMINI MULTIMODAL VISION INFERENCE
    // =========================================================================
    const imagePart = {
      inlineData: {
        data: imageFile.buffer.toString("base64"),
        mimeType: imageFile.mimetype
      },
    };

    const contextPrompt = `
  You are Sahaayi, an AI vision assistant for the visually impaired.
  
  USER'S SPOKEN QUESTION: "${userSpokenPrompt}"
  
  ENVIRONMENT TELEMETRY:
  - Compass Facing Heading: ${compassHeading}° (${getCardinalDirection(compassHeading)})
  - Facing Landmarks (100m cone): ${osmSummary}
  - Surface Scan Mode: ${isSurfaceScan ? 'ACTIVE (Ground scan focused on floor obstacles)' : 'OFF (Eye-level spatial scan)'}

  INSTRUCTIONS:
  Directly answer the user's spoken question based on the image provided and telemetry.
  CRITICAL: Reply strictly in clear Malayalam script. MAXIMUM 12 WORDS. Be direct and concise.
`;

    // 1. Helper delay function (MUST be defined outside)
    const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function callGeminiWithRetry(imagePart, contextPrompt) {
  // Use stable and active model names
  const modelCandidates = ['gemini-2.5-flash', 'gemini-2.0-flash'];

  for (const modelName of modelCandidates) {
    let attempts = 0;
    const maxAttempts = 2;

    while (attempts < maxAttempts) {
      try {
        console.log(`🤖 Attempting inference with model: ${modelName} (Attempt ${attempts + 1})`);
        
        const response = await ai.models.generateContent({
          model: modelName,
          contents: [imagePart, contextPrompt],
        });

        if (response && response.text) {
          return response; // Success! Return immediately
        }
      } catch (err) {
        attempts++;
        console.warn(`⚠️ Model ${modelName} error (${err.status || err.message}).`);

        // If rate limited (429), wait 12s to clear the quota window
        if (err.status === 429 || (err.message && err.message.includes('429'))) {
          console.log("⏳ Rate limited (429). Pausing 12 seconds for quota refresh...");
          await delay(12000); 
        } else {
          break; // If 404 or other error, move to next model
        }
      }
    }
  }
  throw new Error("All Gemini model endpoints are currently overloaded.");
}

    const geminiResult=await callGeminiWithRetry(imagePart,contextPrompt)
    const aiTextOutput = geminiResult.text.trim();
    console.log(`🤖 Gemini Malayalam Answer: "${aiTextOutput}"`);

    // =========================================================================
    // STEP 4: SARVAM AI TEXT-TO-SPEECH (Malayalam Voice Output)
    // =========================================================================
    let audioResponseBase64 = null;

    try {
      const cleanedText = aiTextOutput.replace(/[\n\r"]/g, ' ').trim();

      const ttsResponse = await fetch('https://api.sarvam.ai/text-to-speech', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'api-subscription-key': process.env.SARVAM_API_KEY
        },
        body: JSON.stringify({
          inputs: [cleanedText],
          target_language_code: 'ml-IN', 
          model: 'bulbul:v3',
          speaker: 'shreya',
          pace: 1.15,
          response_encoding: 'base64'
        })
      });

      if (ttsResponse.ok) {
        const ttsResult = await ttsResponse.json();
        if (ttsResult.audios && ttsResult.audios[0]) {
          audioResponseBase64 = ttsResult.audios[0];
          console.log(`🔊 Malayalam Audio synthesized successfully.`);
        }
      } else {
        const errBody = await ttsResponse.text();
        console.error(`⚠️ Sarvam TTS responded with error:`, errBody);
      }
    } catch (ttsError) {
      console.error("⚠️ Sarvam TTS pipeline failure:", ttsError.message);
    }

    // =========================================================================
    // STEP 5: RETURN RESPONSE
    // =========================================================================
    res.json({
      success: true,
      transcription: userSpokenPrompt,
      reply: aiTextOutput,
      audioPayload: audioResponseBase64
    });

  } catch (error) {
    console.error("Pipeline processing failure:", error);
    res.status(500).json({ error: "Internal server engine error." });
  }
});

// Start Server
app.listen(PORT, '0.0.0.0', () => {
  console.log(`==================================================`);
  console.log(`🚀 SAHAAYI INTELLIGENT BACKEND ACTIVATED`);
  console.log(`📡 Listening on: http://localhost:${PORT}`);
  console.log(`==================================================`);
});