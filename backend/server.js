import express from 'express';
import cors from 'cors';
import multer from 'multer';
import fetch from 'node-fetch';
import OpenAI from 'openai';
import dotenv from 'dotenv';

dotenv.config();

const app = express();
app.use(cors());
app.use(express.json({ limit: '20mb' }));

const upload = multer({ storage: multer.memoryStorage() });

// Initialize OpenAI client
const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
});

// 1. OpenAI Vision Function (Generates concise English)
async function analyzeWithOpenAI(imageBuffer, userQuery) {
  const base64Image = imageBuffer.toString('base64');
  
  // Explicitly prompt the AI to answer the user's specific query if provided
  const systemInstruction = `
You are Sahaayi, an assistant helping a visually impaired person.
Answer the user's question directly, clearly, and concisely based on what you see in the image.
- If they ask "how much money", count/estimate the visible currency and total value.
- If no specific question is asked, describe the main item in 1 simple sentence.
- Respond in simple, natural English under 15 words.
- Do NOT use labels or structural technical jargon.
`;

  const promptText = userQuery && userQuery.trim() !== '' 
    ? userQuery 
    : "What is in front of me?";

  const response = await openai.chat.completions.create({
    model: 'gpt-4o-mini',
    messages: [
      { role: 'system', content: systemInstruction },
      {
        role: 'user',
        content: [
          { type: 'text', text: promptText },
          {
            type: 'image_url',
            image_url: { url: `data:image/jpeg;base64,${base64Image}` },
          },
        ],
      },
    ],
    max_tokens: 100,
  });

  return response.choices[0].message.content.trim();
}

// 2. Sarvam Translation Function (English -> Modern Spoken Malayalam)
async function translateToMalayalam(englishText) {
  try {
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
        mode: 'formal', // 'formal' ensures proper sentence structures instead of random Manglish mixing
        model: 'mayura:v1',
      }),
    });

    if (!response.ok) {
      const errText = await response.text();
      console.error('Sarvam Translation API error:', errText);
      return englishText;
    }

    const data = await response.json();
    return data.translated_text || englishText;
  } catch (err) {
    console.error('Translation exception:', err);
    return englishText;
  }
}

// 3. Sarvam TTS Function (Malayalam -> Audio)
async function synthesizeSpeechSarvam(text) {
  const cleanedText = text.replace(/[\*\_\#\-\~]/g, '').trim();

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
  return data.audios[0];
}

// Main Endpoint
app.post('/api/process-sahaayi', upload.any(), async (req, res) => {
  try {
    const userQuery = req.body.prompt || req.body.userQuery || '';
    
    // Grab the first uploaded file regardless of field name
    const imageFile = req.files && req.files.length > 0 ? req.files[0] : null;
    const imageBuffer = imageFile ? imageFile.buffer : null;

    if (!imageBuffer) {
      return res.status(400).json({ error: 'No image provided' });
    }

    console.log('1. Processing Vision with OpenAI...');
    const englishText = await analyzeWithOpenAI(imageBuffer, userQuery);
    console.log('OpenAI Output:', englishText);

    console.log('2. Translating to Malayalam via Sarvam Mayura...');
    const malayalamText = await translateToMalayalam(englishText);
    console.log('Sarvam Output:', malayalamText);

    console.log('3. Synthesizing Audio via Sarvam Bulbul...');
    const audioBase64 = await synthesizeSpeechSarvam(malayalamText);

    res.json({
      answerText: malayalamText,
      audioBase64: audioBase64,
    });
  } catch (error) {
    console.error('Pipeline Execution Error:', error);
    res.status(500).json({ error: error.message || 'Internal Server Error' });
  }
});

const PORT = process.env.PORT || 5000;
app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});