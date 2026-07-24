import express, { response } from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import multer from 'multer';
import fetch from 'node-fetch';
import OpenAI from 'openai';

dotenv.config();

const app = express();
const port = process.env.PORT || 5000;

// Enable CORS and JSON parsing
app.use(cors());
app.use(express.json());

// Configure Multer memory storage for incoming image and audio files
const upload = multer({ storage: multer.memoryStorage() });

// Initialize OpenAI client
const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
});

// Helper: Query OpenStreetMap Overpass API for nearby landmarks/obstacles
async function getNearbyOsmData(lat, lon) {
  if (!lat || !lon) return null;

  const radius = 30; // meters
  const overpassUrl = 'https://overpass-api.de/api/interpreter';
  const query = `
    [out:json][timeout:5];
    (
      node(around:${radius},${lat},${lon})["highway"];
      node(around:${radius},${lat},${lon})["amenity"];
      node(around:${radius},${lat},${lon})["obstacle"];
      way(around:${radius},${lat},${lon})["highway"];
    );
    out body 5;
  `;

  try {
    const response = await fetch(overpassUrl, {
      method: 'POST',
      body: `data=${encodeURIComponent(query)}`,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });

    if (!response.ok) return null;
    const data = await response.json();
    return data.elements || [];
  } catch (err) {
    console.warn("⚠️ OSM Fetch Warning:", err.message);
    return null;
  }
}

// Helper: Sarvam AI Speech-to-Text (STT)
// Helper: Sarvam AI Speech-to-Text (STT)
async function transcribeAudioSarvam(audioBuffer) {
  const formData = new FormData();
  const audioBlob = new Blob([audioBuffer], { type: 'audio/wav' });

  formData.append('file', audioBlob, 'user_audio.wav');
  formData.append('model', 'saaras:v3');
  formData.append('mode','transcribe')
  

  const response = await fetch('https://api.sarvam.ai/speech-to-text', {
    method: 'POST',
    headers: {
      'api-subscription-key': process.env.SARVAM_API_KEY,
    },
    body: formData,
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`Sarvam STT Failed: ${response.status} - ${errText}`);
  }

  const data = await response.json();
  return data.transcript;
}


//Translating to malayalam from english

async function translateToMalayalam(englishText) {
  const response = await fetch('https://api.sarvam.ai/translate', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'api-subscription-key': process.env.SARVAM_API_KEY,
    },
    body: JSON.stringify({
      input: englishText,
      source_language_code: 'en-IN',
      target_language_code: 'ml-IN',
      mode: 'modern-colloquial', // Enforces casual, everyday spoken Malayalam
      model: 'mayura:v1',
    }),
  });

  if (!response.ok) {
    const err = await response.text();
    console.error('Sarvam Translation Error:', err);
    throw new Error(`Sarvam Translate failed: ${err}`);
  }

  const data = await response.json();
  return data.translated_text;
}
// Helper: Sarvam AI Text-to-Speech (TTS)
async function synthesizeSpeechSarvam(text) {
  const cleanedText=text.replace(/[\*\_\#\-\~]/g, '').trim();
  const response = await fetch('https://api.sarvam.ai/text-to-speech', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'api-subscription-key': process.env.SARVAM_API_KEY,
    },
    body: JSON.stringify({
      inputs: [cleanedText],
      target_language_code: 'ml-IN',
      speaker: 'kavya',
      pace: 1.0,
      speech_sample_rate: 16000,
      model: 'bulbul:v3',
    }),
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`Sarvam TTS Failed: ${response.status} - ${errText}`);
  }

  const data = await response.json();
  return data.audios[0]; // Returns base64 encoded audio
}

// 1. Get English description from GPT-4o-mini Vision
const englishResponse = await analyzeWithOpenAI(imageBuffer, userQuery, systemPrompt);
console.log('OpenAI English Output:', englishResponse);

