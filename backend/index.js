import express from 'express';
import cors from 'cors';
import multer from 'multer';
import dotenv from 'dotenv';
import { GoogleGenAI } from '@google/genai';

dotenv.config();

const app = express();
const PORT = process.env.PORT || 5000;

// Setup Google GenAI SDK (It will automatically pick up GEMINI_API_KEY from .env)
const ai = new GoogleGenAI({});

app.use(cors());
app.use(express.json());

// In-memory file storage configuration using Multer
const storage = multer.memoryStorage();
const upload = multer({ storage: storage });

// Baseline Endpoint to verify end-to-end payload delivery
app.post('/api/analyze-image', upload.fields([
  { name: 'camera_frame', maxCount: 1 },
  { name: 'query_audio', maxCount: 1 }
]), async (req, res) => {
  try {
    const files = req.files;
    
    if (!files || !files['camera_frame'] || !files['query_audio']) {
      return res.status(400).json({ error: 'Missing image frame or audio file payload.' });
    }

    console.log('📸 Image received:', files['camera_frame'][0].size, 'bytes');
    console.log('🎙️ Audio received:', files['query_audio'][0].size, 'bytes');

    // Temporal fallback message to confirm the link works
    res.json({ 
      success: true, 
      message: "Backend linked! Server successfully processed binary payloads." 
    });
    
  } catch (error) {
    console.error('Server processing error:', error);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

app.listen(PORT, () => {
  console.log(`🚀 Sahaayi Central Hub active on http://localhost:${PORT}`);
});