// 2. Translate English -> Spoken Malayalam using Sarvam Mayura
const malayalamText = await translateToMalayalam(englishResponse);
console.log('Sarvam Malayalam Output:', malayalamText);

// 3. Convert Spoken Malayalam -> Audio using Sarvam Bulbul TTS
const audioBase64 = await synthesizeSpeechSarvam(malayalamText);

// 4. Return response to frontend
res.json({
  answerText: malayalamText,
  audioBase64: audioBase64,
});

// Main Endpoint
app.post(
  '/api/process-sahaayi',
  upload.fields([
    { name: 'image', maxCount: 1 },
    { name: 'audio', maxCount: 1 },
  ]),
  async (req, res) => {
    try {
      console.log('--------------------------------------------------');
      console.log(
        `🚀 Request Received | Image: ${req.files?.image ? req.files.image[0].size : 0} bytes | Audio: ${req.files?.audio ? req.files.audio[0].size : 0} bytes`
      );

      const imageFile = req.files?.image?.[0];
      const audioFile = req.files?.audio?.[0];
      const latitude = req.body?.latitude;
      const longitude = req.body?.longitude;
      const heading = req.body?.heading;

      if (!imageFile || !audioFile) {
        return res
          .status(400)
          .json({ error: 'Missing required image or audio input.' });
      }

      // 1. Transcribe User Audio using Sarvam STT
      const transcript = await transcribeAudioSarvam(audioFile.buffer);
      console.log(`🎤 Transcribed User Question: "${transcript}"`);

      // 2. Get OpenStreetMap Data
      const osmElements = await getNearbyOsmData(latitude, longitude);
      let osmContext = 'No GPS/OSM data available.';
      if (osmElements && osmElements.length > 0) {
        osmContext = JSON.stringify(osmElements.slice(0, 3));
      }

      // 3. Build Spatial & Visual Prompt
      const systemContextPrompt = `
          You are Sahaayi, an assistant for visually impaired users.
Analyze the image and user query, and provide a clear, direct, 1-sentence answer in plain English.
- Describe only what is directly visible.
- Keep it short (under 20 words).
- Do not add filler or greetings.
`;

      // 4. Send Image & Prompt to OpenAI GPT-4o-mini
      console.log('🤖 Invoking OpenAI GPT-4o-mini Vision...');
      const base64Image = imageFile.buffer.toString('base64');
      const dataUrl = `data:${imageFile.mimetype};base64,${base64Image}`;

      const openAiResponse = await openai.chat.completions.create({
        model: 'gpt-4o-mini',
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: systemContextPrompt },
              {
                type: 'image_url',
                image_url: {
                  url: dataUrl,
                  detail: 'low', // Fast processing mode ideal for real-time mobile audio response
                },
              },
            ],
          },
        ],
        max_tokens: 250,
      });

      const aiMalayalamAnswer =
        openAiResponse.choices[0].message.content.trim();
      console.log(`💬 OpenAI Response: "${aiMalayalamAnswer}"`);

      // 5. Convert Malayalam Answer to Audio via Sarvam TTS
      console.log('🔊 Generating Malayalam Speech Audio...');
      const base64Audio = await synthesizeSpeechSarvam(aiMalayalamAnswer);

      // 6. Send Response back to Mobile Frontend
      console.log("Pipeline completed successfully!!")
      return res.json({
        transcript: transcript,
        answerText: aiMalayalamAnswer,
        audioBase64: base64Audio,
        text:aiMalayalamAnswer,
        response:aiMalayalamAnswer,
        audio:base64Audio,
      });
    } catch (error) {
      console.error('💥 Pipeline Failure:', error);
      return res.status(500).json({
        error: 'Pipeline processing failure',
        details: error.message,
      });
    }
  }
);

app.get('/health', (req, res) => {
  res.json({ status: 'ok', service: 'Sahaayi Backend (OpenAI Engine)' });
});

app.listen(port, () => {
  console.log(`✅ Sahaayi Server running on port ${port}`);
});